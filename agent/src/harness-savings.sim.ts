import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { hedgeDelay, noteHedge } from "./model-stream.js";
import { withoutRepeatedText } from "./page-tree.js";
import { productSystemPrompt, stateNote } from "./product-context.js";
import { RequestShapeMeter } from "./request-shape.js";

const long = "这是一段足够长的正文内容，用来说明网页正文里已经出现过的文字在页面结构里不需要再写第二遍，省下来的位置留给按钮。";

test("页面结构去掉正文已有的长文字，按钮、输入框、短标签和正文没有的文字都留下", () => {
  const tree = [`[ref=1] heading "标题" level=1`, `  [ref=2] text: ${long}`, `  [ref=3] button "提交"`, `  [ref=4] textbox "邮箱" value="a@b.c"`, `  [ref=5] text: 3.2 GB`, `  text: 正文里没有的${long}另一段`, `  [ref=6] link "${long}" url=https://x.example`].join("\n");
  const kept = withoutRepeatedText(tree, `3.2 GB ${long}`).split("\n");
  assert.deepEqual(kept, tree.split("\n").filter((_, index) => index !== 1));
});

const state = (over: object = {}) => ({ runId: "r1", resultState: "pending", goalPlan: { goals: ["订票"] }, results: [{ id: "a", status: "pending" }, { id: "b", status: "satisfied" }], ...over });

test("状态说明：同一任务里只写变了的结果；换任务或少了结果时重写全文", () => {
  const first = stateNote(state(), "继续", null);
  assert.match(first, /没生效再重做/);
  assert.doesNotMatch(first, /不重放|写入锁/);
  const changed = state({ results: [{ id: "a", status: "satisfied" }, { id: "b", status: "satisfied" }, { id: "c", status: "pending" }] });
  const second = stateNote(changed, "汇报", { state: state() });
  assert.ok(second.length < first.length);
  assert.deepEqual(JSON.parse(/\{.*\}/.exec(second)![0]), { runId: "r1", resultState: "pending", changedResults: [{ id: "a", status: "satisfied" }, { id: "c", status: "pending" }], unchangedResults: 1 });
  assert.match(second, /汇报/);
  assert.match(stateNote(state({ runId: "r2" }), "继续", { state: state() }), /没生效再重做/);
  assert.match(stateNote(state({ results: [{ id: "a", status: "pending" }] }), "继续", { state: state() }), /没生效再重做/);
});

test("普通对话和任务的系统提示词开头一致", () => {
  assert.ok(productSystemPrompt("BASE", new Set(["snapshot"])).startsWith("BASE"));
});

test("备用请求连续三次白发后晚两秒再发，赢过一次就恢复", () => {
  const model = { provider: "custom", id: "steady" };
  const usual = hedgeDelay(model);
  for (let i = 0; i < 3; i += 1) noteHedge("custom/steady", "first");
  assert.equal(hedgeDelay(model), usual + 2_000);
  noteHedge("custom/steady", "hedge");
  assert.equal(hedgeDelay(model), usual);
});

test("请求形状能指出从哪一条消息开始和上次不同", () => {
  const meter = new RequestShapeMeter();
  let clock = 0;
  const say = (text: string): Message => ({ role: "user", content: text, timestamp: clock += 1 });
  meter.measure("p", [say("一"), say("二")]);
  const grown = meter.measure("p", [say("一"), say("二"), say("三")]);
  assert.equal(grown.sharedMessages, 2);
  assert.equal(meter.measure("p", [say("一"), say("改"), say("三")]).sharedMessages, 1);
  assert.equal(meter.measure("q", [say("一")]).sharedChars, 0);
});
