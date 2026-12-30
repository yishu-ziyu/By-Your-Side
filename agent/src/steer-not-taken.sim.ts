import assert from "node:assert/strict";
import { test } from "node:test";
import { idleSession } from "../../scripts/acceptance/fixtures/agent-session.js";
import type { ServerMessage } from "../../shared/protocol.js";
import type { TaskReceipt } from "../../shared/task-actions.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import { ConversationManager } from "./conversation-manager.js";
import { TaskActionRejected } from "./task-dispatcher.js";
import { TaskProgress } from "./task-progress.js";

const picture = { type: "image", id: "p1", name: "图.png", mimeType: "image/png", dataBase64: "AAAA" } as const;

function harness(overrides: Record<string, unknown>, restored: TaskProgressSnapshot | null = null) {
  const stored: string[] = [], receipts: TaskReceipt[] = [], errors: string[] = [];
  let streaming = false;
  const manager = new ConversationManager(async (_id, emit) => ({
    session: {
      ...idleSession,
      modelName: () => "custom/fixture",
      available: true,
      isStreaming: () => streaming,
      isHeld: () => false,
      abort: () => {},
      settleAnswerGate: () => {},
      readPersistedTaskResults: () => structuredClone(restored),
      persistRecoveryAttachments: (_run: string | null, sent?: Array<{ id: string }>) => { stored.push(...(sent ?? []).map(item => item.id)); },
      persistAcceptedTask: (_snapshot: unknown, sent?: Array<{ id: string }>) => { stored.push(...(sent ?? []).map(item => item.id)); },
      startTask: () => {
        streaming = true;
        emit({ type: "status", state: "running" });
        emit({ type: "agent_event", event: { kind: "agent_start" } });
      },
      dispose: () => {},
      ...overrides,
    },
    rpc: { rejectAll: () => {} },
    control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false, abortTeam: () => {} },
    onHandToUser: () => {},
    onWaitForCondition: () => {},
    handleMessage: () => {},
    dispose: () => {},
  }) as never, (message: ServerMessage) => {
    if (message.type === "agent_event" && message.event.kind === "notice" && message.event.receipt) receipts.push(message.event.receipt);
    if (message.type === "agent_event" && message.event.kind === "error") errors.push(message.event.message);
  });
  const act = (requestId: string, action: "start" | "steer", text: string, withPicture = false) => manager.handleMessage({
    type: "task_action",
    request: { requestId, conversationId: "default", source: "voice", action, expectedRunId: action === "steer" ? manager.getTaskProgress("default")?.runId ?? null : null, text, ...(withPicture ? { attachments: [picture] } : {}) },
  } as never);

  return { manager, act, stored, receipts, errors };
}

test("从输入框给中断的任务补两项要求：回复里带着“还没继续”，不当成已经开始做", async () => {
  const h = harness({ routeTaskInput: async (_text: string, tasks: Array<{ id: string }>) => ["再加一列", "换成英文"].map(text => ({ action: "steer", taskId: tasks[0]!.id, text })) }, interruptedTask());
  await h.manager.ensureDefault();
  await h.manager.handleMessage({ type: "task_action", request: { requestId: "b", conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "再加一列，换成英文" } } as never);
  const receipt = h.receipts.find(item => item.requestId === "b");
  assert.deepEqual([receipt?.action, receipt?.status, receipt?.taskState], ["steer", "accepted", "interrupted"]);
  h.manager.dispose();
});

function interruptedTask(): TaskProgressSnapshot {
  const progress = new TaskProgress("default");
  progress.request("整理订单");
  progress.interrupt("connection_lost");

  return progress.snapshot();
}

test("接管期间的补充没收下：要求退回，附件也不存", async () => {
  let held = false;
  const h = harness({ isHeld: () => held, queueSteerForResume: () => { throw new TaskActionRejected("任务没有暂停，补充要求未保存。", "none"); } });
  await h.manager.ensureDefault();
  await h.act("a", "start", "整理订单");
  const before = h.manager.getTaskProgress("default")?.recoveryInput;
  held = true;
  await h.act("b", "steer", "再加一列", true);
  assert.equal(h.receipts.at(-1)?.status, "rejected");
  assert.deepEqual(h.manager.getTaskProgress("default")?.recoveryInput, before);
  assert.deepEqual(h.stored, []);
  h.manager.dispose();
});

test("补充已经送到、只是没存上：说收到了但没存下，不报成没送达", async () => {
  let full = false, held = false, taken = 0;
  const fail = () => { if (full) throw new Error("磁盘满了"); };
  const h = harness({ isHeld: () => held, queueSteerForResume: () => { taken += 1; }, persistRecoveryAttachments: fail, persistTaskResults: fail });
  await h.manager.ensureDefault();
  await h.act("a", "start", "整理订单");
  held = full = true;
  await h.act("b", "steer", "再加一列", true);
  assert.equal(taken, 1);
  assert.equal(h.receipts.at(-1)?.status, "accepted");
  assert.ok(h.errors.some(message => /没能存下来/.test(message)));
  h.manager.dispose();
});

test("中断的任务存不下新要求：如实说没存下，原任务不变", async () => {
  let full = false;
  const h = harness({ persistAcceptedTask: () => { if (full) throw new Error("磁盘满了"); } }, interruptedTask());
  await h.manager.ensureDefault();
  const before = h.manager.getTaskProgress("default");
  assert.equal(before?.state, "interrupted");
  full = true;
  await h.act("b", "steer", "再加一列", true);
  assert.equal(h.receipts.at(-1)?.status, "rejected");
  assert.deepEqual(h.stored, [], "没收下的附件也不留");
  assert.match(h.receipts.at(-1)!.message, /没能存下来/);
  assert.deepEqual(h.manager.getTaskProgress("default")?.recoveryInput, before?.recoveryInput);
  h.manager.dispose();
});

test("中断的任务已经存下新要求、只是后面的记录没存上：报收到，不让人再发一遍", async () => {
  const h = harness({ persistTaskResults: () => { throw new Error("磁盘满了"); } }, interruptedTask());
  await h.manager.ensureDefault();
  await h.act("b", "steer", "再加一列", true);
  assert.equal(h.receipts.at(-1)?.status, "accepted");
  assert.deepEqual(h.stored, ["p1"]);
  h.manager.dispose();
});

test("文字插话等归属判断期间旧回答先停，改方向送达后才解除等待", async () => {
  const order: string[] = [];
  const h = harness({
    holdTextForRouting: () => { order.push("hold"); return () => order.push("release"); },
    routeTaskInput: async (text: string, tasks: Array<{ id: string }>) => {
      order.push("route");
      return [{ action: "steer", taskId: tasks[0]!.id, text }];
    },
    steerCurrentTask: async () => { order.push("steer"); },
  });
  try {
    await h.manager.ensureDefault();
    await h.act("a", "start", "翻译原文");
    await h.manager.handleMessage({ type: "task_action", request: {
      requestId: "b", conversationId: "default", source: "text", action: "steer",
      expectedRunId: h.manager.getTaskProgress("default")!.runId!, text: "改一下：只列出英文名称。",
    } });
    assert.deepEqual(order, ["hold", "route", "steer", "release"]);
    assert.equal(h.receipts.at(-1)?.status, "accepted");
  } finally { h.manager.dispose(); }
});
