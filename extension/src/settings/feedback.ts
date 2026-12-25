import { D_MICRO } from "../shared/motion-tokens.js";

type SettingsNoticeTone = "ok" | "err";

let dropNotice: (() => void) | null = null;

export function clearSettingsNotice(): void {
  dropNotice?.();
}

export function notifySettings(text: string, tone: SettingsNoticeTone = "ok", liveRegion?: HTMLElement): void {
  clearSettingsNotice();
  const note = document.createElement("div");
  note.className = "settings-toast";
  note.dataset.tone = tone;

  if (liveRegion) {
    liveRegion.textContent = text;
    liveRegion.dataset.tone = tone;
    note.setAttribute("aria-hidden", "true");
  } else note.setAttribute("role", tone === "err" ? "alert" : "status");

  const textEl = document.createElement("span");
  textEl.className = "settings-toast-text";
  textEl.textContent = text;
  note.append(textEl);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = () => {
    clearTimeout(timer);
    note.remove();
    if (dropNotice === drop) dropNotice = null;
  };
  const leave = () => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return drop();
    note.classList.add("is-leaving");
    timer = setTimeout(drop, D_MICRO);
  };
  const wait = () => {
    if (note.classList.contains("is-leaving")) return;
    clearTimeout(timer);
    timer = setTimeout(leave, tone === "err" ? 5200 : 2400);
  };

  note.addEventListener("pointerenter", () => { if (!note.classList.contains("is-leaving")) clearTimeout(timer); });
  note.addEventListener("pointerleave", wait);
  document.body.append(note);
  dropNotice = drop;
  wait();
}
