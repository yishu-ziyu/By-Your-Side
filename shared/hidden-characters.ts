const HIDDEN = "[\\u200b-\\u200d\\u2060\\ufeff]";

const ANY_HIDDEN = new RegExp(HIDDEN);
const TRAILING_HIDDEN = new RegExp(`${HIDDEN}+$`);
// WHY: 只去掉夹在英文、数字、符号之间或收尾的；表情连接符、中文与泰文断行处的有实际作用，不能动。
const STRAY_HIDDEN = new RegExp(`(?<=[!-~])${HIDDEN}+(?=[!-~])|${HIDDEN}+$`, "g");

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
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const cleaned = cleanHidden(item);
      if (cleaned !== item && !copy) copy = value.slice(0, i);
      if (copy) copy.push(cleaned);
    }
    return (copy ?? value) as T;
  }

  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | null = null;
  // WHY: avoid Object.entries / tuple allocations on clean tool-call argument trees while still visiting every own enumerable property on every delta.
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const item = record[key];
    const cleaned = cleanHidden(item);
    if (cleaned !== item && !copy) {
      copy = {};
      for (const prevKey in record) {
        if (!Object.prototype.hasOwnProperty.call(record, prevKey)) continue;
        if (prevKey === key) break;
        copy[prevKey] = record[prevKey];
      }
    }
    if (copy) copy[key] = cleaned;
  }
  return (copy ?? value) as T;
}
