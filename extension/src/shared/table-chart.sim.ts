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

test("十亿、千、字节和时间按同一单位比较", () => {
  assert.deepEqual(values("$1.2B", "$800M"), [1_200_000_000, 800_000_000]);
  assert.deepEqual(values("2 GB", "500 MB"), [2_000_000_000, 500_000_000]);
  assert.deepEqual(values("500 B", "2 KB"), [500, 2000]);
  assert.deepEqual(values("2千", "800"), [2000, 800]);
  assert.deepEqual(values("3千万", "2亿"), [30_000_000, 200_000_000]);
  assert.deepEqual(values("1 小时", "30 分钟"), [3600, 1800]);
  assert.deepEqual(values("1.5 h", "45 min"), [5400, 2700]);
  assert.deepEqual(values("1 h", "120 sec"), [3600, 120]);
  assert.deepEqual(values("1 GiB", "1050 MB")?.map(value => Math.round(value!)), [1_073_741_824, 1_050_000_000]);
  assert.deepEqual(values("2 km", "40 cm"), [2000, 0.4]);
  assert.deepEqual(values("1 TiB", "1024 GiB"), [2 ** 40, 2 ** 40]);
  assert.deepEqual(values("100元", "¥20"), [100, 20]);
});

test("不能换算的单位混在一列时不画图", () => {
  assert.equal(values("¥100", "$20"), undefined);
  assert.equal(values("5 kg", "3 GB"), undefined);
  assert.equal(values("100 USD", "20 EUR"), undefined);
  assert.equal(values("100元", "$20"), undefined);
  assert.equal(values("3人", "5位"), undefined);
  assert.equal(values("10%", "20元", "30元"), undefined);
  assert.deepEqual(values("100起", "80"), [100, 80]);
  assert.deepEqual(values("¥100", "¥20"), [100, 20]);
});
