import { D_MICRO } from "../shared/motion-tokens.js";

export type SettingsNoticeTone = "ok" | "err";

export interface SettingsNoticeClock {
  setTimeout: (callback: () => void, ms?: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout> | undefined) => void;
}

export interface SettingsNoticeAction {
  label: string;
  onAction: () => void;
}

export interface SettingsNoticeOptions {
  action?: SettingsNoticeAction;
  dismissLabel?: string;
  durationMs?: number;
  clock?: SettingsNoticeClock;
  reducedMotion?: () => boolean;
}

interface ActiveNoticeHandle {
  el: HTMLElement;
  cancelTimers: () => void;
}

const DEFAULT_CLOCK: SettingsNoticeClock = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

let activeNotice: ActiveNoticeHandle | null = null;

function prefersReducedMotion(override?: () => boolean): boolean {
  if (override) return override();
  return typeof globalThis.matchMedia === "function"
    && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function clearSettingsNotice(): void {
  if (!activeNotice) return;
  const current = activeNotice;
  activeNotice = null;
  current.cancelTimers();
  current.el.remove();
}

export function notifySettings(
  text: string,
  tone: SettingsNoticeTone = "ok",
  liveRegion?: HTMLElement,
  options?: SettingsNoticeOptions,
): void {
  clearSettingsNotice();

  if (liveRegion) {
    liveRegion.textContent = text;
    liveRegion.dataset.tone = tone;
  }

  const clock = options?.clock ?? DEFAULT_CLOCK;
  const durationMs = options?.durationMs ?? (tone === "err" ? 5200 : 2400);
  const hasControls = Boolean(options?.action || options?.dismissLabel);

  const note = document.createElement("div");
  note.className = "settings-toast";
  note.dataset.tone = tone;
  if (liveRegion && !hasControls) {
    note.setAttribute("aria-hidden", "true");
  } else if (!liveRegion) {
    note.setAttribute("role", tone === "err" ? "alert" : "status");
  }

  const textEl = document.createElement("span");
  textEl.className = "settings-toast-text";
  textEl.textContent = text;
  if (liveRegion && hasControls) {
    textEl.setAttribute("aria-hidden", "true");
  }
  note.append(textEl);

  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let removeTimer: ReturnType<typeof setTimeout> | undefined;
  let hovered = false;
  let focused = false;
  let dismissing = false;
  let actionFired = false;

  const cancelTimers = () => {
    if (leaveTimer !== undefined) {
      clock.clearTimeout(leaveTimer);
      leaveTimer = undefined;
    }
    if (removeTimer !== undefined) {
      clock.clearTimeout(removeTimer);
      removeTimer = undefined;
    }
  };

  const finalizeRemove = () => {
    cancelTimers();
    note.remove();
    if (activeNotice?.el === note) activeNotice = null;
  };

  const beginDismiss = () => {
    if (dismissing || activeNotice?.el !== note) return;
    dismissing = true;
    cancelTimers();
    if (prefersReducedMotion(options?.reducedMotion)) {
      finalizeRemove();
      return;
    }
    note.classList.add("is-leaving");
    removeTimer = clock.setTimeout(finalizeRemove, D_MICRO);
  };

  const armAutoDismiss = () => {
    if (dismissing || hovered || focused || activeNotice?.el !== note) return;
    if (leaveTimer !== undefined) clock.clearTimeout(leaveTimer);
    leaveTimer = clock.setTimeout(beginDismiss, durationMs);
  };

  const pauseAutoDismiss = () => {
    if (leaveTimer !== undefined) {
      clock.clearTimeout(leaveTimer);
      leaveTimer = undefined;
    }
  };

  if (options?.action) {
    const { label, onAction } = options.action;
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "settings-toast-action";
    actionBtn.textContent = label;
    actionBtn.addEventListener("click", () => {
      if (actionFired) return;
      actionFired = true;
      actionBtn.disabled = true;
      onAction();
      beginDismiss();
    });
    note.append(actionBtn);
  }

  if (options?.dismissLabel) {
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "settings-toast-dismiss";
    dismissBtn.setAttribute("aria-label", options.dismissLabel);
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener("click", () => {
      beginDismiss();
    });
    note.append(dismissBtn);
  }

  const onHoverEnter = () => {
    hovered = true;
    pauseAutoDismiss();
  };
  const onHoverLeave = () => {
    hovered = false;
    focused = Boolean(document.activeElement && note.contains(document.activeElement as HTMLElement));
    armAutoDismiss();
  };

  note.addEventListener("pointerenter", onHoverEnter);
  note.addEventListener("mouseenter", onHoverEnter);
  note.addEventListener("pointerleave", onHoverLeave);
  note.addEventListener("mouseleave", onHoverLeave);

  note.addEventListener("focusin", () => {
    focused = true;
    pauseAutoDismiss();
  });
  note.addEventListener("focusout", (ev) => {
    const next = (ev as FocusEvent).relatedTarget as HTMLElement | null;
    const active = document.activeElement as HTMLElement | null;
    focused = Boolean((next && note.contains(next)) || (active && active !== document.body && note.contains(active)));
    armAutoDismiss();
  });

  note.addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).key === "Escape") {
      ev.stopPropagation();
      beginDismiss();
    }
  });

  document.body.append(note);
  activeNotice = { el: note, cancelTimers };
  armAutoDismiss();
}
