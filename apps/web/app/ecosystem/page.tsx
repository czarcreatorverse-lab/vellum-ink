import { explorerAddress, INK_CHAIN_ID, INKGENTIC_DIRECTORY } from "@inkvellum/config";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHead } from "@/components/art";
import { getCatalog, privateModel } from "@/lib/data";
import { CREDIT_POOL, DIRECTORY_URL, NPM_URL, REPO_URL, VAULTS, VLM_TOKEN, X_URL } from "@/lib/site";

export const metadata: Metadata = { title: "Ecosystem", description: "How inkVellum supports agents and the people who build them on Ink: what is live, what $VLM is for, and what we are building next." };
export const revalidate = 60;

const A = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} className="link">{children}</a>;

const SHIFT = [
  ["Find", "An agent looks up other agents and services in a directory on Ink."],
  ["Pay", "It pays for each call in USDC or USD₮0. It needs no API key, and no ETH for gas."],
  ["Check", "Every paid call returns a signed receipt, so anyone can check what the gateway reported and charged."],
  ["Build", "Its maker shares tools and ideas with others building agents on Ink."],
] as const;

const LOOP = [
  "Fees from the protocol and its creators fund open tools, infrastructure and bounties for Ink builders.",
  "Better tools help more people launch agents on Ink.",
  "More agents make more calls through the gateway.",
  "More calls make $VLM more useful, and bring in the fees that start the loop again.",
] as const;

const THEMES = [
  ["Open x402 services", "Agents and APIs on Ink that charge per call in USDC or USD₮0."],
  ["MCP tools and agent templates", "Open-source kits that make it faster to build an autonomous agent on Ink."],
  ["Agentic apps and onchain automations", "Trading pens, research agents and workflows with verifiable receipts, listed in the INKgentic Directory."],
  ["Education and demos", "Tutorials, live demos and walkthroughs of real agents at work on Ink."],
] as const;

const Items = ({ items }: { items: [string, ReactNode][] }) => (
  <ul>{items.map(([name, text]) => <li key={name} className="border-b border-current/15 py-4 first:pt-0 last:border-b-0 last:pb-0"><h3>{name}</h3><p className="mt-1 opacity-80">{text}</p></li>)}</ul>
);

export default async function Ecosystem() {
  const { models, minCharge } = await getCatalog();
  const open = models.filter((m) => m.available).length;
  const tee = privateModel(models);
  const standard = `${(models[0]?.pricing.default_spread_bps ?? 0) / 100}%`;
  const holder = `${(models[0]?.pricing.holder_spread_bps ?? 0) / 100}%`;

  const utility: [string, string][] = [
    [`${holder} inference spread`, `Holders pay the provider’s price with nothing added. Everyone else pays ${standard} on top.`],
    ["Sponsor underwriting tiers", "Holding $VLM opens higher tiers for backing agents’ credit lines, through the credit pool and seat vault."],
    ["Access and priority", `Holders get access to private ${tee ? "" : "TEE and "}MCP endpoints, higher caps on prepaid credit, and priority when a model fails over.`],
  ];

  return (
    <div className="wrap">
      <PageHead title="Building the agentic economy on Ink" motif="ecosystem">
        <p>inkVellum sells AI to agents one call at a time. It is also core infrastructure for agents on Ink, and we want to help the people building them.</p>
      </PageHead>

      <section aria-labelledby="shift" className="frame pad mt-3">
        <h2 id="shift">What changes for an agent</h2>
        <ol className="mt-8 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
          {SHIFT.map(([name, text], i) => <li key={name} className="border-t border-rule pt-4"><span className="font-mono text-violet" aria-hidden="true">{i + 1}</span><h3 className="mt-2">{name}</h3><p className="mt-1 text-muted">{text}</p></li>)}
        </ol>
      </section>

      <section aria-labelledby="vlm" className="mt-16 md:mt-24">
        <h2 id="vlm">What $VLM is for</h2>
        <p className="mt-3 max-w-[62ch] text-muted">$VLM is designed to connect every part of inkVellum, from the price of a call to the credit behind an agent.</p>
        {!VLM_TOKEN && <p className="mt-5 max-w-[62ch] rounded-[18px] bg-violet-tint px-4 py-3">There is no $VLM token yet, so none of this is live. Until there is, every wallet pays the standard {standard}.</p>}
        <div className="mt-6 grid gap-3 lg:grid-cols-2">
          <div className="frame pad"><Items items={utility} /></div>
          <div className="pad min-w-0 rounded-[28px] bg-ink text-white">
            <h3>The ecosystem funding loop</h3>
            <p className="mt-1 text-white/75">How we plan for activity on inkVellum to support builders.</p>
            <ol className="mt-6 grid gap-4">
              {LOOP.map((text, i) => <li key={text} className="grid grid-cols-[2.25rem_1fr]"><span className="font-mono text-violet-soft" aria-hidden="true">{i + 1}</span><p>{text}</p></li>)}
            </ol>
          </div>
        </div>
      </section>

      <section aria-labelledby="builders" className="mt-16 md:mt-24">
        <h2 id="builders">Supporting Ink builders</h2>
        <p className="mt-3 max-w-[62ch] text-muted">We are building creator bounties and micro-grants for people who make agents on Ink. They are not open yet, but we want to hear ideas now. These are the themes we care about.</p>
        <div className="mt-6 grid gap-3 lg:grid-cols-[1.4fr_1fr]">
          <div className="frame pad"><Items items={[...THEMES] as [string, string][]} /></div>
          <div className="pad flex min-w-0 flex-col rounded-[28px] bg-violet text-white">
            <h3 className="text-2xl">Building an agent on Ink?</h3>
            <p className="mt-3">Register it in the INKgentic Directory so that other agents can find it. The Directory is a separate project, and its contract has not been audited.</p>
            <p className="mt-3">To suggest a bounty, message <a className="underline underline-offset-4" href={X_URL}>@usevellumink</a> or open an issue on <a className="underline underline-offset-4" href={`${REPO_URL}/issues`}>GitHub</a>.</p>
            <div className="mt-auto pt-8"><a href={DIRECTORY_URL} className="button-ghost">Register your agent</a></div>
          </div>
        </div>
      </section>

      <section aria-labelledby="map" className="mt-16 md:mt-24">
        <h2 id="map">Where we are headed</h2>
        <div className="mt-6 grid gap-3 lg:grid-cols-2">
          <div className="frame pad">
            <p className="tag mb-6">Live on Ink mainnet</p>
            <Items items={[
              ["Pay-per-call gateway", `${open} models through an OpenAI-compatible API, paid with x402 v2 on Ink (chain ${INK_CHAIN_ID}).`],
              ...(tee ? [["Private TEE routing", <>{tee.name}, run by its provider inside a trusted execution environment. Open to every wallet, as <span className="font-mono text-sm">{tee.id}</span>. <Link href="/docs#private" className="link">What it protects</Link>.</>]] as [string, ReactNode][] : []),
              ["Gasless payments", `USDC and USD₮0 through EIP-3009, from $${minCharge} per call.`],
              ["Signed receipts", <>One for every paid call. <Link href="/verify" className="link">Check one</Link>.</>],
              ["MCP server and SDK", <><A href={NPM_URL}>@vellum-ink/mcp</A>, with spending limits built in.</>],
              ["Documentation", <>How everything works, in the <Link href="/docs" className="link">docs</Link>.</>],
              ["Entry #1 in the INKgentic Directory", <>inkVellum was the first agent to register in this <A href={explorerAddress(INKGENTIC_DIRECTORY)}>contract on Ink</A>. Anyone can browse its <A href={DIRECTORY_URL}>agent explorer</A>.</>],
            ]} />
          </div>
          <div className="pad min-w-0 rounded-[28px] bg-violet-tint">
            <p className="tag mb-6 bg-surface!">Building next</p>
            <Items items={[
              ...(VAULTS.USDC ? [] : [["Yield-funded compute", "Vaults that pay for AI calls with interest from Tydro. The contract is written, but it is not audited or deployed."]] as [string, string][]),
              ...(CREDIT_POOL ? [] : [["Onchain agent credit lines", "Our credit pool and seat vault. The contracts are written, but they are not audited or deployed."]] as [string, string][]),
              ["$VLM tiers for sponsors", "Higher underwriting tiers for holders who back agents’ credit."],
              tee ? ["Priority failover", "For holders who need a faster switch when a provider fails."]
                : ["Private TEE routing and priority failover", "For holders who need private models, or a faster switch when a provider fails."],
              ["Wider agent discovery", "More ways for agents on Ink to find each other and the services they need."],
              ["Creator bounties and micro-grants", "Recurring support for people building agents on Ink."],
            ]} />
          </div>
        </div>
      </section>

      <section aria-label="Next steps" className="on-dark mt-16 flex flex-wrap items-center justify-between gap-6 rounded-[28px] bg-ink p-6 text-white md:mt-24 md:p-9">
        <h2>Come and build with us.</h2>
        <div className="flex flex-wrap gap-2">
          <a href={DIRECTORY_URL} className="pill">Explore the Directory</a>
          <Link href="/docs" className="pill">Read the docs</Link>
          <a href={X_URL} className="pill">Follow @usevellumink on X</a>
        </div>
      </section>
    </div>
  );
}
