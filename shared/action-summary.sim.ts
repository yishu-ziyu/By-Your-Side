import assert from "node:assert/strict";
import test from "node:test";
import { recordIntent } from "./site-methods.js";
import { endingFromResults } from "./task-results.js";
import { plainStep } from "./user-facing.js";
import { isNudgeResult } from "./nudge.js";

test("保存目的地优先于默认记录", () => {
  for (const text of ["帮我记录到备忘录", "帮我记录在 Notion", "帮我保存到本地"]) assert.equal(recordIntent(text), null);
  assert.deepEqual(recordIntent("帮我记下这条"), {flomo:true,memory:true,named:false});
  assert.deepEqual(recordIntent("帮我记录到记忆"), {flomo:false,memory:true,named:true});
});

test("普通英文不当成工具名", () => {
  assert.equal(plainStep("download quarterly report"),"download quarterly report");
  assert.equal(plainStep("open_tab A"),"打开标签页 A");
});

test("同一栏重复写入不增加完成栏数", () => {
  const fill = {tool:"fill",status:"satisfied" as const,target:"#title",description:"标题",evidence:null};
  assert.equal(endingFromResults([fill,fill,{...fill,target:null}],"complete"),"填好 1 栏，没提交");
  assert.doesNotMatch(endingFromResults([{...fill,target:null}],"complete"),/1 栏/);
});

test("建议文字仅拉丁字母、数字和空格按半宽计算", () => {
  const fits = (sentence:string) => isNudgeResult({type:"nudge_result",requestId:"test",nudge:{sentence, actionLabel:"阅读",prompt:"打开",evidence:[{text:"有效",url:"https://example.com/"}]}});
  assert.ok(fits("é2 ".repeat(14)));
  assert.equal(fits("ع".repeat(40)),false);
});
