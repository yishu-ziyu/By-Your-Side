import assert from "node:assert/strict";
import test from "node:test";
import { isSendConfirmFields, type SendConfirmView } from "../../../shared/protocol.js";
import { HISTORY_PERSIST_BUDGET_BYTES, PanelHistory } from "../background/panel-history.js";

class FakeNode {
  readonly tagName: string;
  className = "";
  id = "";
  hidden = false;
  tabIndex = -1;
  type = "";
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeNode[] = [];
  parentElement: FakeNode | null = null;
  own = "";

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    this.own = text;
  }

  get isConnected(): boolean { return true; }
  get childElementCount(): number { return this.children.filter(c => c.tagName !== "#TEXT").length; }
  get textContent(): string { return this.own + this.children.map(c => c.textContent).join(""); }
  set textContent(value: string) { this.own = value; this.children = []; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  toggleAttribute(name: string, force?: boolean) { if (force === false) delete this.attrs[name]; else this.attrs[name] = ""; }
  addEventListener() {}
  contains(node: FakeNode): boolean { return node === this || this.children.some(child => child.contains(node)); }
  append(...items: Array<FakeNode | string>) {
    for (const item of items) {
      const node = typeof item === "string" ? new FakeNode("#text", item) : item;
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...items: Array<FakeNode | string>) {
    this.own = "";
    this.children = [];
    this.append(...items);
  }
  findAll(predicate: (node: FakeNode) => boolean): FakeNode[] {
    return [...(predicate(this) ? [this] : []), ...this.children.flatMap(child => child.findAll(predicate))];
  }
}

async function mountCard(t: { after(fn: () => void): void }) {
  const dock = new FakeNode("div"); dock.id = "confirm-dock"; dock.hidden = true;
  const messages = new FakeNode("div"); messages.id = "messages";
  const announce = new FakeNode("div"); announce.id = "confirm-announce";
  const byId: Record<string, FakeNode> = { "confirm-dock": dock, messages, "confirm-announce": announce };
  let onPortMessage: ((msg: { pending?: unknown }) => void) | undefined;
  let onPortDisconnect: (() => void) | undefined;

  const before = new Map(["document", "window", "chrome"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
      createTextNode: (text: string) => new FakeNode("#text", text),
      getElementById: (id: string) => byId[id] ?? null,
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setInterval: () => 1, clearInterval: () => {} },
  });
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        connect: () => ({
          onMessage: { addListener: (fn: (msg: { pending?: unknown }) => void) => { onPortMessage = fn; } },
          onDisconnect: { addListener: (fn: () => void) => { onPortDisconnect = fn; } },
          postMessage: () => {},
        }),
      },
    },
  });

  const mod = await import("./send-confirm-card.js");
  mod.resetSendConfirmCards();
  t.after(() => {
    mod.resetSendConfirmCards();
    onPortDisconnect?.();
    for (const [name, prior] of before) if (prior) Object.defineProperty(globalThis, name, prior); else Reflect.deleteProperty(globalThis, name);
  });

  return {
    sendConfirmCard: mod.sendConfirmCard,
    announce,
    syncPending: async (ids: string[]) => {
      await Promise.resolve();
      onPortMessage?.({ pending: ids });
    },
  };
}

test("无接管变动时确认卡简洁无警示噪音", async t => {
  const { sendConfirmCard, announce, syncPending } = await mountCard(t);
  const view: SendConfirmView = {
    id: "c-clean",
    host: "order.example",
    label: "Submit order",
    kind: "submit",
    fields: { items: [{ name: "Customer name", value: "张三" }], empty: ["E-mail address"] },
  };
  const card = sendConfirmCard(view) as unknown as FakeNode;
  await syncPending(["c-clean"]);
  assert.ok(card);
  assert.equal(card.findAll(n => n.className === "send-confirm-changed-note").length, 0);
  assert.equal(card.findAll(n => n.className === "send-confirm-changed-tag").length, 0);
  assert.equal(card.findAll(n => n.dataset.changed === "true").length, 0);
  assert.doesNotMatch(announce.textContent, /有变动/);
});

test("接管改表后确认卡高亮变动字段、展示原值到现值并播报提醒", async t => {
  const { sendConfirmCard, announce, syncPending } = await mountCard(t);
  const view: SendConfirmView = {
    id: "c-diff",
    host: "order.example",
    label: "Submit order",
    kind: "submit",
    fields: {
      items: [
        { name: "Customer name", value: "张三" },
        { name: "Telephone", value: "13911112222", changedSinceTakeover: true, previousValue: "13800000000" },
        { name: "Delivery instructions", value: "", changedSinceTakeover: true, previousValue: "放前台" },
        { name: "Pizza Size", picked: "Medium", changedSinceTakeover: true, previousValue: "Large" },
        { name: "Pizza Toppings", checked: ["Onion"], unchecked: ["Bacon"], changedSinceTakeover: true, previousValue: "原已勾：Bacon；原未勾：Onion" },
        { name: "密码", value: "••••", changedSinceTakeover: true },
      ],
      empty: [],
    },
  };
  const card = sendConfirmCard(view) as unknown as FakeNode;
  await syncPending(["c-diff"]);
  assert.ok(card);

  const notes = card.findAll(n => n.className === "send-confirm-changed-note");
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.textContent, /5 栏在填写后有变动/);
  assert.match(announce.textContent, /5 栏在填写后有变动/);

  const changedTerms = card.findAll(n => n.tagName === "DT" && n.dataset.changed === "true");
  assert.equal(changedTerms.length, 5);
  assert.equal(card.findAll(n => n.className === "send-confirm-changed-tag").length, 5);

  const diffs = card.findAll(n => n.className === "send-confirm-diff").map(n => n.textContent);
  assert.deepEqual(diffs, ["13800000000→13911112222", "放前台→已清空", "Large→Medium"]);

  const prevNotes = card.findAll(n => n.className === "send-confirm-prev-note").map(n => n.textContent);
  assert.deepEqual(prevNotes, ["原已勾：Bacon；原未勾：Onion", "与填写时不同"]);
});

test("协议校验拒绝非法差异字段，且差异原值同样不落盘", () => {
  assert.equal(isSendConfirmFields({ items: [{ name: "电话", value: "139", changedSinceTakeover: true, previousValue: "138" }], empty: [] }), true);
  assert.equal(isSendConfirmFields({ items: [{ name: "电话", value: "139", changedSinceTakeover: false }], empty: [] }), false);
  assert.equal(isSendConfirmFields({ items: [{ name: "电话", value: "139", previousValue: 123 }], empty: [] }), false);
  assert.equal(isSendConfirmFields({ items: [{ name: "电话", value: "139", previousValue: "x".repeat(1025) }], empty: [] }), false);

  const history = new PanelHistory();
  history.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "default",
      event: {
        kind: "send_confirm_wait",
        waiting: true,
        confirm: {
          id: "c-priv",
          host: "order.example",
          label: "Submit",
          kind: "submit",
          fields: { items: [{ name: "收款账户", value: "6222-NEW", changedSinceTakeover: true, previousValue: "6222-OLD" }], empty: [] },
        },
      },
    },
  });
  const persisted = JSON.stringify(history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES));
  assert.ok(!persisted.includes("6222-OLD"), "变动前的原值同样不能落盘");
  assert.ok(!persisted.includes("6222-NEW"));
});
