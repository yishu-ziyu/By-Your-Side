import assert from "node:assert/strict";
import { test } from "node:test";
import { readDraft, rewrite } from "./language.js";
import { inFilter, type Columns, type Film, type Market } from "../../shared/draft-scope.js";

const film: Film = { kind: "video", duration: 26.6, position: 9.8, article: "演示说明" };
const table: Columns = {
  kind: "table",
  rows: Array.from({ length: 12 }, (_, i) => `2025年${i + 1}月`),
  columns: [
    { name: "销售额", unit: "元", data: [] },
    { name: "同比增幅", unit: "%", data: [] },
  ],
};
const rentals: Market = {
  kind: "homes",
  items: [
    { name: "甲", price: 3700, area: 43, near: true },
    { name: "乙", price: 2850, area: 25, near: true },
    { name: "丙", price: 3100, area: 56, near: false },
  ],
};

test("换目标只改指代，保持用户前后的问题", () => {
  const s = "想弄懂这段视频的第9.5秒到第14秒，能举个例子吗？";
  const r = readDraft(s, film)!;
  assert.deepEqual(r.scope, { kind: "video", target: "film", start: 9.5, end: 14 });
  const next = rewrite(s, r.marks, { target: "原帖正文", span: "" });
  assert.equal(next, "想弄懂原帖正文，能举个例子吗？");
  assert.equal((readDraft(next, film)?.scope as { target: string }).target, "article");
});
test("独立时间范围、当前帧、结尾与越界", () => {
  const text = "分析第3秒到第9秒的交互";
  const after = rewrite(text, readDraft(text, film)!.marks, { target: "这段视频", span: "的第4–10秒" });
  assert.equal(after, "分析这段视频的第4–10秒的交互");
  assert.deepEqual(readDraft("看看当前画面", film)?.scope, { kind: "video", target: "still", start: 9.8, end: 9.8 });
  assert.deepEqual(readDraft("视频最后5秒", film)?.scope, { kind: "video", target: "film", start: 21.6, end: 26.6 });
  assert.equal(readDraft("视频第27至30秒", film), null);
  assert.equal(readDraft("从10到4秒", film), null);
});
test("中文月数、列名和图形可以独立切换", () => {
  const s = "想用折线图看看最近三个月的同比增幅";
  const r = readDraft(s, table)!;
  assert.deepEqual(r.scope, { kind: "table", first: 9, last: 11, column: 1, bars: false });
  const next = rewrite(s, r.marks, { period: "2月至9月", form: "柱状图" });
  assert.equal(next, "想用柱状图看看2月至9月的同比增幅");
  assert.deepEqual(readDraft(next, table)?.scope, { kind: "table", first: 1, last: 8, column: 1, bars: true });
});
test("预算、面积、近地铁取交集，移除面积不留下标点", () => {
  const s = "找近地铁的，预算4k，至少40㎡";
  const r = readDraft(s, rentals)!;
  const f = r.scope;
  if (f.kind !== "homes") assert.fail();
  assert.deepEqual(
    rentals.items.filter((i) => inFilter(i, f)).map((i) => i.name),
    ["甲"],
  );
  const next = rewrite(s, r.marks, { cash: "月租不超过3000元", size: "" });
  assert.equal(next, "找近地铁的，月租不超过3000元");
});
test("不认识的内容和空输入不弹窗", () => {
  for (const page of [film, rentals, table]) for (const s of ["", "  ", "帮我改写这句话"]) assert.equal(readDraft(s, page), null);
});
