import path from "node:path";
import { pathToFileURL } from "node:url";

const workspace = path.resolve(process.argv[2] ?? process.cwd());

type Listener = (ev: FakeEvent) => void;

class FakeEvent {
  type: string;
  key: string;
  bubbles: boolean;
  defaultPrevented = false;
  propagationStopped = false;
  target: FakeElement | null = null;
  currentTarget: FakeElement | null = null;
  relatedTarget: FakeElement | null = null;
  constructor(type: string, init: { key?: string; bubbles?: boolean; relatedTarget?: FakeElement | null } = {}) {
    this.type = type;
    this.key = init.key ?? "";
    this.bubbles = init.bubbles ?? ["click", "keydown", "keyup", "focusin", "focusout"].includes(type);
    this.relatedTarget = init.relatedTarget ?? null;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
}

class FakeClassList {
  private set = new Set<string>();
  constructor(private owner: FakeElement) {}
  get value(): string {
    return [...this.set].join(" ");
  }
  set value(raw: string) {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    const on = force ?? !this.set.has(token);
    if (on) this.set.add(token);
    else this.set.delete(token);
    return on;
  }
  toArray(): string[] {
    return [...this.set];
  }
}

class FakeElement {
  tagName: string;
  id = "";
  type = "";
  disabled = false;
  hidden = false;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = new FakeClassList(this);
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  private attrs = new Map<string, string>();
  private ownText = "";
  private listeners = new Map<string, Set<Listener>>();
  onclick: ((ev: FakeEvent) => void) | null = null;
  onkeydown: ((ev: FakeEvent) => void) | null = null;
  onmouseenter: ((ev: FakeEvent) => void) | null = null;
  onmouseleave: ((ev: FakeEvent) => void) | null = null;
  onpointerenter: ((ev: FakeEvent) => void) | null = null;
  onpointerleave: ((ev: FakeEvent) => void) | null = null;
  onfocus: ((ev: FakeEvent) => void) | null = null;
  onblur: ((ev: FakeEvent) => void) | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.classList.value;
  }
  set className(v: string) {
    this.classList.value = v;
  }
  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur === fakeDoc.body || cur === fakeDoc.documentElement) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get textContent(): string {
    if (!this.children.length) return this.ownText;
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.ownText = String(v ?? "");
    for (const c of this.children) c.parentElement = null;
    this.children = [];
  }
  setAttribute(name: string, value: string) {
    const k = name.toLowerCase();
    this.attrs.set(k, String(value));
    if (k === "class") this.className = String(value);
    if (k === "id") this.id = String(value);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }
  getAttribute(name: string): string | null {
    const k = name.toLowerCase();
    if (k === "class") return this.className || null;
    if (k === "id") return this.id || null;
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      if (camel in this.dataset) return this.dataset[camel]!;
    }
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }
  removeAttribute(name: string) {
    const k = name.toLowerCase();
    this.attrs.delete(k);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }
  append(...nodes: Array<FakeElement | string>) {
    for (const n of nodes) {
      if (typeof n === "string") {
        const span = new FakeElement("#text");
        span.textContent = n;
        span.parentElement = this;
        this.children.push(span);
      } else {
        n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
  }
  appendChild(node: FakeElement): FakeElement {
    this.append(node);
    return node;
  }
  replaceChildren(...nodes: Array<FakeElement | string>) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.ownText = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  addEventListener(type: string, fn: Listener) {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event: FakeEvent): boolean {
    event.target ??= this;
    const chain: FakeElement[] = [];
    let cur: FakeElement | null = this;
    while (cur) {
      chain.push(cur);
      if (!event.bubbles) break;
      cur = cur.parentElement;
    }
    for (const node of chain) {
      if (event.propagationStopped) break;
      event.currentTarget = node;
      const prop = (node as unknown as Record<string, ((ev: FakeEvent) => void) | null>)[`on${event.type}`];
      if (typeof prop === "function") prop.call(node, event);
      for (const fn of [...(node.listeners.get(event.type) ?? [])]) {
        fn.call(node, event);
      }
    }
    return !event.defaultPrevented;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  }
  focus() {
    if (this.disabled) return;
    const prev = fakeDoc.activeElement;
    fakeDoc.activeElement = this;
    this.dispatchEvent(new FakeEvent("focus", { bubbles: false, relatedTarget: prev }));
    this.dispatchEvent(new FakeEvent("focusin", { bubbles: true, relatedTarget: prev }));
  }
  blur(nextTarget: FakeElement | null = fakeDoc.body) {
    if (fakeDoc.activeElement === this) fakeDoc.activeElement = nextTarget;
    this.dispatchEvent(new FakeEvent("blur", { bubbles: false, relatedTarget: nextTarget }));
    this.dispatchEvent(new FakeEvent("focusout", { bubbles: true, relatedTarget: nextTarget }));
  }
  matches(selector: string): boolean {
    if (this.tagName === "#TEXT") return false;
    return selector.split(",").map((s) => s.trim()).some((sel) => matchChainSelector(this, sel));
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement) => {
      for (const child of el.children) {
        if (child.tagName !== "#TEXT" && child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function matchChainSelector(el: FakeElement, chain: string): boolean {
  const parts = chain.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  if (!matchSingleSelector(el, parts[parts.length - 1]!)) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchSingleSelector(cur, parts[i]!)) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function matchSingleSelector(el: FakeElement, sel: string): boolean {
  let rest = sel.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const cls of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!el.classList.contains(cls[1]!)) return false;
  }
  for (const id of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
    if (el.id !== id[1]) return false;
  }
  for (const attr of rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    const val = el.getAttribute(attr[1]!);
    if (attr[2] !== undefined ? val !== attr[2] : val === null) return false;
  }
  return true;
}

class FakeManualClock {
  now = 0;
  private seq = 1;
  private tasks = new Map<number, { at: number; fn: () => void }>();

  setTimeout = ((fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const id = this.seq++;
    this.tasks.set(id, { at: this.now + Math.max(0, Number(ms) || 0), fn: () => fn(...args) });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
    this.tasks.delete(Number(id));
  }) as typeof clearTimeout;

  advance(ms: number) {
    const target = this.now + ms;
    for (;;) {
      let nextId: number | null = null;
      let nextAt = Infinity;
      for (const [id, task] of this.tasks) {
        if (task.at <= target && task.at < nextAt) {
          nextAt = task.at;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const task = this.tasks.get(nextId)!;
      this.tasks.delete(nextId);
      this.now = task.at;
      task.fn();
    }
    this.now = target;
  }
}

const fakeDoc = {
  documentElement: new FakeElement("html"),
  body: new FakeElement("body"),
  activeElement: null as FakeElement | null,
  createElement: (tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => {
    const t = new FakeElement("#text");
    t.textContent = text;
    return t;
  },
};
fakeDoc.documentElement.append(fakeDoc.body);

Object.assign(globalThis, {
  HTMLElement: FakeElement,
  Element: FakeElement,
  Node: FakeElement,
  Event: FakeEvent,
  MouseEvent: FakeEvent,
  PointerEvent: FakeEvent,
  FocusEvent: FakeEvent,
  KeyboardEvent: FakeEvent,
  document: fakeDoc,
  window: globalThis,
});

function hasHiddenAncestor(el: FakeElement): boolean {
  let cur: FakeElement | null = el;
  while (cur) {
    if (cur.getAttribute("aria-hidden") === "true") return true;
    cur = cur.parentElement;
  }
  return false;
}

function enterHover(el: FakeElement) {
  el.dispatchEvent(new FakeEvent("pointerenter", { bubbles: false }));
  el.dispatchEvent(new FakeEvent("mouseenter", { bubbles: false }));
  el.dispatchEvent(new FakeEvent("pointerover", { bubbles: true }));
  el.dispatchEvent(new FakeEvent("mouseover", { bubbles: true }));
}

function leaveHover(el: FakeElement) {
  el.dispatchEvent(new FakeEvent("pointerleave", { bubbles: false, relatedTarget: fakeDoc.body }));
  el.dispatchEvent(new FakeEvent("mouseleave", { bubbles: false, relatedTarget: fakeDoc.body }));
  el.dispatchEvent(new FakeEvent("pointerout", { bubbles: true, relatedTarget: fakeDoc.body }));
  el.dispatchEvent(new FakeEvent("mouseout", { bubbles: true, relatedTarget: fakeDoc.body }));
}

async function run() {
  const results: Array<{ id: string; points: number; maxPoints: number; pass: boolean; detail?: string }> = [];
  const record = (id: string, fn: () => void) => {
    fakeDoc.body.replaceChildren();
    fakeDoc.activeElement = fakeDoc.body;
    delete (globalThis as { matchMedia?: unknown }).matchMedia;
    try {
      fn();
      results.push({ id, points: 5, maxPoints: 5, pass: true });
    } catch (error) {
      results.push({ id, points: 0, maxPoints: 5, pass: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };

  let mod: Record<string, unknown>;
  try {
    mod = await import(pathToFileURL(path.join(workspace, "extension/src/settings/feedback.ts")).href);
  } catch (error) {
    console.log(JSON.stringify({ totalPoints: 0, maxPoints: 55, results: [{ id: "import", points: 0, maxPoints: 55, pass: false, detail: String(error) }] }));
    return;
  }

  const notifySettings = mod.notifySettings as (...args: unknown[]) => void;
  const clearSettingsNotice = mod.clearSettingsNotice as () => void;

  record("P1_compat_basic", () => {
    const live = new FakeElement("div");
    fakeDoc.body.append(live);
    notifySettings("已保存设置");
    let toast = fakeDoc.body.querySelector(".settings-toast");
    if (!toast || !toast.textContent.includes("已保存设置")) throw new Error("1-arg toast missing");
    notifySettings("连接失败。", "err", live);
    toast = fakeDoc.body.querySelector(".settings-toast");
    if (!toast || live.textContent !== "连接失败。" || live.dataset.tone !== "err") throw new Error("3-arg liveRegion mismatch");
    clearSettingsNotice();
  });

  record("P2_action_renders_and_fires", () => {
    const clock = new FakeManualClock();
    let fired = 0;
    notifySettings("已删除连接。", "ok", undefined, {
      clock,
      action: { label: "恢复连接", onAction: () => { fired += 1; } },
    });
    const toast = fakeDoc.body.querySelector(".settings-toast");
    const btn = toast?.querySelector(".settings-toast-action") ?? toast?.querySelector("button");
    if (!btn || btn.textContent.trim() !== "恢复连接") throw new Error("action button missing or wrong label");
    btn.click();
    clock.advance(300);
    if (fired !== 1) throw new Error(`expected fired=1, got ${fired}`);
    if (fakeDoc.body.querySelector(".settings-toast")) throw new Error("toast still mounted after action");
  });

  record("P3_single_fire_during_leave", () => {
    const clock = new FakeManualClock();
    let fired = 0;
    notifySettings("密钥已移除。", "ok", undefined, {
      clock,
      reducedMotion: () => false,
      action: { label: "撤销移除", onAction: () => { fired += 1; } },
    });
    const btn = fakeDoc.body.querySelector(".settings-toast-action") ?? fakeDoc.body.querySelector(".settings-toast button");
    if (!btn) throw new Error("no action button");
    btn.click();
    btn.click();
    clock.advance(50);
    btn.click();
    clock.advance(300);
    if (fired !== 1) throw new Error(`expected single fire (1), got ${fired}`);
  });

  record("P4_hover_pauses_and_resumes", () => {
    const clock = new FakeManualClock();
    notifySettings("已更新配置。", "ok", undefined, {
      clock,
      reducedMotion: () => false,
      action: { label: "恢复旧版", onAction: () => {} },
    });
    const toast = fakeDoc.body.querySelector(".settings-toast");
    if (!toast) throw new Error("no toast");
    clock.advance(1000);
    enterHover(toast);
    clock.advance(4000);
    if (!fakeDoc.body.querySelector(".settings-toast") || toast.classList.contains("is-leaving")) {
      throw new Error("toast dismissed while hovered");
    }
    leaveHover(toast);
    clock.advance(3000);
    if (fakeDoc.body.querySelector(".settings-toast")) throw new Error("toast did not resume dismiss after pointerleave");
  });

  record("P5_focus_pauses_and_resumes", () => {
    const clock = new FakeManualClock();
    notifySettings("网络超时。", "err", undefined, {
      clock,
      reducedMotion: () => false,
      action: { label: "重新测试", onAction: () => {} },
    });
    const toast = fakeDoc.body.querySelector(".settings-toast");
    const btn = toast?.querySelector("button");
    if (!toast || !btn) throw new Error("missing toast/button");
    btn.focus();
    clock.advance(8000);
    if (!fakeDoc.body.querySelector(".settings-toast") || toast.classList.contains("is-leaving")) {
      throw new Error("toast dismissed while button focused");
    }
    btn.blur(fakeDoc.body);
    clock.advance(6000);
    if (fakeDoc.body.querySelector(".settings-toast")) throw new Error("toast did not dismiss after blur");
  });

  record("P6_hover_focus_overlap", () => {
    const clock = new FakeManualClock();
    notifySettings("已重置外观。", "ok", undefined, {
      clock,
      reducedMotion: () => false,
      action: { label: "恢复外观", onAction: () => {} },
    });
    const toast = fakeDoc.body.querySelector(".settings-toast");
    const btn = toast?.querySelector("button");
    if (!toast || !btn) throw new Error("missing toast/button");
    enterHover(toast);
    btn.focus();
    clock.advance(1500);
    leaveHover(toast);
    clock.advance(4000);
    if (!fakeDoc.body.querySelector(".settings-toast") || toast.classList.contains("is-leaving")) {
      throw new Error("pointerleave restarted dismiss while keyboard focus remained inside toast");
    }
    btn.blur(fakeDoc.body);
    clock.advance(3000);
    if (fakeDoc.body.querySelector(".settings-toast")) throw new Error("did not dismiss after both hover and focus exited");
  });

  record("P7_escape_dismisses", () => {
    const clock = new FakeManualClock();
    let fired = 0;
    notifySettings("已归档记录。", "ok", undefined, {
      clock,
      action: { label: "撤销归档", onAction: () => { fired += 1; } },
    });
    const btn = fakeDoc.body.querySelector(".settings-toast button");
    if (!btn) throw new Error("missing button");
    btn.focus();
    btn.dispatchEvent(new FakeEvent("keydown", { key: "Escape", bubbles: true }));
    clock.advance(300);
    if (fired !== 0) throw new Error("Escape should not trigger onAction");
    if (fakeDoc.body.querySelector(".settings-toast")) throw new Error("Escape did not dismiss toast");
  });

  record("P8_reduced_motion_immediate", () => {
    const clock = new FakeManualClock();
    notifySettings("已清空诊断记录。", "ok", undefined, {
      clock,
      reducedMotion: () => true,
    });
    if (!fakeDoc.body.querySelector(".settings-toast")) throw new Error("toast not mounted");
    clock.advance(2400);
    if (fakeDoc.body.querySelector(".settings-toast")) {
      throw new Error("reducedMotion=true waited for exit transition instead of immediate removal");
    }
  });

  record("P9_rapid_replace_isolation", () => {
    const clock = new FakeManualClock();
    notifySettings("第一条提示", "ok", undefined, { clock, reducedMotion: () => false });
    clock.advance(2400);
    notifySettings("第二条提示", "ok", undefined, { clock, reducedMotion: () => false });
    clock.advance(500);
    const all = fakeDoc.body.querySelectorAll(".settings-toast");
    if (all.length !== 1 || !all[0]!.textContent.includes("第二条提示")) {
      throw new Error(`old timer leaked into second toast (count=${all.length})`);
    }
    clearSettingsNotice();
  });

  record("P10_aria_no_hidden_focusable", () => {
    const clock = new FakeManualClock();
    const live = new FakeElement("div");
    fakeDoc.body.append(live);
    notifySettings("已停用快捷键。", "ok", live, {
      clock,
      action: { label: "重新启用", onAction: () => {} },
    });
    const btn = fakeDoc.body.querySelector(".settings-toast button");
    if (!btn) throw new Error("missing action button");
    if (hasHiddenAncestor(btn)) {
      throw new Error("WCAG aria-hidden-focus violation: focusable action button sits inside aria-hidden='true'");
    }
    clearSettingsNotice();
  });

  record("P11_custom_dismiss_button", () => {
    const clock = new FakeManualClock();
    let fired = 0;
    notifySettings("备份失败。", "err", undefined, {
      clock,
      dismissLabel: "关闭提示",
      action: { label: "重试备份", onAction: () => { fired += 1; } },
    });
    const buttons = fakeDoc.body.querySelectorAll(".settings-toast button");
    const dismissBtn = buttons.find((b) => b.getAttribute("aria-label") === "关闭提示" || b.textContent.trim() === "关闭提示");
    if (!dismissBtn) throw new Error("dismissLabel control not rendered with accessible name '关闭提示'");
    dismissBtn.click();
    clock.advance(300);
    if (fired !== 0 || fakeDoc.body.querySelector(".settings-toast")) {
      throw new Error("dismiss button failed to close cleanly without firing onAction");
    }
  });

  const totalPoints = results.reduce((sum, r) => sum + r.points, 0);
  console.log(JSON.stringify({ totalPoints, maxPoints: 55, results }));
}

await run();
