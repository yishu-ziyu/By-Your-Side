export const GOAL_PAGE_EVIDENCE_CHARS = 8_000;

export function goalEvidence(text: string, budget: number, query: string): string {
  if (text.length <= budget) return text;
  if (budget < 256) return text.slice(0, Math.max(0, budget));
  const terms = new Set((query.toLowerCase().match(/[a-z0-9_]{4,}|[\p{Script=Han}]{2,}/gu) ?? [])
    .flatMap(term => /\p{Script=Han}/u.test(term) ? Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2)) : [term]));
  const chunks: Array<{ start: number; end: number; score: number }> = [];
  let start = 0;
  while (start < text.length) {
    const boundary = text.indexOf('\n', start + 600);
    const end = boundary >= 0 && boundary < start + 1_000 ? boundary + 1 : Math.min(text.length, start + 800);
    const value = text.slice(start, end).toLowerCase();
    const score = [...terms].reduce((sum, term) => sum + (value.includes(term) ? Math.min(term.length, 16) : 0), 0);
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
  take(0);
  chunks.forEach((chunk, index) => { if (/^Source URL: /m.test(text.slice(chunk.start, chunk.end))) take(index); });
  for (const { index } of chunks.map((chunk, index) => ({ index, score: chunk.score })).sort((a, b) => b.score - a.score || a.index - b.index)) take(index);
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

/** How many of the answer's figures and quoted names each text holds. */
export function backing(reply: string): (text: string) => string[] {
  const claims = claimsOf(reply);

  return text => { const held = digits(text).toLowerCase(); return claims.filter(claim => held.includes(claim)); };
}

// WHY: the read an answer rests on may be followed by several that led nowhere. Keeping only the latest told the checker the figure was made up, and a right answer was sent back three times.
export function readsBehind<T extends { text: string }>(reads: readonly T[], reply: string, room: number): T[] {
  const holds = backing(reply), kept = reads.slice(-room), found = new Set(kept.flatMap(read => holds(read.text)));

  for (const read of reads.slice(0, -room).reverse()) {
    const adds = holds(read.text).filter(claim => !found.has(claim));
    const spare = kept.findIndex(item => !holds(item.text).length);

    if (!adds.length) continue;
    if (spare < 0) break;
    kept.splice(spare, 1);
    kept.push(read);
    for (const claim of adds) found.add(claim);
  }

  return reads.filter(read => kept.includes(read));
}
