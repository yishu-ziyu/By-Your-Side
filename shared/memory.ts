export type MemoryScope = { kind: "all" } | { kind: "site"; hostname: string };

export type MemoryKind = "profile" | "past" | "method";

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = { profile: "关于你", past: "做过的事", method: "做事的方法" };

export type MemoryStatus = "active" | "replaced" | "invalid";

export interface MemoryValidity { start?: number; end?: number; task?: string }

export const MEMORY_FORMAT_VERSION = 3;

export interface MemoryEntry {
  id: string;
  factId: string;
  version: number;
  text: string;
  scope: MemoryScope;
  sourceConversationId: string;
  createdAt: number;
  updatedAt: number;
  experience?: { runId: string; evidence: string[]; topic?: string };
  kind: MemoryKind;
  validity?: MemoryValidity;
  date?: string;
  sourceQuote?: string;
  useCount: number;
  lastUsedAt?: number;
  status: MemoryStatus;
  replacedBy?: string;
  notOnHosts?: string[];
  formatVersion: typeof MEMORY_FORMAT_VERSION;
}

type LegacyMemoryEntry = Pick<MemoryEntry, "id" | "version" | "text" | "scope" | "sourceConversationId" | "createdAt" | "updatedAt" | "experience">;

type Format2MemoryEntry = Omit<MemoryEntry, "factId" | "formatVersion"> & { formatVersion: 2 };

export const MEMORY_QUOTE_MAX = 600;

export const MEMORY_TEXT_MAX = 2000;

export function validMemoryText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MEMORY_TEXT_MAX;
}

export function validMemoryId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
}

export function validMemoryVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function normalizeMemoryHostname(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.$/, "");

  if (!host || host.length > 253 || /[\s/\\@?#:]/.test(host)) return null;

  try {
    const normalized = new URL(`https://${host}`).hostname;

    return normalized.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? normalized : null;
  } catch { return null; }
}

export function memoryHostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;

  try {
    const parsed = new URL(url);

    return parsed.protocol === "http:" || parsed.protocol === "https:" ? normalizeMemoryHostname(parsed.hostname) : null;
  } catch { return null; }
}

export function isMemoryScope(value: unknown): value is MemoryScope {
  if (!value || typeof value !== "object") return false;
  const scope = value as MemoryScope;

  return scope.kind === "all" || (scope.kind === "site" && typeof scope.hostname === "string" && normalizeMemoryHostname(scope.hostname) === scope.hostname);
}

export function validLocalDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);

  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

export function endOfLocalDay(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];

  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export function localDateOf(ms: number): string {
  const date = new Date(ms);

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isMemoryValidity(value: unknown): value is MemoryValidity {
  if (!value || typeof value !== "object") return false;
  const v = value as MemoryValidity;

  return (v.start === undefined || Number.isFinite(v.start)) && (v.end === undefined || Number.isFinite(v.end))
    && (v.task === undefined || validMemoryId(v.task)) && (v.start !== undefined || v.end !== undefined || v.task !== undefined)
    && (v.start === undefined || v.end === undefined || v.start <= v.end);
}

export function withinValidity(validity: MemoryValidity | undefined, now: number): boolean {
  if (!validity) return true;

  if (validity.task !== undefined) return false;

  return (validity.start === undefined || validity.start <= now) && (validity.end === undefined || now <= validity.end);
}

function isLegacyMemoryEntry(value: unknown): value is LegacyMemoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as LegacyMemoryEntry;

  return validMemoryId(entry.id) && validMemoryVersion(entry.version) && validMemoryText(entry.text)
    && isMemoryScope(entry.scope) && typeof entry.sourceConversationId === "string"
    && /^[a-zA-Z0-9_-]{1,64}$/.test(entry.sourceConversationId)
    && (entry.experience === undefined || (!!entry.experience && validMemoryId(entry.experience.runId)
      && (entry.experience.topic === undefined || (typeof entry.experience.topic === "string" && entry.experience.topic.length > 0 && entry.experience.topic.length <= 200))
      && Array.isArray(entry.experience.evidence) && entry.experience.evidence.length > 0
      && entry.experience.evidence.length <= 8 && entry.experience.evidence.every(e => typeof e === "string" && e.length > 0 && e.length <= 600)))
    && Number.isFinite(entry.createdAt) && Number.isFinite(entry.updatedAt);
}

const KINDS = new Set<MemoryKind>(["profile", "past", "method"]);

const STATUSES = new Set<MemoryStatus>(["active", "replaced", "invalid"]);

type StatusFields = Omit<MemoryEntry, "factId" | "formatVersion">;

export function hasStatusFields(value: unknown): value is StatusFields {
  if (!isLegacyMemoryEntry(value)) return false;
  const entry = value as StatusFields;

  return KINDS.has(entry.kind) && STATUSES.has(entry.status)
    && Number.isSafeInteger(entry.useCount) && entry.useCount >= 0
    && (entry.lastUsedAt === undefined || Number.isFinite(entry.lastUsedAt))
    && (entry.validity === undefined || isMemoryValidity(entry.validity))
    && (entry.date === undefined || validLocalDate(entry.date))
    && (entry.sourceQuote === undefined || (typeof entry.sourceQuote === "string" && entry.sourceQuote.length > 0 && entry.sourceQuote.length <= MEMORY_QUOTE_MAX))
    && (entry.replacedBy === undefined || validMemoryId(entry.replacedBy))
    && (entry.notOnHosts === undefined || validNotOnHosts(entry.notOnHosts));
}

export function validNotOnHosts(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 50 && new Set(value).size === value.length
    && value.every(host => normalizeMemoryHostname(String(host)) === host);
}

export function usableOnHost(item: { notOnHosts?: string[] }, hostname: string | null): boolean {
  return !hostname || !item.notOnHosts?.includes(hostname);
}

export function withNotOnHost<T extends { notOnHosts?: string[] }>(item: T, hostname: string, off: boolean): T {
  const hosts = new Set(item.notOnHosts ?? []);

  if (off) hosts.add(hostname);
  else hosts.delete(hostname);
  const next = { ...item };

  if (hosts.size) next.notOnHosts = [...hosts];
  else delete next.notOnHosts;

  return next;
}

export function isMemoryEntry(value: unknown): value is MemoryEntry {
  return hasStatusFields(value) && "formatVersion" in value && value.formatVersion === MEMORY_FORMAT_VERSION && "factId" in value && validMemoryId(value.factId);
}

export function isFormat2MemoryEntry(value: unknown): value is Format2MemoryEntry {
  return hasStatusFields(value) && "formatVersion" in value && value.formatVersion === 2;
}

export function isStoredMemoryEntry(value: unknown): value is MemoryEntry | Format2MemoryEntry | LegacyMemoryEntry {
  return isMemoryEntry(value) || isFormat2MemoryEntry(value) || (isLegacyMemoryEntry(value) && !("formatVersion" in value));
}

export function upgradeMemoryEntry(entry: MemoryEntry | Format2MemoryEntry | LegacyMemoryEntry): MemoryEntry {
  if (!("formatVersion" in entry)) return { ...entry, factId: entry.id, kind: entry.experience ? "method" : "profile", useCount: 0, status: "active", formatVersion: MEMORY_FORMAT_VERSION };

  if (entry.formatVersion === 2) return { ...entry, factId: entry.id, formatVersion: MEMORY_FORMAT_VERSION };

  return entry;
}

// WHY: a fact has one current value, and what it replaced must lead to it. Writing, importing and reading all rely on this, so the rule lives in one place.
export function checkMemoryRelations(entries: readonly MemoryEntry[]): void {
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

function cutBrokenLinks(entries: MemoryEntry[], sameFactOnly: boolean): ReadonlySet<string> {
  const byId = new Map(entries.map(e => [e.id, e]));
  const orphaned = new Set<string>();
  const older = (a: MemoryEntry, b: MemoryEntry) => (a.createdAt === b.createdAt ? a.id < b.id : a.createdAt < b.createdAt);

  for (const entry of entries) {
    const next = entry.replacedBy === undefined ? undefined : byId.get(entry.replacedBy);

    if (entry.replacedBy === undefined || (next && (!sameFactOnly || next.factId === entry.factId))) continue;
    delete entry.replacedBy;
    orphaned.add(entry.id);
  }

  const checked = new Set<MemoryEntry>();

  for (const start of entries) {
    const path = new Set<MemoryEntry>();
    let cursor: MemoryEntry | undefined = start;

    while (cursor && !checked.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      cursor = cursor.replacedBy === undefined ? undefined : byId.get(cursor.replacedBy);
    }

    if (cursor && path.has(cursor)) {
      const steps = [...path];
      const oldest = steps.slice(steps.indexOf(cursor)).reduce((min, e) => (older(e, min) ? e : min));

      delete oldest.replacedBy;
      orphaned.add(oldest.id);
    }

    for (const entry of path) checked.add(entry);
  }

  return orphaned;
}

function settleFacts(entries: MemoryEntry[], orphaned: ReadonlySet<string>): MemoryEntry[] {
  const facts = new Map<string, MemoryEntry[]>();

  for (const entry of entries) facts.set(entry.factId, [...(facts.get(entry.factId) ?? []), entry]);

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

  return entries;
}

// WHY: entries already say which fact they belong to, so that is trusted and only links that contradict it are cut; forgetting a fact must still remove everything it ever held.
export function repairMemoryRelations(input: readonly MemoryEntry[]): MemoryEntry[] {
  const entries = input.map(e => ({ ...e }));

  return settleFacts(entries, cutBrokenLinks(entries, true));
}

export function upgradeLegacyRelations(input: readonly MemoryEntry[]): MemoryEntry[] {
  const entries = input.map(e => ({ ...e }));
  const orphaned = cutBrokenLinks(entries, false);

  return settleFacts(assignFactIds(entries), orphaned);
}

function assignFactIds(entries: MemoryEntry[]): MemoryEntry[] {
  const parent = new Map(entries.map(e => [e.id, e.id]));
  const created = new Map(entries.map(e => [e.id, e.createdAt]));

  const root = (id: string): string => {
    let r = id;

    while (parent.get(r) !== r) r = parent.get(r)!;

    for (let step = id; step !== r;) { const next = parent.get(step)!; parent.set(step, r); step = next; }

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

export function memoryRelationsHold(entries: readonly MemoryEntry[]): boolean {
  try { checkMemoryRelations(entries); return true; } catch { return false; }
}

export function memoryTaskUrl(text: string, currentUrl?: string): string | undefined {
  const urls = [...new Set((text.match(/https?:\/\/[^\s<>"“”]+/gu) ?? []).map(url => url.replace(/[，。；！？）)\]】]+$/gu, "")))];

  if (urls.length === 1) {
    try { return new URL(urls[0]!).href; } catch {  }
  }

  return currentUrl;
}
