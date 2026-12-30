import type { CommitKind } from "../../shared/commit-label.js";
import type { SendConfirmField, SendConfirmFields } from "../../../../shared/protocol.js";
import type { readFieldInPage } from "../../shared/field-read-in-page.js";

export interface CommitContext { content: string; values: string; fields?: SendConfirmFields; rect: { left: number; top: number; width: number; height: number } }

export function commitContextInPage(x: number, y: number, kind: CommitKind, sensitiveName: string, read: typeof readFieldInPage, secretFormat: string): CommitContext | null {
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
  const shown: string[] = [], values: string[] = [];
  // WHY: one list over the protocol's limit would get the whole confirmation message rejected, leaving nothing to confirm with.
  const ITEMS_MAX = 60, CHOICES_MAX = 60, VALUE_MAX = 500;
  const items: SendConfirmField[] = [], empty: string[] = [], groups = new Map<unknown, SendConfirmField>();
  // WHY: 上卡的字都从这里过：先遮再截断，否则被截短的密钥认不出来，开头会露出去。
  const cut = (text: string, max: number) => {
    const safe = text.replace(new RegExp(secretFormat, "g"), "••••");

    return safe.length > max ? safe.slice(0, max - 1) + "…" : safe;
  };
  const listed = scope ? [...scope.querySelectorAll<HTMLInputElement>(FIELDS), ...(form ? [...form.elements] as HTMLInputElement[] : [])]
    .filter((node, i, all) => all.indexOf(node) === i && !/^(hidden|submit|button|image|reset)$/.test(node.type) && node.getClientRects().length > 0 && node.tagName !== "FIELDSET") : [];

  const groupName = (box: Element) => {
    const legend = box.tagName === "FIELDSET" ? [...box.children].find(child => child.tagName === "LEGEND") : undefined;
    const by = box.getAttribute("aria-labelledby");
    const referred = by ? by.split(/\s+/).map(id => document.querySelector(`[id="${CSS.escape(id)}"]`)?.textContent ?? "").join(" ") : "";

    return cut(tidy(legend?.textContent || box.getAttribute("aria-label") || referred).replace(/[:：*\s]+$/, ""), 80);
  };
  const boxOf = (field: Element) => {
    const GROUPS = 'fieldset,[role="group"],[role="radiogroup"]';

    for (let box = field.closest(GROUPS); box; box = box.parentElement?.closest(GROUPS) ?? null) if (groupName(box)) return box;

    return null;
  };

  const ownName = (field: HTMLInputElement, picks: boolean) => {
    const label = field.labels?.[0];
    const words = label ? [...label.childNodes].filter(node => !node.contains(field)).map(node => node.textContent).join(" ") : "";
    const own = tidy(field.getAttribute("aria-label") || words || (picks ? "" : field.placeholder) || "").replace(/[:：*\s]+$/, "");

    return own || tidy(picks && field.value !== "on" && field.value || field.name);
  };
  const held = (field: HTMLInputElement, picks: boolean) => {
    if (picks) return field.checked ? "✓" : "";
    if (field instanceof HTMLSelectElement) return tidy((field as HTMLSelectElement).selectedOptions[0]?.text);

    return tidy(field.type === "file" ? [...field.files ?? []].map(file => file.name).join("、") : field.isContentEditable ? field.innerText : field.value);
  };
  const addChoice = (field: HTMLInputElement, option: string) => {
    const radio = field.type === "radio", box = boxOf(field);
    const shared = !!field.name && listed.filter(other => other.type === field.type && other.name === field.name).length > 1;
    const key = radio ? `radio ${field.name || values.length}` : box ?? (shared ? `checkbox ${field.name}` : field);
    let group = groups.get(key);

    if (!group) {
      const title = (box && groupName(box)) || (radio || shared ? cut(tidy(field.name), 80) : "") || option;
      group = radio ? { name: title, picked: null } : { name: title, checked: [], unchecked: [] };
      groups.set(key, group);
      items.push(group);
    }

    if ("picked" in group) { if (field.checked) group.picked = option; }
    else if ("checked" in group) (field.checked ? group.checked : group.unchecked).push(option);
  };

  for (const field of listed) {
    const picks = /^(checkbox|radio)$/.test(field.type);
    const name = ownName(field, picks), value = held(field, picks);
    values.push(value);
    const hidden = !!read.call(field, null, 0, sensitiveName)?.sensitive;
    const label = cut(name, 80);
    if (value) shown.push(picks ? label : (label ? label + "：" : "") + (hidden ? "••••" : cut(value, 60)));
    const title = label || (picks ? "未命名的选项" : "未命名的栏");

    if (picks) addChoice(field, title);
    else if (value) items.push({ name: title, value: hidden ? "••••" : cut(value, VALUE_MAX) });
    else empty.push(title);
  }

  for (const group of groups.values()) {
    if (!("checked" in group)) continue;
    const moreChecked = group.checked.length - CHOICES_MAX;
    const moreUnchecked = group.unchecked.length - Math.max(0, CHOICES_MAX - group.checked.length);
    if (moreChecked > 0) Object.assign(group, { checked: group.checked.slice(0, CHOICES_MAX), moreChecked });
    if (moreUnchecked > 0) Object.assign(group, { unchecked: group.unchecked.slice(0, group.unchecked.length - moreUnchecked), moreUnchecked });
  }

  const omitted = Math.max(0, items.length - ITEMS_MAX) + Math.max(0, empty.length - ITEMS_MAX);
  const fields = items.length || empty.length ? { items: items.slice(0, ITEMS_MAX), empty: empty.slice(0, ITEMS_MAX), ...(omitted ? { omitted } : {}) } : undefined;

  return { content: shown.join("；").slice(0, 600), values: JSON.stringify(values), rect, ...(fields ? { fields } : {}) };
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
