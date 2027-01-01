import assert from "node:assert/strict";
import test from "node:test";
import { BACKUP_MIME, MAX_BACKUP_BYTES, isOwnBackupDownload } from "../shared/memory-backup.js";
import { MEMORY_BACKUP_DOWNLOAD_TARGET } from "./shared.js";
import { startBackupDownload } from "../background/memory-backup.js";
import { createMemoryBackupBlob, installMemoryBackupBlobs } from "./memory-backup-blob.js";

test("备份原文只写入 Blob，大小限制按 UTF-8 字节计算", async () => {
  const text = JSON.stringify({ format: "by-your-side-memory-backup", private: "只写进文件" });
  const blob = createMemoryBackupBlob(text);
  assert.equal(blob.type, BACKUP_MIME);
  assert.equal(await blob.text(), text);
  const full = "界".repeat(Math.floor(MAX_BACKUP_BYTES / 3)) + "x".repeat(MAX_BACKUP_BYTES % 3);
  assert.equal(createMemoryBackupBlob(full).size, MAX_BACKUP_BYTES);
  assert.throws(() => createMemoryBackupBlob(full + "x"), /超过 8 MB/);
});

test("只接受本扩展的临时地址，下载归属同时核对编号和地址", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const prefix = "chrome-extension://fixture/";
  const url = "blob:" + prefix + crypto.randomUUID();
  let saved = {}, calls = 0;
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    runtime: { id: "fixture", getURL: () => prefix },
    downloads: { download: async () => { calls++; return 17; } },
    storage: { local: { set: async (value: object) => { saved = value; }, get: async () => saved } },
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  for (const invalid of ["data:text/plain,fixture", "blob:https://example.org/" + crypto.randomUUID(), url + "?extra=1", url.replace("fixture", "other")]) {
    await assert.rejects(startBackupDownload({ url: invalid }), /临时备份地址无效/);
  }
  assert.equal(calls, 0);
  await startBackupDownload({ url });
  assert.equal(calls, 1);
  assert(!JSON.stringify(saved).includes(url));
  assert(await isOwnBackupDownload({ id: 17, url }));
  assert(await isOwnBackupDownload({ id: 17, finalUrl: url, byExtensionId: "fixture" }));
  assert(!await isOwnBackupDownload({ id: 17, url, byExtensionId: "other" }));
  assert(!await isOwnBackupDownload({ id: 18, url }));
  assert(!await isOwnBackupDownload({ id: 17, url: "blob:" + prefix + crypto.randomUUID() }));
});

test("记忆备份持有临时 Blob 期间保持 inproc 忙碌，revoke 与超时后释放", async t => {
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const prevSw = Object.getOwnPropertyDescriptor(globalThis, "ServiceWorker");
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;

  const listeners: Array<(event: MessageEvent) => void> = [];
  const revokedUrls: string[] = [];
  let seq = 0;

  class FakeServiceWorker {
    constructor(readonly scriptURL: string) {}
  }

  Object.defineProperty(globalThis, "ServiceWorker", { configurable: true, value: FakeServiceWorker });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "chrome-extension://fixture" } });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { serviceWorker: { addEventListener: (_type: string, fn: (event: MessageEvent) => void) => { listeners.push(fn); } } },
  });
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: { runtime: { getURL: (p: string) => `chrome-extension://fixture/${p}` } },
  });
  URL.createObjectURL = () => `blob:chrome-extension://fixture/backup-${++seq}`;
  URL.revokeObjectURL = (url: string) => { revokedUrls.push(url); };

  t.after(() => {
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
    for (const [key, desc] of [["chrome", prevChrome], ["navigator", prevNavigator], ["location", prevLocation], ["ServiceWorker", prevSw]] as const) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const busy = installMemoryBackupBlobs();
  assert.equal(busy(), false);

  const makePort = () => {
    const received: unknown[] = [];
    let closed = false;
    const port = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      postMessage(data: unknown) { received.push(data); },
      close() { closed = true; },
      isClosed: () => closed,
      received,
    };
    return port;
  };

  const sw = new FakeServiceWorker("chrome-extension://fixture/background.js");
  const text = JSON.stringify({ format: "by-your-side-memory-backup", documents: { a: "1" } });

  const port1 = makePort();
  listeners[0]!({
    origin: "chrome-extension://fixture",
    source: sw,
    data: { target: MEMORY_BACKUP_DOWNLOAD_TARGET, text },
    ports: [port1],
  } as unknown as MessageEvent);
  assert.equal(busy(), true, "held backup blob must keep inproc busy during slow >15s downloads");
  assert.equal(port1.received[0], "blob:chrome-extension://fixture/backup-1");

  port1.onmessage?.({ data: "revoke" } as MessageEvent);
  port1.onmessage?.({ data: "revoke" } as MessageEvent);
  assert.equal(busy(), false, "revoking backup blob must release busy state once");
  assert.deepEqual(revokedUrls, ["blob:chrome-extension://fixture/backup-1"]);

  const port2 = makePort();
  listeners[0]!({
    origin: "chrome-extension://fixture",
    source: sw,
    data: { target: MEMORY_BACKUP_DOWNLOAD_TARGET, text },
    ports: [port2],
  } as unknown as MessageEvent);
  assert.equal(busy(), true);
  t.mock.timers.tick(60_000);
  assert.equal(busy(), false, "60s safety expiry must release busy state if SW never sends revoke");
  assert.equal(port2.isClosed(), true);
  assert.deepEqual(revokedUrls, ["blob:chrome-extension://fixture/backup-1", "blob:chrome-extension://fixture/backup-2"]);
});
