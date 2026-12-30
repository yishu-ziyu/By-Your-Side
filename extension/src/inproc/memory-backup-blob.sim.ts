import assert from "node:assert/strict";
import test from "node:test";
import { BACKUP_MIME, MAX_BACKUP_BYTES, isOwnBackupDownload } from "../shared/memory-backup.js";
import { startBackupDownload } from "../background/memory-backup.js";
import { createMemoryBackupBlob } from "./memory-backup-blob.js";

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
