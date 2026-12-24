import {test} from 'node:test';
import assert from 'node:assert/strict';
import {VoiceClient} from './voice-client.js';

function probe() {
  const states:string[]=[], marks:string[]=[];
  const client = new VoiceClient(m=>{if(m.command.kind==='timing')marks.push(m.command.point);return true;},(state,detail)=>states.push(detail??state),()=>{});
  const node={disconnect(){}}; const live={ gain:node,mic:node,remoteMeter:node,dc:{readyState:'open'}, turns:new Map(), resultsAwaitingAudio:[], speakables:new Map(), unvoiced:new Map(), sources:[], sink:{}, pc:{close(){}}, assistantTurn:null, audibleAt:0, userAt:0,assistantAt:0 };
  Object.assign(client,{live,id:'test',conversationId:'c',connectionPhase:'connecting'});
  client.receive({type:'voice',voiceId:'test',conversationId:'c',event:{kind:'state',state:'ready',detail:'已连接，可以说了',inputMode:'server_vad'}});
  return {client,states,marks};
}

test('GPT-Live 不把通道就绪当作已经收到麦克风声音',()=>{
  const {client,states,marks}=probe();
  try { assert.notEqual(states.at(-1),'已连接，可以说了');assert.ok(marks.includes('live_open')); } finally {client.stop()}
});

test('GPT-Live 收到无流标记的音轨时仍接入播放器', async t=>{
  let pc:any,received:unknown;
  const track={kind:'audio'};
  class Stream { constructor(public tracks:unknown[]){} getAudioTracks(){return this.tracks} }
  class Peer {constructor(){pc=this} createDataChannel(){return {}} addTrack(){} createOffer(){return new Promise(()=>{})} close(){} }
  const node={connect(){},disconnect(){}};
  const ctx={createGain:()=>node,createAnalyser:()=>node,createMediaStreamSource(s:unknown){received=s;return node}};
  for(const [key,value] of Object.entries({RTCPeerConnection:Peer,MediaStream:Stream,Audio:class {play(){return Promise.resolve()}}})){
    const prev=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,key,prev);else Reflect.deleteProperty(globalThis,key)});
  }
  const client=new VoiceClient(()=>true,()=>{},()=>{});
  Object.assign(client,{context:ctx,stream:{getTracks:()=>[]},voiceModel:'gpt-live-1-codex',id:'test'});
  try {
    void (client as any).connectLive('test',{});
    pc.ontrack({track,streams:[]});
    assert.deepEqual(received,new Stream([track]));
  } finally {Object.assign(client,{context:null});client.stop()}
});

import {LiveFirstResponse} from './live-first-response.js';

function meter(){
  const states:string[]=[], marks:string[]=[];
  const first=new LiveFirstResponse(0,point=>marks.push(point),text=>states.push(text));
  const observe=async (time:number,volume:number,packets:number,reply=false)=>{
    const peer={getStats:async()=>[{type:'outbound-rtp',kind:'audio',packetsSent:packets}]};
    first.observe(time,volume,reply,peer);
    await Promise.resolve();await Promise.resolve();
  };
  return {states,marks,observe};
}

test('静音包不能证明收到了人声；开口后能区分没有上传、没有回应、迟到的回复',async()=>{
  for(const sent of [true,false]){
    const {marks,states,observe}=meter();
    await observe(0,0,0);await observe(6100,0,40);
    assert.deepEqual(marks,['live_open','live_no_signal']);
    for(let i=0;i<12;i++)await observe(6200+20*i,.02,40);
    await observe(7300,0,sent?60:40);await observe(16000,0,sent?60:40);
    assert.equal(marks.includes('live_uplink'),sent); assert.equal(marks.at(-1),'live_unanswered');
    assert.match(states.at(-1)!,sent?/尚未收到回复/:/未确认发出/);
    await observe(17500,0,61,true);assert.equal(marks.at(-1),'live_response');
  }
});

test('正常收到回应，不再弹首轮提示',async()=>{
  const {marks,observe}=meter();await observe(0,0,0);await observe(400,.1,4,true);await observe(20000,0,60);
  assert.deepEqual(marks,['live_open','live_response']);
});
