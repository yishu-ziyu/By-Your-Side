import assert from "node:assert/strict";
import { test } from "node:test";
import { customCatalogListing, fetchCustomCatalog, OPENDESIGN_BASE_URL, OPENDESIGN_EFFORT, readCustomCatalog, resolveOpenDesignListings } from "./shared.js";
import { displayName, providerLabel } from "../sidepanel/models.js";
import { readEffortChoices } from "../sidepanel/model-menu.js";
import { modelConfig, optionConfig, readConnectionChecks, readConnections, rememberConnections } from "../shared/connections.js";
import { hedgeAfter, thinkingProfile } from "../../../shared/model-capabilities.js";
import { loadBundled } from "../../../scripts/checks/bundled.js";

const loadModelRuntime = () => loadBundled<typeof import("./model-runtime.js")>("extension/src/inproc/model-runtime.ts");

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

test("customCatalogListing falls back to display_name for a blank label", () => {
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
  assert.equal(fromCompletion?.maxTokens, 131_072);

  const fromTopProvider = customCatalogListing({
    id: "deepseek-v4.1-flash",
    context_length: 1_048_000,
    top_provider: { max_completion_tokens: 65_536 },
  });
  assert.equal(fromTopProvider?.maxTokens, 65_536);

  const fromLimit = customCatalogListing({
    id: "custom-limit",
    limit: { context: 200_000, output: 48_000 },
  });
  assert.equal(fromLimit?.contextWindow, 200_000);
  assert.equal(fromLimit?.maxTokens, 48_000);

  const roundTrip = readCustomCatalog({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [{ id: "kimi-k3.2-flash", contextWindow: 1_048_000, maxTokens: 131_072, reasoning: true }],
  });
  assert.equal(roundTrip?.models[0]?.maxTokens, 131_072);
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

test("当前工具调用的思考块保留，旧轮次不再携带", async () => {
  const { withoutPastThinkingBlocks } = await loadModelRuntime();
  const current = {role:"assistant",content:[{type:"redacted_thinking"},{type:"thinking"},{type:"tool_use"}]};
  const last = {role:"user",content:[{type:"tool_result"}]};
  const old = {role:"assistant",content:[{type:"thinking"},{type:"text",text:"旧回答"}]};
  assert.deepEqual(withoutPastThinkingBlocks({messages:[old,current,last]}),{messages:[{role:"assistant",content:[old.content[1]]},current,last]});
});

test("换到 ChatGPT 备用连接时不携带原连接的温度和请求头", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  await runtime.ensureProviders(["openai-codex", "anthropic"]);
  const backup = runtime.models.getModels("openai-codex")[0]!;
  const primary = runtime.models.getModels("anthropic")[0]!;
  const calls: unknown[] = [];
  runtime.models.completeSimple = async (model, _context, options) => {
    calls.push(options);
    return { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: 1, stopReason: "error",
      errorMessage: "failed to fetch", content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  };
  const port = runtime.createCoreModels(()=>null,()=>null,()=>({provider:backup.provider,modelId:backup.id}));
  await port.completeSimple(primary, {messages:[]}, {temperature:0,headers:{"X-Fixture":"primary"}});
  const sent = calls.at(-1) as {temperature?:number;headers?:Record<string,string>;transport?:string};
  assert.equal(sent.transport,"sse");
  assert.equal(sent.temperature,undefined);
  assert.equal(sent.headers?.["X-Fixture"],undefined);
});

test("辅助模型首撞 401 立即熔断、回退主模型→健康备用、单次去重提示且改密钥自动恢复", async (t) => {
  const { createModelRuntime } = await loadModelRuntime();
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const alerts: Array<{ type?: string; alert?: unknown }> = [];
  const queryListeners: Array<(raw: unknown, sender: { id: string; tab?: unknown }, sendResponse: (r: unknown) => void) => unknown> = [];
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        id: "ext-sim",
        sendMessage: async (msg: { type?: string; alert?: unknown }) => { alerts.push(msg); return undefined; },
        onMessage: { addListener: (fn: (raw: unknown, sender: { id: string; tab?: unknown }, sendResponse: (r: unknown) => void) => unknown) => queryListeners.push(fn) },
      },
    },
  });
  t.after(() => {
    if (prevChrome) Object.defineProperty(globalThis, "chrome", prevChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "bad-key" },
    stepfun: { type: "api_key", key: "backup-ok" },
  });

  const mainCfg = { provider: "kimi-coding", modelId: "kimi-for-coding" };
  let fastCfg: { provider: string; modelId: string } | null = { provider: "inception", modelId: "mercury-3" };
  let backupCfg: { provider: string; modelId: string } | null = { provider: "stepfun", modelId: "step-3.7-flash" };

  let fastBehavior: "401" | "ok" = "401";
  let mainBehavior: "ok" | "503" = "ok";
  let backupBehavior: "ok" | "404" = "ok";
  const called: string[] = [];

  const makeReply = (model: { api: string; provider: string; id: string }, text?: string, errorMessage?: string) => ({
    role: "assistant" as const,
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: 1,
    stopReason: errorMessage ? ("error" as const) : ("stop" as const),
    ...(errorMessage ? { errorMessage } : {}),
    content: text ? [{ type: "text" as const, text }] : [],
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });

  runtime.models.completeSimple = async (model) => {
    called.push(`${model.provider}/${model.id}`);
    if (model.provider === "inception") {
      return fastBehavior === "401"
        ? makeReply(model, undefined, "401 Unauthorized: invalid API key")
        : makeReply(model, "fast-ok");
    }
    if (model.provider === "kimi-coding") {
      return mainBehavior === "503"
        ? makeReply(model, undefined, "503 Service Unavailable")
        : makeReply(model, "main-ok");
    }
    return backupBehavior === "404"
      ? makeReply(model, undefined, "404 model_not_found")
      : makeReply(model, "backup-ok");
  };

  const port = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => backupCfg);
  const mainModel = runtime.resolveModel(mainCfg);
  const initialFast = port.fastModel?.();
  assert.equal(initialFast?.id, "mercury-3");

  // WHY: first auxiliary call hits 401 once, trips breaker, emits one alert, and recovers via main in the same call.
  const first = await port.completeSimple(initialFast!, { messages: [] }, { job: "memory" } as never);
  assert.equal(first.stopReason, "stop");
  assert.deepEqual(called, ["inception/mercury-3", "kimi-coding/kimi-for-coding"]);
  assert.equal(port.fastModel?.(), undefined, "tripped fastModel() must return undefined so callers auto-fallback to main");
  assert.equal(alerts.length, 1, "must emit exactly one UI alert on first trip");
  assert.equal((alerts[0]!.alert as { kind?: string; modelId?: string }).kind, "auth");

  // WHY: subsequent auxiliary tasks (memory/title/goal_check/fact_check/reading_kind) plus stale concurrent callers hit 0 more 401s.
  for (const job of ["title", "goal_check", "fact_check", "reading_kind"]) {
    const picked = port.fastModel?.() ?? mainModel;
    assert.equal(picked.provider, "kimi-coding", `${job} must route directly to main`);
    const reply = await port.completeSimple(picked, { messages: [] }, { job } as never);
    assert.equal(reply.stopReason, "stop");
  }
  const staleConcurrent = await port.completeSimple(initialFast!, { messages: [] }, { job: "reading_route" } as never);
  assert.equal(staleConcurrent.stopReason, "stop");
  assert.equal(called.filter((id) => id === "inception/mercury-3").length, 1, "total mercury-3 calls must remain strictly 1");
  assert.equal(alerts.length, 1, "no duplicate alert spam");

  // WHY: when main is transiently 503 while fast is tripped, fallback chain continues to healthy backup.
  mainBehavior = "503";
  const viaBackup = await port.completeSimple(initialFast!, { messages: [] }, { job: "title" } as never);
  assert.equal(viaBackup.stopReason, "stop");
  assert.equal(viaBackup.provider, "stepfun");
  mainBehavior = "ok";

  // WHY: querying the active alert lets a sidepanel opened after the trip display the single notice.
  let queried: unknown = null;
  for (const fn of queryListeners) fn({ type: "inproc_fast_model_alert_query" }, { id: "ext-sim" }, (r) => { queried = r; });
  assert.equal((queried as { alert?: { modelId?: string } })?.alert?.modelId, "mercury-3");

  // WHY: updating the provider key automatically clears the circuit breaker and dismisses the alert.
  fastBehavior = "ok";
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "fixed-key" },
    stepfun: { type: "api_key", key: "backup-ok" },
  });
  assert.equal(port.fastModel?.()?.id, "mercury-3", "key change must reset circuit breaker");
  assert.equal(alerts.at(-1)?.alert, null, "key change must broadcast alert clear");
  const recovered = await port.completeSimple(port.fastModel!()!, { messages: [] }, { job: "memory" } as never);
  assert.equal(recovered.provider, "inception");

  // WHY: backup hitting permanent 404 also trips backupModel() until reconfigured.
  mainBehavior = "503";
  backupBehavior = "404";
  await port.completeSimple(mainModel, { messages: [] }, {});
  assert.equal(port.backupModel?.(), undefined, "404 backup must trip backupModel()");
  backupCfg = { provider: "stepfun", modelId: "step-5" };
  assert.equal(port.backupModel?.()?.id, "step-5", "changing backup model config resets breaker");
});

test("streamSimple 遇辅助模型 401 同样立即熔断 fastModel()", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "bad-key" },
  });
  const mainCfg = { provider: "kimi-coding", modelId: "kimi-for-coding" };
  const fastCfg = { provider: "inception", modelId: "mercury-3" };

  runtime.models.streamSimple = ((model: { api: string; provider: string; id: string }) => {
    const reply = {
      role: "assistant" as const,
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 1,
      stopReason: "error" as const,
      errorMessage: "401 Unauthorized",
      content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield { type: "error", reason: "error", error: reply };
      },
      result: async () => reply,
    };
    return stream;
  }) as unknown as typeof runtime.models.streamSimple;

  const port = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => null);
  const fast = port.fastModel?.();
  assert.equal(fast?.id, "mercury-3");
  const s = port.streamSimple(fast!, { messages: [] }, {});
  const res = await s.result();
  assert.equal(res.stopReason, "error");
  assert.equal(port.fastModel?.(), undefined, "streaming 401 on fast model must immediately trip fastModel()");
});

test("callFallback 在非思考辅助请求回退到思考模型时补齐 2048 thinking headroom 且不重复叠加", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "bad-key" },
  });
  const mainCfg = { provider: "kimi-coding", modelId: "k3.2-flash" };
  const fastCfg = { provider: "inception", modelId: "mercury-3" };

  const seen: Array<{ model: string; maxTokens?: number; reasoning?: string }> = [];
  runtime.models.completeSimple = async (model, _ctx, options) => {
    seen.push({
      model: `${model.provider}/${model.id}`,
      maxTokens: (options as { maxTokens?: number } | undefined)?.maxTokens,
      reasoning: (options as { reasoning?: string } | undefined)?.reasoning,
    });
    if (model.provider === "inception") {
      return {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: 1,
        stopReason: "error",
        errorMessage: "401 Unauthorized: invalid API key",
        content: [],
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
    }
    return {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 1,
      stopReason: "stop",
      content: [{ type: "text", text: "{\"kind\":\"article\"}" }],
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
  };

  const port = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => null);
  const fast = port.fastModel?.();
  assert.equal(fast?.id, "mercury-3");

  // WHY: non-reasoning caller with tight maxTokens=60 must get +2048 thinking room when falling back to k3.2-flash (lowest="low").
  const first = await port.completeSimple(fast!, { messages: [] }, { maxTokens: 60, job: "reading_kind" } as never);
  assert.equal(first.stopReason, "stop");
  assert.deepEqual(seen.at(-1), { model: "kimi-coding/k3.2-flash", maxTokens: 2108, reasoning: "low" });

  // WHY: caller that already set reasoning (and thus already added thinking room) must not get double-added.
  const second = await port.completeSimple(fast!, { messages: [] }, { maxTokens: 2108, reasoning: "low", job: "reading_kind" } as never);
  assert.equal(second.stopReason, "stop");
  assert.deepEqual(seen.at(-1), { model: "kimi-coding/k3.2-flash", maxTokens: 2108, reasoning: "low" });

  // WHY: omitting maxTokens leaves fallback maxTokens undefined rather than turning it into NaN.
  const third = await port.completeSimple(fast!, { messages: [] }, { job: "reading_kind" } as never);
  assert.equal(third.stopReason, "stop");
  assert.deepEqual(seen.at(-1), { model: "kimi-coding/k3.2-flash", maxTokens: undefined, reasoning: "low" });
});

test("streamSimple 在 source.result() 抛出 401 reject 时触发熔断、发单次告警且无 unhandled rejection", async (t) => {
  const { createModelRuntime } = await loadModelRuntime();
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const alerts: Array<{ type?: string; alert?: unknown }> = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        id: "ext-sim",
        sendMessage: async (msg: { type?: string; alert?: unknown }) => { alerts.push(msg); return undefined; },
        onMessage: { addListener: () => {} },
      },
    },
  });
  t.after(() => {
    process.off("unhandledRejection", onUnhandled);
    if (prevChrome) Object.defineProperty(globalThis, "chrome", prevChrome);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "bad-key" },
  });
  const mainCfg = { provider: "kimi-coding", modelId: "kimi-for-coding" };
  const fastCfg = { provider: "inception", modelId: "mercury-3" };

  runtime.models.streamSimple = (() => ({
    async *[Symbol.asyncIterator]() {},
    result: () => Promise.reject(new Error("401 Unauthorized: invalid API key")),
  })) as unknown as typeof runtime.models.streamSimple;

  const observed: Array<{ model: string; outcome: string }> = [];
  const basePort = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => null);
  assert.ok(basePort.observe, "createCoreModels port must provide observe()");
  const port = basePort.observe({
    onWait: () => {},
    onCall: (record) => { observed.push({ model: record.model, outcome: record.outcome }); },
  });

  const fast = port.fastModel?.();
  assert.equal(fast?.id, "mercury-3");
  port.streamSimple(fast!, { messages: [] }, { job: "stream_reject_test" } as never);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(unhandled.length, 0, "rejected stream.result() must never leak as an unhandledRejection");
  assert.equal(port.fastModel?.(), undefined, "rejected 401 stream must trip fastModel()");
  assert.equal(alerts.length, 1, "rejected 401 stream must emit one fast-model alert");
  assert.equal((alerts[0]!.alert as { kind?: string; modelId?: string }).kind, "auth");
  assert.deepEqual(observed, [{ model: "inception/mercury-3", outcome: "error" }]);
});

test("内置服务商省略 baseUrl 时关闭并重开辅助或备用模型可正确清除熔断状态", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "main-ok" },
    inception: { type: "api_key", key: "k1" },
  });
  const mainCfg = { provider: "kimi-coding", modelId: "kimi-for-coding" };
  let fastCfg: { provider: string; modelId: string } | null = { provider: "inception", modelId: "mercury-3" };
  let backupCfg: { provider: string; modelId: string } | null = { provider: "inception", modelId: "mercury-3" };

  runtime.models.completeSimple = async (model) => ({
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: 1,
    stopReason: model.provider === "inception" ? "error" : "stop",
    errorMessage: model.provider === "inception" ? "401 Unauthorized" : undefined,
    content: model.provider === "inception" ? [] : [{ type: "text", text: "ok" }],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });

  const port = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => backupCfg);
  const fastBefore = port.fastModel?.();
  assert.equal(fastBefore?.id, "mercury-3");
  await port.completeSimple(fastBefore!, { messages: [] });
  assert.equal(port.fastModel?.(), undefined, "401 后内置辅助模型应熔断");
  assert.equal(port.backupModel?.(), undefined, "同身份备用模型亦应熔断");

  fastCfg = null;
  assert.equal(port.fastModel?.(), undefined);
  fastCfg = { provider: "inception", modelId: "mercury-3" };
  assert.equal(port.fastModel?.()?.id, "mercury-3", "关闭再重开内置辅助模型应清除原熔断");

  await port.completeSimple(port.backupModel?.()!, { messages: [] });
  assert.equal(port.backupModel?.(), undefined, "备用模型再次 401 应熔断");
  backupCfg = null;
  assert.equal(port.backupModel?.(), undefined);
  backupCfg = { provider: "inception", modelId: "mercury-3" };
  assert.equal(port.backupModel?.()?.id, "mercury-3", "关闭再重开内置备用模型同样应清除原熔断");
});

test("model-runtime 按需加载 pi-ai 服务商目录：冷启动 0 内置大目录，仅加载已配凭据的服务商并补叠加 liveModels", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const runtime = createModelRuntime(() => {});

  // WHY: cold start must not eagerly register unused pi-ai providers (openrouter/vercel/bedrock/anthropic).
  assert.equal(runtime.models.getProvider("openrouter"), undefined);
  assert.equal(runtime.models.getProvider("vercel-ai-gateway"), undefined);
  assert.equal(runtime.models.getProvider("amazon-bedrock"), undefined);
  assert.equal(runtime.models.getProvider("kimi-coding"), undefined);
  assert.ok(runtime.models.getProvider("stepfun"), "lightweight local stepfun provider stays ready synchronously");

  // WHY: providerChoices() still lists all visible providers from the <30 KB static index without loading heavy chunks.
  const choices = runtime.providerChoices();
  assert.ok(choices.some((c) => c.id === "openrouter" && c.models.length > 50));
  assert.ok(choices.some((c) => c.id === "kimi-coding" && c.models.includes("k3.2-flash")));
  assert.equal(runtime.models.getProvider("openrouter"), undefined, "reading providerChoices must not trigger lazy provider imports");

  // WHY: loading credentials for kimi-coding loads only kimi-coding, leaving other providers unloaded.
  await runtime.credentials.load({ "kimi-coding": { type: "api_key", key: "k-live" } });
  assert.ok(runtime.models.getProvider("kimi-coding"));
  assert.equal(runtime.resolveModel({ provider: "kimi-coding", modelId: "k3.2-flash" }).provider, "kimi-coding");
  assert.equal(runtime.models.getProvider("openrouter"), undefined);
  assert.equal(runtime.models.getProvider("anthropic"), undefined);

  // WHY: liveModels cached before a provider is loaded must automatically apply once that provider loads.
  runtime.applyLiveModels({ openai: [{ id: "gpt-live-overlay-sim" }] });
  assert.equal(runtime.models.getProvider("openai"), undefined);
  await runtime.ensureProvider("openai");
  assert.ok(runtime.models.getModels("openai").some((m) => m.id === "gpt-live-overlay-sim"));
});

test("settings 轻量目录索引 <30 KB、能力判定与 model-roles 完全一致，且 dist/settings.js 零静态引入 model-runtime/pi-ai", async () => {
  const { existsSync, readFileSync, statSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const { createSettingsCatalog } = await import("../shared/provider-catalog.js");
  const { classifyFastModel } = await import("../settings/model-roles.js");

  const generatedPath = resolve("extension/src/shared/provider-catalog.generated.ts");
  const generatedSize = statSync(generatedPath).size;
  assert.ok(generatedSize < 30 * 1024, `expected provider-catalog.generated.ts < 30 KB, got ${generatedSize} bytes`);

  const catalog = createSettingsCatalog();
  const choices = catalog.providerChoices();
  assert.ok(choices.length >= 35, `expected >= 35 providers, got ${choices.length}`);
  assert.ok(choices.some((c) => c.id === "kimi-coding" && c.oauthLabel));
  assert.ok(choices.some((c) => c.id === "openai-codex" && c.oauthLabel));
  assert.ok(choices.some((c) => c.id === "stepfun" && c.models.includes("step-5")));

  const kimi = catalog.resolveCapabilityModel({ provider: "kimi-coding", modelId: "k3.2-flash" });
  const mercury = catalog.resolveCapabilityModel({ provider: "inception", modelId: "mercury-3" });
  const step5 = catalog.resolveCapabilityModel({ provider: "stepfun", modelId: "step-5" });
  const customQwen = catalog.resolveCapabilityModel({ provider: "custom", modelId: "qwen3-32b", baseUrl: "https://example.invalid/v1" });
  assert.ok(kimi && mercury && step5 && customQwen);
  assert.equal(classifyFastModel(kimi), "slow");
  assert.equal(thinkingProfile(kimi).image, true);
  assert.equal(classifyFastModel(mercury), "fast");
  assert.equal(thinkingProfile(mercury).image, false);
  assert.equal(classifyFastModel(step5), "slow");
  assert.equal(thinkingProfile(step5).image, true);
  assert.equal(customQwen.reasoning, true);

  catalog.applyAntigravityCatalog({ current: "gemini-pro", images: true, models: [{ id: "gemini-pro", name: "Gemini Pro" }] });
  assert.deepEqual(catalog.providerChoices().find((c) => c.id === "antigravity")?.models, ["gemini-pro"]);
  assert.equal(thinkingProfile(catalog.resolveCapabilityModel({ provider: "antigravity", modelId: "gemini-pro" })!).image, true);
  catalog.applyAntigravityCatalog({ current: "gemini-text", images: false, models: [{ id: "gemini-text", name: "Gemini Text" }] });
  assert.equal(thinkingProfile(catalog.resolveCapabilityModel({ provider: "antigravity", modelId: "gemini-text" })!).image, false);
  catalog.applyAntigravityCatalog({ current: "gemini-default", models: [{ id: "gemini-default", name: "Gemini Default" }] });
  assert.equal(thinkingProfile(catalog.resolveCapabilityModel({ provider: "antigravity", modelId: "gemini-default" })!).image, false);

  // WHY: verify built dist/settings.js never statically imports pi-ai or model-runtime (must stay behind dynamic import).
  const distDir = resolve("extension/dist");
  const settingsEntry = resolve(distDir, "settings.js");
  if (existsSync(settingsEntry)) {
    const visited = new Set<string>();
    const walkStatic = (name: string) => {
      if (visited.has(name)) return;
      visited.add(name);
      const text = readFileSync(resolve(distDir, name), "utf8");
      for (const m of text.matchAll(/from"\.\/([^"]+)"/g)) walkStatic(m[1]!);
    };
    walkStatic("settings.js");
    for (const file of visited) {
      const text = readFileSync(resolve(distDir, file), "utf8");
      assert.equal(text.includes("function createModelRuntime"), false, `settings static chunk ${file} must not define createModelRuntime`);
      assert.equal(text.includes("InMemoryCredentialStore"), false, `settings static chunk ${file} must not bundle pi-ai credential store`);
      assert.equal(text.includes("builtinModels"), false, `settings static chunk ${file} must not bundle builtinModels`);
      assert.equal(text.includes("createModels("), false, `settings static chunk ${file} must not bundle pi-ai createModels`);
    }
    const settingsSrc = readFileSync(settingsEntry, "utf8");
    const lazyTargets = [...settingsSrc.matchAll(/import\("\.\/([^"]+)"\)/g)].map((m) => m[1]!);
    assert.ok(lazyTargets.length >= 1, "settings.js must keep model-runtime behind a dynamic import()");
    for (const chunk of lazyTargets) assert.ok(existsSync(resolve(distDir, chunk)), `dynamic chunk ${chunk} must exist in dist/`);
  }

  // WHY: verify dist/inproc.js does not statically bundle unused heavy pi-ai provider catalogs (they must live in lazy chunks).
  const inprocEntry = resolve(distDir, "inproc.js");
  if (existsSync(inprocEntry)) {
    const visited = new Set<string>();
    const walkStatic = (name: string) => {
      if (visited.has(name)) return;
      visited.add(name);
      const text = readFileSync(resolve(distDir, name), "utf8");
      for (const m of text.matchAll(/from"\.\/([^"]+)"/g)) walkStatic(m[1]!);
    };
    walkStatic("inproc.js");
    for (const file of visited) {
      const text = readFileSync(resolve(distDir, file), "utf8");
      assert.equal(text.includes("function amazonBedrockProvider"), false, `inproc static chunk ${file} must not define amazon-bedrock provider`);
      assert.equal(text.includes("function openrouterProvider"), false, `inproc static chunk ${file} must not define openrouter provider`);
      assert.equal(text.includes("function vercelAIGatewayProvider"), false, `inproc static chunk ${file} must not define vercel-ai-gateway provider`);
    }
  }
});

test("model-runtime reportCall 在 model_call 上准确写入细分 abortReason（含 stream 拒绝与 complete 超时）", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
  const { makeAbortReason } = await import("../../../shared/run-trace-core.js");
  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    "kimi-coding": { type: "api_key", key: "k-test" },
  });
  const cfg = { provider: "kimi-coding", modelId: "kimi-for-coding" };

  const observed: Array<{ job: string; outcome: string; abortReason?: string }> = [];
  const basePort = runtime.createCoreModels(() => cfg, () => null, () => null);
  assert.ok(basePort.observe);
  const port = basePort.observe({
    onWait: () => {},
    onCall: (record) => {
      const tagged = record as typeof record & { abortReason?: string };
      observed.push({
        job: record.job,
        outcome: record.outcome,
        ...(tagged.abortReason ? { abortReason: tagged.abortReason } : {}),
      });
    },
  });
  const model = port.getModel("kimi-coding", "kimi-for-coding")!;

  let triggerOnStream: (() => void) | null = null;
  runtime.models.streamSimple = ((_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
    if (triggerOnStream) {
      const trigger = triggerOnStream;
      triggerOnStream = null;
      trigger();
    }
    if (opts?.signal?.aborted && opts.signal.reason === makeAbortReason("superseded")) {
      return {
        async *[Symbol.asyncIterator]() {},
        result: () => Promise.reject(new Error("aborted stream")),
      };
    }
    const stream = createAssistantMessageEventStream();
    const message = {
      role: "assistant" as const,
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 1,
      stopReason: opts?.signal?.aborted ? ("aborted" as const) : ("stop" as const),
      content: opts?.signal?.aborted ? [] : [{ type: "text" as const, text: "ok" }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
    if (opts?.signal?.aborted) stream.push({ type: "error", reason: "aborted", error: message });
    else stream.push({ type: "done", reason: "stop", message });
    stream.end();
    return stream;
  }) as unknown as typeof runtime.models.streamSimple;

  let abortOnNextComplete: (() => void) | null = null;
  runtime.models.completeSimple = (async (_m, _c, opts) => {
    if (abortOnNextComplete) {
      const trigger = abortOnNextComplete;
      abortOnNextComplete = null;
      trigger();
    }
    if (opts?.signal?.aborted) throw new Error("request timed out");
    return {
      role: "assistant" as const,
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 1,
      stopReason: "stop" as const,
      content: [{ type: "text" as const, text: "ok" }],
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
  }) as typeof runtime.models.completeSimple;

  const hedgeCtl = new AbortController();
  triggerOnStream = () => hedgeCtl.abort(makeAbortReason("hedge_loser"));
  await port.streamSimple(model, { messages: [] }, { job: "main_hedge", signal: hedgeCtl.signal } as never).result();

  const userCtl = new AbortController();
  triggerOnStream = () => userCtl.abort(makeAbortReason("user_cancel"));
  await port.streamSimple(model, { messages: [] }, { job: "main", signal: userCtl.signal } as never).result();

  const supersededCtl = new AbortController();
  triggerOnStream = () => supersededCtl.abort(makeAbortReason("superseded"));
  port.streamSimple(model, { messages: [] }, { job: "main", signal: supersededCtl.signal } as never);
  await new Promise((r) => setTimeout(r, 15));

  await port.streamSimple(model, { messages: [] }, { job: "main" } as never).result();
  await new Promise((r) => setTimeout(r, 15));

  const timeoutCtl = new AbortController();
  abortOnNextComplete = () => timeoutCtl.abort(new DOMException("timed out", "TimeoutError"));
  await assert.rejects(() => port.completeSimple(model, { messages: [] }, { job: "side_judge", signal: timeoutCtl.signal } as never));

  await port.completeSimple(model, { messages: [] }, { job: "side_ok" } as never);

  assert.deepEqual(observed, [
    { job: "main_hedge", outcome: "aborted", abortReason: "hedge_loser" },
    { job: "main", outcome: "aborted", abortReason: "user_cancel" },
    { job: "main", outcome: "aborted", abortReason: "superseded" },
    { job: "main", outcome: "ok" },
    { job: "side_judge", outcome: "aborted", abortReason: "timeout" },
    { job: "side_ok", outcome: "ok" },
  ]);
});

test("不支持 reasoning_effort 的内置模型与显式空档位自定义模型不生成伪多档滑块，且轻量目录与运行时全量一致", async () => {
  const { createModelRuntime } = await loadModelRuntime();
  const { createSettingsCatalog, NEEDS_EXTRA_CONFIG, RETIRED_JEV_PROVIDER } = await import("../shared/provider-catalog.js");
  const { classifyFastModel } = await import("../settings/model-roles.js");
  const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");

  const runtime = createModelRuntime(() => {});
  await runtime.ensureProviders(["kimi-coding", "moonshotai", "nvidia", "qwen-token-plan-individual"]);

  const kimiHighspeed = runtime.resolveModel({ provider: "kimi-coding", modelId: "kimi-for-coding-highspeed" });
  assert.deepEqual(thinkingProfile(kimiHighspeed).levels, ["high"]);
  assert.equal(classifyFastModel(kimiHighspeed), "slow");

  const kimiK26 = runtime.resolveModel({ provider: "moonshotai", modelId: "kimi-k2.6" });
  assert.deepEqual(thinkingProfile(kimiK26).levels, ["off", "high"]);
  assert.equal(classifyFastModel(kimiK26), "fast");

  const nemotron = runtime.resolveModel({ provider: "nvidia", modelId: "nvidia/nemotron-3-ultra-550b-a55b" });
  assert.deepEqual(thinkingProfile(nemotron).levels, ["high"]);
  assert.equal(classifyFastModel(nemotron), "slow");

  const qwenBudget = runtime.resolveModel({ provider: "qwen-token-plan-individual", modelId: "qwen3.6-flash" });
  assert.ok(thinkingProfile(qwenBudget).levels.length >= 4, "带 thinkingTokenBudgetField 的模型保留多档预算调节");

  const baseUrl = "http://127.0.0.1:3425/v1";
  const fixedCustom = customCatalogListing({
    id: "trae-cn/mimo-v2.6-pro-max",
    reasoning: true,
    reasoning_levels: [],
  })!;
  const unstatedCustom = customCatalogListing({
    id: "openrouter/deepseek-r1",
    reasoning: true,
  })!;
  assert.deepEqual(fixedCustom.thinking, []);
  assert.equal(unstatedCustom.thinking, undefined);

  const customCatalog = { baseUrl, models: [fixedCustom, unstatedCustom] };
  runtime.applyCustomCatalog(customCatalog);
  const catalog = createSettingsCatalog();
  catalog.applyCustomCatalog(customCatalog);

  const rtFixed = runtime.resolveModel({ provider: "custom", modelId: "trae-cn/mimo-v2.6-pro-max", baseUrl });
  const scFixed = catalog.resolveCapabilityModel({ provider: "custom", modelId: "trae-cn/mimo-v2.6-pro-max", baseUrl })!;
  assert.deepEqual(thinkingProfile(rtFixed).levels, ["high"]);
  assert.deepEqual(thinkingProfile(scFixed).levels, ["high"]);
  assert.equal(classifyFastModel(rtFixed), "slow");
  assert.equal(classifyFastModel(scFixed), "slow");

  const rtUnstated = runtime.resolveModel({ provider: "custom", modelId: "openrouter/deepseek-r1", baseUrl });
  assert.ok(thinkingProfile(rtUnstated).levels.length >= 3, "未提供档位列表的通用兼容模型仍允许常规档位");

  for (const p of builtinProviders()) {
    if (NEEDS_EXTRA_CONFIG.has(p.id) || p.id === RETIRED_JEV_PROVIDER) continue;
    for (const m of p.getModels()) {
      const scModel = catalog.resolveCapabilityModel({ provider: p.id, modelId: m.id });
      assert.ok(scModel, `${p.id}/${m.id} should resolve in SettingsCatalog`);
      assert.equal(classifyFastModel(scModel), classifyFastModel(m), `${p.id}/${m.id} fast classification parity`);
      assert.equal(thinkingProfile(scModel).image, thinkingProfile(m).image, `${p.id}/${m.id} image parity`);
    }
  }
});
