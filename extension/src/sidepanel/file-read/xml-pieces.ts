import { ZipError, type ZipReader } from "./zip.js";

// WHY: a text-only table cell takes 8 to 15 elements and at least 3 characters of output, so 2 million elements always overfill the text an attachment may keep; beyond that one piece only costs memory.
const PIECE_ELEMENTS_MAX = 2_000_000;
const PIECE_CHARS_MAX = 64 * 1024 * 1024;
// WHY: Office nests a table in a table with 3 to 5 levels each, so real files stay far below this, and the readers recurse once per level.
const DEPTH_MAX = 512;
// WHY: a drawing can carry its older copy in one attribute, up to a few MB.
const TAG_CHARS_MAX = 8 * 1024 * 1024;
const PIECE_ELEMENTS = 20_000;
const PIECE_CHARS = 1024 * 1024;
const REOPEN_CHARS_MAX = 64 * 1024;

const localName = (tag: string): string => /^<(?:[^\s\/>:]*:)?([^\s\/>]*)/.exec(tag)?.[1] ?? "";

// WHY: a quoted attribute value may contain ">".
function tagEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const code = text.charCodeAt(i);

    if (code === 0x3e) return i + 1;

    if (code !== 0x22 && code !== 0x27) continue;
    i = text.indexOf(text[i]!, i + 1);

    if (i < 0) return -1;
  }

  return -1;
}

function markupEnd(text: string, at: number): number {
  const next = text[at + 1];

  if (next !== "!" && next !== "?") return tagEnd(text, at + 1);

  for (const [start, close] of [["<!--", "-->"], ["<![CDATA[", "]]>"], ["<?", "?>"]] as const) {
    if (!text.startsWith(start, at)) continue;
    const end = text.indexOf(close, at + start.length);

    return end < 0 ? -1 : end + close.length;
  }

  // WHY: Office parts may not declare a document type; its entities can multiply a few bytes into any amount of text.
  if (text.startsWith("<!DOCTYPE", at)) throw new ZipError("文件里的内容已损坏");

  return -1;
}

// WHY: a whole part as one document costs many times its unpacked size, so a part is handed over in pieces that are each complete XML. A piece ends between two children of `container`; without one the part stays in one piece.
export async function* xmlPieces(zip: ZipReader, part: string, container?: string): AsyncGenerator<string> {
  const open: string[] = [];
  let piece: string[] = [];
  let chars = 0;
  let elements = 0;
  let pending = "";

  const take = (text: string): void => { piece.push(text); chars += text.length; };
  // WHY: a cut can fall inside a character reference such as "&amp;", which would make the piece unreadable.
  const closed = (): string => piece.join("").replace(/&[^;&<>\s]*$/, "") + open.map(tag => `</${/^<([^\s\/>]+)/.exec(tag)![1]}>`).reverse().join("");
  const canSplit = (): boolean => (elements >= PIECE_ELEMENTS || chars >= PIECE_CHARS) && localName(open.at(-1) ?? "") === container && open.reduce((sum, tag) => sum + tag.length, 0) <= REOPEN_CHARS_MAX;

  for await (const text of zip.textOf(part)) {
    if (text === null) { if (open.length) yield closed(); return; }
    pending += text;
    let from = 0;
    let at = 0;

    for (;;) {
      const start = pending.indexOf("<", at);
      const end = start < 0 ? pending.length : markupEnd(pending, start);
      at = end < 0 ? start : end;

      if (start < 0 || end < 0) break;
      const next = pending[start + 1];

      if (next === "!" || next === "?") continue;

      if (next === "/") open.pop();
      else {
        const full = ++elements > PIECE_ELEMENTS_MAX || chars + start - from > PIECE_CHARS_MAX || open.length >= DEPTH_MAX || zip.elementsLeft-- <= 0;

        if (full) {
          zip.cut.add(part);
          take(pending.slice(from, start));
          if (open.length) yield closed();

          return;
        }

        if (pending[end - 2] !== "/") { open.push(pending.slice(start, end)); continue; }
      }

      if (!container || !canSplit()) continue;
      take(pending.slice(from, end));
      from = end;
      yield closed();
      piece = [...open];
      chars = 0;
      elements = 0;
    }

    take(pending.slice(from, at));
    pending = pending.slice(at);

    if (pending.length > TAG_CHARS_MAX || chars > PIECE_CHARS_MAX) { zip.cut.add(part); if (open.length) yield closed(); return; }
  }

  take(pending);
  if (piece.some(Boolean)) yield piece.join("");
}
