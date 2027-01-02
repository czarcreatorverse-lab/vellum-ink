import { randomBytes } from "node:crypto";
import { BRAND, DEFAULT_MIN_CHARGE_USD, DEFAULT_SPREAD_BPS, INK_RPC_URLS, TYDRO_CREDIT_START_BLOCK } from "@inkvellum/config";
import { getAddress, isAddress, parseUnits, type Address, type Hex } from "viem";
import { z } from "zod";

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const opt = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());
const def = <T extends z.ZodType>(schema: T, value: z.input<T>) => z.preprocess((v) => blankToUndefined(v) ?? value, schema);
const address = z.string().refine((v) => isAddress(v), "must be an address").transform((v) => getAddress(v));
const privateKey = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 32-byte key").transform((v) => v as Hex);
const list = z.string().transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));
/** Checked here because fetch quotes a malformed header value in its error, which would put the key in the logs. */
const apiKey = z.string().trim().regex(/^[\x21-\x7e]+$/, "must be one line, with no spaces or special characters");
const urls = list.pipe(z.array(z.url()));

const schema = z.object({
  NODE_ENV: def(z.string(), "development"),
  PORT: def(z.coerce.number().int(), 8787),
  /** Address to listen on. The default accepts connections from this computer only. */
  GATEWAY_HOST: def(z.string(), "127.0.0.1"),
  GATEWAY_PUBLIC_URL: def(z.url(), "http://localhost:8787"),
  NEXT_PUBLIC_SITE_URL: def(z.url(), BRAND.defaultSiteUrl),
  INK_RPC_URL: def(urls, INK_RPC_URLS.join(",")),

  ROUTER_SIGNING_KEY: opt(privateKey),
  PAY_TO_ADDRESS: opt(address),
  INK_FACILITATOR_URL: opt(urls),
  FACILITATOR_API_KEY: opt(z.string()),
  SETTLER_PRIVATE_KEY: opt(privateKey),

  VLM_TOKEN_ADDRESS: opt(address),
  VLM_HOLDER_THRESHOLD: def(z.string().regex(/^\d+$/, "must be whole tokens"), "10000"),
  VLM_TOKEN_DECIMALS: def(z.coerce.number().int().min(0).max(36), 18),
  SPREAD_BPS: def(z.coerce.number().int().min(0).max(5_000), DEFAULT_SPREAD_BPS),
  /** Least a wallet-paid call costs, in atomic units. 0 = no minimum. */
  MIN_CHARGE_USD: def(z.string().regex(/^\d{1,3}(\.\d{1,6})?$/, "must be a dollar amount such as 0.002").transform((v) => parseUnits(v, 6)), DEFAULT_MIN_CHARGE_USD),

  OPENROUTER_API_KEY: opt(list),
  OPENAI_API_KEY: opt(list),
  ANTHROPIC_API_KEY: opt(list),
  GOOGLE_API_KEY: opt(list),

  /** The private tier is listed once PRIVATE_BASE_URL and PRIVATE_MODEL are both set. Its prices are fixed: nothing refreshes them. */
  PRIVATE_BASE_URL: opt(z.string().trim().pipe(z.url({ protocol: /^https?$/ })).transform((v) => v.replace(/\/+$/, ""))),
  PRIVATE_API_KEY: opt(apiKey),
  PRIVATE_MODEL: opt(z.string().trim()),
  PRIVATE_INPUT_USD_PER_1M: def(z.coerce.number().nonnegative(), 0.21),
  PRIVATE_OUTPUT_USD_PER_1M: def(z.coerce.number().nonnegative(), 1.1),
  PRIVATE_CONTEXT_LENGTH: def(z.coerce.number().int().positive(), 128_000),

  UPSTREAM_TIMEOUT_MS: def(z.coerce.number().int().positive(), 300_000),
  DATABASE_URL: def(z.string(), "file:./inkvellum.db"),

  VAULT_ADDRESSES: opt(list.pipe(z.array(address))),
  VAULT_DEPLOY_BLOCK: def(z.coerce.bigint(), "0"),

  INKVELLUM_CREDIT_POOL_ADDRESS: opt(address),
  INKVELLUM_CREDIT_POOL_DEPLOY_BLOCK: def(z.coerce.bigint(), "0"),
  INKVELLUM_SEAT_VAULT_ADDRESS: opt(address),
  /** Blocks to wait before a draw becomes spendable. */
  CREDIT_CONFIRMATIONS: def(z.coerce.number().int().min(0).max(1_000), 1),
  /** Delegated Tydro loans before this block are not counted in credit scores. */
  TYDRO_CREDIT_START_BLOCK: def(z.coerce.bigint(), TYDRO_CREDIT_START_BLOCK.toString()),
  /** The most prepaid credit one wallet may hold through top-ups. 0 turns top-ups off. */
  PREPAID_MAX_USD: def(z.coerce.number().int().min(0).max(1_000), 20),
});

export type Env = Omit<z.output<typeof schema>, "ROUTER_SIGNING_KEY"> & {
  ROUTER_SIGNING_KEY: Hex;
  /** Where payments land. Undefined only outside production, where paid calls are then refused. */
  PAY_TO_ADDRESS?: Address;
};

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  let parsed = schema.safeParse(source);
  // The private tier is optional, so a mistake in its settings hides it instead of stopping every other model.
  if (!parsed.success && parsed.error.issues.every((i) => String(i.path[0]).startsWith("PRIVATE_"))) {
    console.warn(`[gateway] the private model is off until its settings are fixed:\n${z.prettifyError(parsed.error)}`);
    parsed = schema.safeParse(Object.fromEntries(Object.entries(source).filter(([k]) => !k.startsWith("PRIVATE_"))));
  }
  if (!parsed.success) throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  const env = parsed.data;
  if (env.NODE_ENV === "production") {
    const missing: string[] = (["ROUTER_SIGNING_KEY", "PAY_TO_ADDRESS"] as const).filter((k) => !env[k]);
    if (!env.INK_FACILITATOR_URL && !env.SETTLER_PRIVATE_KEY) missing.push("INK_FACILITATOR_URL or SETTLER_PRIVATE_KEY");
    if (missing.length) throw new Error(`Missing in production: ${missing.join(", ")}`);
  }
  // Scanning Ink from block 0 would take tens of thousands of requests.
  if (env.VAULT_ADDRESSES?.length && !env.VAULT_DEPLOY_BLOCK) throw new Error("VAULT_DEPLOY_BLOCK is needed with VAULT_ADDRESSES");
  if (env.INKVELLUM_CREDIT_POOL_ADDRESS && !env.INKVELLUM_CREDIT_POOL_DEPLOY_BLOCK) throw new Error("INKVELLUM_CREDIT_POOL_DEPLOY_BLOCK is needed with INKVELLUM_CREDIT_POOL_ADDRESS");
  if (Boolean(env.PRIVATE_BASE_URL) !== Boolean(env.PRIVATE_MODEL)) console.warn("[gateway] the private model stays hidden until both PRIVATE_BASE_URL and PRIVATE_MODEL are set.");
  else if (env.PRIVATE_BASE_URL && !env.PRIVATE_API_KEY) console.warn("[gateway] PRIVATE_API_KEY is not set. Hosted TEE providers refuse calls without one.");
  if (!env.ROUTER_SIGNING_KEY) {
    console.warn("[gateway] ROUTER_SIGNING_KEY is not set: using a throwaway key, so receipts will not verify after a restart.");
  }
  return { ...env, ROUTER_SIGNING_KEY: env.ROUTER_SIGNING_KEY ?? `0x${randomBytes(32).toString("hex")}` };
}
