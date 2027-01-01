import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { isRestrictedPage, RestrictedPageError } from "../../../../shared/restricted-page.js";
import { parseTarget as sharedParseTarget, resolveArgs, resolveTargetSelector } from "../../shared/target.js";
import { axBackendNodeFor, isAxRef, snapshotRefKind } from "../axstate.js";
import { sendCommand } from "../debugger.js";
import { isolatedReadContext } from "../isolated-read-context.js";
import { assertNoPendingDialog } from "../page-events.js";
import { resolveReadableTab } from "../state.js";
import { withTimeout } from "../timeout.js";

export type VideoKeyframesParams = ToolContract["video_keyframes"]["params"];
export type VideoKeyframesResult = ToolContract["video_keyframes"]["data"];

export const VIDEO_KEYFRAMES_DEFAULT_COUNT = 6;
export const VIDEO_KEYFRAMES_MIN_COUNT = 1;
export const VIDEO_KEYFRAMES_MAX_COUNT = 9;
export const VIDEO_KEYFRAMES_DEFAULT_WINDOW_SEC = 10;
export const VIDEO_KEYFRAMES_SHORT_VIDEO_SEC = 30;
export const VIDEO_KEYFRAMES_MAX_TILE_EDGE = 480;
export const VIDEO_KEYFRAMES_SEEK_TIMEOUT_MS = 2_500;
const CONTACT_SHEET_GAP = 4;

export interface KeyframePlanInput {
  startSec?: number;
  endSec?: number;
  count?: number;
  currentTime: number;
  duration: number | null;
}

export interface KeyframePlan {
  startSec: number;
  endSec: number;
  count: number;
  timestamps: number[];
}

export interface ContactSheetLayout {
  cols: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  sheetWidth: number;
  sheetHeight: number;
  gap: number;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function formatKeyframeTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const tenths = Math.round(safe * 10);
  const frac = tenths % 10;
  const totalSec = Math.floor(tenths / 10);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}.${frac}` : `${mm}:${ss}.${frac}`;
}

export function planKeyframeTimestamps(input: KeyframePlanInput): KeyframePlan {
  const rawCount = input.count === undefined ? VIDEO_KEYFRAMES_DEFAULT_COUNT : Math.round(input.count);
  const count = Math.max(VIDEO_KEYFRAMES_MIN_COUNT, Math.min(VIDEO_KEYFRAMES_MAX_COUNT, rawCount));
  const current = Number.isFinite(input.currentTime) && input.currentTime > 0 ? input.currentTime : 0;
  const duration = input.duration !== null && Number.isFinite(input.duration) && input.duration > 0 ? input.duration : null;

  const clampTime = (value: number): number => {
    const nonNegative = value > 0 ? value : 0;
    return duration !== null ? Math.min(duration, nonNegative) : nonNegative;
  };

  let start: number;
  let end: number;

  if (input.startSec !== undefined && input.endSec !== undefined) {
    start = clampTime(input.startSec);
    end = clampTime(input.endSec);
    if (start > end) [start, end] = [end, start];
  } else if (input.startSec !== undefined) {
    start = clampTime(input.startSec);
    end = duration !== null ? Math.min(duration, start + VIDEO_KEYFRAMES_DEFAULT_WINDOW_SEC) : start;
  } else if (input.endSec !== undefined) {
    end = clampTime(input.endSec);
    start = Math.max(0, end - VIDEO_KEYFRAMES_DEFAULT_WINDOW_SEC);
  } else if (duration !== null) {
    if (duration <= VIDEO_KEYFRAMES_SHORT_VIDEO_SEC) {
      start = 0;
      end = duration;
    } else {
      start = clampTime(Math.min(current, Math.max(0, duration - VIDEO_KEYFRAMES_DEFAULT_WINDOW_SEC)));
      end = Math.min(duration, start + VIDEO_KEYFRAMES_DEFAULT_WINDOW_SEC);
    }
  } else {
    start = current;
    end = current;
  }

  start = roundMs(start);
  end = roundMs(end);

  if (count === 1 || end - start < 0.001) {
    return { startSec: start, endSec: end, count: 1, timestamps: [start] };
  }

  const timestamps: number[] = [];
  for (let i = 0; i < count; i += 1) {
    timestamps.push(roundMs(start + ((end - start) * i) / (count - 1)));
  }

  return { startSec: start, endSec: end, count, timestamps };
}

export function contactSheetLayout(frameCount: number, videoWidth: number, videoHeight: number): ContactSheetLayout {
  const safeCount = Math.max(1, Math.min(VIDEO_KEYFRAMES_MAX_COUNT, Math.round(frameCount)));
  const cols = safeCount <= 3 ? safeCount : safeCount === 4 ? 2 : 3;
  const rows = Math.ceil(safeCount / cols);
  const srcWidth = videoWidth > 0 ? videoWidth : 16;
  const srcHeight = videoHeight > 0 ? videoHeight : 9;
  const scale = Math.min(1, VIDEO_KEYFRAMES_MAX_TILE_EDGE / Math.max(srcWidth, srcHeight));
  const tileWidth = Math.max(64, Math.round(srcWidth * scale));
  const tileHeight = Math.max(64, Math.round(srcHeight * scale));
  const gap = CONTACT_SHEET_GAP;
  return {
    cols,
    rows,
    tileWidth,
    tileHeight,
    sheetWidth: cols * tileWidth + (cols + 1) * gap,
    sheetHeight: rows * tileHeight + (rows + 1) * gap,
    gap,
  };
}

export interface InPageSampleOptions {
  startSec?: number;
  endSec?: number;
  count?: number;
  seekTimeoutMs?: number;
  domRef?: number;
  createCanvas?: (width: number, height: number) => HTMLCanvasElement;
}

export interface InPageSampleData {
  videoCount: number;
  currentTime: number;
  duration: number | null;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  range: { startSec: number; endSec: number };
  timestamps: number[];
  grid: { cols: number; rows: number; tileWidth: number; tileHeight: number };
  imageBase64?: string;
  mediaType?: "image/jpeg" | "image/webp";
  width?: number;
  height?: number;
  tainted?: true;
  degradedReason?: string;
  note?: string;
}

export type InPageSampleReply = { ok: true; data: InPageSampleData } | { ok: false; error: string };

// WHY: 该函数会被序列化注入到目标网页执行，必须完全自包含、不引用外部模块作用域变量或辅助函数。
export async function sampleVideoKeyframesInPage(
  supplied: Element | null,
  options: InPageSampleOptions = {},
): Promise<InPageSampleReply> {
  const DEFAULT_COUNT = 6;
  const MAX_COUNT = 9;
  const DEFAULT_WINDOW = 10;
  const SHORT_VIDEO = 30;
  const MAX_TILE_EDGE = 480;
  const GAP = 4;
  const seekTimeoutMs = typeof options.seekTimeoutMs === "number" && options.seekTimeoutMs > 0 ? options.seekTimeoutMs : 2_500;

  const roundMsLocal = (value: number): number => Math.round(value * 1000) / 1000;

  const fmtTime = (seconds: number): string => {
    const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const tenths = Math.round(safe * 10);
    const frac = tenths % 10;
    const totalSec = Math.floor(tenths / 10);
    const secs = totalSec % 60;
    const totalMin = Math.floor(totalSec / 60);
    const mins = totalMin % 60;
    const hours = Math.floor(totalMin / 60);
    const mm = String(mins).padStart(2, "0");
    const ss = String(secs).padStart(2, "0");
    return hours > 0 ? `${hours}:${mm}:${ss}.${frac}` : `${mm}:${ss}.${frac}`;
  };

  const isTaintError = (error: unknown): boolean => {
    if (!error || typeof error !== "object") return false;
    const name = "name" in error ? String((error as { name?: unknown }).name ?? "") : "";
    const message = "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
    return name === "SecurityError" || /securityerror|tainted|cross-origin/i.test(message);
  };

  const collectVideos = (): HTMLVideoElement[] => {
    const out: HTMLVideoElement[] = [];
    const visitedDocs = new Set<Document>();
    const walkRoot = (root: Document | ShadowRoot): void => {
      const found = root.querySelectorAll("video");
      for (let i = 0; i < found.length; i += 1) out.push(found[i] as HTMLVideoElement);
      const all = root.querySelectorAll("*");
      for (let i = 0; i < all.length; i += 1) {
        const el = all[i]!;
        if (el.shadowRoot) walkRoot(el.shadowRoot);
        if (el.tagName === "IFRAME") {
          try {
            const child = (el as HTMLIFrameElement).contentDocument;
            if (child && !visitedDocs.has(child)) {
              visitedDocs.add(child);
              walkRoot(child);
            }
          } catch {
          }
        }
      }
    };
    if (typeof document !== "undefined") {
      visitedDocs.add(document);
      walkRoot(document);
    }
    return out;
  };

  const pickVideo = (videos: HTMLVideoElement[]): HTMLVideoElement | null => {
    let best: HTMLVideoElement | null = null;
    let bestScore = -1;
    const vw = typeof innerWidth === "number" ? innerWidth : 1280;
    const vh = typeof innerHeight === "number" ? innerHeight : 800;
    for (const v of videos) {
      const rect = typeof v.getBoundingClientRect === "function" ? v.getBoundingClientRect() : { width: v.videoWidth || 0, height: v.videoHeight || 0, left: 0, top: 0, right: 0, bottom: 0 };
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const inView = rect.right > 0 && rect.bottom > 0 && rect.left < vw && rect.top < vh;
      let score = area;
      if (inView && area > 0) score += 1_000_000;
      if ((v.videoWidth || 0) > 0 && (v.videoHeight || 0) > 0) score += 500_000;
      if (!v.paused && !v.ended) score += 300_000;
      if (Number.isFinite(v.duration) && v.duration > 0) score += 100_000;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  };

  const resolveFromNode = (node: Element | null | undefined): HTMLVideoElement | null => {
    if (!node) return null;
    if (String(node.tagName || "").toLowerCase() === "video") return node as HTMLVideoElement;
    const child = typeof node.querySelector === "function" ? node.querySelector("video") : null;
    if (child) return child as HTMLVideoElement;
    const shadowChild = node.shadowRoot ? node.shadowRoot.querySelector("video") : null;
    if (shadowChild) return shadowChild as HTMLVideoElement;
    const ancestor = typeof node.closest === "function" ? node.closest("video") : null;
    return ancestor ? (ancestor as HTMLVideoElement) : null;
  };

  const buildPlan = (current: number, duration: number | null) => {
    const rawCount = options.count === undefined ? DEFAULT_COUNT : Math.round(options.count);
    const count = Math.max(1, Math.min(MAX_COUNT, rawCount));
    const clampTime = (value: number): number => {
      const nonNeg = value > 0 ? value : 0;
      return duration !== null ? Math.min(duration, nonNeg) : nonNeg;
    };
    let start: number;
    let end: number;
    if (options.startSec !== undefined && options.endSec !== undefined) {
      start = clampTime(options.startSec);
      end = clampTime(options.endSec);
      if (start > end) [start, end] = [end, start];
    } else if (options.startSec !== undefined) {
      start = clampTime(options.startSec);
      end = duration !== null ? Math.min(duration, start + DEFAULT_WINDOW) : start;
    } else if (options.endSec !== undefined) {
      end = clampTime(options.endSec);
      start = Math.max(0, end - DEFAULT_WINDOW);
    } else if (duration !== null) {
      if (duration <= SHORT_VIDEO) {
        start = 0;
        end = duration;
      } else {
        start = clampTime(Math.min(current, Math.max(0, duration - DEFAULT_WINDOW)));
        end = Math.min(duration, start + DEFAULT_WINDOW);
      }
    } else {
      start = current;
      end = current;
    }
    start = roundMsLocal(start);
    end = roundMsLocal(end);
    if (count === 1 || end - start < 0.001) return { startSec: start, endSec: end, timestamps: [start] };
    const timestamps: number[] = [];
    for (let i = 0; i < count; i += 1) {
      timestamps.push(roundMsLocal(start + ((end - start) * i) / (count - 1)));
    }
    return { startSec: start, endSec: end, timestamps };
  };

  const buildLayout = (frameCount: number, videoWidth: number, videoHeight: number) => {
    const safeCount = Math.max(1, Math.min(MAX_COUNT, frameCount));
    const cols = safeCount <= 3 ? safeCount : safeCount === 4 ? 2 : 3;
    const rows = Math.ceil(safeCount / cols);
    const srcW = videoWidth > 0 ? videoWidth : 16;
    const srcH = videoHeight > 0 ? videoHeight : 9;
    const scale = Math.min(1, MAX_TILE_EDGE / Math.max(srcW, srcH));
    const tileWidth = Math.max(64, Math.round(srcW * scale));
    const tileHeight = Math.max(64, Math.round(srcH * scale));
    return {
      cols,
      rows,
      tileWidth,
      tileHeight,
      sheetWidth: cols * tileWidth + (cols + 1) * GAP,
      sheetHeight: rows * tileHeight + (rows + 1) * GAP,
    };
  };

  const waitFrame = (maxMs = 60): Promise<void> => new Promise<void>(resolve => {
    if (typeof requestAnimationFrame !== "function") {
      resolve();
      return;
    }
    let settled = false;
    let rafId = 0;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      resolve();
    };
    const timer = setTimeout(done, maxMs);
    rafId = requestAnimationFrame(done);
  });

  const seekTo = async (
    video: HTMLVideoElement,
    targetSec: number,
    duration: number | null,
    limitMs: number,
    avoidEof = true,
  ): Promise<{ ok: boolean; time: number; reason?: "timeout" | "error" | "not_ready" }> => {
    const seekTarget = avoidEof && duration !== null && duration > 0.05 && targetSec >= duration - 0.01 ? Math.max(0, duration - 0.02) : Math.max(0, targetSec);
    const ready = typeof video.readyState === "number" ? video.readyState : 4;
    if (Math.abs((video.currentTime || 0) - seekTarget) < 0.015 && ready >= 2 && !video.seeking) {
      await waitFrame(Math.min(60, limitMs));
      const finalReady = typeof video.readyState === "number" ? video.readyState : 4;
      const ok = !video.seeking && finalReady >= 2;
      return { ok, time: roundMsLocal(Number.isFinite(video.currentTime) ? video.currentTime : seekTarget), ...(ok ? {} : { reason: video.seeking ? "timeout" : "not_ready" }) };
    }

    const outcome = await new Promise<"seeked" | "error" | "timeout">(resolve => {
      let settled = false;
      const finish = (result: "seeked" | "error" | "timeout") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener?.("seeked", onSeeked);
        video.removeEventListener?.("error", onError);
        resolve(result);
      };
      const onSeeked = () => finish("seeked");
      const onError = () => finish("error");
      const timer = setTimeout(() => finish("timeout"), limitMs);
      video.addEventListener?.("seeked", onSeeked, { once: true });
      video.addEventListener?.("error", onError, { once: true });
      try {
        video.currentTime = seekTarget;
      } catch {
        finish("error");
      }
    });

    if (outcome !== "seeked") {
      return { ok: false, time: roundMsLocal(Number.isFinite(video.currentTime) ? video.currentTime : seekTarget), reason: outcome };
    }

    if (typeof video.readyState === "number" && video.readyState < 2) {
      await new Promise<void>(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          video.removeEventListener?.("loadeddata", done);
          video.removeEventListener?.("canplay", done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(400, limitMs));
        video.addEventListener?.("loadeddata", done, { once: true });
        video.addEventListener?.("canplay", done, { once: true });
      });
    }

    await waitFrame(Math.min(60, limitMs));
    const finalReady = typeof video.readyState === "number" ? video.readyState : 4;
    const stillSeeking = Boolean(video.seeking);
    const ok = !stillSeeking && finalReady >= 2;
    return {
      ok,
      time: roundMsLocal(Number.isFinite(video.currentTime) ? video.currentTime : seekTarget),
      ...(ok ? {} : { reason: stillSeeking ? "timeout" : "not_ready" }),
    };
  };

  const drawBadge = (ctx: CanvasRenderingContext2D, x: number, y: number, tileWidth: number, label: string): void => {
    const fontSize = Math.max(12, Math.min(18, Math.round(tileWidth / 22)));
    const padX = Math.round(fontSize * 0.45);
    const padY = Math.round(fontSize * 0.25);
    ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const measured = typeof ctx.measureText === "function" ? ctx.measureText(label).width : label.length * fontSize * 0.62;
    const boxW = Math.min(tileWidth - 8, Math.ceil(measured + padX * 2));
    const boxH = fontSize + padY * 2;
    ctx.fillStyle = "rgba(0, 0, 0, 0.78)";
    ctx.fillRect(x + 6, y + 6, boxW, boxH);
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "top";
    ctx.fillText(label, x + 6 + padX, y + 6 + padY);
  };

  const exportSheet = (canvas: HTMLCanvasElement): { imageBase64: string; mediaType: "image/webp" | "image/jpeg" } => {
    const webp = canvas.toDataURL("image/webp", 0.82);
    if (webp.startsWith("data:image/webp;base64,")) {
      return { imageBase64: webp.slice("data:image/webp;base64,".length), mediaType: "image/webp" };
    }
    const jpeg = canvas.toDataURL("image/jpeg", 0.85);
    const comma = jpeg.indexOf(",");
    return { imageBase64: comma >= 0 ? jpeg.slice(comma + 1) : jpeg, mediaType: "image/jpeg" };
  };

  let targetVideo: HTMLVideoElement | null = null;
  let videoCount = 0;

  if (supplied) {
    targetVideo = resolveFromNode(supplied);
    videoCount = targetVideo ? 1 : 0;
    if (!targetVideo) return { ok: false, error: "NOT_FOUND: 指定目标不是 <video> 元素，内部也未包含 <video>。" };
  } else if (options.domRef !== undefined) {
    const refNode = (globalThis as { __sideagent?: { refs?: Map<number, Element> } }).__sideagent?.refs?.get(options.domRef);
    if (!refNode || !refNode.isConnected) return { ok: false, error: `IDENTITY_CHANGED: ref @${options.domRef} 已过期；请重新 snapshot。` };
    targetVideo = resolveFromNode(refNode);
    videoCount = targetVideo ? 1 : 0;
    if (!targetVideo) return { ok: false, error: `NOT_FOUND: ref @${options.domRef} 不是 <video> 元素，内部也未包含 <video>。` };
  } else {
    const videos = collectVideos();
    videoCount = videos.length;
    targetVideo = pickVideo(videos);
    if (!targetVideo) {
      return { ok: false, error: "NOT_FOUND: 当前页面未找到 <video> 元素；如果视频在跨域 iframe 中，请切到视频源页或用 screenshot 观察。" };
    }
  }

  const origTime = Number.isFinite(targetVideo.currentTime) && targetVideo.currentTime > 0 ? roundMsLocal(targetVideo.currentTime) : 0;
  const origPaused = Boolean(targetVideo.paused);
  const origRate = Number.isFinite(targetVideo.playbackRate) && targetVideo.playbackRate > 0 ? targetVideo.playbackRate : 1;
  const rawDuration = targetVideo.duration;
  const duration = typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0 ? roundMsLocal(rawDuration) : null;
  const videoWidth = Number(targetVideo.videoWidth) || 0;
  const videoHeight = Number(targetVideo.videoHeight) || 0;
  const plan = buildPlan(origTime, duration);
  const layout = buildLayout(plan.timestamps.length, videoWidth, videoHeight);
  const grid = { cols: layout.cols, rows: layout.rows, tileWidth: layout.tileWidth, tileHeight: layout.tileHeight };
  const range = { startSec: plan.startSec, endSec: plan.endSec };

  if (videoWidth <= 0 || videoHeight <= 0) {
    return {
      ok: true,
      data: {
        videoCount,
        currentTime: origTime,
        duration,
        paused: origPaused,
        videoWidth,
        videoHeight,
        range,
        timestamps: plan.timestamps,
        grid,
        degradedReason: "no_video_frame",
        note: "视频尚未解码出可见画面（videoWidth/videoHeight 为 0），已返回精确时间轴元信息；请等待视频加载画面后再采样，或改用 screenshot / video_captions。",
      },
    };
  }

  const taintedReply = (): InPageSampleReply => ({
    ok: true,
    data: {
      videoCount,
      currentTime: origTime,
      duration,
      paused: origPaused,
      videoWidth,
      videoHeight,
      range,
      timestamps: plan.timestamps,
      grid,
      tainted: true,
      degradedReason: "cross_origin_tainted",
      note: "该视频流来自跨域源且未开启 CORS，画布像素读取被浏览器安全策略拦截（SecurityError）；已恢复原播放进度并返回精确时间轴元信息，建议改用 screenshot 在关键时间点截屏或使用 video_captions。",
    },
  });

  try {
    if (!origPaused) targetVideo.pause?.();
    const canvas = options.createCanvas ? options.createCanvas(layout.sheetWidth, layout.sheetHeight) : document.createElement("canvas");
    canvas.width = layout.sheetWidth;
    canvas.height = layout.sheetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ok: false, error: "Canvas 2D 上下文不可用，无法拼接关键帧。" };

    ctx.fillStyle = "#111111";
    ctx.fillRect(0, 0, layout.sheetWidth, layout.sheetHeight);

    const actualTimestamps: number[] = [];
    const skippedTimestamps: number[] = [];
    let verifiedDrawCount = 0;
    for (let i = 0; i < plan.timestamps.length; i += 1) {
      const requested = plan.timestamps[i]!;
      const seek = await seekTo(targetVideo, requested, duration, seekTimeoutMs);
      if (!seek.ok) {
        skippedTimestamps.push(requested);
        continue;
      }
      const slot = verifiedDrawCount;
      const col = slot % layout.cols;
      const row = Math.floor(slot / layout.cols);
      const x = GAP + col * (layout.tileWidth + GAP);
      const y = GAP + row * (layout.tileHeight + GAP);

      try {
        ctx.drawImage(targetVideo, x, y, layout.tileWidth, layout.tileHeight);
        // WHY: 首帧落盘前立即探测画布是否因跨域视频被污染，命中 SecurityError 时立刻中止后续无谓 seek 并优雅降级。
        if (verifiedDrawCount === 0 && typeof ctx.getImageData === "function") ctx.getImageData(x, y, 1, 1);
      } catch (error) {
        if (isTaintError(error)) return taintedReply();
        throw error;
      }

      verifiedDrawCount += 1;
      actualTimestamps.push(seek.time);
      drawBadge(ctx, x, y, layout.tileWidth, `#${verifiedDrawCount} ${fmtTime(seek.time)}`);
    }

    if (actualTimestamps.length === 0) {
      return {
        ok: true,
        data: {
          videoCount,
          currentTime: origTime,
          duration,
          paused: origPaused,
          videoWidth,
          videoHeight,
          range,
          timestamps: [],
          grid,
          degradedReason: "seek_failed",
          note: `目标时间区间（${skippedTimestamps.map(fmtTime).join(", ")}）均未完成定位解码（seek 超时或出错），未返回旧帧拼图；已恢复原播放状态，建议先缓冲视频或改用 screenshot。`,
        },
      };
    }

    let encoded: { imageBase64: string; mediaType: "image/webp" | "image/jpeg" };
    try {
      encoded = exportSheet(canvas);
    } catch (error) {
      if (isTaintError(error)) return taintedReply();
      throw error;
    }

    return {
      ok: true,
      data: {
        videoCount,
        currentTime: origTime,
        duration,
        paused: origPaused,
        videoWidth,
        videoHeight,
        range,
        timestamps: actualTimestamps,
        grid,
        imageBase64: encoded.imageBase64,
        mediaType: encoded.mediaType,
        width: layout.sheetWidth,
        height: layout.sheetHeight,
        ...(skippedTimestamps.length ? { note: `已跳过未完成定位解码的时间点：${skippedTimestamps.map(fmtTime).join(", ")}。` } : {}),
      },
    };
  } finally {
    try {
      targetVideo.playbackRate = origRate;
      if (Math.abs((targetVideo.currentTime || 0) - origTime) > 0.015) {
        await seekTo(targetVideo, origTime, duration, Math.min(1_000, seekTimeoutMs), false);
      }
      if (!origPaused) {
        await Promise.resolve(targetVideo.play?.()).catch(() => {});
      } else if (!targetVideo.paused) {
        targetVideo.pause?.();
      }
    } catch {
    }
  }
}

function parseVideoTarget(raw: string): { kind: "ref"; ref: number } | { kind: "selector"; selectorKind: string; selector: string } {
  const trimmed = raw.trim();
  const refMatch = /^@e?(\d+)$/i.exec(trimmed);
  if (refMatch) {
    const n = Number(refMatch[1]);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`INVALID_ARGUMENT: 无效的视频目标 ${raw}`);
    return { kind: "ref", ref: n };
  }
  const parsed = sharedParseTarget(trimmed);
  if (!parsed || parsed.kind === "ref") throw new Error(`INVALID_ARGUMENT: 无效的视频目标 ${raw}`);
  const args = resolveArgs(parsed);
  return { kind: "selector", selectorKind: args.kind, selector: args.selector };
}

function assertFiniteOptional(value: number | undefined, name: string): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new Error(`INVALID_ARGUMENT: video_keyframes.${name} 必须是有限数字`);
  }
}

async function sampleObjectNode(tabId: number, objectId: string, options: InPageSampleOptions): Promise<InPageSampleData> {
  const { result, exceptionDetails } = await sendCommand<{
    result?: { value?: InPageSampleReply };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: `function() { return (${sampleVideoKeyframesInPage.toString()})(this, ${JSON.stringify(options)}); }`,
    awaitPromise: true,
    returnByValue: true,
  }, undefined, 35_000);

  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text ?? "视频关键帧采样脚本执行失败");
  }
  const reply = result?.value;
  if (!reply) throw new Error("视频关键帧采样未返回结果");
  if (!reply.ok) throw new Error(reply.error);
  return reply.data;
}

async function runInTab(tabId: number, target: string | undefined, options: InPageSampleOptions): Promise<InPageSampleData> {
  if (!target) {
    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: sampleVideoKeyframesInPage,
        args: [null, options],
      }),
      35_000,
      "视频关键帧采样超时",
    );
    const reply = results[0]?.result as InPageSampleReply | undefined;
    if (!reply) throw new Error("视频关键帧采样未返回结果");
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  }

  const parsed = parseVideoTarget(target);
  if (parsed.kind === "ref") {
    if (isAxRef(tabId, parsed.ref)) {
      const backendNodeId = axBackendNodeFor(tabId, parsed.ref);
      if (backendNodeId == null) throw new Error(`IDENTITY_CHANGED: ref @${parsed.ref} 已过期；请重新 snapshot。`);
      const resolved = await sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId });
      const objectId = resolved.object?.objectId;
      if (!objectId) throw new Error(`IDENTITY_CHANGED: ref @${parsed.ref} 无法解析为页面节点；请重新 snapshot。`);
      try {
        return await sampleObjectNode(tabId, objectId, options);
      } finally {
        await sendCommand(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
      }
    }
    if (snapshotRefKind(tabId) !== "dom") {
      throw new Error(`IDENTITY_CHANGED: ref @${parsed.ref} 已过期或不属于当前 snapshot；请重新 snapshot。`);
    }
    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: sampleVideoKeyframesInPage,
        args: [null, { ...options, domRef: parsed.ref }],
      }),
      35_000,
      "视频关键帧采样超时",
    );
    const reply = results[0]?.result as InPageSampleReply | undefined;
    if (!reply) throw new Error("视频关键帧采样未返回结果");
    if (!reply.ok) throw new Error(reply.error);
    return reply.data;
  }

  const contextId = await isolatedReadContext(tabId);
  const expression = `(${resolveTargetSelector.toString()})(${JSON.stringify(parsed.selectorKind)}, ${JSON.stringify(parsed.selector)}, undefined, false)`;
  const evaluated = await sendCommand<{
    result?: { objectId?: string };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(tabId, "Runtime.evaluate", { expression, returnByValue: false, contextId });

  if (evaluated.exceptionDetails) {
    throw new Error(evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text ?? "视频目标解析失败");
  }
  const objectId = evaluated.result?.objectId;
  if (!objectId) throw new Error(`NOT_FOUND: 未找到视频目标 ${target}`);
  try {
    return await sampleObjectNode(tabId, objectId, options);
  } finally {
    await sendCommand(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

export async function videoKeyframes(
  params: VideoKeyframesParams = {},
  sessionId: string = LEAD_SESSION_ID,
): Promise<VideoKeyframesResult> {
  assertFiniteOptional(params.startSec, "startSec");
  assertFiniteOptional(params.endSec, "endSec");
  assertFiniteOptional(params.count, "count");

  const tab = await resolveReadableTab(params.tabId, sessionId);
  if (tab.id == null) throw new Error("工作标签页无效");
  if (isRestrictedPage(tab.url)) throw new RestrictedPageError(tab.id, tab.url ?? "");
  assertNoPendingDialog(tab.id);

  const preUrl = tab.url ?? "";
  const sampleOptions: InPageSampleOptions = {
    ...(params.startSec !== undefined ? { startSec: params.startSec } : {}),
    ...(params.endSec !== undefined ? { endSec: params.endSec } : {}),
    ...(params.count !== undefined ? { count: params.count } : {}),
    seekTimeoutMs: VIDEO_KEYFRAMES_SEEK_TIMEOUT_MS,
  };

  const sampled = await runInTab(tab.id, params.target, sampleOptions);
  const post = await chrome.tabs.get(tab.id);
  if ((post.url ?? "") !== preUrl) {
    throw new Error(`采样期间页面发生导航（前 ${preUrl || "(未知)"} → 后 ${post.url || "(未知)"}），已丢弃本次采样，请重试。`);
  }

  return {
    tabId: tab.id,
    url: post.url ?? "",
    title: post.title ?? "",
    ...sampled,
  };
}
