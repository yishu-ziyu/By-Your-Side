import { isStoredMemoryEntry, isFormat2MemoryEntry, isMemoryEntry, memoryRelationsHold, repairMemoryRelations, MEMORY_FORMAT_VERSION, validMemoryId } from "../../../shared/memory.js";
import { isTaskHistoryEntry } from "../../../shared/task-history.js";
import { isLearnedOperationFile } from "../../../shared/learned-operations.js";
import { experiencesIn } from "../../../shared/site-experience.js";
import { textSha256 } from "../../../shared/copied-field.js";
import { isRecord } from "../../../shared/record.js";
import { BROWSE_ON_KEY } from "./browse-habits.js";
import { localStore, readRequest } from "./durable-store.js";

export const MEMORY_CHANGED = "memory_backup_changed";
export const MEMORY_RESTORED = "memory_backup_restored";

export const BACKUP_INSTALL_KEY = "memory_backup_install";

export const BACKUP_LAST_KEY = "memory_backup_last";
export const BACKUP_ERROR_KEY = "memory_backup_error";
export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;

export const BACKUP_FOLDER = "By-Your-Side";
export const BACKUP_MIME = "application/x-by-your-side-memory-backup+json";

export const BACKUP_STORAGE_KEYS = [BROWSE_ON_KEY] as const;

const BACKUP_DOCUMENTS = ["memories", "tasks", "site-notes", "learned-operations"] as const;
export function isBackupDocumentKey(key: unknown): key is (typeof BACKUP_DOCUMENTS)[number] { return BACKUP_DOCUMENTS.some(name => name === key); }

const FORMAT = "by-your-side-memory-backup";
const VERSION = 1;

export const MEMORY_DB_NAME = "sideagent-memory";
export const memoryDb = localStore(MEMORY_DB_NAME, "kv", "strict");
export const MEMORY_RESTORE_JOURNAL = "memory-restore-journal-v1";
export const MEMORY_BACKUP_DIRTY = "memory-backup-dirty-v1";

export interface MemoryBackup {
  format: typeof FORMAT;
  version: typeof VERSION;
  savedAt: number;
  extensionVersion: string;
  documents: Record<string, string>;
  storage: Partial<Record<(typeof BACKUP_STORAGE_KEYS)[number], unknown>>;
}

export const BACKUP_DOWNLOAD_KEY = "memory_backup_download";

export function isBackupBlobUrl(url: unknown): url is string {
  const prefix = "blob:" + chrome.runtime.getURL("");
  return typeof url === "string" && url.startsWith(prefix)
    && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(url.slice(prefix.length));
}

export async function isOwnBackupDownload(item: { id: number; url?: string; finalUrl?: string; byExtensionId?: string }): Promise<boolean> {
  if (item.byExtensionId !== undefined && item.byExtensionId !== chrome.runtime.id) return false;
  const url = [item.url, item.finalUrl].find(isBackupBlobUrl);
  if (!url) return false;
  const saved: unknown = (await chrome.storage.local.get(BACKUP_DOWNLOAD_KEY))[BACKUP_DOWNLOAD_KEY];
  return isRecord(saved) && (saved.id === item.id || saved.starting === true) && saved.urlHash === await textSha256(url);
}

export function backupFileName(installAt: number): string {
  const d = new Date(installAt);
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${BACKUP_FOLDER}/记忆备份-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${installAt}.json`;
}

export function readMemoryDocuments(validate = false): Promise<Record<string, string>> {
  return memoryDb(false, async store => {
    const [keys, values] = await Promise.all([readRequest(store.getAllKeys()), readRequest<unknown[]>(store.getAll())]);

    if (keys.includes(MEMORY_RESTORE_JOURNAL)) throw new Error("记忆恢复尚未完成，暂不能读取或备份。");

    const documents: Record<string, string> = {};
    for (const [i, key] of keys.entries()) {
      if (!isBackupDocumentKey(key)) continue;
      const value = validate ? withoutUnreadableTasks(key, values[i], 0) : values[i];
      if (validate && (typeof value !== "string" || !isDocumentText(key, value))) throw new Error("记忆内容不完整，保留上一份备份。");
      if (typeof value === "string") documents[key] = value;
    }
    return documents;
  });
}

function withDocumentLocks<T>(fn: () => Promise<T>, index = 0): Promise<T> {
  const keys: readonly string[] = [...BACKUP_DOCUMENTS, BROWSE_ON_KEY];
  const key = keys[index];
  return key ? navigator.locks.request(`${MEMORY_DB_NAME}:${key}`, () => withDocumentLocks(fn, index + 1)) : fn();
}

export function writeBrowseSetting(value: boolean): Promise<void> {
  return navigator.locks.request(`${MEMORY_DB_NAME}:${BROWSE_ON_KEY}`, async () => {
    if (await readRestoreJournal()) throw new Error("记忆恢复尚未完成，请稍后重试。");
    await markMemoryBackupDirty();
    await chrome.storage.local.set({ [BROWSE_ON_KEY]: value });
  });
}

type RestoreJournal = { documents: Record<string, string>; browsePresent: boolean; browseValue?: boolean };

function replaceMemoryDocuments(documents: Record<string, string>, journal: RestoreJournal | null, markDirty = false): Promise<void> {
  return memoryDb(true, async store => {
    for (const document of BACKUP_DOCUMENTS) {
      if (Object.hasOwn(documents, document)) store.put(documents[document], document);
      else store.delete(document);
    }

    if (journal) store.put(journal, MEMORY_RESTORE_JOURNAL);
    else store.delete(MEMORY_RESTORE_JOURNAL);

    if (markDirty) store.put(crypto.randomUUID(), MEMORY_BACKUP_DIRTY);
  });
}

async function readRestoreJournal(): Promise<RestoreJournal | null> {
  const value = await memoryDb(false, store => readRequest<unknown>(store.get(MEMORY_RESTORE_JOURNAL)));

  if (value === undefined) return null;

  if (!isRecord(value) || !isRecord(value.documents) || typeof value.browsePresent !== "boolean" || value.browsePresent && typeof value.browseValue !== "boolean") throw new Error("恢复记录损坏，不能覆盖已有记忆。");
  const documents: Record<string, string> = {};

  for (const [key, text] of Object.entries(value.documents)) {
    if (!isBackupDocumentKey(key) || typeof text !== "string") throw new Error("恢复记录损坏，不能覆盖已有记忆。");
    documents[key] = text;
  }

  return { documents, browsePresent: value.browsePresent, ...(value.browsePresent && typeof value.browseValue === "boolean" ? { browseValue: value.browseValue } : {}) };
}

async function rollbackRestore(journal: RestoreJournal): Promise<void> {
  if (journal.browsePresent) await chrome.storage.local.set({ [BROWSE_ON_KEY]: journal.browseValue });
  else await chrome.storage.local.remove(BROWSE_ON_KEY);
  await replaceMemoryDocuments(journal.documents, null);
}

export async function recoverPendingMemoryRestore(): Promise<void> {
  await withDocumentLocks(async () => { const journal = await readRestoreJournal(); if (journal) await rollbackRestore(journal); });
}

export async function markMemoryBackupDirty(): Promise<void> {
  await memoryDb(true, store => readRequest(store.put(crypto.randomUUID(), MEMORY_BACKUP_DIRTY)));
}

export async function memoryBackupDirty(): Promise<string | null> {
  const value = await memoryDb(false, store => readRequest<unknown>(store.get(MEMORY_BACKUP_DIRTY)));

  return typeof value === "string" ? value : null;
}

export function clearMemoryBackupDirty(expected: string): Promise<boolean> {
  return memoryDb(true, async store => {
    const same = await readRequest<unknown>(store.get(MEMORY_BACKUP_DIRTY)) === expected;

    if (same) await readRequest(store.delete(MEMORY_BACKUP_DIRTY));

    return same;
  });
}

export function collectBackup(): Promise<MemoryBackup> {
  return withDocumentLocks(async () => {
    const documents = await readMemoryDocuments(true);
    const stored = await chrome.storage.local.get([...BACKUP_STORAGE_KEYS]);
    const storage: MemoryBackup["storage"] = {};
    for (const key of BACKUP_STORAGE_KEYS) {
      if (stored[key] === undefined) continue;
      if (typeof stored[key] !== "boolean") throw new Error("浏览设置无效，保留上一份备份。");
      storage[key] = stored[key];
    }
    return { format: FORMAT, version: VERSION, savedAt: Date.now(), extensionVersion: chrome.runtime.getManifest().version, documents, storage };
  });
}

// WHY: reading history already skips an unreadable task and keeps it aside; one such task must not stop every later backup.
function withoutUnreadableTasks(key: string, value: unknown, least: number): unknown {
  if (key !== "tasks" || typeof value !== "string" || isDocumentText("tasks", value)) return value;

  try {
    const doc: unknown = JSON.parse(value);

    const tasks = isRecord(doc) && Array.isArray(doc.tasks) ? doc.tasks.filter(isTaskHistoryEntry) : [];

    return isRecord(doc) && Array.isArray(doc.tasks) && tasks.length >= least ? JSON.stringify({ ...doc, tasks }) : value;
  } catch { return value; }
}

function withSoundRelations(key: string, text: string): string {
  if (key !== "memories") return text;
  const doc = JSON.parse(text) as { format: number; entries: unknown[] };
  const entries = doc.entries.filter(isMemoryEntry);

  return doc.format !== MEMORY_FORMAT_VERSION || memoryRelationsHold(entries) ? text : JSON.stringify({ ...doc, entries: repairMemoryRelations(entries) });
}

function isDocumentText(key: typeof BACKUP_DOCUMENTS[number], text: string): boolean {
  try {
    const doc: unknown = JSON.parse(text);
    if (!isRecord(doc)) return false;
    if (key === "learned-operations") return isLearnedOperationFile(doc);
    if (key === "tasks") return doc.format === 1 && Array.isArray(doc.tasks) && doc.tasks.every(isTaskHistoryEntry);
    if (key === "site-notes") {
      return experiencesIn(text) !== null && isRecord(doc.sites) && Object.values(doc.sites).every(notes =>
        Array.isArray(notes) && notes.every(note => isRecord(note) && typeof note.text === "string" && note.text.length > 0
          && note.text.length <= 200 && typeof note.runId === "string" && Number.isFinite(note.at)));
    }
    const revision = (v: unknown) => v === undefined || (Number.isSafeInteger(v) && Number(v) >= 0);
    const check = doc.format === 1 ? isStoredMemoryEntry : doc.format === 2 ? isFormat2MemoryEntry : doc.format === MEMORY_FORMAT_VERSION ? isMemoryEntry : null;
    return !!check && revision(doc.rev) && revision(doc.methodRev) && Array.isArray(doc.entries) && doc.entries.every(check)
      && new Set(doc.entries.map(entry => entry.id)).size === doc.entries.length
      && (doc.forgottenExperiences === undefined || (Array.isArray(doc.forgottenExperiences) && doc.forgottenExperiences.every(validMemoryId)));
  } catch {
    return false;
  }
}

export function parseBackup(text: string): MemoryBackup | string {
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) return "备份文件超过 8 MB，无法恢复。";
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return "这不是 JSON 文件。";
  }

  if (!isRecord(raw) || raw.format !== FORMAT) return "这不是 By Your Side 的记忆备份。";

  if (raw.version !== VERSION) return "这份备份来自更新的版本，先把扩展更新到最新再恢复。";

  if (!isRecord(raw.documents) || !isRecord(raw.storage)) return "备份文件不完整。";
  const documents: Record<string, string> = {};

  for (const [key, stored] of Object.entries(raw.documents)) {
    if (key === "habits" || key === "pending-memory") continue;
    // WHY: a file with nothing readable in it must not replace a good history with an empty one.
    const value = withoutUnreadableTasks(key, stored, 1);
    if (!isBackupDocumentKey(key) || typeof value !== "string" || !isDocumentText(key, value)) return "备份文件里有看不懂的内容。";
    documents[key] = withSoundRelations(key, value);
  }

  const storage: MemoryBackup["storage"] = {};

  if (typeof raw.storage[BROWSE_ON_KEY] === "boolean") storage[BROWSE_ON_KEY] = raw.storage[BROWSE_ON_KEY];

  return {
    format: FORMAT, version: VERSION,
    savedAt: typeof raw.savedAt === "number" ? raw.savedAt : 0,
    extensionVersion: typeof raw.extensionVersion === "string" ? raw.extensionVersion : "",
    documents, storage,
  };
}

export function countBackup(documents: Record<string, string>): { memories: number; tasks: number } {
  const entries = (text: string | undefined, field: string): unknown[] => {
    try {
      const parsed: unknown = JSON.parse(text ?? "null");
      const list = isRecord(parsed) ? parsed[field] : undefined;

      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };

  return {
    memories: entries(documents.memories, "entries").filter(e => isRecord(e) && e.status === "active").length,
    tasks: entries(documents.tasks, "tasks").length,
  };
}

export async function restoreBackup(backup: MemoryBackup): Promise<void> {
  await withDocumentLocks(async () => {
    const existing = await readRestoreJournal();
    if (existing) await rollbackRestore(existing);
    const documents = await readMemoryDocuments();
    const stored = await chrome.storage.local.get(BROWSE_ON_KEY);
    const browsePresent = Object.hasOwn(stored, BROWSE_ON_KEY);
    const browseValue = stored[BROWSE_ON_KEY];
    if (browsePresent && typeof browseValue !== "boolean") throw new Error("浏览设置无效，不能安全恢复。");
    const journal: RestoreJournal = { documents, browsePresent, ...(browsePresent && typeof browseValue === "boolean" ? { browseValue } : {}) };
    await replaceMemoryDocuments(backup.documents, journal);
    try {
      if (Object.keys(backup.storage).length) await chrome.storage.local.set(backup.storage);
      await replaceMemoryDocuments(backup.documents, null, true);
    } catch (error) {
      try { await rollbackRestore(journal); } catch { throw new Error("恢复未完成，原数据已保留在恢复记录中；重新打开扩展后会尝试还原。"); }
      throw error;
    }
  });
}

export function backupDownloadText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_BACKUP_BYTES) throw new Error("记忆备份超过 8 MB，无法保存。");
  return text;
}
