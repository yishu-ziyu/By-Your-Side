import { normalizeBaseRouteUrl } from "../../../shared/tab-activity.js";
import { readCurrentDocument } from "./exec/page-readiness.js";
import { getTabRouteIdentity, noteTabSnapshotObserved } from "./live-tab-activity.js";

interface ObservedIdentity {
  documentId: string;
  baseRouteKey: string;
  userRouteEpoch: number;
}

const observed = new Map<string, ObservedIdentity>();

const keyOf = (tabId: number, member: string) => `${tabId}:${member}`;

const stale = () => Object.assign(new Error("页面文档已变化，旧目标未执行。请重新 snapshot 或 read_element 核对当前页面和目标。"), { code: "STALE_DOCUMENT", executionFact: "not_executed" as const });

export async function withObservedDocumentIdentity<T>(
  tabId: number,
  member: string,
  read: (before: Awaited<ReturnType<typeof readCurrentDocument>>) => Promise<T>,
  check = () => {},
): Promise<{ value: T; documentId: string | null }> {
  check();
  const before = await readCurrentDocument(tabId);
  check();
  const result = await read(before);
  check();
  const after = await readCurrentDocument(tabId);
  check();

  if (before?.documentId && after?.documentId !== before.documentId) throw stale();

  if (before?.url && after?.url && normalizeBaseRouteUrl(before.url) !== normalizeBaseRouteUrl(after.url)) throw stale();

  if (after?.documentId) {
    noteTabSnapshotObserved(member, tabId, after.url, after.documentId);
    recordObservedDocument(tabId, member, after.documentId, after.url);
  }

  return { value: result, documentId: after?.documentId ?? null };
}

export function recordObservedDocument(tabId: number, member: string, documentId: string, url?: string): void {
  const key = keyOf(tabId, member);

  if (observed.size >= 512 && !observed.has(key)) observed.delete(observed.keys().next().value!);
  const live = getTabRouteIdentity(tabId);
  const baseRouteKey = url ? normalizeBaseRouteUrl(url) : live.baseRouteKey;

  observed.set(key, { documentId, baseRouteKey, userRouteEpoch: live.userRouteEpoch });
}

export function refreshObservedDocument(tabId: number, member: string, documentId: string | null, url: string): void {
  const key = keyOf(tabId, member);

  if (!documentId) {
    observed.delete(key);

    return;
  }

  recordObservedDocument(tabId, member, documentId, url);
}

export async function assertObservedDocument(tabId: number, member: string, targets: ReadonlyArray<string | undefined>): Promise<string | null> {
  const current = await readCurrentDocument(tabId);
  const expected = observed.get(keyOf(tabId, member));
  const live = getTabRouteIdentity(tabId);

  if (expected) {
    if (live.userRouteEpoch !== expected.userRouteEpoch) throw stale();

    const docChanged = current?.documentId !== expected.documentId;
    const routeChanged = Boolean(expected.baseRouteKey && current?.url && normalizeBaseRouteUrl(current.url) !== expected.baseRouteKey);

    if ((docChanged || routeChanged) && targets.some(target => target?.startsWith("@"))) throw stale();
  }

  return current?.documentId ?? null;
}

export async function assertSameDocument(tabId: number, expected: string | null): Promise<void> {
  if (expected && (await readCurrentDocument(tabId))?.documentId !== expected) throw stale();
}
