import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("训练跨站任务不会随热门帖跳到测试站点",()=>{
  const src=readFileSync(new URL("./compare-real.mts",import.meta.url),"utf8");
  const task=src.slice(src.indexOf('id: "X2"'),src.indexOf('id: "X3"'));
  assert.doesNotMatch(task,/hnItem/);
  assert.match(task,/archive\.org/i);
});
test("同型号对比需要两端均提供同一型号，默认体验不据此归因",async()=>{
  const { comparison, verifyCatalogs }=await import("./compare-config.mts");
  const ordinary=comparison([]);
  assert.match(ordinary.note,/不能归因/);
  const fair=comparison(["--mode=same-model","--model=openai-codex/gpt-6.1-sol"]);
  assert.equal(fair.egoModel,"gpt-6.1-sol");
  assert.throws(()=>comparison(["--mode=same-model","--model=kimi-coding/k3.2-flash"]));
  const ext=[{id:"gpt-6.1-sol",efforts:["high"]}],cli=[{slug:"gpt-6.1-sol",visibility:"list",supported_reasoning_levels:[{effort:"high"}]}];
  verifyCatalogs(fair,ext,cli);
  assert.throws(()=>verifyCatalogs(fair,ext,[]));
  assert.throws(()=>verifyCatalogs(fair,[],cli));
  assert.throws(()=>verifyCatalogs(fair,[{...ext[0],discoveryOnly:true}],cli));
});

test("同一个对比报告不能混入不同型号或不同题目",async t=>{
  const {mkdtempSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const { comparison,recordPlan }=await import("./compare-config.mts");
  const dir=mkdtempSync(join(tmpdir(),"bys-pair-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const original=comparison([]);
  await recordPlan(dir,original,["X2"],1);
  await recordPlan(dir,original,["X2"],1);
  await assert.rejects(recordPlan(dir,comparison(["--mode=same-model"]),["X2"],1));
  await assert.rejects(recordPlan(dir,original,["S1"],1));
});
