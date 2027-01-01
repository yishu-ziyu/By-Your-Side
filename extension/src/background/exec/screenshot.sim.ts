import assert from "node:assert/strict";
import { test } from "node:test";

type Region = { x: number; y: number; width: number; height: number; scale: number };
const listener = { addListener() {}, removeListener() {} };
const area = () => { const data: Record<string, unknown> = {}; return { get: async () => ({ ...data }), set: async (next: object) => { Object.assign(data, next); }, remove: async () => {} }; };
const page = { url: "https://a.example/", width: 900, height: 800, dpr: 2, scrollX: 0, scrollY: 300, pinch: 1, pinchX: 0, pinchY: 0, contentHeight: 5000, zoom: 1, lost: [0, 0], pan: 0, bar: 0, broken: false };
const base = { ...page };
let captures: Array<{ clip?: Region; captureBeyondViewport?: boolean }> = [];
let draws: number[][] = [];
const image = (width: number, height: number) => btoa(JSON.stringify({ width, height }));
const tab = { id: 1, url: page.url, title: "页", active: true, windowId: 1, index: 0 };

Object.assign(globalThis, {
  createImageBitmap: async (blob: Blob) => ({ ...JSON.parse(await blob.text()), close() {} }),
  OffscreenCanvas: class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { drawImage: (_image: unknown, ...at: number[]) => { draws.push(at); } }; }
    async convertToBlob() { return new Blob([atob(image(this.width, this.height))]); }
  },
  chrome: {
    runtime: { id: "sim", getURL: (path: string) => path, onMessage: listener, onConnect: listener },
    storage: { session: area(), local: area(), onChanged: listener },
    tabs: { query: async () => [tab], get: async () => tab, getZoom: async () => page.zoom, captureVisibleTab: async () => "data:image/png;base64," + image(Math.round(page.width * page.dpr) - page.lost[0]!, Math.round(page.height * page.dpr)), onUpdated: listener, onRemoved: listener, onCreated: listener, onActivated: listener },
    tabGroups: { query: async () => [], onRemoved: listener },
    windows: { get: async () => ({ focused: true }), onFocusChanged: listener },
    scripting: { executeScript: async ({ args }: { args?: unknown[] }) => [{ documentId: "d", result: args ? undefined : { w: page.width, h: page.height, dpr: page.dpr, x: page.scrollX, y: page.scrollY, pinch: page.pinch, pinchX: page.pinchX, pinchY: page.pinchY, seenWidth: (page.width - page.bar) / page.pinch, seenHeight: (page.height - page.bar) / page.pinch } }] },
    debugger: { attach: async () => {}, onEvent: listener, onDetach: listener, sendCommand: async (_target: unknown, method: string, params: { clip?: Region; captureBeyondViewport?: boolean }) => {
      if (method === "Page.getLayoutMetrics") return { cssContentSize: { width: page.width, height: page.contentHeight } };

      if (method !== "Page.captureScreenshot") return {};
      captures.push(params);

      if (page.broken) throw new Error("Unable to capture screenshot");
      page.pinchX += page.pan;

      if (params.clip) Object.assign(page, { pinch: 1, pinchX: 0, pinchY: 0 });
      const size = params.clip ? { width: params.clip.width * params.clip.scale, height: params.clip.height * params.clip.scale } : page;
      const pixels = params.clip ? page.dpr / page.zoom : page.dpr;
      return { data: image(Math.round(size.width * pixels) - (params.clip ? 0 : page.lost[0]!), Math.round(size.height * pixels) - (params.clip ? 0 : page.lost[1]!)) };
    } },
  },
});

const { parsePngHeaderPixels, screenshot } = await import("./screenshot.js");
const { setWorkingTab } = await import("../state.js");

async function shoot(params: Parameters<typeof screenshot>[0] = {}, change: Partial<typeof page> = {}) {
  Object.assign(page, base, change);
  captures = [];
  draws = [];
  await setWorkingTab(1);
  const shot = await screenshot(params);
  // WHY: 只要带 clip，浏览器就会把用户眼前的网页改成截图大小，拍完才改回来，中间露出大片空白。
  return { shot, resized: captures.some(params => params.clip || params.captureBeyondViewport) };
}

test("拍用户看得到的内容：不改动眼前网页的大小", async () => {
  const whole = await shoot();
  assert.equal(whole.resized, false);
  assert.deepEqual([whole.shot.pixelWidth, whole.shot.pixelHeight, whole.shot.scale], [900, 800, "css"]);
  assert.deepEqual(whole.shot.coordinates, { origin: { x: 0, y: 300 }, scroll: { x: 0, y: 300 }, viewport: { width: 900, height: 800 }, pixelsPerCssPixel: 1, space: "document" });
  assert.deepEqual(draws, [[0, 0, 1800, 1600, 0, 0, 900, 800]]);

  const raw = await shoot({ scale: "raw" });
  assert.deepEqual([raw.resized, raw.shot.pixelWidth, raw.shot.pixelHeight, draws.length], [false, 1800, 1600, 0]);

  const part = await shoot({ clip: { x: 20, y: 330, width: 300, height: 200 } });
  assert.deepEqual([part.resized, part.shot.pixelWidth, part.shot.pixelHeight], [false, 300, 200]);
  assert.deepEqual(draws, [[40, 60, 600, 400, 0, 0, 300, 200]]);

  const short = await shoot({ fullPage: true }, { scrollY: 0, contentHeight: 800 });
  assert.deepEqual([short.resized, short.shot.fullPage, short.shot.pixelHeight], [false, true, 800]);
});

test("页面缩放过：裁切按设备像素对准，视口的零头不当成拍错", async () => {
  const zoomed = await shoot({ clip: { x: 10, y: 310, width: 100, height: 50 } }, { zoom: 1.1, dpr: 2.2, width: 818, height: 727 });
  assert.deepEqual([zoomed.resized, zoomed.shot.pixelWidth, zoomed.shot.pixelHeight], [false, 100, 50]);
  assert.deepEqual(draws[0]!.map(value => Math.round(value)), [22, 22, 220, 110, 0, 0, 100, 50]);
});

test("放大很多倍时拍原始像素：视口取整差几个像素，也不当成拍错", async () => {
  const { shot, resized } = await shoot({ scale: "raw" }, { zoom: 2, dpr: 4, width: 451, height: 400, lost: [2, 0] });
  assert.deepEqual([resized, shot.pixelWidth, shot.pixelHeight], [false, 1804, 1600]);
  const half = await shoot({ scale: "raw" }, { zoom: 1.25, dpr: 2.5, width: 716, height: 473, lost: [0, -1] });
  assert.deepEqual([half.resized, half.shot.pixelWidth, half.shot.pixelHeight], [false, 1790, 1183]);
});

test("双指放大后：拍到的就是用户眼前放大的那一块", async () => {
  const pinched = { pinch: 2, pinchX: 100, pinchY: 50 };
  const seen = await shoot({ clip: { x: 120, y: 360, width: 200, height: 100 } }, pinched);
  assert.equal(seen.resized, false);
  assert.deepEqual(draws, [[80, 40, 800, 400, 0, 0, 200, 100]]);
  const whole = await shoot({}, pinched);
  assert.deepEqual([whole.resized, whole.shot.pixelWidth, whole.shot.pixelHeight, whole.shot.cssWidth], [false, 450, 400, 450]);
  assert.deepEqual(whole.shot.coordinates?.origin, { x: 100, y: 350 });
  await assert.rejects(shoot({}, { ...pinched, pan: 30 }), /请重拍/, "拍的瞬间画面被挪走：坐标对不上，不能用");
  assert.equal((await shoot({ clip: { x: 0, y: 2000, width: 300, height: 200 } }, pinched)).shot.pixelWidth, 300, "拍屏幕外时浏览器会自己收回放大，不算用户挪动");
});

test("屏幕外和整页的内容：不拿眼前的画面顶替", async () => {
  for (const params of [{ fullPage: true }, { clip: { x: 0, y: 2000, width: 300, height: 200 } }, { clip: { x: 0, y: 1000, width: 300, height: 200 } }]) {
    const { shot, resized } = await shoot(params);
    assert.equal(resized, true);
    assert.equal(captures[0]!.captureBeyondViewport, true);
    assert.equal(shot.pixelHeight, params.clip?.height ?? 5000);
  }
});

test("要求放大细节时：重新绘制，不把现成画面拉大", async () => {
  const { shot, resized } = await shoot({ clip: { x: 0, y: 300, width: 100, height: 100, scale: 2 } });
  assert.deepEqual([resized, shot.pixelWidth], [true, 400]);
});

test("滚动条占掉的地方不算看得到的内容：不把滚动条当成网页拍进去", async () => {
  const under = await shoot({ clip: { x: 0, y: 330, width: 900, height: 200 } }, { bar: 15 });
  assert.equal(under.resized, true);
  assert.equal((await shoot({ clip: { x: 0, y: 330, width: 885, height: 200 } }, { bar: 15 })).resized, false);
  assert.equal((await shoot({}, { bar: 15 })).resized, false);
});

test("普通屏幕上把网页缩小看：默认截图仍重新绘制，字才看得清", async () => {
  const shrunk = { zoom: 0.5, dpr: 0.5 };
  const { shot, resized } = await shoot({}, shrunk);
  assert.deepEqual([resized, shot.pixelWidth], [true, 900]);
  assert.equal((await shoot({ scale: "raw" }, shrunk)).resized, false);
});

test("拍图失败改用备用办法：双指放大和视口取整都能对上坐标", async () => {
  const pinched = await shoot({}, { broken: true, pinch: 2, pinchX: 100, pinchY: 50 });
  assert.deepEqual([pinched.shot.source, pinched.shot.pixelWidth, pinched.shot.coordinates?.pixelsPerCssPixel, pinched.shot.coordinates?.origin], ["visible-tab", 1800, 4, { x: 100, y: 350 }]);
  const rounded = await shoot({}, { broken: true, zoom: 2, dpr: 4, width: 451, height: 400, lost: [2, 0] });
  assert.deepEqual([rounded.shot.source, rounded.shot.pixelWidth], ["visible-tab", 1802]);
});

test("PNG IHDR 头部直读宽高，跳过 createImageBitmap 二次全图解码；非 PNG 回退解码", async () => {
  const makePngBase64 = (width: number, height: number) => {
    const bytes = new Uint8Array(29);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(bytes.buffer);
    view.setUint32(8, 13, false);
    view.setUint32(12, 0x49484452, false);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    return btoa(String.fromCharCode(...bytes));
  };

  assert.deepEqual(parsePngHeaderPixels(`data:image/png;base64,${makePngBase64(1920, 1080)}`), { width: 1920, height: 1080 });
  assert.equal(parsePngHeaderPixels(`data:image/png;base64,${image(900, 800)}`), null);
  assert.equal(parsePngHeaderPixels(`data:image/png;base64,${makePngBase64(0, 100)}`), null);

  let decodeCalls = 0;
  const origDecode = globalThis.createImageBitmap;
  const origSend = chrome.debugger.sendCommand;
  const origCanvas = globalThis.OffscreenCanvas;
  globalThis.createImageBitmap = (async (blob: Blob) => {
    decodeCalls += 1;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { width: view.getUint32(16, false), height: view.getUint32(20, false), close() {} };
    }
    return origDecode(blob);
  }) as typeof createImageBitmap;
  globalThis.OffscreenCanvas = class {
    constructor(readonly width: number, readonly height: number) {}
    getContext() { return { drawImage: (_image: unknown, ...at: number[]) => { draws.push(at); } }; }
    async convertToBlob() {
      const bin = atob(makePngBase64(this.width, this.height));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return new Blob([out], { type: "image/png" });
    }
  } as unknown as typeof OffscreenCanvas;
  chrome.debugger.sendCommand = (async (_target: unknown, method: string, params: { clip?: Region; captureBeyondViewport?: boolean }) => {
    if (method === "Page.captureScreenshot") return { data: makePngBase64(1800, 1600) };
    return origSend(_target as never, method, params);
  }) as typeof chrome.debugger.sendCommand;

  try {
    const raw = await shoot({ scale: "raw" });
    assert.deepEqual([raw.shot.pixelWidth, raw.shot.pixelHeight], [1800, 1600]);
    assert.equal(decodeCalls, 0, "real PNG screenshot without crop must not invoke createImageBitmap");

    decodeCalls = 0;
    const scaled = await shoot({ scale: "css" });
    assert.deepEqual([scaled.shot.pixelWidth, scaled.shot.pixelHeight], [900, 800]);
    assert.equal(decodeCalls, 1, "cropped PNG must decode only once in cropRegion and read IHDR in buildResult");
  } finally {
    globalThis.createImageBitmap = origDecode;
    globalThis.OffscreenCanvas = origCanvas;
    chrome.debugger.sendCommand = origSend;
  }
});

test("平滑滚动惯性在短等 1–2 帧(<=350ms)内自稳时自动重采一次成功，且坐标对齐自稳后的 scrollY", async () => {
  const origExec = chrome.scripting.executeScript;
  const origSend = chrome.debugger.sendCommand;
  Object.assign(page, base, { scrollY: 300 });
  captures = [];
  draws = [];
  await setWorkingTab(1);

  // WHY: 模拟首次拍照期间平滑滚动从 300 漂移到 340，随后在第 1 次自稳轮询到达 360 并稳定在 360。
  const scrollTimeline = [300, 340, 360, 360, 360];
  let readIndex = 0;

  chrome.scripting.executeScript = (async ({ args }: { args?: unknown[] }) => {
    if (args) return [{ documentId: "d", result: undefined }];
    const y = scrollTimeline[Math.min(readIndex, scrollTimeline.length - 1)]!;
    readIndex += 1;
    page.scrollY = y;
    return [{ documentId: "d", result: { w: page.width, h: page.height, dpr: page.dpr, x: page.scrollX, y, pinch: page.pinch, pinchX: page.pinchX, pinchY: page.pinchY, seenWidth: page.width, seenHeight: page.height } }];
  }) as unknown as typeof chrome.scripting.executeScript;

  const startedAt = Date.now();
  try {
    const shot = await screenshot({});
    const elapsedMs = Date.now() - startedAt;
    assert.equal(captures.length, 2, "检测到滚动漂移后应自稳并自动重采一次");
    assert.equal(shot.coordinates?.scroll.y, 360, "重采结果的滚动坐标必须对齐自稳后的 scrollY");
    assert.equal(shot.coordinates?.origin.y, 360);
    assert.ok(elapsedMs <= 350, `自稳与重采总等待应在 350ms 上限内，实测 ${elapsedMs}ms`);
  } finally {
    chrome.scripting.executeScript = origExec;
    chrome.debugger.sendCommand = origSend;
  }
});

test("页面持续滚动未稳时仅重采一次即如实报错，不无限等待", async () => {
  const origExec = chrome.scripting.executeScript;
  Object.assign(page, base, { scrollY: 300 });
  captures = [];
  draws = [];
  await setWorkingTab(1);

  let movingY = 300;
  chrome.scripting.executeScript = (async ({ args }: { args?: unknown[] }) => {
    if (args) return [{ documentId: "d", result: undefined }];
    const y = movingY;
    movingY += 25;
    page.scrollY = y;
    return [{ documentId: "d", result: { w: page.width, h: page.height, dpr: page.dpr, x: page.scrollX, y, pinch: page.pinch, pinchX: page.pinchX, pinchY: page.pinchY, seenWidth: page.width, seenHeight: page.height } }];
  }) as unknown as typeof chrome.scripting.executeScript;

  const startedAt = Date.now();
  try {
    await assert.rejects(screenshot({}), /滚动位置改变/);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(captures.length, 2, "持续滚动时最多只重采一次后报错");
    assert.ok(elapsedMs < 600, `持续滚动等待必须受 350ms 上限约束，实测 ${elapsedMs}ms`);
  } finally {
    chrome.scripting.executeScript = origExec;
  }
});

test("滚动自稳等待期间若同网址页面刷新导致文档替换，立即抛 STALE_DOCUMENT 且不重采新文档", async () => {
  const origExec = chrome.scripting.executeScript;
  Object.assign(page, base, { scrollY: 300 });
  captures = [];
  draws = [];
  await setWorkingTab(1);

  const steps: Array<{ doc: string; y: number }> = [
    { doc: "d1", y: 300 },
    { doc: "d1", y: 340 },
    { doc: "d2", y: 0 },
  ];
  let idx = 0;

  chrome.scripting.executeScript = (async ({ args }: { args?: unknown[] }) => {
    if (args) return [{ documentId: "d1", result: undefined }];
    const step = steps[Math.min(idx, steps.length - 1)]!;
    idx += 1;
    page.scrollY = step.y;
    return [{ documentId: step.doc, result: { w: page.width, h: page.height, dpr: page.dpr, x: page.scrollX, y: step.y, pinch: page.pinch, pinchX: page.pinchX, pinchY: page.pinchY, seenWidth: page.width, seenHeight: page.height } }];
  }) as unknown as typeof chrome.scripting.executeScript;

  try {
    await assert.rejects(screenshot({}), /STALE_DOCUMENT/);
    assert.equal(captures.length, 1, "自稳期间文档被替换时不得继续重采新文档");
  } finally {
    chrome.scripting.executeScript = origExec;
  }
});
