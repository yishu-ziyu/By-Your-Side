export const GOAL_PAGE_EVIDENCE_CHARS = 8_000;

const QUERY_TERM_RE = /[a-z0-9_]{4,}|[\p{Script=Han}]{2,}/gu;
const SOURCE_URL_RE = /^Source URL: /m;

export function goalEvidence(text: string, budget: number, query: string): string {
  if (text.length <= budget) return text;
  if (budget < 256) return text.slice(0, Math.max(0, budget));
  const hanKeys = new Set<number>();
  const asciiTerms: Array<{ term: string; weight: number }> = [];
  const seenAscii = new Set<string>();
  let minHan = 0xffff;
  for (const token of query.toLowerCase().match(QUERY_TERM_RE) ?? []) {
    if (token.charCodeAt(0) > 0x7f) {
      for (let i = 0; i < token.length - 1; i++) {
        const c0 = token.charCodeAt(i);
        const c1 = token.charCodeAt(i + 1);
        if (c0 < minHan) minHan = c0;
        if (c1 < minHan) minHan = c1;
        hanKeys.add((c0 << 16) | c1);
      }
    } else if (!seenAscii.has(token)) {
      seenAscii.add(token);
      asciiTerms.push({ term: token, weight: Math.min(token.length, 16) });
    }
  }
  const hasHan = hanKeys.size > 0;
  const hasAscii = asciiTerms.length > 0;
  // WHY: packing Han bigrams into int32 keys with a 512-byte bitset prefilter scores every chunk in a single linear pass instead of O(chunks * terms) substring scans.
  const hanFilter = hasHan ? new Uint32Array(128) : null;
  if (hanFilter) {
    for (const key of hanKeys) {
      const slot = (key ^ (key >>> 11)) & 4095;
      const idx = slot >>> 5;
      hanFilter[idx] = (hanFilter[idx] ?? 0) | (1 << (slot & 31));
    }
  }
  const chunks: Array<{ start: number; end: number; score: number }> = [];
  const hitKeys = new Set<number>();
  let start = 0;
  while (start < text.length) {
    const boundary = text.indexOf('\n', start + 600);
    const end = boundary >= 0 && boundary < start + 1_000 ? boundary + 1 : Math.min(text.length, start + 800);
    let score = 0;
    if (hasHan && end - start >= 2) {
      hitKeys.clear();
      let prev = text.charCodeAt(start);
      for (let i = start + 1; i < end; i++) {
        const cur = text.charCodeAt(i);
        if (prev >= minHan && cur >= minHan) {
          const key = (prev << 16) | cur;
          const slot = (key ^ (key >>> 11)) & 4095;
          if ((hanFilter![slot >>> 5]! & (1 << (slot & 31))) !== 0 && hanKeys.has(key) && !hitKeys.has(key)) {
            hitKeys.add(key);
            score += 2;
          }
        }
        prev = cur;
      }
    }
    if (hasAscii) {
      const value = text.slice(start, end).toLowerCase();
      for (let i = 0; i < asciiTerms.length; i++) {
        const entry = asciiTerms[i]!;
        if (value.includes(entry.term)) score += entry.weight;
      }
    }
    chunks.push({ start, end, score });
    start = end;
  }
  const selected = new Set<number>();
  let used = 0;
  const take = (index: number) => {
    const chunk = chunks[index];
    if (!chunk || selected.has(index)) return;
    const size = chunk.end - chunk.start + 70;
    if (used + size > budget) return;
    selected.add(index); used += size;
  };
  const ranked = chunks.map((chunk, index) => ({ index, score: chunk.score })).sort((a, b) => b.score - a.score || a.index - b.index);
  if (ranked[0]?.score) take(ranked[0].index);
  take(0);
  if (text.includes('Source URL: ')) {
    chunks.forEach((chunk, index) => { if (SOURCE_URL_RE.test(text.slice(chunk.start, chunk.end))) take(index); });
  }
  for (const { index } of ranked) take(index);
  if (!selected.size) return text.slice(0, budget);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const index of [...selected].sort((a, b) => a - b)) {
    const chunk = chunks[index]!;
    const previous = ranges.at(-1);
    if (previous?.end === chunk.start) previous.end = chunk.end;
    else ranges.push({ start: chunk.start, end: chunk.end });
  }
  return ranges.map(range => `[source chars ${range.start}-${range.end} of ${text.length}]\n${text.slice(range.start, range.end)}`).join('\n[omitted source text]\n');
}

export const digits = (text: string): string => text.replace(/(?<=\d)[,，](?=\d{3})/g, "");

function claimsOf(reply: string): string[] {
  const text = digits(reply.replace(/https?:\/\/\S+/g, " "));

  return [...new Set([...(text.match(/\d[\d.]{2,}/g) ?? []).map(figure => figure.replace(/\.$/, "")), ...[...text.matchAll(/[《「“"]([^《》「」“”"\n]{3,60})[》」”"]/g)].map(match => match[1]!.trim().toLowerCase())])];
}

export function backing(reply: string): (text: string) => string[] {
  const claims = claimsOf(reply);
  if (!claims.length) return () => [];

  return text => { const held = digits(text).toLowerCase(); return claims.filter(claim => held.includes(claim)); };
}

// WHY: the read an answer rests on may be followed by several that led nowhere. Keeping only the latest told the checker the figure was made up, and a right answer was sent back three times.
export function readsBehind<T extends { text: string }>(reads: readonly T[], reply: string, room: number): T[] {
  const holds = backing(reply), kept = reads.slice(-room);
  const keptBacked = kept.map(read => holds(read.text));
  const found = new Set(keptBacked.flat());
  const hasBacking = keptBacked.map(claims => claims.length > 0);

  for (const read of reads.slice(0, -room).reverse()) {
    const adds = holds(read.text).filter(claim => !found.has(claim));
    const spare = hasBacking.findIndex(backed => !backed);

    if (!adds.length) continue;
    if (spare < 0) break;
    kept.splice(spare, 1);
    hasBacking.splice(spare, 1);
    kept.push(read);
    hasBacking.push(true);
    for (const claim of adds) found.add(claim);
  }

  return reads.filter(read => kept.includes(read));
}
