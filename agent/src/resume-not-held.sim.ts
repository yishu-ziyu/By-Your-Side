import assert from "node:assert/strict";
import { test } from "node:test";
import { ConversationManager } from "./conversation-manager.js";

test("没有暂停的任务收到不够明确的续做话：照实说，不说仍在暂停", async () => {
  const snapshot = { state: "idle", runId: "r", controlVersion: 1 };
  const entry = { summary: {}, runtime: { session: { isHeld: () => false, isStreaming: () => false, settleAnswerGate: () => false }, control: { isGroupHeld: () => false } } };
  const manager = Object.assign(Object.create(ConversationManager.prototype), {
    lifecycle: "connected", entries: new Map([["c", entry]]), pendingHandoffs: new Map(), controlVersions: new Map([["c", 1]]),
    observers: new Map(), taskQueue: { get() {} }, getTaskProgress: () => snapshot,
  });
  await assert.rejects(
    manager.executeDispatchedTaskAction({ conversationId: "c", requestId: "q", expectedRunId: "r", source: "text", text: "明天再继续", action: "resume" }, "任务", () => true),
    (error: Error) => {
      assert.doesNotMatch(error.message, /仍在暂停|交还/);
      assert.match(error.message, /继续/);
      return true;
    },
  );
});
