import { linkOwnsPoint, wrappedLinkPoint } from "./wrapped-link.js";

export interface AimedRect { x: number; y: number; width: number; height: number; hitPoint?: [number, number]; fragmentHref?: string }

// WHY: these run inside the page, also as source text, so they may use each other but nothing else outside themselves.
function framesAround(el: Element): Element[] {
  const frames: Element[] = [];

  for (let win: Window | null = el.ownerDocument.defaultView; win?.frameElement; win = win.parent) frames.unshift(win.frameElement);

  return frames;
}

export function pageRect(el: Element): AimedRect {
  const { x, y, width, height } = el.getBoundingClientRect();
  const rect = { x, y, width, height };

  for (const frame of framesAround(el)) {
    const at = frame.getBoundingClientRect();
    rect.x += at.x + frame.clientLeft;
    rect.y += at.y + frame.clientTop;
  }

  return rect;
}

export function bringIntoView(el: Element): void {
  const chrome = el as Element & { scrollIntoViewIfNeeded?: (options?: Record<string, unknown>) => void };

  // WHY: 页面可把默认滚动变成动画。屏外按钮要在读取坐标前到位，否则复核时它可能还在几千像素外。
  const view = el.ownerDocument.defaultView;
  const { x, y, width, height } = el.getBoundingClientRect();
  const outside = view && (x < 0 || y < 0 || x + width > view.innerWidth || y + height > view.innerHeight);

  if (!outside && chrome.scrollIntoViewIfNeeded) chrome.scrollIntoViewIfNeeded({ block: "center", inline: "center" });
  else el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
}

export function ownsPoint(el: Element, x: number, y: number): boolean | null {
  const components: ShadowRoot[] = [];

  for (let root = el.getRootNode() as ShadowRoot; root.host; root = root.host.getRootNode() as ShadowRoot) components.unshift(root);
  let hit = el.ownerDocument.elementFromPoint(x, y);

  if (!hit) return null;

  for (const root of components) {
    if (hit !== root.host) break;
    hit = root.elementFromPoint(x, y);
  }

  for (let node: Node | null = hit; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null) if (node === el) return true;

  return false;
}

export function assertAim(el: Element, x: number, y: number, href?: string | null): void {
  const control = el.closest("button,input,select,textarea,option,optgroup");

  if (control?.matches(":disabled") || el.closest('[inert],[aria-disabled="true"]')) throw new Error("目标不可用（disabled），操作未执行。点了也不会有反应：先满足页面的条件（例如填完必填项）再点，或换别的目标。");

  if (!el.checkVisibility({ checkVisibilityCSS: true })) throw new Error("目标不可见，操作未执行。请重新 snapshot 确认当前目标。");
  const covered = "目标被其他元素覆盖，操作未执行。请重新 snapshot 确认当前可点击目标，不要点击原坐标处的其他对象。";

  for (const frame of framesAround(el)) {
    if (!ownsPoint(frame, x, y)) throw new Error(covered);
    const at = frame.getBoundingClientRect();
    x -= at.x + frame.clientLeft;
    y -= at.y + frame.clientTop;
  }
  const owns = ownsPoint(el, x, y);

  if (owns === null) throw new Error("目标处没有可命中的元素，操作未执行。请重新 snapshot 确认当前目标。");

  if (!owns) throw new Error(covered);

  if (href && !linkOwnsPoint(el, x, y, href)) throw new Error("链接命中目标已变化，操作未执行。");
}

export function aim(el: Element, wantsFragment: boolean): AimedRect {
  bringIntoView(el);
  const rect = pageRect(el);

  if (!rect.width && !rect.height) throw new Error("元素不可见（零尺寸）");
  const hitPoint = wantsFragment ? wrappedLinkPoint(el) : undefined, fragmentHref = hitPoint && (el as HTMLAnchorElement).href;
  assertAim(el, hitPoint?.[0] ?? rect.x + rect.width / 2, hitPoint?.[1] ?? rect.y + rect.height / 2, fragmentHref);

  return hitPoint ? { ...rect, hitPoint, fragmentHref } : rect;
}

const onNode = (args: string, body: string) => `function(${args}) {
  ${[linkOwnsPoint, wrappedLinkPoint, framesAround, pageRect, bringIntoView, ownsPoint, assertAim, aim].join("\n")}
  const el = this && this.nodeType === 3 ? this.parentElement : this;
  if (!el || !el.isConnected) throw new Error("ref 已失效，操作未执行。请重新 snapshot，在当前页面确认目标并使用新的 ref；不要继续重试旧 ref。");
  ${body}
}`;

export const AIM_JS = onNode("wantsFragment", `return ${aim.name}(el, wantsFragment);`);
export const STILL_AIMED_JS = onNode("x, y, href", `${assertAim.name}(el, x, y, href); return true;`);
