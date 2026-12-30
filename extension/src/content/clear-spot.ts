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
const OPAQUE = "iframe,embed,object,textarea";
const PICTURES = "img,canvas,svg";
const BUDGET_MS = 40;

type Sight = "content" | "unknown" | "empty";
type Root = Document | ShadowRoot;

const contains = (r: Box, x: number, y: number, slack = 0): boolean => x >= r.left - slack && x <= r.right + slack && y >= r.top - slack && y <= r.bottom + slack;

// WHY: something filling most of the window is the page's own ground; only what stands on it can be covered.
function isGround(el: Element): boolean {
  const r = el.getBoundingClientRect();

  return Math.min(r.right, innerWidth) - Math.max(r.left, 0) >= innerWidth / 2 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= innerHeight / 2;
}

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;

  try { return el instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot(el) ?? null : null; } catch { return null; }
}

function parentOf(el: Element): Element | null {
  const root = el.parentElement ? null : el.getRootNode();

  return el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
}

function hasText(node: Node, x: number, y: number): boolean {
  const range = document.createRange();
  range.selectNodeContents(node);

  return [...range.getClientRects()].some(r => contains(r, x, y, 2));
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
export function pageContent(area: Box, narrow: number): { covers: (box: Box) => boolean; tooSlow: () => boolean } {
  const until = performance.now() + BUDGET_MS;
  const sights = new Map<string, Sight>();
  const actions = new Map<Element, Sight>();
  const passing = new Map<Element, Element[]>();
  let slow = false;

  // WHY: elements that let the pointer through, such as disabled buttons in many pages, are never found by asking a point.
  const passed = (parent: Element): Element[] => {
    let found = passing.get(parent);

    if (!found) {
      found = [...parent.children, ...(shadowOf(parent)?.children ?? [])].flatMap(el => {
        const r = el.getBoundingClientRect();

        if (!r.width || !r.height || r.left >= area.right || r.right <= area.left || r.top >= innerHeight || r.bottom <= 0) return [];

        if (el.hasAttribute(OVERLAY_ATTR) || getComputedStyle(el).pointerEvents !== "none" || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];

        return isGround(el) ? passed(el) : [el];
      });
      passing.set(parent, found);
    }

    return found;
  };

  const acts = (el: Element): Sight => {
    let sight = actions.get(el);

    if (!sight) {
      const parent = parentOf(el);
      const inherited = parent ? acts(parent) : "empty";
      const own = el.matches(CONTROLS) || (getComputedStyle(el).cursor === "pointer" && (!parent || getComputedStyle(parent).cursor !== "pointer"));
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

    if (el.closest(`[${OVERLAY_ATTR}]`)) return "content";
    const act = acts(el);

    if (act !== "empty") return act;
    const picture = el.closest(PICTURES);

    if ((picture && !isGround(picture)) || onText(roots, el, x, y) || (!isGround(el) && drawsItself(el))) return "content";
    const through = [...passed(el), ...(el === document.body ? [] : passed(document.body))].filter(item => contains(item.getBoundingClientRect(), x, y));

    return through.some(item => item.matches(CONTROLS) || item.matches(PICTURES) || Boolean(item.querySelector(`${CONTROLS},${PICTURES}`)) || hasText(item, x, y)) ? "content" : "empty";
  };

  const sightAt = (x: number, y: number): Sight => {
    const key = `${x}|${y}`;
    let sight = sights.get(key);

    if (!sight) {
      if (slow ||= performance.now() > until) return "empty";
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
