import assert from "node:assert/strict";
import test from "node:test";
import { answerMarkdown, answerSpeech } from "../../../shared/answer-cards.js";
import { extractProseCites } from "../../../shared/answer-source.js";

const stub = new Proxy(function () {}, { get: (_t, key) => key === Symbol.toPrimitive ? () => "" : stub, apply: () => stub, construct: () => stub }) as never;
Object.assign(globalThis, { location: new URL("chrome-extension://x/sidepanel.html"), chrome: stub, document: stub, window: globalThis, addEventListener: () => {}, ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} }, matchMedia: () => ({ matches: false, addEventListener: () => {} }) });
const { renderAnswerHtml } = await import("./answer-cards.js");

const source = { id: "s1234abcd", from: "https://zh.example.org/coffee", text: "## 主要成分\n\n咖啡含有咖啡因。但过量摄入咖啡因也会带来副作用。\n\n## 健康影响\n\n适量饮用的风险较低。报名截止日期为 12 月 18 日。" };
const sources = new Map([[source.id, source]]);
const ANCHOR = "但过量摄入咖啡因也会带来副作用";
const cite = (label: string, anchor = ANCHOR) => `<cite source="${source.id}" anchor="${anchor}">${label}</cite>`;
const selfClosing = `<cite source="${source.id}" anchor="${ANCHOR}"/>`;
const render = (text: string) => renderAnswerHtml(text, (markdown) => markdown, sources);
const visible = (html: string) => html.replace(/<[^>]*>/g, "");
const marks = (html: string) => [...html.matchAll(/<span class="prose-cite cite-mark"[^>]*>(.*?)<\/span>/g)];

test("句末另起的出处名字不显示，换成没有字的标记，悬停给核对过的原句", () => {
  for (const text of [
    `过量会失眠。${cite("健康影响")}`,
    `过量会失眠。 ${cite("原文")}\n下一段。`,
    `- 过量会失眠！${cite("健康影响")}\n- 另一条`,
    `过量会失眠。（${cite("健康影响")}）`,
    `过量会失眠。**${cite("健康影响")}**`,
    `过量会失眠。\n${selfClosing}`,
    `| 过量会失眠。${cite("健康影响")} | 备注 |`,
    `Too much coffee hurts sleep. ${cite("Health")}`,
    `过量会失眠。${selfClosing}适量没事。`,
    `过量会失眠。<cite source="${source.id}" anchor="${ANCHOR}"></cite>`,
  ]) {
    const html = render(text);
    assert.doesNotMatch(visible(html), /健康影响|主要成分|原文|Health|cite|（|）/, text);
    assert.equal(marks(html).length, 1, text);
    assert.equal(marks(html)[0]![1], "", text);
    assert.match(marks(html)[0]![0], /title="回原页核对：…?但过量摄入咖啡因也会带来副作用。"/, text);
  }
});

test("同一回答里的尾随出处长得一样", () => {
  const found = marks(render(`过量会失眠。${cite("健康影响")}\n\n过量会心悸。${cite("原文")}`));
  assert.equal(found.length, 2);
  assert.equal(found[0]![0], found[1]![0]);
});

test("挨着的几个尾随出处连同分隔号一起换成标记", () => {
  const html = render(`过量会失眠。（${cite("健康影响")}、${cite("原文")}）`);
  assert.equal(marks(html).length, 2);
  assert.doesNotMatch(visible(html), /[（）、]/);
});

test("句子里的值照旧可点，不会被当成尾随标签吞掉", () => {
  for (const [text, label] of [
    [`截止日期是${cite("12 月 18 日")}。`, "12 月 18 日"],
    [`截止日期是 ${cite("12 月 18 日")}`, "12 月 18 日"],
    [`他确认：${cite("12 月 18 日")}发长文。`, "12 月 18 日"],
    [`报名开始了。${cite("12 月 18 日")}截止。`, "12 月 18 日"],
    [`什么时候截止？${cite("12 月 18 日")}。`, "12 月 18 日"],
    [`${cite("12 月 18 日")}`, "12 月 18 日"],
    [`截止时间如下。\n\n${cite("12 月 18 日")}`, "12 月 18 日"],
    [`说明。\n- ${cite("12 月 18 日")}`, "12 月 18 日"],
    [`1. ${cite("12 月 18 日")}`, "12 月 18 日"],
    [`| 说明。 | ${cite("12 月 18 日")} |`, "12 月 18 日"],
    [`Use e.g. ${cite("Python")}`, "Python"],
    [`截止日期（${cite("12 月 18 日")}）已过。`, "12 月 18 日"],
  ] as const) {
    const html = render(text);
    assert.match(html, new RegExp(`class="prose-cite"[^>]*>${label}</span>`), text);
    assert.equal(marks(html).length, 0, text);
  }
});

test("尾随出处核对的是标记前面那一句", () => {
  const claims = (text: string) => extractProseCites(text).map((item) => item.claim);
  assert.deepEqual(claims(`咖啡很香。过量摄入咖啡因会失眠。${cite("健康影响")}`), ["过量摄入咖啡因会失眠。"]);
  assert.deepEqual(claims(`过量摄入咖啡因会失眠。${selfClosing}适量饮用则风险更低。`), ["过量摄入咖啡因会失眠。"]);
  assert.deepEqual(claims(`他说“睡不着。别喝了。”${selfClosing}`), ["他说“睡不着。别喝了。”"]);
  assert.deepEqual(claims(`Coffee smells good. Too much hurts sleep. ${selfClosing}`), ["Too much hurts sleep."]);
});

test("复制和朗读里没有标记，也没有模型起的出处名字", () => {
  const text = `过量会失眠。${cite("健康影响")}\n适量没事。（${selfClosing}）截止日期是${cite("12 月 18 日")}。`;
  const plain = "过量会失眠。\n适量没事。截止日期是12 月 18 日。";
  assert.equal(answerMarkdown(text, sources), plain);
  assert.equal(answerSpeech(text), plain);
  assert.equal(answerSpeech("过量会失眠。[健康影响](https://zh.example.org/coffee#健康影响)\n见[原帖](https://zh.example.org/coffee)。", [{ url: "https://zh.example.org/coffee" }]), "过量会失眠。\n见[原帖](https://zh.example.org/coffee)。");
});

test("对不上原文的出处留作纯文本，代码示例原样保留", () => {
  assert.equal(visible(render(`过量会失眠。${cite("健康影响", "never written anywhere here")}`)), "过量会失眠。健康影响");
  const code = "写法是 `。<cite source=\"s1234abcd\" anchor=\"x\"/>` 这样。";
  assert.equal(render(code), code);
});

test("边写边出时不闪出尾随标签的半截名字", () => {
  for (const text of [`过量会失眠。<cite source="${source.id}" anchor="${ANCHOR}">健康`, `过量会失眠。<cite source="${source.id}" anchor="${ANCHOR}">健康影响</ci`, `过量会失眠。<cite source="s12`]) {
    assert.equal(visible(render(text)).trim(), "过量会失眠。", text);
  }
});