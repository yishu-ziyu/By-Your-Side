import assert from "node:assert/strict";
import test from "node:test";
import { createParser } from "../../../shared/vendor/openui-lang-core/index.mjs";
import { ANSWER_UI_SCHEMA } from "../../../shared/answer-ui-schema.js";
import { controlsFromHeader, parseThought, validInput, type IntentInput } from "./thought.js";

const input: IntentInput = {
  draft: "尝试不同取值",
  page: {
    title: "材料",
    blocks: [
      { id: 1, text: "段落一" },
      { id: 2, text: "段落二" },
    ],
  },
};
const field = { id: "amount", label: "数量", initial: 4, min: 1, max: 100, step: 1, kind: "slider", unit: "件" };
function make(controls: unknown[], source: string) {
  return JSON.stringify({ title: "调整", refs: [2, 0, 2, 8], controls }) + "\n" + source;
}
const parser = createParser(ANSWER_UI_SCHEMA, "root");
const valid = (program: string) =>
  assert.deepEqual(
    parser.parse(program).meta.errors.filter((e) => e.severity !== "warning"),
    [],
  );
test("任意变量绑定、布局和结果能进入真实渲染器", () => {
  const spec = parseThought(
    make(
      [field],
      `cost = amount * 2
root = Col([amount, Card([Text("总计 " + cost)], "soft")], 2)`,
    ),
    input,
  )!;
  assert.equal(spec.initial.amount, 4);
  assert.equal(spec.units.amount, "件");
  assert.deepEqual(spec.refs, [2]);
  assert.match(spec.program, /\$amount \* 2/);
  valid(spec.program);
});
test("修改想法时保留同一控件的选择，新范围会约束旧值", () => {
  const prior = { title: "调整", values: { amount: 17 }, labels: { amount: "数量" } };
  const spec = parseThought(make([{ ...field, max: 10 }], `root = Col([amount, Text("值 " + $amount)], 2)`), { ...input, prior })!;
  assert.equal(spec.initial.amount, 10);
  valid(spec.program);
});
test("新选项不能沿用先前已经消失的选择", () => {
  const c = { kind: "choice", id: "filter", options: ["甲", "乙"], initial: "乙", label: "范围" };
  const spec = parseThought(make([c], `root = Col([filter, Text($filter)], 2)`), {
    ...input,
    prior: { title: "调整", labels: { filter: "范围" }, values: { filter: "丙" } },
  })!;
  assert.equal(spec.initial.filter, "乙");
  valid(spec.program);
});
test("没有合适的交互时正常保持安静，只有控件时标明不完整", () => {
  assert.equal(parseThought("NONE", input), null);
  const spec = parseThought(make([field], ""), input)!;
  assert.ok(spec.partial);
  valid(spec.program);
});
test("引用控件时保持引号内的值原样", () => {
  const spec = parseThought(
    make(
      [field],
      `out = "amount " + amount
root = Col([amount, Text(out)], 2)`,
    ),
    input,
  )!;
  assert.ok(spec.program.includes('"amount " + $amount'));
  valid(spec.program);
});
test("拒绝外部动作、循环依赖、无关的形同虚设控件和超大输入", () => {
  for (const statement of [
    '@ToAssistant("x")',
    'Image("x")',
    'Link("go","https://example.org")',
    '@CopyToClipboard("x")',
    '@OpenURL("x")',
    "@Range(0,90000)",
  ]) {
    assert.throws(() => parseThought(make([field], `root = Col([amount, Text("值 " + $amount), ${statement}], 2)`), input));
  }
  assert.throws(() => parseThought(make([field], 'root = Col([amount, Text("固定结果")])'), input));
  assert.throws(() => parseThought(make([field], "a = b\nb = a\nroot = Col([amount, Text($amount + a)])"), input));
  assert.throws(() => parseThought(make([{ ...field, id: "__proto__" }], ""), input));
  assert.equal(validInput({ ...input, draft: "x".repeat(3001) }), false);
  assert.equal(validInput(input), true);
});
test("对话中的外部文字不变成控件或命令", () => {
  const spec = parseThought(make([{ ...field, label: '测试"), Button("x' }], `root = Col([amount, Text("值 " + $amount)])`), input)!;
  valid(spec.program);
});

test("结果无法使用时保留模型生成的可调选项，不能把外部动作带回来", () => {
  const partial = controlsFromHeader(make([field], "root = Col([amount, @OpenURL($amount)])"), input)!;
  assert.ok(partial.partial);
  assert.equal(partial.program, partial.fieldsOnly);
  assert.ok(!partial.program.includes("@OpenURL"));
  valid(partial.program);
  assert.equal(controlsFromHeader("unknown", input), null);
});
test("开放文本不能替用户编造经历，保留原话和用户已修改的值", () => {
  const build = (initial: string, prior?: IntentInput["prior"]) =>
    parseThought(
      make([{ kind: "text", id: "subject", label: "我的想法", initial }], 'root = Col([subject, Text("选取：" + $subject)])'),
      { ...input, prior },
    )!;
  assert.equal(build("从未输入的内容").initial.subject, "");
  assert.equal(build("尝试不同取值").initial.subject, input.draft);
  assert.equal(
    build("从未输入的内容", { title: "调整", labels: { subject: "我的想法" }, values: { subject: "自己选的" } }).initial.subject,
    "自己选的",
  );
});
