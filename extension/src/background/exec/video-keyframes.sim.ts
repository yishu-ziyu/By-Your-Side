import assert from "node:assert/strict";
import { test } from "node:test";

const listener = { addListener() {}, removeListener() {} };
const area = () => { const data: Record<string, unknown> = {}; return { get: async () => ({ ...data }), set: async (next: object) => { Object.assign(data, next); }, remove: async () => {} }; };
let currentTab = { id: 1, url: "https://video.example/watch", title: "Demo Video", active: true, windowId: 1, index: 0 };
let executeScriptImpl: ((arg: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => Promise<Array<{ result: unknown }>>) | null = null;
let sendCommandImpl: ((target: unknown, method: string, params: Record<string, unknown>) => Promise<unknown>) | null = null;

Object.assign(globalThis, {
  chrome: {
    runtime: { id: "sim", getURL: (path: string) => path, onMessage: listener, onConnect: listener },
    storage: { session: area(), local: area(), onChanged: listener },
    tabs: {
      query: async () => [currentTab],
      get: async () => currentTab,
      onUpdated: listener,
      onRemoved: listener,
      onCreated: listener,
      onActivated: listener,
    },
    tabGroups: { query: async () => [], onRemoved: listener },
    windows: { get: async () => ({ focused: true }), onFocusChanged: listener },
    scripting: {
      executeScript: async (arg: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => {
        if (executeScriptImpl) return executeScriptImpl(arg);
        return [{ result: await arg.func(...(arg.args ?? [])) }];
      },
    },
    debugger: {
      attach: async () => {},
      onEvent: listener,
      onDetach: listener,
      sendCommand: async (target: unknown, method: string, params: Record<string, unknown>) => {
        if (sendCommandImpl) return sendCommandImpl(target, method, params);
        return {};
      },
    },
  },
});

const {
  contactSheetLayout,
  formatKeyframeTimestamp,
  planKeyframeTimestamps,
  sampleVideoKeyframesInPage,
  videoKeyframes,
} = await import("./video-keyframes.js");
const { setWorkingTab } = await import("../state.js");
const { moveAxRef, recordAxSnapshot } = await import("../axstate.js");

function makeFakeVideo(opts: {
  currentTime?: number;
  duration?: number;
  paused?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  playbackRate?: number;
} = {}) {
  let time = opts.currentTime ?? 0;
  let paused = opts.paused ?? true;
  const listeners = new Map<string, Set<() => void>>();
  const seekHistory: number[] = [];
  let playCalls = 0;
  let pauseCalls = 0;

  const video = {
    tagName: "VIDEO",
    isConnected: true,
    readyState: 4,
    duration: opts.duration ?? 20,
    videoWidth: opts.videoWidth ?? 1280,
    videoHeight: opts.videoHeight ?? 720,
    playbackRate: opts.playbackRate ?? 1,
    ended: false,
    get currentTime() { return time; },
    set currentTime(next: number) {
      time = next;
      seekHistory.push(next);
      queueMicrotask(() => {
        const set = listeners.get("seeked");
        if (!set) return;
        for (const fn of [...set]) {
          set.delete(fn);
          fn();
        }
      });
    },
    get paused() { return paused; },
    pause() {
      pauseCalls += 1;
      paused = true;
    },
    play() {
      playCalls += 1;
      paused = false;
      return Promise.resolve();
    },
    addEventListener(event: string, fn: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
    },
    removeEventListener(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn);
    },
    getBoundingClientRect() {
      return { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 };
    },
  };

  return { video, seekHistory, getPlayCalls: () => playCalls, getPauseCalls: () => pauseCalls };
}

function makeFakeCanvas(opts: { taintOn?: "getImageData" | "toDataURL" | null; format?: "webp" | "jpeg" } = {}) {
  const draws: Array<{ x: number; y: number; w: number; h: number }> = [];
  const stamps: string[] = [];
  let exportCount = 0;
  const createCanvas = (width: number, height: number) => ({
    width,
    height,
    getContext() {
      return {
        fillStyle: "",
        font: "",
        textBaseline: "top",
        fillRect() {},
        drawImage(_src: unknown, x: number, y: number, w: number, h: number) {
          draws.push({ x, y, w, h });
        },
        getImageData() {
          if (opts.taintOn === "getImageData") {
            const err = new Error("The canvas has been tainted by cross-origin data.");
            err.name = "SecurityError";
            throw err;
          }
          return { data: new Uint8ClampedArray(4) };
        },
        measureText(text: string) {
          return { width: text.length * 8 };
        },
        fillText(text: string) {
          stamps.push(text);
        },
      };
    },
    toDataURL(mime: string) {
      exportCount += 1;
      if (opts.taintOn === "toDataURL") {
        const err = new Error("Failed to execute 'toDataURL' on 'HTMLCanvasElement': Tainted canvases may not be exported.");
        err.name = "SecurityError";
        throw err;
      }
      if (mime === "image/webp" && opts.format !== "jpeg") return "data:image/webp;base64,V0VCUEJBU0U2NA==";
      return "data:image/jpeg;base64,SlBFR0JBU0U2NA==";
    },
  }) as unknown as HTMLCanvasElement;

  return { createCanvas, draws, stamps, getExportCount: () => exportCount };
}

test("时间戳格式化与均匀时间点分布（含 8 秒转场区间、网格布局）", () => {
  assert.equal(formatKeyframeTimestamp(0), "00:00.0");
  assert.equal(formatKeyframeTimestamp(5.26), "00:05.3");
  assert.equal(formatKeyframeTimestamp(65.4), "01:05.4");
  assert.equal(formatKeyframeTimestamp(3661.2), "1:01:01.2");
  assert.equal(formatKeyframeTimestamp(-3), "00:00.0");

  const eightSec = planKeyframeTimestamps({ startSec: 2, endSec: 10, count: 9, currentTime: 0, duration: 30 });
  assert.deepEqual(eightSec.timestamps, [2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const defaultSix = planKeyframeTimestamps({ startSec: 0, endSec: 10, currentTime: 0, duration: 60 });
  assert.equal(defaultSix.count, 6);
  assert.deepEqual(defaultSix.timestamps, [0, 2, 4, 6, 8, 10]);

  const grid6 = contactSheetLayout(6, 1920, 1080);
  assert.deepEqual([grid6.cols, grid6.rows, grid6.tileWidth, grid6.tileHeight], [3, 2, 480, 270]);

  const grid9 = contactSheetLayout(9, 720, 1280);
  assert.deepEqual([grid9.cols, grid9.rows, grid9.tileWidth, grid9.tileHeight], [3, 3, 270, 480]);
});

test("越界参数钳位：负数起点、超长终点、起止反转、count 超限与直播无时长", () => {
  const clamped = planKeyframeTimestamps({ startSec: -5, endSec: 999, count: 99, currentTime: 4, duration: 16 });
  assert.equal(clamped.startSec, 0);
  assert.equal(clamped.endSec, 16);
  assert.equal(clamped.count, 9, "count 超过上限 9 必须钳位至 9");
  assert.deepEqual(clamped.timestamps, [0, 2, 4, 6, 8, 10, 12, 14, 16]);

  const reversed = planKeyframeTimestamps({ startSec: 12, endSec: 4, count: 0, currentTime: 0, duration: 20 });
  assert.equal(reversed.startSec, 4);
  assert.equal(reversed.endSec, 12);
  assert.equal(reversed.count, 1, "count 小于 1 必须钳位至 1");
  assert.deepEqual(reversed.timestamps, [4]);

  const shortDefault = planKeyframeTimestamps({ currentTime: 3, duration: 18 });
  assert.deepEqual([shortDefault.startSec, shortDefault.endSec, shortDefault.count], [0, 18, 6]);

  const longDefault = planKeyframeTimestamps({ currentTime: 45, duration: 120 });
  assert.deepEqual([longDefault.startSec, longDefault.endSec], [45, 55]);

  const live = planKeyframeTimestamps({ currentTime: 12.5, duration: null });
  assert.deepEqual(live.timestamps, [12.5]);
});

test("页内采样：按区间 seeked 拼成带 MM:SS.s 角标的 Contact Sheet，并在 finally 精确恢复播放中与暂停中两种状态", async () => {
  // WHY: 场景 1 — 原视频正在播放（paused=false, currentTime=14.2），采样 [2, 10] 共 5 帧后必须回到 14.2 并恢复播放。
  const playing = makeFakeVideo({ currentTime: 14.2, duration: 30, paused: false, videoWidth: 1280, videoHeight: 720, playbackRate: 1.5 });
  const canvas1 = makeFakeCanvas({ format: "webp" });
  const res1 = await sampleVideoKeyframesInPage(playing.video as unknown as Element, {
    startSec: 2,
    endSec: 10,
    count: 5,
    createCanvas: canvas1.createCanvas,
  });
  assert.equal(res1.ok, true);
  if (!res1.ok) throw new Error("unreachable");
  assert.equal(res1.data.paused, false);
  assert.equal(res1.data.currentTime, 14.2);
  assert.deepEqual(res1.data.timestamps, [2, 4, 6, 8, 10]);
  assert.deepEqual(canvas1.stamps, ["#1 00:02.0", "#2 00:04.0", "#3 00:06.0", "#4 00:08.0", "#5 00:10.0"]);
  assert.equal(res1.data.mediaType, "image/webp");
  assert.equal(res1.data.imageBase64, "V0VCUEJBU0U2NA==");
  assert.equal(playing.video.currentTime, 14.2, "采样后必须精确恢复原 currentTime");
  assert.equal(playing.video.paused, false, "原处于播放态时必须在 finally 恢复播放");
  assert.equal(playing.video.playbackRate, 1.5);
  assert.equal(playing.getPauseCalls(), 1, "采样期间先暂停防止画面滑动");
  assert.equal(playing.getPlayCalls(), 1, "采样完毕后恢复播放");

  // WHY: 场景 2 — 原视频已暂停（paused=true, currentTime=7.5），采样后恢复 7.5 且保持暂停（绝不自动开播）。
  const paused = makeFakeVideo({ currentTime: 7.5, duration: 30, paused: true, videoWidth: 1280, videoHeight: 720 });
  const canvas2 = makeFakeCanvas({ format: "jpeg" });
  const res2 = await sampleVideoKeyframesInPage(paused.video as unknown as Element, {
    startSec: 0,
    endSec: 6,
    count: 4,
    createCanvas: canvas2.createCanvas,
  });
  assert.equal(res2.ok, true);
  if (!res2.ok) throw new Error("unreachable");
  assert.equal(res2.data.mediaType, "image/jpeg");
  assert.equal(paused.video.currentTime, 7.5);
  assert.equal(paused.video.paused, true, "原暂停态采样后不得自动开始播放");
  assert.equal(paused.getPlayCalls(), 0);
});

test("跨域画布受污染(SecurityError)优雅降级返回精确时间轴元信息，立即停止后续 seek 并恢复原播放态", async () => {
  // WHY: 路径 1 — 首帧 getImageData 立即检出跨域污染，避免白跑剩余 8 次 seek。
  const tainted1 = makeFakeVideo({ currentTime: 18.4, duration: 60, paused: false, videoWidth: 1920, videoHeight: 1080 });
  const canvas1 = makeFakeCanvas({ taintOn: "getImageData" });
  const res1 = await sampleVideoKeyframesInPage(tainted1.video as unknown as Element, {
    startSec: 0,
    endSec: 8,
    count: 9,
    createCanvas: canvas1.createCanvas,
  });
  assert.equal(res1.ok, true, "跨域污染不得崩溃抛错，应优雅降级");
  if (!res1.ok) throw new Error("unreachable");
  assert.equal(res1.data.tainted, true);
  assert.equal(res1.data.degradedReason, "cross_origin_tainted");
  assert.equal(res1.data.imageBase64, undefined);
  assert.equal(res1.data.currentTime, 18.4);
  assert.equal(res1.data.duration, 60);
  assert.equal(res1.data.paused, false);
  assert.equal(res1.data.timestamps.length, 9);
  assert.match(res1.data.note ?? "", /SecurityError|跨域/);
  assert.equal(canvas1.draws.length, 1, "首帧发现污染后应立刻停采后续帧");
  assert.equal(tainted1.video.currentTime, 18.4, "降级路径同样必须精确恢复 currentTime");
  assert.equal(tainted1.video.paused, false, "降级路径同样必须恢复原播放态");

  // WHY: 路径 2 — 若仅在 toDataURL 阶段抛出 SecurityError，同样优雅降级并恢复播放态。
  const tainted2 = makeFakeVideo({ currentTime: 5, duration: 20, paused: true, videoWidth: 640, videoHeight: 360 });
  const canvas2 = makeFakeCanvas({ taintOn: "toDataURL" });
  const res2 = await sampleVideoKeyframesInPage(tainted2.video as unknown as Element, {
    startSec: 0,
    endSec: 4,
    count: 3,
    createCanvas: canvas2.createCanvas,
  });
  assert.equal(res2.ok, true);
  if (!res2.ok) throw new Error("unreachable");
  assert.equal(res2.data.tainted, true);
  assert.equal(res2.data.imageBase64, undefined);
  assert.equal(tainted2.video.currentTime, 5);
  assert.equal(tainted2.video.paused, true);
});

test("videoKeyframes 执行器支持无画面降级、@ref 定位与非法参数/中途导航校验", async () => {
  currentTab = { id: 1, url: "https://video.example/watch", title: "Demo Video", active: true, windowId: 1, index: 0 };
  await setWorkingTab(1);

  await assert.rejects(videoKeyframes({ startSec: Number.NaN }), /INVALID_ARGUMENT/);

  // WHY: 未解码画面（videoWidth=0）时返回时间轴元信息而不报错。
  const emptyVideo = makeFakeVideo({ currentTime: 3, duration: 25, paused: true, videoWidth: 0, videoHeight: 0 });
  const emptyRes = await sampleVideoKeyframesInPage(emptyVideo.video as unknown as Element, { startSec: 0, endSec: 5, count: 3 });
  assert.equal(emptyRes.ok, true);
  if (!emptyRes.ok) throw new Error("unreachable");
  assert.equal(emptyRes.data.degradedReason, "no_video_frame");
  assert.equal(emptyRes.data.imageBase64, undefined);

  // WHY: 验证指定 @e12 / @12 走 AX backendNodeId -> DOM.resolveNode -> Runtime.callFunctionOn -> Runtime.releaseObject。
  recordAxSnapshot(1, [12]);
  moveAxRef(1, 12, 999);
  const cdpCalls: string[] = [];
  sendCommandImpl = async (_target, method, params) => {
    cdpCalls.push(method);
    if (method === "DOM.resolveNode") {
      assert.equal(params.backendNodeId, 999);
      return { object: { objectId: "obj-video-12" } };
    }
    if (method === "Runtime.callFunctionOn") {
      assert.equal(params.objectId, "obj-video-12");
      return {
        result: {
          value: {
            ok: true,
            data: {
              videoCount: 1,
              currentTime: 1,
              duration: 10,
              paused: true,
              videoWidth: 640,
              videoHeight: 360,
              range: { startSec: 0, endSec: 8 },
              timestamps: [0, 2, 4, 6, 8],
              grid: { cols: 3, rows: 2, tileWidth: 480, tileHeight: 270 },
              imageBase64: "V0VCUA==",
              mediaType: "image/webp",
              width: 1456,
              height: 552,
            },
          },
        },
      };
    }
    return {};
  };

  try {
    const out = await videoKeyframes({ target: "@e12", startSec: 0, endSec: 8, count: 5 });
    assert.deepEqual(cdpCalls.filter(m => m.startsWith("DOM.") || m.startsWith("Runtime.")), ["DOM.resolveNode", "Runtime.callFunctionOn", "Runtime.releaseObject"]);
    assert.equal(out.tabId, 1);
    assert.equal(out.imageBase64, "V0VCUA==");
    assert.deepEqual(out.timestamps, [0, 2, 4, 6, 8]);

    // WHY: 采样期间页面发生导航必须丢弃结果。
    executeScriptImpl = async () => {
      currentTab = { ...currentTab, url: "https://video.example/other" };
      return [{
        result: {
          ok: true,
          data: {
            videoCount: 1, currentTime: 0, duration: 10, paused: true, videoWidth: 640, videoHeight: 360,
            range: { startSec: 0, endSec: 10 }, timestamps: [0, 5, 10], grid: { cols: 3, rows: 1, tileWidth: 480, tileHeight: 270 },
          },
        },
      }];
    };
    await assert.rejects(videoKeyframes({ startSec: 0, endSec: 10, count: 3 }), /采样期间页面发生导航/);
  } finally {
    executeScriptImpl = null;
    sendCommandImpl = null;
  }
});

test("sampleVideoKeyframesInPage 在后台标签页 rAF 挂起时仍能在有界时间内完成采样并恢复播放态", async () => {
  const { video, getPlayCalls } = makeFakeVideo({ currentTime: 3.5, duration: 12, paused: false });
  const canvas = makeFakeCanvas({ format: "webp" });
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  let cancelledCount = 0;
  Object.assign(globalThis, {
    requestAnimationFrame: () => 99,
    cancelAnimationFrame: (id: number) => { if (id === 99) cancelledCount += 1; },
  });

  try {
    const result = await sampleVideoKeyframesInPage(video as unknown as Element, {
      startSec: 0,
      endSec: 6,
      count: 3,
      createCanvas: canvas.createCanvas,
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.data.timestamps, [0, 3, 6]);
      assert.ok(result.data.imageBase64);
    }
    assert.ok(cancelledCount >= 3, "bounded rAF fallback must cancel stalled animation frames");
    assert.equal(video.currentTime, 3.5, "must restore original playback time even when rAF is suspended");
    assert.equal(video.paused, false, "must resume playback in finally even when rAF is suspended");
    assert.ok(getPlayCalls() >= 1);
  } finally {
    Object.assign(globalThis, { requestAnimationFrame: prevRaf, cancelAnimationFrame: prevCancelRaf });
  }
});

test("sampleVideoKeyframesInPage 在 seek 超时且 video.seeking 仍为 true 时绝不采集旧帧并降级返回 seek_failed", async () => {
  let time = 4.2;
  let paused = false;
  let seeking = false;
  let playCalls = 0;
  const stalledVideo = {
    tagName: "VIDEO",
    isConnected: true,
    readyState: 4,
    duration: 20,
    videoWidth: 640,
    videoHeight: 360,
    playbackRate: 1,
    ended: false,
    get seeking() { return seeking; },
    get currentTime() { return time; },
    set currentTime(next: number) {
      time = next;
      seeking = true;
    },
    get paused() { return paused; },
    pause() { paused = true; },
    play() { playCalls += 1; paused = false; return Promise.resolve(); },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 }; },
  };
  const canvas = makeFakeCanvas({ format: "webp" });

  const result = await sampleVideoKeyframesInPage(stalledVideo as unknown as Element, {
    startSec: 0,
    endSec: 8,
    count: 2,
    seekTimeoutMs: 25,
    createCanvas: canvas.createCanvas,
  });

  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("unreachable");
  assert.equal(result.data.degradedReason, "seek_failed");
  assert.equal(result.data.imageBase64, undefined, "未完成 seek 时不得输出含旧帧的拼图");
  assert.deepEqual(result.data.timestamps, []);
  assert.equal(canvas.draws.length, 0, "seeking=true 时不得调用 drawImage 采样旧帧");
  assert.equal(stalledVideo.currentTime, 4.2);
  assert.equal(stalledVideo.paused, false);
  assert.ok(playCalls >= 1);
});
