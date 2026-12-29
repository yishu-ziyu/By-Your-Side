import assert from "node:assert/strict";
import test from "node:test";
import { ConversationManager } from "./conversation-manager.js";
import type {TaskActionRequest} from "../../shared/task-actions.js";

const choices = ["Google", "GitHub"];
function held(options?: string[]) {
  const calls:string[]=[], queued:string[]=[];
  const snapshot={state:"paused",runId:"r",controlVersion:1};
  const entry={summary:{},runtime:{
    session:{isHeld:()=>true,isStreaming:()=>false,settleAnswerGate:()=>false,queueSteerForResume:(text:string)=>queued.push(text)},
    control:{isGroupHeld:()=>true},
  }};
  const manager=Object.assign(Object.create(ConversationManager.prototype), {
     lifecycle:"connected",entries:new Map([["c",entry]]), pendingHandoffs:new Map([["c",{runId:"r",version:1,choices:options}]]),
    controlVersions:new Map([["c",1]]), observers:new Map(), taskQueue:{ get(){} },
    controls:{request:async(_id:string,_request:string,action:string)=>{calls.push(action);return {ok:true};}},
    getTaskProgress:()=>snapshot,deliverRequirement:async(_request:unknown,_entry:unknown,_run:unknown,deliver:()=>void)=>deliver(),
  });
  const send=(text?:string, action:TaskActionRequest["action"]="steer", source:TaskActionRequest["source"]="text", origin?:string)=>
    manager.executeDispatchedTaskAction({conversationId:"c",requestId:crypto.randomUUID(),expectedRunId:"r",source,text,action},"任务",()=>true,
      origin ? {handoffInput:origin} : undefined);
  return {manager,send,queued,calls};
}

test("交给用户时补充仍送入原任务，只有用户交还才继续",async()=>{
  const {send,calls,queued,manager}=held();
  for (const text of ["等我一下","不要继续","可以继续吗","继续？","下次改成第二列","继续，等等我","他说继续","别交还"]) {
    await send(text);
    assert.deepEqual(calls,[],text);
    assert.equal(manager.controlVersions.get("c"),1);
    assert.ok(manager.pendingHandoffs.has("c"));
  }
  assert.ok(queued.includes("下次改成第二列"));
  await send(undefined,"resume");
  assert.deepEqual(calls,["resume"]);
});

test("明确选择一个可用选项，文字和语音都只交还一次",async()=>{
  for(const text of ["Google","我选 GitHub","第二个","选第一个"]) {
    const {send,calls,queued}=held(choices);
    for(const pending of ["不选 Google","Google 吗？","等一下","好","第三个","两个都不要","谷歌和 GitHub"]) {
      await send(pending);
      assert.deepEqual(calls,[],pending);
    }
    await send(text,"steer","voice");
    assert.deepEqual(calls,["resume"],text);
    assert.ok(queued.includes(text));
  }
});

test("语音或多任务规划不能把等待和疑问拆成恢复动作",async()=>{
  for (const source of ["voice","text"] as const) {
    for (const text of ["继续？","先别继续","等我说继续","不确定，先等等"]) {
      const {send,calls}=held();
      await send(text,"resume",source).catch(()=>{});
      await send("继续","resume",source,text).catch(()=>{});
      await send("继续","steer",source,text).catch(()=>{});
      assert.deepEqual(calls,[],text);
    }
    const {send,calls}=held();
    await send("修改成十人，","steer",source,"修改成十人，然后继续");
    assert.deepEqual(calls,[]);
    await send("然后继续","resume",source,"修改成十人，然后继续");
    assert.deepEqual(calls,["resume"]);
  }
});

test("保存期间已换成下一次交接，旧回复不能替新交接确认",async()=>{
  const {send,calls,manager}=held(choices);
  manager.deliverRequirement=async()=>{
    manager.controlVersions.set("c",2);
    manager.pendingHandoffs.set("c",{runId:"r",version:2,choices});
  };
  await send("我选 Google");
  assert.deepEqual(calls,[]);
});

test("拆出的继续动作不能覆盖整句中的等待、条件、引语和否定",async()=>{
  for(const query of ["稍后，继续","等会儿再继续","先继续，稍后再操作","他说，继续","不，继续","「继续」"]){
    const {send,calls}=held();
    await send("继续","resume","voice",query).catch(()=>{});
    assert.deepEqual(calls,[],query);
  }
});

test("交还意图必须明确，选项中的拒绝和等待也不代表同意",async()=>{
  for(const text of ["先等等","不需要了","拒绝","稍后","取消"]){
    const {send,calls}=held([text,"同意"]);
    await send(text);
    assert.deepEqual(calls,[],text);
  }
  for(const text of ["继续","请继续","做好了，继续","交还","现在继续","Please continue"]){
    const {send,calls}=held();
    await send(text);
    assert.deepEqual(calls,["resume"],text);
  }
});

test("按编号选中的拒绝或等待选项同样不能交还",async()=>{
  for (const option of ["取消","稍后再说","拒绝","暂不继续"]) {
    const {send,calls}=held(["同意",option]);
    await send("第二个");
    assert.deepEqual(calls,[],option);
  }
});

test("否定选项不因完整名称、编号或前缀变成同意",async()=>{
  const options=["继续","先不继续"];
  for(const text of ["先不继续","我选先不继续","第二个","2","选第2项"]){
    const {send,calls}=held(options);
    await send(text);
    assert.deepEqual(calls,[],text);
  }
});
test("先核对完整名称，不能从‘用户名登录’剥掉‘用’",async()=>{
  for(const text of ["用户名登录","用用户名登录","选用户名登录","第一个"]){
    const {send,calls}=held(["用户名登录","稍后再说"]);
    await send(text);
    assert.deepEqual(calls,["resume"],text);
  }
});

test("交接问题已有选项时按原顺序加编号，不重复展示名称",async()=>{
  const {numberedHandoffQuestion}=await import("../../shared/handoff-choice.js");
  const choices=["用户名登录","先不继续"];
  assert.equal(numberedHandoffQuestion("用用户名登录还是先不继续？",choices),"用（1）用户名登录还是（2）先不继续？");
  assert.equal(numberedHandoffQuestion("1. 用户名登录 2. 先不继续",choices),"1. 用户名登录 2. 先不继续");
  assert.equal(numberedHandoffQuestion("请选择登录方式",choices),null);
});
