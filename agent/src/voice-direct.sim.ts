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
    route:async(text,_,current,ctx)=>{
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
