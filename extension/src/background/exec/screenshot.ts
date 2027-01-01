import type { DispatchGuard } from "./page-call.js";
import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { OVERLAY_ATTR, OVERLAY_KIND_MARKS } from "../../shared/overlay.js";
import { holdAttach, releaseAttachHold, sendCommand } from "../debugger.js";
import { resolveWorkingTab } from "../state.js";
import { oneLine } from "../util.js";
import { withTimeout } from "../timeout.js";

type ScreenshotResult = ToolContract["screenshot"]["data"];

export const SCROLL_SETTLE_MAX_MS = 350;
const SCROLL_SETTLE_STEP_MS = 35;

class ScrollDriftError extends Error {
  constructor(readonly postViewport: ViewportMetrics & { documentId?: string }) {
    super("截图期间视口变化（滚动位置改变），已丢弃本次截图，请重拍。");
  }
}

async function waitForScrollSettle(
  tabId: number,
  initial: ViewportMetrics & { documentId?: string },
  originalDocumentId?: string,
): Promise<ViewportMetrics & { documentId?: string }> {
  const deadline = Date.now() + SCROLL_SETTLE_MAX_MS;
  let latest = initial;

  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return latest;
    await new Promise<void>(resolve => setTimeout(resolve, Math.min(SCROLL_SETTLE_STEP_MS, remaining)));
    const next = await queryViewport(tabId);
    if (originalDocumentId && next.documentId !== originalDocumentId) {
      throw new Error("STALE_DOCUMENT: 截图期间文档被替换，已丢弃旧图，请重新观察。");
    }
    const stable = next.scrollX === latest.scrollX && next.scrollY === latest.scrollY;
    latest = next;
    if (stable) return latest;
  }
}

async function curtain(tabId: number, hidden: boolean, beforeDispatch?: DispatchGuard, onDispatch?: () => void, keepMarks = false): Promise<void> {
  if (hidden) {
    await beforeDispatch?.();
    beforeDispatch?.checkNow?.();
  }
  try {
    if (hidden) { onDispatch?.(); beforeDispatch?.noteEffect?.(); }
    const run = chrome.scripting.executeScript({
      injectImmediately: true,
      target: { tabId },
      world: "ISOLATED",
      func: async (attr: string, mark: string, hide: boolean, keepKind: string | null) => {
        const nodes = document.querySelectorAll(`[${attr}]`);
        let changed = false;

        for (const node of nodes) {
          const el = node as HTMLElement;

          if (hide) {
            if (keepKind && el.getAttribute(attr) === keepKind) continue;
            if (!el.hasAttribute(mark)) {
              el.setAttribute(mark, el.style.visibility || "");
              el.style.visibility = "hidden";
              changed = true;
            }
          } else if (el.hasAttribute(mark)) {
            el.style.visibility = el.getAttribute(mark) || "";
            el.removeAttribute(mark);
          }
        }

        if (hide && changed) {
          await Promise.race([
            new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
            new Promise<void>((resolve) => setTimeout(resolve, 200)),
          ]);
        }
      },
      args: [OVERLAY_ATTR, "data-sideagent-curtain", hidden, keepMarks ? OVERLAY_KIND_MARKS : null],
    });

    await Promise.race([
      run,
      new Promise<void>((resolve) => setTimeout(resolve, 800)),
    ]);
  } catch {
  }
}

async function decodePng(dataUrl: string): Promise<ImageBitmap> {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);

  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export function parsePngHeaderPixels(dataUrl: string): { width: number; height: number } | null {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  // WHY: reading only the first 24 bytes (32 base64 chars) avoids decoding an entire multi-megabyte PNG just to read IHDR dimensions.
  const prefix = b64.slice(0, 64).replace(/\s+/g, "");
  if (prefix.length < 32) return null;
  let bin: string;
  try {
    bin = atob(prefix.slice(0, 32));
  } catch {
    return null;
  }
  if (bin.length < 24) return null;
  const bytes = new Uint8Array(24);
  for (let i = 0; i < 24; i++) bytes[i] = bin.charCodeAt(i);
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  const view = new DataView(bytes.buffer);
  if (view.getUint32(8, false) !== 13 || view.getUint32(12, false) !== 0x49484452) return null;
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width <= 0 || height <= 0 || width > 0x7fffffff || height > 0x7fffffff) return null;
  return { width, height };
}

async function pngPixels(dataUrl: string): Promise<{ width: number; height: number }> {
  const header = parsePngHeaderPixels(dataUrl);
  if (header) return header;
  try {
    const bmp = await decodePng(dataUrl);
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();

    if (size.width <= 0 || size.height <= 0) throw new Error(`非法像素尺寸 ${size.width}x${size.height}`);

    return size;
  } catch (e) {
    throw new Error(`截图数据解码失败，拒绝返回无尺寸图片：${oneLine(e)}`);
  }
}

type CaptureRegion = { x: number; y: number; width: number; height: number };

async function cropRegion(dataUrl: string, captured: CaptureRegion, requested: CaptureRegion, density: number, outputDensity = density, tolerance = 1): Promise<string> {
  if (outputDensity === density && insideRegion(requested, captured)) {
    const header = parsePngHeaderPixels(dataUrl);
    if (header) {
      if (Math.abs(header.width - captured.width * density) > tolerance || Math.abs(header.height - captured.height * density) > tolerance) {
        throw new Error("真实截图尺寸与捕获区域不符，无法安全裁切，请重拍");
      }
      if (Math.abs(header.width - requested.width * density) <= 1 && Math.abs(header.height - requested.height * density) <= 1) return dataUrl;
    }
  }

  const bitmap = await decodePng(dataUrl);

  try {
    if (Math.abs(bitmap.width - captured.width * density) > tolerance || Math.abs(bitmap.height - captured.height * density) > tolerance) {
      throw new Error("真实截图尺寸与捕获区域不符，无法安全裁切，请重拍");
    }

    const width = Math.round(requested.width * outputDensity), height = Math.round(requested.height * outputDensity);

    if (outputDensity === density && insideRegion(requested, captured) && Math.abs(bitmap.width - requested.width * density) <= 1 && Math.abs(bitmap.height - requested.height * density) <= 1) return dataUrl;

    if (width < 1 || height < 1) throw new Error("截图区域缩放后不足一个像素，请增大区域或比例");
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");

    if (!context) throw new Error("截图裁切上下文不可用");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (requested.x - captured.x) * density, (requested.y - captured.y) * density,
      requested.width * density, requested.height * density, 0, 0, width, height);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    let encoded = "";

    for (let offset = 0; offset < bytes.length; offset += 32768) encoded += String.fromCharCode(...bytes.subarray(offset, offset + 32768));

    return `data:image/png;base64,${btoa(encoded)}`;
  } finally {
    bitmap.close();
  }
}

interface ViewportMetrics {
  cssWidth: number;
  cssHeight: number;
  devicePixelRatio: number;
  scrollX: number;
  scrollY: number;
  pinch: number;
  pinchX: number;
  pinchY: number;
  seenWidth: number;
  seenHeight: number;
}

function shownRegion(view: ViewportMetrics): CaptureRegion {
  return { x: view.scrollX + view.pinchX, y: view.scrollY + view.pinchY, width: view.cssWidth / view.pinch, height: view.cssHeight / view.pinch };
}

function contentRegion(view: ViewportMetrics): CaptureRegion {
  return { ...shownRegion(view), width: view.seenWidth, height: view.seenHeight };
}

function insideRegion(outer: CaptureRegion, inner: CaptureRegion, slack = 0.01): boolean {
  return inner.x >= outer.x - slack && inner.y >= outer.y - slack
    && inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack;
}

async function queryViewport(
  tabId: number,
): Promise<ViewportMetrics & { documentId?: string }> {
  const unknown: ViewportMetrics & { documentId?: string } = { cssWidth: 0, cssHeight: 0, devicePixelRatio: 0, scrollX: 0, scrollY: 0, pinch: 1, pinchX: 0, pinchY: 0, seenWidth: 0, seenHeight: 0 };

  try {
    const results = await withTimeout(chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      world: "ISOLATED",
      func: () => {
        const visual = globalThis.visualViewport;

        return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, x: scrollX, y: scrollY, pinch: visual?.scale || 1, pinchX: visual?.offsetLeft ?? 0, pinchY: visual?.offsetTop ?? 0, seenWidth: visual?.width ?? innerWidth, seenHeight: visual?.height ?? innerHeight };
      },
    }), 3000, "Screenshot viewport read timed out");

    const first = results[0];

    const v = first?.result;
    const read: ViewportMetrics = v && v.w > 0 && v.h > 0
      ? { cssWidth: Math.round(v.w), cssHeight: Math.round(v.h), devicePixelRatio: v.dpr, scrollX: v.x, scrollY: v.y, pinch: v.pinch, pinchX: v.pinchX, pinchY: v.pinchY, seenWidth: v.seenWidth, seenHeight: v.seenHeight }
      : unknown;

    return first?.documentId ? { ...read, documentId: first.documentId } : read;
  } catch {
  }

  return unknown;
}

function viewportMismatch(
  pre: { cssWidth: number; cssHeight: number; devicePixelRatio: number },
  post: { cssWidth: number; cssHeight: number; devicePixelRatio: number },
): string | null {
  if (pre.cssWidth <= 0 || post.cssWidth <= 0 || pre.cssHeight <= 0 || post.cssHeight <= 0) return null;

  if (pre.cssWidth !== post.cssWidth || pre.cssHeight !== post.cssHeight) {
    return `CSS 视口 ${pre.cssWidth}x${pre.cssHeight} → ${post.cssWidth}x${post.cssHeight}`;
  }

  if (pre.devicePixelRatio > 0 && post.devicePixelRatio > 0 && pre.devicePixelRatio !== post.devicePixelRatio) {
    return `DPR ${pre.devicePixelRatio} → ${post.devicePixelRatio}`;
  }

  return null;
}

async function contentBox(tabId: number): Promise<{ width: number; height: number } | null> {
  try {
    const metrics = await sendCommand<{
      cssContentSize?: { width?: number; height?: number };
    }>(tabId, "Page.getLayoutMetrics", {}, undefined, 5000);

    const box = metrics.cssContentSize;

    if (!box || typeof box.width !== "number" || typeof box.height !== "number") return null;

    if (box.width <= 0 || box.height <= 0) return null;

    return { width: box.width, height: box.height };
  } catch {
    return null;
  }
}

async function buildResult(opts: {
  tabId: number;
  dataUrl: string;
  source: ScreenshotResult["source"];
  preUrl: string;
  preViewport: ViewportMetrics;
  verifyForeground: boolean;
  onScreen: boolean;
  cssWidth: number;
  cssHeight: number;
  fullPage?: boolean;
  clip?: ScreenshotResult["clip"];
  scale?: "css" | "raw";
  documentId?: string;
  origin?: { x: number; y: number };
  scroll?: { x: number; y: number };
  density?: number;
}): Promise<ScreenshotResult> {
  const [pixels, post, viewport] = await Promise.all([
    pngPixels(opts.dataUrl),
    chrome.tabs.get(opts.tabId),
    queryViewport(opts.tabId),
  ]);

  if ((post.url ?? "") !== (opts.preUrl ?? "")) {
    throw new Error(
      `截图期间页面发生导航（前 ${opts.preUrl || "(未知)"} → 后 ${post.url || "(未知)"}），已丢弃本次截图，请重拍。`,
    );
  }

  if (opts.verifyForeground) {
    const [active] = await chrome.tabs.query({ active: true, windowId: post.windowId });

    if (active?.id !== opts.tabId) {
      throw new Error(
        `截图后活动页已切走（工作页 tab=${opts.tabId}，同窗口活动页 tab=${active?.id ?? "无"}），已丢弃本次图片，请切回工作页再试。`,
      );
    }
  }

  const mismatch = viewportMismatch(opts.preViewport, viewport);

  // WHY: 带 clip 的拍法会让浏览器自己收回双指放大，只有取现成画面时才能据此判断用户挪动过。
  if (opts.onScreen && (["pinch", "pinchX", "pinchY"] as const).some(key => viewport[key] !== opts.preViewport[key])) {
    throw new Error("截图期间用户缩放或挪动了放大的画面，已丢弃本次截图，请重拍。");
  }

  if (opts.documentId && viewport.documentId !== opts.documentId) {
    throw new Error("STALE_DOCUMENT: 截图期间文档被替换，已丢弃旧图，请重新观察。");
  }

  if (mismatch) {
    throw new Error(`截图期间视口变化（${mismatch}），已丢弃本次截图，请重拍。`);
  }

  if (opts.scroll && (viewport.scrollX !== opts.scroll.x || viewport.scrollY !== opts.scroll.y)) {
    throw new ScrollDriftError(viewport);
  }

  const slack = opts.source === "visible-tab" ? (opts.density ?? 0) + 1 : 1;

  if (opts.density && (Math.abs(pixels.width - opts.cssWidth * opts.density) > slack || Math.abs(pixels.height - opts.cssHeight * opts.density) > slack)) {
    throw new Error(`截图像素比例与捕获区域不符：${pixels.width}x${pixels.height}，不能按 ${opts.density} 像素/CSS 像素使用`);
  }

  const result: ScreenshotResult = {
    imageBase64: opts.dataUrl.replace(/^data:image\/png;base64,/, ""),
    mediaType: "image/png",
    width: pixels.width,
    height: pixels.height,
    pixelWidth: pixels.width,
    pixelHeight: pixels.height,
    cssWidth: opts.cssWidth > 0 ? opts.cssWidth : viewport.cssWidth,
    cssHeight: opts.cssHeight > 0 ? opts.cssHeight : viewport.cssHeight,
    devicePixelRatio: viewport.devicePixelRatio > 0 ? viewport.devicePixelRatio : opts.preViewport.devicePixelRatio,
    tabId: opts.tabId,
    url: post.url ?? "",
    title: post.title ?? "",
    capturedAt: Date.now(),
    source: opts.source,
    coordinates: opts.density && opts.origin && opts.scroll ? {
      origin: opts.origin, scroll: opts.scroll,
      viewport: { width: viewport.cssWidth, height: viewport.cssHeight },
      pixelsPerCssPixel: opts.density, space: "document",
    } : null,
  };

  if (opts.fullPage) result.fullPage = true;

  if (opts.clip) result.clip = opts.clip;

  if (opts.scale) result.scale = opts.scale;

  if (opts.documentId) result.documentId = opts.documentId;

  return result;
}

async function visibleFallback(tab: chrome.tabs.Tab, cdpError: unknown): Promise<string> {
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });

  if (active?.id !== tab.id) {
    throw new Error(
      `工作页截图失败且工作页当前不在前台，已拒绝可见捕获回退（工作页 tab=${tab.id}，同窗口活动页 tab=${active?.id ?? "无"}），未返回其他页面图片。助手不能把工作页切到前台，请改用 snapshot 读取工作页内容。CDP 错误：${oneLine(cdpError)}`,
    );
  }

  return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
}

function assertValidClip(clip: { x: number; y: number; width: number; height: number; scale?: number }): void {
  if (
    !Number.isFinite(clip.x) ||
    !Number.isFinite(clip.y) ||
    !Number.isFinite(clip.width) ||
    !Number.isFinite(clip.height) ||
    clip.width <= 0 || clip.height <= 0 || clip.x < 0 || clip.y < 0 ||
    (clip.scale !== undefined && (!Number.isFinite(clip.scale) || clip.scale <= 0 || clip.scale > 4))
  ) {
    throw new Error("INVALID_ARGUMENT: screenshot.clip 需要有限正数 width/height 与有限 x/y（CSS 像素）");
  }
}

function planCapture(view: ViewportMetrics, region: CaptureRegion, density: number, clipScale: number, zoom: number): { onScreen: boolean; params: Record<string, unknown>; finish: (dataUrl: string) => Promise<string> } {
  const zoomed = { x: region.x * zoom, y: region.y * zoom, width: region.width * zoom, height: region.height * zoom };
  const zoomedDensity = density / zoom;
  const fractional = Object.values(zoomed).some(value => !Number.isInteger(value));

  const captured = fractional ? {
    x: Math.floor(zoomed.x), y: Math.floor(zoomed.y),
    width: Math.ceil(zoomed.x + zoomed.width) - Math.floor(zoomed.x),
    height: Math.ceil(zoomed.y + zoomed.height) - Math.floor(zoomed.y),
  } : zoomed;

  if (captured.width * captured.height * zoomedDensity ** 2 > 100_000_000 || Math.max(captured.width, captured.height) * zoomedDensity > 32768) {
    throw new Error("截图区域超过图像预算；请使用较小 clip，不返回截断或占位图。");
  }

  const shown = shownRegion(view);
  const shownDensity = view.devicePixelRatio * view.pinch;

  // WHY: 带 clip 时浏览器会把用户眼前的网页临时改成截图大小，拍完才改回来，窗口里露出大片空白，网页也会收到尺寸变化。
  // 看得到的内容直接取现成画面自己裁；屏幕外的内容没画出来，只有带 clip 才能拍对。
  // 滚动条占掉的地方不是网页内容；网页报的尺寸会取整，留一个 CSS 像素的余地。
  if (density <= shownDensity && insideRegion(shown, region) && (insideRegion(region, shown) || insideRegion(contentRegion(view), region, 1))) {
    // WHY: innerWidth 舍掉了零头，乘回像素比后最多差一个 CSS 像素。
    return { onScreen: true, params: {}, finish: dataUrl => cropRegion(dataUrl, shown, region, shownDensity, density, shownDensity + 1) };
  }

  return {
    onScreen: false,
    params: { clip: { ...captured, scale: clipScale }, captureBeyondViewport: true },
    finish: async dataUrl => fractional ? cropRegion(dataUrl, captured, zoomed, zoomedDensity) : dataUrl,
  };
}

export async function screenshot(
  params: ToolContract["screenshot"]["params"] = {},
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: DispatchGuard,
): Promise<ScreenshotResult> {
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");

  if (params.scale !== undefined && params.scale !== "css" && params.scale !== "raw") throw new Error("INVALID_ARGUMENT: screenshot.scale must be css or raw");
  let scaleMode: "css" | "raw" = params.scale === "raw" ? "raw" : "css";

  let clip = params.clip;
  let fullPage = params.fullPage === true;

  if (clip) {
    assertValidClip(clip);
    fullPage = false;
  }

  const [pre, preViewport, zoomValue, fullBox] = await Promise.all([
    chrome.tabs.get(tab.id),
    queryViewport(tab.id),
    chrome.tabs.getZoom(tab.id).catch(() => 1),
    fullPage ? contentBox(tab.id) : Promise.resolve(null),
  ]);

  if (fullPage) {
    if (!fullBox) throw new Error("无法读取全页内容尺寸，fullPage 截图未执行。");
    clip = { x: 0, y: 0, width: fullBox.width, height: fullBox.height };
  }

  const captureOnce = async (activeViewport: ViewportMetrics & { documentId?: string }): Promise<ScreenshotResult> => {
    const dpr = activeViewport.devicePixelRatio;
    let attemptScaleMode = scaleMode;

    if (!dpr || !activeViewport.cssWidth || !activeViewport.cssHeight) {
      if (clip) throw new Error("截图区域/DPR 无法核对，局部或全页截图未执行。");
      attemptScaleMode = "raw";
    }

    const region = clip ?? (activeViewport.cssWidth && activeViewport.cssHeight ? shownRegion(activeViewport) : undefined);

    const clipScale =
      clip?.scale !== undefined
        ? clip.scale
        : attemptScaleMode === "css"
          ? 1 / dpr
          : 1;

    const density = dpr > 0 ? dpr * clipScale : undefined;
    const plan = region && density ? planCapture(activeViewport, region, density, clipScale, zoomValue) : null;

    const cssWidth = region?.width ?? activeViewport.cssWidth;
    const cssHeight = region?.height ?? activeViewport.cssHeight;

    let dataUrl: string;
    let source: ScreenshotResult["source"];

    try {
      const captured = await sendCommand<{ data?: string }>(tab.id!, "Page.captureScreenshot", { format: "png", fromSurface: true, optimizeForSpeed: true, ...plan?.params }, undefined, 10_000);

      if (!captured.data) throw new Error("Page.captureScreenshot 返回空数据");
      dataUrl = `data:image/png;base64,${captured.data}`;
      source = "cdp";

      if (plan) dataUrl = await plan.finish(dataUrl);
    } catch (e) {
      if (clip || fullPage) throw new Error(`局部/全页截图失败（${oneLine(e)}）`);
      dataUrl = await visibleFallback(tab, e);
      source = "visible-tab";
      attemptScaleMode = "raw";
    }

    return await buildResult({
      tabId: tab.id!, dataUrl, source, preUrl: pre.url ?? "", preViewport: activeViewport,
      verifyForeground: source === "visible-tab", onScreen: source === "visible-tab" || plan?.onScreen === true, cssWidth, cssHeight,
      fullPage: fullPage || undefined, clip: params.clip, scale: params.clip?.scale !== undefined ? undefined : attemptScaleMode,
      documentId: preViewport.documentId ?? activeViewport.documentId,
      origin: region ? { x: region.x, y: region.y } : undefined,
      scroll: region ? { x: activeViewport.scrollX, y: activeViewport.scrollY } : undefined,
      density: source === "visible-tab" ? (dpr * activeViewport.pinch || undefined) : density,
    });
  };

  let curtainDispatched = false;
  holdAttach(tab.id);

  try {
    await curtain(tab.id, true, beforeDispatch, () => { curtainDispatched = true; }, params.keepMarks === true);

    try {
      return await captureOnce(preViewport);
    } catch (error) {
      if (!(error instanceof ScrollDriftError)) throw error;
      // WHY: 平滑滚动惯性未稳时会触发一次位移；内部短等 1–2 帧自稳（上限 350ms）后重采一次，仅二次仍变动才报错。
      const settled = await waitForScrollSettle(tab.id, error.postViewport, preViewport.documentId);
      return await captureOnce(settled);
    } finally {
      await curtain(tab.id, false);
    }
  } catch (error) {
    if (curtainDispatched) throw Object.assign(error instanceof Error ? error : new Error(String(error)), {executionFact: "unknown"});
    throw error;
  } finally {
    releaseAttachHold(tab.id);
  }
}
