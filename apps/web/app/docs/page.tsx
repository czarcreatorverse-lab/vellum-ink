import { DEFAULT_MIN_CHARGE_USD, DEFAULT_SPREAD_BPS, INK_CHAIN_ID, MIN_HEALTH_FACTOR, PROTOCOL_FEE_BPS } from "@inkvellum/config";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageHead } from "@/components/art";
import { Code } from "@/components/code";
import { getCatalog, privateModel } from "@/lib/data";
import { CREDIT_POOL, GATEWAY_URL, NPM_URL, RECEIPT_SIGNER, REPO_URL, VAULTS, VLM_TOKEN } from "@/lib/site";
import { CURL, mcpConfig } from "@/lib/snippets";

export const metadata: Metadata = { title: "Docs", description: "How inkVellum works: paying per call, prices, receipts, spend limits, credit, the API and its errors." };

export const revalidate = 60;

const SECTIONS = [
  ["start", "Quick start"], ["payment", "How a call is paid"], ["prices", "Prices"], ["requests", "Requests"], ["private", "Private models"], ["receipts", "Receipts"], ["limits", "Spend limits"],
  ["tools", "MCP tools"], ["credit", "Borrowing"], ["score", "Credit score"], ["api", "API"], ["errors", "Errors"], ["status", "What is live"],
] as const;

function Section({ id, children }: { id: (typeof SECTIONS)[number][0]; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="frame pad grid min-w-0 scroll-mt-4 gap-5">
      <h2 id={`${id}-title`}>{SECTIONS.find(([key]) => key === id)![1]}</h2>
      {children}
    </section>
  );
}
const P = ({ children }: { children: ReactNode }) => <p className="max-w-[68ch]">{children}</p>;
const C = ({ children }: { children: ReactNode }) => <code className="font-mono text-sm wrap-anywhere">{children}</code>;
const Warn = ({ children }: { children: ReactNode }) => <p className="rounded-[18px] bg-violet-tint px-4 py-3">{children}</p>;
const List = ({ items }: { items: ReactNode[] }) => <ul className="grid max-w-[68ch] list-disc gap-2 pl-5 marker:text-violet">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
/** Two columns on a wide screen, stacked on a phone. */
const Terms = ({ rows, mono = true }: { rows: [string, ReactNode][]; mono?: boolean }) => (
  <dl>{rows.map(([k, v]) => <div key={k} className="grid gap-x-6 gap-y-1 border-b border-rule py-3 last:border-b-0 sm:grid-cols-[17rem_1fr]"><dt className={mono ? "font-mono text-sm leading-6 break-all" : "font-semibold"}>{k}</dt><dd className="text-muted">{v}</dd></div>)}</dl>
);

const STEPS = [
  ["Ask", "Send an OpenAI-style request. With no payment attached, the gateway answers 402 with the most the call can cost."],
  ["Sign", "Your wallet signs a USDC or USD₮0 transfer for that amount (EIP-3009) and sends the request again. Signing needs no ETH, and nothing moves yet."],
  ["Check", "The gateway verifies the signature and your balance, and makes sure the payment has not been used. Only then does it call the model."],
  ["Settle", "Once the model has answered, the payment settles on Ink and you get the answer with a signed receipt. If the model fails, you are not charged."],
] as const;

export default async function Docs() {
  const tee = privateModel((await getCatalog()).models);
  const spread = `${DEFAULT_SPREAD_BPS / 100}%`;
  return (
    <div className="wrap">
      <PageHead title="Docs" motif="docs">
        <p>inkVellum lets an agent pay for AI models one call at a time, from its own wallet on Ink. This page explains how that works. For setup code and addresses, see <Link href="/integrations" className="link">Integrate</Link>.</p>
      </PageHead>
      <div className="mt-3 grid gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="min-w-0 [scrollbar-width:none] max-lg:overflow-x-auto">
          <ul className="flex gap-2 lg:sticky lg:top-4 lg:grid lg:gap-1.5">{SECTIONS.map(([id, label]) => <li key={id}><a className="pill w-full lg:justify-start" href={`#${id}`}>{label}</a></li>)}</ul>
        </nav>
        <div className="grid min-w-0 gap-3">
          <Section id="start">
            <P>See a price first. This request is free and needs no wallet: the gateway answers 402 with an exact quote.</P>
            <Code label="Terminal">{CURL}</Code>
            <P>To pay for calls, make a new wallet for the agent and send it a small amount of USDC or USD₮0 on Ink (chain {INK_CHAIN_ID}). Then add this to Cursor, Claude Code or any other MCP client.</P>
            <Code label="MCP settings">{mcpConfig()}</Code>
            <Warn>Use a wallet that holds only what the agent may spend. Never put your main wallet’s private key in a settings file.</Warn>
            <P>Prefer code? The <Link href="/integrations#openai" className="link">OpenAI SDK</Link> works with a small payment wrapper, and <a href={NPM_URL} className="link">@vellum-ink/mcp</a> can also be used from TypeScript.</P>
          </Section>

          <Section id="payment">
            <ol>
              {STEPS.map(([name, text], i) => (
                <li key={name} className="grid grid-cols-[2.5rem_1fr] border-b border-rule py-3 last:border-b-0"><span className="font-mono text-violet" aria-hidden="true">{i + 1}</span><div><h3>{name}</h3><p className="mt-1 max-w-[62ch] text-muted">{text}</p></div></li>
              ))}
            </ol>
            <P>This uses the x402 standard, version 2. The header names are listed under <Link href="/integrations#headers" className="link">x402 headers</Link>.</P>
          </Section>

          <Section id="prices">
            <P>You pay the provider’s token price plus {spread}. Kimi K3.1 Pro has a minimum token price, so that enough providers can serve it. Current prices for every model are in the <Link href="/#pricing" className="link">price table</Link> and at <C>/v1/models</C>.</P>
            <List items={[
              <>The quote is the price. It is worked out from your prompt and <C>max_tokens</C>, and the whole amount settles even if the answer is shorter.</>,
              <><C>max_tokens</C> covers the model’s thinking as well as its answer. If it is too low, the model can use it all on thinking, and you pay for a call with no answer. If you leave it out, the limit is 1,024.</>,
              <>Most models think before they answer. Set <C>reasoning_effort</C> to <C>low</C> for simple questions. Models differ in the levels they accept, and only some accept <C>none</C>.</>,
              <>A call paid from a wallet costs at least ${DEFAULT_MIN_CHARGE_USD}, which covers its network fee.</>,
              "Some models cost more on very long prompts. The quote already includes this.",
              "If a price changes, the previous one is still accepted for up to two minutes.",
            ]} />
          </Section>

          <Section id="requests">
            <P>Send requests to <C>POST /v1/chat/completions</C>, in the same format as OpenAI’s chat API.</P>
            <List items={[
              "Messages must be text. Images, audio and files are not accepted.",
              "Function tools, structured output and streaming are supported, where the model supports them.",
              "One answer per request: n must be 1.",
              "Fields the gateway does not know are ignored, because some provider add-ons cost money the quote cannot include.",
              "A request can be up to 4 MB, and the prompt plus max_tokens must fit the model’s context.",
            ]} />
            <P>A stream settles when the model starts answering, before you receive any text. If the model then breaks off, the full amount goes to your prepaid balance.</P>
          </Section>

          <Section id="private">
            {tee ? <P>Use the model <C>{tee.id}</C> to send a call to {tee.name}. You pay for it like any other model.</P> : <P>No private model is available right now. When one is, it appears in the <Link href="/#pricing" className="link">price table</Link> and at <C>/v1/models</C>.</P>}
            <List items={[
              "The provider runs the model inside a trusted execution environment (TEE), hardware built to keep the provider itself from reading your prompt or the answer.",
              "Your request still passes through our gateway, which is not in a TEE. It does not store prompts or answers, but it has to read them to price and forward the call.",
              "The gateway does not check the provider’s hardware proof (attestation). A receipt shows which model was used, not that it ran in a TEE.",
            ]} />
          </Section>

          <Section id="receipts">
            <P>Every paid call returns a receipt signed by the gateway. It lists the model, the tokens, the price, what you were charged and the payment’s transaction on Ink. Changing any of it breaks the signature.</P>
            <List items={[
              <>Normal answers carry it in the <C>X-Inference-Receipt</C> header. Streams send it as a comment just before <C>[DONE]</C>.</>,
              <><C>metered_usdc</C> is what the tokens used came to. <C>charged_usdc</C> is what you paid, which can be higher because the quote is fixed before the call runs.</>,
              <>Paste a receipt into <Link href="/verify" className="link">Verify</Link> to check it in your browser, or fetch one again from <C>/v1/receipts/:id</C>.</>,
            ]} />
            {RECEIPT_SIGNER && <P>Genuine receipts are signed by <C>{RECEIPT_SIGNER}</C>.</P>}
            <P>A receipt proves what the gateway reported and charged. It does not prove that the answer is correct.</P>
          </Section>

          <Section id="limits">
            <P>The MCP server checks these limits on your computer before it signs anything.</P>
            <Terms rows={[
              ["MAX_USD_PER_CALL", "The most it will sign for one call. The default is $0.25."],
              ["MAX_USD_PER_DAY", "The most it will spend in any 24 hours. The default is $5."],
              ["Repeat check", "Always on. It refuses the 9th identical call within 10 minutes, so a stuck agent stops spending."],
              ["INKVELLUM_PAY_WITH", "USDC or USDT0. The default is USDC."],
              ["INKVELLUM_RECEIPT_SIGNER", "Optional. Accepts only receipts signed by this address."],
            ]} />
            <P>Spending is recorded in <C>~/.inkvellum/ledger.json</C>. These limits belong to the MCP server, not to the wallet: anyone who has the private key can spend without them.</P>
          </Section>

          <Section id="tools">
            <Terms rows={[
              ["list_models", "Available models and their prices. Free."],
              ["estimate_cost", "The most a call could cost. Free."],
              ["chat_completion", "Runs a model and pays for it."],
              ["verify_receipt", "Checks a receipt’s signature. Free."],
              ["check_spend_limits", "Your limits, and what is left for the last 24 hours. Free."],
              ["check_credit_line", "What the agent can borrow. Free."],
              ["get_credit_score", "An agent’s score, with the reason for every point. Free."],
              ["borrow_for_inference", "Borrows USDC. This creates a real debt."],
              ["repay_loan", "Repays USDC from the agent’s wallet."],
              ["top_up_credits", "Buys prepaid credit. The gateway does not sell it yet."],
              ["upgrade_credit_line", `Raises an inkVellum pool line.${CREDIT_POOL ? "" : " The pool is not open yet."}`],
            ]} />
          </Section>

          <Section id="credit">
            <P>A sponsor with collateral on Tydro can let an agent borrow USDC against it, up to a limit the sponsor sets. Set it up on the <Link href="/credit" className="link">Credit</Link> page, then add the sponsor’s address to the agent’s settings as <C>TYDRO_DELEGATOR_ADDRESS</C>.</P>
            <Warn><strong>The sponsor owes the debt</strong>, at a variable rate, and can lose collateral if its position on Tydro becomes too weak. Only approve an agent you control or trust.</Warn>
            <List items={[
              "Not every deposit counts as collateral. Right now kBTC does, and so do USDe and sUSDe in Tydro’s efficiency mode. USDC and WETH do not.",
              "The limit is used up as the agent borrows. Repaying lowers the debt but does not refill the limit.",
              `Our tools refuse a loan that would take the sponsor’s health factor below ${MIN_HEALTH_FACTOR}. Tydro itself does not, so anyone with the agent’s key could borrow up to the full limit.`,
              "The agent needs a little ETH on Ink to borrow and repay.",
              <>Automatic borrowing is off by default. With <C>INKVELLUM_AUTO_BORROW</C> set to <C>true</C>, the agent borrows when its wallet cannot cover a call, and stops at <C>MAX_BORROW_USD</C> ($5 by default). It never repays by itself.</>,
            ]} />
          </Section>

          <Section id="score">
            <P>A score from 0 to 1000, worked out from events on Ink. Look one up on the <Link href="/credit#record" className="link">Credit</Link> page.</P>
            <Terms mono={false} rows={[
              ["Money at risk, up to 300", "Loans repaid that someone else stood to lose. Tydro loans count here once held for 7 days."],
              ["Loans held a week, up to 200", "20 points for each loan held 7 days or more and repaid, and a few for shorter ones."],
              ["Sponsor backing, up to 150", "How much an outside sponsor is backing now, on the inkVellum pool."],
              ["x402 activity, up to 150", "Paid calls, and wallets that paid this one, in the last 30 days."],
              ["Account age, up to 100", "Days since its first loan or line. Full marks at 90 days, and none after a default."],
              ["Vouching, up to 100", "Loans this wallet backed for others that were repaid or covered."],
            ]} />
            <P>Treat a score as a record, not a guarantee. Someone could raise their own by sponsoring or paying themselves from a second wallet.</P>
          </Section>

          <Section id="api">
            <P>The base address is <C>{GATEWAY_URL}</C>. Only the first endpoint costs money.</P>
            <Terms rows={[
              ["POST /v1/chat/completions", "Runs a model. Answers 402 with a quote if there is no payment."],
              ["GET /v1/models", "Models, prices and context sizes."],
              ["GET /v1/receipts/:id", "A stored receipt, its signature check and its payment status."],
              ["GET /v1/credit/agent/:address", "An agent’s credit score and loans."],
              ["GET /v1/credit/tydro", "A sponsor’s limit, debt and rate. Needs ?delegator= and &agent= addresses."],
              ["GET /v1/stats", "Total calls, tokens and payments."],
              ["GET /.well-known/x402.json", "Payment address, receipt signer, accepted tokens and models."],
              ["GET /health", "Whether the gateway is running and taking payments."],
            ]} />
          </Section>

          <Section id="errors">
            <P>Errors are JSON, with the reason in <C>error.message</C>. A 402 is different: it is a quote, with the reason in <C>error</C>.</P>
            <Terms rows={[
              ["400", "The request is not valid, or is too long for the model."],
              ["402", "Payment is needed, or the one sent was not accepted. Sign the new quote and try again."],
              ["403", "Three of this wallet’s payments failed in the last day because the money was no longer there. Try again tomorrow."],
              ["404", "There is no such model, receipt or page."],
              ["409", "This payment was already used. Sign a new one."],
              ["413", "The request is over 4 MB."],
              ["500, 502, 503", "The gateway or every provider failed. Try again shortly."],
            ]} />
            <P>If a call fails before the model answers, the payment is released and you are not charged. If a stream breaks off partway, you get the amount back as prepaid balance.</P>
          </Section>

          <Section id="status">
            <Terms mono={false} rows={[
              ["Paying per call", "Live, in USDC and USD₮0 on Ink."],
              ["Signed receipts", "Live."],
              ["Borrowing through Tydro", "Live. It uses Tydro’s own contracts, not ours."],
              ["Private TEE models", tee ? `Live, with ${tee.name}.` : "Not available right now."],
              ["Prepaid credit", "Not open yet."],
              ["$VLM holder rate", VLM_TOKEN ? "Live. Wallets holding enough $VLM pay no markup." : `Not live. There is no $VLM token yet, so every wallet pays the standard ${spread}.`],
              ["Yield vault", VAULTS.USDC ? "Live." : `Closed until its contract has been independently audited. It is planned to keep ${PROTOCOL_FEE_BPS / 100}% of the interest as a fee.`],
              ["inkVellum credit pool", CREDIT_POOL ? "Live." : "Closed until its contract has been independently audited."],
            ]} />
            <P>The code is public on <a href={REPO_URL} className="link">GitHub</a>, where you can also report a problem.</P>
          </Section>
        </div>
      </div>
    </div>
  );
}
