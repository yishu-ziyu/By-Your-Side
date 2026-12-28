import assert from "node:assert/strict";
import test from "node:test";
import { bestSource, readDraft, rewrite } from "./language.js";
import { recentRows, describeRows } from "./table-intent.js";
import { detectGrid, rowsToGrid, type GridCell } from "../../shared/data-grid.js";
import { asPicks } from "./material.js";
import { isPagePick } from "../../../../shared/page-pick.js";

const grid = (name: string) =>
  rowsToGrid(
    ["月份", name],
    ["一月", "二月", "三月", "四月"].map((v, i) => [v, String(10 + i)]),
    "月报",
  )!.table;
const page = { tabId: 8, title: "公开报表", url: "https://example.org/table" };
const cell = (text: string, header = false, down = 1, across = 1): GridCell => ({ text, header, down, across });
test("同页有多张表，完整列名优先于另一张表的同名前缀", () => {
  const sources = [grid("平均"), grid("平均日較差")];
  assert.equal(bestSource(sources, "1月至3月平均日较差最高是多少"), 1);
  assert.equal(bestSource(sources, "这幅图表达什么？"), -1);
});
test("先展开多层表头，移除年值，保留缺测和原始位置", () => {
  const g = detectGrid(
    [
      [cell("月份", true, 2), cell("降水", true, 1, 2)],
      [cell("降水量（毫米）", true), cell("天数", true)],
      [cell("一月"), cell("33.2"), cell("10")],
      [cell("二月"), cell("—"), cell("1")],
      [cell("三月"), cell("8.3"), cell("8")],
      [cell("年 值"), cell("41.5"), cell("19")],
    ],
    "气象站",
  )!;
  assert.deepEqual(g.rows, [2, 3, 4]);
  assert.deepEqual(g.fields, [1, 2]);
  assert.equal(g.table.columns[0]!.name, "降水 · 降水量");
  assert.equal(g.table.columns[0]!.unit, "毫米");
  assert.deepEqual(g.table.columns[0]!.data, [33.2, null, 8.3]);
});
test("倒序按日期选最近年份，缺年时不偷换成最近几行", () => {
  const s = rowsToGrid(
    ["年份", "产量"],
    [
      ["2026", "-12"],
      ["2025", "0"],
      ["2024", "−9"],
      ["2020", "10"],
    ],
    "统计",
  )!.table;
  assert.deepEqual(recentRows(s, 3), [0, 2]);
  assert.equal(recentRows(s, 4), null);
  assert.equal(describeRows(s, 0, 3), "2026年至2020年");
  assert.deepEqual(readDraft("帮我比较最近三年的产量", s)?.scope, { kind: "table", first: 0, last: 2, column: 0, bars: false });
  assert.equal(readDraft("最近四年的产量变化", s), null);
});
test("误指别的列、别的时间尺度或不存在的范围不画图", () => {
  const s = grid("销售额");
  for (const request of [
    "这张表中的同比增幅",
    "这张表的前100行",
    "最近三年的销售额",
    "2月至9月销售额趋势",
    "这个月辛苦了",
    "我想发表一个观点",
  ])
    assert.equal(readDraft(request, s), null);
});
test("第一列只有序号时保留项目名，CSV货币与缺值不混淆", () => {
  const g = rowsToGrid(
    ["#", "项目", "单价"],
    [
      ["1", "甲", "$1,253.00"],
      ["2", "乙", "$9.89"],
      ["3", "丙", "—"],
    ],
    "报价",
  )!;
  assert.deepEqual(g.table.rows, ["甲", "乙", "丙"]);
  assert.deepEqual(g.table.columns[0]?.data, [1253, 9.89, null]);
  assert.equal(
    rowsToGrid(
      ["项目", "单价"],
      [
        ["甲", "$23"],
        ["乙", "€4"],
      ],
      "报价",
    ),
    null,
  );
});
test("切换指标、范围后只发送最后选中的原值和原页面，缺测保留为空", () => {
  const s = rowsToGrid(
    ["项目", "单价", "数量"],
    [
      ["甲", "1", "7"],
      ["乙", "2", "—"],
      ["丙", "9", "5"],
    ],
    "比较",
  )!.table;
  const r = readDraft("这张表前2行的数量", s)!;
  const p = asPicks(s, r.scope, page);
  assert.equal(p.length, 1);
  assert.ok(isPagePick(p[0]!.pick));
  assert.equal(p[0]!.pick.url, page.url);
  assert.match(p[0]!.pick.text, /\["乙",null\]/);
  assert.doesNotMatch(p[0]!.pick.text, /丙|单价/);
});
test("显式改图形保留问题的结尾，反复修改不重复添加", () => {
  const s = grid("销售额"),
    a = "这张表的销售额最高是多少？";
  const b = rewrite(a, readDraft(a, s)!.marks, { form: "柱状图" });
  assert.equal(b, "这张表的销售额最高是多少，用柱状图展示？");
  assert.equal(rewrite(b, readDraft(b, s)!.marks, { form: "折线图" }), "这张表的销售额最高是多少，用折线图展示？");
});
