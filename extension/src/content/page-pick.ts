import { evaluateCursorPrivacy, hasSecretText } from "../../../shared/cursor-ask.js";
import { PAGE_POINT_PORT, parsePointReply, pickedUrl, pointHistory, type PointAsk, type PointFromBackground, type PointTab, type PointToBackground, type PointTurn } from "../../../shared/page-point.js";
import { DEFAULT_POINT_SHORTCUT, matchesPointShortcut, parsePointShortcut, POINT_SHORTCUT_KEY, type PointShortcut } from "../../../shared/point-mode.js";
import { PTT_KEY, pttKeyOf } from "../shared/ptt.js";
import { isEditableTarget } from "../shared/ask-selection.js";
import { sanitizeAnswerHtml } from "../shared/answer-html.js";
import { renderMarkdownHtml } from "../shared/markdown.js";
import { patchChildren } from "../shared/patch-nodes.js";
import { READABLE_TABLE_STYLES, withReadableTables } from "../shared/readable-tables.js";
import { parseSelectionTable, renderSelectionChartWidget } from "../shared/table-chart.js";
import { extensionAlive, tell } from "./alive.js";
import { calm, PageEdits, resolveOriginalElement, visibleEditElement } from "./page-edits.js";
import { BUBBLE_STYLES, PointBubble } from "./page-point-bubble.js";
import { PAGE_PICK_PORT, PICK_LINKS_MAX, PICK_MAX, PICK_MEDIA_MAX, PICK_NEAR_MAX, PICK_TEXT_MAX, PICK_TITLE_MAX, type PagePick, type PagePickLink, type PagePickMedia, type PickFromPage, type PickRect, type PickToPage } from "../../../shared/page-pick.js";
import { OVERLAY_ATTR } from "../shared/overlay.js";
import { syncColorTone } from "../shared/color-tone.js";
import { randomId } from "../shared/random-id.js";
import { CHART_STYLES, PAPER_TOKENS } from "./ask-styles.js";
import { buildAimStack, rectOfElement, serializeElementText } from "./point-dom.js";
import { intersectRect, isRectAway, isScrollDrifted, locateBehavior, scrollDrift, type ScrollMark } from "./point-locate.js";

const HOST_ATTR = "data-sideagent-page-pick";
const DRAG_PX = 10;
const REGION_MIN_PX = 20;
const CAPTURE_WAIT_MS = 5_000;
const SPARSE_TEXT = 40;
const TABLE_SCREENS = 1.5;
const LEAP_TIMES = 40;
const WRAPPER_SHARE = 0.7;
const REVEAL_MIN = 1;
const REVEAL_FRAMES = 14;
const BEACON_MS = 1_100;
const HEADINGS = "h1,h2,h3,h4,figcaption,caption";
const OVERLAYS = `[${OVERLAY_ATTR}],[${HOST_ATTR}],[data-sideagent-ask],[data-sideagent-cursor-ask]`;

const STYLES = `${PAPER_TOKENS}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.catcher { position: fixed; inset: 0; cursor: crosshair; user-select: none; -webkit-user-select: none; touch-action: none; }
.box { position: fixed; border-radius: 6px; pointer-events: none; }
.aim { background: color-mix(in srgb, var(--pen) 20%, transparent); }
.drag { background: color-mix(in srgb, var(--pen) 12%, transparent); box-shadow: inset 0 0 0 1.5px var(--pen); }
.kept { box-shadow: 0 0 0 2px var(--pen), 0 0 0 4px var(--ink-glass); }
.kept.fresh { animation: pk-in .2s var(--ease-out); }
.number { position: absolute; left: -8px; top: -8px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: var(--pen); color: var(--on-pen); font: 600 12px/20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; text-align: center; }
@keyframes pk-in { from { opacity: 0; } to { opacity: 1; } }
.kept.resting { box-shadow: 0 0 0 1px var(--pen-soft); }
.kept.beacon { background: color-mix(in srgb, var(--pen) 10%, transparent); }
.writing { box-shadow: 0 0 0 1.5px var(--pen), 0 0 18px 2px var(--pen-soft); background: linear-gradient(100deg, transparent 30%, var(--pen-soft) 50%, transparent 70%) 0 0 / 220% 100%; animation: pk-sweep 1.2s linear infinite; opacity: .8; }
@keyframes pk-sweep { from { background-position: 160% 0; } to { background-position: -60% 0; } }
@media (prefers-reduced-motion: reduce) { .kept.fresh, .writing { animation: none; } }
${CHART_STYLES}
${BUBBLE_STYLES}
${READABLE_TABLE_STYLES}`;

interface OriginScroller { el: Element; top: number; left: number }

interface PickOrigin { win: ScrollMark; scrollers: OriginScroller[]; rect: PickRect }

interface Kept { id: string; element: HTMLElement; offset: PickRect | null; origin: PickOrigin; fresh: boolean; pick: PagePick; image: string }

interface LiveOutput { box: HTMLElement; chartSlot: string; chart: HTMLElement | null; answerText: string; answer: HTMLElement | null }

const viewRect = (): PickRect => ({ x: 0, y: 0, width: document.documentElement.clientWidth || innerWidth, height: innerHeight });

function captureOrigin(element: HTMLElement, rect: PickRect, includeSelf = false): PickOrigin {
  const scrollers: OriginScroller[] = [];

  for (let el: HTMLElement | null = includeSelf ? element : element.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (/auto|scroll|overlay/.test(style.overflowY) || /auto|scroll|overlay/.test(style.overflowX)) scrollers.push({ el, top: el.scrollTop, left: el.scrollLeft });
  }

  return { win: { top: scrollY, left: scrollX }, scrollers, rect };
}

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

const webHref = (raw: string | null | undefined): string | null => {
  try {
    const url = new URL(raw ?? "", location.href);

    return /^https?:$/.test(url.protocol) && url.href.length <= 2000 ? url.href : null;
  } catch { return null; }
};

const overlaps = (a: PickRect, b: DOMRect | PickRect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function headingBefore(el: Element): string {
  for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
    for (let prev = cur.previousElementSibling; prev; prev = prev.previousElementSibling) {
      const heading = prev.matches(HEADINGS) ? prev : [...prev.querySelectorAll(HEADINGS)].at(-1);
      const text = squash(heading?.textContent);

      if (text) return text;
    }
  }

  return "";
}

function linksOf(root: HTMLElement, within?: PickRect): PagePickLink[] {
  const own = root.closest<HTMLAnchorElement>("a[href]");
  const out = new Map<string, PagePickLink>();

  for (const anchor of [...(own ? [own] : []), ...root.querySelectorAll<HTMLAnchorElement>("a[href]")]) {
    const href = webHref(anchor.getAttribute("href"));

    if (!href || out.has(href) || (within && !overlaps(within, anchor.getBoundingClientRect()))) continue;
    out.set(href, { text: squash(anchor.innerText || anchor.getAttribute("aria-label") || anchor.querySelector("img")?.alt).slice(0, 120), href });
    if (out.size >= PICK_LINKS_MAX) break;
  }

  return [...out.values()];
}

function mediaOf(root: HTMLElement, within?: PickRect): PagePickMedia[] {
  const out = new Map<string, PagePickMedia>();

  for (const el of [root, ...root.querySelectorAll<HTMLElement>("img,video")]) {
    const kind = el instanceof HTMLImageElement ? "image" : el instanceof HTMLVideoElement ? "video" : null;

    if (!kind || (within && !overlaps(within, el.getBoundingClientRect()))) continue;
    const media = el as HTMLImageElement | HTMLVideoElement;
    const src = webHref(media.currentSrc || media.getAttribute("src"));

    if (!src || (el.getBoundingClientRect().width < 24)) continue;
    out.set(src, { kind, src });
    if (out.size >= PICK_MEDIA_MAX) break;
  }

  return [...out.values()];
}

function textWithin(root: HTMLElement, rect: PickRect): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const parts: string[] = [];
  let size = 0;

  for (let node = walker.nextNode(); node && size < PICK_TEXT_MAX; node = walker.nextNode()) {
    const text = squash(node.nodeValue);
    const parent = node.parentElement;

    if (!text || !parent || parent.closest("script,style,noscript,template") || !parent.checkVisibility({ visibilityProperty: true })) continue;
    range.selectNodeContents(node);

    if (![...range.getClientRects()].some(line => overlaps(rect, line))) continue;
    parts.push(text);
    size += text.length + 1;
  }

  return parts.join("\n").slice(0, PICK_TEXT_MAX);
}

function locatorOf(el: Element): string | undefined {
  const unique = (selector: string) => {
    try { return selector.length <= 300 && document.querySelectorAll(selector).length === 1; } catch { return false; }
  };
  let path = "";

  for (let cur: Element | null = el; cur && cur !== document.documentElement; cur = cur.parentElement) {
    const id = cur.id && `#${CSS.escape(cur.id)}`;

    if (id && unique(id)) return unique(`${id}${path}`) ? `${id}${path}` : undefined;
    const tag = cur.tagName.toLowerCase();
    const same = [...(cur.parentElement?.children ?? [])].filter(sibling => sibling.tagName === cur!.tagName);
    path = ` > ${tag}${same.length > 1 ? `:nth-of-type(${same.indexOf(cur) + 1})` : ""}${path}`;
    const selector = path.slice(3);

    if (unique(selector)) return selector;
  }

  return undefined;
}

const FIELDS = "input:not([type=hidden]),textarea,select,[contenteditable=true]";

function fieldName(el: HTMLElement): string {
  if (!el.matches(FIELDS)) return "";
  const label = "labels" in el ? (el as HTMLInputElement).labels?.[0] : undefined;
  const words = label ? [...label.childNodes].filter(node => !node.contains(el)).map(node => node.textContent).join(" ") : "";

  return squash(words) || squash(el.getAttribute("placeholder")) || squash(el.getAttribute("name"));
}

function nameOf(el: HTMLElement, text: string): string {
  const own = squash(el.getAttribute("aria-label") || fieldName(el) || (el instanceof HTMLImageElement ? el.alt : "") || el.querySelector(HEADINGS)?.textContent);
  const graphic = el.matches("svg,canvas,img,video,table,figure,form,fieldset,ul,ol") || squash(text).length < 2;
  const name = own || (graphic ? headingBefore(el) : "") || squash(text) || squash(el.querySelector("img[alt]")?.getAttribute("alt"));

  return (name || { img: "图片", video: "视频", svg: "图形", canvas: "图形", table: "表格", form: "表单", ul: "列表", ol: "列表" }[el.tagName.toLowerCase()] || "网页区域").slice(0, PICK_TITLE_MAX);
}

function nearOf(el: Element, text: string): string {
  if (squash(text).length >= SPARSE_TEXT) return "";

  let cur = el.parentElement;

  for (let level = 0; cur && level < 4 && !cur.matches("body,main,[role=main]"); level++, cur = cur.parentElement) {
    const around = squash(cur.innerText);

    if (around.length > PICK_NEAR_MAX) break;

    if (around && around !== squash(text) && !hasSecretText(around)) return around;
  }

  const heading = headingBefore(el).slice(0, PICK_NEAR_MAX);

  return heading !== squash(text) && !hasSecretText(heading) ? heading : "";
}

function describe(el: HTMLElement, region: PickRect | null): Omit<PagePick, "tabId" | "id"> {
  const text = (region ? textWithin(el, region) : serializeElementText(el)).slice(0, PICK_TEXT_MAX);
  const near = nearOf(el, text);
  const links = linksOf(el, region ?? undefined);
  const media = mediaOf(el, region ?? undefined);
  const locator = region ? undefined : locatorOf(el);

  return {
    title: region ? (headingBefore(el) || squash(text) || "框选的画面").slice(0, PICK_TITLE_MAX) : nameOf(el, text),
    url: location.href.slice(0, 2000),
    pageTitle: document.title.slice(0, 300),
    text,
    ...(near ? { near } : {}),
    ...(links.length ? { links } : {}),
    ...(media.length ? { media } : {}),
    ...(locator ? { locator } : {}),
    ...(hasSecretText(text) ? { secret: true as const } : {}),
  };
}

function hitAt(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);

  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);

    if (!inner || inner === hit) break;
    hit = inner;
  }

  return hit;
}

const area = (el: Element) => { const r = el.getBoundingClientRect(); return Math.max(1, r.width * r.height); };

function wholeTable(el: HTMLElement): HTMLElement {
  const table = el.matches("td,th,tr") ? el.closest<HTMLElement>("table") : null;

  if (!table) return el;
  // WHY: some sites lay out whole pages with <table>; only a table with its own headers is one thing to point at.
  const data = !!table.querySelector("th,caption") && !table.querySelector("table");

  return data && table.getBoundingClientRect().height <= innerHeight * TABLE_SCREENS ? table : el.closest<HTMLElement>("tr") ?? el;
}

function targetAt(x: number, y: number): HTMLElement | null {
  const hit = hitAt(x, y);
  const stack = buildAimStack(hit, OVERLAY_ATTR, HOST_ATTR);
  const plain = hit instanceof HTMLElement && hit !== document.body && hit !== document.documentElement && !hit.closest(OVERLAYS) && squash(hit.innerText).length > 0 ? hit : null;
  // WHY: in the gap between blocks the hit is the page's own wrapper, which nobody means to point at.
  const wrapper = plain && (plain.matches("main,[role=main]") || area(plain) > innerWidth * innerHeight * WRAPPER_SHARE);
  const nearest = stack[0]?.element ?? (wrapper ? null : plain);
  // WHY: rows a few pixels tall are skipped as containers, which would jump from one line to the whole list.
  const leap = plain && nearest && nearest !== plain && area(nearest) > area(plain) * LEAP_TIMES && !nearest.matches("table,figure,svg,canvas,img");

  return nearest && (leap || (plain && nearest.matches("table") && plain.closest("td,th")) ? wholeTable(plain!.closest<HTMLElement>("td,th") ?? plain!) : wholeTable(nearest));
}

function regionHost(rect: PickRect): HTMLElement {
  let el: Element | null = hitAt(rect.x + rect.width / 2, rect.y + rect.height / 2);

  while (el && el !== document.body) {
    const box = el.getBoundingClientRect();

    if (el instanceof HTMLElement && box.left <= rect.x + 1 && box.top <= rect.y + 1 && box.right >= rect.x + rect.width - 1 && box.bottom >= rect.y + rect.height - 1) return el;
    el = el.parentElement;
  }

  return document.body;
}

function scrollerAt(from: Element | null, dx: number, dy: number): Element | null {
  for (let el = from; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const style = getComputedStyle(el);
    const vertical = dy && /auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1 && (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    const sideways = dx && /auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1;

    if (vertical || sideways) return el;
  }

  return null;
}

const box = (cls: string, rect: PickRect): HTMLDivElement => {
  const el = document.createElement("div");
  el.className = `box ${cls}`;
  Object.assign(el.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });

  return el;
};

interface SessionOptions { panel?: chrome.runtime.Port; at?: { x: number; y: number }; sends(event: KeyboardEvent): boolean; closed(): void }

type Stage = "write" | "work" | "done";

class PointSession {
  private readonly host = document.createElement("div");
  private readonly root = this.host.attachShadow({ mode: "closed" });
  private readonly boxes = document.createElement("div");
  private readonly catcher = document.createElement("div");
  private readonly bubble: PointBubble;
  private readonly listening = new AbortController();
  private readonly kept = new Map<string, Kept>();
  private readonly captured = new Map<string, (dataUrl: string | null) => void>();
  private readonly untone: () => void;
  private readonly back: chrome.runtime.Port;
  private readonly following: ReturnType<typeof setInterval>;
  private panel: chrome.runtime.Port | null;
  private order: string[] = [];
  private aiming = true;
  private aimed: HTMLElement | null = null;
  private pointer: { x: number; y: number } | null = null;
  private from: { x: number; y: number } | null = null;
  private touch: { id: string; dx: number; dy: number } | null = null;
  private busy = false;
  private stopped = false;
  private opening = false;
  private guiding = false;
  private dictateId = "";
  private dictatePhase: "idle" | "starting" | "listening" | "transcribing" = "idle";
  private pttHeld = false;
  private pttCode = pttKeyOf(undefined);
  private stage: Stage = "write";
  private setup: { url: string; ready: boolean } | null = null;
  private warned = "";
  private requestId = "";
  private shown = "";
  private ask: PointAsk | null = null;
  private edits: PageEdits | null = null;
  private history: PointTurn[] = [];
  private listed = new Set<string>();
  private readonly held = new Set<string>();
  private frame = 0;
  private fieldsNear: { picked: HTMLElement; at: number; rects: PickRect[] } | null = null;
  private reply: { text: string; done: boolean } | null = null;
  private revealed = 0;
  private output: LiveOutput | null = null;
  private beaconUntil = 0;
  private beaconTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: SessionOptions) {
    this.panel = options.panel ?? null;
    this.pointer = options.at ?? null;
    this.host.setAttribute(HOST_ATTR, "");
    this.host.setAttribute(OVERLAY_ATTR, "page-pick");
    Object.assign(this.host.style, { position: "fixed", inset: "0", zIndex: "2147483646" });
    this.untone = syncColorTone(this.host);
    const style = document.createElement("style");
    style.textContent = STYLES;
    this.catcher.className = "catcher";
    this.root.append(style, this.boxes, this.catcher);
    this.bubble = new PointBubble(this.root, {
      submit: () => this.submit(),
      stop: () => this.halt(),
      dictate: () => this.toggleDictation(),
      typed: () => { this.cancelSetup(); this.place(); },
      connect: () => this.connectModel(),
      undo: () => this.undo(),
      openTab: tabId => this.post({ type: "switch_tab", tabId }),
      locate: () => this.locate(),
      aim: () => this.setAiming(true),
      panel: () => { void tell({ type: "page_point_open_panel" }); },
      close: () => this.stop(),
      dropped: ids => this.setOrder(this.order.filter(id => !ids.includes(id))),
      resized: () => this.place(),
    });
    void chrome.storage.local.get(PTT_KEY).then(got => { this.pttCode = pttKeyOf(got[PTT_KEY]); }, () => {});
    document.documentElement.append(this.host);
    this.back = chrome.runtime.connect({ name: PAGE_POINT_PORT });
    this.back.onMessage.addListener((message: PointFromBackground) => this.hear(message));
    this.back.onDisconnect.addListener(() => { void chrome.runtime.lastError; this.stop(); });
    this.panel?.onMessage.addListener((message: PickToPage) => this.follow(message.ids));
    this.panel?.onDisconnect.addListener(() => { if (this.panel) this.stop(); });
    document.addEventListener("visibilitychange", () => this.resumeSetup(), { signal: this.listening.signal });
    this.listen();
    this.watchPanel();
    this.setAiming(true);
    if (!this.panel) { this.bubble.show(); this.place(); this.bubble.focus(); }
    this.following = setInterval(() => { if (!this.from && (this.order.length || this.edits)) this.paint(); }, 300);
    this.tell({ type: "ready" });
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelDictation();
    this.halt();
    this.listening.abort();
    clearInterval(this.following);
    clearTimeout(this.beaconTimer);
    cancelAnimationFrame(this.frame);
    this.bubble.destroy();
    for (const done of this.captured.values()) done(null);
    this.untone();
    this.host.remove();
    for (const port of [this.panel, this.back]) try { port?.disconnect(); } catch { }
    this.panel = null;
    this.options.closed();
  }

  private tell(message: PickFromPage): void { try { this.panel?.postMessage(message); } catch { } }

  private post(message: PointToBackground): void { try { this.back.postMessage(message); } catch { this.stop(); } }

  private setAiming(on: boolean): void {
    this.aiming = on;
    this.catcher.hidden = !on;
    this.host.style.pointerEvents = on ? "auto" : "none";
    if (!on) this.aimed = null;
    this.aim();
    this.paint();
  }

  private beneath<T>(read: () => T): T {
    const was = this.host.style.pointerEvents;
    this.host.style.pointerEvents = "none";
    this.catcher.style.pointerEvents = "none";
    try { return this.bubble.beneath(read); } finally { this.host.style.pointerEvents = was; this.catcher.style.pointerEvents = ""; }
  }

  private keptRect(item: Kept): PickRect | null {
    const live = visibleEditElement(item.element);
    if (!live.isConnected) return null;
    const rect = live.getBoundingClientRect();

    const self = item.origin.scrollers.find(s => s.el === live);
    return item.offset ? { x: rect.x + item.offset.x + (self ? self.left - live.scrollLeft : 0), y: rect.y + item.offset.y + (self ? self.top - live.scrollTop : 0), width: item.offset.width, height: item.offset.height } : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }

  private dragged(): PickRect | null {
    const { from, pointer } = this;

    if (!from || !pointer || Math.hypot(pointer.x - from.x, pointer.y - from.y) < DRAG_PX) return null;

    return { x: Math.min(from.x, pointer.x), y: Math.min(from.y, pointer.y), width: Math.abs(pointer.x - from.x), height: Math.abs(pointer.y - from.y) };
  }

  private paint(): void {
    if (this.stopped) return;
    const region = this.dragged();
    const nodes: HTMLElement[] = [];
    const writing = this.edits?.active ?? null;
    const beacon = this.stage === "done" && Date.now() < this.beaconUntil;

    if (this.stage !== "done" || beacon) for (const [index, id] of this.order.entries()) {
      const item = this.kept.get(id);
      const rect = item && this.keptRect(item);

      if (!rect) continue;
      const el = box(`kept${item.fresh ? " fresh" : ""}${this.stage === "work" ? " resting" : ""}${beacon ? " beacon" : ""}`, rect);
      item.fresh = false;

      if (this.order.length > 1) {
        const number = document.createElement("span");
        number.className = "number";
        number.textContent = String(index + 1);
        el.append(number);
      }

      nodes.push(el);
    }

    if (writing) nodes.push(box("writing", rectOfElement(writing)));
    if (region) nodes.push(box("drag", region));
    else if (this.aiming && this.aimed?.isConnected && !this.busy && !this.order.some(id => { const item = this.kept.get(id); return item?.element === this.aimed && !item?.offset; })) nodes.push(box("aim", rectOfElement(this.aimed)));
    if (nodes.length || this.boxes.childElementCount) this.boxes.replaceChildren(...nodes);
    this.place();
  }

  private anchorItem(): Kept | undefined {
    const last = this.touch && this.kept.get(this.touch.id) ? this.touch : null;

    return this.kept.get(last?.id ?? this.order.at(-1) ?? "");
  }

  private isAway(item: Kept | undefined, rect: PickRect | null): boolean {
    if (!item) return false;

    if (rect && (rect.width > 0 || rect.height > 0)) {
      let clip = viewRect();

      for (const { el } of item.origin.scrollers) if (el.isConnected) clip = intersectRect(clip, rectOfElement(el));

      return isRectAway(rect, clip);
    }

    const saved = [item.origin.win, ...item.origin.scrollers.filter(s => s.el.isConnected).map(s => ({ top: s.top, left: s.left }))];
    const current = [{ top: scrollY, left: scrollX }, ...item.origin.scrollers.filter(s => s.el.isConnected).map(s => ({ top: s.el.scrollTop, left: s.el.scrollLeft }))];

    return isScrollDrifted(saved, current);
  }

  private estimatedRect(item: Kept): PickRect {
    let dx = item.origin.win.left - scrollX;
    let dy = item.origin.win.top - scrollY;

    for (const s of item.origin.scrollers) if (s.el.isConnected) { dx += s.left - s.el.scrollLeft; dy += s.top - s.el.scrollTop; }

    return { ...item.origin.rect, x: item.origin.rect.x + dx, y: item.origin.rect.y + dy };
  }

  private place(): void {
    if (!this.bubble.visible) return;
    const edited = this.edits?.touched ?? [];
    const touched = edited.map(rectOfElement);

    if (touched.length) {
      const x = Math.min(...touched.map(r => r.x)), y = Math.min(...touched.map(r => r.y));
      const rect = { x, y, width: Math.max(...touched.map(r => r.x + r.width)) - x, height: Math.max(...touched.map(r => r.y + r.height)) - y };
      this.bubble.setAway(edited.every((el, i) => {
        let clip = viewRect();
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          if (/auto|scroll|overlay|hidden|clip/.test(getComputedStyle(parent).overflow)) clip = intersectRect(clip, rectOfElement(parent));
        }
        return isRectAway(touched[i]!, clip);
      }));
      this.bubble.place(rect, null);

      return;
    }

    if (!this.order.length && this.stage === "write" && !this.bubble.read().written && this.dictatePhase === "idle") {
      this.bubble.setAway(false);
      this.bubble.trail(this.pointer ?? { x: innerWidth / 2 - 120, y: innerHeight / 3 });

      return;
    }

    const item = this.anchorItem();
    const rect = item ? this.keptRect(item) : null;
    const away = this.isAway(item, rect);
    this.bubble.setAway(away);
    const anchor = rect ?? (item ? this.estimatedRect(item) : null);
    const touch = this.touch && item && this.touch.id === item.id ? this.touch : null;
    const near = anchor && touch ? { x: anchor.x + touch.dx, y: anchor.y + touch.dy } : (rect ? this.pointer : null);
    this.bubble.place(anchor, near, this.stage === "write" && item ? this.otherFields(item.element) : []);
  }

  private otherFields(picked: HTMLElement): PickRect[] {
    if (!picked.matches(FIELDS)) return [];
    if (this.fieldsNear?.picked === picked && Date.now() - this.fieldsNear.at < 250) return this.fieldsNear.rects;
    const rects = [...document.querySelectorAll<HTMLElement>(FIELDS)].filter(el => el !== picked && el.checkVisibility()).map(rectOfElement).filter(r => r.width > 0 && r.y + r.height > 0 && r.y < innerHeight);
    this.fieldsNear = { picked, at: Date.now(), rects };

    return rects;
  }

  private locate(): void {
    const edited = this.edits?.touched.find(el => el.isConnected) ?? null;
    const item = this.anchorItem();
    const live = item ? visibleEditElement(item.element) : null;
    const reduced = calm();

    const shown = edited ?? (item && live?.isConnected && !item.offset ? live : null);

    if (shown) {
      const r = (!edited && item && this.keptRect(item)) || rectOfElement(shown);
      shown.scrollIntoView({ block: r.height > innerHeight * 0.85 ? "start" : "center", inline: "nearest", behavior: locateBehavior(Math.abs(r.y + r.height / 2 - innerHeight / 2), innerHeight, reduced) });
    } else if (item) {
      const connected = item.origin.scrollers.filter(s => s.el.isConnected);
      const saved = [item.origin.win, ...connected.map(s => ({ top: s.top, left: s.left }))];
      const current = [{ top: scrollY, left: scrollX }, ...connected.map(s => ({ top: s.el.scrollTop, left: s.el.scrollLeft }))];
      const behavior = locateBehavior(scrollDrift(saved, current), innerHeight, reduced);

      for (const s of connected) s.el.scrollTo({ left: s.left, top: s.top, behavior });
      scrollTo({ left: item.origin.win.left, top: item.origin.win.top, behavior });
    }

    this.beaconUntil = Date.now() + BEACON_MS;
    clearTimeout(this.beaconTimer);
    this.beaconTimer = setTimeout(() => { this.beaconUntil = 0; this.paint(); }, BEACON_MS + 40);
    this.paint();
  }

  private aim(): void {
    if (!this.aiming || !this.pointer || this.from) return;
    const { x, y } = this.pointer;

    if (this.bubble.covers(x, y)) { this.aimed = null; return; }
    this.aimed = this.beneath(() => targetAt(x, y));
  }

  private async take(element: HTMLElement, region: PickRect | null, at: { x: number; y: number }): Promise<void> {
    if (this.busy || this.stopped) return;

    if (this.stage === "write" && this.order.length >= PICK_MAX) { this.bubble.setHead(this.bubble.note(`一次最多选 ${PICK_MAX} 处。`, "", true)); return; }

    if (this.stage === "done") this.restart();
    this.busy = true;
    const id = randomId();
    const raw = region ?? rectOfElement(element);
    const left = Math.max(0, raw.x), top = Math.max(0, raw.y);
    const rect = { x: left, y: top, width: Math.min(innerWidth, raw.x + raw.width) - left, height: Math.min(innerHeight, raw.y + raw.height) - top };
    const pick: PagePick = { id, tabId: 0, ...describe(element, region) };
    const hide = document.createElement("style");
    hide.textContent = `${OVERLAYS} { visibility: hidden !important; }`;
    document.documentElement.append(hide);
    const { signal } = this.listening;
    const restore = () => hide.remove();
    signal.addEventListener("abort", restore, { once: true });
    let dataUrl: string | null;
    try {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      if (this.stopped) return;
      const shot = new Promise<string | null>(resolve => {
        const timer = setTimeout(() => resolve(null), CAPTURE_WAIT_MS);
        this.captured.set(id, value => { clearTimeout(timer); resolve(value); });
      });
      this.post({ type: "capture", id, rect, viewport: { width: innerWidth, height: innerHeight } });
      dataUrl = await shot;
    } finally {
      signal.removeEventListener("abort", restore);
      this.captured.delete(id);
      restore();
      this.busy = false;
    }
    if (this.stopped) return;
    const base = element.getBoundingClientRect();
    const origin = captureOrigin(element, region ?? rectOfElement(element), !!region);
    this.kept.set(id, { id, element: resolveOriginalElement(element), offset: region ? { ...region, x: region.x - base.x, y: region.y - base.y } : null, origin, fresh: true, pick, image: dataUrl?.split(",")[1] ?? "" });
    this.touch = { id, dx: at.x - raw.x, dy: at.y - raw.y };
    this.bubble.resetSpot();
    this.setOrder([...this.order, id]);
    this.tell({ type: "pick", pick, image: dataUrl });
    this.bubble.show();
    this.paint();
    this.bubble.focus();
  }

  private setOrder(ids: string[]): void {
    const next = ids.slice(0, PICK_MAX);

    if (this.stage !== "write" || next.join() === this.order.join()) return;
    this.cancelSetup();
    const gone = this.order.filter(id => !next.includes(id));
    this.order = next;
    this.warned = "";
    this.bubble.setHead();
    this.bubble.setTokens(next.map((id, index) => { const { pick } = this.kept.get(id)!; return { id, number: index + 1, title: pick.title.length > 14 ? `${pick.title.slice(0, 13)}…` : pick.title, secret: !!pick.secret }; }));
    if (next.length || !this.panel || this.bubble.read().written) this.bubble.show();
    else this.bubble.hide();
    for (const id of gone) this.tell({ type: "unpick", id });
    this.aim();
    this.paint();
  }

  // WHY: the panel adds a pick a moment after the page does, so an id it has never listed is still on its way, not removed.
  private follow(ids: string[]): void {
    const next = this.order.filter(id => !this.listed.has(id) || ids.includes(id));
    this.listed = new Set(ids);
    this.setOrder([...next, ...ids.filter(id => !next.includes(id) && this.kept.has(id))]);
  }

  private restart(): void {
    this.stage = "write";
    this.opening = false;
    this.order = [];
    this.edits = null;
    this.output = null;
    this.beaconUntil = 0;
    clearTimeout(this.beaconTimer);
    this.bubble.setAway(false);
    this.bubble.setHead();
    this.bubble.clear("想怎么处理？");
  }

  private freshEdits(): PageEdits {
    return new PageEdits(this.order.map((id, index) => { const item = this.kept.get(id)!; return { number: index + 1, element: item.element, region: item.offset ? this.keptRect(item) : false as const }; }));
  }

  private toggleDictation(): void {
    this.cancelSetup();
    if (this.stage === "work") return;
    if (this.dictatePhase === "starting") {
      this.cancelDictation();
      this.bubble.setHead(this.bubble.status("麦克风还没就绪，请再试一次"));
      this.place();
      return;
    }
    if (this.dictatePhase === "listening") {
      this.dictatePhase = "transcribing";
      this.bubble.setDictating("transcribing");
      this.bubble.setHead(this.bubble.status("正在转文字…"));
      this.place();
      this.post({ type: "dictate", id: this.dictateId, phase: "stop" });
      return;
    }
    if (this.dictatePhase === "transcribing") return;
    if (this.stage === "done") this.restart();
    this.dictateId = randomId();
    this.dictatePhase = "starting";
    this.bubble.setDictating("starting");
    this.bubble.setHead(this.bubble.status("正在准备麦克风…"));
    this.bubble.show();
    this.place();
    this.post({ type: "dictate", id: this.dictateId, phase: "start" });
  }

  private cancelDictation(): void {
    if (!this.dictateId) return;
    const id = this.dictateId;
    this.dictateId = "";
    this.dictatePhase = "idle";
    this.pttHeld = false;
    this.bubble.setDictating("idle");
    try { this.back.postMessage({ type: "dictate", id, phase: "cancel" } satisfies PointToBackground); } catch { }
  }

  private cancelSetup(): void {
    if (!this.setup) return;
    this.setup = null;
    this.post({ type: "stop", requestId: this.requestId });
    this.bubble.setHead();
  }

  private connectModel(): void {
    if (this.setup) this.post({ type: "connect_model", requestId: this.requestId });
  }

  private resumeSetup(): void {
    if (!this.setup?.ready || document.hidden || this.stopped) return;
    const { url } = this.setup;
    this.setup = null;
    // WHY: 配置期间用户可能切换内容，不能把之前确认过的问题发给另一页或改动新的表单。
    if (url !== location.href || this.order.some(id => !this.kept.get(id)?.element.isConnected)
      || this.bubble.read().question.slice(0, 2000) !== this.ask?.question
      || JSON.stringify(this.freshEdits().slots) !== JSON.stringify(this.ask.slots)) {
      this.bubble.setHead(this.bubble.note("页面或问题有变化，请核对后再发送。"));
      this.place();
      return;
    }
    this.submit();
  }

  private submit(): void {
    if (this.setup) { this.connectModel(); return; }
    if (this.stage === "work" || this.dictatePhase !== "idle") return;
    const { question, shown, written } = this.bubble.read();

    if (!written) return;

    const items = this.order.map(id => this.kept.get(id)!);
    const edits = this.freshEdits();
    if (items.length) {
      const verdict = evaluateCursorPrivacy({
        url: location.href, scopedByUser: true,
        hasPasswordInput: items.some(item => item.element.matches('input[type="password"]') || !!item.element.querySelector('input[type="password"]')),
        visibleTextSample: [...items.map(item => item.pick.text), ...edits.slots.flatMap(slot => [slot.label, slot.value, ...(slot.options ?? [])])].join("\n"),
      });

      if (verdict.blocked && this.warned !== verdict.code) {
        this.warned = verdict.code ?? "blocked";
        this.bubble.setHead(this.bubble.note(`${verdict.reason}要发送，再按一次回车。`, "", true));
        this.place();

        return;
      }
    }

    this.edits = edits;
    this.ask = {
      question: question.slice(0, 2000), title: document.title.slice(0, 500), url: location.href.slice(0, 4096),
      picks: items.map(item => item.pick), slots: this.edits.slots,
      images: items.flatMap((item, index) => item.image ? [{ number: index + 1, dataBase64: item.image, mimeType: "image/jpeg" as const }] : []),
      history: pointHistory(this.history),
    };
    this.shown = shown.slice(0, 2000);
    this.reply = null;
    this.output = null;
    this.revealed = 0;
    this.requestId = randomId();
    this.opening = false;
    this.guiding = false;
    this.stage = "work";
    this.tell({ type: "sent" });
    const panel = this.panel;
    this.panel = null;
    try { panel?.disconnect(); } catch { }
    this.setAiming(false);
    this.bubble.setBusy(true);
    this.bubble.setHead(this.bubble.status("正在看…"));
    this.paint();
    this.post({ type: "ask", requestId: this.requestId, shown: this.shown, ...this.ask });
  }

  private halt(): void {
    if (this.stage !== "work") return;
    this.post({ type: "stop", requestId: this.requestId });
    this.requestId = "";
    this.opening = false;
    if (this.stopped) this.edits?.undo();
    else this.fail("已中止。");
  }

  // WHY: a failed try must leave the page as it was and keep the user's sentence, so Enter alone tries again.
  private fail(reason: string): void {
    this.opening = false;
    this.edits?.undo();
    this.edits = null;
    this.reply = null;
    this.output = null;
    this.stage = "write";
    this.bubble.setBusy(false);
    this.bubble.setHead(this.bubble.note(`${reason} 按回车重试。`, "", true));
    this.setAiming(true);
    this.bubble.focus();
  }

  private undo(): void {
    this.edits?.undo();
    this.edits = null;
    this.history.push({ question: "撤回刚才的改动", answer: "已撤回，网页恢复原样。" });
    this.post({ type: "exchange", requestId: this.requestId, shown: "撤回刚才的改动", answer: "已撤回，网页恢复原样。", picks: [], images: [] });
    this.bubble.setHead(this.bubble.note("已撤回。"), this.bubble.actions(false));
    this.paint();
  }

  private hear(message: PointFromBackground): void {
    if (message.type === "captured") { this.captured.get(message.id)?.(message.dataUrl); return; }

    if (message.type === "tab_gone") { this.bubble.dropTab(message.tabId, message.closed === true); return; }

    if (message.type === "dictated") {
      if (message.id !== this.dictateId) return;
      if (message.phase === "listening") {
        if (this.dictatePhase !== "starting") return;
        this.dictatePhase = "listening";
        this.bubble.setDictating("listening");
        this.bubble.setHead(this.bubble.status("正在听…说完再点麦克风或松开说话键"));
        this.place();
        return;
      }
      if (message.phase === "transcribing") {
        this.dictatePhase = "transcribing";
        this.bubble.setDictating("transcribing");
        this.bubble.setHead(this.bubble.status("正在转文字…"));
        this.place();
        return;
      }
      if (message.phase === "level") return;
      this.dictateId = "";
      this.dictatePhase = "idle";
      this.pttHeld = false;
      this.bubble.setDictating("idle");
      if (message.phase === "error") {
        this.bubble.setHead(this.bubble.note(message.error ?? "听写失败，请重试。", "", true));
        this.place();
        return;
      }
      this.bubble.setHead();
      if (message.text) this.bubble.insertText(message.text);
      this.place();
      return;
    }

    if (message.requestId !== this.requestId) return;
    if (message.type === "model_ready") {
      if (this.setup) { this.setup.ready = true; this.resumeSetup(); }
      return;
    }
    if (this.setup && message.type === "reply" && message.state === "error") {
      this.cancelSetup();
      this.fail(message.error ?? "请重新打开设置。");
      return;
    }
    if (this.stage !== "work") return;
    if (message.type === "reply" && message.state === "needs_model") {
      this.stage = "write";
      this.edits = null;
      this.setup = { url: location.href, ready: false };
      this.bubble.setBusy(false);
      this.bubble.showSetup();
      this.place();
      this.bubble.focus();
      return;
    }

    if (message.type === "step") { this.bubble.setHead(this.bubble.status(message.text)); this.place(); return; }

    if (message.type === "result") {
      const wasOpening = this.opening;
      const wasGuiding = this.guiding;
      this.opening = false;
      this.guiding = false;
      if (message.error) this.fail(message.error);
      else if (wasOpening || wasGuiding) { this.stage = "done"; this.requestId = ""; this.stop(); }
      else {
        this.remember(message.text);
        const out = this.syncOutput(null, "", message.text);
        this.finish(out ? [out] : [], message.tab ?? null);
      }

      return;
    }

    if (message.state === "restart") {
      this.edits?.undo();
      this.edits = this.freshEdits();
      this.reply = null;
      this.output = null;
      this.revealed = 0;
      this.bubble.setHead(this.bubble.status("正在重新写…"));
      this.paint();

      return;
    }

    if (message.state === "waiting") {
      if (!this.reply) { this.bubble.setHead(this.bubble.status("换个模型一起等")); this.place(); }

      return;
    }

    if (message.state === "error") { this.fail(message.error ?? "这次没有完成。"); return; }
    this.reply = { text: message.text, done: message.state === "done" };
    this.frame ||= requestAnimationFrame(() => this.reveal());
  }

  // WHY: replies often arrive in one burst; writing them out at an even pace is what makes the change readable as it happens.
  private reveal(): void {
    this.frame = 0;
    const { reply } = this;

    if (!reply || this.stage !== "work") return;
    const left = reply.text.length - this.revealed;
    this.revealed = calm() ? reply.text.length : Math.min(reply.text.length, this.revealed + Math.max(REVEAL_MIN, Math.ceil(left / REVEAL_FRAMES)));
    const whole = this.revealed >= reply.text.length;
    this.show(reply.text.slice(0, this.revealed), reply.done && whole);
    if (!whole) this.frame = requestAnimationFrame(() => this.reveal());
  }

  private syncOutput(table: ReturnType<typeof parseSelectionTable>, chartSlot: string, answer: string): HTMLElement | null {
    if (!table && !answer) return null;
    const live = this.output ??= { box: this.bubble.output(), chartSlot: "", chart: null, answerText: "", answer: null };

    if (table) {
      if (!live.chart || live.chartSlot !== chartSlot) {
        live.chart?.remove();
        live.chart = renderSelectionChartWidget(table, { externalMenu: true }).element;
        live.chartSlot = chartSlot;
        live.box.insertBefore(live.chart, live.answer);
      }
    } else if (live.chart) {
      live.chart.remove();
      live.chart = null;
      live.chartSlot = "";
    }

    if (answer) {
      if (!live.answer) {
        live.answer = answerNode(answer);
        live.box.append(live.answer);
      } else if (answer !== live.answerText) {
        patchChildren(live.answer, [...answerNode(answer).childNodes]);
      }

      live.answerText = answer;
    } else if (live.answer) {
      live.answer.remove();
      live.answer = null;
      live.answerText = "";
    }

    return live.box;
  }

  private show(text: string, done: boolean): void {
    const { edits, ask } = this;

    if (!edits || !ask) return;
    const blocks = parsePointReply(text, done);
    const opening = blocks[0]?.op === "open";
    const guiding = blocks[0]?.op === "guide";
    const only = blocks[0]?.op === "agent" || opening || guiding;

    if (!only) edits.apply(blocks);
    const parts: HTMLElement[] = [];
    const chart = blocks.find(block => block.op === "chart");
    const table = chart ? parseSelectionTable(ask.picks[Number(chart.slot) - 1]?.text ?? "") : null;
    const answer = blocks.filter(block => block.op === "answer").map(block => block.text).join("\n\n").trim();
    const say = blocks.filter(block => block.op === "say").map(block => block.text).join(" ").trim();
    const out = this.syncOutput(table, chart?.slot ?? "", answer);

    if (out) parts.push(out);

    if (!done) {
      this.bubble.setHead(...parts, ...(parts.length ? [] : [this.bubble.status(edits.active ? "正在改…" : "正在看…")]));
      this.paint();

      return;
    }

    this.reply = null;
    const url = opening ? pickedUrl(ask, blocks[0]!.text) : null;

    if (url) {
      this.opening = true;
      this.output = null;
      this.edits = null;
      this.bubble.setHead(this.bubble.status("正在打开…"));
      this.paint();
      this.post({ type: "open", requestId: this.requestId, url, shown: this.shown, ask });

      return;
    }

    if (guiding) {
      this.guiding = true;
      this.output = null;
      this.edits = null;
      this.bubble.setHead(this.bubble.status("正在页面上标出位置…"));
      this.paint();
      this.post({ type: "guide", requestId: this.requestId, shown: this.shown, ask });

      return;
    }

    const { count, page } = edits.outcome();

    if (only || (!count && !parts.length && !say)) {
      this.output = null;
      this.bubble.setHead(this.bubble.status("交给助手…"));
      this.edits = null;
      this.paint();
      this.post({ type: "agent", requestId: this.requestId, shown: this.shown, ask });

      return;
    }

    if (count) parts.push(this.bubble.note(say || `改好了 ${count} 处。`, page ? "只改了你眼前这一页，刷新会恢复。" : "还没有提交。"));
    else if (say && !parts.length) parts.push(this.bubble.note(say));
    const changes = edits.changes();
    const told = [answer || say || (table ? "已画成图表。" : "改好了。"), ...(changes.length ? [changes.map(change => `- ${change}`).join("\n")] : [])].join("\n\n");
    this.remember(told);
    this.post({ type: "exchange", requestId: this.requestId, shown: this.shown, answer: told, picks: ask.picks, images: ask.images });
    this.finish(parts);
  }

  private remember(answer: string): void { if (this.ask) this.history.push({ question: this.ask.question, answer }); }

  private finish(parts: HTMLElement[], tab: PointTab | null = null): void {
    this.stage = "done";
    this.bubble.setBusy(false);
    this.bubble.clear("继续…");
    this.bubble.setHead(...parts, this.bubble.actions((this.edits?.outcome().count ?? 0) > 0, tab));
    this.paint();
    this.bubble.focus();
  }

  // WHY: the 「侧栏」 button only opens the side panel, so it is noise while the panel is already open in this window.
  private watchPanel(): void {
    const apply = (open: unknown) => { if (!this.stopped) this.bubble.setPanelOpen(open === true); };
    const hear = (message: unknown, sender: chrome.runtime.MessageSender) => {
      const msg = message as { type?: unknown; open?: unknown } | null;

      if (sender.id === chrome.runtime.id && msg?.type === "page_point_panel_state") apply(msg.open);
    };
    chrome.runtime.onMessage.addListener(hear);
    this.listening.signal.addEventListener("abort", () => chrome.runtime.onMessage.removeListener(hear));
    void tell({ type: "page_point_panel_state" }).then(reply => apply((reply as { open?: unknown } | undefined)?.open));
  }

  private listen(): void {
    const { signal } = this.listening;
    const swallow = (event: Event) => { if (event.cancelable) event.preventDefault(); event.stopImmediatePropagation(); };

    // WHY: page scripts often listen on document in the capture phase; only a window capture listener runs before them.
    const on = (type: string, run?: (event: PointerEvent) => void) => window.addEventListener(type, raw => {
      const event = raw as PointerEvent;

      if (!this.aiming || !event.composedPath().includes(this.host)) return;

      if (!this.from && this.bubble.covers(event.clientX, event.clientY)) {
        if (type === "pointermove" && this.aimed) { this.aimed = null; this.paint(); }

        return;
      }
      swallow(event);
      run?.(event);
    }, { capture: true, signal });
    for (const type of ["mousedown", "mouseup", "mousemove", "click", "dblclick", "auxclick", "contextmenu"]) on(type);

    on("pointermove", event => {
      this.pointer = { x: event.clientX, y: event.clientY };
      this.aim();
      this.paint();
    });
    this.catcher.addEventListener("pointerleave", () => { if (!this.from) { this.aimed = null; this.paint(); } }, { signal });
    on("pointerdown", event => {
      if (event.button !== 0 || this.busy) return;
      this.pointer = { x: event.clientX, y: event.clientY };
      this.aim();
      this.from = this.pointer;
      this.catcher.setPointerCapture(event.pointerId);
    });
    on("pointerup", event => {
      if (!this.from) return;
      const at = this.pointer = { x: event.clientX, y: event.clientY };
      const region = this.dragged();
      this.from = null;

      if (region) {
        if (region.width >= REGION_MIN_PX && region.height >= REGION_MIN_PX) void this.take(this.beneath(() => regionHost(region)), region, at);
        this.paint();

        return;
      }

      const target = this.aimed;

      if (!target) return;
      const again = this.stage === "write" ? this.order.map(id => this.kept.get(id)).find(item => item && !item.offset && item.element === target) : undefined;

      if (again) this.setOrder(this.order.filter(id => id !== again.id));
      else void this.take(target, null, at);
    });
    on("pointercancel", () => { this.from = null; this.paint(); });
    this.catcher.addEventListener("wheel", event => {
      const scroller = scrollerAt(this.beneath(() => hitAt(event.clientX, event.clientY)), event.deltaX, event.deltaY);

      if (!scroller) return;
      event.preventDefault();
      scroller.scrollBy(event.deltaX, event.deltaY);
    }, { passive: false, signal });
    window.addEventListener("pointerdown", event => {
      const onBar = event.clientX >= (document.documentElement.clientWidth || innerWidth) || event.clientY >= (document.documentElement.clientHeight || innerHeight);

      if (this.aiming || this.stage !== "done" || onBar || event.composedPath().includes(this.host) || (this.edits?.outcome().count ?? 0) > 0) return;
      this.stop();
    }, { capture: true, signal });

    // WHY: many sites bind single letters; typing in the bubble must not reach them.
    for (const type of ["keydown", "keypress", "keyup"] as const) window.addEventListener(type, event => {
      const inside = event.composedPath().includes(this.host);

      if (event.isTrusted && event.code === this.pttCode && this.stage !== "work") {
        if (type === "keydown" && !event.repeat && this.dictatePhase === "idle") {
          swallow(event);
          this.pttHeld = true;
          this.toggleDictation();
          return;
        }
        if (type === "keyup" && this.pttHeld) {
          swallow(event);
          this.pttHeld = false;
          if (this.dictatePhase === "starting" || this.dictatePhase === "listening") this.toggleDictation();
          return;
        }
      }

      if (type === "keydown" && event.key === "Escape" && !event.isComposing && (inside || this.aiming || this.stage === "work" || this.dictatePhase !== "idle")) {
        swallow(event);

        if (this.dictatePhase !== "idle") { this.cancelDictation(); this.bubble.setHead(); this.place(); }
        else if (this.from) { this.from = null; this.paint(); }
        else if (this.stage === "work") this.halt();
        else { this.tell({ type: "end" }); this.stop(); }

        return;
      }

      if (type === "keydown" && inside) this.held.add(event.code);
      // WHY: sending moves focus out of the input, so the key's release would otherwise land on the page.
      const released = type === "keyup" && this.held.delete(event.code);

      if (!inside && !released) return;
      event.stopImmediatePropagation();
      if (type === "keydown" && this.bubble.focused && this.options.sends(event)) { event.preventDefault(); this.submit(); }
    }, { capture: true, signal });
    addEventListener("scroll", () => { this.aim(); this.paint(); }, { capture: true, passive: true, signal });
    addEventListener("resize", () => { this.aim(); this.paint(); }, { passive: true, signal });
  }
}

export function answerNode(markdown: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "answer";
  el.innerHTML = withReadableTables(sanitizeAnswerHtml(renderMarkdownHtml(markdown), { images: false }));
  for (const anchor of el.querySelectorAll("a")) { anchor.target = "_blank"; anchor.rel = "noopener noreferrer"; }

  return el;
}

export function installPagePick(hooks: { selectionShortcut(): boolean; sends(event: KeyboardEvent): boolean }) {
  let session: PointSession | null = null;
  let shortcut: PointShortcut = { ...DEFAULT_POINT_SHORTCUT };
  let pointer: { x: number; y: number } | undefined;

  const open = (panel?: chrome.runtime.Port) => {
    session?.stop();
    const next: PointSession = new PointSession({ ...(panel ? { panel } : {}), ...(pointer ? { at: pointer } : {}), sends: hooks.sends, closed: () => { if (session === next) session = null; } });
    session = next;
  };

  void chrome.storage.local.get(POINT_SHORTCUT_KEY).then(got => { shortcut = parsePointShortcut(got[POINT_SHORTCUT_KEY]); }, () => {});
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && POINT_SHORTCUT_KEY in changes) shortcut = parsePointShortcut(changes[POINT_SHORTCUT_KEY]!.newValue); });
  chrome.runtime.onConnect.addListener(port => { if (port.name === PAGE_PICK_PORT && port.sender?.id === chrome.runtime.id) open(port); });
  addEventListener("pointermove", event => { if (event.isTrusted && !session) pointer = { x: event.clientX, y: event.clientY }; }, { passive: true });
  addEventListener("keydown", event => {
    if (!event.isTrusted || !extensionAlive() || !matchesPointShortcut(event, shortcut, navigator.platform)) return;

    if (!session && isEditableTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();

    if (session) session.stop();
    else if (!hooks.selectionShortcut()) open();
  }, true);

  return { open: () => open(), close: () => session?.stop(), active: () => !!session };
}
