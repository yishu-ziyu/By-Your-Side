import { fullerText, RANGE_INPUT_TYPES } from "../../../shared/page-readout.js";
import { SENSITIVE_FIELD_NAME } from "../../../shared/trace-sanitize.js";

(function () {
  const ns = (window.__sideagent ??= {});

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

  const prevRefs = new WeakMap<Element, number>();

  function pad(depth: number): string {
    return "  ".repeat(depth);
  }

  function clean(s: string, max: number): string {
    const t = s.replace(/\s+/g, " ").trim().replace(/"/g, "'");

    return t.length > max ? `${t.slice(0, max - 3)}...` : t;
  }

  ns.snapshot = function snapshot(scope?: string): string {
    const viewportOnly = scope === "viewport";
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
      const st = getComputedStyle(el);

      return st.display === "contents" && st.visibility !== "hidden" && st.visibility !== "collapse";
    }

    function isVisible(el: Element): boolean {
      const anyEl = el as unknown as { checkVisibility?: (o?: CheckVisibilityOptions) => boolean };

      if (typeof anyEl.checkVisibility === "function") {
        try {
          if (!anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        } catch {
        }
      } else {
        const st = getComputedStyle(el);

        if (st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return false;

        if (st.opacity === "0") return false;
      }

      const r = el.getBoundingClientRect();

      return r.width > 0 && r.height > 0;
    }

    function parentAcrossShadow(el: Element): Element | null {
      if (el.parentElement) return el.parentElement;
      const root = el.getRootNode();

      return root instanceof ShadowRoot ? root.host : null;
    }

    function inViewport(el: Element, r: DOMRect = el.getBoundingClientRect()): boolean {
      let left = Math.max(r.left, 0);
      let top = Math.max(r.top, 0);
      let right = Math.min(r.right, window.innerWidth);
      let bottom = Math.min(r.bottom, window.innerHeight);

      if (right <= left || bottom <= top) return false;
      if (getComputedStyle(el).position === "fixed") return true;
      let cur = parentAcrossShadow(el);

      while (cur && cur !== document.body && cur !== document.documentElement) {
        const st = getComputedStyle(cur);

        if (st.display === "contents") { cur = parentAcrossShadow(cur); continue; }
        const clipX = /^(auto|scroll|hidden|clip)$/.test(st.overflowX);
        const clipY = /^(auto|scroll|hidden|clip)$/.test(st.overflowY);

        if (clipX || clipY) {
          const ar = cur.getBoundingClientRect();

          if (clipX) { left = Math.max(left, ar.left); right = Math.min(right, ar.right); }
          if (clipY) { top = Math.max(top, ar.top); bottom = Math.min(bottom, ar.bottom); }
          if (right <= left || bottom <= top) return false;
        }

        if (st.position === "fixed") break;
        cur = parentAcrossShadow(cur);
      }

      return true;
    }

    function cssLoc(el: Element): string {
      const elId = (el as HTMLElement).id;

      if (elId) return `#${CSS.escape(elId)}`;
      const parts: string[] = [];
      let cur: Element | null = el;

      while (cur) {
        const tag = cur.tagName.toLowerCase();

        if (tag === "body" || tag === "html") {
          parts.unshift(tag);
          break;
        }

        const id = (cur as HTMLElement).id;

        if (id) {
          parts.unshift(`#${CSS.escape(id)}`);
          break;
        }

        const parent: Element | null = cur.parentElement;

        if (!parent) {
          parts.unshift(tag);
          break;
        }

        let idx = 1;

        for (const sib of Array.from(parent.children)) {
          if (sib === cur) break;

          if (sib.tagName === cur.tagName) idx += 1;
        }

        parts.unshift(`${tag}:nth-of-type(${idx})`);
        cur = parent;
      }

      return parts.join(" > ");
    }

    function fullPart(el: Element, shown: string): string {
      const full = fullerText(shown, [el.getAttribute("title"), el.getAttribute("aria-label"), el.getAttribute("aria-description")]);

      return full ? ` full="${clean(full, MAX_TEXT_LINE)}"` : "";
    }

    function textOrName(el: Element): string {
      return clean(el.textContent ?? "", MAX_LABEL) || clean(el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "", MAX_LABEL);
    }

    function emitLine(el: Element, text: string): string {
      const n = assignRef(el);
      described.add(el);

      const loc = cssLoc(el);

      // WHY: 外层很深的网页一条路径就近千字，会吃光整份快照的篇幅，把后面的输入框和按钮截掉；用编号就能操作，过长的路径不写。
      return loc.length > MAX_LOC ? `[ref=${n}] ${text}` : `[ref=${n}] ${text} loc=css:${loc}`;
    }

    function describe(el: Element): string | null {
      const tag = el.tagName.toLowerCase();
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

        return emitLine(el, `${d}]`);
      }

      if (tag === "textarea") {
        const ph = clean(el.getAttribute("placeholder") ?? "", MAX_LABEL);
        const name = clean(el.getAttribute("aria-label") ?? (el as HTMLTextAreaElement).labels?.[0]?.textContent ?? el.getAttribute("name") ?? "", MAX_LABEL);

        return emitLine(el, `textarea${name ? ` "${name}"` : ""}${ph ? ` placeholder="${ph}"` : ""}`);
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

      return emitLine(el, label ? `${kind} "${label}"${draftIn(el, label)}${fullPart(el, el.textContent ?? "")}` : kind);
    }

    function draftIn(el: Element, label: string): string {
      if (el.getAttribute("contenteditable") === null || SENSITIVE_FIELD_NAME.test(label)) return "";
      const written = clean(el.textContent ?? "", MAX_LABEL);

      return written && written !== label ? ` value="${written}"` : "";
    }

    function textInViewport(node: Text, parent: Element): boolean {
      if (!hasNoOwnBox(parent)) return inViewport(parent);
      const range = document.createRange();
      range.selectNodeContents(node);

      return inViewport(parent, range.getBoundingClientRect());
    }

    function processText(node: Text, depth: number): void {
      const parent = node.parentElement;

      if (!parent) return;

      if (described.has(parent)) return;
      const s = (node.textContent ?? "").replace(/\s+/g, " ").trim();

      if (!s) return;

      if (viewportOnly && !textInViewport(node, parent)) return;
      const line = s.length > MAX_TEXT_LINE ? `${s.slice(0, MAX_TEXT_LINE - 3)}...` : s;
      pushLine(`${pad(depth)}text: ${line}${fullPart(parent, s)}`);
    }

    function walkChildren(root: Document | Element | ShadowRoot, depth: number): void {
      for (const child of Array.from(root.childNodes)) {
        if (collectedChars > MAX_OUTPUT) stoppedEarly = true;
        if (stoppedEarly || hitWalkLimit) return;
        if (child.nodeType === 1) walkElement(child as Element, depth);
        else if (child.nodeType === 3) processText(child as Text, depth);
      }
    }

    function walkElement(el: Element, depth: number): void {
      if (collectedChars > MAX_OUTPUT) return;
      if (++visitedElements > MAX_WALK_ELEMENTS) { hitWalkLimit = true; return; }
      const tag = el.tagName.toLowerCase();

      if (SKIP_TAGS.has(tag)) return;

      const boxless = hasNoOwnBox(el);

      if (!boxless && !isVisible(el)) return;

      if (tag === "iframe") {
        const src = clean(el.getAttribute("src") ?? "about:blank", 120);

        if (viewportOnly) {
          if (!inViewport(el)) return;
          pushLine(`${pad(depth)}[iframe src=${src} not-expanded]`);

          return;
        }

        pushLine(`${pad(depth)}[iframe src=${src}]`);
        const doc = (el as HTMLIFrameElement).contentDocument;

        if (doc?.documentElement) walkChildren(doc, depth + 1);

        return;
      }

      if (!boxless && (!viewportOnly || inViewport(el))) {
        const d = describe(el);

        if (d) pushLine(pad(depth) + d);
      }

      if (el.shadowRoot) walkChildren(el.shadowRoot, depth + 1);
      walkChildren(el, depth);
    }

    if (document.documentElement) walkElement(document.documentElement, 0);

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
