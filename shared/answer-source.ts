import { mapOutsideCodeFences } from "./streaming-tail.js";
import { citeTags, type CiteTag } from "./answer-references.js";
import { CITE_GAP, endsSentence, sentenceAt, sentenceBefore, trailsSentence, WRAPPERS } from "./cite-position.js";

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

export function capturedCite(cite: DiagramCite, sources?: AnswerSourceMap): { source: AnswerSource; start: number; end: number } | undefined {
  const source = sources?.get(cite.source);
  if (!source) return undefined;
  const anchor = cite.anchor.trim();
  if (anchor.length > 80) return undefined;
  const length = [...anchor].length;
  if (length < 8) {
    if (length < 4 || (anchor.match(/\p{Unified_Ideograph}/gu)?.length ?? 0) < 3 && (anchor.match(/\d/g)?.length ?? 0) < 4) return undefined;
    const start = source.text.indexOf(anchor);
    if (start < 0 || source.text.indexOf(anchor, start + 1) >= 0) return undefined;
    return { source, start, end: start + anchor.length };
  }
  const pattern = new RegExp(anchor.split(/\s+/).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+'), 'giu');
  const match = pattern.exec(source.text);
  if (match) {
    // WHY: 重叠的两处也不能凭第一次命中决定引用落点。
    pattern.lastIndex = match.index + [...match[0]][0]!.length;
    if (pattern.test(source.text)) return undefined;
  }
  return match ? {source,start:match.index,end:match.index+match[0].length} : undefined;
}

// WHY: 引语只能从读过的原文里切出来；模型在引用里写的字没有任何通路进到这里。
export function resolveDiagramCite(cite: DiagramCite, sources?: AnswerSourceMap): { text: string; from: string; url?: string; anchor: string; before: string; near: string } | undefined {
  const match = capturedCite(cite,sources);
  return match ? { ...capturedExcerpt(match), anchor: match.source.text.slice(match.start, match.end), before: match.source.text.slice(Math.max(0, match.start - 160), match.start), near: match.source.text.slice(match.start, match.start + 160) } : undefined;
}

export function capturedExcerpt(match: NonNullable<ReturnType<typeof capturedCite>>): { text: string; from: string; url?: string } {
  const {source} = match;
  let start = match.start;
  const boundary = [...source.text.slice(0,start).matchAll(/(?:[.!?]\s+|[。！？]\s*|\n\s*\n)/g)].at(-1);
  const sentence = boundary ? boundary.index! + boundary[0].length : 0;
  const throughAnchor = source.text.slice(sentence,match.end);
  if ([...throughAnchor].length <= 100 && throughAnchor.trim().split(/\s+/).length <= 20) start = sentence;
  // WHY: 摘录是被核对的那一句；往后多带会把下一节的标题也显示成出处。
  const stop = /[。！？]|[.!?](?=\s)|(?=\n)/.exec(source.text.slice(match.end - 1));
  const end = stop ? match.end - 1 + stop.index + stop[0].length : source.text.length;
  const text = source.text.slice(start, end);
  const words = text.match(/\S+\s*/g) ?? [];
  const prefix = Array.from(words.slice(0, 20).join('')).slice(0, 100).join('').trimEnd();
  let url: string | undefined;
  try { const parsed = new URL(source.from); if (['http:', 'https:'].includes(parsed.protocol)) url = parsed.href; } catch {  }
  return { text: (start ? '…' : '') + prefix + (prefix.length < text.length ? '…' : ''), from: source.from, ...(url ? { url } : {}) };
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

export type ShownCite = { source: string; anchor: string; label: string; mark: boolean };

const OPEN_CITE_TAIL_RE = /^([^<\n]{0,120})(?:<\/(?:c(?:i(?:te?)?)?)?)?$/;
const PARTIAL_CITE_TAIL_RE = /(?:<cite(?:\s[^>\n]*)?|<\/c(?:i(?:t(?:e)?)?)?)$/;

type Placed = ShownCite & { tag: CiteTag; claim: string };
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
function attached(done: string, head: string, trailing: boolean): string {
  const trimmed = head.replace(trailing ? /[ \t]*(?:\r?\n)?[ \t]*$/ : /[ \t]+$/, "");
  return /(?:^|\n)[ \t]*(?:[-+*>]|#{1,6}|\d{1,9}[.)])?$/.test(done + trimmed) ? head : trimmed;
}

// WHY: 另起在句末之后的名字不属于句子，模型起什么都不作数：和没有字的标记一样只留位置，核对它前面那一句。
function projectCites(prose: string, render: (cite: Placed) => string): string {
  const all = citeTags(prose);
  const tags = all.filter((tag) => tag.closed && !tag.attrs.has("node"));
  let out = "";
  let done = 0;

  for (const { items: group, from, to } of grouped(prose, tags)) {
    const before = out + prose.slice(done, from);
    const after = prose.slice(to);
    const trailing = trailsSentence(before, after);
    const marks = group.map((tag) => trailing || !tag.label.trim());
    const onlyMarks = marks.every(Boolean);
    let shown = "";
    let at = onlyMarks ? group[0]!.start : from;
    group.forEach((tag, i) => {
      const source = tag.attrs.get("source") ?? "";
      const anchor = tag.attrs.get("anchor") ?? "";
      const mark = marks[i]!;
      if (!onlyMarks) shown += prose.slice(at, tag.start);
      at = tag.end;
      const label = mark ? "" : tag.label;
      const claim = trailing || (mark && endsSentence(before.trimEnd())) ? sentenceBefore(before)
        : sentenceAt(before, label, stripProseCites(after));
      shown += source && anchor ? render({ tag, source, anchor, label, mark, claim }) : label;
    });
    if (!onlyMarks) shown += prose.slice(at, to);
    const head = prose.slice(done, from);
    out += (onlyMarks ? attached(out, head, trailing) : head) + shown;
    done = to;
  }

  return out + prose.slice(done);
}

export function extractProseCites(text: string): ProseCite[] {
  const out: ProseCite[] = [];

  mapOutsideCodeFences(text, (prose, offset) => {
    projectCites(prose, ({ tag, source, anchor, label, claim }) => {
      out.push({ raw: tag.raw, start: offset + tag.start, end: offset + tag.end, source, anchor, label, claim });
      return label;
    });
    return prose;
  });

  return out;
}

export function replaceProseCites(text: string, render: (cite: ShownCite) => string): string {
  return mapOutsideCodeFences(text, (prose) => {
    const replaced = projectCites(prose, render);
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

export function stripProseCites(prose: string): string {
  return replaceProseCites(prose, ({ label }) => label);
}

const SOURCE_LINK_OR_CODE = /(?<ticks>`+)[^\n]*?\k<ticks>|\[(?<name>[^\]\n]*)\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))+\)/g;

// WHY: 另起在句末之后的来源链接和尾随出处标记是同一种东西，朗读时不念它的名字。地址本身当链接字的照常保留。
export function stripTrailingLinks(text: string): string {
  return mapOutsideCodeFences(text, (prose) => {
    const links = [...prose.matchAll(SOURCE_LINK_OR_CODE)].flatMap((match) => {
      const name = match.groups!.name;
      return name === undefined || name.includes("://") ? [] : [{ start: match.index, end: match.index + match[0].length }];
    });
    let out = "";
    let done = 0;
    for (const { from, to } of grouped(prose, links)) {
      const head = prose.slice(done, from);
      if (!trailsSentence(out + head, prose.slice(to))) continue;
      out += attached(out, head, true);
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
      out+=prose.slice(done,tag.start)+tag.label;
      done=tag.end;
    }
    return out+prose.slice(done);
  });
}
