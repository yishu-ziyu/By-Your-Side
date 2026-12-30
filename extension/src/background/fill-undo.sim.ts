import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../testing/fake-page.js";

const quiet = { addListener() {}, removeListener() {} };
Object.assign(globalThis, {
  __name: (value: unknown) => value,
  location: { href: "https://example.test/order" },
  chrome: {
    runtime: { id: "ext-test-id", onMessage: quiet, onConnect: quiet },
    tabs: { onUpdated: quiet, onRemoved: quiet, get: async () => ({ id: 7, url: "https://example.test/order" }) },
    debugger: {
      attach: async () => {}, detach: async () => {}, onEvent: quiet, onDetach: quiet,
      sendCommand: async (_target: unknown, method: string, params?: { expression?: string }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "Runtime.evaluate") return { result: { value: (0, eval)(params!.expression!) } };
        return {};
      },
    },
    scripting: {
      executeScript: async ({ func, args = [] }: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) =>
        [{ documentId: "doc-1", result: func ? await func(...args) : undefined }],
    },
  },
});

const undo = await import("./fill-undo.js");
const { ControlGate } = await import("../../../shared/control.js");
const partial = undo as Partial<typeof undo>;
const facts = async (conversation: string) => (await partial.writtenFields?.(conversation, false) ?? []).map(({ name, state, undone }) => ({ name, state, ...(undone ? { undone } : {}) }));

function textField(id: string, label: string) {
  const field = h("input", { id, type: "text", "aria-label": label });
  return Object.assign(field, { type: "text", value: "", labels: [], dispatchEvent: () => true });
}

function page(...fields: FakeElement[]) {
  installFakePage(h("body", {}, ...fields));
  Object.assign(globalThis.window, { __sideagent: { dom: { resolve: (target: string) => fields.find(field => "#" + field.id === target) ?? null, readField: () => null } } });
}

async function assistantWrites(conversation: string, field: FakeElement, value: string) {
  const write = await undo.beforeWrite(conversation + "::main", 7, { target: "#" + field.id }, true, { value });
  Object.assign(field, { value });
  await write.done();
}

test("别人改过的栏在接着做时不能被写回旧值，换了新要求后可以改", async () => {
  const tel = textField("tel", "Telephone"), name = textField("name", "Customer name");
  page(tel, name);
  await assistantWrites("a", name, "张三");
  await assistantWrites("a", tel, "13800000000");
  Object.assign(tel, { value: "13911112222" });
  undo.resetFillUndo("a");
  await partial.writtenFields?.("a", true);
  await assert.rejects(assistantWrites("a", tel, "13800000000"), /被改过/);
  await assistantWrites("a", name, "张三丰");
  partial.releaseKeptFields?.("a");
  await assistantWrites("a", tel, "13800000000");
});

test("撤回后的栏仍记得助手写过什么，并标明是撤回的；再撤回的范围不变", async () => {
  const tel = textField("tel", "Telephone"), name = textField("name", "Customer name");
  page(tel, name);
  await assistantWrites("b", name, "张三");
  await assistantWrites("b", tel, "13800000000");
  assert.deepEqual(await facts("b"), [{ name: "Customer name", state: "kept" }, { name: "Telephone", state: "kept" }]);
  Object.assign(tel, { value: "13911112222" });
  await undo.restoreFills("b");
  assert.deepEqual(await facts("b"), [{ name: "Customer name", state: "before", undone: true }, { name: "Telephone", state: "changed" }]);
  assert.equal(undo.fillUndoView("b")?.state, "restored");
});

test("撤回记号不随下一句话丢失，撤回后用户自己填的值可以按新要求改", async () => {
  const tel = textField("tel", "Telephone");
  page(tel);
  await assistantWrites("c", tel, "13800000000");
  await undo.restoreFills("c");
  undo.resetFillUndo("c");
  assert.deepEqual(await facts("c"), [{ name: "Telephone", state: "before", undone: true }]);
  Object.assign(tel, { value: "13700000000" });
  const write = await undo.beforeWrite("c::main", 7, { target: "#tel" }, true);
  Object.assign(tel, { value: "13900000000" });
  await write.done();
  assert.deepEqual(await facts("c"), [{ name: "Telephone", state: "kept" }]);
});

test("交还时扩展还按用户接管拦写入，读栏位记录照样放行", async () => {
  const gate = new ControlGate();
  await gate.run("click-1", "click", async () => {});
  const takeover = await gate.beginTakeover(100);
  gate.commitTakeover(takeover.generation, ["main"]);
  await assert.rejects(gate.run("click-2", "click", async () => {}, "main"));
  assert.equal(await gate.run("history-1", "field_history", async () => "读到了", "main"), "读到了");
});
