import assert from "node:assert/strict";
import test from "node:test";
import { renderMarkdownHtml } from "./markdown.js";

test("模型卡壳重复输出引用或列表符号时，文字仍然显示出来", () => {
  for (const marker of [">", "- ", "1. "]) {
    const html = renderMarkdownHtml(`前文 **正常**\n\n${marker.repeat(5000)}末尾 <b>x</b>`);

    assert.match(html, /前文/);
    assert.match(html, /末尾/);
    assert.ok((html.match(/<(?:blockquote|ul|ol)\b/g) ?? []).length < 50);
  }
});

test("正常的嵌套列表和引用照常排版", () => {
  const html = renderMarkdownHtml("> > 引用\n\n- 一\n  - 二\n    - 三\n\n> - 混排");

  assert.equal(html.match(/<blockquote>/g)?.length, 3);
  assert.equal(html.match(/<ul>/g)?.length, 4);
});
