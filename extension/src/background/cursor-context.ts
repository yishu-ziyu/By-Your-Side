import { sendCommand } from "./debugger.js";
import { notExecuted, readDom } from "./exec/page-call.js";

const contexts = new Map<number, Set<number>>();
const verifiedCursor = new Map<number, number>();
const verifiedDom = new Map<number, number>();
const verifiedTranslation = new Map<number, number>();

let listening = false;

export function invalidateExtensionContext(tabId: number, contextId?: number): void {
  if (contextId === undefined) {
    contexts.delete(tabId);
    verifiedCursor.delete(tabId);
    verifiedDom.delete(tabId);
    verifiedTranslation.delete(tabId);
    return;
  }
  contexts.get(tabId)?.delete(contextId);
  if (verifiedCursor.get(tabId) === contextId) verifiedCursor.delete(tabId);
  if (verifiedDom.get(tabId) === contextId) verifiedDom.delete(tabId);
  if (verifiedTranslation.get(tabId) === contextId) verifiedTranslation.delete(tabId);
}

function listen(): void {
  if (listening) return;
  listening = true;
  chrome.debugger.onEvent?.addListener((source, method, params) => {
    if (source.tabId == null) return;
    const p = params as { context?: { id: number; auxData?: { isDefault?: boolean } }; executionContextId?: number };

    if (method === "Runtime.executionContextCreated" && p.context && !p.context.auxData?.isDefault) {
      const ids = contexts.get(source.tabId) ?? new Set<number>();
      ids.add(p.context.id);
      contexts.set(source.tabId, ids);
    } else if (method === "Runtime.executionContextDestroyed" && p.executionContextId !== undefined) {
      invalidateExtensionContext(source.tabId, p.executionContextId);
    } else if (method === "Runtime.executionContextsCleared") {
      invalidateExtensionContext(source.tabId);
    }
  });
  chrome.debugger.onDetach?.addListener(source => {
    if (source.tabId != null) invalidateExtensionContext(source.tabId);
  });
  chrome.tabs?.onUpdated?.addListener((tabId, info) => {
    if (info.status === "loading") invalidateExtensionContext(tabId);
  });
  chrome.tabs?.onRemoved?.addListener(tabId => {
    invalidateExtensionContext(tabId);
  });
}

async function scanContexts(tabId: number, predicate: string): Promise<number | undefined> {
  for (const contextId of contexts.get(tabId) ?? []) {
    const result = await sendCommand<{ result?: { value?: boolean } }>(tabId, "Runtime.evaluate", {
      contextId,
      returnByValue: true,
      expression: `globalThis.chrome?.runtime?.id === ${JSON.stringify(chrome.runtime.id)} && ${predicate}`,
    }).catch(() => null);

    if (result?.result?.value) return contextId;
  }

  return undefined;
}

async function probeContext(tabId: number, cache: Map<number, number>, predicate: string, errorMessage: string): Promise<number> {
  listen();
  const cached = cache.get(tabId);
  if (cached !== undefined) return cached;
  await sendCommand(tabId, "Runtime.enable");

  const first = await scanContexts(tabId, predicate);
  if (first !== undefined) {
    cache.set(tabId, first);
    return first;
  }

  const disabled = await sendCommand(tabId, "Runtime.disable").then(() => true, () => false);
  if (disabled) contexts.delete(tabId);
  await sendCommand(tabId, "Runtime.enable");

  const retried = await scanContexts(tabId, predicate);
  if (retried !== undefined) {
    cache.set(tabId, retried);
    return retried;
  }

  throw new Error(errorMessage);
}

if (typeof chrome !== "undefined" && chrome.debugger) listen();

export async function cursorContext(tabId: number): Promise<number> {
  return probeContext(
    tabId,
    verifiedCursor,
    "!!globalThis.__sideagent?.cursor?.for",
    "标注执行环境已失效，操作未执行；请重新 snapshot 后重试",
  );
}

export async function domContext(tabId: number): Promise<number> {
  return probeContext(
    tabId,
    verifiedDom,
    "!!globalThis.__sideagent?.dom?.resolve",
    "页面操作执行环境不可用，操作未执行；请重新 snapshot 后重试",
  );
}

const ORIGINAL_UNREADABLE = "页面上有译文，但读不到原文，没有操作；请先还原译文或刷新页面，再重新 snapshot。";

// WHY: only the extension's own world knows the words our translation replaced; the page's world and the trusted read world would judge a button by the translation. Undefined means the page shows none, and any world will do.
export async function translationContext(tabId: number): Promise<number | undefined> {
  const found = await readDom(tabId, () => globalThis.__bysTranslation?.used ? "shown" : document.documentElement?.dataset.bysTranslated === "true" ? "lost" : "", []);
  if (!found) return undefined;
  if (found === "lost") throw notExecuted(new Error(ORIGINAL_UNREADABLE));
  return probeContext(tabId, verifiedTranslation, "globalThis.top === globalThis && !!globalThis.__bysTranslation?.wordsOf", ORIGINAL_UNREADABLE).catch(error => { throw notExecuted(error); });
}
