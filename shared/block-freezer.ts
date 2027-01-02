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

const CARD_HEAD_Y = /<(?:card|app|ui|sketch)[\s>]|<diagram>/y;
const FENCE_HEAD_Y = /(?:```|~~~)/y;
const TABLE_HEAD_Y = /\|.+\|\s*\n\s*\|[\s:|-]+\|/y;
const CUSTOM_OPEN_Y = /<(card|app|ui|sketch)(?=[\s>])|<diagram>/y;
const NON_WS_RE = /\S/g;
const SINGLE_WS_RE = /\s/;

function firstNonWs(source: string, start: number, end: number): number {
  for (let i = start; i < end; i += 1) {
    const c = source.charCodeAt(i);

    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    if (c < 128) return i;
    NON_WS_RE.lastIndex = i;
    const match = NON_WS_RE.exec(source);

    return match && match.index < end ? match.index : end;
  }

  return end;
}

function hasNonWhitespace(source: string, start: number, end: number): boolean {
  return firstNonWs(source, start, end) < end;
}

function isAsciiSpaces(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) if (source.charCodeAt(i) !== 32) return false;

  return true;
}

function classifyBlockAt(raw: string, leadOffset: number): StreamBlockKind {
  const ch = raw.charCodeAt(leadOffset);

  if (ch === 60) {
    CARD_HEAD_Y.lastIndex = leadOffset;
    if (CARD_HEAD_Y.test(raw)) return "card";
  } else if (ch === 96 || ch === 126) {
    const lineStart = leadOffset === 0 ? 0 : raw.lastIndexOf("\n", leadOffset - 1) + 1;
    // WHY: CommonMark 围栏代码块在首行最多允许 3 个前导空格；4 空格或 Tab 缩进属于缩进代码块，字面反引号必须走普通 Markdown 渲染以保留原样。
    if (leadOffset - lineStart <= 3 && isAsciiSpaces(raw, lineStart, leadOffset)) {
      FENCE_HEAD_Y.lastIndex = leadOffset;
      if (FENCE_HEAD_Y.test(raw)) return "code";
    }
  } else if (ch === 124) {
    TABLE_HEAD_Y.lastIndex = leadOffset;
    if (TABLE_HEAD_Y.test(raw)) return "table";
  }

  return "markdown";
}

type Fence = { char: string; len: number };

function isFenceOpenRange(source: string, start: number, end: number): Fence | null {
  let p = start;

  while (p < end && p - start < 3 && source.charCodeAt(p) === 32) p += 1;
  if (p >= end) return null;
  const ch = source.charCodeAt(p);

  if (ch !== 96 && ch !== 126) return null;
  const fenceStart = p;

  while (p < end && source.charCodeAt(p) === ch) p += 1;
  const len = p - fenceStart;

  if (len < 3) return null;
  if (ch === 96) {
    for (let k = p; k < end; k += 1) if (source.charCodeAt(k) === 96) return null;
  }

  return { char: ch === 96 ? "`" : "~", len };
}

function isFenceCloseRange(source: string, start: number, end: number, fence: Fence): boolean {
  let p = start;

  while (p < end && p - start < 3 && source.charCodeAt(p) === 32) p += 1;
  const want = fence.char === "`" ? 96 : 126;

  if (p >= end || source.charCodeAt(p) !== want) return false;
  const fenceStart = p;

  while (p < end && source.charCodeAt(p) === want) p += 1;
  if (p - fenceStart < fence.len) return false;
  const limit = end > p && source.charCodeAt(end - 1) === 13 ? end - 1 : end;

  for (let k = p; k < limit; k += 1) {
    const c = source.charCodeAt(k);

    if (c !== 32 && c !== 9) return false;
  }

  return true;
}

function hasOddDoubleDollars(source: string, start: number, end: number): boolean {
  let odd = false;

  for (let k = start; k + 1 < end; k += 1) {
    if (source.charCodeAt(k) === 36 && source.charCodeAt(k + 1) === 36) {
      odd = !odd;
      k += 1;
    }
  }

  return odd;
}

function hasSamePrefix(a: string, b: string, len: number): boolean {
  if (len === 0) return true;
  if (a.length < len || b.length < len) return false;
  for (let i = 0; i < len; i += 1) {
    if (a.charCodeAt(i) !== b.charCodeAt(i)) return false;
  }

  return true;
}

function customBlockEnd(source: string, at: number, tag: string, searchFrom: number): { end: number; nextSearchFrom: number } {
  if (tag === "sketch") {
    const span = bareSketchesEnd(source, at);

    return { end: span.writing ? -1 : span.end, nextSearchFrom: 0 };
  }
  const closeTag = `</${tag}>`;
  const from = Math.max(at, searchFrom);
  const closeAt = source.indexOf(closeTag, from);

  if (closeAt < 0) {
    return { end: -1, nextSearchFrom: Math.max(at, source.length - closeTag.length + 1) };
  }
  const end = closeAt + closeTag.length;

  if (tag !== "diagram") return { end, nextSearchFrom: 0 };
  const span = diagramCitationEnd(source, end);

  return span.writing ? { end: -1, nextSearchFrom: closeAt } : { end: span.end, nextSearchFrom: 0 };
}

export class IncrementalBlockFreezer {
  private frozenBlocks: StreamBlock[] = [];
  private frozenEnd = 0;
  private lastSource = "";
  private scanPos = 0;
  private scanMode: "markdown" | "math" | Fence = "markdown";
  private customCloseSearchFrom = 0;
  private tailHasRef = false;
  private tailRefScanPos = 0;

  reset(): void {
    this.frozenBlocks = [];
    this.frozenEnd = 0;
    this.lastSource = "";
    this.scanPos = 0;
    this.scanMode = "markdown";
    this.customCloseSearchFrom = 0;
    this.tailHasRef = false;
    this.tailRefScanPos = 0;
  }

  update(source: string, final: boolean): BlockSplitResult {
    const appended = source.length >= this.lastSource.length && source.slice(0, this.lastSource.length) === this.lastSource;

    if (!appended) {
      if (!hasSamePrefix(source, this.lastSource, this.frozenEnd)) {
        let keep = 0;

        while (keep < this.frozenBlocks.length && source.startsWith(this.frozenBlocks[keep]!.raw, this.frozenBlocks[keep]!.start)) {
          keep += 1;
        }
        this.frozenBlocks.length = keep;
        this.frozenEnd = keep > 0 ? this.frozenBlocks[keep - 1]!.end : 0;
      }
      this.scanPos = this.frozenEnd;
      this.scanMode = "markdown";
      this.customCloseSearchFrom = 0;
      this.tailHasRef = false;
      this.tailRefScanPos = this.frozenEnd;
    }
    this.lastSource = source;

    const segments = this.scanNewBoundaries(source);

    if (segments.length > 0) {
      for (const seg of segments) {
        const first = firstNonWs(source, seg.start, seg.end);

        if (first >= seg.end) { this.frozenEnd = seg.end; continue; }
        const raw = source.slice(seg.start, seg.end);

        this.frozenBlocks.push({
          index: this.frozenBlocks.length,
          kind: classifyBlockAt(raw, first - seg.start),
          raw,
          start: seg.start,
          end: seg.end,
          frozen: true,
          hasRef: raw.includes("{="),
        });
        this.frozenEnd = seg.end;
      }
      this.tailHasRef = false;
      this.tailRefScanPos = this.frozenEnd;
    }

    const blocks: StreamBlock[] = this.frozenBlocks.slice();
    const tailFirst = firstNonWs(source, this.frozenEnd, source.length);

    if (tailFirst < source.length) {
      if (!this.tailHasRef) {
        const refFrom = Math.max(this.frozenEnd, this.tailRefScanPos - 1);

        if (source.indexOf("{=", refFrom) >= 0) this.tailHasRef = true;
        this.tailRefScanPos = source.length;
      }
      const tailRaw = source.slice(this.frozenEnd);

      blocks.push({
        index: blocks.length,
        kind: classifyBlockAt(tailRaw, tailFirst - this.frozenEnd),
        raw: tailRaw,
        start: this.frozenEnd,
        end: source.length,
        frozen: final,
        hasRef: this.tailHasRef,
      });

      if (final) {
        this.frozenBlocks = blocks;
        this.frozenEnd = source.length;
        this.scanPos = source.length;
        this.scanMode = "markdown";
        this.customCloseSearchFrom = 0;
        this.tailHasRef = false;
        this.tailRefScanPos = source.length;
      }
    }

    return { blocks, frozenCount: this.frozenBlocks.length, frozenEnd: this.frozenEnd };
  }

  private scanNewBoundaries(source: string): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    let blockStart = this.frozenEnd;
    let i = this.scanPos;
    let mode = this.scanMode;

    while (i < source.length) {
      if (mode === "markdown" && source.charCodeAt(i) === 60) {
        CUSTOM_OPEN_Y.lastIndex = i;
        const tagMatch = CUSTOM_OPEN_Y.exec(source);

        if (tagMatch) {
          if (i > blockStart && hasNonWhitespace(source, blockStart, i)) {
            out.push({ start: blockStart, end: i });
            blockStart = i;
            this.customCloseSearchFrom = 0;
          }
          const tag = tagMatch[1] ?? "diagram";
          const bodyAt = tagMatch[1] === "sketch" ? i : i + tagMatch[0].length;
          const { end: endPos, nextSearchFrom } = customBlockEnd(source, bodyAt, tag, this.customCloseSearchFrom);

          this.customCloseSearchFrom = nextSearchFrom;
          if (endPos < 0) break;
          out.push({ start: blockStart, end: endPos });
          blockStart = endPos;
          i = endPos;
          continue;
        }
      }

      const nl = source.indexOf("\n", i);

      if (nl < 0) break;
      const nextPos = nl + 1;

      if (typeof mode === "object") {
        if (isFenceCloseRange(source, i, nl, mode)) {
          mode = "markdown";
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }
      if (mode === "math") {
        if (hasOddDoubleDollars(source, i, nl)) {
          mode = "markdown";
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
        i = nextPos;
        continue;
      }

      const opened = isFenceOpenRange(source, i, nl);

      if (opened) {
        if (i > blockStart && hasNonWhitespace(source, blockStart, i)) {
          out.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = opened;
        i = nextPos;
        continue;
      }
      if (hasOddDoubleDollars(source, i, nl)) {
        if (i > blockStart && hasNonWhitespace(source, blockStart, i)) {
          out.push({ start: blockStart, end: i });
          blockStart = i;
        }
        mode = "math";
        i = nextPos;
        continue;
      }
      if (!hasNonWhitespace(source, i, nl) && i > blockStart && hasNonWhitespace(source, blockStart, i)) {
        let p = nextPos;

        while (p < source.length && (source.charCodeAt(p) === 32 || source.charCodeAt(p) === 9)) p += 1;
        if (p >= source.length) break;
        if (p === nextPos || SINGLE_WS_RE.test(source[p]!)) {
          out.push({ start: blockStart, end: nextPos });
          blockStart = nextPos;
        }
      }
      i = nextPos;
    }

    this.scanPos = i;
    this.scanMode = mode;

    return out;
  }
}
