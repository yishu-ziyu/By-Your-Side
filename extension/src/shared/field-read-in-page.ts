export type PageField = { name: string; value?: string; sensitive?: true; truncated?: true; select?: true; optionValue?: string; slot?: string };

// WHY: the only place that decides whether a field holds a secret; every other reader asks it, since copies of the rule had drifted apart and let some passwords and codes through.
export function readFieldInPage(this: unknown, target: string | null, max: number, sensitiveName: string, withSlot = false, writeId?: string): PageField | null {
  let el: Element | null | undefined = this instanceof Element ? this : null;

  if (!el && target) el = window.__sideagent?.dom?.resolve(target);

  if (!el && !target) {
    el = document.activeElement;

    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  }

  if (!el) return null;
  const host = (el.getRootNode?.() as ShadowRoot | undefined)?.host;

  if (host?.tagName === "INPUT" && (host as HTMLInputElement).type === "time") el = host;
  const field = el as HTMLElement & HTMLInputElement & { selectedOptions: HTMLCollectionOf<HTMLOptionElement> };
  const tag = field.tagName.toLowerCase();
  const labelOf = (node: HTMLElement, max = 40): string => {
    const byAttr = node.getAttribute("aria-labelledby");
    const byText = byAttr ? byAttr.split(/\s+/).map((id) => node.ownerDocument.getElementById(id)?.textContent ?? "").join(" ") : "";
    const labels = "labels" in node ? (node as HTMLInputElement).labels : null;
    const placeholder = "placeholder" in node ? (node as HTMLInputElement).placeholder : "";

    return (node.getAttribute("aria-label") || byText || labels?.[0]?.textContent || placeholder || node.getAttribute("title") || "")
      .replace(/\s+/g, " ").trim().slice(0, max);
  };
  const name = labelOf(field);
  const editable = tag === "input" || tag === "textarea" || field.isContentEditable;
  const normalize = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").toLowerCase();
  const sensitive = editable && ((tag === "input" && (field.type === "password" || field.hasAttribute("data-bys-was-password")))
    // WHY: 下面按词匹配会把连字符拆开，用标准写法命名的卡号、验证码栏要按原样认；只认这几种，邮件的 cc- 栏照常可读。
    || /one-time-code|\bcc-(num|csc|exp)/i.test([field.getAttribute("autocomplete"), field.getAttribute("name"), field.id].join(" "))
    || new RegExp(sensitiveName, "i").test([field.getAttribute("name"), field.id, labelOf(field, 1000), field.getAttribute("placeholder"), field.getAttribute("aria-label"), field.getAttribute("title")].map((part) => normalize(String(part ?? ""))).join(" ")));

  if (tag === "input" && field.type === "password") field.setAttribute("data-bys-was-password", "");

  const computeSlot = (): string | undefined => {
    const kind = tag === "select" ? "select" : tag === "textarea" ? "textarea" : tag === "input" ? "input" : field.isContentEditable ? "editable" : "";

    if (!kind) return undefined;
    const scopeRoot: ParentNode = ("form" in field && field.form instanceof HTMLFormElement ? field.form : null) ?? field.closest("form") ?? field.ownerDocument;
    const candidates = scopeRoot.querySelectorAll("input,textarea,select,[contenteditable]");
    let ordinal = 0;
    let scanned = 0;
    const normName = name.toLowerCase();

    for (const item of candidates) {
      if (scanned >= 200) break;
      const cand = item as HTMLElement;
      const cTag = cand.tagName.toLowerCase();

      if (cTag !== "input" && cTag !== "textarea" && cTag !== "select" && (!cand.isContentEditable || cand.parentElement?.isContentEditable)) continue;

      if (cTag === "input" && (cand as HTMLInputElement).type === "hidden") continue;
      scanned += 1;

      if (cand === field) break;
      const cKind = cTag === "select" ? "select" : cTag === "textarea" ? "textarea" : cTag === "input" ? "input" : "editable";

      if (cKind === kind && labelOf(cand).toLowerCase() === normName) ordinal += 1;
    }

    return `${kind}:${sensitive ? "" : name}#${ordinal}`.slice(0, 80);
  };

  let slot: string | undefined;

  if (withSlot) {
    slot = computeSlot();

    if (writeId && (editable || tag === "select")) {
      field.setAttribute("data-bys-write-id", writeId);

      if (slot) field.setAttribute("data-bys-write-slot", slot);
    }
  }

  if (sensitive) return { name, sensitive: true, ...(slot ? { slot } : {}) };

  if (max === 0) return { name, ...(slot ? { slot } : {}) };
  let value: string;
  let optionValue: string | undefined;

  if (tag === "select") {
    value = [...field.selectedOptions].map((option) => option.text.trim()).join(", ");
    optionValue = [...field.selectedOptions].map((option) => option.value).join(", ");
  } else if (tag === "input" || tag === "textarea") value = String(field.value ?? "");
  else if (field.isContentEditable) value = field.innerText;
  else return null;

  return {
    name,
    value: value.length > max ? value.slice(0, max) : value,
    ...(value.length > max ? { truncated: true as const } : {}),
    ...(tag === "select" ? { select: true as const, optionValue } : {}),
    ...(slot ? { slot } : {}),
  };
}

export function looksLikeCard(value: string): boolean {
  const digits = value.replace(/[\s-]/g, "");

  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;

  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);

    if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }

  return sum % 10 === 0;
}
