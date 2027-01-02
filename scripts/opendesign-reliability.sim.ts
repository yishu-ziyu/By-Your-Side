import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { loadBundled } from "./checks/bundled.js";

test("OpenDesign first-event timeout, zero hedge, max_tokens wire format, image compaction, and cross-model reasoning_content", async () => {
  const { firstEventTimeout, hedgeAfter } = await loadBundled<typeof import("../shared/model-capabilities.js")>("shared/model-capabilities.ts");
  const { createModelRuntime } = await loadBundled<typeof import("../extension/src/inproc/model-runtime.js")>("extension/src/inproc/model-runtime.ts");

  assert.equal(firstEventTimeout({ provider: "opendesign", id: "kimi-k3.2-flash" }), 30_000);
  assert.equal(firstEventTimeout({ provider: "opendesign", id: "kimi-k3.2-flash-eco" }), 45_000);
  assert.equal(firstEventTimeout({ provider: "custom", id: "opendesign/deepseek-v4.1-flash-1214" }), 30_000);
  assert.equal(hedgeAfter({ provider: "opendesign", id: "kimi-k3.2-flash" }), 0);
  assert.equal(hedgeAfter({ provider: "opendesign", id: "kimi-k3.2-flash-eco" }), 0);
  assert.equal(hedgeAfter({ provider: "custom", id: "opendesign/deepseek-v4.1-flash-1214" }), 0);

  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({ opendesign: { type: "api_key", key: "od-test-key" } });
  runtime.applyOpenDesignCatalog({
    baseUrl: "https://amr-link.open-design.ai/v1",
    models: [{ id: "kimi-k3.2-flash", contextWindow: 232_000, maxTokens: 32_000, images: true, reasoning: true }],
  });

  const cfg = { provider: "opendesign", modelId: "kimi-k3.2-flash" };
  const model = runtime.resolveModel(cfg);
  const port = runtime.createCoreModels(() => cfg, () => null, () => null);

  const originalFetch = globalThis.fetch;
  const originalBitmap = globalThis.createImageBitmap;
  const originalCanvas = globalThis.OffscreenCanvas;
  let capturedBody: Record<string, unknown> | null = null;

  globalThis.createImageBitmap = (async () => ({ width: 100, height: 100, close() {} })) as unknown as typeof createImageBitmap;
  globalThis.OffscreenCanvas = class {
    getContext() { return { drawImage() {} }; }
    async convertToBlob() { return new Blob([new Uint8Array(1024)], { type: "image/webp" }); }
  } as unknown as typeof OffscreenCanvas;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("data:")) {
      const comma = url.indexOf(",");
      const bytes = Buffer.from(url.slice(comma + 1), "base64");
      return new Response(bytes, { headers: { "content-type": "image/png" } });
    }
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const sse = [
      `data: ${JSON.stringify({ id: "cmpl-1", object: "chat.completion.chunk", model: "kimi-k3.2-flash", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "ok", content: "done" }, finish_reason: "stop" }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;

  try {
    const bigPngBase64 = Buffer.alloc(120_000, 7).toString("base64");
    const zeroUsage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const reply = await port.completeSimple(model, {
      messages: [
        { role: "user", content: "earlier question", timestamp: 1 },
        {
          role: "assistant",
          api: "anthropic-messages",
          provider: "minimax-cn",
          model: "DeepSeek-Flash",
          usage: zeroUsage,
          stopReason: "stop",
          timestamp: 2,
          content: [{ type: "thinking", thinking: "other model thought" }, { type: "text", text: "earlier answer" }],
        },
        {
          role: "user",
          timestamp: 3,
          content: [
            { type: "text", text: "check screenshot" },
            { type: "image", mimeType: "image/png", data: bigPngBase64 },
          ],
        },
      ],
    }, { reasoning: "low", maxTokens: 1024 });

    assert.equal(reply.stopReason, "stop");
    assert.ok(capturedBody, "expected outgoing request body");
    assert.equal("store" in capturedBody!, false, "OpenDesign payload must not send OpenAI store field");
    assert.equal(capturedBody!.max_tokens, 1024, "OpenDesign payload should use official max_tokens field");
    assert.equal("max_completion_tokens" in capturedBody!, false);

    const wireMessages = capturedBody!.messages as Array<Record<string, unknown>>;
    const priorAssistant = wireMessages.find((m) => m.role === "assistant");
    assert.equal(priorAssistant?.reasoning_content, "", "prior assistant message from another model must carry empty reasoning_content for Kimi K3");

    const lastUser = wireMessages.at(-1);
    const parts = lastUser?.content as Array<{ type: string; image_url?: { url: string } }>;
    const imgUrl = parts.find((p) => p.type === "image_url")?.image_url?.url ?? "";
    assert.ok(imgUrl.startsWith("data:image/webp;base64,"), "OpenDesign large PNG must be compacted to WebP");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.createImageBitmap = originalBitmap;
    globalThis.OffscreenCanvas = originalCanvas;
  }
});

test("OpenDesign catalog parses official metadata.context_budget and removes retired hy4-preview from fallback", async () => {
  const { customCatalogListing } = await loadBundled<typeof import("../extension/src/inproc/shared.js")>("extension/src/inproc/shared.ts");
  const { OPENDESIGN_MODELS } = await loadBundled<typeof import("../extension/src/shared/provider-catalog.js")>("extension/src/shared/provider-catalog.ts");

  const kimi = customCatalogListing({
    id: "kimi-k3.2-flash",
    context_length: 1_048_000,
    max_completion_tokens: 32_000,
    supports_reasoning: true,
    supported_parameters: ["reasoning", "include_reasoning"],
    architecture: { input_modalities: ["text", "image", "video"], output_modalities: ["text"] },
    metadata: {
      cost: "low",
      capability: "advanced",
      context_limit: 1_048_000,
      context_budget: 232_000,
      output_budget: 32_000,
      reasoning_effort: "high",
    },
  });

  assert.equal(kimi?.contextWindow, 232_000);
  assert.equal(kimi?.maxTokens, 32_000);
  assert.equal(OPENDESIGN_MODELS.some((m) => m.id === "kimi-k3.2-flash" && m.contextWindow === 232_000), true);
  assert.equal(OPENDESIGN_MODELS.some((m) => m.id === "hy4-preview"), false);
});

test("multi-turn tool leakage repairs per turn without flattening prior native tool history", async () => {
  const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
  const { MemoryStorage } = await import("@earendil-works/pi-durable");
  const { Type } = await import("typebox");
  const { DurableAgentLoop } = await loadBundled<typeof import("../agent/src/durable-loop.js")>("agent/src/durable-loop.ts");
  const { kimiModel: baseModel, makeModels } = await loadBundled<typeof import("./acceptance/fixtures/agent-session.js")>("scripts/acceptance/fixtures/agent-session.ts");
  const model = { ...baseModel, reasoning: true };
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const leaked = "我来查一下。\n<|tool_calls_section_begin|><|tool_call_begin|>functions.lookup:0";

  type StepReply = { text?: string; native?: string };
  const script: StepReply[] = [
    { text: leaked },
    { native: "turn1" },
    { native: "turn2" },
    { text: leaked },
    { native: "turn3" },
    { text: "全部查完：42" },
  ];

  const seenPayloads: unknown[] = [];
  const choices: Array<string | undefined> = [];
  const executed: string[] = [];
  let callIndex = 0;

  const streamSimple = (m: typeof model, context: { messages: Message[] }, options?: { toolChoice?: string; onPayload?: (payload: unknown, selected: typeof model) => Promise<unknown> | unknown }) => {
    const step = callIndex++;
    choices.push(options?.toolChoice);
    const reply = script[step] ?? { text: "unexpected" };
    const stream = createAssistantMessageEventStream();
    const stopReason = reply.native ? "toolUse" : "stop";
    const partial: AssistantMessage = { role: "assistant", api: m.api, provider: m.provider, model: m.id, usage, stopReason, timestamp: Date.now(), content: [] };
    void (async () => {
      const wireMessages = context.messages.map((msg) => {
        if (msg.role === "assistant") {
          const calls = msg.content.filter((b) => b.type === "toolCall");
          return {
            role: "assistant",
            content: null,
            reasoning_content: "thought",
            ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}),
          };
        }
        if (msg.role === "toolResult") {
          return { role: "tool", tool_call_id: msg.toolCallId, content: "42" };
        }
        return { role: msg.role, content: typeof msg.content === "string" ? msg.content : "" };
      });
      const transformed = await options?.onPayload?.({ messages: wireMessages }, m) ?? { messages: wireMessages };
      seenPayloads.push(transformed);

      stream.push({ type: "start", partial });
      partial.content.push({ type: "thinking", thinking: "step thought", thinkingSignature: "reasoning_content" });
      if (reply.text) {
        partial.content.push({ type: "text", text: reply.text });
        stream.push({ type: "text_start", contentIndex: 1, partial });
        stream.push({ type: "text_delta", contentIndex: 1, delta: reply.text, partial });
        stream.push({ type: "text_end", contentIndex: 1, content: reply.text, partial });
      }
      if (reply.native) {
        partial.content.push({ type: "toolCall", id: `call-${step}`, name: "lookup", arguments: { query: reply.native } });
      }
      stream.push({ type: "done", reason: stopReason, message: partial });
      stream.end();
    })();
    return stream;
  };

  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple as never),
    model,
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    openStorage: async () => new MemoryStorage(),
    tools: [{
      name: "lookup",
      label: "lookup",
      description: "lookup",
      parameters: Type.Object({ query: Type.String() }),
      execute: async (_id, params) => {
        executed.push((params as { query: string }).query);
        return { content: [{ type: "text", text: "42" }], details: {} };
      },
    }],
  });

  try {
    await loop.prompt("连续查三次");
    await loop.agent.waitForIdle();
    const last = loop.agent.state.messages.at(-1) as AssistantMessage;
    assert.deepEqual(executed, ["turn1", "turn2", "turn3"]);
    assert.equal(last.stopReason, "stop");
    assert.deepEqual(choices, [undefined, "required", undefined, undefined, "required", undefined]);
    const turn2Payload = JSON.stringify(seenPayloads[2]);
    assert.match(turn2Payload, /"tool_calls":/, "post-repair turns must keep native tool_calls in wire history");
    assert.match(turn2Payload, /"reasoning_content":"thought"/, "post-repair turns must preserve reasoning_content");
  } finally {
    loop.dispose();
  }
});

test("catalog-listed OpenDesign 404 and upstream_error fail over without locking out fastModel or main backup", async () => {
  const { createModelRuntime } = await loadBundled<typeof import("../extension/src/inproc/model-runtime.js")>("extension/src/inproc/model-runtime.ts");
  const { isTransientModelError } = await loadBundled<typeof import("../shared/provider-busy.js")>("shared/provider-busy.ts");

  const upstream400 = {
    role: "assistant" as const,
    api: "openai-completions" as const,
    provider: "opendesign",
    model: "kimi-k3.2-flash",
    content: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error" as const,
    errorMessage: '400: {"message":"[code=upstream_error] Upstream model service failed to complete the request. Please retry later.","type":"upstream_error","code":"upstream_error"}',
    timestamp: Date.now(),
  };
  assert.equal(isTransientModelError(upstream400), true, "OpenDesign HTTP 400 upstream_error must be treated as transient");

  const runtime = createModelRuntime(() => {});
  await runtime.credentials.load({
    opendesign: { type: "api_key", key: "od-key" },
    stepfun: { type: "api_key", key: "sf-key" },
  });
  runtime.applyOpenDesignCatalog({
    baseUrl: "https://amr-link.open-design.ai/v1",
    models: [{ id: "kimi-k3.2-flash", contextWindow: 232_000, maxTokens: 32_000, images: true, reasoning: true }],
  });

  let mainCfg = { provider: "opendesign", modelId: "kimi-k3.2-flash" };
  let fastCfg: { provider: string; modelId: string } | null = { provider: "opendesign", modelId: "kimi-k3.2-flash" };
  const backupCfg = { provider: "stepfun", modelId: "step-3.7-flash" };
  const port = runtime.createCoreModels(() => mainCfg, () => fastCfg, () => backupCfg);

  runtime.models.completeSimple = (async (model: { api: string; provider: string; id: string }) => {
    const fail = model.provider === "opendesign";
    return {
      role: "assistant" as const,
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: fail ? [] : [{ type: "text" as const, text: "backup ok" }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: fail ? ("error" as const) : ("stop" as const),
      ...(fail ? { errorMessage: '404: {"code":"model_not_found","message":"[code=model_not_found] The requested model was not found.","type":"model_not_found"}' } : {}),
      timestamp: Date.now(),
    };
  }) as unknown as typeof runtime.models.completeSimple;

  mainCfg = { provider: "stepfun", modelId: "step-5" };
  const fastModel = port.fastModel!()!;
  const fastReply = await port.completeSimple(fastModel, { messages: [] }, { job: "memory" } as never);
  assert.equal(fastReply.stopReason, "stop");
  assert.equal(port.fastModel?.()?.id, "kimi-k3.2-flash", "listed OpenDesign model transient 404 must not permanently trip fastModel()");

  mainCfg = { provider: "opendesign", modelId: "kimi-k3.2-flash" };
  fastCfg = null;
  const mainModel = runtime.resolveModel(mainCfg);
  const mainReply = await port.completeSimple(mainModel, { messages: [] }, {});
  assert.equal(mainReply.stopReason, "stop");
  assert.equal(mainReply.provider, "stepfun", "listed OpenDesign model transient 404 should switch completeSimple to backup");

  fastCfg = { provider: "opendesign", modelId: "unlisted-retired-model" };
  const unlistedFast = port.fastModel!()!;
  await port.completeSimple(unlistedFast, { messages: [] }, { job: "memory" } as never);
  assert.equal(port.fastModel?.(), undefined, "unlisted OpenDesign model 404 must still permanently trip fastModel()");
});
