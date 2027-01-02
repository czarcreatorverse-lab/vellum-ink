import type { DirectProvider, ModelSpec, Rates } from "@inkvellum/config";
import type { Env } from "./env";
import type { ChatRequest } from "./request";

interface Route { baseUrl: string; apiKey?: string; model: string; tokenField: "max_tokens" | "max_completion_tokens"; capped?: boolean }
export interface Usage { prompt: number; completion: number }
export interface Chunk { [key: string]: unknown }

/** Every route failed. The caller must not settle. */
export class UpstreamError extends Error {
  constructor(message: string, readonly status: 400 | 502 | 503, readonly attempts: number) { super(message); }
}

const MAX_ATTEMPTS = 5;
const DIRECT_BASE_URL: Record<DirectProvider, string> = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
};

export function routesFor(env: Env, model: ModelSpec): Route[] {
  if (model.tier === "private") {
    return env.PRIVATE_BASE_URL && env.PRIVATE_MODEL
      ? [{ baseUrl: env.PRIVATE_BASE_URL, apiKey: env.PRIVATE_API_KEY, model: env.PRIVATE_MODEL, tokenField: "max_tokens" }] : [];
  }
  const routes: Route[] = [];
  if (model.openrouterId) {
    for (const apiKey of env.OPENROUTER_API_KEY ?? []) routes.push({ baseUrl: "https://openrouter.ai/api/v1", apiKey, model: model.openrouterId, tokenField: "max_tokens", capped: true });
  }
  if (model.direct) {
    const { provider, model: id } = model.direct;
    const keys = { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY, google: env.GOOGLE_API_KEY }[provider];
    for (const apiKey of keys ?? []) routes.push({ baseUrl: DIRECT_BASE_URL[provider], apiKey, model: id, tokenField: provider === "openai" ? "max_completion_tokens" : "max_tokens" });
  }
  return routes.slice(0, MAX_ATTEMPTS);
}

export function readUsage(value: unknown): Usage | undefined {
  const u = (value as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null)?.usage;
  return typeof u?.prompt_tokens === "number" && typeof u.completion_tokens === "number"
    ? { prompt: u.prompt_tokens, completion: u.completion_tokens } : undefined;
}

/** A provider can report a failure inside a 200: at the top level, on a choice, or only as the finish reason. */
function errorText(value: unknown): string | undefined {
  const { error, choices } = (value ?? {}) as { error?: unknown; choices?: unknown };
  const failed = (Array.isArray(choices) ? (choices as ({ error?: unknown; finish_reason?: unknown } | null)[]) : []).find((c) => c?.error || c?.finish_reason === "error");
  const e = error || (failed && (failed.error || "provider error"));
  if (!e) return undefined;
  return typeof e === "string" ? e : ((e as { message?: string }).message ?? "provider error");
}

/** Yields each parsed `data:` event. Ends at `[DONE]` or end of stream. */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<Chunk> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      yield JSON.parse(data) as Chunk;
    }
  }
}

/**
 * The dearest provider OpenRouter may pick, in USD per million tokens: what we charge, spread included.
 * Without it, OpenRouter can fall back to one costing several times the listed price, at our expense.
 */
export function maxPrice(rates: Rates, spreadBps: number): { prompt: number; completion: number } {
  const withSpread = (usd: number) => Math.round(usd * (10_000 + spreadBps) * 100) / 1e6;
  return { prompt: withSpread(rates.input), completion: withSpread(rates.output) };
}

/** `stop` hangs up on the provider, for a stream that will not be read. */
export type UpstreamResult = { attempts: number } & ({ stream: false; body: Chunk } | { stream: true; chunks: AsyncGenerator<Chunk>; stop: () => void });

/** Tries each route in turn. A streaming call can fail over until its first good chunk arrives. */
export async function callUpstream(routes: Route[], req: ChatRequest, maxTokens: number, max_price: { prompt: number; completion: number }, timeoutMs: number, fetcher: typeof fetch): Promise<UpstreamResult> {
  const { model: _m, max_tokens: _a, max_completion_tokens: _b, stream, stream_options: _s, ...rest } = req;
  const hangUp = new AbortController();
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), hangUp.signal]); // one budget for the whole call, failover included
  let attempts = 0;
  for (const route of routes) {
    try {
      const res = await fetcher(`${route.baseUrl}/chat/completions`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", ...(route.apiKey ? { authorization: `Bearer ${route.apiKey}` } : {}) },
        body: JSON.stringify({ ...rest, model: route.model, [route.tokenField]: maxTokens, ...(route.capped ? { provider: { max_price } } : {}), ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}) }),
      });
      if (!res.ok) {
        const detail = errorText(await res.json().catch(() => null));
        // The request itself is bad, so another provider would refuse it too.
        if (res.status === 400 || res.status === 413 || res.status === 422) throw new UpstreamError(detail ?? "The provider rejected the request", 400, attempts);
        throw new Error(`HTTP ${res.status}`);
      }
      if (!stream) {
        const body = (await res.json()) as Chunk;
        const failure = errorText(body);
        if (failure || !Array.isArray(body.choices) || body.choices.length === 0) throw new Error(failure ?? "empty response");
        return { stream: false, body, attempts };
      }
      if (!res.body) throw new Error("empty response");
      const source = readSse(res.body);
      const first = await source.next();
      if (first.done) throw new Error("empty stream");
      const failure = errorText(first.value);
      if (failure) throw new Error(failure);
      return { stream: true, chunks: checked(first.value, source), stop: () => hangUp.abort(), attempts };
    } catch (e) {
      if (e instanceof UpstreamError) throw e;
      attempts++;
      const reason = (e as Error).message;
      // fetch quotes a malformed header in its error, key included.
      console.warn(`[gateway] ${new URL(route.baseUrl).host} failed for ${route.model}: ${route.apiKey ? reason.replaceAll(route.apiKey, "[key]") : reason}`);
      if (signal.aborted) break;
    }
  }
  throw new UpstreamError("No provider could serve this call.", routes.length ? 502 : 503, attempts);
}

/** Throws if the provider reports an error mid-stream or the stream stops before finishing. */
async function* checked(first: Chunk, rest: AsyncGenerator<Chunk>): AsyncGenerator<Chunk> {
  let finished = false;
  const inspect = (chunk: Chunk) => {
    const failure = errorText(chunk);
    if (failure) throw new Error(failure);
    if ((chunk.choices as { finish_reason?: string | null }[] | undefined)?.some((c) => c.finish_reason)) finished = true;
    return chunk;
  };
  yield inspect(first);
  for await (const chunk of rest) yield inspect(chunk);
  if (!finished) throw new Error("stream ended early");
}
