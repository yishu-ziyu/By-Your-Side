import { diagramCitationEnd } from "./answer-cards.js";
import { bareSketchesEnd } from "./answer-sketch.js";

export type StreamBlockKind = "markdown" | "code" | "table" | "card";

export interface StreamBlock {
  index: number;
  kind: StreamBlockKind;
  raw: string;
  start: number;
  end: number;
  frozen: boolean;
  hasRef: boolean;
}

export interface BlockSplitResult {
  blocks: StreamBlock[];
  frozenCount: number;
  frozenEnd: number;
}

function classifyBlock(raw: string): StreamBlockKind {
  let start = 0;
  while (start < raw.length) {
    const c = raw.charCodeAt(start);
    if (c === 32 || c === 9 || c === 10 || c === 13) start += 1;
    else break;
  }
  if (start >= raw.length) return "markdown";
  const first = raw.charCodeAt(start);
  if (first === 60) {
    const head = raw.slice(start, start + 12);
    if (/^<(?:card|app|ui|sketch)[\s>]|^<diagram>/.test(head)) return "card";
    return "markdown";
  }
  if (first === 96 || first === 126) {
    if (start <= 3 || raw.lastIndexOf("\n", start - 1) >= start - 4) {
      const head = raw.slice(start, start + 4);
      if (head.startsWith("```") || head.startsWith("~~~")) return "code";
    }
    return "markdown";
  }
  if (first === 124) {
    const nl1 = raw.indexOf("\n", start);
    if (nl1 > start) {
      const nl2 = raw.indexOf("\n", nl1 + 1);
      const twoLines = raw.slice(start, nl2 < 0 ? raw.length : nl2);
      if (/^\|.+\|\s*\n\s*\|[\s:|-]+\|/.test(twoLines)) return "table";
    }
  }

  return "markdown";
}

type Fence = { char: string; len: number };
type ScanMode = "markdown" | "math" | Fence;

const CUSTOM_BLOCK_OPEN = /^<(card|app|ui|sketch)(?=[\s>])|^<diagram>/;

function isFenceOpenLine(line: string): Fence | null {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);

  if (!match) return null;
  const token = match[1]!;

  if (token[0] === "`" && line.slice(match[0].length).includes("`")) return null;

  return { char: token[0]!, len: token.length };
}

function isFenceCloseLine(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line);

  return Boolean(match && match[1]![0] === fence.char && match[1]!.length >= fence.len);
}

function countDoubleDollar(line: string): number {
  let idx = line.indexOf("$$");
  if (idx < 0) return 0;
  let count = 0;
  while (idx >= 0) {
    count += 1;
    idx = line.indexOf("$$", idx + 2);
  }
  return count;
}

function hasNonWhitespaceRange(source: string, start: number, end: number): boolean {
  for (let k = start; k < end; k += 1) {
    const c = source.charCodeAt(k);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13) return true;
  }
  return false;
}

// WHY: inspect indentation after a blank line in O(indent) without slicing the remainder of source, returning "wait" if trailing spaces/tabs lack a deciding character yet.
function checkAfterBlankLine(source: string, nextPos: number): "split" | "keep" | "wait" {
  if (nextPos >= source.length) return "wait";
  const first = source.charCodeAt(nextPos);
  if (first !== 32 && first !== 9) return "split";
  let k = nextPos + 1;
  while (k < source.length) {
    const c = source.charCodeAt(k);
    if (c === 32 || c === 9) k += 1;
    else break;
  }
  if (k >= source.length) return "wait";
  const next = source.charCodeAt(k);
  return next === 10 || next === 13 ? "split" : "keep";
}

function customBlockEnd(source: string, at: number, tag: string): number {
  if (tag === "sketch") {
    const span = bareSketchesEnd(source, at);

    return span.writing ? -1 : span.end;
  }
  const closeTag = `</${tag}>`;
  const closeAt = source.indexOf(closeTag, at);

  if (closeAt < 0) return -1;
  const end = closeAt + closeTag.length;
  if (tag !== "diagram") return end;
  const span = diagramCitationEnd(source, end);
  return span.writing ? -1 : span.end;
}

const RESUME_SEAM_LEN = 16;

export class IncrementalBlockFreezer {
  private frozenBlocks: StreamBlock[] = [];
  private frozenEnd = 0;
  private lastSource = "";
  private scanCursor = 0;
  private scanMode: ScanMode = "markdown";
  private scanHead = "";
  private scanSeam = "";
  private tailRefChecked = 0;
  private tailHasRef = false;

  reset(): void {
    this.frozenBlocks = [];
    this.frozenEnd = 0;
    this.lastSource = "";
    this.resetTailScan(0);
  }

  private resetTailScan(at: number): void {
    this.scanCursor = at;
    this.scanMode = "markdown";
    this.scanHead = "";
    this.scanSeam = "";
    this.tailRefChecked = at;
    this.tailHasRef = false;
  }

  private matchesFrozenPrefix(source: string): boolean {
    if (this.frozenEnd === 0) return true;
    if (source.length < this.frozenEnd) return false;
    if (source === this.lastSource) return true;
    const seamStart = Math.max(0, this.frozenEnd - RESUME_SEAM_LEN);
    if (source.slice(seamStart, this.frozenEnd) !== this.lastSource.slice(seamStart, this.frozenEnd)) return false;
    return source.startsWith(this.lastSource.slice(0, this.frozenEnd));
  }

  update(source: string, final: boolean): BlockSplitResult {
    if (!this.matchesFrozenPrefix(source)) {
      let keep = 0;

      while (keep < this.frozenBlocks.length && source.startsWith(this.frozenBlocks[keep]!.raw, this.frozenBlocks[keep]!.start)) {
        keep += 1;
      }
      this.frozenBlocks.length = keep;
      this.frozenEnd = keep > 0 ? this.frozenBlocks[keep - 1]!.end : 0;
      this.resetTailScan(this.frozenEnd);
    } else if (
      this.scanCursor > this.frozenEnd &&
      (source.length < this.scanCursor ||
        source.slice(this.frozenEnd, Math.min(this.scanCursor, this.frozenEnd + RESUME_SEAM_LEN)) !== this.scanHead ||
        source.slice(Math.max(this.frozenEnd, this.scanCursor - RESUME_SEAM_LEN), this.scanCursor) !== this.scanSeam ||
        (final && !source.startsWith(this.lastSource.slice(this.frozenEnd, this.scanCursor), this.frozenEnd)))
    ) {
      this.resetTailScan(this.frozenEnd);
    }
    this.lastSource = source;

    for (const seg of this.scanNewBoundaries(source, final)) {
      const raw = source.slice(seg.start, seg.end);

      if (!raw.trim()) {
        this.frozenEnd = seg.end;
        if (this.tailRefChecked < this.frozenEnd) {
          this.tailRefChecked = this.frozenEnd;
          this.tailHasRef = false;
        }
        continue;
      }
      this.frozenBlocks.push({
        index: this.frozenBlocks.length,
        kind: classifyBlock(raw),
        raw,
        start: seg.start,
        end: seg.end,
        frozen: true,
        hasRef: raw.includes("{="),
      });
      this.frozenEnd = seg.end;
      this.tailRefChecked = this.frozenEnd;
      this.tailHasRef = false;
    }

    const blocks: StreamBlock[] = [...this.frozenBlocks];

    if (hasNonWhitespaceRange(source, this.frozenEnd, source.length)) {
      const tailRaw = source.slice(this.frozenEnd);
      if (!this.tailHasRef) {
        const refFrom = Math.max(this.frozenEnd, this.tailRefChecked - 1);
        if (source.indexOf("{=", refFrom) >= 0) this.tailHasRef = true;
        this.tailRefChecked = source.length;
      }
      const kind: StreamBlockKind = typeof this.scanMode === "object" && this.frozenEnd === this.scanBlockOrigin(source)
        ? "code"
        : classifyBlock(tailRaw);
      blocks.push({
        index: blocks.length,
        kind,
        raw: tailRaw,
        start: this.frozenEnd,
        end: source.length,
        frozen: final,
        hasRef: this.tailHasRef,
      });
      if (final) {
        this.frozenBlocks = blocks;
        this.frozenEnd = source.length;
        this.resetTailScan(source.length);
      }
    }

    return { blocks, frozenCount: this.frozenBlocks.length, frozenEnd: this.frozenEnd };
  }

  private scanBlockOrigin(source: string): number {
    let start = this.frozenEnd;
    while (start < source.length) {
      const c = source.charCodeAt(start);
      if (c === 10 || c === 13) start += 1;
      else break;
    }
    return start === this.frozenEnd ? this.frozenEnd : -1;
  }

  // WHY: resume scanning from the last settled line cursor instead of rescanning from frozenEnd on every delta, turning O(N^2) streaming code/prose scans into O(|delta|).
  private scanNewBoundaries(source: string, final: boolean): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    let blockStart = this.frozenEnd;
    let i = Math.max(blockStart, this.scanCursor);
    let mode: ScanMode = i === blockStart ? "markdown" : this.scanMode;

    while (i < source.length) {
      if (mode === "markdown" && source.charCodeAt(i) === 60) {
        const head = source.slice(i, i + 10);
        const tagMatch = CUSTOM_BLOCK_OPEN.exec(head);

        if (tagMatch) {
          if (i > blockStart && hasNonWhitespaceRange(source, blockStart, i)) {
            out.push({ start: blockStart, end: i });
            blockStart = i;
          }
          const endPos = customBlockEnd(source, tagMatch[1] === "sketch" ? i : i + tagMatch[0].length, tagMatch[1] ?? "diagram");

          if (endPos < 0) break;
          out.push({ start: blockStart, end: endPos });
          blockStart = endPos;
          i = endPos;
          continue;
        }
      }

      const nl = source.indexOf("\n", i);

      if (nl < 0) break;
      const line = source.slice(i, nl);
      const nextPos = nl + 1;

      if (typeof mode === "object") {
        if (isFenceCloseLine(line, mode)) {
          mode = "markdown";
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }
      if (mode === "math") {
        if (countDoubleDollar(line) % 2 === 1) {
          mode = "markdown";
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }

      const opened = isFenceOpenLine(line);

      if (opened) {
        if (i > blockStart && hasNonWhitespaceRange(source, blockStart, i)) {
          out.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = opened;
        i = nextPos;
        continue;
      }
      if (countDoubleDollar(line) % 2 === 1) {
        if (i > blockStart && hasNonWhitespaceRange(source, blockStart, i)) {
          out.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = "math";
        i = nextPos;
        continue;
      }
      if (!hasNonWhitespaceRange(line, 0, line.length) && i > blockStart && hasNonWhitespaceRange(source, blockStart, i)) {
        const decision = checkAfterBlankLine(source, nextPos);
        if (decision === "wait" && !final) break;
        if (decision === "split") {
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
      }
      i = nextPos;
    }

    this.scanCursor = Math.max(blockStart, i);
    this.scanMode = mode;
    this.scanHead = source.slice(blockStart, Math.min(this.scanCursor, blockStart + RESUME_SEAM_LEN));
    this.scanSeam = source.slice(Math.max(blockStart, this.scanCursor - RESUME_SEAM_LEN), this.scanCursor);

    return out;
  }
}
