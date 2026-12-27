import {
  hasStatusFields,
  isFormat2MemoryEntry,
  isMemoryEntry,
  isMemoryScope,
  MEMORY_FORMAT_VERSION,
  MEMORY_QUOTE_MAX,
  memoryHostOfUrl,
  isStoredMemoryEntry,
  normalizeMemoryHostname,
  upgradeMemoryEntry,
  usableOnHost,
  validMemoryId,
  validMemoryText,
  validMemoryVersion,
  withNotOnHost,
  type MemoryEntry,
  type MemoryScope,
} from "../../shared/memory.js";
import { isRelevantExperience, isRelevantMemory } from "./memory-relevance.js";
import { extractInterestTopic, normalizeTriggerKey, reconcileSavedOpenQuote } from "./saved-opens.js";
import { placeMemory, sameMemoryScope, validateMemoryDecision, type MemoryDecision } from "./memory-decision.js";
import type { DocumentPersistence } from "./document-persistence.js";

interface StoreFile {
  format: typeof MEMORY_FORMAT_VERSION;
  rev: number;
  entries: MemoryEntry[];
  forgottenExperiences?: string[];
  methodRev?: number;
}

interface StoreState extends StoreFile {
  newerFormat?: number;
}

export interface MemoryQuery {
  text: string;
  url?: string;
}

const randomUUID = () => globalThis.crypto.randomUUID();

export class ReplaceTargetChanged extends Error {}

const docContentVersions = new WeakMap<DocumentPersistence, number>();

const MEMORY_RESTORED_MESSAGE = "memory_backup_restored";
const USAGE_FLUSH_DELAY_MS = 1_500;

let externalRestoreEpoch = 0;
const registeredOnMessages = new WeakSet<object>();
const restoreListeners = new Set<() => void>();

export function getExternalRestoreEpoch(): number {
  return externalRestoreEpoch;
}

export function onExternalMemoryRestore(listener: () => void): () => void {
  restoreListeners.add(listener);

  return () => { restoreListeners.delete(listener); };
}

function handleExternalRestoreMessage(message: unknown): void {
  if (!message || typeof message !== "object" || !("type" in message) || message.type !== MEMORY_RESTORED_MESSAGE) return;
  externalRestoreEpoch += 1;
  for (const listener of [...restoreListeners]) listener();
}

export function ensureExternalRestoreListener(): void {
  const runtime = (globalThis as { chrome?: { runtime?: { onMessage?: { addListener?: (fn: (msg: unknown) => void) => void } } } }).chrome?.runtime;
  const onMessage = runtime?.onMessage;
  if (!onMessage || typeof onMessage.addListener !== "function" || registeredOnMessages.has(onMessage)) return;
  registeredOnMessages.add(onMessage);
  onMessage.addListener(handleExternalRestoreMessage);
}

interface CachedMemorySlot {
  persisted: string;
  epoch: number;
  state: StoreState;
  byId: Map<string, MemoryEntry>;
  indexById: Map<string, number>;
  dirtyUsage: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  cancelRestoreHook: (() => void) | null;
}

const docStateCache = new WeakMap<DocumentPersistence, CachedMemorySlot>();
const docInFlightRead = new WeakMap<DocumentPersistence, { epoch: number; promise: Promise<{ state: StoreState; byId: Map<string, MemoryEntry> }> }>();
const docWriteTail = new WeakMap<DocumentPersistence, Promise<void>>();

function buildMemoryIndexes(entries: readonly MemoryEntry[]): { byId: Map<string, MemoryEntry>; indexById: Map<string, number> } {
  const byId = new Map<string, MemoryEntry>();
  const indexById = new Map<string, number>();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    byId.set(entry.id, entry);
    indexById.set(entry.id, i);
  }
  return { byId, indexById };
}

function clearMemorySlot(doc: DocumentPersistence): void {
  docInFlightRead.delete(doc);
  const slot = docStateCache.get(doc);
  if (!slot) return;
  if (slot.flushTimer !== null) {
    clearTimeout(slot.flushTimer);
    slot.flushTimer = null;
  }
  slot.cancelRestoreHook?.();
  slot.cancelRestoreHook = null;
  slot.dirtyUsage = false;
  docStateCache.delete(doc);
}

function serializeStoreFile(state: StoreState): string {
  return JSON.stringify({
    format: MEMORY_FORMAT_VERSION,
    rev: state.rev,
    methodRev: state.methodRev ?? 0,
    entries: state.entries,
    forgottenExperiences: state.forgottenExperiences ?? [],
  } satisfies StoreFile) + "\n";
}

function bumpContentVersion(doc: DocumentPersistence): void {
  docContentVersions.set(doc, (docContentVersions.get(doc) ?? 0) + 1);
}

export class MemoryStore {
  constructor(private readonly doc: DocumentPersistence) {
    ensureExternalRestoreListener();
  }

  contentVersion(): number {
    return (docContentVersions.get(this.doc) ?? 0) + externalRestoreEpoch;
  }

  invalidateCache(): void {
    clearMemorySlot(this.doc);
    bumpContentVersion(this.doc);
  }

  async list(): Promise<MemoryEntry[]> {
    return cloneEntries((await this.readSlot()).state.entries);
  }

  async peekByIds(ids: Iterable<string>): Promise<readonly MemoryEntry[]> {
    const { byId } = await this.readSlot();
    const found: MemoryEntry[] = [];
    for (const id of ids) {
      const entry = byId.get(id);
      if (entry) found.push(entry);
    }
    return found;
  }

  async getByIds(ids: Iterable<string>): Promise<MemoryEntry[]> {
    return cloneEntries(await this.peekByIds(ids));
  }

  async methodRevision(): Promise<number> { return (await this.readSlot()).state.methodRev ?? 0; }

  async currentRev(): Promise<number> {
    return (await this.readSlot()).state.rev;
  }

  async applyDecision(decision: MemoryDecision, userMessage: string, sourceConversationId: string, guard: () => boolean): Promise<MemoryEntry[]> {
    if (!["save", "update", "forget"].includes(decision.action)) throw new Error("Not a memory mutation");
    assertCreateInput({ text: decision.text || "forget", scope: decision.scope, sourceConversationId });

    return this.withWriteLock((entries, forgotten) => {
      if (!guard()) throw new Error("Memory operation is no longer authorized");
      validateMemoryDecision(decision, userMessage, entries);
      const targets = entries.filter(e => decision.targets.some(t => t.id === e.id));

      if (targets.some(e => e.status !== "active")) throw new Error("记忆目标或版本无效");

      if (decision.action === "forget") {
        for (const entry of targets) removeFact(entries, forgotten, entry.factId);

        return cloneEntries(targets);
      }

      const placement = placeMemory(decision, entries);

      if (!placement.store) throw new Error("这句话不记成长期记忆");

      if (decision.action === "save") {
        const identical = entries.find(e => e.status === "active" && e.text === decision.text.trim() && sameMemoryScope(e.scope, decision.scope));

        if (identical) return cloneEntries([identical]);
      }

      const now = Date.now();
      const quote = decision.evidence.trim().slice(0, MEMORY_QUOTE_MAX);
      const id = randomUUID();
      const oldest = targets.reduce<MemoryEntry | undefined>((min, e) => (!min || e.createdAt < min.createdAt ? e : min), undefined);
      const factId = oldest?.factId ?? id;
      const merged = new Set(targets.map(e => e.factId));

      for (let i = 0; i < entries.length; i++) {
        if (merged.has(entries[i]!.factId)) entries[i] = { ...entries[i]!, factId };
      }

      const next: MemoryEntry = {
        id, factId, version: 1, text: decision.text.trim(), scope: cloneScope(decision.scope), sourceConversationId,
        createdAt: now, updatedAt: Math.max(now, ...targets.map(e => e.updatedAt + 1)),
        kind: placement.kind, useCount: 0, status: "active", formatVersion: MEMORY_FORMAT_VERSION,
      };

      if (quote) next.sourceQuote = quote;

      if (placement.validity) next.validity = { ...placement.validity };

      if (placement.date) next.date = placement.date;

      for (const target of targets) {
        const index = entries.findIndex(e => e.id === target.id);
        const entry = entries[index]!;

        if (entry.experience) forgotten.push(entry.experience.runId);
        entries[index] = { ...entry, version: entry.version + 1, status: "replaced", replacedBy: next.id, updatedAt: Math.max(now, entry.updatedAt + 1) };
      }

      entries.push(next);

      return cloneEntries([next]);
    }, guard);
  }

  async saveInterest(input: { topic: string; sourceQuote: string; sourceConversationId: string; guard: () => boolean }): Promise<{ status: "saved" | "already" | "forgotten"; entry: MemoryEntry | null }> {
    const text = interestText(input.topic);
    assertCreateInput({ text, scope: { kind: "all" }, sourceConversationId: input.sourceConversationId });
    let wrote = false;

    return this.withWriteLock((entries, forgotten) => {
      if (!input.guard()) throw new Error("Memory save is no longer authorized");

      if (forgotten.includes(interestMark(input.topic))) return { status: "forgotten" as const, entry: null };
      const same = entries.find(e => e.status === "active" && e.text === text);

      if (same) return { status: "already" as const, entry: cloneEntries([same])[0]! };
      const now = Date.now();
      const id = randomUUID();
      const entry: MemoryEntry = { id, factId: id, version: 1, text, scope: { kind: "all" }, sourceConversationId: input.sourceConversationId, createdAt: now, updatedAt: now, kind: "profile", useCount: 0, status: "active", formatVersion: MEMORY_FORMAT_VERSION };
      const quote = input.sourceQuote.trim().slice(0, MEMORY_QUOTE_MAX);

      if (quote) entry.sourceQuote = quote;
      entries.push(entry);
      wrote = true;

      return { status: "saved" as const, entry: cloneEntries([entry])[0]! };
    }, input.guard, () => !wrote);
  }

  async saveMethod(input: { text: string; scope: MemoryScope; sourceConversationId: string; sourceQuote?: string; replaces?: { id: string; version: number }; guard?: () => boolean; expectedMethodRev?: number }): Promise<{ entries: MemoryEntry[]; alreadySaved: boolean; methodRev: number }> {
    assertCreateInput(input);

    if (input.sourceQuote !== undefined && (typeof input.sourceQuote !== "string" || !input.sourceQuote.trim())) throw new Error("Memory quote is invalid");

    if (input.replaces && (!validMemoryId(input.replaces.id) || !validMemoryVersion(input.replaces.version))) throw new Error("Memory ID is invalid");

    let alreadySaved = false;
    let methodRev = 0;

    const entries = await this.withWriteLock((entries, forgotten, revision) => {
      if (input.guard && !input.guard()) throw new Error("Memory save is no longer authorized");
      if (input.expectedMethodRev !== undefined && input.expectedMethodRev !== revision) throw new ReplaceTargetChanged("做法在学习期间已经改过");
      methodRev = revision;
      const text = input.text.trim();
      const identical = entries.find(e => e.status === "active" && e.kind === "method" && e.text === text && sameMemoryScope(e.scope, input.scope));

      if (identical) {
        alreadySaved = true;

        return [identical];
      }

      const target = input.replaces ? entries.find(e => e.id === input.replaces!.id) : undefined;

      if (target && (target.version !== input.replaces!.version || target.status !== "active")) throw new ReplaceTargetChanged("要替换的那条做法已经改过");
      const now = Date.now();
      const id = randomUUID();

      const next: MemoryEntry = {
        id, factId: target?.factId ?? id, version: 1, text, scope: cloneScope(input.scope), sourceConversationId: input.sourceConversationId,
        createdAt: now, updatedAt: Math.max(now, (target?.updatedAt ?? 0) + 1), kind: "method",
        ...(input.sourceQuote ? { sourceQuote: input.sourceQuote.trim().slice(0, MEMORY_QUOTE_MAX) } : {}),
        useCount: 0, status: "active", formatVersion: MEMORY_FORMAT_VERSION,
      };

      const changed = [next];

      if (target) {
        const index = entries.indexOf(target);

        if (target.experience) forgotten.push(target.experience.runId);
        entries[index] = { ...target, version: target.version + 1, status: "replaced", replacedBy: id, updatedAt: Math.max(now, target.updatedAt + 1) };
        changed.push(entries[index]!);
      }

      entries.push(next);
      methodRev += 1;

      return changed;
    }, input.guard, () => alreadySaved);

    return { entries, alreadySaved, methodRev };
  }

  async update(input: { id: string; expectedVersion: number; text: string; scope: MemoryScope }): Promise<MemoryEntry> {
    assertMutationIdentity(input.id, input.expectedVersion);

    if (!validMemoryText(input.text)) throw new Error("Memory text is invalid");

    if (!isMemoryScope(input.scope)) throw new Error("Memory scope is invalid");

    return this.withWriteLock(async (entries) => {
      const index = entries.findIndex((entry) => entry.id === input.id);

      if (index < 0) throw new Error("Memory entry was not found");
      const current = entries[index]!;

      if (current.version !== input.expectedVersion) throw new Error("Memory version conflict");

      if (current.status !== "active") throw new Error("只能修改生效的记忆");

      const text = input.text.trim();
      const entry: MemoryEntry = {
        ...current,
        version: current.version + 1,
        text,
        scope: cloneScope(input.scope),
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };

      const nextQuote = reconcileSavedOpenQuote(current.sourceQuote, current.text, text, MEMORY_QUOTE_MAX);
      if (nextQuote !== undefined) entry.sourceQuote = nextQuote;
      else delete entry.sourceQuote;

      entries[index] = entry;

      return entry;
    });
  }

  async forget(input: { id: string; expectedVersion: number }): Promise<MemoryEntry[]> {
    assertMutationIdentity(input.id, input.expectedVersion);

    return this.withWriteLock(async (entries, forgotten) => {
      const index = entries.findIndex((entry) => entry.id === input.id);

      if (index < 0) throw new Error("Memory entry was not found");

      const current = entries[index]!;

      if (current.version !== input.expectedVersion) throw new Error("Memory version conflict");

      if (current.status === "active") {
        const removed = entries.filter(entry => entry.factId === current.factId);
        removeFact(entries, forgotten, current.factId);

        return removed;
      }

      const now = Date.now();

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;

        if (entry.replacedBy !== current.id) continue;
        const relinked: MemoryEntry = { ...entry, version: entry.version + 1, updatedAt: Math.max(now, entry.updatedAt + 1) };

        if (current.replacedBy) relinked.replacedBy = current.replacedBy;
        else delete relinked.replacedBy;
        entries[i] = relinked;
      }

      if (current.experience) forgotten.push(current.experience.runId);
      entries.splice(entries.indexOf(current), 1);

      return [current];
    });
  }

  async unforget(removed: MemoryEntry[]): Promise<MemoryEntry[]> {
    if (!Array.isArray(removed) || !removed.length || !removed.every(isMemoryEntry)) throw new Error("Memory entries are invalid");
    const factId = removed[0]!.factId;

    if (removed.some(entry => entry.factId !== factId)) throw new Error("只能撤销同一件事的条目");

    return this.withWriteLock(async (entries, forgotten) => {
      if (entries.some(entry => entry.factId === factId || removed.some(r => r.id === entry.id))) throw new Error("这条记忆已经恢复过，或已有新的值");
      const restored = cloneEntries(removed);
      entries.push(...restored);
      const runs = new Set(restored.flatMap(entry => [...(entry.experience ? [entry.experience.runId] : []), ...interestMarks(entry)]));

      for (let i = forgotten.length - 1; i >= 0; i--) if (runs.has(forgotten[i]!)) forgotten.splice(i, 1);

      return restored;
    });
  }

  async setNotHere(input: { id: string; expectedVersion: number; hostname: string; off: boolean }): Promise<MemoryEntry> {
    assertMutationIdentity(input.id, input.expectedVersion);

    if (normalizeMemoryHostname(input.hostname) !== input.hostname) throw new Error("Memory hostname is invalid");

    return this.withWriteLock(async (entries) => {
      const index = entries.findIndex((entry) => entry.id === input.id);

      if (index < 0) throw new Error("Memory entry was not found");

      if (entries[index]!.version !== input.expectedVersion) throw new Error("Memory version conflict");
      entries[index] = withNotOnHost(entries[index]!, input.hostname, input.off);

      return entries[index]!;
    });
  }

  async restore(input: { id: string; expectedVersion: number }): Promise<MemoryEntry[]> {
    assertMutationIdentity(input.id, input.expectedVersion);

    return this.withWriteLock(async (entries) => {
      const index = entries.findIndex((entry) => entry.id === input.id);

      if (index < 0) throw new Error("Memory entry was not found");
      const current = entries[index]!;

      if (current.version !== input.expectedVersion) throw new Error("Memory version conflict");

      if (current.status === "active") throw new Error("这条记忆正在生效，无需撤销");
      const now = Date.now();
      const restored: MemoryEntry = { ...current, version: current.version + 1, status: "active", updatedAt: Math.max(now, current.updatedAt + 1) };
      delete restored.replacedBy;
      entries[index] = restored;
      const changed = [restored];

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;

        if (entry.id === current.id || entry.status !== "active" || entry.factId !== current.factId) continue;
        entries[i] = { ...entry, version: entry.version + 1, status: "invalid", replacedBy: current.id, updatedAt: Math.max(now, entry.updatedAt + 1) };
        changed.push(entries[i]!);
      }

      return changed;
    });
  }

  async markUsed(picked: Array<{ id: string; version: number }>, paused?: () => boolean): Promise<MemoryEntry[]> {
    if (!picked.length || paused?.()) return [];
    while (docWriteTail.get(this.doc)) await docWriteTail.get(this.doc);
    await this.readSlot();
    const slot = docStateCache.get(this.doc);
    if (!slot || slot.epoch !== externalRestoreEpoch || paused?.()) return [];
    const { state, byId } = slot;
    if (state.newerFormat !== undefined) throw new Error(`Memory store was written by a newer version (format ${state.newerFormat}); it is read-only here`);

    const now = Date.now();
    const matched: Array<{ index: number; entry: MemoryEntry }> = [];
    const seen = new Set<string>();
    for (const { id, version } of picked) {
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = byId.get(id);
      const index = slot.indexById.get(id);
      if (!entry || index === undefined || entry.version !== version || entry.status !== "active") continue;
      matched.push({ index, entry: { ...entry, useCount: entry.useCount + 1, lastUsedAt: now } });
    }
    if (!matched.length) return [];

    matched.sort((a, b) => a.index - b.index);
    const nextEntries = state.entries.slice();
    const nextById = new Map(byId);
    const used: MemoryEntry[] = [];
    for (const item of matched) {
      nextEntries[item.index] = item.entry;
      nextById.set(item.entry.id, item.entry);
      used.push(item.entry);
    }

    // WHY: usage counters are coalesced into a background write so turn start never blocks on full-table strict IDB fsync.
    slot.state = { ...state, rev: state.rev + 1, entries: nextEntries };
    slot.byId = nextById;
    slot.dirtyUsage = true;
    this.scheduleUsageFlush(slot);

    return cloneEntries(used);
  }

  async flushPendingUsage(): Promise<void> {
    const slot = docStateCache.get(this.doc);
    if (!slot || !slot.dirtyUsage) return;
    if (slot.flushTimer !== null) {
      clearTimeout(slot.flushTimer);
      slot.flushTimer = null;
    }
    slot.cancelRestoreHook?.();
    slot.cancelRestoreHook = null;
    await this.doc.exclusive(async () => {
      const current = docStateCache.get(this.doc);
      if (!current || current.epoch !== externalRestoreEpoch || !current.dirtyUsage) return;
      const epochBeforeWrite = current.epoch;
      try {
        // WHY: restore releases the document lock before its notification reaches this process.
        if (await this.doc.read() !== current.persisted) return this.invalidateCache();
        if (current !== docStateCache.get(this.doc) || epochBeforeWrite !== externalRestoreEpoch) return;
        const payload = serializeStoreFile(current.state);
        current.dirtyUsage = false;
        await this.doc.write(payload);
        current.persisted = payload;
        if (externalRestoreEpoch !== epochBeforeWrite) clearMemorySlot(this.doc);
      } catch {
        clearMemorySlot(this.doc);
      }
    });
  }

  private scheduleUsageFlush(slot: CachedMemorySlot): void {
    if (slot.flushTimer !== null) return;
    slot.cancelRestoreHook = onExternalMemoryRestore(() => clearMemorySlot(this.doc));
    const timer = setTimeout(() => {
      slot.flushTimer = null;
      slot.cancelRestoreHook?.();
      slot.cancelRestoreHook = null;
      void this.flushPendingUsage();
    }, USAGE_FLUSH_DELAY_MS);
    (timer as { unref?: () => void }).unref?.();
    slot.flushTimer = timer;
  }

  async select(query: MemoryQuery): Promise<MemoryEntry[]> {
    assertQuery(query);
    const hostname = memoryHostOfUrl(query.url);
    const entries = (await this.readSlot()).state.entries;
    const applicable = entries.filter(entry => entry.status === "active" && scopeAllows(entry.scope, hostname) && usableOnHost(entry, hostname));
    const literal = applicable.filter(entry => isEntryRelevant(entry, query.text));

    // WHY: a different wording shares no words with the entry. The model that asked can tell which one is meant, so it gets the list instead of a "not found".
    return cloneEntries(literal.length ? literal : applicable);
  }

  async resolveSelected(selected: Array<{ id: string; version: number }>, query: MemoryQuery): Promise<MemoryEntry[]> {
    assertQuery(query);

    if (!Array.isArray(selected) || selected.some((item) => !item || !validMemoryId(item.id) || !validMemoryVersion(item.version))) {
      throw new Error("Selected memory identity is invalid");
    }

    const { state, byId } = await this.readSlot();
    const wanted = new Map(selected.map(({ id, version }) => [id, version]));
    const hostname = memoryHostOfUrl(query.url);
    const matched: MemoryEntry[] = [];
    for (const [id, version] of wanted) {
      const entry = byId.get(id);
      if (entry && entry.version === version && entry.status === "active" && scopeAllows(entry.scope, hostname) && usableOnHost(entry, hostname)) {
        matched.push(entry);
      }
    }
    if (matched.length <= 1) return cloneEntries(matched);
    const order = docStateCache.get(this.doc)?.indexById;
    if (order) matched.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    else {
      const byOrder = new Map(state.entries.map((entry, idx) => [entry.id, idx]));
      matched.sort((a, b) => (byOrder.get(a.id) ?? 0) - (byOrder.get(b.id) ?? 0));
    }

    return cloneEntries(matched);
  }

  private async readSlot(): Promise<{ state: StoreState; byId: Map<string, MemoryEntry> }> {
    ensureExternalRestoreListener();
    const cached = docStateCache.get(this.doc);
    if (cached && cached.epoch === externalRestoreEpoch) return { state: cached.state, byId: cached.byId };
    if (cached) clearMemorySlot(this.doc);

    const existing = docInFlightRead.get(this.doc);
    if (existing && existing.epoch === externalRestoreEpoch) return existing.promise;

    const epochBeforeRead = externalRestoreEpoch;
    let promise!: Promise<{ state: StoreState; byId: Map<string, MemoryEntry> }>;
    promise = (async (): Promise<{ state: StoreState; byId: Map<string, MemoryEntry> }> => {
      const raw = await this.doc.read();
      if (epochBeforeRead !== externalRestoreEpoch) {
        if (docInFlightRead.get(this.doc)?.promise === promise) docInFlightRead.delete(this.doc);
        return this.readSlot();
      }
      // WHY: an absent document stays uncached so external fixtures seeding an initially empty IDB are seen on the first turn.
      if (raw === null) {
        const empty: StoreState = { format: MEMORY_FORMAT_VERSION, rev: 0, entries: [] };
        return { state: empty, byId: new Map<string, MemoryEntry>() };
      }

      const state = parseStoreRaw(raw);
      const { byId, indexById } = buildMemoryIndexes(state.entries);
      if (epochBeforeRead === externalRestoreEpoch) {
        docStateCache.set(this.doc, { persisted: raw, epoch: epochBeforeRead, state, byId, indexById, dirtyUsage: false, flushTimer: null, cancelRestoreHook: null });
      }
      return { state, byId };
    })();

    docInFlightRead.set(this.doc, { epoch: epochBeforeRead, promise });
    try { return await promise; }
    finally { if (docInFlightRead.get(this.doc)?.promise === promise) docInFlightRead.delete(this.doc); }
  }

  private async withWriteLock<T>(mutate: (entries: MemoryEntry[], forgotten: string[], methodRev: number) => Promise<T> | T, commitGuard?: () => boolean, unchanged?: () => boolean, kind: "content" | "usage" = "content"): Promise<T> {
    const run = this.doc.exclusive(async () => {
      const cached = docStateCache.get(this.doc);
      if (cached && await this.doc.read() !== cached.persisted) this.invalidateCache();
      const { state } = await this.readSlot();

      if (state.newerFormat !== undefined) throw new Error(`Memory store was written by a newer version (format ${state.newerFormat}); it is read-only here`);
      const entries = cloneEntries(state.entries);
      const forgotten = [...(state.forgottenExperiences ?? [])];
      const beforeMethods = methodIdentity(entries);
      const result = await mutate(entries, forgotten, state.methodRev ?? 0);

      if (unchanged?.()) return cloneValue(result);
      checkInvariants(entries);

      if (commitGuard && !commitGuard()) throw new Error("Memory save is no longer authorized");
      const nextState: StoreState = {
        format: MEMORY_FORMAT_VERSION,
        rev: state.rev + 1,
        methodRev: (state.methodRev ?? 0) + Number(beforeMethods !== methodIdentity(entries)),
        entries,
        forgottenExperiences: forgotten,
      };
      try {
        await this.doc.write(serializeStoreFile(nextState), commitGuard);
      } catch (error) {
        clearMemorySlot(this.doc);
        throw error;
      }
      clearMemorySlot(this.doc);
      if (kind === "content") bumpContentVersion(this.doc);

      return cloneValue(result);
    });
    const settled = run.then(() => undefined, () => undefined);
    docWriteTail.set(this.doc, settled);
    try { return await run; }
    finally { if (docWriteTail.get(this.doc) === settled) docWriteTail.delete(this.doc); }
  }
}

function parseStoreRaw(raw: string): StoreState {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Memory store is corrupt");
  }

  const file = parsed as { format?: unknown; rev?: unknown; entries?: unknown; forgottenExperiences?: unknown; methodRev?: unknown };

  if (!file || !Number.isSafeInteger(file.format) || !Array.isArray(file.entries)) throw new Error("Memory store is corrupt");
  const format = file.format as number;
  const rev = file.rev ?? 0;

  if (!isRev(rev) || (file.methodRev !== undefined && !isRev(file.methodRev))) throw new Error("Memory store is corrupt");

  if (format > MEMORY_FORMAT_VERSION) {
    const shown = file.entries.filter(hasStatusFields).map((e): MemoryEntry => ({ ...e, factId: "factId" in e && validMemoryId(e.factId) ? e.factId : e.id, formatVersion: MEMORY_FORMAT_VERSION }));

    return { format: MEMORY_FORMAT_VERSION, rev, entries: shown, forgottenExperiences: [], newerFormat: format };
  }

  const check = format === 1 ? isStoredMemoryEntry : format === 2 ? isFormat2MemoryEntry : format === MEMORY_FORMAT_VERSION ? isMemoryEntry : null;

  if (!check || !file.entries.every(check)) throw new Error("Memory store is corrupt");
  const upgraded = file.entries.filter(isStoredMemoryEntry).map(upgradeMemoryEntry);
  const ids = new Set<string>();

  for (const entry of upgraded) {
    if (ids.has(entry.id)) throw new Error("Memory store contains duplicate IDs");
    ids.add(entry.id);
  }

  if (file.forgottenExperiences !== undefined && (!Array.isArray(file.forgottenExperiences) || file.forgottenExperiences.some(id => !validMemoryId(id)))) throw new Error("Memory store is corrupt");

  const entries = format < MEMORY_FORMAT_VERSION ? upgradeLegacyEntries(upgraded) : upgraded;

  return { format: MEMORY_FORMAT_VERSION, rev, methodRev: typeof file.methodRev === "number" ? file.methodRev : 0, entries, forgottenExperiences: (file.forgottenExperiences as string[] | undefined) ?? [] };
}

function isRev(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function checkInvariants(entries: MemoryEntry[]): void {
  const byId = new Map(entries.map(e => [e.id, e]));
  const activeFacts = new Set<string>();

  for (const entry of entries) {
    if (entry.status === "active") {
      if (activeFacts.has(entry.factId)) throw new Error(`Memory invariant violated: fact ${entry.factId} has more than one active value`);
      activeFacts.add(entry.factId);
    }

    if (entry.replacedBy === undefined) continue;
    const next = byId.get(entry.replacedBy);

    if (!next) throw new Error(`Memory invariant violated: ${entry.id} is replaced by a missing entry`);

    if (next.factId !== entry.factId) throw new Error(`Memory invariant violated: ${entry.id} is replaced by an entry of another fact`);
  }

  const acyclic = new Set<string>();

  for (const start of entries) {
    const path = new Set<string>();
    let cursor: MemoryEntry | undefined = start;

    while (cursor && !acyclic.has(cursor.id)) {
      if (path.has(cursor.id)) throw new Error(`Memory invariant violated: replacement cycle through ${cursor.id}`);
      path.add(cursor.id);
      cursor = cursor.replacedBy === undefined ? undefined : byId.get(cursor.replacedBy);
    }

    for (const id of path) acyclic.add(id);
  }
}

function upgradeLegacyEntries(input: MemoryEntry[]): MemoryEntry[] {
  const entries = input.map(e => ({ ...e }));
  const byId = new Map(entries.map(e => [e.id, e]));
  const orphaned = new Set<string>();
  const older = (a: MemoryEntry, b: MemoryEntry) => (a.createdAt === b.createdAt ? a.id < b.id : a.createdAt < b.createdAt);

  for (const entry of entries) {
    if (entry.replacedBy === undefined || byId.has(entry.replacedBy)) continue;
    delete entry.replacedBy;
    orphaned.add(entry.id);
  }

  for (const start of entries) {
    const path: MemoryEntry[] = [];
    let cursor: MemoryEntry | undefined = start;

    while (cursor && !path.includes(cursor)) {
      path.push(cursor);
      cursor = cursor.replacedBy === undefined ? undefined : byId.get(cursor.replacedBy);
    }

    if (!cursor) continue;
    const oldest = path.slice(path.indexOf(cursor)).reduce((min, e) => (older(e, min) ? e : min));

    delete oldest.replacedBy;
    orphaned.add(oldest.id);
  }

  const grouped = assignFactIds(entries);
  const facts = new Map<string, MemoryEntry[]>();

  for (const entry of grouped) facts.set(entry.factId, [...(facts.get(entry.factId) ?? []), entry]);

  for (const members of facts.values()) {
    for (const entry of members) {
      if (orphaned.has(entry.id) && entry.status !== "active") entry.status = "invalid";
    }

    const active = members.filter(e => e.status === "active");

    if (active.length < 2) continue;
    const keep = active.reduce((max, e) => (e.updatedAt > max.updatedAt || (e.updatedAt === max.updatedAt && e.id > max.id) ? e : max));

    delete keep.replacedBy;

    for (const entry of active) {
      if (entry === keep) continue;
      entry.status = "replaced";
      entry.replacedBy = keep.id;
    }
  }

  return grouped;
}

function assignFactIds(entries: MemoryEntry[]): MemoryEntry[] {
  const parent = new Map(entries.map(e => [e.id, e.id]));
  const created = new Map(entries.map(e => [e.id, e.createdAt]));

  const root = (id: string): string => {
    let r = id;

    while (parent.get(r) !== r) r = parent.get(r)!;

    return r;
  };

  for (const entry of entries) {
    if (entry.replacedBy === undefined || !parent.has(entry.replacedBy)) continue;
    const a = root(entry.id);
    const b = root(entry.replacedBy);

    if (a === b) continue;
    const [keep, drop] = created.get(b)! < created.get(a)! ? [b, a] : [a, b];
    parent.set(drop, keep);
  }

  return entries.map(e => ({ ...e, factId: root(e.id) }));
}

function removeFact(entries: MemoryEntry[], forgotten: string[], factId: string): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;

    if (entry.factId !== factId) continue;

    if (entry.experience) forgotten.push(entry.experience.runId);
    forgotten.push(...interestMarks(entry));
    entries.splice(i, 1);
  }
}

export function interestText(topic: string): string {
  return `对${topic.trim()}感兴趣`;
}

function interestMarks(entry: MemoryEntry): string[] {
  const topic = extractInterestTopic(entry.text);

  return topic ? [interestMark(topic)] : [];
}

function interestMark(topic: string): string {
  const key = normalizeTriggerKey(topic);
  let a = 0x811c9dc5, b = 0x01000193;

  for (const char of key) {
    const code = char.codePointAt(0)!;
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }

  return `interest-${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

function assertCreateInput(input: { text: string; scope: MemoryScope; sourceConversationId: string }): void {
  if (!input || !validMemoryText(input.text)) throw new Error("Memory text is invalid");

  if (!isMemoryScope(input.scope)) throw new Error("Memory scope is invalid");

  if (typeof input.sourceConversationId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(input.sourceConversationId)) {
    throw new Error("Source conversation ID is invalid");
  }
}

function assertMutationIdentity(id: unknown, expectedVersion: unknown): asserts id is string {
  if (!validMemoryId(id)) throw new Error("Memory ID is invalid");

  if (!validMemoryVersion(expectedVersion)) throw new Error("Memory version is invalid");
}

function assertQuery(query: MemoryQuery): void {
  if (!query || typeof query.text !== "string" || query.text.trim().length === 0) throw new Error("Memory query text is invalid");

  if (query.url !== undefined && typeof query.url !== "string") throw new Error("Memory query URL is invalid");
}

function scopeAllows(scope: MemoryScope, hostname: string | null): boolean {
  return scope.kind === "all" || (hostname !== null && scope.hostname === hostname);
}

export function isEntryRelevant(entry: MemoryEntry, query: string): boolean {
  if (entry.version === 1 && entry.experience) return isRelevantExperience(entry.experience.topic ?? entry.text, query);

  return isRelevantMemory(entry.text, query);
}

function cloneScope(scope: MemoryScope): MemoryScope {
  return scope.kind === "all" ? { kind: "all" } : { kind: "site", hostname: scope.hostname };
}

function cloneEntries(entries: readonly MemoryEntry[]): MemoryEntry[] {
  return entries.map((entry) => {
    const cloned = { ...entry, scope: cloneScope(entry.scope) };

    if (entry.validity) cloned.validity = { ...entry.validity };

    if (entry.experience) cloned.experience = { ...entry.experience, evidence: [...entry.experience.evidence] };

    if (entry.notOnHosts) cloned.notOnHosts = [...entry.notOnHosts];

    return cloned;
  });
}

function cloneValue<T>(value: T): T {
  if (value && typeof value === "object" && isMemoryEntry(value)) return cloneEntries([value])[0] as T;

  if (Array.isArray(value) && value.every(isMemoryEntry)) return cloneEntries(value) as T;

  return value;
}

function methodIdentity(entries: MemoryEntry[]): string {
  return JSON.stringify(entries.filter(entry => entry.kind === "method").map(entry => [entry.id, entry.version, entry.status, entry.text, entry.scope, entry.factId, entry.replacedBy, entry.notOnHosts]));
}
