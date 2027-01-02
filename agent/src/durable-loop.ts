import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, isContextOverflow, type Api, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, type ImageContent, type Message, type Model, type Models, type TextContent, type ToolResultMessage } from "@earendil-works/pi-ai";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { getCurrentSystemPrompt, getCurrentTools, normalizeContext, toToolDeclaration } from "@earendil-works/pi-ai/utils/transcript";
import { isTransientModelError } from "../../shared/provider-busy.js";
import { isModelTimeoutError } from "../../shared/user-facing.js";
import { createRegistry, defineExtension, defineTool, Harness, hook, MemoryStorage, ProviderDoc, GenerationTask, type Conversation, type ConversationView, type EntryRecord, type LiveState, type Observation, type Storage, type SubmissionId, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { canonicalValue } from "./canonical-value.js";
import type { AgentSessionEvent, AgentSessionEventListener, PromptOptions, SessionEntry, SessionManager, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { USER_WAIT_ABORTED_RESULT_TEXT, isAbortableUserWaitTool, readsOnly } from "../../shared/effect-policy.js";
import { guideResultForModel } from "./rpc.js";
import { forJob } from "./model-job.js";
import { RunNotStarted, type AgentLoop, type HistoryMessage } from "./agent-loop.js";
import { ExtensionHost, OBSERVED_EVENTS, type HookArgs, type HookMessage } from "./extension-host.js";
import type { ModelRequestObservation } from "./model-request-trace.js";
import { ContextFit, RUN_CONTEXT_HEADER } from "./context-fit.js";
import { streamThrough, type AgentLoopOptions } from "./model-stream.js";
import { acceptTurn, historyForModel, rejectedTurn, toolContext, type ToolMode } from "./tool-turn.js";
import type { PiSessionPersistence } from "./pi-session-persistence.js";
import { composeSystemPrompt } from "./system-prompt.js";
import { collectToolImageKeys, externalizeMessagesToolImages, externalizeToolImages, hydrateToolImages, type ToolImageStore } from "./tool-image-ref.js";

const ctx: Context = BACKGROUND_CONTEXT;

const REPLAY_SAFE = new Set(["snapshot", "screenshot", "read_element", "read_elements", "scroll", "hover", "tabs", "fetch"]);

const REPEAT_NOTE_AT = 3;
const REPEAT_TRACKED_TOOLS = new Set(["tabs", "snapshot", "read_element", "read_elements", "browser_run"]);
const CONTINUE_TEXT = `${RUN_CONTEXT_HEADER}\n\n上一次模型调用没有完成。接着做同一件事，已经做完的工具不要再执行。`;
const MAX_RETRIES = 2;
const MAX_OVERFLOW_RETRIES = 2;
const TOOL_OUTPUT_STORED = { maxBytes: 4 * 1024 * 1024, maxLines: 200_000 };
const PROMPT_WARM_FRESH_MS = 4 * 60_000;
const PROMPT_WARM_TEXT = "Reply with OK.";
const PROMPT_WARM_TIMEOUT_MS = 15_000;
const RETRY_MARK = " (network error)";

interface DurableLoopOptions extends AgentLoopOptions {
  repairingGoal?: () => boolean;
  inRunContinuation?: () => boolean;
  openStorage?: (conversationId: string) => Promise<Storage>;
  toolImageStore?: ToolImageStore;
  externalizeImageMinChars?: number;
}

const CUSTOM_ENTRY_KIND = "sideagent.custom";
const MIGRATED_ENTRY_KIND = "sideagent.migrated";
const MIGRATION_DONE_KIND = "sideagent.migrated.done";

type CustomAppMessage = Extract<AgentMessage, { role: "custom" }>;

type StoredCustomData = {
  customType: string;
  content: CustomAppMessage["content"];
  display: boolean;
  details?: unknown;
  timestamp: number;
  migrationReset?: boolean;
};

class MemoryEntries {
  private readonly entries: SessionEntry[] = [];
  appendCustomEntry(customType: string, data?: Parameters<SessionManager["appendCustomEntry"]>[1]): string {
    const entry: SessionEntry = { type: "custom", customType, data, id: crypto.randomUUID(), parentId: this.entries.at(-1)?.id ?? null, timestamp: new Date().toISOString() };
    this.entries.push(entry);
    return entry.id;
  }
  getBranch(): SessionEntry[] { return [...this.entries]; }
}

export class DurableAgentLoop implements AgentLoop {
  readonly keepsRunAfterDisconnect = true;
  readonly sessionManager: MemoryEntries | PiSessionPersistence;
  systemPrompt = "";
  retryGate: ((message: AssistantMessage) => boolean) | undefined;
  private readonly listeners = new Set<AgentSessionEventListener>();
  private readonly definitions: Map<string, ToolDefinition>;
  private readonly hooks: ExtensionHost;
  private readonly durableTools: ToolRegistration[];
  private readonly hasDurableStorage: boolean;
  private messages: AgentMessage[] = [];
  private tools: AgentTool[] = [];
  private active: string[];
  private base = "";
  private modelRef: Model<Api>;
  private harness: Harness | undefined;
  private conversation: Conversation | undefined;
  private busy = false;
  private prompts = 0;
  private lastAssistant: AssistantMessage | undefined;
  private retryLimit = MAX_RETRIES;
  private retryAttempt: number | undefined;
  private streamedText = "";
  private streamedThinking = "";
  private hookChain: Promise<void> = Promise.resolve();
  private pendingNext: CustomAppMessage[] = [];
  private queued: Array<{ id: SubmissionId; kind: "steer" | "followUp"; text: string }> = [];
  private repeat: { call: string; rawContent?: readonly (TextContent | ImageContent)[]; result?: string; count: number } = { call: "", count: 0 };
  private abortVersion = 0;
  private warming: AbortController | undefined;
  private modelCalledAt = 0;
  private lastWarm: { startedAt: number; endedAt?: number; outcome: string } | undefined;
  private ready: Promise<void>;
  private markRunEnd: (() => void) | undefined;
  private runEnd: Promise<void> = Promise.resolve();
  private runInput: string | undefined;
  private toolRepairsUsed = 0;
  private readonly contextFit = new ContextFit();
  private runStart = 0;
  private cutText: (() => boolean) | null = null;
  private steerPhase: "idle" | "cut" | "end_deferred" = "idle";
  private skippedEndTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly runningTools = new Set<AbortController>();
  private observation: Observation<ConversationView> | undefined;
  private viewQueue: Promise<void> = Promise.resolve();
  private lastSeenEntryId = 0;
  private readonly toolCallArgs = new Map<string, Record<string, unknown>>();
  private runAborted = false;
  private lastConfigured: { provider: string; modelId: string; level: string; instructions: string; activeKey: string } | null = null;

  readonly agent: AgentLoop["agent"];

  constructor(private readonly options: DurableLoopOptions) {
    const loop = this;
    this.agent = {
      state: {
        get messages() { return loop.messages; },
        set messages(value: AgentMessage[]) { loop.messages = value; },
        get tools() { return loop.tools; },
        set tools(value: AgentTool[]) { loop.tools = value; },
      },
      continue: () => loop.resume(),
      waitForIdle: () => loop.waitForIdle(),
    };
    this.sessionManager = options.persistence ?? new MemoryEntries();
    this.definitions = new Map(options.tools.map(tool => [tool.name, tool]));
    this.active = options.tools.map(tool => tool.name);
    this.modelRef = options.model;
    this.hooks = new ExtensionHost({
      factories: options.extensionFactories,
      allTools: () => options.tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters, promptGuidelines: tool.promptGuidelines })),
      activeToolNames: () => this.active,
      abort: () => { void this.abort(); },
      onError: options.onHookError,
    });
    this.durableTools = options.tools.map(tool => this.wrapTool(tool));
    this.hasDurableStorage = Boolean(options.openStorage);
    this.rebuildPrompt();
    this.syncTools();
    this.ready = this.open();
  }

  static async open(options: DurableLoopOptions): Promise<DurableAgentLoop> {
    const loop = new DurableAgentLoop(options);
    await loop.ready;
    return loop;
  }

  get model(): Model<Api> | undefined { return this.modelRef; }
  get isStreaming(): boolean { return this.busy; }
  get sessionId(): string { return this.options.sessionId ?? ""; }

  async setModel(model: Model<Api>): Promise<void> {
    if (this.modelRef?.provider !== model.provider || this.modelRef.id !== model.id) {
      this.warming?.abort();
      this.warming = undefined;
      this.lastWarm = undefined;
      this.modelCalledAt = 0;
    }
    this.modelRef = model;
    await this.ready;
    await this.configure();
  }

  getActiveToolNames(): string[] { return [...this.active]; }
  getToolDefinition(name: string): ToolDefinition | undefined { return this.definitions.get(name); }

  setActiveToolsByName(toolNames: string[]): void {
    this.active = toolNames.filter(name => this.definitions.has(name));
    this.rebuildPrompt();
    this.syncTools();
    void this.ready.then(() => this.configure());
  }

  subscribe(listener: AgentSessionEventListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  showsPageText(text: string): boolean { return this.contextFit.showsInNextRun(text, this.messages as Message[]); }

  async flushPersistence(): Promise<void> { await this.options.persistence?.flush(); }

  interruptText(): boolean {
    const cut = this.cutText?.() ?? false;
    if (cut && this.steerPhase === "idle") this.steerPhase = "cut";
    return cut;
  }

  async prompt(text: string, options?: PromptOptions): Promise<void> {
    const version = this.abortVersion;
    await this.ready;
    await this.flushPersistence();
    if (version !== this.abortVersion) throw new RunNotStarted();
    if (this.busy) {
      if (!options?.streamingBehavior) throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
      await this.queue(options.streamingBehavior === "followUp" ? "followUp" : "steer", text, options.images);
      return;
    }
    await this.submitInput(text, options?.images, version);
  }

  async steer(text: string, images?: ImageContent[]): Promise<"queued"> {
    await this.queue("steer", text, images);
    return "queued";
  }

  async sendCustomMessage(message: Pick<CustomAppMessage, "customType" | "content" | "display" | "details">, options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" }): Promise<void> {
    await this.ready;
    const appMessage: CustomAppMessage = { role: "custom", customType: message.customType, content: message.content ?? [], display: message.display, details: message.details, timestamp: Date.now() };
    if (options?.deliverAs === "nextTurn") { this.pendingNext.push(appMessage); return; }
    const text = customText(appMessage.content);
    if (this.busy && options?.triggerTurn !== false && options?.triggerTurn !== undefined) {
      await this.queue(options.deliverAs === "followUp" ? "followUp" : "steer", text);
      return;
    }
    if (options?.triggerTurn) { await this.submitInput(text); return; }
    await this.writeCustom(appMessage);
    this.messages.push(appMessage);
    if (!this.hasDurableStorage) await this.options.persistence?.appendMessage(appMessage);
  }

  clearQueue(unread?: readonly string[]) {
    const cleared = { steering: this.queued.filter(item => item.kind === "steer").map(item => item.text), followUp: this.queued.filter(item => item.kind === "followUp").map(item => item.text) };
    const pending = this.queued.splice(0).reverse();
    if (!pending.length || !this.harness) return cleared;
    // WHY: 已读补充也可能仍在等待整轮结束。同文重复时，最晚提交的才是未读项。
    const wanted = unread?.slice();
    const outcomes = pending.map(({id,text,kind}) => {
      const index = kind === "steer" ? wanted?.indexOf(text) : -1;
      const needed = !wanted || (index !== undefined && index >= 0);
      if (needed && wanted) wanted.splice(index!,1);
      return this.harness!.abortSubmission(id,ctx).then(result =>
        !needed || result === "aborted" || result === "not_found", () => !needed);
    });
    const withdrawn = Promise.all(outcomes).then(results => !wanted?.length && results.every(Boolean));

    return { ...cleared, withdrawn };
  }

  async abort(): Promise<void> {
    this.abortVersion += 1;
    this.runAborted = true;
    this.clearQueue();
    this.warming?.abort();
    for (const running of this.runningTools) running.abort();
    const skipped = this.steerPhase === "end_deferred";
    this.clearSkippedEnd();
    await this.conversation?.abort(ctx);
    await this.conversation?.waitForIdle(ctx);
    if (skipped && this.busy) await this.onRunEnd();
    this.busy = false;
  }

  private clearSkippedEnd(): void {
    this.steerPhase = "idle";
    clearTimeout(this.skippedEndTimer);
  }

  async warmPromptCache(next: { toolNames: readonly string[]; systemPrompt: (base: string) => string }): Promise<"sent" | "skipped" | "aborted" | "error"> {
    await this.ready;
    const harness = this.harness, conversation = this.conversation, model = this.modelRef;
    if (!harness || !conversation || !model || model.provider !== "openai-codex" || this.busy || this.warming || Date.now() - this.modelCalledAt < PROMPT_WARM_FRESH_MS) return "skipped";
    const warming = new AbortController();
    const warm: { startedAt: number; endedAt?: number; outcome: string } = { startedAt: Date.now(), outcome: "running" };
    this.warming = warming;
    this.lastWarm = warm;
    this.modelCalledAt = warm.startedAt;
    const settle = (outcome: "sent" | "aborted" | "error") => { warm.endedAt = Date.now(); warm.outcome = outcome; return outcome; };
    try {
      const sessionId = await harness.commit(async tx => (await tx.doc(ProviderDoc, conversation.id)).sessionId, ctx);
      const system = { role: "system" as const, content: "", sections: { instructions: `<instructions>\n${next.systemPrompt(this.base)}\n</instructions>` }, toolsAdded: this.durableTools.filter(tool => next.toolNames.includes(tool.name)).map(toToolDeclaration), timestamp: Date.now() };
      const level = this.options.effort?.(model) ?? "off";
      const stream = this.options.models.streamSimple(model, {
        messages: [system, { role: "user", content: PROMPT_WARM_TEXT, timestamp: Date.now() }],
      }, forJob("prompt_warm", { sessionId, maxTokens: 16, signal: AbortSignal.any([warming.signal, AbortSignal.timeout(PROMPT_WARM_TIMEOUT_MS)]), ...(level === "off" ? {} : { reasoning: level }) }));
      let failed = false;
      for await (const event of stream) if (event.type === "error") failed = true;
      return settle(warming.signal.aborted ? "aborted" : failed ? "error" : "sent");
    } catch {
      return settle(warming.signal.aborted ? "aborted" : "error");
    } finally {
      if (this.warming === warming) this.warming = undefined;
    }
  }

  dispose(): void {
    this.warming?.abort();
    this.clearSkippedEnd();
    this.listeners.clear();
    this.observation?.detach();
    this.observation = undefined;
    const harness = this.harness;
    this.harness = undefined;
    this.conversation = undefined;
    this.messages = [];
    this.pendingNext = [];
    this.lastAssistant = undefined;
    this.lastConfigured = null;
    this.repeat = { call: "", count: 0 };
    this.toolCallArgs.clear();
    this.options.messages = undefined;
    void harness?.close(ctx);
  }

  resume(): Promise<void> { return this.submitInput(CONTINUE_TEXT); }

  private async waitForIdle(): Promise<void> {
    await this.conversation?.waitForIdle(ctx);
  }

  private request(send: (messages: Message[], mode: ToolMode) => AssistantMessageEventStream, model: Model<Api>, messages: Message[], signal?: AbortSignal): AssistantMessageEventStream {
    const observed = (stream: AssistantMessageEventStream) => retryable(stream, message => {
      this.retryLimit = isModelTimeoutError(message.errorMessage ?? "") ? 1 : MAX_RETRIES;
    });
    const floor = runFloor(messages, this.runInput);
    const record = this.options.onContextFit;
    const first = this.contextFit.fit(messages, model, floor, record);
    const out = createAssistantMessageEventStream();
    void (async () => {
      let view = first;
      // WHY: 已修复的轮次只把合规的原生调用写入会话，后续新轮次保持普通模式以保留原生工具历史与前缀缓存；单轮最多重答一次，整趟任务有总上限防死循环。
      let mode: ToolMode = "auto";
      let repairedThisTurn = false;
      attempts: for (let overflows = 0; ; overflows += 1) {
        let bufferedStarts: AssistantMessageEvent[] | null = [];
        let retry: Message[] | null = null;
        // WHY: 仅在 ContextFit 裁剪完成之后按需水合本轮或留存轮次的可见外置图片，已归档旧轮次直接走文本占位（0 水合、0 拷贝），流结束后局部引用即可被 GC 回收。
        const hydrated = this.options.toolImageStore ? await hydrateToolImages(view, this.options.toolImageStore) : view;
        if (signal?.aborted) { out.end(); return; }
        for await (const raw of send(toolContext(hydrated, mode), mode)) {
          const event = acceptTurn(raw, mode === "repair");
          if (!event) continue;
          if (typeof event === "string") {
            const canRepair = !repairedThisTurn && this.toolRepairsUsed < 3 && !this.runAborted && !signal?.aborted && this.steerPhase === "idle"
              && getCurrentTools(view).length > 0;
            this.options.onToolTurnFault?.({ reason: event, retry: canRepair });
            if (!canRepair) {
              out.push(rejectedTurn(raw.type === "done" ? raw.message : this.blankAssistant()));
              break;
            }
            repairedThisTurn = true;
            this.toolRepairsUsed += 1;
            mode = "repair";
            continue attempts;
          }
          if (bufferedStarts && event.type === "start") { bufferedStarts.push(event); continue; }
          if (bufferedStarts && event.type === "error" && overflows < MAX_OVERFLOW_RETRIES && isContextOverflow(event.error, model.contextWindow ?? 0)) {
            retry = this.contextFit.afterOverflow(messages, model, floor, record);
            if (retry) break;
          }
          if (bufferedStarts) {
            for (const start of bufferedStarts) out.push(start);
            bufferedStarts = null;
          }
          out.push(event);
        }
        if (retry) {
          this.emit({ type: "compaction_start", reason: "overflow" });
          this.emit({ type: "compaction_end", reason: "overflow", result: undefined, aborted: false, willRetry: true });
          view = retry;
          continue;
        }
        if (bufferedStarts) for (const start of bufferedStarts) out.push(start);
        out.end();
        return;
      }
    })();
    return observed(out);
  }

  private transientProbe(): AssistantMessage {
    return { ...this.blankAssistant(), stopReason: "error", errorMessage: "timeout" };
  }

  private rebuildPrompt(): void {
    this.base = composeSystemPrompt(this.options.systemPrompt, this.options.appendPrompt(), this.options.cwd);
    this.systemPrompt = this.base;
  }

  private syncTools(): void {
    this.tools = this.active.flatMap(name => {
      const tool = this.definitions.get(name);
      return tool ? [tool as unknown as AgentTool] : [];
    });
  }

  private wrapTool(tool: ToolDefinition): ToolRegistration {
    return defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      // WHY: the harness default keeps 50 KB of whole lines, so a one-line JSON read over that reaches the model empty; ContextFit decides what the model sees and the transcript keeps the rest for read_attachment.
      outputLimits: TOOL_OUTPUT_STORED,
      ...(REPLAY_SAFE.has(tool.name) ? { replay: "safe" as const } : {}),
      // WHY: calls made in one reply are meant in that order. Side by side, 提交 was asked about and pressed while the field before it was still being typed. One call marked so puts its whole round in order; rounds that only look things up still run together.
      ...(tool.name === "fetch" || readsOnly(tool.name) ? {} : { executionMode: "sequential" as const }),
      execute: async (args, api, context) => {
        // WHY: only effectful tools require checkpoint durability before mutating external pages; pure read-only tools start immediately unless persistence has already faulted.
        if (!readsOnly(tool.name) || this.options.persistence?.hasError()) await this.flushPersistence();
        const blocked = this.hooks.has("tool_call") ? await this.hooks.toolCall(tool.name, api.callId, args as HookArgs) : undefined;
        if (blocked?.block) {
          const content = [{ type: "text" as const, text: blocked.reason ?? "已阻止" }];
          const hooked = this.hooks.has("tool_result") ? await this.hooks.toolResult({ toolName: tool.name, toolCallId: api.callId, input: args as HookArgs, content, details: blocked.details, isError: true }) : undefined;
          return { output: [...(hooked?.content ?? content)], details: (hooked?.details ?? blocked.details) as never, isError: hooked?.isError ?? true } satisfies ToolExecutionResult;
        }
        const running = new AbortController();
        const stop = () => running.abort();
        if (context.abortSignal?.aborted) running.abort(); else context.abortSignal?.addEventListener("abort", stop, { once: true });
        this.runningTools.add(running);
        const result = await tool.execute(api.callId, args as never, running.signal, async (partial) => {
          const details = (partial as { details?: unknown }).details;
          if (details !== undefined) await api.details(details as never, context);
        }, undefined as never).catch((error: unknown) => {
          const details: Record<string, unknown> = {};
          if (error && typeof error === "object") {
            if ("targetNotFound" in error && typeof error.targetNotFound === "boolean") details.targetNotFound = error.targetNotFound;
            if ("comparableError" in error && typeof error.comparableError === "string") details.comparableError = error.comparableError;
          }
          return {
            content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
            details,
            isError: true as const,
          };
        }).finally(() => {
          this.runningTools.delete(running);
          context.abortSignal?.removeEventListener("abort", stop);
        });
        const repeated = this.noteRepeat(tool.name, args, result.content);
        const hooked = this.hooks.has("tool_result") ? await this.hooks.toolResult({ toolName: tool.name, toolCallId: api.callId, input: args as HookArgs, content: result.content, details: result.details as never, isError: result.isError === true }) : undefined;
        const rawContent = [...(hooked?.content ?? result.content), ...(repeated ? [{ type: "text" as const, text: repeated }] : [])];
        // WHY: 在提交写入 OPFS main.jsonl 之前将工具结果大图外置到独立 Blob 存储，斩断 pi-durable JsonlStorage 内存镜像每图数 MB 常驻。
        const content = this.options.toolImageStore
          ? await externalizeToolImages(rawContent, this.options.toolImageStore, { minChars: this.options.externalizeImageMinChars })
          : rawContent;
        const terminate = "terminate" in result && result.terminate === true;
        return { output: content, details: (hooked?.details ?? result.details) as never, isError: hooked?.isError ?? result.isError === true, ...(terminate ? { control: { terminate: true as const } } : {}) } satisfies ToolExecutionResult;
      },
    });
  }

  private async open(): Promise<void> {
    const pi = this.options.models.pi;
    if (!pi) throw new Error("模型目录没有接上，pi-durable 无法调用模型。");
    const stream = streamThrough(this.options.models, context => this.observe(context), this.options.onModelResponse, this.options.effort, this.options.firstEventTimeoutMs, (cut, live) => { if (live) this.cutText = cut; else if (this.cutText === cut) this.cutText = null; }, this.options.onModelHedge, this.options.pendingTextRoute);
    const models = withStream(pi, (model, context, streamOptions) => this.request(
      (messages, mode) => stream(model, normalizeContext({ ...context, messages }), streamOptions, mode),
      model, forModel(context.messages), streamOptions?.signal,
    ), () => this.modelRef);
    const registry = createRegistry();
    registry.install(defineExtension({
      name: "sideagent",
      tools: this.durableTools,
      hooks: [hook(GenerationTask, { beforeRequest: async (request) => this.beforeRequest(request.messages) })],
    }));
    const loop = this;
    const storage = this.options.openStorage ? await this.options.openStorage(this.sessionId || "default") : new MemoryStorage();
    this.harness = await Harness.open(storage, {
      models,
      // WHY: pi-durable 1.10 defaults to attaching pi attribution headers; preserve our existing outgoing request headers.
      identity: { attribution: null },
      registry,
      settings: {
        get retry() { return { maxRetries: loop.retryGate?.(loop.transientProbe()) === false ? 0 : loop.retryLimit, baseDelayMs: 500 }; },
        compaction: { enabled: false },
        steeringMode: "all",
        followUpMode: "all",
      },
    }, ctx);
    this.conversation = await this.harness.root(ctx);
    const recovered = await this.harness.inspect(ctx);
    for (const task of recovered.tasks) await this.harness.abortTask(task.record.id, ctx);
    for (const submission of recovered.submissions) await this.harness.abortSubmission(submission.id, ctx);
    if (recovered.tasks.length) await this.harness.waitForIdle(ctx);
    await this.configure();
    const { hasEntries: hasDurableEntries, migrationPending } = await this.loadTranscript();
    const legacyMessages = this.options.messages;
    this.options.messages = undefined;
    let migrationComplete = !migrationPending;
    if ((!hasDurableEntries || migrationPending) && legacyMessages?.length) {
      await this.migrateLegacyMessages(legacyMessages);
      migrationComplete = true;
    }
    // WHY: 仅确认 OPFS 已承载完整消息或旧迁移已完整提交后，才清理旧版 IDB SessionLog 残留的 message 行。
    if (migrationComplete && this.hasDurableStorage && this.options.persistence?.hasMessageEntries()) {
      await this.options.persistence.clearMessages({ bestEffort: true }).catch((error: unknown) => {
        console.error("[sideagent] 清理旧会话消息副本失败：", error);
      });
    }
    await this.attachObserver();
  }

  private async attachObserver(): Promise<void> {
    if (!this.harness || !this.conversation) return;
    let currentView: ConversationView | undefined;
    const buffered: ConversationView[] = [];
    const enqueue = (next: ConversationView) => {
      if (!currentView) { buffered.push(next); return; }
      const before = currentView;
      currentView = next;
      this.viewQueue = this.viewQueue.then(() => this.onViewChange(before, next)).catch(() => {});
    };
    // WHY: observeConversation delivers every commit without folding so fast tool runs cannot collapse start/end transitions.
    const observation = await this.harness.observeConversation(this.conversation.id, {
      advance: (call) => { if (call.kind === "value") enqueue(call.value); },
      end: () => {},
    }, ctx);
    currentView = observation.value;
    this.lastSeenEntryId = observation.value.entries.at(-1)?.id ?? 0;
    this.recordToolArgs(observation.value.entries);
    this.observation = observation;
    for (const pending of buffered.splice(0)) enqueue(pending);
  }

  private async beforeRequest(messages: readonly Message[]): Promise<{ messages: readonly Message[] } | undefined> {
    const history = messages.map(message => message.role === "toolResult" ? guideResultForModel(message) : message);
    const next = this.hooks.has("context") ? [...await this.hooks.context(history as readonly HookMessage[])] as Message[] : history;
    // WHY: 核对续做期间维持原 tools 清单以保住前缀缓存，执行权限由 assertGoalRepairTool 硬拦截、尾部状态投影声明 allowWrites: false。
    return { messages: systemFirst(next) };
  }

  private async configure(): Promise<void> {
    if (!this.conversation) return;
    const level = this.options.effort?.(this.modelRef) ?? "off";
    const activeKey = this.active.join("\0");
    const prev = this.lastConfigured;
    // WHY: skip redundant pi-durable AgentDoc OPFS transactions and observer notifications when model, effort, instructions, and active tools are unchanged.
    if (prev && prev.provider === this.modelRef.provider && prev.modelId === this.modelRef.id
      && prev.level === level && prev.instructions === this.systemPrompt && prev.activeKey === activeKey) {
      return;
    }
    const activeSet = new Set(this.active);
    const offered = this.durableTools.filter(tool => activeSet.has(tool.name));
    await this.conversation.configure({
      model: { provider: this.modelRef.provider, modelId: this.modelRef.id },
      thinkingLevel: level,
      instructions: this.systemPrompt,
      tools: offered,
    }, ctx);
    this.lastConfigured = { provider: this.modelRef.provider, modelId: this.modelRef.id, level, instructions: this.systemPrompt, activeKey };
  }

  async replaceHistory(turns: readonly HistoryMessage[], windowStart?: import("../../shared/protocol.js").HistoryBoundary): Promise<void> {
    await this.ready;
    await this.flushPersistence();
    if (!this.conversation || this.busy) throw new Error("请先停止任务，再删除消息。");
    const model: Message[] = [];
    if (windowStart !== undefined) {
      const active = await this.conversation.context(ctx);
      const anchorTimestamp = "timestamp" in windowStart && typeof windowStart.timestamp === "number" && Number.isFinite(windowStart.timestamp)
        ? windowStart.timestamp
        : undefined;
      const matches = (message: Message): boolean => {
        if (message.role !== windowStart.role) return false;
        const body = message.role === "assistant"
          ? message.content.map(part => part.type === "text" ? part.text : "").join("").trim()
          : textOf(message).trim();
        if (body.startsWith(RUN_CONTEXT_HEADER)) return false;
        return body === windowStart.text || (windowStart.text.length > 0 && (message.role === "assistant"
          ? body.endsWith(windowStart.text)
          : (`\n${body}\n`).includes(`\n${windowStart.text}\n`)));
      };
      let start = -1;
      if (anchorTimestamp !== undefined) {
        for (let i = active.messages.length - 1; i >= 0; i--) {
          const message = active.messages[i]!;
          if (message.timestamp === anchorTimestamp && matches(message)) { start = i; break; }
        }
      }
      if (start < 0) {
        // WHY: A reply can start before the sidebar records its first delta or legacy boundaries may lack a timestamp; fall back to counting repeated text from the end.
        let remaining = windowStart.fromEnd;
        for (let i = active.messages.length - 1; i >= 0; i--) {
          const message = active.messages[i]!;
          if (matches(message) && --remaining === 0) { start = i; break; }
        }
      }
      if (start < 0) throw new Error("无法定位这条消息在完整对话中的位置，已保留原记录。");
      const preceding = active.messages[start - 1];
      if (preceding && textOf(preceding).startsWith(RUN_CONTEXT_HEADER)) start--;
      for (const message of active.messages.slice(0, start)) if (message.role !== "system") model.push(message);
    }
    for (const { role, text, images, timestamp = Date.now() } of turns) {
      model.push(role === "user"
        ? { role, content: images?.length ? [{ type: "text", text }, ...images] : text, timestamp }
        : { ...this.blankAssistant(), timestamp, content: [{ type: "text", text }] });
    }
    const previousImageKeys = this.options.toolImageStore?.delete ? collectToolImageKeys(this.messages) : null;
    await this.conversation.submit({ type: "write", entry: { kind: "sideagent.history", head: "self", model } }, ctx);
    if (this.hasDurableStorage) await this.options.persistence?.clearMessages();
    else await this.options.persistence?.replaceMessages(model as AgentMessage[]);
    this.messages = model;
    this.contextFit.forgetSent();
    this.runStart = model.length;
    this.lastAssistant = undefined;
    if (previousImageKeys?.size && this.options.toolImageStore?.delete) {
      const keptKeys = collectToolImageKeys(model);
      for (const key of previousImageKeys) {
        if (!keptKeys.has(key)) {
          await this.options.toolImageStore.delete(key).catch(() => {});
        }
      }
    }
  }

  private async loadTranscript(): Promise<{ hasEntries: boolean; migrationPending: boolean }> {
    const conversation = this.conversation;
    if (!conversation) return { hasEntries: false, migrationPending: false };
    const entries: EntryRecord[] = [];
    let cursor: Parameters<Conversation["entries"]>[2];
    for (let page = 0; page < 20; page += 1) {
      const batch = await conversation.entries({}, 200, cursor, ctx);
      entries.push(...batch.items);
      if (!batch.next) break;
      cursor = batch.next;
    }
    entries.sort((a, b) => a.id - b.id);
    const loaded: Array<{ id: number; message: AgentMessage }> = [];
    let historyStart = 0;
    let hasEntries = false;
    let migrationPending = false;
    for (const entry of entries) {
      if (entry.kind === "sideagent.history") {
        hasEntries = true;
        historyStart = Math.max(historyStart, entry.id);
        migrationPending = false;
        for (const message of entry.model ?? []) if (message.role !== "system") loaded.push({ id: entry.id, message });
        continue;
      }
      if (entry.kind === MIGRATION_DONE_KIND) {
        hasEntries = true;
        migrationPending = false;
        continue;
      }
      if (entry.kind === MIGRATED_ENTRY_KIND) {
        const meta = entry.data as { reset?: boolean; complete?: boolean } | undefined;
        if (meta?.reset) historyStart = Math.max(historyStart, entry.id);
        migrationPending = meta?.complete !== true;
        for (const message of entry.model ?? []) {
          if (message.role !== "system") { hasEntries = true; loaded.push({ id: entry.id, message: withoutRetryMark(message) as AgentMessage }); }
        }
        continue;
      }
      if (entry.kind === CUSTOM_ENTRY_KIND) {
        const custom = restoreCustomEntry(entry);
        if (custom) {
          if ((entry.data as { migrationReset?: boolean } | undefined)?.migrationReset) {
            historyStart = Math.max(historyStart, entry.id);
            migrationPending = true;
          }
          hasEntries = true;
          loaded.push({ id: entry.id, message: custom });
          continue;
        }
      }
      for (const message of entry.model ?? []) {
        if (message.role !== "system") {
          hasEntries = true;
          loaded.push({ id: entry.id, message: withoutRetryMark(message) as AgentMessage });
        }
      }
    }
    if (!loaded.length) return { hasEntries, migrationPending };
    this.messages = loaded.filter(item => item.id >= historyStart).map(item => item.message);
    this.runStart = Math.max(0, runFloor(this.messages as Message[], undefined));
    return { hasEntries, migrationPending };
  }

  private async migrateLegacyMessages(legacyMessages: readonly AgentMessage[]): Promise<void> {
    const conversation = this.conversation;
    if (!conversation) return;
    const chunks: Array<{ kind: "messages"; messages: Message[] } | { kind: "custom"; message: CustomAppMessage }> = [];
    const migrated: AgentMessage[] = [];
    let pending: Message[] = [];
    const flushPending = () => {
      if (!pending.length) return;
      chunks.push({ kind: "messages", messages: pending });
      pending = [];
    };

    for (const raw of legacyMessages) {
      if (!raw || typeof raw !== "object" || !("role" in raw)) continue;
      if (raw.role === "custom") {
        const custom = raw as CustomAppMessage;
        if (typeof custom.customType !== "string" || typeof custom.display !== "boolean" || typeof custom.timestamp !== "number"
          || (typeof custom.content !== "string" && !Array.isArray(custom.content))) continue;
        flushPending();
        chunks.push({ kind: "custom", message: custom });
        migrated.push(custom);
        continue;
      }
      if (raw.role === "user" || raw.role === "assistant" || raw.role === "toolResult") {
        const message = withoutRetryMark(raw as Message);
        pending.push(message);
        migrated.push(message as AgentMessage);
      }
    }
    flushPending();
    if (!chunks.length) return;
    if (this.options.toolImageStore) {
      const externalizedMigrated: AgentMessage[] = [];
      for (const chunk of chunks) {
        if (chunk.kind === "messages") {
          chunk.messages = await externalizeMessagesToolImages(chunk.messages, this.options.toolImageStore, { minChars: this.options.externalizeImageMinChars });
          externalizedMigrated.push(...(chunk.messages as AgentMessage[]));
        } else {
          externalizedMigrated.push(chunk.message);
        }
      }
      migrated.splice(0, migrated.length, ...externalizedMigrated);
    }
    if (chunks.length === 1 && chunks[0]!.kind === "messages") {
      await conversation.submit({ type: "write", entry: { kind: MIGRATED_ENTRY_KIND, head: "self", model: chunks[0]!.messages, data: { reset: true, complete: true } } }, ctx);
    } else {
      for (const [index, chunk] of chunks.entries()) {
        if (chunk.kind === "messages") {
          await conversation.submit({
            type: "write",
            entry: { kind: MIGRATED_ENTRY_KIND, ...(index === 0 ? { head: "self" as const } : {}), model: chunk.messages, data: { ...(index === 0 ? { reset: true } : {}), complete: false } },
          }, ctx);
        } else {
          await this.writeCustom(chunk.message, index === 0);
        }
      }
      await conversation.submit({ type: "write", entry: { kind: MIGRATION_DONE_KIND, data: { count: migrated.length } } }, ctx);
    }
    this.messages = migrated;
    this.runStart = Math.max(0, runFloor(this.messages as Message[], undefined));
  }

  private async submitInput(text: string, images?: ImageContent[], version = this.abortVersion): Promise<void> {
    this.modelCalledAt = Date.now();
    this.warming?.abort();
    await this.ready;
    const conversation = this.conversation;
    if (!conversation) return;
    const stopped = () => version !== this.abortVersion;
    if (this.hooks.has("input")) await this.hooks.input(text);
    if (this.hooks.has("before_agent_start") && !(this.options.inRunContinuation?.() ?? this.options.repairingGoal?.())) {
      const started = await this.hooks.beforeAgentStart(text, this.base);
      if (stopped()) throw new RunNotStarted();
      this.systemPrompt = started.systemPrompt;
      if (started.context.length) await this.writeUser([RUN_CONTEXT_HEADER, ...started.context].join("\n\n"));
    }
    for (const message of this.pendingNext.splice(0)) {
      await this.writeCustom(message);
      this.messages.push(message);
      if (!this.hasDurableStorage) await this.options.persistence?.appendMessage(message);
    }
    await this.configure();
    if (stopped()) throw new RunNotStarted();
    if (text !== CONTINUE_TEXT) {
      this.runInput = text;
      if (!this.options.inRunContinuation?.()) this.toolRepairsUsed = 0;
    }
    const content = images?.length ? [{ type: "text" as const, text }, ...images] : text;
    this.prompts += 1;
    this.busy = true;
    this.runAborted = false;
    this.runEnd = new Promise(resolve => { this.markRunEnd = resolve; });
    try {
      const submission = await conversation.submit({ type: "input", content, requestId: crypto.randomUUID() }, ctx);
      await submission.wait(ctx);
      await this.runEnd;
    } finally {
      this.prompts -= 1;
      this.markRunEnd?.();
      this.markRunEnd = undefined;
      if (this.prompts === 0 && !this.busy) this.emit({ type: "agent_settled", aborted: this.runAborted });
    }
  }

  private async queue(kind: "steer" | "followUp", text: string, images?: ImageContent[]): Promise<void> {
    const version = this.abortVersion;
    await this.ready;
    const conversation = this.conversation;
    if (!conversation || version !== this.abortVersion) return;
    const content = images?.length ? [{ type: "text" as const, text }, ...images] : text;
    const submission = await conversation.submit({ type: "input", content, requestId: crypto.randomUUID(), whenBusy: kind === "steer" ? "steer" : "followUp" }, ctx);
    if (version !== this.abortVersion) {
      await this.harness?.abortSubmission(submission.id, ctx);
      return;
    }
    const item = { id: submission.id, kind, text };
    this.queued.push(item);
    const remove = () => {
      const index = this.queued.indexOf(item);
      if (index !== -1) this.queued.splice(index, 1);
    };
    void submission.wait(ctx).then(remove, remove);
  }

  private async writeUser(text: string): Promise<void> {
    await this.conversation?.submit({ type: "write", entry: { kind: "pi.user", model: [{ role: "user", content: text, timestamp: Date.now() }] } }, ctx);
  }

  private async writeCustom(message: CustomAppMessage, migrationReset = false): Promise<void> {
    const text = customText(message.content);
    const data: StoredCustomData = {
      customType: message.customType,
      content: message.content,
      display: message.display,
      ...(message.details !== undefined ? { details: message.details } : {}),
      ...(migrationReset ? { migrationReset: true } : {}),
      timestamp: message.timestamp,
    };
    await this.conversation?.submit({
      type: "write",
      entry: {
        kind: CUSTOM_ENTRY_KIND,
        ...(migrationReset ? { head: "self" as const } : {}),
        ...(text ? { model: [{ role: "user", content: text, timestamp: message.timestamp }] } : {}),
        data: JSON.parse(JSON.stringify(data)),
      },
    }, ctx);
  }

  private recordToolArgs(entries: readonly EntryRecord[]): void {
    for (const entry of entries) {
      const message = entry.model?.[0];
      if (message?.role !== "assistant") continue;
      for (const block of message.content) {
        if (block.type === "toolCall") this.toolCallArgs.set(block.id, block.arguments);
      }
    }
  }

  private async onViewChange(before: ConversationView, after: ConversationView): Promise<void> {
    const was = (before.docs["pi.live"] ?? EMPTY_LIVE) as LiveState;
    const now = (after.docs["pi.live"] ?? EMPTY_LIVE) as LiveState;
    const lastEntry = after.entries.at(-1);
    const added = !lastEntry || lastEntry.id <= this.lastSeenEntryId
      ? NO_ENTRIES
      : entriesAddedAfter(after.entries, this.lastSeenEntryId);
    if (added.length) {
      this.lastSeenEntryId = lastEntry!.id;
      this.recordToolArgs(added);
    }
    this.onLiveProgress(was, now);
    if (added.length > 0 || (was.tools?.length ?? 0) > 0 || (now.tools?.length ?? 0) > 0) {
      await this.onEntriesAndTools(was, now, added);
    }
    const transition = this.onRunTransition(was, now);
    if (transition !== undefined) await transition;
  }

  private onLiveProgress(was: LiveState, now: LiveState): void {
    const slotsBefore = was.tools;
    const slots = now.tools;
    const beforeByCallId = slots && slots.length > 0 && slotsBefore && slotsBefore.length > 8
      ? new Map(slotsBefore.map(slot => [slot.callId, slot]))
      : undefined;
    if (slots && slots.length > 0) {
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i]!;
        if (slot.status === "running" && findToolSlot(slotsBefore, beforeByCallId, slot.callId)?.status !== "running") {
          this.emit({ type: "tool_execution_start", toolCallId: slot.callId, toolName: slot.name, args: this.toolCallArgs.get(slot.callId) ?? {} });
        }
      }
    }
    const partialBefore = was.generation?.message as AssistantMessage | undefined;
    const partial = now.generation?.message as AssistantMessage | undefined;
    if (partial !== undefined && partialBefore === undefined) {
      this.streamedText = "";
      this.streamedThinking = "";
      this.emit({ type: "message_start", message: partial as AgentMessage });
      this.emitUnsent(partial);
    } else if (partial !== undefined && partial !== partialBefore) {
      this.emitUnsent(partial);
      this.emitToolCallDeltas(partialBefore, partial);
    }
    if (slots && slots.length > 0 && slotsBefore && slotsBefore.length > 0) {
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i]!;
        const previous = findToolSlot(slotsBefore, beforeByCallId, slot.callId);
        if (slot.status === "running" && previous?.status === "running" && slot.details !== previous.details) {
          this.emit({ type: "tool_execution_update", toolCallId: slot.callId, toolName: slot.name, args: {}, partialResult: { details: slot.details ?? null } });
        }
      }
    }
    if (now.generation?.retry !== undefined && was.generation?.retry === undefined) {
      const { at, error } = now.generation.retry;
      this.emit({ type: "auto_retry_start", attempt: now.generation.attempt, maxAttempts: this.retryLimit, delayMs: Math.max(0, at - Date.now()), errorMessage: error.replace(RETRY_MARK, "") });
    }
    if (was.generation?.retry !== undefined && now.generation?.retry === undefined) {
      this.retryAttempt = was.generation.attempt;
    }
  }

  private emitToolCallDeltas(before: AssistantMessage | undefined, after: AssistantMessage): void {
    const content = after.content;
    for (let index = 0; index < content.length; index += 1) {
      const block = content[index]!;
      if (block.type !== "toolCall") continue;
      if (before?.content[index] === block) continue;
      this.emit({ type: "message_update", message: after, assistantMessageEvent: { type: "toolcall_delta", contentIndex: index, delta: "", partial: after } });
    }
  }

  private async onEntriesAndTools(was: LiveState, now: LiveState, added: readonly EntryRecord[]): Promise<void> {
    const toolEnds = collectToolEnds(was, now, added);
    const partialBefore = was.generation?.message as AssistantMessage | undefined;
    let assistantAppended = false;
    for (const entry of added) {
      for (const end of toolEnds) if (end.entry === entry) this.onToolEnd(end.toolCallId, end.toolName, end.entry);
      // WHY: Context replacement, custom, and migration marker entries are already handled locally.
      if (entry.kind === "sideagent.history" || entry.kind === CUSTOM_ENTRY_KIND || entry.kind === MIGRATION_DONE_KIND) continue;
      const message = entry.model?.[0];
      if (!message || message.role === "system") continue;
      if (message.role === "assistant") {
        const streamed = partialBefore !== undefined && !assistantAppended;
        assistantAppended = true;
        if (!streamed) {
          this.streamedText = "";
          this.streamedThinking = "";
          this.emit({ type: "message_start", message: message as AgentMessage });
          this.emitUnsent(message);
        }
        await this.onMessageEnd(entry);
      } else {
        this.emit({ type: "message_start", message: message as AgentMessage });
        await this.onMessageEnd(entry);
      }
    }
    for (const end of toolEnds) if (end.entry === undefined) this.onToolEnd(end.toolCallId, end.toolName, undefined);
  }

  private onRunTransition(was: LiveState, now: LiveState): Promise<void> | undefined {
    const runBefore = was.run;
    const run = now.run;
    const sameRun = run !== undefined && runBefore !== undefined
      && (run.inputs.length > 0 && runBefore.inputs.length > 0 ? run.inputs[0] === runBefore.inputs[0] : run.taskId === runBefore.taskId);
    if (runBefore !== undefined && run?.taskId !== runBefore.taskId) {
      const message = this.lastAssistant ?? this.messages.at(-1);
      if (message) this.emit({ type: "turn_end", message, toolResults: [] });
    }
    if (runBefore !== undefined && !sameRun) {
      return this.finishRunAndContinueTransition(was, now, runBefore, run, sameRun);
    }
    this.completeRunTransition(was, now, runBefore, run, sameRun);
    return undefined;
  }

  private async finishRunAndContinueTransition(
    was: LiveState,
    now: LiveState,
    runBefore: LiveState["run"],
    run: LiveState["run"],
    sameRun: boolean,
  ): Promise<void> {
    if (now.runFailure?.reason === "aborted") this.runAborted = true;
    this.repeat = { call: "", count: 0 };
    this.toolCallArgs.clear();
    await this.onRunEnd();
    this.completeRunTransition(was, now, runBefore, run, sameRun);
  }

  private completeRunTransition(
    was: LiveState,
    now: LiveState,
    runBefore: LiveState["run"],
    run: LiveState["run"],
    sameRun: boolean,
  ): void {
    const compactions = now.compactions;
    if (compactions && compactions.length > 0) {
      const compactionsBefore = was.compactions ?? [];
      for (let i = 0; i < compactions.length; i += 1) {
        const compaction = compactions[i]!;
        if (!compactionsBefore.some(item => item.taskId === compaction.taskId)) {
          this.emit({ type: "compaction_start", reason: compaction.trigger === "overflow" ? "overflow" : compaction.trigger === "manual" ? "manual" : "threshold" });
        }
      }
    }
    if (run !== undefined && !sameRun) {
      this.runAborted = false;
      if (this.steerPhase !== "idle") this.clearSkippedEnd();
      else {
        let start = this.messages.length;
        while (start > 0 && (this.messages[start - 1]!.role === "user" || this.messages[start - 1]!.role === "custom")) start -= 1;
        this.runStart = start;
        this.busy = true;
        this.emit({ type: "agent_start" });
      }
    }
    if (run !== undefined && run.taskId !== runBefore?.taskId) this.emit({ type: "turn_start" });
  }

  private blankAssistant(): AssistantMessage {
    return {
      role: "assistant", content: [], api: this.modelRef.api, provider: this.modelRef.provider, model: this.modelRef.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: Date.now(),
    };
  }

  private emitUnsent(message: AssistantMessage): void {
    let text = "";
    let thinking = "";
    for (const block of message.content) {
      if (block.type === "text") text = text === "" ? block.text : text + block.text;
      else if (block.type === "thinking") thinking = thinking === "" ? block.thinking : thinking + block.thinking;
    }
    if (text === this.streamedText && thinking === this.streamedThinking) return;
    const textDelta = unsentDelta(text, this.streamedText);
    const thinkingDelta = unsentDelta(thinking, this.streamedThinking);
    this.streamedText = text;
    this.streamedThinking = thinking;
    if (thinkingDelta) this.emit({ type: "message_update", message, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thinkingDelta, partial: message } });
    if (textDelta) this.emit({ type: "message_update", message, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: textDelta, partial: message } });
  }

  private async onMessageEnd(entry: EntryRecord): Promise<void> {
    const stored = entry.model?.[0];
    if (!stored || stored.role === "system") return;
    const message = withoutRetryMark(stored);
    if (message.role === "assistant" && this.retryAttempt !== undefined) {
      this.emit({ type: "auto_retry_end", success: message.stopReason !== "error" && message.stopReason !== "aborted", attempt: this.retryAttempt });
      this.retryAttempt = undefined;
    }
    const previous = this.messages.at(-1);
    if (message.role === "assistant" && previous?.role === "assistant" && previous.stopReason === "error") this.messages.pop();
    this.messages.push(message as AgentMessage);
    if (!this.hasDurableStorage) this.options.persistence?.appendMessage(message as AgentMessage);
    if (message.role === "assistant") this.emitUnsent(message);
    this.emit({ type: "message_end", message: message as AgentMessage });
    if (message.role === "assistant") this.lastAssistant = message;
  }

  private onToolEnd(toolCallId: string, toolName: string, entry: EntryRecord | undefined): void {
    const message = entry?.model?.[0];
    const result = message?.role === "toolResult" ? guideResultForModel(message) : interruptedResult(toolCallId, toolName);
    this.emit({ type: "tool_execution_end", toolCallId, toolName, result, isError: result.isError });
  }

  private async onRunEnd(): Promise<void> {
    await this.flushPersistence();
    if (this.steerPhase !== "idle") {
      this.steerPhase = "end_deferred";
      clearTimeout(this.skippedEndTimer);
      this.skippedEndTimer = setTimeout(() => { if (this.steerPhase === "end_deferred") { this.clearSkippedEnd(); void this.onRunEnd(); } }, 3_000);
      return;
    }
    const end: AgentSessionEvent = { type: "agent_end", messages: this.messages.slice(this.runStart), willRetry: false };
    if (this.retryAttempt !== undefined) {
      this.emit({ type: "auto_retry_end", success: false, attempt: this.retryAttempt });
      this.retryAttempt = undefined;
    }
    this.busy = false;
    this.emit(end);
    this.markRunEnd?.();
    this.markRunEnd = undefined;
    if (this.prompts === 0) this.emit({ type: "agent_settled", aborted: this.runAborted });
  }

  private noteRepeat(name: string, args: unknown, content: readonly (TextContent | ImageContent)[]): string | null {
    // WHY: skip canonicalizing arguments and normalizing multi-48KB tool outputs on untracked tools, and defer output string normalization until consecutive identical calls actually occur.
    if (!REPEAT_TRACKED_TOOLS.has(name) || !hasRepeatText(content)) { this.repeat = { call: "", count: 0 }; return null; }
    const call = `${name} ${canonicalValue(args)}`;
    if (call !== this.repeat.call) {
      this.repeat = { call, rawContent: content, count: 1 };
      return null;
    }
    const prevResult = this.repeat.result ?? (this.repeat.rawContent ? normalizeRepeatText(this.repeat.rawContent) : "");
    const result = normalizeRepeatText(content);
    if (!result) { this.repeat = { call: "", count: 0 }; return null; }
    const same = result === prevResult;
    this.repeat = { call, result, count: same ? this.repeat.count + 1 : 1 };
    return this.repeat.count >= REPEAT_NOTE_AT ? `[框架说明] 这是连续第 ${this.repeat.count} 次同样的调用，结果没有变化。如果在等页面变化，先等待再读（例如 browser.sleep 或 wait_for）；否则请换一种做法。` : null;
  }

  private observe(context: Parameters<Parameters<typeof streamThrough>[1]>[0]): void {
    this.modelCalledAt = Date.now();
    if (!this.options.onModelRequest) return;
    try {
      const observation: ModelRequestObservation = {
        systemPrompt: getCurrentSystemPrompt(context.messages),
        tools: getCurrentTools(context.messages).map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
        messages: context.messages.filter(message => message.role !== "system"),
        ...(this.lastWarm ? { promptWarm: { sinceMs: Date.now() - this.lastWarm.startedAt, ms: this.lastWarm.endedAt === undefined ? null : this.lastWarm.endedAt - this.lastWarm.startedAt, outcome: this.lastWarm.outcome } } : {}),
      };
      this.options.onModelRequest(observation);
    } catch {  }
  }

  private emit(event: AgentSessionEvent): void {
    for (const listener of this.listeners) listener(event);
    if (OBSERVED_EVENTS.has(event.type)) this.hookChain = this.hookChain.then(() => this.hooks.notify(event));
  }
}

const NO_ENTRIES: readonly EntryRecord[] = [];

function entriesAddedAfter(entries: readonly EntryRecord[], lastSeenId: number): EntryRecord[] {
  let index = entries.length;
  while (index > 0 && entries[index - 1]!.id > lastSeenId) index -= 1;
  return index === entries.length ? [] : entries.slice(index);
}

export function customText(content: CustomAppMessage["content"]): string {
  return typeof content === "string" ? content : content.map(part => part.type === "text" ? part.text : "").join("");
}

function hasRepeatText(content: readonly (TextContent | ImageContent)[]): boolean {
  for (const part of content) {
    if (part.type === "text" && /\S/.test(part.text)) return true;
  }
  return false;
}

function normalizeRepeatText(content: readonly (TextContent | ImageContent)[]): string {
  return content.map(part => (part.type === "text" ? part.text : "")).join("\n").replace(/\s+/g, " ").trim();
}

function restoreCustomEntry(entry: EntryRecord): CustomAppMessage | null {
  if (entry.kind !== CUSTOM_ENTRY_KIND || !entry.data || typeof entry.data !== "object") return null;
  const data = entry.data as Record<string, unknown>;
  if (typeof data.customType !== "string" || typeof data.display !== "boolean" || typeof data.timestamp !== "number") return null;
  if (typeof data.content !== "string" && !Array.isArray(data.content)) return null;
  return {
    role: "custom",
    customType: data.customType,
    content: data.content as CustomAppMessage["content"],
    display: data.display,
    ...(data.details !== undefined ? { details: data.details } : {}),
    timestamp: data.timestamp,
  };
}

function interruptedResult(toolCallId: string, toolName: string): ToolResultMessage {
  return { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: isAbortableUserWaitTool(toolName) ? USER_WAIT_ABORTED_RESULT_TEXT : `Tool ${toolName} was interrupted before it finished. Read the page again before doing anything that changes it.` }], isError: true, timestamp: Date.now() };
}

function textOf(message: Message): string {
  if (message.role !== "user" && message.role !== "toolResult") return "";
  return typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? part.text : "").join("");
}

function runFloor(messages: readonly Message[], input: string | undefined): number {
  const isInput = (message: Message) => message.role === "user" && (input === undefined ? !textOf(message).startsWith(RUN_CONTEXT_HEADER) : textOf(message) === input);
  let at = messages.length - 1;
  while (at >= 0 && !isInput(messages[at]!)) at -= 1;
  return at > 0 && textOf(messages[at - 1]!).startsWith(RUN_CONTEXT_HEADER) ? at - 1 : at;
}

function retryable(stream: AssistantMessageEventStream, onError?: (message: AssistantMessage) => void): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of stream) {
      if (event.type === "error") onError?.(event.error);
      if (event.type === "error" && event.reason === "error" && isTransientModelError(event.error) && !isRetryableAssistantError(event.error)) {
        out.push({ ...event, error: { ...event.error, errorMessage: `${event.error.errorMessage ?? ""}${RETRY_MARK}` } });
      } else out.push(event);
    }
    out.end();
  })();
  return out;
}

function withoutRetryMark<T extends Message>(message: T): T {
  return message.role === "assistant" && message.errorMessage?.endsWith(RETRY_MARK) ? { ...message, errorMessage: message.errorMessage.slice(0, -RETRY_MARK.length) } : message;
}

function systemFirst(messages: Message[]): Message[] {
  const at = messages.findIndex(message => message.role === "system");
  return at <= 0 ? messages : [messages[at]!, ...messages.slice(0, at), ...messages.slice(at + 1)];
}

function forModel(messages: readonly Message[]): Message[] {
  return messages.flatMap((message): Message[] => {
    const loose = message as Message | { role: "custom"; content?: string | Array<{ type?: string; text?: string }>; timestamp: number };
    if (loose.role === "custom") {
      const content = loose.content;
      const text = typeof content === "string" ? content : (content ?? []).map(part => part.type === "text" ? part.text ?? "" : "").join("");
      return text ? [{ role: "user", content: text, timestamp: loose.timestamp }] : [];
    }
    return message.role === "system" || message.role === "user" || message.role === "assistant" || message.role === "toolResult" ? [historyForModel(message)] : [];
  });
}

type LiveToolSlot = NonNullable<LiveState["tools"]>[number];
type ToolEndRecord = { toolCallId: string; toolName: string; entry: EntryRecord | undefined };

const EMPTY_LIVE: LiveState = {};
const NO_TOOL_ENDS: readonly ToolEndRecord[] = [];

function findToolSlot(
  slots: readonly LiveToolSlot[] | undefined,
  byCallId: ReadonlyMap<string, LiveToolSlot> | undefined,
  callId: string,
): LiveToolSlot | undefined {
  if (!slots || slots.length === 0) return undefined;
  if (byCallId) return byCallId.get(callId);
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    if (slot.callId === callId) return slot;
  }
  return undefined;
}

function unsentDelta(next: string, prev: string): string {
  if (next === prev) return "";
  if (prev.length === 0) return next;
  // WHY: V8 String.prototype.startsWith 在未拍平的深层 ConsString 上逐字符遍历树节点呈立方级退化；先 slice 触发单次原地拍平再等值比对，同时完整保留非前缀改写时的整段重发行为。
  return next.length > prev.length && next.slice(0, prev.length) === prev ? next.slice(prev.length) : next;
}

function collectToolEnds(was: LiveState, now: LiveState, added: readonly EntryRecord[]): readonly ToolEndRecord[] {
  const beforeList = was.tools;
  const slots = now.tools;
  if ((!beforeList || beforeList.length === 0) && (!slots || slots.length === 0)) return NO_TOOL_ENDS;
  if (beforeList === slots && beforeList !== undefined) {
    let anyDoneWithoutBefore = false;
    for (let i = 0; i < beforeList.length; i += 1) {
      if (beforeList[i]!.status === "done") { anyDoneWithoutBefore = true; break; }
    }
    if (!anyDoneWithoutBefore) return NO_TOOL_ENDS;
  }
  const beforeByCallId = beforeList && beforeList.length > 8 ? new Map(beforeList.map(slot => [slot.callId, slot])) : undefined;
  const nowByCallId = slots && slots.length > 8 ? new Map(slots.map(slot => [slot.callId, slot])) : undefined;
  let ends: ToolEndRecord[] | null = null;
  const resultOf = (callId: string) => added.find(entry => {
    const message = entry.model?.[0];
    return message?.role === "toolResult" && message.toolCallId === callId;
  });
  const pushEnd = (callId: string, name: string, entryId: number | undefined) => {
    const entry = entryId === undefined ? resultOf(callId) : added.find(candidate => candidate.id === entryId) ?? resultOf(callId);
    ends ??= [];
    ends.push({ toolCallId: callId, toolName: name, entry });
  };
  if (beforeList) {
    for (let i = 0; i < beforeList.length; i += 1) {
      const previous = beforeList[i]!;
      if (previous.status === "done") continue;
      const slot = findToolSlot(slots, nowByCallId, previous.callId);
      if (slot?.status === "done") pushEnd(previous.callId, previous.name, slot.entry);
      else if (slot === undefined) pushEnd(previous.callId, previous.name, undefined);
    }
  }
  if (slots) {
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      if (slot.status === "done" && findToolSlot(beforeList, beforeByCallId, slot.callId) === undefined) {
        pushEnd(slot.callId, slot.name, slot.entry);
      }
    }
  }
  return ends ?? NO_TOOL_ENDS;
}

function withStream(models: Models, streamSimple: Models["streamSimple"], current: () => Model<Api> | undefined): Models {
  return new Proxy(models, {
    get(target, prop, receiver) {
      if (prop === "streamSimple") return streamSimple;
      if (prop === "getModel") return (provider: string, id: string) => target.getModel(provider, id) ?? (current()?.provider === provider && current()?.id === id ? current() : undefined);
      // WHY: pi-durable 1.10 wraps models via withClientIdentity, which binds getAuth; test doubles may omit getAuth.
      if (prop === "getAuth") return typeof target.getAuth === "function" ? target.getAuth.bind(target) : async () => undefined;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}
