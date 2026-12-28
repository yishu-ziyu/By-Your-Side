import assert from "node:assert/strict";
import { kimiModel, makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { test } from "node:test";
import { loadBundled } from "../../scripts/checks/bundled.js";

const loadBundledSession = () => loadBundled<SessionModule>("agent/src/session.ts");

function makeHarness() {
  const listeners: Array<(event: Record<string, unknown>) => void> = [];
  const prompts: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  const statuses: string[] = [];

  const loop = makeLoop({
    model: kimiModel,
    subscribe: (fn: (event: Record<string, unknown>) => void) => {
      listeners.push(fn);
      return () => {};
    },
    prompt: async (text: string) => { prompts.push(text); },
  });

  return {
    loop,
    prompts,
    events,
    statuses,
    emitLoopEvent(event: Record<string, unknown>) {
      for (const listener of listeners) listener(event);
    },
  };
}

test("stopReason=length with truncated tool call triggers one bounded in-run continuation instead of silent completion", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const h = makeHarness();
  const session = new BrowserAgentSession(
    h.loop,
    null,
    { emit: event => h.events.push(event as Record<string, unknown>), setStatus: state => h.statuses.push(state) },
    makeModels(kimiModel),
    100,
  );
  session.activeGoal = "把刚学的文章做成白板笔记卡片";
  session.deliveryRunId = () => "run-len-1";
  (session.subscribeEvents as () => void)();

  h.emitLoopEvent({
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        content: [
          { type: "thinking", thinking: "Let's write the generator code now." },
          { type: "toolCall", id: "tc-1", name: "artifacts", arguments: { command: "create" } },
        ],
      },
    ],
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.match(h.prompts[0]!, /output length limit/i);
  assert.equal(h.events.some(e => e.kind === "agent_end"), false);
  assert.equal(h.events.some(e => e.kind === "notice" && e.progress === true), true);

  h.emitLoopEvent({
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "已经生成 4 张白板笔记卡片。" }],
      },
    ],
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), true);
  assert.equal(h.events.some(e => e.kind === "notice" && typeof e.message === "string" && e.message.includes("长度上限")), false);
});

test("second consecutive stopReason=length stops cleanly and surfaces explicit truncation notice instead of looping", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const h = makeHarness();
  const session = new BrowserAgentSession(
    h.loop,
    null,
    { emit: event => h.events.push(event as Record<string, unknown>), setStatus: state => h.statuses.push(state) },
    makeModels(kimiModel),
    100,
  );
  session.activeGoal = "总结整篇长论文";
  session.deliveryRunId = () => "run-len-2";
  (session.subscribeEvents as () => void)();

  const truncatedReply = {
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        content: [{ type: "text", text: "第一部分：委托代理成本的核心定义是" }],
      },
    ],
  };

  h.emitLoopEvent(truncatedReply);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), false);

  h.emitLoopEvent(truncatedReply);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), true);
  const truncationNotice = h.events.find(e => e.kind === "notice" && e.progress !== true && typeof e.message === "string" && e.message.includes("长度上限"));
  assert.ok(truncationNotice, "expected explicit truncation notice when second turn still hits length");
});

test("查找期间暂存的回答被截断，接着写之前仍能看到前半段", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const h = makeHarness();
  const session = new BrowserAgentSession(h.loop, null, {emit: event => h.events.push(event as Record<string, unknown>),setStatus(){}},makeModels(kimiModel),100);
  session.deliveryRunId = () => "run-continued";
  const gate = session.answerGate as {runStarted():void;held:unknown[]};
  gate.runStarted();
  gate.held.push({kind:"text_delta", delta:"前半段"});
  const recover = session.tryRecoverTruncatedTurn as Function;
  assert.ok(recover.call(session,{type:"agent_end",messages:[{role:"assistant",stopReason:"length",content:[{type:"text",text:"前半段"}]}]}));
  gate.runStarted();
  (session.emitGatedUiEvent as Function).call(session,{kind:"text_delta",delta:"后半段"});
  assert.deepEqual(h.events.filter(e=>e.kind==="text_delta").map(e=>e.delta),["前半段","后半段"]);
});
