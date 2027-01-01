import { createGooFilter } from '../shared/goo-filter.js';
import { createElement as icon, MessageCircle, Minus, X } from 'lucide';
import { isReadingTranslation } from '../../../shared/reading.js';
import { answerNode } from './page-pick.js';
import {
  PAGE_NOTES_STORAGE_KEY,
  normalizePageNoteUrl,
  parsePageNotesStore,
  pickBestQuoteMatch,
  type PageNotesStore,
  type PersistedPageNote,
} from '../shared/page-notes-store.js';
import type { ReadingRecord } from '../shared/reading-state.js';
import { PAPER_TOKENS } from './ask-styles.js';
import { patchChildren, unwrapAll } from '../shared/patch-nodes.js';
import { READABLE_TABLE_STYLES } from '../shared/readable-tables.js';
import { syncColorTone } from '../shared/color-tone.js';
import { MOTION_CSS_VARS } from '../shared/motion-tokens.js';

export const NOTE_ATTR = 'data-sideagent-note';

export const NOTE_HIGHLIGHT = 'sideagent-note';

const NOTE_WIDTH = 240;

const NOTE_GAP = 36;

const STACK_GAP = 10;

const LABEL_LIMIT = 14;

const INSIDE = new Set(['LI', 'DD', 'DT', 'TD', 'FIGCAPTION']);

const FLOW = new Set(['block', 'flow-root', 'list-item', 'table-cell']);

const NOTE_STYLES = `${PAPER_TOKENS}
:host { ${MOTION_CSS_VARS} }
* { box-sizing: border-box; }
.note { position: relative; font: var(--t-ui)/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif; color: var(--ink-fg); overflow-wrap: anywhere; animation: note-in .24s var(--ease-out) both; transition: opacity var(--d-state) var(--e-exit), box-shadow .16s var(--ease-out); }
:host([data-bys-guide-yield="1"]) .note { opacity: .34; }
.note.margin { position: absolute; left: 0; top: 0; width: ${NOTE_WIDTH}px; padding: 10px 12px; border-radius: 12px; background: var(--ink-glass); backdrop-filter: blur(18px) saturate(1.3); -webkit-backdrop-filter: blur(18px) saturate(1.3); box-shadow: 0 0 0 1px var(--ring), 0 8px 22px -10px rgba(15, 23, 42, .14); letter-spacing: normal; text-align: start; }
.note.margin:hover { box-shadow: 0 0 0 1px var(--pen-soft), 0 12px 26px -10px rgba(15, 23, 42, .18); }
.note.below { padding: 9px 12px; border-radius: 10px; background: var(--crease-bg); box-shadow: var(--crease-shadow); border-left: 2px solid color-mix(in srgb, var(--pen) 55%, transparent); }
.label { display: block; margin-bottom: 4px; padding-right: 68px; font-size: var(--t-tiny); font-weight: 600; color: var(--ink-fg); }
.text { font-size: 12.5px; line-height: 1.58; color: var(--ink-fg-2); }
.text > :first-child { margin-top: 0; }
.text > :last-child { margin-bottom: 0; }
.text p { margin: .45em 0; }
.text ul, .text ol { margin: .35em 0; padding-left: 1.3em; }
.text h1, .text h2, .text h3, .text h4 { margin: .4em 0 .2em; font: inherit; font-weight: 600; color: var(--ink-fg); }
.text strong { color: var(--ink-fg); font-weight: 600; }
.text hr { display: none; }
.text a { color: var(--pen); }
.text code { font-family: ui-monospace, SFMono-Regular, monospace; }
${READABLE_TABLE_STYLES}
.text .fresh { animation: word-in .4s var(--ease-word) both; }
.text.thinking::before { content: ""; display: block; width: 8px; height: 8px; margin: .4em 0; border-radius: 50%; background: var(--pen); animation: thinking 1.25s ease-in-out infinite; }
.text.err { color: var(--warn); }
.acts { display: inline-flex; gap: 2px; opacity: .45; transition: opacity .15s; }
.note:hover .acts, .acts:focus-within { opacity: 1; }
.margin .acts { position: absolute; top: 7px; right: 8px; }
.below .text { display: inline; }
.below .text > p:last-child { display: inline; }
.below .text > p:last-child:not(:first-child)::before { content: ""; display: block; height: .45em; }
.below .acts { margin-left: 6px; vertical-align: middle; }
.acts button { all: unset; display: grid; place-items: center; width: 22px; height: 22px; border-radius: var(--r-small); color: var(--ink-mute); cursor: pointer; }
.acts button:hover { color: var(--ink-fg); background: var(--ink-hover); }
.acts button:focus-visible, .dot:focus-visible { outline: 2px solid var(--pen); outline-offset: 1px; }
.acts svg { width: 13px; height: 13px; stroke-width: 1.9; }
.dot { all: unset; display: none; cursor: pointer; }
.dot-label { display: none; }
.note.folded { width: auto; padding: 0; border: 0; background: transparent; box-shadow: none; backdrop-filter: none; overflow: visible; }
.note.folded > :not(.dot) { display: none; }
.note.folded .dot { position: relative; display: inline-flex; align-items: center; height: 28px; min-width: 28px; padding: 0; border-radius: 999px; background: transparent; font: 500 12px/1.35 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif; color: var(--ink); overflow: visible; transition: min-width .36s var(--ease-spring); }
.note.folded .dot:hover, .note.folded .dot:focus-visible { min-width: 172px; }
.dot-goo { position: absolute; left: -14px; top: -14px; width: 224px; height: 56px; pointer-events: none; filter: url(#bys-note-goo); }
.dot-goo-orb { position: absolute; left: 14px; top: 14px; width: 28px; height: 28px; border-radius: 50%; background: var(--ink-fg); transition: transform .34s var(--ease-spring); }
.dot-goo-pill { position: absolute; left: 14px; top: 14px; width: 28px; height: 28px; border-radius: 999px; background: var(--ink-fg); transform: translateX(0) scale(.7); transition: width .38s var(--ease-spring), transform .38s var(--ease-spring); }
.note.folded .dot:hover .dot-goo-orb, .note.folded .dot:focus-visible .dot-goo-orb { transform: scale(.92); }
.note.folded .dot:hover .dot-goo-pill, .note.folded .dot:focus-visible .dot-goo-pill { width: 146px; transform: translateX(26px) scale(1); }
.dot-fg { position: relative; z-index: 2; display: inline-flex; align-items: center; height: 28px; pointer-events: none; }
.dot-core { width: 28px; height: 28px; display: grid; place-items: center; flex: none; }
.dot-core::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--ink); transition: transform .3s var(--ease-spring); }
.note.folded .dot:hover .dot-core::before, .note.folded .dot:focus-visible .dot-core::before { transform: scale(.82); }
.note.folded .dot-label { display: inline-block; max-width: 136px; padding: 0 12px 0 10px; line-height: 28px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0; transform: translateX(-14px); color: var(--ink); transition: opacity .2s var(--ease-out) .06s, transform .34s var(--ease-spring); }
.note.folded .dot:hover .dot-label, .note.folded .dot:focus-visible .dot-label { opacity: 1; transform: translateX(0); }
@keyframes note-in { from { opacity: 0; transform: translateY(-3px) scale(.97); } }
@keyframes word-in { from { opacity: 0; } }
@keyframes thinking { 50% { transform: scale(1.25); } }
@media (prefers-reduced-motion: reduce) { .note, .text .fresh, .text.thinking::before { animation: none; } .note, .acts { transition: none; } }
`;

interface Note {
  threadId: string;
  record: ReadingRecord;
  range: Range;
  block: Element;
  host: HTMLElement;
  untone: () => void;
  box: HTMLElement;
  body: HTMLElement;
  margin: boolean;
  marked: boolean;
  text: string;
  words: number;
  asleep: boolean;
  renderedReceipt: string;
}

interface Options {
  blockOf(range: Range | null): Element | null;
  gutterBlank(block: Element, region: { left: number; right: number; top: number; bottom: number }): boolean;
  fade(root: HTMLElement, shown: number): number;
  wake(record: ReadingRecord, range: Range, originRect?: DOMRect): void;
}

export function inPageNote(node: Node | null): boolean {
  const root = node?.getRootNode();

  return root instanceof ShadowRoot && root.host.hasAttribute(NOTE_ATTR);
}

const SKIP_TEXT_ANCESTOR = `script,style,noscript,textarea,input,[${NOTE_ATTR}],[data-sideagent-ask]`;

export function collectTextNodes(root: Node): Array<{ node: Text; start: number; end: number }> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: Array<{ node: Text; start: number; end: number }> = [];
  let offset = 0;

  for (let cur = walker.nextNode(); cur; cur = walker.nextNode()) {
    const parent = cur.parentElement;

    if (!parent || parent.closest(SKIP_TEXT_ANCESTOR)) continue;
    const text = cur.nodeValue ?? '';

    if (!text) continue;
    segments.push({ node: cur as Text, start: offset, end: offset + text.length });
    offset += text.length;
  }

  return segments;
}

function resolveQuoteRange(quote: string, prefix: string, suffix: string): Range | null {
  if (!document.body || !quote.trim()) return null;
  const segments = collectTextNodes(document.body);

  if (!segments.length) return null;
  const haystack = segments.map((seg) => seg.node.nodeValue ?? '').join('');
  const matchStart = pickBestQuoteMatch(haystack, quote, prefix, suffix);

  if (matchStart < 0) return null;
  const matchEnd = matchStart + quote.length;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;

  for (const seg of segments) {
    if (!startNode && matchStart >= seg.start && matchStart < seg.end) {
      startNode = seg.node;
      startOffset = matchStart - seg.start;
    }

    if (matchEnd > seg.start && matchEnd <= seg.end) {
      endNode = seg.node;
      endOffset = matchEnd - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);

  return range;
}

function captureRangeContext(range: Range): { quote: string; prefix: string; suffix: string } {
  const quote = range.toString();

  if (!document.body || !quote) return { quote, prefix: '', suffix: '' };
  const segments = collectTextNodes(document.body);
  const haystack = segments.map((seg) => seg.node.nodeValue ?? '').join('');
  const startSeg = segments.find((seg) => seg.node === range.startContainer);

  if (!startSeg) return { quote, prefix: '', suffix: '' };
  const at = startSeg.start + range.startOffset;

  return {
    quote,
    prefix: haystack.slice(Math.max(0, at - 48), at),
    suffix: haystack.slice(at + quote.length, at + quote.length + 48),
  };
}

async function readNotesStore(): Promise<PageNotesStore> {
  try {
    const raw = await chrome.storage.local.get(PAGE_NOTES_STORAGE_KEY);

    return parsePageNotesStore(raw[PAGE_NOTES_STORAGE_KEY]);
  } catch {
    return {};
  }
}

function changeNote(pageKey: string, change: { note: PersistedPageNote } | { remove: string }): void {
  void chrome.runtime.sendMessage({ type: 'reading_note', pageKey, ...change }).catch(() => {});
}

export function installPageNotes(options: Options) {
  const notes = new Map<string, Note>();
  const listening = new AbortController();
  let frame = 0;

  for (const stale of document.querySelectorAll(`[${NOTE_ATTR}]`)) stale.remove();

  const firstLine = (note: Note): DOMRect => {
    const lines = note.range.startContainer.isConnected ? [...note.range.getClientRects()].filter(line => line.width > 0 && line.height > 0) : [];

    return lines[0] ?? note.block.getBoundingClientRect();
  };

  function anchorFor(range: Range | null): { block: Element; inside: boolean } | null {
    const block = options.blockOf(range);

    if (!block?.isConnected || block.closest(`[${NOTE_ATTR}]`) || (block instanceof HTMLElement && block.isContentEditable)) return null;
    const inside = INSIDE.has(block.tagName);
    const container = inside ? block : block.parentElement;

    if (!container) return null;
    const style = getComputedStyle(container);
    const column = style.display === 'flex' && style.flexDirection.startsWith('column');

    return FLOW.has(style.display) || column ? { block, inside } : null;
  }

  function mark(): void {
    const ranges = [...notes.values()].filter(note => note.marked && note.host.isConnected && !note.range.collapsed).map(note => note.range);

    if (ranges.length) CSS.highlights.set(NOTE_HIGHLIGHT, new Highlight(...ranges));
    else CSS.highlights.delete(NOTE_HIGHLIGHT);
  }

  function layout(): void {
    frame = 0;
    let floor = -Infinity;
    const placed = [...notes.values()].filter(note => note.margin && !note.asleep && note.host.isConnected).map(note => ({ note, line: firstLine(note) })).sort((a, b) => a.line.top - b.line.top);

    for (const { note, line } of placed) {
      const origin = note.host.getBoundingClientRect();
      const top = Math.max(line.top, floor);
      note.box.style.left = `${note.block.getBoundingClientRect().right + NOTE_GAP - origin.left}px`;
      note.box.style.top = `${top - origin.top}px`;
      floor = top + note.box.offsetHeight + STACK_GAP;
    }
  }

  const relayout = () => { frame ||= requestAnimationFrame(layout); };

  function persistNote(note: Note, record: ReadingRecord): void {
    const pageKey = normalizePageNoteUrl(location.href);
    const turn = record.turns.at(-1);

    if (!pageKey || !note.marked || !turn || turn.state !== 'done' || !turn.answer.trim()) return;
    const ctx = captureRangeContext(note.range);
    const quote = ctx.quote.trim() ? ctx.quote : record.source.text;

    if (!quote.trim()) return;
    const saved: PersistedPageNote = {
      threadId: note.threadId,
      ...(record.modelConversationId ? { modelConversationId: record.modelConversationId } : {}),
      quote,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      question: turn.question,
      answer: turn.answer,
      updatedAt: Date.now(),
    };
    changeNote(pageKey, { note: saved });
  }

  function drop(note: Note, forget = false): void {
    note.untone();
    note.host.remove();
    notes.delete(note.threadId);
    mark();
    relayout();

    if (forget) {
      const pageKey = normalizePageNoteUrl(location.href);

      if (pageKey) changeNote(pageKey, { remove: note.threadId });
    }
  }

  function paint(note: Note, record: ReadingRecord, save = true): void {
    note.record = record;
    const turn = record.turns.at(-1);

    if (!turn) return;
    const busy = turn.state === 'pending' || turn.state === 'streaming';
    const failed = !busy && !turn.answer.trim();

    if (failed) {
      note.body.textContent = turn.error ?? '没有答上来，点「继续问」再试一次。';
      note.text = '';
    }
    else if (note.text !== turn.answer) {
      unwrapAll(note.body.querySelectorAll('.fresh'));
      patchChildren(note.body, [...answerNode(turn.answer).childNodes]);

      note.text = turn.answer;
      note.words = busy ? options.fade(note.body, note.words) : 0;
    }

    note.body.classList.toggle('thinking', busy && !turn.answer.trim());
    note.body.classList.toggle('err', failed);
    relayout();
    if (save && !busy && !failed) persistNote(note, record);
    if (save && !busy && record.requestId) {
      const receiptKey = `${record.requestId}:${turn.state}:${turn.answer}`;
      if (note.renderedReceipt !== receiptKey) {
        note.renderedReceipt = receiptKey;
        // WHY: inline page translations and margin notes bypass the selection card, so report reading_rendered directly for reading_display telemetry.
        void chrome.runtime.sendMessage({
          type: 'reading_rendered',
          threadId: note.threadId,
          requestId: record.requestId,
          surface: note.marked ? 'note' : 'translation',
          text: note.body.innerText ?? '',
        }).catch(() => { note.renderedReceipt = ''; });
      }
    }
  }

  function create(record: ReadingRecord, range: Range, anchor: { block: Element; inside: boolean }): Note {
    const translation = isReadingTranslation(record.turns[0]?.question ?? '');
    const blockRect = anchor.block.getBoundingClientRect();
    const line = [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0) ?? blockRect;
    const right = blockRect.right + NOTE_GAP + NOTE_WIDTH + 8;
    const margin = !translation && right <= innerWidth && options.gutterBlank(anchor.block, { left: blockRect.right + 1, right, top: line.top, bottom: line.top + 120 });
    const host = document.createElement('div');
    host.setAttribute(NOTE_ATTR, margin ? 'margin' : 'below');
    const untone = syncColorTone(host);
    const gap = parseFloat(getComputedStyle(anchor.block).marginBottom) || 0;
    // WHY: Establishing a block formatting context via flow-root prevents inline below-notes from bleeding behind floated sidebars or infoboxes.
    host.style.cssText = `all:initial;display:${margin ? 'block' : 'flow-root'};position:relative;font:inherit;color:inherit;text-align:start;${margin ? 'height:0;' : `margin:${anchor.inside ? '6px 0 0' : `${-gap / 2}px 0 ${gap}px`};`}`;
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = NOTE_STYLES;
    const gooSvg = createGooFilter('bys-note-goo', 4.5);
    const box = document.createElement('div');
    box.className = `note ${margin ? 'margin' : 'below'}`;
    const dot = document.createElement('button');
    dot.className = 'dot';
    dot.type = 'button';
    dot.setAttribute('aria-label', '展开');
    dot.title = '展开';
    const dotGoo = document.createElement('span');
    dotGoo.className = 'dot-goo';
    dotGoo.setAttribute('aria-hidden', 'true');
    const dotGooOrb = document.createElement('span');
    dotGooOrb.className = 'dot-goo-orb';
    const dotGooPill = document.createElement('span');
    dotGooPill.className = 'dot-goo-pill';
    dotGoo.append(dotGooOrb, dotGooPill);
    const dotFg = document.createElement('span');
    dotFg.className = 'dot-fg';
    const dotCore = document.createElement('span');
    dotCore.className = 'dot-core';
    dotCore.setAttribute('aria-hidden', 'true');
    const latestQuote = ([...record.turns].reverse().find(t => t.source)?.source?.text ?? record.source.text).replace(/\s+/g, ' ').trim();
    const shortLabel = latestQuote.length > LABEL_LIMIT ? `${latestQuote.slice(0, LABEL_LIMIT)}…` : latestQuote;
    const dotLabel = document.createElement('span');
    dotLabel.className = 'dot-label';
    dotLabel.textContent = translation ? '译文' : `批注 · ${shortLabel || '展开'}`;
    dotFg.append(dotCore, dotLabel);
    dot.append(dotGoo, dotFg);
    const body = document.createElement('div');
    body.className = 'text';
    const acts = document.createElement('span');
    acts.className = 'acts';

    for (const [act, label, glyph] of [['ask', '继续问', MessageCircle], ['fold', '收起', Minus], ['remove', '删除', X]] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.act = act;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.append(icon(glyph));
      acts.append(button);
    }

    box.append(dot);

    if (!translation) {
      const label = document.createElement('b');
      label.className = 'label';
      label.textContent = shortLabel;
      box.append(label);
    }

    box.append(body, acts);
    shadow.append(style, gooSvg, box);
    const note: Note = { threadId: record.threadId, record, range, block: anchor.block, host, untone, box, body, margin, marked: !translation, text: '', words: 0, asleep: false, renderedReceipt: '' };
    shadow.addEventListener('pointerdown', event => { if ((event.target as Element).closest('button')) event.preventDefault(); });
    shadow.addEventListener('click', event => {
      const button = (event.target as Element).closest<HTMLElement>('button');

      if (!button) return;

      if (button === dot || button.dataset.act === 'fold') {
        box.classList.toggle('folded');
        relayout();      }
      else if (button.dataset.act === 'remove') drop(note, true);
      else if (button.dataset.act === 'ask') options.wake(note.record, note.range, box.getBoundingClientRect());
    });

    if (anchor.inside) anchor.block.append(host);
    else anchor.block.after(host);

    return note;
  }

  const refresh = () => {
    for (const note of notes.values()) {
      if (!note.host.isConnected || !note.marked || note.asleep) continue;
      const block = note.block.getBoundingClientRect();
      const right = block.right + NOTE_GAP + NOTE_WIDTH + 8;
      const margin = right <= innerWidth && (note.margin || options.gutterBlank(note.block, { left: block.right + 1, right, top: block.top, bottom: block.top + 120 }));
      if (margin === note.margin) continue;
      note.margin = margin;
      note.host.setAttribute(NOTE_ATTR, margin ? 'margin' : 'below');
      note.host.style.display = margin ? 'block' : 'flow-root';
      note.host.style.height = margin ? '0' : '';
      note.host.style.margin = margin ? '' : '6px 0';
      note.box.classList.toggle('margin', margin);
      note.box.classList.toggle('below', !margin);
      note.box.style.left = note.box.style.top = '';
    }
    for (const note of notes.values()) if (!note.host.isConnected) { note.untone(); notes.delete(note.threadId); }
    mark();
    relayout();
  };

  addEventListener('resize', refresh, { signal: listening.signal });
  document.addEventListener('click', event => {
    if (!getSelection()?.isCollapsed) return;
    // WHY: Closing a Gloss reading card positioned over its highlighted paragraph mounts the note during the same click event; ignore bubbled overlay clicks so the new note is not immediately folded.
    if (event.composedPath().some(node => node instanceof Element && (node.hasAttribute('data-sideagent-ask') || node.hasAttribute(NOTE_ATTR)))) return;

    for (const note of notes.values()) {
      if (!note.marked || note.asleep || note.range.collapsed || !note.range.startContainer.isConnected) continue;

      if ([...note.range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
        note.box.classList.toggle('folded');
        relayout();
      }
    }
  }, { signal: listening.signal });

  const restorePersisted = async (): Promise<void> => {
    const pageKey = normalizePageNoteUrl(location.href);

    if (!pageKey || listening.signal.aborted) return;
    const store = await readNotesStore();

    if (listening.signal.aborted || normalizePageNoteUrl(location.href) !== pageKey) return;
    const savedList = store[pageKey] ?? [];

    for (const saved of savedList) {
      if (notes.has(saved.threadId)) continue;
      const range = resolveQuoteRange(saved.quote, saved.prefix, saved.suffix);
      const anchor = range && !range.collapsed ? anchorFor(range) : null;

      if (!range || !anchor) continue;
      const restoredRecord: ReadingRecord = {
        threadId: saved.threadId,
        documentKey: pageKey,
        modelConversationId: saved.modelConversationId ?? '',
        source: {
          text: saved.quote,
          surrounding: `${saved.prefix}${saved.quote}${saved.suffix}`,
          truncated: false,
          tabId: 0,
          url: location.href,
          title: document.title,
        },
        turns: [{ question: saved.question || '批注', answer: saved.answer, state: 'done' }],
        updatedAt: saved.updatedAt,
      };
      const note = create(restoredRecord, range, anchor);
      note.box.classList.add('folded');
      notes.set(saved.threadId, note);
      paint(note, restoredRecord, false);
    }

    if (savedList.length) mark();
  };

  void restorePersisted();

  return {
    fits: (range: Range | null) => anchorFor(range) !== null,
    keep(record: ReadingRecord, range: Range | null): boolean {
      let note = notes.get(record.threadId);

      if (note && !note.host.isConnected) {
        note.untone();
        notes.delete(record.threadId);
        note = undefined;
      }

      if (!note) {
        const turn = record.turns.at(-1);
        const anchor = range && !range.collapsed ? anchorFor(range) : null;

        if (!range || !anchor || !turn || (turn.state !== 'pending' && turn.state !== 'streaming' && !turn.answer.trim())) return false;
        note = create(record, range.cloneRange(), anchor);
        notes.set(record.threadId, note);
      }

      note.asleep = false;
      note.host.style.display = note.margin ? 'block' : 'flow-root';
      paint(note, record);
      mark();

      return true;
    },
    rectOf(threadId: string): DOMRect | null {
      const note = notes.get(threadId);
      if (!note?.host.isConnected || note.asleep) return null;
      return note.box.getBoundingClientRect();
    },
    reveal(threadId: string, question: string): boolean {
      const note = notes.get(threadId);

      const last = note?.record.turns.at(-1);
      if (!note?.host.isConnected || note.asleep || last?.question !== question || last.state !== 'done' || !last.answer.trim()) return false;
      note.box.classList.remove('folded');
      relayout();

      return true;
    },
    update(record: ReadingRecord): void {
      const note = notes.get(record.threadId);

      if (note?.host.isConnected) paint(note, record);
    },
    sleep(threadId: string): void {
      const note = notes.get(threadId);

      if (!note) return;
      note.asleep = true;
      note.host.style.display = 'none';
      relayout();
    },
    clear(): void {
      for (const note of [...notes.values()]) drop(note, false);
      void restorePersisted();
    },
    dispose(): void {
      listening.abort();
    },
  };
}
