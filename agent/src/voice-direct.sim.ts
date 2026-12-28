import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LiveSpeech} from './gpt-live-session.js';
import {parseDirectPlan,runDirect} from './voice-direct.js';

const plan=(direct:Record<string,unknown>,action='start')=>JSON.stringify({steps:[{action,target:null}],direct});

test('一次导航只从原话中的站名或明确主页建立，模型不能换成另一个网址',()=>{
  assert.deepEqual(parseDirectPlan(plan({open:'GitHub'}),'打开 GitHub').direct,{open:'https://github.com/'});
  for(const open of ['https://example.org/','https://github.com/settings','javascript:void(0)','https://x:y@example.org/']){
    assert.equal(parseDirectPlan(plan({open}),'打开 GitHub').direct,undefined);
  }
  assert.equal(parseDirectPlan(plan({open:'GitHub'},'chat'),'介绍 GitHub').direct,undefined);
  assert.equal(parseDirectPlan(plan({row:2,column:3,force:true}),'点第二行第三个视频').direct,undefined);
  assert.equal(parseDirectPlan(plan({row:-1,column:1}),'点第一行第一个').direct,undefined);
});

test('委派先到要等同一轮原话；新发言与挂断使未执行的请求失效',async()=>{
  const live=new LiveSpeech();live.begin('a');const p=live.confirmed('a');live.begin('b');live.finish('a');
  assert.equal(await p,undefined);assert.equal(await live.confirmed('a'),undefined);
  live.finish('b');const b=await live.confirmed('b');assert.ok(b && !b.aborted);
  live.begin('c');assert.equal(b.aborted,true);const c=live.confirmed('c');live.finish('c');const final=await c;assert.ok(final && !final.aborted);
  live.close();assert.ok(final.aborted);
});

test('页面观察过程中改口，过时结果返回也不能点',async()=>{
  const controller=new AbortController();let calls=0;
  const r=await runDirect({row:3,column:2},{inputId:'q',tabId:1,text:'第三行第二个',signal:controller.signal,current:()=>true,
    active:async()=>({id:1,windowId:1,active:true,working:true,title:'Grid',url:'https://example.org/'}),
    observe:async()=>{controller.abort();return undefined;},run:async()=>{calls++},
  });assert.equal(controller.signal.aborted,true);assert.equal(calls,0);assert.equal(r.kind,'silent');
});

test('执行结果未知时不再走第二次派发，不把接到指令当作已打开',async()=>{
  let calls=0;
  const result=await runDirect({open:'https://example.org/'},{inputId:'q',text:'打开 https://example.org/',signal:new AbortController().signal,current:()=>true,
    active:async()=>null,observe:async()=>undefined,run:async()=>{calls++;throw new Error('unknown');},
  });assert.equal(calls,1);assert.equal(result.kind,'clarify');
});

import {GptLiveSession} from './gpt-live-session.js';
import {VoiceIntentError} from './voice-errors.js';
import type {VoiceEvent} from '../../shared/voice.js';

test('改口中止旧规划不播服务故障，第二句仍正常回复',async t=>{
  const events:VoiceEvent[]=[];
  const session=new GptLiveSession({getSnapshot:()=>null,emit:e=>events.push(e),
    route:async(text,current,ctx)=>{
      if(text==='改点第三个')return {kind:'action',ok:true,message:'已打开第三个'};
      assert.equal(text,'点第二个');
      assert.equal(current(),true);
      return new Promise((_,reject)=>ctx.directSignal!.addEventListener('abort',()=>reject(new VoiceIntentError('classifier_failed')),{once:true}));
    }});
  t.after(()=>session.close(false));
  async function talk(id:string,text:string){
    session.command({kind:'gpt_live_user_start',turnId:id});
    session.command({kind:'gpt_live_transcript',turnId:id,role:'user',text});
    session.command({kind:'delegation',delegationId:`task-${id}`,userTurnId:id,text:'委派概述'});
    const last=events.at(-1);if(last?.kind!=='input_turn')throw Error('没有请求当前页面');
    session.command({kind:'commit',turn:last.turn,input:{}});
    await new Promise(resolve=>setTimeout(resolve,35));
  }
  await talk('one','点第二个');await talk('two','改点第三个');
  assert.deepEqual(events.flatMap(e=>e.kind==='delegation_context'&&e.channel==='speakable'?[e.text]:[]),['已打开第三个']);
});

test("转写晚于委派两秒仍使用同轮原话", async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const speech=new LiveSpeech();
  speech.begin("turn");
  const signal=speech.confirmed("turn");
  t.mock.timers.tick(2000);
  speech.finish("turn");
  assert.equal((await signal)?.aborted,false);
  speech.close();
});

test("只认可本次点击真正新开的前台标签",async()=>{
  for(const id of [2,3]) {
    let clicked=false;
    const url="https://example.org/",next=url+"next";
    const result=await runDirect({row:1,column:1},{
      inputId:"q",tabId:1,text:"打开第一个链接",signal:new AbortController().signal,current:()=>true,
      active:async()=>({id:clicked?id:1,windowId:1,active:true,working:true,title:"links",url:clicked?next:url}),
      observe:async()=>({id:"a",tabId:1,url,voiceGrid:{row:1,column:1,target:"@1"},controls:[{ref:"@1",role:"link",url:next}]}) as never,
      run:async()=>{clicked=true;return {ok:true,openedTabId:2};},
    });
    assert.equal(result.kind,id===2?"action":"clarify");
  }
});

test("没有话轮号时，委派仍使用合法的任务请求编号",async t=>{
  let requestId:string|undefined;
  const session=new GptLiveSession({getSnapshot:()=>null,
    emit:e=>{if(e.kind==="input_turn")session.command({kind:"commit",turn:e.turn,input:{}});},
    route:async(_text,_current,ctx)=>{requestId=ctx.requestId;return {kind:"silent"};},
  });
  t.after(()=>session.close(false));
  session.command({kind:"delegation",delegationId:"d-1",text:"做报告"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(requestId??"",/^[\w-]{1,128}$/);
});

test("任务中止后不能让收到确认遮住房间里的最终状态", t=>{
  const session=new GptLiveSession({getSnapshot:()=>null,emit:()=>{}});
  t.after(()=>session.close(false));
  let settled=false;
  Object.assign(session,{settle:()=>{settled=true;return undefined;}});
  session.notify({runId:"run",state:"cancelled",conversationContext:{latestDelivery:{id:"ack",kind:"ack",runId:"run"}}} as never);
  assert.equal(settled,true);
});

test("一轮语音安排两个任务，分别跟踪已启动和排队中的结果",async t=>{
  const events:VoiceEvent[]=[];
  const session=new GptLiveSession({getSnapshot:()=>null,
    emit:e=>{events.push(e);if(e.kind==="input_turn")session.command({kind:"commit",turn:e.turn,input:{}});},
    route:async()=>({kind:"action",ok:true,status:"queued",message:"已接收",receipts:[
      {conversationId:"a",requestId:"a1",runId:"run-a",status:"accepted",action:"start"},
      {conversationId:"b",requestId:"b1",runId:null,status:"queued",action:"start"},
    ]} as never),
  });
  t.after(()=>session.close(false));
  session.command({kind:"delegation",delegationId:"d1",text:"查日程和邮件"});
  await new Promise(done=>setImmediate(done));
  assert.ok(session.bindQueued("b","run-b"));
  for(const runId of ["run-b","run-a"]) {
    assert.ok(session.completeDelivery({id:"d-"+runId,runId,kind:"finding",text:"已完成 "+runId} as never));
  }
  assert.equal(events.filter(e=>(e.kind==="delegation_context"||e.kind==="live_context")&&e.channel==="speakable").length,2);
});

test("第一段只让等待，完整转写再到时可以路由，重复转写不再执行",async t=>{
  const sent:string[]=[];
  const session=new GptLiveSession({getSnapshot:()=>null,
    emit:e=>{if(e.kind==="input_turn")session.command({kind:"commit",turn:e.turn,input:{}});},
    route:async text=>{sent.push(text);return sent.length===1?{kind:"listening"}:{kind:"silent"};},
  });
  t.after(()=>session.close(false));
  session.command({kind:"gpt_live_user_start",turnId:"turn"});
  const say=(text:string)=>session.command({kind:"gpt_live_transcript",role:"user",turnId:"turn",text});
  say("帮我查");
  session.command({kind:"delegation",delegationId:"d1",userTurnId:"turn",text:"查"});
  await new Promise(done=>setImmediate(done));
  say("帮我查日程");
  session.command({kind:"delegation",delegationId:"d2",userTurnId:"turn",text:"查日程"});
  await new Promise(done=>setImmediate(done));
  say("帮我查日程");
  session.command({kind:"delegation",delegationId:"d3",userTurnId:"turn",text:"查日程"});
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(sent,["帮我查","帮我查日程"]);
});
