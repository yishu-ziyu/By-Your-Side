const byTab = new Map<number, Set<number>>();

const latestKind = new Map<number, "ax" | "dom">();

const movedByTab = new Map<number, Map<number, number>>();

const generationByTab = new Map<number, number>();

const supersededAxByTab = new Map<number, { refs: Set<number>; generation: number }>();

export type AxRefLookup =
  | { status: "valid"; backendNodeId: number; generation: number }
  | { status: "stale_generation"; expectedGeneration: number; currentGeneration: number; kind: "ax" | "dom" | undefined }
  | { status: "switched_to_dom"; generation: number; previousAxGeneration: number }
  | { status: "other_tab"; ownerTabId: number }
  | { status: "missing"; generation: number; kind: "ax" | "dom" | undefined };

function bumpGeneration(tabId: number): number {
  const next = (generationByTab.get(tabId) ?? 0) + 1;

  generationByTab.set(tabId, next);

  return next;
}

export function snapshotGeneration(tabId: number): number {
  return generationByTab.get(tabId) ?? 0;
}

export function recordAxSnapshot(tabId: number, backendIds: number[]): void {
  bumpGeneration(tabId);
  supersededAxByTab.delete(tabId);
  byTab.set(tabId, new Set(backendIds));
  latestKind.set(tabId, "ax");
  movedByTab.delete(tabId);
}

export function moveAxRef(tabId: number, ref: number, backendNodeId: number): void {
  if (!isAxRef(tabId, ref)) return;
  const moved = movedByTab.get(tabId) ?? new Map<number, number>();

  moved.set(ref, backendNodeId);
  movedByTab.set(tabId, moved);
}

export function addAxRefs(tabId: number, backendIds: number[]): void {
  if (latestKind.get(tabId) !== "ax") {
    bumpGeneration(tabId);
    supersededAxByTab.delete(tabId);
  }

  const known = byTab.get(tabId) ?? new Set<number>();

  for (const id of backendIds) known.add(id);
  byTab.set(tabId, known);
  latestKind.set(tabId, "ax");
}

export function isAxRef(tabId: number, ref: number): boolean {
  return byTab.get(tabId)?.has(ref) ?? false;
}

export function isAxNode(tabId: number, backendNodeId: number): boolean {
  return isAxRef(tabId, backendNodeId) || [...(movedByTab.get(tabId)?.values() ?? [])].includes(backendNodeId);
}

export function axRefState(tabId: number, ref: number, expectedGeneration?: number): AxRefLookup {
  const generation = snapshotGeneration(tabId);
  const kind = latestKind.get(tabId);

  if (expectedGeneration !== undefined && expectedGeneration !== generation) {
    return { status: "stale_generation", expectedGeneration, currentGeneration: generation, kind };
  }

  if (isAxRef(tabId, ref)) {
    return { status: "valid", backendNodeId: movedByTab.get(tabId)?.get(ref) ?? ref, generation };
  }

  if (kind === "dom") {
    const superseded = supersededAxByTab.get(tabId);

    if (superseded?.refs.has(ref)) {
      return { status: "switched_to_dom", generation, previousAxGeneration: superseded.generation };
    }

    return { status: "missing", generation, kind };
  }

  const owner = [...byTab].find(([otherTab, refs]) => otherTab !== tabId && refs.has(ref))?.[0];

  if (owner !== undefined) return { status: "other_tab", ownerTabId: owner };

  return { status: "missing", generation, kind };
}

export function axBackendNodeFor(tabId: number, ref: number | null, expectedGeneration?: number): number | undefined {
  if (ref === null) return undefined;
  const state = axRefState(tabId, ref, expectedGeneration);

  if (state.status === "valid") return state.backendNodeId;

  if (state.status === "stale_generation") {
    const mode = state.kind === "dom" ? "已切回 DOM 快照模式" : "已被新快照替换";
    const error = new Error(`ref @${ref} 属于旧快照代数 ${state.expectedGeneration}（当前代数 ${state.currentGeneration}，${mode}），未执行。请重新 snapshot。`);

    throw Object.assign(error, { executionFact: "not_executed" as const, code: "STALE_SNAPSHOT_GENERATION" as const });
  }

  if (state.status !== "other_tab") return undefined;
  const error = new Error(`ref @${ref} 来自标签页 ${state.ownerTabId} 的快照，这次操作落在标签页 ${tabId}，未执行。请带 tabId=${state.ownerTabId} 重试；ref 本身仍有效，不必重新 snapshot。`);

  throw Object.assign(error, { executionFact: "not_executed" as const });
}

export function clearAxSnapshot(tabId: number): void {
  const previousRefs = byTab.get(tabId);
  const previousGeneration = snapshotGeneration(tabId);

  if (previousRefs && previousRefs.size > 0 && latestKind.get(tabId) === "ax") {
    supersededAxByTab.set(tabId, { refs: new Set(previousRefs), generation: previousGeneration });
  } else {
    supersededAxByTab.delete(tabId);
  }

  byTab.delete(tabId);
  movedByTab.delete(tabId);
  latestKind.set(tabId, "dom");
  bumpGeneration(tabId);
}

export function snapshotRefKind(tabId: number): "ax" | "dom" | undefined {
  return latestKind.get(tabId);
}

export function invalidateAxOnRouteChange(tabId: number): void {
  byTab.delete(tabId);
  movedByTab.delete(tabId);
  latestKind.delete(tabId);
  supersededAxByTab.delete(tabId);
  bumpGeneration(tabId);
}

if (typeof chrome !== "undefined" && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") invalidateAxOnRouteChange(tabId);
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    byTab.delete(tabId);
    movedByTab.delete(tabId);
    latestKind.delete(tabId);
    supersededAxByTab.delete(tabId);
  });
}
