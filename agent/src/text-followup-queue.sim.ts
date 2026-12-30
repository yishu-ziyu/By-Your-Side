import assert from "node:assert/strict";
import { idleSession } from "../../scripts/acceptance/fixtures/agent-session.js";
import test from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { ConversationManager } from "./conversation-manager.js";
import { FollowUpJournal } from "./follow-up-journal.js";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makeItem(conversationId: string, requestId: string, text: string) {
  return {requestId, conversationId, source: "text" as const, action: "start" as const, expectedRunId: null, text};
}

test("TextFollowUpQueue: FIFO 顺序、按 requestId 幂等、中止清空与多会话隔离", async () => {
  for (const seed of [11, 29, 73, 137, 251]) {
    const next = rng(seed);
    const queue = new FollowUpJournal();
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
        const item = makeItem(cid, reqId, `q-${reqId}`);
        const accepted = await queue.add(item,item,null,true,queue.generation(cid)).then(()=>true,()=>false);
        const shouldAccept = !seenSet.has(reqId);
        assert.equal(accepted, shouldAccept, `seed=${seed} step=${step} idempotency`);
        if (shouldAccept) {
          seenSet.add(reqId);
          list.push(reqId);
        }
      } else if (op < 0.78) {
        const popped = queue.peek(cid);
        if (popped) {
          await queue.claim(popped);
          await queue.settle(popped,'accepted','run-'+step);
        }
        const want = list.shift();
        assert.equal(popped?.request?.requestId, want, `seed=${seed} step=${step} fifo`);
      } else if (op < 0.92) {
        const cleared = (await queue.cancel(cid)).length;
        assert.equal(cleared, list.length, `seed=${seed} step=${step} clear count`);
        list.length = 0;
      } else {
        assert.equal(queue.peek(cid)?.request?.requestId, list[0], `seed=${seed} step=${step} peek`);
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
        ...idleSession,
        availableModels: async () => [],
        thinkingInfo: () => null,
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
        control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false, abortTeam: () => {}, teamView: () => null },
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

test("追问撤回启动后仍在队首，中止推进代次", async () => {
  const q = new FollowUpJournal();
  const g0 = q.generation("c1");
  const a = makeItem("c1","r-a","A"), b = makeItem("c1","r-b","B");
  await q.add(a,a,'run',true,g0);
  await q.add(b,b,'run',true,g0);
  const first = await q.claim(q.peek("c1")!);
  assert.equal(first.root, "r-a");
  await q.settle(first,'waiting');
  assert.equal(q.peek("c1")?.root, "r-a");
  assert.equal(q.generation("c1"), g0);
  await q.cancel("c1");
  assert.notEqual(q.generation("c1"), g0);
  assert.equal(q.size("c1"), 0);
});

test("排着的追问：刚连上又闪断一下也会接着答；断开期间答完的，重连后不再显示排队", async () => {
  const { manager, started, finishRun } = createConcurrentTextHarness();
  await manager.ensureDefault();
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const ask = (requestId: string, action: "start" | "steer", text: string) => manager.handleMessage({ type: "task_action", request: { requestId, conversationId: "default", source: "text", action, expectedRunId: action === "steer" ? manager.getTaskProgress("default")?.runId ?? null : null, text } });
  await ask("a", "start", "先查甲");
  await wait();
  await ask("b", "steer", "再说说乙");
  await wait();
  manager.disconnect();
  finishRun();
  await wait();
  manager.reconnect();
  manager.disconnect();
  manager.reconnect();
  await wait();
  assert.deepEqual(started.map(item => item.text), ["先查甲", "再说说乙"]);
  manager.disconnect();
  finishRun();
  manager.reconnect();
  const replayed: ServerMessage[] = [];
  manager.replayState(message => replayed.push(message));
  const statuses = replayed.flatMap(message => message.type === "agent_event" && message.event.kind === "notice" && message.event.receipt?.requestId === "b" ? [message.event.receipt.status] : []);
  assert.deepEqual(statuses, ["accepted"]);
  manager.dispose();
});

test("排着的追问：任务在侧栏断开时做完，重新连上后自动接着答", async () => {
  const { manager, started, finishRun } = createConcurrentTextHarness();
  await manager.ensureDefault();
  const ask = (requestId: string, action: "start" | "steer", text: string) => manager.handleMessage({ type: "task_action", request: { requestId, conversationId: "default", source: "text", action, expectedRunId: action === "steer" ? manager.getTaskProgress("default")?.runId ?? null : null, text } });
  await ask("a", "start", "先查甲");
  await new Promise(resolve => setImmediate(resolve));
  await ask("b", "steer", "再说说乙");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 1);
  manager.disconnect();
  finishRun();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 1);
  manager.reconnect();
  manager.disconnect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.length, 1);
  manager.reconnect();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started.map(item => item.text), ["先查甲", "再说说乙"]);
  manager.dispose();
});
