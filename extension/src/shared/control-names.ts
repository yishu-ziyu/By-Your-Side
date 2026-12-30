// WHY: kept by the translation script in the extension's own world, the only one where the words it replaced are known. A page without our translation has none, and is read as it stands.
export interface OriginalWords {
  wordsOf: (el: Element) => string | null;
  sourceOf: (el: Element) => Element;
}

declare global {
  // WHY: a global read from inside page scripts has to be declared with var.
  var __bysTranslation: OriginalWords | undefined;
}

export interface ClickNames { plate: string; buttons: string[]; frame?: boolean }

// WHY: the one place that says which control a click belongs to and what it is called. It is sent into pages as source, so everything it needs stays inside.
export function readNamesInPage(t: Element | string | null, px: number, py: number): ClickNames {
  const clean = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const original = globalThis.__bysTranslation;
  const textOf = (n: Element) => original?.wordsOf(n) ?? ((n as HTMLElement).innerText || (n as HTMLInputElement).value || n.textContent);
  let el: Element | null | undefined;

  if (typeof t === "string") el = window.__sideagent?.dom?.resolve(t);
  else if (t) el = t;
  else {
    el = document.elementFromPoint(px, py);

    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(px, py);

      if (!inner || inner === el) break;
      el = inner;
    }
  }

  if (!el) return { plate: "", buttons: [] };
  if (original) el = original.sourceOf(el);
  const control = el.closest('button,[role="button"],input[type="submit"],input[type="button"],a') ?? el;
  const buttons = [control.getAttribute("aria-label"), control.getAttribute("title"), textOf(control)].map(clean).filter(Boolean);

  // WHY: a form's own button goes by its name; only a nameless one is called "提交表单".
  if ("form" in el && el.form && "type" in el && (el.type === "submit" || el.type === "image")) return { plate: buttons[buttons.length - 1] || "提交表单", buttons };

  return { plate: t === null ? "" : clean(el.getAttribute("aria-label") || el.getAttribute("title") || textOf(el)), buttons, frame: t === null && /^(IFRAME|FRAME)$/.test(el.tagName) };
}
