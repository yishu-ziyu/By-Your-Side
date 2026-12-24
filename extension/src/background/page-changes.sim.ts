import assert from "node:assert/strict";
import test from "node:test";
import { flushDeferredPageChanges, forgetPageLater, hasPageBaseline, rememberPage } from "./page-changes.js";

test("what was read from the new page outlives the clean-up owed for the page before it", () => {
  const read = () => rememberPage(7, [], { byRef: new Map(), items: new Set() });
  read();
  forgetPageLater(7);
  flushDeferredPageChanges(7);
  assert.equal(hasPageBaseline(7), false, "the old page is forgotten");

  read();
  forgetPageLater(7);
  read();
  flushDeferredPageChanges(7);
  assert.equal(hasPageBaseline(7), true, "the page read after moving stays known");
});
