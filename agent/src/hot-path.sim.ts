import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { fixtureModel as model, makeModels } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { TraceRecorder, type TraceSink } from "../../shared/run-trace-core.js";
import { AnswerSources } from "./answer-sources.js";
import { PiSessionPersistence } from "./pi-session-persistence.js";
import { SessionLog, type JsonValue, type SessionLogEntry, type SessionLogPort } from "./session-log.js";

test("PiSessionPersistence coalesces back-to-back sideagent-task-results-v1 writes behind an in-flight write while preserving causal order", async () => {
  const baseLog = SessionLog.load(SessionLog.header("conv-coalesce", 1000), async () => {}).log;
  const written: Array<{ customType: string; data: unknown }> = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  let callCount = 0;

  const port: SessionLogPort = {
    findEntriesOnBranch: (q) => baseLog.findEntriesOnBranch(q),
    getEntry: (id): Promise<SessionLogEntry | undefined> => baseLog.getEntry(id),
    appendMessage: (m) => baseLog.appendMessage(m),
    replaceMessages: (m) => baseLog.replaceMessages(m),
    hasMessageEntries: () => baseLog.hasMessageEntries(),
    appendCustomEntry: async (customType: string, data?: JsonValue) => {
      callCount += 1;
      if (callCount === 1) await firstGate;
      written.push({ customType, data });
      return baseLog.appendCustomEntry(customType, data);
    },
  };

  const { persistence } = await PiSessionPersistence.open(port);
  const p1 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 1 });
  await Promise.resolve();
  const p2 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 2 });
  const p3 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 3 });
  const p4 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 4 });
  const pSource = persistence.appendCustomEntry("sideagent-answer-sources-v1", [{ id: "s1" }]);
  const p5 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 5 });
  const p6 = persistence.appendCustomEntry("sideagent-task-results-v1", { step: 6 });

  releaseFirst();
  const ids = await Promise.all([p1, p2, p3, p4, pSource, p5, p6]);
  await persistence.flush();

  assert.equal(ids[1], ids[2]);
  assert.equal(ids[2], ids[3]);
  assert.equal(ids[5], ids[6]);
  assert.deepEqual(written, [
    { customType: "sideagent-task-results-v1", data: { step: 1 } },
    { customType: "sideagent-task-results-v1", data: { step: 4 } },
    { customType: "sideagent-answer-sources-v1", data: [{ id: "s1" }] },
    { customType: "sideagent-task-results-v1", data: { step: 6 } },
  ]);
  assert.equal(persistence.getBranch().length, 4);
});

test("TraceRecorder batches synchronous and in-flight trace bursts into appendBatch transactions", async () => {
  const batches: string[][] = [];
  let releasePrepare!: () => void;
  const prepareGate = new Promise<void>(resolve => { releasePrepare = resolve; });
  let notifyFirstBatch!: () => void;
  const sawFirstBatch = new Promise<void>(resolve => { notifyFirstBatch = resolve; });
  let releaseFirstBatch!: () => void;
  const firstBatchGate = new Promise<void>(resolve => { releaseFirstBatch = resolve; });

  const sink: TraceSink = {
    async prepare() {
      await prepareGate;
    },
    async append(line) {
      batches.push([line]);
    },
    async appendBatch(lines) {
      batches.push([...lines]);
      if (batches.length === 1) {
        notifyFirstBatch();
        await firstBatchGate;
      }
    },
  };

  const recorder = new TraceRecorder(() => sink, { trafficSource: "automation" });
  for (let i = 0; i < 6; i += 1) recorder.record("burst_a", { i });
  releasePrepare();
  await sawFirstBatch;
  for (let i = 0; i < 4; i += 1) recorder.record("burst_b", { i });
  releaseFirstBatch();
  await recorder.flush();

  assert.equal(batches.length, 2);
  assert.equal(batches[0]!.length, 6);
  assert.equal(batches[1]!.length, 4);
});

test("DurableAgentLoop skips persistence flush on read-only tools, enforces flush on write tools, and tracks repeats lazily", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.js");
  const baseLog = SessionLog.load(SessionLog.header("conv-loop-perf", 1000), async () => {}).log;
  let checkpointResolved = false;
  let releaseCheckpoint!: () => void;
  let checkpointGate = new Promise<void>(resolve => { releaseCheckpoint = resolve; });

  const port: SessionLogPort = {
    findEntriesOnBranch: (q) => baseLog.findEntriesOnBranch(q),
    getEntry: (id) => baseLog.getEntry(id),
    appendMessage: (m) => baseLog.appendMessage(m),
    replaceMessages: (m) => baseLog.replaceMessages(m),
    hasMessageEntries: () => false,
    appendCustomEntry: async (customType, data) => {
      await checkpointGate;
      checkpointResolved = true;
      return baseLog.appendCustomEntry(customType, data);
    },
  };

  const { persistence } = await PiSessionPersistence.open(port);
  const eventsSeen: string[] = [];
  let step = 0;
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

  const streamSimple = () => {
    const current = step++;
    const stream = createAssistantMessageEventStream();
    const calls: Array<{ name: string; args: Record<string, JsonValue> }> = [
      { name: "snapshot", args: {} },
      { name: "snapshot", args: {} },
      { name: "snapshot", args: {} },
      { name: "click", args: { target: "@1" } },
    ];
    const chosen = calls[current];
    const message: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage,
      stopReason: chosen ? "toolUse" : "stop",
      timestamp: Date.now(),
      content: chosen
        ? [{ type: "toolCall", id: `call-${current}`, name: chosen.name, arguments: chosen.args }]
        : [{ type: "text", text: "完成" }],
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: message.stopReason as "stop" | "toolUse", message });
      stream.end();
    });
    return stream;
  };

  let snapshotSawUnflushed = false;
  let clickSawFlushed = false;
  let pendingCheckpoint: Promise<string> | undefined;

  const streamWithInFlightCheckpoint = () => {
    if (step === 0) {
      checkpointResolved = false;
      pendingCheckpoint = persistence.appendCustomEntry("sideagent-task-results-v1", { inFlight: true });
    }
    return streamSimple();
  };

  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamWithInFlightCheckpoint),
    model,
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence,
    openStorage: async () => new MemoryStorage(),
    tools: [
      {
        name: "snapshot",
        label: "snapshot",
        description: "read page",
        parameters: Type.Object({}),
        execute: async (callId) => {
          if (callId === "call-0") {
            snapshotSawUnflushed = !checkpointResolved;
            releaseCheckpoint();
            await pendingCheckpoint;
          }
          if (callId === "call-2") {
            checkpointResolved = false;
            checkpointGate = new Promise<void>(resolve => setTimeout(resolve, 25));
            pendingCheckpoint = persistence.appendCustomEntry("sideagent-task-results-v1", { beforeWriteTool: true });
          }
          return { content: [{ type: "text", text: "unchanged page tree" }], details: {} };
        },
      },
      {
        name: "click",
        label: "click",
        description: "click element",
        parameters: Type.Object({ target: Type.String() }),
        execute: async () => {
          clickSawFlushed = checkpointResolved;
          return { content: [{ type: "text", text: "clicked @1" }], details: {} };
        },
      },
    ],
  });

  try {
    loop.subscribe(ev => {
      if (ev.type === "tool_execution_end") {
        eventsSeen.push(JSON.stringify(ev.result.content));
      }
    });

    await loop.prompt("测试只读不阻塞与重复检测");
    await loop.agent.waitForIdle();

    assert.equal(snapshotSawUnflushed, true, "read-only snapshot should not block waiting for in-flight IDB checkpoint");
    assert.equal(clickSawFlushed, true, "write tool should observe flushed checkpoint state");
    assert.equal(eventsSeen[0]!.includes("连续第"), false);
    assert.equal(eventsSeen[1]!.includes("连续第"), false);
    assert.equal(eventsSeen[2]!.includes("连续第 3 次同样的调用"), true);
  } finally {
    loop.dispose();
  }
});

test("AnswerSources.cited skips prefix rescans while citation-free and resolves citations as soon as <cite arrives", () => {
  const sources = new AnswerSources();
  sources.add("年度营收增长 42%，研发投入占比 18%。", "https://report.example/2026");
  const marked = sources.mark("年度营收增长 42%，研发投入占比 18%。");
  const id = /\[source:(s[0-9a-f]+)\]/.exec(marked)?.[1];
  assert.ok(id);

  let stream = "先看核心结论：";
  for (let i = 0; i < 30; i += 1) {
    stream += "这是一段不带引用的流式过渡文字。";
    assert.deepEqual(sources.cited(stream), []);
  }
  stream += `年度营收增长 42%<cite source="${id}" anchor="年度营收增长 42%"/>。`;
  const resolved = sources.cited(stream);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]!.id, id);

  const sharedTail = "——以上数据均来自年度公开报告摘要，请按需核对。";
  const firstAnswer = `第一段不含任何引用标签的说明文字，用来填充前缀长度一致${sharedTail}`;
  assert.deepEqual(sources.cited(firstAnswer), []);
  const replacementWithEarlyCite = `年度营收增长 42%<cite source="${id}" anchor="年度营收增长 42%"/>补齐长度${sharedTail}`;
  assert.ok(replacementWithEarlyCite.length >= firstAnswer.length);
  const replacementResolved = sources.cited(replacementWithEarlyCite);
  assert.equal(replacementResolved.length, 1);
  assert.equal(replacementResolved[0]!.id, id);
});
