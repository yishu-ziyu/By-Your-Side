import assert from "node:assert/strict";
import test from "node:test";
import { diffEffect, pendingRequests, settleEffectReport, type EffectBaseline, type EffectReport } from "./effect.js";

const still: EffectReport = { changed: false, evidence: [], weak: [], volatile: false, alerts: [] };

function clock() {
  let at = 0;

  return { now: () => at, sleep: async (ms: number) => { at += ms; } };
}

test("a click that opened another document stops waiting for the old one", async () => {
  const time = clock();
  let polls = 0;
  const report = await settleEffectReport(async () => { polls += 1; return polls === 1 ? still : null; }, { ...time, replaced: () => polls > 1 });
  assert.equal(report, still);
  assert.equal(time.now(), 100);
});

test("a click with no visible effect still gets its full time to react", async () => {
  const time = clock();
  await settleEffectReport(async () => still, time);
  assert.equal(time.now(), 600);
});

test("an answered request still counts as pending for whoever needs its body", () => {
  const sent = { method: "GET", url: "https://api.a.example/feed", resourceType: "fetch", startedAt: 5 };
  const count = (request: object, untilBody?: boolean) => pendingRequests([{ ...sent, ...request }], 0, "https://a.example/", untilBody);
  assert.deepEqual([count({}), count({ status: 200 }), count({ status: 200 }, true), count({ status: 200, endedTs: 9 }, true)], [1, 0, 1, 0]);
});

test("jumping to a place in the same page is an effect; an address no element answers to is not", () => {
  const base: EffectBaseline = { els: 9, bodyKids: 2, active: null, bodyTextLen: 40, target: { gone: false, tag: "a" }, targetActive: false, scopeKids: 9, scopeTextLen: 40, alerts: [], jump: "", elsewhere: false, volatile: false };
  assert.deepEqual(diffEffect(base, { ...base, elsewhere: true }).evidence, ["text elsewhere on the page changed"]);
  assert.deepEqual(diffEffect(base, { ...base, jump: "#chapter-2" }).evidence, ["the page jumped to #chapter-2"]);
  assert.equal(diffEffect(base, base).changed, false);
});
