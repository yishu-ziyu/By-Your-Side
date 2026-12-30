import { normalizeMemoryHostname, withNotOnHost } from "../../shared/memory.js";
import { isTaskHistoryEntry, TASK_HISTORY_MAX, validTaskLabel, type TaskHistoryEntry } from "../../shared/task-history.js";
import { cleanHistoryText } from "../../shared/trace-sanitize.js";
import { queueDocumentMutation, type DocumentPersistence } from "./document-persistence.js";
import { isRelevantMemory } from "./memory-relevance.js";
import { ensureExternalRestoreListener, getExternalRestoreEpoch, onExternalMemoryRestore } from "./memory-store.js";

const TASK_SECRET_PLACEHOLDER = "（已隐去）";

const SECRET_KEYWORD = "(?:密码|口令|验证码|校验码|动态码|安全码|(?<![A-Za-z])(?:cvv|password|passcode|passwd|pin|otp|code)(?![A-Za-z]))";

const SECRET_AFTER_KEYWORD = new RegExp(`${SECRET_KEYWORD}(?:\\s*(?:应该是|应当是|应该|改成|改为|换成|是|为|[:：=]))+\\s*|${SECRET_KEYWORD}\\s+`, "giu");

const VALUE_TOKEN = /^[^\s，。,；;！!？?、）)】]+/u;

const CARD_NUMBER = /(?:银行卡|借记卡|信用卡|卡号|身份证号?|证件号|护照号?)[^\d]{0,12}?(\d(?:[\s-]?\d){14,18})(?!\d)/gu;

function secretValues(text: string): string[] {
  const values: string[] = [];

  for (const match of text.matchAll(SECRET_AFTER_KEYWORD)) {
    const value = VALUE_TOKEN.exec(text.slice(match.index + match[0].length))?.[0];

    if (value && /[A-Za-z0-9]/u.test(value) && !value.startsWith("[redacted]")) values.push(value);
  }

  for (const match of text.matchAll(CARD_NUMBER)) values.push(match[1]!);

  return values;
}

function scrubTask(entry: TaskHistoryEntry, clean: (text: string) => string): TaskHistoryEntry {
  let changed = false;
  const scrub = (text: string, max: number) => {
    const full = clean(text);
    // WHY: a placeholder can be longer than what it replaces, and an over-long record would no longer be readable as history. A placeholder cut in half would be cleaned again on every read.
    const next = full.length > max ? `${full.slice(0, max - 1).replace(/[[（][^\]）]{0,9}$/u, "")}…` : full;

    if (next !== text) changed = true;

    return next;
  };
  const redacted: TaskHistoryEntry = { ...entry, goal: scrub(entry.goal, 600), revisions: entry.revisions.map(text => scrub(text, 600)), summary: scrub(entry.summary, 600), unfinished: entry.unfinished.map(text => scrub(text, 300)) };

  if (entry.page !== undefined) redacted.page = scrub(entry.page, 200);

  if (entry.done !== undefined) redacted.done = scrub(entry.done, 200);

  for (const key of ["title", "next"] as const) {
    const text = entry[key];

    if (text === undefined) continue;
    const label = scrub(text, Infinity);

    if (validTaskLabel(label)) redacted[key] = label;
    else delete redacted[key];
  }

  return changed ? redacted : entry;
}

// WHY: a placeholder can be longer than what it replaces; one label that no longer fits must not make the whole record unreadable.
function withLabels(task: TaskHistoryEntry, labels: { title: string; next: string }): TaskHistoryEntry {
  const labelled = { ...task };

  for (const key of ["title", "next"] as const) {
    const label = cleanHistoryText(labels[key]);

    if (validTaskLabel(label)) labelled[key] = label;
  }

  return labelled;
}

export function redactTaskSecrets(entry: TaskHistoryEntry): TaskHistoryEntry {
  const values = [...new Set([entry.goal, ...entry.revisions].flatMap(secretValues))].sort((a, b) => b.length - a.length);

  return scrubTask(entry, text => cleanHistoryText(values.reduce((out, value) => out.split(value).join(TASK_SECRET_PLACEHOLDER), text)));
}

function withoutRoute(task: TaskHistoryEntry): TaskHistoryEntry {
  if (!("route" in task)) return task;
  const { route: _old, ...rest } = task as TaskHistoryEntry & { route?: unknown };

  return rest;
}

// WHY: an older record is cleaned only where it is shown or given to the model; the saved words are the user's and stay as they are.
const shownTask = (task: TaskHistoryEntry): TaskHistoryEntry => scrubTask(withoutRoute(task), cleanHistoryText);

interface HistoryFile { format: 1; tasks: TaskHistoryEntry[] }

const TASK_USAGE_FLUSH_DELAY_MS = 1_500;

interface CachedTaskSlot {
  persisted: string | null;
  epoch: number;
  tasks: TaskHistoryEntry[];
  sortedPublic: TaskHistoryEntry[];
  byId: Map<string, TaskHistoryEntry>;
  invalid: unknown[];
  readOnly: boolean;
  dirtyUsage: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  cancelRestoreHook: (() => void) | null;
}

const taskStateCache = new WeakMap<DocumentPersistence, CachedTaskSlot>();
const taskInFlightRead = new WeakMap<DocumentPersistence, { epoch: number; promise: Promise<CachedTaskSlot> }>();
const taskContentVersions = new WeakMap<DocumentPersistence, number>();

function bumpTaskContentVersion(doc: DocumentPersistence): void {
  taskContentVersions.set(doc, (taskContentVersions.get(doc) ?? 0) + 1);
}

function clearTaskSlot(doc: DocumentPersistence): void {
  taskInFlightRead.delete(doc);
  const slot = taskStateCache.get(doc);
  if (!slot) return;
  if (slot.flushTimer !== null) {
    clearTimeout(slot.flushTimer);
    slot.flushTimer = null;
  }
  slot.cancelRestoreHook?.();
  slot.cancelRestoreHook = null;
  slot.dirtyUsage = false;
  taskStateCache.delete(doc);
}

function cloneTaskEntry(task: TaskHistoryEntry): TaskHistoryEntry {
  const cloned: TaskHistoryEntry = {
    ...task,
    revisions: [...task.revisions],
    hosts: [...task.hosts],
    unfinished: [...task.unfinished],
  };
  if (task.validity) cloned.validity = { ...task.validity };
  if (task.notOnHosts) cloned.notOnHosts = [...task.notOnHosts];
  return cloned;
}

function cloneTaskEntries(tasks: readonly TaskHistoryEntry[]): TaskHistoryEntry[] {
  return tasks.map(cloneTaskEntry);
}

function buildTaskSlot(persisted: string | null, epoch: number, tasks: TaskHistoryEntry[], invalid: unknown[], readOnly: boolean): CachedTaskSlot {
  const sortedPublic = tasks.map(shownTask).sort((a, b) => b.endedAt - a.endedAt);
  const byId = new Map<string, TaskHistoryEntry>();
  for (const task of sortedPublic) byId.set(task.id, task);
  return { persisted, epoch, tasks, sortedPublic, byId, invalid, readOnly, dirtyUsage: false, flushTimer: null, cancelRestoreHook: null };
}

export class TaskHistoryStore {
  constructor(private readonly doc: DocumentPersistence, private readonly paused: () => boolean = () => false) {
    ensureExternalRestoreListener();
  }

  contentVersion(): number {
    return (taskContentVersions.get(this.doc) ?? 0) + getExternalRestoreEpoch();
  }

  invalidateCache(): void {
    clearTaskSlot(this.doc);
    bumpTaskContentVersion(this.doc);
  }

  async list(): Promise<TaskHistoryEntry[]> {
    return cloneTaskEntries((await this.loadSlot()).sortedPublic);
  }

  async peekByIds(ids: Iterable<string>): Promise<readonly TaskHistoryEntry[]> {
    const { byId } = await this.loadSlot();
    const found: TaskHistoryEntry[] = [];
    for (const id of ids) {
      const task = byId.get(id);
      if (task) found.push(task);
    }
    return found;
  }

  async getByIds(ids: Iterable<string>): Promise<TaskHistoryEntry[]> {
    return cloneTaskEntries(await this.peekByIds(ids));
  }

  async record(entry: TaskHistoryEntry): Promise<void> {
    if (!isTaskHistoryEntry(entry)) throw new Error("Task history entry is invalid");
    entry = redactTaskSecrets(entry);
    await this.mutate(tasks => {
      const prev = tasks.find(task => task.id === entry.id);
      const kept = tasks.filter(task => task.id !== entry.id);
      const carried: TaskHistoryEntry = { ...entry };

      if (prev && "route" in prev && !("route" in carried)) Object.assign(carried, { route: (prev as TaskHistoryEntry & { route?: unknown }).route });

      if (prev?.useCount !== undefined) carried.useCount = prev.useCount;

      if (prev?.lastUsedAt !== undefined) carried.lastUsedAt = prev.lastUsedAt;

      if (entry.done === undefined && prev?.done !== undefined) carried.done = prev.done;

      if (entry.date === undefined && entry.validity === undefined) {
        if (prev?.date !== undefined) carried.date = prev.date;

        if (prev?.validity !== undefined) carried.validity = prev.validity;
      }

      kept.push(carried);

      return kept.sort((a, b) => b.endedAt - a.endedAt).slice(0, TASK_HISTORY_MAX);
    });
  }

  async patchDate(id: string, endedAt: number, dated: { date: string; validity: NonNullable<TaskHistoryEntry["validity"]> }): Promise<void> {
    await this.mutate(tasks => tasks.map(task => (task.id === id && task.endedAt === endedAt ? { ...task, date: dated.date, validity: dated.validity } : task)));
  }

  async patchDone(id: string, endedAt: number, done: string): Promise<void> {
    await this.mutate(tasks => tasks.map(task => {
      if (task.id !== id || task.endedAt !== endedAt) return task;
      const redacted = redactTaskSecrets({ ...task, done });

      return redacted.done && redacted.done.length > 200 ? { ...redacted, done: `${redacted.done.slice(0, 199)}…` } : redacted;
    }));
  }

  async patchLabel(id: string, endedAt: number, label: { title: string; next: string }): Promise<void> {
    await this.mutate(tasks => tasks.map(task => (task.id === id && task.endedAt === endedAt ? withLabels(task, label) : task)));
  }

  async markUsed(ids: readonly string[], now: number): Promise<void> {
    if (!ids.length || this.paused()) return;
    return queueDocumentMutation(this.doc, async () => {
      const loaded = await this.loadSlot();
      if (loaded.readOnly) throw new Error("Task history was saved in an unknown or unreadable format; it is read-only to protect it");
      const slot = taskStateCache.get(this.doc);
      if (!slot || slot.epoch !== getExternalRestoreEpoch() || this.paused()) return;

      const wanted = new Set(ids);
      let changed = false;
      const nextTasks = slot.tasks.map(task => {
        if (!wanted.has(task.id)) return task;
        changed = true;
        return { ...task, useCount: (task.useCount ?? 0) + 1, lastUsedAt: now };
      });
      if (!changed) return;

      const nextPublic = slot.sortedPublic.map(task => {
        if (!wanted.has(task.id)) return task;
        return { ...task, useCount: (task.useCount ?? 0) + 1, lastUsedAt: now };
      });
      const nextById = new Map(slot.byId);
      for (const task of nextPublic) {
        if (wanted.has(task.id)) nextById.set(task.id, task);
      }

      // WHY: coalescing usage writes avoids blocking turn start with a full-table strict IDB fsync.
      slot.tasks = nextTasks;
      slot.sortedPublic = nextPublic;
      slot.byId = nextById;
      slot.dirtyUsage = true;
      this.scheduleUsageFlush(slot);
    });
  }

  async flushPendingUsage(): Promise<void> {
    const slot = taskStateCache.get(this.doc);
    if (!slot || !slot.dirtyUsage) return;
    if (slot.flushTimer !== null) {
      clearTimeout(slot.flushTimer);
      slot.flushTimer = null;
    }
    slot.cancelRestoreHook?.();
    slot.cancelRestoreHook = null;
    await queueDocumentMutation(this.doc, () => this.doc.exclusive(async () => {
      const current = taskStateCache.get(this.doc);
      if (!current || current.epoch !== getExternalRestoreEpoch() || !current.dirtyUsage) return;
      const epochBeforeWrite = current.epoch;
      try {
        if (this.paused() || await this.doc.read() !== current.persisted) return this.invalidateCache();
        if (current !== taskStateCache.get(this.doc) || epochBeforeWrite !== getExternalRestoreEpoch()) return;
        const payload = JSON.stringify({ format: 1, tasks: [...current.tasks, ...current.invalid] }) + "\n";
        current.dirtyUsage = false;
        await this.doc.write(payload);
        current.persisted = payload;
        if (getExternalRestoreEpoch() !== epochBeforeWrite) clearTaskSlot(this.doc);
      } catch {
        clearTaskSlot(this.doc);
      }
    }));
  }

  private scheduleUsageFlush(slot: CachedTaskSlot): void {
    if (slot.flushTimer !== null) return;
    slot.cancelRestoreHook = onExternalMemoryRestore(() => clearTaskSlot(this.doc));
    const timer = setTimeout(() => {
      slot.flushTimer = null;
      slot.cancelRestoreHook?.();
      slot.cancelRestoreHook = null;
      void this.flushPendingUsage();
    }, TASK_USAGE_FLUSH_DELAY_MS);
    (timer as { unref?: () => void }).unref?.();
    slot.flushTimer = timer;
  }

  async setNotHere(id: string, hostname: string, off: boolean): Promise<TaskHistoryEntry[]> {
    if (normalizeMemoryHostname(hostname) !== hostname) throw new Error("Task history hostname is invalid");

    return this.mutate(tasks => {
      if (!tasks.some(task => task.id === id)) throw new Error("这条过往任务已不在");

      return tasks.map(task => (task.id === id ? withNotOnHost(task, hostname, off) : task));
    });
  }

  async forget(id: string | null): Promise<TaskHistoryEntry[]> {
    return this.mutate(tasks => (id === null ? [] : tasks.filter(task => task.id !== id)), id === null);
  }

  private async loadSlot(): Promise<CachedTaskSlot> {
    ensureExternalRestoreListener();
    const epoch = getExternalRestoreEpoch();
    const cached = taskStateCache.get(this.doc);
    if (cached && cached.epoch === epoch) return cached;
    if (cached) clearTaskSlot(this.doc);

    const existing = taskInFlightRead.get(this.doc);
    if (existing && existing.epoch === epoch) return existing.promise;

    let promise!: Promise<CachedTaskSlot>;
    promise = (async (): Promise<CachedTaskSlot> => {
      const raw = await this.doc.read();
      if (getExternalRestoreEpoch() !== epoch) {
        if (taskInFlightRead.get(this.doc)?.promise === promise) taskInFlightRead.delete(this.doc);
        return this.loadSlot();
      }
      // WHY: an absent document stays uncached so external fixtures seeding an initially empty IDB are seen on the first turn.
      if (raw === null) return buildTaskSlot(raw, epoch, [], [], false);

      let slot: CachedTaskSlot;
      try {
        const file = JSON.parse(raw) as Partial<HistoryFile> | null;
        if (file?.format === 1 && Array.isArray(file.tasks)) {
          const tasks: TaskHistoryEntry[] = [];
          const invalid: unknown[] = [];
          for (const item of file.tasks as unknown[]) {
            if (isTaskHistoryEntry(item)) tasks.push(item);
            else invalid.push(item);
          }
          slot = buildTaskSlot(raw, epoch, tasks, invalid, false);
        } else {
          slot = buildTaskSlot(raw, epoch, [], [], true);
        }
      } catch {
        slot = buildTaskSlot(raw, epoch, [], [], true);
      }

      if (getExternalRestoreEpoch() === epoch) taskStateCache.set(this.doc, slot);
      return slot;
    })();

    taskInFlightRead.set(this.doc, { epoch, promise });
    try { return await promise; }
    finally { if (taskInFlightRead.get(this.doc)?.promise === promise) taskInFlightRead.delete(this.doc); }
  }

  private async mutate(change: (tasks: TaskHistoryEntry[]) => TaskHistoryEntry[], dropInvalid = false): Promise<TaskHistoryEntry[]> {
    if (this.paused()) return this.list();
    return queueDocumentMutation(this.doc, () => this.doc.exclusive(async () => {
      const cached = taskStateCache.get(this.doc);
      if (cached && await this.doc.read() !== cached.persisted) this.invalidateCache();
      const loaded = await this.loadSlot();

      if (loaded.readOnly) throw new Error("Task history was saved in an unknown or unreadable format; it is read-only to protect it");
      const working = cloneTaskEntries(loaded.tasks);
      const invalid = dropInvalid ? [] : [...loaded.invalid];
      const next = change(working);
      try {
        await this.doc.write(JSON.stringify({ format: 1, tasks: [...next, ...invalid] }) + "\n");
      } catch (error) {
        clearTaskSlot(this.doc);
        throw error;
      }
      clearTaskSlot(this.doc);
      // WHY: a read-only host can acknowledge a skipped write. Only a later read establishes committed history.
      bumpTaskContentVersion(this.doc);

      return cloneTaskEntries(next.map(shownTask));
    }));
  }
}

export function isNamedTask(task: TaskHistoryEntry, text: string): boolean {
  return isRelevantMemory([task.page ?? "", task.goal, ...task.revisions, task.summary, ...task.hosts].join(" "), text);
}

export function listedTask(task: TaskHistoryEntry): string {
  const goal = task.goal.replace(/\s+/g, " ");

  return `- ${task.id} ${new Date(task.endedAt).toISOString().slice(0, 10)} ${goal.length > 60 ? `${goal.slice(0, 59)}…` : goal} @ ${task.hosts.slice(0, 2).join(", ") || "no site"}`;
}

export function formatTaskHistory(tasks: TaskHistoryEntry[], withReply = false): string {
  return tasks.map(task => {
    const date = new Date(task.endedAt).toISOString().slice(0, 10);
    const outcome = { complete: "done", partial: "partly done", stopped: "stopped by user", error: "failed" }[task.outcome];
    const rest = task.unfinished.length ? `; still open: ${task.unfinished.join(" / ")}` : "";

    const done = task.done ? ` → ${task.done}` : "";
    const reply = withReply && task.summary ? `; your reply then (page facts in it may be outdated): ${task.summary}` : "";

    return `- ${date} [${outcome}] ${task.page ? `(on page "${task.page}") ` : ""}${task.goal}${task.revisions.length ? ` (+ ${task.revisions.join(" / ")})` : ""} @ ${task.hosts.join(", ") || "no site"}${done}${reply}${rest}`;
  }).join("\n");
}