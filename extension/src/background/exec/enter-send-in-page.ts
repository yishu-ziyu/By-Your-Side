type KindOf = (text: string) => "send" | "reply" | null;

export function enterSendButtonInPage(el: HTMLElement, kindOf: KindOf): HTMLElement | undefined {
  const content = ((el as HTMLTextAreaElement).value ?? el.innerText ?? "").trim();
  const isSend = (b: HTMLElement) => {
    const own = b.getAttribute("aria-label"), words = own ? null : globalThis.__bysTranslation?.wordsOf(b), read = words ?? b;
    return [own || read.innerText || (b as HTMLInputElement).value || read.textContent || "", ...words?.others ?? []].some(name => { const kind = kindOf(name); return kind === "send" || (kind === "reply" && !!content); });
  };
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
