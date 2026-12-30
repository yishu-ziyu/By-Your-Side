import assert from "node:assert/strict";
import test from "node:test";
import { makeLoop, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { ToolRpc } from "./rpc.js";
import { TaskProgress } from "./task-progress.js";

const page = {tabId:35, url:"https://v.flomoapp.com/mine", title:"合成笔记"};
const counts = "只列最近三条笔记的图片数量，不读正文";
const allow = "现在允许读正文，请逐条总结这三条笔记";

type Session = {
  activeGoal: string;
  conversationSnapshot: () => unknown;
  readInitialPage: (context: typeof page, single: boolean) => Promise<string | null>;
  steerCurrentTask: (text: string, context: typeof page) => Promise<void>;
  answerCheck: {host:{page():{call(name:string, params:{tabId:number}, ms:number):Promise<unknown>}}};
};

test("改口进入当前任务后立即调整条数和正文范围，撤回许可时丢弃过期回读", async () => {
  const {BrowserAgentSession} = await loadBundled<SessionModule<Session>>("agent/src/session.ts");
  const progress = new TaskProgress("test");
  progress.request(counts,page);
  progress.observe({type:"agent_event",event:{kind:"agent_start"}});
  let sent = "", revoke = false, calls = 0;
  const loop = makeLoop({isStreaming:true,steer:async (text:string) => { sent = text; }});
  const rpc = {
    drainTabActivity: () => null,
    getPageTarget: () => page.tabId,
    call: async (name:string, params:{pick?:{memoRows?:number}; reviewMemoRows?:number}) => {
      calls++;
      if (revoke) progress.recordRequirement("还是不要读正文",page);
      const n = params.pick?.memoRows ?? params.reviewMemoRows;
      if (n) return {...page,sitePreview:"rows="+n,text:"rows="+n,totalChars:0,reviewScope:"counts"};
      return {...page,text:"合成正文",totalChars:4};
    },
  } as unknown as ToolRpc;
  const session = new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
  session.activeGoal = counts;
  session.conversationSnapshot = () => progress.snapshot();
  const review = () => session.answerCheck.host.page().call("snapshot",{tabId:page.tabId},500);
  assert.match(await session.readInitialPage(page,true) ?? "", /rows=3/);
  progress.recordRequirement("前十三条吧",page);
  await session.steerCurrentTask("前十三条吧",page);
  assert.match(sent,/rows=13/);
  assert.equal((await review() as {text:string}).text,"rows=13");
  progress.recordRequirement(allow,page);
  assert.equal((await review() as {text:string}).text,"合成正文");
  const stale = session.answerCheck.host.page();
  revoke = true;
  assert.equal(await review(),null);
  const before = calls;
  assert.equal(await stale.call("snapshot",{tabId:page.tabId},500),null);
  assert.equal(calls,before);
  assert.equal((await review() as {text:string}).text,"rows=13");
});
