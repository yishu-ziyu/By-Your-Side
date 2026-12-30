const room=crypto.randomUUID(),el=id=>document.getElementById(id),frame=document.querySelector('iframe');
const guides={
recover:'第一问 A 正在处理。在左侧依次发送“介绍白桦”和“介绍松树”，点下方“重启后台”。核对两条还在，点左侧“继续原任务”，再点“完成当前问题”。两条应按顺序各启动一次。',
drop:'依次发送“乙”和“丙”，点“重启后台”。在左侧乙的提示下点“取消追问”，再重启。点“继续并完成 A”，只有丙会启动。',
savefail:'输入“介绍白桦”。第一次保存失败，已保存数量应为 0。点左侧“重试”，再点“重启后台”和“继续并完成 A”，应仅启动一次。',
uncertain:'发送“核对清单”，点“完成当前问题”。追问已启动，此时模拟确认写入失败。点“重启后台”，核对提示保留不确定状态，累计只启动一次。',
alias:'输入“整理公告”，首次保存失败后点左侧“重试”。回答完成后点“重启后台”，再点“重投最初的消息”。另有任务正在运行，原问题仍应只启动一次。',
long:'输入“整理公告”并发送。点“追加 12000 字、完成并重启”，再点“重投原请求”。可反复重投，整理公告的累计启动次数应始终为 1。正常已完成任务没有重试按钮，这里单独模拟原请求再次到达。',
flush:'输入“整理报告”并发送。第一次模拟异步写入失败，启动和存档都应为 0。点“重启后台”，再点左侧输入框附近的“重试”。应有 1 条已存待办，且只启动一次。',
mixed:'输入“整理甲；改乙”并发送。第一项启动，第二项第一次被拒。点左侧“重试”，查看第一项仍只启动一次，主任务收到一次“改乙”。',
double:'输入“加上标题；补充日期”并发送。第一条已交给主任务，第二条未送达。点左侧“重试”，核对两项补充各送达一次。',
child:'输入“改到明天”并发送。点“结束旧子任务并启动新子任务”，再点左侧“重试”。主会话没有换轮次，但旧子任务已结束，任何任务都不应收到这条旧补充。',
split:'在侧栏输入两个要求，中间用一个中文分号隔开，例如“整理甲；整理乙”。发送后第二项会因队列满被拒。点下方“查询进度并释放名额”，可选“重启后台”，再点侧栏输入框附近的“重试”。两项应各执行一次。',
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
   if(['recover','drop','savefail','uncertain','steer','child','mixed','double','flush','split'].includes(mode)&&kind==='init'){
    send({kind:'server',conversationId:data.id,msg:{type:'status',state:'running',conversationId:data.id}});
    send({kind:'server',conversationId:data.id,msg:{type:'agent_event',conversationId:data.id,event:{kind:'agent_start'}}});
   }
  }else for(const p of data.packets)frame.contentWindow.receive(p);
  el('guide').textContent=guides[mode];el('actions').replaceChildren();
  const btn=(name,k)=>{let b=document.createElement('button');b.textContent=name;b.id=k;b.onclick=()=>{b.disabled=true;run(k)};el('actions').append(b)};
  if(['recover','drop','savefail','uncertain'].includes(mode)&&data.requests.length){
    btn('重启后台','restart');
    if((data.running||(data.reboots&&data.pending.length))&&!data.pending.some(r=>['starting','unknown'].includes(r.phase)))btn(!data.running?'继续并完成 A':'完成当前问题','finishNext');
  }
  if(mode==='alias'&&data.totals.length) data.reboots?btn('重投最初的消息','resend'):btn('重启后台','restart');
  el('pending').textContent=['recover','drop','savefail','uncertain'].includes(mode)?'追问存档 '+data.pending.length+' 条'+(data.pending.length?' · '+data.pending.map(r=>r.text+'（'+({starting:'结果待核对',waiting:'等待',unknown:'结果待核对',retryable:'未启动'})[r.phase]+'）').join(' → '):''):'';
  if(mode==='long'&&data.requests.length) data.completedLong?btn('重投原请求','redeliver'):btn('追加 12000 字、完成并重启','long');
  if(mode==='child'&&!data.release&&data.requests.length)btn('结束旧子任务并启动新子任务','change');
  if(mode==='split'&&!data.release&&data.requests.length)btn('查询进度并释放名额','free');
  if(mode==='queue'){
    if(data.held)btn('交回 A 的结果','advance');
    else if(data.running&&data.requests.length) data.totals.length?btn('完成当前问题','advance'):btn('结束 A，暂缓交付','hold');
  }
  if(mode==='steer'&&!data.release&&data.requests.length)btn('结束旧任务，开始新任务','change');
  if(['split','write','conflict','flush'].includes(mode)&&data.requests.length)btn('重启后台','restart');
  if(data.requests.length&&!data.held&&data.events.some(e=>e.type==='开始执行'||e.retry))btn('重开侧栏看历史','reopen');
  const counts=new Map();for(const t of data.totals)counts.set(t,1+(counts.get(t)||0));
  el('counts').textContent=[...counts].map(([t,n])=>t+'　启动 '+n+' 次').join('\n')||'本组尚无新增启动';
  el('status').textContent=(mode==='flush'?'已保存的对应待办 '+data.stored+' 条':mode==='long'?(data.completedLong?'已完成并重启':'等待追加长补充'):'等待 '+data.queue+' 条　·　成功补充 '+data.delivered.length+' 条')+(data.held?'　·　正在等待交付':'');
  el('sent').textContent=data.delivered.map(r=>r.target+' 收到「'+r.text+'」').join('\n');
  el('log').replaceChildren();
  for(const e of data.events){const li=document.createElement('li');li.textContent=e.type+'　'+(e.text||'')+(e.message?'　'+e.message:'');el('log').append(li)}
  if(!data.events.length)el('log').textContent='请在侧栏里输入测试问题。';
  for(const [id,v] of [['raw',data.events],['archive',[...data.snapshots].reverse()],['history',data.history]])el(id).textContent=JSON.stringify(v,null,2);
  document.body.dataset.step=kind;document.body.dataset.mode=mode;document.body.dataset.n=data.requests.length;
 }).catch(e=>{el('err').textContent=e.message;console.error(e)})
}
window.sendInput=q=>run('send',q);
window.followControl=q=>run('followControl',q);
el('mode').onchange=el('reset').onclick=()=>run('init');
run('init');
