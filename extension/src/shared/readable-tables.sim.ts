import assert from "node:assert/strict";
import test from "node:test";
import { isShortCell } from "./readable-tables.js";

test("短内容整格不折行，长内容才保底列宽", () => {
  for (const text of ["", "3", "完成", "已完成", "62.4%", "Completed", " 米娅 "]) assert.equal(isShortCell(text), true, text);
  for (const text of ["保存决策依据", "Compaction with reasons", "Acknowledgement", "摘要可能丢失上下文中的细节", "9f86d081884c7d65"]) assert.equal(isShortCell(text), false, text);
});
