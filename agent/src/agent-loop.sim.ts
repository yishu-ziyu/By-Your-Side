import assert from "node:assert/strict";
import { test } from "node:test";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type Model, type Models } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";
import { resetHedgeBackoff } from "./model-stream.js";

const loadFailover = () => loadBundled<typeof import("./agent-loop.js")>("agent/src/agent-loop.ts");
const loadDurable = () => loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");

const makeModel = (provider: string, id: string): Model<Api> => ({
  id,
  name: id,
  api: "openai-completions",
  provider,
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
});

const timeoutError = (model: Model<Api>, seconds = 15): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "error",
  errorMessage: `first response timeout: ${model.provider}/${model.id} sent nothing within ${seconds} s`,
  timestamp: Date.now(),
});

const okReply = (model: Model<Api>, text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "stop",
  timestamp: Date.now(),
});

function makeScriptedLoop(
  initialModel: Model<Api>,
  onTurn: (model: Model<Api>) => { reply: AssistantMessage; waitMs?: number },
) {
  let listener: ((event: unknown) => void) | undefined;
  const retryGates: Array<{ model: string; allowed: boolean }> = [];
  const calls: Array<{ model: string; kind: "prompt" | "continue" | "retry"; waitMs: number }> = [];
  const entries: Array<{ customType: string; data: unknown }> = [];

  const inner = {
    model: initialModel,
    isStreaming: false,
    sessionId: "s-sim",
    systemPrompt: "sys",
    retryGate: undefined as ((message: AssistantMessage) => boolean) | undefined,
    agent: {
      state: { messages: [] as unknown[], tools: [] as unknown[] },
      continue: async () => { runAttempt("continue"); },
      waitForIdle: async () => {},
    },
    sessionManager: {
      appendCustomEntry: (customType: string, data?: unknown) => {
        entries.push({ customType, data });
        return `e-${entries.length}`;
      },
      getBranch: () => [],
    },
    subscribe: (fn: (event: unknown) => void) => { listener = fn; return () => {}; },
    prompt: async (text: string) => {
      inner.agent.state.messages.push({ role: "user", content: text, timestamp: Date.now() });
      runAttempt("prompt");
    },
    setModel: async (next: Model<Api>) => { inner.model = next; },
    abort: async () => {},
    dispose: () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    getActiveToolNames: () => [],
    getToolDefinition: () => undefined,
    setActiveToolsByName: () => {},
    sendCustomMessage: async () => {},
    steer: async () => "queued" as const,
  };

  function runAttempt(kind: "prompt" | "continue") {
    let attemptKind: "prompt" | "continue" | "retry" = kind;
    for (let tries = 0; tries < 2; tries += 1) {
      const { reply, waitMs = 0 } = onTurn(inner.model);
      calls.push({ model: `${inner.model.provider}/${inner.model.id}`, kind: attemptKind, waitMs });
      inner.agent.state.messages.push(reply);
      if (reply.stopReason === "error" && tries === 0) {
        const allowed = inner.retryGate ? inner.retryGate(reply) : true;
        retryGates.push({ model: `${inner.model.provider}/${inner.model.id}`, allowed });
        if (allowed) {
          inner.agent.state.messages.pop();
          attemptKind = "retry";
          continue;
        }
      }
      listener?.({ type: "agent_end", messages: [...inner.agent.state.messages], willRetry: false });
      return;
    }
  }

  return { inner, calls, retryGates, entries };
}

function makePort(allModels: readonly Model<Api>[], backups: readonly Model<Api>[]): ModelPort {
  const map = new Map(allModels.map(m => [`${m.provider}/${m.id}`, m]));
  return {
    getModel: (provider: string, id: string) => map.get(`${provider}/${id}`) as never,
    getAvailable: async (provider?: string) => (provider ? allModels.filter(m => m.provider === provider) : [...allModels]) as never,
    backupModels: () => backups,
    backupModel: () => backups[0],
    streamSimple: () => { throw new Error("unused"); },
    completeSimple: async () => { throw new Error("unused"); },
  };
}

function makeDurablePort(
  allModels: readonly Model<Api>[],
  backups: readonly Model<Api>[],
  streamSimple: Models["streamSimple"],
): ModelPort {
  const map = new Map(allModels.map(m => [`${m.provider}/${m.id}`, m]));
  const pi = {
    getModel: (provider: string, id: string) => map.get(`${provider}/${id}`),
    streamSimple,
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: (provider?: string) => provider ? allModels.filter(m => m.provider === provider) : [...allModels],
  } as unknown as Models;
  return {
    pi,
    getModel: pi.getModel,
    getAvailable: async (provider?: string) => pi.getAvailable(provider),
    backupModels: () => backups,
    backupModel: () => backups[0],
    streamSimple,
    completeSimple: pi.completeSimple,
  };
}

test("备用模型缺失或切换失败时只交付一次原错误，不在原模型上继续", async () => {
  const { withModelFailover: bundledFailover } = await loadBundled<typeof import("./agent-loop.js")>("agent/src/agent-loop.ts");
  for (const available of [true, false]) {
    const failure = { role: "assistant", stopReason: "error", errorMessage: "failed to fetch", content: [] };
    let listener!: (event: unknown) => void;
    let continued = 0;
    const inner = {
      model: { provider: "first", id: "one", contextWindow: 1000 },
      agent: { state: { messages: [failure] }, continue: async () => continued++ },
      subscribe: (fn: typeof listener) => { listener = fn; return () => {}; },
      prompt: async () => listener({ type: "agent_end", messages: [failure] }),
      setModel: async () => { throw new Error("unavailable"); },
    };
    const backup = { provider: "second", id: "two" };
    const models = { getModel: () => backup, getAvailable: async () => available ? [backup] : [] };
    const loop = bundledFailover(inner as unknown as AgentLoop, models as unknown as ModelPort, "second/two", () => {});
    const events: string[] = [];
    loop.subscribe(event => { events.push(event.type); });
    await loop.prompt("ask");
    assert.equal(continued, 0);
    assert.equal(inner.agent.state.messages[0], failure);
    assert.equal(events.filter(type => type === "agent_end").length, 1);
  }
});

test("主模型和单备用均超时：禁止对失联备用二次自动重试，连续 2 次超时后冷却 10 分钟并跨任务跳过，期满恢复试探", async (t) => {
  const { BACKUP_COOLDOWN_MS, backupHealthState, isBackupCoolingDown, resetBackupHealth, withModelFailover } = await loadFailover();
  resetBackupHealth();
  t.mock.timers.enable({ apis: ["Date"] });
  const primary = makeModel("openai-codex", "gpt-primary");
  const backup = makeModel("minimax-cn", "MiniMax-M4");
  const backupKey = "minimax-cn/MiniMax-M4";
  const primaryKey = "openai-codex/gpt-primary";
  let backupHealthy = false;
  const backupCalls: number[] = [];
  const switches: Array<{ from: string; to: string; reason: string }> = [];
  const timeline: string[] = [];

  const runTask = async (taskIndex: number) => {
    const { inner, calls, retryGates } = makeScriptedLoop(primary, (model) => {
      if (model.id === primary.id) return { reply: timeoutError(model, 15), waitMs: 15_000 };
      backupCalls.push(taskIndex);
      return backupHealthy ? { reply: okReply(model, `task-${taskIndex}-ok`), waitMs: 200 } : { reply: timeoutError(model, 15), waitMs: 15_000 };
    });
    const port = makePort([primary, backup], [backup]);
    const loop = withModelFailover(inner as unknown as AgentLoop, port, undefined, (from, to, reason) => {
      switches.push({ from, to, reason });
      timeline.push(`switch:${reason}:${from}->${to}`);
    });
    loop.subscribe(event => { if (event.type === "agent_end") timeline.push(`agent_end:${taskIndex}`); });
    await loop.prompt(`task-${taskIndex}`);
    return { inner, calls, retryGates };
  };

  // WHY: 任务 1 与任务 2 使用独立会话实例，验证跨任务滚动健康窗口。
  const t1 = await runTask(1);
  assert.equal(t1.calls.filter(c => c.model === backupKey).length, 1, "切到失联备用后绝不得二次自动重试");
  assert.equal(t1.retryGates.find(g => g.model === backupKey)?.allowed, false, "备用模型 retryGate 必须为 false");
  assert.equal(t1.inner.model.id, primary.id, "备用失败后应立即还原主模型，不粘滞死备用 5 分钟");
  assert.deepEqual(timeline.slice(0, 3), [
    `switch:fallback:${primaryKey}->${backupKey}`,
    "agent_end:1",
    `switch:restore:${backupKey}->${primaryKey}`,
  ], "主备双败后应先发出错误 agent_end，再通过 onSwitch(restore) 同步还原侧栏主模型状态");
  assert.equal(backupHealthState(backupKey)?.consecutiveFailures, 1);
  assert.equal(isBackupCoolingDown(backupKey), false);

  const t2 = await runTask(2);
  assert.equal(t2.calls.filter(c => c.model === backupKey).length, 1, "第二次切换仍不得对失联备用二次重试");
  assert.equal(backupHealthState(backupKey)?.consecutiveFailures, 2);
  assert.equal(isBackupCoolingDown(backupKey), true, "连续 2 次首响应超时后应进入 10 分钟冷却期");

  // WHY: 冷却期内连续 3 个新任务均应直接跳过失联备用，0 次空等。
  for (const offsetMs of [60_000, 180_000, 300_000]) {
    t.mock.timers.tick(offsetMs);
    const skipped = await runTask(offsetMs);
    assert.equal(skipped.calls.filter(c => c.model === backupKey).length, 0, "冷却期内不得再次切向失联备用");
  }
  assert.deepEqual(backupCalls, [1, 2], "5 个任务里失联备用只被尝试前 2 次");

  // WHY: 满 10 分钟后自动恢复试探；若试探仍失败立即重新冷却，若成功则清零健康记录。
  t.mock.timers.tick(BACKUP_COOLDOWN_MS - 540_000 + 1_000);
  assert.equal(isBackupCoolingDown(backupKey), false);
  await runTask(6);
  assert.equal(backupCalls.at(-1), 6, "10 分钟期满后应自动恢复试探");
  assert.equal(isBackupCoolingDown(backupKey), true, "恢复试探再次超时应立刻重新进入 10 分钟冷却");

  t.mock.timers.tick(BACKUP_COOLDOWN_MS + 1_000);
  backupHealthy = true;
  const recovered = await runTask(7);
  assert.equal(recovered.inner.model.id, backup.id, "恢复试探成功后停留在已恢复的备用模型");
  assert.equal(backupHealthState(backupKey), undefined, "成功后应清空健康失败计数");
  assert.equal(switches.filter(s => s.reason === "fallback" && s.to === backupKey).length, 4);
  assert.equal(switches.filter(s => s.reason === "restore" && s.from === backupKey && s.to === primaryKey).length, 3, "3 次备用失败均应触发 restore 通知还原侧栏状态");
  resetBackupHealth();
});

test("多备用链：主模型与第一备用均无响应时跳过冷却备用直达第二备用，总切换等待缩短 >60%，全冷却保留最后一个保底不死锁", async (t) => {
  const { isBackupCoolingDown, resetBackupHealth, withModelFailover } = await loadFailover();
  resetBackupHealth();
  t.mock.timers.enable({ apis: ["Date"] });
  const primary = makeModel("openai-codex", "gpt-primary");
  const deadBackup = makeModel("minimax-cn", "MiniMax-M4");
  const healthyBackup = makeModel("stepfun", "step-3.7-flash");

  let totalSwitchWaitMs = 0;
  let deadBackupAttempts = 0;
  let healthyAnswers = 0;
  const deadBackupRetries: boolean[] = [];

  for (let i = 1; i <= 5; i += 1) {
    t.mock.timers.tick(30_000);
    const { inner, calls, retryGates } = makeScriptedLoop(primary, (model) => {
      if (model.id === primary.id) return { reply: timeoutError(model, 15), waitMs: 15_000 };
      if (model.id === deadBackup.id) {
        deadBackupAttempts += 1;
        return { reply: timeoutError(model, 15), waitMs: 15_000 };
      }
      healthyAnswers += 1;
      return { reply: okReply(model, `answer-${i}`), waitMs: 100 };
    });
    const port = makePort([primary, deadBackup, healthyBackup], [deadBackup, healthyBackup]);
    const loop = withModelFailover(inner as unknown as AgentLoop, port, undefined, () => {});
    await loop.prompt(`q-${i}`);
    for (const c of calls) if (c.model !== "openai-codex/gpt-primary") totalSwitchWaitMs += c.waitMs;
    for (const g of retryGates) if (g.model === "minimax-cn/MiniMax-M4") deadBackupRetries.push(g.allowed);
  }

  // WHY: 旧逻辑每轮切向失联第一备用并触发 1 次自动重试，5 轮切换等待 = 5 * (15s + 15s) = 150s。
  const baselineSwitchWaitMs = 5 * (15_000 + 15_000);
  const reductionRatio = (baselineSwitchWaitMs - totalSwitchWaitMs) / baselineSwitchWaitMs;
  assert.equal(deadBackupAttempts, 2, "第一备用连续 2 次超时后第 3~5 轮全部跳过");
  assert.deepEqual(deadBackupRetries, [false, false], "失联备用绝不触发二次自动重试");
  assert.equal(healthyAnswers, 5, "全部 5 轮均通过第二备用成功完成");
  assert.ok(reductionRatio > 0.6, `总切换等待缩短比例 ${(reductionRatio * 100).toFixed(1)}% 必须 > 60%`);

  // WHY: 验证所有备用候选都进入冷却时，保留最后一个候选保底试探不死锁且不二次重试。
  const portAll = makePort([primary, deadBackup, healthyBackup], [deadBackup, healthyBackup]);
  for (let i = 0; i < 2; i += 1) {
    const { inner } = makeScriptedLoop(primary, (model) => ({ reply: timeoutError(model, 15), waitMs: 15_000 }));
    const loop = withModelFailover(inner as unknown as AgentLoop, portAll, undefined, () => {});
    await loop.prompt(`cool-b2-${i}`);
  }
  assert.equal(isBackupCoolingDown("minimax-cn/MiniMax-M4"), true);
  assert.equal(isBackupCoolingDown("stepfun/step-3.7-flash"), true);

  const triedOnAllCooled: string[] = [];
  const { inner: lastInner, calls: lastCalls, retryGates: lastGates } = makeScriptedLoop(primary, (model) => {
    triedOnAllCooled.push(`${model.provider}/${model.id}`);
    return { reply: timeoutError(model, 15), waitMs: 15_000 };
  });
  const lastLoop = withModelFailover(lastInner as unknown as AgentLoop, portAll, undefined, () => {});
  await lastLoop.prompt("all-cooled-check");
  assert.deepEqual(triedOnAllCooled, ["openai-codex/gpt-primary", "stepfun/step-3.7-flash"], "全部冷却时跳过第一备用，仅保留最后一个保底尝试不死锁");
  assert.equal(lastCalls.filter(c => c.model === "stepfun/step-3.7-flash").length, 1, "保底尝试也不得触发二次自动重试");
  assert.equal(lastGates.find(g => g.model === "stepfun/step-3.7-flash")?.allowed, false);
  assert.equal(lastInner.model.id, primary.id, "保底也失败后还原主模型");
  resetBackupHealth();
});

test("粘滞 5 分钟内备用已在其他任务冷却时，下轮立即切回主模型；且在粘滞备用上失败不触发二次重试", async (t) => {
  const { isBackupCoolingDown, resetBackupHealth, withModelFailover } = await loadFailover();
  resetBackupHealth();
  t.mock.timers.enable({ apis: ["Date"] });
  const primary = makeModel("openai-codex", "gpt-primary");
  const backup = makeModel("minimax-cn", "MiniMax-M4");
  const switches: Array<{ from: string; to: string; reason: string }> = [];
  let primaryFails = true;
  let backupFails = false;

  const { inner, calls, retryGates } = makeScriptedLoop(primary, (model) => {
    if (model.id === primary.id) return { reply: primaryFails ? timeoutError(model, 15) : okReply(model, "primary-ok") };
    return { reply: backupFails ? timeoutError(model, 15) : okReply(model, "backup-ok") };
  });
  const port = makePort([primary, backup], [backup]);
  const loop = withModelFailover(inner as unknown as AgentLoop, port, undefined, (from, to, reason) => {
    switches.push({ from, to, reason });
  });

  await loop.prompt("turn-1");
  assert.equal(inner.model.id, backup.id, "第 1 轮切到备用并成功");

  // WHY: 第 2 轮尚在 5 分钟内但备用突然超时，不得自动重试备用，且随后还原主模型。
  t.mock.timers.tick(30_000);
  backupFails = true;
  await loop.prompt("turn-2");
  assert.equal(calls.filter(c => c.model === "minimax-cn/MiniMax-M4").length, 2, "粘滞备用失败时不得二次自动重试");
  assert.equal(retryGates.at(-1)?.allowed, false);
  assert.equal(inner.model.id, primary.id, "粘滞备用失败后还原主模型");
  assert.deepEqual(switches.at(-1), { from: "minimax-cn/MiniMax-M4", to: "openai-codex/gpt-primary", reason: "restore" }, "粘滞备用失败还原时同步触发 restore 通知");

  // WHY: 再次成功切到备用后，另一任务使该备用进入冷却，本会话下次发问即使不满 5 分钟也立刻切回主模型。
  backupFails = false;
  await loop.prompt("turn-3");
  assert.equal(inner.model.id, backup.id);
  const { inner: otherInner } = makeScriptedLoop(primary, (model) => ({ reply: timeoutError(model, 15) }));
  const otherLoop = withModelFailover(otherInner as unknown as AgentLoop, port, undefined, () => {});
  await otherLoop.prompt("other-1");
  await otherLoop.prompt("other-2");
  assert.equal(isBackupCoolingDown("minimax-cn/MiniMax-M4"), true);

  t.mock.timers.tick(30_000);
  primaryFails = false;
  await loop.prompt("turn-4");
  assert.equal(inner.model.id, primary.id, "备用跨任务冷却后应提前切回主模型");
  assert.equal(switches.at(-1)?.reason, "restore");
  resetBackupHealth();
});

test("真实 DurableAgentLoop 端到端：主备双超时不触发 auto_retry，切模型完整保留已读页面证据且不重跑已完成工具", async (t) => {
  const { backupHealthState, resetBackupHealth, withModelFailover } = await loadFailover();
  const { DurableAgentLoop } = await loadDurable();
  resetBackupHealth();
  resetHedgeBackoff();
  const primary = makeModel("custom-primary", "p1");
  const deadBackup = makeModel("custom-dead", "b1");
  const goodBackup = makeModel("custom-good", "b2");

  // WHY: 第一段用假时钟验证真实 DurableAgentLoop + withModelFailover 在主备双超时下零 auto_retry。
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const requestModels: string[] = [];
  const autoRetries: unknown[] = [];
  const deadSwitches: string[] = [];
  const deadPort = makeDurablePort([primary, deadBackup], [deadBackup], (model) => {
    requestModels.push(`${model.provider}/${model.id}`);
    return createAssistantMessageEventStream();
  });
  const durableDead = await DurableAgentLoop.open({
    models: deadPort,
    model: primary,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    firstEventTimeoutMs: 15_000,
  });
  const wrappedDead = withModelFailover(durableDead, deadPort, undefined, (from, to, reason) => {
    deadSwitches.push(`${from}->${to}:${reason}`);
  });
  wrappedDead.subscribe(event => { if (event.type === "auto_retry_start") autoRetries.push(event); });

  const deadRun = wrappedDead.prompt("测试双超时不重试");
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(15_000);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  await deadRun;
  const primaryStreamCalls = requestModels.filter(m => m === "custom-primary/p1").length;
  const deadBackupStreamCalls = requestModels.filter(m => m === "custom-dead/b1").length;
  assert.deepEqual(deadSwitches, [
    "custom-primary/p1->custom-dead/b1:fallback",
    "custom-dead/b1->custom-primary/p1:restore",
  ], "主模型超时后切换至备用，备用双败后自动 restore 通知还原主模型");
  assert.equal(primaryStreamCalls, 2, "主模型仅执行单轮调用（主请求 + 1 次对冲），不原地重试");
  assert.equal(deadBackupStreamCalls, 2, "失联备用仅执行单轮调用（主请求 + 1 次对冲），绝不触发二次自动重试");
  assert.equal(autoRetries.length, 0, "切到失联备用后 DurableAgentLoop 不得触发 auto_retry_start");
  assert.equal(backupHealthState("custom-dead/b1")?.consecutiveFailures, 1, "失联备用超时后应记入健康窗口");
  assert.equal(wrappedDead.model?.id, primary.id, "失联备用失败后自动还原主模型");
  wrappedDead.dispose();
  t.mock.timers.reset();

  // WHY: 第二段验证主模型已读取页面并执行完工具后在第 2 步超时，切换至好备用时完整保留页面证据且工具只执行 1 次。
  resetBackupHealth();
  resetHedgeBackoff();
  let toolExecutions = 0;
  let backupSeenMessages = "";
  let primaryCalls = 0;
  const readPageTool: ToolDefinition = {
    name: "read_page",
    label: "读取页面",
    description: "读取页面关键内容",
    parameters: { type: "object", properties: { section: { type: "string" } }, required: ["section"] } as never,
    execute: async () => {
      toolExecutions += 1;
      return {
        content: [{ type: "text", text: "【已读页面证据】会员年费 ¥299，支持 7 天无理由退款。" }],
        details: {},
      };
    },
  };

  const evidencePort = makeDurablePort([primary, goodBackup], [goodBackup], (model, context) => {
    const stream = createAssistantMessageEventStream();
    if (model.id === primary.id) {
      primaryCalls += 1;
      if (primaryCalls === 1) {
        const msg: AssistantMessage = {
          ...okReply(model, ""),
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "call-read-1", name: "read_page", arguments: { section: "pricing" } }],
        };
        queueMicrotask(() => {
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        });
      } else {
        queueMicrotask(() => {
          stream.push({ type: "error", reason: "error", error: timeoutError(model, 15) });
          stream.end();
        });
      }
      return stream;
    }
    backupSeenMessages = JSON.stringify(context.messages);
    const finalMsg = okReply(model, "根据已读页面，会员年费为 ¥299，支持 7 天无理由退款。");
    queueMicrotask(() => {
      stream.push({ type: "start", partial: finalMsg });
      stream.push({ type: "text_delta", contentIndex: 0, delta: "根据已读页面，会员年费为 ¥299，支持 7 天无理由退款。", partial: finalMsg });
      stream.push({ type: "done", reason: "stop", message: finalMsg });
      stream.end();
    });
    return stream;
  });

  const durableEvidence = await DurableAgentLoop.open({
    models: evidencePort,
    model: primary,
    tools: [readPageTool],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [
      (pi) => {
        pi.on("before_agent_start", async () => ({
          message: { customType: "page-pre-read", content: "<page-content>页面标题：年度会员方案</page-content>", display: false },
        }));
      },
    ],
    firstEventTimeoutMs: 15_000,
  });
  const switched: string[] = [];
  const wrappedEvidence = withModelFailover(durableEvidence, evidencePort, undefined, (from, to, reason) => {
    switched.push(`${from}->${to}:${reason}`);
  });

  let finalText = "";
  wrappedEvidence.subscribe(event => {
    if (event.type === "agent_end") {
      const last = event.messages.at(-1);
      if (last?.role === "assistant") {
        finalText = last.content.map(p => (p.type === "text" ? p.text : "")).join("");
      }
    }
  });

  await wrappedEvidence.prompt("总结页面里的会员价格和退款条款");
  assert.equal(toolExecutions, 1, "切到备用模型续做时，已完成工具动作不得重复执行");
  assert.match(backupSeenMessages, /年度会员方案/, "备用模型必须完整看到本轮预读页面证据");
  assert.match(backupSeenMessages, /会员年费 ¥299，支持 7 天无理由退款/, "备用模型必须完整看到已完成工具的读取结果");
  assert.match(finalText, /¥299/);
  assert.deepEqual(switched, ["custom-primary/p1->custom-good/b2:fallback"]);
  wrappedEvidence.dispose();
  resetBackupHealth();
  resetHedgeBackoff();
});
