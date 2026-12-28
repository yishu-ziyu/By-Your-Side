import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClientMessage, parseServerMessage, executionKey } from "../../../shared/protocol.js";
import { parseDeliveryReceipt } from "../relay.js";

function createStateHarness(initialSession: Record<string, unknown> = {}) {
  const sessionData: Record<string, unknown> = structuredClone(initialSession);
  const setCalls: Array<Record<string, unknown>> = [];
  const tabs = new Map<number, { id: number; url: string; title: string; active: boolean; windowId: number; groupId?: number }>();
  let activeTabId: number | undefined;
  let removedListener: ((tabId: number) => void) | undefined;

  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionData[key] !== undefined ? structuredClone(sessionData[key]) : undefined }),
        set: async (obj: Record<string, unknown>) => {
          setCalls.push(structuredClone(obj));
          Object.assign(sessionData, structuredClone(obj));
        },
        remove: async (key: string) => { delete sessionData[key]; },
      },
    },
    tabs: {
      get: async (id: number) => {
        const tab = tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return tab;
      },
      query: async (q: { active?: boolean }) => {
        if (q.active && activeTabId !== undefined) {
          const tab = tabs.get(activeTabId);
          return tab ? [tab] : [];
        }
        return [...tabs.values()];
      },
      onRemoved: {
        addListener: (fn: (tabId: number) => void) => { removedListener = fn; },
      },
    },
    windows: {
      getLastFocused: async () => ({ id: 1, focused: true }),
    },
    tabGroups: {
      update: async () => ({}),
    },
  };

  return {
    sessionData,
    setCalls,
    tabs,
    setActiveTab: (id: number | undefined) => { activeTabId = id; },
    removeTab: (id: number) => {
      tabs.delete(id);
      removedListener?.(id);
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

test("state.ts: atomic workingTabs+tabResources write, TabAccessDeniedError, and multi-window visibility", async () => {
  const legacyKey = executionKey("conv-legacy");
  const leadA = executionKey("conv-a");
  const leadB = executionKey("conv-b");
  const harness = createStateHarness({
    workingTabs: { [legacyKey]: 20, [leadB]: 30 },
    tabResources: {
      "30": { tabId: 30, conversationId: "conv-a", mode: "exclusive", collaborators: [leadA] },
    },
  });
  harness.tabs.set(10, { id: 10, url: "https://a.example", title: "A", active: true, windowId: 1 });
  harness.tabs.set(20, { id: 20, url: "https://legacy.example", title: "Legacy", active: false, windowId: 1 });
  harness.tabs.set(30, { id: 30, url: "https://foreign.example", title: "Foreign", active: false, windowId: 1 });
  harness.tabs.set(40, { id: 40, url: "https://fallback.example", title: "Fallback", active: true, windowId: 1 });
  harness.setActiveTab(40);

  const state = await import("./state.js");

  await state.setWorkingTab(20, legacyKey);
  const legacySet = harness.setCalls.at(-1);
  assert.ok(legacySet, "legacy binding write should call chrome.storage.session.set");
  assert.ok("workingTabs" in legacySet && "tabResources" in legacySet, "workingTabs and tabResources must be written together");
  const legacyResources = legacySet.tabResources as Record<string, { conversationId: string; collaborators: string[] }>;
  assert.equal(legacyResources["20"]?.conversationId, "conv-legacy");
  assert.deepEqual(legacyResources["20"]?.collaborators, [legacyKey]);

  await state.setWorkingTab(10, leadA);
  const aSet = harness.setCalls.at(-1);
  assert.ok(aSet && "workingTabs" in aSet && "tabResources" in aSet);
  assert.equal((aSet.tabResources as Record<string, { conversationId: string }>)["10"]?.conversationId, "conv-a");

  let foreignErr: unknown;
  try {
    await state.resolveWorkingTab(undefined, leadB);
  } catch (err) {
    foreignErr = err;
  }

  assert.equal(state.isTabAccessDeniedError(foreignErr), true);
  assert.equal((harness.sessionData.workingTabs as Record<string, number>)[leadB], 30);

  let explicitForeignErr: unknown;
  try {
    await state.resolveWorkingTab(30, leadB);
  } catch (err) {
    explicitForeignErr = err;
  }
  assert.equal(state.isTabAccessDeniedError(explicitForeignErr), true);

  harness.tabs.delete(10);
  harness.setActiveTab(40);
  const replaced = await state.resolveWorkingTab(undefined, leadA);
  assert.equal(replaced.id, 40);

  harness.tabs.set(50, { id: 50, url: "https://w.example", title: "W", active: false, windowId: 1 });
  const leadW = executionKey("conv-w");
  const workerW = executionKey("conv-w", "worker-1");
  await state.setWorkingTab(50, leadW);
  let workerDenied: unknown;
  try {
    await state.resolveWorkingTab(50, workerW);
  } catch (err) {
    workerDenied = err;
  }
  assert.equal(state.isTabAccessDeniedError(workerDenied), true);
  assert.equal((workerDenied as { executionFact?: string })?.executionFact, "not_executed");

  state.setVisibleConversationId("conv-c");
  state.setWindowVisibleConversation(1, "conv-a");
  state.setWindowVisibleConversation(2, "conv-b");
  assert.equal(state.shouldActivateForKey(executionKey("conv-a"), 1), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-b"), 1), false);
  assert.equal(state.shouldActivateForKey(executionKey("conv-b"), 2), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-a"), 2), false);
  assert.equal(state.shouldActivateForKey(executionKey("conv-a")), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-b")), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-c")), false);
  assert.equal(state.shouldActivateForKey(executionKey("conv-a", "worker-1"), 1), false);

  state.clearWindowVisibleConversation(2);
  assert.equal(state.shouldActivateForKey(executionKey("conv-b")), false);
  assert.equal(state.shouldActivateForKey(executionKey("conv-a")), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-b"), 2), false);

  state.clearWindowVisibleConversation();
  assert.equal(state.shouldActivateForKey(executionKey("conv-c")), true);
  assert.equal(state.shouldActivateForKey(executionKey("conv-a")), false);
});

test("protocol.ts & relay.ts: structured objects without JSON roundtrip, prototype guards, and frozen memory upgrades", () => {
  const statusObj = { type: "status", state: "idle" };
  const parsedStatus = parseServerMessage(statusObj);
  assert.equal(parsedStatus, statusObj);

  const clientObj = { type: "user_message", text: "hello" };
  const parsedClient = parseClientMessage(clientObj);
  assert.equal(parsedClient, clientObj);

  assert.equal(parseServerMessage({ type: "constructor" }), null);
  assert.equal(parseServerMessage(Object.create({ type: "status", state: "idle" })), null);

  const protoInjected: Record<string, unknown> = { type: "user_message", text: "hi" };
  Object.defineProperty(protoInjected, "__proto__", { value: { polluted: true }, enumerable: true });
  assert.equal(parseClientMessage(protoInjected), null);

  const nestedInjected = { type: "user_message", text: "hi", context: Object.defineProperty({ tabId: 1, title: "t", url: "https://e.com" }, "constructor", { value: {}, enumerable: true }) };
  assert.equal(parseClientMessage(nestedInjected), null);

  const withGetter = Object.defineProperty({ type: "status" }, "state", { get: () => "idle", enumerable: true });
  assert.equal(parseServerMessage(withGetter), null);

  const cyclic: Record<string, unknown> = { type: "status", state: "idle" };
  cyclic.self = cyclic;
  assert.equal(parseServerMessage(cyclic), null);

  const legacyEntry = deepFreeze({
    id: "m1",
    version: 1,
    text: "prefer concise",
    scope: { kind: "all" as const },
    sourceConversationId: "default",
    createdAt: 1,
    updatedAt: 1,
  });
  const frozenMemoryResult = deepFreeze({
    type: "memory_result",
    requestId: "req-1",
    ok: true,
    action: "list",
    entries: [legacyEntry],
  });
  const parsedMemResult = parseServerMessage(frozenMemoryResult);
  assert.ok(parsedMemResult && parsedMemResult.type === "memory_result");
  assert.equal(parsedMemResult.entries?.[0]?.formatVersion, 3);
  assert.equal(parsedMemResult.entries?.[0]?.factId, "m1");
  assert.equal("formatVersion" in legacyEntry, false);

  const frozenMemoryEvent = deepFreeze({
    type: "agent_event",
    event: {
      kind: "memory",
      action: "saved",
      entries: [legacyEntry],
      replaced: [legacyEntry],
    },
  });
  const parsedMemEvent = parseServerMessage(frozenMemoryEvent);
  assert.ok(parsedMemEvent && parsedMemEvent.type === "agent_event" && parsedMemEvent.event.kind === "memory");
  assert.equal(parsedMemEvent.event.entries[0]?.formatVersion, 3);
  assert.equal(parsedMemEvent.event.replaced?.[0]?.formatVersion, 3);

  const frozenErrorEvent = deepFreeze({
    type: "agent_event",
    event: {
      kind: "error",
      message: "boom",
      modelConnection: { provider: "custom", modelId: "m", runId: "r1" },
    },
  });
  const parsedErrEvent = parseServerMessage(frozenErrorEvent);
  assert.ok(parsedErrEvent && parsedErrEvent.type === "agent_event" && parsedErrEvent.event.kind === "error");
  assert.equal(parsedErrEvent.event.modelConnection, undefined);
  assert.ok(frozenErrorEvent.event.modelConnection);

  const receiptOriginal = { type: "user_message", text: "retry" };
  const receipt = parseDeliveryReceipt({ seq: 3, ok: false, original: receiptOriginal });
  assert.equal(receipt?.original, receiptOriginal);
});

test("control.ts: shouldAcknowledgePauseEcho converges remote pause echo safely", async () => {
  const control = await import("../../../shared/control.js");
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: "user", hasRunningStep: false }), true);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: null, hasRunningStep: false }), true);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "agent", teamPhase: "user", scope: "page", membersAllBlocked: true, hasRunningStep: false }), true);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "agent", teamPhase: "user", scope: "page", membersAllBlocked: false, hasRunningStep: false }), false);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: "user", hasRunningStep: true }), false);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: "restoring", hasRunningStep: false }), false);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: "user", hasRunningStep: false, incomingAsk: "new ask", currentAsk: null }), false);
  assert.equal(control.shouldAcknowledgePauseEcho({ owner: "user", teamPhase: "user", hasRunningStep: false, incomingAsk: "same", currentAsk: "same" }), true);

  const team = new control.TeamControl();
  team.snapshotAndFreeze([
    { sessionId: "main", role: "lead", activity: "running" },
    { sessionId: "w1", role: "worker", activity: "running" },
  ]);
  team.beginDrain();
  team.markDrained("main");
  team.markDrained("w1");
  team.commitUser(1);
  team.beginRestore();
  team.markRestored("main");
  assert.equal(team.view()?.phase, "partial");
});

test("工作页在预检后关闭，后台重启也不误用当前活动页", async () => {
  const key = executionKey("closed");
  const h = createStateHarness({workingTabs:{[key]:10}});
  h.tabs.set(11, {id:11, url:"https://active.example", title:"active", active:true, windowId:1});
  h.setActiveTab(11);
  const stateAt = (name:string):Promise<typeof import("./state.js")> => import("./state.js?run=" + name);
  const state = await stateAt("closing");
  await state.assertTargetTabOpen(undefined,key);
  h.removeTab(10);
  await assert.rejects(state.resolveWorkingTab(undefined, key), /已关闭/);
  const restored = await stateAt("after-close");
  await assert.rejects(restored.assertTargetTabOpen(undefined,key), /已关闭/);
  await assert.rejects(restored.resolveWorkingTab(undefined,key), /已关闭/);
  await restored.setWorkingTab(11,key);
  assert.equal((await restored.resolveWorkingTab(undefined,key)).id, 11);
});

test("等待模型时切到别的窗口，浮窗任务仍读取原窗口，关掉原窗不串页",async()=>{
  const harness=createStateHarness();
  const first={id:12,windowId:1,title:"A",url:"https://a.example",active:true};
  const other={id:22,windowId:2,title:"B",url:"https://b.example",active:true};
  const api=globalThis.chrome;
  Object.assign(api.tabs,{query:async(q:{windowId?:number})=>[...harness.tabs.values()].filter(t=>t.windowId===(q.windowId??2))});
  Object.assign(api.windows,{getLastFocused:async()=>({id:2})});
  harness.tabs.set(12,first); harness.tabs.set(22,other);
  const state=await import("./state.js");
  const k=executionKey("pop-ctx");
  state.rememberRequestWindow("pop-ctx",1);
  assert.equal((await state.resolveReadableTab(undefined,k)).id,12);
  harness.tabs.delete(12);
  await assert.rejects(state.resolveReadableTab(undefined,k),/没有可读取/);
  state.rememberRequestWindow("pop-ctx",undefined);
  assert.equal((await state.resolveReadableTab(undefined,k)).id,22);
});
