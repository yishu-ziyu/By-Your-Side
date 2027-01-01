import assert from "node:assert/strict";
import test from "node:test";
import { answerMarkdown, answerSpeech } from "../../../shared/answer-cards.js";
import { capturedCite, capturedExcerpt, extractProseCites, filterSourceCites } from "../../../shared/answer-source.js";
import { sentenceAt, sentenceBefore } from "../../../shared/cite-position.js";
import { extractClaimQuotes } from "../../../shared/citation-match.js";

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

const BAD = "never written anywhere here";
const linked = (html: string) => [...html.matchAll(/<span class="prose-cite"[^>]*>(.*?)<\/span>/g)].map((match) => match[1]);

test("挂着出处的值和答案不会因为位置被删掉", () => {
  for (const [text, values] of [
    [`价格如下。\n${cite("95 元")}\n${cite("120 元")}`, ["95 元", "120 元"]],
    [`**结论。**\n${cite("95 毫克")}`, ["95 毫克"]],
    [`什么时候截止？${cite("12 月 18 日")}`, ["12 月 18 日"]],
    [`首选哪个？${cite("蟒蛇")}`, ["蟒蛇"]],
    [`推荐如下。\n${cite("《三体》")}\n${cite("《球状闪电》")}`, ["《三体》", "《球状闪电》"]],
    [`价格如下。${cite("95 元")}`, ["95 元"]],
    [`价格如下。${cite("九十五元")}`, ["九十五元"]],
    [`喝多了伤什么。${cite("副作用")}`, ["副作用"]],
    [`The deadline is Dec. ${cite("18")}`, ["18"]],
    [`It opens on Jan. ${cite("5")}`, ["5"]],
    [`Due in Sept. ${cite("Monday")}`, ["Monday"]],
    [`It is 6 ft. ${cite("tall")}`, ["tall"]],
  ] as const) {
    assert.deepEqual(linked(render(text)), values, text);
    for (const value of values) {
      assert.ok(answerMarkdown(text, sources).includes(value), `复制：${text}`);
      assert.ok(answerSpeech(text).includes(value), `朗读：${text}`);
    }
  }
});

test("对不上原文时，字照原样留作纯文本", () => {
  for (const [text, shown] of [
    [`过量会失眠。${cite("健康影响", BAD)}`, "过量会失眠。健康影响"],
    [`过量会失眠。（${cite("健康影响", BAD)}）`, "过量会失眠。（健康影响）"],
  ] as const) {
    assert.equal(visible(render(text)), shown, text);
    assert.equal(answerMarkdown(text, sources), shown, text);
  }
});

test("一条回答里出处很多时仍然很快", () => {
  const text = Array.from({ length: 20 }, (_, i) => `第${i}项是${cite(`${i} 元`)}。`).join("");
  const started = performance.now();
  render(text);
  answerMarkdown(text, sources);
  answerSpeech(text);
  const claims = extractProseCites(text);
  assert.ok(performance.now() - started < 1000, "出处处理耗时随条数成倍增长");
  assert.equal(claims.length, 20);
  assert.equal(claims[3]!.claim, "第3项是3 元。");
});

test("朗读只去掉本轮来源的尾随链接名，书名、文件、图片和成列的链接照念", () => {
  const read = [{ url: "https://zh.example.org/coffee" }];
  const url = "https://zh.example.org/coffee";
  const other = "https://files.example.org/report";
  assert.equal(answerSpeech(`过量会失眠。[健康影响](${url}#健康影响)\n见[原帖](${url})。`, read), `过量会失眠。\n见[原帖](${url})。`);
  for (const text of [
    `改好的文件在这里。[下载报告](${other})`,
    `这本书叫什么？[《三体》](${url})`,
    `推荐三篇。\n[《三体》](${url})\n[《球状闪电》](${url})`,
    `封面是哪张？![封面](${url})`,
    `封面如下。![封面](${url})`,
    `报名截止。[12 月 18 日](${url})`,
  ]) assert.equal(answerSpeech(text, read), text, text);
  const unread = `过量会失眠。[健康影响](${url})`;
  assert.equal(answerSpeech(unread), unread);
});

test("过滤掉的来源标记不留下结束标签", () => {
  const long = "很长的话".repeat(40);
  for (const label of [long, "第一行\n第二行"]) {
    assert.equal(filterSourceCites(`开头。${cite(label)}结尾。`, () => false), `开头。${label}结尾。`);
  }
});

test("摘录不在硬换行和缩写处截成半句，也不带上下一节标题", () => {
  const excerpt = (text: string, anchor: string) => capturedExcerpt(capturedCite({ source: source.id, anchor }, new Map([[source.id, { ...source, text }]]))!).text;
  assert.equal(excerpt("Coffee contains caffeine and\nother compounds such as\nchlorogenic acid. Next.", "Coffee contains caffeine"), "Coffee contains caffeine and\nother compounds such as\nchlorogenic acid.");
  assert.equal(excerpt("Many drinks, e.g. green tea, contain caffeine. Next.", "Many drinks"), "Many drinks, e.g. green tea, contain caffeine.");
  assert.equal(excerpt("适量饮用风险较低\n\n## 健康影响\n\n下一节。", "适量饮用风险较低"), "适量饮用风险较低");
  assert.equal(excerpt("会带来副作用。\n  [ref=28] heading \"健康影响\" level=2\n  [ref=31] text: 每天不超过 400 毫克通常是安全的。", "每天不超过 400 毫克"), "…每天不超过 400 毫克通常是安全的。");
});

test("英文直引号结尾的句子在断句后保留闭合引号，不丢引语定位且不误吞下句开头引号", () => {
  const claim = sentenceBefore('The report says "Coffee disrupts sleep." ');
  assert.equal(claim, 'The report says "Coffee disrupts sleep."');
  assert.deepEqual(extractClaimQuotes(claim), ["Coffee disrupts sleep."]);
  assert.equal(sentenceBefore('First sentence. The report says "Coffee disrupts sleep." '), 'The report says "Coffee disrupts sleep."');
  assert.equal(sentenceBefore('前一句。"后一句内容足够长。"'), '"后一句内容足够长。"');
  assert.deepEqual(extractClaimQuotes(sentenceBefore('前一句。"后一句内容足够长。"')), ["后一句内容足够长。"]);
  assert.equal(sentenceBefore("He said 'Coffee disrupts sleep.' "), "He said 'Coffee disrupts sleep.'");
  assert.equal(sentenceAt('The report says "Coffee ', "disrupts", ' sleep." Next.'), 'The report says "Coffee disrupts sleep."');
});
