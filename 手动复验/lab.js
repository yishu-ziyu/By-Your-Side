const room=crypto.randomUUID(),el=id=>document.getElementById(id),frame=document.querySelector('iframe');
const guides={
split:'在侧栏输入两个要求，中间用一个中文分号隔开，例如“整理甲；整理乙”。发送后第二项会因队列满被拒。点下方“释放名额并完成第一项”，可选“重启后台”，再点侧栏输入框附近的“重试”。两项应各执行一次。',
queue:'模拟刚打开子会话，运行状态尚未到达侧栏。先发送第一个问题 B，看到排队后点“结束 A，暂缓交付”。再输入另一个问题 C，点“交回 A 的结果”，随后点“完成当前问题”。执行顺序应为 B、C。',
write:'发送一条新问题。第一次会在保存任务记录时模拟写入失败。点“重启后台”，检查存档保留前问，再点侧栏“重试”。新问题应实际启动一次。',
conflict:'发送一条新问题。第一次会人为放入一条同编号、不同内容的旧记录。重启后台后点侧栏“重试”。旧记录应保留，新问题应实际启动一次。',
steer:'旧任务正在运行。发送一句补充，例如“改到明天”。第一次会被拒绝。点“结束旧任务，开始新任务”，再点侧栏“重试”。应提示原任务已变化，新任务收到的补充应为零。'
};
let tail=Promise.resolve();
function run(kind,q){
 tail=tail.then(async()=>{
  el('err').textContent='';
  const mode=el('mode').value;
  const res=await fetch('/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,mode,room,q})});
  if(!res.ok)throw Error(await res.text());
  const data=await res.json();window.current=data;
  if(kind==='init'||kind==='reopen'){
   await new Promise(r=>{frame.onload=r;frame.src='/sidepanel.html?seed='+crypto.randomUUID()});
   const send=frame.contentWindow.receive;
   send({kind:'conversations',conversations:[data.conv],selectedConversationId:data.id,listKnown:true,resumeReading:true});
   send({kind:'conn',state:'connected',conversationId:data.id});
   send({kind:'history',conversationId:data.id,replay:true,entries:data.history});
   send({kind:'synced',conversationId:data.id});
   if(mode==='steer'&&kind==='init'){
    send({kind:'server',conversationId:data.id,msg:{type:'status',state:'running',conversationId:data.id}});
    send({kind:'server',conversationId:data.id,msg:{type:'agent_event',conversationId:data.id,event:{kind:'agent_start'}}});
   }
  }else for(const p of data.packets)frame.contentWindow.receive(p);
  el('guide').textContent=guides[mode];el('actions').replaceChildren();
  const btn=(name,k)=>{let b=document.createElement('button');b.textContent=name;b.id=k;b.onclick=()=>{b.disabled=true;run(k)};el('actions').append(b)};
  if(mode==='split'&&!data.release&&data.requests.length)btn('释放名额并完成第一项','free');
  if(mode==='queue'){
    if(data.held)btn('交回 A 的结果','advance');
    else if(data.running&&data.requests.length) data.totals.length?btn('完成当前问题','advance'):btn('结束 A，暂缓交付','hold');
  }
  if(mode==='steer'&&!data.release&&data.requests.length)btn('结束旧任务，开始新任务','change');
  if(['split','write','conflict'].includes(mode)&&data.requests.length)btn('重启后台','restart');
  if(data.requests.length&&!data.held&&data.events.some(e=>e.type==='开始执行'||e.retry))btn('重开侧栏看历史','reopen');
  const counts=new Map();for(const t of data.totals)counts.set(t,1+(counts.get(t)||0));
  el('counts').textContent=[...counts].map(([t,n])=>t+'　启动 '+n+' 次').join('\n')||'本组尚无新增启动';
  el('status').textContent='等待 '+data.queue+' 条　·　成功补充 '+data.steered.length+' 条'+(data.held?'　·　正在等待交付':'');
  el('log').replaceChildren();
  for(const e of data.events){const li=document.createElement('li');li.textContent=e.type+'　'+(e.text||'')+(e.message?'　'+e.message:'');el('log').append(li)}
  if(!data.events.length)el('log').textContent='请在侧栏里输入测试问题。';
  for(const [id,v] of [['raw',data.events],['archive',[...data.snapshots].reverse()],['history',data.history]])el(id).textContent=JSON.stringify(v,null,2);
  document.body.dataset.step=kind;document.body.dataset.mode=mode;document.body.dataset.n=data.requests.length;
 }).catch(e=>{el('err').textContent=e.message;console.error(e)})
}
window.sendInput=q=>run('send',q);
el('mode').onchange=el('reset').onclick=()=>run('init');
run('init');
