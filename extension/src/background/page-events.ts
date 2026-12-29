/**
 * CAP-02A：Page / Target 事件订阅与 arm 账本。
 * 独立于 network-log 的 Network.* listener（不建第二套网络监听）。
 *
 * Download arming ties Page.downloadWillBegin to the armed tab, adapted from
 * citrolabs/ego-lite@dca7003349c5f7132189ba00547cbbd7ff8e597e (MIT). The file is
 * written by Chrome into the user's download folder; whether it finished is read
 * only from chrome.downloads (Page.setDownloadBehavior is browser-level and the
 * extension debugger channel rejects it).
 *
 * Copyright (c) 2026 CitroLabs
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { isOwnBackupDownload } from "../shared/memory-backup.js";
import {
  abandonDownloadBodyCapture,
  enableDownloadBodyCapture,
  handleDownloadBodyCapture,
  noteDownloadBodyCaptureDetached,
  releaseDownloadBodyCapture,
  takeDownloadBodyCapture,
} from "./download-capture.js";
import {
  applyChromeDownload,
  armPageEvent,
  armPayload,
  bindChromeDownload, chromeDownloadSource, type ChromeDownloadIdentity,
  cancelArm,
  clearPendingDialog,
  consumeArm,
  consumeBufferedEvents,
  createPageEventLedger,
  disposeTabArms,
  downloadSettled,
  getArm,
  markArmTimedOut,
  matchDownloadBegin,
  matchFileChooser,
  matchPopup,
  pendingDialog,
  requireArm,
  setPendingDialog,
  type ArmedPageEvent,
  type ChromeDownloadState,
  type JsDialogType,
  type PageEventKind,
} from "../../../shared/page-event-ledger.js";

const ledger = createPageEventLedger();

const enabled = new Set<number>();

const armTimers = new Map<string, ReturnType<typeof setTimeout>>();

const waiters = new Map<string, Array<{ resolve: (arm: ArmedPageEvent) => void; reject: (err: Error) => void }>>();

const heldArmTokens = new Set<string>();

const dialogWatchers = new Map<number, Set<(dialog: OpenedDialog) => void>>();

export interface OpenedDialog { type: JsDialogType; message: string; defaultPrompt?: string }

let listening = false;

let tabsListening = false;

let downloadsListening = false;

const DOWNLOAD_SETTLE_MS = 60_000;

const unboundChromeDownloads = new Map<number, ChromeDownloadIdentity & { at: number }>();

const UNBOUND_TTL_MS = 30_000;

const downloadWaiters = new Map<string, Array<() => void>>();

type AttachHoldFn = (tabId: number) => void;

let holdAttachFn: AttachHoldFn | null = null;

let releaseAttachHoldFn: AttachHoldFn | null = null;

export function bindAttachHolds(hold: AttachHoldFn, release: AttachHoldFn): void {
  holdAttachFn = hold;
  releaseAttachHoldFn = release;
}

function hold(arm: ArmedPageEvent): void {
  if (heldArmTokens.has(arm.token)) return;
  heldArmTokens.add(arm.token);
  holdAttachFn?.(arm.tabId);
}

function release(arm: ArmedPageEvent): void {
  if (heldArmTokens.delete(arm.token)) releaseAttachHoldFn?.(arm.tabId);
}

function listenPageEvents(): void {
  if (listening) return;
  const events = chrome.debugger?.onEvent;

  if (!events?.addListener) return;
  listening = true;
  events.addListener((source, method, params) => {
    if (source.tabId == null) return;

    if (method.startsWith("Network.")) return;
    void onDebuggerEvent(source.tabId, method, (params ?? {}) as Record<string, unknown>);
  });
}

function listenTabPopups(): void {
  if (tabsListening) return;

  if (!chrome.tabs?.onCreated?.addListener) return;
  tabsListening = true;
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id == null || tab.openerTabId == null) return;

    const matched = matchPopup(ledger, {
      openerTabId: tab.openerTabId,
      popupTabId: tab.id,
      url: tab.url || tab.pendingUrl,
    });

    if (matched) notifyWaiters(matched);
  });
  chrome.tabs.onRemoved?.addListener((tabId) => {
    noteDownloadBodyCaptureDetached(tabId);
    disposeTabArms(ledger, tabId, "page destroyed");

    for (const [token, timer] of armTimers) {
      const arm = getArm(ledger, token);

      if (arm?.tabId === tabId) {
        clearTimeout(timer);
        armTimers.delete(token);
        release(arm);
        rejectWaiters(token, new Error("page destroyed"));
      }
    }
  });
}

async function onDebuggerEvent(tabId: number, method: string, params: Record<string, unknown>): Promise<void> {
  if (method === "Fetch.requestPaused") {
    await handleDownloadBodyCapture(tabId, params, () => {
      for (const arm of ledger.arms.values()) {
        if (arm.tabId === tabId && arm.kind === "download" && (arm.status === "armed" || arm.status === "matched")) return arm.token;
      }

      return undefined;
    });

    return;
  }

  if (method === "Page.javascriptDialogOpening") {
    const type = String(params.type ?? "alert") as JsDialogType;

    if (type !== "alert" && type !== "confirm" && type !== "prompt" && type !== "beforeunload") return;
    const message = String(params.message ?? "");
    const defaultPrompt = typeof params.defaultPrompt === "string" ? params.defaultPrompt : undefined;

    setPendingDialog(ledger, { type, message, tabId, defaultPrompt, openedAt: Date.now() });

    for (const notify of [...(dialogWatchers.get(tabId) ?? [])]) notify({ type, message, ...(defaultPrompt === undefined ? {} : { defaultPrompt }) });

    return;
  }

  if (method === "Page.javascriptDialogClosed") {
    clearPendingDialog(ledger, tabId);

    return;
  }

  if (method === "Page.fileChooserOpened") {
    const backendNodeId = Number(params.backendNodeId);

    if (!Number.isFinite(backendNodeId)) return;

    const matched = matchFileChooser(ledger, {
      tabId,
      backendNodeId,
      mode: typeof params.mode === "string" ? params.mode : undefined,
    });

    if (matched) notifyWaiters(matched);

    return;
  }

  if (method === "Page.downloadWillBegin") {
    const guid = params.guid;
    const url = params.url;
    const suggestedFilename = params.suggestedFilename;

    if (typeof guid !== "string" || typeof url !== "string" || typeof suggestedFilename !== "string") return;
    const matched = matchDownloadBegin(ledger, { tabId, guid, url, suggestedFilename });

    for (const [chromeId, item] of unboundChromeDownloads) {
      if (Date.now() - item.at > UNBOUND_TTL_MS) { unboundChromeDownloads.delete(chromeId); continue; }
      if (chromeDownloadSource(ledger, item)?.guid !== guid) continue;
      if (bindChromeDownload(ledger, item)) void refreshChromeDownload(chromeId);
      unboundChromeDownloads.delete(chromeId);
      break;
    }
    if (matched) notifyWaiters(matched.arm);
  }
}

function identity(item: chrome.downloads.DownloadItem): ChromeDownloadIdentity {
  return { chromeId: item.id, url: item.url, finalUrl: item.finalUrl, filename: item.filename.split(/[\\/]/).pop() ?? "", startedAt: Date.parse(item.startTime) };
}

export function belongsToClick(item: chrome.downloads.DownloadItem, tabId: number, since: number): boolean {
  const source = chromeDownloadSource(ledger, identity(item));
  return source?.tabId === tabId && source.at >= since;
}

function listenDownloads(): void {
  if (downloadsListening) return;

  if (!chrome.downloads?.onCreated?.addListener) return;
  downloadsListening = true;
  chrome.downloads.onCreated.addListener((item) => {
    void onCreated(item).catch(() => {});
  });
  async function onCreated(item: chrome.downloads.DownloadItem): Promise<void> {
    if (await isOwnBackupDownload(item)) return;
    const now = Date.now();

    for (const [id, pending] of unboundChromeDownloads) if (now - pending.at > UNBOUND_TTL_MS) unboundChromeDownloads.delete(id);

    const incoming = identity(item);
    if (chromeDownloadSource(ledger, incoming)) {
      if (bindChromeDownload(ledger, incoming)) void refreshChromeDownload(item.id);
    } else if (ledger.arms.size) unboundChromeDownloads.set(item.id, { ...incoming, at: now });
  }
  chrome.downloads.onChanged.addListener((delta) => {
    if (delta.state || delta.error || delta.filename || delta.danger) void refreshChromeDownload(delta.id);
  });
}

async function refreshChromeDownload(chromeId: number): Promise<void> {
  const [item] = await chrome.downloads.search({ id: chromeId }).catch(() => []);

  if (!item) return;

  const pending = unboundChromeDownloads.get(chromeId);
  if (pending) {
    const updated = identity(item);
    if (chromeDownloadSource(ledger, updated)) {
      bindChromeDownload(ledger, updated);
      unboundChromeDownloads.delete(chromeId);
    } else if (Date.now() - pending.at > UNBOUND_TTL_MS) unboundChromeDownloads.delete(chromeId);
    else Object.assign(pending, updated);
  }
  const download = applyChromeDownload(ledger, {
    chromeId,
    state: item.state as ChromeDownloadState,
    error: item.error,
    filename: item.filename || undefined,
    bytes: item.fileSize >= 0 ? item.fileSize : item.bytesReceived,
    danger: item.danger,
  });

  if (download && downloadSettled(download)) notifyDownloadWaiters(download.downloadId);
}

function notifyDownloadWaiters(downloadId: string): void {
  const list = downloadWaiters.get(downloadId);

  if (!list?.length) return;
  downloadWaiters.delete(downloadId);

  for (const done of list) done();
}

async function waitDownloadSettled(downloadId: string, timeoutMs: number): Promise<void> {
  const download = ledger.downloads.get(downloadId);

  if (!download || downloadSettled(download)) return;

  if (download.chromeId !== undefined) await refreshChromeDownload(download.chromeId);

  if (downloadSettled(download)) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, timeoutMs);

    function finish(): void {
      clearTimeout(timer);
      const list = downloadWaiters.get(downloadId);
      const index = list?.indexOf(finish) ?? -1;

      if (list && index >= 0) list.splice(index, 1);
      resolve();
    }

    const list = downloadWaiters.get(downloadId) ?? [];
    list.push(finish);
    downloadWaiters.set(downloadId, list);
  });
}

function notifyWaiters(arm: ArmedPageEvent): void {
  const list = waiters.get(arm.token);

  if (!list?.length) return;
  waiters.delete(arm.token);

  for (const w of list) w.resolve(arm);
}

function rejectWaiters(token: string, error: Error): void {
  const list = waiters.get(token);

  if (!list?.length) return;
  waiters.delete(token);

  for (const w of list) w.reject(error);
}

function clearArmTimer(token: string): void {
  const timer = armTimers.get(token);

  if (timer) clearTimeout(timer);
  armTimers.delete(token);
}

export async function enablePageEventCapture(tabId: number): Promise<void> {
  listenPageEvents();
  listenTabPopups();
  listenDownloads();

  if (enabled.has(tabId)) return;
  enabled.add(tabId);

  try {
    await chrome.debugger.sendCommand({ tabId }, "Page.enable");
  } catch {
    enabled.delete(tabId);
  }
}

export function notePageEventsDetached(tabId: number): void {
  enabled.delete(tabId);
  noteDownloadBodyCaptureDetached(tabId);
  disposeTabArms(ledger, tabId, "CAPTURE_INCOMPLETE: debugger detached; arm a new event after observing again");

  for (const arm of ledger.arms.values()) {
    if (arm.tabId !== tabId) continue;
    clearArmTimer(arm.token);
    release(arm);
    rejectWaiters(arm.token, new Error("CAPTURE_INCOMPLETE: debugger detached"));
  }
}

export async function armEventForTab(input: {
  tabId: number;
  type: PageEventKind;
  timeoutMs?: number;
}, beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void;noteEffect?: () => void}): Promise<ArmedPageEvent> {
  if (input.type === "download" && !chrome.downloads?.onCreated) {
    throw new Error("DOWNLOAD_API_UNAVAILABLE: chrome.downloads is not available; page downloads cannot be confirmed.");
  }

  await enablePageEventCapture(input.tabId);

  const arm = armPageEvent(ledger, {
    kind: input.type,
    tabId: input.tabId,
    timeoutMs: input.timeoutMs,
  });

  hold(arm);
  let interceptStarted = false;

  try {
    if (input.type === "download") await enableDownloadBodyCapture(input.tabId, arm.token);

    if (input.type === "filechooser") {
      await beforeDispatch?.();
      beforeDispatch?.checkNow?.();
      interceptStarted = true;
      const pending = chrome.debugger.sendCommand({ tabId: input.tabId }, "Page.setInterceptFileChooserDialog", {
        enabled: true,
      });
      beforeDispatch?.noteEffect?.();
      await pending;
    }

    armTimers.set(
      arm.token,
      setTimeout(() => {
        const current = getArm(ledger, arm.token);

        if (!current || (current.status !== "armed" && current.status !== "matched")) return;

        if (current.status === "matched") cancelArm(ledger, arm.token, "event token expired before consumption");
        else markArmTimedOut(ledger, arm.token);
        void resetArmSideEffects(current).finally(() => {
          release(current);
          rejectWaiters(arm.token, new Error(current.disposedReason ?? "event timed out"));
        });
      }, arm.timeoutMs),
    );

    return arm;
  } catch (error) {
    cancelArm(ledger, arm.token, "event setup failed");
    if (interceptStarted) await resetArmSideEffects(arm);
    clearArmTimer(arm.token);
    release(arm);
    throw error;
  }
}

async function resetArmSideEffects(arm: ArmedPageEvent): Promise<void> {
  clearArmTimer(arm.token);

  try {
    if (arm.kind === "download") {
      if (arm.status !== "consumed") abandonDownloadBodyCapture(arm.token);
      await releaseDownloadBodyCapture(arm.tabId, arm.token);
    }

    if (arm.kind === "filechooser") {
      await chrome.debugger.sendCommand({ tabId: arm.tabId }, "Page.setInterceptFileChooserDialog", {
        enabled: false,
      });
    }
  } catch {
  }
}

async function consumedPayload(consumed: ArmedPageEvent, timeoutMs?: number): Promise<ReturnType<typeof armPayload>> {
  try {
    await resetArmSideEffects(consumed);
    release(consumed);

    if (consumed.downloadId) await waitDownloadSettled(consumed.downloadId, downloadSettleMs(timeoutMs));
    const payload = armPayload(consumed, ledger.downloads);
    if (consumed.kind !== "download") return payload;
    const item = consumed.downloadId ? ledger.downloads.get(consumed.downloadId) : undefined;
    const start = item && ledger.starts.find(s => s.guid === item.guid && s.chromeId === item.chromeId);
    const unambiguous = item && start && !ledger.starts.some(s => s.guid !== item.guid && s.url === item.url && Math.abs(s.at-start.at) <= 3000);
    const source = item && start && unambiguous && item.chromeId !== undefined && item.path && item.bytes !== undefined && item.token === consumed.token && item.tabId === consumed.tabId
      ? { chromeId:item.chromeId, path:item.path, bytes:item.bytes, tabId:item.tabId, suggestedFilename:item.suggestedFilename, at:start.at } : undefined;
    const capture = await takeDownloadBodyCapture(
      consumed.token,
      String(payload.url ?? ""),
      payload.completed === true,
      typeof payload.danger === "string" ? payload.danger : undefined,
      source,
    );

    return { ...payload, ...capture };
  } finally {
    if (consumed.downloadId) ledger.downloads.delete(consumed.downloadId);
  }
}

export async function waitArmedEvent(token: string, timeoutMs?: number): Promise<ReturnType<typeof armPayload>> {
  const arm = requireArm(ledger, token);

  if (arm.status === "matched") return consumedPayload(consumeArm(ledger, token), timeoutMs);

  if (arm.status !== "armed") {
    throw new Error(`INVALID_ARGUMENT: event token is ${arm.status}`);
  }

  const waitMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs)
    ? Math.min(Math.max(Math.floor(timeoutMs), 1), arm.timeoutMs)
    : Math.max(1, arm.timeoutMs - (Date.now() - arm.createdAt));

  const matched = await new Promise<ArmedPageEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      const still = getArm(ledger, token);

      if (still?.status === "armed") {
        markArmTimedOut(ledger, token);
        void resetArmSideEffects(still).finally(() => {
          release(still);
          rejectWaiters(token, new Error(still.disposedReason ?? `wait_event timed out after ${waitMs}ms`));
        });
      }
    }, waitMs);

    const list = waiters.get(token) ?? [];
    list.push({
      resolve: (arm) => { clearTimeout(timer); resolve(arm); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
    waiters.set(token, list);
  });

  return consumedPayload(consumeArm(ledger, matched.token), timeoutMs);
}

function downloadSettleMs(timeoutMs?: number): number {
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? Math.min(Math.max(timeoutMs, DOWNLOAD_SETTLE_MS), 120_000) : DOWNLOAD_SETTLE_MS;
}

export async function disarmArmedEvent(token: string): Promise<ArmedPageEvent> {
  const arm = cancelArm(ledger, token, "disarmed");

  if (!heldArmTokens.has(arm.token)) return arm;
  await resetArmSideEffects(arm);
  release(arm);
  rejectWaiters(token, new Error("event disarmed"));

  return arm;
}

interface DialogWatch { opened: Promise<OpenedDialog>; stop: () => void }

export function watchDialog(tabId: number): DialogWatch {
  let notify: (dialog: OpenedDialog) => void = () => {};

  const opened = new Promise<OpenedDialog>(resolve => { notify = resolve; });
  const watchers = dialogWatchers.get(tabId) ?? new Set<(dialog: OpenedDialog) => void>();

  watchers.add(notify);
  dialogWatchers.set(tabId, watchers);

  return {
    opened,
    stop: () => {
      watchers.delete(notify);

      if (!watchers.size) dialogWatchers.delete(tabId);
    },
  };
}

export function readDialogInfo(tabId: number) {
  const dialog = pendingDialog(ledger, tabId);

  if (!dialog) return { dialog: null as null };

  return {
    dialog: {
      type: dialog.type,
      message: dialog.message,
      tabId: dialog.tabId,
      defaultPrompt: dialog.defaultPrompt,
    },
  };
}

export function assertNoPendingDialog(tabId: number): void {
  const { dialog } = readDialogInfo(tabId);

  if (!dialog) return;
  throw new Error(`DIALOG_OPEN: 页面有未处理的原生 ${dialog.type} 对话框（内容：${dialog.message}），读取已暂停。请先调用 accept_dialog 或 dismiss_dialog 处理后再读取。`);
}

export async function handleJsDialog(
  tabId: number,
  accept: boolean,
  promptText?: string,
  beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void},
): Promise<{ ok: boolean; dialog?: { type: string; message: string; tabId: number } }> {
  const dialog = pendingDialog(ledger, tabId);

  if (!dialog) return { ok: false };

  await beforeDispatch?.();
  beforeDispatch?.checkNow?.();
  await chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept, ...(accept && promptText !== undefined ? { promptText } : {}) });

  if (pendingDialog(ledger, tabId) === dialog) {
    clearPendingDialog(ledger, tabId);
  }

  return {
    ok: true,
    dialog: { type: dialog.type, message: dialog.message, tabId: dialog.tabId },
  };
}

export function consumeTabEvents(tabId: number, clear = true) {
  return {
    tabId,
    events: consumeBufferedEvents(ledger, tabId, clear).map((e) => ({
      kind: e.kind,
      at: e.at,
      payload: e.payload,
    })),
  };
}
