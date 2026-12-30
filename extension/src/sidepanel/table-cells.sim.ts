import assert from "node:assert/strict";
import test from "node:test";
import { cellKind } from "./table-cells.js";

test("短内容整格不折行，长内容才保底列宽", () => {
  for (const text of ["", "3", "完成", "已完成", "62.4%", "Completed", " 米娅 "]) assert.equal(cellKind(text), "short", text);
  for (const text of ["保存决策依据", "Compaction with reasons", "Acknowledgement", "摘要可能丢失上下文中的细节"]) assert.equal(cellKind(text), "long", text);
});

test("超长的网址和校验值允许从中间断开，不把整列撑开", () => {
  for (const text of ["9f86d081884c7d65".repeat(4), "见 https://example.com/a/very/long/path/index.html"]) assert.equal(cellKind(text), "break", text);
  assert.equal(cellKind("没有空格的中文长句不算超长串，浏览器本来就能在字间折行，这里只看英文和数字"), "long");
});
