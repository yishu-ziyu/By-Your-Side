type KindOf = (text: string) => "send" | "reply" | null;

export function enterSendButtonInPage(el: HTMLElement, kindOf: KindOf): HTMLElement | undefined {
  const content = ((el as HTMLTextAreaElement).value ?? el.innerText ?? "").trim();
  const isSend = (b: HTMLElement) => { const kind = kindOf(b.getAttribute("aria-label") || b.innerText || (b as HTMLInputElement).value || ""); return kind === "send" || (kind === "reply" && !!content); };
  const shown = (node: Element) => node.getClientRects().length > 0;
  const find = (scope: Element) => { const all = [...scope.querySelectorAll<HTMLElement>("button,[role=button],input[type=submit]")].filter(isSend); return all.find(shown) ?? all[0]; };
  const form = el.closest("form,[role=dialog],[role=form]");
  if (form) return find(form);

  // WHY: display:contents 的外层没有版面，不算层数。遇到主内容区、整页或别的输入框就停，免得拿到别处的发送按钮。
  for (let scope = el.parentElement, boxes = 0; scope && boxes < 8; scope = scope.parentElement) {
    if (scope.matches("main,[role=main],body,html")) return undefined;
    if ([...scope.querySelectorAll("textarea,[contenteditable=true]")].some(other => !el.contains(other) && !other.contains(el) && shown(other))) return undefined;
    const button = find(scope);
    if (button) return button;
    if (getComputedStyle(scope).display !== "contents") boxes += 1;
  }

  return undefined;
}

export function enterSendRectInPage(el: HTMLElement, kindOf: KindOf, buttonOf: typeof enterSendButtonInPage): { left: number; top: number; width: number; height: number } {
  const button = buttonOf(el, kindOf);
  const target = button && button.getClientRects().length > 0 ? button : el;
  let r = target.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) { target.scrollIntoView({ block: "center" }); r = target.getBoundingClientRect(); }
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

export function enterWouldSendInPage(kindOf: KindOf, buttonOf: typeof enterSendButtonInPage): { label: string; send: boolean } | null {
  let el = document.activeElement as HTMLElement | null;
  while (el && (el as HTMLIFrameElement).contentDocument === undefined && el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  if (!el) return null;
  Object.defineProperty(window, "__sideagentEnterTarget", { value: el, configurable: true, enumerable: false });
  const multi = el.tagName === "TEXTAREA" || el.isContentEditable;
  const content = ((el as HTMLTextAreaElement).value ?? el.innerText ?? "").trim();
  const button = buttonOf(el, kindOf);
  return { label: button ? (button.getAttribute("aria-label") || button.innerText || (button as HTMLInputElement).value || "发送").trim() : "回车发送", send: (multi && !!content) || (!!button && !!el.closest("form")) };
}

export function keyPayCandidatesInPage(enter: boolean): { focused: boolean; frame: boolean; names: string[] } {
  let el = document.activeElement as HTMLElement | null;
  while (el && (el as HTMLIFrameElement).contentDocument === undefined && el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  const focused = document.hasFocus();
  if (!el) return { focused, frame: false, names: [] };
  if (/^(IFRAME|FRAME)$/.test(el.tagName)) return { focused, frame: true, names: [] };
  const nameOf = (node: Element) => (node.getAttribute("aria-label") || (node.tagName === "INPUT" ? (node as HTMLInputElement).value : (node as HTMLElement).innerText ?? node.textContent ?? "") || node.getAttribute("title") || "").trim().replace(/\s+/g, " ");
  const own = el.closest('button,[role="button"],input[type="submit"],input[type="button"],input[type="image"],a');
  if (own) return { focused, frame: false, names: [nameOf(own)] };
  if (!enter || el.tagName === "TEXTAREA" || el.isContentEditable) return { focused, frame: false, names: [] };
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
  return { focused, frame: false, names };
}
