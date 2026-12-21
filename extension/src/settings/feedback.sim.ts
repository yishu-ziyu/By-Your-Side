import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { clearSettingsNotice, notifySettings, type SettingsNoticeClock } from "./feedback.js";

class SimEvent {
  type: string;
  key: string;
  bubbles: boolean;
  propagationStopped = false;
  target: SimElement | null = null;
  relatedTarget: SimElement | null = null;
  constructor(type: string, init: { key?: string; bubbles?: boolean; relatedTarget?: SimElement | null } = {}) {
    this.type = type;
    this.key = init.key ?? "";
    this.bubbles = init.bubbles ?? ["click", "keydown", "focusin", "focusout"].includes(type);
    this.relatedTarget = init.relatedTarget ?? null;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

class SimClassList {
  private set = new Set<string>();
  get value(): string {
    return [...this.set].join(" ");
  }
  set value(raw: string) {
    this.set = new Set(raw.split(/\s+/).filter(Boolean));
  }
  add(...tokens: string[]): void {
    for (const token of tokens) if (token) this.set.add(token);
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class SimElement {
  tagName: string;
  type = "";
  disabled = false;
  dataset: Record<string, string> = {};
  classList = new SimClassList();
  parentElement: SimElement | null = null;
  children: SimElement[] = [];
  private attrs = new Map<string, string>();
  private ownText = "";
  private listeners = new Map<string, Set<(ev: SimEvent) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.classList.value;
  }
  set className(v: string) {
    this.classList.value = v;
  }
  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.ownText = v;
    for (const c of this.children) c.parentElement = null;
    this.children = [];
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name.toLowerCase(), value);
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }
  append(...nodes: SimElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(): void {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.ownText = "";
  }
  remove(): void {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }
  contains(other: SimElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  addEventListener(type: string, fn: (ev: SimEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  dispatchEvent(ev: SimEvent): void {
    ev.target ??= this;
    let cur: SimElement | null = this;
    while (cur && !ev.propagationStopped) {
      for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev);
      if (!ev.bubbles) break;
      cur = cur.parentElement;
    }
  }
  click(): void {
    if (!this.disabled) this.dispatchEvent(new SimEvent("click", { bubbles: true }));
  }
  focus(): void {
    const prev = simDoc.activeElement;
    simDoc.activeElement = this;
    this.dispatchEvent(new SimEvent("focusin", { bubbles: true, relatedTarget: prev }));
  }
  blur(next: SimElement | null = simDoc.body): void {
    if (simDoc.activeElement === this) simDoc.activeElement = next;
    this.dispatchEvent(new SimEvent("focusout", { bubbles: true, relatedTarget: next }));
  }
  findAll(pred: (el: SimElement) => boolean): SimElement[] {
    const out: SimElement[] = [];
    for (const child of this.children) {
      if (pred(child)) out.push(child);
      out.push(...child.findAll(pred));
    }
    return out;
  }
}

class ManualClock implements SettingsNoticeClock {
  now = 0;
  private seq = 1;
  private queue = new Map<number, { at: number; fn: () => void }>();

  setTimeout = (fn: () => void, ms = 0): ReturnType<typeof setTimeout> => {
    const id = this.seq++;
    this.queue.set(id, { at: this.now + Math.max(0, Number(ms) || 0), fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  clearTimeout = (id: ReturnType<typeof setTimeout> | undefined): void => {
    this.queue.delete(Number(id));
  };

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let pickId: number | null = null;
      let pickAt = Infinity;
      for (const [id, item] of this.queue) {
        if (item.at <= target && item.at < pickAt) {
          pickAt = item.at;
          pickId = id;
        }
      }
      if (pickId === null) break;
      const item = this.queue.get(pickId)!;
      this.queue.delete(pickId);
      this.now = item.at;
      item.fn();
    }
    this.now = target;
  }
}

const simDoc = {
  body: new SimElement("body"),
  activeElement: null as SimElement | null,
  createElement: (tag: string) => new SimElement(tag),
};

describe("settings/feedback: action toast timers, overlap pause, reduced motion, and WCAG aria-hidden-focus", () => {
  beforeEach(() => {
    Object.assign(globalThis, { document: simDoc });
    clearSettingsNotice();
    simDoc.body.replaceChildren();
    simDoc.activeElement = simDoc.body;
  });

  it("keeps hover + focus overlap paused until both exit and fires action at most once", () => {
    const clock = new ManualClock();
    let fired = 0;
    notifySettings("已删除连接。", "ok", undefined, {
      clock,
      reducedMotion: () => false,
      action: { label: "恢复连接", onAction: () => { fired += 1; } },
      dismissLabel: "关闭提示",
    });

    const toast = simDoc.body.findAll((el) => el.classList.contains("settings-toast"))[0];
    assert.ok(toast);
    const buttons = toast.findAll((el) => el.tagName === "BUTTON");
    assert.equal(buttons.length, 2);
    const actionBtn = buttons[0]!;

    toast.dispatchEvent(new SimEvent("pointerenter", { bubbles: false }));
    actionBtn.focus();
    clock.advance(2000);
    toast.dispatchEvent(new SimEvent("pointerleave", { bubbles: false }));
    clock.advance(4000);
    assert.equal(simDoc.body.contains(toast), true);
    assert.equal(toast.classList.contains("is-leaving"), false);

    actionBtn.click();
    actionBtn.click();
    clock.advance(50);
    actionBtn.click();
    assert.equal(fired, 1);
    clock.advance(200);
    assert.equal(simDoc.body.contains(toast), false);
  });

  it("never places interactive buttons inside aria-hidden='true' when liveRegion is present and honors reducedMotion + Escape", () => {
    const clock = new ManualClock();
    const live = new SimElement("div") as unknown as HTMLElement;
    let fired = 0;
    notifySettings("已停用快捷键。", "ok", live, {
      clock,
      reducedMotion: () => true,
      action: { label: "重新启用", onAction: () => { fired += 1; } },
    });

    const toast = simDoc.body.findAll((el) => el.classList.contains("settings-toast"))[0]!;
    const btn = toast.findAll((el) => el.tagName === "BUTTON")[0]!;
    let cur: SimElement | null = btn;
    while (cur) {
      assert.notEqual(cur.getAttribute("aria-hidden"), "true");
      cur = cur.parentElement;
    }
    const textSpan = toast.findAll((el) => el.classList.contains("settings-toast-text"))[0]!;
    assert.equal(textSpan.getAttribute("aria-hidden"), "true");

    btn.dispatchEvent(new SimEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(fired, 0);
    assert.equal(simDoc.body.contains(toast), false);
  });
});
