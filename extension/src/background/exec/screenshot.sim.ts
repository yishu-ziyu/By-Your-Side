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

const { screenshot } = await import("./screenshot.js");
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
