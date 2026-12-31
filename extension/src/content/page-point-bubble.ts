import { createElement as icon, ArrowUp, ArrowUpRight, LocateFixed, Mic, MousePointer2, PanelRight, RotateCcw, Square, X } from "lucide";
import type { PickRect } from "../../../shared/page-pick.js";
import type { PointTab } from "../../../shared/page-point.js";
import { createTabFileIcon } from "../shared/tab-file-icon.js";
import { pickSpot, type Spot } from "./bubble-spot.js";

const GAP = 10;
const MARGIN = 10;
const HARD_SPACE = String.fromCharCode(160);

export const BUBBLE_STYLES = `
.bubble { position: fixed; left: 0; top: 0; width: max-content; min-width: 240px; max-width: min(348px, calc(100vw - 20px)); pointer-events: auto; border-radius: var(--r-outer); background: var(--ink-glass); backdrop-filter: blur(22px) saturate(1.4); -webkit-backdrop-filter: blur(22px) saturate(1.4); box-shadow: var(--specular), var(--shadow); color: var(--ink-fg); font: var(--t-ui)/1.55 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif; -webkit-font-smoothing: antialiased; transition: transform .26s var(--ease-out); animation: bb-in .18s var(--ease-out); cursor: default; }
.bubble button { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 26px; padding: 0 8px; border: 0; border-radius: var(--r-small); background: transparent; color: var(--ink-mute); font: inherit; font-size: var(--t-tiny); cursor: pointer; white-space: nowrap; }
.bubble button[hidden] { display: none; }
.bubble button:hover { background: var(--ink-hover); color: var(--ink-fg); }
.bubble button:focus-visible { outline: 2px solid var(--pen); outline-offset: -1px; }
.bubble button svg { width: 13px; height: 13px; }
.bubble .setup { display: grid; gap: 3px; padding: 13px 15px 5px; font-size: var(--t-meta); color: var(--ink-fg-2); }
.setup strong { color: var(--ink-fg); font-size: var(--t-body); }
.bubble:has(.setup) .row { flex-wrap: wrap; padding: 6px 12px 12px 15px; align-items: center; }
.bubble:has(.setup) .editor { flex-basis: 100%; margin-bottom: 6px; }
.bubble:has(.setup) :is(.send, .mic) { display: none; }
.bubble .connect-model { display: none; margin-left: auto; background: var(--ink-fg); color: var(--ink); font-weight: 500; height: 30px; padding: 0 12px; }
.bubble:has(.setup) .connect-model { display: inline-flex; }
.bubble .connect-model:hover { background: var(--ink-fg); color: var(--ink); opacity: .87; }
.out { padding: 11px 14px 4px; max-height: min(320px, 46vh); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.out .answer { font-size: 13.5px; line-height: 1.65; overflow-wrap: anywhere; }
.out .answer > :first-child { margin-top: 0; } .out .answer > :last-child { margin-bottom: 0; }
.out .answer p, .out .answer ul, .out .answer ol { margin: 6px 0; } .out .answer ul, .out .answer ol { padding-left: 18px; }
.out .answer a { color: var(--pen); } .out .answer table { border-collapse: collapse; font-size: var(--t-meta); } .out .answer td, .out .answer th { padding: 4px 8px; border-bottom: 1px solid var(--ink-rule); text-align: left; }
.status { display: flex; align-items: center; gap: 8px; padding: 10px 14px 2px; color: var(--ink-fg-2); font-size: var(--t-meta); }
.status::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--pen); animation: bb-pulse 1.1s ease-in-out infinite; }
.note { padding: 9px 14px 0; font-size: var(--t-meta); color: var(--ink-fg-2); } .note b { color: var(--ink-fg); font-weight: 600; } .note.warn { color: var(--warn); }
.acts { display: flex; align-items: center; gap: 2px; padding: 5px 8px 0; } .acts .grow { flex: 1; } .bubble .acts .undo, .bubble .acts .open-tab { color: var(--ink-fg); font-weight: 600; background: var(--ink-raised); } .bubble .acts .open-tab { gap: 5px; } .bubble .acts .open-tab:disabled { opacity: .65; cursor: default; background: transparent; color: var(--ink-mute); } .bubble .acts .tab-glyph { display: inline-grid; place-items: center; width: 15px; height: 15px; border-radius: 4px; overflow: hidden; flex: none; } .bubble .acts .tab-glyph img { width: 14px; height: 14px; object-fit: contain; display: block; } .bubble .acts .tab-glyph[data-file-kind] { background: color-mix(in srgb, var(--pen) 12%, transparent); color: var(--pen); } .bubble .acts .tab-glyph[data-file-kind="pdf"] { background: color-mix(in srgb, var(--warn) 13%, transparent); color: var(--warn); } .bubble .acts .tab-glyph[data-file-kind="sheet"], .bubble .acts .tab-glyph[data-file-kind="audio"] { background: color-mix(in srgb, var(--ink-fg) 9%, transparent); color: var(--ink-fg-2); } .bubble .acts .tab-glyph svg { width: 11.5px; height: 11.5px; } .bubble .acts .locate { color: var(--pen); font-weight: 500; } .bubble .acts .locate:hover { background: color-mix(in srgb, var(--pen) 11%, transparent); color: var(--pen); }
.row { display: flex; align-items: flex-end; gap: 4px; padding: 7px 7px 7px 13px; }
.editor { position: relative; flex: 1; min-width: 0; min-height: 26px; max-height: 120px; padding: 3px 0; overflow: auto; outline: none; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 20px; cursor: text; user-select: text; -webkit-user-select: text; }
.editor[data-hint]::after { content: attr(data-hint); color: var(--ink-mute); pointer-events: none; }
.token { display: inline-flex; align-items: center; gap: 4px; max-width: 150px; height: 20px; margin: 0 1px; padding: 0 7px 0 3px; border-radius: 6px; background: color-mix(in srgb, var(--pen) 13%, transparent); color: var(--pen); font-size: var(--t-meta); font-weight: 600; line-height: 20px; vertical-align: top; user-select: none; -webkit-user-select: none; }
.token i { flex: none; min-width: 14px; height: 14px; border-radius: 4px; background: var(--pen); color: var(--on-pen); font: 600 10px/14px -apple-system, sans-serif; text-align: center; } .token span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .token[data-secret] { color: var(--warn); }
.bubble .send { flex: none; width: 26px; padding: 0; border-radius: 50%; background: var(--ink-fg); color: var(--ink); } .bubble .send:hover { background: var(--ink-fg); color: var(--ink); } .bubble .send:disabled { opacity: .3; cursor: default; } .bubble .mic { flex: none; width: 26px; padding: 0; border-radius: 50%; } .bubble .mic.listening { background: color-mix(in srgb, var(--pen) 16%, transparent); color: var(--pen); animation: bb-pulse 1.1s ease-in-out infinite; } .bubble .mic:disabled { opacity: .35; cursor: default; } .bubble .close { width: 26px; padding: 0; }
.bubble:has(.out, .acts) { width: min(348px, calc(100vw - 20px)); }
.out .chart { line-height: 1.45; } .out .plot { padding-bottom: 8px; height: 166px; }
.elapsed { display: none; flex: none; color: var(--ink-mute); font-size: var(--t-tiny); font-variant-numeric: tabular-nums; white-space: nowrap; }
.busy .editor, .busy .close, .busy .mic { display: none; }
.busy .row { align-items: center; justify-content: flex-end; gap: 6px; padding: 6px 6px 6px 8px; }
.bubble.busy:not(:has(.out)) { display: flex; align-items: center; min-width: 0; }
.bubble.busy:not(:has(.out)) .status { padding: 0 4px 0 14px; white-space: nowrap; }
.bubble.busy:not(:has(.out)) .elapsed:not(:empty) { display: inline; }
.bubble.busy:has(.out) .row { padding: 4px 8px 8px 14px; }
@keyframes bb-in { from { opacity: 0; } } @keyframes bb-pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .bubble { transition: none; animation: none; } .status::before { animation: none; } }
`;

const viewWidth = () => document.documentElement.clientWidth || innerWidth;

function pointTabGlyph(tab: PointTab): HTMLElement {
  const glyph = document.createElement("span");
  glyph.className = "tab-glyph";
  glyph.setAttribute("aria-hidden", "true");

  if (tab.fileKind) {
    glyph.dataset.fileKind = tab.fileKind;
    glyph.append(createTabFileIcon(tab.fileKind));

    return glyph;
  }

  if (tab.iconDataUrl) {
    const img = document.createElement("img");
    img.alt = "";
    img.src = tab.iconDataUrl;
    img.onerror = () => { glyph.replaceChildren(icon(ArrowUpRight)); };
    glyph.append(img);

    return glyph;
  }

  glyph.append(icon(ArrowUpRight));

  return glyph;
}

export interface BubbleToken { id: string; number: number; title: string; secret: boolean }

interface BubbleHooks {
  submit(): void;
  stop(): void;
  dictate(): void;
  typed(): void;
  connect(): void;
  undo(): void;
  openTab(tabId: number): void;
  locate(): void;
  aim(): void;
  panel(): void;
  close(): void;
  dropped(ids: string[]): void;
  resized(): void;
}

export class PointBubble {
  private readonly el = document.createElement("div");
  private readonly editor = document.createElement("div");
  private readonly elapsed = document.createElement("span");
  private readonly mic = document.createElement("button");
  private readonly send = document.createElement("button");
  private readonly closer = document.createElement("button");
  private readonly head = document.createElement("div");
  private readonly tokens = new Map<string, HTMLElement>();
  private locateBtn: HTMLButtonElement | null = null;
  private tabBtn: HTMLButtonElement | null = null;
  private tabId: number | null = null;
  private panelBtn: HTMLButtonElement | null = null;
  private panelOpen = false;
  private caret: Range | null = null;
  private busy = false;
  private dictatePhase: "idle" | "starting" | "listening" | "transcribing" = "idle";
  private away = false;
  private spot = "";
  private trailing = false;
  private startedAt = 0;
  private clock: ReturnType<typeof setInterval> | undefined;
  private hint = "点一下网页，或直接打字/说话";

  constructor(private readonly root: ShadowRoot, private readonly hooks: BubbleHooks) {
    this.el.className = "bubble";
    this.el.hidden = true;
    this.editor.className = "editor";
    this.editor.contentEditable = "plaintext-only";
    this.editor.setAttribute("role", "textbox");
    this.editor.setAttribute("aria-label", "说说怎么处理选中的内容");
    this.elapsed.className = "elapsed";
    this.elapsed.setAttribute("aria-hidden", "true");
    this.mic.type = this.send.type = this.closer.type = "button";
    this.mic.className = "mic";
    this.send.className = "send";
    this.closer.className = "close";
    this.closer.append(icon(X));
    this.closer.title = "关闭（Esc）";
    this.closer.setAttribute("aria-label", "关闭");
    const row = document.createElement("div");
    row.className = "row";
    const connect = document.createElement("button");
    connect.type = "button";
    connect.className = "connect-model";
    connect.append("连接模型", icon(ArrowUpRight));
    connect.addEventListener("click", () => this.hooks.connect());
    row.append(this.editor, this.elapsed, this.mic, this.closer, this.send, connect);
    this.el.append(this.head, row);
    root.append(this.el);
    this.editor.addEventListener("input", () => { this.keepCaret(); this.reconcile(); this.refresh(); this.hooks.typed(); });
    for (const type of ["keyup", "pointerup"]) this.editor.addEventListener(type, () => this.keepCaret());
    this.mic.addEventListener("click", () => this.hooks.dictate());
    this.send.addEventListener("click", () => { if (this.busy) this.hooks.stop(); else this.hooks.submit(); });
    this.closer.addEventListener("click", () => this.hooks.close());
    new ResizeObserver(() => { if (this.visible) this.hooks.resized(); }).observe(this.el);
    this.refresh();
  }

  get visible(): boolean { return !this.el.hidden; }

  setPanelOpen(open: boolean): void {
    this.panelOpen = open;
    if (this.panelBtn) this.panelBtn.hidden = open;
  }

  get focused(): boolean { return this.root.activeElement === this.editor; }

  focus(): void {
    this.editor.focus({ preventScroll: true });
    const range = this.caret ?? this.endRange();
    const selection = this.selection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  covers(x: number, y: number): boolean {
    if (this.el.hidden || this.trailing) return false;
    const r = this.el.getBoundingClientRect();

    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  place(avoid: PickRect | null, near: { x: number; y: number } | null, fields: readonly PickRect[] = []): void {
    if (this.el.hidden) return;
    this.trailing = false;
    this.el.style.pointerEvents = "";
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    const r = avoid ?? { x: near?.x ?? viewWidth() / 2, y: near?.y ?? innerHeight / 2, width: 0, height: 0 };
    const px = near ? near.x - 24 : r.x;
    const fits = (x: number, y: number) => x >= MARGIN && y >= MARGIN && x + w <= viewWidth() - MARGIN && y + h <= innerHeight - MARGIN;
    const clampX = (x: number) => Math.max(MARGIN, Math.min(x, viewWidth() - w - MARGIN));
    const clampY = (y: number) => Math.max(MARGIN, Math.min(y, innerHeight - h - MARGIN));
    const options: Spot[] = [
      { name: "below", x: clampX(px), y: r.y + r.height + GAP },
      { name: "right", x: r.x + r.width + GAP, y: clampY(near ? near.y - 16 : r.y) },
      { name: "above", x: clampX(px), y: r.y - h - GAP },
      { name: "left", x: r.x - w - GAP, y: clampY(near ? near.y - 16 : r.y) },
      ...(fields.length ? [{ name: "corner", x: clampX(viewWidth()), y: clampY(innerHeight) }] : []),
    ];
    const over: Spot = this.busy
      ? { name: "over", x: clampX(r.x + r.width - w), y: Math.max(MARGIN, innerHeight - h - MARGIN) }
      : { name: "over", x: clampX((near?.x ?? r.x) + 14), y: clampY((near?.y ?? r.y) + 18) };
    const chosen = pickSpot(options.filter(({ x, y }) => fits(x, y)), { width: w, height: h }, r, fields, this.spot) ?? over;
    this.spot = chosen.name;
    const next = `translate(${Math.round(chosen.x)}px, ${Math.round(chosen.y)}px)`;
    if (this.el.style.transform !== next) this.el.style.transform = next;
  }

  trail(pointer: { x: number; y: number }): void {
    this.trailing = true;
    this.el.style.pointerEvents = "none";
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    const x = pointer.x + 18 + w <= viewWidth() - MARGIN ? pointer.x + 18 : pointer.x - w - 18;
    const y = pointer.y + 20 + h <= innerHeight - MARGIN ? pointer.y + 20 : pointer.y - h - 14;
    this.el.style.transform = `translate(${Math.round(Math.max(MARGIN, x))}px, ${Math.round(Math.max(MARGIN, y))}px)`;
  }

  show(): void { this.el.hidden = false; }

  hide(): void { this.el.hidden = true; }

  beneath<T>(read: () => T): T {
    const was = this.el.style.pointerEvents;
    this.el.style.pointerEvents = "none";
    try { return read(); } finally { this.el.style.pointerEvents = was; }
  }

  resetSpot(): void { this.spot = ""; }

  setTokens(list: readonly BubbleToken[]): void {
    const wanted = new Set(list.map(token => token.id));

    for (const [id, token] of this.tokens) if (!wanted.has(id)) { token.remove(); this.tokens.delete(id); }

    for (const token of list) {
      const known = this.tokens.get(token.id);

      if (known) { known.firstElementChild!.textContent = String(token.number); continue; }
      const el = document.createElement("span");
      el.className = "token";
      el.contentEditable = "false";
      el.dataset.id = token.id;
      el.dataset.title = token.title;
      if (token.secret) el.dataset.secret = "";
      const number = document.createElement("i");
      number.textContent = String(token.number);
      const name = document.createElement("span");
      name.textContent = token.title;
      el.append(number, name);
      this.insert(el);
      this.tokens.set(token.id, el);
    }

    if (list.length) this.hint = "想怎么处理？";
    this.refresh();
  }

  read(): { question: string; shown: string; written: boolean } {
    let question = "", shown = "", written = false;

    const walk = (node: Node) => {
      if (node instanceof HTMLElement && node.classList.contains("token")) {
        question += `[${node.firstElementChild!.textContent}]`;
        shown += `「${node.dataset.title}」`;
      } else if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.nodeValue ?? "").replaceAll(HARD_SPACE, " ");
        question += text;
        shown += text;
        if (text.trim()) written = true;
      } else if (node instanceof HTMLBRElement) { question += "\n"; shown += "\n"; }
      else for (const child of node.childNodes) walk(child);
    };

    for (const child of this.editor.childNodes) walk(child);

    return { question: question.trim(), shown: shown.replace(/ {2,}/g, " ").trim(), written };
  }

  clear(hint: string): void {
    this.editor.replaceChildren();
    this.tokens.clear();
    this.caret = null;
    this.hint = hint;
    this.refresh();
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.el.classList.toggle("busy", busy);
    this.editor.contentEditable = busy ? "false" : "plaintext-only";
    clearInterval(this.clock);
    this.clock = undefined;

    if (busy) {
      this.startedAt = Date.now();
      this.elapsed.textContent = "";
      this.clock = setInterval(() => this.tick(), 1_000);
    } else {
      this.startedAt = 0;
      this.elapsed.textContent = "";
    }

    this.refresh();
  }

  destroy(): void {
    clearInterval(this.clock);
    this.clock = undefined;
  }

  private tick(): void {
    const seconds = Math.floor((Date.now() - this.startedAt) / 1_000);

    if (seconds > 0) this.elapsed.textContent = `${seconds} 秒`;
  }

  // WHY: keep existing scrollable nodes mounted in place so streaming updates and finish transitions do not reset scrollTop or cancel scrollbar dragging.
  setHead(...parts: HTMLElement[]): void {
    const keep = new Set(parts);

    for (const child of [...this.head.children]) if (!keep.has(child as HTMLElement)) child.remove();
    let cursor = this.head.firstElementChild;

    for (const part of parts) {
      if (part === cursor) { cursor = cursor.nextElementSibling; continue; }
      this.head.insertBefore(part, cursor);
    }

    if (this.locateBtn && !this.head.contains(this.locateBtn)) this.locateBtn = null;
    if (this.tabBtn && !this.head.contains(this.tabBtn)) { this.tabBtn = null; this.tabId = null; }
  }

  dropTab(tabId: number, closed = false): void {
    if (!this.tabBtn || this.tabId !== tabId) return;

    if (closed) {
      this.tabBtn.disabled = true;
      this.tabBtn.replaceChildren(icon(ArrowUpRight), "那一页已关掉");
      this.tabBtn.title = "那一页已经关掉了";
      this.tabBtn.setAttribute("aria-label", "那一页已经关掉了");

      return;
    }

    this.tabBtn.remove();
    this.tabBtn = null;
    this.tabId = null;
  }

  setAway(away: boolean): void {
    this.away = away;
    if (this.locateBtn) this.locateBtn.hidden = !away;
  }

  status(text: string): HTMLElement {
    const el = document.createElement("div");
    el.className = "status";
    el.setAttribute("role", "status");
    el.textContent = text;

    return el;
  }

  showSetup(): void {
    const el = document.createElement("div");
    el.className = "setup";
    el.setAttribute("role", "status");
    const title = document.createElement("strong");
    title.textContent = "连接模型，继续提问";
    el.append(title, "选中的内容和问题会保留，连上后返回本页自动发送。");
    this.setHead(el);
  }

  note(text: string, extra = "", warn = false): HTMLElement {
    const el = document.createElement("div");
    el.className = warn ? "note warn" : "note";
    el.setAttribute("role", "status");
    const strong = document.createElement("b");
    strong.textContent = text;
    el.append(warn ? text : strong, extra ? ` ${extra}` : "");

    return el;
  }

  output(): HTMLElement {
    const el = document.createElement("div");
    el.className = "out";

    return el;
  }

  actions(undo: boolean, tab: PointTab | null = null): HTMLElement {
    const el = document.createElement("div");
    el.className = "acts";
    const button = (label: string, glyph: Parameters<typeof icon>[0], run: () => void, cls = "") => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = cls;
      item.append(icon(glyph), label);
      item.addEventListener("click", run);

      return item;
    };
    if (undo) el.append(button("撤回", RotateCcw, () => this.hooks.undo(), "undo"));
    this.tabBtn = null;
    this.tabId = null;

    if (tab) {
      const label = `切过去看：${tab.title.length > 30 ? `${tab.title.slice(0, 30)}…` : tab.title}`;
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "open-tab";
      openBtn.append(pointTabGlyph(tab), "切过去看");
      openBtn.addEventListener("click", () => { openBtn.disabled = true; this.hooks.openTab(tab.id); });
      openBtn.title = label;
      openBtn.setAttribute("aria-label", label);
      this.tabBtn = openBtn;
      this.tabId = tab.id;
      el.append(openBtn);
    }

    const locate = button("回到原处", LocateFixed, () => this.hooks.locate(), "locate");
    locate.title = "回到刚才指的位置";
    locate.hidden = !this.away;
    this.locateBtn = locate;
    const grow = document.createElement("span");
    grow.className = "grow";
    const panel = button("侧栏", PanelRight, () => this.hooks.panel());
    panel.hidden = this.panelOpen;
    this.panelBtn = panel;
    el.append(locate, grow, button("再指一处", MousePointer2, () => this.hooks.aim()), panel);

    return el;
  }

  private selection(): Selection | null {
    const scoped = this.root as ShadowRoot & { getSelection?: () => Selection | null };

    return scoped.getSelection?.() ?? getSelection();
  }

  private endRange(): Range {
    const range = document.createRange();
    range.selectNodeContents(this.editor);
    range.collapse(false);

    return range;
  }

  private keepCaret(): void {
    const selection = this.selection();

    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);

    if (this.editor.contains(range.startContainer)) this.caret = range.cloneRange();
  }

  private insert(el: HTMLElement): void {
    const range = this.caret && this.editor.contains(this.caret.startContainer) ? this.caret : this.endRange();
    range.deleteContents();
    const space = document.createTextNode(" ");
    range.insertNode(space);
    range.insertNode(el);
    const after = document.createRange();
    after.setStart(space, 1);
    after.collapse(true);
    this.caret = after;
  }

  private reconcile(): void {
    const gone = [...this.tokens].filter(([, el]) => !el.isConnected).map(([id]) => id);

    for (const id of gone) this.tokens.delete(id);
    if (gone.length) this.hooks.dropped(gone);
  }

  setDictating(phase: "idle" | "starting" | "listening" | "transcribing"): void {
    this.dictatePhase = phase;
    this.refresh();
  }

  insertText(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const range = this.caret && this.editor.contains(this.caret.startContainer) ? this.caret : this.endRange();
    range.deleteContents();
    const node = document.createTextNode(clean);
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    this.caret = after;
    this.refresh();
    this.focus();
  }

  private refresh(): void {
    const { written } = this.read();
    if (written) delete this.editor.dataset.hint;
    else this.editor.dataset.hint = this.hint;
    this.mic.classList.toggle("listening", this.dictatePhase === "listening");
    this.mic.disabled = this.busy || this.dictatePhase === "transcribing";
    this.mic.replaceChildren(icon(this.dictatePhase === "listening" ? Square : Mic));
    this.mic.title = this.dictatePhase === "starting" ? "取消听写" : this.dictatePhase === "listening" ? "说完再点一下" : this.dictatePhase === "transcribing" ? "正在转文字…" : "说话输入";
    this.mic.setAttribute("aria-label", this.mic.title);
    this.send.disabled = !this.busy && (!written || this.dictatePhase !== "idle");
    this.send.replaceChildren(icon(this.busy ? Square : ArrowUp));
    this.send.title = this.busy ? "停止" : "发送";
    this.send.setAttribute("aria-label", this.send.title);
  }
}
