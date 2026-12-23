import { createElement as icon, TextQuote, X } from "lucide";
import { QUOTE_AROUND_MAX, QUOTE_NOTE_MAX, QUOTE_TEXT_MAX, type QuoteAttachment } from "../../../shared/quote.js";

const CHROME = ".answer-actions,.answer-panel,.msg-hover-actions,.user-msg-quotes,.fill-undo-result,.quote-pop";
const PENDING = "quoted";
const FLASH = "quote-flash";
const FLASH_MS = 1600;
const GAP = 6;
const EDGE = 8;

const bare = (text: string): string => text.replace(/\s+/g, "");

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function messageOf(node: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;

  return el?.closest<HTMLElement>(".msg.assistant, .msg.user") ?? null;
}

const inChrome = (node: Node): boolean => !!(node instanceof Element ? node : node.parentElement)?.closest(CHROME);

function bodyRange(message: HTMLElement): Range {
  const range = document.createRange();
  const userText = message.classList.contains("user") ? message.querySelector(":scope > .user-msg-text") : null;

  if (userText) { range.selectNodeContents(userText); return range; }
  range.selectNodeContents(message);
  const tail = message.querySelector(":scope > .answer-actions, :scope > .msg-hover-actions");

  if (tail) range.setEndBefore(tail);

  return range;
}

interface Picked { message: HTMLElement; range: Range; text: string }

function pickedPassage(): Picked | null {
  const selection = getSelection();

  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();

  if (inChrome(range.startContainer)) return null;
  const message = messageOf(range.startContainer);
  const text = selection.toString().trim();

  if (!message || !text) return null;
  const body = bodyRange(message);

  if (range.compareBoundaryPoints(Range.START_TO_START, body) < 0) return null;

  if (range.compareBoundaryPoints(Range.END_TO_END, body) > 0) range.setEnd(body.endContainer, body.endOffset);

  if (inChrome(range.endContainer)) return null;

  return bare(range.toString()) === bare(text) ? { message, range, text } : null;
}

function quoteOf({ message, range, text }: Picked): QuoteAttachment {
  const body = bodyRange(message);
  const before = body.cloneRange();
  before.setEnd(range.startContainer, range.startOffset);
  const after = body.cloneRange();
  after.setStart(range.endContainer, range.endOffset);
  const seq = Number(message.dataset.historySeqs?.split(",")[0]);

  return {
    id: `quote_${crypto.randomUUID()}`,
    type: "quote",
    name: oneLine(text).slice(0, 80),
    text: text.slice(0, QUOTE_TEXT_MAX),
    from: message.classList.contains("user") ? "user" : "assistant",
    before: oneLine(before.toString()).slice(-QUOTE_AROUND_MAX),
    after: oneLine(after.toString()).slice(0, QUOTE_AROUND_MAX),
    ...(seq > 0 ? { seq } : {}),
  };
}

function findIn(message: HTMLElement, quote: QuoteAttachment): Range | null {
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  const spots: Array<[Text, number]> = [];
  let flat = "";

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest(CHROME)) continue;

    for (let i = 0; i < node.length; i++) {
      if (/\s/.test(node.data[i]!)) continue;
      flat += node.data[i];
      spots.push([node, i]);
    }
  }

  const text = bare(quote.text);
  const lead = bare(quote.before);
  const near = flat.indexOf(lead + text);
  const at = near >= 0 ? near + lead.length : flat.indexOf(text);

  if (at < 0) return null;
  const [first, last] = [spots[at]!, spots[at + text.length - 1]!];
  const range = document.createRange();
  range.setStart(...first);
  range.setEnd(last[0], last[1] + 1);

  return range;
}

function paint(name: string, ranges: Range[]): void {
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

export class QuoteSelection {
  private readonly pop = document.createElement("button");
  private picked: Picked | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: { messages: HTMLElement; add(quote: QuoteAttachment): void; onJump(): void }) {
    this.pop.type = "button";
    this.pop.className = "quote-pop";
    this.pop.hidden = true;
    this.pop.append(icon(TextQuote, { "aria-hidden": "true" }), "引用");
    document.body.append(this.pop);
    this.pop.addEventListener("pointerdown", event => event.preventDefault());
    this.pop.addEventListener("mousedown", event => event.preventDefault());
    this.pop.addEventListener("click", () => this.take());
    document.addEventListener("pointerdown", event => { if (!(event.target instanceof Node && this.pop.contains(event.target))) this.hide(); });
    document.addEventListener("pointerup", event => { if (event.target instanceof Node && !this.pop.contains(event.target)) setTimeout(() => this.offer()); });
    document.addEventListener("dragend", () => this.offer());
    document.addEventListener("keydown", event => { if (event.key === "Escape") this.hide(); });
    document.addEventListener("selectionchange", () => { if (getSelection()?.isCollapsed) this.hide(); });
    opts.messages.addEventListener("scroll", () => this.place(), { passive: true });
    addEventListener("resize", () => this.place());
  }

  mark(quotes: readonly QuoteAttachment[]): void {
    paint(PENDING, quotes.flatMap(quote => this.find(quote) ?? []));
  }

  jump(quote: QuoteAttachment): void {
    const range = this.find(quote);

    if (!range) return;
    this.opts.onJump();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    range.startContainer.parentElement?.scrollIntoView({ block: "center", behavior: still ? "instant" : "smooth" });
    clearTimeout(this.flashTimer);
    paint(FLASH, [range]);
    this.flashTimer = setTimeout(() => paint(FLASH, []), FLASH_MS);
  }

  private find(quote: QuoteAttachment): Range | null {
    const all = [...this.opts.messages.querySelectorAll<HTMLElement>(`.msg.${quote.from}`)].reverse();
    const own = all.filter(el => quote.seq !== undefined && el.dataset.historySeqs?.split(",").includes(String(quote.seq)));

    for (const message of [...own, ...all]) {
      const range = findIn(message, quote);

      if (range) return range;
    }

    return null;
  }

  private offer(): void {
    this.picked = pickedPassage();

    if (!this.picked || !this.opts.messages.contains(this.picked.message)) return this.hide();
    this.pop.hidden = false;
    this.place();
  }

  private place(): void {
    if (this.pop.hidden || !this.picked) return;
    const rects = [...this.picked.range.getClientRects()].filter(rect => rect.width > 0);
    const view = this.opts.messages.getBoundingClientRect();
    const first = rects[0], last = rects.at(-1);

    if (!first || !last) return this.hide();
    const { offsetWidth: width, offsetHeight: height } = this.pop;
    const below = last.bottom + GAP;
    const top = below + height <= view.bottom ? below : first.top - GAP - height;
    this.pop.style.visibility = last.bottom < view.top || first.top > view.bottom || top < view.top ? "hidden" : "";
    this.pop.style.top = `${top}px`;
    this.pop.style.left = `${Math.min(Math.max(last.right - width, EDGE), innerWidth - width - EDGE)}px`;
  }

  private take(): void {
    if (!this.picked) return;
    const quote = quoteOf(this.picked);
    this.hide();
    getSelection()?.removeAllRanges();
    this.opts.add(quote);
  }

  private hide(): void {
    this.pop.hidden = true;
    this.picked = null;
  }
}

export interface QuoteTileDeps {
  jump(quote: QuoteAttachment): void;
  remove(): void;
  write(note: string): void;
  keydown(event: KeyboardEvent): void;
}

function quoteButton(quote: QuoteAttachment, jump: (quote: QuoteAttachment) => void): HTMLButtonElement {
  const open = document.createElement("button");
  open.type = "button";
  open.className = "quote-text";
  open.title = "回到原文";
  const mark = document.createElement("i");
  mark.className = "quote-mark";
  mark.append(icon(TextQuote, { "aria-hidden": "true" }));
  const text = document.createElement("span");
  text.textContent = oneLine(quote.text);
  open.append(mark, text);
  open.addEventListener("click", () => jump(quote));

  return open;
}

function numberTiles(tiles: readonly HTMLElement[]): void {
  tiles.forEach((tile, index) => {
    if (tiles.length > 1) tile.dataset.number = String(index + 1);
    else delete tile.dataset.number;
    tile.querySelector(".quote-mark")?.setAttribute("data-number", tile.dataset.number ?? "");
  });
}

export function quoteTile(quote: QuoteAttachment, deps: QuoteTileDeps): HTMLElement {
  const tile = document.createElement("div");
  tile.className = "quote-tile";
  const head = document.createElement("div");
  head.className = "quote-head";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "quote-remove";
  close.title = "去掉这一块";
  close.setAttribute("aria-label", "去掉这一块");
  close.append(icon(X, { "aria-hidden": "true" }));
  close.addEventListener("click", () => deps.remove());
  head.append(quoteButton(quote, deps.jump), close);
  const note = document.createElement("textarea");
  note.className = "quote-note";
  note.rows = 1;
  note.maxLength = QUOTE_NOTE_MAX;
  note.placeholder = "针对这段，想问什么？";
  note.setAttribute("aria-label", `针对「${quote.name.slice(0, 30)}」写的话`);
  note.value = quote.note ?? "";
  note.addEventListener("input", () => deps.write(note.value));
  note.addEventListener("keydown", event => deps.keydown(event));
  tile.append(head, note);

  return tile;
}

export function sentQuotes(quotes: readonly QuoteAttachment[], jump: (quote: QuoteAttachment) => void): HTMLElement {
  const box = document.createElement("div");
  box.className = "user-msg-quotes";
  const blocks = quotes.map(quote => {
    const block = document.createElement("div");
    block.className = "user-msg-quote";
    block.append(quoteButton(quote, jump));

    if (quote.note?.trim()) {
      const note = document.createElement("p");
      note.textContent = quote.note.trim();
      block.append(note);
    }

    return block;
  });
  numberTiles(blocks);
  box.append(...blocks);

  return box;
}

export function syncQuoteStrip(strip: HTMLElement): void {
  const tiles = [...strip.querySelectorAll<HTMLElement>(".quote-tile:not(.removing)")];
  strip.hidden = tiles.length === 0;
  numberTiles(tiles);
}
