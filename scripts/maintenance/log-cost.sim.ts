import assert from "node:assert/strict";
import { test } from "node:test";
import { callsOf, costOf } from "./log-cost.mjs";

const at = (second: number) => new Date(Date.UTC(2026, 11, 23, 0, 0, second)).toISOString();
const event = (second: number, type: string, data: object, runId: string | null = "r1", turn = 1) => ({ time: at(second), sessionId: "s1", runId, turn, type, data });
const usage = { input: 100, cacheRead: 1000, cacheWrite: 0, output: 10 };

test("花费：失败任务的花费摊到完成的任务上，后台归纳单独算，缺用量不当成零", () => {
  const events = [
    event(0, "run_start", {}), event(1, "model_call", { job: "main", model: "p/m", ms: 500, usage }),
    event(2, "goal_check", { status: "done" }),
    event(3, "run_start", {}, "r2"), event(4, "model_call", { job: "main", model: "p/m", ms: 500, usage }, "r2"),
    event(5, "goal_check", { status: "blocked" }, "r2"),
    event(6, "model_call", { job: "main_hedge", model: "p/m", ms: 500, usage: null, inputChars: 1000 }, "r2"),
    event(7, "model_call", { job: "browse_habits", model: "p/f", ms: 500, usage: { input: 30_000, output: 0 } }, "r2"),
  ];
  const cost = costOf(events);
  assert.equal(cost.runs, 2);
  assert.equal(cost.done, 1);
  assert.equal(cost.perDone, 500, "两次任务各 250，只完成一次");
  assert.equal(cost.background, 30_000);
  assert.equal(cost.unknown, 1);
  assert.equal(cost.estimated, 300);
});

test("花费：新旧记录同时存在时不重复计", () => {
  const events = [
    event(0, "run_start", {}), event(1, "turn_end", { usage }),
    event(10, "model_call", { job: "main", model: "p/m", ms: 1000, usage }, "r1", 2), event(10, "turn_end", { usage }, "r1", 2),
    event(11, "side_call", { purpose: "goal_check", model: "p/f", ms: 200, usage }), event(11, "model_call", { job: "goal_check", model: "p/f", ms: 200, usage }),
  ];
  assert.deepEqual(callsOf(events).map(call => call.job), ["main", "main", "goal_check"]);
});

test("花费：任务结束很久后的调用不算在任务头上，天数按本地日期", () => {
  const events = [event(0, "run_start", {}), event(5, "agent_settled", {}), event(6, "goal_check", { status: "done" }), event(30, "model_call", { job: "memory", model: "p/f", ms: 1, usage: { input: 7, output: 0 } }), event(3600, "model_call", { job: "task_title", model: "p/f", ms: 1, usage: { input: 1000, output: 0 } })];
  const cost = costOf(events);
  assert.equal(cost.perDone, 7);
  assert.equal(cost.background, 1000);
  const day = new Date(2026, 11, 22, 7), later = new Date(2026, 11, 22, 23);
  assert.equal(costOf([day, later].map(time => ({ ...event(0, "model_call", { job: "browse_habits", model: "p/f", ms: 1, usage: { input: 1, output: 0 } }, null), time: time.toISOString() }))).days, 1);
});

test("花费：旧记录里的大块记忆调用归到浏览习惯", () => {
  const side = (input: number) => event(1, "side_call", { purpose: "memory", model: "p/f", usage: { input, cacheRead: 0, cacheWrite: 0, output: 1 } }, null);
  assert.deepEqual(callsOf([side(20_000), side(900)]).map(call => call.job), ["browse_habits", "memory"]);
});
