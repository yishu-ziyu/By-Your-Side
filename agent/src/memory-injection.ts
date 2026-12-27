import { isObjectValue as record } from "../../shared/record.js";
import type { MemoryEntry } from "../../shared/memory.js";
import type { TaskHistoryEntry } from "../../shared/task-history.js";
import { RUN_CONTEXT_HEADER } from "./context-fit.js";

const ITEM_START = "[HOST MEMORY ITEM v1]";
const ITEM_END = "[/HOST MEMORY ITEM]";
const LEGACY_MEMORY_PREFIX = "- [memory ";
const TASK_SECTION_LIST = ["# Tasks you did for this user before", "# Plans and recent events still in effect"] as const;
const TASK_SECTIONS = new Set<string>(TASK_SECTION_LIST);
const MEMORY_LINE = /^- \[memory ([^\s;\]]+) v\d+[;\]]/;
const DIGEST_CACHE_MAX = 1024;
const encoder = new TextEncoder();
const digestCache = new Map<string, string>();

interface CachedMemorySource {
  id: string;
  version: number;
  text: string;
  status: MemoryEntry["status"];
  kind: MemoryEntry["kind"];
  createdAt: number;
  updatedAt: number;
  scope: MemoryEntry["scope"];
  validity: MemoryEntry["validity"];
  notOnHosts: MemoryEntry["notOnHosts"];
  experience: MemoryEntry["experience"];
  source: HostMemorySource;
}

interface CachedTaskSource {
  id: string;
  conversationId: string;
  goal: string;
  page: string | undefined;
  revisions: TaskHistoryEntry["revisions"];
  hosts: TaskHistoryEntry["hosts"];
  outcome: TaskHistoryEntry["outcome"];
  summary: string;
  done: string | undefined;
  unfinished: TaskHistoryEntry["unfinished"];
  startedAt: number | null;
  endedAt: number;
  date: string | undefined;
  validity: TaskHistoryEntry["validity"];
  notOnHosts: TaskHistoryEntry["notOnHosts"];
  title: string | undefined;
  next: string | undefined;
  source: HostMemorySource;
}

const memorySourceCache = new WeakMap<MemoryEntry, CachedMemorySource>();
const taskSourceCache = new WeakMap<TaskHistoryEntry, CachedTaskSource>();

export function taskFingerprint(task: TaskHistoryEntry): string {
  return JSON.stringify([task.id, task.conversationId, task.goal, task.page, task.revisions, task.hosts, task.outcome, task.summary, task.done, task.unfinished, task.startedAt, task.endedAt, task.date, task.validity, task.notOnHosts, task.title, task.next]);
}

export function memoryFingerprint(entry: MemoryEntry): string {
  return JSON.stringify([entry.id, entry.version, entry.text, entry.scope, entry.kind, entry.status, entry.validity, entry.notOnHosts, entry.experience, entry.createdAt, entry.updatedAt]);
}

export interface HostMemorySource { kind: "memory" | "task"; id: string; fingerprint: string }
export interface HostMemoryRefs {
  hasHostMemory: boolean;
  memoryIds: Set<string>;
  taskIds: Set<string>;
  hasLegacyTasks: boolean;
}
type ContextMessage = { role: string; customType?: string; content?: unknown };

async function sha256HexCached(cacheKey: string, payload: string): Promise<string> {
  const cached = digestCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(payload));
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  if (digestCache.size >= DIGEST_CACHE_MAX) digestCache.delete(digestCache.keys().next().value!);
  digestCache.set(cacheKey, hex);
  return hex;
}

function sameMemoryFields(entry: MemoryEntry, cached: CachedMemorySource): boolean {
  return entry.id === cached.id
    && entry.version === cached.version
    && entry.text === cached.text
    && entry.status === cached.status
    && entry.kind === cached.kind
    && entry.createdAt === cached.createdAt
    && entry.updatedAt === cached.updatedAt
    && entry.scope === cached.scope
    && entry.validity === cached.validity
    && entry.notOnHosts === cached.notOnHosts
    && entry.experience === cached.experience;
}

function sameTaskFields(task: TaskHistoryEntry, cached: CachedTaskSource): boolean {
  return task.id === cached.id
    && task.conversationId === cached.conversationId
    && task.goal === cached.goal
    && task.page === cached.page
    && task.revisions === cached.revisions
    && task.hosts === cached.hosts
    && task.outcome === cached.outcome
    && task.summary === cached.summary
    && task.done === cached.done
    && task.unfinished === cached.unfinished
    && task.startedAt === cached.startedAt
    && task.endedAt === cached.endedAt
    && task.date === cached.date
    && task.validity === cached.validity
    && task.notOnHosts === cached.notOnHosts
    && task.title === cached.title
    && task.next === cached.next;
}

async function memorySourceFor(entry: MemoryEntry): Promise<HostMemorySource> {
  const hit = memorySourceCache.get(entry);
  if (hit && sameMemoryFields(entry, hit)) return hit.source;
  const raw = memoryFingerprint(entry);
  const fingerprint = await sha256HexCached(`m:${raw}`, raw);
  const source: HostMemorySource = { kind: "memory", id: entry.id, fingerprint };
  memorySourceCache.set(entry, {
    id: entry.id,
    version: entry.version,
    text: entry.text,
    status: entry.status,
    kind: entry.kind,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    scope: entry.scope,
    validity: entry.validity,
    notOnHosts: entry.notOnHosts,
    experience: entry.experience,
    source,
  });
  return source;
}

async function taskSourceFor(task: TaskHistoryEntry): Promise<HostMemorySource> {
  const hit = taskSourceCache.get(task);
  if (hit && sameTaskFields(task, hit)) return hit.source;
  const raw = taskFingerprint(task);
  const fingerprint = await sha256HexCached(`t:${raw}`, raw);
  const source: HostMemorySource = { kind: "task", id: task.id, fingerprint };
  taskSourceCache.set(task, {
    id: task.id,
    conversationId: task.conversationId,
    goal: task.goal,
    page: task.page,
    revisions: task.revisions,
    hosts: task.hosts,
    outcome: task.outcome,
    summary: task.summary,
    done: task.done,
    unfinished: task.unfinished,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    date: task.date,
    validity: task.validity,
    notOnHosts: task.notOnHosts,
    title: task.title,
    next: task.next,
    source,
  });
  return source;
}

export async function hostMemorySources(entries: readonly MemoryEntry[], tasks: readonly TaskHistoryEntry[]): Promise<HostMemorySource[]> {
  if (!entries.length && !tasks.length) return [];
  const results = new Array<HostMemorySource>(entries.length + tasks.length);
  let pending: Array<Promise<void>> | null = null;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const hit = memorySourceCache.get(entry);
    if (hit && sameMemoryFields(entry, hit)) {
      results[i] = hit.source;
      continue;
    }
    const index = i;
    (pending ??= []).push(memorySourceFor(entry).then(source => { results[index] = source; }));
  }

  const offset = entries.length;
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i]!;
    const hit = taskSourceCache.get(task);
    if (hit && sameTaskFields(task, hit)) {
      results[offset + i] = hit.source;
      continue;
    }
    const index = offset + i;
    (pending ??= []).push(taskSourceFor(task).then(source => { results[index] = source; }));
  }

  if (pending) await Promise.all(pending);
  return results;
}

export function hostMemoryBlock(source: HostMemorySource, text: string): string {
  return `${ITEM_START}\n${JSON.stringify({ source, text })}\n${ITEM_END}`;
}

function textPart(value: unknown): value is { type: "text"; text: string } {
  return record(value) && value.type === "text" && typeof value.text === "string";
}

function firstText(message: ContextMessage): string | undefined {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return undefined;
  for (const part of message.content) {
    if (textPart(part)) return part.text;
  }
  return undefined;
}

function forEachText(message: ContextMessage, visit: (text: string) => void): void {
  if (typeof message.content === "string") {
    visit(message.content);
    return;
  }
  if (!Array.isArray(message.content)) return;
  for (const part of message.content) {
    if (textPart(part)) visit(part.text);
  }
}

function owned(message: ContextMessage): boolean {
  return message.role !== "assistant" && (message.customType === "run-context" || (message.role === "user" && (firstText(message)?.startsWith(RUN_CONTEXT_HEADER) ?? false)));
}

function mayContainHostMemory(text: string): boolean {
  return text.includes(ITEM_START)
    || text.includes(LEGACY_MEMORY_PREFIX)
    || text.includes(TASK_SECTION_LIST[0])
    || text.includes(TASK_SECTION_LIST[1]);
}

function scanTextRefs(text: string, refs: HostMemoryRefs): void {
  if (!mayContainHostMemory(text)) return;
  const hasStart = text.includes(ITEM_START);
  const hasLegacy = text.includes(LEGACY_MEMORY_PREFIX);
  if (hasStart || hasLegacy) refs.hasHostMemory = true;
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line === ITEM_START && lines[index + 2] === ITEM_END) {
      refs.hasHostMemory = true;
      const source = sourceOf(lines[index + 1]!);
      if (source?.kind === "memory") refs.memoryIds.add(source.id);
      else if (source?.kind === "task") refs.taskIds.add(source.id);
      index += 2;
      continue;
    }
    if (TASK_SECTIONS.has(line)) {
      refs.hasHostMemory = true;
      refs.hasLegacyTasks = true;
      continue;
    }
    if (line.startsWith(LEGACY_MEMORY_PREFIX)) {
      const id = MEMORY_LINE.exec(line)?.[1];
      if (id !== undefined) {
        refs.hasHostMemory = true;
        refs.memoryIds.add(id);
      }
    }
  }
}

export function extractHostMemoryRefs(messages: readonly ContextMessage[]): HostMemoryRefs {
  const refs: HostMemoryRefs = { hasHostMemory: false, memoryIds: new Set(), taskIds: new Set(), hasLegacyTasks: false };
  for (const message of messages) {
    if (!owned(message)) continue;
    forEachText(message, text => scanTextRefs(text, refs));
  }
  return refs;
}

export function hasHostMemory(messages: readonly ContextMessage[]): boolean {
  for (const message of messages) {
    if (!owned(message)) continue;
    let found = false;
    forEachText(message, text => {
      if (found || !mayContainHostMemory(text)) return;
      if (text.includes(ITEM_START) || text.includes(LEGACY_MEMORY_PREFIX) || text.split("\n").some(line => TASK_SECTIONS.has(line))) {
        found = true;
      }
    });
    if (found) return true;
  }
  return false;
}

function sourceKey(source: HostMemorySource): string {
  return JSON.stringify([source.kind, source.id, source.fingerprint]);
}

function sourceOf(line: string): HostMemorySource | null {
  try {
    const value: unknown = JSON.parse(line);
    if (!record(value) || !record(value.source) || typeof value.text !== "string") return null;
    const source = value.source;
    return (source.kind === "memory" || source.kind === "task") && typeof source.id === "string" && typeof source.fingerprint === "string"
      ? { kind: source.kind, id: source.id, fingerprint: source.fingerprint } : null;
  } catch { return null; }
}

function scrub(text: string, valid: ReadonlySet<string>, legacy: ReadonlySet<string>): string {
  if (!mayContainHostMemory(text)) return text;
  const lines = text.split("\n");
  if (lines.some(line => TASK_SECTIONS.has(line)) && lines.some(line => /^- \d{4}-\d{2}-\d{2} \[/.test(line))) {
    return `${text.startsWith(RUN_CONTEXT_HEADER) ? RUN_CONTEXT_HEADER + "\n" : ""}[An older automatic memory snapshot was retired. Current memory is supplied again from the records still permitted for this request.]`;
  }
  const kept: string[] = [];
  let dropping = false;
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (line === ITEM_START && lines[index + 2] === ITEM_END) {
      const source = sourceOf(lines[index + 1]!);
      if (source && valid.has(sourceKey(source))) kept.push(line, lines[index + 1]!, ITEM_END);
      else changed = true;
      index += 2;
      dropping = false;
      continue;
    }
    const id = MEMORY_LINE.exec(line)?.[1];
    if (id !== undefined) {
      dropping = !legacy.has(id);
      if (!dropping) kept.push(line);
      else changed = true;
      continue;
    }
    if (dropping && line && !line.startsWith("- ") && !line.startsWith("#")) {
      changed = true;
      continue;
    }
    dropping = false;
    kept.push(line);
  }
  return changed ? kept.join("\n") : text;
}

export function scrubHostMemory<T extends ContextMessage>(messages: readonly T[], sources: HostMemorySource[], legacy: ReadonlySet<string>): T[] {
  const valid = new Set(sources.map(sourceKey));
  // WHY: preserve original message object identity when no block is scrubbed so downstream WeakMap caches stay warm.
  return messages.map(message => {
    if (!owned(message)) return message;
    if (typeof message.content === "string") {
      const next = scrub(message.content, valid, legacy);
      return next === message.content ? message : { ...message, content: next };
    }
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map(part => {
      if (!textPart(part)) return part;
      const next = scrub(part.text, valid, legacy);
      if (next === part.text) return part;
      changed = true;
      return { ...part, text: next };
    });
    return changed ? { ...message, content } : message;
  });
}
