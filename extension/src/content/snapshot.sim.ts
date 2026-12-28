import assert from "node:assert/strict";
import { test } from "node:test";
import { contents, h, installFakePage, type FakeElement } from "../testing/fake-page.js";

let runs = 0;

async function snapshotOf(...children: FakeElement[]): Promise<string> { return snapshotIn("viewport", ...children); }

async function snapshotIn(area: string, ...children: FakeElement[]): Promise<string> {
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, ...children));
  const scope = globalThis as unknown as { __sideagent?: { snapshot(scope?: string): string } };
  delete scope.__sideagent;
  await import(`./snapshot.js?run=${runs++}`);
  return scope.__sideagent!.snapshot(area);
}

test("视口快照穿过 display:contents 外层，看得到正文、输入框和发送按钮", async () => {
  const text = await snapshotOf(contents(contents(
    h("p", { rect: [100, 100, 400, 20] }, "最近一条消息"),
    h("div", { rect: [100, 600, 400, 40], contenteditable: "true", role: "textbox", "aria-label": "消息" }),
    h("button", { rect: [520, 600, 36, 36] }, "发送"),
  )));
  assert.match(text, /最近一条消息/);
  assert.match(text, /textbox "消息"/);
  assert.match(text, /button "发送"/);
});

test("只有图标的按钮写出无障碍名称", async () => {
  assert.match(await snapshotOf(h("button", { rect: [520, 600, 36, 36], "aria-label": "发送" }, h("svg"))), /button "发送"/);
});

test("外层很深时，定位路径不能吃光篇幅，排在最后的输入框仍看得到", async () => {
  const deep = (leaf: FakeElement) => Array.from({ length: 40 }).reduce<FakeElement>(inner => h("div", { rect: [0, 0, 900, 700] }, inner), leaf);
  const messages = Array.from({ length: 20 }, (_, i) => h("button", { rect: [10, i * 20, 80, 18] }, "打开附件" + i));
  const text = await snapshotOf(deep(h("div", { rect: [0, 0, 900, 700] }, ...messages, h("div", { rect: [10, 600, 400, 40], contenteditable: "true", role: "textbox", "aria-label": "消息" }))), h("button", { id: "save", rect: [10, 650, 60, 20] }, "保存"));
  assert.match(text, /textbox "消息"/);
  assert.match(text, /button "保存" loc=css:#save/);
  assert.doesNotMatch(text, /truncated/);
});

test("直接写在 display:contents 里的文字也看得到", async () => {
  const bare = contents("直接写的文字");
  bare.textRect = [100, 100, 80, 20];
  assert.match(await snapshotOf(bare), /直接写的文字/);
});

test("display:contents 自己没有版面：不发编号；隐藏的仍整棵剪掉", async () => {
  const link = h("a", { style: { display: "contents" }, href: "/x" }, h("span", { rect: [10, 10, 60, 20] }, "卡片"));
  const hidden = h("div", { style: { display: "contents", visibility: "hidden" } }, h("p", { rect: [10, 40, 60, 20], style: { visibility: "hidden" } }, "看不见的字"));
  const none = h("div", { style: { display: "none" } }, contents(h("p", { rect: [10, 40, 60, 20] }, "没显示的字")));
  const text = await snapshotOf(link, hidden, none);
  assert.match(text, /text: 卡片/);
  assert.doesNotMatch(text, /ref=\d+\] link/);
  assert.doesNotMatch(text, /看不见的字|没显示的字/);
});

test("display:contents 上写的 overflow 不生效，不能拿它的零尺寸去裁子元素", async () => {
  const text = await snapshotOf(h("div", { style: { display: "contents", overflowX: "hidden", overflowY: "hidden" } }, h("button", { rect: [10, 10, 60, 20] }, "保存")));
  assert.match(text, /button "保存"/);
});

test("内容太多没读完时，不编一个剩余数量", async () => {
  const text = await snapshotIn("full", ...Array.from({ length: 1000 }, (_, i) => h("button", { rect: [10, i, 80, 18] }, `按钮${i}`)));
  assert.doesNotMatch(text, /按钮999/);
  assert.match(text, /truncated/);
  assert.doesNotMatch(text, /\d+ more elements/);
});

test("几个大输入框各有名字：快照里分得清", async () => {
  const labelled = h("textarea", { rect: [10, 60, 300, 80] });
  Object.assign(labelled, { labels: [{ textContent: "发票抬头" }] });
  const text = await snapshotOf(
    h("textarea", { rect: [10, 10, 300, 40], "aria-label": "收货备注" }), labelled,
    h("textarea", { rect: [10, 150, 300, 40], placeholder: "写点什么" }),
    h("textarea", { rect: [10, 250, 300, 40], placeholder: "请输入内容", "aria-label": "审核意见" }),
    h("div", { rect: [10, 200, 300, 40], contenteditable: "true", "aria-label": "评论" }, "已经写的字"),
    h("div", { rect: [10, 300, 300, 40], contenteditable: "true", role: "textbox", "aria-label": "留言" }, "改成周六"),
    h("textarea", { rect: [10, 350, 300, 40], placeholder: "请填写", name: "reason" }),
  );
  assert.match(text, /textarea "收货备注"/);
  assert.match(text, /textarea "发票抬头"/);
  assert.match(text, /textarea placeholder="写点什么"/);
  assert.match(text, /textbox "留言" value="改成周六"/);
  assert.match(text, /textarea "reason" placeholder="请填写"/);
  assert.match(text, /textarea "审核意见" placeholder="请输入内容"/);
  assert.match(text, /div "评论" value="已经写的字"/);
});

test("body 带 id 时子元素路径仍锚定在 body；深层内嵌 id 节点仍写出短路径", async () => {
  installFakePage(h("body", { id: "page-body", rect: [0, 0, 900, 700] },
    h("div", { rect: [10, 10, 200, 30] }, h("button", { rect: [10, 10, 80, 24] }, "普通按钮")),
    h("div", { rect: [10, 50, 200, 30], style: { display: "none" } }, "隐藏兄弟"),
    h("div", { rect: [10, 90, 200, 30] }, h("button", { rect: [10, 90, 80, 24] }, "第三个块")),
  ));
  const scope = globalThis as unknown as { __sideagent?: { snapshot(scope?: string): string } };
  delete scope.__sideagent;
  await import(`./snapshot.js?run=${runs++}`);
  const text = scope.__sideagent!.snapshot("viewport");
  assert.match(text, /button "普通按钮" loc=css:body > div:nth-of-type\(1\) > button:nth-of-type\(1\)/);
  assert.match(text, /button "第三个块" loc=css:body > div:nth-of-type\(3\) > button:nth-of-type\(1\)/);
});

test("被小尺寸 overflow:hidden 容器裁切的 position:fixed 按钮在视口快照里依然可见", async () => {
  const text = await snapshotOf(
    h("div", { rect: [0, 0, 20, 20], style: { overflowX: "hidden", overflowY: "hidden" } },
      h("button", { rect: [100, 100, 80, 28], style: { position: "fixed" } }, "悬浮提交"),
      h("button", { rect: [100, 140, 80, 28] }, "被裁掉的按钮"),
    ),
  );
  assert.match(text, /button "悬浮提交"/);
  assert.doesNotMatch(text, /被裁掉的按钮/);
});

test("带普通名称的验证码和一次性密码框不显示草稿", async () => {
  const snapshot = await snapshotOf(
    h("div", { role: "textbox", contenteditable: "true", "aria-label":"消息", id:"otp" }, "123987"),
    h("div", { role: "textbox", contenteditable: "true", "aria-label":"其他", autocomplete:"one-time-code" }, h("span", {}, "914802")),
  );
  assert.doesNotMatch(snapshot, /123987|914802/);
  assert.match(snapshot, /消息/);
});

test("同名字段不会遮蔽表单的可见性判断", async () => {
  const form = h("form", {}, h("button", {}, "保存"));
  Object.defineProperty(form, "checkVisibility", { value: h("input") });
  assert.match(await snapshotOf(form), /保存/);
});
