import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";
import { commitContextInPage, type WrittenFieldBaseline } from "./commit-context.js";
import { readFieldInPage } from "../../shared/field-read-in-page.js";
import { isSendConfirmFields, type SendConfirmFields } from "../../../../shared/protocol.js";

Object.assign(globalThis, { HTMLFormElement: class {}, HTMLInputElement: class {}, HTMLSelectElement: class {} });

function input(type: string, name: string, words: string, props: { checked?: boolean; value?: string; token?: string; attrs?: Record<string, string> } = {}) {
  const field = h("input", { type, name, ...(props.token ? { "data-sideagent-undo": props.token } : {}), ...(props.attrs ?? {}) });
  return Object.assign(field, { type, name, value: props.value ?? "", checked: !!props.checked, labels: words ? [{ childNodes: [{ textContent: words, contains: () => false }] }] : [] });
}

function select(name: string, words: string, optionLabels: string[], selectedIndex: number, token?: string) {
  const options = optionLabels.map((text, index) => Object.assign(h("option", {}, text), { text, selected: index === selectedIndex }));
  const field = h("select", { name, ...(token ? { "data-sideagent-undo": token } : {}) }, ...options);
  return Object.assign(field, {
    type: "select-one",
    name,
    value: optionLabels[selectedIndex] ?? "",
    options,
    selectedOptions: options[selectedIndex] ? [options[selectedIndex]] : [],
    labels: words ? [{ childNodes: [{ textContent: words, contains: () => false }] }] : [],
  });
}

const fieldset = (legend: string, ...fields: FakeElement[]) => h("fieldset", {}, h("legend", {}, legend), ...fields);

function readWith(written: readonly WrittenFieldBaseline[] | undefined, ...fields: FakeElement[]) {
  const button = h("button", { rect: [0, 500, 100, 30] }, "Submit order");
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, Object.assign(h("form", { rect: [0, 0, 900, 600] }, ...fields, button), { elements: [] })));
  return commitContextInPage(10, 510, "submit", "password", readFieldInPage, "sk-[A-Za-z0-9]{12,}", written) as { content: string; fields?: SendConfirmFields } | null;
}

const read = (...fields: FakeElement[]) => readWith(undefined, ...fields);

test("确认卡按组列出：单选给选中项，复选列出已勾和未勾，空的文本栏合成一行", () => {
  const found = read(
    input("text", "custname", "Customer name: ", { value: "张三" }),
    input("email", "custemail", "E-mail address: "),
    fieldset("Pizza Size", input("radio", "size", "Small"), input("radio", "size", "Large", { checked: true })),
    fieldset("Pizza Toppings", input("checkbox", "topping", "Bacon", { checked: true }), input("checkbox", "topping", "Onion")),
    fieldset("Delivery", input("radio", "slot", "Noon"), input("radio", "slot", "Evening")),
    input("checkbox", "agree", "同意条款"),
    input("text", "comments", "Delivery instructions: "),
  );
  assert.deepEqual(found?.fields, {
    items: [
      { name: "Customer name", value: "张三" },
      { name: "Pizza Size", picked: "Large" },
      { name: "Pizza Toppings", checked: ["Bacon"], unchecked: ["Onion"] },
      { name: "Delivery", picked: null },
      { name: "同意条款", checked: [], unchecked: ["同意条款"] },
    ],
    empty: ["E-mail address", "Delivery instructions"],
  });
});

test("一组超过协议上限的复选框：卡片数据仍然合法，已勾的优先列出并写明还有几项", () => {
  const found = read(fieldset("批量选择", ...Array.from({ length: 140 }, (_, i) => input("checkbox", "row", "第 " + i + " 行", { checked: i >= 135 }))));
  assert.ok(isSendConfirmFields(found?.fields), "超限的清单会让整条确认消息被拒收");
  const group = found.fields.items[0] as { checked: string[]; unchecked: string[]; moreUnchecked?: number };
  assert.deepEqual(group.checked, ["第 135 行", "第 136 行", "第 137 行", "第 138 行", "第 139 行"]);
  assert.equal(group.checked.length + group.unchecked.length + (group.moreUnchecked ?? 0), 140);
});

test("长表单的最后一项也在清单里", () => {
  const found = read(...Array.from({ length: 12 }, (_, i) => input("text", "f" + i, "第 " + i + " 项", { value: "内容".repeat(30) + i })));
  assert.ok(JSON.stringify(found?.fields ?? null).includes("内容11"));
});

test("接管改表后标出变动栏和原值；未变动栏保持简洁无标记", () => {
  const baselines: WrittenFieldBaseline[] = [
    { token: "u-name", kind: "text", sensitive: false, after: { value: "张三" } },
    { token: "u-tel", kind: "text", sensitive: false, after: { value: "13800000000" } },
    { token: "u-note", kind: "text", sensitive: false, after: { value: "尽快送达" } },
    { token: "u-city", kind: "select", sensitive: false, after: { indexes: [0] } },
    { token: "u-size-s", kind: "radio", sensitive: false, after: { pick: "u-size-l" } },
    { token: "u-bacon", kind: "check", sensitive: false, after: { checked: true } },
    { token: "u-onion", kind: "check", sensitive: false, after: { checked: false } },
    { token: "u-agree", kind: "check", sensitive: false, after: { checked: true } },
  ];
  const found = readWith(
    baselines,
    input("text", "custname", "Customer name: ", { value: "张三", token: "u-name" }),
    input("tel", "custtel", "Telephone: ", { value: "13911112222", token: "u-tel" }),
    input("text", "comments", "Delivery instructions: ", { value: "", token: "u-note" }),
    select("city", "City: ", ["北京", "上海"], 1, "u-city"),
    fieldset("Pizza Size",
      input("radio", "size", "Small", { token: "u-size-s" }),
      input("radio", "size", "Medium", { checked: true }),
      input("radio", "size", "Large", { token: "u-size-l" }),
    ),
    fieldset("Pizza Toppings",
      input("checkbox", "topping", "Bacon", { checked: false, token: "u-bacon" }),
      input("checkbox", "topping", "Onion", { checked: true, token: "u-onion" }),
    ),
    input("checkbox", "agree", "同意条款", { checked: false, token: "u-agree" }),
  );
  assert.ok(isSendConfirmFields(found?.fields));
  assert.deepEqual(found.fields, {
    items: [
      { name: "Customer name", value: "张三" },
      { name: "Telephone", value: "13911112222", changedSinceTakeover: true, previousValue: "13800000000" },
      { name: "Delivery instructions", value: "", changedSinceTakeover: true, previousValue: "尽快送达" },
      { name: "City", value: "上海", changedSinceTakeover: true, previousValue: "北京" },
      { name: "Pizza Size", picked: "Medium", changedSinceTakeover: true, previousValue: "Large" },
      { name: "Pizza Toppings", checked: ["Onion"], unchecked: ["Bacon"], changedSinceTakeover: true, previousValue: "原已勾：Bacon；原未勾：Onion" },
      { name: "同意条款", checked: [], unchecked: ["同意条款"], changedSinceTakeover: true, previousValue: "已勾" },
    ],
    empty: [],
  });
});

test("接管改表涉及敏感栏或原值含密钥：只标变动，不泄露明文与哈希", () => {
  const token = "sk-" + "Ab12".repeat(5);
  const baselines: WrittenFieldBaseline[] = [
    { token: "u-pwd", kind: "text", sensitive: true, after: { value: "#differenthash" } },
    { token: "u-note", kind: "text", sensitive: false, after: { value: "用 " + token + " 登录" } },
  ];
  const found = readWith(
    baselines,
    input("password", "password", "密码", { value: "new-secret-999", token: "u-pwd" }),
    input("text", "note", "备注", { value: "已改备注", token: "u-note" }),
  );
  assert.ok(isSendConfirmFields(found?.fields));
  const serialized = JSON.stringify(found.fields);
  assert.ok(!serialized.includes("new-secret-999"));
  assert.ok(!serialized.includes("differenthash"));
  assert.ok(!serialized.includes(token));
  assert.deepEqual(found.fields.items, [
    { name: "密码", value: "••••", changedSinceTakeover: true },
    { name: "备注", value: "已改备注", changedSinceTakeover: true, previousValue: "用 •••• 登录" },
  ]);
});

test("超过协议上限的长表单：接管后变动栏不会被截断丢弃", () => {
  const fields = Array.from({ length: 70 }, (_, i) => input("text", "f" + i, "第 " + i + " 项", {
    value: i === 65 ? "改后值" : "原值" + i,
    token: i === 65 ? "u-65" : undefined,
  }));
  const found = readWith([{ token: "u-65", kind: "text", sensitive: false, after: { value: "原值65" } }], ...fields);
  assert.ok(isSendConfirmFields(found?.fields));
  assert.equal(found.fields.items.length, 60);
  assert.ok(found.fields.items.some(item => item.name === "第 65 项" && item.changedSinceTakeover === true && item.previousValue === "原值65"));
});
