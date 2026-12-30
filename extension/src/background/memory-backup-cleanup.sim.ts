import assert from "node:assert/strict";
import { test } from "node:test";
import { clearOldBackupRecords } from "./memory-backup.js";

const OLD = "data:application/x-by-your-side-memory-backup+json;base64,";

test("旧版备份留下的下载记录会清掉，别的下载和新备份不动", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let items = [
    { id: 1, state: "interrupted", url: OLD + "e30=", filename: "/Downloads/By Your Side/记忆备份-20261201-080000-1.json" },
    { id: 2, state: "complete", url: OLD + "e30=", filename: "C:\\Downloads\\By Your Side\\记忆备份-20261201-080000-1 (1).json" },
    { id: 3, state: "in_progress", url: OLD + "e30=", byExtensionId: "fixture" },
    { id: 7, state: "complete", url: OLD + "e30=", byExtensionId: "someone-else" },
    { id: 8, state: "in_progress", url: OLD + "e30=", filename: "/Downloads/别的页面.json" },
    { id: 4, state: "complete", url: "data:application/json;base64,e30=" },
    { id: 5, state: "complete", url: "https://files.example/by-your-side-memory-backup+json" },
    { id: 6, state: "complete", url: "blob:chrome-extension://fixture/1" },
  ];
  const cancelled: number[] = [];
  const match = (query: { id?: number; urlRegex?: string; state?: string }) => items.filter(item => (query.id === undefined || item.id === query.id) && (!query.urlRegex || new RegExp(query.urlRegex).test(item.url)) && (!query.state || item.state === query.state));
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { runtime: { id: "fixture" }, downloads: {
    search: async (query: object) => match(query),
    cancel: async (id: number) => { cancelled.push(id); },
    erase: async (query: object) => { const gone = match(query); items = items.filter(item => !gone.includes(item)); return gone.map(item => item.id); },
  } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  await clearOldBackupRecords();
  assert.deepEqual(cancelled, [3]);
  assert.deepEqual(items.map(item => item.id), [7, 8, 4, 5, 6]);
});
