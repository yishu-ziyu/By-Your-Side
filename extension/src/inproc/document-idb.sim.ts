import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeIndexedDb } from "../../../scripts/acceptance/fixtures/fake-indexed-db.js";
import { loadBundled } from "../../../scripts/checks/bundled.js";

test("IdbDocument caches unchanged reads, bypasses cache inside exclusive(), and invalidates on cross-page messages", async () => {
  installFakeIndexedDb();
  const listeners: Array<(msg: unknown) => void> = [];
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      onMessage: { addListener: (fn: (msg: unknown) => void) => { listeners.push(fn); } },
      sendMessage: async () => {},
    },
  };
  try {
    const { IdbDocument } = await loadBundled<typeof import("./document-idb.js")>(
      "extension/src/inproc/document-idb.ts",
    );
    const { MEMORY_CHANGED, memoryDb } = await loadBundled<typeof import("../shared/memory-backup.js")>(
      "extension/src/shared/memory-backup.ts",
    );
    const { readRequest } = await loadBundled<typeof import("../shared/durable-store.js")>(
      "extension/src/shared/durable-store.ts",
    );

    const doc = new IdbDocument("learned-operations");
    await doc.write('{"format":1,"operations":[]}\n');
    assert.equal(await doc.read(), '{"format":1,"operations":[]}\n');

    await memoryDb(true, async store => {
      await readRequest(store.put('{"format":1,"operations":[{"external":true}]}\n', "learned-operations"));
    });
    assert.equal(await doc.read(), '{"format":1,"operations":[]}\n', "cached read returns without IDB hit before invalidation");

    await doc.exclusive(async () => {
      assert.equal(await doc.read(), '{"format":1,"operations":[{"external":true}]}\n', "exclusive() must bypass cache and read authoritative IDB row");
    });

    await doc.write('{"format":1,"operations":[]}\n');
    await memoryDb(true, async store => {
      await readRequest(store.put('{"format":1,"operations":[{"restored":true}]}\n', "learned-operations"));
    });
    for (const listener of listeners) listener({ type: MEMORY_CHANGED });
    assert.equal(await doc.read(), '{"format":1,"operations":[{"restored":true}]}\n', "MEMORY_CHANGED invalidates cached document");
  } finally {
    (globalThis as { chrome?: unknown }).chrome = prevChrome;
  }
});
