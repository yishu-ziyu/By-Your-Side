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
