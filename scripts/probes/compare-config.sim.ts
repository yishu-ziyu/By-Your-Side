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

test("逐轮核实主请求和实际调用，升档、换模型或缺少证据都不算同档", async()=>{
  const {comparison,extensionEvidence}=await import("./compare-config.mts");
  const fair=comparison(["--mode=same-model"]);
  const base={runId:"r",sessionId:"main",turn:1};
  const start={...base,type:"run_start",data:{model:fair.model}};
  const request={...base,type:"model_request",data:{effort:"high"}};
  const call={...base,type:"model_call",data:{job:"main",model:fair.model,outcome:"ok"}};
  assert.equal(extensionEvidence(fair,[start,request,call]).requests,1);
  for(const sample of [
    [start], [start,request], [start,request,{...call,turn:2}],
    [start,request,call,{...request,turn:2,data:{effort:"xhigh"}},{...call,turn:2}],
    [start,{...request,data:{model:"other",effort:"high"}},call],
    [start,request,{...call,data:{...call.data,model:"other"}}],
    [start,request,call,{...call,data:{...call.data,job:"main_hedge",model:"other"}}],
    [start,request,call,{type:"trace_limit"}],
  ]) assert.throws(()=>extensionEvidence(fair,sample));
  assert.doesNotThrow(()=>extensionEvidence(comparison([]),[start,{...request,data:{effort:"xhigh"}}]));
});

test("CLI 只核对本次任务对应的执行上下文，不能拿命令行参数代替运行证据",async t=>{
  const {mkdtempSync,rmSync,mkdirSync,writeFileSync,realpathSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {comparison,cliEvidence}=await import("./compare-config.mts");
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"bys-cli-")));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const plan=comparison(["--mode=same-model"]);
  const id="9900bbcc-1234-1234-1234-123456789abc";
  const events=[{type:"thread.started",thread_id:id},{type:"turn.started"},{type:"turn.completed"}].map(x=>JSON.stringify(x)).join("\n");
  const start=Date.now();
  const folder=join(dir,"sessions",new Date(start).toISOString().slice(0,10).replaceAll("-","/"));
  mkdirSync(folder,{recursive:true});
  const file=join(folder,"rollout-local-"+id+".jsonl");
  function record(effort:string,model=plan.egoModel,cwd=dir){
    const rows=[{type:"session_meta",payload:{id,model_provider:"openai",cwd}},{type:"turn_context",payload:{model,effort,cwd}}];
    writeFileSync(file,rows.map(x=>JSON.stringify(x)).join("\n"));
  }
  await assert.rejects(cliEvidence(plan,events,dir,start,dir));
  record("high");
  assert.equal((await cliEvidence(plan,events,dir,start,dir))?.model,plan.egoModel);
  record("xhigh");await assert.rejects(cliEvidence(plan,events,dir,start,dir));
  record("high","unrelated");await assert.rejects(cliEvidence(plan,events,dir,start,dir));
  record("high",plan.egoModel,"/elsewhere");await assert.rejects(cliEvidence(plan,events,dir,start,dir));
  assert.equal(await cliEvidence(comparison([]),"",dir,start,dir),undefined);
});

test("主请求、调用和启动记录必须属于同一非空会话及任务",async()=>{
  const {TraceRecorder}=await import("../../shared/run-trace-core.js");
  const {comparison,extensionEvidence,UnverifiedComparison}=await import("./compare-config.mts");
  const fair=comparison(["--mode=same-model"]);
  const entries: string[]=[];
  const recorder=new TraceRecorder(()=>({prepare:async()=>{},append:async line=>{entries.push(line);}}));
  recorder.begin("",null,fair.model);
  recorder.event({type:"turn_start"});
  recorder.record("model_request",{effort:"high"});
  recorder.record("model_call",{job:"main",model:fair.model,outcome:"ok"});
  await recorder.flush();
  const [start,turn,request,call]=entries.map(line=>JSON.parse(line));
  const valid=[start,turn,request,call];
  assert.equal(start.turn,0);
  assert.equal(request.turn,1);
  assert.equal(extensionEvidence(fair,valid).requests,1);
  for (const invalid of [
    [{...start,runId:"other"},request,call],
    [{...start,sessionId:"other"},request,call],
    valid.map(line=>({...line,sessionId:undefined})),
    valid.map(line=>({...line,sessionId:"  "})),
    valid.map(line=>({...line,runId:""})),
    [start,request,call,{...start,runId:"another-task"}],
    [request,start,call],
  ]) assert.throws(()=>extensionEvidence(fair,invalid),UnverifiedComparison);
  assert.doesNotThrow(()=>extensionEvidence(comparison([]),valid.map(line=>({...line,sessionId:undefined}))));
});
