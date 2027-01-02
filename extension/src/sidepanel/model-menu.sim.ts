import assert from "node:assert/strict";
import test from "node:test";
import type { ModelOption } from "../../../shared/protocol.js";
import { mountModelMenu } from "./model-menu.js";

const VOID_TAGS = new Set(["input", "hr", "br", "img", "path"]);

class MiniNode {
  readonly tagName: string;
  id = "";
  hidden = false;
  inert = false;
  tabIndex = -1;
  type = "";
  value = "";
  max = "";
  title = "";
  onclick: ((event: unknown) => void) | null = null;
  parentElement: MiniNode | null = null;
  children: MiniNode[] = [];
  private ownText = "";
  private readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly style = {
    left: "",
    width: "",
    height: "",
    props: new Map<string, string>(),
    setProperty(k: string, v: string) { this.props.set(k, v); },
  };
  offsetWidth = 240;
  offsetHeight = 180;

  constructor(tag: string, text = "") {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
  }

  get className(): string { return [...this.classes].join(" "); }
  set className(raw: string) {
    this.classes.clear();
    for (const part of raw.split(/\s+/)) if (part) this.classes.add(part);
  }

  readonly classList = {
    add: (...names: string[]) => { for (const n of names) if (n) this.classes.add(n); },
    remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
      return on;
    },
  };

  get dataset(): Record<string, string> {
    const attrName = (k: PropertyKey) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return new Proxy<Record<string, string>>({}, {
      get: (_, k) => this.attrs.get(attrName(k)) as string,
      set: (_, k, v) => { this.attrs.set(attrName(k), String(v)); return true; },
    });
  }

  get childElementCount(): number { return this.children.filter((c) => c.tagName !== "#TEXT").length; }

  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.ownText = v;
    this.children = [];
  }

  set innerHTML(html: string) {
    this.ownText = "";
    this.children = [];
    for (const child of parseHtml(html)) this.appendOne(child);
  }

  setAttribute(name: string, val: string): void {
    if (name === "id") this.id = val;
    else if (name === "class") this.className = val;
    else if (name === "hidden") this.hidden = true;
    else if (name === "type") this.type = val;
    else if (name === "title") this.title = val;
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    if (name === "id") return this.id || null;
    if (name === "class") return this.className || null;
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    if (name === "hidden") this.hidden = false;
    if (name === "title") this.title = "";
    this.attrs.delete(name);
  }

  private appendOne(item: MiniNode | string): void {
    const node = typeof item === "string" ? new MiniNode("#text", item) : item;
    node.parentElement = this;
    this.children.push(node);
  }

  append(...items: Array<MiniNode | string>): void { for (const item of items) this.appendOne(item); }

  prepend(...items: Array<MiniNode | string>): void {
    const nodes = items.map((item) => {
      const n = typeof item === "string" ? new MiniNode("#text", item) : item;
      n.parentElement = this;
      return n;
    });
    this.children.unshift(...nodes);
  }

  replaceChildren(...items: Array<MiniNode | string>): void {
    this.ownText = "";
    this.children = [];
    this.append(...items);
  }

  after(next: MiniNode): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    next.parentElement = this.parentElement;
    this.parentElement.children.splice(idx + 1, 0, next);
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  focus(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect() { return { left: 20, top: 20, width: 280, height: 40, right: 300, bottom: 60 }; }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  click(): void { this.onclick?.({ detail: 1, target: this }); }

  matches(selector: string): boolean {
    if (this.tagName === "#TEXT") return false;
    return selector.split(",").some((raw) => {
      const steps = raw.trim().split(/\s+/);
      return matchChain(this, steps, steps.length - 1);
    });
  }

  closest(selector: string): MiniNode | null {
    for (let cur: MiniNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }

  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (n: MiniNode) => {
      for (const c of n.children) {
        if (c.tagName === "#TEXT") continue;
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchSingle(node: MiniNode, token: string): boolean {
  if (node.tagName === "#TEXT") return false;
  let rest = token;
  const attrs: Array<[string, string | null]> = [];
  rest = rest.replace(/\[([\w-]+)(?:="([^"]*)")?\]/g, (_, k: string, v?: string) => {
    attrs.push([k, v ?? null]);
    return "";
  });
  const classes: string[] = [];
  rest = rest.replace(/\.([\w-]+)/g, (_, c: string) => {
    classes.push(c);
    return "";
  });
  let id = "";
  rest = rest.replace(/#([\w-]+)/g, (_, i: string) => {
    id = i;
    return "";
  });
  const tag = rest.trim();
  if (tag && tag !== "*" && node.tagName !== tag.toUpperCase()) return false;
  if (id && node.id !== id) return false;
  if (classes.some((c) => !node.classList.contains(c))) return false;
  return attrs.every(([k, v]) => v === null ? node.getAttribute(k) !== null : node.getAttribute(k) === v);
}

function matchChain(node: MiniNode, steps: string[], index: number): boolean {
  if (!matchSingle(node, steps[index]!)) return false;
  if (index === 0) return true;
  for (let p = node.parentElement; p; p = p.parentElement) {
    if (matchChain(p, steps, index - 1)) return true;
  }
  return false;
}

function parseHtml(html: string): Array<MiniNode | string> {
  const root = new MiniNode("root");
  const stack: MiniNode[] = [root];
  const tokenRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  for (const m of html.matchAll(tokenRe)) {
    const full = m[0];
    if (m[3] !== undefined) {
      if (m[3]) stack.at(-1)!.append(m[3]);
      continue;
    }
    const tag = m[1]!.toLowerCase();
    const attrSrc = m[2] ?? "";
    if (full.startsWith("</")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = new MiniNode(tag);
    for (const am of attrSrc.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      el.setAttribute(am[1]!, am[2] ?? "");
    }
    stack.at(-1)!.append(el);
    if (!VOID_TAGS.has(tag) && !attrSrc.trim().endsWith("/")) stack.push(el);
  }
  return root.children;
}

const MODELS: ModelOption[] = [
  { id: "custom/codex/gpt-6.3-astra", provider: "custom", modelId: "codex/gpt-6.3-astra", name: "GPT-6.3-Astra · ChatGPT", thinking: { levels: ["low", "medium", "high", "xhigh", "max"], default: "medium" } },
  { id: "minimax-cn/DeepSeek-Flash", provider: "minimax-cn", modelId: "DeepSeek-Flash", name: "DeepSeek-Flash", thinking: { levels: ["low", "medium", "high", "xhigh", "max"], default: "medium" } },
  { id: "custom/workbuddy/hy4std", provider: "custom", modelId: "workbuddy/hy4std", name: "Hy4 · WorkBuddy", thinking: { levels: ["high"], default: "high" } },
  { id: "custom/qoder/qmodel_latest", provider: "custom", modelId: "qoder/qmodel_latest", name: "Qwen4-Max · Qoder" },
  { id: "kimi-coding/k3", provider: "kimi-coding", modelId: "k3", name: "Kimi K3", thinking: { levels: ["low", "high", "max"], default: "low" } },
  { id: "minimax-cn/MiniMax-M4", provider: "minimax-cn", modelId: "MiniMax-M4", name: "MiniMax-M4", thinking: { levels: ["low", "medium", "high", "xhigh", "max"], default: "medium" } },
];

test("模型菜单在可调档、单档固定、不支持调档三类模型间切换时始终保留思考强度说明且快捷模型行数不跳变", (t) => {
  const saved = new Map(["document", "window", "localStorage", "requestAnimationFrame", "matchMedia"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const store = new Map<string, string>();
  const composer = new MiniNode("div");
  const after = new MiniNode("button");
  composer.append(after);

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      activeElement: null,
      createElement: (tag: string) => new MiniNode(tag),
      addEventListener: () => {},
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener: () => {} },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (fn: () => void) => { fn(); return 1; },
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    value: () => ({ matches: true }),
  });

  t.after(() => {
    for (const [k, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });

  const menu = mountModelMenu({
    composer: composer as unknown as HTMLElement,
    after: after as unknown as HTMLElement,
    sendThinking: () => {},
    setModel: () => {},
  });

  menu.update("custom/codex/gpt-6.3-astra", MODELS);
  const chip = composer.querySelector("#think-chip")!;
  const dialog = composer.querySelector("#think-menu")!;
  chip.click();

  assert.equal(dialog.classList.contains("open"), true);
  assert.ok(dialog.querySelector(".mm-main .mm-power-slider input"), "可调档模型显示思考滑块");
  assert.equal(dialog.querySelector(".mm-main .mm-power-level")?.textContent, "中");
  const adjustableRows = dialog.querySelectorAll(".mm-main .mm-row[data-model]").length;
  assert.equal(adjustableRows, 3);

  menu.update("custom/workbuddy/hy4std", MODELS);
  assert.equal(dialog.querySelector(".mm-main .mm-power-slider"), null, "单档模型不显示伪滑块");
  assert.ok(dialog.querySelector(".mm-main .mm-power-fixed"), "单档模型保留思考强度标题栏");
  assert.equal(dialog.querySelector(".mm-main .mm-power-level")?.textContent, "高");
  assert.equal(dialog.querySelector(".mm-main .mm-power-fixed-note")?.textContent, "固定档位");
  assert.equal(dialog.querySelectorAll(".mm-main .mm-row[data-model]").length, adjustableRows, "快捷模型列表行数保持稳定不跳变");

  menu.update("custom/qoder/qmodel_latest", MODELS);
  assert.equal(dialog.querySelector(".mm-main .mm-power-slider"), null, "无思考档位模型不显示滑块");
  assert.ok(dialog.querySelector(".mm-main .mm-power-fixed"), "无思考档位模型明示思考强度不可调，不整块消失");
  assert.equal(dialog.querySelector(".mm-main .mm-power-caption")?.textContent, "思考强度");
  assert.equal(dialog.querySelector(".mm-main .mm-power-level"), null);
  assert.equal(dialog.querySelector(".mm-main .mm-power-fixed-note")?.textContent, "不支持调节");
  assert.equal(dialog.querySelectorAll(".mm-main .mm-row[data-model]").length, adjustableRows, "快捷模型列表行数保持稳定不跳变");

  menu.update("custom/codex/gpt-6.3-astra", MODELS.slice(0, 4));
  assert.ok(dialog.querySelector(".mm-main .mm-more"), "总共 4 个模型时首层显示 3 个并保留全部模型入口");
  dialog.dispatch("keydown", {
    key: "k",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(dialog.classList.contains("mm-in-all"), true, "出现全部模型入口时按字母键即可直接跳入搜索");
});
