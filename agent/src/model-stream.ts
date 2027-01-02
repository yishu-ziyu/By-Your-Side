import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { harnessFlag } from "../../shared/harness-flags.js";
import { firstEventTimeout, hedgeAfter } from "../../shared/model-capabilities.js";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type Model, type ModelThinkingLevel, type StreamOptions } from "@earendil-works/pi-ai";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ModelPort, ModelQueueOptions } from "./agent-loop.js";
import type { ContextFitRecord } from "./context-fit.js";
import type { ModelRequestObservation } from "./model-request-trace.js";
import { observedHistory, type ToolMode, type TurnFault } from "./tool-turn.js";
import type { PiSessionPersistence } from "./pi-session-persistence.js";
import { MODEL_FIRST_EVENT_MS, MODEL_HEDGE_MS, MODEL_STALL_AFTER_START_MS, MODEL_STALL_MID_STREAM_MS, MODEL_STREAM_PROGRESS } from "../../shared/timeouts.js";
import { makeAbortReason, parseAbortReason, type ModelAbortReason } from "../../shared/run-trace-core.js";

export interface AgentLoopOptions {
  models: ModelPort;
  model: Model<Api>;
  tools: readonly ToolDefinition[];
  systemPrompt: string;
  appendPrompt: () => string[];
  cwd: string;
  extensionFactories: readonly ExtensionFactory[];
  sessionId?: string;
  persistence?: PiSessionPersistence;
  messages?: AgentMessage[];
  retry?: { maxRetries: number; baseDelayMs: number };
  firstEventTimeoutMs?: number;
  onHookError?: (event: string, message: string) => void;
  onModelRequest?: (request: ModelRequestObservation) => void;
  onModelResponse?: (status: number) => void;
  onToolTurnFault?: (fault: { reason: TurnFault; retry: boolean }) => void;
  pendingTextRoute?: () => Promise<void> | undefined;
  onModelHedge?: (record: ModelHedgeRecord) => void;
  onContextFit?: (record: ContextFitRecord) => void;
  effort?: (model: Model<Api>) => ModelThinkingLevel;
}

const RUNAWAY_TOOL_ARGS_BLANKS = 512;

type MainStream = (model: Model<Api>, context: Parameters<StreamFn>[1], options?: Parameters<StreamFn>[2], mode?: ToolMode) => AssistantMessageEventStream;

export function streamThrough(models: ModelPort, observe: (context: Parameters<StreamFn>[1]) => void, observeResponse: ((status: number) => void) | undefined, effort: ((model: Model<Api>) => ModelThinkingLevel) | undefined, firstEventTimeoutMs: number | undefined, onCut: (cut: () => boolean, live: boolean) => void, onHedge: ((record: ModelHedgeRecord) => void) | undefined, pendingTextRoute?: AgentLoopOptions['pendingTextRoute']): MainStream {
  return (model, context, streamOptions, mode = "auto") => {
    observe(context);
    const level = effort?.(model);
    const options = level === undefined ? streamOptions : { ...streamOptions, reasoning: level === "off" ? undefined : level };

    const withActivity = (activity: (progress: boolean) => void): StreamOptions["onProviderStreamEvent"] => async (event, eventModel) => {
      activity(event === MODEL_STREAM_PROGRESS);
      await options?.onProviderStreamEvent?.(event, eventModel);
    };

    const withResponse = (observed: boolean): StreamOptions["onResponse"] => async (response, responseModel) => {
      if (observed) try { observeResponse?.(response.status); } catch {  }
      await options?.onResponse?.(response, responseModel);
    };

    // WHY: 格式错误只给原模型一次纠正机会。保留工具声明及其权限检查，不重放正文中的参数；推理模型保留原生 tool_calls 与思考字段以免清空前缀缓存。
    const choice = mode !== "auto" && model.api === "openai-completions" ? {
      toolChoice: mode === "repair" ? "required" : "auto",
      ...(model.reasoning ? {} : {
        onPayload: async (payload: unknown, selected: Model<Api>) => observedHistory(await options?.onPayload?.(payload, selected) ?? payload),
      }),
    } : {};
    const providerCongested = () => (activeStreamsByProvider.get(model.provider) ?? 0) > 1 || models.isProviderBusy?.(model.provider) === true;
    const initialCongested = (activeStreamsByProvider.get(model.provider) ?? 0) > 0 || models.isProviderBusy?.(model.provider) === true;
    // WHY: skip traversing messages and JSON.stringify-ing tool arguments when hedging is disabled, congested, or cooling down.
    const now = Date.now();
    const mayHedge = mode === "auto" && !initialCongested && canHedgeModelNow(model, now);
    const delayMs = mayHedge ? hedgeDelay(model, { contextChars: estimateContextChars(context, HEDGE_MAX_CONTEXT_CHARS + 1), queueCongested: false, now }) : 0;
    return withFirstEventDeadline(model, options?.signal, firstEventTimeoutMs ?? firstEventTimeout(model) ?? MODEL_FIRST_EVENT_MS, delayMs, (signal, activity, hedge, onQueued) => models.streamSimple(model as never, context as never, { ...options, ...choice, job: hedge ? "main_hedge" : "main", signal, onProviderStreamEvent: withActivity(activity), onResponse: withResponse(!hedge), ...(onQueued ? { onQueued } : {}) } as never), onCut, onHedge, pendingTextRoute, providerCongested);
  };
}

export const HEDGE_MAX_CONTEXT_CHARS = 64_000;
export const HEDGE_DOUBLE_FAIL_BASE_MS = 60_000;
export const HEDGE_DOUBLE_FAIL_MAX_MS = 16 * 60_000;
const HEDGE_PATIENT_MS = 10_000;
const HEDGE_WASTED_BEFORE_PATIENT = 3;
const IMAGE_CONTEXT_CHARS = 2_000;

export interface HedgeBackoffState {
  wasted: number;
  doubleFailures: number;
  cooldownUntil: number;
}

export interface HedgeDelayOptions {
  contextChars?: number;
  queueCongested?: boolean;
  now?: number;
}

const hedgeBackoffs = new Map<string, HedgeBackoffState>();
const activeStreamsByProvider = new Map<string, number>();

function partChars(part: unknown): number {
  if (!part || typeof part !== "object") return 0;
  const record = part as Record<string, unknown>;
  if (record.type === "text" && typeof record.text === "string") return record.text.length;
  if (record.type === "thinking" && typeof record.thinking === "string") return record.thinking.length;
  if (record.type === "image") return IMAGE_CONTEXT_CHARS;
  if (record.type === "toolCall") {
    const nameLen = typeof record.name === "string" ? record.name.length : 0;
    if (record.arguments === undefined) return nameLen;
    try { return nameLen + JSON.stringify(record.arguments).length; } catch { return nameLen; }
  }
  return 0;
}

function messageChars(message: unknown, limit: number): number {
  if (!message || typeof message !== "object") return 0;
  const record = message as Record<string, unknown>;
  let total = 0;
  if (typeof record.content === "string") total += record.content.length;
  else if (Array.isArray(record.content)) {
    for (const part of record.content) {
      total += partChars(part);
      if (total >= limit) return total;
    }
  }
  // WHY: pi-durable 的 system 消息会同时携带已拼好的 content、原始 sections 及 60 KB 静态 toolsAdded；只按 content（无 content 时退回 sections）计一次，且不把固定工具 schema 算成超长对话。
  if (total === 0 && record.sections && typeof record.sections === "object") {
    for (const value of Object.values(record.sections as Record<string, unknown>)) {
      if (typeof value === "string") total += value.length;
      if (total >= limit) return total;
    }
  }
  return total;
}

export function estimateContextChars(context: unknown, limit = Number.POSITIVE_INFINITY): number {
  if (!context || typeof context !== "object") return 0;
  const record = context as Record<string, unknown>;
  // WHY: 静态工具 schema 序列化约 46 KB 且每轮固定复用缓存，计入上限会让所有正常短请求都误超 64 KB 而彻底关闭对冲；此处只估算提示词与动态对话消息体积。
  let total = typeof record.systemPrompt === "string" ? record.systemPrompt.length : 0;
  if (total >= limit) return total;
  if (Array.isArray(record.messages)) {
    for (const message of record.messages) {
      total += messageChars(message, limit - total);
      if (total >= limit) return total;
    }
  }
  return total;
}

function acquireProviderSlot(provider: string): () => void {
  activeStreamsByProvider.set(provider, (activeStreamsByProvider.get(provider) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeStreamsByProvider.get(provider) ?? 1) - 1;
    if (next <= 0) activeStreamsByProvider.delete(provider);
    else activeStreamsByProvider.set(provider, next);
  };
}

export function noteHedge(model: string, winner: "first" | "hedge" | "none", now = Date.now()): void {
  if (winner === "hedge") {
    hedgeBackoffs.delete(model);
    return;
  }
  const prev = hedgeBackoffs.get(model);
  if (winner === "first") {
    hedgeBackoffs.set(model, {
      wasted: (prev?.wasted ?? 0) + 1,
      doubleFailures: 0,
      cooldownUntil: 0,
    });
    return;
  }
  // WHY: 双方同时超时或失败时必须按次加倍冷却而非清空退避，避免服务异常或拥堵期间持续双发请求雪上加霜。
  const doubleFailures = (prev?.doubleFailures ?? 0) + 1;
  const cooldownMs = Math.min(HEDGE_DOUBLE_FAIL_MAX_MS, HEDGE_DOUBLE_FAIL_BASE_MS * 2 ** (doubleFailures - 1));
  hedgeBackoffs.set(model, {
    wasted: Math.max((prev?.wasted ?? 0) + 1, HEDGE_WASTED_BEFORE_PATIENT),
    doubleFailures,
    cooldownUntil: now + cooldownMs,
  });
}

function canHedgeModelNow(model: Pick<Model<Api>, "provider" | "id">, now: number): boolean {
  if (hedgeAfter(model) === 0) return false;
  const state = hedgeBackoffs.get(`${model.provider}/${model.id}`);
  return !state || state.cooldownUntil <= now;
}

export function hedgeDelay(model: Pick<Model<Api>, "provider" | "id">, options?: HedgeDelayOptions): number {
  const configured = hedgeAfter(model);
  if (configured === 0) return 0;
  if (options?.queueCongested) return 0;
  if ((options?.contextChars ?? 0) > HEDGE_MAX_CONTEXT_CHARS) return 0;
  const now = options?.now ?? Date.now();
  const state = hedgeBackoffs.get(`${model.provider}/${model.id}`);
  if (state && state.cooldownUntil > now) return 0;
  const base = configured ?? MODEL_HEDGE_MS;
  if (harnessFlag("adaptiveHedge") && (state?.wasted ?? 0) >= HEDGE_WASTED_BEFORE_PATIENT) {
    return configured !== undefined ? base + 2_000 : HEDGE_PATIENT_MS;
  }
  return base;
}

export function hedgeBackoffState(model: string): HedgeBackoffState | undefined {
  const state = hedgeBackoffs.get(model);
  return state ? { ...state } : undefined;
}

export function resetHedgeBackoff(): void {
  hedgeBackoffs.clear();
}

export type ModelHedgeRecord =
  | { type: "model_hedge"; model: string; hedgeMs: number }
  | { type: "model_hedge_winner"; model: string; winner: "first" | "hedge" | "none"; firstEventMs: number | null; hedgeError?: string };

function waitForRoute(route: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => { signal.removeEventListener("abort", done); resolve(); };
    signal.addEventListener("abort", done, { once: true });
    void route.then(done);
  });
}

function outerAbortReason(outer: AbortSignal | undefined): ModelAbortReason {
  return parseAbortReason(outer?.reason) ?? "user_cancel";
}

function withFirstEventDeadline(model: Model<Api>, outer: AbortSignal | undefined, timeoutMs: number, hedgeMs: number, start: (signal: AbortSignal, onProviderStreamEvent: (progress: boolean) => void, hedge: boolean, onQueued?: ModelQueueOptions["onQueued"]) => AssistantMessageEventStream, onCut?: (cut: () => boolean, live: boolean) => void, onHedge?: (record: ModelHedgeRecord) => void, pendingTextRoute?: AgentLoopOptions['pendingTextRoute'], isCongested?: () => boolean): AssistantMessageEventStream {
  type Attempt = { controller: AbortController; phase: "pending" | "started" | "inactive"; hedge: boolean; held: AssistantMessageEvent[] };

  const name = `${model.provider}/${model.id}`;
  const releaseSlot = acquireProviderSlot(model.provider);
  let sentAt = Date.now();
  const attempts: Attempt[] = [];
  const out = createAssistantMessageEventStream();
  let winner: Attempt | null = null;
  let wonAt: number | null = null;
  let hedgeError: string | undefined;
  let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
  let wasQueued = false;
  const acceptedMessage = `first response timeout: ${name} accepted the request but sent nothing within ${Math.round(MODEL_STALL_AFTER_START_MS / 1000)} s`;
  const idleMessage = `stream idle timeout: ${name} sent nothing for ${MODEL_STALL_MID_STREAM_MS / 1000} s mid-response`;
  let deadline = { at: sentAt + timeoutMs, message: `first response timeout: ${name} sent nothing within ${Math.round(timeoutMs / 1000)} s` };
  let hedgeDeadline: typeof deadline | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActivityAt = 0;
  let phase: "open" | "closing" | "finished" = "open";
  let releasedSource: AssistantMessage | null = null;
  let releasedHasToolCall = false;
  let releasedTexts: Array<{ index: number; text: string }> | null = null;
  const blanks = new Map<number, number>();

  const cancel = (reason: ModelAbortReason = outerAbortReason(outer)) => {
    const tagged = makeAbortReason(reason);
    for (const attempt of attempts) attempt.controller.abort(tagged);
  };
  const onOuterAbort = () => cancel(outerAbortReason(outer));

  if (!outer?.aborted) outer?.addEventListener("abort", onOuterAbort, { once: true });

  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const finish = () => {
    if (phase === "finished") return;
    phase = "finished";
    releaseSlot();
    clearTimeout(hedgeTimer);
    clearTimeout(timer);
    clearTimeout(stallTimer);
    outer?.removeEventListener("abort", onOuterAbort);
    onCut?.(cutText, false);
    out.end();

    if (attempts.length > 1) {
      const won = winner ? (winner.hedge ? "hedge" : "first") : "none";
      if (!outer?.aborted) noteHedge(name, won);

      try {
        onHedge?.({ type: "model_hedge_winner", model: name, winner: won, firstEventMs: wonAt === null ? null : wonAt - sentAt, ...(hedgeError === undefined ? {} : { hedgeError }) });
      } catch {  }
    }
  };

  const emptyMessage = (): AssistantMessage => ({
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", timestamp: Date.now(),
  });

  const fail = (errorMessage: string, reason: ModelAbortReason = "error") => {
    if (phase !== "open") return;
    phase = "closing";
    out.push({ type: "error", reason: "error", error: { ...emptyMessage(), stopReason: "error", errorMessage } });
    cancel(reason);
    finish();
  };

  const othersLive = (attempt: Attempt) => attempts.some(other => other !== attempt && other.phase !== "inactive");

  const drop = (attempt: Attempt, reason: ModelAbortReason) => {
    attempt.phase = "inactive";
    attempt.controller.abort(makeAbortReason(reason));
  };

  const arm = () => {
    const { at, message } = hedgeDeadline && hedgeDeadline.at > deadline.at ? hedgeDeadline : deadline;
    clearTimeout(timer);
    timer = setTimeout(() => fail(message, "timeout"), Math.max(0, at - Date.now()));
  };

  const scheduleStallCheck = (delayMs: number) => {
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      if (phase !== "open") return;
      const elapsed = Date.now() - lastActivityAt;
      if (elapsed < MODEL_STALL_MID_STREAM_MS) {
        scheduleStallCheck(MODEL_STALL_MID_STREAM_MS - elapsed);
        return;
      }
      fail(idleMessage, "timeout");
    }, delayMs);
  };

  // WHY: update an integer timestamp per token instead of tearing down and re-allocating a browser timeout on every streaming delta.
  const alive = () => {
    if (phase !== "open") return;
    lastActivityAt = Date.now();
    if (stallTimer === undefined) scheduleStallCheck(MODEL_STALL_MID_STREAM_MS);
  };

  const win = (attempt: Attempt) => {
    winner = attempt;
    wonAt = Date.now();
    clearTimeout(hedgeTimer);
    clearTimeout(timer);

    for (const other of attempts) if (other !== attempt) drop(other, "hedge_loser");
  };

  const launch = (hedge: boolean, onQueued?: ModelQueueOptions["onQueued"]) => {
    const attempt: Attempt = { controller: new AbortController(), phase: "pending", hedge, held: [] };

    if (outer?.aborted) attempt.controller.abort(makeAbortReason(outerAbortReason(outer)));
    attempts.push(attempt);

    const activity = (progress: boolean) => {
      if (attempt.phase === "inactive" || phase !== "open") return;
      if (winner) {
        if (winner === attempt && progress) alive();
        return;
      }
      if (!progress && attempt.phase !== "pending") return;
      attempt.phase = "started";

      const remaining = progress ? MODEL_STALL_MID_STREAM_MS : hedge ? MODEL_STALL_AFTER_START_MS : Math.min(timeoutMs, MODEL_STALL_AFTER_START_MS);
      const next = { at: Date.now() + remaining, message: progress ? idleMessage : acceptedMessage };
      if (hedge) hedgeDeadline = next;
      else deadline = next;
      arm();
    };

    let source: AssistantMessageEventStream;

    try { source = start(attempt.controller.signal, activity, hedge, onQueued); } catch (error) {
      attempt.phase = "inactive";

      if (!hedge) {
        releaseSlot();
        clearTimeout(timer);
        outer?.removeEventListener("abort", onOuterAbort);
        throw error;
      }

      hedgeError = errorText(error);

      return;
    }

    void consume(attempt, source);
  };

  const snapshotReleasedPartial = (next: AssistantMessage) => {
    releasedSource = next;
    let hasTool = false;
    for (let i = 0; i < next.content.length; i += 1) {
      if (next.content[i]!.type === "toolCall") { hasTool = true; break; }
    }
    releasedHasToolCall = hasTool;
    if (hasTool) {
      releasedTexts = null;
      return;
    }
    // WHY: save only immutable JS string references per delta instead of cloning the partial object and content array on every token; materialize the message only if cutText() actually interrupts.
    const texts: Array<{ index: number; text: string }> = [];
    for (let i = 0; i < next.content.length; i += 1) {
      const part = next.content[i]!;
      if (part.type === "text") texts.push({ index: i, text: part.text });
    }
    releasedTexts = texts;
  };

  const cutText = (): boolean => {
    if (phase !== "open" || releasedHasToolCall) return false;
    const written = !!releasedTexts?.some(item => item.text.trim());
    phase = "closing";
    let message: AssistantMessage;
    if (written && releasedSource && releasedTexts) {
      const textByIndex = new Map(releasedTexts.map(item => [item.index, item.text]));
      const keptContent = releasedSource.content
        .slice(0, Math.max(0, ...releasedTexts.map(item => item.index + 1), releasedSource.content.length))
        .filter(part => part.type !== "toolCall")
        .map((part, idx) => part.type === "text" ? { ...part, text: textByIndex.get(idx) ?? "" } : structuredClone(part));
      message = { ...releasedSource, usage: structuredClone(releasedSource.usage), content: keptContent, stopReason: "stop" };
    } else {
      message = { ...emptyMessage(), ...(releasedSource ? { usage: structuredClone(releasedSource.usage) } : {}) };
    }
    out.push({ type: "done", reason: "stop", message });
    cancel("superseded");
    finish();

    return true;
  };

  const consume = async (attempt: Attempt, source: AssistantMessageEventStream) => {
    try {
      for await (const event of source) {
        if (phase !== "open" || (winner !== attempt && attempt.phase === "inactive")) break;

        if (winner !== attempt) {
          if (event.type === "start") {
            attempt.held.push(event);
            continue;
          }

          if (event.type === "error") {
            if (attempt.hedge) hedgeError = event.error.errorMessage;
            if (othersLive(attempt)) {
              drop(attempt, "error");
              break;
            }
            // WHY: 最后一个存活请求也返回错误时不得标记为获胜，保证双败场景正确落入 winner=none 退避路径。
            phase = "closing";
            out.push(event);
            cancel("error");
            finish();
            break;
          }

          win(attempt);
        }

        // WHY: 模型可能已写完，但插话还没分派。保留截断入口，等新要求入队再决定丢弃或继续。
        let pending;
        while (!attempt.controller.signal.aborted && (pending = pendingTextRoute?.())) {
          await waitForRoute(pending, attempt.controller.signal);
        }
        if (phase !== "open") break;
        if (outer?.aborted) {
          out.push({ type: "error", reason: "aborted", error: { ...emptyMessage(), stopReason: "aborted" } });
          break;
        }
        if (attempt.held.length) for (const held of attempt.held.splice(0)) out.push(held);
        // WHY: 供应商会原地追加内容，截断时只能带上插话前已放行的部分。
        if ("partial" in event) snapshotReleasedPartial(event.partial);
        if (!("delta" in event) || event.delta.length > 0) alive();

        if (event.type === "toolcall_delta") {
          const run = /^\s*$/.test(event.delta) ? (blanks.get(event.contentIndex) ?? 0) + event.delta.length : event.delta.length - event.delta.trimEnd().length;
          blanks.set(event.contentIndex, run);

          if (run >= RUNAWAY_TOOL_ARGS_BLANKS) {
            fail(`runaway tool call: ${name} kept writing blank tool arguments`);
            break;
          }
        }

        out.push(event);
      }
    } catch (error) {
      if (winner === attempt || (!winner && !othersLive(attempt))) fail(errorText(error));
      else if (attempt.hedge && attempt.phase !== "inactive") hedgeError = errorText(error);
    } finally {
      if (attempt.hedge && !winner && hedgeDeadline !== null && phase === "open") {
        hedgeDeadline = null;
        arm();
      }

      if (winner === attempt) finish();
      else if (attempt.phase !== "inactive") {
        attempt.phase = "inactive";

        if (!winner && !othersLive(attempt)) {
          for (const held of attempt.held.splice(0)) out.push(held);
          finish();
        }
      }
    }
  };

  const canHedge = () => hedgeMs > 0 && !wasQueued && !isCongested?.();

  const begin = () => {
    if (phase !== "open") return;
    sentAt = Date.now();
    deadline = { at: sentAt + timeoutMs, message: deadline.message };
    arm();

    hedgeTimer = canHedge() ? setTimeout(() => {
      if (winner || phase !== "open" || outer?.aborted || attempts[0]!.phase !== "pending" || !canHedge()) return;

      try { onHedge?.({ type: "model_hedge", model: name, hedgeMs }); } catch {  }
      launch(true);
    }, hedgeMs) : undefined;
  };

  const queue: { sent?: Promise<void> } = {};
  launch(false, sent => { queue.sent = sent; wasQueued = true; });
  onCut?.(cutText, true);

  if (queue.sent) void queue.sent.then(begin);
  else begin();

  return out;
}
