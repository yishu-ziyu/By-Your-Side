import assert from "node:assert/strict";
import test from "node:test";
import { fromStoredState, LIVE_TASK_STATES, outcomeOf, queueEndOf, recordStateOf, toStoredState } from "./task-state.js";

test("存档里的旧词读得懂，写回去仍是旧词，旧版也能打开", () => {
  assert.equal(fromStoredState("aborted"), "cancelled");
  assert.equal(fromStoredState("error"), "failed");
  const oldWords = ["none", "running", "paused", "interrupted", "idle", "aborted", "error"];

  for (const live of LIVE_TASK_STATES) {
    assert.ok(oldWords.includes(toStoredState(live)), live);
    assert.equal(fromStoredState(toStoredState(live)), live);
    assert.equal(fromStoredState(live), live);
  }
  assert.equal(fromStoredState("乱写的"), "乱写的");
});

test("同一件任务停下、出错或做完，几份记录说的是同一回事", () => {
  const record = (live: Parameters<typeof outcomeOf>[0], resumable = false) => recordStateOf({ live, checkedDone: false, resumable: () => resumable });

  assert.deepEqual([record("cancelled"), queueEndOf("cancelled"), outcomeOf("cancelled", true)], ["cancelled", "cancelled", "stopped"]);
  assert.deepEqual([record("failed"), queueEndOf("failed"), outcomeOf("failed", true)], ["failed", "failed", "error"]);
  assert.deepEqual([record("idle"), queueEndOf("idle"), outcomeOf("idle", true)], ["completed", "completed", "complete"]);
  assert.deepEqual([record("idle", true), outcomeOf("idle", false)], ["waiting", "partial"]);
});

test("排队中的任务：取消优先，没开始的不算进行中，重启后拿不准的算中断", () => {
  const record = (queued: Parameters<typeof recordStateOf>[0]["queued"], live: Parameters<typeof outcomeOf>[0] = "none") => recordStateOf({ queued, live, checkedDone: false, resumable: () => false });

  assert.equal(record("cancelled", "running"), "cancelled");
  assert.equal(record("queued"), "queued");
  assert.equal(record("suspended"), "interrupted");
  assert.equal(record("unknown", "idle"), "interrupted");
  assert.equal(record("running", "running"), "running");
});
