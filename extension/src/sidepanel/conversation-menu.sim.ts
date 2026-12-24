import assert from "node:assert/strict";
import { conversationDotKind, conversationMenuGroup, conversationMenuTier, isConversationAttention, moveConversationIndex, shouldShowConversationEnding } from "./conversation-menu.js";
import { conversationOutcome } from "./selectors.js";

const now = new Date("2026-12-24T20:20:00+08:00").getTime();
const hour = 3_600_000;

{
  const interrupted = { state: "idle" as const, checkpoint: "interrupted" as const, ending: "页面现在归你", title: "Risolino 申请", updatedAt: now - hour };
  const outcome = conversationOutcome(interrupted);
  assert.equal(isConversationAttention(interrupted, outcome), true);
  assert.equal(conversationMenuTier(interrupted, outcome), 1);
  assert.equal(conversationMenuGroup(interrupted, outcome, now), "等你");
  assert.equal(conversationDotKind(interrupted, outcome), "waiting");
  assert.equal(shouldShowConversationEnding(outcome, "", true), true);
}

{
  const running = { state: "running" as const, title: "整理表格", updatedAt: now - 10_000 };
  const outcome = conversationOutcome(running);
  assert.equal(isConversationAttention(running, outcome), true);
  assert.equal(conversationMenuTier(running, outcome), 0);
  assert.equal(conversationMenuGroup(running, outcome, now), "进行中");
  assert.equal(conversationDotKind(running, outcome), "running");
}

{
  const aborted = { state: "idle" as const, title: "YouTube 视频", updatedAt: now - 6 * hour };
  const outcome = conversationOutcome(aborted, { task: { outcome: "stopped", done: "", unfinished: [], next: "" } });
  assert.equal(isConversationAttention(aborted, outcome), false);
  assert.equal(conversationMenuTier(aborted, outcome), 2);
  assert.equal(conversationMenuGroup(aborted, outcome, now), "今天");
  assert.equal(conversationDotKind(aborted, outcome), null);
  assert.equal(shouldShowConversationEnding(outcome, "", false), false);
  assert.equal(shouldShowConversationEnding(outcome, "中止", false), true);
}

{
  const genericDone = { state: "idle" as const, title: "查天气", updatedAt: now - 26 * hour };
  const outcome = conversationOutcome(genericDone, { completed: true });
  assert.equal(conversationMenuGroup(genericDone, outcome, now), "昨天");
  assert.equal(shouldShowConversationEnding(outcome, "", false), false);

  const detailedDone = { state: "idle" as const, title: "对比方案", ending: "已整理 4 项差异", updatedAt: now - 26 * hour };
  const detailedOutcome = conversationOutcome(detailedDone);
  assert.equal(shouldShowConversationEnding(detailedOutcome, "", false), true);
}

{
  const errored = { state: "idle" as const, checkpoint: "unavailable" as const, title: "打开文档", updatedAt: now - 2 * hour };
  const outcome = conversationOutcome(errored);
  assert.equal(conversationDotKind(errored, outcome), "error");
  assert.equal(shouldShowConversationEnding(outcome, "", false), true);
}

{
  assert.equal(moveConversationIndex(-1, 1, 4), 0);
  assert.equal(moveConversationIndex(-1, -1, 4), 3);
  assert.equal(moveConversationIndex(0, 1, 4), 1);
  assert.equal(moveConversationIndex(3, 1, 4), 0);
  assert.equal(moveConversationIndex(0, -1, 4), 3);
  assert.equal(moveConversationIndex(0, 1, 0), -1);
}

console.log("conversation-menu.sim.ts: ok");
