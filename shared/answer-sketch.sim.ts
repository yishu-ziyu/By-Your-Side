import assert from "node:assert/strict";
import test from "node:test";
import { answerMarkdown, answerSpeech, blockCites, cardPreview, splitAnswer } from "./answer-cards.js";
import type { Sketch } from "./answer-sketch.js";

const TIP = '<sketch id="tip" kind="tooltip" name="Tooltip" opens="悬停或聚焦" closes="移开就消失" trigger="复制" body="复制链接" />';
const POP = '<sketch id="pop" kind="popover" name="Popover" opens="点击" closes="点 × 或外面" trigger="工作区" heading="什么是工作区" body="一组共享设置的项目" link="了解更多" dismiss />';
const cards = (text: string) => splitAnswer(text).flatMap((part) => ("card" in part && part.card ? [part.card] : []));
const sketches = (inside: string, tail = "</card>"): Sketch[] => cards(`<card title="对比">${inside}${tail}`).flatMap((card) => card.blocks.flatMap((block) => (block.kind === "sketches" ? block.items : [])));

test("支持的两种浮层按同一套字段画出，连续的示意归在一组", () => {
  assert.deepEqual(sketches(TIP + POP).map((s) => [s.kind, s.text.name, s.dismiss]), [["tooltip", "Tooltip", false], ["popover", "Popover", true]]);
  assert.equal(cards(`<card title="对比">${TIP}\n${POP}</card>`)[0]!.blocks.length, 1);
});

test("种类不认识、缺必填、超长、放了这种浮层没有的内容，都不画，文字一个不少", () => {
  const long = "很".repeat(81);
  const cases = [
    TIP.replace('kind="tooltip"', 'kind="carousel"'),
    TIP.replace('kind="tooltip"', 'kind="constructor"'),
    TIP.replace('opens="悬停或聚焦" ', ""),
    TIP.replace('body="复制链接"', `body="${long}"`),
    TIP.replace(" />", ' link="更多" />'),
    TIP.replace(" />", " dismiss />"),
  ];

  for (const source of cases) {
    const [only] = sketches(source);
    assert.equal(only?.kind, undefined, source);
    const copied = answerMarkdown(`<card title="对比">${source}</card>`);
    for (const [, value] of source.matchAll(/(?:name|opens|closes|trigger|body|link)="([^"]*)"/g)) assert.ok(copied.includes(value!), `${value} 丢了：${source}`);
  }
});

test("引号没配对或写在卡片外面，仍留下文字", () => {
  const broken = answerMarkdown('<card title="对比"><sketch kind="tooltip" name="Tooltip opens="悬停" body="复制链接" /></card>');
  for (const word of ["Tooltip", "悬停", "复制链接"]) assert.ok(broken.includes(word), broken);
  assert.doesNotMatch(broken, /<sketch|sketch-at/);
  const bare = answerMarkdown(`结论。\n${TIP}`);
  assert.match(bare, /\*\*Tooltip\*\*[\s\S]*悬停或聚焦[\s\S]*复制链接/);
  assert.doesNotMatch(bare, /<sketch/);
  assert.match(answerMarkdown("写法是 `<sketch kind=\"tooltip\" name=\"a\" />`"), /`<sketch kind="tooltip" name="a" \/>`/);
  assert.equal(sketches("<sketch-at n=\"0\" />").length, 0);
});

test("超过四个时后面的改成文字，不会少", () => {
  const many = Array.from({ length: 6 }, (_, i) => TIP.replace('id="tip"', `id="t${i}"`)).join("");
  assert.deepEqual(sketches(many).map((s) => !!s.kind), [true, true, true, true, false, false]);
});

test("边写边显示：写完一个画一个，写到一半的只占位，写完前不下来源结论", () => {
  const partial = '<sketch id="pop" kind="popover" name="Pop';
  const [card] = cards(`<card title="对比">${TIP}${partial}`);
  assert.equal(card!.pending?.tag, "sketch");
  assert.equal(sketches(TIP + partial, "").length, 1);
  assert.equal(sketches(TIP, "")[0]!.cites, undefined);
  assert.deepEqual(sketches(TIP)[0]!.cites, []);
  for (let end = 1; end <= POP.length; end += 1) assert.doesNotThrow(() => answerMarkdown(`<card title="对比">${TIP}${POP.slice(0, end)}`));
});

test("出处只认助手读过的原文，复制时带上原句和链接，对不上就直说", () => {
  const source = { id: "s1234abcd", from: "https://example.com/tooltip", text: "Tooltips appear on hover or focus. They hold plain text only." };
  const cite = (anchor: string) => `<card title="对比">${TIP}<cite node="tip" source="s1234abcd" anchor="${anchor}"></cite></card>`;
  const known = new Map([[source.id, source]]);
  assert.match(answerMarkdown(cite("appear on hover or focus"), known), /来源：“Tooltips appear on hover or focus\.[^”]*” \[查看原文\]\(https:\/\/example\.com\/tooltip/);
  assert.match(answerMarkdown(cite("appear on triple click"), known), /来源未能核对/);
  assert.match(answerMarkdown(`<card title="对比">${TIP}<cite node="tip">模型自己写的原文</cite></card>`, known), /来源未能核对/);
  assert.equal(cards(cite("appear on hover or focus")).flatMap((card) => card.blocks.flatMap(blockCites)).length, 1);
});

test("朗读和网页上的预览也有内容，文字方向控制符被去掉", () => {
  const alone = `<card title="对比">${TIP}</card>`;
  assert.match(answerSpeech(alone), /对比；Tooltip；出现：悬停或聚焦；关闭：移开就消失/);
  assert.equal(answerSpeech(`一句结论。\n${alone}`), "一句结论。");
  assert.deepEqual(cardPreview(alone)?.rows, [{ label: "Tooltip", value: "悬停或聚焦", tag: undefined }].map(({ label, value }) => ({ label, value })));
  assert.equal(sketches(TIP.replace("复制链接", `复制${String.fromCodePoint(0x202e)}链接`))[0]!.text.body, "复制 链接");
});
