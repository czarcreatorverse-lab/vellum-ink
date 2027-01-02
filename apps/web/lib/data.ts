import "server-only";
import {
  DEFAULT_MIN_CHARGE_USD, DEFAULT_SPREAD_BPS, HOLDER_SPREAD_BPS, ink, MODELS, PAYMENT_ASSETS, rayToApr, readBorrowApr, TYDRO_POOL, tydroPoolAbi, type CatalogEntry, type CatalogResponse,
} from "@inkvellum/config";
import { createPublicClient, fallback, http, parseAbi } from "viem";
import { GATEWAY_URL, HAS_GATEWAY } from "./site";

async function gateway<T>(path: string): Promise<T | null> {
  if (!HAS_GATEWAY) return null;
  try {
    const res = await fetch(`${GATEWAY_URL}${path}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(4_000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const snapshot = (): CatalogEntry[] => MODELS.map((m) => ({
  id: m.id, object: "model", owned_by: "inkvellum", name: m.name, tier: m.tier, available: true, context_length: m.contextLength, max_output_tokens: m.maxOutputTokens,
  pricing: { unit: "usd_per_1m_tokens", wholesale: m.pricing, default_spread_bps: DEFAULT_SPREAD_BPS, holder_spread_bps: HOLDER_SPREAD_BPS },
}));

/** Falls back to the prices shipped with this build when the gateway is unreachable. */
export async function getCatalog(): Promise<{ live: boolean; models: CatalogEntry[]; minCharge: number }> {
  const res = await gateway<CatalogResponse>("/v1/models");
  return res ? { live: true, models: res.data.filter((m) => m.tier !== "private" || m.available), minCharge: Number(res.min_wallet_charge_usd) } : { live: false, models: snapshot(), minCharge: Number(DEFAULT_MIN_CHARGE_USD) };
}

/** The private model, once the gateway has one. */
export const privateModel = (models: CatalogEntry[]) => models.find((m) => m.tier === "private" && m.available);

export interface Market { symbol: string; apr: number; roomUsd: number | null; /** So close to its supply cap that ordinary deposits fail. */ full: boolean }

const inkClient = () => createPublicClient({ chain: ink, batch: { multicall: true }, transport: fallback(ink.rpcUrls.default.http.map((u) => http(u, { timeout: 6_000, fetchOptions: { next: { revalidate: 60 } } as RequestInit }))) });

/** What Tydro charges to borrow USDC now. Null if Ink cannot be read. */
export const getBorrowApr = () => readBorrowApr(inkClient()).catch(() => null);

/** Current Tydro supply rates, and how much more each market will accept. Null if Ink cannot be read. */
export async function getMarkets(): Promise<Market[] | null> {
  const client = inkClient();
  try {
    return await Promise.all(PAYMENT_ASSETS.map(async (asset) => {
      const reserve = await client.readContract({ address: TYDRO_POOL, abi: tydroPoolAbi, functionName: "getReserveData", args: [asset.address] });
      const supplied = await client.readContract({ address: reserve.aTokenAddress, abi: parseAbi(["function totalSupply() view returns (uint256)"]), functionName: "totalSupply" });
      const cap = Number((reserve.configuration.data >> 116n) & ((1n << 36n) - 1n)); // Aave v3: supply cap, whole tokens; 0 = none
      const roomUsd = cap === 0 ? null : Math.max(0, cap - Number(supplied) / 1e6);
      return { symbol: asset.symbol, apr: rayToApr(reserve.currentLiquidityRate), roomUsd, full: roomUsd !== null && roomUsd < cap * 0.0005 };
    }));
  } catch (e) {
    console.warn("Tydro rates unavailable:", (e as Error).message);
    return null;
  }
}
