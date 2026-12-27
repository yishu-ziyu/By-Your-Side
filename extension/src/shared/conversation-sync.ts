import type { ConversationSummary } from "../../../shared/protocol.js";

// WHY: the agent keeps a default runtime for page and model commands even before the first actual conversation.
export function isBlankHome(summary: ConversationSummary): boolean {
  return summary.id === "default" && summary.isUntitled === true && summary.state === "idle"
    && !summary.runId && !summary.renamed && !summary.site && !summary.checkpoint && !summary.ending && !summary.waiting && !summary.continuing;
}

export interface SyncResolutionInput {
  selectedConversationId: string;
  clearGeneration: string;
  listKnown: boolean;
  knownIds: ReadonlySet<string>;
  requestedId?: string;
  validRequestedId: boolean;
  panelClearGeneration?: string;
}

export interface SyncResolution {
  missedClear: boolean;
  targetId: string;
  shouldSelectInPanel: boolean;
}

// WHY: 离线侧栏重连会回传清空前的旧 conversationId；用清空代数与权威列表拦截，防止把已删会话重新写回存储。
export function resolveBackgroundSyncTarget(input: SyncResolutionInput): SyncResolution {
  if (input.clearGeneration !== "" && input.panelClearGeneration !== undefined && input.panelClearGeneration !== input.clearGeneration) {
    return { missedClear: true, targetId: "default", shouldSelectInPanel: true };
  }

  if (!input.validRequestedId || !input.requestedId) {
    return { missedClear: false, targetId: input.selectedConversationId, shouldSelectInPanel: false };
  }

  if (input.listKnown && input.requestedId !== "default" && !input.knownIds.has(input.requestedId)) {
    return { missedClear: false, targetId: "default", shouldSelectInPanel: true };
  }

  return { missedClear: false, targetId: input.requestedId, shouldSelectInPanel: true };
}

export function pruneStaleConversationIds(
  existingIds: Iterable<string>,
  authoritativeList: readonly ConversationSummary[],
  listKnown: boolean,
): string[] {
  if (!listKnown) return [];
  const keep = new Set(authoritativeList.map(c => c.id));
  const removed: string[] = [];

  for (const id of existingIds) {
    if (!keep.has(id)) removed.push(id);
  }

  return removed;
}

export function didMissClearGeneration(observed: string | null, incoming: string | undefined): incoming is string {
  return Boolean(incoming) && observed !== null && incoming !== observed;
}

export function ensureClearedConversations(list: readonly ConversationSummary[], now = Date.now()): ConversationSummary[] {
  return list.length > 0
    ? [...list]
    : [{ id: "default", title: "新会话", mode: "act", state: "idle", createdAt: now, updatedAt: now }];
}
