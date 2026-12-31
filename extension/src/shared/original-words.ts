import type { OriginalWords } from './control-names.js';

export interface TranslatedText { node: Text; original: string; translation?: string }

export interface TranslationRecord extends OriginalWords {
  segmentOf: WeakMap<Text, TranslatedText>;
  notePageText: () => void;
  noteTranslations: (groups: ReadonlyArray<readonly TranslatedText[]>) => void;
  shownText: (root: Element, skip: string) => string;
}

// WHY: runs in the page before the translation script and stays for the life of the document. Reading the page's own words must neither write to the page nor move the user's selection, so the originals cannot simply be put back for a moment.
export function originalWordsInPage(): void {
  const world = globalThis as typeof globalThis & { __bysTranslationState?: { blocks: Map<HTMLElement, { output?: HTMLElement; segments: TranslatedText[] }> } };
  if (world.__bysTranslation) return;
  type Piece = { text: string };
  type Told = { original: string; translation: string };

  const OUTPUT = '[data-bys-translation]';
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
  const squash = (text: string) => [...text].filter(c => !/\s/.test(c)).map(c => c.toLowerCase()).join('');
  const segmentOf = new WeakMap<Text, TranslatedText>();
  const pageText = new WeakMap<Text, string>();
  const originals = new Map<string, Map<string, Told[]>>();

  const unchanged = (parts: readonly Told[]) => parts.every(p => p.original === p.translation);

  const originalText = (node: Text) => { const s = segmentOf.get(node); return s?.translation !== undefined && node.data === s.translation ? s.original : node.data; };

  const cased = (text: string, transform: string) => transform === 'uppercase' ? text.toUpperCase() : transform === 'lowercase' ? text.toLowerCase()
    : transform.includes('capitalize') ? text.replace(/(^|[^\p{L}\p{N}\p{M}'’])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase()) : text;

  const PAGE = document.documentElement.namespaceURI;
  const unstyled = (text: string) => squash(text.normalize('NFKC'));

  // WHY: the browser says which text it draws, so icon titles, canvas fallback and folded details need no list here. A space swallowed at a line end is not drawn yet still parts two words.
  const drawnBy = () => {
    const shownIn = new Map<Element, string>();
    return (node: Text, parent: Element) => {
      if (!node.data.trim()) return parent.namespaceURI === PAGE;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (!range.getClientRects().length) return false;
      let box: Element | null = parent;
      while (box && box.namespaceURI !== PAGE) box = box.parentElement;
      if (!box) return true;
      const text = shownIn.get(box) ?? unstyled((box as HTMLElement).innerText);
      shownIn.set(box, text);
      return text.includes(unstyled(node.data));
    };
  };

  const APART: Piece = { text: '\f' }, OPEN: Piece = { text: '\x01' }, CLOSE: Piece = { text: '\x02' };
  // WHY: a box with nothing of ours in it is read by the browser itself.
  const holdsOurs = (readings: ReadonlyArray<(node: Text) => string>, skip: string) => (box: Element) => {
    if (box.namespaceURI !== PAGE || skip && box.querySelector(skip)) return true;
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) if (readings.some(words => words(node!) !== node!.data)) return true;
    return false;
  };
  const cellAfter = (cell: Element) => {
    let next = cell.nextSibling;
    while (next && (next.nodeType === 8 || next.nodeType === 3 && !(next as Text).data.trim() || next.nodeType === 1 && getComputedStyle(next as Element).display === 'none')) next = next.nextSibling;
    return next?.nodeType === 1 && getComputedStyle(next as Element).display === 'table-cell';
  };
  const piecesOf = (root: Element, words: (node: Text) => string, skip: string, ours: (box: Element) => boolean) => {
    const pieces: Piece[] = [];
    const drawn = drawnBy();
    const read = (parent: Element) => {
      const { visibility, textTransform = '' } = getComputedStyle(parent);
      const folded = parent.matches('details:not([open])');
      for (const child of folded ? [...parent.children].filter(c => c.tagName === 'SUMMARY').slice(0, 1) : parent.childNodes) {
        if (child.nodeType === 3) {
          if (visibility === 'visible' && drawn(child as Text, parent)) pieces.push({ text: cased(words(child as Text), textTransform) });
          continue;
        }
        if (child.nodeType !== 1 || skip && (child as Element).matches(skip)) continue;
        const style = getComputedStyle(child as Element), { display } = style, seen = style.visibility === 'visible';
        if (display === 'none') continue;
        // WHY: in a row every child's style says block, yet a <wbr> is drawn as text and parts nothing.
        const apart = seen && (child as Element).tagName !== 'WBR' && (/^(?:BR|SELECT)$/.test((child as Element).tagName) || !/^(?:inline|contents|ruby|math|table-.*(?:cell|group))/.test(display));
        const inset = /^inline-/.test(display) && !/^pre/.test(style.whiteSpace);
        if (apart) pieces.push(APART);
        if (inset) pieces.push(OPEN);
        if (/^inline|^contents|^ruby|^math|^table-/.test(display) && (child as Element).tagName !== 'SELECT' || ours(child as Element)) read(child as Element);
        else if ((seen || (child as Element).tagName !== 'SELECT') && (child as Element).checkVisibility({ contentVisibilityAuto: true })) pieces.push({ text: (child as HTMLElement).innerText });
        if (inset) pieces.push(CLOSE);
        if (apart || seen && display === 'table-cell' && cellAfter(child as Element)) pieces.push(APART);
      }
    };
    read(root);
    return pieces;
  };

  const joined = (pieces: readonly Piece[]) => plain(pieces.map(p => p.text).join('').replace(/\x01[\x01 \t\r\n]*/g, '').replace(/[ \t\r\n\x02]*\x02/g, ''));

  const shownText = (root: Element, skip: string) => joined(piecesOf(root, originalText, skip, holdsOurs([originalText], skip)));

  const textsIn = (root: Element) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let ours = false;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (node.parentElement?.closest(OUTPUT)) { ours = true; continue; }
      ours ||= originalText(node) !== node.data;
      nodes.push(node);
    }
    return { nodes, ours };
  };

  // WHY: what parted the original pieces cannot be known from a copy of their translation. These marks show where an original was put back and which letters of ours it stands for, so one copy can be read with the pieces touching, with a space between them, and as the copy itself parts them.
  const PUT = '\x04', OURS = '\x05', OWN_SPACE = '\x06';
  const bare = (text: string) => text.replaceAll(PUT, '').replaceAll(OWN_SPACE, ' ');
  const asCopied = (text: string) => bare(text.replace(/\s*\x05/g, ''));
  const touching = (texts: readonly string[]) => plain(bare(texts.map(text => text.replace(/\s*[\x04\x05]\s*/g, '')).join('')));
  const spaced = (texts: readonly string[]) => plain(asCopied(texts.join(' ').replaceAll(PUT, ' \x04')));

  // WHY: a page may put our translation back as text of its own, by cloning, by a "Loading" label or by splitting it. Text that was there before the first translation is the page's, whatever it says.
  const copiesIn = (nodes: readonly Text[]) => {
    const texts = nodes.map(originalText);
    if (!originals.size || nodes.every((node, at) => pageText.get(node) === texts[at])) return [];
    const letters: Array<{ letter: string; at: number; offset: number; free: boolean }> = [];
    texts.forEach((text, at) => {
      const free = pageText.get(nodes[at]!) !== text;
      let offset = 0;
      for (const c of text) { if (!/\s/.test(c)) for (const letter of c.toLowerCase()) letters.push({ letter, at, offset, free }); offset += c.length; }
    });
    const all = letters.map(l => l.letter).join(''), raw = texts.join('');
    const starts = new Map<number, number>();
    let length = 0;
    letters.forEach((l, i) => { starts.set(length, i); length += l.letter.length; });
    const found: Array<{ from: number; to: number; options: Array<{ parts: Told[]; repeats: boolean }> }> = [];
    for (const key of [...originals.keys()].filter(k => all.includes(k)).sort((a, b) => b.length - a.length)) {
      const size = [...key].length;
      for (let at = all.indexOf(key); at >= 0; at = all.indexOf(key, at + 1)) {
        const from = starts.get(at);
        if (from === undefined || !letters.slice(from, from + size).every(l => l.free) || found.some(f => f.from < from + size && f.to > from)) continue;
        const before = all.slice(0, at), atEnd = from + size === letters.length;
        const options = [...originals.get(key)!.values()].map(parts => ({ parts, here: raw.includes(parts.map(p => p.translation).join('')), repeats: parts.every(p => before.includes(squash(p.original))) }))
          // WHY: words left as they were are the page's own, unless they are said twice: then the second time is our line, copied along.
          .filter(({ parts, repeats }) => !unchanged(parts) || repeats && (before.endsWith(key) || size > 1 && atEnd)).sort((a, b) => Number(b.here) - Number(a.here));
        if (options.length) found.push({ from, to: from + size, options });
      }
    }
    if (!found.length) {
      const pieces = nodes.map(node => ({ node, s: segmentOf.get(node) })).filter(({ node, s }) => s?.translation !== undefined && node.data.trim() && node.data !== s.original && node.data !== s.translation && s.translation.includes(node.data));
      return pieces.length ? [new Map(pieces.map(({ node, s }) => [node, s!.original]))] : [];
    }
    // WHY: two pieces with the same translation need not have the same original, so each takes its own turn; past a few dozen ways they take turns together.
    const ways = found.reduce((n, f) => n * f.options.length, 1), each = ways <= 32;
    // WHY: beside the text it translates, a line of ours only repeats it, so one reading leaves it out.
    return (found.some(f => f.options.some(o => o.repeats)) ? [true, false] : [false]).flatMap(leaveOut => Array.from({ length: each ? ways : Math.max(...found.map(f => f.options.length)) }, (_, choice) => {
      const kept = texts.map(text => [...text].flatMap(c => [c, ...Array<string>(c.length - 1).fill('')]));
      const put = (text: string) => PUT + text.replace(/\s/g, OWN_SPACE) + PUT;
      let turn = choice;
      for (const { from, to, options } of found) {
        const { parts, repeats } = options[turn % options.length]!;
        if (each) turn = Math.floor(turn / options.length);
        for (const { at, offset } of letters.slice(from, to)) kept[at]![offset] = OURS;
        if (leaveOut && repeats) continue;
        // WHY: each original goes where its own translation begins, so whatever parts the lines in the copy still parts them; one whose translation is empty goes with the next, or the last.
        let start = from, last = letters[from]!, waiting = '';
        for (const { original, translation } of parts) {
          const size = [...squash(translation)].length;
          if (!size) { if (original.trim() || !translation) waiting += put(original); continue; }
          last = letters[start]!;
          kept[last.at]![last.offset] = waiting + put(original);
          waiting = '';
          start += size;
        }
        kept[last.at]![last.offset] += waiting;
      }
      return new Map(nodes.map((node, at) => [node, kept[at]!.join('')]));
    }));
  };

  const wordsOf: OriginalWords['wordsOf'] = el => {
    const { nodes, ours: written } = textsIn(el);
    const copies = copiesIn(nodes);
    if (!written && !copies.length) return null;
    const marked = copies.map(copy => (node: Text) => copy.get(node) ?? originalText(node));
    const readings = [...marked.map(words => (node: Text) => asCopied(words(node))), originalText];
    const whole = (words: (node: Text) => string) => nodes.map(words).join('');
    const live = (el as HTMLElement).innerText;
    const undrawn = live === undefined || live === el.textContent && !el.checkVisibility() && getComputedStyle(el).display !== 'contents';
    const ours = holdsOurs(readings, OUTPUT);
    const shown = (words: (node: Text) => string) => undrawn ? plain(whole(words)) : joined(piecesOf(el, words, OUTPUT, ours));
    const guesses = marked.flatMap(words => {
      const texts = undrawn ? nodes.map(words) : piecesOf(el, words, OUTPUT, ours).filter(p => p !== APART && p !== OPEN && p !== CLOSE).map(p => p.text);
      return [touching(texts), spaced(texts)];
    });
    // WHY: read the same way and box by box, the page as it now stands has to give what the browser gives. Where it does not, a guarded word standing anywhere in the control still counts, so nothing passes on a wrong reading.
    const parts = () => {
      if (undrawn || joined(piecesOf(el, node => node.data, '', ours)).normalize('NFKC') === plain(live).normalize('NFKC')) return [];
      const texts = nodes.map(readings[0]!);
      return texts.flatMap((text, at) => [plain(text), plain(texts.slice(at).join(''))]);
    };
    const innerText = shown(readings[0]!);
    return { innerText, textContent: whole(readings[0]!), others: [...new Set([...readings.slice(1).map(shown), ...guesses, ...parts()])].filter(text => text && text !== innerText) };
  };

  // WHY: a click can land on the line we added; it belongs to the control that line stands in, or to the link it copies.
  const sourceOf = (el: Element): Element => {
    const output = el.closest(OUTPUT);
    if (!output) return el;
    const block = [...world.__bysTranslationState?.blocks.values() ?? []].find(b => b.output === output);
    const at = [...output.childNodes].findIndex(node => node.contains(el));
    const source = at < 0 ? output.parentElement : block?.segments[at]?.node.parentElement;
    if (!source) throw new Error('读不到这处译文的原文');
    return source;
  };

  const record: TranslationRecord = {
    used: false, wordsOf, sourceOf, segmentOf, shownText,
    notePageText: () => {
      if (originals.size) return;
      const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) pageText.set(node, node.data);
    },
    noteTranslations: groups => {
      record.used ||= groups.length > 0;
      const note = (parts: Told[]) => {
        const key = squash(parts.map(p => p.translation).join(''));
        if (key) originals.set(key, (originals.get(key) ?? new Map<string, Told[]>()).set(parts.map(p => p.original).join('\f'), parts));
      };
      for (const segments of groups) {
        const parts = segments.map(s => ({ original: s.original, translation: s.translation ?? '' }));
        for (const part of parts) if (!unchanged([part])) note([part]);
        note(parts);
      }
    },
  };
  world.__bysTranslation = record;
}
