import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {VoiceClient} from './voice-client.js';

function call(t: TestContext) {
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'],now:1_000_000});
  const played:string[]=[], marks:Array<{point:string;ref?:string}>=[], sent:Array<{type:string}>=[];
  const transcripts:string[]=[];
  const client=new VoiceClient(m=>{
    if (m.command.kind === "gpt_live_transcript") transcripts.push(m.command.text);
    if(m.command.kind==='playback_done')played.push(m.command.responseId);
    if(m.command.kind==='timing')marks.push({point:m.command.point,ref:m.command.ref});
    return true;
  },()=>{},()=>{});
  let volume=0;
  const node={disconnect(){}};
  const speaker={...node,getFloatTimeDomainData:(out:Float32Array)=>out.fill(volume)};
  const mic={...node,getFloatTimeDomainData:(out:Float32Array)=>out.fill(0)};
  const live={gain:{...node,gain:{value:1}},mic,remoteMeter:speaker,remoteTrack:null,sink:{},sources:[],bargeTimer:null,unvoicedTimer:null,
    dc:{readyState:'open',send:(raw:string)=>sent.push(JSON.parse(raw))},pc:{close(){},getStats:async()=>[]},
    turns:new Map(),speakables:new Map(),delegated:new Set(),unvoiced:new Map(),resultsAwaitingAudio:[],assistantTurn:null,muted:null,
    lastUserTurn:null,audibleAt:0,sessionSent:0,sessionAcked:0,assistantAt:0,assistantDoneAt:0,userAt:0};
  Object.assign(client,{live,id:'test',conversationId:'c',connectionPhase:'ready'});
  t.after(()=>client.stop());
  const event=(e:object)=>(client as any).onLiveEvent(live,e);
  const receive=(e:object)=>client.receive({type:'voice',voiceId:'test',conversationId:'c',event:e} as Parameters<VoiceClient['receive']>[0]);
  const refs=(point:string)=>marks.filter(m=>m.point===point).map(m=>m.ref);

  return {
    client,played,refs,sent,event,receive,transcripts,
    wait(ms:number){for(let passed=0;passed<ms;passed+=50)t.mock.timers.tick(50);},
    result(id:string){receive({kind:'delegation_context',delegationId:id,channel:'speakable',text:'查到了'});event({type:'delegation.context.appended',delegation_item_id:id});},
    progress(){receive({kind:'live_context',channel:'speakable',text:'还在做，稍等。'});event({type:'session.context.appended'});},
    acked(){event({type:'session.context.appended'});},
    begin(id:string,role:'user'|'assistant'){event({type:'turn.created',turn:{id,role}});},
    end(id:string,role:'user'|'assistant'){event({type:'turn.done',turn:{id,role,transcript:'一句话'}});},
    sound(){volume=.1;(client as any).watchLiveBargeIn(live);volume=0;},
  };
}

function abandon(c:ReturnType<typeof call>) {
  c.wait(3000);
  assert.equal(c.refs('result_resent').length,1);
  c.acked();
  c.wait(3000);
  assert.equal(c.refs('result_unvoiced').length,1);
}

function nextExchange(c:ReturnType<typeof call>,sound:boolean) {
  c.begin('u2','user');c.wait(500);c.end('u2','user');
  c.wait(500);c.begin('a2','assistant');
  if(sound)c.sound();
  c.wait(500);c.end('a2','assistant');
}

test('已放弃的旧结果，不会因下一次无关回答而算作已播放',t=>{
  const c=call(t);c.result('old');abandon(c);nextExchange(c,false);
  assert.deepEqual(c.played,[]);
});

test('已放弃的旧结果，不会认领下一次无关回答的声音',t=>{
  const c=call(t);c.result('old');abandon(c);nextExchange(c,true);
  assert.equal(c.refs('remote_audio').length,1);
  assert.deepEqual(c.refs('result_audio'),[]);
});

test('已放弃的旧进度，不会认领下一次无关回答的声音',t=>{
  const c=call(t);c.progress();abandon(c);nextExchange(c,true);
  assert.equal(c.refs('remote_audio').length,1);
  assert.deepEqual(c.refs('result_audio'),[]);
});

test('放弃旧结果之后送来的新结果，只确认新结果',t=>{
  const c=call(t);c.result('old');abandon(c);c.result('new');
  c.begin('a2','assistant');c.sound();c.end('a2','assistant');
  assert.deepEqual(c.played,['new']);
  assert.deepEqual(c.refs('result_audio'),['new']);
});

test('放弃一条进度，不会抹掉另一条仍在等声音的进度',t=>{
  const c=call(t);c.progress();c.sound();
  c.wait(3000);c.acked();c.wait(2000);c.progress();c.wait(1000);
  assert.equal(c.refs('result_unvoiced').length,1);
  c.begin('a2','assistant');c.sound();
  assert.deepEqual(c.refs('result_audio'),['live-context','live-context']);
});

test('首次送达和重发后开口，都照常确认播放与出声',t=>{
  const c=call(t);c.result('first');c.wait(300);
  c.begin('a1','assistant');c.sound();c.end('a1','assistant');
  c.wait(3000);c.result('second');c.wait(3000);c.acked();
  assert.equal(c.refs('result_resent').length,1);
  c.wait(300);c.begin('a2','assistant');c.sound();c.end('a2','assistant');c.wait(6000);
  assert.deepEqual(c.played,['first','second']);
  assert.deepEqual(c.refs('result_audio'),['first','second']);
  assert.deepEqual(c.refs('result_unvoiced'),[]);
});

test('播报中停声，不算播放完成',t=>{
  const c=call(t);c.result('stopped');
  c.begin('a1','assistant');c.sound();c.client.stopSpeaking();c.end('a1','assistant');
  assert.deepEqual(c.played,[]);
  assert.deepEqual(c.refs('result_audio'),['stopped']);
});

test('用户先开口，未开始的旧播报不归到新一轮，即便两次事件在同一毫秒',t=>{
  const c=call(t);c.result('old');c.progress();nextExchange(c,true);
  assert.deepEqual(c.played,[]);
  assert.deepEqual(c.refs('result_audio'),[]);
  assert.equal(c.refs('remote_audio').length,1);
});

test('插话后才送来的新结果仍可正常确认',t=>{
  const c=call(t);c.result('old');c.wait(3000);c.acked();
  c.begin('u2','user');c.wait(500);c.end('u2','user');c.result('new');
  c.begin('a2','assistant');c.sound();c.end('a2','assistant');
  assert.deepEqual(c.played,['new']);assert.deepEqual(c.refs('result_audio'),['new']);
});

test("同一委派的开工确认不能触发结果重发", t => {
  const c = call(t);
  c.receive({kind:"delegation_context", delegationId:"job", channel:"commentary", text:"开始查找"});
  c.result("job");
  c.wait(3000);
  assert.deepEqual(c.refs("result_resent"), []);
  c.event({type:"delegation.context.appended", delegation_item_id:"job"});
  c.wait(3000);
  assert.deepEqual(c.refs("result_resent"), ["job"]);
});

test('空白或缺失的语音转写也会结束这一轮等待', t => {
  const c = call(t);
  c.begin("one","user");
  c.event({type:"turn.done",turn:{id:"one",role:"user",transcript:"   "}});
  c.begin("two","user");
  c.event({type:"turn.done",turn:{id:"two",role:"user"}});
  assert.deepEqual(c.transcripts, ["",""]);
});
