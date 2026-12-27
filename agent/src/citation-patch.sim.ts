import assert from "node:assert/strict";
import { scriptedHost } from "../../scripts/acceptance/fixtures/agent-session.js";
import test from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { citationEvidence } from "./answer-sources.js";
import { patchCitations } from "./citation-patch.js";
import { checkGoal } from "./goal-check.js";

const model = { provider: "openai-codex", id: "gpt-6-luna", api: "openai-responses", reasoning: true, contextWindow: 200_000, maxTokens: 32_000 } as unknown as Model<Api>;
const SOURCE = { id: "s0123abcd", from: "https://example.com/", text: "Founders recruit their earliest users by hand. Small numbers compound week after week. Join our newsletter for updates. A large product launch cannot replace that work." };
const sources = new Map([[SOURCE.id, SOURCE]]);
const cite = (node: string, anchor: string) => `<cite node="${node}" source="${SOURCE.id}" anchor="${anchor}"></cite>`;
const answer = (last: string) => `核心是亲手招募。
<card title="论证结构">
<diagram>
flowchart TB
  A["亲手招募"] --> B["每周复利"]
  A --> C["大发布不能代替"]
</diagram>
${cite("A", "Founders recruit their earliest users")}
${cite("B", "Small numbers compound week")}
${cite("C", last)}
</card>`;
const BAD = "Join our newsletter for updates";
const GOOD = "A large product launch cannot replace";

const checks = (bad: number[]) => [0, 1, 2].map(index => ({ index, supported: !bad.includes(index), reason: "看过原文" }));
const input = (last: string) => ({ goal: ["论证结构是什么"], goalPage: null, page: null, lastReply: "核心是亲手招募。", sourceCitations: citationEvidence(answer(last), sources) });
const verdictFor = (reply: Record<string, unknown>) => checkGoal(scriptedHost([reply]), model, input(BAD), AbortSignal.timeout(5_000));
const only = { items: [{ text: "论证结构", done: false }], status: "continue", repair: "correct_result", verificationSubject: "answer", correction: "出处不对", remaining: "修正出处", needsWrite: false };

test("只有个别出处不对时，标出要换的那几条", async () => {
  const verdict = await verdictFor({ ...only, citationChecks: checks([2]) });
  assert.equal(verdict.status, "continue");
  assert.deepEqual(verdict.citationFix?.map(item => item.index), [2]);
});

test("多数出处不对，或还要动手才能完成，仍然整篇重答", async () => {
  for (const reply of [{ ...only, citationChecks: checks([1, 2]) }, { ...only, needsWrite: true, citationChecks: checks([2]) }, { ...only, repair: "complete_task", citationChecks: checks([2]) }]) {
    const verdict = await verdictFor(reply);
    assert.equal(verdict.status, "continue");
    assert.equal(verdict.citationFix, undefined);
  }
});

test("换引用只动那一条，其余文字一字不差", async () => {
  const patched = await patchCitations(scriptedHost([{ citations: [{ index: 2, anchor: GOOD }] }]), model, answer(BAD), sources, [{ index: 2, reason: "指到了订阅广告" }], AbortSignal.timeout(5_000));
  assert.equal(patched, answer(GOOD));
});

test("换不成就不改：原文没有这句、说找不到、漏了一条、原样不动、带引号", async () => {
  for (const citations of [[{ index: 2, anchor: "This sentence is not in the page" }], [{ index: 2, anchor: null }], [], [{ index: 2, anchor: BAD }], [{ index: 2, anchor: 'large" onclick="x product launch' }], [{ index: 1, anchor: GOOD }]]) {
    const patched = await patchCitations(scriptedHost([{ citations }, { citations }]), model, answer(BAD), sources, [{ index: 2, reason: "指到了订阅广告" }], AbortSignal.timeout(5_000));
    assert.equal(patched, null, JSON.stringify(citations));
  }
});

test("自查知道用户当地今天是哪天", async () => {
  const seen: string[] = [];
  await checkGoal(scriptedHost([{ items: [{ text: "历史上的今天", done: true }], status: "done", remaining: "" }], seen), model, { goal: ["历史上的今天"], today: "2026-12-22", goalPage: null, page: null, lastReply: "12月22日：……" }, AbortSignal.timeout(5_000));
  assert.ok(seen[0]!.includes('\\"today\\":\\"2026-12-22\\"'));
});

test("核对任务通过时，只有引用可以修，不把正文交给整篇重写", async () => {
  for (const bad of [[2], [0, 1, 2]]) {
    const verdict = await verdictFor({ status: "done", remaining: "", citationChecks: checks(bad) });
    assert.equal(verdict.status, "open");
    assert.equal(verdict.cause, "citation_unverified");
    assert.equal(verdict.correction, undefined);
    assert.deepEqual(verdict.citationFix?.map(item => item.index), bad.length === 1 ? bad : undefined);
  }
});

test("出处问题不能抢走用户仍需确认的事", async () => {
  const verdict = await verdictFor({ status: "needs_user", remaining: "选择日期", citationChecks: checks([1]) });
  assert.equal(verdict.status, "needs_user");
  assert.equal(verdict.remaining, "选择日期");
});
