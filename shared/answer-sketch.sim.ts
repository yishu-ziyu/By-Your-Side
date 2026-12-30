import assert from "node:assert/strict";
import test from "node:test";
import { answerMarkdown, answerSpeech, blockCites, cardPreview, splitAnswer } from "./answer-cards.js";
import { AnswerSourceTurns } from "./answer-source.js";
import type { Sketch } from "./answer-sketch.js";
import { IncrementalBlockFreezer } from "./block-freezer.js";

const TIP = '<sketch id="tip" kind="tooltip" name="Tooltip" opens="悬停或聚焦" closes="移开就消失" trigger="复制" body="复制链接" />';
const POP = '<sketch id="pop" kind="popover" name="Popover" opens="点击" closes="点 × 或外面" trigger="工作区" heading="什么是工作区" body="一组共享设置的项目" link="了解更多" dismiss />';
const cards = (text: string) => splitAnswer(text).flatMap((part) => ("card" in part && part.card ? [part.card] : []));
const sketches = (inside: string, tail = "</card>"): Sketch[] => cards(`<card title="对比">${inside}${tail}`).flatMap((card) => card.blocks.flatMap((block) => (block.kind === "sketches" ? block.sketches : [])));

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

test("坏字段：不认识的、重复的、引号没配对的，文字都留下并标明，后面写对的照常画", () => {
  const good = POP;
  const cases: Array<[string, string[]]> = [
    [TIP.replace("note", "note").replace(" />", ' hint="只放纯文字" />'), ["hint「只放纯文字」", "复制链接"]],
    [TIP.replace(" />", ' href="https://evil.example/x" onclick="run()" />'), ["href「https://evil.example/x」", "onclick「run()」"]],
    [TIP.replace(" />", ' name="另一个名字" />'), ["Tooltip", "另一个名字", "悬停或聚焦"]],
    ['<sketch kind="tooltip" name="Tooltip opens="悬停" body="复制链接" />', ["Tooltip", "悬停", "复制链接"]],
    ["<sketch kind=“tooltip” name=“引号打错” body=“复制链接” />", ["引号打错", "复制链接"]],
    [TIP.replace(" />", ">浮层里另写的一句</sketch>"), ["浮层里另写的一句"]],
  ];

  for (const [bad, words] of cases) {
    const both = sketches(bad + good);
    assert.equal(both.at(-1)?.kind, "popover", bad);
    const copied = answerMarkdown(`<card title="对比">${bad}${good}</card>`);
    for (const word of words) assert.ok(copied.includes(word), `${word} 丢了：${copied}`);
    assert.doesNotMatch(copied, /<sketch|sketch-at/);
  }
});

test("缺了必填内容只标明不完整，不替它补", () => {
  const copied = answerMarkdown(`<card title="对比">${TIP.replace('opens="悬停或聚焦" ', "")}</card>`);
  assert.match(copied, /\*\*Tooltip\*\*（内容不完整）/);
  assert.doesNotMatch(copied, /出现/);
  assert.doesNotMatch(answerMarkdown(`<card title="对比">${TIP}</card>`), /内容不完整|没有写完/);
});

test("没有卡片外壳也照样画，前后的正文不受影响，代码里的写法原样保留", () => {
  const text = `开头。\n${TIP}\n${POP}\n\n结尾。`;
  assert.deepEqual(cards(text).flatMap((card) => card.blocks.map((block) => block.kind === "sketches" && block.sketches.length)), [2]);
  assert.match(answerMarkdown(text), /^开头。[\s\S]*复制链接[\s\S]*了解更多[\s\S]*结尾。$/);
  assert.match(answerMarkdown('开头。\n<sketch kind="tooltip" name="坏的\n\n结尾。'), /坏的[\s\S]*\n\n结尾。$/);
  assert.match(answerMarkdown("写法是 `<sketch kind=\"tooltip\" name=\"a\" />`"), /`<sketch kind="tooltip" name="a" \/>`/);
  assert.equal(sketches("<sketch-at n=\"0\" />").length, 0);
});

test("超过四个时后面的改成文字，不会少", () => {
  const many = Array.from({ length: 6 }, (_, i) => TIP.replace('id="tip"', `id="t${i}"`)).join("");
  assert.deepEqual(sketches(many).map((s) => !!s.kind), [true, true, true, true, false, false]);
});

test("在每个字的位置中断：收到的字都在，没收到的不出现，也说明没写完", () => {
  const cite = '<cite node="tip" source="s1234abcd" anchor="appear on hover or focus"></cite>';
  const inside = `${TIP}\n${POP.replace('body="一组共享设置的项目"', "body=\"先点 <button> 再看，it's ok\"")}\n${cite}`;

  for (const [open, close] of [["一句结论。\n<card>\n", "\n</card>"], ["一句结论。\n", ""]] as const) {
    const whole = open + inside + close;
    const values = [...whole.matchAll(/(?:name|opens|closes|trigger|heading|body|link)="([^"]*)"/g)].map((m) => ({ from: m.index + m[0].indexOf('"') + 1, text: m[1]! }));

    for (let end = open.length; end < whole.length; end += 1) {
      const text = whole.slice(0, end);
      const copied = answerMarkdown(text);
      const got = values.filter(({ from }) => from < end).map(({ from, text: value }) => value.slice(0, end - from).trim()).filter(Boolean);
      for (const value of got) assert.ok(copied.includes(value), `断在 ${end}，「${value}」丢了：${copied}`);
      for (const { text: value } of values.filter(({ from }) => from >= end)) if (!got.some((seen) => seen.includes(value))) assert.ok(!copied.includes(value), `断在 ${end}，还没收到就出现了：${value}`);
      assert.doesNotMatch(copied, /<sketch|sketch-at|kind=/, `断在 ${end}`);
      if (open.includes("<card>") && got.length) assert.match(copied, /内容不完整|回答没有写完/, `断在 ${end}：${copied}`);
      const drawn = cards(text).flatMap((card) => card.blocks.flatMap((block) => (block.kind === "sketches" ? block.sketches : []))).filter((sketch) => sketch.kind).length;
      assert.equal(drawn, [TIP, "dismiss />"].filter((mark) => text.includes(mark)).length, `断在 ${end}`);
    }
  }
});

test("来源写到一半、写错对象时有说明，已经写完的来源不受影响", () => {
  const good = '<cite node="tip" source="s1234abcd" anchor="appear on hover"></cite>';
  assert.equal(sketches(TIP + good + '<cite node="ti', "")[0]!.cites?.length, 1);
  assert.match(answerMarkdown(`<card>${TIP}${good}<cite node="ti`), /回答没有写完/);
  for (const half of ["<", "<ci", '<cite node="ti', '<cite node="tip" source="s1234abcd" anchor="a > b']) {
    const text = `结论。\n${TIP}\n${half}`;
    assert.match(answerMarkdown(text), /回答没有写完/, half);
    assert.equal(sketches(TIP).length, cards(text).flatMap((card) => card.blocks).length, half);
  }
  for (const tail of ["", "</ci"]) {
    const text = `结论。\n${TIP}\n<cite node="tip" source="s1234abcd" anchor="appear on hover">${tail}`;
    assert.equal(cards(text).flatMap((card) => card.blocks.flatMap(blockCites)).length, 1);
    assert.doesNotMatch(answerMarkdown(text), /<|回答没有写完/);
  }
  assert.match(answerMarkdown(`<card>${TIP}<cite node="nobody" source="s1234abcd" anchor="appear on hover"></cite></card>`), /有 1 处来源未能核对/);
  assert.match(answerMarkdown(`<card>${TIP}<cite node="tip" source="s1234abcd></card>`), /有 1 处来源未能核对/);
});

test("同一标识同时指向一张的名称和另一张的 ID，顺序不能决定归属", () => {
  const cite = '<cite node="pop" source="s1234abcd" anchor="opens on click"></cite>';
  const sameName = TIP.replace('name="Tooltip"', 'name="pop"');

  for (const tip of [sameName, sameName.replace('id="tip" ', "")]) {
    for (const body of [tip + POP + cite, POP + tip + cite, tip + cite + POP]) {
      for (const tail of ["", "</card>"]) {
        const owners = sketches(body, tail).filter((s) => s.cites?.length);
        assert.deepEqual(owners, []);
        assert.match(answerMarkdown(`<card>${body}${tail}`), /有 1 处来源未能核对/);
      }
    }
  }
});

test("示意来源只在没有匹配 ID 时认唯一名称，重复的 ID 不退回同名示意，其他引用照常保留", () => {
  const cite = (node: string) => `<cite node="${node}" source="s1234abcd" anchor="opens on click"></cite>`;
  const withoutId = TIP.replace('id="tip" ', "");
  const duplicate = POP.replace('id="pop"', 'id="tip"');

  assert.equal(sketches(withoutId + cite("Tooltip"))[0]?.cites?.length, 1);
  assert.equal(sketches(TIP + cite("Tooltip"))[0]?.cites?.length, 1);
  for (const body of [
    TIP.replace('name="Tooltip"', 'name="tip"') + duplicate + cite("tip"),
    withoutId + withoutId + cite("Tooltip"),
    TIP + cite("tip") + duplicate,
  ]) {
    const all = body + POP + cite("pop");
    assert.deepEqual(sketches(all).map((s) => s.cites?.length), [0, 0, 1]);
    assert.match(answerMarkdown(`<card>${all}</card>`), /有 1 处来源未能核对/);
  }
});

test("混排时歧义的示意引用不转给流程图，流程图自己的引用仍保留", () => {
  const diagram = '<diagram>graph LR\nA["开始"] --> B["结束"]</diagram>';
  const cite = (node: string) => `<cite node="${node}" source="s1234abcd" anchor="opens on click"></cite>`;
  const text = `<card>${TIP}${TIP}${diagram}${cite("tip")}${cite("A")}</card>`;
  const flow = cards(text)[0]?.blocks.find((block) => block.kind === "diagram");

  assert.deepEqual(Object.keys(flow?.cites ?? {}), ["A"]);
  assert.match(answerMarkdown(text), /有 1 处来源未能核对/);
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

test("没有外壳时，逐字到达的几块示意始终算一张卡，和重开后一次读入一样", () => {
  const whole = `开头。\n${TIP}\n${POP}\n<cite node="tip" source="s1234abcd" anchor="appear on hover"></cite>\n\n结尾。`;
  const freezer = new IncrementalBlockFreezer();
  for (let end = 1; end < whole.length; end += 1) freezer.update(whole.slice(0, end), false);
  const live = freezer.update(whole, true).blocks.map((block) => [block.kind, block.raw.trim()]);
  const reopened = new IncrementalBlockFreezer().update(whole, true).blocks.map((block) => [block.kind, block.raw.trim()]);
  assert.deepEqual(live, reopened);
  assert.equal(live.filter(([kind]) => kind === "card").length, 1);
});

test("裸示意在正文引用前结束，示意来源与正文各自保留", () => {
  const origin = '<cite source="s1234abcd" node="tip" anchor="appear on hover"></cite>';
  const prose = '<cite source="s5678abcd" anchor="opens on click">点击才展开</cite>，可以继续操作。';

  for (const gap of ["", "\n", "\n\n"]) {
    for (const before of [TIP, TIP + origin]) {
      const text = before + gap + prose;
      const parts = splitAnswer(text);
      assert.deepEqual(parts.at(-1), { prose: gap + prose });
      assert.deepEqual(cards(text).flatMap((c) => c.blocks.flatMap(blockCites)).map((c) => "source" in c && c.source), before === TIP ? [] : ["s1234abcd"]);
      assert.match(answerMarkdown(text), /点击才展开，可以继续操作。$/);
      assert.doesNotMatch(answerMarkdown(text), /处来源未能核对/);
    }
  }
});

test("逐字追加正文引用时保留已收到的字，后面的裸示意另起一组", () => {
  const start = TIP + '\n\n<cite source="s5678abcd" anchor="opens on click">';
  const label = "点击才展开";
  const whole = start + label + "</cite>。\n\n" + POP;
  const freezer = new IncrementalBlockFreezer();

  for (let i = 1; i < whole.length; i++) {
    const prefix = whole.slice(0, i);
    freezer.update(prefix, false);
    if (i > start.length) assert.ok(answerMarkdown(prefix).includes(label.slice(0, i - start.length)), prefix);
  }
  const live = freezer.update(whole, true).blocks;
  assert.deepEqual(live, new IncrementalBlockFreezer().update(whole, true).blocks);
  assert.deepEqual(live.map((b) => b.kind), ["card", "markdown", "card"]);
  assert.match(live[1]!.raw, /点击才展开/);
});

test("裸示意后没有节点也没有正文的空引用仍保留未核对提示，不泄露标记", () => {
  for (const close of ["/>", "></cite>"]) {
    const copied = answerMarkdown(TIP + '<cite source="s1234abcd" anchor="appear on hover"' + close);
    assert.match(copied, /有 1 处来源未能核对/);
    assert.doesNotMatch(copied, /<cite/);
  }
});

test("示意与正文引用换序，原句只出现一次，来源不混入正文或代码", () => {
  const cite = '<cite node="tip" source="s1234abcd" anchor="appear on hover"></cite>';
  const prose = '<cite source="s5678abcd" anchor="opens on click">点击才展开</cite>';
  const source = { id: "s1234abcd", from: "https://example.org/tip", text: "Tooltips appear on hover." };
  const known = new Map([[source.id, source]]);

  for (const text of [
    TIP + prose + cite, TIP + cite + prose, cite + prose + TIP,
    TIP + "\n\n" + prose + "。\n" + cite.replace("></cite>", " />"),
    `<card>${TIP}${prose}${cite}</card>`, `<card>${TIP}</card>${prose}${cite}`,
  ]) {
    const md = answerMarkdown(text, known);
    assert.equal(md.split(source.from).length, 2, text);
    assert.equal(md.split("点击才展开").length, 2, text);
    assert.doesNotMatch(md, /<\/?cite|处来源未能核对/);
  }
  assert.equal(answerMarkdown(TIP + "\n\n`" + cite + "`", known).includes("`" + cite + "`"), true);
  assert.equal(cards(TIP + "\n\n```\n" + cite + "\n```").flatMap((c) => c.blocks.flatMap(blockCites)).length, 0);
});

test("同一回答中跨正文的重名示意、重复节点属性不能靠次序选中一个", () => {
  const cite = '<cite node="tip" source="s1234abcd" anchor="appear on hover"></cite>';
  for (const text of [
    TIP + "\n\n正文。\n\n" + POP.replace('id="pop"', 'id="tip"') + cite,
    TIP + POP + "结论。" + cite.replace('node="tip"', 'node="pop" node="tip"'),
  ]) {
    assert.equal(cards(text).flatMap((c) => c.blocks.flatMap(blockCites)).length, 0);
    assert.match(answerMarkdown(text), /有 1 处来源未能核对/);
    assert.doesNotMatch(answerMarkdown(text), /<cite/);
  }
});

test("同一卡片内流程图节点与示意编号或名称冲突时不猜，独立卡片可以复用编号", () => {
  for (const key of ["tip", "Tooltip"]) {
    const flow = `<diagram>flowchart TB\n${key}["设置"] --> End["关闭"]</diagram>`;
    const cite = `<cite node="${key}" source="s1234abcd" anchor="opens on click"></cite>`;
    for (const body of [flow + cite + TIP, flow + TIP + cite, TIP + cite + flow, TIP + flow + cite]) {
      const text = `<card>${body}</card>`;
      assert.deepEqual(cards(text).flatMap((c) => c.blocks.flatMap(blockCites)), []);
      assert.match(answerMarkdown(text), /有 1 处来源未能核对/);
    }
    const separate = `<card>${flow}${cite}</card><card>${TIP}${cite}</card>`;
    assert.deepEqual(cards(separate).map((c) => c.blocks.flatMap(blockCites).length), [1, 1]);
  }
});

test("正文夹在两个裸示意中间，来源可以在其目标前后出现", () => {
  const prose = '<cite source="s11223344" anchor="plain text label">保留原句</cite>';
  const tip = '<cite node="tip" source="s1234abcd" anchor="appear on hover"></cite>';
  const pop = '<cite node="pop" source="s5678abcd" anchor="opens on click"></cite>';
  for (const text of [TIP + prose + pop + POP + tip, POP + prose + tip + TIP + pop]) {
    const owners = cards(text).flatMap((c) => c.blocks.flatMap((b) => b.kind === "sketches" ? b.sketches : []));
    assert.deepEqual(owners.map((s) => s.cites?.map((ref) => ref.node)), owners.map((s) => [s.id]));
    assert.match(answerMarkdown(text), /保留原句/);
    assert.doesNotMatch(answerMarkdown(text), /<\/?cite|处来源未能核对/);
  }
});

test("正文停在结束标记的每个位置都只保留文字", () => {
  const prefix = TIP + '<cite source="s5678abcd" anchor="opens on click">点击才展开';
  for (let i = 0; i <= "</cite>".length; i++) {
    const md = answerMarkdown(prefix + "</cite>".slice(0, i));
    assert.match(md, /点击才展开$/);
    assert.doesNotMatch(md, /<cite/);
  }
});

test("同一轮冲突的文档编号不按先后选取，不同轮重用编号不改写旧原文", () => {
  const turns = new AnswerSourceTurns();
  const a = { id: "s11111111", text: "甲的原文", from: "https://example.org/a" };
  const b = { ...a, text: "乙的原文", from: "https://example.org/b" };
  turns.select("first");
  turns.receive([a]);
  const first = turns.current;
  turns.beginTurn();
  turns.select("second");
  turns.receive([b]);
  assert.equal(first.get(a.id), a);
  assert.equal(turns.current.get(a.id), b);
  turns.select("first");
  assert.equal(turns.current.get(a.id), a);
  turns.beginTurn();
  turns.receive([a, b, a]);
  assert.equal(turns.current.has(a.id), false);
});
