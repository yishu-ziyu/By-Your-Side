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
  const nameOf = (node: Element) => (node.getAttribute("aria-label") || (node.tagName === "INPUT" ? (node as HTMLInputElement).value : (node as HTMLElement).innerText ?? node.textContent ?? "") || node.getAttribute("title") || "").trim().replace(/\s+/g, " ");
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
    const name = nameOf(node);
    if (name && (button || name.length <= 40)) names.push(name);
  }
  return names;
}

// WHY: the one place that says what Enter or Space will set off. It runs in whichever page holds the focus, so an embedded page is judged by the same code as the page around it.
export function keyEffectInPage(enter: boolean, shiftOnly: boolean, overlayAttr: string, kindOf: KindOf, sendButtonOf: typeof enterSendButtonInPage, placeOf: typeof buttonPlaceInPage, payNamesOf: typeof payNamesNearInPage): KeyEffect {
  const effect: KeyEffect = { ownOverlay: false, pay: [], acts: [], place: null, send: "", label: "" };
  let el = document.activeElement as HTMLElement | null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  if (!el) return effect;
  for (let node: Element | null = el; node && !effect.ownOverlay;) {
    effect.ownOverlay = !!node.closest(`[${overlayAttr}]`);
    const root = node.getRootNode();
    node = "host" in root ? root.host as Element : null;
  }
  const clean = (text: unknown) => String(text ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const use = (control: Element) => {
    effect.acts = [control.getAttribute("aria-label"), control.getAttribute("title"), control.tagName === "INPUT" ? (control as HTMLInputElement).value : (control as HTMLElement).innerText ?? control.textContent].map(clean).filter(Boolean);
    effect.place = placeOf(control);
    effect.label = effect.acts.find(name => kindOf(name)) ?? "";
    return effect.label ? kindOf(effect.label) : null;
  };
  const type = el.tagName === "INPUT" ? (el.getAttribute("type") ?? "text").toLowerCase() : "";
  const multi = el.tagName === "TEXTAREA" || el.isContentEditable;

  if (!multi && (!type || /^(button|submit|reset|image)$/.test(type))) {
    const own = el.closest('button,[role="button"],input[type="submit"],input[type="button"],input[type="image"],a,summary,[role="link"],[role*="menuitem"],[role="option"],[role="tab"],[role="treeitem"],[onclick]');
    if (!own) return effect;
    const kind = use(own);
    effect.pay = effect.acts;
    effect.send = kind === "send" ? "always" : kind === "reply" ? "with_draft" : "";
    return effect;
  }
  if (!enter) return effect;
  const content = ((el as HTMLTextAreaElement).value ?? el.innerText ?? "").trim();
  const form = el.closest("form");

  if (multi) {
    // WHY: a whole editable page is a document being written, not a message box.
    if (shiftOnly || el.tagName === "BODY") return effect;
    const button = sendButtonOf(el, kindOf);
    if (content || (button && form)) { effect.send = "always"; effect.label = button ? clean(button.getAttribute("aria-label") || button.innerText || (button as HTMLInputElement).value) || "发送" : "回车发送"; }
    return effect;
  }
  effect.pay = payNamesOf(el);
  const submitter = [...(el as HTMLInputElement).form?.elements ?? []].find(node => "type" in node && (node.type === "submit" || node.type === "image"));
  const kind = submitter ? use(submitter) : null;
  if (kind) { effect.send = kind === "send" || content ? "always" : ""; return effect; }
  if (/^(checkbox|radio|file|range|color|search)$/.test(type) || el.closest('[role="search"],[role="searchbox"]')) return effect;
  const about = [el.getAttribute("name"), el.getAttribute("placeholder"), el.getAttribute("aria-label")].join(" ");
  if (/search|搜|查找/i.test(about) && !/消息|回复|评论|message|reply|comment/i.test(about)) return effect; // WHY: hardcode-ok field names on the page, not user words
  const button = sendButtonOf(el, kindOf);
  const label = button ? clean(button.getAttribute("aria-label") || button.innerText || (button as HTMLInputElement).value) : "";
  // WHY: "send code" beside a sign-in form is its own button; Enter there signs in.
  if (button && (form || content) && !/验证码|校验码|动态码|code/i.test(label)) { effect.send = "always"; effect.label = label; } // WHY: hardcode-ok button label on the page, not user words
  return effect;
}
