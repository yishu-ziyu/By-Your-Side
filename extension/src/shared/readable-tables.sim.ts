import assert from "node:assert/strict";
import test from "node:test";
import { cellSize, runPieces } from "./readable-tables.js";

test("按显示宽度把格子分成极短、短、长三档", () => {
  for (const text of ["", "3", "完成", "14", " 米娅 "]) assert.equal(cellSize(text), "tiny", text);
  for (const text of ["已完成", "62.4%", "季度收入", "Completed"]) assert.equal(cellSize(text), "short", text);
  for (const text of ["保存决策依据", "Compaction with reasons", "Acknowledgement", "9f86d081884c7d65"]) assert.equal(cellSize(text), "long", text);
});

test("连写的长串在符号后断开，单段过长才允许从中间断", () => {
  const joined = "Read/Write/Execute/Administration";
  assert.deepEqual(runPieces(joined), ["Read/", "Write/", "Execute/", "Administration"].map((text) => ({ text, anywhere: false })));
  const hash = "9f86d081884c7d65".repeat(4);
  assert.deepEqual(runPieces(hash), [{ text: hash, anywhere: true }]);
  const url = `https://example.com/a/${hash}?q=1`;
  assert.equal(runPieces(url).map(({ text }) => text).join(""), url);
});
