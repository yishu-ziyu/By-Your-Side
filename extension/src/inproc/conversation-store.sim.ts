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
      setTimeout(() => tx.oncomplete?.(), 1);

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
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(data.get("index"), "原来的列表");
  assert.match(logged.join(), /读取失败：磁盘满了/);
});
