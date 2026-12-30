export interface ControlReader {
  controlOf: (el: Element) => Element | null;
  namesOf: (control: Element, shownText?: (control: Element) => string) => string[];
}

export interface ClickNames { plate: string; buttons: string[]; frame?: boolean }

// WHY: the one place that says which control a click belongs to and what it is called. It is sent into pages as source, so everything it needs stays inside; with share it leaves its reader for the translation script, which must keep the words this step recognises.
export function readNamesInPage(t: Element | string | null, px: number, py: number, share = false): ClickNames {
  const clean = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const controlOf: ControlReader["controlOf"] = el => el.closest('button,[role="button"],input[type="submit"],input[type="button"],a');
  const namesOf: ControlReader["namesOf"] = (control, shownText) => [
    control.getAttribute("aria-label"), control.getAttribute("title"),
    shownText ? shownText(control) : (control as HTMLElement).innerText || (control as HTMLInputElement).value || control.textContent,
  ].map(clean).filter(Boolean);

  if (share) {
    (globalThis as typeof globalThis & { __sideagentControls?: ControlReader }).__sideagentControls = { controlOf, namesOf };
    return { plate: "", buttons: [] };
  }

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
  const label = (n: Element) => clean(n.getAttribute("aria-label") || n.getAttribute("title") || (n as HTMLElement).innerText || n.textContent);
  const buttons = namesOf(controlOf(el) ?? el);

  // WHY: a form's own button goes by its name; only a nameless one is called "提交表单".
  if ("form" in el && el.form && "type" in el && (el.type === "submit" || el.type === "image")) return { plate: buttons[buttons.length - 1] || "提交表单", buttons };

  return { plate: t === null ? "" : label(el), buttons, frame: t === null && /^(IFRAME|FRAME)$/.test(el.tagName) };
}
