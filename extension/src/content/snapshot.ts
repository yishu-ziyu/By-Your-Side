import { positionPath } from "../shared/css-path.js";
import { readFieldInPage } from "../shared/field-read-in-page.js";
import { readingSurface } from "../shared/reading-scope.js";
import { readMainText } from "./read-main-text.js";
import { fullerText, RANGE_INPUT_TYPES } from "../../../shared/page-readout.js";
import { SENSITIVE_FIELD_NAME, isSensitiveFieldName } from "../../../shared/trace-sanitize.js";

(function () {
  const ns = (window.__sideagent ??= {});

  ns.readMainText = readMainText;
  if (typeof ns.snapshot === "function") return;

  const MAX_OUTPUT = 12_000;
  const MAX_WALK_ELEMENTS = 15_000;
  const MAX_TEXT_LINE = 200;
  const MAX_LABEL = 60;
  const MAX_LOC = 160;

  const SKIP_TAGS = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "canvas",
    "link",
    "meta",
    "title",
    "head",
    "br",
    "hr",
  ]);

  const INTERESTING_ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "textbox",
    "combobox",
    "listbox",
    "option",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "switch",
    "slider",
    "spinbutton",
    "searchbox",
    "heading",
    "img",
    "treeitem",
  ]);

  const CLIP_OVERFLOW = new Set(["auto", "scroll", "hidden", "clip"]);
  const VISIBILITY_OPTS = { checkOpacity: true, checkVisibilityCSS: true } as const;
  const prevRefs = new WeakMap<Element, number>();

  function pad(depth: number): string {
    return "  ".repeat(depth);
  }

  function clean(s: string, max: number): string {
    const t = s.replace(/\s+/g, " ").trim().replace(/"/g, "'");

    return t.length > max ? `${t.slice(0, max - 3)}...` : t;
  }

  ns.snapshot = function snapshot(scope?: string): string {
    const surface = readingSurface();
    const viewportOnly = scope === "viewport";
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fullViewport = { left: 0, top: 0, right: vw, bottom: vh };
    const refs = new Map<number, Element>();
    ns.refs = refs;
    const usedRefs = new Set<number>();
    let refCursor = 0;
    const lines: string[] = [];
    let collectedChars = 0;
    let stoppedEarly = false;
    let visitedElements = 0;
    let hitWalkLimit = false;
    const pushLine = (line: string): void => {
      lines.push(line);
      collectedChars += line.length + 1;
    };
    const described = new Set<Element>();
    const styleCache = new Map<Element, CSSStyleDeclaration>();
    const clipCache = new Map<Element, { left: number; top: number; right: number; bottom: number }>();
    const ancestorEls: Element[] = [];
    const ancestorNth: number[] = [];
    const ancestorPrefix: Array<string | undefined> = [];

    function getStyle(el: Element): CSSStyleDeclaration {
      let st = styleCache.get(el);

      if (st === undefined) {
        st = getComputedStyle(el);
        styleCache.set(el, st);
      }

      return st;
    }

    function assignRef(el: Element): number {
      let n = prevRefs.get(el);

      if (n === undefined || usedRefs.has(n)) {
        do {
          refCursor += 1;
        } while (usedRefs.has(refCursor));

        n = refCursor;
        prevRefs.set(el, n);
      }

      usedRefs.add(n);
      refs.set(n, el);

      return n;
    }

    // WHY: display:contents 自己没有版面，checkVisibility() 恒为 false、尺寸恒为 0，但子元素照常显示；不能因此剪掉整棵子树。
    function hasNoOwnBox(el: Element): boolean {
      const st = getStyle(el);

      return st.display === "contents" && st.visibility !== "hidden" && st.visibility !== "collapse";
    }

    function parentAcrossShadow(el: Element): Element | null {
      if (el.parentElement) return el.parentElement;
      const root = el.getRootNode();

      return root instanceof ShadowRoot ? root.host : null;
    }

    function ancestorClip(cur: Element | null): { left: number; top: number; right: number; bottom: number } {
      if (!cur || cur === document.body || cur === document.documentElement) return fullViewport;
      const cached = clipCache.get(cur);

      if (cached !== undefined) return cached;
      const st = getStyle(cur);

      if (st.display === "contents") {
        const res = ancestorClip(parentAcrossShadow(cur));
        clipCache.set(cur, res);

        return res;
      }

      const base = st.position === "fixed" ? fullViewport : ancestorClip(parentAcrossShadow(cur));
      const clipX = CLIP_OVERFLOW.has(st.overflowX);
      const clipY = CLIP_OVERFLOW.has(st.overflowY);
      let res = base;

      if (clipX || clipY) {
        const ar = cur.getBoundingClientRect();
        res = {
          left: clipX ? Math.max(base.left, ar.left) : base.left,
          top: clipY ? Math.max(base.top, ar.top) : base.top,
          right: clipX ? Math.min(base.right, ar.right) : base.right,
          bottom: clipY ? Math.min(base.bottom, ar.bottom) : base.bottom,
        };
      }

      clipCache.set(cur, res);

      return res;
    }

    function inViewportWithRect(el: Element, r: DOMRect): boolean {
      if (r.right <= r.left || r.bottom <= r.top || r.right <= 0 || r.left >= vw || r.bottom <= 0 || r.top >= vh) return false;
      const clip = ancestorClip(parentAcrossShadow(el));

      // WHY: checking the memoized ancestor clip first skips getComputedStyle(el) on visible leaf nodes, only querying position:fixed when an ancestor clips the rect out.
      if (Math.min(r.right, clip.right) > Math.max(r.left, clip.left) && Math.min(r.bottom, clip.bottom) > Math.max(r.top, clip.top)) return true;

      return getStyle(el).position === "fixed";
    }

    function prefixAt(idx: number): string {
      const cached = ancestorPrefix[idx];

      if (cached !== undefined) return cached;
      const el = ancestorEls[idx]!;
      const tag = el.tagName.toLowerCase();
      let path: string;

      if (tag === "html" || tag === "body") {
        path = tag;
      } else if (el.id) {
        path = `#${CSS.escape(el.id)}`;
      } else if (idx === 0 && el.parentElement) {
        path = positionPath(el);
      } else if (!el.parentElement) {
        path = tag;
      } else {
        const parentPath = prefixAt(idx - 1);
        path = parentPath.length > MAX_LOC ? parentPath : `${parentPath} > ${tag}:nth-of-type(${ancestorNth[idx]})`;
      }

      ancestorPrefix[idx] = path;

      return path;
    }

    function ownPathAt(idx: number): string {
      const el = ancestorEls[idx]!;

      return el.id ? `#${CSS.escape(el.id)}` : prefixAt(idx);
    }

    function fullPart(el: Element, shown: string): string {
      const full = fullerText(shown, [el.getAttribute("title"), el.getAttribute("aria-label"), el.getAttribute("aria-description")]);

      return full ? ` full="${clean(full, MAX_TEXT_LINE)}"` : "";
    }

    function textOrName(el: Element): string {
      return clean(el.textContent ?? "", MAX_LABEL) || clean(el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "", MAX_LABEL);
    }

    function emitLine(el: Element, text: string, stackIdx: number): string {
      const n = assignRef(el);
      described.add(el);

      const loc = ownPathAt(stackIdx);

      // WHY: 外层很深的网页一条路径就近千字，会吃光整份快照的篇幅，把后面的输入框和按钮截掉；用编号就能操作，过长的路径不写。
      return loc.length > MAX_LOC ? `[ref=${n}] ${text}` : `[ref=${n}] ${text} loc=css:${loc}`;
    }

    function describe(el: Element, tag: string, stackIdx: number): string | null {
      const he = el as HTMLElement;
      const explicitRole = el.getAttribute("role")?.toLowerCase() ?? null;

      if (tag === "input") {
        const type = (el.getAttribute("type") ?? "text").toLowerCase();

        if (type === "hidden") return null;
        let d = `input[type=${type}`;
        const ph = el.getAttribute("placeholder");

        if (ph) d += ` placeholder="${clean(ph, MAX_LABEL)}"`;
        else {
          const aria = el.getAttribute("aria-label") ?? el.getAttribute("name");

          if (aria) d += ` "${clean(aria, MAX_LABEL)}"`;
        }

        const input = el as HTMLInputElement;

        if (RANGE_INPUT_TYPES.has(input.type)) {
          for (const key of ["min", "max", "step"] as const) {
            const limit = el.getAttribute(key);

            if (limit) d += ` ${key}="${clean(limit, MAX_LABEL)}"`;
          }

          if (input.value) d += ` value="${clean(input.value, MAX_LABEL)}"`;
          const v = input.validity;
          const problem = v.rangeUnderflow ? "rangeUnderflow" : v.rangeOverflow ? "rangeOverflow" : v.stepMismatch ? "stepMismatch" : "";

          if (problem) d += ` invalid=${problem}`;
        }

        return emitLine(el, `${d}]`, stackIdx);
      }

      if (tag === "textarea") {
        const ph = clean(el.getAttribute("placeholder") ?? "", MAX_LABEL);
        const name = clean(el.getAttribute("aria-label") ?? (el as HTMLTextAreaElement).labels?.[0]?.textContent ?? el.getAttribute("name") ?? "", MAX_LABEL);

        return emitLine(el, `textarea${name ? ` "${name}"` : ""}${ph ? ` placeholder="${ph}"` : ""}`, stackIdx);
      }

      let kind: string | null = null;
      let label = "";

      if (tag === "a") {
        kind = "link";
        label = textOrName(el);
      } else if (tag === "button") {
        kind = "button";
        label = textOrName(el);
      } else if (tag === "select") {
        kind = "select";
        const se = el as HTMLSelectElement;
        label = clean(se.selectedOptions?.[0]?.textContent ?? el.getAttribute("name") ?? "", MAX_LABEL);
      } else if (/^h[1-6]$/.test(tag)) {
        kind = "heading";
        label = clean(el.textContent ?? "", MAX_LABEL);
      } else if (tag === "img") {
        const alt = el.getAttribute("alt");

        if (!alt && explicitRole !== "img") return null;
        kind = "img";
        label = clean(alt ?? "", MAX_LABEL);
      } else if (explicitRole && INTERESTING_ROLES.has(explicitRole)) {
        kind = explicitRole;
        label = clean(el.getAttribute("aria-label") ?? el.textContent ?? "", MAX_LABEL);
      } else if (tag === "summary") {
        kind = "summary";
        label = clean(el.textContent ?? "", MAX_LABEL);
      } else if (he.isContentEditable || el.getAttribute("onclick") !== null || he.tabIndex >= 0) {
        kind = explicitRole ?? tag;
        label = clean((he.isContentEditable ? el.getAttribute("aria-label") : null) ?? el.textContent ?? "", MAX_LABEL);
      } else {
        return null;
      }

      return emitLine(el, label ? `${kind} "${label}"${draftIn(el, label)}${fullPart(el, el.textContent ?? "")}` : kind, stackIdx);
    }

    function draftIn(el: Element, label: string): string {
      if (el.getAttribute("contenteditable") === null || isSensitiveFieldName(label)) return "";
      const written = clean(el.textContent ?? "", MAX_LABEL);

      return written && written !== label ? ` value="${written}"` : "";
    }

    function processText(node: Text, depth: number, parentBoxless: boolean, parentInVp: boolean): void {
      const parent = node.parentElement;

      if (!parent) return;

      if (described.has(parent)) return;
      const s = (node.textContent ?? "").replace(/\s+/g, " ").trim();

      if (!s) return;

      if (viewportOnly) {
        if (!parentBoxless) {
          if (!parentInVp) return;
        } else {
          const range = document.createRange();
          range.selectNodeContents(node);
          if (!inViewportWithRect(parent, range.getBoundingClientRect())) return;
        }
      }

      const line = s.length > MAX_TEXT_LINE ? `${s.slice(0, MAX_TEXT_LINE - 3)}...` : s;
      pushLine(`${pad(depth)}text: ${line}${fullPart(parent, s)}`);
    }

    function walkChildren(root: Document | Element | ShadowRoot, depth: number, parentBoxless: boolean, parentInVp: boolean): void {
      const kids = root.childNodes;
      let tagCounts: Record<string, number> | null = null;

      for (let i = 0; i < kids.length; i += 1) {
        if (collectedChars > MAX_OUTPUT) stoppedEarly = true;
        if (stoppedEarly || hitWalkLimit) return;
        const child = kids[i]!;

        if (child.nodeType === 1) {
          const el = child as Element;
          const t = el.tagName;
          tagCounts ??= Object.create(null) as Record<string, number>;
          const nth = (tagCounts[t] ?? 0) + 1;
          tagCounts[t] = nth;
          walkElement(el, depth, nth);
        } else if (child.nodeType === 3) {
          processText(child as Text, depth, parentBoxless, parentInVp);
        }
      }
    }

    function walkElement(el: Element, depth: number, nth: number): void {
      if (collectedChars > MAX_OUTPUT) return;
      if (++visitedElements > MAX_WALK_ELEMENTS) { hitWalkLimit = true; return; }
      const tag = el.tagName.toLowerCase();

      if (SKIP_TAGS.has(tag) || el.matches(surface.inactive)) return;

      let boxless = false;
      let rect: DOMRect | null = null;

      // WHY: checkVisibility() is always false for display:contents (no layout box), so checking it first avoids calling getComputedStyle on every visible element.
      if (!Element.prototype.checkVisibility.call(el, VISIBILITY_OPTS)) {
        if (!hasNoOwnBox(el)) return;
        boxless = true;
      } else {
        rect = el.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) return;
      }

      const inVp = !viewportOnly ? true : (!boxless && rect !== null ? inViewportWithRect(el, rect) : false);

      if (tag === "iframe") {
        const src = clean(el.getAttribute("src") ?? "about:blank", 120);

        if (viewportOnly) {
          if (!inVp) return;
          pushLine(`${pad(depth)}[iframe src=${src} not-expanded]`);

          return;
        }

        pushLine(`${pad(depth)}[iframe src=${src}]`);
        const doc = (el as HTMLIFrameElement).contentDocument;

        if (doc?.documentElement) walkChildren(doc, depth + 1, false, true);

        return;
      }

      const stackIdx = ancestorEls.length;
      ancestorEls.push(el);
      ancestorNth.push(nth);
      ancestorPrefix.push(undefined);

      const sensitive = el.getAttribute("contenteditable") !== null && readFieldInPage.call(el, null, 0, SENSITIVE_FIELD_NAME.source)?.sensitive;
      if (!boxless && inVp) {
        const d = sensitive ? emitLine(el, `textbox "${clean(el.getAttribute("aria-label") ?? "", MAX_LABEL)}" [sensitive]`, stackIdx) : describe(el, tag, stackIdx);

        if (d) pushLine(pad(depth) + d);
      }

      if (!sensitive) {
        if (el.shadowRoot) walkChildren(el.shadowRoot, depth + 1, boxless, inVp);
        walkChildren(el, depth, boxless, inVp);
      }

      ancestorEls.pop();
      ancestorNth.pop();
      ancestorPrefix.pop();
    }

    const root = surface.modal ?? document.documentElement;
    if (root) walkElement(root, 0, 1);

    const REST_MISSING = "\n... [truncated: the rest of the page is not listed here]";
    let out = "";

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const addition = (out ? "\n" : "") + line;

      if (out.length + addition.length > MAX_OUTPUT) {
        return out + REST_MISSING;
      }

      out += addition;
    }

    if (stoppedEarly) out += REST_MISSING;
    else if (hitWalkLimit) out += `${out ? "\n" : ""}... [truncated after ${MAX_WALK_ELEMENTS} elements]`;

    return out;
  };
})();
