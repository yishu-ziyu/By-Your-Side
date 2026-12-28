import assert from "node:assert/strict";
import test from "node:test";
import { parseThought, controlsFromHeader, type IntentInput } from "./thought.js";
import { availableRange, movable, snap, spanLabel, sourceOf, spaceLeft } from "./thought-visual.js";

const input: IntentInput = {
  draft: "想试不同位置",
  page: {
    title: "资料",
    blocks: [
      { id: 1, text: "两个片段，第一处" },
      { id: 2, text: "两个片段，第二处连在一起" },
    ],
  },
};
const interval = { kind: "span", id: "place", label: "位置", initial: 5.5, min: 3, max: 8, step: 0.5, size: 1, format: "clock" };
const pack = (c: object, source: string) => JSON.stringify({ title: "试一试", refs: [], controls: [c] }) + "\n" + source;
const body = 'room = @Max([$place - 3, 8 - ($place + 1)])\nroot = Col([place, Outcome("最长 " + room, "比较两边")], 2)';
test("一日轨道上模型只写小时单位也能按时分显示，时间跨度更长时保留原单位", () => {
  for (const unit of ["时", "小时", "h", "hours"]) {
    const hours = { ...interval, format: undefined, unit };
    assert.equal(spanLabel(movable(hours, undefined), 5.5), "05:30–06:30");
    assert.equal(spanLabel(movable({ ...hours, max: 48 }, undefined), 5.5), "5.5–6.5" + unit);
  }
});
test("连续区间保留原来的半格，限制在轨道内，写回显示两端", () => {
  const spec = parseThought(pack(interval, body), input)!;
  const span = spec.spans.place!;
  assert.equal(spec.initial.place, 5.5);
  assert.equal(spanLabel(span, 5.5), "05:30–06:30");
  assert.ok(spec.program.includes("Measured($place,"));
  assert.equal(spaceLeft(span, 5.5), "两侧合计 4小时，最长一段 2.5小时。");
  assert.equal(spaceLeft(span, 5), "两侧合计 4小时，最长一段 2小时。");
  assert.equal(spaceLeft(span, 7), "两侧合计 4小时，最长一段 4小时。");
  assert.equal(availableRange(span, 5, 3), "要连续留出 3小时，还差 1小时");
  assert.equal(availableRange(span, 6, 3), "03:00–06:00 可以留出连续的 3小时");
  assert.equal(availableRange(span, 4, 3), "05:00–08:00 可以留出连续的 3小时");
  const joint = {
    title: "二者对照",
    controls: [
      { ...interval, gap: "length" },
      { id: "length", kind: "slider", label: "长度", initial: 2, min: 1, max: 5, step: 1 },
    ],
  };
  const combined = parseThought(
    JSON.stringify(joint) + '\nroot = Col([place,length,Outcome("长度" + $length + $place)],2)',
    input,
  )!;
  assert.match(combined.program, /Measured\(\$place, .*?, \$length, /);
  assert.equal(snap(span, 10), 7);
  assert.equal(snap(span, -1), 3);
  assert.match(spec.program, /Movable\(\$place/);
  assert.equal(spanLabel(movable({ ...interval, format: "number", unit: "米" }, undefined), 3.5), "3.5–4.5米");
});
test("区间过长、步长不合法、非有限值都不绘制", () => {
  for (const extra of [{ size: 6 }, { size: 0 }, { step: -1 }, { step: 0 }, { step: 0.002 }, { max: 27 }, { initial: "NaN" }]) {
    assert.throws(() => parseThought(pack({ ...interval, ...extra }, body), input));
  }
});
test("上次改过的项目换了内部名称后仍保留，在新区间边界停下", () => {
  const prior = { title: "", values: { old: 9 }, labels: { old: "位置" } };
  assert.equal(parseThought(pack(interval, body), { ...input, prior })!.initial.place, 7);
});
test("原句按真实页面片段核对，不显示不存在或重复不明的来源", () => {
  assert.equal(sourceOf(input.page, "两个片段", null), undefined);
  assert.equal(sourceOf(input.page, "第二处连在一起", 1)?.id, 2);
  assert.equal(sourceOf(input.page, "两个片段", 1)?.id, 1);
  const spec = parseThought(pack({ ...interval, ref: 1, quote: "第二处连在一起" }, body), input)!;
  assert.deepEqual(spec.refs, [2]);
  assert.match(spec.program, /Origin\(0,/);
  const fake = parseThought(pack({ ...interval, ref: 1, quote: "另一篇文章的句子" }, body), input)!;
  assert.equal(fake.sources.length, 0);
  assert.doesNotMatch(fake.program, /Origin/);
});
test("多条分支和结果可以组合，引用只能由宿主通过核验后生成", () => {
  const c = { kind: "fork", id: "route", label: "走向", options: ["向左", "向右"], notes: ["第一条", "第二条"], initial: "向右" };
  const spec = parseThought(pack(c, 'root = Col([route, Flow(["出发", $route], 1), Outcome($route, "下一步")], 2)'), input)!;
  assert.match(spec.program, /Fork\(\$route/);
  assert.equal(spec.initial.route, "向右");
  const bad = pack(c, 'root = Col([route, Origin(0, "假标记"), Outcome($route, "说明")], 2)');
  assert.throws(() => parseThought(bad, input));
  assert.ok(!controlsFromHeader(bad, input)!.program.includes("假标记"));
});
test("两个变量直接决定图中点的位置时，能反向绑定，任意曲线不做逆推", () => {
  const header = JSON.stringify({
    title: "移动",
    refs: [],
    controls: ["u", "v"].map((id) => ({ id, label: id, kind: "span", bounds: [0, 100], size: 0, step: 5, initial: 50 })),
  });
  const sketch = (x: string, y: string) =>
    parseThought(
      header +
        "\nroot = Col([wrongX, wrongY, Svg([Circle(" +
        x +
        ", " +
        y +
        ', 8, "chart1")],"0 0 200 100"), Outcome("Circle($u, $v, 8)", "调整")], 2)',
      input,
    )!;
  const direct = sketch("20+1.6*$u", "100-$v");
  assert.match(direct.program, /Handle\(\$u, \$v, \[0,100,5,20,1\.6\], \[0,100,5,100,-1\]/);
  assert.match(direct.program, /Col\(\[u, v, Svg/);
  assert.ok(direct.program.includes('"Circle($u, $v, 8)"'));
  assert.ok(!sketch("$u * $v", "$v").program.includes("Handle("));
  assert.match(sketch("$u/100*300", "$v*1.1+3").program, /Handle\(\$u, \$v, \[0,100,5,0,3\], \[0,100,5,3,1\.1\]/);
});
test("分支用列表比较时按内容判断，只改表达式，保留文字", () => {
  const c = { kind: "fork", id: "option", label: "选择", options: ["一", "二"], initial: "一" };
  const spec = parseThought(
    pack(c, 'list = $option == "一" ? [1] : [2]\nroot = Col([option, Outcome(list == [1] ? "第一" : "第二","list == [1]")], 2)'),
    input,
  )!;
  assert.ok(spec.program.includes("@SameList(list, [1])"));
  assert.ok(spec.program.includes('"list == [1]"'));
});
