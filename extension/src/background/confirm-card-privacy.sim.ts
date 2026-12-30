import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../testing/fake-page.js";
import { HISTORY_PERSIST_BUDGET_BYTES, PanelHistory, cleanStoredHistory } from "./panel-history.js";
import type { PanelHistoryEntry, PanelHistoryItem } from "../relay.js";
import type { SendConfirmView } from "../../../shared/protocol.js";

type Listener = { addListener(): void; removeListener(): void };
const quiet: Listener = { addListener() {}, removeListener() {} };

Object.assign(globalThis, {
  __name: (fn: unknown) => fn,
  chrome: {
    runtime: { id: "ext-sim", getURL: (path: string) => path, onConnect: quiet, onMessage: quiet },
    tabs: { get: async (id: number) => ({ id, url: "https://form.example/", windowId: 1 }), query: async () => [], onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
    windows: { get: async () => ({ id: 1, focused: true }), onFocusChanged: quiet },
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
    scripting: { executeScript: async () => [] },
    debugger: {
      attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: quiet, onDetach: quiet,
      sendCommand: async (_: unknown, method: string, params: { expression?: string; returnByValue?: boolean }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "DOM.describeNode") return { node: { backendNodeId: 5 } };
        if (method !== "Runtime.evaluate") return {};
        // WHY: the page really runs the source text it is sent, so a helper the text forgets to carry fails here.
        return params.returnByValue ? { result: { value: (0, eval)(params.expression!) } } : { result: { objectId: "button" } };
      },
    },
  },
});

const { readCommitDetails } = await import("./exec/input.js");

const ADDRESS = "示例市示例路 1 号 2 单元";
const ACCOUNT = "6222000011112222333";
const BODY = '{"note":"只在请求正文里的一句话"}';
const FILLED = [ADDRESS, ACCOUNT, "只在请求正文里的一句话"];

const view: SendConfirmView = {
  id: "c1", host: "form.example", label: "Submit", kind: "submit",
  content: "收件地址：" + ADDRESS, body: BODY,
  fields: { items: [{ name: "收款账户", value: ACCOUNT }], empty: [] },
};

const event = (waiting: boolean, confirm: SendConfirmView): PanelHistoryItem =>
  ({ kind: "server", msg: { type: "agent_event", conversationId: "default", event: { kind: "send_confirm_wait", waiting, confirm } } });
const outcome = event(false, { id: "c1", host: "form.example", label: "Submit", kind: "submit", body: BODY, outcome: "send" });
const carries = (value: unknown) => FILLED.filter(text => JSON.stringify(value).includes(text));

test("等确认时侧栏拿得到整张卡，关掉重开也在；这些内容一个字都不落盘", () => {
  const history = new PanelHistory();
  const shown = history.record(event(true, view));
  assert.deepEqual(carries(shown), FILLED, "正在看的侧栏要看得到将要提交什么");
  assert.deepEqual(carries(history.since(0)), FILLED, "还在等确认时重开侧栏，卡上内容仍在");
  assert.deepEqual(carries(history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES)), [], "等待中的确认不能把表单内容写进磁盘");

  history.record(outcome);
  assert.deepEqual(carries(history.since(0)), [], "有了结果，重开只需要结果那一行");
  assert.deepEqual(carries(history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES)), []);
});

test("以前已经存下的表单内容，清理和恢复时都去掉，结果那一行还在", () => {
  const stored = { updatedAt: 1, entries: [{ seq: 1, item: event(true, view) }, { seq: 2, item: outcome }] as PanelHistoryEntry[] };
  assert.deepEqual(carries(cleanStoredHistory(stored)), []);

  const history = new PanelHistory();
  history.restore(stored);
  assert.deepEqual(carries(history.since(0)), []);
  assert.deepEqual(carries(history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES)), []);
  assert.match(JSON.stringify(history.since(0)), /"outcome":"send"/);
});

function input(props: { type?: string; name: string; label: string; value: string; [attribute: string]: string | undefined }) {
  const { type = "text", name, label, value, ...attributes } = props;
  const field = h("input", { type, name, ...attributes });
  return Object.assign(field, { type, name, value, checked: false, labels: [{ textContent: label, childNodes: [{ textContent: label, contains: () => false }] }] });
}

async function card(...fields: FakeElement[]) {
  Object.assign(globalThis, { HTMLFormElement: class {}, HTMLInputElement: class {}, HTMLSelectElement: class {} });
  const button = h("button", { rect: [0, 500, 100, 30] }, "Submit order");
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, Object.assign(h("form", { rect: [0, 0, 900, 600] }, ...fields, button), { elements: [] })));
  const details = await readCommitDetails(7, 10, 510, "submit");
  assert.notEqual(details.binding, "unavailable");
  return { content: details.content, fields: details.fields };
}

test("确认卡上哪一栏要遮住，按全局同一条规则判断", async () => {
  const shown = await card(
    input({ name: "number", label: "Number", value: "4111111111111111", autocomplete: "cc-number" }),
    input({ name: "code", label: "Code", value: "839201", autocomplete: "one-time-code" }),
    input({ name: "field7", label: "Field", value: "hunter2-shown", "data-bys-was-password": "" }),
    input({ name: "cc-number", label: "Number two", value: "5500005555555559" }),
  );
  const text = JSON.stringify(shown);
  assert.deepEqual(["4111111111111111", "839201", "hunter2-shown", "5500005555555559"].filter(secret => text.includes(secret)), []);
  assert.match(text, /••••/);
});

test("样子像密钥的值在确认卡上遮住，普通内容原样给用户核对", async () => {
  const token = "sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12";
  const shown = await card(
    input({ name: "api_key", label: "API key", value: token }),
    input({ name: "note", label: "备注", value: "请用 " + token + " 登录" }),
    input({ name: "account", label: "收款账户", value: ACCOUNT }),
  );
  const text = JSON.stringify(shown);
  assert.ok(!text.includes(token), text);
  assert.ok(!/redacted/.test(text), "卡片上用同一个遮挡符号，不露出内部英文标记");
  assert.deepEqual(shown.fields?.items.map(item => "value" in item && item.value), ["••••", "请用 •••• 登录", ACCOUNT]);
});

test("要用户核对的长号码、单号、用户名和附件名原样显示，摘要和清单一致", async () => {
  const plain = ["11010519491231002X", "GB29NWBK60161331926819", "LSVAA49J132047612", "SF1234567890123", "ORD20261230000123", "91350100M000100Y43", "ZhangSan19900101", "BK2026123000987", "IMG_20261230_123456.jpg"];
  const shown = await card(...plain.map((value, i) => input({ name: "f" + i, label: "第" + i + "项", value })));
  assert.deepEqual(shown.fields?.items.map(item => "value" in item && item.value), plain);
  assert.equal(shown.content, plain.map((value, i) => "第" + i + "项：" + value).join("；"));
});

test("格式明确的密钥和登录令牌在摘要和清单里都遮住，长到被截断也不露出开头", async () => {
  const secrets = [
    "sk-proj-Ab12Cd34Ef56Gh78Ij90Kl12",
    "ghp_Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56",
    "AKIAIOSFODNN7EXAMPLE",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c",
  ];
  for (const secret of secrets) {
    const shown = await card(input({ name: "note", label: "备注", value: secret }));
    assert.ok(!JSON.stringify(shown).includes(secret.slice(0, 8)), JSON.stringify(shown));
  }
});

function select(name: string, label: string, chosen: string, options: string[] = [chosen], wrapped = false) {
  const field = h("select", { name }, ...options.map(option => h("option", {}, option)));
  const tag = wrapped ? h("label", {}, h("span", {}, label), field) : h("label", {}, h("span", {}, label));
  Object.assign(field, { type: "select-one", name, value: chosen, labels: label ? [tag] : [], selectedOptions: [{ text: chosen, value: chosen }] });

  return { field, place: wrapped ? tag : field };
}

test("下拉框栏名是秘密栏时，确认卡也遮住选中项", async () => {
  const shown = await card(
    select("card_number", "付款账户", ACCOUNT).place,
    select("pay_from", "银行卡", "4111111111111111").place,
    select("holder", "身份证", "11010519491231002X", undefined, true).place,
  );
  const text = JSON.stringify(shown);
  assert.deepEqual([ACCOUNT, "4111111111111111", "11010519491231002X"].filter(secret => text.includes(secret)), [], text);
  assert.deepEqual(shown.fields?.items.map(item => "value" in item && item.value), ["••••", "••••", "••••"]);
});

test("包着下拉框的标签连选项文字一起带上时，选项里的字不让整栏被遮", async () => {
  const shown = await card(select("doc_type", "证件类型", "护照", ["身份证", "护照"], true).place);
  assert.deepEqual(shown.fields?.items, [{ name: "证件类型", value: "护照" }]);
});
