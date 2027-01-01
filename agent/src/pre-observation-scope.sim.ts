import assert from "node:assert/strict";
import test from "node:test";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { assistantReply, fixtureModel, makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { PageContext } from "../../shared/protocol.js";
import type { ReadingTranscript } from "../../shared/reading.js";
import type { ModelPort } from "./agent-loop.js";
import type { ToolRpc } from "./rpc.js";

type SessionInternals = {
  activeGoal: string | null;
  activeGoalPage: PageContext | null;
  runTrace: { record: (type: string, data: Record<string, unknown>) => void };
  readInitialPage(context: PageContext | undefined, single: boolean): Promise<string | null>;
  readUserPageForPrompt(context: PageContext | undefined, phase: "task" | "steer", role?: "current" | "mentioned"): Promise<string | null>;
  answerReading(transcript: ReadingTranscript, signal: AbortSignal, onText: (text: string) => void, requestId: string): Promise<string>;
};

const article: PageContext = { tabId: 12, title: "Long Article", url: "https://example.org/docs/guide" };
const repo: PageContext = { tabId: 18, title: "Repo", url: "https://github.com/org/repo" };
const body17k = "A".repeat(17_000);
const fastAuxModel: Model<Api> = { ...fixtureModel, provider: "inception", id: "mercury-3", name: "inception/mercury-3" };

function makeModel(provider: string, id: string): Model<Api> {
  return { ...fixtureModel, provider, id, name: `${provider}/${id}` };
}

function makeStream(reply: AssistantMessage, chunks: string[] = []) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const delta of chunks) yield { type: "text_delta" as const, delta };
    },
    result: async () => reply,
  };
}

function errorReply(model: Model<Api>, errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  };
}

function okReply(model: Model<Api>, text: string): AssistantMessage {
  return { ...assistantReply(text), api: model.api, provider: model.provider, model: model.id };
}

const sampleTranscript: ReadingTranscript = {
  threadId: "thread-1",
  source: { text: "Hello world.", surrounding: "Hello world.", truncated: false, tabId: article.tabId, title: article.title, url: article.url },
  turns: [{ question: "解释一下", answer: "", state: "pending" }],
  depth: "fast",
};

test("纯算术单句在普通网页与索引页均零 RPC 零模型调用短路且 pre_observation 字符数为 0", async () => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const rpcCalls: string[] = [];
  let modelCalls = 0;
  const models: ModelPort = {
    ...makeModels(),
    completeSimple: async () => { modelCalls += 1; return assistantReply('{"scope":"whole"}'); },
  };
  const rpc = {
    drainTabActivity: () => null,
    call: async (name: string) => { rpcCalls.push(name); return { ...article, text: body17k, totalChars: body17k.length }; },
  } as unknown as ToolRpc;

  for (const [page, invoke] of [
    [article, (s: SessionInternals) => s.readUserPageForPrompt(article, "task")],
    [repo, (s: SessionInternals) => s.readInitialPage(repo, true)],
  ] as const) {
    const traces: Array<{ type: string; data: Record<string, unknown> }> = [];
    const session = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, models, 100, null, rpc);
    session.activeGoal = "37 * 48 = ?";
    session.activeGoalPage = page;
    session.runTrace = { record: (type, data) => { traces.push({ type, data }); } };

    const observation = await invoke(session);
    assert.equal(observation, null);
    assert.deepEqual(rpcCalls, []);
    assert.equal(modelCalls, 0);
    assert.ok(traces.some(item => item.type === "pre_observation" && item.data.chars === 0 && item.data.omitted === "scope_none"));
    assert.ok(traces.some(item => item.type === "page_read_scope" && item.data.scope === "none" && item.data.fastPath === true));
  }
});

test("独立通用问答在 1.7 万字完整网页（未超 3 万字上限）上经独立快速模型 pageReadScope=none 丢弃页面，字符数为 0", async () => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const traces: Array<{ type: string; data: Record<string, unknown> }> = [];
  let scopeCalls = 0;
  const models: ModelPort = {
    ...makeModels(),
    fastModel: () => fastAuxModel,
    completeSimple: async () => { scopeCalls += 1; return assistantReply('{"scope":"none"}'); },
  };
  const rpc = {
    drainTabActivity: () => null,
    call: async (name: string) => name === "page_text"
      ? { ...article, text: body17k, totalChars: body17k.length }
      : { ...article, text: "button Submit" },
  } as unknown as ToolRpc;

  const session = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, models, 100, null, rpc);
  session.activeGoal = "解释一下 HTTP/3 和 HTTP/2 的主要区别";
  session.activeGoalPage = article;
  session.runTrace = { record: (type, data) => { traces.push({ type, data }); } };

  const observation = await session.readUserPageForPrompt(article, "task");
  assert.equal(observation, null);
  assert.equal(scopeCalls, 1);
  assert.ok(traces.some(item => item.type === "pre_observation" && item.data.chars === 0 && item.data.mainText === 0 && item.data.tree === 0 && item.data.omitted === "scope_none"));
});

test("并发 pageReadScope 先返回 none 时立即中止挂起中的页面 RPC 读取", async () => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const signals: AbortSignal[] = [];
  const models: ModelPort = {
    ...makeModels(),
    fastModel: () => fastAuxModel,
    completeSimple: async () => assistantReply('{"scope":"none"}'),
  };
  const rpc = {
    drainTabActivity: () => null,
    call: async (_name: string, ...args: unknown[]) => {
      const signal = args[6] as AbortSignal;
      signals.push(signal);
      return await new Promise<null>(resolve => {
        if (signal.aborted) { resolve(null); return; }
        signal.addEventListener("abort", () => resolve(null), { once: true });
      });
    },
  } as unknown as ToolRpc;

  const traces: Array<{ type: string; data: Record<string, unknown> }> = [];
  const session = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, models, 100, null, rpc);
  session.activeGoal = "用 Python 写一个快速排序";
  session.activeGoalPage = article;
  session.runTrace = { record: (type, data) => { traces.push({ type, data }); } };

  const observation = await session.readUserPageForPrompt(article, "task");
  assert.equal(observation, null);
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal.aborted));
  assert.ok(traces.some(item => item.type === "pre_observation" && item.data.chars === 0 && item.data.omitted === "scope_none"));
});

test("索引站独立提问经 scope=none 丢弃索引；与页面相关或分类超时时保留页面正文并立即中止后台分类请求", async t => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");

  const indexModels: ModelPort = {
    ...makeModels(),
    fastModel: () => fastAuxModel,
    completeSimple: async () => assistantReply('{"scope":"none"}'),
  };
  const indexRpc = {
    drainTabActivity: () => null,
    call: async () => ({ ...repo, text: "repo readme", totalChars: 11, sitePreview: "Repository Index" }),
  } as unknown as ToolRpc;
  const indexTraces: Array<{ type: string; data: Record<string, unknown> }> = [];
  const indexSession = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, indexModels, 100, null, indexRpc);
  indexSession.activeGoal = "写一个二分查找";
  indexSession.activeGoalPage = repo;
  indexSession.runTrace = { record: (type, data) => { indexTraces.push({ type, data }); } };
  assert.equal(await indexSession.readInitialPage(repo, true), null);
  assert.ok(indexTraces.some(item => item.type === "pre_observation" && item.data.chars === 0 && item.data.omitted === "scope_none"));

  const localModels: ModelPort = {
    ...makeModels(),
    fastModel: () => fastAuxModel,
    completeSimple: async () => assistantReply('{"scope":"local"}'),
  };
  const articleRpc = {
    drainTabActivity: () => null,
    call: async (name: string) => name === "page_text"
      ? { ...article, text: body17k, totalChars: body17k.length }
      : { ...article, text: "heading Guide" },
  } as unknown as ToolRpc;
  const localSession = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, localModels, 100, null, articleRpc);
  localSession.activeGoal = "这一页的作者是谁？";
  localSession.activeGoalPage = article;
  const localObs = await localSession.readUserPageForPrompt(article, "task");
  assert.ok(localObs && localObs.includes("AAAA"));

  const selectedObs = await localSession.readUserPageForPrompt({ ...article, selection: { text: "selected snippet" } }, "task");
  assert.ok(selectedObs);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let slowScopeSignal: AbortSignal | undefined;
  const slowModels: ModelPort = {
    ...makeModels(),
    fastModel: () => fastAuxModel,
    completeSimple: async (_model, _ctx, options) => {
      slowScopeSignal = options?.signal;
      return await new Promise<AssistantMessage>((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve(errorReply(fastAuxModel, "aborted")), { once: true });
      });
    },
  };
  const slowSession = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, slowModels, 100, null, articleRpc);
  slowSession.activeGoal = "查一下这个配置项";
  slowSession.activeGoalPage = article;
  const pending = slowSession.readUserPageForPrompt(article, "task");
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(2_500);
  const timedOutObs = await pending;
  assert.ok(timedOutObs && timedOutObs.includes("AAAA"), "分类器超时时按有界等待放行页面观察，不空等 15 秒");
  assert.equal(slowScopeSignal?.aborted, true, "超时放行后必须立即中止后台 pageReadScope 请求，避免继续占用并发槽位");
});

test("无独立快速模型或共享单并发服务商时，短页面与索引站不额外触发 pageReadScope，超长页与纯算术仍正常生效", async () => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const kimiMain = makeModel("kimi-coding", "k3.2-flash");
  const kimiFast = makeModel("kimi-coding", "k3.2-mini");

  for (const [label, mainModel, fastModel] of [
    ["无 fastModel（含熔断回退）", kimiMain, () => undefined],
    ["同单并发 kimi-coding 服务商", kimiMain, () => kimiFast],
    ["fastModel 与主模型完全相同", fixtureModel, () => fixtureModel],
  ] as const) {
    let scopeCalls = 0;
    const models: ModelPort = {
      ...makeModels(mainModel),
      fastModel,
      completeSimple: async () => { scopeCalls += 1; return assistantReply('{"scope":"none"}'); },
    };
    const shortRpc = {
      drainTabActivity: () => null,
      call: async (name: string) => name === "page_text"
        ? { ...article, text: body17k, totalChars: body17k.length }
        : { ...article, text: "heading Guide" },
    } as unknown as ToolRpc;
    const session = new BrowserAgentSession(makeLoop({ model: mainModel }), null, { emit() {}, setStatus() {} }, models, 100, null, shortRpc);
    session.activeGoal = "解释一下 HTTP/3 的优势";
    session.activeGoalPage = article;
    const obs = await session.readUserPageForPrompt(article, "task");
    assert.ok(obs && obs.includes("AAAA"), `${label}: 短页应直接返回观察而不额外等主模型分类`);
    assert.equal(scopeCalls, 0, `${label}: 短页不得额外触发 pageReadScope`);

    const indexRpc = {
      drainTabActivity: () => null,
      call: async () => ({ ...repo, text: "repo readme", totalChars: 11, sitePreview: "Repository Index" }),
    } as unknown as ToolRpc;
    const indexSession = new BrowserAgentSession(makeLoop({ model: mainModel }), null, { emit() {}, setStatus() {} }, models, 100, null, indexRpc);
    indexSession.activeGoal = "解释一下 HTTP/3 的优势";
    indexSession.activeGoalPage = repo;
    const indexObs = await indexSession.readInitialPage(repo, true);
    assert.ok(indexObs && indexObs.includes("Repository Index"), `${label}: 索引页不得额外阻塞分类`);
    assert.equal(scopeCalls, 0, `${label}: 索引页不得额外触发 pageReadScope`);

    indexSession.activeGoal = "37 * 48 = ?";
    assert.equal(await indexSession.readInitialPage(repo, true), null, `${label}: 纯算术零模型快路径仍照常生效`);
    assert.equal(scopeCalls, 0);

    const longRpc = {
      drainTabActivity: () => null,
      call: async (name: string) => name === "page_text"
        ? { ...article, text: body17k, totalChars: 60_000 }
        : { ...article, text: "heading Long" },
    } as unknown as ToolRpc;
    const longSession = new BrowserAgentSession(makeLoop({ model: mainModel }), null, { emit() {}, setStatus() {} }, models, 100, null, longRpc);
    longSession.activeGoal = "解释一下 HTTP/3 的优势";
    longSession.activeGoalPage = article;
    assert.equal(await longSession.readUserPageForPrompt(article, "task"), null, `${label}: 超长不完整页面仍保留原有按需 pageReadScope`);
    assert.equal(scopeCalls, 1);
  }
});

test("answerReading 尊重熔断后的 fastModel() 且按 fast -> main -> backup 顺序回退，不对永久鉴权错误重复重试", async () => {
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const fast = makeModel("inception", "mercury-3");
  const main = makeModel("openai-codex", "gpt-6-luna");
  const backup = makeModel("anthropic", "claude-backup");

  const runCase = async (config: {
    fastModel: () => Model<Api> | undefined;
    backupModel: () => Model<Api> | undefined;
    mainModel: Model<Api>;
    respond: (model: Model<Api>) => ReturnType<typeof makeStream>;
  }) => {
    const called: string[] = [];
    const models: ModelPort = {
      ...makeModels(config.mainModel),
      fastModel: config.fastModel,
      backupModel: config.backupModel,
      streamSimple: ((model: Model<Api>) => {
        called.push(`${model.provider}/${model.id}`);
        return config.respond(model);
      }) as unknown as ModelPort["streamSimple"],
    };
    const session = new BrowserAgentSession(makeLoop({ model: config.mainModel }), null, { emit() {}, setStatus() {} }, models, 100, null, null);
    let reply: string | undefined;
    let thrown: unknown;
    try {
      reply = await session.answerReading(sampleTranscript, new AbortController().signal, () => {}, "req-1");
    } catch (error) {
      thrown = error;
    }
    return { called, reply, thrown };
  };

  const tripped = await runCase({
    fastModel: () => undefined,
    backupModel: () => backup,
    mainModel: main,
    respond: model => makeStream(okReply(model, "主模型直接回复"), ["主模型直接回复"]),
  });
  assert.deepEqual(tripped.called, ["openai-codex/gpt-6-luna"]);
  assert.equal(tripped.reply, "主模型直接回复");

  const transientChain = await runCase({
    fastModel: () => fast,
    backupModel: () => backup,
    mainModel: main,
    respond: model => model.id === backup.id
      ? makeStream(okReply(model, "备用兜底回复"), ["备用兜底回复"])
      : makeStream(errorReply(model, "503 Service Unavailable")),
  });
  assert.deepEqual(transientChain.called, ["inception/mercury-3", "openai-codex/gpt-6-luna", "anthropic/claude-backup"]);
  assert.equal(transientChain.reply, "备用兜底回复");

  const fastAuthToMain = await runCase({
    fastModel: () => fast,
    backupModel: () => backup,
    mainModel: main,
    respond: model => model.id === fast.id
      ? makeStream(errorReply(model, "HTTP 401 Unauthorized: invalid API key"))
      : makeStream(okReply(model, "主模型接管"), ["主模型接管"]),
  });
  assert.deepEqual(fastAuthToMain.called, ["inception/mercury-3", "openai-codex/gpt-6-luna"]);
  assert.equal(fastAuthToMain.reply, "主模型接管");

  const sameModelAuth = await runCase({
    fastModel: () => main,
    backupModel: () => backup,
    mainModel: main,
    respond: model => makeStream(errorReply(model, "HTTP 401 Unauthorized: invalid API key")),
  });
  assert.deepEqual(sameModelAuth.called, ["openai-codex/gpt-6-luna"]);
  assert.ok(sameModelAuth.thrown instanceof Error);
  assert.equal((sameModelAuth.thrown as { failureStage?: string }).failureStage, "auth");
});
