import assert from "node:assert/strict";
import { test } from "node:test";
import { sortKey } from "./page-transform.js";

test("点表头排序：带单位的数按真实大小比，不把字节当十亿、把米当百万", () => {
  const order = (texts: string[], sizes = false) => [...texts].sort((a, b) => sortKey({ innerText: a } as HTMLTableCellElement, sizes).value - sortKey({ innerText: b } as HTMLTableCellElement, sizes).value);
  for (const sorted of [["900", "1e3", "2,000"], ["¥8", "3千", "5000", "2万", "1.2亿"], ["900", "5k", "8万", "1M", "2B"], ["5 m", "200 m", "3 km"]]) assert.deepEqual(order([...sorted].reverse()), sorted);
  const files = ["1 B", "200B", "1010 B", "1 KiB", "3 KB", "1001 KB", "1 MiB", "2 GB"];
  assert.deepEqual(order([...files].reverse(), true), files);
});
