import { openTabsAtStart, referenceNote } from "./tab-context.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowsGoalRepairTool } from "./continue-policy.js";
import { goalCheckRecord, newReadIndex, readWords, recordHostGoalCheck, type GoalCheckInput } from "./goal-check.js";
import { goalEvidence, readsBehind } from "./goal-evidence.js";
import { GoalLedger } from "./goal-ledger.js";

const reads = (...texts: string[]) => texts.map(text => ({ text }));

test("the read an answer rests on stays with the checker however many came after it", () => {
  const source = '{"title":"Shanghai Handbook","downloads":4700}', noise = Array.from({ length: 9 }, (_, i) => `empty page ${i}`);
  const kept = readsBehind(reads(source, ...noise), "最高的是《Shanghai Handbook》，约 4,700 次。", 6).map(read => read.text);
  assert.deepEqual(kept, [source, ...noise.slice(-5)]);
  assert.deepEqual(readsBehind(reads(...noise), "没有数字的回答", 6).map(read => read.text), noise.slice(-6));
});

test("an older read does not push out one that already backs the answer", () => {
  const texts = ["A 111", "B 222", "C 333"];
  assert.deepEqual(readsBehind(reads(...texts), "111、222、333", 2).map(read => read.text), ["B 222", "C 333"]);
  assert.deepEqual(readsBehind(reads("旧 222", "新 222", "x"), "222", 2).map(read => read.text), ["新 222", "x"]);
});

test("while an answer is being corrected, reading an address again is allowed and sending is not", () => {
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/" }), true);
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/", method: "post" }), false);
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/", body: "x" }), false);
  assert.equal(allowsGoalRepairTool("click", {}), false);
});

test("one long page does not leave the read that proves the answer with nothing", () => {
  let sent = "";
  const input = { copies: [], goal: ["浏览量最高的是哪本"], lastReply: "《Shanghai Handbook》，4,700 次", page: null, observations: [
    { tool: "fetch", text: `{"title":"Shanghai Handbook","downloads":4700,"rest":"${"y".repeat(3_000)}"}` },
    { tool: "snapshot", text: `Shanghai Handbook ${"z".repeat(40_000)}` },
    { tool: "fetch", text: `Beta Phone is waterproof ${"x".repeat(30_000)}` },
  ] } as unknown as GoalCheckInput;
  recordHostGoalCheck({ provider: "p", id: "m", reasoning: false } as never, input, "sim", { status: "done", remaining: null }, { checkId: "c", record: (event: { input?: unknown }) => { sent = event.input as string; } } as never);
  const seen = (JSON.parse(sent) as { observations: Array<{ text: string }> }).observations.map(item => item.text);
  assert.ok(seen.some(text => text.includes("4700") && text.length > 3_000), "含证据的那份完整");
  assert.ok(seen.some(text => text.includes("waterproof") && text.length > 2_000), "没有数字的那份也留一部分");
  assert.ok(seen.reduce((sum, text) => sum + text.length, 0) <= 16_500);
});

test("goalEvidence scores Han bigrams including U+3007 and supplementary Han identically without double-counting repeats", () => {
  const filler = "无关段落内容填充文本。".repeat(90) + "\n";
  const repeatedChunk = "重复词组".repeat(160) + "\n";
  const targetChunk = "二〇〇八年架构说明包含核心指标 latency_p99 以及生僻字𠀀𠀁。\n" + "补充文本。".repeat(120) + "\n";
  const text = filler.repeat(4) + repeatedChunk + filler.repeat(4) + targetChunk + filler.repeat(4);
  const out = goalEvidence(text, 2_200, "重复词组 二〇〇八年 latency_p99 𠀀𠀁");
  assert.ok(out.includes("二〇〇八年架构说明"), "higher distinct-term chunk must beat repeated single bigram");
  assert.ok(out.includes("latency_p99"));
  assert.ok(out.includes("𠀀𠀁"));
});

test("lazy ReadIndex matches eager namesNotRead across middle initials, accents, cross-source 3-word names, and CJK adjacency", () => {
  const ledger = new GoalLedger();
  ledger.restore([
    { role: "toolResult", toolName: "snapshot", content: "Authors: Alice B. Johnson, Élodie Dupont, Sean O’Connor, and Mary Jane." },
    { role: "toolResult", toolName: "snapshot", content: "作者Missing Prefix 和 Jane Watson 参与审校。" },
  ]);
  const makeInput = (lastReply: string): GoalCheckInput => ledger.input({
    snapshot: null,
    goal: "列出作者",
    requestStartedAt: 0,
    copies: [],
    files: [],
    lastReply,
    tabId: 1,
    page: { title: "Paper", url: "https://example.com/paper", text: "summary" },
    userTookOver: false,
  });

  const allRead = makeInput("Listed: Alice Johnson, Elodie Dupont, Sean O'Connor, Mary Jane Watson.");
  assert.deepEqual(goalCheckRecord(allRead).notInReads, []);

  const mostlyMissing = makeInput("Listed: Alice Johnson, Missing Prefix, Fake AuthorOne, Fake AuthorTwo.");
  assert.deepEqual(goalCheckRecord(mostlyMissing).notInReads, ["Missing Prefix", "Fake AuthorOne", "Fake AuthorTwo"]);

  const underThreshold = makeInput("Only two: Fake AuthorOne and Fake AuthorTwo.");
  assert.deepEqual(goalCheckRecord(underThreshold).notInReads, []);

  const incomplete = newReadIndex();
  readWords("Alice Johnson", incomplete);
  incomplete.complete = false;
  assert.deepEqual(goalCheckRecord({ ...mostlyMissing, readWords: incomplete }).notInReads, []);
});

test("核对看到提问当时的上一页和此前讨论的页面，不能用上次读过的正文猜上一页", () => {
  const ledger = new GoalLedger();
  ledger.beginRequest({tabId: 1, url: "https://example.com/first"});
  ledger.beginRequest({tabId: 3, url: "https://example.com/current"});
  const tabs = ["first", "just-viewed", "current"].map((name,i) => ({
    id:i+1, title:name, url:"https://example.com/" + name, windowId:1, active:i===2, working:false,
  }));
  const { references } = openTabsAtStart(tabs,3,2,ledger.earlierPages());
  ledger.setPageReferences(references);
  const input = () => ledger.input({snapshot:null,goal:"比较上一页", requestStartedAt:0,copies:[],files:[],lastReply:"",tabId:3,page:null,userTookOver:false});
  assert.deepEqual(input().pageReferences?.earlierQuestions, [1]);
  assert.equal(input().pageReferences?.previous, 2);
  assert.equal(input().pageReferences?.pages.find(p => p.id === 2)?.address, tabs[1]!.url);
  ledger.beginRequest(null);
  assert.equal(input().pageReferences, undefined);
});

test("改口后核对同一表单时带上前面的要求，但它们不构成再次执行的授权", () => {
  const ledger = new GoalLedger();
  const page = { tabId: 7, url: "https://example.org/order", documentId:"first", title:"预约" };
  const input = () => ledger.input({snapshot:null,goal:"撤掉投影", requestStartedAt:0,copies:[],files:[],lastReply:"已改",tabId:7,page:null,userTookOver:false});
  ledger.beginRequest(page);
  ledger.observeCall("fill",{tabId:7,target:"name"},{});
  ledger.confirmGoal(["预约六人，要投影，不提交"]);
  ledger.beginRequest(page);
  ledger.observeCall("fill",{tabId:7,target:"name"},{});
  ledger.confirmGoal(["改八人，要白板"]);
  ledger.beginRequest(page);
  assert.deepEqual(input().priorEdits, ["预约六人，要投影，不提交","改八人，要白板"]);
  assert.deepEqual(input().goal, ["撤掉投影"]);
  ledger.beginRequest({...page,tabId:8});
  assert.equal(input().priorEdits, undefined);
  ledger.beginRequest({...page,url:"https://example.org/other"});
  assert.equal(input().priorEdits, undefined);
});

test("同一网址重新加载成新文档时，上一份草稿不能污染新任务", () => {
  const ledger = new GoalLedger();
  const page = {tabId: 7, url:"https://example.org/order", documentId:"v1"};
  ledger.beginRequest(page);
  ledger.observeCall("fill",{tabId:7,target:"name"},{});
  ledger.confirmGoal(["刚才那份文案"]);
  ledger.beginRequest({...page,documentId:"v2"});
  assert.deepEqual(ledger.previousEdits(), []);
});

test("关闭首个页面或超过六次提问后，不把幸存页面说成第一次提问", () => {
  const ledger = new GoalLedger();
  const tabs = Array.from({length: 8}, (_,i) => ({
    id:i+1, title:String(i), url:"https://example.com/" + i, windowId:1, active:true, working:false,
  }));
  for (const tab of tabs) {
    ledger.beginRequest({tabId:tab.id, url:tab.url});
    if (tab.id !== 3 && tab.id !== 8) continue;
    const live = tabs.slice(1,tab.id).map(t => ({...t, active:t.id===tab.id}));
    const note = referenceNote(openTabsAtStart(live,tab.id,undefined,ledger.earlierPages()).references);
    assert.match(note, /提问所在页 → tab 2/);
    assert.doesNotMatch(note, /第 1 次提问所在页/);
  }
});

test("核对预算只有一段时保留回答所依据的原文", () => {
  assert.match(goalEvidence("x".repeat(3500) + "4700" + "y".repeat(3000), 1000, "下载 4700 次"), /4700/);
});

test("核对筛掉点击记录后仍标明此前页面已失效", () => {
  const ledger = new GoalLedger();
  ledger.record("page_at_start", "start");
  ledger.record("snapshot", "旧价格 4700");
  ledger.record("click", "changed");
  for(let i=0;i<5;i++) ledger.record("fetch", "nothing");
  const input = ledger.input({snapshot:null,goal:"看价格",requestStartedAt:0,copies:[],files:[],
    lastReply:"4700",tabId:1,page:{title:"A",url:"https://a.example",text:"new"},userTookOver:false});
  let sent = "";
  recordHostGoalCheck({ provider: "p", id: "m", reasoning: false } as never, input, "sim", { status: "done", remaining: null }, { checkId: "c", record: (event: { input?: unknown }) => { sent = event.input as string; } } as never);
  const observations = JSON.parse(sent).observations;
  assert.equal(observations.find((item: {tool:string})=>item.tool==="snapshot").stale,true);
  assert.equal(observations.find((item: {tool:string})=>item.tool==="page_at_start").stale,true);
});

test("提问末尾链接保留问号，查询参数不算提问",async()=>{
  const {asksUser,defersWork}=await import("./goal-check.js");
  assert.equal(asksUser("这个链接对吗 https://example.org？"),true);
  assert.equal(asksUser("Should I submit at https://example.org?"),true);
  assert.equal(asksUser("https://example.org?q=1"),false);
  for (const text of ["从这个列表页看不出哪款最轻","I can't tell from this list","I’ll check each detail page"]) assert.ok(defersWork(text));
});

test("字数要求针对文件或存在多个约束时不按最终回复判定",()=>{
  const measure=(goal:string[])=>{
    let sent="";
    const input={goal, lastReply:"链接", page:null, copies:[]} as unknown as GoalCheckInput;
    recordHostGoalCheck({provider:"p",id:"m",reasoning:false} as never,input,"sim",{status:"done",remaining:null},{checkId:"c",record:(event:{input?:unknown})=>{sent=event.input as string;}} as never);
    return JSON.parse(sent).replyLength;
  };
  assert.equal(measure(["至少800字的文章保存为文件，回答只给下载链接"]),undefined);
  assert.equal(measure(["至少800字","改成至少1200字"]),undefined);
  assert.equal(measure(["回答至少800字"]).askedAtLeast,800);
});

test("敏感字段的输入值不进入核对摘要",()=>{
  const ledger=new GoalLedger();
  ledger.beginRequest({tabId:1,url:"https://a.example/"});
  ledger.observeCall("fill",{tabId:1,value:"示例值",target:"@1"},{readback:{sensitive:true}});
  const input=ledger.input({snapshot:null,goal:"填写",requestStartedAt:0,copies:[],files:[],lastReply:"好的",tabId:1,page:null,userTookOver:false});
  assert.doesNotMatch(JSON.stringify(input.facts),/示例值/);
});

test("多页导航补读保留每段的真实来源，独立读取不能借用导航来源", async () => {
  const { runBrowserProgram } = await import("./browser-program.js");
  const urls = [0,1,2].map(i => "https://example.org/articles/" + i);
  const markers = ["ALPHA_FACT","BETA_FACT","GAMMA_FACT"];
  async function collect(extra: string) {
    const ledger = new GoalLedger();
    let active = 0;
    const { value } = await runBrowserProgram({
      id: "read-all",
      code: `const pages={}; for (const url of ${JSON.stringify(urls)}) {
        const page=await browser.navigate({url}); pages[String(Object.keys(pages).length)]=page.text;
      } ${extra} return pages;`,
      call: async (name, params) => {
        if (name === "navigate") {
          active = urls.indexOf(String(params.url));
          return { url: urls[active], readiness: "complete", workingTabId: 7 };
        }
        return { tabId: 7, url: urls[active], text: "x".repeat(1500) + markers[active] + "y".repeat(5000) };
      },
      onStep: step => ledger.observeProgramStep(step),
    });
    ledger.recordProgramResult("read-all", JSON.stringify(value), {details:{value}}, false);
    const input = ledger.input({snapshot:null,goal:"查标记",requestStartedAt:0,copies:[],files:[],lastReply:markers.join(" "),tabId:7,page:null,userTookOver:false});
    return goalEvidence(input.observations!.find(o=>o.tool==="browser_run")!.text, 16000, markers.join(" "));
  }
  const text=await collect("");
  assert.ok(text.length<=16000);
  for (const marker of [...urls,...markers]) assert.ok(text.includes(marker),marker);
  assert.doesNotMatch(await collect("await browser.snapshot();"), /Source URL:/);
});
