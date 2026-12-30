import type { readFieldInPage } from "../../shared/field-read-in-page.js";

export function snapshotSendScopeInPage(target: Element | null, readField: typeof readFieldInPage, sensitiveName: string): string | null {
  if (!target?.isConnected) return null;
  const owner = target.closest('button,[role="button"],input[type="submit"],input[type="button"],a') ?? target;
  const form = ("form" in owner && owner.form instanceof HTMLFormElement ? owner.form : null) ?? owner.closest("form");
  let scope: Element | null = form;
  const fieldsIn = (node: Element) => [...node.querySelectorAll<HTMLElement>("textarea,input,select,[contenteditable]")].filter(field => /^(TEXTAREA|INPUT|SELECT)$/.test(field.tagName) || field.isContentEditable);
  let nearest: Element | null = null;
  if (!scope) {
    for (let node = owner.parentElement; node && node !== document.body && node !== document.documentElement && !scope; node = node.parentElement) {
      const shown = fieldsIn(node).filter(field => field.getClientRects().length > 0);
      if (shown.length) nearest ??= node;
      // WHY: a tick box or a sort menu beside the button is not where the words are written.
      if (shown.some(field => field.tagName !== "SELECT" && !/^(checkbox|radio|button|submit|image|reset|file|range|color|hidden|search|password)$/i.test(field.getAttribute("type") ?? ""))) scope = node;
      if (node.matches("dialog,[role=dialog],[role=form]")) break;
    }
  }
  const read = (scope: Element | null, unread: Array<{ value: { name: string }; checked: null; unread: true }> = []): string | null => {
    const seen = new Set<Element>();
    const candidates = scope ? [...fieldsIn(scope), ...(scope instanceof HTMLFormElement ? [...scope.elements] : [])] : [];
    const fields: Array<{ value: NonNullable<ReturnType<typeof readFieldInPage>>; checked: boolean | null }> = [];
    let chars = 0;
    for (const field of candidates) {
      if (!(field instanceof HTMLElement) || seen.has(field) || !field.getClientRects().length) continue;
      seen.add(field);
      if (field instanceof HTMLInputElement && !/^(text|search|email|url|tel|number|checkbox|radio)$/i.test(field.type)) continue;
      if (field.isContentEditable && field.parentElement?.isContentEditable) continue;
      const value = readField.call(field, null, 1_000_000, sensitiveName);
      if (!value) continue;
      if (value.sensitive || value.value === undefined || value.truncated) return null;
      chars += value.value.length;
      fields.push({ value, checked: field instanceof HTMLInputElement && /^(checkbox|radio)$/i.test(field.type) ? field.checked : null });
      if (fields.length > 100 || chars > 1_000_000) return null;
    }
    return JSON.stringify([...fields, ...unread]);
  };

  // WHY: a wider place that holds an unrelated secret cannot be read; what stands right beside the button still can, but the reader has to know that something was left out.
  const wide = scope && read(scope);

  return wide ?? (scope && (!nearest || nearest === scope) ? null : read(nearest, scope ? [{ value: { name: "" }, checked: null, unread: true }] : []));
}
