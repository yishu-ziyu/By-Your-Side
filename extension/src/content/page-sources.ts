import { readingSurface } from "../shared/reading-scope.js";
import type { PageElementSource } from '../../../shared/protocol.js';
import {
  extractStrictNumberSpans,
  hasContextOverlap,
  isStrongNumber,
  isWordBoundarySplit,
  normalizeComparableNumber,
  scorePhraseCandidate,
  selectDisambiguatedPhrase,
  type PhraseCandidate,
} from '../../../shared/citation-match.js';
import { randomId } from '../shared/random-id.js';

const surfaceIds = new WeakMap<Element, string>();

export function documentIdentity({ root } = readingSurface()) {
  const node = root ?? document.documentElement;
  let token = surfaceIds.get(node);
  if (!token) { token = randomId(); surfaceIds.set(node, token); }
  return { document: token, url: location.href };
}

const targets = new Map<string, HTMLElement>();

const ids = new WeakMap<HTMLElement, string>();

const normalizeSourceText = (text: string) => text.replace(/\s+/g, ' ').trim();

const EXCLUDED_SOURCE = '[data-bys-translation],[data-bys-pending],script,style,input,textarea,[contenteditable]';
const EXCLUDED_PHRASE = '[data-bys-translation],[data-bys-pending],script,style,noscript,input,textarea,[contenteditable]';
const EXCLUDED_PHRASE_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'INPUT', 'TEXTAREA']);
const NUMBER_CANDIDATE_SELECTOR = 'td,th,tr,p,li,pre,blockquote,h1,h2,h3,dd,figcaption';
type ReadingSurface = ReturnType<typeof readingSurface>;

const HAS_DIGIT = /\d/;
const NEEDS_FULL_FOLD = /[^\x00-\x7f\u4e00-\u9fff\u3001\u3002]/;
const HAS_WHITESPACE = /\s/;
const HAS_UPPER_ASCII = /[A-Z]/;
const CACHE_IDLE_MS = 1500;

interface NumberIndex {
  tooLarge: boolean;
  candidateSet: Set<HTMLElement>;
  byIntKey: Map<number, Text[]>;
  fallbackOverflowed: boolean;
}

interface PhraseIndex {
  visible: Map<Element, boolean>;
  page: string;
  spans: FoldedSpan[];
}

interface PageLookupCache {
  surface: ReadingSurface;
  url: string;
  sourceTexts: WeakMap<HTMLElement, string>;
  tableHeaders: WeakMap<Element, string>;
  numbers: NumberIndex | null;
  phrase: PhraseIndex | null;
}

let lookupCache: PageLookupCache | null = null;
let domObserver: MutationObserver | null = null;
let cacheIdleTimer: ReturnType<typeof setTimeout> | undefined;

function createLookupCache(surface: ReadingSurface): PageLookupCache {
  return {
    surface,
    url: location.href,
    sourceTexts: new WeakMap(),
    tableHeaders: new WeakMap(),
    numbers: null,
    phrase: null,
  };
}

function invalidateLookupCache(): void {
  lookupCache = null;
}

function teardownLookupCache(): void {
  if (cacheIdleTimer !== undefined) {
    clearTimeout(cacheIdleTimer);
    cacheIdleTimer = undefined;
  }

  domObserver?.disconnect();
  domObserver = null;
  lookupCache = null;
}

function acquireLookupCache(): PageLookupCache {
  const surface = readingSurface();
  if (typeof MutationObserver !== 'function' || !document.documentElement) {
    return createLookupCache(surface);
  }

  if (!domObserver) {
    domObserver = new MutationObserver(invalidateLookupCache);
    domObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
  } else if (domObserver.takeRecords().length > 0) {
    // WHY: takeRecords drains same-tick synchronous DOM mutations that have not fired the async MutationObserver callback yet.
    invalidateLookupCache();
  }

  if (lookupCache && (lookupCache.url !== location.href || lookupCache.surface.root !== surface.root)) invalidateLookupCache();
  if (cacheIdleTimer !== undefined) clearTimeout(cacheIdleTimer);
  cacheIdleTimer = setTimeout(teardownLookupCache, CACHE_IDLE_MS);
  lookupCache ??= createLookupCache(surface);

  return lookupCache;
}

function sourceText(element: HTMLElement, lookup?: PageLookupCache): string {
  const cache = lookup?.sourceTexts;
  const cached = cache?.get(element);

  if (cached !== undefined) return cached;
  const surface = lookup?.surface ?? readingSurface();
  const visible = (parent: Element) => !parent.closest(EXCLUDED_SOURCE) && surface.contains(parent);

  let result = '';

  if (element.childNodes.length === 1 && element.firstChild?.nodeType === 3) {
    if (visible(element)) {
      const raw = element.firstChild.nodeValue ?? '';
      result = raw.length > 8000 ? '' : normalizeSourceText(raw);
    }
  } else {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const parentVisible = new Map<Element, boolean>();
    const pieces: string[] = [];
    let node: Node | null;
    let size = 0;

    while ((node = walker.nextNode())) {
      const parent = node.parentElement;

      if (!parent) continue;
      let ok = parentVisible.get(parent);

      if (ok === undefined) {
        ok = visible(parent);
        parentVisible.set(parent, ok);
      }

      if (ok) {
        const text = node.textContent ?? '';
        pieces.push(text);
        size += text.length;
      }

      if (size > 8000) {
        cache?.set(element, '');

        return '';
      }
    }

    result = normalizeSourceText(pieces.join(' '));
  }

  cache?.set(element, result);

  return result;
}

function elementText(element: HTMLElement, cache?: PageLookupCache): string {
  const text = sourceText(element, cache);

  return text.length <= 8000 ? text : '';
}

function registerSourceWithText(element: HTMLElement, text: string): PageElementSource | null {
  if (!text) return null;
  let id = ids.get(element);

  if (!id) { id = randomId(); ids.set(element, id); }

  targets.set(id, element);

  if (targets.size > 1000) {
    for (const [key, target] of targets) if (!target.isConnected) targets.delete(key);

    if (targets.size > 1000) targets.delete(targets.keys().next().value!);
  }

  return { ...documentIdentity(), id, title: (element.getAttribute('aria-label') ?? element.querySelector('caption,h1,h2,h3')?.textContent ?? document.title).trim().slice(0, 160), text, kind: 'section' };
}

export function registerSource(element: HTMLElement): PageElementSource | null {
  return registerSourceWithText(element, elementText(element));
}

export function resolveSource(source: PageElementSource): HTMLElement | null {
  const surface = readingSurface();
  if (source.document !== documentIdentity(surface).document || source.url !== location.href) return null;

  if (source.kind === 'selection') {
    const range = selections.get(source.id);
    const start = range?.startContainer;
    const element = start instanceof HTMLElement ? start : start?.parentElement;

    return range && element?.isConnected && surface.contains(element) && normalizeSourceText(range.toString()) === source.text ? element : null;
  }

  const element = targets.get(source.id);

  return element?.isConnected && surface.contains(element) && elementText(element) === source.text ? element : null;
}

export const sourceBox = (source: PageElementSource, element: HTMLElement): Range | HTMLElement => (source.kind === 'selection' ? selections.get(source.id) : undefined) ?? element;

const selections = new Map<string, Range>();

export function registerSelection(range: Range): PageElementSource | null {
  const text = normalizeSourceText(range.toString());
  const start = range.startContainer instanceof HTMLElement ? range.startContainer : range.startContainer.parentElement;

  if (!text || text.length > 8000 || !start || start.closest('[data-bys-translation],[data-bys-pending],input,textarea,[contenteditable]')) return null;
  const id = randomId();
  selections.set(id, range.cloneRange());

  if (selections.size > 32) selections.delete(selections.keys().next().value!);
  const heading = start.closest('section,article')?.querySelector('h1,h2,h3')?.textContent;

  return { ...documentIdentity(), id, title: (heading ?? document.title).trim().slice(0, 160), text, kind: 'selection' };
}

const NOISE_CONTAINER = 'time,nav,aside,header,footer';

function contextTextOf(element: HTMLElement, cache: PageLookupCache): string {
  const row = element.closest<HTMLElement>('tr');

  if (row) {
    const table = row.closest('table');
    let headers = '';

    if (table) {
      const cached = cache.tableHeaders.get(table);

      if (cached !== undefined) {
        headers = cached;
      } else {
        headers = Array.from(table.querySelectorAll<HTMLElement>('caption,thead th')).map(h => sourceText(h, cache)).join(' ');
        cache.tableHeaders.set(table, headers);
      }
    }

    return `${headers} ${sourceText(row, cache)}`.trim();
  }

  const block = element.closest<HTMLElement>('li,p,blockquote,dd,figcaption,article,section');
  const text = block ? sourceText(block, cache) : sourceText(element, cache);

  return text || sourceText(element, cache);
}

function elementStrictNumbers(element: HTMLElement, cache: PageLookupCache): string[] {
  return extractStrictNumberSpans(sourceText(element, cache)).map(span => span.comparable);
}

function matchesContextRequirement(element: HTMLElement, context: readonly string[], strictContext: boolean, cache: PageLookupCache): boolean {
  if (!context.length) return !strictContext;
  const matched = hasContextOverlap(context, contextTextOf(element, cache));

  if (matched) return true;
  if (strictContext) return false;

  return !element.closest('article,[role="article"]');
}

function intPrefixKeyOf(text: string): number | null {
  const len = text.length;
  let i = 0;

  while (i < len) {
    const c = text.charCodeAt(i);

    if (c >= 48 && c <= 57) {
      let val = c - 48;
      let digits = 1;
      i += 1;

      while (i < len) {
        const ch = text.charCodeAt(i);

        if (ch >= 48 && ch <= 57) {
          if (digits < 12) { val = val * 10 + (ch - 48); digits += 1; }
          i += 1;
        } else if (ch === 44) {
          i += 1;
        } else {
          break;
        }
      }

      return val;
    }

    i += 1;
  }

  return null;
}

function indexTextNodeIntKeys(node: Text, byIntKey: Map<number, Text[]>): void {
  const data = node.data;
  const len = data.length;
  let i = 0;

  while (i < len) {
    const c = data.charCodeAt(i);

    if (c < 48 || c > 57) { i += 1; continue; }
    let val = c - 48;
    let digits = 1;
    i += 1;

    while (i < len) {
      const ch = data.charCodeAt(i);

      if (ch >= 48 && ch <= 57) {
        if (digits < 12) { val = val * 10 + (ch - 48); digits += 1; }
        i += 1;
      } else if (ch === 44) {
        i += 1;
      } else {
        break;
      }
    }

    if (i < len && data.charCodeAt(i) === 46) {
      let j = i + 1;

      while (j < len && data.charCodeAt(j) >= 48 && data.charCodeAt(j) <= 57) j += 1;
      if (j > i + 1) i = j;
    }

    let list = byIntKey.get(val);

    if (!list) {
      byIntKey.set(val, [node]);
    } else if (list[list.length - 1] !== node) {
      list.push(node);
    }
  }
}

function buildNumberIndex(root: HTMLElement): NumberIndex {
  const elements = root?.querySelectorAll<HTMLElement>(NUMBER_CANDIDATE_SELECTOR) ?? [];

  if (elements.length > 5000) {
    return { tooLarge: true, candidateSet: new Set(), byIntKey: new Map(), fallbackOverflowed: false };
  }

  const candidateSet = new Set<HTMLElement>(elements);
  const byIntKey = new Map<number, Text[]>();
  let fallbackOverflowed = false;

  if (root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;

    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null, seen += 1) {
      if (seen >= MAX_TEXT_NODES) fallbackOverflowed = true;
      // WHY: strict number spans never cross text-node boundaries and always begin with a digit run (ignoring commas), so indexing integer prefixes via charCode scanning avoids regex and object allocations on unqueried numbers.
      if (HAS_DIGIT.test(node.data)) indexTextNodeIntKeys(node, byIntKey);
    }
  }

  return { tooLarge: false, candidateSet, byIntKey, fallbackOverflowed };
}

export function findUniqueSource(query: string, context: readonly string[] = [], strictContext = false): PageElementSource | null {
  const needle = normalizeComparableNumber(query);

  if (!needle || needle.length > 200) return null;
  const requireContext = strictContext || !isStrongNumber(query);

  if (requireContext && !context.length) return null;
  const key = intPrefixKeyOf(needle);

  if (key === null) return null;
  const cache = acquireLookupCache();
  cache.numbers ??= buildNumberIndex(cache.surface.root);
  // WHY: only the structural number index survives between queries. CSS can change text visibility without a DOM mutation.
  cache.sourceTexts = new WeakMap();
  cache.tableHeaders = new WeakMap();

  if (cache.numbers.tooLarge) return null;
  const textNodes = cache.numbers.byIntKey.get(key);

  if (textNodes?.length) {
    const candidateElements = new Set<HTMLElement>();

    for (const node of textNodes) {
      for (let cur = node.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
        if (cache.numbers.candidateSet.has(cur)) candidateElements.add(cur);
      }
    }

    if (candidateElements.size) {
      const matchedCounts = new Map<HTMLElement, number>();
      const matches: HTMLElement[] = [];

      for (const element of candidateElements) {
        if (element.closest(NOISE_CONTAINER) || !cache.surface.contains(element)) continue;
        const nums = elementStrictNumbers(element, cache);
        let count = 0;

        for (const n of nums) if (n === needle) count += 1;
        if (count > 0) {
          matches.push(element);
          matchedCounts.set(element, count);
        }
      }

      const leaves = matches.filter(element => !matches.some(other => other !== element && element.contains(other)));

      if (leaves.length) {
        const eligible = leaves.filter(leaf =>
          matchedCounts.get(leaf) === 1
          && matchesContextRequirement(leaf, context, requireContext, cache),
        );

        if (eligible.length !== 1) return null;
        const winner = eligible[0]!;
        for (const node of textNodes) {
          const parent = node.parentElement;
          if (!parent || winner.contains(parent) || parent.closest(`${EXCLUDED_PHRASE},${NOISE_CONTAINER}`) || !cache.surface.contains(parent)) continue;
          if (extractStrictNumberSpans(node.data).some(span => span.comparable === needle)
            && matchesContextRequirement(parent, context, requireContext, cache)) return null;
        }

        return registerSourceWithText(winner, elementText(winner, cache));
      }
    }
  }

  return context.length ? groundedFallbackNumber(needle, key, context, cache) : null;
}

function foldPhrase(text: string): string {
  // WHY: ASCII, CJK unified ideographs, and 、/。 are already NFKC-normalized with no curly quotes or zero-width chars, so skipping normalize('NFKC') and regex chains avoids per-node ICU work on common pages.
  if (!NEEDS_FULL_FOLD.test(text)) {
    const lowered = HAS_UPPER_ASCII.test(text) ? text.toLowerCase() : text;

    return HAS_WHITESPACE.test(lowered) ? lowered.replace(/\s+/g, '') : lowered;
  }

  return text.normalize('NFKC').toLowerCase().replace(/[\s\u200b-\u200d\u2060\ufeff\u00ad]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, '-');
}

const MAX_PHRASE_PAGE_CHARS = 1_000_000;
// WHY: only code points whose NFKD starts with a combining mark, Hangul V/T/compat Jamo, halfwidth dakuten, or Thai/Lao sara am can canonically compose with a preceding starter and alter prefix foldPhrase length.
const MAY_COMBINE_PREV_RE = /[\p{M}\u0e33\u0eb3\u1160-\u11ff\u3131-\u318e\ud7b0-\ud7ff\uff9e-\uffdc]/u;
const BMP_FOLD_MEMO = new Int8Array(65_536).fill(-1);

type FoldedSpan = { node: Text; start: number; end: number };

interface FoldCursor {
  raw: number;
  folded: number;
  clusterStart: number;
  clusterBase: number;
}

function bmpFoldEntry(c: number): number {
  let memo = BMP_FOLD_MEMO[c]!;
  if (memo !== -1) return memo;
  const ch = String.fromCharCode(c);
  memo = c >= 0x0300 && MAY_COMBINE_PREV_RE.test(ch) ? -2 : foldPhrase(ch).length;
  BMP_FOLD_MEMO[c] = memo;
  return memo;
}

function advanceFoldCursor(data: string, cursor: FoldCursor): void {
  const i = cursor.raw;
  const c = data.charCodeAt(i);

  if (c < 0x80 || (c >= 0x4e00 && c <= 0x9fff) || c === 0x3001 || c === 0x3002) {
    cursor.clusterStart = i;
    cursor.clusterBase = cursor.folded;
    if (!(c <= 0x20 && (c === 0x20 || (c >= 0x09 && c <= 0x0d)))) cursor.folded += 1;
    cursor.raw = i + 1;
    return;
  }

  const isPair = (c & 0xfc00) === 0xd800 && i + 1 < data.length && (data.charCodeAt(i + 1) & 0xfc00) === 0xdc00;
  if (!isPair) {
    const memo = bmpFoldEntry(c);
    if (memo >= 0) {
      cursor.clusterStart = i;
      cursor.clusterBase = cursor.folded;
      cursor.folded += memo;
    } else {
      cursor.folded = cursor.clusterBase + foldPhrase(data.slice(cursor.clusterStart, i + 1)).length;
    }
    cursor.raw = i + 1;
    return;
  }

  const next = i + 2;
  const cp = data.slice(i, next);
  if (MAY_COMBINE_PREV_RE.test(cp)) {
    cursor.folded = cursor.clusterBase + foldPhrase(data.slice(cursor.clusterStart, next)).length;
  } else {
    cursor.clusterStart = i;
    cursor.clusterBase = cursor.folded;
    cursor.folded += foldPhrase(cp).length;
  }
  cursor.raw = next;
}

function seekRawStart(data: string, target: number, cursor: FoldCursor): number {
  let best = cursor.raw;
  while (cursor.raw < data.length) {
    const prevRaw = cursor.raw;
    const prevFolded = cursor.folded;
    const prevClusterStart = cursor.clusterStart;
    const prevClusterBase = cursor.clusterBase;
    advanceFoldCursor(data, cursor);
    if (cursor.folded <= target) {
      best = cursor.raw;
    } else {
      cursor.raw = prevRaw;
      cursor.folded = prevFolded;
      cursor.clusterStart = prevClusterStart;
      cursor.clusterBase = prevClusterBase;
      break;
    }
  }
  return best;
}

function seekRawEnd(data: string, targetExclusive: number, cursor: FoldCursor): number {
  if (cursor.folded >= targetExclusive) return cursor.raw;
  while (cursor.raw < data.length) {
    advanceFoldCursor(data, cursor);
    if (cursor.folded >= targetExclusive) return cursor.raw;
  }
  return data.length;
}

function rawStartForFolded(data: string, target: number): number {
  if (target < 0) return 0;
  return seekRawStart(data, target, { raw: 0, folded: 0, clusterStart: 0, clusterBase: 0 });
}

function rawEndForFolded(data: string, targetExclusive: number): number {
  if (targetExclusive <= 0) return 0;
  return seekRawEnd(data, targetExclusive, { raw: 0, folded: 0, clusterStart: 0, clusterBase: 0 });
}

function neighborRawChar(spans: readonly FoldedSpan[], spanIndex: number, offset: number, dir: -1 | 1): string {
  const current = spans[spanIndex]!;
  if (dir === -1) {
    if (offset > 0) return current.node.data[offset - 1] ?? '';
    const prev = spans[spanIndex - 1];
    return prev ? (prev.node.data[prev.node.data.length - 1] ?? '') : '';
  }
  if (offset < current.node.data.length) return current.node.data[offset] ?? '';
  const next = spans[spanIndex + 1];
  return next ? (next.node.data[0] ?? '') : '';
}

function spanIndexAt(spans: readonly FoldedSpan[], target: number): number {
  let lo = 0;
  let hi = spans.length - 1;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;

    if (spans[mid]!.end <= target) lo = mid + 1;
    else hi = mid;
  }

  return lo;
}

function matchesExcludedPhraseEl(el: Element, surface: ReadingSurface): boolean {
  return EXCLUDED_PHRASE_TAGS.has(el.tagName.toUpperCase())
    || el.matches(surface.inactive)
    || el.hasAttribute('data-bys-translation')
    || el.hasAttribute('data-bys-pending')
    || el.hasAttribute('contenteditable');
}

function buildPhraseIndex(surface: ReadingSurface): PhraseIndex {
  const { root } = surface;
  const spans: FoldedSpan[] = [];

  const visible = new Map<Element, boolean>();
  if (!root) return { page: '', spans, visible };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const excluded = new Map<Element, boolean>();
  const isExcluded = (el: Element | null): boolean => {
    if (!el) return false;
    const cached = excluded.get(el);

    if (cached !== undefined) return cached;
    const res = matchesExcludedPhraseEl(el, surface) || isExcluded(el.parentElement);
    excluded.set(el, res);

    return res;
  };
  const chunks: string[] = [];
  let total = 0;
  let seen = 0;

  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null, seen += 1) {
    if (seen >= MAX_TEXT_NODES) break;
    const parent = node.parentElement;

    if (!parent) continue;
    // WHY: folding before checkVisibility skips layout/style checks on whitespace-only indentation text nodes without changing seen counts or output spans.
    const folded = foldPhrase(node.data);

    if (!folded) continue;
    let shown = visible.get(parent);

    if (shown === undefined) {
      if (isExcluded(parent)) continue;
      shown = surface.visible(parent);
      visible.set(parent, shown);
    }

    if (!shown) continue;
    spans.push({ node, start: total, end: total + folded.length });
    chunks.push(folded);
    total += folded.length;

    if (total > MAX_PHRASE_PAGE_CHARS) break;
  }

  return { page: chunks.join(''), spans, visible };
}

function visibilityChanged(index: PhraseIndex, surface: ReadingSurface): boolean {
  // WHY: :hover and media queries can reveal a second match, so recheck hidden parents too.
  for (const [element, shown] of index.visible) {
    if (surface.visible(element) !== shown) return true;
  }
  return false;
}

export function findPhraseSource(query: string, before: string, near: string): PageElementSource | null {
  const needle = foldPhrase(query);

  if (!needle) return null;
  const cache = acquireLookupCache();
  if (!cache.phrase || visibilityChanged(cache.phrase, cache.surface)) cache.phrase = buildPhraseIndex(cache.surface);
  const { page, spans } = cache.phrase;

  if (!spans.length) return null;
  const context = foldPhrase(near);
  const lead = foldPhrase(before);
  const candidates: PhraseCandidate[] = [];
  const rawOffsets = new Map<number, { fromIdx: number; toIdx: number; rawStart: number; rawEnd: number }>();

  for (let start = page.indexOf(needle); start >= 0; start = page.indexOf(needle, start + 1)) {
    const fromIdx = spanIndexAt(spans, start);
    const toIdx = spanIndexAt(spans, start + needle.length - 1);
    const from = spans[fromIdx]!;
    const to = spans[toIdx]!;
    let rawStart: number;
    let rawEnd: number;
    if (fromIdx === toIdx) {
      const cursor: FoldCursor = { raw: 0, folded: 0, clusterStart: 0, clusterBase: 0 };
      rawStart = seekRawStart(from.node.data, start - from.start, cursor);
      rawEnd = seekRawEnd(from.node.data, start + needle.length - from.start, cursor);
    } else {
      rawStart = rawStartForFolded(from.node.data, start - from.start);
      rawEnd = rawEndForFolded(to.node.data, start + needle.length - to.start);
    }
    const charBefore = neighborRawChar(spans, fromIdx, rawStart, -1);
    const charAfter = neighborRawChar(spans, toIdx, rawEnd, 1);

    if (isWordBoundarySplit(needle, charBefore, charAfter)) continue;
    const extraContextScore = scorePhraseCandidate(page, start, needle, lead, context);
    candidates.push({ start, extraContextScore });
    rawOffsets.set(start, { fromIdx, toIdx, rawStart, rawEnd });
  }

  const hasProvidedContext = lead.length > 0 || context.length > needle.length;
  const best = selectDisambiguatedPhrase(candidates, needle.length, hasProvidedContext);

  if (best === null) return null;
  const resolved = rawOffsets.get(best);
  const from = resolved ? spans[resolved.fromIdx]! : spans[spanIndexAt(spans, best)]!;
  const to = resolved ? spans[resolved.toIdx]! : spans[spanIndexAt(spans, best + needle.length - 1)]!;
  const range = document.createRange();
  range.setStart(from.node, resolved ? resolved.rawStart : rawStartForFolded(from.node.data, best - from.start));
  range.setEnd(to.node, resolved ? resolved.rawEnd : rawEndForFolded(to.node.data, best + needle.length - to.start));

  return foldPhrase(range.toString()) === needle ? registerSelection(range) : null;
}

const MAX_TEXT_NODES = 20_000;

function groundedFallbackNumber(needle: string, key: number, context: readonly string[], cache: PageLookupCache): PageElementSource | null {
  const index = cache.numbers;

  if (!index || index.fallbackOverflowed) return null;
  const nodes = index.byIntKey.get(key);

  if (!nodes?.length) return null;
  let found: HTMLElement | null = null;

  for (const node of nodes) {
    const parent = node.parentElement;

    if (!parent || parent.closest(`${EXCLUDED_PHRASE},${NOISE_CONTAINER}`)) continue;
    const hits = extractStrictNumberSpans(node.data).filter(span => span.comparable === needle).length;

    if (!hits || !cache.surface.contains(parent)) continue;
    const scope = parent.closest<HTMLElement>('article,[role="article"],li,tr,p,section,div') ?? parent;
    const scopeText = sourceText(scope, cache);

    if (!scopeText || scopeText.length > 1200 || !hasContextOverlap(context, scopeText)) continue;

    if (found || hits > 1) return null;
    found = parent;
  }

  return found ? registerSourceWithText(found, elementText(found, cache)) : null;
}
