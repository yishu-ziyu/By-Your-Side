import assert from "node:assert/strict";
import { test } from "node:test";
import { HOST_PAGE_PROBES, isHostPageProbe } from "./effect-policy.js";

test("isHostPageProbe preserves legacy exact-code compatibility", () => {
  assert.equal(isHostPageProbe("js", { code: HOST_PAGE_PROBES.documentState }), true);
  assert.equal(isHostPageProbe("js", { code: HOST_PAGE_PROBES.pageInfo }), true);
  assert.equal(isHostPageProbe("js", { code: "location.href" }), false);
  assert.equal(isHostPageProbe("click", { code: HOST_PAGE_PROBES.documentState }), false);
});
