import assert from "node:assert/strict";
import { test } from "node:test";
import { executionKey } from "../../../shared/protocol.js";
import { FILL_UNDO_SUBMIT } from "../relay.js";

type Listener = (event: unknown) => void;

class StubElement {
  tagName: string;
  localName: string;
  isConnected = true;
  textContent = "";
  attrs = new Map<string, string>();
  ownerDocument: StubDocument;
  shadowRoot = null;
  parentElement: StubElement | null = null;
  nodeType = 1;
  rect = { x: 10, y: 10, width: 80, height: 30, left: 10, top: 10, right: 90, bottom: 40 };

  constructor(tagName: string, doc: StubDocument, text = "") {
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this.ownerDocument = doc;
    this.textContent = text;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getBoundingClientRect() {
    return this.rect;
  }

  getClientRects() {
    return this.rect.width > 0 && this.rect.height > 0 ? [this.rect] : [];
  }

  scrollIntoView(): void {}

  closest(): null { return null; }

  checkVisibility(): boolean { return true; }

  contains(other: unknown): boolean {
    return other === this;
  }

  getRootNode() {
    return this.ownerDocument;
  }
}

class StubFormElement extends StubElement {
  method = "post";
  elements: StubElement[] = [];

  constructor(doc: StubDocument, method = "post", tokens: string[] = []) {
    super("form", doc);
    this.method = method;
    this.elements = tokens.map((token) => {
      const input = new StubElement("input", doc);
      input.setAttribute("data-sideagent-undo", token);
      return input;
    });
  }
}

class StubDocument {
  elements: StubElement[] = [];
  defaultView: unknown = null;
  listeners = new Map<string, Array<{ fn: Listener; capture: boolean }>>();
  pointMap = new Map<string, StubElement>();
  documentElement = { scrollHeight: 1000 };
  body = { scrollHeight: 1000 };

  addEventListener(type: string, fn: Listener, capture = false): void {
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: unknown): void {
    const list = this.listeners.get(type) ?? [];
    for (const item of list) {
      if (item.capture) item.fn(event);
    }
    for (const item of list) {
      if (!item.capture) item.fn(event);
    }
  }

  querySelectorAll(selector: string): StubElement[] {
    if (selector === "*") return this.elements;
    if (selector === "iframe") return [];
    return [];
  }

  elementFromPoint(x: number, y: number): StubElement | null {
    return this.pointMap.get(`${x},${y}`) ?? null;
  }
}

function installEnvironment() {
  const sentMessages: Array<Record<string, unknown>> = [];
  let runtimeMessageListener: ((msg: unknown, sender: unknown) => void) | undefined;
  const tabUpdatedListeners: Array<(tabId: number, change: Record<string, unknown>) => void> = [];
  const tabRemovedListeners: Array<(tabId: number) => void> = [];
  const windowListeners = new Map<string, Set<() => void>>();

  let probeResult: unknown = null;
  let readResult: unknown = null;
  let docId = "doc-1";

  const chromeStub = {
    runtime: {
      id: "ext-test-id",
      sendMessage: async (msg: Record<string, unknown>) => {
        sentMessages.push(msg);
      },
      onMessage: {
        addListener: (fn: (msg: unknown, sender: unknown) => void) => {
          runtimeMessageListener = fn;
        },
      },
      onConnect: { addListener: () => {} },
    },
    windows: {
      getLastFocused: async () => ({ id: 1, focused: true }),
      onRemoved: { addListener: () => {} },
    },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, url: "https://example.test/form", title: "Form" }),
      query: async () => [],
      onUpdated: {
        addListener: (fn: (tabId: number, change: Record<string, unknown>) => void) => {
          tabUpdatedListeners.push(fn);
        },
      },
      onRemoved: {
        addListener: (fn: (tabId: number) => void) => {
          tabRemovedListeners.push(fn);
        },
      },
    },
    scripting: {
      executeScript: async (opts: { args?: unknown[] }) => {
        const op = opts.args?.[0];
        if (op === "probe") return [{ documentId: docId, result: probeResult }];
        if (op === "read") return [{ documentId: docId, result: readResult }];
        return [{ documentId: docId, result: { url: "https://example.test/form", readyState: "complete" } }];
      },
    },
    debugger: {
      attach: async () => {},
      detach: async () => {},
      getTargets: async () => [],
      sendCommand: async (_target: unknown, method: string, params?: { expression?: string }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "Runtime.evaluate") {
          if (params?.expression?.includes('"read"')) return { result: { value: readResult } };
          return { result: { value: true } };
        }
        return {};
      },
      onDetach: { addListener: () => {} },
      onEvent: { addListener: () => {} },
    },
    storage: {
      session: {
        get: async () => ({}),
        set: async () => {},
        remove: async () => {},
      },
      local: {
        get: async () => ({}),
        set: async () => {},
        remove: async () => {},
      },
    },
  };

  const doc = new StubDocument();
  const win = {
    __sideagent: undefined as
      | {
          dom?: {
            rememberPoint(x: number, y: number): { remembered: true; tag: string };
            confirmPoint(x: number, y: number): { same: true };
            rectOf(target: string): { x: number; y: number; width: number; height: number };
            confirmForClick(target: string): unknown;
            hitTestAt(target: string, x: number, y: number): { hit: true };
          };
        }
      | undefined,
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    location: { origin: "https://example.test", pathname: "/form", href: "https://example.test/form" },
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
    addEventListener: (name: string, fn: () => void) => {
      const set = windowListeners.get(name) ?? new Set<() => void>();
      set.add(fn);
      windowListeners.set(name, set);
    },
    removeEventListener: (name: string, fn: () => void) => {
      windowListeners.get(name)?.delete(fn);
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    top: null as unknown,
    parent: null as unknown,
    frameElement: null,
  };
  win.top = win;
  win.parent = win;
  doc.defaultView = win;

  const g = globalThis as Record<string, unknown>;
  g.chrome = chromeStub;
  g.window = win;
  g.document = doc;
  g.HTMLFormElement = StubFormElement;
  g.HTMLAnchorElement = class StubAnchorElement extends StubElement {};
  g.HTMLElement = StubElement;
  g.HTMLInputElement = class StubInputElement extends StubElement {};
  g.HTMLTextAreaElement = class StubTextAreaElement extends StubElement {};
  g.HTMLSelectElement = class StubSelectElement extends StubElement {};
  g.getComputedStyle = win.getComputedStyle;

  return {
    sentMessages,
    doc,
    win,
    setProbe: (value: unknown) => { probeResult = value; },
    setRead: (value: unknown) => { readResult = value; },
    setDocId: (value: string) => { docId = value; },
    deliverRuntimeMessage: (msg: unknown, tabId = 7) => {
      runtimeMessageListener?.(msg, { id: "ext-test-id", tab: { id: tabId }, documentId: docId });
    },
    fireWindowEvent: (name: "pagehide" | "beforeunload") => {
      for (const fn of [...(windowListeners.get(name) ?? [])]) fn();
    },
    countWindowListeners: (name: "pagehide" | "beforeunload") => windowListeners.get(name)?.size ?? 0,
  };
}

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const handle = realSetTimeout(fn, ms, ...args);
  if ((ms ?? 0) >= 1000) handle.unref?.();
  return handle;
}) as typeof globalThis.setTimeout;

const env = installEnvironment();
const inputMod = await import("./exec/input.js") as Record<string, unknown>;
const fillUndoMod = await import("./fill-undo.js");
await import("../content/domops.js");

test("V-3: toolCallId-scoped action target attribution isolates concurrent calls and bounds registry to 64", () => {
  const recordActionTarget = inputMod.recordActionTarget as
    | ((callId: string | undefined, target: { target: string; label: string; tabId: number; url: string }) => void)
    | undefined;
  const takeActionTarget = inputMod.takeActionTarget as
    | ((callId?: string) => { target: string; label: string; tabId: number; url: string } | null)
    | undefined;

  assert.equal(typeof recordActionTarget, "function", "recordActionTarget must be exported");
  assert.equal(typeof takeActionTarget, "function", "takeActionTarget must be exported");

  const targetA = { target: "@1", label: "Save", tabId: 1, url: "https://a.test" };
  const targetB = { target: "@2", label: "Filter", tabId: 2, url: "https://b.test" };
  const targetLegacy = { target: "@9", label: "Legacy", tabId: 9, url: "https://legacy.test" };

  recordActionTarget!(undefined, targetLegacy);
  recordActionTarget!("conv-1\0main\0call-A", targetA);
  recordActionTarget!("conv-1\0main\0call-B", targetB);

  assert.deepEqual(takeActionTarget!("conv-1\0main\0call-C"), null);
  assert.deepEqual(takeActionTarget!("conv-1\0main\0call-B"), targetB);
  assert.deepEqual(takeActionTarget!("conv-1\0main\0call-B"), null);
  assert.deepEqual(takeActionTarget!("conv-1\0main\0call-A"), targetA);
  assert.deepEqual(takeActionTarget!("conv-1\0main\0call-A"), null);
  assert.deepEqual(takeActionTarget!(), targetLegacy);
  assert.deepEqual(takeActionTarget!(), null);

  for (let i = 0; i < 70; i++) {
    recordActionTarget!(`call-${i}`, { target: `@${i}`, label: `L${i}`, tabId: 1, url: "https://bound.test" });
  }
  for (let i = 0; i < 6; i++) {
    assert.equal(takeActionTarget!(`call-${i}`), null);
  }
  for (let i = 6; i < 70; i++) {
    assert.equal(takeActionTarget!(`call-${i}`)?.label, `L${i}`);
  }
});

test("VI-3: validation-prevented submit keeps fill-undo alive; SPA preventDefault and unprevented submit lock/navigate it", async () => {
  const waitTick = () => new Promise((resolve) => globalThis.setTimeout(resolve, 15));

  env.setDocId("doc-submit-1");
  env.setProbe({ token: "tok-prevented", name: "Title", kind: "text", sensitive: false, state: { value: "old" } });
  env.setRead({ value: "new" });
  const writePrevented = await fillUndoMod.beforeWrite(executionKey("conv-submit"), 7, { target: "@1" }, true, { value: "new" });
  await writePrevented.done();
  assert.equal(fillUndoMod.fillUndoView("conv-submit")?.state, "ready");

  env.sentMessages.length = 0;
  const invalidForm = new StubFormElement(env.doc, "post", ["tok-prevented"]);
  const preventedEvent = {
    isTrusted: true,
    target: invalidForm,
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.addEventListener("submit", (ev) => {
    if (ev === preventedEvent) {
      invalidForm.elements[0]?.setAttribute("aria-invalid", "true");
      (ev as { defaultPrevented: boolean }).defaultPrevented = true;
    }
  }, false);
  env.doc.dispatch("submit", preventedEvent);

  await waitTick();
  for (const msg of env.sentMessages) env.deliverRuntimeMessage(msg, 7);
  assert.equal(env.sentMessages.length, 0, "validation-rejected submit must not emit FILL_UNDO_SUBMIT");
  assert.equal(fillUndoMod.fillUndoView("conv-submit")?.state, "ready");
  assert.equal(env.countWindowListeners("pagehide"), 0);
  assert.equal(env.countWindowListeners("beforeunload"), 0);

  env.sentMessages.length = 0;
  const allowedPost = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "post", ["tok-prevented"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.dispatch("submit", allowedPost);
  await waitTick();
  assert.equal(env.sentMessages.length, 1);
  assert.equal(env.sentMessages[0]?.type, FILL_UNDO_SUBMIT);
  assert.equal(env.sentMessages[0]?.navigated, undefined);
  for (const msg of env.sentMessages) env.deliverRuntimeMessage(msg, 7);
  assert.equal(fillUndoMod.fillUndoView("conv-submit")?.state, "submitted");

  env.sentMessages.length = 0;
  const unloadPost = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "post", ["tok-unload"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.dispatch("submit", unloadPost);
  env.fireWindowEvent("pagehide");
  await waitTick();
  assert.equal(env.sentMessages.length, 1, "pagehide must flush submit once without double-sending on timer");
  assert.deepEqual(env.sentMessages[0], { type: FILL_UNDO_SUBMIT, tokens: ["tok-unload"] });

  env.sentMessages.length = 0;
  const beforeUnloadPost = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "post", ["tok-bu"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.dispatch("submit", beforeUnloadPost);
  env.fireWindowEvent("beforeunload");
  await waitTick();
  assert.equal(env.sentMessages.length, 1);
  assert.deepEqual(env.sentMessages[0], { type: FILL_UNDO_SUBMIT, tokens: ["tok-bu"] });

  env.sentMessages.length = 0;
  const allowedGet = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "get", ["tok-get"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.dispatch("submit", allowedGet);
  await waitTick();
  assert.equal(env.sentMessages.length, 1);
  assert.deepEqual(env.sentMessages[0], { type: FILL_UNDO_SUBMIT, tokens: ["tok-get"], navigated: true });

  env.sentMessages.length = 0;
  const spaGet = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "get", ["tok-get-spa"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.addEventListener("submit", (ev) => {
    if (ev === spaGet) (ev as { defaultPrevented: boolean }).defaultPrevented = true;
  }, false);
  env.doc.dispatch("submit", spaGet);
  await waitTick();
  assert.equal(env.sentMessages.length, 1);
  assert.deepEqual(env.sentMessages[0], { type: FILL_UNDO_SUBMIT, tokens: ["tok-get-spa"] });

  env.sentMessages.length = 0;
  const invalidGetForm = new StubFormElement(env.doc, "get", ["tok-get-invalid"]);
  (invalidGetForm.elements[0] as unknown as { validity: { valid: boolean } }).validity = { valid: false };
  const invalidGet = {
    isTrusted: true,
    target: invalidGetForm,
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.addEventListener("submit", (ev) => {
    if (ev === invalidGet) (ev as { defaultPrevented: boolean }).defaultPrevented = true;
  }, false);
  env.doc.dispatch("submit", invalidGet);
  await waitTick();
  assert.equal(env.sentMessages.length, 0);

  env.sentMessages.length = 0;
  const preventedPostNav = {
    isTrusted: true,
    target: new StubFormElement(env.doc, "post", ["tok-prev-nav"]),
    submitter: null,
    defaultPrevented: false,
  };
  env.doc.addEventListener("submit", (ev) => {
    if (ev === preventedPostNav) (ev as { defaultPrevented: boolean }).defaultPrevented = true;
  }, false);
  env.doc.dispatch("submit", preventedPostNav);
  env.fireWindowEvent("pagehide");
  await waitTick();
  assert.equal(env.sentMessages.length, 1);
  assert.deepEqual(env.sentMessages[0], { type: FILL_UNDO_SUBMIT, tokens: ["tok-prev-nav"] });
});

test("VI-3: undoScrubber protects [ref=10] and prose for short values while scrubbing quoted values and >=4 char values", async () => {
  const sessionKey = executionKey("conv-scrub");
  env.setDocId("doc-scrub-1");

  const entries = [
    { token: "s1", name: "Qty", value: "10" },
    { token: "s2", name: "Code", value: "ab" },
    { token: "s3", name: "Note", value: "SecretPass4299" },
  ];
  for (const item of entries) {
    env.setProbe({ token: item.token, name: item.name, kind: "text", sensitive: false, state: { value: item.value } });
    env.setRead({ value: "updated" });
    const mark = await fillUndoMod.beforeWrite(sessionKey, 8, { target: "@1" }, true, { value: "updated" });
    await mark.done();
  }

  const scrub = fillUndoMod.undoScrubber(sessionKey);
  const sample = '[ref=10] textbox "Qty" value="10" — 10 items remaining at 10:30';
  assert.equal(
    scrub(sample),
    '[ref=10] textbox "Qty" value="<earlier value hidden>" — 10 items remaining at 10:30',
  );

  assert.equal(
    scrub('text: about ab testing value="ab"'),
    'text: about ab testing value="<earlier value hidden>"',
  );

  assert.equal(
    scrub("text: leaked SecretPass4299 in notice"),
    "text: leaked <earlier value hidden> in notice",
  );

  assert.equal(
    scrub("text: SecretPass42"),
    "text: <hidden: shows an earlier field value>",
  );
});

test("VI-3: domops pointLocks and nameLocks are keyed and bounded to 32 entries", () => {
  const dom = env.win.__sideagent?.dom;
  assert.ok(dom);

  const elA = new StubElement("button", env.doc, "Alpha");
  const elB = new StubElement("button", env.doc, "Beta");
  const elC = new StubElement("button", env.doc, "Gamma");

  env.doc.pointMap.clear();
  env.doc.pointMap.set("10,20", elA);
  env.doc.pointMap.set("30,40", elB);
  assert.deepEqual(dom.rememberPoint(10, 20), { remembered: true, tag: "BUTTON" });
  assert.deepEqual(dom.rememberPoint(30, 40), { remembered: true, tag: "BUTTON" });
  assert.deepEqual(dom.confirmPoint(10, 20), { same: true });
  assert.deepEqual(dom.confirmPoint(30, 40), { same: true });

  env.doc.pointMap.set("10,20", elC);
  assert.throws(() => dom.confirmPoint(10, 20), /对象已替换/);
  assert.deepEqual(dom.confirmPoint(30, 40), { same: true });

  const pool: StubElement[] = [];
  for (let i = 0; i < 35; i++) {
    const el = new StubElement("div", env.doc, `item-${i}`);
    pool.push(el);
    env.doc.pointMap.set(`${i},5`, el);
    dom.rememberPoint(i, 5);
  }
  assert.throws(() => dom.confirmPoint(0, 5), /对象已替换/);
  assert.throws(() => dom.confirmPoint(2, 5), /对象已替换/);
  assert.deepEqual(dom.confirmPoint(3, 5), { same: true });
  assert.deepEqual(dom.confirmPoint(34, 5), { same: true });

  const submit1 = new StubElement("button", env.doc, "Submit");
  const submit2 = new StubElement("button", env.doc, "Submit");
  const cancel1 = new StubElement("button", env.doc, "Cancel");
  env.doc.elements = [submit1, cancel1];
  env.doc.pointMap.set("50,25", submit1);
  env.doc.pointMap.set("50,25", cancel1);
  dom.rectOf("text=Submit");
  dom.rectOf("text=Cancel");

  env.doc.pointMap.set("50,25", cancel1);
  dom.hitTestAt("text=Cancel", 50, 25);

  env.doc.elements = [submit2, cancel1];
  assert.throws(() => dom.confirmForClick("text=Submit"), /TARGET_GONE/);

  const namePool: StubElement[] = [];
  const nameSwaps: StubElement[] = [];
  for (let i = 0; i < 35; i++) {
    const first = new StubElement("button", env.doc, `Btn-${i}`);
    const second = new StubElement("button", env.doc, `Btn-${i}`);
    namePool.push(first);
    nameSwaps.push(second);
  }
  env.doc.elements = namePool;
  for (let i = 0; i < 35; i++) {
    dom.rectOf(`text=Btn-${i}`);
  }
  env.doc.elements = nameSwaps;
  env.doc.pointMap.set("50,25", nameSwaps[0]!);
  assert.doesNotThrow(() => dom.confirmForClick("text=Btn-0"));
  env.doc.pointMap.set("50,25", nameSwaps[3]!);
  assert.throws(() => dom.confirmForClick("text=Btn-3"), /TARGET_GONE/);
});

test("typing again is refused only where it would run over what someone else wrote, not in a box the page has emptied", async () => {
  const at = (value: string) => env.setProbe({ token: "tok-tags", name: "颜色", kind: "text", sensitive: false, state: { value } });
  const type = async () => fillUndoMod.beforeWrite(executionKey("conv-tags"), 7, { focused: true }, true);

  env.setDocId("doc-tags");
  at("");
  env.setRead({ value: "绿色" });
  await (await type()).done();

  at("");
  await type();
  at("绿色");
  await type();
  at("用户写的");
  await assert.rejects(type(), /被改过/);
});
