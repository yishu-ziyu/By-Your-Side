import assert from "node:assert/strict";
import test from "node:test";
import { parseThought, validInput, headingOf, type IntentInput } from "./thought.js";
const context: IntentInput = {
  draft: "我在想",
  page: {
    title: "网页",
    blocks: [
      { id: 1, text: "两段材料都提到同一件事。" },
      { id: 2, text: "两段材料里只有这里能核对。" },
    ],
  },
};
const code = 'function render(s,e){return "<p>这一段可以独立存在</p>"}';
test("不强制交互控件、标题、结论或固定结构", () => {
  assert.equal(parseThought(code, context)!.program, code);
  const raw = '{"title":"标题","refs":[]}\n' + code;
  assert.equal(headingOf(raw), "标题");
  assert.equal(parseThought(raw, context)!.program, code);
  assert.equal(parseThought("NONE", context), null);
  assert.equal(parseThought("none。", context), null);
});
test("不把模型编的原话、越界序号和不明确的来源写回原页", () => {
  const refs = [9, { id: 1, quote: "没有出现过的原话" }, { id: 1, quote: "只有这里能核对" }, { id: 0, quote: "两段材料" }, 2];
  const spec = parseThought(JSON.stringify({ refs }) + "\n" + code, context)!;
  assert.deepEqual(spec.refs, [2]);
  assert.equal(spec.sources[0]!.text, "只有这里能核对");
});
test("兼容代码围栏，拒绝纯叙述、无入口的旧格式和超限输入", () => {
  const fence = "\x60".repeat(3);
  const wrapped = '{"title":"临时"}\n' + fence + "js\n" + code + "\n" + fence;
  assert.equal(parseThought(wrapped, context)!.program, code);
  assert.throws(() => parseThought("{}", context));
  assert.throws(() => parseThought("root = Col([])", context));
  assert.throws(() => parseThought(code + " ".repeat(32000), context));
  assert.equal(validInput(context), true);
  assert.equal(validInput({ ...context, draft: "a".repeat(3001) }), false);
});
