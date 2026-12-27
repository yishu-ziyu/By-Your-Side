import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_NOTES_STORAGE_KEY, type PageNotesStore } from "../shared/page-notes-store.js";
import { savePageNote } from "./page-notes.js";

test("跨标签并发保存和删除批注不覆盖其他页面，读取失败不清库", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let stored: PageNotesStore = {};
  let fail = false;
  const local = {
    async get() { if (fail) throw new Error("read failed"); return { [PAGE_NOTES_STORAGE_KEY]: structuredClone(stored) }; },
    async set(values: Record<string, PageNotesStore>) { stored = values[PAGE_NOTES_STORAGE_KEY]!; },
  };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { storage: { local } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  const a = "https://example.org/", b = "https://example.com/";
  const add = (url: string, threadId: string) => savePageNote(url, { note: { threadId, answer: "答", quote: "原文", question: "问题", prefix: "", suffix: "", updatedAt: 1 } });
  await Promise.all([add(a, "one"), add(b, "two"), add(a, "three"), savePageNote(a, {remove:"one"})]);
  assert.deepEqual(stored[a]?.map(x => x.threadId), ["three"]);
  assert.equal(stored[b]?.[0]?.threadId, "two");
  fail = true;
  await assert.rejects(add(a, "four"), /read failed/);
  fail = false;
  await add(a, "five");
  assert.deepEqual(stored[a]?.map(x => x.threadId), ["three", "five"]);
});
