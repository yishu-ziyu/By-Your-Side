import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { ConversationManager } from "./conversation-manager.js";
import { TextFollowUpQueue, type QueuedTextFollowUp } from "./text-followup-queue.js";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeItem(cid: string, id: string, text: string, conversationOnly = true): QueuedTextFollowUp {
  return {
    request: {
      requestId: id,
      conversationId: cid,
      source: "text",
      action: "start",
      expectedRunId: null,
      text,
    },
    inputOptions: conversationOnly ? { conversationOnly: true, pageObservation: "on-demand" } : undefined,
  };
}

test("TextFollowUpQueue: FIFO 顺序、按 requestId 幂等、中止清空与多会话隔离", () => {
  for (const seed of [11, 29, 73, 137, 251]) {
    const next = rng(seed);
    const queue = new TextFollowUpQueue();
    const expected = new Map<string, string[]>();
    const seen = new Map<string, Set<string>>();
    const cids = ["c1", "c2", "c3"];
    let seq = 0;

    for (let step = 0; step < 240; step++) {
      const cid = cids[Math.floor(next() * cids.length)]!;
      const op = next();
      const list = expected.get(cid) ?? [];
      const seenSet = seen.get(cid) ?? new Set<string>();
      expected.set(cid, list);
      seen.set(cid, seenSet);

      if (op < 0.45) {
        const reuse = list.length > 0 && next() < 0.25;
        const reqId = reuse ? list[Math.floor(next() * list.length)]! : `req-${++seq}`;
        const accepted = queue.enqueue(cid, makeItem(cid, reqId, `q-${reqId}`));
        const shouldAccept = !seenSet.has(reqId);
        assert.equal(accepted, shouldAccept, `seed=${seed} step=${step} idempotency`);
        if (shouldAccept) {
          seenSet.add(reqId);
          list.push(reqId);
        }
      } else if (op < 0.78) {
        const popped = queue.shift(cid);
        const want = list.shift();
        assert.equal(popped?.request.requestId, want, `seed=${seed} step=${step} fifo`);
      } else if (op < 0.92) {
        const cleared = queue.clear(cid);
        assert.equal(cleared, list.length, `seed=${seed} step=${step} clear count`);
        list.length = 0;
      } else {
        assert.equal(queue.peek(cid)?.request.requestId, list[0], `seed=${seed} step=${step} peek`);
      }

      for (const other of cids) {
        assert.equal(queue.size(other), (expected.get(other) ?? []).length, `seed=${seed} step=${step} size(${other})`);
      }
    }
  }
});

function createConcurrentTextHarness() {
  let summaries: ConversationSummary[] = [];
  const emitted: ServerMessage[] = [];
  const pumps = new Map<string, (msg: ServerMessage) => void>();
  const streaming = new Map<string, boolean>();
  const started: Array<{ text: string; options?: unknown }> = [];
  const persistence: ConversationPersistence = {
    load: () => structuredClone(summaries),
    save: (next) => { summaries = structuredClone(next); },
    saveReading: () => {},
  };

  const manager = new ConversationManager(
    async (id, emit) => {
      pumps.set(id, emit);
      const session = {
        modelName: () => "custom/fixture",
        available: true,
        isStreaming: () => streaming.get(id) ?? false,
        isHeld: () => false,
        executionEpoch: () => 0,
        setThinking: () => {},
        emitThinkingLevel: () => {},
        bindTaskResults: () => {},
        bindDeliveryRun: () => {},
        bindVoiceTurnGate: () => {},
        bindConversationContext: () => {},
        bindVisitedUrls: () => {},
        readPersistedTaskResults: () => null,
        persistTaskResults: () => {},
        persistAcceptedTask: () => {},
        flushPersistence: async () => {},
        waitForStop: async () => {},
        abort: () => { streaming.set(id, false); },
        settleAnswerGate: () => {},
        routeTaskInput: async (text: string) => [{ action: "chat" as const, taskId: null, text }],
        startTask: (text: string, _ctx?: unknown, _att?: unknown, options?: unknown) => {
          started.push({ text, options });
          streaming.set(id, true);
          emit({ type: "status", state: "running" });
          emit({ type: "agent_event", event: { kind: "agent_start" } });
        },
        dispose: () => {},
      };
      return {
        session,
        rpc: { rejectAll: () => {} },
        control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false, abortTeam: () => {} },
        onHandToUser: () => {},
        onWaitForCondition: () => {},
        handleMessage: () => {},
        dispose: () => {},
      } as never;
    },
    (msg) => emitted.push(msg),
    persistence,
  );

  const finishRun = (id = "default") => {
    streaming.set(id, false);
    const emit = pumps.get(id)!;
    emit({ type: "agent_event", event: { kind: "agent_end" } });
    emit({ type: "status", state: "idle" });
  };

  return { manager, emitted, started, finishRun };
}

test("ConversationManager: 运行中文字追问 routed.chat 不撞忙锁也不弹另开会话，首轮结束后自动接着答", async () => {
  const { manager, emitted, started, finishRun } = createConcurrentTextHarness();
  await manager.ensureDefault();

  await manager.handleMessage({
    type: "task_action",
    request: {
      requestId: "req-yt-1",
      conversationId: "default",
      source: "text",
      action: "start",
      expectedRunId: null,
      text: "打开 youtube",
    },
  });
  assert.equal(started.length, 1);
  assert.equal(started[0]!.text, "打开 youtube");

  await manager.handleMessage({
    type: "task_action",
    request: {
      requestId: "req-yt-2",
      conversationId: "default",
      source: "text",
      action: "steer",
      expectedRunId: manager.getTaskProgress("default")?.runId ?? null,
      text: "我现在有 YouTube 的会员，但是我不知道会员有什么用",
    },
  });

  const receipts = emitted
    .filter((m): m is Extract<ServerMessage, { type: "agent_event" }> => m.type === "agent_event" && m.event.kind === "notice" && !!m.event.receipt)
    .map((m) => (m.event as Extract<typeof m.event, { kind: "notice" }>).receipt!);
  const followUpReceipt = receipts.find((r) => r.requestId === "req-yt-2");
  assert.ok(followUpReceipt, "应发出排队回执");
  assert.equal(followUpReceipt?.status, "queued");
  assert.equal(followUpReceipt?.newConversationRequest, undefined, "不得弹出另开会话拒绝卡");
  assert.equal(started.length, 1, "首轮未结束前不抢占主会话");

  finishRun("default");
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(started.length, 2, "首轮结束后应自动启动排队追问");
  assert.equal(started[1]!.text, "我现在有 YouTube 的会员，但是我不知道会员有什么用");
  assert.deepEqual(started[1]!.options, { conversationOnly: true, pageObservation: "on-demand" });

  const drainedReceipt = emitted
    .filter((m): m is Extract<ServerMessage, { type: "agent_event" }> => m.type === "agent_event" && m.event.kind === "notice" && !!m.event.receipt)
    .map((m) => (m.event as Extract<typeof m.event, { kind: "notice" }>).receipt!)
    .filter((r) => r.requestId === "req-yt-2")
    .at(-1);
  assert.equal(drainedReceipt?.status, "accepted", "排队追问启动后必须用原 requestId 发出 accepted，清掉输入框送达提示");

  manager.dispose();
});

test("ConversationManager: 用户中止首轮后，排队的文字追问被清空且不会复活", async () => {
  const { manager, started, finishRun } = createConcurrentTextHarness();
  await manager.ensureDefault();

  await manager.handleMessage({
    type: "task_action",
    request: { requestId: "req-a1", conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "打开 youtube" },
  });
  await manager.handleMessage({
    type: "task_action",
    request: { requestId: "req-a2", conversationId: "default", source: "text", action: "steer", expectedRunId: manager.getTaskProgress("default")?.runId ?? null, text: "顺手追问" },
  });

  await manager.handleMessage({ type: "abort", conversationId: "default" });
  finishRun("default");
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(started.length, 1, "中止后排队的追问不得自动启动");
  manager.dispose();
});

test("ConversationManager: 点停止后、助手还没真正停稳时发的下一句，停稳后照常回答", async () => {
  const { manager, started, finishRun } = createConcurrentTextHarness();
  await manager.ensureDefault();
  const say = (requestId: string, text: string) => manager.handleMessage({
    type: "task_action",
    request: { requestId, conversationId: "default", source: "text", action: "start", expectedRunId: manager.getTaskProgress("default")?.runId ?? null, text },
  });

  await say("req-s1", "翻译这一页");
  await say("req-s2", "停止前排的话");
  await manager.handleMessage({ type: "abort", conversationId: "default" });
  await say("req-s3", "停止后新发的话");
  finishRun("default");
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(started.map((s) => s.text), ["翻译这一页", "停止后新发的话"], "停止前排的丢掉，停止后发的要执行");
  manager.dispose();
});

test("TextFollowUpQueue: clear 递增 generation 且 prepend 保持队首顺序", () => {
  const q = new TextFollowUpQueue();
  const g0 = q.generation("c1");
  const a = { request: { requestId: "r-a", conversationId: "c1", source: "text" as const, action: "start" as const, expectedRunId: null, text: "A" } };
  const b = { request: { requestId: "r-b", conversationId: "c1", source: "text" as const, action: "start" as const, expectedRunId: null, text: "B" } };
  q.enqueue("c1", a);
  q.enqueue("c1", b);
  const first = q.shift("c1")!;
  assert.equal(first.request.requestId, "r-a");
  q.prepend("c1", first);
  assert.equal(q.peek("c1")?.request.requestId, "r-a");
  assert.equal(q.generation("c1"), g0);
  q.clear("c1");
  assert.ok(q.generation("c1") > g0);
  assert.equal(q.size("c1"), 0);
});
