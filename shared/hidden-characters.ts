const HIDDEN = "[\\u{200b}-\\u{200d}\\u{2060}\\u{feff}]";

const ANY_HIDDEN = new RegExp(HIDDEN, "u");
const TRAILING_HIDDEN = new RegExp(`${HIDDEN}+$`, "u");
// WHY: 只去掉夹在英文、数字、符号之间或收尾的；表情连接符、中文与泰文断行处的有实际作用，不能动。
const STRAY_HIDDEN = new RegExp(`(?<=[!-~])${HIDDEN}+(?=[!-~])|${HIDDEN}+$`, "gu");

export function hasHidden(text: string): boolean {
  return ANY_HIDDEN.test(text);
}

export function withoutHidden(text: string): string {
  return hasHidden(text) ? text.replace(STRAY_HIDDEN, "") : text;
}

export class HiddenCharacterFilter {
  private last = "";
  private held = "";

  push(delta: string): string {
    if (!this.held && !hasHidden(delta)) {
      if (delta) this.last = delta.at(-1)!;

      return delta;
    }

    const text = this.last + this.held + delta;
    this.held = TRAILING_HIDDEN.exec(text)?.[0] ?? "";
    const settled = withoutHidden(text.slice(0, text.length - this.held.length));
    const shown = settled.slice(this.last.length);

    if (settled) this.last = settled.at(-1)!;

    return shown;
  }
}

export function cleanHidden<T>(value: T): T {
  if (typeof value === "string") return withoutHidden(value) as T;

  if (!value || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    const items = value.map(cleanHidden);

    return items.some((item, index) => item !== value[index]) ? items as T : value;
  }

  const entries = Object.entries(value).map(([key, item]) => [key, item, cleanHidden(item)] as const);

  return entries.some(([, before, after]) => before !== after) ? Object.fromEntries(entries.map(([key, , after]) => [key, after])) as T : value;
}
