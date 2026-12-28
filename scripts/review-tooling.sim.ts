import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { countEmoji } from "./checks/check-style-tokens.mjs";
import { evidenceProblem, type Seen } from "./maintenance/ux-evidence.mts";
import { settlementOf } from "./maintenance/replay-row.mts";

const root = resolve(import.meta.dirname, "..");
function scratch(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),"bys-tooling-")));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const save = (file:string, data:unknown) => writeFileSync(file, JSON.stringify(data));

test("导入其他运行的判断会报错并保留原有标签", t => {
  const run = scratch(t), input=join(run,"export.json"), output=join(run,"review-decisions.jsonl");
  save(join(run,"run.json"),{runId:"mine"});
  const importRun = (runId:string) => {
    save(input,{runId,decisions:[{task:"BYS-012",mark:"ok"}]});
    return spawnSync(process.execPath,[join(root,"eval/harness/review.mjs"),run,"--import="+input]);
  };
  assert.equal(importRun("mine").status,0);
  const before = readFileSync(output,"utf8");
  assert.notEqual(importRun("other").status,0);
  assert.equal(readFileSync(output,"utf8"),before);
});

test("双侧都没有执行的任务也要报告，并区分重复轮次", t => {
  const dir=scratch(t);
  save(join(dir,"run.json"),{models:["m/x"],arms:{base:{},cand:{}},tasks:["A","B"],repeats:2});
  for (const side of ["base","cand"]) {
    const slug = side+"--r1--m_x";
    mkdirSync(join(dir,slug));mkdirSync(join(dir,"judge",slug),{recursive:true});
    save(join(dir,slug,"A.json"),{status:"ok",seconds_total:1});
    save(join(dir,"judge",slug,"A.json"),{verdict:"pass"});
  }
  execFileSync(process.execPath,[join(root,"eval/harness/paired.mjs"),dir]);
  const data=JSON.parse(readFileSync(join(dir,"paired.json"),"utf8"));
  assert.equal(data.pairs,1);
  assert.equal(data.dropped,3);
});

test("缺少依赖时在创建分支前结束", t => {
  const dir=scratch(t), repo=join(dir,"repo"), scripts=join(repo,"scripts/maintenance");
  mkdirSync(scripts,{recursive:true});
  copyFileSync(join(root,"scripts/maintenance/task.mjs"),join(scripts,"task.mjs"));
  const git=(...args:string[])=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}).trim();
  git("init","-q");git("add",".");git("-c","user.name=t","-c","user.email=t@example.invalid","commit","-qm","local");
  const result=spawnSync(process.execPath,[join(scripts,"task.mjs"),"fix/sample","--base="+git("rev-parse","HEAD")],{cwd:repo});
  assert.notEqual(result.status,0);
  assert.equal(existsSync(join(dir,"bys-sample")),false);
  assert.equal(git("branch","--list","fix/sample"),"");
});

test("同一字符串两个图标计两次",()=>assert.equal(countEmoji('const title = "👍👍";'),2));

test("截图中同一句有多个位置，不能只认第一处，也不能把行间空白当正文",()=>{
  const seen:Seen={screen:[{text:"核对失败",box:[0,0.1,1,0.05]},{text:"核对失败",box:[0,0.8,1,0.05]}],traceLines:[],timing:{secs:1,totalSecs:1,checkSecs:0}};
  const reason=(y:number,quote:string)=>evidenceProblem({kind:"screen",box:[0.1,y,0.1,0.05],quote},seen);
  assert.equal(reason(0.8,"核对失败"),null);
  assert.ok(reason(0.5,"核对失败核对失败"));
});

test("日志截断及其他回合的状态不能让当前回合提前完成",()=>{
  const runs=new Set(["r"]);
  assert.equal(settlementOf([{type:"trace_limit"}],runs).state,"unknown");
  assert.equal(settlementOf([{type:"agent_start",runId:"r"},{type:"agent_end",runId:"other"}],runs).state,"pending");
});

test("无效的网站分组参数不能得到零题成功", t=>{
  const dir=scratch(t);
  const r=spawnSync(process.execPath,["--import","tsx","scripts/probes/compare-real.mts",root,dir,"ext","--split=nonsense"],{cwd:root,encoding:"utf8"});
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/--split/);
});

test("需要追问的任务计入两轮耗时，阶段性说明不算已经交付",t=>{
  const dir=scratch(t), target=join(dir,"ext","A-1");
  mkdirSync(target,{recursive:true});
  save(join(dir,"result-ext.json"),[{id:"A-1",outcome:"pass",replied:true}]);
  const trace=(file:string,runId:string)=>{
    const events=[["run_start"],["tool_execution_start",{toolName:"send_user_message",toolCallId:"c",args:{kind:"finding",outcome:"partial"}}],["tool_execution_end",{toolName:"send_user_message",toolCallId:"c",isError:false}],["model_request"],["agent_end"]];
    writeFileSync(join(target,file),events.map(([type,data],i)=>JSON.stringify({runId,time:new Date(i*1000).toISOString(),type,data})).join("\n"));
  };
  trace("trace.jsonl","a");trace("trace-reply.jsonl","b");
  const run=()=>spawnSync(process.execPath,["--import","tsx","scripts/eval/time-breakdown.mts",dir],{cwd:root,encoding:"utf8"});
  const r=run();
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/1\/1 · 8\.0 s/);
  assert.match(r.stdout,/\| 8\.0 s \| .* \| 0 \|/);
  save(join(dir,"result-ext.json"),[{id:"A-1",outcome:"invalid"}]);
  assert.notEqual(run().status,0);
});

test("语音计时不复用上一轮首声，也不把其他任务的重送误记为本轮",t=>{
  const file=join(scratch(t),"voice.jsonl");
  const events=[
    {point:"user_done",key:"a",at:1000},{point:"delegation",key:"a",ref:"d",at:1050},
    {type:"host",event:"gpt_live_delegation_context",channel:"speakable",delegationId:"d",at:1150},
    {point:"remote_audio",key:"a",at:1300},{point:"user_done",key:"b",at:2000},
    {point:"result_resent",ref:"live-context",at:2100}
  ];
  writeFileSync(file,events.map(e=>JSON.stringify({type:"timing",voiceId:"v",...e})).join("\n"));
  const out=execFileSync(process.execPath,[join(root,"scripts/maintenance/logs.mjs"),"--voice","--file",file],{encoding:"utf8"});
  assert.match(out,/300 \(1\)/);
  assert.doesNotMatch(out,/结果重送过|-700/);
});

test("不完整的帧记录只忽略尚未写完的末行，不能默默接受无效目录", async()=>{
  const { frameRows } = await import("./acceptance/real-path/recording.mts");
  const valid = {file:"000001.jpg",at:3,track:"panel"};
  assert.deepEqual(frameRows(JSON.stringify(valid)+'\n{"track"'),[valid]);
  assert.throws(()=>frameRows('{}\n'));
  assert.throws(()=>frameRows(JSON.stringify({...valid,file:"../frame.jpg"})+'\n'));
});

test("帧节流优先保留最新图像，计时到期与停止时各写一次",async t=>{
  const { framePacer } = await import("./acceptance/real-path/recording.mts");
  t.mock.timers.enable({apis:["setTimeout"]});
  const writes:number[]=[];
  const pace = framePacer();
  const send = (at:number) => pace.push("x",at,1,()=>writes.push(at));
  send(0);send(.1);t.mock.timers.tick(200);send(.2);t.mock.timers.tick(800);
  assert.deepEqual(writes,[0,.2]);
  send(1.5);pace.flush();t.mock.timers.tick(1000);
  assert.deepEqual(writes,[0,.2,1.5]);
});

test("收到终止信号的用例也在台账保留一条中断记录", t=>{
  const dir=scratch(t), base=join(dir,"scripts/acceptance"), cases=join(base,"real-path");
  mkdirSync(cases,{recursive:true});
  copyFileSync(join(root,"scripts/acceptance/runs-ledger.mjs"),join(base,"runs-ledger.mjs"));
  const testFile=join(cases,"interrupt.mjs");
  writeFileSync(testFile,'import "../runs-ledger.mjs"; process.kill(process.pid, "SIGTERM"); setTimeout(()=>{},2000);');
  const result=spawnSync(process.execPath,[testFile],{cwd:dir,timeout:4000});
  assert.equal(result.signal,"SIGTERM");
  const record=JSON.parse(readFileSync(join(dir,"out/acceptance/real-path/runs.jsonl"),"utf8"));
  assert.equal(record.signal,"SIGTERM");
  assert.notEqual(record.ok,true);
});

test("验收通过但缺少录屏时，交互地图保留证据提醒",async t=>{
  const { importReport } = await import("./maintenance/dev-atlas.mjs");
  const dir=scratch(t), home=join(dir,"home"), report=join(dir,"report");
  mkdirSync(home);mkdirSync(report);
  save(join(report,"manifest.json"),{schemaVersion:1,title:"测试",status:"incomplete",issues:[],source:{commit:"a".repeat(40),expectedCommit:"a".repeat(40),dirty:false,buildSha256:"b".repeat(64),startedAt:new Date().toISOString()},cases:[{name:"one",status:"pass",seconds:1,issues:["缺少录屏"],media:[]}]});
  const id=await importReport(home,report);
  const row=JSON.parse(readFileSync(join(home,"atlas/records",id+".json"),"utf8")).rows[0];
  assert.equal(row.status,"fail");
  assert.match(row.note,/缺少录屏/);
});

test("构建指纹覆盖侧栏与嵌套目录的资源，文件名变化也可见",async t=>{
  const { buildFingerprint } = await import("./acceptance/build-fingerprint.mjs");
  const dist=scratch(t);
  mkdirSync(join(dist,"assets"));
  writeFileSync(join(dist,"background.js"),"bg");
  writeFileSync(join(dist,"sidepanel.js"),"x");
  const a=await buildFingerprint(dist);
  writeFileSync(join(dist,"sidepanel.js"),"y");
  const b=await buildFingerprint(dist);
  assert.notEqual(a,b);
  writeFileSync(join(dist,"assets/image.png"),"one");
  assert.notEqual(b,await buildFingerprint(dist));
});
