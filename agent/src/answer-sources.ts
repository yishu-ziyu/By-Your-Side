import { createHash } from 'node:crypto';
import { ANSWER_SOURCE_MAX_CHARS, capturedCite, capturedExcerpt, extractProseCites, isAnswerSource, type AnswerSource } from '../../shared/answer-source.js';
import { redactCredentialText } from '../../shared/untrusted.js';
import { blockCites, diagramLabel, splitAnswer } from '../../shared/answer-cards.js';
import { sketchClaim } from '../../shared/answer-sketch.js';

export interface CitationEvidence {
  items: Array<{ node: string; claim: string; ref: string; anchor: string; text: string | null; from: string | null; onRenderedNodeClick?: { excerpt: string; openOriginal?: string } }>;
  documents: AnswerSource[];
  truncated: boolean;
}

export function citationEvidence(text: string, sources?: ReadonlyMap<string, AnswerSource>): CitationEvidence {
  const documents = new Map<string,AnswerSource>();
  const parts = splitAnswer(text);
  const cited = (node: string, claim: string, cite: { source: string; anchor: string }, previewed: boolean) => {
    const match = capturedCite(cite, sources);
    if (match) documents.set(match.source.id, match.source);
    const preview = match && previewed ? capturedExcerpt(match) : undefined;
    return { node, claim, ref: cite.source, anchor: cite.anchor,
      text: match ? match.source.text.slice(Math.max(0, match.start - 400), match.start + 1200) : null,
      from: match?.source.from ?? null,
      ...(preview ? { onRenderedNodeClick: { excerpt: preview.text, ...(preview.url ? { openOriginal: preview.url } : {}) } } : {}),
    };
  };
  const blocks = parts.flatMap(part => 'card' in part && part.card ? part.card.blocks : []);
  const sketchItems = blocks.flatMap(block => block.kind === 'sketches' ? block.sketches : [])
    .flatMap(sketch => (sketch.cites ?? []).map(cite => cited(cite.node, sketchClaim(sketch), cite, true)));
  const diagramItems = blocks
    .flatMap(block => block.kind === 'diagram' ? Object.entries(block.cites).map(([node, cite]) => {
      const claim = diagramLabel(block.source, node);
      return cited(node, claim, cite, claim !== node);
    }) : []);
  const proseItems = parts.flatMap(part => 'prose' in part ? extractProseCites(part.prose) : [])
    .map((cite, index) => cited(`prose:${index}`, cite.claim || cite.label, cite, true));
  const items = [...diagramItems, ...sketchItems, ...proseItems];
  let remaining = ANSWER_SOURCE_MAX_CHARS;
  const selected = [...documents.values()].filter(source => {
    if (source.text.length > remaining) return false;
    remaining -= source.text.length;
    return true;
  });
  return { items: items.slice(0, 32), documents:selected, truncated: items.length > 32 || selected.length < documents.size };
}

const PREFIX_LEN = 12;
const WM_MAX_SHIFT = PREFIX_LEN - 1;
const WM_MASK = 0xffff;
const WM_TABLE_SIZE = 65_536;
const CITE_DELTA_TRIGGER_RE = /[>`~]/;
const CITE_CLOSE_OR_FENCE_RE = /<\/cite>|\/>|<\/(?:card|diagram|app|ui)>|[`~]/;
const NON_PLAIN_PROSE_RE = /[`~]|<(?:card|app|ui|sketch)[\s>]|(?:^|\n)<diagram>/;

interface CandidateNeedle {
  source: AnswerSource;
  needle: string;
}

interface CandidateEntry {
  source: AnswerSource;
  needles: readonly string[];
}

class ArchivedSources extends Map<string, AnswerSource> {
  archive?: (id: string) => AnswerSource | undefined;
  version = 0;
  chars = 0;
  override set(id: string, value: AnswerSource): this {
    const prev = super.get(id);
    if (prev) this.chars -= prev.text.length;
    this.chars += value.text.length;
    if (prev !== value) this.version += 1;
    return super.set(id, value);
  }
  override delete(id: string): boolean {
    const prev = super.get(id);
    if (!prev) return false;
    this.chars -= prev.text.length;
    this.version += 1;
    return super.delete(id);
  }
  override clear(): void {
    if (!this.size) return;
    this.chars = 0;
    this.version += 1;
    super.clear();
  }
  override get(id: string): AnswerSource | undefined { return super.get(id) ?? this.archive?.(id); }
  override has(id: string): boolean { return this.get(id) !== undefined; }
}

export class AnswerSources {
  readonly records = new ArchivedSources();
  private readonly candidates = new Map<string, CandidateEntry>();
  private readonly pending = new Map<string, AnswerSource>();
  private readonly persisted = new Set<string>();
  private candidatesChars = 0;
  private shortNeedles: CandidateNeedle[] = [];
  private indexedNeedles: CandidateNeedle[] = [];
  private wmShift: Uint8Array | null = null;
  private wmShift0: Uint8Array | null = null;
  private wmHeads: Int32Array | null = null;
  private wmNext: Int32Array | null = null;
  private wmSig: Int32Array | null = null;
  private wmTail: Int32Array | null = null;
  private wmCursor: Int32Array | null = null;
  private minNeedleLen = Infinity;
  private indexDirty = false;
  private lastCitedText = '';
  private lastCitedVersion = -1;
  private lastCitedResult: AnswerSource[] = [];
  private lastCitedHasMiss = false;
  private lastCitedPlainProse = false;
  private lastCitedScanFrom = 0;
  private lastCitedIds = new Set<string>();

  set archive(lookup: (id: string) => AnswerSource | undefined) {
    this.records.archive = lookup;
    this.records.version += 1;
  }

  private ensureWmTables(minCapacity: number): void {
    if (!this.wmShift) {
      this.wmShift = new Uint8Array(WM_TABLE_SIZE).fill(WM_MAX_SHIFT);
      this.wmShift0 = new Uint8Array(WM_TABLE_SIZE).fill(WM_MAX_SHIFT);
      this.wmHeads = new Int32Array(WM_TABLE_SIZE).fill(-1);
    }
    const cur = this.wmNext?.length ?? 0;
    if (cur >= minCapacity) return;
    let cap = Math.max(64, cur * 2);
    while (cap < minCapacity) cap *= 2;
    const next = new Int32Array(cap);
    const sig = new Int32Array(cap);
    const tail = new Int32Array(cap);
    const cursor = new Int32Array(cap);
    if (cur > 0) {
      next.set(this.wmNext!);
      sig.set(this.wmSig!);
      tail.set(this.wmTail!);
    }
    this.wmNext = next;
    this.wmSig = sig;
    this.wmTail = tail;
    this.wmCursor = cursor;
  }

  // WHY: Wu-Manber 2-gram shift and spread-offset bucket tables allow O(1) incremental needle insertion and sublinear O(|text|/skip) scanning without compiling multi-hundred-branch alternation RegExps.
  private insertIndexedNeedle(item: CandidateNeedle): void {
    const idx = this.indexedNeedles.length;
    this.ensureWmTables(idx + 1);
    this.indexedNeedles.push(item);
    const p = item.needle;
    const shift = this.wmShift!;
    const shift0 = this.wmShift0!;
    const heads = this.wmHeads!;
    for (let k = 0; k < 10; k += 1) {
      const h = ((p.charCodeAt(k) * 40503) ^ p.charCodeAt(k + 1)) & WM_MASK;
      const step = 10 - k;
      if (step < shift[h]!) shift[h] = step;
      if (step < shift0[h]!) shift0[h] = step;
    }
    const hEnd = ((p.charCodeAt(10) * 40503) ^ p.charCodeAt(11)) & WM_MASK;
    shift[hEnd] = 0;
    const bucket = (hEnd ^ (p.charCodeAt(0) * 257) ^ (p.charCodeAt(5) * 17)) & WM_MASK;
    this.wmSig![idx] = (p.charCodeAt(1) << 16) | p.charCodeAt(8);
    this.wmTail![idx] = (p.charCodeAt(p.length >> 1) << 16) | p.charCodeAt(p.length - 1);
    this.wmNext![idx] = heads[bucket]!;
    heads[bucket] = idx;
  }

  private putCandidate(source: AnswerSource): void {
    const prev = this.candidates.get(source.id);
    if (prev) {
      if (prev.source.text === source.text && prev.source.from === source.from) return;
      this.candidatesChars -= prev.source.text.length;
      this.indexDirty = true;
    }
    // WHY: precomputing the JSON-escaped needle once on add avoids repeated JSON.stringify over every candidate on every tool output.
    const escaped = JSON.stringify(source.text).slice(1, -1);
    const needles = escaped === source.text ? [source.text] : [source.text, escaped];
    this.candidates.set(source.id, { source, needles });
    this.candidatesChars += source.text.length;
    for (const needle of needles) {
      if (needle.length < this.minNeedleLen) this.minNeedleLen = needle.length;
      if (this.indexDirty) continue;
      if (needle.length < PREFIX_LEN) this.shortNeedles.push({ source, needle });
      else this.insertIndexedNeedle({ source, needle });
    }
  }

  private ensureMarkIndex(): void {
    if (!this.indexDirty) return;
    this.shortNeedles = [];
    this.indexedNeedles = [];
    this.minNeedleLen = Infinity;
    if (this.wmShift) {
      this.wmShift.fill(WM_MAX_SHIFT);
      this.wmShift0!.fill(WM_MAX_SHIFT);
      this.wmHeads!.fill(-1);
    }
    for (const { source, needles } of this.candidates.values()) {
      for (const needle of needles) {
        if (needle.length < this.minNeedleLen) this.minNeedleLen = needle.length;
        if (needle.length < PREFIX_LEN) this.shortNeedles.push({ source, needle });
        else this.insertIndexedNeedle({ source, needle });
      }
    }
    this.indexDirty = false;
  }

  restore(value: unknown): void {
    if (!Array.isArray(value) || value.length > 512) return;
    for (const source of value) if (isAnswerSource(source)) {
      this.records.set(source.id, source);
      this.putCandidate(source);
      this.persisted.add(source.id);
    }
    this.trim();
  }

  add(text: string, from: string): void {
    const safe = redactCredentialText(text).trim();
    const origin = redactCredentialText(from).slice(0, 500);
    if (safe.length < 12 || safe.length > ANSWER_SOURCE_MAX_CHARS) return;
    const digest = createHash('sha256').update(`${origin}\0${safe}`).digest('hex');
    let id = `s${digest.slice(0,8)}`;
    const existing = this.candidates.get(id)?.source ?? this.records.get(id);
    if (existing && (existing.text !== safe || existing.from !== origin)) id = `s${digest.slice(0,16)}`;
    if (!this.candidates.has(id)) this.putCandidate({ id, text: safe, from: origin });
    this.trim();
  }

  private trim(): void {
    while (this.records.size > 512 || this.records.chars > 1_000_000) {
      const first = this.records.values().next().value!;
      this.records.delete(first.id);
    }
    while (this.candidates.size > 512 || this.candidatesChars > 1_000_000) {
      const first = this.candidates.values().next().value!;
      this.candidates.delete(first.source.id);
      this.candidatesChars -= first.source.text.length;
      this.indexDirty = true;
    }
  }

  mark(text: string): string {
    if (!this.candidates.size || !text) return text;
    this.ensureMarkIndex();
    if (text.length < this.minNeedleLen) return text;
    const hits: Array<{ start: number; end: number; source: AnswerSource }> = [];
    const scanNeedle = ({ source, needle }: CandidateNeedle) => {
      if (needle.length > text.length) return;
      const tag = `[source:${source.id}] `;
      let start = text.indexOf(needle);
      while (start >= 0) {
        if (start < tag.length || !text.startsWith(tag, start - tag.length)) hits.push({ start, end: start + needle.length, source });
        start = text.indexOf(needle, start + needle.length);
      }
    };
    for (const item of this.shortNeedles) scanNeedle(item);
    const indexedCount = this.indexedNeedles.length;
    if (indexedCount > 0 && text.length >= PREFIX_LEN) {
      const limit = text.length - PREFIX_LEN;
      const shift = this.wmShift!;
      const shift0 = this.wmShift0!;
      const heads = this.wmHeads!;
      const next = this.wmNext!;
      const sig = this.wmSig!;
      const tail = this.wmTail!;
      const cursor = this.wmCursor!;
      const items = this.indexedNeedles;
      cursor.subarray(0, indexedCount).fill(0);
      let i = 0;
      while (i <= limit) {
        const hEnd = ((text.charCodeAt(i + 10) * 40503) ^ text.charCodeAt(i + 11)) & WM_MASK;
        const step = shift[hEnd]!;
        if (step !== 0) {
          i += step;
          continue;
        }
        const bucket = (hEnd ^ (text.charCodeAt(i) * 257) ^ (text.charCodeAt(i + 5) * 17)) & WM_MASK;
        let e = heads[bucket]!;
        if (e >= 0) {
          const s18 = (text.charCodeAt(i + 1) << 16) | text.charCodeAt(i + 8);
          do {
            if (sig[e] === s18 && cursor[e]! <= i) {
              const { source, needle } = items[e]!;
              const end = i + needle.length;
              if (
                end <= text.length
                && ((text.charCodeAt(i + (needle.length >> 1)) << 16) | text.charCodeAt(end - 1)) === tail[e]
                && text.startsWith(needle, i)
              ) {
                cursor[e] = end;
                const tag = `[source:${source.id}] `;
                if (i < tag.length || !text.startsWith(tag, i - tag.length)) hits.push({ start: i, end, source });
              }
            }
            e = next[e]!;
          } while (e >= 0);
        }
        i += shift0[hEnd]!;
      }
    }
    if (!hits.length) return text;
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    let end = 0, output = '';
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i]!;
      if (hit.start < end) continue;
      let ambiguous = false;
      for (let j = i + 1; j < hits.length && hits[j]!.start === hit.start && hits[j]!.end === hit.end; j++) {
        if (hits[j]!.source.id !== hit.source.id) { ambiguous = true; break; }
      }
      if (!ambiguous) {
        for (let j = i - 1; j >= 0 && hits[j]!.start === hit.start && hits[j]!.end === hit.end; j--) {
          if (hits[j]!.source.id !== hit.source.id) { ambiguous = true; break; }
        }
      }
      if (ambiguous) continue;
      output += text.slice(end, hit.start) + `[source:${hit.source.id}] ` + text.slice(hit.start, hit.end);
      end = hit.end;
      this.records.set(hit.source.id, hit.source);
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

  restorePending(sources: readonly AnswerSource[]): void {
    for (const source of sources) {
      if (!this.persisted.has(source.id) && !this.pending.has(source.id)) this.pending.set(source.id, source);
    }
  }

  committed(sources: readonly AnswerSource[]): void {
    for (const source of sources) this.persisted.add(source.id);
  }

  addProgramSlices(value: unknown, derived?: (source:AnswerSource,slice:string)=>boolean): void {
    const strings: string[] = [];
    const visit = (node: unknown, depth: number) => {
      if (depth > 3 || strings.length >= 24) return;
      if (typeof node === 'string') { if (node.trim().length >= 40) strings.push(node.trim()); return; }
      if (Array.isArray(node)) { for (const item of node) visit(item, depth + 1); return; }
      if (node && typeof node === 'object') { for (const entry of Object.values(node)) visit(entry, depth + 1); }
    };
    visit(value, 0);
    const snapshot = [...this.candidates.values()].map(entry => entry.source);
    for (const slice of strings) {
      const safe = redactCredentialText(slice).trim();
      if (safe.length < 40 || safe.length > ANSWER_SOURCE_MAX_CHARS) continue;
      const owners = snapshot.filter(candidate => candidate.text.includes(safe));
      const urls = new Set(owners.map(owner => owner.from));
      if (urls.size === 1) {
        this.add(safe, owners[0]!.from);
        if (derived) owners.some(owner=>derived(owner,safe));
      }
    }
  }

  private resolveCite(cite: { source: string; anchor: string } | { text: string; from?: string }): { source?: AnswerSource; missed: boolean } {
    if (!('anchor' in cite)) return { missed: false };
    const match = capturedCite(cite, this.records);
    return match ? { source: match.source, missed: false } : { missed: true };
  }

  hasSources(): boolean {
    return this.records.size > 0 || Boolean(this.records.archive);
  }

  cited(text: string): AnswerSource[] {
    if (!text || !this.hasSources() || !text.includes('<cite')) return [];
    const version = this.records.version;
    const isExtension = version === this.lastCitedVersion
      && (!this.lastCitedHasMiss || !this.records.archive)
      && this.lastCitedText.length > 0
      && text.length >= this.lastCitedText.length
      && text.startsWith(this.lastCitedText);
    if (isExtension && text.length === this.lastCitedText.length) return this.lastCitedResult.slice();
    // WHY: 示意的归属还取决于后到的名称、ID 和起始标签，不能沿用只看正文闭合符的增量结果。
    if (isExtension && !text.includes('<sketch')) {
      const delta = text.slice(this.lastCitedText.length);
      // WHY: during streaming deltas, appending text without a closing tag or code-fence delimiter cannot alter closed citations, so returning the cached result skips full reparsing.
      if (!CITE_DELTA_TRIGGER_RE.test(delta)) {
        this.lastCitedText = text;
        return this.lastCitedResult.slice();
      }
      const windowStart = Math.max(this.lastCitedPlainProse ? this.lastCitedScanFrom : 0, this.lastCitedText.length - 10);
      const tailWindow = text.slice(windowStart);
      if (!CITE_CLOSE_OR_FENCE_RE.test(tailWindow)) {
        this.lastCitedText = text;
        return this.lastCitedResult.slice();
      }
      // WHY: an opening card can be many chunks behind its closing tag. Inspect everything since the last parsed citation.
      const segment = text.slice(this.lastCitedScanFrom);
      if (this.lastCitedPlainProse && !NON_PLAIN_PROSE_RE.test(segment)) {
        const cites = extractProseCites(segment);
        let maxEnd = 0;
        let missed = this.lastCitedHasMiss;
        for (const cite of cites) {
          if (cite.end > maxEnd) maxEnd = cite.end;
          const resolved = this.resolveCite({ source: cite.source, anchor: cite.anchor });
          if (resolved.missed) missed = true;
          if (resolved.source && !this.lastCitedIds.has(resolved.source.id)) {
            this.lastCitedIds.add(resolved.source.id);
            this.lastCitedResult.push(resolved.source);
          }
        }
        if (maxEnd > 0) this.lastCitedScanFrom += maxEnd;
        this.lastCitedText = text;
        this.lastCitedVersion = this.records.version;
        this.lastCitedHasMiss = missed;
        return this.lastCitedResult.slice();
      }
    }
    let missed = false;
    const plainProse = !NON_PLAIN_PROSE_RE.test(text);
    const seen = new Map<string, AnswerSource>();
    let scanFrom = 0;
    if (plainProse) {
      for (const cite of extractProseCites(text)) {
        if (cite.end > scanFrom) scanFrom = cite.end;
        const resolved = this.resolveCite({ source: cite.source, anchor: cite.anchor });
        if (resolved.missed) missed = true;
        if (resolved.source && !seen.has(resolved.source.id)) seen.set(resolved.source.id, resolved.source);
      }
    } else {
      const parts = splitAnswer(text);
      for (const part of parts) {
        if (!('card' in part) || !part.card) continue;
        for (const block of part.card.blocks) {
          for (const cite of blockCites(block)) {
            const resolved = this.resolveCite(cite);
            if (resolved.missed) missed = true;
            if (resolved.source && !seen.has(resolved.source.id)) seen.set(resolved.source.id, resolved.source);
          }
        }
      }
      for (const part of parts) {
        if (!('prose' in part)) continue;
        for (const cite of extractProseCites(part.prose)) {
          const resolved = this.resolveCite({ source: cite.source, anchor: cite.anchor });
          if (resolved.missed) missed = true;
          if (resolved.source && !seen.has(resolved.source.id)) seen.set(resolved.source.id, resolved.source);
        }
      }
    }
    const result = [...seen.values()];
    this.lastCitedText = text;
    this.lastCitedVersion = this.records.version;
    this.lastCitedResult = result;
    this.lastCitedHasMiss = missed;
    this.lastCitedPlainProse = plainProse;
    this.lastCitedScanFrom = scanFrom;
    this.lastCitedIds = new Set(seen.keys());
    return result.slice();
  }
}
