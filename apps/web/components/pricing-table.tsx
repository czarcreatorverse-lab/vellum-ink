"use client";
import { TIERS, type CatalogEntry, type Tier } from "@inkvellum/config";
import { useState } from "react";
import { rate, VLM_TOKEN } from "@/lib/site";
import { useCopy } from "./code";
import { Pills } from "./ui";

type Filter = "all" | Tier;
const TIER_NAMES = Object.keys(TIERS) as Tier[];

export function PricingTable({ models, live, minCharge }: { models: CatalogEntry[]; live: boolean; minCharge: number }) {
  const [plan, setPlan] = useState<"standard" | "holder">("standard");
  const [filter, setFilter] = useState<Filter>("all");
  const percent = (bps = 0) => `${bps / 100}%`;
  const first = models[0]?.pricing;
  const filters: { value: Filter; label: string }[] = [{ value: "all", label: "All" }, ...TIER_NAMES.filter((tier) => models.some((m) => m.tier === tier)).map((tier) => ({ value: tier, label: TIERS[tier].label }))];
  const rows = models.filter((m) => filter === "all" || m.tier === filter);
  const price = (m: CatalogEntry, side: "input" | "output") => rate(m.pricing.wholesale[side] * (1 + (plan === "holder" ? m.pricing.holder_spread_bps : m.pricing.default_spread_bps) / 10_000));
  return (
    <div className="frame pad mt-6">
      <div className="flex flex-wrap justify-between gap-x-8 gap-y-3">
        <Pills legend="Tier" hideLegend name="tier" options={filters} value={filter} onChange={setFilter} />
        <Pills legend="Rate" hideLegend name="plan" value={plan} onChange={setPlan} options={[{ value: "standard", label: `Standard ${percent(first?.default_spread_bps)}` }, { value: "holder", label: `$VLM Holder ${percent(first?.holder_spread_bps)}` }]} />
      </div>
      {plan === "holder" && !VLM_TOKEN && <p className="mt-5 rounded-[18px] bg-violet-tint px-4 py-3">The holder rate is not live yet. It starts with the $VLM token, and until then every wallet pays the standard rate.</p>}
      <table className="data mt-4">
        <thead><tr><th scope="col">Model</th><th scope="col" className="max-md:hidden">Tier</th><th scope="col" className="num">Input</th><th scope="col" className="num">Output</th></tr></thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.id}>
              <td>
                <span className="font-semibold">{m.name}</span>{m.tier === "private" && <span className="tag my-1 flex! w-fit md:hidden!">{TIERS.private.label}</span>}{!m.available && <span className="ml-2 text-sm text-muted">Not available yet</span>}
                <ModelId id={m.id} />
              </td>
              <td className="text-muted max-md:hidden">{m.tier === "private" ? <span className="tag">{TIERS.private.label}</span> : TIERS[m.tier].label}</td>
              <td className="num">{price(m, "input")}</td>
              <td className="num">{price(m, "output")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-5 max-w-[80ch] text-sm text-muted">
        USD per 1M tokens, spread included. Some models cost more on very long prompts.
        {minCharge > 0 && ` A call paid from a wallet costs at least $${minCharge}, which covers its network fee.`}
        {!live && " Live prices are unavailable, so these are the last published ones."}
      </p>
    </div>
  );
}

function ModelId({ id }: { id: string }) {
  const { copy, label } = useCopy();
  return (
    <button type="button" onClick={() => copy(id)} aria-label={`Copy model ID ${id}`} className="group flex min-h-8 flex-wrap items-center gap-x-2 text-left font-mono text-[0.8125rem] text-muted hover:text-violet">
      {id}<span aria-live="polite" className="font-sans font-semibold text-violet">{label}</span>
    </button>
  );
}
