import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { customCatalogListing, fetchCustomCatalog, OPENDESIGN_BASE_URL, OPENDESIGN_EFFORT, readCustomCatalog, resolveOpenDesignListings } from "./shared.js";
import { displayName, providerLabel } from "../sidepanel/models.js";
import { readEffortChoices } from "../sidepanel/model-menu.js";
import { modelConfig, optionConfig, readConnectionChecks, readConnections, rememberConnections } from "../shared/connections.js";
import { hedgeAfter, thinkingProfile } from "../../../shared/model-capabilities.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as {
  build: (options: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }>;
};

async function loadModelRuntime(): Promise<typeof import("./model-runtime.js")> {
  const pi = path.join(root, "node_modules/@earendil-works");
  const shims = path.join(root, "extension/src/inproc/shims");
  const out = await build({
    absWorkingDir: path.join(root, "extension"),
    entryPoints: [path.join(root, "extension/src/inproc/model-runtime.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    define: { "process.env": "{}" },
    alias: {
      "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"),
      "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist"),
      ws: path.join(shims, "ws.ts"),
      "node:crypto": path.join(shims, "node-crypto.ts"),
      "node:fs": path.join(shims, "node-fs.ts"),
      "node:fs/promises": path.join(shims, "node-fs.ts"),
      fs: path.join(shims, "node-fs.ts"),
      "fs/promises": path.join(shims, "node-fs.ts"),
      "node:path": path.join(shims, "node-path.ts"),
      "node:os": path.join(shims, "node-os.ts"),
      "node:http": path.join(shims, "node-http.ts"),
    },
  });
  const encoded = Buffer.from(out.outputFiles[0]!.text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

test("readCustomCatalog preserves friendly name and reasoning flag while supporting legacy entries", () => {
  const parsed = readCustomCatalog({
    baseUrl: "http://127.0.0.1:3425/v1",
    models: [
      { id: "qoder-cn/jmodel", name: "Step-5 · Qoder CN", contextWindow: 1_000_000, images: true, reasoning: true, thinking: ["low", "high"] },
      { id: "legacy-model", images: true },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.models.length, 2);
  assert.equal(parsed.models[0]?.name, "Step-5 · Qoder CN");
  assert.equal(parsed.models[0]?.reasoning, true);
  assert.equal(parsed.models[1]?.id, "legacy-model");
  assert.equal(parsed.models[1]?.images, true);
  assert.equal(parsed.models[1]?.name, undefined);
});

test("fetchCustomCatalog normalizes trailing slash and parses magpie_label and reasoning flag", async () => {
  const originalFetch = globalThis.fetch;
  let seenUrl = "";
  globalThis.fetch = (async (input: string | URL | Request) => {
    seenUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(JSON.stringify({
      data: [
        {
          id: "qoder-cn/jmodel",
          display_name: "Step-5",
          magpie_label: "Step-5 · Qoder CN",
          context_length: 1_000_000,
          modalities: { input: ["text", "image"] },
          reasoning: true,
          reasoning_levels: ["low", "medium", "high"],
        },
        {
          id: "trae-cn/mimo-v2.6-pro-max",
          display_name: "MiMo-V2.6-Pro (Max)",
          magpie_label: "MiMo-V2.6-Pro (Max) · Trae CN",
          context_window: 981_504,
          modalities: { input: ["text", "image"] },
          reasoning: true,
          reasoning_levels: [],
        },
        {
          id: "plain/model",
          display_name: "plain/model",
        },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    const catalog = await fetchCustomCatalog("http://127.0.0.1:3425/v1/", "");
    assert.equal(seenUrl, "http://127.0.0.1:3425/v1/models");
    assert.equal(catalog.baseUrl, "http://127.0.0.1:3425/v1/");
    assert.equal(catalog.models.length, 3);
    assert.equal(catalog.models[0]?.name, "Step-5 · Qoder CN");
    assert.equal(catalog.models[0]?.images, true);
    assert.equal(catalog.models[1]?.name, "MiMo-V2.6-Pro (Max) · Trae CN");
    assert.equal(catalog.models[1]?.reasoning, true);
    assert.equal(catalog.models[2]?.name, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("customCatalogListing ignores blank names and prefers magpie_label over display_name", () => {
  const item = customCatalogListing({
    id: "opendesign/deepseek-v4.1-flash-1214",
    display_name: "DeepSeek V4.1 Flash 1214",
    magpie_label: "DeepSeek V4.1 Flash 1214 · OpenDesign",
  });
  assert.equal(item?.name, "DeepSeek V4.1 Flash 1214 · OpenDesign");

  const fallback = customCatalogListing({
    id: "custom-1",
    magpie_label: "   ",
    display_name: "Friendly Custom",
  });
  assert.equal(fallback?.name, "Friendly Custom");
});

test("sidepanel providerLabel maps stepfun to 阶跃星辰 and displayName keeps custom friendly label", () => {
  assert.equal(providerLabel("stepfun"), "阶跃星辰");
  assert.equal(displayName({ id: "custom/qoder-cn/jmodel", provider: "custom", modelId: "qoder-cn/jmodel", name: "Step-5 · Qoder CN" }), "Step-5 · Qoder CN");
});

test("customCatalogListing parses supports_reasoning, supported_parameters and architecture.input_modalities", () => {
  const kimi = customCatalogListing({
    id: "kimi-k3.2-flash",
    context_length: 1_048_000,
    supports_reasoning: true,
    supported_parameters: ["reasoning", "include_reasoning"],
    architecture: { input_modalities: ["text", "image", "video"], output_modalities: ["text"] },
    metadata: { reasoning_effort: "high" },
  });
  assert.deepEqual(kimi, {
    id: "kimi-k3.2-flash",
    contextWindow: 1_048_000,
    images: true,
    reasoning: true,
  });

  const viaParams = customCatalogListing({
    id: "deepseek-v4.1-flash-eco",
    context_length: 1_048_000,
    supported_parameters: ["reasoning"],
    architecture: { input_modalities: ["text"] },
  });
  assert.equal(viaParams?.reasoning, true);
  assert.equal(viaParams?.images, undefined);
});

test("resolveOpenDesignListings attaches verified effort levels and heals legacy stale cache", () => {
  const fallback = [
    { id: "deepseek-v4.1-flash-eco", contextWindow: 1_048_000, thinking: [...OPENDESIGN_EFFORT] },
    { id: "gpt-6-luna", contextWindow: 1_050_000, images: true, thinking: [...OPENDESIGN_EFFORT] },
  ];
  const fresh = resolveOpenDesignListings({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [
      { id: "kimi-k3.2-flash", contextWindow: 1_048_000, images: true, reasoning: true },
      { id: "claude-haiku-5.5", contextWindow: 1_000_000, images: true },
    ],
  }, fallback);
  assert.deepEqual(fresh[0]?.thinking, ["low", "high", "max"]);
  assert.equal(fresh[0]?.images, true);
  assert.equal(fresh[1]?.thinking, undefined);

  const stale = resolveOpenDesignListings({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [
      { id: "deepseek-v4.1-flash-eco", contextWindow: 1_048_000 },
      { id: "gpt-6-luna", contextWindow: 1_050_000 },
    ],
  }, fallback);
  assert.deepEqual(stale[0]?.thinking, ["low", "high", "max"]);
  assert.equal(stale[1]?.images, true);
});

test("customCatalogListing and readCustomCatalog parse and preserve provider maxTokens fields", () => {
  const fromCompletion = customCatalogListing({
    id: "kimi-k3.2-flash",
    context_length: 1_048_000,
    max_completion_tokens: 131_072,
    supports_reasoning: true,
  });
  assert.equal((fromCompletion as { maxTokens?: number } | undefined)?.maxTokens, 131_072);

  const fromTopProvider = customCatalogListing({
    id: "deepseek-v4.1-flash",
    context_length: 1_048_000,
    top_provider: { max_completion_tokens: 65_536 },
  });
  assert.equal((fromTopProvider as { maxTokens?: number } | undefined)?.maxTokens, 65_536);

  const fromLimit = customCatalogListing({
    id: "custom-limit",
    limit: { context: 200_000, output: 48_000 },
  });
  assert.equal(fromLimit?.contextWindow, 200_000);
  assert.equal((fromLimit as { maxTokens?: number } | undefined)?.maxTokens, 48_000);

  const roundTrip = readCustomCatalog({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [{ id: "kimi-k3.2-flash", contextWindow: 1_048_000, maxTokens: 131_072, reasoning: true }],
  });
  assert.equal((roundTrip?.models[0] as { maxTokens?: number } | undefined)?.maxTokens, 131_072);
});

test("createModelRuntime lifts hardcoded 16K cap for OpenDesign, reasoning custom/stepfun, and catalog maxTokens", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});

  runtime.applyOpenDesignCatalog({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [
      { id: "kimi-k3.2-flash", contextWindow: 1_048_000, images: true, reasoning: true },
      { id: "big-out", contextWindow: 1_048_000, maxTokens: 131_072, reasoning: true },
      { id: "tiny-ctx", contextWindow: 8_192, maxTokens: 32_768 },
    ],
  });

  const kimi = runtime.resolveModel({ provider: "opendesign", modelId: "kimi-k3.2-flash" });
  assert.ok(kimi.maxTokens >= 65_536, `expected opendesign kimi maxTokens >= 65536, got ${kimi.maxTokens}`);

  const big = runtime.resolveModel({ provider: "opendesign", modelId: "big-out" });
  assert.equal(big.maxTokens, 131_072);

  const tiny = runtime.resolveModel({ provider: "opendesign", modelId: "tiny-ctx" });
  assert.equal(tiny.maxTokens, 8_192);

  const stepfun = runtime.resolveModel({ provider: "stepfun", modelId: "step-3.7-flash" });
  assert.ok(stepfun.maxTokens >= 32_768, `expected stepfun reasoning maxTokens >= 32768, got ${stepfun.maxTokens}`);

  runtime.applyCustomCatalog({
    baseUrl: "http://127.0.0.1:3425/v1",
    models: [
      { id: "qoder-cn/jmodel", contextWindow: 1_000_000, reasoning: true },
      { id: "plain-small", contextWindow: 128_000 },
    ],
  });
  const customReasoning = runtime.resolveModel({ provider: "custom", modelId: "qoder-cn/jmodel", baseUrl: "http://127.0.0.1:3425/v1" });
  assert.ok(customReasoning.maxTokens >= 32_768, `expected custom reasoning maxTokens >= 32768, got ${customReasoning.maxTokens}`);

  const customPlain = runtime.resolveModel({ provider: "custom", modelId: "plain-small", baseUrl: "http://127.0.0.1:3425/v1" });
  assert.equal(customPlain.maxTokens, 16_384);
});

const RETIRED = { provider: "stepfun", modelId: "step-5-preview" };
const SERVED = { provider: "stepfun", modelId: "step-5" };

async function requestedModels(run: () => Promise<unknown>): Promise<{ model: string; body: string }[]> {
  const original = globalThis.fetch;
  const seen: { model: string; body: string }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = input instanceof Request ? await input.text() : String(init?.body);
    seen.push({ model: (JSON.parse(body) as { model: string }).model, body });
    const chunk = { id: "1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }] };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;

  try { await run(); } finally { globalThis.fetch = original; }

  return seen;
}

test("Step 5 keeps what the retired preview could do: images, the same three levels and the same starting level", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  const model = runtime.resolveModel(SERVED);
  assert.deepEqual(thinkingProfile(model), { levels: ["low", "medium", "high"], canDisable: false, image: true, start: "low" });
  assert.deepEqual([model.contextWindow, model.maxTokens, hedgeAfter(model)], [128_000, 32_768, 11_000]);
  assert.deepEqual(runtime.providerChoices().find((choice) => choice.id === "stepfun")?.models, ["step-3.7-flash", "step-3.5-flash-2603", "step-5"]);
});

test("main, fast, backup, a saved conversation and the speed test never request the retired Step 5 id", async () => {
  const { createModelRuntime, probeModel } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({ stepfun: { type: "api_key", key: "fixture" } });
  runtime.applyLiveModels({ stepfun: [{ id: "step-5-preview" }, { id: "step-9" }] });
  const port = runtime.createCoreModels(() => RETIRED, () => RETIRED, () => RETIRED);
  const models = [port.getModel("stepfun", "step-5-preview"), port.fastModel?.(), port.backupModel?.(), runtime.resolveModel(RETIRED)];
  assert.deepEqual(models.map((model) => model?.id), ["step-5", "step-5", "step-5", "step-5"]);
  assert.ok((await port.getAvailable("stepfun")).every((model) => model.id !== "step-5-preview"));

  const image = { role: "user" as const, content: [{ type: "text" as const, text: "看图" }, { type: "image" as const, data: "AAAA", mimeType: "image/png" }], timestamp: 1 };
  const sent = await requestedModels(async () => {
    for (const model of models) await port.completeSimple(model!, { messages: [image] }, { reasoning: "low" });
    await port.streamSimple(models[0]!, { messages: [image] }, { reasoning: "low" }).result();
    await probeModel(runtime, RETIRED, AbortSignal.timeout(5_000));
  });
  assert.deepEqual(sent.map((request) => request.model), Array.from({ length: 6 }, () => "step-5"));
  assert.ok(sent.slice(0, 5).every((request) => request.body.includes("image_url") && request.body.includes('"reasoning_effort":"low"')));
});

test("a refreshed list cannot bring the retired Step 5 id back, and still adds new models", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  runtime.applyLiveModels({ stepfun: [{ id: "step-5-preview" }, { id: "step-5" }, { id: "step-9" }] });
  const listed = runtime.providerChoices().find((choice) => choice.id === "stepfun")!.models;
  assert.deepEqual([...listed].sort(), ["step-3.5-flash-2603", "step-3.7-flash", "step-5", "step-9"]);
});

test("a custom service keeps requesting step-5-preview", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  const custom = { provider: "custom", modelId: "step-5-preview", baseUrl: "https://api.stepfun.com/v1" };
  assert.deepEqual(modelConfig(custom), custom);
  assert.equal(runtime.resolveModel(custom).id, "step-5-preview");
});

test("saved Step 5 preview choices read as step-5, show as unverified, and stay as stored", async () => {
  const stored = {
    inproc_model_config: RETIRED,
    "settings_connection:stepfun": { ...RETIRED, check: { state: "passed", modelId: "step-5-preview", credentialId: "c1" } },
    "inproc_cred:stepfun": { type: "api_key", key: "fixture", settingsVerificationId: "c1" },
  };
  const before = structuredClone(stored);
  assert.deepEqual(modelConfig(stored.inproc_model_config), SERVED);
  assert.deepEqual(optionConfig(JSON.stringify(RETIRED)), SERVED);
  assert.deepEqual(readConnections(stored).get("stepfun"), SERVED);
  assert.equal(readConnectionChecks(stored).has("stepfun"), false);
  await rememberConnections([modelConfig(stored.inproc_model_config)], readConnections(stored));
  assert.deepEqual(stored, before);
  assert.deepEqual(modelConfig({ provider: "stepfun", modelId: "step-3.7-flash" }), { provider: "stepfun", modelId: "step-3.7-flash" });
});

test("the thinking level chosen for Step 5 preview carries over without replacing a newer choice", () => {
  const old = { "stepfun/step-5-preview": "high", "custom/step-5-preview": "low" };
  assert.deepEqual(readEffortChoices(JSON.stringify(old)), { ...old, "stepfun/step-5": "high" });
  const chosen = { ...old, "stepfun/step-5": "medium" };
  assert.deepEqual(readEffortChoices(JSON.stringify(chosen)), chosen);
});
