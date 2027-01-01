import { mapOutsideCodeFences } from "./streaming-tail.js";
import { attributes, CITE } from "./answer-references.js";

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
  const boundary = [...source.text.slice(0,start).matchAll(/(?:[.!?。！？]\s+|\n\s*\n)/g)].at(-1);
  const sentence = boundary ? boundary.index! + boundary[0].length : 0;
  const throughAnchor = source.text.slice(sentence,match.end);
  if ([...throughAnchor].length <= 100 && throughAnchor.trim().split(/\s+/).length <= 20) start = sentence;
  const text = source.text.slice(start);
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

const CODE_OR_LINK_SPLIT = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
const PROSE_CITE_RE = /<cite\s+([^>\n]+)>([^<\n]{1,120})<\/cite>/g;
const OPEN_PROSE_CITE_TAIL_RE = /<cite\s+([^>\n]+)>([^<\n]{0,120})(?:<\/(?:c(?:i(?:te?)?)?)?)?$/;
const PARTIAL_CITE_TAIL_RE = /(?:<cite(?:\s[^>\n]*)?|<\/c(?:i(?:t(?:e)?)?)?)$/;

function citeAttr(rawAttrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(rawAttrs);
  const value = match?.[1]?.trim();
  return value || undefined;
}

function surroundingSentence(text: string, start: number, end: number): string {
  const left = text.slice(Math.max(0, start - 90), start);
  const right = text.slice(end, Math.min(text.length, end + 90));
  const leftCut = Math.max(left.lastIndexOf("\n"), left.lastIndexOf("。"), left.lastIndexOf("！"), left.lastIndexOf("？"));
  const rightMatch = /[\n。！？]/.exec(right);
  const head = leftCut >= 0 ? left.slice(leftCut + 1) : left;
  const tail = rightMatch ? right.slice(0, rightMatch.index) : right;
  return stripProseCites(`${head}${text.slice(start, end)}${tail}`).replace(/\s+/g, " ").trim().slice(0, 220);
}

export function extractProseCites(prose: string): ProseCite[] {
  const out: ProseCite[] = [];
  const parts = prose.split(CODE_OR_LINK_SPLIT);
  let offset = 0;

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (i % 2 === 0) {
      for (const match of part.matchAll(PROSE_CITE_RE)) {
        const rawAttrs = match[1] ?? "";
        if (citeAttr(rawAttrs, "node")) continue;
        const source = citeAttr(rawAttrs, "source");
        const anchor = citeAttr(rawAttrs, "anchor");
        const label = match[2] ?? "";
        if (!source || !anchor || !label.trim()) continue;
        const start = offset + match.index;
        const end = start + match[0].length;
        out.push({ raw: match[0], start, end, source, anchor, label, claim: surroundingSentence(prose, start, end) });
      }
    }
    offset += part.length;
  }

  return out;
}

export function replaceProseCites(
  prose: string,
  render: (cite: { source: string; anchor: string; label: string }) => string,
): string {
  return prose.split(CODE_OR_LINK_SPLIT).map((part, i) => {
    if (i % 2 === 1) return part;
    const replaced = part.replace(PROSE_CITE_RE, (raw, rawAttrs: string, label: string) => {
      if (citeAttr(rawAttrs, "node")) return raw;
      const source = citeAttr(rawAttrs, "source");
      const anchor = citeAttr(rawAttrs, "anchor");
      if (!source || !anchor || !label.trim()) return label;
      return render({ source, anchor, label });
    });
    return replaced
      .replace(OPEN_PROSE_CITE_TAIL_RE, (raw, rawAttrs: string, partial: string) => (citeAttr(rawAttrs, "node") ? raw : partial))
      .replace(PARTIAL_CITE_TAIL_RE, "");
  }).join("");
}

export function stripProseCites(prose: string): string {
  return replaceProseCites(prose, ({ label }) => label);
}

// WHY: A source reference may carry a verbatim anchor even when its document is no longer included. Project only the reference, preserving displayed prose and examples.
export function filterSourceCites(text:string, permitted:(id:string)=>boolean):string {
  // WHY: Scan from left to right. Code outside a citation is an example, but backticks inside its quoted anchor belong to the citation.
  const inline=/(?<!\x60)(?<ticks>\x60+)(?!\x60)[^\n]*?(?<!\x60)\k<ticks>(?!\x60)/;
  const token=new RegExp([CITE.source,inline.source].join("|"),"g");
  return mapOutsideCodeFences(text,prose=>prose.replace(token,(raw,attrs:string|undefined,label?:string)=>{
    if (attrs===undefined) return raw;
    const {values,wellFormed}=attributes(attrs);
    const id=values.get("source");
    if (wellFormed && (!id || permitted(id))) return raw;
    return label ?? "";
  }));
}
