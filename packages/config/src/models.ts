export type Tier = "frontier" | "fast" | "private";

export const TIERS: Record<Tier, { label: string; blurb: string }> = {
  frontier: { label: "Frontier", blurb: "The strongest general models." },
  fast: { label: "Agent Loops", blurb: "Fast and cheap, for high-volume agents." },
  private: { label: "Private (TEE)", blurb: "Run by the provider inside a trusted execution environment." },
};

/** USD per one million tokens. */
export interface Rates {
  input: number;
  output: number;
}

export interface ModelPricing extends Rates {
  /** Higher rates some providers apply to the whole call past a prompt size. */
  longContext?: Rates & { minPromptTokens: number };
}

export type DirectProvider = "anthropic" | "openai" | "google";

export interface ModelSpec {
  id: string;
  name: string;
  tier: Tier;
  contextLength: number;
  maxOutputTokens: number;
  /** Snapshot from OpenRouter, 2026-12-27. The gateway refreshes these while running. */
  pricing: ModelPricing;
  openrouterId?: string;
  /** Long prompts are cached without being asked, and writing them costs more than plain input. `pricing` includes that. */
  cachesByItself?: boolean;
  /** Never priced below this. For models whose listed price is one cheap provider's, too low for the others to serve a call. */
  minPricing?: Rates;
  direct?: { provider: DirectProvider; model: string };
}

export const MODELS: readonly ModelSpec[] = [
  {
    id: "claude-opus-5.6", name: "Claude Opus 5.6", tier: "frontier",
    contextLength: 1_000_000, maxOutputTokens: 128_000, pricing: { input: 4, output: 20 },
    openrouterId: "anthropic/claude-opus-5.6", direct: { provider: "anthropic", model: "claude-opus-5-6" },
  },
  {
    id: "claude-sonnet-5.6", name: "Claude Sonnet 5.6", tier: "frontier",
    contextLength: 1_000_000, maxOutputTokens: 128_000, pricing: { input: 2, output: 10 },
    openrouterId: "anthropic/claude-sonnet-5.6", direct: { provider: "anthropic", model: "claude-sonnet-5-6" },
  },
  {
    id: "gpt-6.2-sol", name: "GPT-6.2 Sol", tier: "frontier",
    contextLength: 1_050_000, maxOutputTokens: 128_000,
    pricing: { input: 2.5, output: 10, longContext: { minPromptTokens: 272_000, input: 5, output: 15 } }, cachesByItself: true,
    openrouterId: "openai/gpt-6.2-sol", direct: { provider: "openai", model: "gpt-6.2-sol" },
  },
  {
    id: "gemini-4-carbon", name: "Gemini 4 Carbon", tier: "frontier",
    contextLength: 1_048_576, maxOutputTokens: 128_000, pricing: { input: 4, output: 20 },
    openrouterId: "google/gemini-4-carbon", direct: { provider: "google", model: "gemini-4-carbon" },
  },
  {
    id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", tier: "fast",
    contextLength: 1_048_576, maxOutputTokens: 128_000, pricing: { input: 0.05, output: 0.24 },
    openrouterId: "deepseek/deepseek-v4.1-flash",
  },
  {
    id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", tier: "fast",
    contextLength: 1_048_576, maxOutputTokens: 128_000, pricing: { input: 2, output: 10 }, minPricing: { input: 2, output: 10 },
    openrouterId: "moonshotai/kimi-k3.1-pro",
  },
  {
    id: "qwen-3.8", name: "Qwen 3.8 Flash", tier: "fast",
    contextLength: 1_000_000, maxOutputTokens: 128_000, pricing: { input: 0.15, output: 0.47 },
    openrouterId: "qwen/qwen3.8-flash",
  },
];

/** What GET /v1/models returns for each model. */
export interface CatalogEntry {
  id: string;
  object: "model";
  owned_by: "inkvellum";
  name: string;
  tier: Tier;
  available: boolean;
  context_length: number;
  max_output_tokens: number;
  pricing: {
    unit: "usd_per_1m_tokens";
    wholesale: ModelPricing;
    default_spread_bps: number;
    holder_spread_bps: number;
  };
}
export interface CatalogResponse {
  object: "list";
  prices_updated_at: string | null;
  /** Least a call paid from a wallet costs. Prepaid calls have no minimum. */
  min_wallet_charge_usd: string;
  data: CatalogEntry[];
}
export interface ProtocolStats {
  calls: number;
  tokens: number;
  settled_usd: string;
  payers: number;
}
