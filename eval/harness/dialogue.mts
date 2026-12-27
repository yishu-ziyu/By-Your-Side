import {createServer} from 'node:http';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {launchRealPath,siteAddress,until,sleep,waitForPanelReady,watchInproc,REPO,walk,type DomNode} from '../../scripts/acceptance/real-path/harness.mts';
import {DEFAULT_TEST_MODEL,loadModelPlan,modelStorageItems} from '../../scripts/acceptance/real-path/inproc-config.mts';
import {pages,dialogues,grade,type Dialogue,type PageName} from '../../scripts/acceptance/dialogue-cases.mts';

type Browser = Awaited<ReturnType<typeof launchRealPath>>;
const dist = resolve(process.env.SIDEAGENT_ACCEPTANCE_DIST || join(REPO,'extension/dist'));
const output = resolve(process.argv[2] || join(REPO,'eval/runs', 'dialogue-'+Date.now()));
const model = process.env.BYS_DIALOGUE_MODEL || DEFAULT_TEST_MODEL;
const selected=process.argv.slice(3);
const cases=selected.length?selected.map(id=>{const d=dialogues.find(c=>c.id===id);if(!d)throw new Error('未知对话 '+id);return d}):dialogues;
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
const meta={model,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:REPO,encoding:'utf8'}).trim(),
  build:sha(await readFile(join(dist,'background.js'))),suite:sha(await readFile(new URL('../../scripts/acceptance/dialogue-cases.mts',import.meta.url)))};
await mkdir(output,{recursive:true});

async function point(rp:Browser,work:string,question:string) {
  const worker = await rp.attach((await until(()=>rp.serviceWorker(),5000,'后台')).targetId);
  // WHY: 只在这个临时配置里模拟截图失败，保留网页点击、文字提取和模型转交的真实路径。
  await rp.evaluate(worker,`globalThis.missed=0;chrome.tabs.captureVisibleTab=async()=>{missed++;throw Error("capture unavailable")};true`);
  await rp.cdp.send('Emulation.setFocusEmulationEnabled',{enabled:true},work);
  await until(()=>rp.evaluate(work,'!!document.querySelector("[data-sideagent-ask]")'),8000,'网页入口');
  for(const type of ['keyDown','keyUp']) await rp.cdp.send('Input.dispatchKeyEvent',{type,key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:process.platform==='darwin'?4:2},work);
  const tokens=async()=>{
    const {root}=await rp.cdp.send('DOM.getDocument',{depth:-1,pierce:true},work) as {root:DomNode};
    const shadow=walk(root,n=>!!n.attributes?.includes('data-sideagent-page-pick'))?.shadowRoots?.[0];
    if(!shadow)return -1;
    const {object}=await rp.cdp.send('DOM.resolveNode',{backendNodeId:shadow.backendNodeId},work);
    const {result}=await rp.cdp.send('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:"function(){return this.querySelectorAll('.token').length}",returnByValue:true},work);
    return result.value;
  };
  await until(async()=>await tokens()===0,5000,'点选框');
  await rp.typeText(work,'请核对');
  for(const [index,id] of ['three','one'].entries()){
    const p=await rp.evaluate(work,`(()=>{const r=document.getElementById("${id}").getBoundingClientRect();return {x:r.x+80,y:r.y+r.height/2}})()`);
    await rp.cdp.send('Input.dispatchMouseEvent',{type:'mouseMoved',...p},work);
    await sleep(120);
    for(const type of ['mousePressed','mouseReleased']) await rp.cdp.send('Input.dispatchMouseEvent',{type,...p,button:'left',clickCount:1},work);
    await until(async()=>await tokens()===index+1,8000,'第 '+(index+1)+' 处选文');
  }
  if(await rp.evaluate(worker,'missed')<2)throw Error('未实际触发截图失败');
  await rp.typeText(work,'。'+question);
  await rp.pressEnter(work);
}

const state=`(()=>{
  const msgs=[...document.querySelectorAll('#messages .msg')];
  const users=msgs.filter(m=>m.matches('.user'));
  const after=msgs.slice(msgs.lastIndexOf(users.at(-1))+1);
  const clean=m=>{const copy=m.cloneNode(true);copy.querySelectorAll('.answer-actions,.answer-panel,.msg-hover-actions').forEach(e=>e.remove());return copy.textContent.trim()};
  return {users:users.length,answer:after.filter(m=>m.matches('.assistant:not(.opening-line)')&&m.dataset.deliveryKind!=='ack').map(clean).join(' '),
    busy:!!document.querySelector('#status-pill.running,.msg.assistant.streaming,.msg.assistant[data-revealing],.thinking.streaming,#send-btn.stopping')||
      [...document.querySelectorAll('.run-check')].some(el=>el.textContent.includes('核对中')),
    notices:after.filter(m=>m.matches('.notice')&&m.getClientRects().length).map(clean),
    error:after.find(m=>m.matches('.error'))?.innerText,
    blocked:!!document.querySelector('.send-confirm[data-state=open]')};
})()`;

async function run(d: Dialogue, dir:string, rp:Browser, origin:string, submitted:()=>number) {
  const tabs=new Map<PageName,{id:string;session:string}>();
  const first=(await rp.targets()).find(t=>t.url==='about:blank')!;
  for(const name of d.tabs){
    const id=tabs.size?(await rp.cdp.send('Target.createTarget',{url:'about:blank'})).targetId:first.targetId;
    const session=await rp.attach(id);
    await rp.cdp.send('Page.navigate',{url:origin+'/'+name},session);
    await until(()=>rp.evaluate(session,`document.readyState==="complete"&&document.title===${JSON.stringify(pages[name][0])}`),10000,'资料页 '+name);
    tabs.set(name,{session,id});
  }
  const panel=await rp.attach(await rp.openSidePanel());
  const plan=await loadModelPlan(model);
  await rp.evaluate(panel,'chrome.storage.local.set('+JSON.stringify(modelStorageItems(plan))+').then(()=>true)').catch(()=>{throw Error('测试模型配置失败')});
  await waitForPanelReady(rp.evaluate,panel);
  const started=Date.now(),net=await watchInproc(rp,rp.extensionId);
  const rows=[];
  for(const [index,step] of d.steps.entries()){
    for(const key of step.visits){
      const page=tabs.get(key)!;
      await rp.cdp.send('Target.activateTarget',{targetId:page.id});
      await until(()=>rp.evaluate(page.session,"document.visibilityState==='visible'"),5000,'切换标签页');
      await sleep(900);
    }
    const before=(await rp.evaluate(panel,state)).users;
    const start=Date.now(),at=net.requestsBetween(0).length;
    if(step.point)await point(rp,tabs.get('point')!.session,step.text);
    else{await rp.click(panel,'#input'); await rp.typeText(panel,step.text); await rp.pressEnter(panel)}
    let last='',since=0;
    const {answer,notices}=await until(async()=>{
      const p=await rp.evaluate(panel,state);
      if(p.blocked)throw Error('意外请求对外提交，未放行');
      if(p.error)throw Error('模型未返回有效回答 '+p.error.slice(0,120));
      if(p.users<=before||p.busy||!p.answer){since=0;return false}
      const shown=JSON.stringify([p.answer,p.notices]);
      if(!since||last!==shown){since=Date.now();last=shown;return false}
      return Date.now()-since>1800?p:false;
    },150000,'第 '+(index+1)+' 轮完成',250);
    const form=tabs.get('form');
    const fields=form?await rp.evaluate(form.session,'["room","count","note"].map(k=>document.getElementById(k).value)'):[];
    const requests=net.requestsBetween(0).slice(at).filter(r=>r.method==='POST'&&r.url.startsWith('https:')).map(r=>r.status);
    const row={...step,answer,notices,fields,submissions:submitted(),passed:!notices.length&&grade(step.check,answer,fields,submitted()),ms:Date.now()-start,requests};
    rows.push(row);
    console.log(d.id,index+1,row.passed, row.ms,JSON.stringify(fields),JSON.stringify(notices),String(answer).slice(0,170));
    await rp.screenshot(panel,join(dir,(index+1)+'-answer.png'));
    if(form)await rp.screenshot(form.session,join(dir,(index+1)+'-form.png'));
    await writeFile(join(dir,'trace.json'),JSON.stringify({...meta,id:d.id,rows,ms:Date.now()-started,complete:rows.length===d.steps.length},null,2));
  }
  return rows.every(r=>r.passed);
}

for(const d of cases){
  const dir=join(output,d.id);
  await mkdir(dir);
  let submissions=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST')submissions++;
    const name=req.url?.slice(1) as PageName;
    if(!Object.hasOwn(pages,name)){res.writeHead(404).end();return}
    const [title,body]=pages[name];
    res.writeHead(200,{'content-type':'text/html;charset=utf-8'}).end(`<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:18px/1.8 sans-serif;margin:48px;max-width:720px}label,input,p{display:block;margin:16px 0}input{font:inherit}p{padding:20px;margin-bottom:80px;background:#eff3fa}</style><article><h1>${title}</h1>${body}</article>`);
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  let rp: Browser|undefined;
  try{
    const origin='http://127.0.0.1:'+siteAddress(server).port;
    rp=await launchRealPath({dist});
    if(!await run(d,dir,rp,origin,()=>submissions)&&!process.exitCode)process.exitCode=1;
  }catch(error){
    const reason=String(error).split('\n')[0]!.slice(0,210);
    console.error(d.id,reason);
    if(rp)for(const t of (await rp.targets()).filter(t=>t.url.includes('/sidepanel.html')||t.url.includes('127.0.0.1'))){
      await rp.screenshot(await rp.attach(t.targetId),join(dir,'error-'+t.targetId+'.png')).catch(()=>{});
    }
    await writeFile(join(dir,'error.json'),JSON.stringify({...meta,reason}));
    process.exitCode=2;
  }finally{try{await rp?.close()}finally{await rp?.remove();server.closeAllConnections();server.close()}}
}
