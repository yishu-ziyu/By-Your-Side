import assert from "node:assert/strict";
import { test } from "node:test";
import { idleSession } from "../../scripts/acceptance/fixtures/agent-session.js";
import { conversationWorld } from "../../scripts/acceptance/fixtures/conversation-world.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { TaskActionRequest, TaskReceipt } from "../../shared/task-actions.js";
import { retryRequest } from "../../shared/task-retry.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import { ConversationManager } from "./conversation-manager.js";
import { SideCallError } from "./side-judgment.js";
import { TaskActionRejected } from "./task-dispatcher.js";
import { TaskProgress } from "./task-progress.js";

const page = { tabId: 7, title: "订单", url: "https://example.test/orders" };

function interrupted(): TaskProgressSnapshot {
  const progress = new TaskProgress("default");
  progress.request("整理订单", page);
  progress.interrupt("connection_lost");
  return progress.snapshot();
}

async function open(state: "interrupted" | "unfinished" | "finished" | "running", options: { held?: boolean; available?: boolean; steer?: () => void } = {}) {
  const resumed: TaskProgressSnapshot[] = [], receipts: TaskReceipt[] = [];
  const restored = state === "interrupted" ? interrupted() : null;
  let streaming = false, held = false;
  let send: (message: ServerMessage) => void = () => {};
  const manager = new ConversationManager(async (_id, emit) => ({
    session: {
      ...idleSession,
      modelName: () => "custom/fixture",
      available: options.available ?? true,
      isStreaming: () => streaming,
      isHeld: () => held,
      persistAcceptedTask: () => {},
      startTask: () => {
        streaming = true;
        send = emit as typeof send;
        send({ type: "status", state: "running" });
        send({ type: "agent_event", event: { kind: "agent_start" } });
      },
      abort: () => {},
      steerCurrentTask: async () => options.steer?.(),
      // WHY: 分派器不可用时走的是不带分项记录的补充。
      routeTaskInput: async () => { throw new SideCallError("timeout"); },
      settleAnswerGate: () => false,
      readPersistedTaskResults: () => structuredClone(restored),
      persistRecoveryAttachments: () => {},
      recoveryContext: async (_snapshot: unknown, context: unknown) => context,
      resumeInterruptedTask: async (snapshot: TaskProgressSnapshot) => { resumed.push(snapshot); },
      dispose: () => {},
    },
    rpc: { rejectAll: () => {} },
    control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false, abortTeam: () => {} },
    onHandToUser: () => {},
    onWaitForCondition: () => {},
    handleMessage: () => {},
    dispose: () => {},
  }) as never, (message: ServerMessage) => {
    if (message.type === "agent_event" && message.event.kind === "notice" && message.event.receipt) receipts.push(message.event.receipt);
  });
  await manager.ensureDefault();
  if (state !== "interrupted") {
    await manager.handleMessage({ type: "task_action", request: { requestId: "first", conversationId: "default", source: "voice", action: "start", expectedRunId: null, text: "整理订单", context: page } });
  }
  if (state === "unfinished" || state === "finished") {
    streaming = false;
    send({ type: "agent_event", event: { kind: "agent_end" } });
    send({ type: "status", state: "idle" });
    send({ type: "agent_event", event: { kind: "goal_check", status: state === "finished" ? "done" : "open", ...(state === "finished" ? {} : { remaining: "还差一列" }) } });
    assert.equal(manager.getTaskProgress("default")?.state, "idle");
  }
  held = options.held ?? false;
  let n = 0;
  const resume = async (text: string | undefined, source: TaskActionRequest["source"] = "text") => {
    const requestId = `r${++n}`;
    await manager.handleMessage({ type: "task_action", request: {
      requestId, conversationId: "default", source, action: "resume", expectedRunId: manager.getTaskProgress("default")?.runId ?? null, text,
      context: page,
    } });
    return receipts.filter(item => item.requestId === requestId).at(-1)!;
  };
  const submit = async (request: TaskActionRequest) => {
    await manager.handleMessage({ type: "task_action", request });
    return receipts.filter(item => item.requestId === request.requestId).at(-1)!;
  };
  return { manager, resume, resumed, submit };
}

const HANDOFF_WORDS = /暂停|交还/;

for (const state of ["interrupted", "unfinished"] as const) {
  test(`页面没交给用户（${state}）：“继续继续”直接接着原任务做`, async () => {
    const h = await open(state);
    try {
      const receipt = await h.resume("继续继续");
      assert.equal(receipt.status, "accepted", receipt.message);
      assert.equal(h.resumed.length, 1);
      assert.deepEqual(h.resumed[0]!.recoveryInput?.requirements, ["整理订单"], "重复的继续不算新要求");
    } finally { h.manager.dispose(); }
  });
}

test("页面没交给用户：继续时顺带说的话记进原任务，不丢", async () => {
  const h = await open("unfinished");
  try {
    const receipt = await h.resume("继续，日期列也带上");
    assert.equal(receipt.status, "accepted", receipt.message);
    assert.equal(h.resumed[0]!.recoveryInput?.requirements.at(-1), "继续，日期列也带上");
  } finally { h.manager.dispose(); }
});

test("页面没交给用户：问句和等待仍不继续，回话不提暂停和交还", async () => {
  const h = await open("unfinished");
  try {
    for (const text of ["可以继续吗", "先别继续", "等我说继续"]) {
      const receipt = await h.resume(text);
      assert.equal(receipt.status, "rejected", text);
      assert.doesNotMatch(receipt.message, HANDOFF_WORDS, text);
      assert.equal(receipt.recovery, "none", text);
    }
    assert.equal(h.resumed.length, 0);
  } finally { h.manager.dispose(); }
});

test("没有可接着做的任务：回话不提暂停和交还", async () => {
  const h = await open("finished");
  try {
    for (const text of ["继续", undefined]) {
      const receipt = await h.resume(text);
      assert.equal(receipt.status, "rejected", text ?? "button");
      assert.doesNotMatch(receipt.message, HANDOFF_WORDS, text ?? "button");
      assert.equal(receipt.recovery, "none");
    }
  } finally { h.manager.dispose(); }
});

test("页面交给用户时：没说清的话仍要确认", async () => {
  const h = await open("unfinished", { held: true });
  try {
    const receipt = await h.resume("看看吧");
    assert.equal(receipt.status, "rejected");
    assert.match(receipt.message, /交还/);
    assert.equal(h.resumed.length, 0);
  } finally { h.manager.dispose(); }
});

test("瞬时原因的拒绝才标可原样重试", async () => {
  const h = await open("interrupted", { available: false });
  try {
    const receipt = await h.resume("继续");
    assert.equal(receipt.status, "rejected", receipt.message);
    assert.equal(receipt.recovery, "retry");
  } finally { h.manager.dispose(); }
});

test("给了重试的补充，重试时真的能送到", async () => {
  let full = true, delivered = 0;
  const h = await open("running", { steer: () => {
    if (full) throw new TaskActionRejected("这条修改没有送到，原任务没变。请再发一次。", "retry");
    delivered++;
  } });
  try {
    const request: TaskActionRequest = { requestId: "s1", conversationId: "default", source: "text", action: "steer", expectedRunId: h.manager.getTaskProgress("default")!.runId!, text: "再加一列" };
    const refused = await h.submit(request);
    assert.equal(refused.recovery, "retry", refused.message);
    full = false;
    const again = await h.submit(retryRequest(request, null));
    assert.equal(again.status, "accepted", again.message);
    assert.equal(delivered, 1);
  } finally { h.manager.dispose(); }
});

test("分派要求存不下的补充：不给原样重试", async () => {
  let fail = false;
  const w = conversationWorld(undefined, {
    writeRecords: raw => { if (fail && raw.includes('"plans"')) throw new Error("无空间"); },
    route: (text, tasks) => [{ action: "steer", text, taskId: tasks[0]!.id }],
  });
  try {
    await w.manager.ensureDefault();
    await w.send("default", { text: "整理订单" });
    fail = true;
    const q = await w.send("default", { text: "再加一列", action: "steer" });
    assert.equal(w.last("default", q)?.status, "rejected");
    assert.equal(w.last("default", q)?.recovery, "none");
  } finally { w.manager.dispose(); }
});
