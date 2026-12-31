import { activeVisit, wallTime, type VisitResult } from "../shared/source-visit.js";

let observingSince = Infinity;
let lastInput = -Infinity;
let lastLeave = -Infinity;
let tracking: AbortController | undefined;

function pageOf(url: string): string {
  const page = new URL(url);
  if (!/^#[/!]/.test(page.hash)) page.hash = "";
  return page.href;
}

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

// WHY: 页面是这次点击才打开或还在加载时，监听晚于点击，只能看是否仍停在打开时的位置。
// 不看 userActivation：扩展消息会把侧栏里的那次点击带进新页面。
function untouched(): boolean {
  if (window.scrollY === 0) return true;
  const anchor = location.hash ? document.querySelector(":target")?.getBoundingClientRect().top : undefined;
  return anchor !== undefined && Math.abs(anchor) < 2;
}

export function inputSince(order: number): VisitResult {  if (lastLeave >= order) return "stale";
  if (observingSince === Infinity || (observingSince > order ? lastInput > -Infinity || !untouched() : lastInput >= order)) return "unknown";
  return "ready";
}

// WHY: 用户手势可能早于登记、早于实际滚动。每份文档只保留最近的输入和离开时间，脚本滚动本身没有用户意图。
export function observeSourceInput(): () => void {
  tracking?.abort();
  activeVisit()?.stop("stale");
  const controller = tracking = new AbortController();
  observingSince = wallTime();
  lastInput = lastLeave = -Infinity;
  const options = { capture: true, passive: true, signal: controller.signal };
  const interrupt = (event: Event, leave = false) => {
    const at = wallTime(event.timeStamp);
    if (leave) lastLeave = Math.max(lastLeave, at);
    else lastInput = Math.max(lastInput, at);
    const visit = activeVisit();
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
    const visit = activeVisit();
    if (visit?.ownsNavigation()) return;
    const { from, navigationType } = e as NavigationCurrentEntryChangeEvent;
    if (from?.url === location.href) return;
    // WHY: 很多文档站随滚动用 replaceState 改章节号，我们自己的滚动就会触发，这不算换网页。
    if (navigationType === "replace" && from?.url && pageOf(from.url) === pageOf(location.href)) {
      visit?.follow();
      return;
    }
    interrupt(e, true);
  };
  if (navigation) navigation.addEventListener("currententrychange", moved, options);
  else for (const name of ["hashchange", "popstate"]) window.addEventListener(name, moved, options);
  controller.signal.onabort = () => {
    observingSince = Infinity;
    activeVisit()?.stop("stale");
  };
  return () => controller.abort();
}
