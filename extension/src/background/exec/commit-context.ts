import type { CommitKind } from "../../shared/commit-label.js";

export interface CommitContext { content: string; values: string; rect: { left: number; top: number; width: number; height: number } }

export function commitContextInPage(x: number, y: number, kind: CommitKind, sensitiveName: string): CommitContext | null {
  let el = document.elementFromPoint(x, y);

  while (el?.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return null;
  const owner = el.closest<HTMLElement>('button,[role="button"],input[type="submit"],input[type="button"],input[type="image"],a') ?? el as HTMLElement;
  const r = owner.getBoundingClientRect();
  const rect = { left: r.left, top: r.top, width: r.width, height: r.height };
  const tidy = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

  if (kind === "delete") {
    const item = owner.closest<HTMLElement>('li,tr,article,[role="row"],[role="listitem"],[role="option"],dialog,[role="dialog"],[role="alertdialog"]');
    const buttons = item ? [...item.querySelectorAll<HTMLElement>('button,[role="button"],a')].filter(node => node === owner || /^.{0,6}$/.test(tidy(node.innerText))).map(node => tidy(node.innerText)) : [];
    let text = tidy(item?.innerText);
    for (const button of buttons) if (button) text = tidy(text.replace(button, " "));

    return { content: text.length <= 200 ? text : text.slice(0, 199) + "…", values: "", rect };
  }

  const form = ("form" in owner && owner.form instanceof HTMLFormElement ? owner.form : null) ?? owner.closest("form");
  let scope: Element | null = form;
  const FIELDS = "input,textarea,select,[contenteditable=true]", LOOSE_FIELDS_MAX = 6;
  for (let node = owner.parentElement; !scope && node; node = node.parentElement) if (node.querySelector(FIELDS)) scope = node;
  // WHY: with no closer container the whole page is all there is; on a page full of fields that would list unrelated ones.
  if (scope === document.body && scope.querySelectorAll(FIELDS).length > LOOSE_FIELDS_MAX) scope = null;
  const secret = new RegExp(sensitiveName, "i");
  const shown: string[] = [], values: string[] = [];

  for (const field of scope ? [...scope.querySelectorAll<HTMLInputElement>(FIELDS), ...(form ? [...form.elements] as HTMLInputElement[] : [])].filter((node, i, all) => all.indexOf(node) === i) : []) {
    if (/^(hidden|submit|button|image|reset)$/.test(field.type) || !field.getClientRects().length) continue;
    const label = field.labels?.[0];
    const words = label ? [...label.childNodes].filter(node => !node.contains(field)).map(node => node.textContent).join(" ") : "";
    const name = tidy(field.getAttribute("aria-label") || words || field.placeholder || field.name).replace(/[:：*]+$/, "");
    const picks = /^(checkbox|radio)$/.test(field.type);
    const value = picks ? (field.checked ? "✓" : "") : field instanceof HTMLSelectElement ? tidy((field as HTMLSelectElement).selectedOptions[0]?.text) : tidy(field.type === "file" ? [...field.files ?? []].map(file => file.name).join("、") : field.isContentEditable ? field.innerText : field.value);
    values.push(value);
    if (!value) continue;
    const hidden = field.type === "password" || secret.test([field.name, field.id, name].join(" "));
    shown.push(picks ? name : (name ? name + "：" : "") + (hidden ? "••••" : value.length > 60 ? value.slice(0, 59) + "…" : value));
  }

  return { content: shown.join("；").slice(0, 600), values: JSON.stringify(values), rect };
}

export function enterCommitButtonInPage(space: boolean): { x: number; y: number } | null {
  let el = document.activeElement as HTMLElement | null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  if (!el) return null;
  const own = el.closest<HTMLElement>('button,[role="button"],input[type="submit"],input[type="button"],a');
  const button = own ?? (!space && el instanceof HTMLInputElement ? [...el.form?.elements ?? []].find((node): node is HTMLElement => "type" in node && (node.type === "submit" || node.type === "image")) : undefined);
  if (!button || !button.getClientRects().length) return null;
  let r = button.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) { button.scrollIntoView({ block: "center", behavior: "instant" }); r = button.getBoundingClientRect(); }

  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
