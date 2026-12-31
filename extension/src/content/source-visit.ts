import { activeVisit, SOURCE_VISIT_TTL, wallTime, type SourcePage, type VisitResult } from "../shared/source-visit.js";
import { inputSince } from "./source-input.js";
import { sourceInView } from "./source-scroll.js";

let revokedThrough = -Infinity;
let writtenFragment: { id: string; from: string; to: string; entry?: string; at: number } | undefined;
const entryId = () => window.navigation?.currentEntry?.id;

export function revokeSourceVisit(id: string, order: number): void {
  const visit = activeVisit();
  revokedThrough = Math.max(revokedThrough, order);
  if (visit && (visit.id === id || visit.order < order)) visit.stop("stale");
}

// WHY: 同一次点击跨越异步加载、引文匹配和章节补找。文档只允许仍然有效的那一次提交滚动。
export function prepareSourceVisit(id: string, order: number, expected: string, previousId?: string): VisitResult {
  const page = globalThis as SourcePage;
  const previous = activeVisit();
  if (document.hidden || order <= revokedThrough || (previous && (previous.order >= order || previous.id === id))) return "stale";
  // WHY: 只承接前一个请求在本次点击之后写入的同一条历史记录，不能用同网址替代原文档。
  const write = writtenFragment;
  if (location.href !== expected && !(write && write.id === previousId && previous?.id === previousId &&
    write.from === expected && write.to === location.href && write.entry && write.entry === entryId() && write.at >= order)) return "stale";
  previous?.stop("stale");
  expected = location.href;
  writtenFragment = undefined;

  const controller = new AbortController();
  const signal = controller.signal;
  let result: VisitResult = "ready";
  const deadline = order + SOURCE_VISIT_TTL;
  const stop = (reason: VisitResult) => {
    if (signal.aborted) return;
    result = reason;
    controller.abort(reason);
  };
  const check = (): VisitResult => {
    if (location.href !== expected || document.hidden || wallTime() >= deadline) stop("stale");
    return result;
  };
  // WHY: 已发出的脚本和补找章节可能晚于另一个面板的点击，提交前再核对后台当前请求。
  const confirm = async () => {
    if (check() !== "ready") return false;
    const reply = await chrome.runtime.sendMessage({ type: "SOURCE_VISIT_CURRENT", id }).catch(() => null);
    if (!reply?.ok) stop("stale");
    return check() === "ready";
  };
  let assigning = false;
  const ownsNavigation = () => assigning && location.href === expected;
  const fragment = async (hash: string, reused: boolean): Promise<VisitResult> => {
    if (!await confirm() || check() !== "ready") return result;
    const url = new URL(expected);
    if (reused) {
      if (!hash) { stop("located"); window.scrollTo({ top: 0, behavior: "instant" }); return result; }
      url.hash = hash;
      expected = url.href;
      const from = location.href;
      assigning = true;
      try { location.assign(expected); } finally { assigning = false; }
      if (location.href === expected && !signal.aborted) {
        writtenFragment = { id, from, to: expected, entry: entryId(), at: wallTime() };
      }
      if (check() !== "ready") return result;
    }
    if (!hash || url.hash !== hash || /^#[/!]/.test(hash) || hash.includes(":~:")) { stop("located"); return result; }
    let name: string;
    try { name = decodeURIComponent(hash.slice(1)); } catch { stop("missing"); return result; }
    const find = () => document.getElementById(name) ?? Array.from(document.getElementsByName(name)).find(el => el instanceof HTMLAnchorElement);
    if (name.toLowerCase() === "top" && !find()) { stop("located"); return result; }
    const until = performance.now() + 2000;
    let waited = false;
    while (check() === "ready") {
      if (performance.now() >= until) { stop("missing"); break; }
      const target = find();
      if (target?.getClientRects().length) {
        if (waited && (!await confirm() || check() !== "ready")) return result;
        if (!target.isConnected || find() !== target) { stop("missing"); return result; }
        // WHY: 整节可能比屏幕高，只看开头；在屏幕范围内的开头仍可能被内部滚动框挡住。
        const head = { getBoundingClientRect: () => {
          const r = target.getBoundingClientRect();
          // WHY: 章节锚点常是零尺寸的空标签，按一个像素算它的位置。
          return { left: r.left, top: r.top, width: Math.max(r.width, 1), height: Math.max(1, Math.min(r.height, 32)) } as DOMRect;
        } };
        const shown = () => sourceInView((target.parentElement ?? target) as HTMLElement, head);
        if (!shown() || getComputedStyle(document.documentElement).scrollBehavior === "smooth") {
          target.scrollIntoView({ block: "start", behavior: "instant" });
        }
        stop(shown() ? "located" : "missing");
        break;
      }
      waited = true;
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(wake); signal.removeEventListener("abort", done); resolve(); };
        const wake = setTimeout(done, 80);
        signal.addEventListener("abort", done, { once: true });
      });
    }
    return result;
  };

  const follow = () => { expected = location.href; };
  page.bysSourceVisit = { id, order, signal, ownsNavigation, stop, check, follow, fragment };
  const coverage = inputSince(order);
  if (coverage !== "ready") { stop(coverage); return result; }
  const timer = setTimeout(() => stop("stale"), Math.max(0, deadline - wallTime()));
  signal.onabort = () => clearTimeout(timer);
  return check();
}
