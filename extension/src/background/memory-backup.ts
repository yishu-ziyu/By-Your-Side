import { BACKUP_DOWNLOAD_KEY, BACKUP_ERROR_KEY, BACKUP_INSTALL_KEY, BACKUP_LAST_KEY, MEMORY_CHANGED, backupDownloadText, backupFileName, clearMemoryBackupDirty, collectBackup, isBackupBlobUrl, isOwnBackupDownload, markMemoryBackupDirty, memoryBackupDirty, recoverPendingMemoryRestore } from "../shared/memory-backup.js";
import { textSha256 } from "../../../shared/copied-field.js";
import { memoryBackupTiming } from "../../../shared/memory-backup-timing.js";
import { INPROC_DOCUMENT, MEMORY_BACKUP_DOWNLOAD_TARGET } from "../inproc/shared.js";

import { BROWSE_ON_KEY } from "../shared/browse-habits.js";
import { withTimeout } from "./timeout.js";

const TRIGGER_KEYS = [BROWSE_ON_KEY];

const CHECK_ALARM = "memory-backup-check";
const RETRY_KEY = "memory_backup_retry";
const UI_DISABLED_KEY = "memory_backup_ui_disabled";

let prepareDocument: () => Promise<boolean>;
let onBackupIdle: (() => void) | undefined;
let activeBackups = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> = Promise.resolve();

function arm(at: number): void {
  if (timer) clearTimeout(timer);
  // WHY: the service worker can stop before a retry timer fires. Only dirty backups need a wakeup.
  if (chrome.alarms) void chrome.alarms.create(CHECK_ALARM, { when: Math.max(at, Date.now() + 30_000) });
  timer = setTimeout(() => { timer = null; if (memoryBackupTiming(Date.now(), { kind: "timer" }).kind === "run") enqueue(); }, Math.max(0, at - Date.now()));
}

function enqueue(): void { running = running.then(attemptBackup, attemptBackup); }

function schedule(): void {
  void markMemoryBackupDirty().then(async () => {
    const retry: unknown = (await chrome.storage.local.get(RETRY_KEY))[RETRY_KEY];
    const action = memoryBackupTiming(Date.now(), { kind: "changed" });
    const retryAt = retry && typeof retry === "object" && "at" in retry && typeof retry.at === "number" ? retry.at : 0;
    if (action.kind === "schedule") arm(Math.max(action.at, retryAt));
  }).catch(() => console.error("待备份状态未能保存。"));
}

async function installAt(): Promise<number> {
  const stored = (await chrome.storage.local.get(BACKUP_INSTALL_KEY))[BACKUP_INSTALL_KEY];

  if (typeof stored === "number" && Number.isFinite(stored)) return stored;
  const now = Date.now();
  await chrome.storage.local.set({ [BACKUP_INSTALL_KEY]: now });

  return now;
}

function settled(id: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { chrome.downloads.onChanged.removeListener(onChanged); clearTimeout(limit); resolve(); };
    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id === id && (delta.state?.current === "complete" || delta.state?.current === "interrupted")) done();
    };
    const limit = setTimeout(done, 15_000);
    chrome.downloads.onChanged.addListener(onChanged);
    void chrome.downloads.search({ id }).then(([item]) => { if (item && item.state !== "in_progress") done(); }, () => {});
  });
}

async function restoreDownloadUi(): Promise<void> {
  if (!(await chrome.storage.local.get(UI_DISABLED_KEY))[UI_DISABLED_KEY]) return;
  await chrome.downloads.setUiOptions({ enabled: true });
  await chrome.storage.local.remove(UI_DISABLED_KEY);
}

type DocumentClient = { url: string; postMessage(message: unknown, transfer: Transferable[]): void };
type WorkerClients = { matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<DocumentClient[]> };

async function openBackupBlob(text: string) {
  if (!await prepareDocument()) throw new Error("备份页面尚未就绪。");
  // SAFETY: send the snapshot only to the offscreen document, never to every extension page.
  const { clients } = globalThis as typeof globalThis & { clients: WorkerClients };
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const documents = windows.filter(client => client.url === chrome.runtime.getURL(INPROC_DOCUMENT));
  const doc = documents[0];
  if (!doc || documents.length !== 1) throw new Error("无法确定备份文档。");
  const { port1, port2 } = new MessageChannel();
  const release = () => {
    try { port1.postMessage("revoke"); } finally { port1.close(); }
  };
  try {
    const response = new Promise<unknown>(resolve => { port1.onmessage = event => resolve(event.data); });
    doc.postMessage({ target: MEMORY_BACKUP_DOWNLOAD_TARGET, text }, [port2]);
    const url = await withTimeout(response, 10_000, "临时备份创建超时。");
    if (!isBackupBlobUrl(url)) throw new Error("临时备份地址无效。");
    return { url, release };
  } catch (error) {
    release();
    throw error;
  }
}

export async function startBackupDownload(options: chrome.downloads.DownloadOptions): Promise<number> {
  if (!isBackupBlobUrl(options.url)) throw new Error("临时备份地址无效。");
  const urlHash = await textSha256(options.url);
  // WHY: a worker restart can occur before Chrome returns the download ID.
  await chrome.storage.local.set({ [BACKUP_DOWNLOAD_KEY]: { starting: true, urlHash } });
  const started = chrome.downloads.download(options);
  try {
    const id = await withTimeout(started, 15_000, "下载启动超时。");
    await chrome.storage.local.set({ [BACKUP_DOWNLOAD_KEY]: { id, urlHash } });
    return id;
  } catch (error) {
    void started.then(id => chrome.downloads.cancel(id)).catch(() => {});
    throw error;
  }
}

const BACKUP_FILE = /[\\/]记忆备份-[\d-]+(?: \(\d+\))?\.json$/; // WHY: hardcode-ok 这是扩展自己给备份起的文件名，不是用户说的话。
const OLD_BACKUP_URL = "^data:application/x-by-your-side-memory-backup\\+json;";

// WHY: Chrome can write back a record left by an earlier version after a quick restart, so this runs on every start, not once.
export async function clearOldBackupRecords(): Promise<void> {
  for (const item of await chrome.downloads.search({ urlRegex: OLD_BACKUP_URL })) {
    // WHY: without the extension's mark a download may come from any page; only the name this extension gives its backups tells.
    if (item.byExtensionId === undefined ? !BACKUP_FILE.test(item.filename ?? "") : item.byExtensionId !== chrome.runtime.id) continue;
    if (item.state === "in_progress") await chrome.downloads.cancel(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id });
  }
}

async function cancelPreviousBackup(): Promise<void> {
  const items = await chrome.downloads.search({ state: "in_progress" });
  const owned = await Promise.all(items.map(isOwnBackupDownload));
  const active = items.filter((_, index) => owned[index]);
  for (const item of active) {
    await chrome.downloads.cancel(item.id).catch(() => {});
    await settled(item.id);
    const [current] = await chrome.downloads.search({ id: item.id });
    if (current?.state === "in_progress") throw new Error("上一份备份仍在下载");
    if (current) await chrome.downloads.erase({ id: item.id }).catch(() => {});
  }
}

async function writeBackup(): Promise<void> {
  activeBackups += 1;
  try {
    await cancelPreviousBackup();
    const backup = await collectBackup();
    if (!Object.keys(backup.documents).length && !(await chrome.storage.local.get(BACKUP_LAST_KEY))[BACKUP_LAST_KEY]) return;
    const filename = backupFileName(await installAt());
    const hideUi = typeof chrome.downloads.setUiOptions === "function";

    const text = backupDownloadText(JSON.stringify(backup));
    const bytes = new TextEncoder().encode(text).byteLength;
    const { url, release } = await openBackupBlob(text);
    try {
      if (hideUi) {
        await chrome.storage.local.set({ [UI_DISABLED_KEY]: true });
        await chrome.downloads.setUiOptions({ enabled: false }).catch(() => {});
      }
      const id = await startBackupDownload({ url, filename, conflictAction: "overwrite", saveAs: false });
      await settled(id);
      let [item] = await chrome.downloads.search({ id }).catch(() => []);
      if (item?.state === "in_progress") {
        await chrome.downloads.cancel(id).catch(() => {});
        await settled(id);
        [item] = await chrome.downloads.search({ id }).catch(() => []);
      }
      if (!item || item.id !== id || ![item.url, item.finalUrl].includes(url)) throw new Error("无法核实备份下载。");
      if (item.state === "interrupted" || item.state === "complete") await chrome.downloads.erase({ id }).catch(() => {});
      if (item.state !== "complete" || !item.filename || item.exists === false || item.bytesReceived !== bytes) throw new Error("下载未完成");
      const path = item.filename.replaceAll("\\", "/");
      const file = path.endsWith("/" + filename) ? filename : path.slice(path.lastIndexOf("/") + 1);
      await chrome.storage.local.set({ [BACKUP_LAST_KEY]: { at: backup.savedAt, file } });
    } finally {
      try { release(); } finally { if (hideUi) await restoreDownloadUi(); }
    }
  } finally {
    activeBackups = Math.max(0, activeBackups - 1);
    if (activeBackups === 0) onBackupIdle?.();
  }
}

async function attemptBackup(): Promise<void> {
  try {
    await restoreDownloadUi();
    await recoverPendingMemoryRestore();
    const token = await memoryBackupDirty();
    if (!token) return;
    const retry: unknown = (await chrome.storage.local.get(RETRY_KEY))[RETRY_KEY];
    if (retry && typeof retry === "object" && "at" in retry && typeof retry.at === "number" && retry.at > Date.now()) { arm(retry.at); return; }
    await writeBackup();
    await chrome.storage.local.remove([RETRY_KEY, BACKUP_ERROR_KEY]);
    const cleared = await clearMemoryBackupDirty(token);
    if (!cleared) { const action = memoryBackupTiming(Date.now(), { kind: "changed" }); if (action.kind === "schedule") arm(action.at); }
  } catch (error) {
    const failure = error instanceof Error && error.message === "记忆备份超过 8 MB，无法保存。"
      ? "记忆备份超过 8 MB，无法保存；现有备份仍保留。"
      : "记忆备份未完成，稍后会重试。";
    const retry: unknown = (await chrome.storage.local.get(RETRY_KEY))[RETRY_KEY];
    const failures = retry && typeof retry === "object" && "failures" in retry && typeof retry.failures === "number" ? retry.failures + 1 : 1;
    const action = memoryBackupTiming(Date.now(), { kind: "failed", failures });
    if (action.kind === "schedule") {
      await chrome.storage.local.set({ [RETRY_KEY]: { at: action.at, failures }, [BACKUP_ERROR_KEY]: failure });
      arm(action.at);
    }
  }
}

export function installMemoryBackup(prepare: () => Promise<boolean>, onIdle?: () => void): { busy: () => boolean } {
  prepareDocument = prepare;
  onBackupIdle = onIdle;
  const handle = { busy: () => activeBackups > 0 };
  if (!chrome.downloads?.download) return handle;
  running = running.then(async () => {
    await clearOldBackupRecords().catch(() => console.error("旧版备份的下载记录没能清掉，下次启动再试。"));
    await restoreDownloadUi();
    await recoverPendingMemoryRestore();
    if (await memoryBackupDirty()) { const action = memoryBackupTiming(Date.now(), { kind: "changed" }); if (action.kind === "schedule") arm(action.at); }
  }).catch(() => console.error("记忆恢复或备份状态未能检查，稍后重试。"));
  if (chrome.alarms) {
    void chrome.alarms.get?.(CHECK_ALARM).then(old => { if (!timer && old?.periodInMinutes) return chrome.alarms.clear(CHECK_ALARM); });
    chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === CHECK_ALARM) enqueue(); });
  }
  chrome.runtime.onStartup.addListener(() => enqueue());

  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== chrome.runtime.id || typeof message !== "object" || message === null || (message as { type?: unknown }).type !== MEMORY_CHANGED) return;
    schedule();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && TRIGGER_KEYS.some(key => key in changes)) schedule();
  });
  return handle;
}
