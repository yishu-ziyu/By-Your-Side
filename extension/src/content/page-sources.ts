import type { PageElementSource } from '../../../shared/protocol.js';

export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const documentToken = newId();

export const documentIdentity = () => ({ document: documentToken, url: location.href });

const targets = new Map<string, HTMLElement>();

const ids = new WeakMap<HTMLElement, string>();

const normalizeSourceText = (text: string) => text.replace(/\s+/g, ' ').trim();

function sourceText(element: HTMLElement): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  let node: Node | null;
  let size = 0;

  while ((node = walker.nextNode())) {
    const parent = node.parentElement;

    if (parent?.closest('[data-bys-translation],[data-bys-pending],script,style,input,textarea,[contenteditable]')) continue;

    if (parent?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && getComputedStyle(parent).visibility !== 'hidden') { const text = node.textContent ?? ''; pieces.push(text); size += text.length; }

    if (size > 8000) return '';
  }

  return normalizeSourceText(pieces.join(' '));
}

function elementText(element: HTMLElement, kind: PageElementSource['kind']): string {
  if (!sourceText(element)) return '';

  const text = kind === 'table' ? Array.from(element.querySelectorAll('tr')).filter(row => row.closest('table') === element)
    .map(row => Array.from(row.querySelectorAll<HTMLElement>('th,td')).filter(cell => cell.closest('tr') === row).map(cell => sourceText(cell)).join(' | ')).join('\n') : sourceText(element);

  return text.length <= 8000 ? text : '';
}

export function registerSource(element: HTMLElement, kind: PageElementSource['kind'] = 'section'): PageElementSource | null {
  const text = elementText(element, kind);

  if (!text) return null;
  let id = ids.get(element);

  if (!id) { id = newId(); ids.set(element, id); }

  targets.set(id, element);

  if (targets.size > 1000) {
    for (const [key, target] of targets) if (!target.isConnected) targets.delete(key);

    if (targets.size > 1000) targets.delete(targets.keys().next().value!);
  }

  return { document: documentToken, id, url: location.href, title: (element.getAttribute('aria-label') ?? element.querySelector('caption,h1,h2,h3')?.textContent ?? document.title).trim().slice(0, 160), text, kind };
}

export function resolveSource(source: PageElementSource): HTMLElement | null {
  if (source.document !== documentToken || source.url !== location.href) return null;

  if (source.kind === 'selection') {
    const range = selections.get(source.id);
    const start = range?.startContainer;
    const element = start instanceof HTMLElement ? start : start?.parentElement;

    return range && element?.isConnected && normalizeSourceText(range.toString()) === source.text ? element : null;
  }

  const element = targets.get(source.id);

  return element?.isConnected && elementText(element, source.kind) === source.text ? element : null;
}

export const sourceBox = (source: PageElementSource, element: HTMLElement): Range | HTMLElement => (source.kind === 'selection' ? selections.get(source.id) : undefined) ?? element;

const selections = new Map<string, Range>();

export function registerSelection(range: Range): PageElementSource | null {
  const text = normalizeSourceText(range.toString());
  const start = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;

  if (!text || text.length > 8000 || !start || start.closest('[data-bys-translation],[data-bys-pending],input,textarea,[contenteditable]')) return null;
  const id = newId();
  selections.set(id, range.cloneRange());

  if (selections.size > 32) selections.delete(selections.keys().next().value!);
  const heading = start.closest('section,article')?.querySelector('h1,h2,h3')?.textContent;

  return { document: documentToken, id, url: location.href, title: (heading ?? document.title).trim().slice(0, 160), text, kind: 'selection' };
}

export function findUniqueSource(query: string): PageElementSource | null {
  const comparable = (text: string) => normalizeSourceText(text).replace(/[,，]/g, '').replace('％', '%').replace(/−/g, '-').replace(/^\+/, '');
  const numbers = (text: string) => (text.match(/[+−-]?\d[\d,]*(?:\.\d+)?(?:%|％|M|亿|万|元)?/g) ?? []).map(comparable);
  const needle = comparable(query);

  if (!needle || needle.length > 200) return null;
  const elements = Array.from(document.querySelectorAll<HTMLElement>('tr,p,li,pre,blockquote,h1,h2,h3'));

  if (elements.length > 5000) return null;
  const matches = elements.filter(element => comparable(element.textContent ?? '').includes(needle) && element.checkVisibility() && numbers(sourceText(element)).includes(needle));
  const leaves = matches.filter(element => !matches.some(other => other !== element && element.contains(other)));

  if (leaves.length) return leaves.length === 1 && numbers(sourceText(leaves[0]!)).filter(n => n === needle).length === 1 ? registerSource(leaves[0]!) : null;

  return uniqueNumberText(needle, numbers);
}

const foldPhrase = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200d\u2060\ufeff\u00ad]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-');

const MAX_PHRASE_PAGE_CHARS = 1_000_000;

type FoldedSpan = { node: Text; start: number; end: number };

function spanAt(spans: FoldedSpan[], target: number): FoldedSpan {
  let lo = 0;
  let hi = spans.length - 1;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;

    if (spans[mid]!.end <= target) lo = mid + 1;
    else hi = mid;
  }

  return spans[lo]!;
}

function codePointBoundaries(data: string): number[] {
  const out = [0];

  for (let i = 0; i < data.length; ) {
    i += (data.charCodeAt(i) & 0xfc00) === 0xd800 && i + 1 < data.length && (data.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
    out.push(i);
  }

  return out;
}

function rawStartForFolded(data: string, target: number): number {
  const pts = codePointBoundaries(data);
  let lo = 0;
  let hi = pts.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if (foldPhrase(data.slice(0, pts[mid]!)).length <= target) lo = mid;
    else hi = mid - 1;
  }

  return pts[lo]!;
}

function rawEndForFolded(data: string, targetExclusive: number): number {
  const pts = codePointBoundaries(data);
  let lo = 0;
  let hi = pts.length - 1;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;

    if (foldPhrase(data.slice(0, pts[mid]!)).length < targetExclusive) lo = mid + 1;
    else hi = mid;
  }

  return pts[lo]!;
}

export function findPhraseSource(query: string, before: string, near: string): PageElementSource | null {
  const needle = foldPhrase(query);

  if (!needle) return null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const visible = new Map<Element, boolean>();
  const spans: FoldedSpan[] = [];
  const chunks: string[] = [];
  let total = 0;
  let seen = 0;

  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null, seen += 1) {
    if (seen >= MAX_TEXT_NODES) break;
    const parent = node.parentElement;

    if (!parent) continue;
    let shown = visible.get(parent);

    if (shown === undefined) {
      shown = !parent.closest('[data-bys-translation],[data-bys-pending],script,style,noscript,input,textarea,[contenteditable]') && parent.checkVisibility({ checkVisibilityCSS: true });
      visible.set(parent, shown);
    }

    if (!shown) continue;
    const folded = foldPhrase(node.data);

    if (!folded) continue;
    spans.push({ node, start: total, end: total + folded.length });
    chunks.push(folded);
    total += folded.length;

    if (total > MAX_PHRASE_PAGE_CHARS) break;
  }

  if (!spans.length) return null;
  const page = chunks.join('');
  const context = foldPhrase(near);
  const lead = foldPhrase(before);
  let best = -1;
  let shared = -1;

  for (let start = page.indexOf(needle); start >= 0; start = page.indexOf(needle, start + 1)) {
    let same = 0;

    while (same < context.length && page[start + same] === context[same]) same += 1;
    let back = 0;

    while (back < lead.length && start > back && page[start - 1 - back] === lead[lead.length - 1 - back]) back += 1;
    same += back;

    if (same > shared) { best = start; shared = same; }
  }

  if (best < 0) return null;
  const from = spanAt(spans, best);
  const to = spanAt(spans, best + needle.length - 1);
  const range = document.createRange();
  range.setStart(from.node, rawStartForFolded(from.node.data, best - from.start));
  range.setEnd(to.node, rawEndForFolded(to.node.data, best + needle.length - to.start));

  return registerSelection(range);
}

const MAX_TEXT_NODES = 20_000;

function uniqueNumberText(needle: string, numbers: (text: string) => string[]): PageElementSource | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let found: HTMLElement | null = null;
  let seen = 0;

  for (let node = walker.nextNode(); node; node = walker.nextNode(), seen += 1) {
    if (seen >= MAX_TEXT_NODES) return null;
    const parent = node.parentElement;

    if (!parent || parent.closest('[data-bys-translation],[data-bys-pending],script,style,noscript,input,textarea,[contenteditable]')) continue;
    const hits = numbers(node.textContent ?? '').filter(n => n === needle).length;

    if (!hits || !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;

    if (found || hits > 1) return null;
    found = parent;
  }

  return found ? registerSource(found) : null;
}
