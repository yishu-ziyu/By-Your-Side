import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { makeModels } from "../../scripts/acceptance/fixtures/agent-session.js";
import type { ModelPort, ModelQueueOptions } from "./agent-loop.js";
import {
  HEDGE_DOUBLE_FAIL_BASE_MS,
  HEDGE_DOUBLE_FAIL_MAX_MS,
  HEDGE_MAX_CONTEXT_CHARS,
  estimateContextChars,
  hedgeBackoffState,
  hedgeDelay,
  noteHedge,
  resetHedgeBackoff,
  streamThrough,
  type ModelHedgeRecord,
} from "./model-stream.js";
import { classifyAbortReason } from "../../shared/run-trace-core.js";

const testModel = (provider: string, id: string): Model<Api> => ({
  id,
  name: id,
  api: "openai-completions",
  provider,
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
});

function errorMessage(model: Model<Api>, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage: text,
    timestamp: Date.now(),
  };
}

function okMessage(model: Model<Api>, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

test("noteHedge 双败(none)不清空计数，按次加倍退避冷却且对已配置 hedgeMs 的模型同样生效", (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["Date"] });
  const unmeasured = testModel("backoff-unit", "m1");
  const measured = testModel("openai-codex", "gpt-6-luna");
  const key = `${unmeasured.provider}/${unmeasured.id}`;
  const measuredKey = `${measured.provider}/${measured.id}`;

  assert.equal(hedgeDelay(unmeasured), 8_000);
  assert.equal(hedgeDelay(measured), 6_000);

  noteHedge(key, "none");
  assert.equal(hedgeDelay(unmeasured), 0, "第 1 次双败应进入 1 分钟冷却期");
  assert.ok((hedgeBackoffState(key)?.wasted ?? 0) >= 3, "双败不得清空退避计数");

  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS - 1);
  assert.equal(hedgeDelay(unmeasured), 0);
  t.mock.timers.tick(1);
  assert.equal(hedgeDelay(unmeasured), 10_000, "冷却期满后应以更耐心的延迟试探，而非立即恢复激进对冲");

  noteHedge(key, "none");
  assert.equal(hedgeDelay(unmeasured), 0);
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS);
  assert.equal(hedgeDelay(unmeasured), 0, "第 2 次双败冷却应加倍至 2 分钟");
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS);
  assert.equal(hedgeDelay(unmeasured), 10_000, "满 2 分钟后恢复试探");

  noteHedge(key, "none");
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS * 3);
  assert.equal(hedgeDelay(unmeasured), 0, "第 3 次双败冷却应加倍至 4 分钟");
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS);
  assert.equal(hedgeDelay(unmeasured), 10_000);

  // WHY: 验证上限封顶在 HEDGE_DOUBLE_FAIL_MAX_MS，不会无限膨胀。
  for (let i = 0; i < 6; i += 1) noteHedge(key, "none");
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_MAX_MS - 1);
  assert.equal(hedgeDelay(unmeasured), 0);
  t.mock.timers.tick(1);
  assert.equal(hedgeDelay(unmeasured), 10_000);

  noteHedge(key, "hedge");
  assert.equal(hedgeDelay(unmeasured), 8_000, "对冲真正获胜后重置默认延迟");

  // WHY: 已在 model-capabilities 中配置 hedgeMs 的模型（如 gpt-6-luna）双败时同样必须服从退避冷却。
  noteHedge(measuredKey, "none");
  assert.equal(hedgeDelay(measured), 0, "已配置 hedgeMs 的模型双败后同样必须暂停对冲");
  t.mock.timers.tick(HEDGE_DOUBLE_FAIL_BASE_MS);
  assert.equal(hedgeDelay(measured), 8_000, "冷却期满后按配置的基准延迟加耐心步长恢复");
  resetHedgeBackoff();
});

test("端到端 streamThrough 双超时(winner=none)后在冷却期内不再双发竞速", async (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const model = testModel("double-timeout", "m1");
  let launches = 0;
  const records: ModelHedgeRecord[] = [];
  const stream = streamThrough(makeModels(model, () => {
    launches += 1;
    return createAssistantMessageEventStream();
  }), () => {}, undefined, undefined, 15_000, () => {}, record => records.push(record));

  const first = stream(model, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as never, {});
  const firstResult = first.result();
  t.mock.timers.tick(15_000);
  assert.equal((await firstResult).stopReason, "error");
  assert.equal(launches, 2, "首次双超时触发了主请求 + 1 次对冲");
  assert.equal(records.find(r => r.type === "model_hedge_winner")?.winner, "none");

  launches = 0;
  const second = stream(model, { messages: [{ role: "user", content: "hi again", timestamp: Date.now() }] } as never, {});
  const secondResult = second.result();
  t.mock.timers.tick(15_000);
  assert.equal((await secondResult).stopReason, "error");
  assert.equal(launches, 1, "双败冷却期内下一次请求不得再次盲目双发竞速");
  resetHedgeBackoff();
});

test("主请求与对冲双双返回 error 事件时按 winner=none 记双败退避", async (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const model = testModel("double-err", "m1");
  const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
  const hedgeRecords: ModelHedgeRecord[] = [];
  const stream = streamThrough(makeModels(model, () => {
    const s = createAssistantMessageEventStream();
    streams.push(s);
    return s;
  }), () => {}, undefined, undefined, 15_000, () => {}, record => hedgeRecords.push(record));

  const firstRun = stream(model, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as never, {});
  const firstDone = firstRun.result();
  t.mock.timers.tick(8_000);
  assert.equal(streams.length, 2, "短上下文首次应发出 1 个对冲请求");
  streams[0]!.push({ type: "error", reason: "error", error: errorMessage(model, "503 unavailable") });
  streams[0]!.end();
  await Promise.resolve();
  streams[1]!.push({ type: "error", reason: "error", error: errorMessage(model, "503 unavailable") });
  streams[1]!.end();
  const res = await firstDone;
  assert.equal(res.stopReason, "error");
  const winnerRecord = hedgeRecords.find(r => r.type === "model_hedge_winner");
  assert.equal(winnerRecord?.winner, "none", "双双报错不得记为 hedge 获胜");
  assert.equal(hedgeDelay(model), 0, "双败后应立即进入退避冷却");
  resetHedgeBackoff();
});

test("超长上下文(>64k chars)禁止双发竞速；短文本附带单张截图不受 base64 字符虚高误伤", async (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const model = testModel("long-ctx", "m1");

  assert.equal(hedgeDelay(model, { contextChars: HEDGE_MAX_CONTEXT_CHARS }), 8_000);
  assert.equal(hedgeDelay(model, { contextChars: HEDGE_MAX_CONTEXT_CHARS + 1 }), 0);

  let launches = 0;
  const hedgeRecords: ModelHedgeRecord[] = [];
  const stream = streamThrough(makeModels(model, () => {
    launches += 1;
    return createAssistantMessageEventStream();
  }), () => {}, undefined, undefined, 15_000, () => {}, record => hedgeRecords.push(record));

  const longOut = stream(model, { messages: [{ role: "user", content: "x".repeat(HEDGE_MAX_CONTEXT_CHARS + 1), timestamp: Date.now() }] } as never, {});
  const longDone = longOut.result();
  t.mock.timers.tick(15_000);
  assert.equal((await longDone).stopReason, "error");
  assert.equal(launches, 1, "超长消息上下文只发主请求，不得双发竞速");
  assert.equal(hedgeRecords.length, 0);

  // WHY: systemPrompt 超长同样算作超长上下文。
  launches = 0;
  const longSys = stream(model, { systemPrompt: "s".repeat(HEDGE_MAX_CONTEXT_CHARS + 1), messages: [] } as never, {});
  const longSysDone = longSys.result();
  t.mock.timers.tick(15_000);
  await longSysDone;
  assert.equal(launches, 1, "超长 systemPrompt 同样禁止双发竞速");

  // WHY: 单张截图的 base64 体积不应被当作 20 万文本字符误杀正常短问题对冲。
  const imageContext = {
    messages: [{
      role: "user",
      content: [
        { type: "text", text: "这张图里按钮在哪？" },
        { type: "image", data: "A".repeat(200_000), mimeType: "image/png" },
      ],
      timestamp: Date.now(),
    }],
  };
  assert.ok(estimateContextChars(imageContext) < HEDGE_MAX_CONTEXT_CHARS);
  launches = 0;
  const imgOut = stream(model, imageContext as never, {});
  const imgDone = imgOut.result();
  t.mock.timers.tick(8_000);
  assert.equal(launches, 2, "短文本 + 单张截图仍允许正常对冲");
  t.mock.timers.tick(7_000);
  await imgDone;

  // WHY: pi-durable 的 system 消息同时含 content/sections 与 ~60 KB 静态 toolsAdded；常规短提问不应被重复计数或静态工具 schema 误判超长而关闭对冲。
  const withStaticTools = {
    tools: Array.from({ length: 30 }, (_, i) => ({ name: `tool_${i}`, description: "d".repeat(1_500) })),
    messages: [
      {
        role: "system",
        content: "p".repeat(29_000),
        sections: { lead: "p".repeat(29_000) },
        toolsAdded: Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, description: "d".repeat(1_500) })),
        timestamp: Date.now(),
      },
      { role: "user", content: "你好，切换验收", timestamp: Date.now() },
    ],
  };
  assert.ok(estimateContextChars(withStaticTools) < HEDGE_MAX_CONTEXT_CHARS);
  resetHedgeBackoff();
  launches = 0;
  const toolOut = stream(model, withStaticTools as never, {});
  const toolDone = toolOut.result();
  t.mock.timers.tick(8_000);
  assert.equal(launches, 2, "带完整静态工具定义与 pi-durable system sections 的正常短提问仍允许正常对冲");
  t.mock.timers.tick(7_000);
  await toolDone;
  resetHedgeBackoff();
});

test("同队列已拥堵时禁止对同模型双发竞速（覆盖排队 onQueued、同供应商并发流与 isProviderBusy）", async (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const providerA = testModel("queue-a", "m1");
  const providerB = testModel("queue-b", "m1");

  // WHY: 信号 1 —— 主请求触发 onQueued（已在队列等待），出队后不再追加竞速请求。
  let queuedLaunches = 0;
  let releaseQueued!: () => void;
  const queuedSent = new Promise<void>(resolve => { releaseQueued = resolve; });
  const queuedPort = makeModels(providerA, (_m: unknown, _c: unknown, opts?: ModelQueueOptions) => {
    queuedLaunches += 1;
    if (queuedLaunches === 1) opts?.onQueued?.(queuedSent);
    return createAssistantMessageEventStream();
  });
  const queuedStream = streamThrough(queuedPort, () => {}, undefined, undefined, 15_000, () => {}, undefined);
  const qOut = queuedStream(providerA, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as never, {});
  const qDone = qOut.result();
  releaseQueued();
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  await qDone;
  assert.equal(queuedLaunches, 1, "经过队列排队的请求出队后不得再双发竞速");

  // WHY: 信号 2 —— 同供应商已有在途流时，并发双方均不双发；不同供应商互不干扰；结束后槽位干净释放。
  const launchesByProvider = new Map<string, number>();
  const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
  const multiPort: ModelPort = {
    ...makeModels(providerA),
    streamSimple: (m: Model<Api>) => {
      launchesByProvider.set(m.provider, (launchesByProvider.get(m.provider) ?? 0) + 1);
      const s = createAssistantMessageEventStream();
      streams.push(s);
      return s;
    },
  };
  const multiStream = streamThrough(multiPort, () => {}, undefined, undefined, 15_000, () => {}, undefined);
  const a1 = multiStream(providerA, { messages: [{ role: "user", content: "a1", timestamp: Date.now() }] } as never, {});
  const a2 = multiStream(providerA, { messages: [{ role: "user", content: "a2", timestamp: Date.now() }] } as never, {});
  const b1 = multiStream(providerB, { messages: [{ role: "user", content: "b1", timestamp: Date.now() }] } as never, {});
  const doneAll = Promise.all([a1.result(), a2.result(), b1.result()]);

  t.mock.timers.tick(8_000);
  assert.equal(launchesByProvider.get("queue-a"), 2, "同供应商并发 2 条在途流时均不得发出对冲");
  assert.equal(launchesByProvider.get("queue-b"), 2, "不同供应商不受影响，正常发出 1 次对冲");

  const okA = okMessage(providerA, "ok");
  const okB = okMessage(providerB, "ok");
  for (const s of streams.slice(0, 2)) {
    s.push({ type: "done", reason: "stop", message: okA });
    s.end();
  }
  streams[2]!.push({ type: "done", reason: "stop", message: okB });
  streams[2]!.end();
  await doneAll;

  // WHY: 槽位释放后单条请求恢复正常对冲。
  launchesByProvider.clear();
  const solo = multiStream(providerA, { messages: [{ role: "user", content: "solo", timestamp: Date.now() }] } as never, {});
  const soloDone = solo.result();
  t.mock.timers.tick(8_000);
  assert.equal(launchesByProvider.get("queue-a"), 2, "并发结束后单条请求应恢复正常对冲");
  t.mock.timers.tick(7_000);
  await soloDone;

  // WHY: 信号 3 —— ModelPort.isProviderBusy 返回 true 时同样禁止双发竞速。
  resetHedgeBackoff();
  let busyLaunches = 0;
  const busyPort: ModelPort = {
    ...makeModels(providerA, () => {
      busyLaunches += 1;
      return createAssistantMessageEventStream();
    }),
    isProviderBusy: (p: string) => p === "queue-a",
  };
  const busyStream = streamThrough(busyPort, () => {}, undefined, undefined, 15_000, () => {}, undefined);
  const busyOut = busyStream(providerA, { messages: [{ role: "user", content: "busy", timestamp: Date.now() }] } as never, {});
  const busyDone = busyOut.result();
  t.mock.timers.tick(15_000);
  await busyDone;
  assert.equal(busyLaunches, 1, "isProviderBusy 为 true 时禁止双发竞速");
  resetHedgeBackoff();
});

test("withFirstEventDeadline 细分中止原因（hedge_loser / timeout / user_cancel / superseded / error）", async (t) => {
  resetHedgeBackoff();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const model = testModel("abort-reason-unit", "m1");

  // WHY: 1. hedge_loser — winning attempt aborts the losing attempt with hedge_loser.
  {
    const signals: AbortSignal[] = [];
    const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
    const stream = streamThrough(makeModels(model, (_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      const s = createAssistantMessageEventStream();
      streams.push(s);
      return s;
    }), () => {}, undefined, undefined, 15_000, () => {}, undefined);

    const out = stream(model, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] } as never, {});
    const done = out.result();
    t.mock.timers.tick(8_000);
    assert.equal(signals.length, 2);
    streams[1]!.push({ type: "done", reason: "stop", message: okMessage(model, "hedge won") });
    streams[1]!.end();
    await done;
    assert.equal(signals[0]!.aborted, true);
    assert.equal(classifyAbortReason(signals[0]), "hedge_loser");
    assert.equal(signals[1]!.aborted, false);
  }

  // WHY: 2. timeout — first-response timeout aborts all attempt signals with timeout.
  {
    resetHedgeBackoff();
    const signals: AbortSignal[] = [];
    const stream = streamThrough(makeModels(model, (_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return createAssistantMessageEventStream();
    }), () => {}, undefined, undefined, 5_000, () => {}, undefined);

    const out = stream(model, { messages: [{ role: "user", content: "timeout", timestamp: Date.now() }] } as never, {});
    const done = out.result();
    t.mock.timers.tick(5_000);
    await done;
    assert.equal(signals.length, 1);
    assert.equal(signals[0]!.aborted, true);
    assert.equal(classifyAbortReason(signals[0]), "timeout");
  }

  // WHY: 3. user_cancel — aborting the outer AbortController propagates user_cancel.
  {
    resetHedgeBackoff();
    const signals: AbortSignal[] = [];
    const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
    const outer = new AbortController();
    const stream = streamThrough(makeModels(model, (_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      const s = createAssistantMessageEventStream();
      streams.push(s);
      return s;
    }), () => {}, undefined, undefined, 15_000, () => {}, undefined);

    const out = stream(model, { messages: [{ role: "user", content: "cancel", timestamp: Date.now() }] } as never, { signal: outer.signal });
    const done = out.result();
    outer.abort();
    assert.equal(signals[0]!.aborted, true);
    assert.equal(classifyAbortReason(signals[0]), "user_cancel");
    streams[0]!.push({ type: "error", reason: "aborted", error: { ...errorMessage(model, "aborted"), stopReason: "aborted" } });
    streams[0]!.end();
    await done;
  }

  // WHY: 4. superseded — cutting text for steering/interruption aborts with superseded.
  {
    resetHedgeBackoff();
    const signals: AbortSignal[] = [];
    let cutFn: (() => boolean) | null = null;
    const stream = streamThrough(makeModels(model, (_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return createAssistantMessageEventStream();
    }), () => {}, undefined, undefined, 15_000, (cut, live) => { if (live) cutFn = cut; }, undefined);

    const out = stream(model, { messages: [{ role: "user", content: "steer", timestamp: Date.now() }] } as never, {});
    const done = out.result();
    assert.ok(cutFn);
    assert.equal((cutFn as () => boolean)(), true);
    await done;
    assert.equal(signals[0]!.aborted, true);
    assert.equal(classifyAbortReason(signals[0]), "superseded");
  }

  // WHY: 5. error — an early-failing attempt dropped while its hedge peer is alive gets abortReason=error.
  {
    resetHedgeBackoff();
    const signals: AbortSignal[] = [];
    const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
    const stream = streamThrough(makeModels(model, (_m: unknown, _c: unknown, opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      const s = createAssistantMessageEventStream();
      streams.push(s);
      return s;
    }), () => {}, undefined, undefined, 15_000, () => {}, undefined);

    const out = stream(model, { messages: [{ role: "user", content: "err", timestamp: Date.now() }] } as never, {});
    const done = out.result();
    t.mock.timers.tick(8_000);
    assert.equal(streams.length, 2);
    streams[0]!.push({ type: "error", reason: "error", error: errorMessage(model, "502 bad gateway") });
    streams[0]!.end();
    await new Promise((r) => setImmediate(r));
    assert.equal(signals[0]!.aborted, true);
    assert.equal(classifyAbortReason(signals[0]), "error");
    streams[1]!.push({ type: "done", reason: "stop", message: okMessage(model, "recovered") });
    streams[1]!.end();
    await done;
  }

  resetHedgeBackoff();
});
