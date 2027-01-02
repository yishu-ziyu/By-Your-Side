import { cardSpans, type CardSpan } from "../../../shared/answer-cards.js";
import { IncrementalBlockFreezer, type StreamBlock, type StreamBlockKind } from "../../../shared/block-freezer.js";
import { escHtml } from "../../../shared/code-highlight.js";
import { repairStreamingTail, type StreamingTailRepair } from "../../../shared/streaming-tail.js";
import { keepOpenedImages } from "../shared/answer-html.js";
import { D_STREAM_FADE } from "../shared/motion-tokens.js";
import { patchNodes, unwrapAll } from "../shared/patch-nodes.js";
import { dropPlaceholders, patchAnswer, patchCardNodes } from "./answer-cards.js";
import { getCodeHighlighter } from "./code-highlighter.js";

const REBUILD_LOAD = 0.15;
const MAX_CATCH_UP = 260;
const MIN_CPS = 32;
const MAX_CPS = 360;
const FADE_SLACK = 80;
const HIGHLIGHT_INTERVAL = 110;
const CARD_INTERVAL = 120;
const TABLE_INTERVAL = 65;

const PLAIN_PROSE_DELTA = /^[^\n*_`~[\]()<>|#\\!{}$]+$/;
const SYNTAX_BOUNDARY = /[\n*_`~[\]()<>|#\\!{}]/;

type Fade = { from: number; to: number; at: number };

type Options = {
  render: (text: string) => string;
  onProgress?: () => void;
};

interface MountedSlot {
  index: number;
  kind: StreamBlockKind;
  raw: string;
  repaired: string;
  frozen: boolean;
  nodes: ChildNode[];
  visibleLen: number;
  fades: Fade[];
  lastBlockStart?: number;
  lastCodeStart?: number;
  lastCodeEnd?: number;
  lastCodeEl?: HTMLElement;
  lastCodeText?: string;
  lastHighlightAt?: number;
  lastStructuralAt?: number;
  lastCardCloseTags?: number;
  lastRepair?: StreamingTailRepair;
  tableHeader?: string;
  tableFrozenPrefix?: string;
  tableFrozenPlain?: boolean;
  tableFrozenRowCount?: number;
  tableFrozenTextLen?: number;
}

function isSelectionTouching(node: Node): boolean {
  const sel = globalThis.getSelection?.();

  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  try {
    return sel.containsNode(node, true);
  } catch {
    return node.contains(sel.getRangeAt(0).commonAncestorContainer);
  }
}

function snapCharBoundary(text: string, targetIdx: number): number {
  let idx = Math.min(text.length, Math.max(0, targetIdx));

  if (idx > 0 && idx < text.length) {
    const prev = text.charCodeAt(idx - 1);

    if (prev >= 0xd800 && prev <= 0xdbff) idx += 1;
  }
  if (idx > 0 && idx < text.length && text[idx - 1] === "*" && text[idx] === "*") idx += 1;

  return Math.min(text.length, idx);
}

const NON_WS_CHECK = /\S/g;

function hasNonWsRange(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const c = text.charCodeAt(i);

    if (c === 32 || c === 9 || c === 10 || c === 13) continue;
    if (c < 128) return true;
    NON_WS_CHECK.lastIndex = i;
    const m = NON_WS_CHECK.exec(text);

    return Boolean(m && m.index < end);
  }

  return false;
}

function cardFastForward(text: string, spans: readonly CardSpan[], at: number): number {
  for (const { start, end } of spans) {
    if (end <= at) continue;

    return start <= at || !hasNonWsRange(text, at, start) ? end : at;
  }

  return at;
}

function parseCodeFence(raw: string): { lang: string; code: string } | null {
  const trimmedEnd = raw.trimEnd();
  let openStart = 0;

  while (openStart < trimmedEnd.length) {
    let s = openStart;

    while (s < trimmedEnd.length && (trimmedEnd.charCodeAt(s) === 32 || trimmedEnd.charCodeAt(s) === 9 || trimmedEnd.charCodeAt(s) === 13)) s += 1;
    if (s < trimmedEnd.length && trimmedEnd.charCodeAt(s) === 10) { openStart = s + 1; continue; }
    break;
  }
  const trimmed = openStart > 0 ? trimmedEnd.slice(openStart) : trimmedEnd;
  let p = 0;

  while (p < trimmed.length && trimmed.charCodeAt(p) === 32) p += 1;
  if (p > 3 || p >= trimmed.length) return null;
  const ch = trimmed.charCodeAt(p);

  if (ch !== 96 && ch !== 126) return null;
  const fenceStart = p;

  while (p < trimmed.length && trimmed.charCodeAt(p) === ch) p += 1;
  const fenceLen = p - fenceStart;

  if (fenceLen < 3) return null;
  const firstNl = trimmed.indexOf("\n", p);

  if (firstNl < 0) return null;
  const lang = trimmed.slice(p, firstNl).trim().split(/\s+/)[0] ?? "";
  let codeEnd = trimmed.length;
  const lastNl = trimmed.lastIndexOf("\n");

  if (lastNl > firstNl) {
    let q = lastNl + 1;
    let spaces = 0;

    while (q < trimmed.length && spaces < 3 && trimmed.charCodeAt(q) === 32) { q += 1; spaces += 1; }
    let run = 0;

    while (q < trimmed.length && trimmed.charCodeAt(q) === ch) { q += 1; run += 1; }
    if (run === fenceLen) {
      while (q < trimmed.length && (trimmed.charCodeAt(q) === 32 || trimmed.charCodeAt(q) === 9)) q += 1;
      if (q === trimmed.length) codeEnd = lastNl;
    }
  }

  return { lang, code: trimmed.slice(firstNl + 1, codeEnd) };
}

const TABLE_INLINE_SYNTAX = /[*_~`$\\[\]<]/;

function parseLiveCodeDirect(raw: string): { lang: string; codeStart: number; codeEnd: number } | null {
  let openStart = 0;

  while (openStart < raw.length) {
    let s = openStart;

    while (s < raw.length && (raw.charCodeAt(s) === 32 || raw.charCodeAt(s) === 9 || raw.charCodeAt(s) === 13)) s += 1;
    if (s < raw.length && raw.charCodeAt(s) === 10) { openStart = s + 1; continue; }
    break;
  }
  const firstNl = raw.indexOf("\n", openStart);
  let p = openStart;

  while (p < raw.length && p - openStart < 3 && raw.charCodeAt(p) === 32) p += 1;
  if (p >= raw.length) return null;
  const ch = raw.charCodeAt(p);

  if (ch !== 96 && ch !== 126) return null;
  const lineEnd = firstNl < 0 ? raw.length : firstNl;
  const fenceStart = p;

  while (p < lineEnd && raw.charCodeAt(p) === ch) p += 1;
  if (p - fenceStart < 3) return null;
  if (ch === 96) {
    for (let k = p; k < lineEnd; k += 1) if (raw.charCodeAt(k) === 96) return null;
  }
  if (firstNl < 0 || firstNl === raw.length - 1) return null;
  const fence3 = ch === 96 ? "```" : "~~~";
  const endsNl = raw.charCodeAt(raw.length - 1) === 10;
  const lastLineStart = endsNl ? raw.length : raw.lastIndexOf("\n") + 1;
  const innerHit = raw.indexOf(fence3, firstNl + 1);

  if (innerHit >= 0 && innerHit < lastLineStart) return null;
  if (!endsNl) {
    let q = lastLineStart;
    let lead = 0;

    while (q < raw.length && lead <= 3 && (raw.charCodeAt(q) === 32 || raw.charCodeAt(q) === 9)) { q += 1; lead += 1; }
    if (lead <= 3 && q < raw.length && raw.charCodeAt(q) === ch) return null;
  }
  const lang = raw.slice(p, firstNl).trim().split(/\s+/)[0] ?? "";
  const codeEnd = endsNl ? raw.length - 1 : raw.length;

  return { lang, codeStart: firstNl + 1, codeEnd };
}

function countCharFrom(text: string, charCode: number, from: number): number {
  let count = 0;

  for (let i = from; i < text.length; i += 1) {
    if (text.charCodeAt(i) === charCode) count += 1;
  }

  return count;
}

function collectTexts(nodes: ChildNode[]): Text[] {
  const texts: Text[] = [];

  for (const root of nodes) {
    if (root.nodeType === Node.TEXT_NODE) { texts.push(root as Text); continue; }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  }

  return texts;
}

function lastVisibleText(nodes: ChildNode[]): Text | null {
  const texts = collectTexts(nodes);

  for (let i = texts.length - 1; i >= 0; i -= 1) if (texts[i]!.data.trim().length > 0) return texts[i]!;

  return null;
}

function unwrapSpanIfSafe(span: HTMLSpanElement): void {
  const parent = span.parentNode;

  if (!parent || isSelectionTouching(span)) return;
  span.replaceWith(...span.childNodes);
  parent.normalize();
}

function fadeSpan(delay: number): HTMLSpanElement {
  const span = document.createElement("span");

  span.className = "chunk-fade";
  if (delay) span.style.animationDelay = `${-delay}ms`;
  const finish = () => {
    window.clearTimeout(timer);
    span.removeEventListener("animationend", onEnd);
    unwrapSpanIfSafe(span);
  };
  const onEnd = (event: Event) => {
    if (event.target === span) finish();
  };
  const timer = window.setTimeout(finish, Math.max(D_STREAM_FADE - delay, 0) + FADE_SLACK);

  span.addEventListener("animationend", onEnd);

  return span;
}

function disjointFades(fades: Fade[]): Fade[] {
  if (fades.length < 2) return fades;
  const newestFirst = [...fades].sort((a, b) => b.at - a.at);
  const boundaries = [...new Set(fades.flatMap(({ from, to }) => [from, to]))].sort((a, b) => b - a);
  const ranges: Fade[] = [];

  for (let i = 1; i < boundaries.length; i += 1) {
    const from = boundaries[i]!;
    const to = boundaries[i - 1]!;
    const fade = newestFirst.find((range) => range.from <= from && to <= range.to);

    if (!fade) continue;
    const previous = ranges.at(-1);

    if (previous?.from === to && previous.at === fade.at) previous.from = from;
    else ranges.push({ from, to, at: fade.at });
  }

  return ranges;
}

function wrapRanges(nodes: ChildNode[], fades: Fade[], now: number, initialOffset = 0): void {
  if (!fades.length) return;
  const ranges = disjointFades(fades);

  if (!ranges.length) return;
  const minFrom = ranges[ranges.length - 1]!.from;
  const texts = collectTexts(nodes);
  let offset = initialOffset;

  for (const node of texts) {
    const start = offset;
    const end = offset + node.data.length;

    offset = end;
    if (end <= minFrom) continue;
    // WHY: 单元格之间的空白一旦包进元素，浏览器会临时补出空格子，把各列挤开，淡完又弹回来。
    if (node.parentElement?.matches("table, thead, tbody, tfoot, tr") || node.parentElement?.closest(".gen-card, .code-block-head")) continue;
    for (const range of ranges) {
      if (range.to <= start) break;
      const from = Math.max(range.from, start);
      const to = Math.min(range.to, end);

      if (to <= from) continue;
      const tail = node.splitText(from - start);

      tail.splitText(to - from);
      const span = fadeSpan(Math.round(now - range.at));

      tail.replaceWith(span);
      span.append(tail);
    }
  }
}

const INLINE = "a,abbr,b,cite,code,del,em,i,img,kbd,mark,q,s,small,span,strong,sub,sup,u,br";

// WHY: text left loose after an inline <blockquote> gets split by the fade-in, and the split-off pieces were no longer tracked, so every frame left another copy on screen.
function wrapLooseText(content: DocumentFragment): void {
  let run: ChildNode[] = [];

  const close = () => {
    if (run.some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) {
      const p = document.createElement("p");

      run[0]!.before(p);
      p.append(...run);
    }
    run = [];
  };

  for (const node of [...content.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE || (node instanceof Element && node.matches(INLINE))) run.push(node);
    else close();
  }
  close();
}

function topNodes(html: string, answer: HTMLElement): ChildNode[] {
  const template = document.createElement("template");

  template.innerHTML = html;
  wrapLooseText(template.content);
  keepOpenedImages(template.content, answer);

  return [...template.content.childNodes].filter((node) => !(node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()));
}

function anchorBefore(el: HTMLElement): ChildNode | null {
  return el.querySelector(":scope > .answer-actions, :scope > .answer-panel, :scope > .send-declined-card");
}

function markFrozenNodes(nodes: ChildNode[]): void {
  for (const node of nodes) {
    if (node instanceof HTMLElement && node.dataset.frozen !== "true") node.dataset.frozen = "true";
  }
}

function findCodeElement(nodes: ChildNode[]): HTMLElement | null {
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    const code = node.matches("pre > code") ? node : node.querySelector("pre > code");

    if (code instanceof HTMLElement) return code;
  }

  return null;
}

let blockKeyCounter = 0;

function highlightStaticCodeBlocks(root: HTMLElement): void {
  const highlighter = getCodeHighlighter();

  for (const codeEl of root.querySelectorAll<HTMLElement>("pre > code")) {
    if (codeEl.querySelector(".tok-kw, .tok-str, .tok-com, .tok-fn, .tok-type")) continue;
    const code = codeEl.textContent ?? "";

    if (!code.trim()) continue;
    const lang = /^language-(\S+)$/.exec(codeEl.className)?.[1] ?? "";
    const key = `static:${++blockKeyCounter}`;
    const cached = highlighter.request(key, code, lang, (res) => {
      if (codeEl.isConnected && codeEl.textContent === res.code && !isSelectionTouching(codeEl)) codeEl.innerHTML = res.html;
    });

    if (cached !== null && !isSelectionTouching(codeEl)) codeEl.innerHTML = cached;
  }
}

function isPurePipeRows(slice: string): boolean {
  if (!slice) return false;
  let i = 0;

  while (i < slice.length) {
    let p = i;

    while (p < slice.length && p - i < 3 && slice.charCodeAt(p) === 32) p += 1;
    if (p >= slice.length || slice.charCodeAt(p) !== 124) return false;
    const nl = slice.indexOf("\n", p + 1);

    if (nl < 0) return true;
    i = nl + 1;
  }

  return true;
}

// WHY: 正文隔开的示意和节点引用仍可能属于同一条回答。把关联范围交给同一次解析，
// 否则先冻结的块看不到后来的来源，也不知道后来出现了重名节点。
function withReferenceContext(blocks: StreamBlock[], text: string): StreamBlock[] {
  if (blocks.length < 2) return blocks;
  let hasVisual = false;
  let hasCite = false;

  for (const block of blocks) {
    if (block.kind === "code") continue;
    if (!hasVisual && (block.raw.includes("<sketch") || block.raw.includes("<diagram>"))) hasVisual = true;
    if (!hasCite && block.raw.includes("<cite")) hasCite = true;
    if (hasVisual && hasCite) break;
  }
  if (!hasVisual || !hasCite) return blocks;
  let first = -1;
  let last = -1;

  for (const [i, block] of blocks.entries()) {
    if (block.kind === "code" || !(/<sketch\s|<diagram>/.test(block.raw) || (block.raw.includes("<cite") && /\bnode\s*=/.test(block.raw)))) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (last <= first) return blocks;
  const begin = blocks[first]!;
  const end = blocks[last]!;
  const raw = text.slice(begin.start, end.end);

  return [
    ...blocks.slice(0, first),
    { ...begin, kind: "card", raw, end: end.end, frozen: end.frozen, hasRef: raw.includes("{=") },
    ...blocks.slice(last + 1),
  ];
}

function extractCardsSource(source: string): string {
  const parts: string[] = [];

  for (const span of cardSpans(source)) parts.push(source.slice(span.start, span.end));

  return parts.join("\n\n");
}

function unwrapAllSafeFades(root: HTMLElement): void {
  for (const span of [...root.querySelectorAll<HTMLSpanElement>(".chunk-fade")]) unwrapSpanIfSafe(span);
}

class Reveal {
  private target = "";
  private shown = 0;
  private finalAt: number | null = null;
  private after: (() => void) | null = null;
  private rafId: number | null = null;
  private settleTimer: number | null = null;
  private lastFrameAt = 0;
  private lastCommitAt = 0;
  private lastCostMs = 0;
  private carryChars = 0;
  private smoothedCps = 48;
  private lastPushAt = 0;
  private lastPushLen = 0;
  private entered = false;
  private cardSignature = "";
  private cachedSpansText = "";
  private cachedSpans: CardSpan[] = [];
  private readonly id = ++blockKeyCounter;
  private readonly freezer = new IncrementalBlockFreezer();
  private slots: MountedSlot[] = [];

  constructor(private readonly el: HTMLElement, private readonly opts: Options) {}

  private static readonly CARD_TAG_TAIL = /<\/?(?:card|app|ui|sketch|diagram)\b/;

  private targetCardSpans(): readonly CardSpan[] {
    if (this.cachedSpansText !== this.target) {
      const prev = this.cachedSpansText;
      const canReuse = prev.length > 0
        && this.target.length >= prev.length
        && this.target.slice(0, prev.length) === prev
        && this.cachedSpans.every((s) => s.closed && !s.bare)
        && !Reveal.CARD_TAG_TAIL.test(this.target.slice(Math.max(0, prev.length - 16)));

      this.cachedSpansText = this.target;
      if (!canReuse) this.cachedSpans = cardSpans(this.target);
    }

    return this.cachedSpans;
  }

  update(text: string, final: boolean, after?: () => void): void {
    const now = performance.now();

    if (!(text.length >= this.target.length && text.slice(0, this.target.length) === this.target)) {
      let common = 0;
      const limit = Math.min(this.shown, text.length);

      while (common < limit && text.charCodeAt(common) === this.target.charCodeAt(common)) common += 1;
      if (common < this.shown) this.rewind(common);
    }

    const deltaLen = Math.max(0, text.length - this.lastPushLen);

    if (this.lastPushAt > 0 && deltaLen > 0) {
      const dtSec = Math.max(0.02, (now - this.lastPushAt) / 1000);

      this.smoothedCps = this.smoothedCps * 0.72 + Math.min(MAX_CPS, deltaLen / dtSec) * 0.28;
    }
    this.lastPushAt = now;
    this.lastPushLen = text.length;
    this.target = text;
    if (final && this.finalAt === null) this.finalAt = now;
    if (after) this.after = after;

    if (this.settleTimer !== null) {
      window.clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    this.el.dataset.revealing = "true";
    if (this.rafId === null) {
      this.lastFrameAt = now;
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  // WHY: 重开侧栏时示意块已有一版静态内容；接着写之前要先接管它，否则半截和写完的会并排留下。
  resume(text: string): void {
    this.target = text;
    this.entered = true;
    this.rewind(text.length);
  }

  flush(): void {
    this.cancelTimers();
    this.shown = this.target.length;
    this.slots = [];
    this.freezer.reset();
    delete this.el.dataset.revealing;
    patchAnswer(this.el, this.opts.render(this.target));
    highlightStaticCodeBlocks(this.el);
    this.finishIfDone();
  }

  private cancelTimers(): void {
    if (this.rafId !== null) { window.cancelAnimationFrame(this.rafId); this.rafId = null; }
    if (this.settleTimer !== null) { window.clearTimeout(this.settleTimer); this.settleTimer = null; }
  }

  private rewind(common: number): void {
    this.shown = common;
    this.slots = [];
    this.freezer.reset();
    this.cardSignature = "";
    for (const node of [...this.el.childNodes]) {
      if (node instanceof HTMLElement && node.matches(".answer-actions, .answer-panel, .send-declined-card, .memory-used-line, .memory-used-cite-row")) continue;
      node.remove();
    }
    if (common > 0) this.commit(this.target.slice(0, common), false);
  }

  private tick = (now: number): void => {
    this.rafId = null;
    const dtMs = Math.min(64, Math.max(8, now - this.lastFrameAt));

    this.lastFrameAt = now;
    const budgetWait = this.lastCostMs > 0 ? Math.min(100, this.lastCostMs / REBUILD_LOAD) : 0;

    if (budgetWait > 16 && now - this.lastCommitAt < budgetWait && !(this.finalAt !== null && now - this.finalAt >= MAX_CATCH_UP)) {
      this.rafId = window.requestAnimationFrame(this.tick);

      return;
    }

    const spans = this.targetCardSpans();
    const jumped = cardFastForward(this.target, spans, this.shown);

    if (jumped > this.shown) {
      this.shown = jumped;
      const done = this.finalAt !== null && this.shown >= this.target.length;

      this.runCommit(done);
      if (done) { this.scheduleFinish(); return; }
      this.rafId = window.requestAnimationFrame(this.tick);

      return;
    }

    const backlog = this.target.length - this.shown;

    if (backlog > 0) {
      const step = this.computeStepChars(backlog, dtMs, now);

      if (step > 0) {
        this.carryChars = Math.max(0, this.carryChars - step);
        const nextIdx = snapCharBoundary(this.target, Math.min(this.target.length, this.shown + step));
        const advanced = cardFastForward(this.target, spans, nextIdx);

        if (advanced > this.shown) {
          this.shown = advanced;
          const done = this.finalAt !== null && this.shown >= this.target.length;

          this.runCommit(done);
          if (done) { this.scheduleFinish(); return; }
        }
      }
    } else if (this.finalAt !== null) {
      this.runCommit(true);
      this.scheduleFinish();

      return;
    }

    if (this.shown < this.target.length) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  };

  private computeStepChars(backlog: number, dtMs: number, now: number): number {
    if (this.finalAt !== null) {
      const remaining = Math.max(16, MAX_CATCH_UP - (now - this.finalAt));

      if (remaining <= 24) return backlog;
      const cps = Math.max(this.smoothedCps * 1.4, (backlog / remaining) * 1000);

      this.carryChars += (cps * dtMs) / 1000;

      return Math.floor(this.carryChars);
    }
    const horizonSec = MAX_CATCH_UP / 1000;
    const cps = Math.max(MIN_CPS, Math.min(MAX_CPS, Math.max(backlog / horizonSec, this.smoothedCps * 0.88)));

    this.carryChars += (cps * dtMs) / 1000;

    return Math.floor(this.carryChars);
  }

  private runCommit(final: boolean): void {
    const t0 = performance.now();

    this.commit(this.target.slice(0, this.shown), final);
    this.lastCostMs = performance.now() - t0;
    this.lastCommitAt = performance.now();
    this.opts.onProgress?.();
  }

  private scheduleFinish(): void {
    const pendingFades = this.el.querySelectorAll(".chunk-fade").length;

    if (pendingFades > 0 && !isSelectionTouching(this.el)) {
      this.settleTimer = window.setTimeout(() => {
        this.settleTimer = null;
        unwrapAllSafeFades(this.el);
        this.completeReveal();
      }, D_STREAM_FADE + FADE_SLACK);

      return;
    }
    unwrapAllSafeFades(this.el);
    this.completeReveal();
  }

  private completeReveal(): void {
    delete this.el.dataset.revealing;
    this.finishIfDone();
    this.opts.onProgress?.();
  }

  private finishIfDone(): void {
    if (this.finalAt === null || this.shown < this.target.length) return;
    dropPlaceholders(this.el);
    if (!this.after) return;
    const after = this.after;

    this.after = null;
    after();
  }

  private commit(shownText: string, final: boolean): void {
    const now = performance.now();

    if (!this.entered && shownText.length > 0) {
      this.el.classList.add("stream-enter");
      this.entered = true;
    }

    const blocks = withReferenceContext(this.freezer.update(shownText, final).blocks, shownText);
    const nextCardSig = blocks.filter((b) => b.kind === "card").map((b) => `${b.index}:${b.raw.length}:${b.frozen ? 1 : 0}`).join("|");
    const cardsChanged = nextCardSig !== this.cardSignature;

    this.cardSignature = nextCardSig;
    let cardsSource: string | undefined;
    const getCardsSource = () => (cardsSource ??= extractCardsSource(shownText));

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      const isTail = i === blocks.length - 1;

      this.commitBlock(i, block, isTail && !final, final, cardsChanged, getCardsSource, now);
    }

    while (this.slots.length > blocks.length) {
      const extra = this.slots.pop()!;

      for (const node of extra.nodes) node.remove();
    }
  }

  private commitBlock(
    index: number,
    block: StreamBlock,
    isLiveTail: boolean,
    final: boolean,
    cardsChanged: boolean,
    getCardsSource: () => string,
    now: number,
  ): void {
    const prev = this.slots[index];

    if (prev && prev.frozen && block.frozen && prev.raw === block.raw) {
      if (block.kind !== "card" && block.hasRef && cardsChanged && !prev.nodes.some(isSelectionTouching)) {
        this.renderProseSlot(index, prev, block, block.raw, getCardsSource(), now, false);
        markFrozenNodes(prev.nodes);
      }

      return;
    }

    if (prev && prev.raw === block.raw && prev.frozen === block.frozen) return;

    let liveRepair: StreamingTailRepair | undefined;

    if (
      isLiveTail &&
      block.kind === "markdown" &&
      prev &&
      prev.kind === "markdown" &&
      !prev.frozen &&
      !block.hasRef &&
      block.raw.startsWith(prev.raw)
    ) {
      const delta = block.raw.slice(prev.raw.length);

      if (delta && PLAIN_PROSE_DELTA.test(delta)) {
        liveRepair = repairStreamingTail(block.raw);
        if (this.tryFastProseAppend(prev, block.raw, delta, liveRepair, now)) return;
      }
    }

    if (isLiveTail && prev && prev.kind === "table" && block.kind === "table") {
      const delta = block.raw.startsWith(prev.raw) ? block.raw.slice(prev.raw.length) : block.raw;

      if (!SYNTAX_BOUNDARY.test(delta) && prev.lastStructuralAt && now - prev.lastStructuralAt < TABLE_INTERVAL) return;
    }

    const slot = prev ?? this.createSlot(block);

    this.slots[index] = slot;
    if (block.kind === "code") {
      this.renderCodeSlot(index, slot, block, now, isLiveTail);
      slot.lastRepair = undefined;
    } else if (block.kind === "card") {
      this.renderCardSlot(index, slot, block, now, final);
      slot.lastRepair = undefined;
    } else {
      const repair = isLiveTail
        ? (liveRepair ?? this.repairTableFast(slot, block) ?? repairStreamingTail(block.raw))
        : undefined;
      const effective = repair ? repair.text : block.raw;

      this.renderProseSlot(index, slot, block, effective, block.hasRef ? getCardsSource() : "", now, isLiveTail);
      slot.lastStructuralAt = now;
      slot.lastRepair = repair;
    }

    slot.raw = block.raw;
    slot.kind = block.kind;
    slot.frozen = block.frozen;
    if (block.frozen) markFrozenNodes(slot.nodes);
  }

  private createSlot(block: StreamBlock): MountedSlot {
    return {
      index: block.index,
      kind: block.kind,
      raw: "",
      repaired: "",
      frozen: false,
      nodes: [],
      visibleLen: 0,
      fades: [],
    };
  }

  private nextAnchor(index: number): ChildNode | null {
    for (let j = index + 1; j < this.slots.length; j += 1) {
      const first = this.slots[j]?.nodes[0];

      if (first && first.parentNode === this.el) return first;
    }

    return anchorBefore(this.el);
  }

  private mountSlotNodes(index: number, slot: MountedSlot, nextNodes: ChildNode[]): void {
    // WHY: 节点一离开页面再放回，卡片里的画框就会重新加载、从头画；已经在原位的节点留着不动。
    const reused = new Set(nextNodes);
    const placed = slot.nodes.filter((node) => node.parentNode === this.el);
    let at: ChildNode | null = placed[0] ?? this.nextAnchor(index);

    for (const node of placed) {
      if (reused.has(node)) continue;
      if (node === at) at = node.nextSibling;
      node.remove();
    }
    for (const node of nextNodes) {
      if (node === at) {
        at = node.nextSibling;
        continue;
      }
      this.el.insertBefore(node, at);
    }
    slot.nodes = nextNodes;
  }

  private tryFastProseAppend(
    slot: MountedSlot,
    nextRaw: string,
    delta: string,
    repair: StreamingTailRepair,
    now: number,
  ): boolean {
    const prevRepair = slot.lastRepair ?? repairStreamingTail(slot.raw);

    slot.lastRepair = prevRepair;
    if (repair.suffix !== prevRepair.suffix || repair.keptLength !== prevRepair.keptLength + delta.length) return false;
    const lastText = lastVisibleText(slot.nodes);

    if (!lastText) return false;
    const parent = lastText.parentElement;

    if (!parent || parent.closest("table, pre, .gen-card")) return false;
    const host = parent.closest("p, li, h1, h2, h3, h4, h5, h6, blockquote");

    if (!host || !slot.nodes.some((n) => n === host || n.contains(host))) return false;
    const span = fadeSpan(0);

    span.textContent = delta;
    const inlineEl = parent.closest("code, a, strong, em, del");

    if (!repair.suffix && inlineEl && host.contains(inlineEl)) {
      inlineEl.after(span);
    } else {
      const anchor: ChildNode = parent.classList.contains("chunk-fade") && parent.lastChild === lastText ? parent : lastText;

      anchor.after(span);
    }
    const prevLen = slot.visibleLen;

    slot.visibleLen += delta.length;
    slot.fades = slot.fades.filter((f) => now - f.at < D_STREAM_FADE);
    slot.fades.push({ from: prevLen, to: slot.visibleLen, at: now });
    slot.raw = nextRaw;
    slot.repaired = repair.text;
    slot.lastRepair = repair;

    return true;
  }

  private renderProseSlot(
    index: number,
    slot: MountedSlot,
    block: StreamBlock,
    effective: string,
    cardsSource: string,
    now: number,
    isLive: boolean,
  ): void {
    if (!effective.trim()) {
      for (const node of slot.nodes) node.remove();
      slot.nodes = [];
      slot.visibleLen = 0;
      slot.repaired = effective;
      slot.tableHeader = undefined;

      return;
    }
    if (slot.repaired === effective && ((isLive && !block.hasRef && slot.nodes.length > 0) || slot.nodes.some(isSelectionTouching))) return;

    if (block.kind === "table" && !block.hasRef && this.tryIncrementalTableUpdate(slot, effective, now, isLive)) {
      return;
    }
    slot.tableHeader = undefined;

    const html = block.hasRef && cardsSource ? this.opts.render(`${effective}\n\n${cardsSource}`) : this.opts.render(effective);
    const fresh = block.hasRef && cardsSource
      ? topNodes(html, this.el).filter((n) => !(n instanceof Element && n.classList.contains("gen-card")))
      : topNodes(html, this.el);
    unwrapAll(slot.nodes.flatMap((n) => (n instanceof Element ? [...n.querySelectorAll(".chunk-fade")] : [])));
    const nodes = patchNodes(slot.nodes, fresh);
    const prevLen = slot.visibleLen;
    const nextLen = nodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
    const fades = slot.fades
      .filter((f) => now - f.at < D_STREAM_FADE && f.from < nextLen)
      .map((f) => ({ ...f, to: Math.min(f.to, nextLen) }));

    if (isLive && nextLen > prevLen) fades.push({ from: prevLen, to: nextLen, at: now });
    const isNewTable = prevLen === 0 && nodes.some((n) => n instanceof Element && (n.tagName === "TABLE" || !!n.querySelector("table")));

    this.mountSlotNodes(index, slot, nodes);
    slot.visibleLen = nextLen;
    slot.repaired = effective;
    slot.fades = fades;
    if (isNewTable && isLive) {
      for (const n of nodes) if (n instanceof HTMLElement) n.classList.add("stream-block-enter");
    } else if (isLive && fades.length > 0) {
      wrapRanges(nodes, fades, now);
    }
  }

  private repairTableFast(slot: MountedSlot, block: StreamBlock): StreamingTailRepair | null {
    if (
      block.kind !== "table"
      || !slot.tableHeader
      || !slot.tableFrozenPrefix
      || !slot.tableFrozenPlain
      || slot.tableFrozenPrefix.length <= slot.tableHeader.length
      || !block.raw.startsWith(slot.tableFrozenPrefix)
    ) {
      return null;
    }
    const tail = block.raw.slice(slot.tableFrozenPrefix.length);

    if (!tail || !isPurePipeRows(tail) || tail.includes("```") || tail.includes("~~~") || tail.includes("$$")) return null;
    const mini = repairStreamingTail(slot.tableHeader + tail);
    const deltaKeep = mini.keptLength - slot.tableHeader.length;

    if (deltaKeep < 0) return null;
    const keptLength = slot.tableFrozenPrefix.length + deltaKeep;

    return {
      keptLength,
      suffix: mini.suffix,
      text: keptLength === block.raw.length && !mini.suffix ? block.raw : block.raw.slice(0, keptLength) + mini.suffix,
    };
  }

  private tryIncrementalTableUpdate(slot: MountedSlot, effective: string, now: number, isLive: boolean): boolean {
    if (slot.nodes.length !== 1) return false;
    const tableEl = slot.nodes[0];

    if (!(tableEl instanceof HTMLElement) || tableEl.tagName !== "TABLE" || isSelectionTouching(tableEl)) return false;
    let tableStart = 0;

    while (tableStart < effective.length) {
      let s = tableStart;

      while (s < effective.length && (effective.charCodeAt(s) === 32 || effective.charCodeAt(s) === 9 || effective.charCodeAt(s) === 13)) s += 1;
      if (s < effective.length && effective.charCodeAt(s) === 10) { tableStart = s + 1; continue; }
      break;
    }
    const firstNl = effective.indexOf("\n", tableStart);
    const secondNl = firstNl >= 0 ? effective.indexOf("\n", firstNl + 1) : -1;

    if (secondNl < 0) return false;
    const headerPrefix = effective.slice(0, secondNl + 1);
    const tbody = tableEl.querySelector(":scope > tbody");

    if (!tbody) return false;
    if (slot.tableHeader !== headerPrefix || !slot.tableFrozenPrefix || !effective.startsWith(slot.tableFrozenPrefix)) {
      for (const c of [...tbody.childNodes]) if (c.nodeType === Node.TEXT_NODE) c.remove();
      slot.tableHeader = headerPrefix;
      slot.tableFrozenPrefix = headerPrefix;
      slot.tableFrozenPlain = !TABLE_INLINE_SYNTAX.test(headerPrefix);
      slot.tableFrozenRowCount = 0;
      slot.tableFrozenTextLen = (tableEl.textContent?.length ?? 0) - (tbody.textContent?.length ?? 0);
    }

    const tailSlice = effective.slice(slot.tableFrozenPrefix.length);

    if (!isPurePipeRows(tailSlice)) return false;
    const freshNodes = topNodes(this.opts.render(headerPrefix + tailSlice), this.el);

    if (freshNodes.length !== 1 || !(freshNodes[0] instanceof HTMLElement) || freshNodes[0].tagName !== "TABLE") return false;
    const freshTbody = freshNodes[0].querySelector(":scope > tbody");

    if (!freshTbody) return false;
    const frozenRows = slot.tableFrozenRowCount ?? 0;
    const existingRows = tbody.children;
    const activeOldRows: Element[] = [];

    for (let i = frozenRows; i < existingRows.length; i += 1) activeOldRows.push(existingRows[i]!);
    const fadeSpans: Element[] = [];

    if (!isLive) {
      for (const fade of tableEl.querySelectorAll(".chunk-fade")) fadeSpans.push(fade);
    } else {
      for (const row of activeOldRows) {
        for (const fade of row.querySelectorAll(".chunk-fade")) fadeSpans.push(fade);
      }
    }
    if (fadeSpans.length > 0) unwrapAll(fadeSpans);
    const patchedTail = patchNodes(activeOldRows, [...freshTbody.children]);

    for (let r = 0; r < patchedTail.length; r += 1) {
      const want = patchedTail[r]!;
      const cur = tbody.children[frozenRows + r];

      if (!cur) tbody.append(want);
      else if (cur !== want) cur.replaceWith(want);
    }
    while (tbody.children.length > frozenRows + patchedTail.length) {
      tbody.children[tbody.children.length - 1]?.remove();
    }

    const baseOffset = slot.tableFrozenTextLen ?? 0;
    const tailTextLen = patchedTail.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
    const prevLen = slot.visibleLen;
    const nextLen = baseOffset + tailTextLen;
    const fades = slot.fades
      .filter((f) => now - f.at < D_STREAM_FADE && f.from < nextLen)
      .map((f) => ({ ...f, to: Math.min(f.to, nextLen) }));

    if (isLive && nextLen > prevLen) fades.push({ from: prevLen, to: nextLen, at: now });
    slot.visibleLen = nextLen;
    slot.repaired = effective;
    slot.fades = fades;
    if (isLive && fades.length > 0) wrapRanges(patchedTail, fades, now, baseOffset);

    if (patchedTail.length > 1) {
      let advancePos = 0;
      let frozenAddedRows = 0;
      let frozenAddedChars = 0;

      while (frozenAddedRows < patchedTail.length - 1) {
        const nl = tailSlice.indexOf("\n", advancePos);

        if (nl < 0) break;
        advancePos = nl + 1;
        frozenAddedChars += patchedTail[frozenAddedRows]!.textContent?.length ?? 0;
        frozenAddedRows += 1;
      }
      if (frozenAddedRows > 0) {
        const addedSlice = tailSlice.slice(0, advancePos);

        slot.tableFrozenPrefix += addedSlice;
        if (slot.tableFrozenPlain && TABLE_INLINE_SYNTAX.test(addedSlice)) slot.tableFrozenPlain = false;
        slot.tableFrozenRowCount = frozenRows + frozenAddedRows;
        slot.tableFrozenTextLen = baseOffset + frozenAddedChars;
      }
    }

    return true;
  }

  private renderCodeSlot(index: number, slot: MountedSlot, block: StreamBlock, now: number, isLive: boolean): void {
    const codeLive = isLive && !block.frozen;
    const direct = codeLive ? parseLiveCodeDirect(block.raw) : null;
    let lang: string;
    let fallbackCode: string | undefined;
    let fallbackRepaired: string | undefined;

    if (direct) {
      lang = direct.lang;
    } else {
      slot.lastCodeStart = undefined;
      slot.lastCodeEnd = undefined;
      const repaired = codeLive ? repairStreamingTail(block.raw).text : block.raw;

      if (!hasNonWsRange(repaired, 0, repaired.length)) return;
      const parsed = parseCodeFence(repaired);

      if (!parsed) {
        this.renderProseSlot(index, slot, block, repaired, "", now, codeLive);

        return;
      }
      lang = parsed.lang;
      fallbackCode = parsed.code;
      fallbackRepaired = repaired;
    }
    const isMermaid = lang.toLowerCase() === "mermaid";

    // WHY: 流式阶段的 Mermaid 源码尚未闭合，不能提前交给 withMermaidDiagrams 冻结成残图；等围栏收尾后再整块转成图表与折叠源码。
    if (isMermaid && !codeLive) {
      const code = fallbackCode ?? block.raw.slice(direct!.codeStart, direct!.codeEnd);
      const fullRepaired = fallbackRepaired ?? block.raw;
      const nodes = topNodes(this.opts.render(fullRepaired), this.el);

      this.mountSlotNodes(index, slot, nodes);
      const renderedCode = findCodeElement(slot.nodes);

      if (renderedCode) {
        slot.lastCodeEl = renderedCode;
        this.scheduleCodeHighlight(slot, renderedCode, code, lang, now, true);
      }
      slot.lastCodeText = code;
      slot.repaired = fullRepaired;
      slot.visibleLen = code.length;

      return;
    }

    let codeEl = slot.lastCodeEl?.isConnected ? slot.lastCodeEl : findCodeElement(slot.nodes);
    let created = false;

    if (!codeEl) {
      created = true;
      const initial = isMermaid ? "```mermaid\n\n```" : (fallbackRepaired ?? repairStreamingTail(block.raw).text);
      const nodes = topNodes(this.opts.render(initial), this.el);

      if (codeLive) for (const n of nodes) if (n instanceof HTMLElement) n.classList.add("stream-block-enter");
      this.mountSlotNodes(index, slot, nodes);
      codeEl = findCodeElement(slot.nodes);
    }
    if (!codeEl) return;
    slot.lastCodeEl = codeEl;

    let isPureAppend = false;
    let appended = "";

    if (
      !created
      && direct
      && slot.lastBlockStart === block.start
      && slot.lastCodeStart === direct.codeStart
      && slot.lastCodeEnd !== undefined
      && direct.codeEnd >= slot.lastCodeEnd
    ) {
      isPureAppend = true;
      appended = direct.codeEnd > slot.lastCodeEnd ? block.raw.slice(slot.lastCodeEnd, direct.codeEnd) : "";
    } else if (!created) {
      const code = fallbackCode ?? block.raw.slice(direct!.codeStart, direct!.codeEnd);
      const prevCode = slot.lastCodeText ?? "";

      isPureAppend = code.startsWith(prevCode);
      appended = isPureAppend ? code.slice(prevCode.length) : "";
    }

    if (isPureAppend && appended.length > 0 && !isSelectionTouching(codeEl)) {
      const span = fadeSpan(0);

      span.textContent = appended;
      codeEl.append(span);
    } else if ((created || !isPureAppend) && !isSelectionTouching(codeEl)) {
      const code = fallbackCode ?? block.raw.slice(direct!.codeStart, direct!.codeEnd);

      codeEl.textContent = code;
    }

    const code = fallbackCode ?? block.raw.slice(direct!.codeStart, direct!.codeEnd);
    const eager = !codeLive || created || appended.includes("\n");

    if (direct) {
      slot.lastBlockStart = block.start;
      slot.lastCodeStart = direct.codeStart;
      slot.lastCodeEnd = direct.codeEnd;
    }
    slot.lastCodeText = code;
    slot.repaired = fallbackRepaired ?? "";
    slot.visibleLen = code.length;
    this.scheduleCodeHighlight(slot, codeEl, code, lang, now, eager);
  }

  private scheduleCodeHighlight(
    slot: MountedSlot,
    codeEl: HTMLElement,
    code: string,
    lang: string,
    now: number,
    eager: boolean,
  ): void {
    if (!code.length) return;
    if (!eager && slot.lastHighlightAt && now - slot.lastHighlightAt < HIGHLIGHT_INTERVAL) return;
    slot.lastHighlightAt = now;
    const key = `stream:${this.id}:${slot.index}`;
    const immediate = getCodeHighlighter().request(key, code, lang, (res) => {
      if (!codeEl.isConnected || isSelectionTouching(codeEl)) return;
      const latest = slot.lastCodeText ?? "";

      if (latest === res.code) {
        codeEl.innerHTML = res.html;
      } else if (latest.startsWith(res.code)) {
        codeEl.innerHTML = `${res.html}<span>${escHtml(latest.slice(res.code.length))}</span>`;
      }
    });

    if (immediate !== null && !isSelectionTouching(codeEl)) {
      codeEl.innerHTML = immediate;
    }
  }

  private renderCardSlot(index: number, slot: MountedSlot, block: StreamBlock, now: number, final: boolean): void {
    const closeTags = slot.lastCardCloseTags !== undefined && block.raw.length >= slot.raw.length && block.raw.slice(0, slot.raw.length) === slot.raw
      ? slot.lastCardCloseTags + countCharFrom(block.raw, 62, slot.raw.length)
      : countCharFrom(block.raw, 62, 0);
    const tagChanged = closeTags !== (slot.lastCardCloseTags ?? -1);

    if (!final && !block.frozen && !tagChanged && slot.lastStructuralAt && now - slot.lastStructuralAt < CARD_INTERVAL) return;
    slot.lastCardCloseTags = closeTags;
    slot.lastStructuralAt = now;

    const html = this.opts.render(block.raw);
    const existingCard = slot.nodes.find((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains("gen-card"));

    if (existingCard && existingCard.parentNode === this.el) {
      this.mountSlotNodes(index, slot, patchCardNodes(existingCard, html));
    } else {
      const nodes = topNodes(html, this.el);

      this.mountSlotNodes(index, slot, nodes);
    }
    slot.repaired = block.raw;
    slot.visibleLen = slot.nodes.reduce((sum, n) => sum + (n.textContent?.length ?? 0), 0);
  }
}

const reveals = new WeakMap<HTMLElement, Reveal>();

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

// WHY: 暂时显示所有已收到的内容。丢弃当前动效进度，后续增量仍能接管同一个气泡。
export function showReceivedText(el: HTMLElement, render: Options["render"]): void {
  const reveal = reveals.get(el);
  if (reveal) {
    reveal.flush();
    reveals.delete(el);
  } else {
    patchAnswer(el, render(el.dataset.markdown ?? ""));
    highlightStaticCodeBlocks(el);
  }
  dropPlaceholders(el);
}

export function revealText(el: HTMLElement, text: string, opts: Options & { live: boolean; final: boolean; after?: () => void }): void {
  let reveal = reveals.get(el);
  const before = el.dataset.markdown;

  el.dataset.markdown = text;
  if (!opts.live || reducedMotion()) {
    if (reveal) {
      reveal.update(text, opts.final, opts.after);
      reveal.flush();

      return;
    }
    patchAnswer(el, opts.render(text));
    highlightStaticCodeBlocks(el);
    if (opts.final || !opts.live) dropPlaceholders(el);
    opts.after?.();

    return;
  }

  if (!reveal) {
    reveal = new Reveal(el, opts);
    reveals.set(el, reveal);
    if (before && /<sketch\s/.test(before) && el.childNodes.length) reveal.resume(before);
  }
  reveal.update(text, opts.final, opts.after);
}
