import assert from "node:assert/strict";
import test from "node:test";
import {
  extractClaimQuotes,
  extractContextTokens,
  extractGroundedNumberCandidates,
  extractStrictNumberSpans,
  hasContextOverlap,
  isSinglePageCitationScope,
  isWordBoundarySplit,
  scorePhraseCandidate,
  selectDisambiguatedPhrase,
} from "./citation-match.js";

test("extractStrictNumberSpans enforces strict word and unit boundaries", () => {
  const spans = extractStrictNumberSpans("Aiden Bai @aidenybai · 18h · v18 · 18px · 18:30 · 162.4% · 62.4% · 4,120M · 4,120Mbps");
  assert.deepEqual(spans.map(s => s.comparable), ["162.4%", "62.4%", "4120M"]);
});

test("extractGroundedNumberCandidates skips Chinese/English dates and ordinals while preserving local context", () => {
  const text = "他自己确认的状态是「寒假攻坚 + 准备开放协作」：12 月 18 日他发长文说 \"spending the winter break on lily\"（第 3 稿），Dec 14 发布。";
  assert.deepEqual(extractGroundedNumberCandidates(text), []);

  const metrics = extractGroundedNumberCandidates("毛利率为62.4%，研发支出4,120M。活动编号是 6459。");
  assert.deepEqual(metrics.map(m => m.value), ["62.4%", "4,120M", "6459"]);
  assert.equal(hasContextOverlap(metrics[0]!.context, "毛利率 62.4%"), true);
  assert.equal(hasContextOverlap(metrics[0]!.context, "Aiden Bai @aidenybai 18h"), false);
  assert.equal(hasContextOverlap(metrics[1]!.context, "研发支出 4,120M"), true);
  assert.equal(hasContextOverlap(metrics[2]!.context, "活动编号：6459"), true);
});

test("extractGroundedNumberCandidates rejects numbers inside units, versions, timestamps and paths", () => {
  const text = "Aiden Bai @aidenybai 18h 前发布了 v18，图标 18px，时间 18:30，路径 /post/18，2026-12-18 更新。";
  const values = extractGroundedNumberCandidates(text).map(m => m.value);
  assert.equal(values.includes("18"), false, `unexpected unit-stripped number in ${JSON.stringify(values)}`);
});

test("context overlap handles Chinese bigrams and English words without matching noise", () => {
  const ctx = extractContextTokens("他自己确认的状态是寒假攻坚，12月18日发长文说 lily");
  assert.equal(hasContextOverlap(ctx, "Aiden Bai @aidenybai 18h I used this prompt to find 1,000+ bugs"), false);
  assert.equal(hasContextOverlap(ctx, "spending the winter break on lily"), true);
});

test("isSinglePageCitationScope blocks bare number citation on multi-page runs even when start page was pre-observed", () => {
  const xHome = "https://x.com/home";
  const xPost = "https://x.com/lilydev/status/1900000000000000001";
  assert.equal(isSinglePageCitationScope(xHome, [xHome, xPost], []), false);
  assert.equal(isSinglePageCitationScope(xHome, [xHome], [xPost]), false);
  assert.equal(isSinglePageCitationScope(xHome, [xHome], []), true);
  assert.equal(isSinglePageCitationScope(xHome, [], []), true);
});

test("extractClaimQuotes extracts real quoted phrases for link pinpoint instead of bare numbers", () => {
  const claim = '12 月 18 日他发长文说 "spending the winter break on lily"，贴了 3 分多钟视频（原帖）。';
  assert.deepEqual(extractClaimQuotes(claim), ["spending the winter break on lily"]);
});

test("selectDisambiguatedPhrase abstains on zero-context orphans, word splits, and exact ties", () => {
  assert.equal(isWordBoundarySplit("18", " ", "h"), true);
  assert.equal(isWordBoundarySplit("18", "v", " "), true);
  assert.equal(isWordBoundarySplit("62.4%", " ", "。"), false);

  assert.equal(selectDisambiguatedPhrase([{ start: 10, extraContextScore: 0 }], 4, true), null);
  assert.equal(selectDisambiguatedPhrase([{ start: 10, extraContextScore: 5 }], 4, true), 10);
  assert.equal(selectDisambiguatedPhrase([{ start: 10, extraContextScore: 0 }, { start: 80, extraContextScore: 0 }], 16, true), null);
  assert.equal(selectDisambiguatedPhrase([{ start: 10, extraContextScore: 6 }, { start: 80, extraContextScore: 6 }], 16, true), null);
  assert.equal(selectDisambiguatedPhrase([{ start: 10, extraContextScore: 2 }, { start: 80, extraContextScore: 17 }], 16, true), 80);

  const page = "theearlysummarysaystheruleissimplelaterwerepeatthattheruleissimple";
  const needle = "theruleissimple";
  const first = page.indexOf(needle);
  const second = page.indexOf(needle, first + 1);
  const s1 = scorePhraseCandidate(page, first, needle, "laterwerepeatthat", needle);
  const s2 = scorePhraseCandidate(page, second, needle, "laterwerepeatthat", needle);
  assert.equal(selectDisambiguatedPhrase([{ start: first, extraContextScore: s1 }, { start: second, extraContextScore: s2 }], needle.length, true), second);
});
