import type { SourcePage, VisitResult } from "../shared/source-visit.js";

let observingSince = Infinity;
let lastInput = -Infinity;
let lastLeave = -Infinity;
let tracking: AbortController | undefined;

function scrollKey(event: KeyboardEvent): boolean {
  if (event.isComposing || event.altKey) return false;
  if ((event.ctrlKey || event.metaKey) && !["Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) return false;
  if (event.key === "Enter" || event.key === " ") {
    const control = event.composedPath()[0];
    if (control instanceof Element && control.closest("a[href],button,summary,[role=button],[role=link],[onclick],input[type=button],input[type=submit]")) return true;
  }
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return false;
  const el = event.composedPath()[0];
  return !(el instanceof HTMLElement && (el.isContentEditable || el.closest("input,textarea,select,[role=slider]") || (event.key === " " && el.closest("button,[role=button]"))));
}

export function inputSince(order: number): VisitResult {
  if (lastLeave >= order) return "stale";
  if (observingSince > order || lastInput >= order) return "unknown";
  return "ready";
}

// WHY: 用户手势可能早于登记、早于实际滚动。每份文档只保留最近的输入和离开时间，脚本滚动本身没有用户意图。
export function observeSourceInput(): () => void {
  tracking?.abort();
  const page = globalThis as SourcePage;
  page.bysSourceVisit?.stop("stale");
  const controller = tracking = new AbortController();
  observingSince = performance.timeOrigin + performance.now();
  lastInput = lastLeave = -Infinity;
  const options = { capture: true, passive: true, signal: controller.signal };
  const interrupt = (event: Event, leave = false) => {
    const at = performance.timeOrigin + event.timeStamp;
    if (leave) lastLeave = Math.max(lastLeave, at);
    else lastInput = Math.max(lastInput, at);
    const visit = page.bysSourceVisit;
    if (visit && at >= visit.order) visit.stop(leave ? "stale" : "intervened");
  };
  window.addEventListener("wheel", e => { if (e.isTrusted && !e.ctrlKey && (e.deltaX || e.deltaY)) interrupt(e); }, options);
  window.addEventListener("touchmove", e => { if (e.isTrusted) interrupt(e); }, options);
  window.addEventListener("keydown", e => { if (e.isTrusted && scrollKey(e)) interrupt(e); }, options);
  window.addEventListener("pointerdown", e => { if (e.isTrusted && e.button <= 1) interrupt(e); }, options);
  window.addEventListener("pointermove", e => { if (e.isTrusted && e.buttons && (e.movementX || e.movementY)) interrupt(e); }, options);
  window.addEventListener("click", e => { if (e.isTrusted && !e.detail) interrupt(e); }, options);
  window.addEventListener("pagehide", e => interrupt(e, true), options);
  window.addEventListener("visibilitychange", e => { if (document.hidden) interrupt(e, true); }, options);

  // WHY: pushState / replaceState 可以在同一任务中离开再返回，最终地址相同也须撤销。自身的章节定位会先更新预期地址。
  const navigation = window.navigation;
  const moved = (e: Event) => {
    if (page.bysSourceVisit?.ownsNavigation()) return;
    if ((e as NavigationCurrentEntryChangeEvent).from?.url === location.href) return;
    interrupt(e, true);
  };
  if (navigation) navigation.addEventListener("currententrychange", moved, options);
  else for (const name of ["hashchange", "popstate"]) window.addEventListener(name, moved, options);
  controller.signal.onabort = () => {
    observingSince = Infinity;
    page.bysSourceVisit?.stop("stale");
  };
  return () => controller.abort();
}
