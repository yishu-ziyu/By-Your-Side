import assert from "node:assert/strict";
import { test } from "node:test";

type EventListener = (source: { tabId?: number }, method: string, params?: unknown) => void;
type DetachListener = (source: { tabId?: number }) => void;
type TabUpdatedListener = (tabId: number, info: { status?: string }) => void;
type TabRemovedListener = (tabId: number) => void;

const eventListeners: EventListener[] = [];
const detachListeners: DetachListener[] = [];
const updatedListeners: TabUpdatedListener[] = [];
const removedListeners: TabRemovedListener[] = [];

const calls: Array<{ tabId: number; method: string; params?: Record<string, unknown> }> = [];
const runtimeEnabledTabs = new Set<number>();
const existingContexts = new Map<number, number[]>([[5, [10, 20]], [6, [10, 20]], [7, [10, 20]]]);
let nextWorldId = 100;
let frameIdValue = "frame-main-1";
let evalHits = 0;
let hasCursor = true;
let hasDom = true;
let translation = "";

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id" },
  debugger: {
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
      calls.push({ tabId: target.tabId, method, params });
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: frameIdValue } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: ++nextWorldId };
      if (method === "Runtime.disable") {
        runtimeEnabledTabs.delete(target.tabId);
        return {};
      }
      if (method === "Runtime.enable") {
        if (!runtimeEnabledTabs.has(target.tabId)) {
          runtimeEnabledTabs.add(target.tabId);
          for (const id of existingContexts.get(target.tabId) ?? []) {
            for (const fn of eventListeners) {
              fn({ tabId: target.tabId }, "Runtime.executionContextCreated", { context: { id, auxData: { isDefault: false } } });
            }
          }
        }
        return {};
      }
      if (method === "Runtime.evaluate") {
        evalHits += 1;
        const expr = String(params?.expression ?? "");
        const cid = params?.contextId;
        if (expr.includes("__sideagent?.cursor?.for")) return { result: { value: cid === 20 && hasCursor } };
        if (expr.includes("__bysTranslation")) return { result: { value: cid === 20 && translation === "shown" } };
        if (expr.includes("__sideagent?.dom?.resolve")) return { result: { value: cid === 20 && hasDom } };
        return { result: { value: true } };
      }
      return {};
    },
    onEvent: { addListener: (fn: EventListener) => { eventListeners.push(fn); } },
    onDetach: { addListener: (fn: DetachListener) => { detachListeners.push(fn); } },
  },
  scripting: { executeScript: async () => [{ result: translation }] },
  tabs: {
    onUpdated: { addListener: (fn: TabUpdatedListener) => { updatedListeners.push(fn); } },
    onRemoved: { addListener: (fn: TabRemovedListener) => { removedListeners.push(fn); } },
  },
};

const iso = await import("./isolated-read-context.js");
const cur = await import("./cursor-context.js");

test("isolatedReadContext 按 (tabId, frameId) 复用并响应各类失效事件", async () => {
  calls.length = 0;
  const first = await iso.isolatedReadContext(1);
  const second = await iso.isolatedReadContext(1);
  assert.equal(first, second, "同页同帧重复调用应复用隔离世界");
  assert.equal(calls.filter(c => c.method === "Page.createIsolatedWorld").length, 1);

  for (const fn of eventListeners) fn({ tabId: 1 }, "Runtime.executionContextDestroyed", { executionContextId: first });
  const afterDestroy = await iso.isolatedReadContext(1);
  assert.notEqual(afterDestroy, first);

  for (const fn of updatedListeners) fn(1, { status: "loading" });
  const afterLoading = await iso.isolatedReadContext(1);
  assert.notEqual(afterLoading, afterDestroy);

  for (const fn of eventListeners) fn({ tabId: 1 }, "Runtime.executionContextsCleared", {});
  const afterCleared = await iso.isolatedReadContext(1);
  assert.notEqual(afterCleared, afterLoading);

  for (const fn of detachListeners) fn({ tabId: 1 });
  const afterDetach = await iso.isolatedReadContext(1);
  assert.notEqual(afterDetach, afterCleared);

  for (const fn of removedListeners) fn(1);
  const afterRemoved = await iso.isolatedReadContext(1);
  assert.notEqual(afterRemoved, afterDetach);
});

test("withIsolatedReadContext 遇到 Cannot find context 时淘汰重建并重试一次", async () => {
  const seen: number[] = [];
  let attempt = 0;
  const out = await iso.withIsolatedReadContext(2, async contextId => {
    seen.push(contextId);
    if (attempt++ === 0) throw new Error("Cannot find context with specified id");
    return "ok";
  });
  assert.equal(out, "ok");
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
});

test("cursorContext 缓存已验证命中上下文且支持仅注入 domops 的 domContext", async () => {
  evalHits = 0;
  hasCursor = true;
  hasDom = true;
  const a = await cur.cursorContext(5);
  const firstHits = evalHits;
  const b = await cur.cursorContext(5);
  assert.equal(a, 20);
  assert.equal(b, 20);
  assert.equal(evalHits, firstHits, "缓存命中后不应再次遍历 Runtime.evaluate");

  for (const fn of updatedListeners) fn(5, { status: "loading" });
  const c = await cur.cursorContext(5);
  assert.equal(c, 20);
  assert.ok(evalHits > firstHits, "导航失效后应重新探测上下文");

  hasCursor = false;
  hasDom = true;
  for (const fn of eventListeners) fn({ tabId: 6 }, "Runtime.executionContextsCleared", {});
  runtimeEnabledTabs.delete(6);
  const domCtx = await cur.domContext(6);
  assert.equal(domCtx, 20);
});

test("先 isolatedReadContext 启用 Runtime.enable 后再调 domContext 与 cursorContext 仍可命中", async () => {
  hasCursor = true;
  hasDom = true;
  await iso.isolatedReadContext(7);
  const domCtx = await cur.domContext(7);
  const cursorCtx = await cur.cursorContext(7);
  assert.equal(domCtx, 20);
  assert.equal(cursorCtx, 20);

  for (const fn of eventListeners) fn({ tabId: 7 }, "Runtime.executionContextsCleared", {});
  const recovered = await cur.domContext(7);
  assert.equal(recovered, 20, "Runtime 已开启且 contexts 被清空时应 via disable/enable 重枚举恢复");
});

test("a page showing our translation is read where its original words are kept, or not at all", async () => {
  existingContexts.set(8, [10, 20]);
  assert.equal(await cur.translationContext(8), undefined);
  translation = "shown";
  assert.equal(await cur.translationContext(8), 20);
  existingContexts.set(9, [10]);
  await assert.rejects(cur.translationContext(9), /原文/);
  translation = "lost";
  await assert.rejects(cur.translationContext(8), /原文/);
  translation = "";
});
