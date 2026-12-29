import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAcceptanceReport } from "./acceptance-report.mjs";
function fixture(t: TestContext) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "bys-cases-")));
  t.after(() => rmSync(repo, {recursive:true,force:true}));
  const root = join(repo,"out/acceptance/real-path");
  const stamp = "2026-01-01T01-30-00-000Z";
  const logDir = join(root,"logs-"+stamp);
  mkdirSync(logDir,{recursive:true});
  const output = join(repo,"out/pr-cases-report");
  const summary = join(root,"summary-"+stamp+".json");
  const run = (names:string[]) => {
    const commit="f".repeat(40);
    writeFileSync(summary,JSON.stringify({runKind:"pr",startedAt:"2026-01-01T01:30:00.000Z",logDir,selectedCases:names,recorded:false,commit,dirty:false,buildSha256:"a".repeat(64),
      results:names.map(name=>({name,status:"pass",exitCode:0,seconds:1}))}));
    return createAcceptanceReport({repo,summary,output,expectedCommit:commit,prEvidence:true});
  };
  const png=(path:string)=>writeFileSync(path,Buffer.from([137,80,78,71,13,10,26,10]));
  return {repo,root,stamp,logDir,output,run,png,summary};
}

test("验收日志支持 JSON 单行、多行、截图和读数及标准证据，只导出本轮安全字段", async t=>{
  const {repo,root,stamp,logDir,output,run,png}=fixture(t);
  const names=["error-recovery","target-gone","sidebar-interaction","pay-stop"];
  for (const [i,name] of names.entries()){
    const dir=i===2?join(repo,"out/acceptance/sidebar-interaction/run"):join(root,stamp+"-"+name);
    mkdirSync(dir,{recursive:true});
    const line=[JSON.stringify({artifacts:dir}),JSON.stringify({artifacts:dir},null,2),"4/4 通过；截图和读数："+dir,"证据："+dir][i]!;
    writeFileSync(join(logDir,name+".log"),"private-data\n"+line);
    png(join(dir,["auth-card.png","control-sidebar.png","1-idle-400.png","a-panel.png"][i]!));
    writeFileSync(join(dir,"result.json"),JSON.stringify({status:"PASS",checks:[{pass:true}],secret:"private-data"}));
    writeFileSync(join(dir,"model-requests.json"),"private-data");
  }
  const report=await run(names);
  assert.equal(report.status,"pass");
  const manifest=JSON.parse(readFileSync(report.manifest,"utf8"));
  for (const c of manifest.cases){
    assert.equal(c.media.length,1);
    const data=readFileSync(join(output,"diagnostics",c.name,"result.json"),"utf8");
    assert.match(data,/PASS/);
    assert.doesNotMatch(data,/private-data/);
    assert.equal(existsSync(join(output,"diagnostics",c.name+".log")),false);
  }
});

test("不能把其他用例、私有日志目录、符号链接或非测试图片打包", async t=>{
  const {repo,root,stamp,logDir,run,png}=fixture(t);
  const dir=join(root,stamp+"-error-recovery"), privateDir=join(repo,"out/dev-pipeline");
  mkdirSync(dir);mkdirSync(privateDir,{recursive:true});png(join(privateDir,"private.png"));
  png(join(dir,"private.png"));
  symlinkSync(join(privateDir,"private.png"),join(dir,"auth-card.png"));
  writeFileSync(join(logDir,"error-recovery.log"),"证据："+privateDir+"\n证据："+dir);
  const result=await run(["error-recovery"]);
  assert.equal(result.status,"incomplete");
  assert.deepEqual(JSON.parse(readFileSync(result.manifest,"utf8")).cases[0].media,[]);
});

test("只有同一提交的自动任务能退回草稿，结果必须在远端复查",async()=>{
  const {restoreDraft}=await import("./dev-pipeline-state.mjs");
  const row={pr:"example",commit:"a".repeat(40)};
  let calls=0,draft=false,head=row.commit;
  function gh(_bin:string,args:string[]){
    if (args[1]==="ready"){assert.deepEqual(args,["pr","ready","example","--undo"]);calls++;draft=true;return "";}
    return JSON.stringify({state:"OPEN",headRefOid:head,isDraft:draft});
  }
  restoreDraft(row,gh);restoreDraft(row,gh);assert.equal(calls,1);
  draft=false;head="b".repeat(40);
  assert.throws(()=>restoreDraft(row,gh));assert.equal(calls,1);
  head=row.commit;
  assert.throws(()=>restoreDraft(row,(bin:string,args:string[])=>args[1]==="ready"?"":gh(bin,args)));
});

test("PR 用例失败时 Actions 控制台不包含原始日志，本机仍能看日志尾部",async t=>{
  const {copyFileSync,symlinkSync}=await import("node:fs");
  const {spawnSync}=await import("node:child_process");
  const {fileURLToPath}=await import("node:url");
  const {repo}=fixture(t);
  const root=fileURLToPath(new URL("../../",import.meta.url));
  const suite=join(repo,"scripts/acceptance/real-path"),dist=join(repo,"dist");
  mkdirSync(suite,{recursive:true});mkdirSync(dist);
  symlinkSync(join(root,"node_modules"),join(repo,"node_modules"),"dir");
  for(const name of ["real-path/run-all.mts","build-fingerprint.mjs","temp-profile.mjs","promises.mjs","ci-cases.mjs"]) {
    copyFileSync(join(root,"scripts/acceptance",name),join(repo,"scripts/acceptance",name));
  }
  writeFileSync(join(repo,"scripts/acceptance/nodes.mts"),'export const PR_CASES=["one"];');
  writeFileSync(join(suite,"harness.mts"),'export const REPO=process.cwd();');
  writeFileSync(join(suite,"one.mts"),'console.error("private-probe"); process.exit(1);');
  const execute=(ci:boolean)=>{
    const r=spawnSync(process.execPath,["--import","tsx",join(suite,"run-all.mts"),"--pr"],{
      cwd:repo,encoding:"utf8",env:{...process.env,GITHUB_ACTIONS:ci?"true":"false",BYS_SHARD_STAMP:ci?"01":"02",SIDEAGENT_ACCEPTANCE_DIST:dist}});
    assert.equal(r.status,1,r.stderr);
    assert.match(r.stdout,/✘ one/);
    return r.stdout+r.stderr;
  };
  assert.doesNotMatch(execute(true),/private-probe/);
  assert.match(readFileSync(join(repo,"out/acceptance/real-path/logs-01/one.log"),"utf8"),/private-probe/);
  assert.match(execute(false),/private-probe/);
});

test("自动浏览器失败报告只打包本轮可公开结果，不含原日志或载荷",async t=>{
  const {ciCases}=await import("../acceptance/ci-cases.mjs");
  const {spawnSync}=await import("node:child_process");
  const {repo,root,stamp,logDir,summary,png}=fixture(t);
  const {evidencePaths}=await import("./pr-evidence.mjs");
  assert.deepEqual([...evidencePaths(JSON.stringify({status:"FAIL",out:root},null,2))],[root]);
  const name="source-budget";
  const part=ciCases("1").includes(name)?"1":"2";
  const cases=ciCases(part);
  assert.ok(cases.includes(name));
  const dir=join(root,stamp+"-"+name);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"result.json"),JSON.stringify({status:"FAIL",private:"fixture-private",checks:[{pass:false,actual:"fixture-private"}]}));
  png(join(dir,"scratch.png"));
  writeFileSync(join(logDir,name+".log"),"fixture-private\n"+JSON.stringify({status:"fail",error:"fixture-private",out:dir}));
  writeFileSync(summary,JSON.stringify({runKind:"ci-part",part,startedAt:"2026-01-01T01:30:00.000Z",logDir,
      results:cases.map(entry=>({name:entry,status:entry===name?"fail":"pass",seconds:2,details:"fixture-private"}))}));
  const run=spawnSync(process.execPath,[join(process.cwd(),"scripts/acceptance/ci-summary.mjs"),part], {cwd:repo,env:{...process.env,GITHUB_OUTPUT:"",GITHUB_STEP_SUMMARY:"",GITHUB_ACTIONS:"true"}});
  assert.equal(run.status,1);
  const output=join(repo,"out/browser-evidence");
  assert.ok(existsSync(join(output,"summary.json")));
  assert.equal(readFileSync(join(output,"summary.json"),"utf8").includes("fixture-private"),false);
  assert.deepEqual(JSON.parse(readFileSync(join(output,name,"result.json"),"utf8")),{status:"FAIL",checks:[false]});
  assert.equal(existsSync(join(output,name,"scratch.png")), false);
});
