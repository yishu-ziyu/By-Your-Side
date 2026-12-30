import { chromium } from "playwright";
import fs from 'node:fs';
import assert from 'node:assert/strict';
fs.mkdirSync('out/repair',{recursive:true});
const stage=process.argv[2]??'after', base='http://127.0.0.1:'+ (process.env.LAB_PORT||41879);
const b=await chromium.launch({executablePath:process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-mac-arm64/chrome-headless-shell',headless:true,args:['--disable-extensions','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
const page=await b.newPage({viewport:{width:1170,height:900},serviceWorkers:'block',reducedMotion:'reduce'});
page.setDefaultTimeout(8000);
page.on('response',r=>{if(r.status()>=400)console.log('HTTP',r.status(),r.url())});const errs=[];page.on('pageerror',e=>{errs.push(e.message);console.log('pageerror',e.stack?.slice(0,370))});
page.on('console',m=>{if(m.type()==='error')console.log('error',m.text().slice(0,150))});
await page.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
const panel=page.frameLocator('iframe'),input=panel.locator('#input'),retry=panel.locator('.mt-delivery button').filter({hasText:'重试'});
const read=()=>page.evaluate(()=>window.current);
const shot=async(label)=>{await page.waitForTimeout(240);await page.screenshot({path:'out/repair/'+stage+'-'+label+'.png'});fs.writeFileSync('out/repair/'+stage+'-'+label+'.json',JSON.stringify(await read(),null,2))};
async function step(k){
 const prev=await read();
 const n=(await read()).requests.length;
 await page.locator('#'+k).click();
 await page.waitForFunction(({k,n,s})=>document.body.dataset.step===k&&(k==='reopen'||window.current.snapshots.length>s)&&(!['redeliver','resend'].includes(k)||Number(document.body.dataset.n)>n),{k,n,s:prev.snapshots.length});
 await page.waitForTimeout(120)
}
async function send(text){
 const n=(await read()).requests.length;await input.fill(text);await input.press('Enter');await page.waitForFunction(n=>Number(document.body.dataset.n)>n,n);await page.waitForTimeout(120);
 const state=await read();console.log('issued',state.requests.at(-1).action,state.requests.at(-1).text,state.events.at(-1).message,'queued',state.queue);
}
async function again(){const n=(await read()).requests.length;await retry.click();await page.waitForFunction(n=>Number(document.body.dataset.n)>n,n);await page.waitForTimeout(140)}
try{
 await page.goto(base);
 for(const mode of (process.argv[3]||'recover,drop,savefail,uncertain,alias,long,flush,mixed,double,child,split,queue,write,conflict,steer').split(',')){
 await page.waitForFunction(()=>!!window.current);if((await read()).mode!==mode)await page.locator('#mode').selectOption(mode);
 await page.waitForFunction(m=>document.body.dataset.mode===m,mode);await input.waitFor({state:'visible'});await page.waitForTimeout(180);
 if(['recover','drop','savefail','uncertain'].includes(mode)){
  await send('介绍白桦');
  if(mode==='savefail'){assert.equal((await read()).pending.length,0);await again()}
  if(mode==='uncertain'){
    await step('finishNext');await step('restart');
    assert.equal((await read()).totals.length,1);
    assert.match(await panel.locator('body').innerText(),/尚未确认/);
  }else{
    if(mode!=='savefail')await send('介绍松树');
    const waiting=await read();
    assert.equal(waiting.queue,mode==='savefail'?1:2);
    await step('restart');await shot(mode+'-restored');
    assert.equal((await read()).queue,waiting.queue);
    if(mode==='drop'){
      await panel.locator('.follow-up').filter({hasText:'介绍白桦'}).locator('button').click();
      await page.waitForFunction(()=>window.current.queue===1);
      await step('restart');
      assert.deepEqual((await read()).pending.map(r=>r.text),['介绍松树']);
    }
    if(mode==='recover'){
      await panel.locator('#resume-entry-root .resume-action').click();
      await page.waitForFunction(()=>window.current.totals.length===1);
    }else await step('finishNext');
    if(mode==='recover')await step('finishNext');
    await step('finishNext');
    assert.equal((await read()).queue,0);
    assert.deepEqual((await read()).totals,mode==='recover'?['介绍白桦','介绍松树']:mode==='drop'?['介绍松树']:['介绍白桦']);
  }
 }else if(mode==='alias'){
   await send('整理公告');await again();await step('restart');await step('resend');await step('resend');
   assert.deepEqual((await read()).totals,['整理公告','并行对照任务']);
 }else if(mode==='long'){
  await send('整理公告');await step('long');assert.equal((await read()).running,false);await step('redeliver');await step('redeliver')
 }else if(mode==='flush'){
  await send('整理报告');assert.equal((await read()).stored,0);assert.equal((await read()).totals.length,0);
  await step('restart');await again()
 }else if(mode==='mixed'||mode==='double'){
  await send(mode==='mixed'?'整理甲；改乙':'加上标题；补充日期');await again()
 }else if(mode==='child'){
  await send('改到明天');await step('change');await again()
 }else if(mode==='split'){
  await send('整理甲；整理乙');if(process.env.LIVE){await again();assert.equal((await read()).totals.length,0)}
  await step('free');await shot(mode+'-first');if(!process.env.LIVE)await step('restart');await again()
 }else if(mode==='queue'){
  await send('先看第一份记录');await step('hold');await send('再看第二份记录');await step('advance');await shot('queue-order');if((await read()).running)await step('advance')
 }else if(mode==='steer'){
  await send('把时间改成明天');await step('change');await again()
 }else{
  await send('整理这份记录');await shot(mode+'-first');await step('restart');await again()
 }
 const s=await read();await shot(mode);console.log(mode,'runs',s.totals,'steered',s.steered,'last',s.events.at(-1)?.message,'display',await panel.locator('.mt-delivery').allTextContents());
 const bubbles=await panel.locator('.msg.user').allTextContents();
 await step('reopen');await shot(mode+'-history');const history=await panel.locator('.msg.user').allTextContents();console.log('bubbles',bubbles,history);
 if(stage==='after'){
 if(['recover','drop','savefail','uncertain','alias'].includes(mode)){
   assert.deepEqual(history,bubbles);assert.equal(history.length,['recover','drop'].includes(mode)?2:1);continue;
 }
 if(mode==='long'){assert.equal(s.requests.length,3);assert.deepEqual(s.totals,['整理公告']);assert(s.completedLong);assert.equal(s.events.at(-1).status,'accepted')}
 else if(mode==='flush'){assert.deepEqual(s.totals,['整理报告']);assert.equal(s.stored,1)}
 else if(mode==='mixed'){assert.deepEqual(s.totals,['整理甲；']);assert.deepEqual(s.delivered.map(r=>r.text),['改乙'])}
 else if(mode==='double'){assert.deepEqual(s.delivered.map(r=>r.text),['加上标题；','补充日期'])}
 else if(mode==='child'){assert.equal(s.delivered.length,0);assert.equal(s.events.at(-1).status,'rejected');assert.deepEqual(s.totals,['新子任务'])}
 else assert.deepEqual(s.totals,mode==='split'?['整理甲；','整理乙']:mode==='queue'?['先看第一份记录','再看第二份记录']:mode==='steer'?['另一件新任务']:['整理这份记录']);
 if(!['mixed','double'].includes(mode))assert.equal(s.steered.length,0);
 if(mode==='write'||mode==='conflict'){
 const snapshots=s.snapshots;const prior=snapshots[0].snapshots.default.runId;
 assert.equal(snapshots.find(x=>x.label==='重启前').snapshots.default.runId,prior);
 assert.equal(snapshots.find(x=>x.label==='恢复后').snapshots.default.runId,prior);
 if(mode==='conflict')assert(snapshots.at(-1).records.some(t=>t.runId==='prior-other-run'));
 }
 if(mode!=='steer')assert.doesNotMatch(await panel.locator('#messages').innerText(),/任务未能保存|待办已满/);
 assert.equal(s.queue,0);assert.deepEqual(history,bubbles);assert.equal(history.length,mode==="queue"?2:1);
 if(mode==='steer')assert.equal(s.events.at(-1).status,'rejected');
 }
 }
 assert.deepEqual(errs,[])
}catch(e){console.error(e);await shot('failure');console.log(await page.locator('#err').innerText(),(await page.frames()[1]?.locator('body').innerText())?.slice(-280));process.exitCode=1}finally{await b.close()}
