import assert from "node:assert/strict";
import test from "node:test";

class FakeNode {
  parent: FakeElement | null = null;
  leftPage = 0;
  constructor(readonly nodeType: number, readonly nodeName: string, public nodeValue: string | null = null) {}
  detach() { if (!this.parent) return; this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1); this.parent = null; this.leftPage += 1; }
  remove() { this.detach(); }
  replaceWith(...nodes: FakeNode[]) { const parent = this.parent!, at = parent.childNodes.indexOf(this); this.detach(); nodes.forEach((node, i) => { node.detach(); parent.childNodes.splice(at + i, 0, node); node.parent = parent; }); }
}
class FakeText extends FakeNode {
  constructor(text: string) { super(3, "#text", text); }
  appendData(more: string) { this.nodeValue += more; }
}
class FakeElement extends FakeNode {
  childNodes: FakeNode[] = [];
  readonly map = new Map<string, string>();
  constructor(name: string, attributes: Record<string, string> = {}, ...children: Array<FakeNode | string>) {
    super(1, name.toUpperCase());
    for (const [key, value] of Object.entries(attributes)) this.map.set(key, value);
    this.append(...children.map((child) => (typeof child === "string" ? new FakeText(child) : child)));
  }
  get attributes() { return [...this.map].map(([name, value]) => ({ name, value })); }
  hasAttribute(name: string) { return this.map.has(name); }
  getAttribute(name: string) { return this.map.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.map.set(name, value); }
  removeAttribute(name: string) { this.map.delete(name); }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  insertBefore(node: FakeNode, at: FakeNode | null) { node.detach(); this.childNodes.splice(at ? this.childNodes.indexOf(at) : this.childNodes.length, 0, node); node.parent = this; }
  append(...nodes: FakeNode[]) { for (const node of nodes) { node.detach(); this.childNodes.push(node); node.parent = this; } }
  get html(): string { return `<${this.nodeName}${[...this.map].map(([k, v]) => ` ${k}=${v}`).join("")}>${this.childNodes.map((node) => (node instanceof FakeElement ? node.html : node.nodeValue)).join("")}</>`; }
  isEqualNode(other: FakeElement) { return this.html === other.html; }
}

Object.assign(globalThis, { Element: FakeElement, Text: FakeText });
const { patchChildren } = await import("./patch-nodes.js");
const el = (name: string, attributes: Record<string, string> = {}, ...children: Array<FakeNode | string>) => new FakeElement(name, attributes, ...children);
const patch = (root: FakeElement, ...next: FakeNode[]) => patchChildren(root as unknown as Element, next as unknown as ChildNode[]);

test("前面的段落换了类型，后面的表格留在原位，不离开页面", () => {
  const table = el("table", {}, el("tr", {}, el("td", {}, "旧")));
  const root = el("div", {}, el("p", {}, "前文"), table);
  table.leftPage = 0;
  patch(root, el("h2", {}, "前文"), el("table", {}, el("tr", {}, el("td", {}, "旧字接着写"))), el("p", {}, "后文"));

  assert.equal(root.childNodes[1], table);
  assert.equal(table.leftPage, 0);
  assert.equal(root.html, "<DIV><H2>前文</><TABLE><TR><TD>旧字接着写</></></><P>后文</></>");
});

test("内容变短时去掉多余的，留下的不动", () => {
  const table = el("table");
  const root = el("div", {}, table, el("p", {}, "一"), el("p", {}, "二"));
  table.leftPage = 0;
  patch(root, el("table"));

  assert.deepEqual(root.childNodes, [table]);
  assert.equal(table.leftPage, 0);
});

test("引用卡片数字的位置换成新元素，卡片才知道要按用户改过的数重算；所在的表格不换", () => {
  const ref = el("span", { "data-gc-ref": "months" }, "12 个月");
  const table = el("table", {}, el("tr", {}, el("td", {}, ref)));
  const root = el("div", {}, table);
  patch(root, el("table", {}, el("tr", {}, el("td", {}, el("span", { "data-gc-ref": "months" }, "6 个月")))));

  const cell = (table.childNodes[0] as FakeElement).childNodes[0] as FakeElement;
  assert.equal(root.childNodes[0], table);
  assert.notEqual(cell.childNodes[0], ref);
});
