import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeNudge } from "./nudge.js";
import { runBrowserProgram } from "./browser-program.js";
import { ToolRpc } from "./rpc.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { fixtureModel, scriptedHost } from "../../scripts/acceptance/fixtures/agent-session.js";

test("小程序不带原因地停下：说清是程序自己停的，不报成网页或工具出错", async () => {
  for (const code of ["throw null", "return Promise.reject()"]) await assert.rejects(runBrowserProgram({ code, call: async () => null } as never), /without giving a reason/);
  await assert.rejects(runBrowserProgram({ code: 'throw new Error("没找到按钮")', call: async () => null } as never), /没找到按钮/);
});

test("关掉翻译后：不再教模型提议翻译，提了也不显示", async () => {
  const page = { title: "A long article", url: "https://a.example/", text: "word ".repeat(300) };
  const offer = { offer: true, kind: "task", actionLabel: "翻译", sentence: "「这篇英文长文」", evidence: [{ text: "A long article", url: page.url }], prompt: "把《A long article》翻译成中文 https://a.example/" };
  const seen: string[] = [];
  const context = { page, recent: [] } as never;
  assert.equal(await judgeNudge(scriptedHost([offer], seen), fixtureModel, context, { canTranslate: false }), null);
  assert.doesNotMatch(seen[0]!, /\[翻译\]/);
  assert.ok(await judgeNudge(scriptedHost([offer]), fixtureModel, context, { canTranslate: true }));
  assert.equal(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "转成" }]), fixtureModel, context, { canTranslate: false }), null);
  assert.equal(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "转成", prompt: "把《A long article》全文转成中文 https://a.example/" }]), fixtureModel, context, { canTranslate: false }), null);
  assert.ok(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "总结", prompt: "总结《A long article 中文版使用指南》的要点 https://a.example/" }]), fixtureModel, context, { canTranslate: false }));
  assert.ok(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "编译", prompt: "编译《A long article》里的示例 https://a.example/" }]), fixtureModel, context, { canTranslate: false }));
});

test("等用户确认之后仍没结果：报的是真正等了多久；用户答完，原来允许更久的步骤不被缩短", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const run = (waits: boolean[]) => {
    const ids: string[] = [];
    const rpc = new ToolRpc((frame) => { if (frame.type === "tool_call") ids.push(frame.id); });
    let failed = "";
    void rpc.call("click", { target: "#a", tabId: 1 }, 90_000).catch((error: Error) => { failed = error.message; });
    return async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      for (const waiting of waits) rpc.waitingForUser(ids[0]!, waiting);
      return async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); return failed; };
    };
  };
  const waiting = await run([true])();
  assert.equal(await waiting(129_000), "");
  assert.match(await waiting(2_000), /after 130000ms/);
  const answered = await run([true, false])();
  assert.equal(await answered(60_000), "");
  assert.match(await answered(31_000), /after 90000ms/);
});

test("没读到的补充：确认撤掉了才让用户重发；没撤掉就说先别重发", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  const told = async (reason: string, withdrawn: boolean) => {
    const said: string[] = [];
    const session = Object.assign(Object.create(BrowserAgentSession.prototype), {
      pendingCorrections: [{ id: "1", input: "改成八折", text: "改成八折" }], runTrace: { record() {} }, handbackDelivery: null,
      session: { clearQueue: () => ({ steering: [], followUp: [], withdrawn: Promise.resolve(withdrawn) }) }, callbacks: { emit: (event: { message: string }) => said.push(event.message) },
    });
    session.abandonUnconsumedCorrections(reason);
    assert.deepEqual(said, [], "还不知道撤没撤掉时先不说");
    await new Promise((done) => setImmediate(done));
    return said.join();
  };
  for (const reason of ["ended", "stopped"]) assert.match(await told(reason, true), /改成八折.*请重新发送/);
  assert.match(await told("stopped", false), /先别重新发送/);
  assert.match(await told("ended", false), /不用重发/);
});

test("主动建议只有明确拒绝才算无建议，格式错误也保留一次判断记录", async () => {
  const context = { page: {title:"Blog",url:"https://example.com/", text:"demo"}, recent:[] } as never;
  const seen:string[]=[];
  for (const reply of [{offer:false}, {}, {offer:"false"}, null]) {
    await judgeNudge(scriptedHost([reply]),fixtureModel,context,{onVerdict: v=>seen.push(v.verdict)}).catch(()=>null);
  }
  assert.deepEqual(seen,["no_offer","rejected","rejected","failed"]);
});

test("撤回未读补充不受已消费的旧指令影响", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const loop = Object.assign(Object.create(DurableAgentLoop.prototype),{
    queued: [{id:"old",kind:"steer",text:"补充"},{id:"pending",kind:"steer",text:"补充"}],
    harness: {abortSubmission:async (id:string)=>id==="old"?"settled":"aborted"},
  });
  assert.equal(await loop.clearQueue(["补充"]).withdrawn,true);
});
