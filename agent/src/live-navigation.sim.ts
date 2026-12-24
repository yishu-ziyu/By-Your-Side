import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fromDelegation,immediateNavigation} from './live-navigation.js';
import {LiveSpeech} from './gpt-live-session.js';
const grid=JSON.stringify({browser_action:{row:3,column:2}});
const open=JSON.stringify({browser_action:{open:'YouTube'}});

test('语音给出的参数必须与整句一致，不能从否定、引语和复杂目标里截取命令',()=>{
  for (const text of ['别打开 YouTube','如果打开 YouTube 会怎样','读一下“打开YouTube”','打开 YouTube 并登录','打开 GitHub','YouTube','打开 YouTube.com.example.org']) assert.equal(fromDelegation(open,text),undefined,text);
  assert.deepEqual(fromDelegation(open,'打开 YouTube。'),{open:'https://www.youtube.com/'});
  assert.deepEqual(fromDelegation(grid,'点击第三行第二个视频'),{row:3,column:2});
  assert.deepEqual(fromDelegation(grid,'等一下，改成点击第三行第二个视频'),{row:3,column:2});
  for (const text of ['打开第三行第一个视频','点击第三行第二个按钮','别点第三行第二个','打开第三行第二个再付款','发送第三行第二个视频','打开第三行第二个视频？']) assert.equal(fromDelegation(grid,text),undefined,text);
});

test('伪造字段、强制点击、其他来源网址及不完整类型都不进入直达',()=>{
  for(const value of [{row:3,column:2,force:true},{row:3,column:'2'},{row:3,column:2,target:'@10'},{url:'https://example.org/'},null,[]]) assert.equal(fromDelegation(JSON.stringify({browser_action:value}),'点击第三行第二个视频'),undefined);
  assert.equal(fromDelegation('打开 YouTube','打开 YouTube'),undefined);
  for(const label of ['javascript:alert(1)','https://a.example/checkout','https://user@a.example/','https://a.example/?q=1']) assert.equal(fromDelegation(JSON.stringify({browser_action:{open:label}}),'打开 '+label),undefined);
});

test('改口、已有任务、确认中、未绑定转写时都不能绕过原调度',async()=>{
  const live=new LiveSpeech();live.begin('now');live.finish('now');
  const route={voiceId:'one',requestId:'r',runId:null,turn:1,nativeChat:true,navigationProposal:grid,directSignal:await live.confirmed('now')};
  const text='点击第三行第二个视频';
  assert.deepEqual(immediateNavigation(route,text,'idle',false),{row:3,column:2});
  for(const state of ['running','paused','error','interrupted'])assert.equal(immediateNavigation(route,text,state,false),undefined);
  assert.equal(immediateNavigation(route,text,'idle',true),undefined);
  assert.equal(immediateNavigation({...route,directSignal:undefined},text,'idle',false),undefined);
  live.begin('next');assert.equal(immediateNavigation(route,text,'idle',false),undefined);
});

import {GptLiveSession} from './gpt-live-session.js';
import type {VoiceEvent} from '../../shared/voice.js';

test('没有用户轮次的结构化提议不能以原话身份进入普通规划',async t=>{
  const routed:string[]=[];
  const events:VoiceEvent[]=[];
  const session=new GptLiveSession({getSnapshot:()=>null,emit:e=>{
    events.push(e);
    if(e.kind==='input_turn')session.command({kind:'commit',turn:e.turn,input:{}});
  },route:async text=>{routed.push(text);return {kind:'silent'}}});
  t.after(()=>session.close(false));
  session.command({kind:'delegation',delegationId:'orphan',text:grid});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(routed,[]);
  assert.ok(events.some(e=>e.kind==='delegation_context' && e.channel==='commentary'));
});
