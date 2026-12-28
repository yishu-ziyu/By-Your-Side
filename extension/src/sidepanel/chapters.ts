import { isWriteTool } from "../../../shared/effect-policy.js";
import { isLeadSession } from "../../../shared/protocol.js";
import type { PanelHistoryItem, PanelHistoryServerMessage } from "../relay.js";

const RESUME_TEXT = "继续原任务";

const NAME_MAX = 14;

function chapterName(text: string): string {
  const plain = text.replace(/\s+/g, " ").trim().replace(/^(@\S+\s*)+/, "").trim();
  const chars = Array.from(plain);

  if (chars.length === 0) return "新任务";

  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX - 1).join("")}…` : plain;
}

function startsChapter(name: string, params: Record<string, unknown>): boolean {
  if (name === "tabs") return ["open","close","show"].includes(String(params.action));
  if (name === "fetch") return String(params.method ?? "GET").toUpperCase() === "POST";
  return name === "guide_step" || isWriteTool(name) && !["hover","scroll","arm_event","wait_event","disarm_event","clear_marks","page_skim","mark","tab_ownership"].includes(name);
}

export function mountChapters(messages: HTMLElement, frame: HTMLElement, onJump: () => void) {
  const row = document.createElement("nav");
  row.className = "chapter-row";
  row.setAttribute("aria-label", "章节");
  row.hidden = true;
  frame.before(row);
  let shown = "";
  let pending: { bubble: HTMLElement; text: string } | null = null;
  let phase: "active" | "errored" | "ended" = "active";

  let drag: { pointer: number; x: number; scroll: number; moved: boolean } | null = null;
  let suppressClick = false;

  row.addEventListener("pointerdown", (event) => {
    suppressClick = false;
    if (event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary) return;
    if (row.scrollWidth <= row.clientWidth) return;
    drag = { pointer: event.pointerId, x: event.clientX, scroll: row.scrollLeft, moved: false };
  });
  row.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!(event.buttons & 1)) { endDrag(); return; }
    const delta = event.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 8) return;
    if (!drag.moved) {
      drag.moved = true;
      suppressClick = true;
      row.setPointerCapture(event.pointerId);
      row.classList.add("dragging");
    }
    event.preventDefault();
    row.scrollLeft = drag.scroll - delta;
  });
  function endDrag() {
    const pointer = drag?.pointer;
    drag = null;
    row.classList.remove("dragging");
    if (pointer !== undefined && row.hasPointerCapture(pointer)) row.releasePointerCapture(pointer);
  }
  row.addEventListener("pointerup", endDrag);
  row.addEventListener("pointercancel", endDrag);
  row.addEventListener("lostpointercapture", endDrag);
  row.addEventListener("pointerleave", () => { if (!drag?.moved) endDrag(); });
  row.addEventListener("click", (event) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  const syncFade = () => {
    const max = row.scrollWidth - row.clientWidth;
    row.dataset.overflow = String(max > 1);
    row.dataset.fadeStart = String(row.scrollLeft > 1);
    row.dataset.fadeEnd = String(max - row.scrollLeft > 1);
  };

  row.addEventListener("scroll", syncFade, { passive: true });
  new ResizeObserver(syncFade).observe(row);

  const entries: Array<{ bubble: HTMLElement; name: string }> = [];

  const missing = (bubble: HTMLElement) => !bubble.isConnected || bubble.classList.contains("undelivered");
  const pruneDisconnected = () => {
    if (pending && missing(pending.bubble)) pending = null;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (missing(entries[i]!.bubble)) entries.splice(i, 1);
    }
  };

  let syncQueued = false;

  const sync = () => {
    syncQueued = false;
    pruneDisconnected();
    const key = entries.map((d, idx) => `${idx + 1}\u0000${d.name}`).join("\u0001");

    if (key === shown) return;
    shown = key;
    row.hidden = entries.length < 3;
    row.replaceChildren(...(row.hidden ? [] : entries.map((entry, idx) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chapter-jump";
      button.textContent = `${idx + 1} ${entry.name}`;
      button.title = entry.name;
      button.onclick = () => {
        onJump();
        const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
        entry.bubble.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      };

      return button;
    })));
    syncFade();
  };

  new MutationObserver(sync).observe(messages, { childList: true });

  const open = (bubble: HTMLElement, text: string) => {
    pruneDisconnected();
    if (entries.some((entry) => entry.bubble === bubble)) return;
    const name = chapterName(text);
    entries.push({ bubble, name });
    if (syncQueued) return;
    syncQueued = true;
    queueMicrotask(sync);
  };

  return {
    flush: (): void => { if (syncQueued) sync(); },
    deliveryFailed: (): void => sync(),

    noteUserTurn(bubble: HTMLElement, item: Extract<PanelHistoryItem, { kind: "user" }>, idle: boolean): void {
      pruneDisconnected();
      if (!idle || item.undelivered || item.text.trim() === RESUME_TEXT) return;

      if (phase === "ended") phase = "active";

      if (entries.length === 0) { pending = null; open(bubble, item.text); return; }
      pending = { bubble, text: item.text };
    },

    noteServer(msg: PanelHistoryServerMessage): void {
      if (msg.type !== "agent_event" || !isLeadSession(msg.sessionId)) return;
      const event = msg.event;

      if (event.kind === "agent_start" && phase === "errored") phase = "active";
      else if (event.kind === "error") phase = "errored";
      else if (event.kind === "agent_end" && phase !== "errored") phase = "ended";
      else if (event.kind === "tool_start" && startsChapter(event.name, event.params) && pending && phase !== "ended") {
        const { bubble, text } = pending;
        pending = null;

        if (bubble.isConnected) open(bubble, text);
      }
    },
  };
}
