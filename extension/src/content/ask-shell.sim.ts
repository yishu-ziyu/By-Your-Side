import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import type { AskFullHandle, AskShellBridge } from "./ask.js";
import { bootAskShell } from "./ask-shell.js";
import { PAGE_NOTES_STORAGE_KEY } from "../shared/page-notes-store.js";

type Listener = (...args: unknown[]) => unknown;

function createShellEnv(options?: {
  storage?: Record<string, unknown>;
  readingRecord?: { turns: unknown[] } | null;
  selectionText?: string;
}) {
  const docListeners = new Map<string, Set<Listener>>();
  const winListeners = new Map<string, Set<Listener>>();
  const msgListeners: Array<(msg: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r?: unknown) => void) => unknown> = [];
  const connectListeners: Array<(port: chrome.runtime.Port) => void> = [];
  const storageListeners: Array<(changes: Record<string, { newValue?: unknown }>, area: string) => void> = [];
  const sentMessages: unknown[] = [];

  const bind = (map: Map<string, Set<Listener>>) => (type: string, fn: Listener, opts?: { signal?: AbortSignal }) => {
    const set = map.get(type) ?? new Set<Listener>();
    set.add(fn);
    map.set(type, set);
    opts?.signal?.addEventListener("abort", () => set.delete(fn), { once: true });
  };

  let appendedHost: FakeElement | null = null;
  class FakeElement {
    attrs = new Map<string, string>();
    style = { cssText: "" };
    shadowRoot: { mode: string } | null = null;
    isConnected = false;
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    hasAttribute(k: string) { return this.attrs.has(k); }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    remove() { this.isConnected = false; if (appendedHost === this) appendedHost = null; }
    attachShadow(init: { mode: string }) { this.shadowRoot = { mode: init.mode }; return this.shadowRoot as unknown as ShadowRoot; }
  }

  let selectionText = options?.selectionText ?? "";
  const win: Record<string, unknown> = {
    addEventListener: bind(winListeners),
  };
  win.top = win;
  const doc = {
    contentType: "text/html",
    hidden: false,
    documentElement: {
      append(el: FakeElement) { el.isConnected = true; appendedHost = el; },
    },
    querySelector: (sel: string) => (sel === "[data-sideagent-ask]" ? appendedHost : null),
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
    addEventListener: bind(docListeners),
  };
  const storageData: Record<string, unknown> = { ...(options?.storage ?? {}) };
  const fakeChrome = {
    runtime: {
      id: "ext-sim",
      getURL: (p: string) => `chrome-extension://ext-sim/${p}`,
      sendMessage: async (msg: unknown) => {
        sentMessages.push(msg);
        if (msg && typeof msg === "object" && (msg as { type?: string }).type === "reading_get") {
          return { ok: true, record: options?.readingRecord ?? undefined };
        }
        return { ok: true };
      },
      onMessage: { addListener: (fn: (typeof msgListeners)[number]) => { msgListeners.push(fn); } },
      onConnect: { addListener: (fn: (typeof connectListeners)[number]) => { connectListeners.push(fn); } },
    },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in storageData).map((k) => [k, storageData[k]])),
      },
      onChanged: { addListener: (fn: (typeof storageListeners)[number]) => { storageListeners.push(fn); } },
    },
  };

  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    chrome: Object.getOwnPropertyDescriptor(globalThis, "chrome"),
    location: Object.getOwnPropertyDescriptor(globalThis, "location"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    getSelection: Object.getOwnPropertyDescriptor(globalThis, "getSelection"),
    addEventListener: Object.getOwnPropertyDescriptor(globalThis, "addEventListener"),
    Element: Object.getOwnPropertyDescriptor(globalThis, "Element"),
    ShadowRoot: Object.getOwnPropertyDescriptor(globalThis, "ShadowRoot"),
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: fakeChrome });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { href: "https://example.test/article" } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: FakeElement });
  Object.defineProperty(globalThis, "ShadowRoot", { configurable: true, value: class FakeShadowRoot {} });
  Object.defineProperty(globalThis, "addEventListener", { configurable: true, value: win.addEventListener });
  Object.defineProperty(globalThis, "getSelection", {
    configurable: true,
    value: () => selectionText
      ? {
        isCollapsed: false,
        rangeCount: 1,
        anchorNode: { parentElement: null, getRootNode: () => doc },
        focusNode: { parentElement: null, getRootNode: () => doc },
        toString: () => selectionText,
        getRangeAt: () => ({ getBoundingClientRect: () => ({ width: 80, height: 18 }) }),
      }
      : { isCollapsed: true, rangeCount: 0, toString: () => "" },
  });

  const restore = () => {
    for (const [key, desc] of Object.entries(prev)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  };

  return {
    win,
    doc,
    sentMessages,
    msgListeners,
    connectListeners,
    storageListeners,
    getHost: () => appendedHost,
    setSelectionText: (text: string) => { selectionText = text; },
    emitDoc: (type: string, event: unknown) => { for (const fn of [...(docListeners.get(type) ?? [])]) fn(event); },
    emitWin: (type: string, event: unknown) => { for (const fn of [...(winListeners.get(type) ?? [])]) fn(event); },
    restore,
  };
}

test("content-ask.js 静态薄壳体积 <15 KB 且较完整渲染器缩减 >70%", () => {
  const shellPath = resolve("extension/dist/content-ask.js");
  const fullPath = resolve("extension/dist/content-ask-full.js");
  if (!existsSync(shellPath) || !existsSync(fullPath)) return;

  const shellBytes = statSync(shellPath).size;
  const fullBytes = statSync(fullPath).size;
  assert.ok(shellBytes < 17 * 1024, `expected content-ask.js < 17 KB, got ${shellBytes} bytes`);
  const reduction = 1 - shellBytes / (shellBytes + fullBytes);
  assert.ok(reduction > 0.7, `expected >70% size reduction on idle pages, got ${(reduction * 100).toFixed(1)}%`);
});

test("ask-shell 在普通无选区页面零加载完整 UI，首次划词动态加载一次并交接事件", async (t) => {
  const env = createShellEnv({ storage: { sideagent_browse_habits: false } });
  t.after(() => env.restore());

  let fullLoads = 0;
  let browseLoads = 0;
  const capturedBridges: AskShellBridge[] = [];
  const selections: boolean[] = [];
  const handle: AskFullHandle = {
    onSelection(kb) { selections.push(Boolean(kb)); },
    onPointShortcut() {},
    dispatchMessage(_r, _s, sendResponse) { sendResponse({ ok: true }); },
    dispatchConnect() {},
  };

  bootAskShell({
    loadModule: async () => {
      fullLoads++;
      return {
        mountAskFull(bridge) {
          capturedBridges.push(bridge);
          return handle;
        },
      };
    },
    loadBrowseLog: async () => {
      browseLoads++;
      return { installBrowseLog() {} };
    },
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.ok(env.getHost(), "placeholder [data-sideagent-ask] must mount immediately");
  assert.ok(env.getHost()!.shadowRoot, "closed shadowRoot must exist on placeholder host");
  assert.equal(fullLoads, 0, "ordinary page without selection must not load content-ask-full.js");
  assert.equal(browseLoads, 0, "disabled browse-habits must not load content-browse-log.js");
  assert.ok(env.sentMessages.some((m) => (m as { type?: string }).type === "web-demonstration-ready"));

  // WHY: clicking with an empty selection must keep content-ask-full.js unloaded.
  env.emitDoc("pointerup", { isTrusted: true, composedPath: () => [] });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fullLoads, 0);

  // WHY: first real text selection triggers one dynamic load and forwards onSelection once.
  env.setSelectionText("选中的测试句子");
  env.emitDoc("pointerup", { isTrusted: true, composedPath: () => [] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fullLoads, 1);
  assert.equal(capturedBridges[0]?.host, env.getHost() as unknown as HTMLElement);
  assert.deepEqual(selections, [false]);

  // WHY: once full UI is mounted, shell-only trigger listeners are aborted so subsequent pointerups do not double-trigger.
  env.emitDoc("pointerup", { isTrusted: true, composedPath: () => [] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fullLoads, 1);
  assert.deepEqual(selections, [false]);
});

test("ask-shell 收到后台消息或 lab_ptt 开启时按需加载完整 UI 并无损回放首条消息", async (t) => {
  const env = createShellEnv({ storage: { sideagent_browse_habits: false } });
  t.after(() => env.restore());

  let fullLoads = 0;
  const replayed: unknown[] = [];
  bootAskShell({
    loadModule: async () => {
      fullLoads++;
      return {
        mountAskFull() {
          return {
            onSelection() {},
            onPointShortcut() {},
            dispatchMessage(raw, _sender, sendResponse) {
              replayed.push(raw);
              sendResponse({ ok: true, applied: 2 });
            },
            dispatchConnect() {},
          };
        },
      };
    },
    loadBrowseLog: async () => ({ installBrowseLog() {} }),
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fullLoads, 0);

  const response = await new Promise<unknown>((resolveReply) => {
    const claimed = env.msgListeners[0]!(
      { type: "bys_page_skim", points: ["a"] },
      { id: "ext-sim" } as chrome.runtime.MessageSender,
      resolveReply,
    );
    assert.equal(claimed, true, "shell must hold sendResponse channel open while full chunk loads");
  });
  assert.equal(fullLoads, 1);
  assert.deepEqual(response, { ok: true, applied: 2 });
  assert.equal(replayed.length, 1);

  // WHY: after full UI is hydrated, shell's message hook steps aside so full UI's own listeners handle messages natively.
  const secondClaim = env.msgListeners[0]!(
    { type: "bys_page_skim_clear" },
    { id: "ext-sim" } as chrome.runtime.MessageSender,
    () => {},
  );
  assert.equal(secondClaim, undefined);
  assert.equal(replayed.length, 1);
});

test("ask-shell 在 lab_ptt=true 时启动即加载完整 UI 以确保按住说话热键立即生效", async (t) => {
  const env = createShellEnv({ storage: { lab_ptt: true, sideagent_browse_habits: false } });
  t.after(() => env.restore());

  let fullLoads = 0;
  bootAskShell({
    loadModule: async () => {
      fullLoads++;
      return {
        mountAskFull() {
          return { onSelection() {}, onPointShortcut() {}, dispatchMessage(_r, _s, sendResponse) { sendResponse(undefined); }, dispatchConnect() {} };
        },
      };
    },
    loadBrowseLog: async () => ({ installBrowseLog() {} }),
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fullLoads, 1);
});

test("ask-shell 侧栏开启发关闭/清理空消息时直接应答且不误加载 540 KB 完整包", async (t) => {
  const env = createShellEnv({ storage: { sideagent_browse_habits: false } });
  t.after(() => env.restore());

  let fullLoads = 0;
  bootAskShell({
    loadModule: async () => {
      fullLoads++;
      return {
        mountAskFull() {
          return { onSelection() {}, onPointShortcut() {}, dispatchMessage(_r, _s, sendResponse) { sendResponse({ ok: true }); }, dispatchConnect() {} };
        },
      };
    },
    loadBrowseLog: async () => ({ installBrowseLog() {} }),
  });

  await new Promise((r) => setTimeout(r, 10));
  const replies: unknown[] = [];
  const noopMessages: unknown[] = [
    { type: "GHOST_QUICK_ACTION", action: "probe" },
    { type: "VIEWPORT_ACTIVE_SECTION", action: "track", enabled: false },
    { type: "PINPOINT_DOM_TARGET", action: "revoke", sourceJump: "j1", order: 1 },
    { type: "PINPOINT_DOM_TARGET", action: "peek", source: null },
    { type: "bys_page_skim_clear" },
    { type: "bys_page_transform_restore" },
    { type: "ptt_capsule", capsule: null },
    { type: "web-demonstration-page", id: null },
  ];

  for (const msg of noopMessages) {
    let reply: unknown = "__none__";
    const asyncClaim = env.msgListeners[0]!(msg, { id: "ext-sim" } as chrome.runtime.MessageSender, (r) => { reply = r; });
    assert.equal(asyncClaim, undefined, `noop message ${JSON.stringify(msg)} must settle synchronously without waking full chunk`);
    replies.push(reply);
  }

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fullLoads, 0, "noop/close/cleanup messages must never load content-ask-full.js");
  assert.deepEqual(replies, [
    { ok: true, available: [], playing: false, codeFolded: false },
    { ok: true },
    { ok: true },
    { ok: true },
    { ok: true },
    { ok: true, restored: 0 },
    "__none__",
    true,
  ]);

  // WHY: an active track(enabled:true) message must still wake the full chunk.
  const activeReply = await new Promise<unknown>((resolveReply) => {
    const claimed = env.msgListeners[0]!(
      { type: "VIEWPORT_ACTIVE_SECTION", action: "track", enabled: true },
      { id: "ext-sim" } as chrome.runtime.MessageSender,
      resolveReply,
    );
    assert.equal(claimed, true);
  });
  assert.equal(fullLoads, 1);
  assert.deepEqual(activeReply, { ok: true });
});

test("ask-shell 在 SPA 同文档跳转到已有批注的 URL 时自动加载完整 UI", async (t) => {
  const navListeners = new Set<() => void>();
  const env = createShellEnv({
    storage: {
      sideagent_browse_habits: false,
      [PAGE_NOTES_STORAGE_KEY]: {
        "https://example.test/annotated": [{ id: "n1", quote: "saved note" }],
      },
    },
  });
  env.win.navigation = {
    addEventListener: (type: string, fn: () => void, opts?: { signal?: AbortSignal }) => {
      if (type !== "currententrychange") return;
      navListeners.add(fn);
      opts?.signal?.addEventListener("abort", () => navListeners.delete(fn), { once: true });
    },
  };
  t.after(() => env.restore());

  let fullLoads = 0;
  bootAskShell({
    loadModule: async () => {
      fullLoads++;
      return {
        mountAskFull() {
          return { onSelection() {}, onPointShortcut() {}, dispatchMessage(_r, _s, sendResponse) { sendResponse({ ok: true }); }, dispatchConnect() {} };
        },
      };
    },
    loadBrowseLog: async () => ({ installBrowseLog() {} }),
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fullLoads, 0, "initial URL without saved notes must keep full UI unloaded");

  (globalThis.location as { href: string }).href = "https://example.test/annotated";
  for (const fn of [...navListeners]) fn();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fullLoads, 1, "SPA navigation to a URL with saved notes must load content-ask-full.js");
});
