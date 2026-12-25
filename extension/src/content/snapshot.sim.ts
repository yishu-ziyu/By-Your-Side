import assert from "node:assert/strict";
import { test } from "node:test";
import { contents, h, installFakePage, type FakeElement } from "../testing/fake-page.js";

async function snapshotOf(...children: FakeElement[]): Promise<string> { return snapshotIn("viewport", ...children); }

async function snapshotIn(area: string, ...children: FakeElement[]): Promise<string> {
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, ...children));
  const scope = globalThis as unknown as { __sideagent?: { snapshot(scope?: string): string } };
  delete scope.__sideagent;
  await import(`./snapshot.js?run=${Math.random()}`);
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
