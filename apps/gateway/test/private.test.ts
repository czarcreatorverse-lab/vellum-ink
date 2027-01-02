import type { CatalogResponse, InferenceReceipt } from "@inkvellum/config";
import type { PaymentRequired } from "@x402/core/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadEnv } from "../src/env";
import { routesFor } from "../src/upstream";
import { answer, chat, setup, sign, sse } from "./helpers";

const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

const KEY = "tee-test-key";
const TEE = {
  PRIVATE_BASE_URL: "https://cloud-api.near.ai/v1/", PRIVATE_API_KEY: ` ${KEY}\n`, PRIVATE_MODEL: "z-ai/glm-5.3-flash",
  PRIVATE_INPUT_USD_PER_1M: "0.08", PRIVATE_OUTPUT_USD_PER_1M: "0.5", PRIVATE_CONTEXT_LENGTH: "1048576",
};
const body = { ...chat, model: "inkvellum-private" };

let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { warn.mockClear(); t = await setup(TEE); });
const listed = async () => ((await (await t.app.request("/v1/models")).json()) as CatalogResponse).data.filter((m) => m.tier === "private");
const services = async () => ((await (await t.app.request("/.well-known/x402.json")).json()) as { resources: { models: string[] }[] }).resources[0]!.models;
const paid = async (request: object) => t.post(request, { "payment-signature": await sign((await (await t.post(request)).json()) as PaymentRequired) });

describe("private TEE model", () => {
  it("is listed with its settings, and has a route, once configured", async () => {
    expect(await listed()).toMatchObject([{
      id: "inkvellum-private", name: "z-ai/glm-5.3-flash", tier: "private", available: true, context_length: 1_048_576, pricing: { wholesale: { input: 0.08, output: 0.5 } },
    }]);
    expect(await services()).toContain("inkvellum-private");
    expect(routesFor(t.env, t.catalog.find("inkvellum-private")!)).toEqual([{ baseUrl: "https://cloud-api.near.ai/v1", apiKey: KEY, model: "z-ai/glm-5.3-flash", tokenField: "max_tokens" }]);
  });
  it.each([["nothing", {}], ["only the address", { PRIVATE_BASE_URL: TEE.PRIVATE_BASE_URL }], ["only the model", { PRIVATE_MODEL: TEE.PRIVATE_MODEL }], ["blank values", { PRIVATE_BASE_URL: "", PRIVATE_MODEL: " " }]])("stays hidden with %s set", async (_n, env) => {
    t = await setup(env);
    expect(await listed()).toEqual([]);
    expect(await services()).not.toContain("inkvellum-private");
    expect(routesFor(t.env, t.catalog.find("inkvellum-private")!)).toEqual([]);
    expect((await t.post(body)).status).toBe(503);
  });
  it("sends the key and the provider's model name, and charges for the answer", async () => {
    const res = await paid(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ model: "inkvellum-private" });
    const [url, init] = t.upstream.mock.calls[0]!;
    expect(url).toBe("https://cloud-api.near.ai/v1/chat/completions");
    expect(init!.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    const sent = JSON.parse(init!.body as string);
    expect(sent).toMatchObject({ model: "z-ai/glm-5.3-flash", max_tokens: 50 });
    expect(sent).not.toHaveProperty("provider"); // an OpenRouter field
    expect((JSON.parse(res.headers.get("x-inference-receipt")!) as InferenceReceipt).tier).toBe("private");
  });
  it("streams", async () => {
    t.upstream.mockImplementation(async () => sse({ choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } }, "[DONE]"));
    const text = await (await paid({ ...body, stream: true })).text();
    expect(JSON.parse(t.upstream.mock.calls[0]![1]!.body as string)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(text).toContain('"content":"hi"');
    expect(text).toContain("x-inference-receipt");
    expect(t.facilitator.settle).toHaveBeenCalledTimes(1);
  });
  it.each([400, 401, 402, 403, 404, 429, 500, 503].flatMap((status) => [[status, false], [status, true]] as const))("never charges when the provider answers %i (stream: %s)", async (status, stream) => {
    t.upstream.mockImplementation(async () => Response.json({ error: { message: "no" } }, { status }));
    const res = await paid({ ...body, stream });
    expect(res.status).toBe(status === 400 ? 400 : 502);
    expect(t.facilitator.settle).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY);
  });
  it("keeps a malformed key from any provider out of the logs", async () => {
    t = await setup({ OPENROUTER_API_KEY: "router\nkey" });
    t.upstream.mockImplementation(async (_url, init) => { new Headers(init!.headers); return answer(); });
    expect((await paid(chat)).status).toBe(502);
    expect(JSON.stringify(warn.mock.calls)).toContain("[key]");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("router\\nkey");
  });
  it.each([
    ["PRIVATE_API_KEY", "tee-test\nkey"], ["PRIVATE_API_KEY", "Bearer tee-test-key"], ["PRIVATE_API_KEY", "“tee-test-key”"], ["PRIVATE_API_KEY", "<tee-test key>"],
    ["PRIVATE_BASE_URL", "tee-test"], ["PRIVATE_INPUT_USD_PER_1M", "$tee-test"], ["PRIVATE_CONTEXT_LENGTH", "tee-test"],
  ])("hides only the private model when %s is %j, without repeating the value", async (name, bad) => {
    t = await setup({ ...TEE, [name]: bad });
    expect(await listed()).toEqual([]);
    expect((await t.post(body)).status).toBe(503);
    expect((await paid(chat)).status).toBe(200);
    const said = JSON.stringify(warn.mock.calls);
    expect(said).toContain(name);
    expect(said).not.toContain("tee-test");
  });
  it("still refuses to start on a mistake in any other setting", () => {
    expect(() => loadEnv({ ...TEE, PRIVATE_API_KEY: "a b", PAY_TO_ADDRESS: "nope" })).toThrow("PAY_TO_ADDRESS");
  });
  it("says what is missing from a half-finished setup", () => {
    loadEnv({ PRIVATE_MODEL: "m" });
    loadEnv({ PRIVATE_MODEL: "m", PRIVATE_BASE_URL: "https://tee.example/v1" });
    const said = JSON.stringify(warn.mock.calls);
    expect(said).toContain("both PRIVATE_BASE_URL and PRIVATE_MODEL");
    expect(said).toContain("PRIVATE_API_KEY is not set");
  });
});
