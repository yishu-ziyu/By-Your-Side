import assert from "node:assert/strict";
import { test } from "node:test";
import { openConversationStore, validSummaries } from "./conversation-store.js";

test("conversation-store validSummaries 保留 isUntitled 与 unread 布尔字段并重置运行态", () => {
  const restored = validSummaries([
    {
      id: "conv-unread",
      title: "新会话",
      createdAt: 1000,
      updatedAt: 2000,
      state: "running",
      mode: "act",
      isUntitled: false,
      unread: true,
    },
    {
      id: "conv-legacy",
      title: "旧存档",
      createdAt: 1000,
      updatedAt: 1500,
      state: "idle",
      mode: "act",
    },
  ]);

  assert.equal(restored.length, 2);
  assert.equal(restored[0]?.state, "idle");
  assert.equal(restored[0]?.isUntitled, false);
  assert.equal(restored[0]?.unread, true);
  assert.equal(restored[1]?.isUntitled, undefined);
  assert.equal(restored[1]?.unread, undefined);
});

test("一次没存上，不耽误后面的保存；读不出来时不拿空列表覆盖", async () => {
  const data = new Map<string, unknown>();
  let broken = false;
  const later = (value: unknown) => { const request: { result?: unknown; onsuccess?: () => void } = {}; queueMicrotask(() => { request.result = value; request.onsuccess?.(); }); return request; };
  const db = {
    transaction() {
      if (broken) throw new Error("磁盘满了");
      const tx: { oncomplete?: () => void; abort(): void; objectStore(): unknown } = { abort() {}, objectStore: () => ({ get: (key: string) => later(data.get(key)), put: (value: unknown, key: string) => later(data.set(key, value)) }) };
      setImmediate(() => tx.oncomplete?.());

      return tx;
    },
  };
  Object.assign(globalThis, { indexedDB: { open: () => later(db) } });
  const logged: string[] = [], job = (id: string) => [{ id, state: "queued" }] as unknown as Parameters<NonNullable<typeof store.taskQueue>["save"]>[0];
  const store = await openConversationStore(message => logged.push(message));

  broken = true;
  store.taskQueue!.save(job("a"));
  await assert.rejects(store.taskQueue!.flush!(), /磁盘满了/);
  broken = false;
  store.taskQueue!.save(job("b"));
  await store.taskQueue!.flush!();
  assert.deepEqual(data.get("queue"), [{ id: "b", state: "queued" }]);

  data.set("index", "原来的列表");
  broken = true;
  const unread = await openConversationStore(message => logged.push(message));
  broken = false;
  unread.save([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(data.get("index"), "原来的列表");
  assert.match(logged.join(), /读取失败：磁盘满了/);
});

test("会话目录按需读取划词正文，旧页面和新页面的增删互不覆盖", async () => {
  const { installFakeIndexedDb } = await import("../../../scripts/acceptance/fixtures/fake-indexed-db.js");
  const { dbs } = installFakeIndexedDb();
  const open = () => openConversationStore(message => assert.fail(message));
  await open();
  const kv = dbs.get("sideagent-conversations")!.get("kv")!;
  const transcript = { threadId: "t", source: { title: "页", url: "https://example.com", text: "选区", surrounding: "", truncated: false, tabId: 1 }, turns: [] };
  kv.set("readings", { default: transcript, old: transcript });
  let reads = 0;
  const get = kv.get.bind(kv);
  kv.get = key => {
    if (key === "readings") reads++;
    return get(key);
  };
  const a = await open(), b = await open();
  assert.equal(reads, 0, "只看会话列表无需加载所有划词记录");
  assert.deepEqual(await a.readingFor!("default"), transcript);
  await a.saveReading("new", { ...transcript, threadId: "new" });
  await b.forgetReading!("old");
  assert.equal((await b.readingFor!("new"))?.threadId, "new");
  assert.equal(await a.readingFor!("old"), undefined);
  assert.deepEqual(await a.readingFor!("default"), transcript);
  const fresh = await open();
  assert.equal((await fresh.readingFor!("new"))?.threadId, "new");
  assert.equal(await fresh.readingFor!("old"), undefined);
});
