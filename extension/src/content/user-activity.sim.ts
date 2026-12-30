import assert from "node:assert/strict";
import { test } from "node:test";
import { SoftYieldController } from "../../../shared/soft-yield.js";
import { TabActivityEngine, digestFieldValue, type PageActivityInput } from "../../../shared/tab-activity.js";
import { isPageActivityInput, TAB_USER_ACTIVITY, WRITE_SLOT_ATTR, WRITE_TRACK_ATTR } from "../shared/user-activity.js";
import { installUserActivity } from "./user-activity.js";

class MockElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  parentElement: MockElement | null = null;
  value = "";
  isConnected = true;
  type = "text";
  innerTextReads = 0;
  private rawInnerText = "";
  ownerDocument: unknown = null;

  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    for (const [k, v] of Object.entries(attrs)) this.attributes.set(k, v);
  }

  get id() { return this.attributes.get("id") ?? ""; }
  get isContentEditable(): boolean { return this.attributes.get("contenteditable") === "true" || Boolean(this.parentElement?.isContentEditable); }
  get innerText() { this.innerTextReads += 1; return this.rawInnerText; }
  set innerText(v: string) { this.rawInnerText = v; }
  get textContent() { return this.rawInnerText; }
  set textContent(v: string) { this.rawInnerText = v; }

  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  hasAttribute(name: string) { return this.attributes.has(name); }

  matches(selector: string): boolean {
    return selector.split(",").some((raw) => {
      const part = raw.trim().toLowerCase();
      if (part === this.tagName.toLowerCase()) return true;
      const attrMatch = /^\[([\w-]+)\]$/.exec(part);
      return attrMatch ? this.hasAttribute(attrMatch[1]!) : false;
    });
  }

  closest(selector: string): MockElement | null {
    for (let cur: MockElement | null = this; cur; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
}

function setupEnv(trackedNodes: MockElement[] = []) {
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const emitted: PageActivityInput[] = [];
  let runtimeId: string | undefined = "ext-sim-id";

  const add = (map: Map<string, Set<(ev: unknown) => void>>) => (type: string, fn: (ev: unknown) => void, opts?: { signal?: AbortSignal }) => {
    const set = map.get(type) ?? new Set();
    set.add(fn);
    map.set(type, set);
    opts?.signal?.addEventListener("abort", () => set.delete(fn), { once: true });
  };

  const doc = {
    addEventListener: add(docListeners),
    querySelectorAll: (sel: string) => (sel.includes(WRITE_TRACK_ATTR) ? trackedNodes.filter(n => n.hasAttribute(WRITE_TRACK_ATTR)) : []),
    getElementById: () => null,
  };

  for (const n of trackedNodes) n.ownerDocument = doc;

  const win = {
    location: { href: "https://app.example/editor" },
    addEventListener: add(winListeners),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  Object.assign(win, { top: win });

  Object.assign(globalThis, {
    window: win,
    location: win.location,
    document: doc,
    Element: MockElement,
    HTMLElement: MockElement,
    HTMLInputElement: class extends MockElement {},
    HTMLButtonElement: class extends MockElement {},
    HTMLFormElement: class extends MockElement {},
    chrome: {
      runtime: {
        get id() { return runtimeId; },
        sendMessage: async (msg: { type: string; event: PageActivityInput }) => {
          if (msg.type === TAB_USER_ACTIVITY) emitted.push(msg.event);
        },
      },
    },
  });

  const dispatchDoc = (type: string, event: Record<string, unknown>) => {
    const full = { type, isTrusted: true, timeStamp: 100, composedPath: () => [event.target, doc], ...event };
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(full);
  };

  return {
    doc,
    emitted,
    dispatchDoc,
    listenerCount: () => [...docListeners.values(), ...winListeners.values()].reduce((n, s) => n + s.size, 0),
    invalidateContext: () => { runtimeId = undefined; },
  };
}

test("untracked rich editor keystrokes skip innerText reads while preserving soft-yield and blur semantics", () => {
  const env = setupEnv();
  const handle = installUserActivity();
  assert.ok(handle);

  const editor = new MockElement("div", { contenteditable: "true", "aria-label": "正文" });
  editor.ownerDocument = env.doc;
  editor.innerText = "很长的富文本内容".repeat(2000);

  const sy = new SoftYieldController({ idleMs: 2500 });

  env.dispatchDoc("keydown", { target: editor, key: "a", isComposing: false });
  env.dispatchDoc("input", { target: editor });
  assert.equal(editor.innerTextReads, 0, "untracked editor must never read innerText on keydown/input");
  assert.equal(env.emitted.length, 2);
  assert.equal(env.emitted[0]!.kind, "keydown");
  assert.equal(env.emitted[1]!.kind, "input");
  assert.equal("digest" in env.emitted[0]!, false);
  assert.equal("digest" in env.emitted[1]!, false);

  assert.equal(sy.onUserActivity(1, env.emitted[0]!, ["c1"], () => false), true);
  assert.equal(sy.isYielding("c1", 1), true);
  sy.resumeTab(1, "manual_resume");

  env.emitted.length = 0;
  env.dispatchDoc("change", { target: editor });
  assert.equal(editor.innerTextReads, 0, "untracked blur change must also skip innerText");
  assert.equal(env.emitted.length, 1);
  const blurEv = env.emitted[0] as PageActivityInput;
  assert.equal(blurEv.kind === "input" && blurEv.fromChange, true);
  assert.equal(sy.onUserActivity(1, blurEv, ["c1"], () => false), false, "blur change must never trigger soft-yield");

  handle.stop();
});

test("tracked assistant fields keep edit/submit CAS attribution while keydown avoids unused digest", () => {
  const tracked = new MockElement("textarea", {
    "aria-label": "回复",
    [WRITE_TRACK_ATTR]: "w-42",
    [WRITE_SLOT_ATTR]: "textarea:回复#0",
  });
  tracked.value = "assistant draft";

  const env = setupEnv([tracked]);
  const handle = installUserActivity();
  assert.ok(handle);

  const engine = new TabActivityEngine(() => 10_000);
  engine.setConversationRun("c1", "run-1", 7);
  engine.observeTabUrl(7, "https://app.example/editor", { via: "load" });
  engine.recordAssistantFieldWrite({
    conversationId: "c1", runId: "run-1", tabId: 7, url: "https://app.example/editor",
    writeId: "w-42", fieldSlot: "textarea:回复#0", label: "回复",
    sensitive: false, digest: digestFieldValue("assistant draft"), isEmpty: false,
  });

  tracked.value = "user edited draft";
  env.dispatchDoc("keydown", { target: tracked, key: "x", isComposing: false });
  env.dispatchDoc("input", { target: tracked });

  assert.equal(env.emitted.length, 2);
  const keyEv = env.emitted[0]!;
  const inpEv = env.emitted[1]!;
  assert.equal(keyEv.kind, "keydown");
  assert.equal("digest" in keyEv, false, "keydown must not compute/attach digest");
  if (keyEv.kind === "keydown") {
    assert.equal(keyEv.writeId, "w-42");
    assert.equal(keyEv.fieldSlot, "textarea:回复#0");
  }
  assert.equal(inpEv.kind, "input");
  if (inpEv.kind === "input") {
    assert.equal(inpEv.writeId, "w-42");
    assert.equal(inpEv.digest, digestFieldValue("user edited draft"));
  }

  for (const ev of env.emitted) engine.ingestPageEvent(7, ev);
  const cas = engine.checkFieldWriteCas("c1", 7, "https://app.example/editor", "textarea:回复#0");
  assert.equal(cas.allowed, false);
  if (!cas.allowed) assert.equal(cas.code, "USER_CHANGED_FIELD");

  handle.stop();
});

test("extension context invalidation immediately detaches listeners without emitting or throwing", () => {
  const env = setupEnv();
  const handle = installUserActivity();
  assert.ok(handle);
  assert.ok(env.listenerCount() > 0);

  const editor = new MockElement("textarea");
  editor.ownerDocument = env.doc;
  env.invalidateContext();

  env.dispatchDoc("keydown", { target: editor, key: "a", isComposing: false });
  env.dispatchDoc("input", { target: editor });

  assert.equal(env.emitted.length, 0);
  assert.equal(env.listenerCount(), 0);
});

test("另一输入框回车只反映当前内容，不能把助手草稿当成已提交", () => {
  const draft = new MockElement("textarea", { [WRITE_TRACK_ATTR]: "w1", [WRITE_SLOT_ATTR]: "draft" });
  draft.value = "待修改";
  const env = setupEnv([draft]);
  const editor = new MockElement("textarea");
  editor.ownerDocument = env.doc;
  const handle = installUserActivity();
  assert.ok(handle);
  const engine = new TabActivityEngine(() => 10_000);
  engine.setConversationRun("c1", "run-1", 7);
  const url = "https://app.example/editor";
  engine.observeTabUrl(7, url, { via: "load" });
  engine.recordAssistantFieldWrite({ conversationId: "c1", runId: "run-1", tabId: 7, url, writeId: "w1", fieldSlot: "draft", label: "草稿", sensitive: false, digest: digestFieldValue(draft.value), isEmpty: false });
  try {
    for (const value of ["", "别的内容"]) {
      editor.value = value;
      env.emitted.length = 0;
      env.dispatchDoc("keydown", { target: editor, key: "Enter", isComposing: false });
      const intent = env.emitted.find(e => e.kind === "submit_intent");
      assert.ok(intent?.kind === "submit_intent");
      assert.equal(intent.hadContent, !!value);
      assert.equal(intent.writeId, undefined);
      for (const ev of env.emitted) engine.ingestPageEvent(7, ev);
      assert.equal(engine.checkFieldWriteCas("c1", 7, url, "draft").allowed, true);
    }
    env.dispatchDoc("keydown", { target: draft, key: "Enter", isComposing: false });
    const submit = env.emitted.at(-1)!;
    assert.ok(submit.kind === "submit_intent" && submit.writeId === "w1");
    engine.ingestPageEvent(7, submit);
    assert.equal(engine.checkFieldWriteCas("c1", 7, url, "draft").allowed, false);
  } finally { handle.stop(); }
});

// WHY: 下面的事件顺序、坐标和 isTrusted 照 Chrome 158 实测：点 label 文字时转发给控件的 click 坐标与原点击相同；脚本 click() 引出的 input/change/submit 是受信任事件。
function causalEnv(dispatch: "pointer" | "none" = "pointer") {
  const env = setupEnv();
  const handle = installUserActivity();
  assert.ok(handle);
  const engine = new TabActivityEngine(() => 10_000);
  engine.setConversationRun("c1", "run-1", 7);
  if (dispatch === "pointer") {
    engine.beginLease(7, { id: "effect", kind: "effect" });
    engine.beginLease(7, { id: "pointer", kind: "pointer", x: 100, y: 27 });
  }
  const sy = new SoftYieldController({ idleMs: 2500 });
  const node = (tag: string, type?: string, attrs: Record<string, string> = {}) => {
    const el = new MockElement(tag, attrs);
    el.ownerDocument = env.doc;
    if (type) el.type = type;
    return el;
  };
  const press = (target: MockElement, x = 100, y = 27) => {
    env.dispatchDoc("pointerdown", { target, clientX: x, clientY: y });
  };
  const click = (target: MockElement, x = 100, y = 27, isTrusted = true) => {
    env.dispatchDoc("click", { target, clientX: x, clientY: y, isTrusted });
  };
  const verdicts = () => env.emitted.splice(0).map(ev => {
    assert.ok(isPageActivityInput(ev), ev.kind);
    const { attributed } = engine.ingestPageEvent(7, ev);
    if (attributed === "user") sy.onUserActivity(7, ev, ["c1"], () => false);
    return `${ev.kind}:${attributed}`;
  });
  const finish = () => { sy.clearTab(7); handle.stop(); };
  return { env, engine, sy, node, press, click, verdicts, finish };
}

const nextTask = () => new Promise(resolve => setTimeout(resolve, 5));

for (const type of ["checkbox", "radio"]) {
  test(`助手点${type === "checkbox" ? "勾选框" : "单选框"}（直接点、点 label 文字）不算用户操作，不让行`, async () => {
    const t = causalEnv();
    const box = t.node("input", type);
    const label = t.node("label");
    for (const viaLabel of [false, true]) {
      t.press(viaLabel ? label : box);
      t.click(viaLabel ? label : box);
      if (viaLabel) t.click(box);
      t.env.dispatchDoc("input", { target: box });
      t.env.dispatchDoc("change", { target: box });
      const out = t.verdicts();
      assert.deepEqual(out.filter(v => !v.endsWith(":assistant")), []);
      assert.equal(t.sy.isYielding("c1", 7), false);
      await nextTask();
    }
    t.finish();
  });
}

test("用户自己点勾选框仍然让行", () => {
  const t = causalEnv("none");
  const box = t.node("input", "checkbox");
  t.press(box);
  t.click(box);
  t.env.dispatchDoc("input", { target: box });
  assert.deepEqual(t.verdicts(), ["pointerdown:user", "click:user"]);
  assert.equal(t.sy.isYielding("c1", 7), true);
  t.finish();
});

test("助手点滑块、富文本按钮、提交按钮时，浏览器同步发出的 input 和 submit 归助手", async () => {
  const t = causalEnv();
  const slider = t.node("input", "range");
  const editor = t.node("div", undefined, { contenteditable: "true" });
  const button = t.node("button");

  t.press(slider);
  t.env.dispatchDoc("input", { target: slider });
  assert.deepEqual(t.verdicts(), ["pointerdown:assistant", "input:assistant"]);
  await nextTask();

  t.press(button);
  t.click(button);
  t.env.dispatchDoc("input", { target: editor });
  t.env.dispatchDoc("submit", { target: button });
  assert.deepEqual(t.verdicts(), ["pointerdown:assistant", "click:assistant", "input:assistant", "submit_intent:assistant"]);
  assert.equal(t.sy.isYielding("c1", 7), false);
  t.finish();
});

test("脚本 click() 引出的 input、change、submit 不算用户", async () => {
  const t = causalEnv("none");
  const box = t.node("input", "checkbox");
  const editor = t.node("div", undefined, { contenteditable: "true" });
  const button = t.node("button");

  t.click(box, 0, 0, false);
  t.env.dispatchDoc("input", { target: box });
  t.env.dispatchDoc("change", { target: box });
  await nextTask();
  t.click(button, 0, 0, false);
  t.env.dispatchDoc("input", { target: editor });
  t.env.dispatchDoc("submit", { target: button });
  assert.deepEqual(t.verdicts().filter(v => v !== "submit_intent:assistant"), []);
  assert.equal(t.sy.isYielding("c1", 7), false);
  t.finish();
});

test("脚本给文件框塞文件时，页面同步改写输入框不算用户", () => {
  const t = causalEnv("none");
  const chooser = t.node("input", "file");
  const editor = t.node("div", undefined, { contenteditable: "true" });
  t.env.dispatchDoc("input", { target: chooser, isTrusted: false });
  t.env.dispatchDoc("change", { target: chooser, isTrusted: false });
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), []);
  t.finish();
});

test("起因只管同一次激活：之后的输入、用户自己的按键和点击仍算用户", async () => {
  const t = causalEnv();
  const editor = t.node("textarea");
  const button = t.node("button");

  t.press(button);
  t.click(button);
  await nextTask();
  t.env.dispatchDoc("input", { target: editor });
  assert.equal(t.verdicts().at(-1), "input:user", "激活已经结束");

  t.click(button, 0, 0, false);
  t.env.dispatchDoc("keydown", { target: editor, key: "a", isComposing: false });
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), ["keydown:user", "input:user"], "脚本点击之后紧接着的用户按键");
  await nextTask();

  t.env.dispatchDoc("keydown", { target: editor, key: "a", isComposing: false });
  t.click(button, 0, 0, false);
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), ["keydown:user", "input:user"], "页面在用户按键里调脚本点击");
  await nextTask();

  t.press(button, 400, 400);
  t.click(button, 400, 400);
  t.env.dispatchDoc("input", { target: editor });
  t.env.dispatchDoc("submit", { target: button });
  assert.deepEqual(t.verdicts(), ["pointerdown:user", "click:user", "input:user", "submit_intent:user"]);
  t.finish();
});

test("松开阶段仍是同一次激活：pointerup、mouseup 里写入的内容归点击者", async () => {
  const t = causalEnv();
  const editor = t.node("div", undefined, { contenteditable: "true" });
  const button = t.node("button");
  const release = (x: number, y: number) => t.env.dispatchDoc("pointerup", { target: button, clientX: x, clientY: y });

  t.press(button);
  await nextTask();
  release(100, 27);
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), ["pointerdown:assistant", "input:assistant"]);
  assert.equal(t.sy.isYielding("c1", 7), false);
  await nextTask();

  t.press(button, 400, 400);
  await nextTask();
  release(400, 400);
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), ["pointerdown:user", "input:user"]);
  t.finish();
});

test("用户松开按键时页面调脚本点击，写入的内容仍算用户", async () => {
  const t = causalEnv("none");
  const editor = t.node("div", undefined, { contenteditable: "true" });
  const button = t.node("button");

  t.env.dispatchDoc("keydown", { target: editor, key: "Tab", isComposing: false });
  await nextTask();
  t.env.dispatchDoc("keyup", { target: editor, key: "Tab" });
  t.click(button, 0, 0, false);
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), ["keydown:user", "input:user"]);
  t.finish();
});

test("脚本派发的按下事件里页面写入内容不算用户", () => {
  const t = causalEnv("none");
  const editor = t.node("div", undefined, { contenteditable: "true" });

  t.env.dispatchDoc("pointerdown", { target: t.node("button"), clientX: 100, clientY: 27, isTrusted: false });
  t.env.dispatchDoc("input", { target: editor });
  assert.deepEqual(t.verdicts(), []);
  t.finish();
});

test("用户操作之后页面异步用脚本点击提交，仍记为用户提交", async () => {
  const t = causalEnv("none");
  const button = t.node("button");

  t.press(button);
  t.click(button);
  await nextTask();
  t.verdicts();
  t.click(button, 0, 0, false);
  t.env.dispatchDoc("submit", { target: button });
  assert.deepEqual(t.verdicts(), ["submit_intent:user"]);
  t.finish();
});

test("过期的点击坐标不夺走键盘租约的归属", () => {
  const engine = new TabActivityEngine(() => 10_000);
  engine.setConversationRun("c1", "run-1", 7);
  engine.beginLease(7, { id: "keys", kind: "keyboard" });

  assert.equal(engine.ingestPageEvent(7, { kind: "input", wallTime: 10_000, x: 100, y: 27 }).attributed, "assistant");
});
