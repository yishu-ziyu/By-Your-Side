import { reducedMotion } from "./branch-graph.js";
import { D_LAYOUT } from "../shared/motion-tokens.js";
import { uiEvent } from "./ui-trace.js";

const LEVELS = ["", "一句", "要点", "全文"] as const;
type Level = 1 | 2 | 3;

const CHROME = ".gc-actions,.answer-actions,.answer-panel,.fill-undo-result,.source-fav,.answer-sources,.citation-row,.memory-used-toggle,.memory-used-line,.memory-used-cite-row";
const LIST = /^(UL|OL|TABLE)$/;
const HEADING = /^H[1-6]$/;
const CARD_GROUPS: Array<[group: string, item: string, pick: string]> = [
  [".gc-options", ".gc-option", ".pick"],
  [".gc-stats", ".gc-stat", ".best"],
  [".gc-table tbody", "tr", ".best"],
];
const SHORT_CHARS = 75;
const PROJECT_S = 0.15;
const INTENT_PX = 24;
const SPRING_K = 260;

const level = new WeakMap<HTMLElement, Level>();

function splitFirstSentence(p: HTMLElement): void {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest(CHROME) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });

  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  const prose = texts.map(node => node.data).join("");
  for (const m of prose.matchAll(/[。！？!?]+["”’」』）)]*|\.(?=\s)/g)) {
    let end = m.index + m[0].length;
    if (m[0] === "." && /\b(?:e\.g|i\.e|Mr|Ms|Mrs|Dr|Prof|(?:[a-z]\.)+[a-z])\.$/i.test(prose.slice(0, end))) continue;
    const node = texts.find(text => {
      if (end <= text.length) return true;
      end -= text.length;
      return false;
    });
    if (!node) return;
    const range = document.createRange();
    range.setStart(node, end);
    const tail = Array.from(p.children).find((child) => child.matches(CHROME));

    if (tail) range.setEndBefore(tail);
    else range.setEnd(p, p.childNodes.length);
    if (!range.toString().trim()) return;
    const span = document.createElement("span");
    span.className = "shorten-rest";
    span.append(range.extractContents());
    p.insertBefore(span, tail ?? null);

    return;
  }
}

function markLevels(answer: HTMLElement): boolean {
  const blocks = Array.from(answer.children).filter((el): el is HTMLElement => el instanceof HTMLElement && !el.matches(CHROME));
  const first = blocks[0];

  if (!first || first.tagName !== "P") return false;
  first.dataset.shorten = "1";

  blocks.slice(1).forEach((el, i, rest) => {
    let need: Level = 3;

    if (LIST.test(el.tagName) || el.classList.contains("gen-card")) need = 2;
    else if (HEADING.test(el.tagName)) {
      for (const next of rest.slice(i + 1)) {
        if (HEADING.test(next.tagName)) break;
        if (LIST.test(next.tagName) || next.classList.contains("gen-card")) { need = 2; break; }
      }
    }
    el.dataset.shorten = String(need);
  });

  for (const [groupSel, itemSel, pickSel] of CARD_GROUPS) {
    for (const group of answer.querySelectorAll<HTMLElement>(`.gen-card ${groupSel}`)) {
      const items = Array.from(group.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(itemSel));
      const keep = items.find((el) => el.matches(pickSel)) ?? items[0];
      items.forEach((el) => { el.dataset.shorten = el === keep ? "2" : "3"; });
    }
  }

  splitFirstSentence(first);

  return true;
}

function showLevel(answer: HTMLElement, next: Level): void {
  for (const el of answer.querySelectorAll<HTMLElement>("[data-shorten]")) el.classList.toggle("shorten-off", Number(el.dataset.shorten) > next);
  answer.querySelector<HTMLElement>(".shorten-rest")?.classList.toggle("shorten-off", next < 2);
}

function commit(answer: HTMLElement, next: Level): void {
  const before = level.get(answer);

  if (before !== undefined && before !== next) uiEvent("ui_answer_shorten", { from: before, to: next }, answer.dataset.answerRunId ?? null);
  level.set(answer, next);
  answer.dataset.shortenLevel = String(next);
  const grip = answer.querySelector<HTMLElement>(".shorten-grip");

  grip?.setAttribute("aria-valuenow", String(4 - next));
  grip?.setAttribute("aria-valuetext", LEVELS[next]);
  answer.dispatchEvent(new CustomEvent("answer-shorten"));
}

export function visibleBody(answer: HTMLElement, chrome: string): HTMLElement {
  const lv = level.get(answer) ?? 3;
  const body = answer.cloneNode(true) as HTMLElement;
  body.querySelectorAll(chrome).forEach((node) => node.remove());
  body.querySelectorAll<HTMLElement>("[data-shorten]").forEach((node) => { if (Number(node.dataset.shorten) > lv) node.remove(); });
  if (lv < 2) body.querySelector(".shorten-rest")?.remove();

  return body;
}

export function isShortened(answer: HTMLElement): boolean {
  return (level.get(answer) ?? 3) < 3;
}

export function visibleMarkdown(body: HTMLElement): string {
  const inline = (el: Element): string => Array.from(el.childNodes).map((node) => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/[\\`*_[\]~|]/g, "\\$&");
    if (!(node instanceof HTMLElement)) return "";
    if (node.matches("ol,ul,blockquote")) {
      if (el.tagName === "LI") return "";
      return node.tagName === "BLOCKQUOTE" ? quote(node) : list(node);
    }
    if (node.tagName === "CODE") {
      const raw = node.textContent ?? "";
      const ticks = "`".repeat(Math.max(1, ...Array.from(raw.matchAll(/`+/g), m => m[0].length + 1)));
      const gap = raw.startsWith("`") || raw.endsWith("`") ? " " : "";
      return ticks + gap + raw + gap + ticks;
    }
    const text = inline(node);

    switch (node.tagName) {
      case "STRONG": case "B": return `**${text}**`;
      case "EM": case "I": return `*${text}*`;
      case "A": return node.getAttribute("href") ? `[${text}](${node.getAttribute("href")})` : text;
      case "BR": return "\n";
      default: return text;
    }
  }).join("");
  const line = (el: Element) => inline(el).replace(/\s+/g, " ").trim();

  const quote = (root: Element): string => {
    const body = visibleMarkdown(root as HTMLElement) || line(root);
    return body.split("\n").map(part => "> " + part).join("\n");
  };
  const list = (root: Element, indent = ""): string => Array.from(root.children).map((li, index) => {
    const marker = root.tagName === "OL" ? `${Number(root.getAttribute("start") ?? 1) + index}. ` : "- ";
    const next = indent + " ".repeat(marker.length);
    const nested = [...li.children].filter(el => el.matches("ul,ol,blockquote"));
    return [indent + marker + line(li), ...nested.map(el => el.tagName === "BLOCKQUOTE"
      ? quote(el).split("\n").map(part => next + part).join("\n") : list(el, next))].join("\n");
  }).join("\n");

  return Array.from(body.children).map((el) => {
    const code = el.matches("pre") ? el.querySelector("code") : el.querySelector(":scope > pre > code");
    if (code) {
      const raw = code.textContent ?? "";
      const ticks = "`".repeat(Math.max(3, ...Array.from(raw.matchAll(/`+/g), m => m[0].length + 1)));
      const lang = [...code.classList].find(name => name.startsWith("language-"))?.slice(9) ?? "";
      return ticks + lang + "\n" + raw.replace(/\n$/, "") + "\n" + ticks;
    }
    if (HEADING.test(el.tagName)) return `${"#".repeat(Number(el.tagName[1]))} ${line(el)}`;
    if (el.tagName === "BLOCKQUOTE") return quote(el);
    if (el.tagName === "UL" || el.tagName === "OL") return list(el);
    if (el.tagName === "TABLE") {
      const rows = Array.from(el.querySelectorAll("tr")).map((tr) => `| ${Array.from(tr.children).map(line).join(" | ")} |`);
      const cols = el.querySelector("tr")?.children.length ?? 0;

      return [rows[0], `|${" --- |".repeat(cols)}`, ...rows.slice(1)].join("\n");
    }
    if (el.classList.contains("gen-card")) {
      const title = el.querySelector(".gc-title");
      const items = Array.from(el.querySelectorAll(".gc-input,.gc-field,.gc-option,.gc-stat,.gc-step,.gc-check,.gc-callout,.gc-table tbody tr,.gc-sketches > .gc-sketch,.gc-sketch-note,.gc-diagram"));
      const cells = (item: Element) => {
        if (item.matches(".gc-sketch,.gc-diagram")) {
          const content = item.querySelector(":scope > .gc-sketch-late") ?? item;
          return Array.from(content.children).map(line).filter(Boolean).join("\n  - ");
        }
        if (item.classList.contains("gc-field")) {
          const value = item.querySelector<HTMLInputElement>(".gc-text")?.value ?? item.querySelector<HTMLElement>(".gc-chip[aria-checked=true]")?.dataset.gcOption ?? "";
          return (item.getAttribute("data-gc-label") ?? "") + "：" + value;
        }
        const input = item.querySelector<HTMLInputElement>(".gc-num");
        if (input) return `${item.querySelector(".k")?.textContent?.trim() ?? ""}：${input.value} ${input.dataset.gcUnit ?? ""}`.trim();
        const parts = Array.from(item.querySelectorAll(".name,.price,.meta,.gc-why,.k > span:first-child,.v,.n,.t,.d,td")).map(line).filter(Boolean);
        return parts.length ? parts.join(" · ") : line(item);
      };

      const foot = el.querySelector(".gc-foot");
      return [title ? `**${line(title)}**` : "", ...items.map((item) => `- ${cells(item)}`), foot ? line(foot) : ""].filter(Boolean).join("\n");
    }

    return line(el);
  }).filter(Boolean).join("\n\n");
}

// WHY: every answer is measured before any is changed; in a long conversation, measuring after each change laid the whole list out again.
export function attachShorten(answers: HTMLElement[]): void {
  const long = answers.flatMap((answer) => {
    const actions = answer.querySelector<HTMLElement>(":scope > .answer-actions");

    return !actions || actions.querySelector(".shorten-grip") || isShort(answer, actions) ? [] : [{ answer, actions }];
  });

  for (const { answer, actions } of long) attachGrip(answer, actions);
}

function isShort(answer: HTMLElement, actions: HTMLElement): boolean {
  const height = answer.getBoundingClientRect().height - actions.getBoundingClientRect().height;

  return height > 0 ? height < (parseFloat(getComputedStyle(answer).lineHeight) || 24) * 3 : (answer.textContent ?? "").replace(/\s/g, "").length < SHORT_CHARS;
}

function attachGrip(answer: HTMLElement, actions: HTMLElement): void {
  if (!markLevels(answer)) return;

  if (!answer.querySelector('[data-shorten="3"]')) {
    answer.querySelectorAll<HTMLElement>("[data-shorten]").forEach((el) => delete el.dataset.shorten);

    return;
  }

  const grip = document.createElement("div");
  grip.className = "shorten-grip";
  grip.tabIndex = 0;
  grip.setAttribute("role", "slider");
  grip.setAttribute("aria-label", "回答长短");
  grip.setAttribute("aria-valuemin", "1");
  grip.setAttribute("aria-valuemax", "3");
  grip.setAttribute("aria-orientation", "vertical");
  grip.title = "上下拖动调长短";
  grip.append(document.createElement("i"));
  actions.classList.add("has-grip");
  actions.append(grip);

  bindGesture(answer, grip);
  commit(answer, 3);
}

type Piece = { el: HTMLElement; need: 2 | 3; w: number; a: number; b: number; h: number; mt: number; mb: number; pt: number; pb: number; clip?: { rest: HTMLElement; short: number } };

const holds = new WeakMap<HTMLElement, { base: number; raf: number; finish?: () => void }>();

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const INLINE = ["height", "marginTop", "marginBottom", "paddingTop", "paddingBottom", "opacity", "overflow"] as const;
const clearInline = (el: HTMLElement) => { for (const k of INLINE) el.style[k] = ""; };

function bindGesture(answer: HTMLElement, grip: HTMLElement): void {
  const messages = answer.closest<HTMLElement>("#messages");
  const first = answer.querySelector<HTMLElement>('[data-shorten="1"]')!;
  const rest = answer.querySelector<HTMLElement>(".shorten-rest");
  const blocks = Array.from(answer.querySelectorAll<HTMLElement>("[data-shorten]")).filter((el) => el.dataset.shorten !== "1");
  const nested = blocks.filter((el) => el.parentElement?.closest<HTMLElement>("[data-shorten]")?.dataset.shorten === el.dataset.shorten);
  const H: Record<Level, number> = { 1: 0, 2: 0, 3: 0 };
  let pieces: Piece[] = [];
  let p = 3;
  let anchorTop = 0;
  let keepEnd = false;
  let target: Level = 3;
  let spring: { x: number; velocity: number; frame: number } | null = null;
  const cancelSpring = () => {
    if (spring) cancelAnimationFrame(spring.frame);
    spring = null;
  };
  const hold = messages ? holds.get(messages) ?? { base: 0, raf: 0 } : null;
  if (messages && hold) holds.set(messages, hold);

  const measure = () => {
    for (const pc of pieces) clearInline(pc.el);
    if (rest) rest.style.opacity = "";
    pieces = [];

    for (const lv of [1, 2, 3] as const) {
      showLevel(answer, lv);
      H[lv] = answer.getBoundingClientRect().height;
      for (const el of blocks) {
        if (Number(el.dataset.shorten) !== lv || nested.includes(el)) continue;
        const cs = getComputedStyle(el);
        const h = el.getBoundingClientRect().height;
        const mt = parseFloat(cs.marginTop), mb = parseFloat(cs.marginBottom);
        pieces.push({ el, need: lv as 2 | 3, w: h + mt + mb, a: 0, b: 0, h, mt, mb, pt: parseFloat(cs.paddingTop), pb: parseFloat(cs.paddingBottom) });
      }
      if (lv === 2 && rest) {
        const full = first.getBoundingClientRect().height;
        rest.classList.add("shorten-off");
        const short = first.getBoundingClientRect().height;
        rest.classList.remove("shorten-off");
        pieces.push({ el: first, need: 2, w: full - short, a: 0, b: 0, h: full, mt: 0, mb: 0, pt: 0, pb: 0, clip: { rest, short } });
      }
    }

    for (const need of [2, 3] as const) {
      const seg = pieces.filter((pc) => pc.need === need).sort((x, y) => (x.el.compareDocumentPosition(y.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      showLevel(answer, need);
      let before = answer.getBoundingClientRect().height;
      for (const pc of [...seg].reverse()) {
        (pc.clip?.rest ?? pc.el).classList.add("shorten-off");
        const after = answer.getBoundingClientRect().height;
        pc.w = before - after;
        before = after;
      }
      const total = seg.reduce((sum, pc) => sum + pc.w, 0) || 1;
      let at = 0;
      for (const pc of seg) { pc.a = at / total; at += pc.w; pc.b = at / total; }
    }
  };

  const toP = (x: number) => (x <= H[2] ? 1 + clamp((x - H[1]) / Math.max(1, H[2] - H[1])) : 2 + clamp((x - H[2]) / Math.max(1, H[3] - H[2])));
  const toX = (q: number) => (q <= 2 ? H[1] + (q - 1) * (H[2] - H[1]) : H[2] + (q - 2) * (H[3] - H[2]));

  const holdScroll = () => {
    if (!messages || !hold) return;
    const extra = Math.max(0, parseFloat(messages.style.paddingBottom || "0") - hold.base);
    const need = Math.max(0, anchorTop + messages.clientHeight - (messages.scrollHeight - extra));
    messages.style.paddingBottom = need > 0 ? `${hold.base + need}px` : "";
    messages.scrollTop = anchorTop;
    const over = answer.getBoundingClientRect().bottom - (messages.getBoundingClientRect().bottom - hold.base);

    if (keepEnd && over > 0) { anchorTop += over; messages.scrollTop = anchorTop; }
  };

  const releaseSpace = () => {
    if (!messages || !hold) return;
    const from = Math.max(0, parseFloat(messages.style.paddingBottom || "0") - hold.base);
    const done = () => { messages.style.paddingBottom = ""; messages.style.overflowAnchor = ""; };

    if (from < 0.5 || reducedMotion()) { done(); return; }
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = clamp((now - t0) / D_LAYOUT);
      messages.style.paddingBottom = `${hold.base + from * (1 - t) ** 3}px`;
      if (t < 1) hold.raf = requestAnimationFrame(tick);
      else done();
    };
    hold.raf = requestAnimationFrame(tick);
  };

  const render = (q: number) => {
    p = q;
    const near = Math.round(q) as Level;
    for (const el of nested) el.classList.toggle("shorten-off", Number(el.dataset.shorten) > Math.ceil(q - 1e-6));

    let active: Piece | null = null;
    for (const pc of pieces) {
      const f = clamp((clamp(q - (pc.need - 1)) - pc.a) / Math.max(1e-6, pc.b - pc.a));
      const t = clamp((f - 0.3) / 0.7);
      const alpha = String(t * t * (3 - 2 * t));
      const target = pc.clip?.rest ?? pc.el;
      target.classList.toggle("shorten-off", f <= 0);
      if (f >= 1 || f <= 0) { clearInline(pc.el); if (pc.clip) pc.clip.rest.style.opacity = ""; continue; }
      pc.el.style.overflow = "hidden";

      if (pc.clip) {
        pc.el.style.height = `${pc.clip.short + (pc.h - pc.clip.short) * f}px`;
        pc.clip.rest.style.opacity = alpha;
        active = pc;
        continue;
      }
      Object.assign(pc.el.style, { height: `${pc.h * f}px`, marginTop: `${pc.mt * f}px`, marginBottom: `${pc.mb * f}px`, paddingTop: `${pc.pt * f}px`, paddingBottom: `${pc.pb * f}px`, opacity: alpha });
      active = pc;
    }
    if (active) {
      const off = answer.getBoundingClientRect().height - toX(q);
      const h = parseFloat(active.el.style.height);
      active.el.style.height = `${Math.max(0, h - off)}px`;
    }
    grip.setAttribute("aria-valuenow", String(4 - near));
    grip.setAttribute("aria-valuetext", LEVELS[near]);
    holdScroll();
  };

  const settle = (lv: Level) => {
    cancelSpring();
    if (hold?.finish === finishNow) hold.finish = undefined;
    delete answer.dataset.shortening;
    render(lv);
    showLevel(answer, lv);
    commit(answer, lv);
    releaseSpace();
  };

  const finishNow = () => settle(target);

  const springTo = (x0: number, v0: number, lv: Level) => {
    cancelSpring();
    target = lv;
    commit(answer, lv);
    if (reducedMotion()) { settle(lv); return; }
    if (hold) hold.finish = finishNow;
    const k = SPRING_K, c = 2 * Math.sqrt(k), end = H[lv];
    const motion = { x: x0, velocity: v0, frame: 0 };
    spring = motion;
    let last = performance.now();
    const step = (now: number) => {
      let dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      while (dt > 0) { const h = Math.min(dt, 0.004); motion.velocity += (-k * (motion.x - end) - c * motion.velocity) * h; motion.x += motion.velocity * h; dt -= h; }
      if (Math.abs(motion.x - end) < 0.5 && Math.abs(motion.velocity) < 8) { settle(lv); return; }
      render(toP(motion.x));
      motion.frame = requestAnimationFrame(step);
    };
    motion.frame = requestAnimationFrame(step);
  };

  const begin = () => {
    if (hold?.finish && hold.finish !== finishNow) hold.finish();
    cancelSpring();
    answer.dataset.shortening = "";
    if (messages && hold) {
      cancelAnimationFrame(hold.raf);
      if (!messages.style.paddingBottom) hold.base = parseFloat(getComputedStyle(messages).paddingBottom) || 0;
      messages.style.overflowAnchor = "none";
      anchorTop = messages.scrollTop;
      keepEnd = answer.getBoundingClientRect().bottom <= messages.getBoundingClientRect().bottom - hold.base + 1;
    }
    measure();
    render(p);
  };

  let gesture: { phase: "pressed" | "dragging"; pointerId: number; startY: number; startX: number; x: number; samples: Array<[number, number]> } | null = null;

  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (document.activeElement === grip) grip.blur();
    begin();
    const startX = toX(p);
    gesture = { phase: "pressed", pointerId: e.pointerId, startY: e.clientY, startX, x: startX, samples: [[e.timeStamp, e.clientY]] };
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("dragging");
  });
  grip.addEventListener("pointermove", (e) => {
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    const dy = e.clientY - gesture.startY;

    if (Math.abs(dy) > 4) gesture.phase = "dragging";
    if (gesture.phase !== "dragging") return;
    gesture.x = clamp(gesture.startX + dy, H[1], H[3]);
    gesture.samples.push([e.timeStamp, e.clientY]);
    gesture.samples = gesture.samples.filter(([t]) => e.timeStamp - t < 100);
    render(toP(gesture.x));
  });
  const end = (e: PointerEvent) => {
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    const { phase, x, startX, samples } = gesture;
    gesture = null;
    grip.classList.remove("dragging");
    const from = Math.round(p) as Level;

    if (phase === "pressed") { springTo(x, 0, from === 1 ? 3 : (from - 1) as Level); return; }
    const [t0, y0] = samples.find(([t]) => e.timeStamp - t < 100) ?? [e.timeStamp, e.clientY];
    const v = e.timeStamp > t0 ? ((e.clientY - y0) / (e.timeStamp - t0)) * 1000 : 0;
    const projected = x + v * PROJECT_S;
    let lv = ([1, 2, 3] as const).reduce((best, l) => (Math.abs(H[l] - projected) < Math.abs(H[best] - projected) ? l : best));
    const start = Math.round(toP(startX)) as Level;
    if (lv === start && Math.abs(x - startX) >= INTENT_PX) lv = clamp(start + Math.sign(x - startX), 1, 3) as Level;
    springTo(x, v, lv);
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", (e) => {
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    const { x } = gesture;
    gesture = null;
    grip.classList.remove("dragging");
    springTo(x, 0, Math.round(toP(x)) as Level);
  });
  grip.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const running = spring && spring.velocity !== 0 ? spring : null;
    const from = running ? target : Math.round(p) as Level;
    const x0 = running?.x ?? toX(p), v0 = running?.velocity ?? 0;
    begin();
    springTo(running ? x0 : toX(p), v0, clamp(from + (e.key === "ArrowUp" ? -1 : 1), 1, 3) as Level);
  });
}
