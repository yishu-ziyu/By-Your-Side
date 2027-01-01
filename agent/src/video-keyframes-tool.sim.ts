import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolContract } from "../../shared/protocol.js";
import { runBrowserProgram } from "./browser-program.js";
import { createVideoKeyframesTool } from "./video-keyframes-tool.js";

test("video_keyframes 工具剥离 details.imageBase64 并返回带时间戳清单的 Contact Sheet 图像", async () => {
  const calls: Array<{ name: string; params: Record<string, unknown> }> = [];
  const payload: ToolContract["video_keyframes"]["data"] = {
    tabId: 5,
    url: "https://video.example/clip",
    title: "Transition Clip",
    videoCount: 1,
    currentTime: 12.5,
    duration: 30,
    paused: false,
    videoWidth: 1280,
    videoHeight: 720,
    range: { startSec: 2, endSec: 10 },
    timestamps: [2, 4, 6, 8, 10],
    grid: { cols: 3, rows: 2, tileWidth: 480, tileHeight: 270 },
    imageBase64: "V0VCUEJBU0U2NA==",
    mediaType: "image/webp",
    width: 1456,
    height: 552,
  };
  const tool = createVideoKeyframesTool(async (name, params) => {
    calls.push({ name, params });
    return payload;
  });

  const result = await tool.execute("tc-vk-1", { startSec: 2, endSec: 10, count: 5 }, undefined, undefined, undefined as never);
  assert.deepEqual(calls, [{ name: "video_keyframes", params: { startSec: 2, endSec: 10, count: 5 } }]);
  assert.equal(result.content.length, 2);
  assert.equal(result.content[0]?.type, "text");
  assert.match((result.content[0] as { text: string }).text, /00:02\.0–00:10\.0/);
  assert.match((result.content[0] as { text: string }).text, /#5 00:10\.0/);
  assert.deepEqual(result.content[1], { type: "image", data: "V0VCUEJBU0U2NA==", mimeType: "image/webp" });
  const details = result.details as Record<string, unknown>;
  assert.equal("imageBase64" in details, false, "details 必须剥离 imageBase64 防止双写落盘");
  assert.equal(details.currentTime, 12.5);
});

test("video_keyframes 工具在跨域污染降级无图时仅返回精确时间轴元信息与说明", async () => {
  const payload: ToolContract["video_keyframes"]["data"] = {
    tabId: 5,
    url: "https://video.example/drm",
    title: "Cross Origin Clip",
    videoCount: 1,
    currentTime: 8.2,
    duration: 45,
    paused: true,
    videoWidth: 1920,
    videoHeight: 1080,
    range: { startSec: 0, endSec: 8 },
    timestamps: [0, 2, 4, 6, 8],
    grid: { cols: 3, rows: 2, tileWidth: 480, tileHeight: 270 },
    tainted: true,
    degradedReason: "cross_origin_tainted",
    note: "跨域画布受污染，已返回时间轴元信息",
  };
  const tool = createVideoKeyframesTool(async () => payload);
  const result = await tool.execute("tc-vk-2", { startSec: 0, endSec: 8, count: 5 }, undefined, undefined, undefined as never);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]?.type, "text");
  assert.match((result.content[0] as { text: string }).text, /cross_origin_tainted/);
  assert.match((result.content[0] as { text: string }).text, /00:08\.2/);
});

test("browser_run 调用 browser.videoKeyframes / browser.video_keyframes 时提取图片附件并剥离 JSON 中的 imageBase64", async () => {
  const payload: ToolContract["video_keyframes"]["data"] = {
    tabId: 7,
    url: "https://video.example/prog",
    title: "Program Clip",
    videoCount: 1,
    currentTime: 2,
    duration: 12,
    paused: true,
    videoWidth: 640,
    videoHeight: 360,
    range: { startSec: 0, endSec: 6 },
    timestamps: [0, 3, 6],
    grid: { cols: 3, rows: 1, tileWidth: 480, tileHeight: 270 },
    imageBase64: "V0VCUF9QUk9H",
    mediaType: "image/webp",
    width: 1456,
    height: 278,
  };
  const res = await runBrowserProgram({
    code: "return await browser.videoKeyframes({ startSec: 0, endSec: 6, count: 3 });",
    call: async (name) => {
      assert.equal(name, "video_keyframes");
      return payload;
    },
  });
  assert.deepEqual(res.images, [{ type: "image", data: "V0VCUF9QUk9H", mimeType: "image/webp" }]);
  assert.equal("imageBase64" in (res.value as Record<string, unknown>), false);
  assert.equal((res.value as Record<string, unknown>).imageIndex, 1);
  assert.deepEqual(res.imageSources, [{ imageIndex: 1, tabId: 7, url: "https://video.example/prog", width: 1456, height: 278 }]);
});
