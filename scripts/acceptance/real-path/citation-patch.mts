import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {REPO,launchRealPath,requireHeadless,siteAddress,until} from './harness.mts';
import {startScriptedModel,type Rule} from './scripted-model.mts';
requireHeadless();
const out=join(REPO,'out/acceptance/real-path',`${new Date().toISOString().replace(/[:.]/g,'-')}-citation-patch`);await mkdir(out,{recursive:true});
const site=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end('<!doctype html><title>Startup evidence</title><article><h1>Startup evidence</h1><p>Join our newsletter to receive monthly company updates.</p><p>Founders recruit their earliest users by contacting each person individually.</p><p>Small weekly gains compound into very large numbers.</p><p>A large product launch cannot replace the work of recruiting early users.</p></article>'));
await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${siteAddress(site).port}/`;
const ASK='只换一条出处：这篇文章的论证结构是什么';
const verdict={items:[{text:'论证结构',done:false}],status:'continue',repair:'correct_result',needsWrite:false,verificationSubject:'answer',remaining:'修正出处',correction:'大发布那条出处指到了订阅广告',citationChecks:[{index:0,supported:true,reason:'对应'},{index:1,supported:true,reason:'对应'},{index:2,supported:false,reason:'定位到了订阅广告'}]};
const main:Rule={match:'只换一条出处',steps:[{text:''}]};
const rejected=process.argv.includes('--rejected');
const passed={...verdict,items:[{text:'论证结构',done:true}],status:'done',repair:undefined,remaining:'',correction:'',citationChecks:verdict.citationChecks.map(c=>({...c,supported:true}))};
const check:Rule={match:'"goalPage"',steps:[{text:''}]};
let answers=0,checks=0,redone=false;
const model=await startScriptedModel([
 check,
 {match:'"unsupportedCitations"',steps:[{text:JSON.stringify({citations:[{index:2,anchor:'A large product launch cannot replace'}]})}]},
 {match:'USER REQUEST: 只换一条出处',steps:[{text:JSON.stringify({problems:[]})}]},
 main,
],undefined,payload=>{
 if(!payload.tools?.length){
  const last=payload.messages?.at(-1)?.content;const body=typeof last==='string'?last:(last??[]).map(p=>p.text??'').join('');
  if(body.includes('"goalPage"')){checks++;const right=/"anchor":"A large product launch/.test(body);check.steps=[{text:JSON.stringify(right&&!(rejected&&checks===2)?passed:verdict)}];}
  return;
 }
 const input=(payload.messages??[]).filter(m=>m.role!=='assistant').map(m=>typeof m.content==='string'?m.content:(m.content??[]).map(p=>p.text??'').join('')).join('\n');
 const id=/\[source:(s[0-9a-f]{8,16})\]/.exec(input)?.[1]??'';
 answers++;if(input.includes('[GOAL CHECK]'))redone=true;
 main.steps=[{text:`核心是亲手招募。\n<card title="论证结构"><diagram>flowchart TB\n A["逐个招募"] --> B["每周复利"]\n A --> C["大发布不能代替"]</diagram><cite node="A" source="${id}" anchor="Founders recruit their earliest users"></cite><cite node="B" source="${id}" anchor="Small weekly gains compound"></cite><cite node="C" source="${id}" anchor="${redone?'A large product launch cannot':'Join our newsletter to receive'}"></cite></card>`}];
});
const rp=await launchRealPath();let error='';let panel='';const evidence:Record<string,unknown>={};
const CITES=`(()=>{const f=[...document.querySelectorAll('.gc-diagram')];const li=[...(f.at(-1)?.querySelectorAll('.gc-cites li[data-node]')??[])];return {diagrams:f.length,cites:Object.fromEntries(li.map(x=>[x.dataset.node,x.textContent.replace(/^…/,'').slice(0,40)]))};})()`;
type Cites={diagrams:number;cites:Record<string,string>};
const fixed=async()=>{const s=await rp.evaluate(panel,CITES).catch(()=>null) as Cites|null;return s?.cites.C?.startsWith('A large product launch')?s:undefined;};
try{
 const blank=(await rp.targets()).find(t=>t.type==='page'&&t.url==='about:blank')!;const work=await rp.attach(blank.targetId);
 await rp.cdp.send('Page.navigate',{url},work);
 await until(async()=>await rp.evaluate(work,'document.body.innerText.includes("large product launch")')||undefined,15000,'page');
 panel=await rp.attach(await rp.openSidePanel());
 await rp.evaluate(panel,`chrome.storage.local.set(${JSON.stringify({inproc_model_config:{provider:'custom',modelId:'fixture',baseUrl:model.baseUrl},'inproc_cred:custom':{type:'api_key',key:'local-fixture'}})}).then(()=>true)`);
 await until(async()=>await rp.evaluate(panel,`document.querySelector('#send-btn')?.disabled===false`)||undefined,60000,'ready');
 await rp.click(panel,'#input');await rp.typeText(panel,ASK);await rp.pressEnter(panel);
 const shown=await until(fixed,60000,'the one wrong citation now points at the right passage');
 evidence.shown=shown;evidence.mainRequests=answers;evidence.redone=redone;evidence.checks=checks;
 await rp.screenshot(panel,join(out,'patched.png'));
 assert.equal(redone,rejected,rejected?'a patch that fails the recheck falls back to writing the answer again':'the answer was not written again');
 if(!rejected)assert.equal(checks,2,'the patched answer was checked again before it replaced the first one');
 assert.equal(shown.diagrams,1,'one diagram, not a second copy');
 assert.ok(shown.cites.A?.startsWith('Founders recruit')&&shown.cites.B?.startsWith('Small weekly gains'),'the other citations stay as they were');
 await until(async()=>await rp.evaluate(panel,`document.querySelector('#send-btn')?.disabled===false&&!document.querySelector('#status-pill')?.classList.contains('running')`)||undefined,30000,'settled');
 await rp.evaluate(panel,'setTimeout(()=>location.reload(),0);true');
 await new Promise(r=>setTimeout(r,1500));
 evidence.reopened=await until(fixed,30000,'the fixed citation survives reopening the side panel');
 await rp.screenshot(panel,join(out,'reopened.png'));
}catch(e){error=e instanceof Error?e.stack??e.message:String(e);evidence.last=await rp.evaluate(panel,CITES).catch(()=>null);evidence.mainRequests=answers;evidence.redone=redone;if(panel)await rp.screenshot(panel,join(out,'failure.png')).catch(()=>{});}
finally{await writeFile(join(out,'result.json'),JSON.stringify({status:error?'fail':'pass',error,evidence,dependency:'real isolated extension, sidebar and page; local scripted model'},null,2));await rp.close();await rp.remove();await model.close();await new Promise<void>(r=>site.close(()=>r()));}
console.log(JSON.stringify({status:error?'fail':'pass',error:error.split('\n')[0],evidence,out}));if(error)process.exitCode=1;
