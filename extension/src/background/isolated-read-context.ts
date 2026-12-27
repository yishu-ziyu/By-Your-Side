import { sendCommand } from "./debugger.js";

const contextsByTab = new Map<number, Map<string, number>>();
const mainFrameByTab = new Map<number, string>();
const inFlight = new Map<string, Promise<number>>();
const tabEpoch = new Map<number, number>();
const runtimeEnabled = new Set<number>();

let listening = false;

function bumpEpoch(tabId: number): number {
  const next = (tabEpoch.get(tabId) ?? 0) + 1;
  tabEpoch.set(tabId, next);
  return next;
}

export function invalidateIsolatedReadContext(tabId: number, contextId?: number): void {
  if (contextId === undefined) {
    bumpEpoch(tabId);
    contextsByTab.delete(tabId);
    mainFrameByTab.delete(tabId);
    return;
  }
  const byFrame = contextsByTab.get(tabId);
  if (!byFrame) return;
  for (const [frameId, id] of [...byFrame]) {
    if (id === contextId) byFrame.delete(frameId);
  }
  if (!byFrame.size) contextsByTab.delete(tabId);
}

function clearTab(tabId: number): void {
  invalidateIsolatedReadContext(tabId);
  runtimeEnabled.delete(tabId);
}

function ensureListeners(): void {
  if (listening) return;
  listening = true;
  chrome.debugger.onEvent?.addListener((source, method, params) => {
    if (source.tabId == null) return;
    const p = params as { executionContextId?: number } | undefined;
    if (method === "Runtime.executionContextDestroyed" && p?.executionContextId !== undefined) {
      invalidateIsolatedReadContext(source.tabId, p.executionContextId);
    } else if (method === "Runtime.executionContextsCleared") {
      invalidateIsolatedReadContext(source.tabId);
    }
  });
  chrome.debugger.onDetach?.addListener(source => {
    if (source.tabId != null) clearTab(source.tabId);
  });
  chrome.tabs.onUpdated?.addListener((tabId, info) => {
    if (info.status === "loading") invalidateIsolatedReadContext(tabId);
  });
  chrome.tabs.onRemoved?.addListener(tabId => {
    clearTab(tabId);
  });
}

export function isContextMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Cannot find context|execution context with specified id|context was destroyed/i.test(message);
}

async function resolveFrameId(tabId: number, frameId?: string): Promise<string> {
  if (frameId) return frameId;
  const cached = mainFrameByTab.get(tabId);
  if (cached) return cached;
  const epoch = tabEpoch.get(tabId) ?? 0;
  const tree = await sendCommand<{ frameTree?: { frame?: { id?: string } } }>(tabId, "Page.getFrameTree");
  const resolved = tree.frameTree?.frame?.id;
  if (!resolved) throw new Error("无法建立隔离读取上下文，操作未执行。");
  if ((tabEpoch.get(tabId) ?? 0) === epoch) mainFrameByTab.set(tabId, resolved);
  return resolved;
}

export async function isolatedReadContext(tabId: number, frameId?: string): Promise<number> {
  ensureListeners();
  const epoch = tabEpoch.get(tabId) ?? 0;
  const checkDocument = () => {
    if ((tabEpoch.get(tabId) ?? 0) !== epoch) throw new Error("页面已切换，请重新读取。");
  };
  const targetFrame = await resolveFrameId(tabId, frameId);
  checkDocument();
  const existing = contextsByTab.get(tabId)?.get(targetFrame);
  if (existing !== undefined) return existing;

  const flightKey = `${tabId}\0${epoch}\0${targetFrame}`;
  const pending = inFlight.get(flightKey);
  if (pending) return pending;

  const task = (async () => {
    if (!runtimeEnabled.has(tabId)) {
      await sendCommand(tabId, "Runtime.enable").then(() => {
        if ((tabEpoch.get(tabId) ?? 0) === epoch) runtimeEnabled.add(tabId);
      }, () => {});
    }
    checkDocument();
    const world = await sendCommand<{ executionContextId?: number }>(tabId, "Page.createIsolatedWorld", {
      frameId: targetFrame,
      worldName: "sideagent-trusted-read",
      grantUniveralAccess: false,
    });
    checkDocument();
    if (!Number.isInteger(world.executionContextId)) throw new Error("隔离读取上下文不可用，操作未执行。");
    const contextId = world.executionContextId!;
    if ((tabEpoch.get(tabId) ?? 0) === epoch) {
      let byFrame = contextsByTab.get(tabId);
      if (!byFrame) {
        byFrame = new Map();
        contextsByTab.set(tabId, byFrame);
      }
      byFrame.set(targetFrame, contextId);
    }
    return contextId;
  })().finally(() => {
    inFlight.delete(flightKey);
  });

  inFlight.set(flightKey, task);
  return task;
}

export async function withIsolatedReadContext<T>(
  tabId: number,
  run: (contextId: number) => Promise<T>,
  frameId?: string,
): Promise<T> {
  const contextId = await isolatedReadContext(tabId, frameId);
  try {
    return await run(contextId);
  } catch (error) {
    if (!isContextMissingError(error)) throw error;
    invalidateIsolatedReadContext(tabId, contextId);
    if (!frameId) mainFrameByTab.delete(tabId);
    const fresh = await isolatedReadContext(tabId, frameId);
    return await run(fresh);
  }
}
