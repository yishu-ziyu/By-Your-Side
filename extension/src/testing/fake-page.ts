type Rect = readonly [left: number, top: number, width: number, height: number];
type Props = { rect?: Rect; style?: Record<string, string>; [attribute: string]: unknown };

const NO_BOX: Rect = [0, 0, 0, 0];
const DEFAULT_STYLE = { display: "block", visibility: "visible", opacity: "1", position: "static", overflowX: "visible", overflowY: "visible", clip: "auto", clipPath: "none", fontSize: "16px" };

const beside = (node: FakeElement | FakeText, step: number) => {
  const around = node.parentElement?.childNodes ?? [];
  return around[around.indexOf(node) + step] ?? null;
};

export class FakeText {
  readonly nodeType = 3;
  parentElement: FakeElement | null = null;
  constructor(public data: string) {}
  get textContent() { return this.data; }
  get length() { return this.data.length; }
  get isConnected() { return !!this.parentElement; }
  get parentNode() { return this.parentElement; }
  get previousSibling() { return beside(this, -1); }
  get nextSibling() { return beside(this, 1); }
  contains(other: unknown) { return other === this; }
  cloneNode() { return new FakeText(this.data); }
}

export class FakeElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly computed: Record<string, string>;
  readonly style = { cssText: "", display: "" };
  parentElement: FakeElement | null = null;
  childNodes: Array<FakeElement | FakeText> = [];
  rect: Rect;
  textRect?: Rect;
  shadowRoot = null;
  tabIndex = -1;
  offsetWidth = 110;
  offsetHeight = 26;
  isConnected = true;

  constructor(tag: string, props: Props = {}, children: Array<FakeElement | string> = []) {
    this.tagName = tag.toUpperCase();
    const { rect, style, ...attributes } = props;
    this.computed = { ...DEFAULT_STYLE, ...style };
    this.rect = this.computed.display === "contents" ? NO_BOX : rect ?? [0, 0, 100, 20];
    for (const [name, value] of Object.entries(attributes)) this.setAttribute(name, String(value));
    for (const child of children) this.appendChild(child);
  }

  get title() { return this.getAttribute("title") ?? ""; }
  get id() { return this.getAttribute("id") ?? ""; }
  set id(name: string) { this.setAttribute("id", name); }
  get href() { return new URL(this.getAttribute("href") ?? "", location.href).href; }
  set href(to: string) { this.setAttribute("href", to); }
  get dataset() {
    const name = (key: PropertyKey) => "data-" + String(key).replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    return new Proxy<Record<string, string>>({}, {
      get: (_, key) => this.getAttribute(name(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(name(key), String(value)); return true; },
      deleteProperty: (_, key) => { this.attributes.delete(name(key)); return true; },
    });
  }
  get isContentEditable(): boolean { return this.getAttribute("contenteditable") === "true" || !!this.parentElement?.isContentEditable; }
  get parentNode() { return this.parentElement; }
  get previousSibling() { return beside(this, -1); }
  get nextSibling() { return beside(this, 1); }
  get children() { return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement); }
  get textContent(): string { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(text: string) { this.childNodes = []; this.appendChild(text); }
  get namespaceURI(): string { return this.tagName === "SVG" || this.parentElement?.namespaceURI === "svg" ? "svg" : "html"; }
  // WHY: what a browser draws: icon titles, canvas fallback and folded details take no part, and boxes stand apart.
  get drawsText(): boolean { return !/^(TITLE|DESC|CANVAS)$/.test(this.tagName) && this.computed.display !== "none" && (this.parentElement?.drawsText ?? true); }
  get innerText(): string {
    if (this.namespaceURI === "svg") return undefined as unknown as string;
    if (!this.drawsText) return this.textContent;
    const read = (el: FakeElement): string => !el.drawsText ? "" : el.childNodes.map(node => node instanceof FakeText ? (el.computed.visibility === "visible" ? node.data : "")
      : node.tagName === "WBR" ? "" : /^(inline|contents)/.test(node.computed.display ?? "") ? read(node) : "\n" + read(node) + "\n").join("");
    return read(this).trim();
  }

  cloneNode(): FakeElement {
    const copy = new FakeElement(this.tagName, { rect: this.rect, style: this.computed, ...Object.fromEntries(this.attributes) });
    for (const node of this.childNodes) copy.append(node.cloneNode());
    return copy;
  }

  appendChild(child: FakeElement | string) {
    const node = typeof child === "string" ? new FakeText(child) : child;
    node.parentElement = this;
    this.childNodes.push(node);
    return node;
  }

  append(...children: Array<FakeElement | FakeText | string>) { for (const child of children) this.insertBefore(child, null); }
  after(next: FakeElement) { this.parentElement?.insertBefore(next, this.nextSibling); }
  insertBefore(child: FakeElement | FakeText | string, before: FakeElement | FakeText | null) {
    const node = typeof child === "string" ? new FakeText(child) : child;
    node.parentElement = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
  }

  remove() { if (this.parentElement) this.parentElement.childNodes = this.parentElement.childNodes.filter(node => node !== this); this.parentElement = null; this.isConnected = false; }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getRootNode() { return globalThis.document; }
  getClientRects() { return this.rect[2] > 0 && this.rect[3] > 0 ? [this.getBoundingClientRect()] : []; }
  getBoundingClientRect() { const [left, top, width, height] = this.rect; return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height }; }
  scrollIntoView() {}

  checkVisibility() {
    if (this.computed.display === "contents") return false;
    for (let el: FakeElement | null = this; el; el = el.parentElement) if (el.computed.display === "none" || el.computed.opacity === "0") return false;
    return this.computed.visibility === "visible";
  }

  matches(selector: string): boolean {
    return selector.split(",").some(part => {
      const [, wantedPart = "", not] = /^(.*?)(?::not\((.+)\))?$/.exec(part.trim())!;
      if (not && this.matches(not)) return false;
      const parsed = /^([a-z0-9]*|\*)(?:#([\w-]+))?((?:\[[^\]]+\])*)$/i.exec(wantedPart.replace(/\.([\w-]+)/g, '[class="$1"]'));
      if (!parsed) throw new Error("测试页不认识选择器：" + part);
      const [, tag, id, conditions = ""] = parsed;
      if (tag && tag !== "*" && tag.toUpperCase() !== this.tagName) return false;
      if (id && id !== this.id) return false;
      return [...conditions.matchAll(/\[([\w-]+)(?:([*^]?=)"?([^"\]]*?)"?( i)?)?\]/g)].every(([, name = "", operator, wanted = "", fold]) => {
        const own = this.getAttribute(name);
        if (own === null) return false;
        const [left, right] = fold ? [own.toLowerCase(), wanted.toLowerCase()] : [own, wanted];
        return !operator || (operator === "=" ? left === right : operator === "^=" ? left.startsWith(right) : left.includes(right));
      });
    });
  }

  closest(selector: string): FakeElement | null {
    for (let el: FakeElement | null = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }

  contains(other: FakeElement | null): boolean {
    for (let el = other; el; el = el.parentElement) if (el === this) return true;
    return false;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }

  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}

export const h = (tag: string, props?: Props, ...children: Array<FakeElement | string>) => new FakeElement(tag, props, children);
export const contents = (...children: Array<FakeElement | string>) => h("div", { style: { display: "contents" } }, ...children);

export function installFakePage(body: FakeElement, options: { title?: string; active?: FakeElement; width?: number; height?: number } = {}) {
  const { width = 900, height = 700 } = options;
  const html = h("html", { rect: [0, 0, width, height] }, body);
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const at = (el: FakeElement, x: number, y: number): FakeElement | null => {
    for (const child of [...el.children].reverse()) { const hit = at(child, x, y); if (hit) return hit; }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && x >= r.left && x < r.right && y >= r.top && y < r.bottom && !el.getAttribute("data-sideagent-overlay") ? el : null;
  };
  const document = {
    title: options.title ?? "", body, documentElement: html, activeElement: options.active ?? body,
    querySelector: (selector: string) => html.querySelector(selector),
    querySelectorAll: (selector: string) => html.querySelectorAll(selector),
    elementFromPoint: (x: number, y: number) => at(html, x, y),
    getElementById: (id: string) => html.querySelectorAll("*").find(el => el.id === id) ?? null,
    getElementsByName: (name: string) => html.querySelectorAll(`[name="${name}"]`),
    createTreeWalker: (root: FakeElement) => {
      const texts = (el: FakeElement): FakeText[] => el.childNodes.flatMap(node => node instanceof FakeText ? [node] : texts(node));
      const left = texts(root);
      return { nextNode: () => left.shift() ?? null };
    },
    createElement: (tag: string) => h(tag),
    createTextNode: (text: string) => new FakeText(text),
    createRange: () => {
      let rect: Rect = NO_BOX;
      let text: FakeText | null = null;
      return { selectNodeContents: (node: FakeText) => { text = node; rect = node.parentElement?.textRect ?? node.parentElement?.rect ?? NO_BOX; }, getClientRects: () => text?.parentElement?.drawsText ? [h("span", { rect }).getBoundingClientRect()] : [], getBoundingClientRect: () => h("span", { rect }).getBoundingClientRect() };
    },
  };
  const page = {
    document, Element: FakeElement, HTMLElement: FakeElement, Text: FakeText, NodeFilter: { SHOW_TEXT: 4 }, ShadowRoot: class {}, CSS: { escape: (text: string) => text },
    getComputedStyle: (el: FakeElement) => el.computed,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    innerWidth: width, innerHeight: height, scrollX: 0, scrollY: 0,
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)); },
    removeEventListener: (type: string, listener: (event: unknown) => void) => { listeners.get(type)?.delete(listener); },
    requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  };
  Object.assign(globalThis, page, { window: globalThis });
  return {
    resize: (nextWidth: number, nextHeight: number) => Object.assign(globalThis, { innerWidth: nextWidth, innerHeight: nextHeight }),
    fire: (type: string) => { for (const listener of [...listeners.get(type) ?? []]) listener({ type }); },
    listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}
