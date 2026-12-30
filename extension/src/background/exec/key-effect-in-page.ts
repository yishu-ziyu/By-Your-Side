import type { ButtonPlace, buttonPlaceInPage } from "../../shared/commit-label.js";
import type { enterSendButtonInPage } from "./enter-send-in-page.js";

type KindOf = (text: string) => "send" | "reply" | null;

export interface KeyEffect {
  ownOverlay: boolean;
  pay: string[];
  acts: string[];
  place: ButtonPlace | null;
  send: "" | "always" | "with_draft";
  label: string;
}

export function payNamesNearInPage(el: HTMLElement): string[] {
  const namesOf = (node: Element) => {
    const words = globalThis.__bysTranslation?.wordsOf(node), read = words ?? (node as HTMLElement);
    const name = node.getAttribute("aria-label") || (node.tagName === "INPUT" ? (node as HTMLInputElement).value : read.innerText || read.textContent) || node.getAttribute("title") || "";
    return [name, ...node.hasAttribute("aria-label") ? [] : words?.others ?? []].map(text => text.trim().replace(/\s+/g, " "));
  };
  const form = (el as HTMLInputElement).form ?? el.closest("form");
  let region: Element | null = form ?? el.closest('[role="dialog"],[role="form"]');
  if (!region) {
    region = el.parentElement;
    // WHY: display:contents 的外层没有版面，不算一层；算进去就够不到旁边的付款按钮。
    for (let boxes = 0; region?.parentElement && region.parentElement !== el.ownerDocument.body; region = region.parentElement) {
      if (getComputedStyle(region).display !== "contents" && ++boxes >= 3) break;
    }
  }
  const BUTTONS = 'button,[role="button"],input[type="submit"],input[type="button"],input[type="image"]';
  const nodes = [...(form ? [...form.elements] : []), ...(region && region !== el.ownerDocument.body && region !== el.ownerDocument.documentElement ? region.querySelectorAll(`${BUTTONS},a,[onclick]`) : [])];
  const names: string[] = [];
  for (const node of nodes) {
    if (node === el) continue;
    const button = node.matches(BUTTONS);
    if (!button && !node.matches("a,[onclick]")) continue;
    names.push(...namesOf(node).filter(name => name && (button || name.length <= 40)));
  }
  return names;
}

// WHY: a page can make anything focusable act on a key. A short text on its own is read as that control; a dialog, a list or a whole passage is only where the focus rests.
export function unmarkedControlInPage(el: HTMLElement): Element | null {
  const pointed = el.getAttribute("aria-activedescendant");
  const active = pointed ? document.querySelector(`#${CSS.escape(pointed)}`) : null;
  if (active) return active;
  if (el === document.body || /^(dialog|alertdialog|document|main|region|list|listbox|menu|grid|table|tree|tablist|toolbar|group|log|feed|article)$/.test(el.getAttribute("role") ?? "")) return null;
  const read = globalThis.__bysTranslation?.wordsOf(el) ?? el, name = (read.innerText || read.textContent || "").trim();

  return name.length <= 40 && !el.querySelector("button,a,input,select,textarea,[role=button],[tabindex]") ? el : null;
}

// WHY: the one place that says what Enter or Space will set off. It runs in whichever page holds the focus, so an embedded page is judged by the same code as the page around it.
export function keyEffectInPage(enter: boolean, held: "" | "shift" | "other", overlayAttr: string, kindOf: KindOf, sendButtonOf: typeof enterSendButtonInPage, placeOf: typeof buttonPlaceInPage, payNamesOf: typeof payNamesNearInPage, controlOf: typeof unmarkedControlInPage): KeyEffect {
  // WHY: the focus can rest on a link copied into our translation; the page's own link is what it stands for.
  const onPage = (node: HTMLElement) => (globalThis.__bysTranslation?.sourceOf(node) ?? node) as HTMLElement;
  const effect: KeyEffect = { ownOverlay: false, pay: [], acts: [], place: null, send: "", label: "" };
  let el = document.activeElement as HTMLElement | null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  if (!el) return effect;
  for (let node: Element | null = el; node && !effect.ownOverlay;) {
    effect.ownOverlay = !!node.closest(`[${overlayAttr}]`);
    const root = node.getRootNode();
    node = "host" in root ? root.host as Element : null;
  }
  el = onPage(el);
  const clean = (text: unknown) => String(text ?? "").trim().replace(/\s+/g, " ").slice(0, 2000);
  // WHY: an icon button shows no text of its own; its name is only in the markup.
  const namesOf = (node: Element) => { const words = globalThis.__bysTranslation?.wordsOf(node), read = words ?? (node as HTMLElement); return [read.innerText || (node as HTMLInputElement).value || read.textContent, ...words?.others ?? []].map(clean); };
  const nameOf = (node: Element) => namesOf(node)[0]!;
  const use = (control: Element) => {
    effect.acts = [clean(control.getAttribute("aria-label")), clean(control.getAttribute("title")), ...namesOf(control)].filter(Boolean);
    effect.place = placeOf(control);
    const label = effect.acts.find(name => kindOf(name)) ?? "";
    effect.label = label.slice(0, 40);
    return label ? kindOf(label) : null;
  };
  const askToSend = (button: HTMLElement | undefined) => { effect.send = "always"; effect.label = button ? (clean(button.getAttribute("aria-label")) || nameOf(button) || "发送").slice(0, 40) : "回车发送"; };
  const type = el.tagName === "INPUT" ? (el.getAttribute("type") ?? "text").toLowerCase() : "";
  const multi = el.tagName === "TEXTAREA" || el.isContentEditable;

  if (!multi && (!type || /^(button|submit|reset|image)$/.test(type))) {
    const own = el.closest('button,[role="button"],input[type="submit"],input[type="button"],input[type="image"],a,summary,[role="link"],[role*="menuitem"],[role="option"],[role="tab"],[role="treeitem"],[onclick]');
    const control = own ?? controlOf(el);
    const kind = control ? use(control) : null;
    effect.pay = effect.acts;
    if (kind) effect.send = ({ send: "always", reply: "with_draft" } as const)[kind];
    // WHY: a component can hold the focus without showing what is in it, so what stands beside it has to tell.
    const hides = !own && !kind && el !== document.body && (el.tagName.includes("-") || !!el.shadowRoot || !nameOf(el));

    if (hides) {
      effect.pay = [...effect.pay, ...payNamesOf(el)];
      const button = enter ? sendButtonOf(el, kindOf) : undefined;
      if (button) askToSend(button);
    }

    return effect;
  }
  if (!enter) return effect;
  const content = ((el as HTMLTextAreaElement).value ?? el.innerText ?? "").trim();
  const form = el.closest("form");

  if (multi) {
    // WHY: a whole editable page is a document being written, not a message box.
    if (held === "shift" || (!held && el.tagName === "BODY")) return effect;
    const button = sendButtonOf(el, kindOf);
    if (content || (button && form)) askToSend(button);
    return effect;
  }
  effect.pay = payNamesOf(el);
  const submitter = [...(el as HTMLInputElement).form?.elements ?? []].find(node => "type" in node && (node.type === "submit" || node.type === "image"));
  const kind = submitter ? use(submitter) : null;
  if (kind) { effect.send = kind === "send" || content ? "always" : ""; return effect; }
  if (/^(checkbox|radio|file|range|color)$/.test(type)) return effect;
  const about = [el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("aria-label")].join(" ");
  const search = type === "search" || !!el.closest('[role="search"],[role="searchbox"]') || (/search|搜|查找/i.test(about) && !/消息|回复|评论|message|reply|comment/i.test(about)); // WHY: hardcode-ok field names on the page, not user words
  if (search && !form) return effect;
  const button = sendButtonOf(el, kindOf);
  const label = button ? clean(button.getAttribute("aria-label")) || nameOf(button) : "";
  // WHY: "send code" beside a sign-in form is its own button; Enter there signs in.
  if (button && (form || content) && !/验证码|校验码|动态码|code/i.test(label)) askToSend(button); // WHY: hardcode-ok button label on the page, not user words
  return effect;
}
