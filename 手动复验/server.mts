import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {resolve,extname} from "node:path";
import {createHash, randomUUID} from "node:crypto";
import {conversationWorld,settle} from "../scripts/acceptance/fixtures/conversation-world.ts";
import {parseTaskRouting,taskInputClauses} from "../agent/src/task-routing.ts";
import {PanelHistory} from "../extension/src/background/panel-history.ts";
const dir=import.meta.dirname, dist=resolve(dir,'../extension/dist');
const digest=(x:string)=>createHash('sha256').update(x).digest('hex').slice(0,32);
const base="default";
function trial(mode:string){
 let w:any, id=base, held=false, unblock=()=>{}, gate:Promise<void>, cursor=0, failed=false, release=false;
 const inFlight: Promise<unknown>[]=[];
 let history=new PanelHistory(), events:any[]=[], requests:any[]=[], entries:any[]=[], snapshots:any[]=[], totals:string[]=[];
 const emit=(type:string,data:any)=>events.push({type,...data});
 function fresh(saved?:any) {
   w=conversationWorld(saved,{
    route:(text,tasks)=>{
     let steps:any[]=[{action:'start',taskId:null}];
     if(mode==='queue'&&id!==base)steps=[{action:'chat',taskId:null}];
     if(mode==='split'&&taskInputClauses(text).length===2)steps=[0,1].map(n=>({action:'start',taskId:null,clauses:[n]}));
     if(mode==='steer'&&tasks.some(t=>t.state==='running'))steps=[{action:'steer',taskId:tasks.find(t=>t.state==='running')!.id}];
     return parseTaskRouting(JSON.stringify({steps}),tasks,text)
    },
    rejectSteer:()=>mode==='steer'&&!release,
    slowHandover:async()=>{if(held)await gate},
    writeRecords:raw=>{if(mode==='write'&&!failed&&requests.length&&raw.includes('task-'+digest('default:input-'+digest('default:'+requests[0].requestId)))){failed=true;throw new Error('模拟第二步写入失败')}},
    startTask:(cid,text)=>{totals.push(text);emit('开始执行',{text,conversationId:cid,runId:w.manager.getTaskProgress(cid)?.runId})}
   });cursor=0;
 }
 function collect(){
  const out:any[]=[];
  while(cursor<w.sent.length){
   const m=w.sent[cursor++];if(m.conversationId!==id&&m.conversation?.id!==id)continue;
   const r=m.event?.receipt;
   if(r?.text==='占用执行位')continue;
   if(r&&!r.requestId.startsWith('pad-'))emit('处理结果',{text:r.text,status:r.status,message:r.message,requestId:r.requestId,runId:r.runId,taskId:r.taskId});
   if(r?.requestId.startsWith('pad-'))continue;
   if(['status','agent_event','team_status'].includes(m.type))history.record({kind:'server',msg:m});
   out.push({kind:'server',msg:m,conversationId:id})
  }return out
 }
 function capture(label:string){
   const s=w.saved();snapshots.push({label,summary:w.manager.catalog(),records:JSON.parse(s.records??'{"tasks":[]}').tasks,snapshots:s.snapshots,jobs:s.jobs.filter((j:any)=>!j.request.requestId.startsWith('pad-'))});
 }
 function view(packets:any[]=[]){
  const c=w.manager.catalog().find((x:any)=>x.id===id);
  return {id,mode,conv:c,packets,history:history.since(),requests,events,snapshots,totals,steered:w.steered(id),active:w.manager.getTaskProgress(id)?.goal,activeRun:w.manager.getTaskProgress(id)?.runId,queue:w.manager.pendingTextFollowUps.size(id),running:w.sessions.get(id)?.streaming,held,release}
 }
 async function finishSplit(){
  for(let k=0;k<4;k++){
    await w.queue.pump();await settle();
    const j=w.queue.list().find((j:any)=>j.state==='running'&&!j.request.requestId.startsWith('pad-'));
    if(!j)return;
    await w.finish(j.request.conversationId,'已完成 '+j.request.text)
  }
 }
 async function act(kind:string,q?:any){
  if(kind==='init'){
   fresh();await w.manager.ensureDefault();
   if(mode==='split'||mode==='queue'){
    const sub=await w.queued(mode==='split'?'占用执行位':'正在处理的 A');
    if(mode==='queue')id=sub;
    else for(let i=0;i<7;i++)w.queue.add({requestId:'pad-'+i,conversationId:'slot-'+i,originConversationId:base,action:'start',source:'text',expectedRunId:null,text:'占位'},'占位')
   }else{
    await w.send(base,{text:mode==='steer'?'旧任务':'已完成的前问'});
    if(mode!=='steer')await w.finish(base,'前答')
   }
   await settle();cursor=w.sent.length;events=[];totals=[];
   capture('初始');return view()
  }
  if(kind==='inspect'||kind==='reopen')return view();
  const packets:any[]=[];
  if(kind==='send'){
    if(q.conversationId!==id||!['start','steer'].includes(q.action)||!q.text||q.attachments?.length)throw Error('本页仅验证当前会话的文字提问和重试');
    requests.push(q);emit('从侧栏发出',q);
    const entry=history.record({kind:'user',text:q.text,requestId:q.requestId},q.retry?.of);
    packets.push({kind:'history',conversationId:id,entries:[entry]});
    if(mode==='conflict'&&!failed){
     failed=true;await w.manager.taskRecords.put({id:'task-'+digest('default:input-'+digest('default:'+q.requestId)),originConversationId:base,executionConversationId:base,goal:'另一件已完成的事',runId:'prior-other-run',revision:3,controlVersion:2,state:'completed',updatedAt:Date.now()})
    }
    if(held){inFlight.push(w.send(id,q));await settle()}else await w.send(id,q);
    if(mode==='split'&&release)await finishSplit()
  }else if(kind==='free'&&mode==='split'&&!release){
   for(let i=0;i<7;i++)w.queue.cancel('slot-'+i);
   release=true;await finishSplit();
  }else if(kind==='hold'&&mode==='queue'&&!held){
   held=true;gate=new Promise<void>(r=>unblock=r);await w.finish(id,'A 的结果');
  }else if(kind==='advance'&&mode==='queue'){
   if(held){held=false;unblock();await Promise.all(inFlight.splice(0))}else if(w.sessions.get(id).streaming)await w.finish(id,'已完成 '+w.manager.getTaskProgress(id).goal)
  }else if(kind==='change'&&mode==='steer'&&!release){
   release=true;await w.finish(id,'旧任务结束');await w.send(id,{text:'另一件新任务',source:'voice'})
  }else if(kind==='restart'&&!held){
   capture('重启前');const saved=w.saved();w.manager.dispose();fresh(saved);await w.manager.ensureDefault();await settle();
   if(!w.sessions.has(id))await w.manager.handleMessage({type:'task_view_query',conversationId:id,requestId:randomUUID()});
   cursor=w.sent.length;
   packets.push({kind:'conversations',conversations:w.manager.catalog(),selectedConversationId:id,listKnown:true});
  }else throw Error('当前步骤不适用，请检查操作顺序');
  await settle();packets.push(...collect());capture(kind==='restart'?'恢复后':kind);
  return view(packets)
 }
 return {act,close:()=>{held=false;unblock();w?.manager.dispose()}}
}
const port=Number(process.env.LAB_PORT||41827),origin='http://127.0.0.1:'+port;
const rooms=new Map<string,ReturnType<typeof trial>>();
const server=createServer(async(req,res)=>{
 try{
 if(req.headers.host!=='127.0.0.1:'+port)throw Error('仅限本机');
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Security-Policy',"default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'self'");
 const path=new URL(req.url!,origin).pathname;
 if(req.method==='POST'&&path==='/action'&&req.headers.origin===origin){
   let body='';for await(const b of req){body+=b;if(body.length>48000)throw Error('内容过长')}
   const {kind,room,mode,q}=JSON.parse(body);
   if(kind==='init'){
     rooms.get(room)?.close();rooms.delete(room);
     if(rooms.size>=8){const oldest=rooms.keys().next().value!;rooms.get(oldest)?.close();rooms.delete(oldest)}
     rooms.set(room,trial(mode))
   }
   const env=rooms.get(room);if(!env)throw Error('请刷新页面');
   const data=await env.act(kind,q);res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(data))
 }
 if(req.method!=='GET')throw Error('只支持本地页面');
 const file=path==='/'?'index.html':path.slice(1);
 if(!/^(?:(?:fonts|orbs)\/)?[\w.-]+$/.test(file)||file.startsWith('.'))throw Error('文件不存在');
 const local=['index.html','shim.js','lab.js'].includes(file);
 let data=readFileSync(resolve(local?dir:dist,file));
 if(file==='sidepanel.html')data=Buffer.from(data.toString().replace('<head>','<head><script src="/shim.js"></script>'));
 res.setHeader('Content-Type',({'.mp4':'video/mp4','.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'} as any)[extname(file)]??'application/octet-stream');res.end(data)
 }catch(e){res.statusCode=400;res.end(String(e))}
});
server.listen(port,'127.0.0.1',()=>console.log('隔离复验页 '+origin));
