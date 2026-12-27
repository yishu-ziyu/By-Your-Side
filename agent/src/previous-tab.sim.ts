import assert from "node:assert/strict";
import test from "node:test";
import { openTabsAtStart, referenceNote } from "./tab-context.js";
import type { TabInfo } from "../../shared/protocol.js";

const pages: TabInfo[] = Array.from({length: 22}, (_, i) => ({
  id:i+1, title:"资料" + (i+1), url:"https://example.org/" + (i+1), windowId:1, active:i===21, working:false,
}));

function visible(previousTabId: number, tabs = pages) {
  const {text, references} = openTabsAtStart(tabs, 22, previousTabId);
  return text + referenceNote(references);
}

test("换页前后标题和网页集合相同，上一页不同，模型应能区分且保住第 21 个标签", () => {
  const fromA = visible(21), fromB = visible(1);
  assert.notEqual(fromA, fromB);
  assert.match(fromA, /刚浏览的上一页 → tab 21 "资料21"/);
  assert.match(fromA, /\[21\] 资料21/);
  assert.match(fromA, /\[22\] 资料22/);
  assert.equal(fromA.split("\n").filter(line=>/^\[\d+\]/.test(line)).length,20);
});

test("上一页已关闭、移入别的窗口、是当前页或受限页时不引用",()=>{
  for(const other of [{windowId:2},{url:"chrome://settings/"},{id:99}]){
    const tabs=pages.map(t=>t.id===21?{...t,...other}:t);
    assert.equal(visible(21,tabs),visible(22,tabs));
  }
});
