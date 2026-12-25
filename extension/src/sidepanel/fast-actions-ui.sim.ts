import assert from "node:assert/strict";
import { test } from "node:test";
import type { FastActionPayload } from "../../../shared/fast-actions.js";
import { loadLocalFastActions, saveLocalFastAction } from "./fast-actions-ui.js";

test("同一网站存第二个快捷动作：两个都在，名字分得开；一样的动作不重复存", async () => {
  const data: Record<string, unknown> = {};
  Object.assign(globalThis, { chrome: { storage: { local: { get: async (key: string) => ({ [key]: data[key] }), set: async (next: object) => { Object.assign(data, next); } } } } });
  let tail: Promise<unknown> = Promise.resolve();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: (_name: string, run: () => Promise<unknown>) => (tail = tail.then(run)) } } });
  const hide = (selector: string): FastActionPayload => ({ kind: "page_transform", actions: [{ type: "hide_elements", selector }] });
  const save = (selector: string, site = "news.test") => saveLocalFastAction({ site, name: "整理当前页", payload: hide(selector) });
  await save("aside");
  await save(".ad");
  assert.equal((await save("footer")).name, "整理当前页 3");
  await save(".ad");
  await save("aside", "other.test");
  await Promise.all([save("nav", "both.test"), save("header", "both.test")]);
  assert.equal((await loadLocalFastActions()).filter(item => item.site === "both.test").length, 2);
  const list = await loadLocalFastActions();
  assert.deepEqual(list.filter(item => item.site === "news.test").map(item => [item.name, item.payload]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [["整理当前页", hide("aside")], ["整理当前页 2", hide(".ad")], ["整理当前页 3", hide("footer")]]);
  assert.equal(list.filter(item => item.site === "other.test")[0]?.name, "整理当前页");
});
