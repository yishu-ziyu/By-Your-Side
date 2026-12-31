import { D_EMPH } from "../shared/motion-tokens.js";

type Box = Pick<Element, "getBoundingClientRect">;

function rootOverflowVisible(): boolean {
  const root = getComputedStyle(document.documentElement);
  return root.overflowX === "visible" && root.overflowY === "visible";
}

function clippingParents(element: HTMLElement, target: Box) {
  const clips: { node: HTMLElement; x: boolean; y: boolean }[] = [];
  for (let node = target === element ? element.parentElement : element; node && node !== document.scrollingElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "contents" || style.display === "inline") continue;
    const x = style.overflowX !== "visible";
    const y = style.overflowY !== "visible";
    // WHY: html 没设 overflow 时，写在 body 上的 overflow 作用于整个窗口，body 自己并不裁切内容。
    const viewportOwns = node === document.body && style.position !== "fixed" && rootOverflowVisible();
    if ((x || y) && !viewportOwns) clips.push({ node, x, y });
    if (style.position === "fixed") break;
  }
  return clips;
}

export function sourceInView(element: HTMLElement, target: Box): boolean {
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  let top = 0, left = 0, right = innerWidth, bottom = innerHeight;

  for (const { node, x, y } of clippingParents(element, target)) {
    const viewport = node.getBoundingClientRect();
    if (x) {
      left = Math.max(left, viewport.left + node.clientLeft);
      right = Math.min(right, viewport.left + node.clientLeft + node.clientWidth);
    }
    if (y) {
      top = Math.max(top, viewport.top + node.clientTop);
      bottom = Math.min(bottom, viewport.top + node.clientTop + node.clientHeight);
    }
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return cx >= left && cx < right && cy >= top && cy < bottom;
}

// WHY: 浏览器原生平滑滚动在取消后仍可能追加一帧，把下一次定位推离目标。
function moveViewport(top: number, signal: AbortSignal): void {
  const from = window.scrollY;
  const delta = Math.max(0, Math.min(top, document.documentElement.scrollHeight - innerHeight)) - from;
  let started: number | undefined;
  const stop = () => cancelAnimationFrame(frame);
  const advance = (time: number) => {
    if (signal.aborted) return;
    started ??= time;
    const t = Math.min(1, (time - started) / D_EMPH);
    window.scrollTo({ top: from + delta * t * t * (3 - 2 * t), behavior: "instant" });
    if (t < 1) frame = requestAnimationFrame(advance);
    else signal.removeEventListener("abort", stop);
  };
  let frame = requestAnimationFrame(advance);
  signal.addEventListener("abort", stop, { once: true });
}

export function scrollToSource(element: HTMLElement, target: Box, reduced: boolean, signal?: AbortSignal): void {
  if (signal?.aborted) return;
  const clips = clippingParents(element, target);
  const precise = target !== element && (clips.length > 0 || element.getBoundingClientRect().height > innerHeight / 2);
  const rect = element.getBoundingClientRect();
  if (signal && !reduced && !precise && !clips.length && rect.left >= 0 && rect.right <= innerWidth) {
    moveViewport(window.scrollY + rect.top + (rect.height - innerHeight) / 2, signal);
    return;
  }
  element.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
  if (!precise) return;

  // WHY: The cited range can be thousands of pixels from the middle of its element. Each scrollport has its own coordinates.
  for (const { node, x, y } of clips) {
    const rect = target.getBoundingClientRect();
    const viewport = node.getBoundingClientRect();
    const top = y && node.scrollHeight > node.clientHeight ? rect.top + rect.height / 2 - viewport.top - node.clientTop - node.clientHeight / 2 : 0;
    const left = x && node.scrollWidth > node.clientWidth ? rect.left + rect.width / 2 - viewport.left - node.clientLeft - node.clientWidth / 2 : 0;
    if (top || left) node.scrollBy({ top, left, behavior: "instant" });
  }
  if (!clips.length || !sourceInView(element, target)) {
    const r = target.getBoundingClientRect();
    window.scrollBy({ top: r.top + r.height / 2 - innerHeight / 2, behavior: "instant" });
  }
}
