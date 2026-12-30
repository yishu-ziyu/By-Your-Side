// WHY: kept by the translation script in the extension's own world, the only one where the words it replaced are known. A page without our translation has none, and is read as it stands.
export interface OriginalWords {
  // WHY: true once anything was written; a copy the page made of a translation outlives our own restore, so it never goes back.
  used: boolean;
  // WHY: null means the control shows nothing of ours. The others are further readings to judge too, when a word cannot be traced to one original for certain.
  wordsOf: (el: Element) => { innerText: string; textContent: string; others: string[] } | null;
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
  const textsOf = (n: Element) => { const words = original?.wordsOf(n), read = words ?? (n as HTMLElement); return [read.innerText || (n as HTMLInputElement).value || read.textContent, ...words?.others ?? []].map(clean).filter(Boolean); };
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
  const attributes = [control.getAttribute("aria-label"), control.getAttribute("title")].map(clean).filter(Boolean), texts = textsOf(control);
  const buttons = [...attributes, ...texts];

  // WHY: a form's own button goes by its name; only a nameless one is called "提交表单".
  if ("form" in el && el.form && "type" in el && (el.type === "submit" || el.type === "image")) return { plate: texts[0] || attributes.at(-1) || "提交表单", buttons };

  return { plate: t === null ? "" : clean(el.getAttribute("aria-label") || el.getAttribute("title") || textsOf(el)[0]), buttons, frame: t === null && /^(IFRAME|FRAME)$/.test(el.tagName) };
}
