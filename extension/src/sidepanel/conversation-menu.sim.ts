import assert from "node:assert/strict";
import test from "node:test";
import { conversationMenuTier, conversationMenuTime, conversationStatus, moveConversationIndex, blocksOnYou, switcherWaitingTier } from "./conversation-menu.js";
import { conversationOutcome } from "./selectors.js";

const now = new Date(2026, 11, 24, 20, 20).getTime();
const hour = 3_600_000;
const statusOf = (c: Parameters<typeof conversationOutcome>[0], extra?: Parameters<typeof conversationOutcome>[1]) => conversationStatus(c, conversationOutcome(c, extra));

test("each conversation says its state once, and only when there is something to do or fix", () => {
  assert.deepEqual(statusOf({ state: "user", title: "申请" }), { kind: "waiting", label: "等你" });
  assert.deepEqual(statusOf({ state: "idle", checkpoint: "interrupted", ending: "页面现在归你", title: "申请" }), { kind: "waiting", label: "没做完" });
  assert.deepEqual(statusOf({ state: "running", title: "整理" }), { kind: "running", label: "进行中" });
  assert.deepEqual(statusOf({ state: "running", waiting: true, title: "订位" }), { kind: "waiting", label: "等你" });
  assert.deepEqual(statusOf({ state: "idle", checkpoint: "unavailable", title: "文档" }), { kind: "error", label: "出错" });
  assert.equal(statusOf({ state: "idle", title: "视频" }, { task: { outcome: "stopped", done: "", unfinished: [], next: "" } }), null);
  assert.equal(statusOf({ state: "idle", title: "天气" }, { completed: true }), null);
});

test("what waits for the user comes first, then what is running, then everything by time", () => {
  const tiers = [{ kind: "waiting", label: "" }, { kind: "running", label: "" }, { kind: "error", label: "" }, null] as const;
  assert.deepEqual(tiers.map(conversationMenuTier), [0, 1, 2, 2]);
});

test("the time never repeats its group heading", () => {
  assert.equal(conversationMenuTime(now - 3 * hour, now), "3 小时前");
  assert.equal(conversationMenuTime(new Date(2026, 11, 23, 9, 5).getTime(), now), "09:05");
  assert.equal(conversationMenuTime(new Date(2026, 11, 2, 9, 5).getTime(), now), "12月2日");
});

test("arrow keys wrap around", () => {
  assert.deepEqual([[-1, 1, 4], [-1, -1, 4], [3, 1, 4], [0, -1, 4], [0, 1, 0]].map(([at, by, total]) => moveConversationIndex(at!, by!, total!)), [0, 3, 0, 3, -1]);
});

test("switcherWaitingTier matches full conversationOutcome + conversationStatus + conversationMenuTier across every waiting/running state", () => {
  const states = ["idle", "running", "user"] as const;
  const checkpoints = [undefined, "interrupted", "unavailable"] as const;
  const waitings = [undefined, false, true] as const;

  for (const state of states) {
    for (const checkpoint of checkpoints) {
      for (const waiting of waitings) {
        const summary = { state, title: "任务", ...(checkpoint ? { checkpoint } : {}), ...(waiting !== undefined ? { waiting } : {}) };
        if (!(state === "running" || state === "user" || checkpoint === "interrupted")) continue;
        const expected = conversationMenuTier(statusOf(summary));
        assert.equal(switcherWaitingTier(summary), expected, JSON.stringify(summary));
      }
    }
  }
});

test("the top bar dot lights only when another conversation is stopped until you act", () => {
  assert.equal(blocksOnYou({ state: "user" }), true);
  assert.equal(blocksOnYou({ state: "running", waiting: true }), true);
  assert.equal(blocksOnYou({ state: "running" }), false);
  assert.equal(blocksOnYou({ state: "idle" }), false);
  assert.equal(blocksOnYou({ state: "idle", checkpoint: "interrupted" }), false);
  assert.equal(blocksOnYou({ state: "idle", checkpoint: "unavailable" }), false);
});
