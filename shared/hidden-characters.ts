const HIDDEN = "[\\u{200b}-\\u{200d}\\u{2060}\\u{feff}]";

const ANY_HIDDEN = new RegExp(HIDDEN, "u");
const SCAN_HIDDEN = /[\u200b-\u200d\u2060\ufeff]/g;

function isHiddenCode(code: number): boolean {
  return (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff;
}

function isAsciiGraphic(code: number): boolean {
  return code >= 0x21 && code <= 0x7e;
}

// WHY: 只去掉夹在英文、数字、符号之间或收尾的；表情连接符、中文与泰文断行处的有实际作用，不能动。
function stripStrayHidden(text: string): string {
  const len = text.length;
  SCAN_HIDDEN.lastIndex = 0;
  let match = SCAN_HIDDEN.exec(text);
  if (match === null) return text;
  let out = "";
  let keepFrom = 0;
  while (match !== null) {
    const start = match.index;
    let i = start + 1;
    while (i < len && isHiddenCode(text.charCodeAt(i))) i += 1;
    if (i === len || (start > 0 && isAsciiGraphic(text.charCodeAt(start - 1)) && isAsciiGraphic(text.charCodeAt(i)))) {
      out += text.slice(keepFrom, start);
      keepFrom = i;
    }
    SCAN_HIDDEN.lastIndex = i;
    match = SCAN_HIDDEN.exec(text);
  }
  if (keepFrom === 0) return text;
  return keepFrom < len ? out + text.slice(keepFrom) : out;
}

export function hasHidden(text: string): boolean {
  return ANY_HIDDEN.test(text);
}

export function withoutHidden(text: string): string {
  return stripStrayHidden(text);
}

export class HiddenCharacterFilter {
  private last = "";
  private held = "";

  push(delta: string): string {
    if (!delta) return "";
    if (!this.held && !hasHidden(delta)) {
      this.last = delta[delta.length - 1]!;

      return delta;
    }

    const text = this.last + this.held + delta;
    let end = text.length;
    while (end > 0 && isHiddenCode(text.charCodeAt(end - 1))) end -= 1;
    this.held = end === text.length ? "" : text.slice(end);
    if (end === 0) return "";
    const settled = stripStrayHidden(end === text.length ? text : text.slice(0, end));
    const shown = this.last.length === 0 ? settled : settled.slice(this.last.length);

    if (settled) this.last = settled[settled.length - 1]!;

    return shown;
  }
}

function setOwnField(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
  } else {
    target[key] = value;
  }
}

export function cleanHidden<T>(value: T): T {
  if (typeof value === "string") return withoutHidden(value) as T;

  if (!value || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      const next = cleanHidden(item);
      if (next !== item && copy === null) copy = value.slice(0, i);
      if (copy !== null) copy.push(next);
    }

    return (copy ?? value) as T;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  let copy: Record<string, unknown> | null = null;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    const item = record[key];
    const next = cleanHidden(item);
    if (next !== item && copy === null) {
      copy = {};
      for (let j = 0; j < i; j += 1) {
        const prevKey = keys[j]!;
        setOwnField(copy, prevKey, record[prevKey]);
      }
    }
    if (copy !== null) setOwnField(copy, key, next);
  }

  return (copy ?? value) as T;
}
