import { sendCommand } from "../debugger.js";
import { assertSameDocument } from "../observation-document.js";
import type { ToolExecutionFact } from "../../../../shared/protocol.js";

export type ReadGuard = (() => Promise<void>) & {
  readonly kind: "read";
  checkNow?: () => void;
};

export type WriteGuard = (() => Promise<void>) & {
  readonly kind: "write";
  checkNow?: () => void;
  noteEffect: () => void;
};

export type DispatchGuard = (() => Promise<void>) & {
  readonly kind?: "read" | "write";
  checkNow?: () => void;
  noteEffect?: () => void;
};

export interface GuardPair {
  read: ReadGuard;
  write: WriteGuard;
}

export function isWriteGuard(guard: DispatchGuard | undefined): guard is WriteGuard {
  return !!guard && typeof guard.noteEffect === "function" && guard.kind !== "read";
}

export function readGuardOf(guard: DispatchGuard | GuardPair | undefined): ReadGuard | undefined {
  if (!guard) return undefined;

  if (typeof guard === "object" && "read" in guard) return guard.read;

  if (guard.kind === "read") return guard as ReadGuard;

  return Object.assign(async () => guard(), { kind: "read" as const, checkNow: guard.checkNow });
}

export function writeGuardOf(guard: DispatchGuard | GuardPair | undefined): WriteGuard | undefined {
  if (!guard) return undefined;

  if (typeof guard === "object" && "write" in guard) return guard.write;

  if (isWriteGuard(guard)) return guard;

  return undefined;
}

export function notExecuted(error: unknown): Error {
  const err = error instanceof Error ? error : new Error(String(error));
  const reported = err as Error & { executionFact?: ToolExecutionFact };

  if (reported.executionFact !== "unknown" && reported.executionFact !== "executed") reported.executionFact = "not_executed";

  return err;
}

export class CdpObjectArg {
  constructor(readonly objectId: string) {}
}

async function resolveBackendObjectId(
  tabId: number,
  backendNodeId: number,
  executionContextId?: number,
  expectedDocumentId?: string,
  readGuard?: ReadGuard,
): Promise<string> {
  const resolved = await sendCommand<{ object?: { objectId?: string } }>(
    tabId,
    "DOM.resolveNode",
    executionContextId !== undefined ? { backendNodeId, executionContextId } : { backendNodeId },
    readGuard,
  );
  const objectId = resolved.object?.objectId;

  if (!objectId) throw Object.assign(notExecuted(new Error("节点无法解析（页面可能已变化）")), { staleNode: true as const });

  if (expectedDocumentId) {
    try { await assertSameDocument(tabId, expectedDocumentId); }
    catch (error) { throw notExecuted(error); }
  }

  return objectId;
}

export async function readOnBackendNode<T>(
  tabId: number,
  backendNodeId: number,
  functionDeclaration: string,
  args?: unknown[],
  executionContextId?: number,
  expectedDocumentId?: string,
  guard?: DispatchGuard | GuardPair,
): Promise<T> {
  const readGuard = readGuardOf(guard) ?? Object.assign(async () => {}, { kind: "read" as const });
  const objectId = await resolveBackendObjectId(tabId, backendNodeId, executionContextId, expectedDocumentId, readGuard);
  const result = await sendCommand<{
    result?: { value?: T };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(
    tabId,
    "Runtime.callFunctionOn",
    args
      ? { objectId, functionDeclaration, arguments: args.map((value) => (value instanceof CdpObjectArg ? { objectId: value.objectId } : { value })), returnByValue: true }
      : { objectId, functionDeclaration, returnByValue: true },
    readGuard,
  );

  if (result.exceptionDetails) {
    throw Object.assign(notExecuted(new Error(
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "页面内读取失败",
    )), { staleNode: true as const });
  }

  return result.result?.value as T;
}

export async function mutateOnBackendNode<T>(
  tabId: number,
  backendNodeId: number,
  functionDeclaration: string,
  args?: unknown[],
  executionContextId?: number,
  expectedDocumentId?: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<T> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);
  const objectId = await resolveBackendObjectId(tabId, backendNodeId, executionContextId, expectedDocumentId, readGuard);
  const result = await sendCommand<{
    result?: { value?: T };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(
    tabId,
    "Runtime.callFunctionOn",
    args
      ? { objectId, functionDeclaration, arguments: args.map((value) => (value instanceof CdpObjectArg ? { objectId: value.objectId } : { value })), returnByValue: true }
      : { objectId, functionDeclaration, returnByValue: true },
    writeGuard ?? readGuard,
  );

  writeGuard?.noteEffect();

  if (result.exceptionDetails) {
    const fact: ToolExecutionFact = writeGuard || !readGuard ? "unknown" : "not_executed";

    throw Object.assign(new Error(
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "页面内执行失败",
    ), { executionFact: fact });
  }

  return result.result?.value as T;
}

export async function callOnBackendNode<T>(
  tabId: number,
  backendNodeId: number,
  functionDeclaration: string,
  args?: unknown[],
  executionContextId?: number,
  expectedDocumentId?: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<T> {
  if (beforeDispatch && !writeGuardOf(beforeDispatch)) {
    return readOnBackendNode(tabId, backendNodeId, functionDeclaration, args, executionContextId, expectedDocumentId, beforeDispatch);
  }

  return mutateOnBackendNode(tabId, backendNodeId, functionDeclaration, args, executionContextId, expectedDocumentId, beforeDispatch);
}

export async function ensureDomOps(tabId: number, beforeDispatch?: DispatchGuard | GuardPair): Promise<void> {
  const guard = readGuardOf(beforeDispatch);

  await guard?.();
  guard?.checkNow?.();
  await chrome.scripting.executeScript({
    injectImmediately: true,
    target: { tabId },
    files: ["content-domops.js"],
    world: "ISOLATED",
  });
}

export async function ensureEffectScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ injectImmediately: true, target: { tabId }, files: ["content-effect.js"], world: "ISOLATED" });
}

export async function ensureCursor(tabId: number, beforeDispatch?: DispatchGuard | GuardPair): Promise<void> {
  const guard = readGuardOf(beforeDispatch);

  await guard?.();
  guard?.checkNow?.();
  await chrome.scripting.executeScript({
    injectImmediately: true,
    target: { tabId },
    files: ["content-cursor.js"],
    world: "ISOLATED",
  });
}

export type DomEnvelope<T> = { ok: true; value: T } | { ok: false; error: string };

export function unwrapDomEnvelope<T>(envelope: unknown, missingMessage = "页面脚本未返回结构化结果"): T {
  if (!envelope || typeof envelope !== "object" || typeof (envelope as { ok?: unknown }).ok !== "boolean") {
    throw new Error(missingMessage);
  }

  const typed = envelope as DomEnvelope<T>;

  if (!typed.ok) throw new Error(typed.error);

  return typed.value;
}

export async function callDomOp<Result>(
  tabId: number,
  method: string,
  args: unknown[],
  documentId?: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<Result> {
  const envelope = await callDom(
    tabId,
    (name: string, callArgs: unknown[]) => {
      const ns = window.__sideagent as (SideAgentNamespace & { domEnvelope?: (m: string, a: unknown[]) => unknown }) | undefined;

      if (!ns?.domEnvelope) return { ok: false as const, error: "domops 未注入" };

      return ns.domEnvelope(name, callArgs);
    },
    [method, args],
    documentId,
    beforeDispatch,
  );

  return unwrapDomEnvelope<Result>(envelope);
}

// WHY: Chrome 的 executeScript 见到 undefined 参数会整次拒绝，脚本不执行。末尾省略的可选参数本来就等于没传，去掉即可；中间的照旧报错。
function withoutTrailingUndefined<Args extends unknown[]>(args: Args): Args {
  let end = args.length;

  while (end > 0 && args[end - 1] === undefined) end -= 1;

  return (end === args.length ? args : args.slice(0, end)) as Args;
}

export async function readDom<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  args: Args,
  documentId?: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<Awaited<Result>> {
  const guard = readGuardOf(beforeDispatch);

  await guard?.();
  guard?.checkNow?.();

  try {
    const results = await chrome.scripting.executeScript<Args, Result>({
      injectImmediately: true,
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
      world: "ISOLATED",
      func,
      args: withoutTrailingUndefined(args),
    });
    const first = results[0];

    if (!first) throw notExecuted(new Error("页面脚本未返回结果"));

    return first.result as Awaited<Result>;
  } catch (error) {
    throw notExecuted(error);
  }
}

export async function callDom<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  args: Args,
  documentId?: string,
  beforeDispatch?: DispatchGuard | GuardPair,
): Promise<Awaited<Result>> {
  const readGuard = readGuardOf(beforeDispatch);
  const writeGuard = writeGuardOf(beforeDispatch);

  if (beforeDispatch && !writeGuard) {
    return readDom(tabId, func, args, documentId, readGuard);
  }

  await (writeGuard ?? readGuard)?.();
  (writeGuard ?? readGuard)?.checkNow?.();
  writeGuard?.noteEffect();
  const results = await chrome.scripting.executeScript<Args, Result>({
    injectImmediately: true,
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    world: "ISOLATED",
    func,
    args: withoutTrailingUndefined(args),
  });

  writeGuard?.noteEffect();
  const first = results[0];

  if (!first) throw new Error("页面脚本未返回结果");

  return first.result as Awaited<Result>;
}
