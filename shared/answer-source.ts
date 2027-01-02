import { mapOutsideCodeFences } from "./streaming-tail.js";
import { citeTags, type CiteTag } from "./answer-references.js";
import { CITE_GAP, endsAt, endsSentence, isSourceName, sentenceAt, sentenceBefore, trailsStatement, WRAPPERS } from "./cite-position.js";

export interface AnswerSource {
  id: string;
  text: string;
  from: string;
  window?: { length: number; spans: Array<{ start: number; end: number }> };
}

export const ANSWER_SOURCE_MAX_CHARS = 120_000;
export type DiagramCite = { source: string; anchor: string };
export type AnswerSourceMap = ReadonlyMap<string, AnswerSource>;

export function isAnswerSource(value: unknown): value is AnswerSource {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && /^s(?:[0-9a-f]{8}|[0-9a-f]{16})$/.test(v.id)
    && typeof v.text === 'string' && v.text.length > 0 && v.text.length <= ANSWER_SOURCE_MAX_CHARS
    && typeof v.from === 'string' && v.from.length <= 500;
}

// WHY: 历史窗口可以含多段不连续原文。只有地址、原文长度和每一段的原始位置都吻合才允许恢复全文。
function isWindowOf(saved: AnswerSource, full: AnswerSource): boolean {
  const win = saved.window;
  if (!win || full.window || saved.from !== full.from || win.length !== full.text.length || !Array.isArray(win.spans) || !win.spans.length) return false;
  let end = 0;
  for (const span of win.spans) {
    if (!span || !Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < end || span.end <= span.start || span.end > win.length) return false;
    end = span.end;
  }
  return win.spans.map(span => full.text.slice(span.start, span.end)).join("\n…\n") === saved.text;
}

// WHY: 复用标签必须是同一地址。末尾斜杠可能区分两个文档，普通章节片段才可忽略。
export function sourcePageKey(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const page = new URL(url);
  if (!["http:", "https:"].includes(page.protocol) || page.username || page.password) return null;
  if (!/^#[/!]/.test(page.hash)) page.hash = "";
  return page.href;
}

// WHY: 侧栏和历史压缩共用同一轮次边界。旧回答保留自己的原文表，后来复用的文档编号不能改写它；按最近轮次做 LRU 上限，防止长会话持续累加原文内存。
const MAX_SOURCE_RUNS = 16;
export class AnswerSourceTurns {
  private readonly runs = new Map<string, Map<string, AnswerSource>>();
  private readonly ambiguous = new WeakMap<AnswerSourceMap, Set<string>>();
  private runId?: string;
  current = new Map<string, AnswerSource>();

  beginTurn(): void {
    this.runId = undefined;
    this.current = new Map();
  }

  clear(): void {
    this.runs.clear();
    this.beginTurn();
  }

  select(runId?: string | null): void {
    if (!runId || runId === this.runId) return;
    const known = this.runs.get(runId);
    if (known) {
      this.runs.delete(runId);
      this.runs.set(runId, known);
      this.current = known;
    } else {
      if (this.runId) this.current = new Map();
      this.runs.set(runId, this.current);
      while (this.runs.size > MAX_SOURCE_RUNS) {
        const oldest = this.runs.keys().next().value;
        if (oldest === undefined) break;
        this.runs.delete(oldest);
      }
    }
    this.runId = runId;
  }

  receive(value: unknown): void {
    if (!Array.isArray(value) || value.length > 512) return;
    for (const source of value) {
      if (!isAnswerSource(source) || this.ambiguous.get(this.current)?.has(source.id)) continue;
      const known = this.current.get(source.id);

      if (!known || isWindowOf(known, source)) this.current.set(source.id, source);
      else if (isWindowOf(source, known)) continue;
      else if (known.from !== source.from || known.text !== source.text) {
        // WHY: 同一轮的两个不同文档共用编号时，不能通过到达顺序决定原文。
        const ids = this.ambiguous.get(this.current) ?? new Set<string>();
        ids.add(source.id);
        this.ambiguous.set(this.current, ids);
        this.current.delete(source.id);
      }
    }
  }
}

type CiteSpan = { start: number; end: number };

// WHY: WeakMap keys anchor lookups directly to the immutable AnswerSource object so results auto-GC with dropped sources without a 512-entry cache-clear cliff.
const sourceCiteCaches = new WeakMap<AnswerSource, Map<string, CiteSpan | null>>();

function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c & 0xfc00) === 0xd800 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i += 1;
    count += 1;
  }
  return count;
}

function locateAnchorInSource(source: AnswerSource, anchor: string): CiteSpan | null {
  const length = codePointCount(anchor);
  if (length < 8) {
    if (length < 4 || (anchor.match(/\p{Unified_Ideograph}/gu)?.length ?? 0) < 3 && (anchor.match(/\d/g)?.length ?? 0) < 4) return null;
    const start = source.text.indexOf(anchor);
    if (start < 0 || source.text.indexOf(anchor, start + 1) >= 0) return null;
    return { start, end: start + anchor.length };
  }
  const pattern = new RegExp(anchor.split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
  const match = pattern.exec(source.text);
  if (!match) return null;
  // WHY: 重叠的两处也不能凭第一次命中决定引用落点。
  const firstCodeUnit = match[0].charCodeAt(0);
  const step = (firstCodeUnit & 0xfc00) === 0xd800 && match[0].length > 1 && (match[0].charCodeAt(1) & 0xfc00) === 0xdc00 ? 2 : 1;
  pattern.lastIndex = match.index + step;
  if (pattern.test(source.text)) return null;
  return { start: match.index, end: match.index + match[0].length };
}

export function capturedCite(cite: DiagramCite, sources?: AnswerSourceMap): { source: AnswerSource; start: number; end: number } | undefined {
  const source = sources?.get(cite.source);
  if (!source) return undefined;
  const anchor = cite.anchor.trim();
  if (anchor.length < 4 || anchor.length > 80) return undefined;
  let hits = sourceCiteCaches.get(source);
  if (!hits) {
    hits = new Map();
    sourceCiteCaches.set(source, hits);
  }
  let span = hits.get(anchor);
  if (span === undefined) {
    span = locateAnchorInSource(source, anchor);
    hits.set(anchor, span);
  }
  return span ? { source, start: span.start, end: span.end } : undefined;
}

// WHY: 引语只能从读过的原文里切出来；模型在引用里写的字没有任何通路进到这里。
export function resolveDiagramCite(cite: DiagramCite, sources?: AnswerSourceMap): { text: string; from: string; url?: string; anchor: string; before: string; near: string } | undefined {
  const match = capturedCite(cite,sources);
  return match ? { ...capturedExcerpt(match), anchor: match.source.text.slice(match.start, match.end), before: match.source.text.slice(Math.max(0, match.start - 160), match.start), near: match.source.text.slice(match.start, match.start + 160) } : undefined;
}

export function capturedExcerpt(match: NonNullable<ReturnType<typeof capturedCite>>): { text: string; from: string; url?: string } {
  const {source} = match;
  let start = match.start;
  const sentence = Math.min(excerptStart(source.text, start), start);
  const throughAnchor = source.text.slice(sentence,match.end);
  if ([...throughAnchor].length <= 100 && throughAnchor.trim().split(/\s+/).length <= 20) start = sentence;
  const text = source.text.slice(start, excerptEnd(source.text, match.end - 1));
  const words = text.match(/\S+\s*/g) ?? [];
  const prefix = Array.from(words.slice(0, 20).join('')).slice(0, 100).join('').trimEnd();
  let url: string | undefined;
  try { const parsed = new URL(source.from); if (['http:', 'https:'].includes(parsed.protocol)) url = parsed.href; } catch {  }
  return { text: (start ? '…' : '') + prefix + (prefix.length < text.length ? '…' : ''), from: source.from, ...(url ? { url } : {}) };
}

// WHY: 摘录是被核对的那一句；多带会把前后节的标题和读页记号也显示成出处。页面按行硬折时下一行小写开头或本行停在逗号上，仍是同一句。
function excerptBreaks(text: string, at: number): boolean {
  const ch = text[at]!;
  if (ch === "\n") return !/^[ \t]*\p{Ll}/u.test(text.slice(at + 1, at + 40)) && !/[,，、][ \t\r]*$/.test(text.slice(Math.max(0, at - 8), at));
  return endsAt(text, at) && !((ch === "!" || ch === "?") && /[A-Za-z0-9=&]/.test(text[at + 1] ?? ""));
}

function excerptStart(text: string, to: number): number {
  let at = to - 1;
  while (at >= 0 && !excerptBreaks(text, at)) at -= 1;
  const lead = /(?:\s*(?:\[ref=\d+\] )?(?:text: )?)/y;
  lead.lastIndex = at + 1;
  return at + 1 + (lead.exec(text)?.[0].length ?? 0);
}

function excerptEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) if (excerptBreaks(text, i)) return text[i] === "\n" ? i : i + 1;
  return text.length;
}

export interface ProseCite {
  raw: string;
  start: number;
  end: number;
  source: string;
  anchor: string;
  label: string;
  claim: string;
}

export type ShownCite = { source: string; anchor: string; label: string; words: string; mark: boolean };
export type VerifiesCite = (cite: { source: string; anchor: string }) => boolean;

const OPEN_CITE_TAIL_RE = /^([^<\n]{0,120})(?:<\/(?:c(?:i(?:te?)?)?)?)?$/;
const PARTIAL_CITE_TAIL_RE = /(?:<cite(?:\s[^>\n]*)?|<\/c(?:i(?:t(?:e)?)?)?)$/;

type Placed = ShownCite & { tag: CiteTag; claim: () => string };
type Span = { start: number; end: number };

// WHY: 挨着的几个出处算一组，连同只包着它们的括号一起判断、一起去掉，不留空括号。
function grouped<T extends Span>(prose: string, items: T[]): Array<{ items: T[]; from: number; to: number }> {
  const out: Array<{ items: T[]; from: number; to: number }> = [];
  for (let first = 0, done = 0; first < items.length;) {
    let last = first;
    while (items[last + 1] && CITE_GAP.test(prose.slice(items[last]!.end, items[last + 1]!.start))) last += 1;
    let from = items[first]!.start;
    let to = items[last]!.end;
    const closer = from > done ? WRAPPERS[prose[from - 1]!] : undefined;
    if (closer && prose[to] === closer) { from -= 1; to += 1; }
    // WHY: 只把出处加粗或斜体时，去掉名字后不能剩下一串星号。
    const emphasis = /(\*{1,2}|_{1,2})$/.exec(prose.slice(done, from))?.[1];
    if (emphasis && prose.startsWith(emphasis, to) && /^[ \t]*(?:\n|\||$)/.test(prose.slice(to + emphasis.length)) && endsSentence(prose.slice(done, from - emphasis.length).trimEnd())) {
      from -= emphasis.length;
      to += emphasis.length;
    }
    out.push({ items: items.slice(first, last + 1), from, to });
    first = last + 1;
    done = to;
  }
  return out;
}

// WHY: 标记贴着它说明的那句话；行首的列表、标题记号后面的空格要留着。
function attached(done: string, head: string): string {
  const trimmed = head.replace(/[ \t]+$/, "");
  return /(?:^|\n)[ \t]*(?:[-+*>]|#{1,6}|\d{1,9}[.)])?$/.test(done + trimmed) ? head : trimmed;
}

// WHY: 核对一句话只需要后面一小段，标记按它的字读；对后文再做一遍整套解析，耗时会随出处条数成倍增长。
function following(prose: string, tags: CiteTag[], at: number): string {
  let out = "";
  for (const tag of tags) {
    if (tag.start < at) continue;
    if (out.length + tag.start - at >= 90) break;
    out += prose.slice(at, tag.start) + tag.label;
    at = tag.end;
  }
  return out + prose.slice(at, at + 90);
}

// WHY: 没有字的标记只留位置。另起在句末之后、又不是值的字是出处名，对得上原文就换成标记；对不上的照原样当正文。
// 复制和朗读按原文判断、不按处理到一半的结果判断，去掉一个名字不会让后面的字跟着变成名字。
function projectCites(prose: string, render: (cite: Placed) => string, verifies?: VerifiesCite): string {
  const tags = citeTags(prose).filter((tag) => tag.closed && !tag.attrs.has("node"));
  let out = "";
  let plain = "";
  let done = 0;

  for (const { items: group, from, to } of grouped(prose, tags)) {
    const before = plain + prose.slice(done, from);
    const trails = trailsStatement(before, prose.slice(to));
    const cites = group.map((tag) => {
      const source = tag.attrs.get("source") ?? "";
      const anchor = tag.attrs.get("anchor") ?? "";
      const words = tag.label;
      const name = trails && isSourceName(words, anchor);
      const mark = !words.trim() || (name && (verifies?.({ source, anchor }) ?? true));
      return { tag, source, anchor, words, name, mark, label: mark ? "" : words };
    });
    const onlyMarks = cites.every((cite) => cite.mark);
    let shown = "";
    let unwrapped = "";
    let at = onlyMarks ? group[0]!.start : from;
    let read = from;
    for (const { tag, name, ...cite } of cites) {
      if (!onlyMarks) shown += prose.slice(at, tag.start);
      unwrapped += prose.slice(read, tag.start) + tag.label;
      at = read = tag.end;
      const claim = () => (cite.mark || name) && endsSentence(before.slice(-200).trimEnd())
        ? sentenceBefore(before.slice(-600))
        : sentenceAt(before, cite.label, following(prose, tags, to));
      shown += render({ ...cite, tag, claim });
    }
    if (!onlyMarks) shown += prose.slice(at, to);
    const head = prose.slice(done, from);
    out += (onlyMarks ? attached(out, head) : head) + shown;
    plain = before + unwrapped + prose.slice(read, to);
    done = to;
  }

  return out + prose.slice(done);
}

export function extractProseCites(text: string): ProseCite[] {
  const out: ProseCite[] = [];

  mapOutsideCodeFences(text, (prose, offset) => {
    projectCites(prose, ({ tag, source, anchor, label, claim }) => {
      if (source && anchor) out.push({ raw: tag.raw, start: offset + tag.start, end: offset + tag.end, source, anchor, label, claim: claim() });
      return label;
    });
    return prose;
  });

  return out;
}

export function replaceProseCites(text: string, render: (cite: ShownCite) => string, verifies?: VerifiesCite): string {
  return mapOutsideCodeFences(text, (prose) => {
    const replaced = projectCites(prose, (cite) => (cite.source && cite.anchor ? render(cite) : cite.label), verifies);
    const open = citeTags(replaced).at(-1);
    if (open && !open.closed && !open.attrs.has("node")) {
      const rest = OPEN_CITE_TAIL_RE.exec(replaced.slice(open.end));
      if (rest) {
        const before = replaced.slice(0, open.start);
        return endsSentence(before.trimEnd()) ? before : before + rest[1];
      }
    }
    return replaced.replace(PARTIAL_CITE_TAIL_RE, "");
  });
}

export function stripProseCites(prose: string, verifies?: VerifiesCite): string {
  return replaceProseCites(prose, ({ label }) => label, verifies);
}

const LINK_OR_CODE = /(?<ticks>`+)[^\n]*?\k<ticks>|(?<!!)\[(?<name>[^\]\n]*)\]\((?<url>https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g;

// WHY: 另起在句末之后的来源链接名和尾随出处名是同一种东西，朗读时不念。只认本轮读过的地址，别的链接名是回答本身。
export function stripTrailingSourceLinks(text: string, sources: ReadonlyArray<{ url: string }> = []): string {
  const read = new Set(sources.flatMap((source) => sourcePageKey(source.url) ?? []));
  if (!read.size) return text;

  return mapOutsideCodeFences(text, (prose) => {
    const links = [...prose.matchAll(LINK_OR_CODE)].flatMap((match) => {
      const { name, url } = match.groups!;
      if (name === undefined || name.includes("://") || !read.has(sourcePageKey(url!) ?? "")) return [];
      return [{ name, start: match.index, end: match.index + match[0].length }];
    });
    let out = "";
    let done = 0;
    for (const { items, from, to } of grouped(prose, links)) {
      if (!trailsStatement(prose.slice(0, from), prose.slice(to)) || !items.every((link) => isSourceName(link.name))) continue;
      out += attached(out, prose.slice(done, from));
      done = to;
    }
    return out + prose.slice(done);
  });
}

// WHY: A source reference may carry a verbatim anchor even when its document is no longer included. Project only the reference, preserving displayed prose and examples.
export function filterSourceCites(text:string, permitted:(id:string)=>boolean):string {
  return mapOutsideCodeFences(text,prose=>{
    let out="",done=0;
    for (const tag of citeTags(prose)) {
      const id=tag.attrs.get("source");
      if (tag.wellFormed && (!id || permitted(id))) continue;
      // WHY: 过长或跨行的标记字不算标记的一部分，它的结束标签要跟着开头一起去掉。
      const tail=tag.closed?undefined:/^([^<]*)<\/cite>/.exec(prose.slice(tag.end));
      out+=prose.slice(done,tag.start)+(tail?.[1]??tag.label);
      done=tag.end+(tail?.[0].length??0);
    }
    return out+prose.slice(done);
  });
}
