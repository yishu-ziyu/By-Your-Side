import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { hedgeAfter, thinkingProfile } from "../../../shared/model-capabilities.js";
import { listEndpoint, listHeaders, newLiveModels, readLiveModels, requestLiveModels, withLiveModels } from "./live-models.js";

const kimi = (id: string, extra: object = {}) => ({
  id, object: "model", type: "model", display_name: id.toUpperCase(), context_length: 1_048_576, supports_reasoning: true,
  think_efforts: { support: true, valid_efforts: ["low", "high", "max"] }, modalities: { input: ["text", "image", "video"], output: ["text"] },
  reasoning: { type: "only", effort: { valid: ["low", "high", "max"] } }, ...extra,
});

const bundledModels = (provider: string) => builtinModels().getModels(provider);

const afterReload = (value: unknown) => readLiveModels(JSON.parse(JSON.stringify(value)));

async function answering<T>(body: unknown, status: number, run: (seen: { url: string; headers: Headers }[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const seen: { url: string; headers: Headers }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: input instanceof Request ? input.url : input.toString(), headers: new Headers(init?.headers) });

    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

  try { return await run(seen); } finally { globalThis.fetch = original; }
}

test("a model released after this build shows up with its real abilities", async () => {
  const bundled = bundledModels("kimi-coding");
  const live = await answering({ data: [kimi("kimi-for-coding"), kimi("k3"), kimi("k9-flash")] }, 200, async (seen) => {
    const models = await requestLiveModels(bundled, { apiKey: "fixture" }, AbortSignal.timeout(1_000));
    assert.equal(seen[0]?.url, "https://api.kimi.com/coding/v1/models");
    assert.equal(seen[0]?.headers.get("authorization"), "Bearer fixture");

    return models;
  });
  assert.deepEqual(live?.map((model) => model.id), ["k9-flash"]);

  const merged = withLiveModels(bundled, afterReload(live));
  const ids = merged.map((model) => model.id);
  assert.ok(ids.indexOf("k9-flash") > ids.indexOf("k3") && ids.indexOf("k9-flash") < ids.indexOf("kimi-for-coding"), "it sits next to its family");
  const model = merged.find((item) => item.id === "k9-flash")!;
  assert.deepEqual(thinkingProfile(model).levels, ["low", "high", "max"]);
  assert.deepEqual(model.input, ["text", "image"]);
  assert.equal(model.contextWindow, 1_048_576);
  assert.equal(model.name, "K9-FLASH");
  assert.equal(hedgeAfter(model), 0, "no spare request where only one may run at a time");
});

test("models shipped with the build keep their measured details and are never dropped", () => {
  const bundled = bundledModels("kimi-coding");
  const merged = withLiveModels(bundled, afterReload([{ id: "kimi-for-coding", contextWindow: 1 }, { id: "k9" }]));
  assert.equal(merged.length, bundled.length + 1);
  for (const model of bundled) assert.equal(merged.find((item) => item.id === model.id), model);
});

test("a failed or empty answer is an error, not an empty list", async () => {
  const bundled = bundledModels("kimi-coding");
  const ask = (access: { apiKey: string } | undefined) => requestLiveModels(bundled, access, AbortSignal.timeout(1_000));
  await answering({}, 401, () => assert.rejects(ask({ apiKey: "fixture" }), /401/));
  await answering({ data: [] }, 200, () => assert.rejects(ask({ apiKey: "fixture" })));
  await answering({ data: [kimi("k9")] }, 200, async (seen) => {
    await assert.rejects(ask(undefined));
    assert.equal(seen.length, 0, "nothing is sent without a login");
  });
});

test("only chat models are offered, and each speaks the API its provider names", () => {
  const bundled = bundledModels("opencode");
  const row = (id: string, type: string, recommended_api: string, output = ["text"]) => ({ id, type, recommended_api, name: id, modalities: { input: ["text", "image/png"], output }, capabilities: { reasoning: { supported: true, effort: ["low", "high"] } }, limit: { context: 300_000 } });
  const live = newLiveModels({ data: [
    row("claude-nova-9", "chat", "messages"), row("gpt-99", "chat", "responses"), row("zeta-1", "chat", "chat-completions"),
    row("jev-99", "decision", "systemone"), row("wan-99", "video", "videos", ["video"]), row("some-embedding-9", "embedding", "embeddings"),
  ] }, bundled);
  assert.deepEqual(live.map((model) => model.id), ["claude-nova-9", "gpt-99", "zeta-1"]);
  const merged = withLiveModels(bundled, afterReload(live));
  const api = (id: string) => merged.find((model) => model.id === id)?.api;
  assert.deepEqual([api("claude-nova-9"), api("gpt-99"), api("zeta-1")], ["anthropic-messages", "openai-responses", "openai-completions"]);
  const claude = merged.find((model) => model.id === "claude-nova-9");
  assert.equal(claude?.contextWindow, 300_000);
  assert.deepEqual(claude?.input, ["text", "image"]);
  assert.equal(merged[0]?.id, bundled[0]?.id, "the default choice stays");
});

test("a list with ids only adds plain text models without guessing thinking levels", () => {
  const bundled = bundledModels("zai-coding-cn");
  const live = newLiveModels({ data: [{ id: "glm-99", object: "model" }, { id: "embedding-3", object: "model" }] }, bundled);
  assert.deepEqual(live, [{ id: "glm-99" }]);
  const model = withLiveModels(bundled, afterReload(live)).find((item) => item.id === "glm-99");
  assert.equal(model?.reasoning, false);
  assert.deepEqual(model?.input, ["text"]);
});

test("a model without a stated limit is not given a relative's long context", () => {
  const bundled = bundledModels("zai-coding-cn");
  const merged = withLiveModels(bundled, newLiveModels({ data: [{ id: "glm-99" }, { id: "hosted-1", providers: [{ context_length: 64_000 }, { context_length: 32_000 }] }] }, bundled));
  const context = (id: string) => merged.find((item) => item.id === id)?.contextWindow;
  assert.equal(context("glm-99"), 128_000);
  assert.equal(context("hosted-1"), 32_000);
});

test("stated abilities and limits are read from each provider's own format", () => {
  const rows = (provider: string, data: object[]) => { const bundled = bundledModels(provider); const merged = withLiveModels(bundled, afterReload(newLiveModels({ data }, bundled))); return (id: string) => merged.find((item) => item.id === id); };
  const claude = rows("anthropic", [{ id: "claude-opus-99", type: "model", max_input_tokens: 1_000_000, max_tokens: 9_000, capabilities: { image_input: { supported: true }, effort: { supported: true, low: { supported: true }, high: { supported: true }, xhigh: { supported: false } } } }])("claude-opus-99")!;
  assert.deepEqual([claude.contextWindow, claude.maxTokens, claude.input], [1_000_000, 9_000, ["text", "image"]]);
  assert.deepEqual(thinkingProfile(claude).levels, ["low", "high"]);
  const mistral = rows("mistral", [{ id: "mistral-large-99", type: "base", max_context_length: 131_072, capabilities: { completion_chat: true, vision: true } }, { id: "mistral-x-99", type: "base", capabilities: { completion_chat: false } }]);
  assert.deepEqual([mistral("mistral-large-99")?.contextWindow, mistral("mistral-large-99")?.input], [131_072, ["text", "image"]]);
  assert.equal(mistral("mistral-x-99"), undefined);
  const groq = rows("groq", [{ id: "llama-99", context_window: 131_072, max_completion_tokens: 8_192 }, { id: "canopylabs/orpheus-v9" }, { id: "whisper-99" }]);
  assert.equal(groq("llama-99")?.maxTokens, 8_192, "a real reply never asks for more than the provider allows");
  assert.equal(groq("canopylabs/orpheus-v9"), undefined);
  const optional = rows("huggingface", [{ id: "lab/thinks-99", reasoning: { mandatory: false, supported_efforts: ["low", "high"] } }, { id: "lab/flag-99", supports_chat: false }]);
  assert.deepEqual(thinkingProfile(optional("lab/thinks-99")!).levels, ["off", "low", "high"]);
  assert.equal(optional("lab/flag-99"), undefined);
});

test("each provider family is asked at its own address with its own header", () => {
  const at = (api: Api, baseUrl: string) => listEndpoint([{ api, baseUrl } as Model<Api>]);
  assert.equal(at("anthropic-messages", "https://api.minimaxi.com/anthropic")?.url, "https://api.minimaxi.com/anthropic/v1/models?limit=1000");
  assert.equal(at("google-generative-ai", "https://generativelanguage.googleapis.com/v1beta/")?.url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
  assert.equal(at("mistral-conversations", "https://api.mistral.ai")?.url, "https://api.mistral.ai/v1/models");
  assert.equal(at("openai-completions", "https://gateway.example/{ACCOUNT}/v1"), undefined);
  assert.equal(listHeaders("google-generative-ai", "k", undefined)["x-goog-api-key"], "k");
  assert.equal(listHeaders("anthropic-messages", "k", { "x-drop": null })["x-api-key"], "k");
  assert.deepEqual(newLiveModels({ models: [
    { name: "models/gemini-99-flash", displayName: "Gemini 99 Flash", inputTokenLimit: 1_000, supportedGenerationMethods: ["generateContent"] },
    { name: "models/aqa", supportedGenerationMethods: ["generateAnswer"] },
  ] }, []), [{ id: "gemini-99-flash", name: "Gemini 99 Flash", contextWindow: 1_000 }]);
});

test("MiniMax DeepSeek-Flash from an id-only Anthropic list keeps measured adaptive thinking levels and vision", async () => {
  const { customCatalogListing } = await import("./shared.js");
  for (const provider of ["minimax-cn", "minimax"] as const) {
    const bundled = bundledModels(provider);
    const live = newLiveModels({ data: [{ id: "DeepSeek-Flash", type: "model" }, { id: "MiniMax-M2.5", type: "model" }] }, bundled);
    const merged = withLiveModels(bundled, afterReload(live));
    const deepseek = merged.find((item) => item.id === "DeepSeek-Flash")!;
    assert.ok(deepseek, `${provider}/DeepSeek-Flash should be present`);
    assert.deepEqual(thinkingProfile(deepseek), {
      levels: ["low", "medium", "high", "xhigh", "max"],
      canDisable: false,
      image: true,
      start: undefined,
    });
    assert.equal(deepseek.contextWindow, 400_000);
    assert.equal((deepseek.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking, true);

    const legacy = merged.find((item) => item.id === "MiniMax-M2.5")!;
    assert.equal(legacy.reasoning, false);
    assert.deepEqual(thinkingProfile(legacy).levels, ["off"]);
  }

  const viaSupportedObjects = customCatalogListing({
    id: "gateway/deepseek-r",
    reasoning: true,
    supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "max" }],
  });
  assert.deepEqual(viaSupportedObjects?.thinking, ["low", "high", "max"]);
});
