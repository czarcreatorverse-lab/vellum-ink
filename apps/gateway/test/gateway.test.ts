import { creditMessage, verifyReceipt, type InferenceReceipt } from "@inkvellum/config";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentRequired } from "@x402/core/types";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Catalog, toPricing } from "../src/catalog";
import { createPool } from "../src/store";
import { maxPrice } from "../src/upstream";
import { answer, chat, land, PAY_TO, payer, setup, sign, sse, TX, VLM } from "./helpers";

vi.spyOn(console, "warn").mockImplementation(() => {});

let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });
const quoteFor = async (body: object = chat, headers = {}) => (await (await t.post(body, headers)).json()) as PaymentRequired;
const paid = async (body: object = chat, opts = {}) => t.post(body, { "payment-signature": await sign(await quoteFor(body), opts) });
const signerAddress = () => privateKeyToAccount(t.env.ROUTER_SIGNING_KEY).address;

describe("quotes", () => {
  it("returns a standard x402 v2 challenge", async () => {
    const res = await t.post(chat);
    expect(res.status).toBe(402);
    const body = (await res.json()) as PaymentRequired;
    expect(decodePaymentRequiredHeader(res.headers.get("payment-required")!)).toEqual(body);
    expect(body).toMatchObject({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:57073", payTo: PAY_TO, extra: { name: "USDC", version: "2" } }, { extra: { name: "USD₮0", version: "1" } }] });
    expect(body.extensions?.inkvellum).toMatchObject({ spreadBps: 800 });
    expect(t.upstream).not.toHaveBeenCalled();
  });
  it("has a minimum for wallet payments only, and prices larger calls normally", async () => {
    const small = await quoteFor();
    expect(small.accepts.map((a) => a.amount)).toEqual(["2000", "2000"]);
    expect(small.extensions?.inkvellum).toMatchObject({ maxAmountUsd: "0.002000" });
    expect(Number((small.extensions!.inkvellum as { maxFromBalanceUsd: string }).maxFromBalanceUsd)).toBeLessThan(0.0001);
    const large = await quoteFor({ ...chat, max_tokens: 50_000 });
    expect(Number(large.accepts[0]!.amount)).toBeGreaterThan(2000);
    expect((large.extensions!.inkvellum as { maxFromBalanceUsd: string }).maxFromBalanceUsd).toBe((Number(large.accepts[0]!.amount) / 1e6).toFixed(6));
    // One unit under the minimum still covers the model, but not the network fee.
    expect((await paid(chat, { amount: "1999" })).status).toBe(402);
    expect(t.upstream).not.toHaveBeenCalled();
    const receipt = JSON.parse((await paid()).headers.get("x-inference-receipt")!) as InferenceReceipt;
    expect(receipt.pricing.charged_usdc).toBe("0.002000");
  });
  it("lets the operator change or remove the minimum, and rejects a bad one", async () => {
    t = await setup({ MIN_CHARGE_USD: "0" });
    expect(Number((await quoteFor()).accepts[0]!.amount)).toBeLessThan(100);
    t = await setup({ MIN_CHARGE_USD: "0.01" });
    expect((await quoteFor()).accepts[0]!.amount).toBe("10000");
    await expect(setup({ MIN_CHARGE_USD: "-1" })).rejects.toThrow(/MIN_CHARGE_USD/);
  });
  it("listens on this computer only unless told otherwise", () => {
    expect(t.env.GATEWAY_HOST).toBe("127.0.0.1");
  });
  it("gives holders the 0% spread and caches the balance", async () => {
    const big = { ...chat, max_tokens: 50_000 };
    const normal = Number((await quoteFor(big)).accepts[0]!.amount);
    t.balances.vlm = 10_000n * 10n ** 18n;
    const holder = Number((await quoteFor(big, { "x-payer-address": payer.address })).accepts[0]!.amount);
    expect(normal / holder).toBeCloseTo(1.08, 3);
    await quoteFor(big, { "x-payer-address": payer.address });
    expect(t.client.readContract.mock.calls.filter(([a]) => a.address === VLM)).toHaveLength(1);
  });
  it("prices every field it sends to the provider, and refuses oversized labels", async () => {
    const tokens = async (message: object) => ((await quoteFor({ ...chat, messages: [message] })).extensions!.inkvellum as { boundTokens: { prompt: number } }).boundTokens.prompt;
    const base = await tokens({ role: "user", content: "hi" });
    expect(await tokens({ role: "user", content: "hi", name: "n1".repeat(100) })).toBeGreaterThan(base + 100);
    expect(await tokens({ role: "tool", content: "hi", tool_call_id: "n1".repeat(100) })).toBeGreaterThan(base + 100);
    for (const extra of [{ messages: [{ role: "user", content: "hi", name: "n".repeat(257) }] }, { stop: "n".repeat(257) }, { reasoning_effort: "n".repeat(257) }]) expect((await t.post({ ...chat, ...extra })).status).toBe(400);
  });
  it("does not quote a model that cannot answer", async () => {
    expect((await t.post({ ...chat, model: "inkvellum-private" })).status).toBe(503);
  });
  it("rejects bad requests before quoting", async () => {
    expect((await t.post("{")).status).toBe(400);
    expect((await t.post({ ...chat, model: "nope" })).status).toBe(404);
    expect((await t.post({ ...chat, messages: [] })).status).toBe(400);
    expect((await t.post({ ...chat, n: 3 })).status).toBe(400);
  });
});

describe("paid calls", () => {
  it.each([["USDC", 0], ["USD₮0", 1]])("verifies, answers, settles and signs a receipt (%s)", async (_n, asset) => {
    const order: string[] = [];
    t.facilitator.verify.mockImplementation(async () => (order.push("verify"), { isValid: true }));
    t.upstream.mockImplementation(async () => (order.push("upstream"), answer()));
    t.facilitator.settle.mockImplementation(async () => (order.push("settle"), { success: true, transaction: TX, network: "eip155:57073" }));
    const res = await paid(chat, { asset });
    expect(res.status).toBe(200);
    expect(order).toEqual(["verify", "upstream", "settle"]);
    expect(await res.json()).toMatchObject({ model: chat.model, choices: [{ message: { content: "hi" } }] });
    expect(decodePaymentResponseHeader(res.headers.get("payment-response")!)).toMatchObject({ success: true, transaction: TX });
    const receipt = JSON.parse(res.headers.get("x-inference-receipt")!) as InferenceReceipt;
    expect(receipt).toMatchObject({ payer: payer.address, tx_hash: TX, tier: "fast", tokens: { prompt: 12, completion: 5, total: 17 }, failover_attempts: 0, usage_source: "upstream" });
    expect((await verifyReceipt(receipt, signerAddress())).valid).toBe(true);
    expect(Number(receipt.pricing.charged_usdc)).toBeGreaterThanOrEqual(Number(receipt.pricing.metered_usdc));

    const lookup = await (await t.app.request(`/v1/receipts/${receipt.receipt_id}`)).json();
    expect(lookup).toEqual({ receipt, verification: { signature_valid: true, signer: signerAddress(), settlement: "confirmed" } });
    expect(await (await t.app.request("/v1/stats")).json()).toMatchObject({ calls: 1, tokens: 17, payers: 1 });
  });
  it("accepts the X-PAYMENT header name", async () => {
    expect((await t.post(chat, { "x-payment": await sign(await quoteFor()) })).status).toBe(200);
  });
  it("does not forward unknown fields that could cost extra", async () => {
    await paid({ ...chat, plugins: [{ id: "web" }] });
    expect(JSON.parse(t.upstream.mock.calls[0]![1]!.body as string)).not.toHaveProperty("plugins");
  });
  it("limits what OpenRouter may spend to what the caller pays, and leaves direct providers alone", async () => {
    t = await setup({ OPENROUTER_API_KEY: "k1", OPENAI_API_KEY: "o1" });
    t.upstream.mockImplementationOnce(async () => new Response("{}", { status: 404 }));
    await paid({ ...chat, model: "gpt-6.2-sol", provider: { max_price: { prompt: 99 } } });
    const [router, direct] = t.upstream.mock.calls.map((c) => JSON.parse(c[1]!.body as string));
    expect(router.provider).toEqual({ max_price: { prompt: 2.7, completion: 10.8 } });
    expect(direct).not.toHaveProperty("provider");
    expect(maxPrice({ input: 0.13, output: 0.59 }, 0)).toEqual({ prompt: 0.13, completion: 0.59 });
  });
  it("treats null as left out", async () => {
    const nulls = Object.fromEntries(["max_completion_tokens", "tools", "tool_choice", "parallel_tool_calls", "response_format", "reasoning_effort", "n", "stream", "temperature"].map((k) => [k, null]));
    const messages = [...chat.messages, { role: "assistant", content: "x", tool_calls: null }, { role: "user", content: "y" }];
    expect((await paid({ ...chat, ...nulls, messages })).status).toBe(200);
    const sent = JSON.parse(t.upstream.mock.calls[0]![1]!.body as string);
    expect(Object.values(sent)).not.toContain(null);
    expect(sent.messages[1]).toEqual({ role: "assistant", content: "x" });
    expect((await t.post({ ...chat, max_tokens: null })).status).toBe(402);
    expect((await t.post({ ...chat, messages: null })).status).toBe(400);
  });
  it("marks usage as estimated when the provider omits it", async () => {
    t.upstream.mockImplementation(async () => answer("hello there", null));
    expect(JSON.parse((await paid()).headers.get("x-inference-receipt")!).usage_source).toBe("estimated");
  });
});

describe("payment abuse", () => {
  const refused = async (res: Response, status = 402) => { expect(res.status).toBe(status); expect(t.upstream).not.toHaveBeenCalled(); };
  it("refuses underpayment", async () => refused(await paid(chat, { amount: "1" })));
  it("refuses payment to another address", async () => refused(await paid(chat, { to: VLM })));
  it("refuses an authorization that expires mid-call", async () => refused(await paid(chat, { seconds: 60 })));
  it("refuses garbage", async () => refused(await t.post(chat, { "payment-signature": "!!" })));
  it("refuses a forged signer", async () => {
    const payload = JSON.parse(Buffer.from(await sign(await quoteFor()), "base64").toString());
    payload.payload.authorization.from = VLM;
    await refused(await t.post(chat, { "payment-signature": Buffer.from(JSON.stringify(payload)).toString("base64") }));
  });
  it("ignores a holder address the payer does not control", async () => {
    t.client.readContract.mockImplementation(async (a) => ((a as { args?: string[] }).args?.[0] === PAY_TO ? 10n ** 30n : 0n));
    const big = { ...chat, max_tokens: 50_000 };
    const cheap = await quoteFor(big, { "x-payer-address": PAY_TO });
    await refused(await t.post(big, { "payment-signature": await sign(cheap), "x-payer-address": PAY_TO }));
  });
  it("runs one call per payment, even when sent twice at once", async () => {
    const header = { "payment-signature": await sign(await quoteFor()) };
    const statuses = (await Promise.all([t.post(chat, header), t.post(chat, header)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect((await t.post(chat, header)).status).toBe(409);
    expect(t.upstream).toHaveBeenCalledTimes(1);
  });
  it("refuses parallel calls that together exceed the balance", async () => {
    const quote = await quoteFor();
    t.balances.stable = BigInt(quote.accepts[0]!.amount);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.upstream.mockImplementation(async () => (await gate, answer()));
    const first = t.post(chat, { "payment-signature": await sign(quote) });
    await vi.waitFor(() => expect(t.upstream).toHaveBeenCalled());
    expect((await t.post(chat, { "payment-signature": await sign(quote) })).status).toBe(402);
    release();
    expect((await first).status).toBe(200);
  });
  it("honours a facilitator rejection and lets the payment be retried", async () => {
    const header = { "payment-signature": await sign(await quoteFor()) };
    t.facilitator.verify.mockResolvedValueOnce({ isValid: false, invalidReason: "insufficient_funds" });
    await refused(await t.post(chat, header));
    expect((await t.post(chat, header)).status).toBe(200);
  });
});

describe("failure never charges", () => {
  it("fails over between keys and records it", async () => {
    t.upstream.mockResolvedValueOnce(new Response("{}", { status: 429 }));
    const res = await paid();
    expect(JSON.parse(res.headers.get("x-inference-receipt")!).failover_attempts).toBe(1);
  });
  it.each([["HTTP 500", () => new Response("{}", { status: 500 })], ["an error inside a 200", () => Response.json({ error: { message: "x" } })], ["no choices", () => Response.json({ choices: [] })]])(
    "returns 502 without settling on %s", async (_n, make) => {
      t.upstream.mockImplementation(async () => make());
      const header = { "payment-signature": await sign(await quoteFor()) };
      expect((await t.post(chat, header)).status).toBe(502);
      expect(t.facilitator.settle).not.toHaveBeenCalled();
      t.upstream.mockImplementation(async () => answer());
      expect((await t.post(chat, header)).status).toBe(200); // same signature still good
    });
  it("passes a provider's 400 through without failing over", async () => {
    t.upstream.mockImplementation(async () => Response.json({ error: { message: "bad tool" } }, { status: 400 }));
    expect((await paid()).status).toBe(400);
    expect(t.upstream).toHaveBeenCalledTimes(1);
    expect(t.facilitator.settle).not.toHaveBeenCalled();
  });
  it("withholds the answer if settlement fails", async () => {
    t.facilitator.settle.mockResolvedValue({ success: false, transaction: "", network: "eip155:57073" });
    const res = await paid();
    expect(res.status).toBe(402);
    expect(await res.text()).not.toContain('"hi"');
  });
  it("finds a transfer that landed after the facilitator timed out", async () => {
    t.facilitator.settle.mockRejectedValue(new Error("timeout"));
    const header = await sign(await quoteFor());
    land(t, header);
    expect(JSON.parse((await t.post(chat, { "payment-signature": header })).headers.get("x-inference-receipt")!).tx_hash).toBe(TX);
  });
  it.each([["someone else", { to: VLM }], ["us, but for less", { value: 1n }]])("is not fooled by the same nonce spent on a transfer to %s", async (_n, over) => {
    t.facilitator.settle.mockRejectedValue(new Error("authorization is used"));
    const header = await sign(await quoteFor());
    land(t, header, over);
    const res = await t.post(chat, { "payment-signature": header });
    expect(res.status).toBe(402);
    expect(res.headers.get("x-inference-receipt")).toBeNull();
    expect(await res.text()).not.toContain('"hi"');
  });
  it("answers once for a payment that confirmed late, even close to its expiry", async () => {
    t.facilitator.settle.mockRejectedValue(new Error("timeout"));
    const header = { "payment-signature": await sign(await quoteFor()) };
    const first = await t.post(chat, header);
    expect(await first.json()).toMatchObject({ error: expect.stringContaining("send the same payment again"), extensions: { inkvellum: { paymentMayLand: true } } });
    t.facilitator.verify.mockResolvedValue({ isValid: false, invalidReason: "authorization is used" });
    land(t, header["payment-signature"]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 400_000 });
    try {
      t.upstream.mockImplementationOnce(async () => Response.json({ error: { message: "bad tool" } }, { status: 400 }));
      expect(await (await t.post(chat, header)).text()).toContain("has not been used");
      expect((await t.post(chat, header)).status).toBe(200);
      expect((await t.post(chat, header)).status).toBe(409);
    } finally { vi.useRealTimers(); }
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
  });
  it("still answers if the database fails after the money moved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.store, "markPayment").mockRejectedValue(new Error("db down"));
    const res = await paid();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-inference-receipt")).toContain(TX);
  });
  it("stops a wallet that keeps taking its money away, but not one hit by our own outage", async () => {
    t.facilitator.settle.mockResolvedValue({ success: false, transaction: "", network: "eip155:57073" });
    for (let i = 0; i < 4; i++) expect((await paid()).status).toBe(402);
    t.balances.stable = 1n;
    for (let i = 0; i < 3; i++) expect((await paid()).status).toBe(402);
    expect((await paid()).status).toBe(403);
    expect(t.upstream).toHaveBeenCalledTimes(7);
  });
  it("survives an idle database connection dropping", async () => {
    const pool = createPool("postgres://x@127.0.0.1:1/x");
    expect(() => pool.emit("error", new Error("terminated"), {} as never)).not.toThrow();
    await pool.end();
  });
  it("returns 503 when no facilitator answers", async () => {
    t.facilitator.verify.mockRejectedValue(new Error("down"));
    expect((await paid()).status).toBe(503);
    expect(t.upstream).not.toHaveBeenCalled();
  });
});

describe("streaming", () => {
  const body = { ...chat, stream: true };
  const delta = (content: string, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta: { content }, finish_reason }] });
  const usage = { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } };

  it("streams, then settles and appends the receipt", async () => {
    t.upstream.mockImplementation(async () => sse(delta("he"), delta("y", "stop"), usage, "[DONE]"));
    const res = await paid(body);
    const text = await res.text();
    const receipt = JSON.parse(/^: x-inference-receipt (.+)$/m.exec(text)![1]!) as InferenceReceipt;
    expect(receipt.receipt_id).toBe(res.headers.get("x-receipt-id"));
    expect(receipt.tokens).toEqual({ prompt: 9, completion: 2, total: 11 });
    expect((await verifyReceipt(receipt, signerAddress())).valid).toBe(true);
    expect(text).not.toContain('"usage"'); // the caller did not ask for it
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });
  it.each([["a provider error", [delta("he"), { error: { message: "boom" } }]], ["a truncated stream", [delta("he")]]])("returns the money as prepaid balance after %s", async (_n, events) => {
    t.upstream.mockImplementation(async () => sse(...events));
    const header = { "payment-signature": await sign(await quoteFor(body)) };
    const text = await (await t.post(body, header)).text();
    expect(text).toContain("$0.002000 you paid was added to your prepaid balance");
    expect(text).not.toContain("x-inference-receipt");
    expect(await t.store.creditBalance(payer.address)).toBe(2_000n);
    expect((await t.post(body, header)).status).toBe(409); // refunded once, and the payment is spent
    expect(await t.store.creditBalance(payer.address)).toBe(2_000n);
  });
  it("says so when the money could not be returned", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.store, "deposit").mockRejectedValue(new Error("db down"));
    t.upstream.mockImplementation(async () => sse(delta("he")));
    expect(await (await paid(body)).text()).toContain(`(${TX}) could not be returned`);
  });
  it("does not charge when no provider starts answering", async () => {
    t.upstream.mockImplementation(async () => sse({ error: { message: "overloaded" } }));
    expect((await paid(body)).status).toBe(502);
    expect(t.facilitator.settle).not.toHaveBeenCalled();
  });
  it("fails over when the first event is an error", async () => {
    t.upstream.mockResolvedValueOnce(sse({ error: { message: "overloaded" } })).mockResolvedValueOnce(sse(delta("ok", "stop"), usage));
    expect(await (await paid(body)).text()).toContain('"failover_attempts":1');
  });
  it("still settles if the reader hangs up", async () => {
    t.upstream.mockImplementation(async () => sse(delta("he"), delta("y", "stop"), usage));
    await (await paid(body)).body!.cancel();
    await vi.waitFor(() => expect(t.facilitator.settle).toHaveBeenCalledTimes(1));
  });
  it("sends nothing, and hangs up on the provider, when the money cannot be collected", async () => {
    t.upstream.mockImplementation(async () => sse(delta("SECRET", "stop"), usage));
    t.facilitator.settle.mockResolvedValue({ success: false, transaction: "", network: "eip155:57073" });
    t.balances.stable = 1n; // they moved the money
    for (let i = 0; i < 3; i++) {
      const res = await paid(body);
      expect(res.status).toBe(402);
      expect(await res.text()).not.toContain("SECRET");
      expect((t.upstream.mock.calls[i]![1]!.signal as AbortSignal).aborted).toBe(true);
    }
    expect((await paid(body)).status).toBe(403);
  });
  it("collects before the first word is sent", async () => {
    let collected!: () => void;
    t.facilitator.settle.mockImplementation(() => new Promise((r) => (collected = () => r({ success: true, transaction: TX, network: "eip155:57073" }))));
    t.upstream.mockImplementation(async () => sse(delta("hey", "stop"), usage));
    let answered = false;
    const res = paid(body).then((r) => ((answered = true), r));
    await vi.waitFor(() => expect(t.facilitator.settle).toHaveBeenCalled());
    expect(answered).toBe(false);
    collected();
    expect(await (await res).text()).toContain("hey");
  });
  it("answers a payment that landed late when it is sent again", async () => {
    t.upstream.mockImplementation(async () => sse(delta("hey", "stop"), usage));
    const header = await sign(await quoteFor(body));
    t.facilitator.settle.mockRejectedValueOnce(new Error("timed out"));
    expect((await t.post(body, { "PAYMENT-SIGNATURE": header })).status).toBe(402);
    land(t, header);
    t.facilitator.verify.mockResolvedValue({ isValid: false, invalidReason: "nonce used" });
    expect(await (await t.post(body, { "PAYMENT-SIGNATURE": header })).text()).toContain("x-inference-receipt");
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
  });
  it("does not charge when the provider reports a failure on a choice", async () => {
    const failed = { index: 0, finish_reason: "error", error: { code: 502, message: "Provider disconnected" } };
    t.upstream.mockImplementation(async () => sse(delta("he"), { choices: [{ ...failed, delta: { content: "" } }] }, usage, "[DONE]"));
    expect(await (await paid(body)).text()).toContain("added to your prepaid balance");
    t.facilitator.settle.mockClear();
    t.upstream.mockImplementation(async () => Response.json({ choices: [{ ...failed, message: { role: "assistant", content: "" } }], usage: usage.usage }));
    expect((await paid(chat)).status).toBe(502);
    t.upstream.mockImplementation(async () => Response.json({ choices: [{ index: 0, finish_reason: "error", message: { role: "assistant", content: "" } }] }));
    expect((await paid(chat)).status).toBe(502);
    expect(t.facilitator.settle).not.toHaveBeenCalled();
    t.upstream.mockResolvedValueOnce(Response.json({ choices: [failed] })).mockImplementation(async () => answer());
    expect((await paid(chat)).status).toBe(200); // the next provider answered
  });
});

describe("prepaid balance", () => {
  const raw = JSON.stringify(chat);
  const auth = async (body = raw, issuedAt = Date.now(), nonce = "nonce-0001") =>
    Buffer.from(JSON.stringify({ address: payer.address, issuedAt, nonce, signature: await payer.signMessage({ message: creditMessage(body, issuedAt, nonce) }) })).toString("base64");

  it("spends only the metered cost, once", async () => {
    await t.store.deposit("d", payer.address, 1_000_000n, "topup");
    const header = { "x-credit-authorization": await auth() };
    const res = await t.post(raw, header);
    const receipt = JSON.parse(res.headers.get("x-inference-receipt")!) as InferenceReceipt;
    expect(receipt).toMatchObject({ settlement: "credit", tx_hash: null });
    expect(await t.store.creditBalance(payer.address)).toBe(1_000_000n - BigInt(Math.round(Number(receipt.pricing.charged_usdc) * 1e6)));
    expect((await t.post(raw, header)).status).toBe(409);
  });
  it("refunds in full when the call fails", async () => {
    await t.store.deposit("d", payer.address, 1_000_000n, "topup");
    t.upstream.mockImplementation(async () => new Response("{}", { status: 500 }));
    expect((await t.post(raw, { "x-credit-authorization": await auth() })).status).toBe(502);
    expect(await t.store.creditBalance(payer.address)).toBe(1_000_000n);
  });
  it("needs a fresh signature over this exact body, and a balance", async () => {
    expect((await t.post(raw, { "x-credit-authorization": await auth("other") })).status).toBe(401);
    expect((await t.post(raw, { "x-credit-authorization": await auth(raw, Date.now() - 600_000) })).status).toBe(401);
    expect((await t.post(raw, { "x-credit-authorization": await auth() })).status).toBe(402);
  });
  it("goes before x402, which takes over when the balance runs out", async () => {
    const both = async (nonce: string) => ({ "x-credit-authorization": await auth(raw, Date.now(), nonce), "payment-signature": await sign(await quoteFor()) });
    await t.store.deposit("d", payer.address, BigInt(Math.round(Number(((await quoteFor()).extensions!.inkvellum as { maxFromBalanceUsd: string }).maxFromBalanceUsd) * 1e6)), "topup");
    expect(JSON.parse((await t.post(raw, await both("nonce-0001"))).headers.get("x-inference-receipt")!).settlement).toBe("credit");
    expect(t.facilitator.settle).not.toHaveBeenCalled();
    expect(JSON.parse((await t.post(raw, await both("nonce-0002"))).headers.get("x-inference-receipt")!).settlement).toBe("x402");
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
  });
});

describe("discovery and pricing", () => {
  it("lists its models and service metadata", async () => {
    const models = (await (await t.app.request("/v1/models")).json()) as { data: { tier: string; available: boolean }[] };
    expect(new Set(models.data.map((m) => m.tier))).toEqual(new Set(["frontier", "fast"]));
    expect(await (await t.app.request("/.well-known/x402.json")).json()).toMatchObject({ payTo: PAY_TO, receiptSigner: signerAddress() });
    expect(await (await t.app.request("/health")).json()).toMatchObject({ status: "ok", payments: "enabled" });
  });
  it("reads provider overrides at their highest rate", () => {
    expect(toPricing({ prompt: 1.5e-7, completion: 6e-7, overrides: [{ prompt: 3e-7, completion: 1.2e-6 }, { min_prompt_tokens: 100, prompt: 5e-7, completion: 2e-6 }] }))
      .toEqual({ input: 0.3, output: 1.2, longContext: { minPromptTokens: 100, input: 0.5, output: 2 } });
  });
  it("never prices a model below its minimum, and follows the feed above it", async () => {
    const feed = vi.fn<typeof fetch>();
    const catalog = new Catalog(t.env, feed);
    const kimi = () => catalog.find("kimi-k3.1-pro")!.pricing;
    const listed = (prompt: string, completion: string) => feed.mockResolvedValueOnce(Response.json({ data: [{ id: "moonshotai/kimi-k3.1-pro", pricing: { prompt, completion } }] }));
    listed("0.0000003", "0.000008");
    await catalog.refresh();
    expect(kimi()).toEqual({ input: 2, output: 10 });
    listed("0.000003", "0.000012");
    await catalog.refresh();
    expect(kimi()).toEqual({ input: 3, output: 12 });
  });
  it("adds the cache-write surcharge only for models that cache by themselves", () => {
    const remote = { prompt: 2e-6, completion: 1e-5, input_cache_write: 2.5e-6, overrides: [{ min_prompt_tokens: 100, prompt: 4e-6, completion: 1.5e-5, input_cache_write: 5e-6 }] };
    expect(toPricing(remote, true)).toEqual({ input: 2.5, output: 10, longContext: { minPromptTokens: 100, input: 5, output: 15 } });
    expect(toPricing(remote)).toEqual({ input: 2, output: 10, longContext: { minPromptTokens: 100, input: 4, output: 15 } });
  });
  it("refuses payments when unconfigured, and will not start that way in production", async () => {
    t = await setup({ PAY_TO_ADDRESS: "" });
    expect((await paid()).status).toBe(503);
    await expect(setup({ PAY_TO_ADDRESS: "", NODE_ENV: "production" })).rejects.toThrow(/PAY_TO_ADDRESS/);
  });
});
