import {createHash} from 'node:crypto';
import {VoiceIntentError} from './voice-errors.js';
import {TaskActionRejected} from './task-dispatcher.js';
import type {VoiceRouteResult,VoiceInputContext} from '../../shared/voice.js';
import type {TaskReceipt} from '../../shared/task-actions.js';

export interface VoicePlanStep {action:string;text:string;targetId:string;targetTitle?:string;status:'unexecuted'|'pending'|'complete';receipt?:TaskReceipt}

export interface VoiceProposal {id:string;conversationId:string;voiceId:string;turn:number;expiresAt:number;text:string;input?:VoiceInputContext}

interface Record {id:string;source:string;fingerprint:string;steps:VoicePlanStep[];result?:VoiceRouteResult;proposal?:VoiceProposal}

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');

const uncertain=():VoiceRouteResult=>({kind:'action',ok:false,status:'unknown',message:'这份语音计划的结果无法确认，请查询已有结果；不会重新分类或执行。'});

export class VoicePlanStore {
 private memory=new Map<string,Record>();
 private generation = 0;
 get busy(): boolean { return this.active.size > 0; }
 private active=new Map<string,{fingerprint:string;promise:Promise<VoiceRouteResult>}>();
 private key(source:string,id:string){return hash(`${source}:${id}`);}
 private read(key:string):Record|undefined{return this.memory.get(key);}
 private write(key:string,record:Record):void{this.memory.set(key,structuredClone(record));}
 update(source:string,id:string,change:{steps?:VoicePlanStep[];proposal?:VoiceProposal}):void{
  const key=this.key(source,id),record=this.read(key);

if(!record)throw Error('Plan not claimed');this.write(key,{...record,...change});
 }
 proposal(source:string,voiceId:string,turn:number):VoiceProposal|undefined{
  return [...this.memory.values()].filter(r=>r.source===source&&r.proposal?.voiceId===voiceId&&r.proposal.turn<=turn&&r.proposal.expiresAt>Date.now()).sort((a,b)=>b.proposal!.turn-a.proposal!.turn)[0]?.proposal;
 }
 private result(record:Record):VoiceRouteResult{return {...(record.result??uncertain()),plan:record.result?.plan??{id:record.id,conversationId:record.source,updatedAt:0,steps:record.steps}};}
 get(source:string,id:string):VoiceRouteResult|undefined{const record=this.read(this.key(source,id));

return record?this.result(record):undefined;}
 list(source:string):VoiceRouteResult[]{
  return [...this.memory.values()].filter(r=>r.source===source&&r.steps.length>1).map(r=>this.result(r));
 }
 clear():void{
  this.generation++;
  this.memory.clear();
  this.active.clear();
 }
 forget(source:string):void{
  for(const [key,record] of this.memory)if(record.source===source){this.memory.delete(key);this.active.delete(key);}
 }
 run(source:string,id:string,input:unknown,execute:()=>Promise<VoiceRouteResult>):Promise<VoiceRouteResult>{
  const key=this.key(source,id),fingerprint=hash(JSON.stringify(input));
  const conflict=():VoiceRouteResult=>({kind:'clarify',message:'同一语音计划编号的内容发生变化，本句未执行。'});
  const active=this.active.get(key);

if(active)return active.fingerprint===fingerprint?active.promise:Promise.resolve(conflict());

  const generation = this.generation;
  const promise=Promise.resolve().then(async()=>{
   if (generation !== this.generation) return uncertain();
   let record=this.read(key);

   if(record)return record.fingerprint===fingerprint?this.result(record):conflict();

   this.write(key,{id,source,fingerprint,steps:[]});

   try{
    const result=await execute();
    if (generation !== this.generation) return uncertain();
    record=this.read(key)!;
    const plan={id,conversationId:source,updatedAt:Date.now(),steps:record.steps};const final={...result,plan};
    this.write(key,{...record,result:final});

return final;
   }catch(error){
    if (generation !== this.generation) return uncertain();
    try{record=this.read(key)!;this.write(key,{...record,result:uncertain()});}catch{}

    if(error instanceof VoiceIntentError||error instanceof TaskActionRejected)throw error;

    return record?{...uncertain(),plan:{id,conversationId:source,updatedAt:Date.now(),steps:record.steps}}:uncertain();
   }
  });

  this.active.set(key,{fingerprint,promise});void promise.finally(()=>{ if (this.active.get(key)?.promise === promise) this.active.delete(key); }).catch(()=>{});

return promise;
 }
}
