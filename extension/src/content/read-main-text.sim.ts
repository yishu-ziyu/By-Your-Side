import assert from "node:assert/strict";
import { test } from "node:test";
import { h, contents, installFakePage, type FakeElement } from "../testing/fake-page.js";
import { readMainText } from "./read-main-text.js";

function open(...nodes: FakeElement[]) {
  installFakePage(h("body", {}, ...nodes), { title: "社区帖子" });
  Object.assign(globalThis, { location: new URL("https://community.example/posts/b7dc8"), Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 } });
}

const background = () => h("article", {}, "信息流里不相干的长文。".repeat(60), h("a", { href: "/other" }, "背景链接"));
const dialog = (...children: FakeElement[]) => h("div", { role: "dialog", "aria-modal": "true" }, ...children);

test("前台短帖比后面的长文优先，链接也来自同一阅读区域", () => {
  const article = h("article", {}, contents(h("p", {}, "活动时间有变化。")), h("a", { href: "/schedule" }, "活动日程"));
  for (const attrs of [{}, { inert: "" }, { style: { opacity: "0" } }]) {
    open(h("main", attrs, background()), dialog(article));
    const read = readMainText(500);
    assert.match(read.text, /活动时间有变化/);
    assert.doesNotMatch(read.text, /长文|背景链接/);
    assert.deepEqual(read.links, [{ text: "活动日程", href: "https://community.example/schedule" }]);
  }
});

test("详情页有多篇文章时，正文和地址属于同一个对象，长评论不能顶替正文", () => {
  open(dialog(h("article", { id: "post-b7dc8" }, "短的主帖正文"), h("article", { id: "reply-1" }, "长评论".repeat(100))));
  assert.equal(readMainText(200).text, "短的主帖正文");
});

test("无唯一主帖时读当前集合，保留同级内容，排除不可操作与不可见内容", () => {
  open(h("div", { inert: "" }, background()), h("div", { style: { opacity: "0" } }, background()),
    h("article", {}, "第一项"), h("article", {}, "第二项", h("span", { "aria-hidden": "true" }, "隐藏项")));
  assert.deepEqual(readMainText(200).text.split(/\s+/), ["第一项", "第二项"]);
});

test("嵌套弹层只读最内层，无法区分并列弹层时不得猜测", () => {
  open(dialog(background(), dialog(h("article", {}, "唯一可见内容"))));
  assert.equal(readMainText(200).text, "唯一可见内容");
  open(dialog(background()), dialog(h("article", {}, "另一层")));
  assert.throws(() => readMainText(200), /无法确定/);
});
