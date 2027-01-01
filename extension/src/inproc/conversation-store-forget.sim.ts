import assert from "node:assert/strict";
import { test } from "node:test";
import { openConversationStore } from "./conversation-store.js";
import type { ConversationSummary } from "../../../shared/protocol.js";
import type { ReadingTranscript } from "../../../shared/reading.js";
import type { QueuedTask } from "@sideagent/agent/browser-core";

// WHY: 这个文件的测试要独占进程。会话库的连接是模块级缓存的，和别的测试共用进程会写进别人的假库。
test("forget 把一个会话在磁盘上的六份数据全删掉，别的会话的不动", async () => {
  const data = new Map<string, unknown>([
    ["pi:/sessions/----/2026-01-01_conv-a.jsonl", { text: "a", directory: false, modifiedAt: 1 }],
    ["pi:line:pi:/sessions/----/2026-01-01_conv-a.jsonl:000000000001", "{}"],
    ["pi:idx:conv-a", "pi:/sessions/----/2026-01-01_conv-a.jsonl"],
    ["pi:/sessions/----/2026-01-01_other_conv-a.jsonl", { text: "other", directory: false, modifiedAt: 2 }],
    ["pi:/sessions/----/2026-01-02_conv-b.jsonl", { text: "b", directory: false, modifiedAt: 2 }],
    ['artifact:["conv-a","x.png"]', { filename: "x.png", content: "" }],
    ['artifact-meta:["conv-a","x.png"]', { filename: "x.png", bytes: 0, chars: 0 }],
    ['attachment-blob:["conv-a","att-1"]', { id: "att-1", mimeType: "image/png", blob: new Blob(["a"]), bytes: 1 }],
    ['tool-image:["conv-a","img-1"]', { mimeType: "image/png", blob: new Blob(["a"]) }],
    ['artifact:["conv-b","y.png"]', { filename: "y.png", content: "" }],
    ['artifact-meta:["conv-b","y.png"]', { filename: "y.png", bytes: 0, chars: 0 }],
    ['attachment-blob:["conv-b","att-2"]', { id: "att-2", mimeType: "image/png", blob: new Blob(["b"]), bytes: 1 }],
    ['tool-image:["conv-b","img-2"]', { mimeType: "image/png", blob: new Blob(["b"]) }],
  ]);
  const later = (value: unknown) => { const request: { result?: unknown; onsuccess?: () => void } = {}; queueMicrotask(() => { request.result = value; request.onsuccess?.(); }); return request; };
  const inRange = (key: string, range?: { lower: string; upper: string }) => !range || (key >= range.lower && key <= range.upper);
  const objectStore = {
    get: (key: string) => later(data.get(key)),
    getAllKeys: (range?: { lower: string; upper: string }) => later([...data.keys()].filter(key => inRange(key, range))),
    getAll: (range?: { lower: string; upper: string }) => later([...data].filter(([key]) => inRange(key, range)).map(([, value]) => value)),
    put: (value: unknown, key: string) => { data.set(key, value); return later(key); },
    delete: (key: string) => { data.delete(key); return later(undefined); },
  };
  const db = {
    transaction() {
      const tx: { oncomplete?: () => void; abort(): void; objectStore(): unknown } = { abort() {}, objectStore: () => objectStore };
      setImmediate(() => tx.oncomplete?.());
      return tx;
    },
  };
  Object.assign(globalThis, { indexedDB: { open: () => later(db) }, IDBKeyRange: { bound: (lower: string, upper: string) => ({ lower, upper }) } });
  const summary = (id: string): ConversationSummary => ({ id, title: id, createdAt: 1, updatedAt: 1, state: "idle", mode: "act" });
  const transcript: ReadingTranscript = { threadId: "t", source: { title: "页", url: "https://example.com", text: "摘录", surrounding: "", truncated: false, tabId: 1 }, turns: [{ question: "问", answer: "答", state: "done" }] };
  const job = (id: string) => ({ id, state: "queued", request: { conversationId: id, requestId: `r-${id}` } }) as unknown as QueuedTask;
  const store = await openConversationStore(() => {});

  store.save([{ ...summary("default"), isUntitled: true }, summary("conv-a"), summary("conv-b")]);
  assert.deepEqual(store.load()?.map(s => s.id), ["conv-a", "conv-b"], "默认空首页不进目录");
  await store.saveReading("conv-a", transcript);
  await store.saveReading("conv-b", transcript);
  store.taskQueue!.save([job("conv-a"), job("conv-b")]);
  await store.taskQueue!.flush!();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(data.has("index") && data.has("readings") && data.has("queue"), "先把三份数据写进去");

  await store.forget!("conv-a");

  assert.deepEqual((data.get("index") as { id: string }[]).map(s => s.id), ["conv-b"], "目录里只剩 conv-b");
  assert.deepEqual(Object.keys(data.get("readings") as object), ["conv-b"], "划词记录只剩 conv-b 的");
  assert.deepEqual((data.get("queue") as { id: string }[]).map(j => j.id), ["conv-b"], "排队任务只剩 conv-b 的");
  assert.ok(data.has("pi:/sessions/----/2026-01-01_other_conv-a.jsonl"), "编号后缀相同的其他会话必须保留");
  assert.ok(![...data.keys()].some(key => key.includes("conv-a") && !key.includes("other_conv-a")), "聊天记录和生成文件里不能再有 conv-a");
  assert.ok(data.has('artifact:["conv-b","y.png"]'), "conv-b 的生成文件还在");
  assert.ok(data.has('artifact-meta:["conv-b","y.png"]'), "conv-b 的元数据索引还在");
  assert.ok(data.has('attachment-blob:["conv-b","att-2"]'), "conv-b 的用户附件 Blob 还在");
  assert.ok(data.has('tool-image:["conv-b","img-2"]'), "conv-b 的外置工具图 Blob 还在");
});
