import assert from "node:assert/strict";
import { test } from "node:test";
import { HOST_PAGE_PROBES, isHostPageProbe } from "./effect-policy.js";

test("isHostPageProbe accepts explicit hostProbe metadata without code", () => {
  assert.equal(isHostPageProbe("js", { hostProbe: "documentState" }), true);
  assert.equal(isHostPageProbe("js", { hostProbe: "pageInfo" }), true);
});

test("isHostPageProbe accepts matching hostProbe and code, rejects mismatched or forged code", () => {
  assert.equal(isHostPageProbe("js", { hostProbe: "documentState", code: HOST_PAGE_PROBES.documentState }), true);
  assert.equal(isHostPageProbe("js", { hostProbe: "documentState", code: "document.cookie" }), false);
  assert.equal(isHostPageProbe("js", { hostProbe: "documentState", code: HOST_PAGE_PROBES.pageInfo }), false);
  assert.equal(isHostPageProbe("js", { hostProbe: "unknownProbe" }), false);
  assert.equal(isHostPageProbe("click", { hostProbe: "documentState" }), false);
});

test("isHostPageProbe preserves legacy exact-code compatibility", () => {
  assert.equal(isHostPageProbe("js", { code: HOST_PAGE_PROBES.documentState }), true);
  assert.equal(isHostPageProbe("js", { code: HOST_PAGE_PROBES.pageInfo }), true);
  assert.equal(isHostPageProbe("js", { code: "location.href" }), false);
});
