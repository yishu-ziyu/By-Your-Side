import assert from "node:assert/strict";
import { test } from "node:test";
import { clearModelImageCache, compactModelImages } from "./model-image-payload.js";

test("model-image-payload: WebP 缓存上限 6 MiB 驱逐旧项且 clearModelImageCache 立即清空", async (t) => {
  const prevFetch = globalThis.fetch;
  const prevCreateImageBitmap = (globalThis as Record<string, unknown>).createImageBitmap;
  const prevOffscreenCanvas = (globalThis as Record<string, unknown>).OffscreenCanvas;

  let encodeCount = 0;
  const compressedBytes = new Uint8Array(1_600_000);
  compressedBytes.fill(0x57);

  t.after(() => {
    clearModelImageCache();
    globalThis.fetch = prevFetch;
    if (prevCreateImageBitmap === undefined) delete (globalThis as Record<string, unknown>).createImageBitmap;
    else (globalThis as Record<string, unknown>).createImageBitmap = prevCreateImageBitmap;
    if (prevOffscreenCanvas === undefined) delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    else (globalThis as Record<string, unknown>).OffscreenCanvas = prevOffscreenCanvas;
  });

  globalThis.fetch = (async () => ({
    blob: async () => new Blob([new Uint8Array(2_500_000)], { type: "image/png" }),
  })) as unknown as typeof fetch;
  (globalThis as Record<string, unknown>).createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
  (globalThis as Record<string, unknown>).OffscreenCanvas = class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { drawImage() {} }; }
    async convertToBlob() {
      encodeCount += 1;
      return new Blob([compressedBytes], { type: "image/webp" });
    }
  };

  clearModelImageCache();
  const makePng = (tag: string) => `data:image/png;base64,${tag}${"A".repeat(140 * 1024)}`;
  const payloadOf = (url: string) => ({
    input: [{ content: [{ type: "input_image", image_url: url }] }],
  });

  const img1 = makePng("IMG1");
  const img2 = makePng("IMG2");
  const img3 = makePng("IMG3");

  const first = await compactModelImages(payloadOf(img1)) as { input: Array<{ content: Array<{ image_url: string }> }> };
  assert.ok(first.input[0]!.content[0]!.image_url.startsWith("data:image/webp;base64,"));
  assert.equal(encodeCount, 1);

  await compactModelImages(payloadOf(img1));
  assert.equal(encodeCount, 1, "cache hit should skip re-encoding within 6 MiB budget");

  // WHY: each encoded WebP data URL is ~2.13M chars, so 3 images (~6.4M chars) exceed 6 MiB and must evict img1.
  await compactModelImages(payloadOf(img2));
  await compactModelImages(payloadOf(img3));
  assert.equal(encodeCount, 3);

  await compactModelImages(payloadOf(img2));
  assert.equal(encodeCount, 3, "img2 and img3 should remain within 6 MiB cap");

  await compactModelImages(payloadOf(img1));
  assert.equal(encodeCount, 4, "img1 must have been evicted once retained chars exceeded 6 MiB");

  clearModelImageCache();
  await compactModelImages(payloadOf(img1));
  assert.equal(encodeCount, 5, "clearModelImageCache must evict all cached entries");
});
