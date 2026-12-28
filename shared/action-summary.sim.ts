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

test("复合填写已按下回车时不能再断言没提交", () => {
  const evidence = { tool:"fill", toolCallId:"i", target:"邮箱", member:"lead", runId:"task",submitPressed:true as const };
  const result = { tool:"fill", status:"satisfied" as const,target:"邮箱", description:"输入地址", evidence };
  assert.equal(endingFromResults([result],"complete"),"填好 1 栏，已按回车");
});

test("新填写后不沿用旧表单的提交或回车",async()=>{
  const {foldedEffects}=await import("./task-results.js");
  const fill={id:"a",tool:"fill",target:"#one",status:"satisfied" as const,description:"填写",evidence:null};
  const submit={...fill,id:"b",tool:"click",target:"#submit",description:"提交"};
  const next={...fill,id:"c",target:"#secondForm"};
  const folded=foldedEffects([...Array.from({length:63},()=>fill),submit]);
  assert.match(endingFromResults([next],"complete",folded),/没提交/);
  assert.match(endingFromResults([fill,submit,next],"complete"),/没提交/);
  assert.match(endingFromResults([next,submit],"complete",folded),/并提交/);
  assert.match(endingFromResults([next],"complete",{...folded,pressed:true,submitted:false}),/没提交/);
  assert.equal(foldedEffects([next],folded).submitted,false);
});
