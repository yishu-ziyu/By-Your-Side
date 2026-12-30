import { OVERLAY_ATTR } from "../shared/overlay.js";

export interface Box { left: number; right: number; top: number; bottom: number }

const STEP = 8;

const meets = (a: Box, b: Box): boolean => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

// WHY: the nearest free place to where the user expects it, below before above.
export function clearOffset(boxesAt: (dy: number) => readonly Box[], preferred: number, min: number, max: number, covers: (box: Box) => boolean): number | null {
  const start = Math.max(min, Math.min(max, preferred));

  for (let d = 0; d <= max - min; d += STEP) {
    for (const dy of d ? [start + d, start - d] : [start]) if (dy >= min && dy <= max && !boxesAt(dy).some(covers)) return dy;
  }

  return null;
}

const CONTROLS = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,video,iframe,embed,object,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"],[role="combobox"],[role="textbox"],[onclick]';

function innermost(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);

  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);

    if (!inner || inner === el) break;
    el = inner;
  }

  return el;
}

function contentAt(x: number, y: number): boolean {
  const el = innermost(x, y);

  if (!el || el === document.documentElement) return false;

  if (el.closest(`[${OVERLAY_ATTR}]`)) return true;

  if (el !== document.body && getComputedStyle(el).cursor === "pointer") return true;

  if (/^(IMG|CANVAS|SVG|PATH)$/i.test(el.tagName)) {
    const r = el.getBoundingClientRect();

    return r.width * r.height < innerWidth * innerHeight / 4;
  }

  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);

    for (const r of range.getClientRects()) if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) return true;
  }

  return false;
}

// WHY: controls are taken by their box, because a disabled one often lets the pointer through and would look like empty page.
export function pageContent(area: Box): (box: Box) => boolean {
  const controls: Box[] = [];

  for (const el of document.querySelectorAll(CONTROLS)) {
    const r = el.getBoundingClientRect();

    if (r.width > 0 && r.height > 0 && meets(r, area) && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) controls.push(r);
  }

  const seen = new Map<string, boolean>();
  const known = (x: number, y: number): boolean => {
    const key = `${x}|${y}`;
    const old = seen.get(key);

    if (old !== undefined) return old;
    const now = contentAt(x, y);
    seen.set(key, now);

    return now;
  };

  return box => {
    if (controls.some(control => meets(control, box))) return true;

    const xs = [box.left + 1];
    const ys = [box.bottom - 1];

    for (let x = box.right - 3; x > box.left + 1; x -= 12) xs.push(x);

    for (let y = box.top + 1; y < box.bottom - 1; y += STEP) ys.push(y);

    return ys.some(y => xs.some(x => known(x, y)));
  };
}
