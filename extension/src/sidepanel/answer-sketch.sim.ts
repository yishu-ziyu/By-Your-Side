import assert from "node:assert/strict";
import test from "node:test";
import { splitAnswer } from "../../../shared/answer-cards.js";
import { sketchHtml } from "./answer-sketch.js";

const html = (tag: string, cites = "", sources?: Parameters<typeof sketchHtml>[2]) => splitAnswer(`<card title="对比">${tag}${cites}</card>`)
  .flatMap((part) => ("card" in part && part.card ? part.card.blocks : []))
  .flatMap((block) => (block.kind === "sketches" ? block.sketches : []))
  .map((sketch) => sketchHtml(sketch, false, sources)).join("");

const POP = '<sketch id="p" kind="popover" name="Popover" opens="点击" closes="点外面" trigger="工作区" heading="标题" body="正文" link="了解更多" dismiss />';

test("图里没有真的按钮和链接，读屏能听到完整内容", () => {
  const out = html(POP);
  assert.doesNotMatch(out, /<(?:button|a|input|img|iframe|script|style|svg)\b|tabindex|href=/);
  assert.match(out, /role="img" aria-label="Popover示意图：触发处「工作区」，标题「标题」，正文「正文」，链接「了解更多」，带关闭按钮"/);
  assert.match(out, /没有附原文/);
});

test("模型写进来的网页代码、网址和多余属性不会生效", () => {
  const hostile = '<img src=https://evil.example/a.png onerror=alert(1)>';
  const out = html(`<sketch kind="tooltip" name="N" opens="悬停" trigger="T" body="${hostile}" href="https://evil.example/b" style="position:fixed" onclick="x()" src="https://evil.example/c" />`);
  assert.doesNotMatch(out, /<(?!\/?(?:div|span|dl|dt|dd)\b)|<[^>]*\s(?:onclick|style|src|href)=/);
  assert.match(out, /href「https:\/\/evil\.example\/b」/);
  assert.match(out, /&lt;img src=https:\/\/evil\.example\/a\.png/);
});

test("不能画时只显示文字，不留空图", () => {
  const out = html(POP.replace('kind="popover"', 'kind="modal"'));
  assert.doesNotMatch(out, /role="img"|data-sketch/);
  for (const word of ["Popover", "点击", "点外面", "工作区", "标题", "正文", "了解更多"]) assert.ok(out.includes(word), word);
});

test("核对过的出处可用键盘打开，对不上时直说", () => {
  const source = { id: "s1234abcd", from: "https://example.com/p", text: "Popovers appear on click and hold links." };
  const cite = (anchor: string) => `<cite node="p" source="s1234abcd" anchor="${anchor}"></cite>`;
  const known = new Map([[source.id, source]]);
  assert.match(html(POP, cite("appear on click and hold"), known), /class="prose-cite" role="button" tabindex="0" data-cite-url="https:\/\/example\.com\/p/);
  assert.match(html(POP, cite("never written there at all"), known), /来源未能核对/);
});
