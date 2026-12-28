import test from "node:test";
import assert from "node:assert/strict";
import { ReactionHistory, continuedInput, reaction } from "./reactions.js";
import { parseThought, validInput, type IntentInput } from "../../shared/thought.js";

const view = "当前材料";
const seed: IntentInput = { draft: "说不清哪里怪", page: { title: "文中一段", blocks: [{ id: 1, text: "读到这个地方。" }] } };
const previous = { title: view, visible: "读者正在看这一句。", values: { x: 3 }, draft: seed.draft };
test("操作中的半截输入可以清掉，不会在下一次切换时又带出去", () => {
  const trace = new ReactionHistory();
  trace.remember(reaction(view, "click", "看第二处")!);
  trace.remember(reaction(view, "input", "备注", "一段未写完的")!);
  trace.discardUnfinishedInput();
  assert.deepEqual(
    trace.snapshot().map((x) => x.action),
    ["click"],
  );
});
test("同一步的连续更新只传变化前和变化后，提示不是用户自己说过的话", () => {
  const trace = new ReactionHistory();
  trace.remember({ ...reaction(view, "input", "备注", "我")!, hintShown: "一个猜测" });
  trace.remember(reaction(view, "input", "备注", "我没这么说")!);
  trace.changed(view, { x: 2, y: 5 }, { x: 4, y: 2 });
  trace.changed(view, { x: 4, y: 2 }, { x: 8, y: 5 });
  const [last] = trace.snapshot();
  assert.deepEqual(last!.changes?.x, [2, 8]);
  assert.equal(last!.changes?.y, undefined);
  assert.equal(last!.hintShown, "一个猜测");
  assert.equal(last!.value, "我没这么说");
});
test("没想明白也能有第一步，下一步可以沉默、留一句话或提供新的自由界面", () => {
  const history = new ReactionHistory();
  history.remember(reaction(view, "select", "读到这个地方")!);
  const input = continuedInput(seed, previous, history, true);
  assert.equal(validInput(input), true);
  assert.equal(parseThought("NONE", input), null);
  const message = '{"aside":"是这里吗？"}';
  assert.equal(parseThought(message, input)?.program, "");
  assert.throws(() => parseThought(message, seed));
  const next = parseThought(message + '\nfunction render(){return "<p>试试</p>"}', input)!;
  assert.equal(next.aside, "是这里吗？");
  assert.ok(next.program.includes("<p>试试</p>"));
  assert.equal(input.draft, seed.draft);
});
test("连续文字只保留最后版本，调节保留折返点", () => {
  const history = new ReactionHistory();
  for (const s of ["我", "我想", "我想先试试"]) history.remember(reaction(view, "input", "自己的话", s)!);
  for (const v of [2, 4, 7, 5, 1]) history.remember(reaction(view, "adjust", "参数", v)!);
  const items = history.snapshot();
  assert.deepEqual(
    items.map((x) => [x.from, x.value]),
    [
      [undefined, "我想先试试"],
      [2, 7],
      [7, 1],
    ],
  );
  history.remember(reaction(view, "adjust", "参数", 5)!);
  assert.equal(history.snapshot().length, 4);
  assert.equal(items.length, 3);
});
test("保留不同路径和纠正，开关来回变化不会被当成完全相同的选择", () => {
  const history = new ReactionHistory();
  for (const selected of [true, false]) history.remember(reaction(view, "adjust", "启用", selected)!);
  history.remember(reaction(view, "click", "稍后")!);
  history.changed(view, { total: 3, name: "旧" }, { total: 7, name: "新" });
  history.remember(reaction(view, "dismissed", "上次的猜测")!);
  history.remember(reaction(view, "reply", "上次的猜测", "另外一件事")!);
  const input = continuedInput(seed, previous, history, true);
  assert.deepEqual(
    input.prior?.reactions?.map((x) => x.action),
    ["adjust", "adjust", "click", "dismissed", "reply"],
  );
  assert.deepEqual(Object.entries(input.prior!.reactions![2]!.changes!), [["total", [3, 7]]]);
  assert.equal(input.prior?.reactions?.at(-1)?.value, "另外一件事");
  history.clear();
  assert.equal(history.snapshot().length, 0);
  assert.equal(validInput(continuedInput(seed, previous, history, true)), false);
});
test("不收集路过、动画和自动焦点，私密文本、超限字段不进入反应", () => {
  for (const event of ["timer", "move", "enter", "leave", "focus", "resize"])
    assert.equal(reaction(view, event as "click", "位置"), undefined);
  assert.equal(reaction(view, "input", "文本", "x".repeat(245)), undefined);
  assert.equal(reaction(view, "input", "文本", "sk-" + "x".repeat(65)), undefined);
  const history = new ReactionHistory();
  history.remember(reaction(view, "select", "这里")!);
  const next = continuedInput(
    seed,
    { ...previous, draft: "已经删掉的内容", values: { key: "sk-" + "x".repeat(65), visible: true } },
    history,
    false,
  );
  assert.equal(next.prior?.previousDraft, undefined);
  assert.deepEqual(next.prior?.values, { visible: true });
});
test("近期反应有界，无论顺序都保留最后一项", () => {
  const trail = new ReactionHistory();
  for (let i = 0; i < 18; i++) trail.remember(reaction(view, "click", "选项" + i)!);
  const input = continuedInput(seed, previous, trail, true);
  assert.equal(input.prior?.reactions?.length, 8);
  assert.equal(input.prior?.reactions?.at(-1)?.label, "选项17");
  assert.equal(validInput(input), true);
});
