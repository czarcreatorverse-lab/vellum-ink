import { formatAtomic, HOLDER_SPREAD_BPS, MODELS, type CatalogResponse, type ModelPricing, type ModelSpec } from "@inkvellum/config";
import { z } from "zod";
import type { Env } from "./env";

const REFRESH_MS = 10 * 60_000;
/** A quote stays payable this long, even if prices move meanwhile. */
export const QUOTE_TTL_MS = 120_000;

const price = z.coerce.number().nonnegative();
const openrouterModels = z.object({
  data: z.array(z.object({
    id: z.string(),
    pricing: z.object({
      prompt: price,
      completion: price,
      input_cache_write: price.optional(),
      overrides: z.array(z.object({ prompt: price.optional(), completion: price.optional(), input_cache_write: price.optional(), min_prompt_tokens: z.number().optional() })).optional(),
    }).optional().catch(undefined),
  })),
});
type RemotePricing = NonNullable<z.output<typeof openrouterModels>["data"][number]["pricing"]>;

const perMillion = (usd: number) => Math.round(usd * 1e12) / 1e6;

/**
 * Time-of-day surcharges are folded in at their highest rate, so a quote always covers the call. So is the
 * surcharge for writing to the cache, for models that cache long prompts without being asked.
 */
export function toPricing(p: RemotePricing, cachesByItself = false): ModelPricing {
  const written = (r: { input_cache_write?: number }) => (cachesByItself ? (r.input_cache_write ?? 0) : 0);
  const timed = (p.overrides ?? []).filter((o) => o.min_prompt_tokens === undefined);
  const long = (p.overrides ?? []).find((o) => o.min_prompt_tokens !== undefined);
  const out: ModelPricing = {
    input: perMillion(Math.max(p.prompt, written(p), ...timed.map((o) => Math.max(o.prompt ?? 0, written(o))))),
    output: perMillion(Math.max(p.completion, ...timed.map((o) => o.completion ?? 0))),
  };
  if (long?.min_prompt_tokens) {
    out.longContext = {
      minPromptTokens: long.min_prompt_tokens,
      input: perMillion(Math.max(long.prompt ?? p.prompt, written(long))),
      output: perMillion(long.completion ?? p.completion),
    };
  }
  return out;
}

export class Catalog {
  readonly models: ModelSpec[];
  private updatedAt: number | null = null;
  private previous = new Map<string, ModelPricing>();

  constructor(private readonly env: Env, private readonly fetcher: typeof fetch = fetch) {
    this.models = MODELS.map((m) => ({ ...m }));
    this.models.push({
      id: "inkvellum-private", name: env.PRIVATE_MODEL ?? "Private (TEE)", tier: "private",
      contextLength: env.PRIVATE_CONTEXT_LENGTH, maxOutputTokens: Math.min(32_000, env.PRIVATE_CONTEXT_LENGTH),
      pricing: { input: env.PRIVATE_INPUT_USD_PER_1M, output: env.PRIVATE_OUTPUT_USD_PER_1M },
    });
  }

  find(id: string): ModelSpec | undefined {
    return this.models.find((m) => m.id === id || m.openrouterId === id);
  }

  /** Current pricing first, then the superseded one while quotes made from it can still be paid. */
  payablePricing(model: ModelSpec): ModelPricing[] {
    const old = this.previous.get(model.id);
    return old && this.updatedAt && Date.now() - this.updatedAt < QUOTE_TTL_MS ? [model.pricing, old] : [model.pricing];
  }

  available(model: ModelSpec): boolean {
    if (model.tier === "private") return Boolean(this.env.PRIVATE_BASE_URL && this.env.PRIVATE_MODEL);
    if (model.openrouterId && this.env.OPENROUTER_API_KEY?.length) return true;
    const keys = { anthropic: this.env.ANTHROPIC_API_KEY, openai: this.env.OPENAI_API_KEY, google: this.env.GOOGLE_API_KEY };
    return Boolean(model.direct && keys[model.direct.provider]?.length);
  }

  async refresh(): Promise<void> {
    const res = await this.fetcher("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`price feed returned ${res.status}`);
    const remote = new Map(openrouterModels.parse(await res.json()).data.map((m) => [m.id, m.pricing]));
    for (const model of this.models) {
      const p = model.openrouterId ? remote.get(model.openrouterId) : undefined;
      if (!p || p.prompt + p.completion === 0) continue; // a zero price is far likelier a feed glitch than a gift
      this.previous.set(model.id, model.pricing);
      const pricing = toPricing(p, model.cachesByItself);
      const min = model.minPricing;
      model.pricing = min ? { ...pricing, input: Math.max(pricing.input, min.input), output: Math.max(pricing.output, min.output) } : pricing;
    }
    this.updatedAt = Date.now();
  }

  start(): () => void {
    const tick = () => this.refresh().catch((e) => console.warn(`[gateway] keeping last known prices: ${e.message}`));
    void tick();
    const timer = setInterval(tick, REFRESH_MS);
    return () => clearInterval(timer);
  }

  toResponse(): CatalogResponse {
    return {
      object: "list",
      prices_updated_at: this.updatedAt ? new Date(this.updatedAt).toISOString() : null,
      min_wallet_charge_usd: formatAtomic(this.env.MIN_CHARGE_USD),
      // An unconfigured private tier has no model behind it, so there is nothing to list.
      data: this.models.filter((m) => m.tier !== "private" || this.available(m)).map((m) => ({
        id: m.id, object: "model", owned_by: "inkvellum", name: m.name, tier: m.tier, available: this.available(m),
        context_length: m.contextLength, max_output_tokens: m.maxOutputTokens,
        pricing: { unit: "usd_per_1m_tokens", wholesale: m.pricing, default_spread_bps: this.env.SPREAD_BPS, holder_spread_bps: HOLDER_SPREAD_BPS },
      })),
    };
  }
}
