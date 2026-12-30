import assert from "node:assert/strict";
import { test } from "node:test";
import { sendLabelKind } from "../../shared/mark-actions.js";
import { contents, h, installFakePage } from "../../testing/fake-page.js";
import { submitProbeInPage } from "./fill-typing.js";
import { buttonPlaceInPage } from "../../shared/commit-label.js";
import { enterSendButtonInPage, enterSendRectInPage } from "./enter-send-in-page.js";
import { keyEffectInPage, payNamesNearInPage, unmarkedControlInPage } from "./key-effect-in-page.js";

const enterEffect = () => keyEffectInPage(true, "", "data-own", sendLabelKind, enterSendButtonInPage, buttonPlaceInPage, payNamesNearInPage, unmarkedControlInPage);

const editor = (text = "周五开会") => h("div", { rect: [200, 300, 700, 480], contenteditable: "true", role: "textbox" }, text);

test("输入框外包着多层 display:contents 时，仍找到同一个发送框里的按钮", () => {
  const box = editor();
  const composer = h("div", {}, h("div", {}, contents(contents(contents(h("div", {}, contents(box)))))), h("div", {}, h("button", { "aria-label": "发送", rect: [850, 640, 36, 36] })));
  installFakePage(h("body", {}, h("main", {}, composer)), { active: box });
  const hit = enterEffect();
  assert.equal(hit.send, "always");
  assert.equal(hit.label, "发送");
  assert.deepEqual(enterSendRectInPage(box as unknown as HTMLElement, sendLabelKind, enterSendButtonInPage), { left: 850, top: 640, width: 36, height: 36 });
});

test("不越过对话区去拿别处的发送按钮", () => {
  const box = editor();
  installFakePage(h("body", {}, h("button", {}, "发送"), h("main", {}, h("div", {}, box))), { active: box });
  const hit = enterEffect();
  assert.equal(hit.send, "always");
  assert.equal(hit.label, "回车发送");
});

test("表单里的发送按钮藏着也照样算会发送", () => {
  const box = h("input", { type: "text" });
  const form = h("form", {}, box, h("button", { rect: [0, 0, 0, 0] }, "发送"));
  Object.assign(form, { elements: form.children });
  installFakePage(h("body", {}, form), { active: box });
  Object.assign(box, { ownerDocument: document });
  assert.equal(enterEffect().send, "always");
});

test("单行框外包着 display:contents 时，回车前仍看得到旁边的付款和发送按钮", () => {
  const box = h("input", { type: "text", "aria-label": "备注" });
  const field = h("div", {}, contents(contents(contents(h("div", {}, box)))));
  installFakePage(h("body", {}, h("main", {}, h("div", {}, field, h("button", {}, "确认支付"), h("button", {}, "发送")))), { active: box });
  Object.assign(document, { hasFocus: () => true });
  Object.assign(box, { ownerDocument: document, type: "text" });
  assert.ok(enterEffect().pay.includes("确认支付"));
  assert.deepEqual(submitProbeInPage.call(box, null), { labels: ["确认支付", "发送"] });
});