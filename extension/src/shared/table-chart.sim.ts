import assert from "node:assert/strict";
import test from "node:test";
import { parseTableRows } from "./table-chart.js";

const values = (...cells: string[]) => parseTableRows([["名称", "数值"], ...cells.map((cell, i) => [`第${i}项`, cell])])?.series[0]?.values;

test("图表按单位换算，不把毫秒、分钟、毫米当成百万", () => {
  assert.deepEqual(values("10 ms", "1.2 s"), [0.01, 1.2]);
  assert.deepEqual(values("5 mg", "2 g"), [0.005, 2]);
  assert.deepEqual(values("30 min", "45 min"), [30, 45]);
  assert.deepEqual(values("800 m", "5 km"), [800, 5000]);
});

test("百万、千、万照常换算", () => {
  assert.deepEqual(values("1.2M", "800K"), [1_200_000, 800_000]);
  assert.deepEqual(values("3.5m", "2m"), [3_500_000, 2_000_000]);
  assert.deepEqual(values("1.5万", "8000"), [15_000, 8000]);
  assert.deepEqual(values("12%", "30%"), [12, 30]);
});
