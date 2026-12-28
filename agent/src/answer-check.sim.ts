import assert from "node:assert/strict";
import test from "node:test";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { AgentUiEvent } from "../../shared/protocol.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";
import { AnswerCheck } from "./answer-check.js";
import { AnswerGate } from "./answer-gate.js";
import { GoalLedger } from "./goal-ledger.js";
import type { AgentEndEvent } from "./run-messages.js";

const model = { provider: "openai-codex", id: "gpt-6-luna", api: "openai-responses", reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 32_000 } as unknown as Model<Api>;
const URL_A = "https://shop.example/a";
const REPLY = "价格是 12 元。";
const page = (text: string, url = URL_A) => ({ text, url, title: "商品" });
const missing = { status: "continue", remaining: "补上运费", finding: "没写运费", correction: "补上运费", verificationSubject: "answer", evidence: REPLY };
const wrongPrice = { status: "continue", remaining: "价格不对", finding: "页面不是 12 元", correction: "改", verificationSubject: "page", evidence: "价格 13 元", verificationTargets: [{ target: "@1" }] };

interface Options { reads?: number[]; sources?: Map<string, { id: string; text: string; from: string }>; reply?: string; hold?: boolean; checks: object[]; pages?: object[]; onModel?: (state: { epoch: number }) => void; repairFails?: boolean }

async function runCheck(options: Options) {
  const events: AgentUiEvent[] = [], prompts: string[] = [], checked: string[] = [];
  const state = { epoch: 1, finished: 0, delivered: false };
  const checks = [...options.checks], pages = [...options.pages ?? [page("[ref=1] 价格 12 元")]];
  const gate = new AnswerGate(event => { events.push(event); });

  const models = { fastModel: () => model, completeSimple: async (_model: unknown, context: { systemPrompt?: string; messages: unknown[] }) => {
    const isGoalCheck = context.systemPrompt?.includes("citationChecks");

    if (isGoalCheck) { checked.push(JSON.stringify(context.messages)); options.onModel?.(state); }

    return { role: "assistant", stopReason: "stop", content: [{ type: "text", text: JSON.stringify(isGoalCheck ? checks.shift() : { problems: [] }) }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 } } as unknown as AssistantMessage;
  } } as unknown as ModelPort;
  const loop = { model, isStreaming: false, agent: { state: { messages: [] } }, sendCustomMessage: async () => {} } as unknown as AgentLoop;
  const snapshot = { conversationId: "c", runId: "run-1", goal: "查价格", recoveryInput: { requirements: ["查价格"], attachmentKeys: [] } } as unknown as TaskProgressSnapshot;
  let settled!: () => void;
  const done = new Promise<void>(resolve => { settled = resolve; });

  const check = new AnswerCheck({
    gate,
    run: { id: () => "run-1", epoch: () => state.epoch, goal: () => "查价格", requestStartedAt: () => 0, snapshot: () => snapshot, streaming: () => false, stoppedByUser: () => false, userHasPage: () => false, userTookOver: () => false, progress: () => null },
    output: { emit: event => { events.push(event); }, running: () => {}, emitHeld: event => { events.push(event); }, delivered: () => state.delivered, markDelivered: () => { state.delivered = true; }, deliverText: text => { events.push({ kind: "notice", message: text }); }, deliverUnsentText: () => {} },
    evidence: { ledger: new GoalLedger(options.sources), sources: options.sources ?? new Map(), files: () => [], copyScope: () => "s", copies: async () => ({ checks: [], unavailable: false }) },
    page: () => ({ tab: () => 7, call: async (name,params) => { options.reads?.push(params.tabId); const view = pages.length > 1 && name === "snapshot" ? pages.shift()! : pages[0]!; return structuredClone(view); } }),
    trace: () => ({ record: () => {}, recordAt: (_at: unknown, type: string, data?: Record<string, unknown>) => { if (type === "goal_check_span" && data?.phase === "end") settled(); }, prompt: () => {}, traceCorrelation: () => ({ runId: "run-1", goalRevision: null, turn: 1 }) }),
    loop: () => loop, models: () => models, side: () => ({ models }), headers: () => undefined, verified: () => {},
    repair: (prompt, { failed }) => { prompts.push(prompt); if (options.repairFails) failed(); },
  });
  const event = { type: "agent_end", willRetry: false, messages: [{ role: "user", content: "查价格" }, { role: "assistant", stopReason: "stop", content: [{ type: "text", text: options.reply ?? REPLY }] }] } as unknown as AgentEndEvent;
  gate.runStarted();
  check.start(event, options.hold ?? false, () => { state.finished += 1; });
  await done;
  const results = events.flatMap(item => item.kind === "goal_check" && item.status !== "checking" ? [item] : []);

  return { events, prompts, checked, results, state };
}

test("核对通过：告诉用户做完了，正常收尾，不再重答", async () => {
  const { results, prompts, state } = await runCheck({ checks: [{ status: "done" }] });
  assert.deepEqual(results.map(item => item.status), ["done"]);
  assert.equal(prompts.length, 0);
  assert.equal(state.finished, 1);
});

test("漏了东西：让助手补一次，这一轮先不收尾", async () => {
  const { results, prompts, state } = await runCheck({ checks: [missing] });
  assert.deepEqual(results.map(item => item.status), ["continue"]);
  assert.equal(prompts.length, 1);
  assert.equal(state.finished, 0);
});

test("留住的回答在重答没接上时要还给用户，不能就此消失", async () => {
  const { events, state } = await runCheck({ hold: true, checks: [missing], repairFails: true });
  assert.ok(events.some(item => item.kind === "notice" && item.message === REPLY));
  assert.equal(state.finished, 1);
});

test("核对途中用户停下或改了要求：不再重答，也不留着没收尾", async () => {
  const { results, prompts, state } = await runCheck({ checks: [missing], onModel: live => { live.epoch += 1; } });
  assert.equal(prompts.length, 0);
  assert.notEqual(results[0]?.status, "continue");
  assert.equal(state.finished, 1);
});

test("核对说网页对不上：先重读网页再判断一次，读到的已经对了就不重答", async () => {
  const { results, prompts, checked } = await runCheck({ checks: [wrongPrice, { status: "done" }], pages: [page("[ref=1] 价格 13 元"), page("[ref=1] 价格 12 元")] });
  assert.equal(checked.length, 2);
  assert.match(checked[1]!, /价格 12 元/);
  assert.deepEqual(results.map(item => item.status), ["done"]);
  assert.equal(prompts.length, 0);
});

test("要重读的网页已经跳走：不拿新网页当证据，如实说没核对完", async () => {
  const { results, prompts, checked } = await runCheck({ checks: [wrongPrice], pages: [page("[ref=1] 价格 13 元"), page("别的内容", "https://shop.example/b")] });
  assert.equal(checked.length, 1);
  assert.deepEqual(results.map(item => item.status), ["open"]);
  assert.equal(prompts.length, 0);
});

test("讨论已经完成，第三处引用在快照里找不到：修复定位失败也不撤回正文、不再发起整篇重答", async () => {
  const source = { id: "s0123abcd", text: "第一段陈述的是作者的主张。最后一段给出了评估标准。", from: URL_A };
  const sources = new Map([[source.id, source]]);
  const cite = (text: string) => `<cite source="${source.id}" anchor="${text}">${text}</cite>`;
  const reply = `读完了。${cite("第一段陈述的是作者的主张")}。\n\n${cite("最后一段给出了评估标准")}。但是${cite("中间这句话出现在全文里，快照截断了")}。`;
  const citationChecks = [0, 1, 2].map(index => ({ index, supported: true, reason: "核对全文后支持该段讨论" }));
  const checks = [{ items: [{ text: "阅读和讨论", done: true }], status: "done", remaining: "", citationChecks }];
  const { prompts, results, state, events } = await runCheck({ reply, sources, checks });
  assert.deepEqual(prompts, [], "定位失败不能让模型把核对说明当新答案");
  assert.deepEqual(results.map(e => e.status), ["open"]);
  assert.match(results[0]!.finding ?? "", /引用/);
  assert.ok(!events.some(e => e.kind === "fact_check" && e.replacement));
  assert.equal(state.finished, 1);
});

test("逐项核对保留结果，只认出现在当前页的证据，不能用回答代替网页", async () => {
  const { results } = await runCheck({ checks:[{ status:"done", items:[
    {text:"核对价格",done:true,pageQuote:"价格 12 元"},
    {text:"确认余量",done:true,pageQuote:"还有十份"},
  ] }]});
  assert.deepEqual(results[0]?.items, [
    {text:"核对价格",done:true,matchedPage:true},
    {text:"确认余量",done:false},
  ]);
  assert.equal(results[0]?.status,"open");
});

test("核对范围只覆盖当前页面和本轮已经读过的目标", async()=>{
  const reads:number[]=[];
  await runCheck({reads,checks:[{...wrongPrice,verificationTargets:[{tabId:8,target:"body"}]},{status:"done"}]});
  assert.ok(reads.length>0);
  assert.ok(reads.every(tab=>tab===7));
});

test("复查页面失去身份时不自动续做", async()=>{
  const {prompts}=await runCheck({checks:[missing],pages:[page("当前价格"),{}]});
  assert.deepEqual(prompts,[]);
});
