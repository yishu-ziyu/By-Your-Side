import { OVERLAY_ATTR } from "../shared/overlay.js";

export interface Box { left: number; right: number; top: number; bottom: number }

const STEP = 8;

// WHY: the nearest free place to where the user expects it, below before above.
export function clearOffset(boxesAt: (dy: number) => readonly Box[], preferred: number, min: number, max: number, covers: (box: Box) => boolean): number | null {
  const start = Math.max(min, Math.min(max, preferred));

  for (let d = 0; d <= max - min; d += STEP) {
    for (const dy of d ? [start + d, start - d] : [start]) if (dy >= min && dy <= max && !boxesAt(dy).some(covers)) return dy;
  }

  return null;
}

const CONTROLS = 'a[href],button,input,select,textarea,summary,label,video,iframe,embed,object,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="radio"],[role="checkbox"],[role="switch"],[role="slider"],[role="combobox"],[role="textbox"],[role="searchbox"],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable="false"])';
const WIDGETS = "iframe,embed,object,video,button,input,select,textarea";
const OPAQUE = "iframe,embed,object,textarea";
const DISABLED = ':disabled,[disabled],[aria-disabled="true"]';
const PICTURES = "img,canvas,svg";
const FEW = 60;
export const LOOK_AGAIN_MS = 1000;
export const LOOK_BUDGET_MS = 40;
const FEWEST = 8;

// WHY: a page that never stops scrolling must not put the next look off forever, and a slow page must not be looked at back to back.
export function nextLookIn(wait: number, sinceLast: number, quietFor: number): number {
  return Math.max(0, quietFor, Math.min(wait, LOOK_AGAIN_MS - sinceLast));
}

export type Sight = "content" | "unknown" | "empty";
type Root = Document | ShadowRoot;

const contains = (r: Box, x: number, y: number, slack = 0): boolean => x >= r.left - slack && x <= r.right + slack && y >= r.top - slack && y <= r.bottom + slack;

// WHY: something filling most of the window, or a tall pane that can merely be focused or clicked, is the page's own ground; only what stands on it can be covered.
function isGround(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const tall = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= innerHeight / 2;

  return tall && (!el.matches(`${WIDGETS},${PICTURES}`) || Math.min(r.right, innerWidth) - Math.max(r.left, 0) >= innerWidth / 2);
}

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;

  try { return el instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot(el) ?? null : null; } catch { return null; }
}

function parentOf(el: Element): Element | null {
  const root = el.parentElement ? null : el.getRootNode();

  return el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
}

function hasText(el: Element, x: number, y: number): boolean {
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();

  while (texts.nextNode()) {
    if (!texts.currentNode.textContent?.trim()) continue;
    range.selectNodeContents(texts.currentNode);

    if ([...range.getClientRects()].some(r => contains(r, x, y, 2))) return true;
  }

  return false;
}

// WHY: asks the browser for the character nearest the point, so a very long text costs the same as a short one.
function onText(roots: ShadowRoot[], el: Element, x: number, y: number): boolean {
  const at = document.caretPositionFromPoint(x, y, { shadowRoots: roots });
  const node = at?.offsetNode;

  if (!node || node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) return false;
  const caret = at.getClientRect();

  if (!caret || y < caret.top - 2 || y > caret.bottom + 2 || Math.abs(x - caret.left) > caret.height / 2 + 2) return false;
  const owner = node.parentElement;

  if (!owner || owner === el) return true;
  const middle = (caret.top + caret.bottom) / 2;

  // WHY: beside a line the nearest character may be one that a scrolling list has cut off; it counts only where the user can see it.
  return [caret.left - 2, caret.left + 2].some(at => { const seen = (node.getRootNode() as Root).elementFromPoint(at, middle); return seen !== null && owner.contains(seen); });
}

function drawsItself(el: Element): boolean {
  if (/url\(/.test(getComputedStyle(el).backgroundImage)) return true;

  return ["::before", "::after"].some(part => {
    const { content, display } = getComputedStyle(el, part);

    return display !== "none" && !/^(none|normal|(["'])\s*\2)$/.test(content);
  });
}

// WHY: what can be covered is what the user sees at a point, so every question is asked of the point: hidden rows of a scrolling list and controls inside closed components both come out right.
// `sights` is what an earlier look that ran out of time already found; a new look goes on from there.
export function pageContent(area: Box, narrow: number, sights = new Map<string, Sight>(), budgetMs = Infinity): { covers: (box: Box) => boolean; tooSlow: () => boolean } {
  const until = performance.now() + budgetMs;
  const written = new Map<Element, boolean>();
  const actions = new Map<Element, Sight>();
  const passing = new Map<Element, Element[]>();
  const disabled = new Map<Root, Element[]>();
  let asked = 0;
  let slow = false;

  const unasked = (el: Element): boolean => {
    const r = el.getBoundingClientRect();

    return r.width > 0 && r.height > 0 && r.left < area.right && r.right > area.left && r.top < innerHeight && r.bottom > 0
      && !el.hasAttribute(OVERLAY_ATTR) && getComputedStyle(el).pointerEvents === "none" && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };

  // WHY: elements that let the pointer through are never found by asking a point. A long list is not gone through one by one: nothing in it is worth holding the page up for.
  const passed = (parent: Element): Element[] => {
    let found = passing.get(parent);

    if (!found) {
      const inside = shadowOf(parent)?.children;
      found = parent.children.length + (inside?.length ?? 0) > FEW ? [] : [...parent.children, ...(inside ?? [])].filter(unasked).flatMap(el => isGround(el) ? passed(el) : [el]);
      passing.set(parent, found);
    }

    return found;
  };

  // WHY: only an element with words of its own can have one at the point, and asking for the nearest word in a long list is slow.
  const hasWords = (el: Element): boolean => {
    let words = written.get(el);

    if (words === undefined) {
      words = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()));
      written.set(el, words);
    }

    return words;
  };

  const disabledIn = (root: Root): Element[] => {
    let found = disabled.get(root);

    if (!found) {
      found = [...root.querySelectorAll(DISABLED)].filter(el => unasked(el) && !isGround(el));
      disabled.set(root, found);
    }

    return found;
  };

  const acts = (el: Element): Sight => {
    let sight = actions.get(el);

    if (!sight) {
      const parent = parentOf(el);
      const inherited = parent ? acts(parent) : "empty";
      const own = el.hasAttribute(OVERLAY_ATTR) || el.matches(CONTROLS) || (getComputedStyle(el).cursor === "pointer" && (!parent || getComputedStyle(parent).cursor !== "pointer"));
      sight = inherited !== "empty" || !own ? inherited : !isGround(el) ? "content" : el.matches(OPAQUE) ? "unknown" : "empty";
      actions.set(el, sight);
    }

    return sight;
  };

  const look = (x: number, y: number): Sight => {
    const roots: ShadowRoot[] = [];
    let el: Element | null = document.elementFromPoint(x, y);

    for (let root: Root | null = el && shadowOf(el); el && root; root = shadowOf(el)) {
      roots.push(root as ShadowRoot);
      const inner: Element | null = root.elementFromPoint(x, y);

      if (!inner || inner === el || inner.getRootNode() !== root) break;
      el = inner;
    }

    if (!el) return "empty";

    const act = acts(el);

    if (act !== "empty") return act;
    const picture = el.closest(PICTURES);

    if ((picture && !isGround(picture)) || (hasWords(el) && onText(roots, el, x, y)) || (!isGround(el) && drawsItself(el))) return "content";
    const at = (item: Element) => contains(item.getBoundingClientRect(), x, y);

    if ([document, ...roots].some(root => disabledIn(root).some(at))) return "content";

    const around = [document.body as Element];

    for (let up: Element | null = el; up; up = parentOf(up)) if (up !== document.body) around.push(up);

    return around.some(up => passed(up).some(item => at(item) && (item.matches(`${CONTROLS},${PICTURES}`) || [...item.querySelectorAll(`${CONTROLS},${PICTURES}`)].some(at) || hasText(item, x, y)))) ? "content" : "empty";
  };

  const sightAt = (x: number, y: number): Sight => {
    const key = `${x}|${y}`;
    let sight = sights.get(key);

    if (!sight) {
      if (slow ||= asked >= FEWEST && performance.now() > until) return "empty";
      asked += 1;
      sight = look(x, y);
      sights.set(key, sight);
    }

    return sight;
  };

  return {
    tooSlow: () => slow,
    covers: box => {
      const xs = [box.left + 1];
      const ys = [box.bottom - 1];

      for (let x = box.right - 3; x > box.left + 1; x -= 12) xs.push(x);

      for (let y = box.top + 1; y < box.bottom - 1; y += STEP) ys.push(y);

      // WHY: what a full-window embedded page shows cannot be seen from here, so only the narrow mark may stand on it.
      return ys.some(y => xs.some(x => { const sight = sightAt(x, y); return sight === "content" || (sight === "unknown" && box.right - box.left > narrow); }));
    },
  };
}
