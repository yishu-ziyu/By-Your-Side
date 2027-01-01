import { readMainText } from "./read-main-text.js";
import { createGooFilter } from '../shared/goo-filter.js';
import { autoUpdate, computePosition, flip, inline, offset, shift, size } from "@floating-ui/dom";
import { plainError } from "../../../shared/user-facing.js";
import { installGhostHud } from "./ghost-hud.js";
import { installMarginaliaTracker } from "./marginalia-tracker.js";
import { onPageChange } from "./page-change.js";
import { installNudge } from "./nudge.js";
import { installDemonstrationCapture } from "./demonstration.js";
import { installBrowseLog } from "./browse-log.js";
import { installFloatCard } from "./float-card.js";
import { installSonarPinpoint } from "./sonar-pinpoint.js";
import { installMemoryMark } from "./memory-mark.js";
import { installPageAssist } from "./page-assist-bridge.js";
import { installPushToTalkKeys } from "./ptt.js";
import { installPagePick } from "./page-pick.js";
import { copyText } from "../shared/copy-text.js";
import { PTT_CAPSULE, PTT_LEVEL, PTT_WARM, READING_VOICE, type PttCapsuleAction, type ReadingVoiceMessage } from "../shared/ptt.js";
import { PTT_LAB_KEY, isLabOn } from "../shared/voice-labs.js";
import { extensionAlive, tell } from "./alive.js";
import { createElement as icon, ArrowUp, Square, X, PanelRight, Volume2, Ellipsis, Mic, Copy, Check, Lightbulb, SpellCheck, CircleHelp, BookOpenText, MousePointerClick } from 'lucide';
import { sanitizeAnswerHtml } from '../shared/answer-html.js';
import { clipSelection, isDirectAskTypingKey, isEditableTarget, isSelectionArrowOrShiftKey, EXPLAIN_PROMPT, TEACH_SELECTION_DRAFT, SELECTION_BAR_KEY, READING_ALOUD_KEY, isSelectionBarOff, isReadingAloudOn, READING_CARD_SIZE_KEY, readReadingCardSize, type ReadingCardSize } from '../shared/ask-selection.js';
import { isPluginOn, PLUGINS_KEY } from '../../../shared/plugins.js';
import { isReadingTranslation, READING_TRANSLATE_QUESTION, READING_CONTEXT_LIMIT, READING_SELECTION_LIMIT, READING_KINDS, READING_KIND_SELECTION_LIMIT, type ReadingKind, type ReadingSource } from '../../../shared/reading.js';
import { judgeReadingKindFast } from '../../../shared/reading-fast-kind.js';
import { DEFAULT_SEND_SHORTCUT, parseSendShortcut, SEND_SHORTCUT_KEY, shouldSendOnKeydown, type SendShortcut } from '../../../shared/send-shortcut.js';
import { readingBusy, type ReadingRecord } from '../shared/reading-state.js';
import { renderMarkdownHtml } from '../shared/markdown.js';
import { patchChildren, unwrapAll } from '../shared/patch-nodes.js';
import { withReadableTables } from '../shared/readable-tables.js';
import { ASK_STYLES } from './ask-styles.js';
import { selectionSurrounding } from './selection-context.js';
import { createReadAloud } from './read-aloud.js';
import { CHART_QUESTION, parseSelectionTable, renderSelectionChartWidget, type ChartViewMode, type SelectionChartMenu } from '../shared/table-chart.js';
import { EVENT_QUESTION, parseSelectionEvent, renderSelectionEvent } from './selection-event.js';
import { syncColorTone } from '../shared/color-tone.js';
import { inPageNote, installPageNotes, NOTE_HIGHLIGHT } from './page-notes.js';

const HOST = 'data-sideagent-ask';

const RETIRED = 'data-sideagent-ask-retired';

interface SelectionSnapshot {
  source: ReadingSource;
  range: Range | null;
  rect: DOMRect;
}

function selectionLocation(range: Range): string {
  const path = (node: Node): number[] => {
    const result: number[] = [];
    while (node.parentNode) {
      result.push(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
      node = node.parentNode;
    }
    return result.reverse();
  };
  const location = JSON.stringify([path(range.startContainer), range.startOffset, path(range.endContainer), range.endOffset]);
  return location.length <= 2000 ? location : '';
}

function sameSelection(a: SelectionSnapshot | null, b: SelectionSnapshot | null): boolean {
  if (!a || !b) return false;
  if (a.range && b.range) return a.range.startContainer === b.range.startContainer && a.range.startOffset === b.range.startOffset && a.range.endContainer === b.range.endContainer && a.range.endOffset === b.range.endOffset;
  return !!a.source.location && a.source.location === b.source.location;
}

export function selectionSnapshot(): SelectionSnapshot | null {
  const selection = getSelection();

  if (!selection || selection.isCollapsed || !selection.rangeCount) {
    return null;
  }

  if (isEditableTarget(selection.anchorNode?.parentElement ?? null) || isEditableTarget(selection.focusNode?.parentElement ?? null)) {
    return null;
  }

  if (inPageNote(selection.anchorNode) || inPageNote(selection.focusNode)) {
    return null;
  }

  const raw = selection.toString().trim();
  const text = clipSelection(raw);

  if (!text) {
    return null;
  }

  const range = selection.getRangeAt(0).cloneRange();
  const rect = range.getBoundingClientRect();

  if (!rect.width && !rect.height) {
    return null;
  }

  const surrounding = selectionSurrounding(range, raw, READING_CONTEXT_LIMIT);

  return { source: { text, surrounding, location: selectionLocation(range), truncated: raw.length > READING_SELECTION_LIMIT, tabId: 0, title: document.title, url: location.href }, range, rect };
}

const CARD_WIDTH = 400;

const CARD_MIN_WIDTH = 320;
const CARD_MIN_HEIGHT = 240;

const PLACE_MARGIN = 12;

const BESIDE_GAP = 40;
const LINK_INSET = 10;

const LENS_GAP = 6;

const PROMPTS = [
  { id: 'translate', label: '翻译', question: READING_TRANSLATE_QUESTION },
  { id: 'define', label: '定义', question: '这段里的关键词是什么意思？' },
  { id: 'example', label: '举个例子', question: '举个例子' },
  { id: 'why', label: '为什么重要', question: '这段话为什么重要？' },
  { id: 'evidence', label: '证据是什么', question: '作者的证据是什么？' },
] as const;

const COPY_SHORTCUT = /Mac/i.test(navigator.platform) ? '⌘C' : 'Ctrl+C';

const MENU_PROMPTS = PROMPTS.filter(prompt => prompt.id !== 'translate');

const PROMPT_ICONS: Record<typeof MENU_PROMPTS[number]['id'], typeof SpellCheck> = {
  define: SpellCheck,
  example: Lightbulb,
  why: CircleHelp,
  evidence: BookOpenText,
};

const QUICK_QUESTIONS = PROMPTS.filter(prompt => ['example', 'why', 'evidence'].includes(prompt.id));

interface ContextAttachment {
  element: HTMLElement;
  replacesQuote?: boolean;
  chart?: SelectionChartMenu;
  settle?(answer: string | null): void;
}

const ROUTE_QUESTION = '查一下去这个地址怎么走：打开地图查路线，告诉我最方便的走法和大概要多久。';

const CHECK_QUESTION = '查证这句话：上网找原始出处和相反的说法，说清哪部分站得住、哪部分没有依据，并给出来源。';

const JUDGE_DELAY_MS = 250;

const JUDGED_LIMIT = 50;

const CONTEXT_ACTIONS: Array<{ label: string; question: string; fits(text: string, kind: ReadingKind): boolean; attach?(source: { text: string; title: string; url: string }): ContextAttachment | null }> = [
  {
    label: '生成图表', question: CHART_QUESTION,
    fits: text => parseSelectionTable(text) !== null,
    attach: source => {
      const table = parseSelectionTable(source.text);
      const chart = table ? renderSelectionChartWidget(table, { externalMenu: true }) : null;

      return chart ? { element: chart.element, chart: chart.menu, replacesQuote: true } : null;
    },
  },
  {
    label: '加日程', question: EVENT_QUESTION,
    fits: text => parseSelectionEvent(text) !== null,
    attach: source => {
      const event = parseSelectionEvent(source.text);

      return event ? { ...renderSelectionEvent(event, source), replacesQuote: true } : null;
    },
  },
  { label: '查路线', question: ROUTE_QUESTION, fits: (_text, kind) => kind === 'address' },
  { label: '查证', question: CHECK_QUESTION, fits: (_text, kind) => kind === 'claim' },
];

const MULTI_CLICK_MS = 420;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

function contentBlockOf(range: Range | null): Element | null {
  if (!range?.startContainer.isConnected) return null;
  const node = range.commonAncestorContainer;
  const parent = node instanceof Element ? node : node.parentElement;

  return parent?.closest('table,tr,p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,dd,dt,figcaption,td,article,section') ?? null;
}

function paints(style: CSSStyleDeclaration): boolean {
  const bg = style.backgroundColor;

  if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return true;

  if (style.backgroundImage && style.backgroundImage !== 'none') return true;

  return Boolean(style.boxShadow && style.boxShadow !== 'none');
}

function gutterOccupied(host: HTMLElement, block: Element, x: number, y: number): boolean {
  for (const el of document.elementsFromPoint(x, y)) {
    if (el === host || host.contains(el) || el === document.documentElement || el === document.body) continue;
    const style = getComputedStyle(el);

    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;

    if (el.contains(block)) continue;
    const tag = el.tagName;

    if (tag === 'IMG' || tag === 'PICTURE' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'OBJECT' || el instanceof SVGElement) return true;

    if (paints(style) || (el.textContent ?? '').trim()) return true;
  }

  return false;
}

function gutterBlank(host: HTMLElement, block: Element, region: { left: number; right: number; top: number; bottom: number }): boolean {
  const width = region.right - region.left;
  const height = region.bottom - region.top;

  if (width < 8 || height < 8) return false;
  const columns = [0.12, 0.5, 0.88].map(part => region.left + width * part);
  const rows = Math.min(6, Math.max(3, Math.round(height / 140)));

  for (let row = 0; row < rows; row++) {
    const y = region.top + height * ((row + 0.5) / rows);

    for (const x of columns) if (gutterOccupied(host, block, x, y)) return false;
  }

  return true;
}

const BOOTED = '__sideagentContentAlive';

const WORDS = new Intl.Segmenter('zh', { granularity: 'word' });

function markLead(block: Element, length: number): void {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const text = block.textContent ?? '';
  let left = length + text.length - text.trimStart().length;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const size = node.textContent!.length;

    if (left <= size) {
      const range = document.createRange();
      range.setStart(block, 0);
      range.setEnd(node, left);
      const lead = document.createElement('span');
      lead.className = 'lead';
      lead.append(range.extractContents());
      range.insertNode(lead);

      return;
    }

    left -= size;
  }
}

function fadeNewWords(root: HTMLElement, shown: number): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('pre, code') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  let count = 0;

  for (const text of texts) {
    const parts = [...WORDS.segment(text.data)].map(part => part.segment);
    const start = count;
    count += parts.length;
    if (count <= shown) continue;
    const fragment = document.createDocumentFragment();

    for (const [index, part] of parts.entries()) {
      if (start + index < shown || !part.trim()) {
        fragment.append(part);
        continue;
      }
      const word = document.createElement('span');
      word.className = 'fresh';
      word.textContent = part;
      fragment.append(word);
    }

    text.replaceWith(fragment);
  }

  return count;
}

function installedAlready(): boolean {
  const slot = window as unknown as Record<string, (() => boolean) | undefined>;
  let alive = false;

  try {
    alive = !!slot[BOOTED]?.();
  } catch {
    alive = false;
  }

  if (!alive) slot[BOOTED] = extensionAlive;

  return alive;
}

function syncChartMenu(answerMenu: Element, chart: SelectionChartMenu | undefined, hasOther: boolean): void {
  const section = answerMenu.querySelector<HTMLElement>('.answer-menu-chart');
  if (!section) return;
  section.hidden = !chart;
  if (!chart) return;
  const active = chart.viewMode();
  for (const btn of section.querySelectorAll<HTMLButtonElement>('[data-act="chart-mode"]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.mode === active));
  }
  const sort = section.querySelector<HTMLButtonElement>('[data-act="chart-sort"]');
  if (sort) {
    sort.hidden = !chart.canSort();
    sort.setAttribute('aria-checked', String(chart.isSorted()));
  }
  const rule = section.querySelector<HTMLElement>('.answer-menu-chart-rule');
  if (rule) rule.hidden = !hasOther;
}

function syncAnswerMenu(
  answerMenu: Element,
  answerMore: HTMLElement,
  chartMenu: SelectionChartMenu | undefined,
  state: { index: number; detailed: boolean; hasDetails: boolean; done: boolean; deep: boolean; sending: boolean },
): void {
  const detailButton = answerMenu.querySelector<HTMLButtonElement>('[data-act="details"]');
  if (detailButton) {
    detailButton.hidden = !state.hasDetails;
    detailButton.textContent = state.detailed ? '收起回答' : '展开全文';
    detailButton.dataset.turn = String(state.index);
  }
  const deepButton = answerMenu.querySelector<HTMLButtonElement>('[data-act="deep"]');
  if (deepButton) {
    deepButton.hidden = !state.done || state.deep;
    deepButton.disabled = state.sending;
  }
  syncChartMenu(answerMenu, chartMenu, state.hasDetails || (state.done && !state.deep));
  answerMore.hidden = !chartMenu && !state.hasDetails && (!state.done || state.deep);
}

async function handleChartMenuAction(
  action: string | undefined,
  target: HTMLElement,
  answerMenu: Element,
  chart: SelectionChartMenu | undefined,
  closeMenu: () => void,
  notify: (message: string) => void,
): Promise<void> {
  if (!action?.startsWith('chart-')) return;
  closeMenu();
  if (!chart) return;
  if (action === 'chart-mode') {
    const mode = target.dataset.mode as ChartViewMode | undefined;
    if (mode === 'bar' || mode === 'hbar' || mode === 'line') chart.setViewMode(mode);
  } else if (action === 'chart-sort') {
    chart.toggleSort();
  } else if (action === 'chart-csv') {
    notify(chart.exportCsv());
  } else if (action === 'chart-copy') {
    const note = await chart.copyImage();
    if (note) notify(note);
  }
  const hasOther = !answerMenu.querySelector<HTMLElement>('[data-act="details"]')?.hidden
    || !answerMenu.querySelector<HTMLElement>('[data-act="deep"]')?.hidden;
  syncChartMenu(answerMenu, chart, hasOther);
}

function morphShellFrom(shell: HTMLElement, fromRect: DOMRect | null, fromRadius = '20px'): void {
  if (!fromRect || fromRect.width < 12 || fromRect.height < 12) return;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const toRect = shell.getBoundingClientRect();
  if (toRect.width < 12 || toRect.height < 12) return;
  const dx = fromRect.left - toRect.left;
  const dy = fromRect.top - toRect.top;
  const sx = Math.max(0.12, Math.min(1.4, fromRect.width / toRect.width));
  const sy = Math.max(0.10, Math.min(1.4, fromRect.height / toRect.height));
  shell.animate(
    [
      { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: fromRadius, opacity: 0.94 },
      { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)', borderRadius: '16px', opacity: 1 },
    ],
    { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
  for (const child of shell.children) {
    if (!(child instanceof HTMLElement) || child.hidden || child.classList.contains('resize')) continue;
    child.animate(
      [
        { opacity: 0, filter: 'blur(5px)', transform: 'translateY(4px)' },
        { opacity: 1, filter: 'blur(0px)', transform: 'none' },
      ],
      { duration: 240, delay: 55, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
    );
  }
}

function morphGhost(root: ShadowRoot, fromRect: DOMRect, toRect: DOMRect, toRadius = '999px'): void {
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (fromRect.width < 20 || fromRect.height < 20 || toRect.width < 8 || toRect.height < 8) return;
  const ghost = document.createElement('div');
  ghost.className = 'morph-ghost';
  ghost.style.left = `${fromRect.left}px`;
  ghost.style.top = `${fromRect.top}px`;
  ghost.style.width = `${fromRect.width}px`;
  ghost.style.height = `${fromRect.height}px`;
  ghost.style.borderRadius = '16px';
  root.append(ghost);
  const dx = toRect.left - fromRect.left;
  const dy = toRect.top - fromRect.top;
  const sx = Math.max(0.08, Math.min(1.2, toRect.width / fromRect.width));
  const sy = Math.max(0.08, Math.min(1.2, toRect.height / fromRect.height));
  const anim = ghost.animate(
    [
      { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)', borderRadius: '16px', opacity: 0.92 },
      { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, borderRadius: toRadius, opacity: 0 },
    ],
    { duration: 250, easing: 'cubic-bezier(0.32, 0, 0.2, 1)' },
  );
  anim.onfinish = () => ghost.remove();
  anim.oncancel = () => ghost.remove();
}

function renderDeckBack(
  deckBack: HTMLElement,
  deckWrap: HTMLElement,
  turns: ReadonlyArray<{ question: string; source?: { text: string } }>,
  activeIndex: number,
  actionName: (q: string) => string,
  isPreset: (q: string) => boolean,
  sourceOf: (i: number) => string,
): void {
  const hidden: Array<{ index: number; action: string; label: string }> = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    if (i === activeIndex || hidden.length >= 2) continue;
    const turn = turns[i]!;
    const custom = !isPreset(turn.question);
    const action = custom ? (turn.source ? '另选' : '追问') : actionName(turn.question);
    const label = custom ? turn.question.replace(/\s+/g, ' ').trim() : sourceOf(i).replace(/\s+/g, ' ').trim();
    hidden.push({ index: i, action, label });
  }
  const pad = hidden.length === 0 ? 0 : hidden.length === 1 ? 38 : 72;
  deckWrap.style.setProperty('--deck-pad', `${pad}px`);
  deckBack.hidden = hidden.length === 0;
  const key = hidden.map(item => `${item.index}\0${item.action}\0${item.label}`).join('\n');
  if (deckBack.dataset.key === key) return;
  deckBack.dataset.key = key;
  if (!hidden.length) {
    deckBack.replaceChildren();
    return;
  }
  const nodes = hidden.map((item, pos) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'back-card';
    card.dataset.depth = String(pos + 1);
    card.dataset.act = 'pull-turn';
    card.dataset.turn = String(item.index);
    const num = document.createElement('span');
    num.className = 'back-card-num';
    num.textContent = String(item.index + 1);
    const pill = document.createElement('span');
    pill.className = 'back-card-pill';
    const act = document.createElement('b');
    act.textContent = item.action;
    const quote = document.createElement('span');
    quote.textContent = item.label;
    pill.append(act, quote);
    const hint = document.createElement('span');
    hint.className = 'back-card-hint';
    hint.textContent = '抽回';
    card.append(num, pill, hint);
    return card;
  });
  deckBack.replaceChildren(...nodes);
}

function syncCandidateBar(bar: HTMLElement, candidate: SelectionSnapshot | null): void {
  bar.hidden = !candidate;
  if (!candidate) return;
  const label = bar.querySelector('span');
  if (label) {
    const clean = candidate.source.text.replace(/\s+/g, ' ').trim();
    label.textContent = `已另选「${clean.length > 18 ? `${clean.slice(0, 18)}…` : clean}」· 发送将基于此处追问`;
  }
}

export interface AskShellBridge {
  host: HTMLElement;
  root: ShadowRoot;
  listening: AbortController;
  setDemonstrationPaused(paused: () => boolean): void;
  initialSelectionBarOff?: boolean;
  initialPttLabEnabled?: boolean;
}

export interface AskFullHandle {
  onSelection(keyboard?: boolean): void;
  onPointShortcut(): void;
  dispatchMessage(raw: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void): void;
  dispatchConnect(port: chrome.runtime.Port, buffered: readonly unknown[]): void;
}

type AskMessageListener = (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => unknown;
type AskConnectListener = (port: chrome.runtime.Port) => void;

export function mountAskFull(bridge?: AskShellBridge): AskFullHandle {
  if (!bridge && (window !== window.top || document.contentType !== 'text/html' || installedAlready())) {
    return { onSelection() {}, onPointShortcut() {}, dispatchMessage(_r, _s, sendResponse) { sendResponse(undefined); }, dispatchConnect() {} };
  }

  const capturedMessageListeners: AskMessageListener[] = [];
  const capturedConnectListeners: AskConnectListener[] = [];
  const origAddMessage = chrome.runtime.onMessage.addListener.bind(chrome.runtime.onMessage);
  const origAddConnect = chrome.runtime.onConnect.addListener.bind(chrome.runtime.onConnect);

  // WHY: capture listeners registered during lazy hydration so the triggering message or port connection replays cleanly once without editing every sub-module.
  chrome.runtime.onMessage.addListener = ((fn: AskMessageListener) => {
    capturedMessageListeners.push(fn);
    origAddMessage(fn as Parameters<typeof chrome.runtime.onMessage.addListener>[0]);
  }) as typeof chrome.runtime.onMessage.addListener;
  chrome.runtime.onConnect.addListener = ((fn: AskConnectListener) => {
    capturedConnectListeners.push(fn);
    origAddConnect(fn);
  }) as typeof chrome.runtime.onConnect.addListener;

  try {
    return bootFull(bridge, capturedMessageListeners, capturedConnectListeners);
  } finally {
    chrome.runtime.onMessage.addListener = origAddMessage;
    chrome.runtime.onConnect.addListener = origAddConnect;
  }
}

function bootFull(
  bridge: AskShellBridge | undefined,
  capturedMessageListeners: readonly AskMessageListener[],
  capturedConnectListeners: readonly AskConnectListener[],
): AskFullHandle {
  (window.__sideagent ??= {}).readMainText = readMainText;
  installSonarPinpoint();
  installMemoryMark();
  installPageAssist();
  installMarginaliaTracker();
  installGhostHud();
  const listening = bridge?.listening ?? new AbortController();
  const { signal } = listening;
  installNudge(signal);
  const demoPaused = installDemonstrationCapture();
  if (bridge) bridge.setDemonstrationPaused(demoPaused);
  else installBrowseLog(demoPaused, signal);
  installFloatCard();
  let host: HTMLElement;
  let root: ShadowRoot;
  if (bridge) {
    host = bridge.host;
    root = bridge.root;
  } else {
    const previous = document.querySelector(`[${HOST}]`);
    previous?.setAttribute(RETIRED, '1');
    previous?.remove();
    host = document.createElement('div');
    host.setAttribute(HOST, '1');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483645';
    root = host.attachShadow({ mode: 'closed' });
  }
  syncColorTone(host);
  for (const type of ['keydown', 'keypress', 'keyup'] as const) host.addEventListener(type, event => event.stopPropagation());
  root.innerHTML = `<style>${ASK_STYLES}</style>
    <section class="surface" role="dialog" aria-label="划词阅读" hidden>
      <div class="bar" role="toolbar" aria-label="划词"><button class="ctx" hidden></button><button class="ask" data-act="ask">问这段</button><button data-act="explain">解释</button><button data-prompt="translate">翻译</button><span class="sep" aria-hidden="true"></span><button class="icon more" data-act="more" data-tip="更多问法" aria-label="更多问法" aria-haspopup="menu" aria-expanded="false"></button><button class="icon dismiss" data-act="dismiss" data-tip="关闭" aria-label="关闭"></button></div>
      <div class="bar-tip" id="toolbar-tip" role="tooltip" hidden></div>
      <div class="deck-wrap">
        <div class="deck-back" hidden></div>
        <div class="card-shell">
          <div class="head" hidden><span class="turn-count" hidden></span><button type="button" class="anchor-pill" data-act="source-turn" data-turn="0" title="点击定位回原文"><strong class="title"></strong><span class="anchor-quote"></span></button><div class="head-acts"><button type="button" class="icon" data-act="copy" aria-label="复制" title="复制" hidden></button><button type="button" class="icon" data-act="speak" aria-label="朗读" title="朗读" hidden></button><button type="button" class="handoff" data-act="handoff" aria-label="继续聊天" title="继续聊天" hidden></button><button type="button" class="icon" data-act="answer-more" hidden aria-label="更多回答操作" title="更多回答操作" aria-haspopup="menu" aria-expanded="false"></button><button class="icon small" data-act="close" aria-label="收起" title="收起"></button></div></div>
          <div class="messages" tabindex="0" aria-label="阅读问答" hidden></div>
          <div class="error" role="status" hidden></div>
          <div class="candidate-bar" hidden><span></span><button type="button" data-act="clear-candidate">取消</button></div>
          <form class="composer" hidden><textarea rows="1" maxlength="2000" aria-label="关于这段继续提问" placeholder="问这段…"></textarea><button type="button" class="depth" data-act="depth" aria-pressed="false" title="换成深度回答">快速回答</button><button class="send" type="submit" aria-label="发送问题" title="发送问题"></button></form>
          <div class="chips" role="group" aria-label="常用问题" hidden>${QUICK_QUESTIONS.map(prompt => `<button type="button" data-ask="${prompt.question}">${prompt.label}</button>`).join('')}</div>
          <div class="resize" title="拖动调整大小，双击恢复" aria-hidden="true"></div>
        </div>
      </div>
    </section>
    <div class="menu" role="menu" aria-label="更多问法" hidden>${MENU_PROMPTS.map(prompt => `<button class="menu-action" role="menuitem" data-prompt="${prompt.id}"><span class="menu-action-icon" data-glyph="${prompt.id}" aria-hidden="true"></span><span>${prompt.label}</span></button>`).join('')}<div class="rule" role="separator"></div><button class="menu-action" role="menuitem" data-act="teach"><span class="menu-action-icon menu-teach-icon" aria-hidden="true"></span><span>教我一步步操作</span></button><button class="menu-action" role="menuitem" data-act="transfer"><span class="menu-action-icon menu-transfer-icon" aria-hidden="true"></span><span>在侧栏打开</span></button><button class="menu-action" role="menuitem" data-act="copy-selection"><span class="menu-action-icon menu-copy-icon" aria-hidden="true"></span><span>复制原文</span><span class="menu-kbd" aria-hidden="true">${COPY_SHORTCUT}</span></button><button class="menu-action" role="menuitem" data-act="read-selection" hidden><span class="menu-action-icon menu-read-icon" aria-hidden="true"></span><span>朗读这段</span></button><div class="rule" role="separator"></div><div class="menu-mute-row" role="group" aria-label="不再自动显示"><span class="menu-mute-label">不再弹出</span><span class="menu-mute-actions"><button role="menuitem" data-act="mute-page" title="此页不再自动显示" aria-label="此页不再自动显示">此页</button><button role="menuitem" data-act="mute-all" title="所有网页不再自动显示" aria-label="所有网页不再自动显示">全部</button></span></div></div>
    <div class="menu answer-menu" role="menu" aria-label="更多回答操作" hidden><div class="answer-menu-chart" hidden><div class="menu-label">图型</div><button role="menuitemradio" data-act="chart-mode" data-mode="bar">柱状图</button><button role="menuitemradio" data-act="chart-mode" data-mode="hbar">横向条形图</button><button role="menuitemradio" data-act="chart-mode" data-mode="line">折线图</button><button role="menuitemcheckbox" data-act="chart-sort">按值降序</button><div class="rule" role="separator"></div><button role="menuitem" data-act="chart-copy">复制图片</button><button role="menuitem" data-act="chart-csv">导出 CSV</button><div class="rule answer-menu-chart-rule" role="separator"></div></div><button role="menuitem" data-act="deep">用深度回答重答</button><button role="menuitem" data-act="details">收起回答</button></div>
    <div class="link" aria-hidden="true" hidden></div>
    <div class="restore-wrap" hidden><button class="restore" data-act="restore" aria-label="继续阅读"><span class="restore-goo" aria-hidden="true"><span class="restore-goo-orb"></span><span class="restore-goo-pill"></span></span><span class="restore-fg"><span class="restore-text">继续阅读</span><span class="restore-orb" aria-hidden="true"></span></span></button></div>`;
  root.prepend(createGooFilter('bys-goo', 5.5));
  if (!host.isConnected) document.documentElement.append(host);
  const el = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;

  el('[data-act="more"]').append(icon(Ellipsis));
  el('[data-act="close"]').append(icon(X));
  el('[data-act="answer-more"]').append(icon(Ellipsis));
  el('[data-act="handoff"]').replaceChildren(icon(PanelRight), document.createTextNode('侧栏'));
  el('.answer-menu [data-act="deep"]').prepend(icon(Lightbulb));
  el('[data-act="dismiss"]').append(icon(X));
  el('[data-act="copy"]').prepend(icon(Copy));
  el('[data-act="copy"]').append(Object.assign(document.createElement('span'), { className: 'copy-label', textContent: '复制' }));
  el('[data-act="speak"]').prepend(icon(Volume2));
  el('.menu-copy-icon').append(icon(Copy));
  el('.menu-read-icon').append(icon(Volume2));
  el('.menu-teach-icon').append(icon(MousePointerClick));
  el('.menu-transfer-icon').append(icon(PanelRight));
  for (const glyph of root.querySelectorAll<HTMLElement>('[data-glyph]')) {
    const id = glyph.dataset.glyph as keyof typeof PROMPT_ICONS;
    if (id in PROMPT_ICONS) glyph.append(icon(PROMPT_ICONS[id]));
  }

  const notes = installPageNotes({ blockOf: contentBlockOf, gutterBlank: (block, region) => gutterBlank(host, block, region), fade: fadeNewWords, wake: (kept, range, originRect) => void wake(kept, range, originRect).catch(err => report(plainError(err, '这一步没有成功，请再试一次。'))) });
  const surface = el('.surface');
  const deckWrap = el('.deck-wrap');
  const deckBack = el('.deck-back');
  const cardShell = el('.card-shell');
  const candidateBar = el('.candidate-bar');
  const bar = el('.bar');
  const barTip = el('.bar-tip');
  const head = el('.head');
  const resizeHandle = el('.resize');
  const link = el('.link');
  head.addEventListener('pointerdown', startDrag);
  head.addEventListener('pointermove', moveDrag);
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);
  head.addEventListener('lostpointercapture', endDrag);
  resizeHandle.addEventListener('pointerdown', startResize);
  resizeHandle.addEventListener('pointermove', moveResize);
  resizeHandle.addEventListener('pointerup', endResize);
  resizeHandle.addEventListener('pointercancel', endResize);
  resizeHandle.addEventListener('lostpointercapture', endResize);
  resizeHandle.addEventListener('dblclick', resetSize);
  const menu = el('.menu');
  const more = el('[data-act="more"]');
  const answerMore = el('[data-act="answer-more"]');
  const answerMenu = el('.answer-menu');
  const messages = el('.messages');
  const input = el<HTMLTextAreaElement>('textarea');
  const submit = el<HTMLButtonElement>('.send');
  const restore = el('.restore-wrap');
  const error = el('.error');
  let reader: ReturnType<typeof createReadAloud> | undefined;
  let barTipTimer: ReturnType<typeof setTimeout> | undefined;
  let barTipTarget: HTMLElement | null = null;
  let snapshot: SelectionSnapshot | null = null;
  const judged = new Map<string, ReadingKind>();
  let judging = 0;
  let record: ReadingRecord | undefined;
  let opening: Promise<void> | null = null;
  let surfaceMode: "toolbar" | "card" = "toolbar";
  const isCard = () => surfaceMode === "card";
  const isVisible = () => !surface.hidden;
  let sending = false;
  let expectingTurn = false;
  let pageMuted = false;
  let selectionVersion = 0;
  let lastFocus: HTMLElement | null = null;
  let pageUrl = location.href;
  let renderedThread = '';
  let renderedTurns = 0;
  let activeTurnIndex = 0;
  let pendingMorph: { rect: DOMRect; radius: string } | null = null;

  function flushPendingMorph(): void {
    if (!pendingMorph || !isVisible() || !isCard()) return;
    const { rect, radius } = pendingMorph;
    pendingMorph = null;
    morphShellFrom(cardShell, rect, radius);
  }

  const answers: Array<{
    turn: HTMLElement;
    question: HTMLElement;
    node: HTMLElement;
    summary: HTMLElement;
    meta: HTMLElement;
    metaKey: string;
    detailed: boolean;
    text: string;
    words: number;
    extra?: ContextAttachment;
  }> = [];

  const deepTurns = new Set<number>();

  const drafts = new Map<string, string>();
  let typedDepth: 'fast' | 'deep' = 'fast';
  let aloudEnabled = false;

  function hideBarTip(): void {
    clearTimeout(barTipTimer);
    barTip.hidden = true;
    barTipTarget?.removeAttribute('aria-describedby');
    barTipTarget = null;
  }

  function placeBarTip(target: HTMLElement): void {
    void computePosition(target, barTip, {
      strategy: 'fixed',
      placement: 'top',
      middleware: [offset(9), flip({ padding: 8 }), shift({ padding: 8 })],
    }).then(({ x, y, placement }) => {
      if (barTipTarget !== target || barTip.hidden) return;
      const targetRect = target.getBoundingClientRect();
      const tipRect = barTip.getBoundingClientRect();
      const center = targetRect.left + targetRect.width / 2;
      barTip.style.left = `${x}px`;
      barTip.style.top = `${y}px`;
      barTip.style.setProperty('--tip-x', `${clamp(center - x, 12, Math.max(12, tipRect.width - 12))}px`);
      barTip.dataset.side = placement.startsWith('top') ? 'top' : 'bottom';
    });
  }

  function showBarTip(target: HTMLElement, immediate = false): void {
    clearTimeout(barTipTimer);
    barTipTarget?.removeAttribute('aria-describedby');
    barTipTarget = target;

    const reveal = () => {
      if (!target.isConnected || target.hidden || isCard() || !target.dataset.tip) return;
      barTip.textContent = target.dataset.tip;
      barTip.hidden = false;
      target.setAttribute('aria-describedby', 'toolbar-tip');
      placeBarTip(target);
    };

    if (immediate) reveal();
    else barTipTimer = setTimeout(reveal, 160);
  }

  let voice: { phase: 'listening' | 'transcribing' | 'thinking'; target: SelectionSnapshot; heard: string; previous: SelectionSnapshot | null } | null = null;
  const awaitingVoiceAnswer = () => !!voice && voice.phase !== 'listening';
  let companion = false;
  let speakingThread = '';
  let quiet = false;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let followTimer: ReturnType<typeof setInterval> | undefined;
  let swallowEscape = false;
  let dismissOnUp = false;
  let dismissTimer: ReturnType<typeof setTimeout> | undefined;
  let candidate: SelectionSnapshot | null = null;
  let pendingTurn: HTMLElement | null = null;
  let side: 'above' | 'below' | null = null;
  let manualPos: { left: number; top: number } | null = null;
  let manualSize: ReadingCardSize | null = null;
  let pendingCardSize: ReadingCardSize | null = null;
  let liveResizedHeight = false;
  let appliedSize: (ReadingCardSize & { fixedHeight: boolean }) | null = null;
  type PointerOrigin = { pointerId: number; startX: number; startY: number; left: number; top: number; moved: boolean };
  let gesture: (PointerOrigin & ({ kind: "drag" } | { kind: "resize"; width: number; height: number })) | null = null;
  let swallowDragClick = false;
  const highlightName = `by-your-side-reading`;

  const highlights = (CSS as typeof CSS & {
    highlights?: Map<string, unknown>;
  }).highlights;

  const HighlightClass = (globalThis as unknown as {
    Highlight?: new (...ranges: Range[]) => unknown;
  }).Highlight;

  const highlightStyle = document.createElement('style');
  const markInk = 'rgba(45, 74, 134, .18)';
  const noteInk = 'rgba(45, 74, 134, .46)';
  highlightStyle.textContent = `::highlight(${highlightName}) { background: ${markInk}; color: inherit; } ::highlight(${NOTE_HIGHLIGHT}) { text-decoration: underline; text-decoration-color: ${noteInk}; text-decoration-thickness: 2px; text-underline-offset: 4px; }`;
  document.documentElement.append(highlightStyle);

  const report = (message = '', informational = false) => {
    error.textContent = message;
    error.hidden = !message;
    error.classList.toggle('info', informational);
  };

  async function rpc(type: string, extra: Record<string, unknown> = {}): Promise<any> {
    const result = await chrome.runtime.sendMessage({ type, threadId: record?.threadId, ...extra });

    if (!result?.ok) {
      throw new Error(result?.error ?? '扩展断开了。刷新页面，再试一次。');
    }

    return result;
  }

  const rememberDraft = () => {
    if (record) {
      drafts.set(record.threadId, input.value);
    }
  };

  let stopMenuPosition: (() => void) | undefined;

  function closeMenu(): void {
    stopMenuPosition?.();
    stopMenuPosition = undefined;
    menu.hidden = true;
    answerMenu.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    answerMore.setAttribute('aria-expanded', 'false');
  }

  function openMenu(button = more, sheet = menu, trigger?: Event): void {
    closeMenu();
    sheet.dataset.instant = trigger instanceof UIEvent && trigger.detail === 0 ? '1' : '';
    sheet.dataset.side = 'bottom';
    sheet.style.transformOrigin = 'top right';
    sheet.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const origins: Record<string, string> = {
      'bottom-end': 'top right',
      'bottom-start': 'top left',
      'top-end': 'bottom right',
      'top-start': 'bottom left',
    };
    stopMenuPosition = autoUpdate(button, sheet, () => {
      void computePosition(button, sheet, {
        strategy: 'fixed',
        placement: 'bottom-end',
        middleware: [
          offset(6),
          flip({ fallbackPlacements: ['top-end', 'bottom-start', 'top-start'] }),
          shift({ padding: PLACE_MARGIN }),
          size({
            apply({ availableHeight }) {
              sheet.style.maxHeight = `${Math.max(120, availableHeight)}px`;
              sheet.style.overflowY = 'auto';
            },
          }),
        ],
      }).then(({ x, y, placement }) => {
        sheet.style.left = `${x}px`;
        sheet.style.top = `${y}px`;
        sheet.style.transformOrigin = origins[placement] ?? 'top right';
        sheet.dataset.side = placement.startsWith('top') ? 'top' : 'bottom';
      });
    });
  }

  function animate(name: 'enter' | 'morph'): void {
    surface.classList.remove('enter', 'morph');
    void surface.offsetWidth;
    surface.classList.add(name);
  }

  let cardPositionVersion = 0;

  function position(): void {
    if (!isVisible()) return;
    const version = ++cardPositionVersion;
    const margin = PLACE_MARGIN;
    link.hidden = true;

    if (manualPos) {
      surface.dataset.place = 'manual';
      if (!manualSize) surface.style.maxHeight = `${innerHeight - margin * 2}px`;
      const box = surface.getBoundingClientRect();
      manualPos.left = clamp(manualPos.left, margin, Math.max(margin, innerWidth - box.width - margin));
      manualPos.top = clamp(manualPos.top, margin, Math.max(margin, innerHeight - box.height - margin));
      surface.style.left = `${manualPos.left}px`;
      surface.style.top = `${manualPos.top}px`;
      return;
    }

    const anchor = voice?.target ?? snapshot;

    if (!anchor) {
      const box = surface.getBoundingClientRect();
      surface.style.left = `${clamp(box.left, margin, Math.max(margin, innerWidth - box.width - margin))}px`;
      surface.style.top = `${clamp(box.top, margin, Math.max(margin, innerHeight - box.height - margin))}px`;
      return;
    }

    const live = anchor.range?.startContainer.isConnected ? anchor.range : null;
    const r = live ? live.getBoundingClientRect() : anchor.rect;
    const lines = live ? [...live.getClientRects()].filter(line => line.width > 0 && line.height > 0) : [];
    const first = lines[0] ?? r;
    const last = lines.at(-1) ?? r;
    const reference = { getBoundingClientRect: () => r, getClientRects: () => lines.length ? lines : [r] };

    if (!isCard() || (!record?.turns.length && !awaitingVoiceAnswer() && !expectingTurn)) {
      if (!manualSize) surface.style.maxHeight = '';
      const box = surface.getBoundingClientRect();
      const above = first.top - LENS_GAP - box.height >= margin;
      void computePosition(reference, surface, {
        strategy: 'fixed',
        placement: above ? 'top' : 'bottom',
        middleware: [inline(), offset(LENS_GAP), shift({ padding: margin, crossAxis: true })],
      }).then(({ x, y }) => {
        if (version !== cardPositionVersion) return;
        const line = above ? first : last;
        const center = line.left + line.width / 2;
        surface.style.left = `${x}px`;
        surface.style.top = `${y}px`;
        surface.dataset.place = 'lens';
        surface.style.setProperty('--origin', `${clamp(center - x, 18, box.width - 18)}px ${above ? 'bottom' : 'top'}`);
        flushPendingMorph();
      });
      return;
    }

    if (r.bottom < 0 || r.top > innerHeight) {
      if (!manualSize) surface.style.maxHeight = `${Math.min(innerHeight - margin * 2, 540)}px`;
      const box = surface.getBoundingClientRect();
      surface.dataset.place = 'dock';
      surface.style.left = `${innerWidth - box.width - margin}px`;
      surface.style.top = `${margin}px`;
      surface.style.setProperty('--origin', 'right top');
      flushPendingMorph();
      return;
    }

    const block = contentBlockOf(anchor.range);
    const blockRect = block?.getBoundingClientRect();
    const cardWidth = surface.getBoundingClientRect().width || CARD_WIDTH;
    const roomy = !!blockRect && innerWidth - blockRect.right >= cardWidth + BESIDE_GAP + margin;
    const besideRegion = roomy && block && blockRect ? {
      left: blockRect.right + 1,
      right: innerWidth - 1,
      top: Math.max(0, Math.min(blockRect.top, r.top)),
      bottom: Math.min(innerHeight, Math.max(blockRect.bottom, r.top + Math.min(540, innerHeight - margin * 2))),
    } : null;
    const beside = !!besideRegion && !!block && gutterBlank(host, block, besideRegion);
    const room = { above: r.top - margin - 8, below: innerHeight - r.bottom - margin - 8 };
    side ??= room.below >= 220 || room.below >= room.above ? 'below' : 'above';
    if (!manualSize) {
      const cap = beside ? innerHeight - margin * 2 : Math.max(220, room[side]);
      surface.style.maxHeight = `${Math.min(innerHeight - margin * 2, cap)}px`;
    }
    const box = surface.getBoundingClientRect();

    if (beside && blockRect) {
      const top = clamp(first.top - 6, margin, innerHeight - box.height - margin);
      surface.style.left = `${blockRect.right + BESIDE_GAP}px`;
      surface.style.top = `${top}px`;
      surface.style.setProperty('--origin', 'left top');
      surface.dataset.place = 'beside';
      const lineY = first.top + first.height / 2;

      if (lineY > top + LINK_INSET && lineY < top + box.height - LINK_INSET) {
        link.hidden = false;
        link.style.left = `${blockRect.right + LINK_INSET}px`;
        link.style.top = `${lineY}px`;
        link.style.width = `${BESIDE_GAP - LINK_INSET}px`;
      }
      flushPendingMorph();
      return;
    }

    surface.dataset.place = 'float';
    void computePosition(reference, surface, {
      strategy: 'fixed',
      placement: side === 'below' ? 'bottom' : 'top',
      middleware: [
        inline(),
        offset(LENS_GAP),
        flip({ fallbackPlacements: [side === 'below' ? 'top' : 'bottom'] }),
        shift({ padding: margin }),
        size({
          apply({ availableHeight }) {
            if (version !== cardPositionVersion || manualSize) return;
            surface.style.maxHeight = `${Math.min(innerHeight - margin * 2, Math.max(220, availableHeight))}px`;
          },
        }),
      ],
    }).then(({ x, y, placement }) => {
      if (version !== cardPositionVersion) return;
      side = placement.startsWith('top') ? 'above' : 'below';
      const height = surface.getBoundingClientRect().height;
      surface.style.left = `${x}px`;
      surface.style.top = `${clamp(y, margin, Math.max(margin, innerHeight - height - margin))}px`;
      surface.style.setProperty('--origin', side === 'above' ? 'bottom center' : 'top center');
      flushPendingMorph();
    });
  }

  function applyManualSize(): void {
    if (!isCard() || !manualSize) {
      if (!appliedSize) return;

      appliedSize = null;
      surface.classList.remove('resized');
      surface.style.removeProperty('width');
      surface.style.removeProperty('height');
      surface.style.removeProperty('max-height');

      return;
    }

    const margin = PLACE_MARGIN;
    const maxWidth = Math.max(200, innerWidth - margin * 2);
    const maxHeight = Math.max(160, innerHeight - margin * 2);
    const width = clamp(manualSize.width, Math.min(CARD_MIN_WIDTH, maxWidth), maxWidth);
    const height = clamp(manualSize.height, Math.min(CARD_MIN_HEIGHT, maxHeight), maxHeight);
    const fixedHeight = liveResizedHeight;

    if (appliedSize?.width === width && appliedSize.height === height && appliedSize.fixedHeight === fixedHeight) return;

    appliedSize = { width, height, fixedHeight };
    surface.classList.add('resized');
    surface.style.width = `${width}px`;

    if (fixedHeight) {
      surface.style.height = `${height}px`;
      surface.style.maxHeight = 'none';
    }
    else {
      surface.style.removeProperty('height');
      surface.style.maxHeight = `${height}px`;
    }
  }

  function highlight(): void {
    const active = voice?.target ?? snapshot;
    const range = active?.range;

    if (range && HighlightClass) {
      highlights?.set(highlightName, new HighlightClass(range));
    }
  }

  function show(keyboard = false): void {
    surface.hidden = false;
    restore.hidden = true;

    if (!keyboard) animate('enter');
    position();
  }

  function hide(): void {
    clearTimeout(judging);
    const restoreFocus = Boolean(root.activeElement);
    const shown = isVisible() && isCard();
    const fromRect = shown ? cardShell.getBoundingClientRect() : null;
    rememberDraft();
    hideBarTip();
    closeMenu();
    cardPositionVersion++;
    pendingMorph = null;
    expectingTurn = false;
    surface.hidden = true;
    link.hidden = true;
    const kept = shown && !!record && !record.turns.some(turn => CONTEXT_ACTIONS.some(action => action.attach && action.question === turn.question)) && notes.keep(record, snapshot?.range ?? null);
    if (shown) {
      restore.hidden = kept || !record?.turns.length;
    }
    if (fromRect) {
      const targetRect = kept && record ? notes.rectOf(record.threadId) : (!restore.hidden ? el('.restore-orb').getBoundingClientRect() : null);
      if (targetRect) morphGhost(root, fromRect, targetRect, kept ? '12px' : '999px');
    }
    highlights?.delete(highlightName);
    candidate = null;
    dismissOnUp = false;
    liveResizedHeight = false;

    if (voice?.phase !== 'listening') endCompanion();

    if (restoreFocus && lastFocus?.isConnected) {
      lastFocus.focus({ preventScroll: true });
    }
  }

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0 || !isCard() || gesture || (event.target as Element).closest('.head-acts button')) return;

    const box = surface.getBoundingClientRect();
    gesture = { kind: "drag", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: box.left, top: box.top, moved: false };
    if (!(event.target as Element).closest('button')) {
      surface.classList.add('dragging');
      surface.classList.remove('glide', 'receding');
      head.setPointerCapture(event.pointerId);
      event.preventDefault();
    }
    window.addEventListener('pointermove', moveDrag, true);
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', endDrag, true);
  }

  function moveDrag(event: PointerEvent): void {
    if (gesture?.kind !== "drag" || event.pointerId !== gesture.pointerId) return;

    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;

    if (!gesture.moved && Math.abs(dx) + Math.abs(dy) < 3) return;

    if (!gesture.moved) {
      gesture.moved = true;
      surface.classList.add('dragging');
      surface.classList.remove('glide', 'receding');
      try { head.setPointerCapture(event.pointerId); } catch {  }
    }
    manualPos = { left: gesture.left + dx, top: gesture.top + dy };
    position();
  }

  function endDrag(event: PointerEvent): void {
    if (gesture?.kind !== "drag" || event.pointerId !== gesture.pointerId) return;

    const moved = gesture.moved;
    gesture = null;
    surface.classList.remove('dragging');
    window.removeEventListener('pointermove', moveDrag, true);
    window.removeEventListener('pointerup', endDrag, true);
    window.removeEventListener('pointercancel', endDrag, true);
    if (moved) {
      swallowDragClick = true;
      setTimeout(() => { swallowDragClick = false; }, 0);
    }
  }

  function startResize(event: PointerEvent): void {
    if (event.button !== 0 || !isCard() || gesture) return;

    const box = surface.getBoundingClientRect();
    gesture = { kind: "resize", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: box.left, top: box.top, width: box.width, height: box.height, moved: false };
    surface.classList.remove('glide', 'receding');
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveResize(event: PointerEvent): void {
    if (gesture?.kind !== "resize" || event.pointerId !== gesture.pointerId) return;

    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;

    if (!gesture.moved && Math.abs(dx) + Math.abs(dy) < 3) return;

    gesture.moved = true;
    liveResizedHeight = true;
    manualPos ??= { left: gesture.left, top: gesture.top };
    const margin = PLACE_MARGIN;
    const maxWidth = Math.max(200, innerWidth - margin * 2);
    const maxHeight = Math.max(160, innerHeight - margin * 2);
    manualSize = {
      width: clamp(gesture.width + dx, Math.min(CARD_MIN_WIDTH, maxWidth), maxWidth),
      height: clamp(gesture.height + dy, Math.min(CARD_MIN_HEIGHT, maxHeight), maxHeight),
    };
    applyManualSize();
    position();
  }

  function endResize(event: PointerEvent): void {
    if (gesture?.kind !== "resize" || event.pointerId !== gesture.pointerId) return;

    const moved = gesture.moved;
    gesture = null;

    if (moved && manualSize) {
      pendingCardSize = null;
      void chrome.storage.local.set({ [READING_CARD_SIZE_KEY]: manualSize }).catch(() => {  });
    }
    else if (pendingCardSize) {
      manualSize = pendingCardSize;
      pendingCardSize = null;
      applyManualSize();
      position();
    }
  }

  function resetSize(event: MouseEvent): void {
    event.preventDefault();
    manualSize = null;
    liveResizedHeight = false;
    if (gesture?.kind === "resize") gesture = null;
    applyManualSize();
    void chrome.storage.local.remove(READING_CARD_SIZE_KEY).catch(() => {  });
    position();
  }

  let renderedReceipt = '';

  function update(next: ReadingRecord): void {
    if (record?.threadId === next.threadId && record.updatedAt > next.updatedAt) {
      return;
    }

    record = next;

    if (next.handoffError) {
      report(plainError(next.handoffError, '没能转到侧栏，请再试一次。'));
    }
    else if (next.transferredConversationId) {
      report();
    }

    if (isCard()) {
      render();
      const turn = next.turns.at(-1);
      const key = `${next.requestId}:${turn?.state}:${turn?.answer}`;
      if (turn && next.requestId && !readingBusy(next) && key !== renderedReceipt) {
        renderedReceipt = key;
        void rpc('reading_rendered', { requestId: next.requestId, text: answers.at(-1)?.node.innerText ?? '' }).catch(() => { renderedReceipt = ''; });
      }
    }
  }

  const named = (question: string) => [...PROMPTS, ...CONTEXT_ACTIONS].find(prompt => prompt.question === question)?.label;
  const questionLabel = (question: string) => question === EXPLAIN_PROMPT ? '解释这段文字' : named(question) ?? question;
  const preset = (question: string) => question === EXPLAIN_PROMPT || named(question) !== undefined;
  const actionName = (question: string) => question === EXPLAIN_PROMPT ? '解释' : named(question) ?? '问这段';

  function metaButton(label: string, act: string, turn: number): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.act = act;
    button.dataset.turn = String(turn);
    button.textContent = label;

    return button;
  }

  function render(): void {
    const turns = record?.turns ?? [];
    if (turns.length > 0) expectingTurn = false;
    const waiting = awaitingVoiceAnswer();
    const answering = isCard() && (turns.length > 0 || waiting || expectingTurn);
    const composing = isCard() && !answering;
    if (isCard()) hideBarTip();
    surface.classList.toggle('expanded', isCard());
    surface.classList.toggle('composing', composing);
    applyManualSize();
    el('.bar').hidden = isCard();
    el('.head').hidden = !isCard();
    const hasAnswer = turns.some(turn => turn.answer.trim());
    el('[data-act="handoff"]').hidden = !hasAnswer;
    el('[data-act="read-selection"]').hidden = !aloudEnabled;
    messages.hidden = !answering;
    surface.classList.toggle('live', turns.some(turn => turn.state === 'pending' || turn.state === 'streaming') || waiting);
    el('.chips').hidden = !composing;
    const fitting = isCard() || !snapshot ? undefined : CONTEXT_ACTIONS.find(action => action.fits(snapshot!.source.text, judged.get(snapshot!.source.text) ?? 'none'));
    const ctx = el('.ctx');
    ctx.hidden = !fitting;
    el('.bar').classList.toggle('has-ctx', !!fitting);

    if (fitting && ctx.dataset.ask !== fitting.question) {
      ctx.dataset.ask = fitting.question;
      ctx.textContent = fitting.label;
    }

    if (!isCard()) {
      el('[data-act="copy"]').hidden = true;
      el('[data-act="speak"]').hidden = true;
      answerMore.hidden = true;
      el('.composer').hidden = true;
      syncCandidateBar(candidateBar, null);
      deckBack.hidden = true;
      deckWrap.style.setProperty('--deck-pad', '0px');
      position();

      return;
    }

    const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 36;

    if (renderedThread !== record?.threadId || renderedTurns > turns.length) {
      messages.replaceChildren();
      answers.length = 0;
      deepTurns.clear();
      renderedThread = record?.threadId ?? '';
      renderedTurns = 0;
      activeTurnIndex = Math.max(0, turns.length - 1);
    }
    if (turns.length > renderedTurns) {
      activeTurnIndex = turns.length - 1;
    }
    activeTurnIndex = clamp(activeTurnIndex, 0, Math.max(0, turns.length - 1));

    const corrected = record?.correctedTurns ?? [];
    const lastIndex = turns.length - 1;
    const sources = turns.map((_, index) => sourceOf(index));
    const waitingSource = waiting ? voice!.target.source.text : undefined;
    const several = turns.some(turn => !!turn.source) || new Set([...sources, ...(waitingSource ? [waitingSource] : [])]).size > 1;

    for (const [index, turn] of turns.entries()) {
      if (!answers[index]) {
        const wrapper = document.createElement('article');
        wrapper.className = 'turn';
        const question = document.createElement('div');
        question.className = 'question';
        const node = document.createElement('div');
        node.className = 'answer';
        node.id = `reading-answer-${index}`;
        const summary = document.createElement('div');
        summary.className = 'answer-summary';
        const meta = document.createElement('div');
        meta.className = 'meta';
        wrapper.append(question, summary, node, meta);
        const extra = CONTEXT_ACTIONS.find(action => action.question === turn.question)?.attach?.({ text: sourceOf(index), title: record!.source.title, url: record!.source.url }) ?? undefined;
        if (extra) wrapper.insertBefore(extra.element, summary);
        messages.append(wrapper);
        answers.push({ turn: wrapper, question, node, summary, meta, metaKey: '', detailed: true, text: '', words: 0, extra });
      }

      const item = answers[index]!;
      item.turn.dataset.inactive = index === activeTurnIndex && !waiting ? '0' : '1';
      const fixed = corrected.includes(index);
      item.question.replaceChildren(...turn.spoken ? [icon(Mic, { 'aria-label': '说的' })] : [], questionLabel(turn.question));
      item.question.hidden = index === 0 && preset(turn.question) && !corrected.includes(index);

      if (fixed) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = ' · 已按新要求回答';
        item.question.append(tag);
      }

      const interrupted = turn.state === 'stopped' && corrected.includes(index + 1);

      if (item.text !== turn.answer) {
        const next = document.createElement('div');
        next.innerHTML = withReadableTables(sanitizeAnswerHtml(renderMarkdownHtml(turn.answer), { images: false }));

        for (const anchor of next.querySelectorAll('a')) {
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
        }

        unwrapAll(item.node.querySelectorAll('.fresh, .lead'));
        patchChildren(item.node, [...next.childNodes]);
        item.text = turn.answer;
        const live = turn.state === 'pending' || turn.state === 'streaming';
        item.words = live ? fadeNewWords(item.node, item.words) : 0;
      }

      item.node.classList.toggle('thinking', (turn.state === 'pending' || turn.state === 'streaming') && !turn.answer.trim());

      const first = [...item.node.children].find(child => !/^H[1-6]$/.test(child.tagName) && child.textContent?.trim()) ?? item.node.firstElementChild;
      const summaryText = (first?.textContent ?? item.node.textContent ?? '').trim();
      const sentenceEnd = summaryText.search(/[。！？]|[!?](?=\s|$)|(?<!\b(?:Dr|Mrs?|Ms|Prof|Sr|Jr|e\.g|i\.e|[A-Z]))\.(?=\s|$)/iu);
      const summaryLimit = sentenceEnd >= 0 && sentenceEnd < 100 ? sentenceEnd + 1 : 100;
      const hasMoreText = summaryText.length > summaryLimit;
      const done = turn.state === 'done';
      const hasDetails = done && (item.node.childElementCount > 1 || hasMoreText || Boolean(first && first.tagName !== 'P'));
      if (first?.tagName === 'P' && sentenceEnd >= 0 && sentenceEnd < 100 && (hasMoreText || item.node.childElementCount > 1) && !first.querySelector('.lead')) markLead(first, sentenceEnd + 1);
      item.summary.textContent = summaryText.slice(0, summaryLimit) + (hasMoreText && summaryLimit === 100 ? '…' : '');
      item.summary.hidden = !hasDetails || item.detailed;
      item.node.hidden = hasDetails && !item.detailed;

      if (item.extra?.settle) {
        item.node.hidden = true;
        item.summary.hidden = true;
        item.extra.settle(turn.state === 'done' ? turn.answer : turn.state === 'error' || turn.state === 'stopped' ? '' : null);
      }

      const deep = deepTurns.has(index) || (index === lastIndex && record?.depth === 'deep');
      const retries = index === lastIndex ? record?.retryCount : undefined;
      const metaKey = [retries, turn.state, turn.error ?? '', turn.agent ?? '', turn.step ?? '', hasDetails, item.detailed, interrupted, deep, index === lastIndex, sending].join('|');

      if (metaKey !== item.metaKey) {
        item.metaKey = metaKey;
        const parts: Node[] = [];
        const say = (text: string, error = false) => {
          const span = document.createElement('span');
          span.className = error ? 'status err' : 'status';
          span.setAttribute('role', 'status');
          span.textContent = text;
          parts.push(span);
        };

        if (turn.agent && (turn.state === 'pending' || turn.state === 'streaming')) say(`助手在做：${turn.step ?? '交给助手'}`);
        else if (turn.state === 'pending' || turn.state === 'streaming') say(retries ? '正在重试…' : '正在回答…');
        else if (turn.state === 'error') {
          const error = turn.error ?? '回答没有完成，可以重试。';
          say(retries ? `第 ${retries} 次重试失败，${error}` : error, true);
        }
        else if (interrupted) say('已停在这里，按新要求接着答');
        else if (turn.state === 'stopped') say('已中止，内容已保留');

        if (index === lastIndex && (turn.state === 'error' || turn.state === 'stopped')) parts.push(metaButton('重试', 'retry', index));

        item.meta.replaceChildren(...parts);
      }
      if (index === activeTurnIndex) {
        syncAnswerMenu(answerMenu, answerMore, item.extra?.chart, { index, detailed: item.detailed, hasDetails, done, deep, sending });
        if (item.extra?.settle) answerMore.hidden = true;
      }
    }

    const isEventOnly = Boolean(answers[activeTurnIndex]?.extra?.settle);
    el('[data-act="copy"]').hidden = !hasAnswer || isEventOnly;
    el('[data-act="speak"]').hidden = !hasAnswer || !aloudEnabled || isEventOnly;
    if (isEventOnly || !turns.length) answerMore.hidden = true;
    el('.composer').hidden = isEventOnly;
    syncCandidateBar(candidateBar, isEventOnly ? null : candidate);

    renderedTurns = turns.length;
    renderWaitingTurn(several && waitingSource !== sources.at(-1) ? waitingSource! : '');
    renderDeckBack(deckBack, deckWrap, turns, activeTurnIndex, actionName, preset, sourceOf);

    if (atBottom) {
      messages.scrollTop = messages.scrollHeight;
    }

    const shownTurn = turns[activeTurnIndex] ?? turns.at(-1);
    const shownQuestion = shownTurn?.question ?? '';
    el('.title').textContent = actionName(shownQuestion);
    const anchorQuote = (turns.length ? sourceOf(activeTurnIndex) : snapshot?.source.text ?? '').replace(/\s+/g, ' ').trim();
    el('.anchor-quote').textContent = anchorQuote;
    const anchorPill = el<HTMLButtonElement>('.anchor-pill');
    anchorPill.dataset.turn = String(activeTurnIndex);
    anchorPill.title = anchorQuote ? `点击定位回原文：${anchorQuote.slice(0, 120)}` : '点击定位回原文';
    const turnCount = el('.turn-count');
    turnCount.hidden = turns.length <= 1;
    turnCount.textContent = `${activeTurnIndex + 1}/${turns.length}`;
    const busy = readingBusy(record);
    const stops = busy && !input.value.trim();
    const label = stops ? '停止回答' : busy ? '停止这条回答，按新问题重新回答' : '发送问题';
    submit.replaceChildren(icon(stops ? Square : ArrowUp));
    submit.setAttribute('aria-label', label);
    submit.title = label;
    submit.disabled = sending || (!busy && !input.value.trim());
    input.placeholder = candidate ? '基于另选的原文继续提问…' : turns.length ? '继续提问…' : '输入问题…';
    const handoff = el<HTMLButtonElement>('[data-act="handoff"]');
    handoff.disabled = busy || sending;
    const handoffLabel = record?.transferredConversationId ? '回侧栏' : '侧栏';
    handoff.replaceChildren(icon(PanelRight), document.createTextNode(handoffLabel));
    handoff.setAttribute('aria-label', handoffLabel);
    handoff.title = record?.transferredConversationId ? '回到侧栏会话' : '带上下文去侧栏继续聊天';
    const depth = el<HTMLButtonElement>('.depth');
    depth.textContent = typedDepth === 'deep' ? '深度回答' : '快速回答';
    depth.setAttribute('aria-pressed', String(typedDepth === 'deep'));
    depth.title = typedDepth === 'deep' ? '现在用深度回答，点一下换回快速回答' : '现在用快速回答，点一下换成深度回答';
    position();
    pushPointer();
  }

  function flash(button: HTMLElement): void {
    const glyph = button.querySelector('svg');

    if (!glyph) return;
    glyph.replaceWith(icon(Check));
    button.dataset.copied = '1';
    button.setAttribute('aria-label', '已复制');
    setTimeout(() => {
      button.querySelector('svg')?.replaceWith(icon(Copy));
      delete button.dataset.copied;
      button.setAttribute('aria-label', '复制');
    }, 1200);
  }

  function revealSource(node: Node | null | undefined): void {
    const element = node instanceof Element ? node : node?.parentElement;

    if (!element) return;
    const rect = element.getBoundingClientRect();
    const far = rect.bottom < -innerHeight || rect.top > innerHeight * 2;
    element.scrollIntoView({ block: 'center', behavior: far ? 'auto' : 'smooth' });
  }

  function sourceOf(index: number): string {
    const turns = record?.turns ?? [];

    for (let i = index; i >= 0; i--) {
      const own = turns[i]?.source;

      if (own) return own.text;
    }

    return record?.source.text ?? '';
  }

  function setSourceQuote(turn: HTMLElement, text: string): void {
    let quote = turn.querySelector<HTMLElement>(':scope > .source');

    if (!text) {
      quote?.remove();

      return;
    }

    if (!quote) {
      quote = document.createElement('div');
      quote.className = 'source';
      turn.prepend(quote);
    }

    quote.textContent = text;
    quote.title = text.slice(0, 400);
  }

  function renderWaitingTurn(sourceText: string): void {
    if (!voice || voice.phase === 'listening') {
      pendingTurn?.remove();
      pendingTurn = null;

      return;
    }

    if (!pendingTurn) {
      pendingTurn = document.createElement('article');
      pendingTurn.className = 'turn voice-pending';
      pendingTurn.innerHTML = '<div class="question"></div><div class="meta"><span class="status" role="status"></span></div>';
    }

    setSourceQuote(pendingTurn, sourceText);
    pendingTurn.querySelector('.question')!.replaceChildren(icon(Mic, { 'aria-label': '说的' }), voice.heard || '听写中…');
    pendingTurn.querySelector('.status')!.textContent = voice.phase === 'thinking' ? '正在回答…' : '正在听写…';

    if (pendingTurn.parentElement !== messages || pendingTurn !== messages.lastElementChild) messages.append(pendingTurn);
  }

  function openReading(keyboard = false, immediate = false, viaVoice = false): Promise<void> {
    if (!snapshot) {
      return Promise.resolve();
    }

    const fromRect = !viaVoice && isVisible() && !isCard() ? surface.getBoundingClientRect() : null;
    const version = selectionVersion;
    const source = snapshot.source;
    rememberDraft();
    closeMenu();
    report();
    record = undefined;
    surfaceMode = "card";
    expectingTurn = immediate;
    pendingMorph = fromRect ? { rect: fromRect, radius: '999px' } : null;
    side = null;
    manualPos = null;
    gesture = null;
    if (!viaVoice) {
      lastFocus = document.activeElement instanceof HTMLElement && !host.contains(document.activeElement) ? document.activeElement : lastFocus;
      input.value = '';
    }
    render();

    if (!fromRect) {
      if (isVisible()) animate('morph');
      else show(keyboard);
    } else {
      surface.hidden = false;
      restore.hidden = true;
      position();
    }
    if (viaVoice) growFromCursor();
    highlight();
    if (!viaVoice) input.focus({ preventScroll: true });

    const pending = rpc('reading_open', { source }).then(result => {
      if (version !== selectionVersion) {
        return;
      }

      record = result.record;
      const draft = viaVoice ? undefined : drafts.get(record!.threadId);

      if (draft && !input.value) input.value = draft;
      render();
    });

    const tracked: Promise<void> = pending.finally(() => {
      if (opening === tracked) opening = null;
    });
    opening = tracked;

    return tracked;
  }

  function voiceTarget(): { selection?: string; asked?: string; source?: { text: string; surrounding: string; location?: string; truncated?: boolean } } {
    const card = isVisible() && isCard() && record?.turns.length ? record : undefined;
    const target = voice?.target ?? selectionSnapshot() ?? (card ? snapshot : null);

    if (!target) return {};
    const asked = card?.turns.at(-1)?.question;

    return { selection: target.source.text, source: { text: target.source.text, surrounding: target.source.surrounding, location: target.source.location, truncated: target.source.truncated }, ...(asked ? { asked: questionLabel(asked) } : {}) };
  }

  async function voiceAsk(question: string): Promise<void> {
    const exchange = voice;
    const target = exchange?.target ?? selectionSnapshot();

    const stale = () => exchange ? voice !== exchange || exchange.phase === 'listening' : !!voice;

    if (stale()) throw new Error('又按住说话了。');

    try {
      if (opening) await opening.catch(() => {});

      if (!(isVisible() && isCard() && record)) {
        if (!target) throw new Error('没有选中的文字。');
        snapshot = target;
        selectionVersion++;
        await voiceOpen();
      }

      if (stale()) throw new Error('又按住说话了。');

      let accepted = false;
      await send(question, false, true, 'fast', true, target?.source, () => {
        accepted = true;
        if (voice === exchange) voice = null;
      });

      if (!accepted || record?.turns.at(-1)?.question !== question) throw new Error('没能交给阅读卡。');
    } finally {
      if (exchange && voice === exchange && exchange.phase !== 'listening') retract();
    }
  }

  function voiceOpen(): Promise<void> {
    return openReading(false, false, true);
  }

  function growFromCursor(): void {
    const tip = window.__sideagent?.cursorState?.();

    if (!tip || tip.hidden) return;
    const box = surface.getBoundingClientRect();
    surface.style.setProperty('--origin', `${Math.round(clamp(tip.x - box.left, 0, box.width))}px ${Math.round(clamp(tip.y - box.top, 0, box.height))}px`);
  }

  function pointerPoint(): { x: number; y: number } | null {
    const range = (voice?.target ?? snapshot)?.range;
    const live = range?.startContainer.isConnected && !range.collapsed ? range : null;
    const last = live ? [...live.getClientRects()].filter(line => line.width > 0 && line.height > 0).at(-1) : undefined;

    if (last && last.bottom > 0 && last.top < innerHeight && last.right > 0 && last.left < innerWidth) {
      return { x: Math.round(Math.min(last.right + 3, innerWidth - 12)), y: Math.round(last.bottom - 3) };
    }

    if (isVisible() && isCard()) {
      const box = surface.getBoundingClientRect();

      return { x: Math.round(Math.max(8, box.left - 4)), y: Math.round(box.top + 10) };
    }

    return null;
  }

  type CompanionPhase = 'listening' | 'transcribing' | 'thinking' | 'answering' | 'speaking' | 'idle';

  function companionPhase(): CompanionPhase | null {
    if (!companion) return null;

    if (voice) return voice.phase;

    if (record && speakingThread === record.threadId) return 'speaking';
    const last = record?.turns.at(-1);

    if (last?.state === 'pending') return 'thinking';

    return last?.state === 'streaming' ? 'answering' : 'idle';
  }

  function pushPointer(fly = false): void {
    if (!companion) return;
    const phase = companionPhase();
    const said = phase === 'listening' || phase === 'transcribing' || phase === 'thinking' || phase === 'speaking' ? phase : null;
    const card = isVisible() && isCard() ? surface.getBoundingClientRect() : null;
    window.__sideagent?.cursor?.companion?.({ point: pointerPoint(), voice: said, fly, quiet, ...(card ? { avoid: { x: card.x, y: card.y, width: card.width, height: card.height } } : {}) });
  }

  function syncPointerTimer(): void {
    clearInterval(followTimer);
    if (companion && !document.hidden) followTimer = setInterval(() => pushPointer(), 300);
  }
  document.addEventListener('visibilitychange', syncPointerTimer, { signal });

  function endCompanion(): void {
    if (!companion) return;
    companion = false;
    voice = null;
    quiet = false;
    clearInterval(followTimer);
    surface.classList.remove('receding');

    if (speakingThread) {
      speakingThread = '';
      void tell({ type: 'ptt_capsule_action', action: 'hush' } satisfies PttCapsuleAction);
    }

    window.__sideagent?.cursor?.companion?.(null);
  }

  function companionStart(): boolean {
    if (retired()) return false;
    const live = selectionSnapshot();
    const card = isVisible() && isCard() && !!record?.turns.length;
    const target = live ?? (card ? snapshot : null);

    if (!target) return false;
    voice = { phase: 'listening', target, heard: '', previous: card ? snapshot : null };
    companion = true;
    closeMenu();

    if (isVisible() && !isCard()) {
      surface.hidden = true;
    }

    if (card && !sameSelection(target, snapshot)) {
      side = null;
      glide();
      position();
    }

    highlight();
    pushPointer(true);
    syncPointerTimer();

    return true;
  }

  function companionStop(): boolean {
    if (voice?.phase !== 'listening') return false;
    voice.phase = 'transcribing';
    const target = voice.target;
    const onCard = isVisible() && isCard() && !!record?.turns.length;
    const moved = !sameSelection(target, snapshot);
    selectionVersion++;
    snapshot = target;

    if (onCard) {
      if (moved) {
        side = null;
        glide();
      }

      render();
    }
    else void voiceOpen().catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));
    pushPointer();

    return true;
  }

  function companionCancel(): void {
    if (voice?.phase !== 'listening') return;
    swallowEscape = true;
    setTimeout(() => { swallowEscape = false; }, 0);
    retract();
  }

  function retract(): void {
    if (!voice) return;
    const previous = voice.previous;
    voice = null;

    if (!(isVisible() && isCard() && record?.turns.length)) {
      hide();

      return;
    }

    if (previous && !sameSelection(previous, snapshot)) snapshot = previous;
    side = null;
    glide();

    render();
    highlight();
    pushPointer(true);
  }

  function glide(): void {
    surface.classList.add('glide');
    setTimeout(() => surface.classList.remove('glide'), 320);
  }

  function recede(): void {
    if (!isVisible() || !isCard()) return;
    quiet = true;
    if (!manualPos) surface.classList.toggle('receding', surface.dataset.place !== 'beside');
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      quiet = false;
      surface.classList.remove('receding');
      pushPointer();
    }, 600);
  }

  async function send(question: string, retry = false, correction = false, depth: 'fast' | 'deep' = 'fast', spoken = false, source?: ReadingSource, accepted?: () => void): Promise<void> {
    if (opening) await opening.catch(() => {});

    if (!record || sending || !question.trim()) {
      return;
    }

    const threadId = record.threadId;
    sending = true;
    report();
    render();

    try {
      const result = await rpc('reading_send', { question, retry, correction, depth, spoken, ...(source ? { source: { text: source.text, surrounding: source.surrounding, location: source.location, truncated: source.truncated } } : {}) });

      if (record?.threadId !== threadId) {
        return;
      }

      accepted?.();
      update(result.record);
      const index = (record?.turns.length ?? 1) - 1;

      if (depth === 'deep') deepTurns.add(index);
      else deepTurns.delete(index);

      if (!spoken && record?.turns.at(-1)?.state !== 'error') {
        input.value = '';
        rememberDraft();
      }
    }
    catch (err) {
      report(plainError(err, '这一步没有成功，请再试一次。'));
    }
    finally {
      sending = false;
      render();
    }
  }

  async function inPage(question: string): Promise<boolean> {
    const target = snapshot;

    if (!target?.range || !notes.fits(target.range)) return false;
    const opened = await rpc('reading_open', { source: target.source });

    if (!notes.reveal(opened.record.threadId, question)) {
      const sent = await rpc('reading_send', { threadId: opened.record.threadId, question, depth: 'fast' });

      if (!notes.keep(sent.record, target.range)) return false;
    }

    selectionVersion++;
    snapshot = null;
    hide();
    getSelection()?.removeAllRanges();

    return true;
  }

  async function wake(kept: ReadingRecord, range: Range, originRect?: DOMRect): Promise<void> {
    if (isVisible()) hide();
    const threadId = kept.threadId;
    const restored = await rpc('reading_get', { threadId }).catch(() => null);

    if (!restored?.record) {
      selectionVersion++;
      snapshot = { source: kept.source, range, rect: range.getBoundingClientRect() };
      pendingMorph = originRect ? { rect: originRect, radius: '12px' } : null;
      await openReading();

      return;
    }

    record = restored.record;
    const latest = [...record!.turns].reverse().find(turn => turn.source)?.source;
    selectionVersion++;
    snapshot = { source: latest ? { ...record!.source, ...latest } : record!.source, range, rect: range.getBoundingClientRect() };
    surfaceMode = "card";
    pendingMorph = originRect ? { rect: originRect, radius: '12px' } : null;
    side = null;
    manualPos = null;
    notes.sleep(threadId);
    render();
    surface.hidden = false;
    restore.hidden = true;
    position();
    highlight();
  }

  function typed(question: string, depth: 'fast' | 'deep' = typedDepth): Promise<void> {
    const next = candidate;

    if (!next || !question.trim()) return send(question, false, readingBusy(record), depth);
    return send(question, false, readingBusy(record), depth, false, next.source, () => {
      if (candidate === next) candidate = null;
      snapshot = next;
      side = null;
      glide();
      highlight();
    });
  }

  bar.addEventListener('pointerover', event => {
    const button = (event.target as Element).closest<HTMLElement>('[data-tip]');
    const related = event.relatedTarget;

    if (!button || (related instanceof Node && button.contains(related))) return;
    showBarTip(button);
  });
  bar.addEventListener('pointerout', event => {
    const button = (event.target as Element).closest<HTMLElement>('[data-tip]');
    const related = event.relatedTarget;

    if (!button || (related instanceof Node && button.contains(related))) return;
    hideBarTip();
  });
  bar.addEventListener('focusin', event => {
    const button = (event.target as Element).closest<HTMLElement>('[data-tip]');

    if (button) showBarTip(button, true);
  });
  bar.addEventListener('focusout', hideBarTip);

  async function transferSelection(draft?: string): Promise<void> {
    const source = snapshot?.source ?? record?.source;

    if (!source) throw new Error('先选中一段文字。');
    await rpc('ASK_SELECTION_TO_PANEL', draft ? { text: source.text, draft } : { text: source.text });
    hide();
  }

  root.addEventListener('click', event => {
    if (swallowDragClick) return;
    const target = (event.target as Element).closest<HTMLElement>('[data-act],[data-ask],[data-prompt]');

    if (!target) {
      return;
    }

    hideBarTip();
    const action = target.dataset.act;
    const quick = action === 'explain' ? EXPLAIN_PROMPT : target.dataset.ask ?? PROMPTS.find(prompt => prompt.id === target.dataset.prompt)?.question;
    void (async () => {
      report();

      if (quick) {
        closeMenu();

        if (!isCard() && isReadingTranslation(quick) && await inPage(quick)) return;

        if (!isCard()) await openReading(false, true);
        await typed(quick, 'fast');
      }
      else if (action === 'ask') {
        await openReading();
      }
      else if (action === 'more') {
        if (menu.hidden) openMenu(more, menu, event);
        else closeMenu();
      }
      else if (action === 'answer-more') {
        if (answerMenu.hidden) openMenu(answerMore, answerMenu, event);
        else closeMenu();
      }
      else if (action === 'read-selection') {
        const current = snapshot;
        hide();

        if (current) {
          await (reader ??= createReadAloud(root)).start(current.source.text, current.range);
        }
      }
      else if (action === 'close' || action === 'dismiss') {
        hide();
      }
      else if (action === 'copy-selection' || action === 'copy') {
        const text = action === 'copy' ? (answers[activeTurnIndex] ?? answers.at(-1))?.node.innerText ?? '' : snapshot?.source.text ?? '';

        await copyText(text);
        flash(target);

        if (action === 'copy-selection') setTimeout(hide, 500);
      }
      else if (action === 'speak') {
        const text = (answers[activeTurnIndex] ?? answers.at(-1))?.node.innerText ?? '';

        if (text) await (reader ??= createReadAloud(root)).start(text, null);
      }
      else if (action === 'depth') {
        typedDepth = typedDepth === 'fast' ? 'deep' : 'fast';
        render();
      }
      else if (action === 'mute-page') {
        pageMuted = true;
        hide();
      }
      else if (action === 'mute-all') {
        hide();
        await chrome.storage.local.set({ [SELECTION_BAR_KEY]: false });
      }
      else if (action === 'pull-turn') {
        activeTurnIndex = Number(target.dataset.turn);
        render();
        if (typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches && typeof cardShell.animate === 'function') {
          cardShell.animate(
            [
              { transform: 'translateY(-6px) scale(.985)', opacity: 0.88 },
              { transform: 'none', opacity: 1 },
            ],
            { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
        }
      }
      else if (action === 'clear-candidate') {
        candidate = null;
        render();
      }
      else if (action === 'restore') {
        const fromRect = el('.restore-orb').getBoundingClientRect();
        const restored = await rpc('reading_get');

        if (!restored.record) {
          throw new Error('这段问答已过期。重新选中文字。');
        }

        record = restored.record;
        const latest = [...record!.turns].reverse().find(turn => turn.source)?.source;
        snapshot ??= { source: latest ? { ...record!.source, ...latest } : record!.source, range: null, rect: new DOMRect(innerWidth - 400, 80, 0, 0) };
        surfaceMode = "card";
        pendingMorph = { rect: fromRect, radius: '999px' };
        render();
        surface.hidden = false;
        restore.hidden = true;
        position();
        highlight();
      }
      else if (action === 'details') {
        closeMenu();
        const item = answers[Number(target.dataset.turn)];

        if (item) item.detailed = !item.detailed;
        render();
      }
      else if (action === 'retry') {
        const index = Number(target.dataset.turn);
        await send(record!.turns.at(-1)!.question, true, false, deepTurns.has(index) || record?.depth === 'deep' ? 'deep' : 'fast');
      }
      else if (action === 'deep') {
        closeMenu();
        const turns = record!.turns;
        const shown = turns[activeTurnIndex] ?? turns.at(-1)!;
        const source = turns.slice(0, turns.indexOf(shown) + 1).reverse().find(turn => turn.source)?.source;
        await send(shown.question, false, false, 'deep', false, shown === turns.at(-1) ? undefined : { ...record!.source, ...source });
      }
      else if (action === 'source-turn') {
        let located = false;
        const index = Number(target.dataset.turn);
        let source: Pick<ReadingSource, 'text' | 'surrounding' | 'location'> | undefined = record?.source;
        for (let i = 0; i <= index; i++) {
          const next = record?.turns[i]?.source;
          if (next) source = next;
        }
        if (source?.location) {
          try {
            const [start, startOffset, end, endOffset] = JSON.parse(source.location) as [number[], number, number[], number];
            const find = (path: number[]) => path.reduce<Node | undefined>((parent, child) => parent?.childNodes[child], document);
            const startNode = find(start), endNode = find(end);
            if (startNode && endNode) {
              const range = document.createRange();
              range.setStart(startNode, startOffset);
              range.setEnd(endNode, endOffset);
              if (clipSelection(range.toString().trim()) === source.text && selectionSurrounding(range, range.toString().trim(), READING_CONTEXT_LIMIT) === source.surrounding) {
                revealSource(startNode);
                located = true;
              }
            }
          } catch {  }
        }
        if (!located) report('原文位置已变化，摘录仍保留。');
      }
      else if (action === 'teach' || action === 'transfer' || action === 'handoff') {
        closeMenu();

        if (action !== 'handoff' || !record?.turns.length) {
          await transferSelection(action === 'teach' ? TEACH_SELECTION_DRAFT : undefined);

          return;
        }

        await rpc('reading_handoff');

        if (!record?.transferredConversationId) {
          report('正在转到侧栏…', true);
        }
      }
      else {
        await handleChartMenuAction(action, target, answerMenu, answers[activeTurnIndex]?.extra?.chart, closeMenu, (note) => {
          report(note, true);
          setTimeout(() => { if (error.textContent === note) report(); }, 1800);
        });
      }
    })().catch(err => {
      report(plainError(err, '这一步没有成功，请再试一次。'));

      if (!isVisible()) {
        surfaceMode = "card";
        render();
        show();
      }
    });
  });
  for (const part of [el('.bar'), menu, el('.chips'), el('.depth')]) part.addEventListener('pointerdown', event => event.preventDefault());
  el<HTMLFormElement>('.composer').addEventListener('submit', event => {
    event.preventDefault();

    if (readingBusy(record) && !input.value.trim()) {
      void rpc('reading_stop').then(result => update(result.record)).catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));
    }
    else {
      void typed(input.value);
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(100, input.scrollHeight)}px`;
    rememberDraft();
    render();
  });
  input.addEventListener('keydown', event => {
    if (shouldSendOnKeydown(event, sendShortcut)) {
      event.preventDefault();
      void typed(input.value);
    }
  });

  let barEnabled = !(bridge?.initialSelectionBarOff ?? false);
  let pttLabEnabled = bridge?.initialPttLabEnabled ?? false;
  let sendShortcut: SendShortcut = DEFAULT_SEND_SHORTCUT;

  const applyBarSetting = (off: boolean) => {
    barEnabled = !off;

    if (!barEnabled && isVisible() && !isCard()) {
      hide();
    }
  };

  const applyPlugins = (stored: unknown) => {
    el('.bar [data-prompt="translate"]').hidden = !isPluginOn(stored, 'translation');
  };

  const applyAloudSetting = (on: boolean) => {
    aloudEnabled = on;
    if (isVisible()) render();
  };

  const applyCardSize = (value: unknown) => {
    const next = readReadingCardSize(value);

    if (gesture?.kind === "resize") {
      pendingCardSize = next;

      return;
    }

    manualSize = next;
    if (isVisible()) {
      applyManualSize();
      position();
    }
  };

  void chrome.storage.local.get([SELECTION_BAR_KEY, PLUGINS_KEY, READING_ALOUD_KEY, READING_CARD_SIZE_KEY, SEND_SHORTCUT_KEY, PTT_LAB_KEY]).then(stored => {
    applyPlugins(stored[PLUGINS_KEY]);
    applyBarSetting(isSelectionBarOff(stored[SELECTION_BAR_KEY]));
    applyAloudSetting(isReadingAloudOn(stored[READING_ALOUD_KEY]));
    applyCardSize(stored[READING_CARD_SIZE_KEY]);
    sendShortcut = parseSendShortcut(stored[SEND_SHORTCUT_KEY]);
    pttLabEnabled = isLabOn(stored[PTT_LAB_KEY]);
  }).catch(() => {
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (retired()) {
      return;
    }

    if (area === 'local' && SELECTION_BAR_KEY in changes) {
      applyBarSetting(isSelectionBarOff(changes[SELECTION_BAR_KEY]!.newValue));
    }

    if (area === 'local' && PLUGINS_KEY in changes) applyPlugins(changes[PLUGINS_KEY]!.newValue);
    if (area === 'local' && READING_ALOUD_KEY in changes) applyAloudSetting(isReadingAloudOn(changes[READING_ALOUD_KEY]!.newValue));
    if (area === 'local' && READING_CARD_SIZE_KEY in changes) applyCardSize(changes[READING_CARD_SIZE_KEY]!.newValue);
    if (area === 'local' && SEND_SHORTCUT_KEY in changes) sendShortcut = parseSendShortcut(changes[SEND_SHORTCUT_KEY]?.newValue);
    if (area === 'local' && PTT_LAB_KEY in changes) pttLabEnabled = isLabOn(changes[PTT_LAB_KEY]?.newValue);
  });

  function judge(target: SelectionSnapshot): void {
    clearTimeout(judging);
    const text = target.source.text;

    if (text.length > READING_KIND_SELECTION_LIMIT || judged.has(text) || CONTEXT_ACTIONS.some(action => action.fits(text, 'none'))) return;
    const fast = judgeReadingKindFast(text);
    if (fast) {
      if (judged.size >= JUDGED_LIMIT) judged.delete(judged.keys().next().value!);
      judged.set(text, fast);
      if (snapshot === target && isVisible() && !isCard()) render();
      return;
    }
    judging = window.setTimeout(() => {
      if (snapshot !== target || !isVisible() || isCard() || !barEnabled || pageMuted || getSelection()?.isCollapsed) return;
      void rpc('reading_kind', { text }).then(result => {
        if (result.kind === 'none' || !READING_KINDS.some(kind => kind === result.kind)) return;
        if (judged.size >= JUDGED_LIMIT) judged.delete(judged.keys().next().value!);
        judged.set(text, READING_KINDS.find(kind => kind === result.kind) ?? 'none');
        if (snapshot === target && isVisible() && !isCard()) render();
      }, () => {});
    }, JUDGE_DELAY_MS);
  }

  function changedSelection(keyboard = false): void {
    const next = selectionSnapshot();

    if (next && pttLabEnabled && !pageMuted && !document.hidden && extensionAlive()) {
      void tell({ type: PTT_WARM });
    }

    if (isVisible() && isCard() && record?.turns.length) {
      if (next) {
        candidate = !sameSelection(next, snapshot) ? next : null;
        if (candidate) {
          clearTimeout(quietTimer);
          quiet = false;
          surface.classList.remove('receding');
        }
        render();
      }

      return;
    }

    if (!barEnabled || pageMuted) {
      return;
    }

    if (!next || root.activeElement || sameSelection(next, snapshot) && isVisible()) {
      return;
    }

    rememberDraft();
    selectionVersion++;
    snapshot = next;
    surfaceMode = "toolbar";
    side = null;
    manualPos = null;
    closeMenu();
    report();
    render();
    show(keyboard);
    judge(next);
  }

  const resizes = new ResizeObserver(position);

  function retired(): boolean {
    if (!host.hasAttribute(RETIRED)) {
      return false;
    }

    closeMenu();
    cardPositionVersion++;
    listening.abort();
    notes.dispose();
    resizes.disconnect();
    clearInterval(followTimer);

    return true;
  }

  document.addEventListener('pointerdown', event => {
    if (retired()) return;
    clearTimeout(dismissTimer);
    dismissOnUp = false;

    if (event.composedPath().includes(host)) return;

    if (isVisible() && isCard() && record?.turns.length) dismissOnUp = true;
    else hide();
  }, { capture: true, signal });
  document.addEventListener('pointerup', event => {
    if (event.isTrusted && !retired() && !event.composedPath().includes(host)) {
      setTimeout(() => {
        if (!dismissOnUp || selectionSnapshot()) {
          dismissOnUp = false;
          changedSelection();

          return;
        }

        dismissTimer = setTimeout(() => {
          dismissOnUp = false;

          if (selectionSnapshot()) changedSelection();
          else hide();
        }, MULTI_CLICK_MS);
      }, 0);
    }
  }, { signal });
  document.addEventListener('keyup', event => {
    if (event.isTrusted && !retired() && isSelectionArrowOrShiftKey(event.key)) {
      changedSelection(true);
    }
  }, { signal });
  document.addEventListener('keydown', event => {
    if (!event.isTrusted || retired()) {
      return;
    }

    if (event.key === 'Escape') {
      if (swallowEscape) return;

      if (!menu.hidden || !answerMenu.hidden) closeMenu();
      else hide();

      return;
    }

    if (!isVisible() || isCard() || event.metaKey || event.ctrlKey || event.altKey || event.composedPath().includes(host) || isEditableTarget(event.target)) {
      return;
    }

    if (!isDirectAskTypingKey(event.key, event.keyCode)) {
      return;
    }

    event.stopPropagation();
    void openReading(true).catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));
  }, { capture: true, signal });
  window.addEventListener('scroll', () => {
    if (retired()) {
      return;
    }

    hideBarTip();
    closeMenu();

    if (isCard()) {
      position();
      recede();
    }
    else if (isVisible()) {
      hide();
    }

    pushPointer();
  }, { capture: true, signal });
  const relayout = () => {
    if (!retired()) {
      hideBarTip();
      closeMenu();
      applyManualSize();
      position();
      pushPointer();
    }
  };
  window.addEventListener('resize', relayout, { signal });
  visualViewport?.addEventListener('resize', relayout, { signal });
  visualViewport?.addEventListener('scroll', relayout, { signal });
  const endGestures = (event: PointerEvent) => {
    endDrag(event);
    endResize(event);
  };
  window.addEventListener('pointerup', endGestures, { capture: true, signal });
  window.addEventListener('pointercancel', endGestures, { capture: true, signal });
  resizes.observe(surface);
  window.addEventListener('pagehide', event => {
    if (event.isTrusted && !retired()) {
      void rpc('reading_leave').catch(() => {
      });
    }
  }, { signal });

  const navigation = () => {
    if (retired() || location.href === pageUrl) {
      return;
    }

    void rpc('reading_leave').catch(() => {
    });
    pageUrl = location.href;
    pageMuted = false;
    selectionVersion++;
    snapshot = null;
    record = undefined;
    surfaceMode = "toolbar";
    manualPos = null;
    gesture = null;
    hide();
    restore.hidden = true;
    notes.clear();
    pagePick.close();
  };

  const pagePick = installPagePick({
    selectionShortcut() {
      const sel = selectionSnapshot();
      if (!sel) return false;
      snapshot = sel;
      selectionVersion++;
      void openReading(true).catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));

      return true;
    },
    sends: event => shouldSendOnKeydown(event, sendShortcut),
  });

  onPageChange(navigation, signal);
  chrome.runtime.onMessage.addListener(raw => {
    if (retired()) {
      return;
    }

    if (raw?.type === 'reading_update' && raw.record?.threadId === record?.threadId) {
      update(raw.record);
    }

    if (raw?.type === 'reading_update' && raw.record) notes.update(raw.record);

    if (raw?.type === 'ask-open' || raw?.type === 'ask-hotkey') {
      snapshot = selectionSnapshot();

      if (!snapshot && typeof raw.text === 'string' && clipSelection(raw.text)) {
        snapshot = { source: { text: clipSelection(raw.text)!, surrounding: '', truncated: raw.text.length > READING_SELECTION_LIMIT, tabId: 0, title: document.title, url: location.href }, range: null, rect: new DOMRect(200, 100, 0, 0) };
      }

      if (snapshot) {
        selectionVersion++;
        void openReading(true).catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));
      }
      else if (record) {
        surfaceMode = "card";
        render();
        show(true);
        input.focus();
      }
      else if (raw?.type === 'ask-hotkey') {
        pagePick.open();
      }
    }
  });
  chrome.runtime.onMessage.addListener((raw, _sender, respond) => {
    if (raw?.type !== 'reading_voice_probe' && raw?.type !== 'reading_voice_ask') return;

    if (retired()) return;

    if (raw.type === 'reading_voice_probe') {
      respond(voiceTarget());

      return;
    }

    void voiceAsk(String(raw.question ?? '').trim()).then(() => respond({ ok: true }), () => respond({ ok: false }));

    return true;
  });
  chrome.runtime.onMessage.addListener((raw: { type?: unknown; capsule?: unknown; level?: unknown } | Partial<ReadingVoiceMessage> | undefined, sender) => {
    if (sender.id !== chrome.runtime.id || retired() || !raw) return;

    if (raw.type === PTT_LEVEL && 'level' in raw && typeof raw.level === 'number' && voice?.phase === 'listening') window.__sideagent?.cursor?.companionLevel?.(raw.level);

    if (raw.type === PTT_CAPSULE && 'capsule' in raw && raw.capsule && voice) {
      retract();
      endCompanion();
    }

    if (raw.type !== READING_VOICE || !('phase' in raw)) return;
    if (raw.phase === 'heard' && typeof raw.text === 'string' && !!voice && voice.phase !== 'listening') {
      voice.heard = raw.text.trim();
      voice.phase = voice.heard ? 'thinking' : 'transcribing';
      render();
    }
    else if (raw.phase === 'speaking' && raw.threadId && typeof raw.threadId === 'string') speakingThread = raw.threadId;
    else if (raw.phase === 'quiet' && typeof raw.threadId === 'string' && speakingThread === raw.threadId) speakingThread = '';
    else return;

    pushPointer();
  });

  installPushToTalkKeys({ start: companionStart, stop: companionStop, cancel: companionCancel }, pagePick.active);

  void rpc('reading_get').then(result => {
    if (result.record && !record) {
      record = result.record;
      restore.hidden = !record?.turns.length;
    }
  }).catch(() => {
  });

  return {
    onSelection(keyboard = false) {
      changedSelection(keyboard);
    },
    onPointShortcut() {
      if (pagePick.active()) pagePick.close();
      else {
        const sel = selectionSnapshot();
        if (sel) {
          snapshot = sel;
          selectionVersion++;
          void openReading(true).catch(err => report(plainError(err, '这一步没有成功，请再试一次。')));
        } else {
          pagePick.open();
        }
      }
    },
    dispatchMessage(raw, sender, sendResponse) {
      let responded = false;
      let asyncHandled = false;
      const reply = (value?: unknown) => {
        if (responded) return;
        responded = true;
        sendResponse(value);
      };
      for (const listener of capturedMessageListeners) {
        try {
          if (listener(raw, sender, reply) === true) asyncHandled = true;
        } catch {  }
      }
      if (!responded && !asyncHandled) reply(undefined);
    },
    dispatchConnect(port, buffered) {
      const portListeners: Array<(msg: unknown) => void> = [];
      const origPortAdd = port.onMessage.addListener.bind(port.onMessage);
      port.onMessage.addListener = ((fn: (msg: unknown) => void) => {
        portListeners.push(fn);
        origPortAdd(fn);
      }) as typeof port.onMessage.addListener;
      try {
        for (const listener of capturedConnectListeners) listener(port);
      } finally {
        port.onMessage.addListener = origPortAdd;
      }
      for (const msg of buffered) {
        for (const fn of portListeners) fn(msg);
      }
    },
  };
}
