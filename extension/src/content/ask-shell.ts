import { isEditableTarget, isSelectionArrowOrShiftKey, isSelectionBarOff, SELECTION_BAR_KEY } from "../shared/ask-selection.js";
import { BROWSE_ON_KEY, isBrowseOn } from "../shared/browse-habits.js";
import { FLOAT_CARD_KEY, readFloatCard } from "../shared/float-card.js";
import { isHttpUrl, isNudgeOn, NUDGE_KEY, NUDGE_SHOW } from "../shared/nudge.js";
import { normalizePageNoteUrl, PAGE_NOTES_STORAGE_KEY } from "../shared/page-notes-store.js";
import { PTT_CAPSULE, PTT_LEVEL, READING_VOICE } from "../shared/ptt.js";
import { isLabOn, PTT_LAB_KEY } from "../shared/voice-labs.js";
import { PAGE_PICK_PORT } from "../../../shared/page-pick.js";
import { DEFAULT_POINT_SHORTCUT, matchesPointShortcut, parsePointShortcut, POINT_SHORTCUT_KEY, type PointShortcut } from "../../../shared/point-mode.js";
import { extensionAlive, tell } from "./alive.js";
import { onPageChange } from "./page-change.js";
import { readMainText } from "./read-main-text.js";
import type { AskFullHandle, AskShellBridge } from "./ask.js";

const HOST = "data-sideagent-ask";
const RETIRED = "data-sideagent-ask-retired";
const BOOTED = "__sideagentContentAlive";
const NOTE_ATTR = "data-sideagent-note";

const FULL_MESSAGE_TYPES = new Set([
  "reading_update",
  "ask-open",
  "ask-hotkey",
  "reading_voice_probe",
  "reading_voice_ask",
  PTT_LEVEL,
  PTT_CAPSULE,
  READING_VOICE,
  "PINPOINT_DOM_TARGET",
  "MEMORY_FIELD_MARK",
  "VIEWPORT_ACTIVE_SECTION",
  "GHOST_QUICK_ACTION",
  "bys_page_skim",
  "bys_page_skim_clear",
  "bys_page_transform_apply",
  "bys_page_transform_restore",
  "bys_selector_extract",
  "web-demonstration-page",
  NUDGE_SHOW,
]);

function installedAlready(): boolean {
  const slot = window as unknown as Record<string, (() => boolean) | undefined>;
  let alive = false;
  try { alive = !!slot[BOOTED]?.(); } catch { alive = false; }
  if (!alive) slot[BOOTED] = extensionAlive;
  return alive;
}

function insidePageNote(node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (current instanceof Element && current.hasAttribute(NOTE_ATTR)) return true;
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : current.parentNode;
  }
  return false;
}

function hasLiveSelection(): boolean {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
  if (isEditableTarget(selection.anchorNode?.parentElement ?? null) || isEditableTarget(selection.focusNode?.parentElement ?? null)) return false;
  if (insidePageNote(selection.anchorNode) || insidePageNote(selection.focusNode)) return false;
  if (!selection.toString().trim()) return false;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return Boolean(rect.width || rect.height);
}

function hasSavedNotesForPage(stored: unknown): boolean {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return false;
  const key = normalizePageNoteUrl(location.href);
  if (!key) return false;
  const entries = (stored as Record<string, unknown>)[key];
  return Array.isArray(entries) && entries.length > 0;
}

const WARM_KEYS = [SELECTION_BAR_KEY, POINT_SHORTCUT_KEY, PTT_LAB_KEY, NUDGE_KEY, FLOAT_CARD_KEY, PAGE_NOTES_STORAGE_KEY, BROWSE_ON_KEY] as const;
const GHOST_NEXT = [".ytp-next-button", ".bpx-player-ctrl-next", ".bilibili-player-video-btn-next"] as const;

function probeGhostQuickActions() {
  const media = Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))
    .filter((el) => el.currentSrc || el.src || el.querySelector("source"));
  const playing = media.some((el) => !el.paused && !el.ended);
  const codeFolded = Boolean(document.querySelector("pre[data-bys-code-folded]"));
  const available: string[] = [];
  if (media.length > 0) available.push("toggle_play");
  if (GHOST_NEXT.some((s) => {
    const el = document.querySelector<HTMLElement>(s);
    return Boolean(el && el.getAttribute("aria-disabled") !== "true" && el.getClientRects().length > 0);
  })) available.push("next");
  if (codeFolded || Array.from(document.querySelectorAll<HTMLElement>("pre")).some((el) => el.scrollHeight > 240)) {
    available.push("toggle_code");
  }
  return { ok: true, available, playing, codeFolded };
}

function tryHandleNoopMessage(
  raw: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
): boolean {
  const { type, action } = raw;
  if (type === "GHOST_QUICK_ACTION" && action === "probe") {
    if (sender.id === chrome.runtime.id && !sender.tab) sendResponse(probeGhostQuickActions());
    return true;
  }
  if (
    (type === "VIEWPORT_ACTIVE_SECTION" && action === "track" && raw.enabled !== true)
    || (type === "PINPOINT_DOM_TARGET" && (action === "revoke" || (action === "peek" && !raw.source)))
    || type === "bys_page_skim_clear"
  ) {
    sendResponse({ ok: true });
    return true;
  }
  if (type === "bys_page_transform_restore") { sendResponse({ ok: true, restored: 0 }); return true; }
  if (type === PTT_CAPSULE && !raw.capsule) return true;
  if (type === "web-demonstration-page" && !raw.id) { sendResponse(true); return true; }
  return false;
}

export interface AskShellOptions {
  loadModule?: () => Promise<{ mountAskFull(bridge: AskShellBridge): AskFullHandle }>;
  loadBrowseLog?: () => Promise<{ installBrowseLog(paused?: () => boolean, signal?: AbortSignal): void }>;
}

export function bootAskShell(options?: AskShellOptions): void {
  if (window !== window.top || document.contentType !== "text/html" || installedAlready()) return;

  (window.__sideagent ??= {}).readMainText = readMainText;

  const listening = new AbortController();
  const shellOnly = new AbortController();
  let demonstrationPaused: () => boolean = () => false;
  let browseLogLoaded = false;

  const loadBrowseLogModule = options?.loadBrowseLog
    ?? (() => import(chrome.runtime.getURL("content-browse-log.js")) as Promise<{ installBrowseLog(paused?: () => boolean, signal?: AbortSignal): void }>);

  const ensureBrowseLog = () => {
    if (browseLogLoaded || retired() || !isHttpUrl(location.href)) return;
    browseLogLoaded = true;
    void loadBrowseLogModule().then(
      (mod) => { if (!retired()) mod.installBrowseLog(() => demonstrationPaused(), listening.signal); },
      () => { browseLogLoaded = false; },
    );
  };

  const previous = document.querySelector(`[${HOST}]`);
  previous?.setAttribute(RETIRED, "1");
  previous?.remove();

  const host = document.createElement("div");
  host.setAttribute(HOST, "1");
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483645";
  const root = host.attachShadow({ mode: "closed" });
  document.documentElement.append(host);

  let barOff = false;
  let pttLabEnabled = false;
  let savedNotesStore: unknown = null;
  let lastCheckedUrl = location.href;
  let pointShortcut: PointShortcut = { ...DEFAULT_POINT_SHORTCUT };
  let fullHandle: AskFullHandle | null = null;
  let loading: Promise<AskFullHandle> | null = null;

  const retired = () => host.hasAttribute(RETIRED);

  const loadModule = options?.loadModule
    ?? (() => import(chrome.runtime.getURL("content-ask-full.js")) as Promise<{ mountAskFull(bridge: AskShellBridge): AskFullHandle }>);

  const loadFull = (): Promise<AskFullHandle> => {
    if (fullHandle) return Promise.resolve(fullHandle);
    if (!loading) {
      loading = loadModule().then((mod) => {
        shellOnly.abort();
        fullHandle = mod.mountAskFull({
          host,
          root,
          listening,
          setDemonstrationPaused: (fn) => { demonstrationPaused = fn; },
          initialSelectionBarOff: barOff,
          initialPttLabEnabled: pttLabEnabled,
        });
        return fullHandle;
      }).catch((error) => {
        loading = null;
        throw error;
      });
    }
    return loading;
  };

  const triggerSelection = (keyboard = false) => {
    if (retired() || fullHandle || !hasLiveSelection()) return;
    if (barOff && !pttLabEnabled) return;
    void loadFull().then((full) => full.onSelection(keyboard)).catch(() => {});
  };

  document.addEventListener("pointerup", (event) => {
    if (!event.isTrusted || retired() || fullHandle || event.composedPath().includes(host)) return;
    setTimeout(() => triggerSelection(false), 0);
  }, { signal: shellOnly.signal });

  document.addEventListener("keyup", (event) => {
    if (!event.isTrusted || retired() || fullHandle) return;
    if (isSelectionArrowOrShiftKey(event.key)) triggerSelection(true);
  }, { signal: shellOnly.signal });

  addEventListener("keydown", (event) => {
    if (!event.isTrusted || retired() || fullHandle || !extensionAlive()) return;
    if (!matchesPointShortcut(event, pointShortcut, navigator.platform)) return;
    if (isEditableTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    void loadFull().then((full) => full.onPointShortcut()).catch(() => {});
  }, { capture: true, signal: shellOnly.signal });

  chrome.runtime.onConnect.addListener((port) => {
    if (retired() || fullHandle || port.name !== PAGE_PICK_PORT || port.sender?.id !== chrome.runtime.id) return;
    const buffered: unknown[] = [];
    let closed = false;
    const collect = (msg: unknown) => { buffered.push(msg); };
    const markClosed = () => { closed = true; };
    port.onMessage.addListener(collect);
    port.onDisconnect.addListener(markClosed);
    void loadFull().then((full) => {
      port.onMessage.removeListener(collect);
      port.onDisconnect.removeListener(markClosed);
      if (!closed) full.dispatchConnect(port, buffered);
    }).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (retired() || fullHandle) return;
    if (!raw || typeof raw !== "object" || !("type" in raw)) return;
    const msg = raw as Record<string, unknown>;
    if (typeof msg.type !== "string" || !FULL_MESSAGE_TYPES.has(msg.type)) return;
    // WHY: sidepanel tab switches send probe/track(enabled:false)/cleanup messages to every page; answer them directly so 540 KB content-ask-full.js stays unloaded.
    if (tryHandleNoopMessage(msg, sender, sendResponse)) return;
    void loadFull().then(
      (full) => full.dispatchMessage(raw, sender, sendResponse),
      () => sendResponse(undefined),
    );
    return true;
  });

  // WHY: background demonstration sessions expect a ready signal on navigation/bfcache even while the full capture UI stays unloaded.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && !retired() && !fullHandle) void tell({ type: "web-demonstration-ready" });
  }, { signal: shellOnly.signal });
  void tell({ type: "web-demonstration-ready" });

  const checkWarmStorage = (stored: Record<string, unknown>) => {
    if (SELECTION_BAR_KEY in stored) barOff = isSelectionBarOff(stored[SELECTION_BAR_KEY]);
    if (POINT_SHORTCUT_KEY in stored) pointShortcut = parsePointShortcut(stored[POINT_SHORTCUT_KEY]);
    if (PTT_LAB_KEY in stored) pttLabEnabled = isLabOn(stored[PTT_LAB_KEY]);
    if (PAGE_NOTES_STORAGE_KEY in stored) savedNotesStore = stored[PAGE_NOTES_STORAGE_KEY];
    if (BROWSE_ON_KEY in stored && isBrowseOn(stored[BROWSE_ON_KEY])) {
      if (!document.hidden) ensureBrowseLog();
      else document.addEventListener("visibilitychange", () => { if (!document.hidden) ensureBrowseLog(); }, { once: true, signal: listening.signal });
    }
    if (fullHandle || retired()) return;
    if (
      pttLabEnabled
      || isNudgeOn(stored[NUDGE_KEY])
      || Boolean(readFloatCard(stored[FLOAT_CARD_KEY])?.open)
      || hasSavedNotesForPage(savedNotesStore)
    ) {
      void loadFull().catch(() => {});
    }
  };

  // WHY: SPA same-document navigations may land on a URL that already has saved page annotations; recheck before staying unloaded.
  onPageChange(() => {
    if (retired() || fullHandle || location.href === lastCheckedUrl) return;
    lastCheckedUrl = location.href;
    if (hasSavedNotesForPage(savedNotesStore)) void loadFull().catch(() => {});
  }, shellOnly.signal);

  void chrome.storage.local.get([...WARM_KEYS]).then((stored) => checkWarmStorage({ [BROWSE_ON_KEY]: stored[BROWSE_ON_KEY], ...stored }), () => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || retired()) return;
    const next: Record<string, unknown> = {};
    for (const key of WARM_KEYS) if (key in changes) next[key] = changes[key]!.newValue;
    if (Object.keys(next).length) checkWarmStorage(next);
  });

  // WHY: only hydrate the full reading UI on boot when this tab already owns an active reading thread that needs the restore pill.
  void tell({ type: "reading_get" }).then((reply: unknown) => {
    if (retired() || fullHandle || !reply || typeof reply !== "object") return;
    const rec = (reply as { record?: { turns?: unknown[] } }).record;
    if (Array.isArray(rec?.turns) && rec.turns.length > 0) void loadFull().catch(() => {});
  });
}

// WHY: sim tests import bootAskShell directly with an injected loader; only auto-boot in a real browser page with chrome.runtime.
if (typeof window !== "undefined" && typeof document !== "undefined" && typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
  bootAskShell();
}
