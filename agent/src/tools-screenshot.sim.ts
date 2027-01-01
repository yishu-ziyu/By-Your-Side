import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrowserTools } from "./tools.js";

test("screenshot 工具剥离 details.imageBase64 并保留完整尺寸与坐标元数据", async () => {
  const sampleBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const screenshotData = {
    imageBase64: sampleBase64,
    mediaType: "image/png" as const,
    width: 900,
    height: 800,
    pixelWidth: 900,
    pixelHeight: 800,
    cssWidth: 900,
    cssHeight: 800,
    devicePixelRatio: 2,
    tabId: 7,
    url: "https://example.com/",
    title: "Example",
    capturedAt: 1_700_000_000_000,
    source: "cdp" as const,
    scale: "css" as const,
    coordinates: {
      origin: { x: 0, y: 0 },
      scroll: { x: 0, y: 0 },
      viewport: { width: 900, height: 800 },
      pixelsPerCssPixel: 1,
      space: "document" as const,
    },
  };
  const tools = createBrowserTools({ call: async () => screenshotData } as never);
  const shotTool = tools.find((tool) => tool.name === "screenshot");
  assert.ok(shotTool);

  const result = await shotTool.execute("tc-shot", {}, undefined, undefined, undefined as never);
  assert.equal(result.content.length, 2);
  assert.deepEqual(result.content[1], { type: "image", data: sampleBase64, mimeType: "image/png" });
  const details = result.details as Record<string, unknown>;
  assert.equal("imageBase64" in details, false, "details must strip imageBase64 to avoid double persistence");
  assert.equal(details.pixelWidth, 900);
  assert.equal(details.pixelHeight, 800);
  assert.equal(details.tabId, 7);
  assert.equal(details.source, "cdp");
  assert.deepEqual(details.coordinates, screenshotData.coordinates);
});
