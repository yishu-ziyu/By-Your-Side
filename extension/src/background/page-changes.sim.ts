import assert from "node:assert/strict";
import test from "node:test";
import { flushDeferredPageChanges, forgetPageLater, hasPageBaseline, rememberPage } from "./page-changes.js";

test("what was read from the new page outlives the clean-up owed for the page before it", () => {
  const read = () => rememberPage(7, [], { byRef: new Map(), items: new Set() });
  read();
  forgetPageLater(7);
  flushDeferredPageChanges(7);
  assert.equal(hasPageBaseline(7), false, "the old page is forgotten");

  read();
  forgetPageLater(7);
  read();
  flushDeferredPageChanges(7);
  assert.equal(hasPageBaseline(7), true, "the page read after moving stays known");
});

test("长行展开前后都保留字段旧值的遮挡", async () => {
  const {pageChangesSince} = await import("./page-changes.js");
  const found = { byRef: new Map(), items: new Set<number>() };
  rememberPage(84, [], found);
  const changed = pageChangesSince(84, [{
    ref:21, body:"text: 旧内容…", expandedBody:"text: 旧内容和新文字", text:"  [ref=21] text: 旧内容…",
    interactive:true, inField:false,depth:1,
  }], text=>text.replaceAll("旧内容","已隐藏"),new Map(),found);
  assert.equal(changed?.text, "[ref=21] text: 已隐藏和新文字");
});

test("同页不同会话的页面变化基准独立，关页一并清掉", async () => {
  const {pageChangesSince,forgetPage} = await import("./page-changes.js");
  const found={byRef:new Map(),items:new Set<number>()};
  const row=(text:string)=>({ref:1, text, body:text, depth:0, inField:false, interactive:true});
  rememberPage(71,[row("第一轮")],found,"one");
  rememberPage(71,[row("第二轮")],found,"two");
  const check=(id:string)=>pageChangesSince(71,[row("第一轮")],text=>text,new Map(),found,id);
  assert.equal(check("one")?.text,"");
  assert.equal(check("two")?.text,"第一轮");
  assert.equal(check("three"),null);
  forgetPage(71);
  assert.equal(check("two"),null);
});
