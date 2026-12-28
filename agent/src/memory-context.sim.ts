import assert from "node:assert/strict";
import { test } from "node:test";
import { selectMemoryContext } from "./memory-context.js";
import { MemoryRuntime } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";
import { TaskHistoryStore } from "./task-history.js";
import type { TaskHistoryEntry } from "../../shared/task-history.js";
import type { MemoryEntry } from "../../shared/memory.js";

const now = 1_800_000_000_000;
const task = (id: string, changes: Partial<TaskHistoryEntry> = {}): TaskHistoryEntry => ({
  id, conversationId: `c_${id}`, goal: "Kyoto rail itinerary", revisions: [], hosts: ["travel.example"],
  outcome: "complete", summary: "Compared train routes", done: "Route saved", unfinished: [], startedAt: now - 1000, endedAt: now, ...changes,
});
const select = (tasks: TaskHistoryEntry[], text = "Kyoto itinerary options", extra: object = {}) => selectMemoryContext({ entries: [], tasks, hostname: "rail.example", text, now, ...extra });

 test("历史任务：同站相关任务可用，跨站无关任务不进入上下文", () => {
  assert.deepEqual(select([task("same", { hosts: ["rail.example"] }), task("unrelated", { goal: "Birthday cake recipe" })]).tasks.map(x => x.task.id), ["same"]);
});

test("历史任务：跨站同主题任务进入上下文", () => {
  assert.deepEqual(select([task("kyoto")]).tasks.map(x => x.task.id), ["kyoto"]);
});

test("历史任务：过期和当前站禁用优先于追问和字面命中", () => {
  const tasks = [task("expired", { validity: { end: now - 1 } }), task("hidden", { notOnHosts: ["rail.example"] }), task("future", { validity: { start: now + 1 } })];
  assert.deepEqual(select(tasks, "之前 Kyoto itinerary").tasks, []);
});

test("历史任务：跨站最多两条且不超过 1800 字符", () => {
  const selected = select([task("one"), task("two"), task("three")]);
  assert.equal(selected.tasks.length, 2);
  assert.ok(selected.totalChars <= 1800);
  const long = select([task("long-one", { goal: "Kyoto " + "x".repeat(900) }), task("long-two", { goal: "Kyoto " + "y".repeat(900) })]);
  assert.equal(long.tasks.length, 1);
  assert.ok(long.totalChars <= 1800);
});

test("纠正过的做法：就在这个网站的原样交给模型判断，到处适用的要有共同的词", () => {
  const correction = (id: string, scope: MemoryEntry["scope"]): MemoryEntry => ({ id, factId: id, version: 1, text: "导出报表要先选日期范围", scope, sourceConversationId: "c", createdAt: now, updatedAt: now, kind: "method", useCount: 0, status: "active", formatVersion: 3, experience: { runId: "r", evidence: ["ok"], topic: "导出报表" } });
  const entries = [correction("here", { kind: "site", hostname: "rail.example" }), correction("elsewhere", { kind: "site", hostname: "other.example" }), correction("everywhere", { kind: "all" })];
  const picked = (text: string) => select([], text, { entries }).entries.map(item => item.entry.id);
  assert.deepEqual(picked("把这个月的账单存成表格"), ["here"]);
  assert.deepEqual(picked("导出报表"), ["here", "everywhere"]);
});

test("跨站召回：只有比较等动作相同不能召回无关主题", () => {
  assert.deepEqual(select([task("bank", { goal: "比较两种信用卡", summary: "信用卡权益差别", done: undefined, hosts: ["bank.example"] })], "比较 MacBook 和 ThinkPad").tasks, []);
});

test("换个说法查过往任务：给出其余任务的目录让模型自己挑，再按编号读全文", async () => {
  const text = JSON.stringify({ format: 1, tasks: [task("kyoto", { summary: "Hikari 503 at 09:00" }), task("cake", { goal: "生日蛋糕配方", summary: "低糖版" }), task("hidden", { goal: "体检报告", notOnHosts: ["rail.example"] })] });
  const document = { read: async () => text, write: async () => {}, exclusive: <T>(fn: () => Promise<T>) => fn() };
  const runtime = new MemoryRuntime(new MemoryStore({ ...document, read: async () => null }), "cur", () => {}, undefined, { history: new TaskHistoryStore(document) });
  runtime.beginUserTurn("继续上回日本古都的车票", { tabId: 1, title: "Home", url: "https://rail.example/" });
  const history = async (params: object) => JSON.stringify((await runtime.tools()[0]!.execute("id", { action: "history", ...params } as never, undefined, undefined, undefined as never)).content);
  assert.match(await history({ action: "recall", query: "古都 车票" }), /没有找到适用的记忆.*kyoto /, "个人资料里没有，也给出任务目录");

  const listed = await history({ query: "日本古都 车票" });
  assert.match(listed, /kyoto .*Kyoto rail itinerary @ travel\.example/);
  assert.ok(!listed.includes("Hikari 503"), "目录里只有一行，不带当时的回答");
  assert.ok(!listed.includes("体检报告"), "说过这个网站别用的不列");

  const read = await history({ ids: ["kyoto"] });
  assert.ok(read.includes("Hikari 503") && !read.includes("蛋糕"));
  for (const params of [{ ids: ["hidden"] }, { query: "体检报告" }]) assert.ok(!(await history(params)).includes("体检报告"), "按编号、按原词也读不到");
  runtime.invalidateUserTurn();
});

test("普通英文提问不引入过往任务，明确追问仍可用",()=>{
  assert.equal(select([task("old")],"Did you know whales can sing?").tasks.length,0);
  assert.equal(select([task("old")],"What did you do last time?").tasks.length,1);
});

test("用户主动保存的浏览偏好保留动作匹配，历史任务仍过滤通用动作",async()=>{
  const {isNamedForRequest,isRelevantPastTask}=await import("./memory-relevance.js");
  assert.ok(isNamedForRequest("关闭标签页前先问我","关闭这个标签页"));
  assert.ok(isNamedForRequest("Always open websites in a new tab","Open this website"));
  assert.equal(isRelevantPastTask("打开标签页","打开这个标签页",true),false);
});
