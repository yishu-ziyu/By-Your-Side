import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";
import { isSendConfirmFields } from "../../../../shared/protocol.js";

const quiet = { addListener() {}, removeListener() {} };
Object.assign(globalThis, {
  __name: (value: unknown) => value,
  HTMLFormElement: class {},
  HTMLInputElement: class {},
  HTMLSelectElement: class {},
  location: { href: "https://example.test/order" },
  chrome: {
    runtime: { id: "ext-test-id", onMessage: quiet, onConnect: quiet },
    tabs: { onUpdated: quiet, onRemoved: quiet, get: async () => ({ id: 7, url: "https://example.test/order" }) },
    debugger: {
      attach: async () => {}, detach: async () => {}, onEvent: quiet, onDetach: quiet,
      sendCommand: async (_target: unknown, method: string, params?: { expression?: string; returnByValue?: boolean }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "DOM.describeNode") return { node: { backendNodeId: 9 } };
        if (method !== "Runtime.evaluate") return {};
        return params?.returnByValue ? { result: { value: (0, eval)(params.expression!) } } : { result: { objectId: "button" } };
      },
    },
    scripting: {
      executeScript: async ({ func, args = [] }: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) =>
        [{ documentId: "doc-order-1", result: func ? await func(...args) : undefined }],
    },
  },
});

const undo = await import("../fill-undo.js");
const { readCommitDetails } = await import("./input.js");

function fieldInput(id: string, type: string, name: string, label: string, props: { value?: string; checked?: boolean } = {}) {
  const el = h("input", { id, type, name });
  return Object.assign(el, {
    type,
    name,
    value: props.value ?? "",
    checked: !!props.checked,
    labels: [{ textContent: label, contains: () => false, childNodes: [{ textContent: label, contains: () => false }] }],
    dispatchEvent: () => true,
  });
}

function mountOrderForm(...fields: FakeElement[]) {
  const button = h("button", { rect: [0, 500, 100, 30] }, "Submit order");
  const form = Object.assign(h("form", { rect: [0, 0, 900, 600] }, ...fields, button), { elements: [] });
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, form));
  Object.assign(globalThis.window, {
    __sideagent: {
      dom: {
        resolve: (target: string) => fields.find(f => "#" + f.id === target) ?? null,
        readField: () => null,
      },
    },
  });
}

test("端到端：助手填表 → 接管手动改表 → 恢复提交触发确认卡标出变动字段", async () => {
  const name = fieldInput("custname", "text", "custname", "Customer name: ");
  const tel = fieldInput("custtel", "tel", "custtel", "Telephone: ");
  const note = fieldInput("comments", "text", "comments", "Delivery instructions: ");
  mountOrderForm(name, tel, note);

  const fill = async (el: FakeElement, value: string) => {
    const write = await undo.beforeWrite("conv-order::main", 7, { target: "#" + el.id }, true, { value });
    Object.assign(el, { value });
    await write.done();
  };

  await fill(name, "张三");
  await fill(tel, "13800000000");
  await fill(note, "放前台");

  const beforeTakeover = await readCommitDetails(7, 10, 510, "submit", "conv-order::main");
  assert.ok(isSendConfirmFields(beforeTakeover.fields));
  assert.equal(beforeTakeover.fields.items.some(item => item.changedSinceTakeover), false, "未改表时无噪音标记");

  Object.assign(tel, { value: "13911112222" });
  Object.assign(note, { value: "" });

  const afterTakeover = await readCommitDetails(7, 10, 510, "submit", "conv-order::main");
  assert.ok(isSendConfirmFields(afterTakeover.fields));
  assert.deepEqual(afterTakeover.fields.items, [
    { name: "Customer name", value: "张三" },
    { name: "Telephone", value: "13911112222", changedSinceTakeover: true, previousValue: "13800000000" },
    { name: "Delivery instructions", value: "", changedSinceTakeover: true, previousValue: "放前台" },
  ]);
});

test("端到端：单选、复选与敏感栏在助手填写后被接管修改，确认卡正确高亮且不泄密", async () => {
  const small = fieldInput("size-s", "radio", "size", "Small");
  const medium = fieldInput("size-m", "radio", "size", "Medium");
  const large = fieldInput("size-l", "radio", "size", "Large");
  const bacon = fieldInput("top-b", "checkbox", "topping", "Bacon");
  const pin = fieldInput("pin", "password", "password", "Passcode");
  const sizeGroup = h("div", { role: "radiogroup", "aria-label": "Pizza Size" }, small, medium, large);
  const topGroup = h("div", { role: "group", "aria-label": "Pizza Toppings" }, bacon);
  const button = h("button", { rect: [0, 500, 100, 30] }, "Submit order");
  const form = Object.assign(h("form", { rect: [0, 0, 900, 600] }, sizeGroup, topGroup, pin, button), { elements: [small, medium, large, bacon, pin] });
  for (const r of [small, medium, large]) Object.assign(r, { form });
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, form));
  const byId: Record<string, FakeElement> = { "#size-s": small, "#size-m": medium, "#size-l": large, "#top-b": bacon, "#pin": pin };
  Object.assign(globalThis.window, {
    __sideagent: {
      dom: {
        resolve: (target: string) => byId[target] ?? null,
        readField(this: FakeElement) { return this === pin ? { sensitive: true } : null; },
      },
    },
  });

  const pickRadio = await undo.beforeWrite("conv-order-2::main", 7, { target: "#size-l" });
  Object.assign(large, { checked: true });
  await pickRadio.done();

  const pickCheck = await undo.beforeWrite("conv-order-2::main", 7, { target: "#top-b" });
  Object.assign(bacon, { checked: true });
  await pickCheck.done();

  const fillPin = await undo.beforeWrite("conv-order-2::main", 7, { target: "#pin" }, true, { value: "1111" });
  Object.assign(pin, { value: "1111" });
  await fillPin.done();

  Object.assign(large, { checked: false });
  Object.assign(medium, { checked: true });
  Object.assign(bacon, { checked: false });
  Object.assign(pin, { value: "9999" });

  const afterTakeover = await readCommitDetails(7, 10, 510, "submit", "conv-order-2::main");
  assert.ok(isSendConfirmFields(afterTakeover.fields));
  const raw = JSON.stringify(afterTakeover.fields);
  assert.ok(!raw.includes("1111") && !raw.includes("9999"));
  assert.deepEqual(afterTakeover.fields.items, [
    { name: "Pizza Size", picked: "Medium", changedSinceTakeover: true, previousValue: "Large" },
    { name: "Pizza Toppings", checked: [], unchecked: ["Bacon"], changedSinceTakeover: true, previousValue: "原已勾：Bacon" },
    { name: "Passcode", value: "••••", changedSinceTakeover: true },
  ]);
});
