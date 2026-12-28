import assert from "node:assert/strict";
import test from "node:test";
import { SOFT_YIELD_IDLE_MS, SoftYieldController, type SoftYieldSnapshot } from "./soft-yield.js";

function createHarness(idleMs = SOFT_YIELD_IDLE_MS) {
  let now = 1000;
  let seq = 0;
  const timers = new Map<number, { due: number; fn: () => void }>();
  const events: SoftYieldSnapshot[] = [];

  const ctrl = new SoftYieldController({
    clock: () => now,
    idleMs,
    schedule: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { due: now + ms, fn });
      return { clear: () => timers.delete(id) };
    },
    onTabState: (snap) => events.push({ ...snap }),
  });

  const advance = (ms: number) => {
    now += ms;
    while (true) {
      const next = [...timers.entries()].filter(([, t]) => t.due <= now).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      timers.delete(next[0]);
      next[1].fn();
    }
  };

  return { ctrl, advance, events, now: () => now };
}

test("soft yield activates on user touch, resets idle timer on continued typing, and auto-resumes after 2.5s", async () => {
  const { ctrl, advance, events } = createHarness(2500);

  assert.equal(ctrl.onUserActivity(10, { kind: "pointerdown", x: 50, y: 50, wallTime: 1000 }, ["c1"], () => false), true);
  assert.equal(ctrl.isYielding("c1", 10), true);
  assert.equal(ctrl.isYielding("c1", 11), false);
  assert.equal(events.at(-1)?.active, true);

  let settled = false;
  const waiter = ctrl.waitUntilResumed("c1", 10).then((res) => { settled = true; return res; });

  advance(2000);
  assert.equal(settled, false);
  ctrl.onUserActivity(10, { kind: "input", wallTime: 3000 }, ["c1"], () => false);

  advance(2000);
  assert.equal(settled, false, "continued typing pushes auto-resume forward");

  advance(500);
  const res = await waiter;
  assert.deepEqual(res, { waited: true, reason: "auto_idle", userTouched: true });
  assert.equal(ctrl.isYielding("c1", 10), false);
  assert.equal(events.at(-1)?.active, false);
});

test("IME composition suspends auto-resume until compositionend plus idle window", async () => {
  const { ctrl, advance, events } = createHarness(2500);

  ctrl.onUserActivity(10, { kind: "compose", active: true, wallTime: 1000 }, ["c1"], () => false);
  assert.equal(ctrl.isYielding("c1", 10), true);
  assert.equal(events.at(-1)?.composing, true);

  const waiter = ctrl.waitUntilResumed("c1", 10);
  advance(20_000);
  assert.equal(ctrl.isYielding("c1", 10), true, "never auto-resumes while IME is composing");

  ctrl.onUserActivity(10, { kind: "compose", active: false, wallTime: 21_000 }, ["c1"], () => false);
  assert.equal(events.at(-1)?.composing, false);

  advance(2400);
  assert.equal(ctrl.isYielding("c1", 10), true);

  advance(100);
  const res = await waiter;
  assert.equal(res.reason, "auto_idle");
  assert.equal(ctrl.isYielding("c1", 10), false);
});

test("modifier keys, field_state, spa_nav, and formally user-held conversations never trigger soft yield", () => {
  const { ctrl } = createHarness(2500);

  assert.equal(ctrl.onUserActivity(10, { kind: "keydown", key: "Shift", wallTime: 1000 }, ["c1"], () => false), false);
  assert.equal(ctrl.onUserActivity(10, { kind: "keydown", key: "Escape", wallTime: 1000 }, ["c1"], () => false), false);
  assert.equal(ctrl.onUserActivity(10, { kind: "field_state", wallTime: 1000 }, ["c1"], () => false), false);
  assert.equal(ctrl.onUserActivity(10, { kind: "input", fromChange: true, wallTime: 1000 }, ["c1"], () => false), false);
  assert.equal(ctrl.onUserActivity(10, { kind: "spa_nav", navType: "push", url: "https://a.test/b", wallTime: 1000 }, ["c1"], () => false), false);
  assert.equal(ctrl.onUserActivity(10, { kind: "click", x: 10, y: 10, wallTime: 1000 }, ["c1"], () => true), false);
  assert.equal(ctrl.isYielding("c1", 10), false);
});

test("manual resume, steer, and abort immediately wake blocked tool waiters with exact reason", async () => {
  const { ctrl } = createHarness(2500);

  ctrl.onUserActivity(10, { kind: "click", x: 20, y: 20, wallTime: 1000 }, ["c1"], () => false);
  const w1 = ctrl.waitUntilResumed("c1", 10);
  assert.equal(ctrl.resumeTab(10, "manual_resume"), true);
  assert.deepEqual(await w1, { waited: true, reason: "manual_resume", userTouched: true });

  ctrl.onUserActivity(10, { kind: "keydown", key: "a", wallTime: 2000 }, ["c1"], () => false);
  const w2 = ctrl.waitUntilResumed("c1", 10);
  assert.equal(ctrl.resumeConversation("c1", "steer"), true);
  assert.deepEqual(await w2, { waited: true, reason: "steer", userTouched: true });

  ctrl.onUserActivity(10, { kind: "pointerdown", x: 10, y: 10, wallTime: 3000 }, ["c1"], () => false);
  const abort = new AbortController();
  const w3 = ctrl.waitUntilResumed("c1", 10, abort.signal);
  abort.abort();
  assert.deepEqual(await w3, { waited: true, reason: "cancelled", userTouched: true });
});

test("手动修改在空闲后保留，旧读和并发的旧写不能越过新修改", () => {
  const { ctrl, advance } = createHarness(2500);
  const pending = ctrl.pageState("c1", 10);
  const touch = () => ctrl.onUserActivity(10, { kind: "input", wallTime: 1000 }, ["c1"], () => false);
  touch();
  assert.equal(pending.canWrite(), false);
  advance(3000);
  assert.equal(ctrl.isYielding("c1",10), false);
  assert.equal(ctrl.pageState("c1", 10).canWrite(), false);
  assert.equal(ctrl.pageState("c1", 11).canWrite(), true);
  const observation = ctrl.pageState("c1",10);
  touch();
  advance(3000);
  observation.observed("snapshot", { text: "旧内容" });
  assert.equal(ctrl.pageState("c1",10).canWrite(), false);
  ctrl.pageState("c1",10).observed("page_text", {text:"", totalChars:0, tabId:10});
  assert.equal(ctrl.pageState("c1",10).canWrite(), false);
  ctrl.pageState("c1",10).observed("page_text", {text:"新内容", tabId:11});
  assert.equal(ctrl.pageState("c1",10).canWrite(), false);
  ctrl.pageState("c1",10).observed("page_text", {text:"新内容", tabId:10});
  assert.equal(ctrl.pageState("c1",10).canWrite(), true);
  assert.equal(pending.canWrite(), false);
  touch();
  ctrl.clearConversation("c1");
  assert.equal(ctrl.pageState("c1",10).canWrite(), true);
});
