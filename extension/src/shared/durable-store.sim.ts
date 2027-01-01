import assert from "node:assert/strict";
import { test } from "node:test";
import { makeImageThumbnail, readPngDimensions } from "./image-thumb.js";
import {
  deleteArtifact,
  deleteArtifacts,
  deleteToolImageBlob,
  deleteUserAttachmentBlob,
  listArtifactMeta,
  readArtifact,
  readArtifactBlob,
  readArtifactMeta,
  readToolImageBlob,
  readUserAttachmentBlob,
  writeArtifact,
  writeToolImageBlob,
  writeUserAttachmentBlob,
} from "./durable-store.js";

function installFakeIdb(seed?: Iterable<[string, unknown]>) {
  const data = new Map<string, unknown>(seed);
  const reads: string[] = [];
  const later = (value: unknown) => {
    const request: { result?: unknown; onsuccess?: () => void } = {};
    queueMicrotask(() => { request.result = value; request.onsuccess?.(); });
    return request;
  };
  const inRange = (key: string, range?: { lower: string; upper: string }) => !range || (key >= range.lower && key <= range.upper);
  const objectStore = {
    get: (key: string) => { reads.push(key); return later(data.get(key)); },
    getAllKeys: (range?: { lower: string; upper: string }) => later([...data.keys()].filter(key => inRange(key, range))),
    getAll: (range?: { lower: string; upper: string }) => later([...data].filter(([key]) => inRange(key, range)).map(([, value]) => value)),
    put: (value: unknown, key: string) => { data.set(key, value); return later(key); },
    delete: (key: string) => { data.delete(key); return later(undefined); },
    clear: () => { data.clear(); return later(undefined); },
  };
  const db = {
    onclose: null as null | (() => void),
    transaction() {
      const tx: { oncomplete?: () => void; abort(): void; objectStore(): unknown } = { abort() {}, objectStore: () => objectStore };
      setImmediate(() => tx.oncomplete?.());
      return tx;
    },
  };
  Object.assign(globalThis, {
    indexedDB: { open: () => later(db) },
    IDBKeyRange: { bound: (lower: string, upper: string) => ({ lower, upper }) },
  });
  return { data, reads };
}

test("durable-store：图片产物以 Blob 落盘 + 独立元数据索引 + 旧版字符串记录向前兼容", async () => {
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const { data, reads } = installFakeIdb([
    ['artifact:["c1","legacy.png"]', { filename: "legacy.png", content: pngBase64, encoding: "base64" }],
  ]);

  const meta = await writeArtifact("c1", { filename: "shot.png", content: pngBase64, encoding: "base64", shown: true, thumbnail: "data:image/webp;base64,AA==" });
  assert.equal(meta.encoding, "base64");
  assert.equal(meta.thumbnail, "data:image/webp;base64,AA==");
  assert.ok(meta.bytes > 0);

  const stored = data.get('artifact:["c1","shot.png"]') as { blob?: unknown; content?: unknown };
  assert.ok(stored.blob instanceof Blob, "新图片产物必须存成 IDB Blob");
  assert.equal(stored.content, undefined, "新图片产物不再在 IDB 存整段 Base64 字符串");

  reads.length = 0;
  const listed = await listArtifactMeta("c1");
  assert.deepEqual(listed.map(item => item.filename).sort(), ["legacy.png", "shot.png"]);
  assert.ok(!reads.includes('artifact:["c1","shot.png"]'), "已建索引的新图片绝不触发正文 Blob 读取");

  const blobItem = await readArtifactBlob("c1", "shot.png");
  assert.ok(blobItem?.blob instanceof Blob);
  assert.equal(blobItem.mimeType, "image/png");

  const legacyBlob = await readArtifactBlob("c1", "legacy.png");
  assert.ok(legacyBlob?.blob instanceof Blob, "旧版字符串图片记录能按需转为 Blob");
  assert.equal((await readArtifact("c1", "shot.png"))?.content, pngBase64);
  assert.equal((await readArtifactMeta("c1", "shot.png"))?.bytes, meta.bytes);

  await deleteArtifact("c1", "shot.png");
  assert.equal(data.has('artifact:["c1","shot.png"]'), false);
  assert.equal(data.has('artifact-meta:["c1","shot.png"]'), false);
});

test("durable-store：用户附件 Blob 与 Slice 3C 外置工具图 Blob 独立存取且随删会话彻底清理", async () => {
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const { data } = installFakeIdb();

  await writeArtifact("conv-a", { filename: "a.txt", content: "hello", shown: true });
  await writeUserAttachmentBlob("conv-a", { id: "att-1", mimeType: "image/png", dataBase64: pngBase64, thumbnail: "data:image/webp;base64,AA==" });
  await writeToolImageBlob("conv-a", "sha-1", { data: pngBase64, mimeType: "image/png" });
  await writeToolImageBlob("conv-b", "sha-2", { data: pngBase64, mimeType: "image/png" });

  assert.equal((await listArtifactMeta("conv-a")).map(m => m.filename).join(","), "a.txt", "外置工具图与用户附件绝不混入 artifact 列表");
  const att = await readUserAttachmentBlob("conv-a", "att-1");
  assert.ok(att?.blob instanceof Blob);
  assert.equal(att.thumbnail, "data:image/webp;base64,AA==");
  assert.deepEqual(await readToolImageBlob("conv-a", "sha-1"), { data: pngBase64, mimeType: "image/png" });

  await deleteUserAttachmentBlob("conv-a", "att-1");
  assert.equal(await readUserAttachmentBlob("conv-a", "att-1"), undefined);

  await writeUserAttachmentBlob("conv-a", { id: "att-2", mimeType: "image/png", dataBase64: pngBase64 });
  await deleteArtifacts("conv-a");
  assert.equal(await readToolImageBlob("conv-a", "sha-1"), null);
  assert.equal(await readUserAttachmentBlob("conv-a", "att-2"), undefined);
  assert.equal(data.has('artifact:["conv-a","a.txt"]'), false);
  assert.equal(data.has('artifact-meta:["conv-a","a.txt"]'), false);
  assert.deepEqual(await readToolImageBlob("conv-b", "sha-2"), { data: pngBase64, mimeType: "image/png" }, "删 conv-a 不影响 conv-b");

  await deleteToolImageBlob("conv-b", "sha-2");
  assert.equal(await readToolImageBlob("conv-b", "sha-2"), null);
});

test("durable-store：跨会话定向插话/路由目标会话独立持有用户附件 Blob，删源会话不丢失目标附图", async () => {
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  installFakeIdb();

  await writeUserAttachmentBlob("conv-origin", { id: "att-route", mimeType: "image/png", dataBase64: pngBase64 });
  await writeUserAttachmentBlob("conv-target", { id: "att-route", mimeType: "image/png", dataBase64: pngBase64 });
  await deleteArtifacts("conv-origin");

  assert.equal(await readUserAttachmentBlob("conv-origin", "att-route"), undefined);
  assert.ok((await readUserAttachmentBlob("conv-target", "att-route"))?.blob instanceof Blob);
});

test("image-thumb：从 PNG 头零解码读取尺寸并传 resizeWidth/resizeHeight 给 createImageBitmap，不支持选项时回退", async t => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 1100, false);
  view.setUint32(20, 800, false);
  const pngBlob = new Blob([bytes], { type: "image/png" });

  assert.deepEqual(await readPngDimensions(pngBlob), { width: 1100, height: 800 });

  const calls: Array<ImageBitmapOptions | undefined> = [];
  let closed = 0;
  const prevCreate = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const prevCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async (_src: Blob, opts?: ImageBitmapOptions) => {
      calls.push(opts);
      if (calls.length === 2 && opts) throw new Error("options unsupported");
      return { width: opts?.resizeWidth ?? 1100, height: opts?.resizeHeight ?? 800, close: () => { closed += 1; } };
    },
  });
  Object.defineProperty(globalThis, "OffscreenCanvas", {
    configurable: true,
    value: class FakeOffscreenCanvas {
      constructor(public width: number, public height: number) {}
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }); }
    },
  });
  t.after(() => {
    if (prevCreate) Object.defineProperty(globalThis, "createImageBitmap", prevCreate); else Reflect.deleteProperty(globalThis, "createImageBitmap");
    if (prevCanvas) Object.defineProperty(globalThis, "OffscreenCanvas", prevCanvas); else Reflect.deleteProperty(globalThis, "OffscreenCanvas");
  });

  const thumb1 = await makeImageThumbnail(pngBlob, 144);
  assert.ok(thumb1?.startsWith("data:image/webp;base64,"));
  assert.deepEqual(calls[0], { resizeWidth: 144, resizeHeight: 105, resizeQuality: "medium" });

  const thumb2 = await makeImageThumbnail(pngBlob, 144);
  assert.ok(thumb2?.startsWith("data:image/webp;base64,"));
  assert.equal(calls.length, 3, "选项抛错时自动回退无参 createImageBitmap");
  assert.equal(calls[2], undefined);
  assert.equal(closed, 2, "每次都调用 bitmap.close() 释放位图");
});
