import assert from "node:assert/strict";
import { scriptedHost } from "../../scripts/acceptance/fixtures/agent-session.js";
import test from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { answerMarkdown, answerSpeech } from "../../shared/answer-cards.js";
import { capturedCite } from "../../shared/answer-source.js";
import { repairStreamingTail } from "../../shared/streaming-tail.js";
import { AnswerSources, citationEvidence } from "./answer-sources.js";
import { patchCitations } from "./citation-patch.js";

const model = { provider: "openai-codex", id: "gpt-6-luna", api: "openai-responses", reasoning: true, contextWindow: 200_000, maxTokens: 32_000 } as unknown as Model<Api>;

const POST_URL = "https://x.com/lilydev/status/1900000000000000001";
const POST_TEXT = "Dec 18 update: spending the winter break on lily. Still a work in progress, hoping some designers jump in. Subscribe for merch drops.";

test("inline prose <cite> is captured by AnswerSources, checked by citationEvidence, and stripped cleanly in copy/speech", () => {
  const store = new AnswerSources();
  store.add(POST_TEXT, POST_URL);
  const marked = store.mark(POST_TEXT);
  const id = /\[source:(s[0-9a-f]+)\]/.exec(marked)?.[1];
  assert.ok(id, "AnswerSources.mark must stamp source id");

  const reply = `他自己确认：<cite source="${id}" anchor="spending the winter break on lily">12 月 18 日</cite>发长文说明进度。`;

  const cited = store.cited(reply);
  assert.equal(cited.length, 1);
  assert.equal(cited[0]!.from, POST_URL);

  const evidence = citationEvidence(reply, store.records);
  assert.equal(evidence.items.length, 1);
  assert.equal(evidence.items[0]!.ref, id);
  assert.equal(evidence.items[0]!.anchor, "spending the winter break on lily");
  assert.ok(evidence.items[0]!.text?.includes("spending the winter break on lily"));

  assert.equal(answerMarkdown(reply, store.records), "他自己确认：12 月 18 日发长文说明进度。");
  assert.equal(answerSpeech(reply), "他自己确认：12 月 18 日发长文说明进度。");
});

test("patchCitations repairs a mispointed inline prose <cite> without altering surrounding prose", async () => {
  const store = new AnswerSources();
  store.add(POST_TEXT, POST_URL);
  const marked = store.mark(POST_TEXT);
  const id = /\[source:(s[0-9a-f]+)\]/.exec(marked)![1]!;

  const bad = `他确认：<cite source="${id}" anchor="Subscribe for merch drops">12 月 18 日</cite>发长文说明进度。`;
  const good = `他确认：<cite source="${id}" anchor="spending the winter break on lily">12 月 18 日</cite>发长文说明进度。`;

  const patched = await patchCitations(
    scriptedHost([{ citations: [{ index: 0, anchor: "spending the winter break on lily" }] }]),
    model,
    bad,
    store.records,
    [{ index: 0, reason: "指到了广告句" }],
    AbortSignal.timeout(5_000),
  );
  assert.equal(patched, good);
});

test("repairStreamingTail hides partial inline <cite> tags during streaming", () => {
  const opening = '他确认：<cite source="s1234abcd" anchor="spending the winter';
  const repairedOpen = repairStreamingTail(opening);
  assert.equal(repairedOpen.text, "他确认：");

  const closing = '他确认：<cite source="s1234abcd" anchor="spending the winter break">12 月 18 日</ci';
  const repairedClose = repairStreamingTail(closing);
  assert.equal(repairedClose.text.includes("</ci"), false);
});

test("逐字的原文不因为长就不认；短的要独一无二，有三个汉字或四位数字", () => {
  const text = "第 23 条 试用期为 14 天，到期自动按每月 39 元续费。\n全球支持率 93.43%，桌面 95.10%，手机 95.10%。\nThe itertools batched function was added to the standard library in version three point twelve of Python";
  const source = { id: "s1234abcd", text, from: "https://a.example/" };
  const found = (anchor: string) => capturedCite({ source: source.id, anchor }, new Map([[source.id, source]])) !== undefined;
  for (const anchor of ["试用期为 14 天，到期自动按每月 39 元续费", "93.43%", "全球支持率", "batched function was added to the standard library in version three point twelve"]) assert.ok(found(anchor), anchor);
  for (const anchor of ["试用期为 15 天，到期自动按每月 39 元续费", "95.10%", "39 元", "14 天", "x".repeat(81)]) assert.ok(!found(anchor), anchor);
});

test("AnswerSources.mark handles escaped JSON, self-overlapping tagged text, ambiguity, and short restored sources identically", () => {
  const store = new AnswerSources();
  const multiLine = 'Line 1 "quoted"\nLine 2 detail';
  store.add(multiLine, "https://a.example/1");
  const jsonWrapped = JSON.stringify({ text: multiLine });
  const markedJson = store.mark(jsonWrapped);
  const id = /\[source:(s[0-9a-f]+)\]/.exec(markedJson)?.[1];
  assert.ok(id, "escaped JSON source must be marked");
  assert.equal(store.mark(markedJson), markedJson, "already-marked span must not double-mark");

  const overlapStore = new AnswerSources();
  const repeat = "abababababab";
  overlapStore.add(repeat, "https://a.example/repeat");
  const firstMarked = overlapStore.mark(repeat);
  const repeatId = /\[source:(s[0-9a-f]+)\]/.exec(firstMarked)![1]!;
  assert.equal(overlapStore.mark(`[source:${repeatId}] abababababababab`), `[source:${repeatId}] abababababababab`);

  const ambig = new AnswerSources();
  ambig.add("Identical shared paragraph text", "https://a.example/one");
  ambig.add("Identical shared paragraph text", "https://b.example/two");
  assert.equal(ambig.mark("Identical shared paragraph text"), "Identical shared paragraph text");

  const shortStore = new AnswerSources();
  shortStore.restore([{ id: "s11223344", text: "short", from: "https://a.example/short" }]);
  assert.equal(shortStore.mark("value=short!"), "value=[source:s11223344] short!");
});

test("AnswerSources.cited incremental cache matches fresh parsing across streaming deltas, inline code masking, diagrams, and archive", () => {
  const store = new AnswerSources();
  const doc1 = "Distributed cluster latency dropped by 42 percent in Tokyo and Frankfurt.";
  const doc2 = "Quarterly revenue grew steadily across enterprise customers in Q4.";
  store.add(doc1, "https://a.example/1");
  store.add(doc2, "https://a.example/2");
  const id1 = /\[source:(s[0-9a-f]+)\]/.exec(store.mark(doc1))![1]!;
  const id2 = /\[source:(s[0-9a-f]+)\]/.exec(store.mark(doc2))![1]!;

  const full = [
    `结论一：<cite source="${id1}" anchor="latency dropped by 42 percent">延迟下降</cite>。`,
    `这里有一段行内代码 \`example <cite source="${id2}" anchor="revenue grew steadily">应被忽略</cite>\`。`,
    `<card title="概览"><diagram>A["增长"] --> B["结论"]</diagram><cite node="A" source="${id2}" anchor="revenue grew steadily" /></card>`,
  ].join("\n");

  const fresh = new AnswerSources();
  fresh.restore([...store.records.values()]);

  let acc = "";
  for (let i = 0; i < full.length; i += 3) {
    acc += full.slice(i, i + 3);
    assert.deepEqual(
      store.cited(acc).map(source => source.id),
      fresh.cited(acc).map(source => source.id),
      `streaming mismatch at offset ${acc.length}`,
    );
  }

  let archivedLoaded = false;
  const archivedSource = { id: "s99887766", text: "Archived late record confirming full coverage.", from: "https://a.example/archive" };
  store.archive = id => (archivedLoaded && id === archivedSource.id ? archivedSource : undefined);
  const replyWithArchive = `补充：<cite source="${archivedSource.id}" anchor="confirming full coverage">归档</cite>`;
  assert.deepEqual(store.cited(replyWithArchive), []);
  archivedLoaded = true;
  assert.deepEqual(store.cited(replyWithArchive).map(source => source.id), [archivedSource.id]);
});

test("纯正文后流式追加图表，跨块的卡片标签不能让节点引用消失", () => {
  const records = [
    { id: "s11223344", text: "Distributed cluster latency dropped by 42 percent in Tokyo.", from: "https://example.com/1" },
    { id: "s55667788", text: "Quarterly revenue grew steadily across enterprise customers.", from: "https://example.com/2" },
  ];
  const prose = '<cite source="s11223344" anchor="latency dropped by 42 percent">延迟下降</cite>。\n';
  const card = '<card title="概览"><diagram>A["增长"] --> B["结论"]</diagram><cite node="A" source="s55667788" anchor="revenue grew steadily" /></card>';
  for (const step of [1, 3, 12, 47]) {
    const stream = new AnswerSources();
    stream.restore(records);
    let text = prose;
    assert.equal(stream.cited(text).length, 1);
    for (let i = 0; i < card.length; i += step) {
      text += card.slice(i, i + step);
      const fresh = new AnswerSources();
      fresh.restore(records);
      assert.deepEqual(stream.cited(text), fresh.cited(text), 'chunk ' + step + ' at ' + i);
    }
    assert.deepEqual(stream.cited(text).map(source => source.id).sort(), records.map(source => source.id));
  }
});

test("重复长原句不能默认定位第一段，补足上下文后只匹配第二段", () => {
  const id = "s12345678";
  const text = "甲段：相同结论需要独立复核。\n乙段：相同结论需要独立复核。";
  const sources = new Map([[id, { id, from: POST_URL, text }]]);
  assert.equal(capturedCite({source: id, anchor: "相同结论需要独立复核"}, sources), undefined);
  assert.equal(capturedCite({source: id, anchor: "乙段：相同结论需要独立复核"}, sources)?.start, text.indexOf("乙段"));
  assert.equal(capturedCite({source: id, anchor: "        "}, sources), undefined);
});

test("示意里的出处和正文出处走同一套核对、保存和局部修正", async () => {
  const store = new AnswerSources();
  const text = "Tooltips appear on hover or focus. Popovers appear when the button is clicked.";
  store.add(text, "https://example.com/overlays");
  const id = /\[source:(s[0-9a-f]+)\]/.exec(store.mark(text))?.[1];
  assert.ok(id);
  const reply = `<card title="对比"><sketch id="tip" kind="tooltip" name="Tooltip" opens="悬停或聚焦" trigger="复制" body="复制链接" /><cite node="tip" source="${id}" anchor="appear on hover or focus"></cite></card>`;
  const evidence = citationEvidence(reply, store.records);
  assert.deepEqual(evidence.items.map((item) => [item.node, item.claim]), [["tip", "Tooltip；出现：悬停或聚焦"]]);
  assert.ok(evidence.items[0]!.text?.includes("appear on hover or focus"));
  let streamed: ReturnType<typeof store.cited> = [];
  for (let end = 1; end <= reply.length; end += 1) streamed = store.cited(reply.slice(0, end));
  assert.deepEqual(streamed.map((source) => source.id), [id]);
  assert.deepEqual(new AnswerSources().cited(reply), []);
  const interrupted = reply.replace("</card>", '<cite node="tip" source="');
  assert.deepEqual(store.cited(interrupted).map((source) => source.id), [id], "回答中断时，已经写完的来源也要跟着保存");
});

test("AnswerSources.mark Wu-Manber shift handles 1-char adjacent patterns, high-BMP CJK, and >512 candidate eviction", () => {
  const adj = new AnswerSources();
  adj.add("abcdefghijkl", "https://a.example/1");
  adj.add("bcdefghijklm", "https://a.example/2");
  const markedAdj = adj.mark("xxabcdefghijklmyy");
  assert.match(markedAdj, /^xx\[source:s[0-9a-f]+\] abcdefghijklmyy$/);
  const markedSecond = adj.mark("xx_bcdefghijklmyy");
  assert.match(markedSecond, /^xx_\[source:s[0-9a-f]+\] bcdefghijklmyy$/);

  const cjk = new AnswerSources();
  for (let i = 0; i < 540; i += 1) {
    cjk.add(`这是一段高位汉字测试条目，编号 ${1000 + i}，包含全角标点与换行\n第二行补充 ${i}`, `https://cjk.example/${i}`);
  }
  const latest = "这是一段高位汉字测试条目，编号 1539，包含全角标点与换行\n第二行补充 539";
  const markedLatest = cjk.mark(`前缀 ${latest} 后缀`);
  assert.match(markedLatest, /前缀 \[source:s[0-9a-f]+\] 这是一段高位汉字测试条目/);
  assert.equal(cjk.mark(markedLatest), markedLatest);
});

test("capturedCite preserves giu Kelvin/Long-S folding, Turkish I offsets, overlapping uniqueness, and >600 WeakMap entries", () => {
  const specialDoc = {
    id: "s11112222",
    from: "https://example.org/unicode",
    text: "Header İ prefix before KelvinScaleMetric and LongſtringToken end.",
  };
  const specialMap = new Map([[specialDoc.id, specialDoc]]);
  const kelvinHit = capturedCite({ source: specialDoc.id, anchor: "kelvinscalemetric" }, specialMap);
  assert.ok(kelvinHit);
  assert.equal(specialDoc.text.slice(kelvinHit.start, kelvinHit.end), "KelvinScaleMetric");
  const longSHit = capturedCite({ source: specialDoc.id, anchor: "longstringtoken" }, specialMap);
  assert.ok(longSHit);
  assert.equal(specialDoc.text.slice(longSHit.start, longSHit.end), "LongſtringToken");

  const ambigKelvin = {
    id: "s11112223",
    from: "https://example.org/ambig",
    text: "First KelvinScaleMetric and second kelvinscalemetric.",
  };
  assert.equal(capturedCite({ source: ambigKelvin.id, anchor: "kelvinscalemetric" }, new Map([[ambigKelvin.id, ambigKelvin]])), undefined);

  const turkishAsciiDoc = {
    id: "s11112224",
    from: "https://example.org/turkish",
    text: "İstanbul İZMİR prefix UniqueAsciiAnchor42 suffix.",
  };
  const trHit = capturedCite({ source: turkishAsciiDoc.id, anchor: "uniqueasciianchor42" }, new Map([[turkishAsciiDoc.id, turkishAsciiDoc]]));
  assert.ok(trHit);
  assert.equal(turkishAsciiDoc.text.slice(trHit.start, trHit.end), "UniqueAsciiAnchor42");

  const overlapDoc = { id: "s11112225", from: "https://example.org/overlap", text: "prefix abababababab suffix" };
  assert.equal(capturedCite({ source: overlapDoc.id, anchor: "ababababab" }, new Map([[overlapDoc.id, overlapDoc]])), undefined);

  const manyDoc = {
    id: "s11112226",
    from: "https://example.org/many",
    text: Array.from({ length: 620 }, (_, i) => `AnchorToken_${1000 + i}_End`).join(" "),
  };
  const manyMap = new Map([[manyDoc.id, manyDoc]]);
  for (let i = 0; i < 620; i += 1) {
    const token = `anchortoken_${1000 + i}_end`;
    const hit = capturedCite({ source: manyDoc.id, anchor: token }, manyMap);
    assert.ok(hit);
    assert.equal(manyDoc.text.slice(hit.start, hit.end), `AnchorToken_${1000 + i}_End`);
  }
});

test("inproc node-crypto sha256 shim matches native node:crypto across block boundaries, UTF-8 emojis, subarrays, and multi-part updates", async () => {
  const { createHash: nativeHash } = await import("node:crypto");
  const { createHash: shimHash } = await import("../../extension/src/inproc/shims/node-crypto.js");

  for (const len of [0, 1, 55, 56, 57, 63, 64, 65, 127, 128, 129, 4096, 120_013]) {
    const raw = new Uint8Array(len + 16);
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 131 + 29) & 0xff;
    const sub = raw.subarray(7, 7 + len);
    assert.equal(shimHash("sha256").update(sub).digest("hex"), nativeHash("sha256").update(sub).digest("hex"), `bytes len=${len}`);
  }

  const unicodePayload = `https://example.org/文章\0${"中文🚀éﬁ".repeat(15_000)}`;
  assert.equal(shimHash("sha256").update(unicodePayload).digest("hex"), nativeHash("sha256").update(unicodePayload).digest("hex"));

  const partB = new TextEncoder().encode("中间字节块🚀");
  assert.equal(
    shimHash("sha256").update("头部文字").update(partB).update("尾部文字").digest("hex"),
    nativeHash("sha256").update("头部文字").update(partB).update("尾部文字").digest("hex"),
  );
});
