import assert from "node:assert/strict";
import test from "node:test";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { answerMarkdown, answerSpeech } from "../../shared/answer-cards.js";
import { capturedCite } from "../../shared/answer-source.js";
import { repairStreamingTail } from "../../shared/streaming-tail.js";
import { AnswerSources, citationEvidence } from "./answer-sources.js";
import { patchCitations } from "./citation-patch.js";
import type { SideCallHost } from "./side-judgment.js";

const model = { provider: "openai-codex", id: "gpt-6-luna", api: "openai-responses", reasoning: true, contextWindow: 200_000, maxTokens: 32_000 } as unknown as Model<Api>;

const POST_URL = "https://x.com/lilydev/status/1900000000000000001";
const POST_TEXT = "Dec 18 update: spending the winter break on lily. Still a work in progress, hoping some designers jump in. Subscribe for merch drops.";

function host(replies: unknown[]): SideCallHost {
  return {
    models: {
      completeSimple: async () => ({
        role: "assistant",
        api: "openai-responses",
        provider: "openai-codex",
        model: "gpt-6-luna",
        timestamp: Date.now(),
        stopReason: "stop",
        content: [{ type: "text", text: JSON.stringify(replies.shift()) }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } as unknown as AssistantMessage),
    },
  };
}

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
    host([{ citations: [{ index: 0, anchor: "spending the winter break on lily" }] }]),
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
