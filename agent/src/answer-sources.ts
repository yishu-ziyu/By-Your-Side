import { createHash } from 'node:crypto';
import { ANSWER_SOURCE_MAX_CHARS, capturedCite, capturedExcerpt, extractProseCites, isAnswerSource, type AnswerSource } from '../../shared/answer-source.js';
import { redactCredentialText } from '../../shared/untrusted.js';
import { diagramLabel, splitAnswer } from '../../shared/answer-cards.js';

export interface CitationEvidence {
  items: Array<{ node: string; claim: string; ref: string; anchor: string; text: string | null; from: string | null; onRenderedNodeClick?: { excerpt: string; openOriginal?: string } }>;
  documents: AnswerSource[];
  truncated: boolean;
}

export function citationEvidence(text: string, sources?: ReadonlyMap<string, AnswerSource>): CitationEvidence {
  const documents = new Map<string,AnswerSource>();
  const parts = splitAnswer(text);
  const diagramItems = parts.flatMap(part => 'card' in part && part.card ? part.card.blocks : [])
    .flatMap(block => block.kind === 'diagram' ? Object.entries(block.cites).flatMap(([node, cite]) => {
      if ('text' in cite) return [];
      const match = capturedCite(cite,sources);
      if (match) documents.set(match.source.id,match.source);
      const claim = diagramLabel(block.source, node);
      const preview = match && claim !== node ? capturedExcerpt(match) : undefined;
      return [{ node, claim, ref: cite.source, anchor: cite.anchor,
        text: match ? match.source.text.slice(Math.max(0,match.start-400),match.start+1200) : null,
        from: match?.source.from ?? null,
        ...(preview ? { onRenderedNodeClick: { excerpt: preview.text, ...(preview.url ? { openOriginal: preview.url } : {}) } } : {}),
      }];
    }) : []);
  let proseIdx = 0;
  const proseItems = parts.flatMap(part => 'prose' in part ? extractProseCites(part.prose) : []).map(cite => {
    const match = capturedCite({ source: cite.source, anchor: cite.anchor }, sources);
    if (match) documents.set(match.source.id, match.source);
    const preview = match ? capturedExcerpt(match) : undefined;
    return {
      node: `prose:${proseIdx++}`,
      claim: cite.claim || cite.label,
      ref: cite.source,
      anchor: cite.anchor,
      text: match ? match.source.text.slice(Math.max(0, match.start - 400), match.start + 1200) : null,
      from: match?.source.from ?? null,
      ...(preview ? { onRenderedNodeClick: { excerpt: preview.text, ...(preview.url ? { openOriginal: preview.url } : {}) } } : {}),
    };
  });
  const items = [...diagramItems, ...proseItems];
  let remaining = ANSWER_SOURCE_MAX_CHARS;
  const selected = [...documents.values()].filter(source => {
    if (source.text.length > remaining) return false;
    remaining -= source.text.length;
    return true;
  });
  return { items: items.slice(0, 32), documents:selected, truncated: items.length > 32 || selected.length < documents.size };
}

class ArchivedSources extends Map<string, AnswerSource> {
  archive?: (id: string) => AnswerSource | undefined;
  override get(id: string): AnswerSource | undefined { return super.get(id) ?? this.archive?.(id); }
  override has(id: string): boolean { return this.get(id) !== undefined; }
}

export class AnswerSources {
  readonly records = new ArchivedSources();
  private readonly candidates = new Map<string, AnswerSource>();
  private readonly pending = new Map<string, AnswerSource>();
  private readonly persisted = new Set<string>();

  set archive(lookup: (id: string) => AnswerSource | undefined) { this.records.archive = lookup; }

  restore(value: unknown): void {
    if (!Array.isArray(value) || value.length > 512) return;
    for (const source of value) if (isAnswerSource(source)) { this.records.set(source.id, source); this.candidates.set(source.id,source); this.persisted.add(source.id); }
    this.trim();
  }

  add(text: string, from: string): void {
    const safe = redactCredentialText(text).trim();
    const origin = redactCredentialText(from).slice(0, 500);
    if (safe.length < 12 || safe.length > ANSWER_SOURCE_MAX_CHARS) return;
    const digest = createHash('sha256').update(`${origin}\0${safe}`).digest('hex');
    let id = `s${digest.slice(0,8)}`;
    const existing = this.candidates.get(id) ?? this.records.get(id);
    if (existing && (existing.text !== safe || existing.from !== origin)) id = `s${digest.slice(0,16)}`;
    if (!this.candidates.has(id)) this.candidates.set(id,{id,text:safe,from:origin});
    this.trim();
  }

  private trim(): void {
    for (const records of [this.records,this.candidates]) {
      let chars = [...records.values()].reduce((sum,source)=>sum+source.text.length,0);
      while (records.size > 512 || chars > 1_000_000) {
        const first = records.values().next().value!;
        records.delete(first.id);
        chars -= first.text.length;
      }
    }
  }

  mark(text: string): string {
    const hits: Array<{ start: number; end: number; source: AnswerSource }> = [];
    for (const source of this.candidates.values()) {
      for (const needle of new Set([source.text, JSON.stringify(source.text).slice(1, -1)])) {
        let start = text.indexOf(needle);
        while (start >= 0) {
          if (!text.slice(0, start).endsWith(`[source:${source.id}] `)) hits.push({ start, end: start + needle.length, source });
          start = text.indexOf(needle, start + needle.length);
        }
      }
    }
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    let end = 0, output = '';
    for (const hit of hits) {
      if (hit.start < end || hits.some(other => other.start === hit.start && other.end === hit.end && other.source.id !== hit.source.id)) continue;
      output += text.slice(end, hit.start) + `[source:${hit.source.id}] ` + text.slice(hit.start, hit.end);
      end = hit.end;
      this.records.set(hit.source.id,hit.source);
      if (!this.persisted.has(hit.source.id)) this.pending.set(hit.source.id, hit.source);
    }
    this.trim();
    return output + text.slice(end);
  }

  takePending(): AnswerSource[] {
    const result = [...this.pending.values()];
    this.pending.clear();
    return result;
  }

  committed(sources: readonly AnswerSource[]): void {
    for (const source of sources) this.persisted.add(source.id);
  }

  addProgramSlices(value: unknown): void {
    const strings: string[] = [];
    const visit = (node: unknown, depth: number) => {
      if (depth > 3 || strings.length >= 24) return;
      if (typeof node === 'string') { if (node.trim().length >= 40) strings.push(node.trim()); return; }
      if (Array.isArray(node)) { for (const item of node) visit(item, depth + 1); return; }
      if (node && typeof node === 'object') { for (const entry of Object.values(node)) visit(entry, depth + 1); }
    };
    visit(value, 0);
    const snapshot = [...this.candidates.values()];
    for (const slice of strings) {
      const safe = redactCredentialText(slice).trim();
      if (safe.length < 40 || safe.length > ANSWER_SOURCE_MAX_CHARS) continue;
      const owners = snapshot.filter(candidate => candidate.text.includes(safe));
      const urls = new Set(owners.map(owner => owner.from));
      if (urls.size === 1) this.add(safe, owners[0]!.from);
    }
  }

  cited(text: string): AnswerSource[] {
    const parts = splitAnswer(text);
    const diagramSources = parts.flatMap(part => 'card' in part && part.card ? part.card.blocks : [])
      .flatMap(block => block.kind === 'diagram' ? Object.values(block.cites).flatMap(cite => {
        const match = capturedCite(cite,this.records);
        return match ? [match.source] : [];
      }) : []);
    const proseSources = parts.flatMap(part => 'prose' in part ? extractProseCites(part.prose) : [])
      .flatMap(cite => {
        const match = capturedCite({ source: cite.source, anchor: cite.anchor }, this.records);
        return match ? [match.source] : [];
      });
    return [...new Map([...diagramSources, ...proseSources].map(source=>[source.id,source])).values()];
  }
}
