import { syncColorTone } from "../shared/color-tone.js";
import type { EdgeTask } from "../shared/edge-pill.js";
import { clearOffset, LOOK_AGAIN_MS, LOOK_BUDGET_MS, nextLookIn, pageContent, type Box, type Sight } from "./clear-spot.js";
import { OVERLAY_ATTR, OVERLAY_KIND_EDGE_TAB } from "../shared/overlay.js";

export type EdgeTabTone = "work" | "wait" | "ok" | "unk" | "err" | "hand" | "away" | "idle";

export type EdgeTabEnd = "stop" | "arrow" | { label: string; enabled: boolean };

export interface EdgeTabView {
  tone: EdgeTabTone;
  a: string;
  b: string;
  lead?: boolean;
  tight?: boolean;
  allowCard?: boolean;
  end?: EdgeTabEnd;
  hint?: string;
}

export interface EdgeTabOther {
  id: string;
  tabId?: number;
  name: string;
  title: string;
  local: boolean;
  detail?: string;
}

interface EdgeTabHandlers {
  capsule(): void;
  peek?(on: boolean): void;
  stop(): Promise<boolean>;
  action(): void;
  other(other: EdgeTabOther): void;
  moved?(dy: number): void;
  steer?(text: string, task: NonNullable<EdgeTask>): Promise<boolean>;
  abort?(task: NonNullable<EdgeTask>): void;
  open?(): void;
}

const TOP = 64;
const H = 40;
const MID = TOP + H / 2;
const CLOSED = { w: 10, h: 30 };
const REST = { w: 14, h: 36 };
const SLIM = { h: 32, widths: [12, 4] };
const LOOK_REST = 10;
const LONGEST_REST_MS = 1000;
const ARM_MS = 250;
const SCROLL_REST_MS = 120;
const PADL = 14;
const GAP = 8;
const WGAP = 4;
const ICON = 18;
const STOP = 26;
const BUBBLE_H = 30;
const BUBBLE_GAP = 10;
const PANEL_W = 280;
const BUBBLE_R = BUBBLE_H / 2;
const ROWS_MAX_H = 260;
const CANVAS_W = 520;
const CANVAS_H = 560;

const OPEN = [0.42, 0.82] as const;
const MORPH = [0.36, 0.86] as const;
const CLOSE = [0.32, 0.94] as const;
const SHIMMER_S = 1.6;
const CONTENT_OUT_MS = 120;
const CONTENT_IN_MS = 240;
const CONTENT_IN_DELAY_MS = 60;
const FADE_MS = 200;
const CARD_W = 300;
const CARD_IN_MS = 220;
const CARD_OUT_MS = 380;
const DRAG_SLOP = 4;
const EDGE_MARGIN = 8;

const FONT = `-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans CJK SC","Helvetica Neue",sans-serif`;

const STYLE = `
:host{all:initial}
.root{--panel:#f3f6fb;--ink:#111827;--ink2:#3d4a5c;--btn:rgb(15 23 42 / .07);--btnh:rgb(15 23 42 / .13);
  --accent:#2d4a86;--ok:#317045;--on-ok:#fff;--warn:#9b682b;--on-warn:#fff;--err:#b74536;--on-err:#fff;--objw:600;--hi:color-mix(in oklch,var(--ink2) 55%,var(--panel));
  position:fixed;top:0;right:0;width:${CANVAS_W}px;height:${CANVAS_H}px;pointer-events:none;font:13px/1 ${FONT};letter-spacing:-.01em;color:var(--ink);
  -webkit-font-smoothing:antialiased}
:host([data-tone="warm"]) .root{--panel:oklch(0.980 0.0055 88);--ink:#141413;--ink2:#4a4944;--btn:rgb(20 20 19 / .07);--btnh:rgb(20 20 19 / .13)}
@media (prefers-color-scheme:dark){
  .root{--panel:#141414;--ink:#ededed;--ink2:#b5b5b5;--btn:rgba(255,255,255,.09);--btnh:rgba(255,255,255,.17);--accent:#7aa2f7;--ok:#82b88e;--on-ok:#0f1c14;--warn:#e6a95c;--on-warn:#1d1b18;--err:#eb9284;--on-err:#1a0f0e;--objw:500;--hi:color-mix(in oklch,var(--ink2) 55%,#ededed)}
  :host([data-tone="warm"]) .root{--panel:#211f1b;--ink:#eee9df;--ink2:#bbb3a5;--accent:#d6aa83;--hi:color-mix(in oklch,var(--ink2) 55%,#eee9df)}
}
.root[hidden]{display:none}
.canvas{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.clip{position:absolute;overflow:hidden;pointer-events:auto;cursor:pointer;outline:none;border-radius:20px 0 0 20px;touch-action:none}
.root[data-rest] .clip{cursor:grab}
.root .clip.dragging{cursor:grabbing}
.clip:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}
.grip{position:absolute;width:3px;height:14px;border-radius:2px;background:var(--ink2);opacity:0;pointer-events:none}
.el{position:absolute;top:0;height:100%;max-height:${H}px;display:flex;align-items:center;white-space:nowrap;will-change:transform,opacity,filter}
.t{overflow:hidden;text-overflow:ellipsis;line-height:1.25}
.a .t{max-width:150px}.b .t{max-width:210px}
.dim{color:var(--ink2);font-weight:500}.strong{color:var(--ink);font-weight:var(--objw)}
.ic{width:${ICON}px;height:${ICON}px;display:grid;place-items:center}
/* 进行中不放图标：动词上一道光从右往左扫过。背景比字宽三倍，挪背景位置就是挪那道光。
   高光只到动词灰和底色的中间：亮到接近底色时，光扫过的那个字会看不见。 */
.shim{background:linear-gradient(90deg,var(--ink2) 0%,var(--ink2) 41%,var(--hi) 50%,var(--ink2) 59%,var(--ink2) 100%);background-size:300% 100%;
  -webkit-background-clip:text;background-clip:text;color:transparent;animation:shim ${SHIMMER_S}s linear infinite}
@keyframes shim{from{background-position:0% 0}to{background-position:100% 0}}
.rg{stroke-dasharray:47.1;stroke-dashoffset:47.1;animation:draw .35s cubic-bezier(.45,0,.55,1) .2s forwards}
.ck{stroke-dasharray:10;stroke-dashoffset:10;animation:draw .22s cubic-bezier(.45,0,.55,1) .45s forwards}
@keyframes draw{to{stroke-dashoffset:0}}
button{all:unset;box-sizing:border-box;cursor:pointer;pointer-events:auto;font:inherit}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.stop{width:${STOP}px;height:${STOP}px;border-radius:50%;background:var(--btn);display:grid;place-items:center;transition:background-color .12s ease,transform .08s ease}
.stop i{width:8px;height:8px;border-radius:2px;background:var(--ink)}
.stop:hover{background:var(--btnh)}
.stop:active{transform:scale(.94)}
.stop:disabled{opacity:.5;cursor:default}
.act{height:${STOP}px;border-radius:13px;padding:0 11px;display:grid;place-items:center;font-size:12.5px;font-weight:600;background:var(--warn);color:var(--on-warn);transition:filter .12s ease,transform .08s ease}
.act:hover{filter:brightness(.94)}
.act:active{transform:scale(.94)}
.act:disabled{opacity:.55;cursor:default}
.arrow{color:var(--ink2);font-size:13px;width:14px;text-align:center}
.av{width:18px;height:18px;border-radius:6px;background:linear-gradient(135deg,#ff8a65,#e1251b);color:#fff;font-size:10px;font-weight:700;display:grid;place-items:center;flex:none;overflow:hidden}
.bub{position:absolute;overflow:hidden;pointer-events:auto;border-radius:${BUBBLE_R}px 0 0 ${BUBBLE_R}px}
.bhead{display:flex;align-items:center;gap:5px;padding-left:8px;height:${BUBBLE_H}px;cursor:pointer;outline:none}
.bhead .n{font-size:12px;font-weight:600;color:var(--ink);flex:none}
.bhead:focus-visible{box-shadow:inset 0 0 0 2px var(--accent);border-radius:${BUBBLE_R}px 0 0 ${BUBBLE_R}px}
.rows{width:${PANEL_W - 1}px;max-height:${ROWS_MAX_H}px;overflow-y:auto;box-sizing:border-box;padding:0 5px 5px}
.row{display:flex;align-items:center;gap:8px;width:100%;padding:8px;border-radius:9px;transition:background-color .12s ease}
.row:hover{background:var(--btn)}
.row .nm{font-weight:var(--objw);flex:none}
.row .ti{color:var(--ink2);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;line-height:1.25}
.row .go{margin-left:auto;color:var(--ink2);flex:none}
.detail{font-size:12px;line-height:1.5;color:var(--ink2);padding:2px 8px 8px 34px;overflow-wrap:anywhere}
.detail[hidden]{display:none}
.more{position:absolute;top:${H}px;right:0;width:${CARD_W}px;box-sizing:border-box;padding:0 12px 12px 16px;opacity:0;transition:opacity .16s ease;cursor:default}
.more.on{opacity:1;transition-delay:.06s}
.clip.up .el{top:auto;bottom:0}
.clip.up .more{top:0;padding-top:12px;padding-bottom:4px}
.goal{font-size:13.5px;font-weight:var(--objw);line-height:1.35;margin:2px 0 2px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.meta{font-size:12px;color:var(--ink2);margin-bottom:8px}
.steps{display:flex;flex-direction:column;gap:5px;margin:0 0 10px}
.st{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink2);line-height:1.3;min-width:0}
.st span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st.now{color:var(--ink);font-weight:var(--objw)}
.mk{width:14px;height:14px;border-radius:50%;flex:none;display:grid;place-items:center;font-size:9px;font-weight:700}
.mk.done{background:var(--ok);color:var(--on-ok)}.mk.failed{background:var(--err);color:var(--on-err)}.mk.unknown{background:var(--warn);color:var(--on-warn)}
.mk.now{box-sizing:border-box;border:2px solid var(--accent)}
.say{display:flex;align-items:center;gap:6px;background:var(--btn);border-radius:12px;padding:3px 3px 3px 10px;margin-bottom:8px}
.say input{all:unset;flex:1;min-width:0;font-size:12.5px;line-height:26px;color:var(--ink);cursor:text}
.say input::placeholder{color:var(--ink2)}
.send{width:26px;height:26px;border-radius:50%;background:var(--ink);color:var(--panel);display:grid;place-items:center;flex:none}
.send:disabled{opacity:.35;cursor:default}
.send svg{width:14px;height:14px}
.links{display:flex;justify-content:flex-end;gap:4px}
.lk{font-size:12px;color:var(--ink2);padding:4px 8px;border-radius:8px;transition:background-color .12s ease}
.lk:hover{background:var(--btn);color:var(--ink)}
.lk.danger:hover{color:var(--err)}
.dot{position:absolute;border-radius:3px;background:var(--accent);opacity:0;pointer-events:none;transition:opacity .12s ease}
.root[data-slim] .dot{opacity:1;animation:beat 1.6s ease-in-out infinite}
.root[data-slim][data-tone="ok"] .dot{background:var(--ok);animation:none}
.root[data-slim][data-tone="hand"] .dot{background:var(--warn);animation:none}
.root[data-slim] .clip>.el{opacity:0!important}
.root:is([data-slim],[data-arming]) .clip>.el *,.root[data-looking] *{pointer-events:none!important}
@keyframes beat{50%{opacity:.35}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media (prefers-reduced-motion:reduce){.root[data-slim] .dot{animation:none}.shim{animation:none;background:none;color:var(--ink2)}.rg,.ck{animation-duration:.01s;animation-delay:0s}}
`;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

class Spring {
  x: number;
  v = 0;
  to: number;
  private k = 0;
  private c = 0;

  constructor(x: number) { this.x = this.to = x; }

  aim(to: number, [response, damping]: readonly [number, number]): void {
    const w = (2 * Math.PI) / response;
    this.to = to;
    this.k = w * w;
    this.c = 2 * damping * w;
  }

  snap(to: number): void { this.x = this.to = to; this.v = 0; }

  step(dt: number): void {
    const n = 4;
    const h = dt / n;

    for (let i = 0; i < n; i++) {
      this.v += (-this.k * (this.x - this.to) - this.c * this.v) * h;
      this.x += this.v * h;
    }

    if (Math.abs(this.x - this.to) < 0.02 && Math.abs(this.v) < 0.02) this.snap(this.to);
  }

  get still(): boolean { return this.x === this.to && this.v === 0; }
}

type Slot = "icon" | "a" | "b" | "end";

interface Item { slot: Slot; key: string; el: HTMLElement; x: Spring; width: number; leaving?: boolean }

function shapePath(X: number, w: number, h: number, mid: number, c: number, rMax = Infinity): string {
  const C = c * clamp01(w / 48);
  const R = Math.min(h / 2, w, rMax);
  const top = mid - h / 2;
  const b = top + h;
  const L = X - w;

  return `M${X + 1},${top - C} L${X},${top - C} Q${X},${top} ${X - C},${top} L${L + R},${top} Q${L},${top} ${L},${top + R} L${L},${b - R} Q${L},${b} ${L + R},${b} L${X - C},${b} Q${X},${b} ${X},${b + C} L${X + 1},${b + C} Z`;
}

function hairPath(X: number, w: number, h: number, mid: number, rMax = Infinity): string {
  const R = Math.min(h / 2, w, rMax);
  const top = mid - h / 2;
  const b = top + h;
  const L = X - w;

  return `M${X},${top} L${L + R},${top} Q${L},${top} ${L},${top + R} L${L},${b - R} Q${L},${b} ${L + R},${b} L${X},${b}`;
}

const IN_PROGRESS = new Set<EdgeTabTone>(["work", "wait", "away"]);

function iconFor(tone: EdgeTabTone): string {
  switch (tone) {
    case "ok": return `<svg class="ic" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.5" fill="none" stroke="var(--btn)" stroke-width="2"/><circle class="rg" cx="9" cy="9" r="7.5" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" transform="rotate(-90 9 9)"/><path class="ck" d="M5.6 9.2 L8 11.4 L12.4 6.8" fill="none" stroke="var(--ok)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "unk": return `<svg class="ic" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.5" fill="none" stroke="var(--warn)" stroke-width="2"/><text x="9" y="13" text-anchor="middle" font-size="11" font-weight="700" fill="var(--warn)" font-family="-apple-system,sans-serif">?</text></svg>`;
    case "idle": return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="var(--ink2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`;
    case "err": return `<svg class="ic" viewBox="0 0 18 18"><circle cx="9" cy="9" r="8" fill="var(--err)"/><path d="M9 4.8 V10" stroke="var(--on-err)" stroke-width="2" stroke-linecap="round"/><circle cx="9" cy="13" r="1.2" fill="var(--on-err)"/></svg>`;
    default: return `<svg class="ic" viewBox="0 0 18 18"><circle cx="9" cy="9" r="8" fill="var(--warn)"/><path d="M9 4.5 V9.5 M6.5 7.5 L9 10 L11.5 7.5" stroke="var(--on-warn)" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" transform="rotate(180 9 9)"/></svg>`;
  }
}

function avatar(other: EdgeTabOther): HTMLElement {
  const av = document.createElement("span");
  av.className = "av";
  av.setAttribute("aria-hidden", "true");
  av.textContent = Array.from(other.title.trim() || other.name)[0] ?? "·";

  return av;
}

interface EdgeTabState {
  shown: boolean;
  tone: EdgeTabTone | null;
  a: string;
  b: string;
  end: string | null;
  endEnabled: boolean;
  offset: number | null;
  slim: boolean;
  task: boolean;
  card: { rect: { x: number; y: number; width: number; height: number }; input: { x: number; y: number; width: number; height: number }; goal: string; steps: number; placeholder: string } | null;
  rect: { x: number; y: number; width: number; height: number } | null;
  button: { x: number; y: number; width: number; height: number } | null;
}

export function createEdgeTab(handlers: EdgeTabHandlers) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const host = document.createElement("div");
  const stopTone = syncColorTone(host);
  host.setAttribute(OVERLAY_ATTR, OVERLAY_KIND_EDGE_TAB);
  host.style.cssText = "all:initial;position:fixed;top:0;right:0;width:0;height:0;z-index:2147483646;pointer-events:none";
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.innerHTML = `<style>${STYLE}</style><div class="root" hidden>
<svg class="canvas" width="${CANVAS_W}" height="${CANVAS_H}"><defs>
<filter id="sh" x="-60%" y="-100%" width="220%" height="300%"><feDropShadow class="s" dx="0" dy="1" stdDeviation=".8" flood-opacity="0"/><feDropShadow class="s" dx="-1" dy="4" stdDeviation="4" flood-opacity="0"/><feDropShadow class="s" dx="-2" dy="12" stdDeviation="12" flood-opacity="0"/></filter>
<linearGradient id="hair" x1="0" y1="0" x2="1" y2="1"><stop class="h" offset="0"/><stop class="h" offset=".5"/><stop class="h" offset="1"/></linearGradient>
</defs><path class="shape" filter="url(#sh)" style="fill:var(--panel)"/><path class="hl" fill="none" stroke="url(#hair)" stroke-width=".75"/>
<path class="shape" filter="url(#sh)" style="fill:var(--panel)"/><path class="hl" fill="none" stroke="url(#hair)" stroke-width=".75"/></svg>
<div class="clip" role="button" tabindex="0"></div><div class="more" inert><div class="goal"></div><div class="meta"></div><div class="steps"></div>
<form class="say"><input type="text" enterkeyhint="send" aria-label="补一句，交给正在做的这一轮" placeholder="补一句，下一步前会看到…"><button class="send" type="submit" aria-label="发送" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg></button></form>
<div class="links"><button type="button" class="lk open">打开侧栏</button><button type="button" class="lk danger abort">停止任务</button></div></div><i class="grip" aria-hidden="true"></i><i class="dot" aria-hidden="true"></i><div class="bub"><div class="bhead" role="button" tabindex="0" aria-haspopup="true" aria-expanded="false"></div><div class="rows"></div></div><span class="sr" role="status" aria-live="polite"></span></div>`;
  const root = shadow.querySelector<HTMLDivElement>(".root")!;
  const [mainShape, bubShape] = Array.from(shadow.querySelectorAll<SVGPathElement>("path.shape"));
  const [mainHair, bubHair] = Array.from(shadow.querySelectorAll<SVGPathElement>("path.hl"));
  const shadows = Array.from(shadow.querySelectorAll<SVGElement>(".s"));
  const hairStops = Array.from(shadow.querySelectorAll<SVGElement>(".h"));
  const clip = shadow.querySelector<HTMLDivElement>(".clip")!;
  const bub = shadow.querySelector<HTMLDivElement>("div.bub")!;
  const bhead = shadow.querySelector<HTMLDivElement>(".bhead")!;
  const list = shadow.querySelector<HTMLDivElement>(".rows")!;
  const live = shadow.querySelector<HTMLSpanElement>(".sr")!;
  const grip = shadow.querySelector<HTMLElement>(".grip")!;
  const dot = shadow.querySelector<HTMLElement>(".dot")!;
  const more = shadow.querySelector<HTMLDivElement>(".more")!;
  const say = more.querySelector<HTMLFormElement>("form.say")!;
  const input = say.querySelector<HTMLInputElement>("input")!;
  const sendBtn = say.querySelector<HTMLButtonElement>("button.send")!;
  clip.append(more);
  let resting = false;
  const X = CANVAS_W;

  const W = new Spring(CLOSED.w);
  const Hs = new Spring(CLOSED.h);
  const BW = new Spring(0);
  const BH = new Spring(BUBBLE_H);
  let items: Item[] = [];
  let view: EdgeTabView | null = null;
  let others: EdgeTabOther[] = [];
  let surface: "closed" | "summary" | "details" = "closed";
  const isOpen = () => surface !== "closed";
  const hasDetails = () => surface === "details";
  let closeAt = 0;
  let fade = 0;
  let raf: number | undefined;
  let last = 0;
  let listOpen = false;
  let stopPending = false;
  let bubbleKey = "";
  let listRows = "";
  const avoidedTargets = new Map<string, Element>();
  let userDy: number | null = null;
  let shownDy = 0;
  let clearDy: number | null = null;
  let slim = false;
  let slimW = SLIM.widths[0]!;
  let looking: ReturnType<typeof setTimeout> | undefined;
  let arming: ReturnType<typeof setTimeout> | undefined;
  let quietUntil = 0;
  let lookedAt = 0;
  const sights = new Map<string, Sight>();
  let task: EdgeTask = null;
  let taskKey = "";
  let rowW = CLOSED.w;
  let cardTimer: ReturnType<typeof setTimeout> | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  let sending = false;

  const canCard = () => isOpen() && Boolean(task) && view !== null && (Boolean(view.allowCard) || !["hand", "away", "idle"].includes(view.tone));

  function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));

    return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  }

  function fillCard(): void {
    if (!task) return;
    const key = JSON.stringify(task);

    if (key !== taskKey) {
      taskKey = key;
      more.querySelector(".goal")!.textContent = task.goal || "这一轮任务";
      more.querySelector(".steps")!.replaceChildren(...task.steps.map(step => {
        const row = document.createElement("div");
        row.className = `st ${step.state === "now" ? "now" : ""}`;
        const mk = document.createElement("i");
        mk.className = `mk ${step.state}`;
        mk.textContent = step.state === "done" ? "✓" : step.state === "failed" ? "!" : step.state === "unknown" ? "?" : "";
        const t = document.createElement("span");
        t.textContent = step.text;
        if (step.state === "now") t.className = "shim";
        row.append(mk, t);

        return row;
      }));
    }

    more.querySelector(".meta")!.textContent = `已用 ${ago(Date.now() - task.startedAt)}`;
  }

  function reshape(spring: readonly [number, number]): void {
    const w = hasDetails() ? Math.max(rowW, CARD_W) : slim ? slimW : rowW;
    const h = hasDetails() ? H + more.offsetHeight : slim ? SLIM.h : H;

    if (reduced.matches) { W.snap(w); Hs.snap(h); } else { W.aim(w, spring); Hs.aim(h, spring); }
    kick();
  }

  function setCard(on: boolean): void {
    clearTimeout(cardTimer);
    const next = on && canCard();

    if (next === hasDetails()) return;
    surface = next ? "details" : "summary";

    if (hasDetails()) {
      fillCard();
      clip.classList.remove("up");
      clip.classList.toggle("up", TOP + shownDy + H + more.offsetHeight + EDGE_MARGIN > innerHeight);
    }
    more.inert = !hasDetails();
    more.classList.toggle("on", hasDetails());
    clearInterval(tick);

    if (hasDetails()) tick = setInterval(fillCard, 1000);
    else if (shadow.activeElement && more.contains(shadow.activeElement)) (shadow.activeElement as HTMLElement).blur();
    reshape(MORPH);
  }

  // WHY: what the user is pointing at, typing in or dragging must not move away.
  const held = () => hasDetails() || listOpen || activePress() || clip.matches(":hover") || bub.matches(":hover") || Boolean(shadow.activeElement?.matches(":focus-visible"));

  function setSlim(on: boolean): void {
    const next = on && !held();

    if (!isOpen() || next === slim) return;
    slim = next;
    root.toggleAttribute("data-slim", slim);
    // WHY: the stop button appears under a pointer that was aimed at the mark, so it answers only once the user has had time to see it.
    clearTimeout(arming);
    root.toggleAttribute("data-arming", !slim);
    arming = setTimeout(() => root.removeAttribute("data-arming"), ARM_MS);
    paintBubble();
    reshape(MORPH);
  }

  // WHY: a failure, or a page waiting to be handed back, needs the user, so its words stay even where there is no room.
  const maySlim = (shown: EdgeTabView) => ["work", "wait", "away", "ok"].includes(shown.tone) || Boolean(shown.tone === "hand" && shown.allowCard);
  const zoom = () => (root.getBoundingClientRect().width || CANVAS_W) / CANVAS_W;
  const bubbleWidth = () => Math.round(8 + 18 + 5 + (bhead.querySelector<HTMLElement>(".n")?.offsetWidth ?? 14) + 10);

  // WHY: the page decides where there is room. With none in the whole column, only a narrow strip stays, and it opens again under the pointer or the keyboard.
  function findRoom(): void {
    if (!isOpen() || !view || view.tone === "idle" || document.hidden || held()) { sights.clear(); return; }
    const edge = root.getBoundingClientRect().right;
    const z = zoom();
    const preferred = userDy ?? 0;
    const [min, max] = [clampDy(-Infinity), clampDy(Infinity)];
    const strip = (width: number, from: number, height: number): Box => ({ left: edge - width * z, right: edge, top: from * z, bottom: (from + height) * z });
    const full = (dy: number): Box[] => [strip(rowW, TOP + dy, H), ...(others.length ? [strip(bubbleWidth(), TOP + dy + H + BUBBLE_GAP, BUBBLE_H)] : [])];
    root.toggleAttribute("data-looking", true);

    try {
      const column = strip(Math.max(rowW, bubbleWidth()), 0, innerHeight / z);
      const carried = sights.size > 0;
      const { covers, tooSlow } = pageContent(column, SLIM.widths[0]! * z, sights, LOOK_BUDGET_MS);
      const nearest = (boxes: (dy: number) => Box[]) => clearDy !== null && clearDy >= min && clearDy <= max && !boxes(clearDy).some(covers) ? clearDy : clearOffset(boxes, preferred, min, max, covers);
      const room = nearest(full);
      const narrow = room === null && maySlim(view);
      const slimAt = (width: number) => (dy: number): Box[] => [strip(width, MID + dy - SLIM.h / 2, SLIM.h)];
      const mark = narrow ? SLIM.widths.map(width => ({ width, dy: nearest(slimAt(width)) })).find(found => found.dy !== null) : undefined;

      // WHY: a look cut short has seen only part of the page, and moving on that would be a guess; the next one goes on from here.
      if (tooSlow()) return;
      sights.clear();
      const chosen = room !== null ? full(room) : mark ? slimAt(mark.width)(mark.dy!) : [];

      // WHY: part of what this look knows may be seconds old, so the one place it chose is looked at again before anything moves there.
      if (carried && chosen.some(pageContent(column, SLIM.widths[0]! * z).covers)) return;
      slimW = mark?.width ?? SLIM.widths.at(-1)!;
      clearDy = room ?? mark?.dy ?? null;
      setSlim(narrow);
    } finally { root.removeAttribute("data-looking"); }

    if (slim && W.to !== slimW) reshape(MORPH);
    avoidTargets();
  }

  function look(): void {
    const began = performance.now();
    findRoom();
    lookedAt = performance.now();
    quietUntil = lookedAt + Math.min(LONGEST_REST_MS, (lookedAt - began) * LOOK_REST);
    lookSoon(LOOK_AGAIN_MS);
  }

  function lookSoon(ms: number): void {
    clearTimeout(looking);
    const now = performance.now();

    if (isOpen()) looking = setTimeout(look, nextLookIn(ms, now - lookedAt, quietUntil - now));
  }

  const busy = () => sending || input.value.trim() !== "" || shadow.activeElement === input;

  function clampDy(dy: number): number {
    const min = EDGE_MARGIN - TOP;
    const max = innerHeight / zoom() - EDGE_MARGIN - TOP - H - (isOpen() && others.length ? BUBBLE_GAP + BUBBLE_H : 0);

    return Math.round(Math.max(min, Math.min(max, dy)));
  }

  function avoidTargets(): void {
    const base = clearDy ?? userDy ?? 0;
    shownDy = base;
    root.style.transform = shownDy ? `translateY(${shownDy}px)` : "";
    if (!isOpen() || view?.tone === "hand" || !avoidedTargets.size || pointer.phase === "dragging") return;
    const targets = [...avoidedTargets.values()].filter(el => el.isConnected).map(el => el.getBoundingClientRect());
    const surfaces = [clip, ...(others.length ? [bub] : [])].map(el => el.getBoundingClientRect());
    const overlaps = (a: DOMRect, b: DOMRect, dy: number) => a.left < b.right && a.right > b.left && a.top + dy < b.bottom && a.bottom + dy > b.top;
    const candidates = [0, ...targets.flatMap(target => surfaces.flatMap(surface => [target.bottom - surface.top + 8, target.top - surface.bottom - 8]))];
    const dy = candidates.sort((a, b) => Math.abs(a) - Math.abs(b)).find(offset => surfaces.every(surface => surface.top + offset >= 0 && surface.bottom + offset <= innerHeight
      && targets.every(target => !overlaps(surface, target, offset))));
    if (dy !== undefined && dy !== 0) { shownDy = base + dy / zoom(); root.style.transform = `translateY(${shownDy}px)`; }
  }

  function uncoverTarget(target: Element, x: number, y: number, token: string): boolean {
    if (!isOpen() || view?.tone === "hand" || !target.isConnected || target.ownerDocument !== document || target.contains(host)) return false;
    for (let node: Element | null = target; node;) {
      if (node.closest(`[${OVERLAY_ATTR}]`)) return false;
      const parent = node.getRootNode();
      node = parent instanceof ShadowRoot ? parent.host : null;
    }
    const rect = target.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
    if (!avoidedTargets.size && document.elementFromPoint(x, y) !== host) return false;
    avoidedTargets.set(token, target);
    avoidTargets();
    return true;
  }

  const clickedButton = (ev: Event) => ev.composedPath().some(n => n instanceof HTMLButtonElement);

  type Press = { phase: "pressed" | "dragging"; id: number; y: number; from: number };
  let pointer: { phase: "idle" | "after_drag" } | Press = { phase: "idle" };
  const activePress = () => "id" in pointer;

  clip.addEventListener("pointerdown", ev => {
    if (ev.button !== 0 || ev.composedPath().includes(more)) return;
    pointer = { phase: "pressed", id: ev.pointerId, y: ev.clientY, from: shownDy };
  });
  const listening = new AbortController(), { signal } = listening;
  addEventListener("pointermove", ev => {
    if (!("id" in pointer) || ev.pointerId !== pointer.id) return;
    const d = ev.clientY - pointer.y;

    if (pointer.phase === "pressed") {
      if (Math.abs(d) < DRAG_SLOP) return;
      pointer.phase = "dragging";
      clearDy = null;
      clip.setPointerCapture(ev.pointerId);
      clip.classList.add("dragging");
      if (!busy()) setCard(false);
    }

    ev.preventDefault();
    userDy = clampDy(pointer.from + d / zoom());
    avoidTargets();
  }, { capture: true, signal });
  for (const end of ["pointerup", "pointercancel"] as const) addEventListener(end, ev => {
    if (!("id" in pointer) || ev.pointerId !== pointer.id) return;
    const dragged = pointer.phase === "dragging";
    pointer = { phase: dragged ? "after_drag" : "idle" };
    if (!dragged) return;
    avoidTargets();
    clip.classList.remove("dragging");
    handlers.moved?.(userDy ?? 0);
    clip.blur();
    const r = clip.getBoundingClientRect();
    if (view?.tone === "idle" && (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom)) handlers.peek?.(false);
  }, { capture: true, signal });
  addEventListener("resize", () => { if (userDy !== null) { userDy = clampDy(userDy); avoidTargets(); } sights.clear(); lookSoon(0); }, { signal });
  addEventListener("scroll", ev => {
    // WHY: something small scrolling elsewhere all the time must not make a slow page start over each time.
    if (sights.size && (!(ev.target instanceof Element) || ev.target.getBoundingClientRect().right > innerWidth - rowW * zoom())) sights.clear();
    lookSoon(SCROLL_REST_MS);
  }, { capture: true, passive: true, signal });
  for (const enter of ["pointerenter", "focusin"] as const) root.addEventListener(enter, () => setSlim(false), { capture: true });
  for (const leave of ["pointerleave", "focusout"] as const) root.addEventListener(leave, () => lookSoon(CARD_OUT_MS), { capture: true });

  clip.addEventListener("pointerenter", () => { clearTimeout(cardTimer); if (!hasDetails() && canCard()) cardTimer = setTimeout(() => { if (pointer.phase !== "dragging") setCard(true); }, CARD_IN_MS); });
  clip.addEventListener("pointerleave", () => { clearTimeout(cardTimer); if (hasDetails() && !busy()) cardTimer = setTimeout(() => setCard(false), CARD_OUT_MS); });
  clip.addEventListener("focus", () => { if (canCard()) setCard(true); });
  more.addEventListener("click", ev => ev.stopPropagation());
  for (const type of ["keydown", "keyup", "keypress"] as const) input.addEventListener(type, ev => {
    ev.stopPropagation();
    if (type === "keydown" && ev.key === "Escape") { input.value = ""; sendBtn.disabled = true; input.blur(); setCard(false); }
  });
  input.addEventListener("input", () => { sendBtn.disabled = sending || !input.value.trim(); });
  input.addEventListener("blur", () => { if (!busy() && !clip.matches(":hover")) cardTimer = setTimeout(() => setCard(false), CARD_OUT_MS); });
  say.addEventListener("submit", ev => {
    ev.preventDefault();
    const text = input.value.trim();

    if (!text || !task || sending || !handlers.steer) return;
    sending = true;
    sendBtn.disabled = input.disabled = true;
    void handlers.steer(text, task).then(ok => {
      sending = false;
      input.disabled = false;

      if (!ok) { input.placeholder = "没送出去，再发一次"; sendBtn.disabled = false; return; }
      input.value = "";
      input.placeholder = "已交给助手，下一步前会看到";
      live.textContent = "已交给助手";
      setTimeout(() => {
        input.placeholder = "补一句，下一步前会看到…";
        // WHY: disabling the focused input drops its focus without a blur event, so the leave handlers never get to collapse the card.
        if (!busy() && !clip.matches(":hover")) setCard(false);
      }, 2400);
    });
  });
  more.querySelector<HTMLButtonElement>(".open")!.addEventListener("click", () => handlers.open?.());
  more.querySelector<HTMLButtonElement>(".abort")!.addEventListener("click", () => { if (task) handlers.abort?.(task); setCard(false); });

  clip.addEventListener("click", ev => {
    ev.stopPropagation();
    if (pointer.phase === "after_drag" || pointer.phase === "dragging") {
      if (pointer.phase === "dragging") pointer.phase = "pressed";
      else pointer = { phase: "idle" };
      return;
    }
    if (!clickedButton(ev)) handlers.capsule();
  });
  for (const enter of ["pointerenter", "focus"] as const) clip.addEventListener(enter, () => { if (resting && (!isOpen() || view?.tone === "idle")) handlers.peek?.(true); });
  for (const leave of ["pointerleave", "blur"] as const) clip.addEventListener(leave, () => { if (view?.tone === "idle" && !(leave === "pointerleave" && shadow.activeElement === clip)) handlers.peek?.(false); });
  clip.addEventListener("keydown", ev => {
    if (ev.target !== clip || (ev.key !== "Enter" && ev.key !== " ")) return;
    ev.preventDefault();
    handlers.capsule();
  });
  const toggleList = () => setList(!listOpen);
  bub.addEventListener("click", ev => ev.stopPropagation());
  bhead.addEventListener("click", ev => { ev.stopPropagation(); toggleList(); });
  bhead.addEventListener("keydown", ev => {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleList(); }
  });
  root.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && listOpen) { setList(false); bhead.focus(); ev.stopPropagation(); }
    else if (ev.key === "Escape" && hasDetails()) { setCard(false); clip.focus(); ev.stopPropagation(); }
  });

  function setList(on: boolean): void {
    const next = on && others.length > 0;
    bhead.setAttribute("aria-expanded", String(next));
    list.inert = !next;

    if (next === listOpen) return;
    listOpen = next;

    if (listOpen) renderList();

    if (reduced.matches) list.animate([{ opacity: listOpen ? 0 : 1 }, { opacity: listOpen ? 1 : 0 }], { duration: FADE_MS, fill: "forwards" });
    paintBubble();
    kick();
  }

  function renderList(): void {
    listRows = others.map(o => `${o.id}|${o.tabId}|${o.title}|${o.detail ?? ""}`).join("\n");
    list.replaceChildren(...others.flatMap(o => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "row";
      row.dataset.member = o.id;
      const nm = document.createElement("span");
      nm.className = "nm";
      nm.textContent = o.name;
      const ti = document.createElement("span");
      ti.className = "ti";
      ti.textContent = o.local ? o.title : `在 ${o.title}`;
      const go = document.createElement("span");
      go.className = "go";
      go.setAttribute("aria-hidden", "true");
      go.textContent = o.local ? "⌄" : "↗";
      row.append(avatar(o), nm, ti, go);
      row.title = o.local ? o.detail || o.title : `${o.name} · ${o.title}`;
      row.setAttribute("aria-label", o.local ? `${o.name} · ${o.title}，查看详情` : `${o.name} 在 ${o.title}，切换到那一页`);

      if (!o.local) {
        row.onclick = ev => { ev.stopPropagation(); handlers.other(o); };

        return [row];
      }

      const detail = document.createElement("div");
      detail.className = "detail";
      detail.textContent = o.detail || o.title;
      detail.hidden = true;
      row.setAttribute("aria-expanded", "false");
      row.onclick = ev => {
        ev.stopPropagation();
        detail.hidden = !detail.hidden;
        row.setAttribute("aria-expanded", String(!detail.hidden));
        paintBubble();
        kick();
      };

      return [row, detail];
    }));
  }

  let attached = false;

  function attach(): boolean {
    if (host.isConnected) return true;

    if (attached) return false;
    attached = true;
    (document.documentElement ?? document.body).append(host);

    return true;
  }

  function makeItem(slot: Slot, key: string, v: EdgeTabView): Item {
    const el = document.createElement("div");
    el.className = `el ${slot}`;

    if (slot === "icon") el.innerHTML = iconFor(v.tone);
    else if (slot === "a" || slot === "b") {
      const t = document.createElement("span");
      const strong = slot === "a" ? v.lead : !v.lead;
      t.className = `t ${strong ? "strong" : "dim"}${slot === "a" && IN_PROGRESS.has(v.tone) ? " shim" : ""}`;
      t.textContent = slot === "a" ? v.a : v.b;
      el.append(t);
    } else if (v.end === "stop") {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "stop";
      b.setAttribute("aria-label", "中止");
      b.title = "中止";
      b.append(document.createElement("i"));
      b.disabled = stopPending;
      b.onclick = ev => {
        ev.stopPropagation();

        if (stopPending) return;
        stopPending = true;
        b.disabled = true;
        void handlers.stop().then(ok => { if (!ok) { stopPending = false; b.disabled = false; } });
      };
      el.append(b);
    } else if (v.end === "arrow") {
      const s = document.createElement("span");
      s.className = "arrow";
      s.setAttribute("aria-hidden", "true");
      s.textContent = "↗";
      el.append(s);
    } else if (v.end) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "act";
      b.textContent = v.end.label;
      b.disabled = !v.end.enabled;
      b.onclick = ev => { ev.stopPropagation(); handlers.action(); };
      el.append(b);
    }

    clip.append(el);

    return { slot, key, el, x: new Spring(0), width: el.offsetWidth };
  }

  function slotKey(slot: Slot, v: EdgeTabView): string | null {
    if (slot === "icon") return IN_PROGRESS.has(v.tone) ? null : v.tone;
    if (slot === "a") return v.a ? `${v.lead ? 1 : 0}${IN_PROGRESS.has(v.tone) ? 1 : 0}${v.a}` : null;
    if (slot === "b") return v.b ? `${v.lead ? 1 : 0}${v.b}` : null;
    if (!v.end) return null;

    return typeof v.end === "string" ? v.end : `act:${v.end.label}:${v.end.enabled}`;
  }

  function fadeIn(el: HTMLElement): void {
    if (reduced.matches) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CONTENT_IN_MS, delay: CONTENT_IN_DELAY_MS, fill: "backwards" });

      return;
    }

    el.animate(
      [{ opacity: 0, filter: "blur(3px)", transform: "translateY(4px)" }, { opacity: 1, filter: "blur(0px)", transform: "translateY(0)" }],
      { duration: CONTENT_IN_MS, delay: CONTENT_IN_DELAY_MS, easing: "cubic-bezier(.33,1,.68,1)", fill: "backwards" },
    );
  }

  function fadeOut(item: Item): void {
    item.leaving = true;
    item.el.dataset.leaving = "true";
    item.el.setAttribute("aria-hidden", "true");
    item.el.inert = true;
    const from = Number(getComputedStyle(item.el).opacity) || 0;

    for (const a of item.el.getAnimations()) a.cancel();
    const frames = reduced.matches
      ? [{ opacity: from }, { opacity: 0 }]
      : [{ opacity: from, filter: "blur(0px)", transform: "translateY(0)" }, { opacity: 0, filter: "blur(3px)", transform: "translateY(-4px)" }];
    const anim = item.el.animate(frames, { duration: CONTENT_OUT_MS, fill: "forwards" });
    anim.onfinish = () => { item.el.remove(); items = items.filter(i => i !== item); };
  }

  function layout(v: EdgeTabView, next: Item[]): number {
    const bySlot = new Map(next.map(i => [i.slot, i]));
    const order = (["end", "b", "a", "icon"] as const).flatMap(slot => bySlot.get(slot) ?? []);
    let x = bySlot.has("end") ? (v.end === "arrow" ? 12 : 7) : 14;

    order.forEach((it, i) => {
      it.x.to = x;
      x += it.width;
      const nextSlot = order[i + 1]?.slot;

      if (!nextSlot) x += it.slot === "icon" ? PADL - 4 : PADL;
      else x += it.slot === "b" && nextSlot === "a" ? (v.tight ? 0.5 : WGAP) : GAP;
    });

    return Math.round(x);
  }

  function render(next: EdgeTabView | null, nextOthers: EdgeTabOther[] = []): void {
    const was = view;
    view = next;
    others = next ? nextOthers : [];
    avoidTargets();

    if (!next) {
      if (!isOpen()) return;
      setCard(false);
      surface = "closed";
      clearTimeout(looking);
      host.dataset.shown = "false";
      root.toggleAttribute("data-rest", resting);

      for (const it of items) if (!it.leaving) fadeOut(it);
      closeAt = reduced.matches ? 0 : performance.now() + CONTENT_OUT_MS;
      if (reduced.matches) { W.snap(resting ? REST.w : CLOSED.w); Hs.snap(resting ? REST.h : CLOSED.h); }
      setList(false);
      paintBubble();
      kick();

      return;
    }

    if (!attach()) return;
    root.hidden = false;
    root.removeAttribute("data-rest");
    const opening = !isOpen();
    if (opening) { surface = "summary"; clearDy = null; sights.clear(); setSlim(false); }
    root.dataset.tone = next.tone;
    host.dataset.shown = "true";
    closeAt = 0;

    if (next.end !== "stop") stopPending = false;

    const kept: Item[] = [];

    for (const slot of ["icon", "a", "b", "end"] as const) {
      const key = slotKey(slot, next);
      const old = items.find(i => i.slot === slot && !i.leaving);

      if (old && key !== null && old.key === key) {
        kept.push(old);
        continue;
      }

      if (old) fadeOut(old);

      if (key === null) continue;
      kept.push(makeItem(slot, key, next));
    }

    let after: Element | null = null;

    for (const it of [...kept].reverse()) {
      if (!items.includes(it)) { clip.insertBefore(it.el, after); fadeIn(it.el); }
      after = it.el;
    }

    const width = layout(next, kept);

    for (const it of kept) {
      const fresh = !items.includes(it);

      if (fresh || reduced.matches) it.x.snap(it.x.to);
      else it.x.aim(it.x.to, MORPH);
    }

    items = [...items.filter(i => i.leaving), ...kept];

    rowW = width;

    if (!maySlim(next)) setSlim(false);

    if (hasDetails() && !canCard() && !busy()) setCard(false);
    else if (!hasDetails() && canCard() && !activePress() && clip.matches(":hover")) setCard(true);
    reshape(opening ? OPEN : MORPH);

    const text = next.lead ? `${next.a} ${next.b}` : `${next.a}${next.tight ? "" : " "}${next.b}`;
    clip.setAttribute("aria-label", next.hint ? `${text.trim()}，${next.hint}` : text.trim());
    clip.title = next.hint ?? "";

    if (!was || was.a !== next.a || was.b !== next.b) live.textContent = text.trim();

    paintBubble();
    if (opening) look();
    else lookSoon(0);
    kick();
  }

  function paintBubble(): void {
    const count = isOpen() && !slim ? others.length : 0;
    const first = others[0];
    const key = first ? `${first.id}|${first.title}|${count}` : "";

    if (!count) {
      BW.aim(0, CLOSE);
      BH.aim(BUBBLE_H, CLOSE);
      bub.inert = true;
      setList(false);

      return;
    }

    bub.inert = false;

    if (key !== bubbleKey) {
      bubbleKey = key;
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = `+${count}`;
      bhead.replaceChildren(avatar(first!), n);
      bhead.setAttribute("aria-label", `另外 ${count} 位助手，展开列表`);
    }

    const rows = others.map(o => `${o.id}|${o.tabId}|${o.title}|${o.detail ?? ""}`).join("\n");

    if (listOpen && rows !== listRows) renderList();
    const width = listOpen ? PANEL_W : bubbleWidth();
    const height = listOpen ? BUBBLE_H + Math.min(ROWS_MAX_H, list.scrollHeight) : BUBBLE_H;

    if (reduced.matches) { BW.snap(width); BH.snap(height); } else { BW.aim(width, BW.x < 1 ? OPEN : MORPH); BH.aim(height, MORPH); }
  }

  function kick(): void {
    if (raf !== undefined) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function frame(now: number): void {
    raf = undefined;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;

    if (!isOpen() && closeAt && now >= closeAt) {
      closeAt = 0;
      W.aim(resting ? REST.w : CLOSED.w, CLOSE);
      Hs.aim(resting ? REST.h : CLOSED.h, CLOSE);
    }

    W.step(dt); Hs.step(dt); BW.step(dt); BH.step(dt);

    for (const it of items) it.x.step(dt);

    if (reduced.matches) {
      const step = dt / (FADE_MS / 1000);
      fade = isOpen() || resting ? Math.min(1, fade + step) : Math.max(0, fade - step);
    } else {
      fade = (slim && isOpen()) || (!isOpen() && resting) ? 1 : clamp01((W.x - CLOSED.w) / 14);
    }

    paint();
    const settled = W.still && Hs.still && BW.still && BH.still && items.every(i => i.x.still) && !closeAt && fade === (isOpen() || resting ? 1 : 0);

    if (!isOpen() && settled) {
      clearDy = null;
      slim = false;
      root.removeAttribute("data-slim");
      avoidTargets();

      if (resting) return;
      W.snap(CLOSED.w);
      Hs.snap(CLOSED.h);
      root.hidden = true;
      clip.replaceChildren(more);
      items = [];
      bhead.replaceChildren();
      list.replaceChildren();
      listRows = "";
      bubbleKey = "";

      return;
    }

    if (!settled || items.some(i => i.leaving)) raf = requestAnimationFrame(frame);
  }

  function paint(): void {
    const w = W.x;
    const h = Hs.x;
    const isDark = dark.matches;
    const k = slim || (!isOpen() && resting) ? 0.5 : clamp01((w - 20) / 120);
    const up = clip.classList.contains("up");
    const mid = h <= H ? MID : up ? TOP + H - h / 2 : TOP + h / 2;
    mainShape!.setAttribute("d", shapePath(X, w, h, mid, 9, H / 2));
    mainHair!.setAttribute("d", hairPath(X, w, h, mid, H / 2));
    root.style.opacity = reduced.matches ? String(fade) : "";
    mainShape!.style.opacity = mainHair!.style.opacity = String(reduced.matches ? 1 : fade);

    const shc = isDark ? "#000" : host.dataset.tone === "warm" ? "rgb(20 20 19)" : "rgb(15 23 42)";
    const so = isDark ? [0.3, 0.22, 0.2] : [0.07, 0.07, 0.09];
    shadows.forEach((s, i) => { s.setAttribute("flood-color", shc); s.setAttribute("flood-opacity", String(so[i]! * k)); });
    const hairColor = isDark ? "#fff" : "#000";
    const ho = isDark ? [0.18, 0.05, 0.08] : [0.09, 0.03, 0.05];
    hairStops.forEach((s, i) => { s.setAttribute("stop-color", hairColor); s.setAttribute("stop-opacity", String(ho[i]! * k)); });

    Object.assign(clip.style, { left: `${X - w}px`, top: `${mid - h / 2}px`, width: `${Math.max(0, w - 1)}px`, height: `${h}px` });
    const [dotW, dotH] = slimW < 8 ? [slimW - 1, 20] : [6, 6];
    Object.assign(dot.style, { left: `${X - w / 2 - dotW / 2}px`, top: `${MID - dotH / 2}px`, width: `${dotW}px`, height: `${dotH}px` });
    Object.assign(grip.style, { left: `${X - 8}px`, top: `${MID - 7}px`, opacity: String(!isOpen() && resting ? 0.45 * clamp01((28 - w) / 10) : 0) });

    for (const it of items) it.el.style.right = `${it.x.x}px`;

    const bw = BW.x;
    const bh = BH.x;
    const btop = TOP + (up ? H : Math.max(h, H)) + BUBBLE_GAP;
    const bmid = btop + bh / 2;
    bubShape!.setAttribute("d", bw > 0.5 ? shapePath(X, bw, bh, bmid, 7, BUBBLE_R) : "");
    bubHair!.setAttribute("d", bw > 0.5 ? hairPath(X, bw, bh, bmid, BUBBLE_R) : "");
    bubShape!.style.opacity = bubHair!.style.opacity = String(clamp01(bw / 20));
    Object.assign(bub.style, { left: `${X - bw}px`, top: `${btop}px`, width: `${Math.max(0, bw - 1)}px`, height: `${bh}px`, visibility: bw > 0.5 ? "visible" : "hidden" });
    avoidTargets();
  }

  dark.addEventListener("change", () => { if (isOpen()) paint(); }, { signal });

  function rectOf(el: Element): { x: number; y: number; width: number; height: number } {
    const r = el.getBoundingClientRect();

    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  function rest(on: boolean): void {
    if (resting === on) return;
    resting = on;
    root.toggleAttribute("data-rest", on && !isOpen());

    if (isOpen()) return;

    if (on) {
      if (!attach()) return;
      root.hidden = false;
      W.aim(REST.w, CLOSE);
      Hs.aim(REST.h, CLOSE);
    } else {
      W.aim(CLOSED.w, CLOSE);
      Hs.aim(CLOSED.h, CLOSE);
    }

    kick();
  }

  return {
    render,
    rest,
    setTask(next: EdgeTask): void {
      task = next;

      if (!task) { if (!busy()) setCard(false); return; }

      if (!hasDetails() && canCard() && !activePress() && clip.matches(":hover")) setCard(true);

      if (hasDetails()) { fillCard(); reshape(MORPH); }
    },
    setOffset(dy: number | null): void {
      const next = dy === null ? null : clampDy(dy);

      if (activePress() || next === userDy) return;
      userDy = next;
      clearDy = null;
      avoidTargets();
      look();
    },
    uncoverTarget,
    restoreTarget(token: string): void {
      avoidedTargets.delete(token);
      avoidTargets();
    },
    destroy(): void {
      if (raf !== undefined) cancelAnimationFrame(raf);
      raf = undefined;
      listening.abort();
      host.remove();
      clearInterval(tick);
      clearTimeout(looking);
      clearTimeout(arming);
      clearTimeout(cardTimer);
      stopTone();
    },
    state(): EdgeTabState {
      const end = view?.end;
      const shownRect = isOpen() && !root.hidden ? rectOf(clip) : null;

      return {
        shown: isOpen(),
        tone: isOpen() ? view?.tone ?? null : null,
        a: isOpen() ? view?.a ?? "" : "",
        b: isOpen() ? view?.b ?? "" : "",
        end: !isOpen() || !end ? null : typeof end === "string" ? end : end.label,
        endEnabled: Boolean(isOpen() && end && (typeof end === "string" || end.enabled)),
        offset: userDy,
        slim: slim && isOpen(),
        task: Boolean(task),
        card: hasDetails() ? { rect: rectOf(more), input: rectOf(input), goal: task?.goal ?? "", steps: task?.steps.length ?? 0, placeholder: input.placeholder } : null,
        rect: shownRect,
        button: isOpen() && !slim ? (b => b ? rectOf(b) : null)(clip.querySelector(":scope > .el:not([data-leaving]) button")) : null,
      };
    },
  };
}

export type EdgeTab = ReturnType<typeof createEdgeTab>;
