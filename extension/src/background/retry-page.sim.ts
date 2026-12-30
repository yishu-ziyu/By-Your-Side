import { test } from "node:test";
import assert from "node:assert/strict";
import { retryPageNotice } from "./retry-page.js";

const page = { tabId: 3, title: "甲页", url: "https://a.invalid/x#one" };
const at = (url?: string) => async () => ({ url });

test("重试时原网页还在就不提示，只是页内跳转也不提示", async () => {
  assert.equal(await retryPageNotice(page, at("https://a.invalid/x#two")), null);
  assert.equal(await retryPageNotice(undefined, at("https://b.invalid/")), null);
  assert.equal(await retryPageNotice(page, at(undefined)), null);
});

test("原标签去了别的网页或已关闭，说明没有带上原文；有选文时说明只带了选文", async () => {
  for (const tabOf of [at("https://b.invalid/"), async () => { throw new Error("No tab"); }]) {
    assert.match((await retryPageNotice(page, tabOf))!, /甲页.*没有带上它的内容/);
    assert.match((await retryPageNotice({ ...page, selection: { text: "一段" } }, tabOf))!, /只带上了当时选中的文字/);
  }
});
