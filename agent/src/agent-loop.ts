import { isContextOverflow, type Api, type AssistantMessage, type Model, type Models } from "@earendil-works/pi-ai";
import { isTransientModelError, permanentModelErrorKind } from "../../shared/provider-busy.js";
import { isModelTimeoutError } from "../../shared/user-facing.js";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession, AgentSessionEvent, AgentSessionEventListener, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

export interface HistoryMessage {
  timestamp?: number;
  role: "user" | "assistant";
  text: string;
  images?: import("@earendil-works/pi-ai").ImageContent[];
}

export interface AgentLoop extends Pick<
  AgentSession,
  | "abort" | "dispose" | "getActiveToolNames" | "getToolDefinition" | "isStreaming"
  | "model" | "prompt" | "sendCustomMessage" | "sessionId" | "setActiveToolsByName" | "setModel" | "steer" | "subscribe"
> {
  clearQueue(unread?: readonly string[]): ReturnType<AgentSession["clearQueue"]> & { withdrawn?: Promise<boolean> };
  readonly agent: {
    readonly state: Pick<AgentSession["agent"]["state"], "tools" | "messages">;
    continue(): Promise<void>;
    waitForIdle(): Promise<void>;
  };
  readonly sessionManager: {
    appendCustomEntry(customType: string, data?: Parameters<SessionManager["appendCustomEntry"]>[1]): string | Promise<string>;
    getBranch(): ReturnType<SessionManager["getBranch"]>;
  };
  replaceHistory?(turns: readonly HistoryMessage[], windowStart?: import("../../shared/protocol.js").HistoryBoundary): Promise<void>;
  flushPersistence?(): Promise<void>;
  readonly systemPrompt: string;
  retryGate?: (message: AssistantMessage) => boolean;
  resume?(): Promise<void>;
  warmPromptCache?(next: { toolNames: readonly string[]; systemPrompt: (base: string) => string }): Promise<"sent" | "skipped" | "aborted" | "error">;
  readonly keepsRunAfterDisconnect?: boolean;
  interruptText?(): boolean;
  showsPageText?(text: string): boolean;
}

export interface ModelCallUsage { input: number; output: number; cacheRead: number; cacheWrite: number }

export interface ModelCallRecord {
  job: string;
  model: string;
  outcome: "ok" | "error" | "aborted";
  ms: number;
  usage: ModelCallUsage | null;
  inputChars?: number;
}

export interface ModelPortObserver {
  onWait: (wait: { provider: string; purpose: "main" | "side"; waitedMs: number }) => void;
  onCall: (call: ModelCallRecord) => void;
}

export type ModelPort = Pick<ModelRuntime, "completeSimple" | "getAvailable" | "getModel" | "streamSimple"> & {
  fastModel?: () => Model<Api> | undefined;
  backupModel?: () => Model<Api> | undefined;
  backupModels?: () => readonly Model<Api>[];
  isProviderBusy?: (provider: string) => boolean;
  isCatalogListed?: (provider: string, id: string) => boolean;
  providerName?: (provider: string) => string | undefined;
  observe?: (observer: ModelPortObserver) => ModelPort;
  pi?: Models;
};

export interface ModelQueueOptions {
  userWaiting?: true;
  job?: string;
  onQueued?: (sent: Promise<void>) => void;
}

export function userWaiting<T extends object>(options: T): T & ModelQueueOptions {
  return { ...options, userWaiting: true };
}

export class RunNotStarted extends Error {
  constructor() {
    super("本轮已取消，没有启动模型或操作页面。");
    this.name = "RunNotStarted";
  }
}

const MODEL_SWITCH_BACK_AFTER_MS = 5 * 60_000;
export const BACKUP_TIMEOUT_THRESHOLD = 2;
export const BACKUP_COOLDOWN_MS = 10 * 60_000;

export interface BackupHealthRecord {
  consecutiveFailures: number;
  lastFailureAt: number;
  cooldownUntil: number;
}

class BackupHealthWindow {
  private readonly records = new Map<string, BackupHealthRecord>();

  recordFailure(modelKey: string, now = Date.now()): BackupHealthRecord {
    const prev = this.records.get(modelKey);
    const stale = !!prev && prev.cooldownUntil === 0 && now - prev.lastFailureAt > BACKUP_COOLDOWN_MS;
    const consecutiveFailures = (stale || !prev ? 0 : prev.consecutiveFailures) + 1;
    const cooldownUntil = consecutiveFailures >= BACKUP_TIMEOUT_THRESHOLD ? now + BACKUP_COOLDOWN_MS : 0;
    const next: BackupHealthRecord = { consecutiveFailures, lastFailureAt: now, cooldownUntil };
    this.records.set(modelKey, next);
    return next;
  }

  recordSuccess(modelKey: string): void {
    this.records.delete(modelKey);
  }

  isCoolingDown(modelKey: string, now = Date.now()): boolean {
    const record = this.records.get(modelKey);
    return !!record && record.cooldownUntil > now;
  }

  snapshot(modelKey: string): BackupHealthRecord | undefined {
    const record = this.records.get(modelKey);
    return record ? { ...record } : undefined;
  }

  reset(): void {
    this.records.clear();
  }
}

const backupHealth = new BackupHealthWindow();

export function noteBackupFailure(model: string, now = Date.now()): BackupHealthRecord {
  return backupHealth.recordFailure(model, now);
}

export function noteBackupSuccess(model: string): void {
  backupHealth.recordSuccess(model);
}

export function isBackupCoolingDown(model: string, now = Date.now()): boolean {
  return backupHealth.isCoolingDown(model, now);
}

export function backupHealthState(model: string): BackupHealthRecord | undefined {
  return backupHealth.snapshot(model);
}

export function resetBackupHealth(): void {
  backupHealth.reset();
}

function modelKey(model: Pick<Model<Api>, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

function isUnresponsiveBackupError(message: AssistantMessage): boolean {
  if (message.stopReason !== "error") return false;
  return isModelTimeoutError(message.errorMessage ?? "") || isTransientModelError(message);
}

function findFailedAssistantIndex(messages: readonly AgentMessage[], failedMessage: AssistantMessage | undefined): number {
  if (!failedMessage || failedMessage.stopReason !== "error") return -1;
  const exact = messages.lastIndexOf(failedMessage);
  if (exact >= 0) return exact;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "assistant" && msg.stopReason === "error"
      && msg.timestamp === failedMessage.timestamp && msg.errorMessage === failedMessage.errorMessage) return i;
  }
  return -1;
}

export function withModelFailover(
  loop: AgentLoop,
  models: ModelPort,
  backupPattern: string | undefined,
  onSwitch: (from: string, to: string, reason: "fallback" | "restore") => void,
): AgentLoop {
  if (!backupPattern && !models.backupModel && !models.backupModels) return loop;

  return new FailoverLoop(loop, models, backupPattern, onSwitch);
}

class FailoverLoop implements AgentLoop {
  private readonly listeners = new Set<AgentSessionEventListener>();
  private readonly unsubscribe: () => void;
  private heldEnd: Extract<AgentSessionEvent, { type: "agent_end" }> | undefined;
  private phase: "idle" | "running" | "stopping" | "stopped" = "idle";
  private get running(): boolean { return this.phase === "running" || this.phase === "stopping"; }
  private get stopped(): boolean { return this.phase === "stopping" || this.phase === "stopped"; }
  private switchedThisRun = false;
  private lastBackupFailed = false;
  private readonly triedThisRun = new Set<string>();
  private innerAborted = false;
  private fallback: { at: number; primary: Model<Api> } | null = null;
  private readonly idleWaiters: Array<() => void> = [];

  constructor(
    private readonly inner: AgentLoop,
    private readonly models: ModelPort,
    private readonly backupPattern: string | undefined,
    private readonly onSwitch: (from: string, to: string, reason: "fallback" | "restore") => void,
  ) {
    this.unsubscribe = inner.subscribe(event => this.onEvent(event));
    inner.retryGate = message => this.allowRetry(message);
  }

  get agent(): AgentLoop["agent"] {
    const inner = this.inner.agent;

    return {
      get state() { return inner.state; },
      continue: () => inner.continue(),
      waitForIdle: () => this.waitForIdle(),
    };
  }
  get sessionManager() { return this.inner.sessionManager; }
  async replaceHistory(turns: readonly HistoryMessage[], windowStart?: import("../../shared/protocol.js").HistoryBoundary) {
    if (!this.inner.replaceHistory) throw new Error("当前会话不支持修改记录。");
    await this.inner.replaceHistory(turns, windowStart);
  }
  showsPageText(text: string) { return this.inner.showsPageText?.(text) ?? true; }
  flushPersistence() { return this.inner.flushPersistence?.() ?? Promise.resolve(); }
  get model() { return this.inner.model; }

  get systemPrompt() { return this.inner.systemPrompt; }
  get sessionId() { return this.inner.sessionId; }
  get isStreaming() { return this.running || this.inner.isStreaming; }

  prompt(...args: Parameters<AgentLoop["prompt"]>): Promise<void> {
    if (this.running && !this.inner.isStreaming) return this.waitForIdle().then(() => this.prompt(...args));

    if (this.inner.isStreaming) return this.inner.prompt(...args);

    return this.run(async () => {
      await this.switchBackIfDue();
      await this.inner.prompt(...args);
    });
  }

  resume(): Promise<void> {
    return this.run(() => this.continueRun());
  }

  sendCustomMessage(...args: Parameters<AgentLoop["sendCustomMessage"]>): Promise<void> {
    if (this.running && !this.inner.isStreaming && args[1]?.triggerTurn) {
      return this.waitForIdle().then(() => this.sendCustomMessage(...args));
    }

    if (!args[1]?.triggerTurn || this.inner.isStreaming) return this.inner.sendCustomMessage(...args);

    return this.run(() => this.inner.sendCustomMessage(...args));
  }

  steer(...args: Parameters<AgentLoop["steer"]>) { return this.inner.steer(...args); }
  warmPromptCache(...args: Parameters<NonNullable<AgentLoop["warmPromptCache"]>>) { return this.inner.warmPromptCache?.(...args) ?? Promise.resolve("skipped" as const); }
  get keepsRunAfterDisconnect() { return this.inner.keepsRunAfterDisconnect === true; }
  interruptText() { return this.inner.interruptText?.() ?? false; }
  clearQueue(unread?: readonly string[]) { return this.inner.clearQueue(unread); }
  getActiveToolNames() { return this.inner.getActiveToolNames(); }
  getToolDefinition(name: string) { return this.inner.getToolDefinition(name); }
  setActiveToolsByName(names: string[]) { return this.inner.setActiveToolsByName(names); }
  setModel(model: Model<Api>) {
    this.fallback = null;

    return this.inner.setModel(model);
  }

  subscribe(listener: AgentSessionEventListener): () => void {
    this.listeners.add(listener);

    return () => { this.listeners.delete(listener); };
  }

  async abort(): Promise<void> {
    this.phase = this.running ? "stopping" : "stopped";
    await this.inner.abort();
    await this.waitForIdle();
  }

  dispose(): void {
    this.phase = this.running ? "stopping" : "stopped";
    this.unsubscribe();
    this.listeners.clear();
    this.inner.dispose();
  }

  private async run(start: () => Promise<void>): Promise<void> {
    this.phase = "running";
    this.switchedThisRun = false;
    this.lastBackupFailed = false;
    this.triedThisRun.clear();
    this.innerAborted = false;

    try {
      await start();
      while (this.heldEnd && !this.stopped) {
        const failed = this.heldEnd;
        const previous = this.inner.model;
        if (!previous || this.stopped) break;

        const failedMessage = lastAssistant(failed.messages);
        const messages = this.inner.agent.state.messages;
        const index = findFailedAssistantIndex(messages, failedMessage);
        if (index < 0) break;

        const backup = await this.acquireBackup(previous);
        if (!backup || this.stopped) break;

        const from = modelKey(previous);
        const to = modelKey(backup);
        const primary = this.fallback?.primary ?? previous;
        this.switchedThisRun = true;
        this.lastBackupFailed = false;
        this.triedThisRun.add(from);
        this.triedThisRun.add(to);
        this.fallback = { at: Date.now(), primary };
        await this.inner.sessionManager.appendCustomEntry("sideagent-model-fallback-v1", { from, to });
        this.onSwitch(from, to, "fallback");
        if (this.stopped) return;
        this.heldEnd = undefined;
        // WHY: 只剔除失败的错误助手消息，完整保留本轮已读页面证据与已完成工具结果，续做时不重跑动作。
        this.inner.agent.state.messages = [...messages.slice(0, index), ...messages.slice(index + 1)];

        if (this.stopped) return;

        await this.continueRun();
      }
    } catch (error) {
      if (this.heldEnd) return;

      throw error;
    } finally {
      if (this.heldEnd) {
        this.emit(this.heldEnd);
        this.heldEnd = undefined;
      }
      if (this.lastBackupFailed && this.fallback && !this.stopped) {
        // WHY: 备用模型本次也失败时立即还原主模型并通知上层，避免后续轮次粘滞死备用或侧栏模型标签失步。
        const { primary } = this.fallback;
        const failedBackup = this.inner.model;
        this.fallback = null;
        if (await this.inner.setModel(primary).then(() => true, () => false) && failedBackup && modelKey(failedBackup) !== modelKey(primary)) {
          this.onSwitch(modelKey(failedBackup), modelKey(primary), "restore");
        }
      }

      this.triedThisRun.clear();
      const aborted = this.stopped || this.innerAborted;
      this.phase = this.stopped ? "stopped" : "idle";
      this.emit({ type: "agent_settled", aborted });

      for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }

  private async switchBackIfDue(): Promise<void> {
    const fallback = this.fallback;
    const backup = this.inner.model;

    if (!fallback || !backup) return;
    const due = Date.now() - fallback.at >= MODEL_SWITCH_BACK_AFTER_MS;
    if (!due && !backupHealth.isCoolingDown(modelKey(backup))) return;
    const { primary } = fallback;

    this.fallback = null;

    if (!await this.inner.setModel(primary).then(() => true, () => false)) return;

    this.onSwitch(modelKey(backup), modelKey(primary), "restore");
  }

  private onEvent(event: AgentSessionEvent): void {
    if (event.type === "agent_end") {
      this.observeBackupOutcome(event);
      if (this.shouldSwitch(event)) {
        this.heldEnd = event;

        return;
      }
    }

    if (event.type === "agent_settled" && this.running) {
      if (event.aborted) this.innerAborted = true;
      return;
    }

    this.emit(event);
  }

  private observeBackupOutcome(event: Extract<AgentSessionEvent, { type: "agent_end" }>): void {
    if (event.willRetry) return;
    if (!this.switchedThisRun && !this.isOnFallbackModel()) return;
    const model = this.inner.model;
    const message = lastAssistant(event.messages);
    if (!model || !message || message.stopReason === "aborted") return;
    const key = modelKey(model);
    if (message.stopReason !== "error") {
      backupHealth.recordSuccess(key);
      this.lastBackupFailed = false;
      return;
    }
    if (isContextOverflow(message, model.contextWindow)) return;
    this.lastBackupFailed = true;
    if (isUnresponsiveBackupError(message)) backupHealth.recordFailure(key);
  }

  private shouldSwitch(event: Extract<AgentSessionEvent, { type: "agent_end" }>): boolean {
    if (event.willRetry) return false;

    const message = lastAssistant(event.messages);

    return !!message && this.canSwitch(message);
  }

  private isOnFallbackModel(): boolean {
    const current = this.inner.model;
    return !!this.fallback && !!current && modelKey(current) !== modelKey(this.fallback.primary);
  }

  private allowRetry(message: AssistantMessage): boolean {
    if (this.stopped) return false;
    // WHY: 切到备用模型后绝不再对失联/超时备用触发二次自动重试，防止多等数分钟空耗。
    if (this.switchedThisRun || this.isOnFallbackModel()) return false;
    const current = this.inner.model;
    if (current && backupHealth.isCoolingDown(modelKey(current))) return false;
    return !this.canSwitch(message);
  }

  private canSwitch(message: AssistantMessage): boolean {
    const model = this.inner.model;
    if (this.stopped || !model) return false;
    if (isContextOverflow(message, model.contextWindow)) return false;
    // WHY: OpenDesign gateway node switches can briefly return 404 model_not_found for an active catalog model; fail over to backup instead of dropping the user run.
    const listedMissing = message.stopReason === "error" && permanentModelErrorKind(message.errorMessage) === "missing"
      && this.models.isCatalogListed?.(model.provider, model.id) === true;
    if (!isTransientModelError(message) && !listedMissing && !(message.stopReason === "error" && isModelTimeoutError(message.errorMessage ?? ""))) return false;
    return this.orderedCandidates(model).length > 0;
  }

  private candidateModels(): Model<Api>[] {
    const raw: Array<Model<Api> | undefined> = [];
    if (this.backupPattern) {
      for (const part of this.backupPattern.split(",")) {
        const pattern = part.trim();
        const slash = pattern.indexOf("/");
        if (slash <= 0 || slash === pattern.length - 1) continue;
        raw.push(this.models.getModel(pattern.slice(0, slash), pattern.slice(slash + 1)));
      }
    } else {
      if (this.models.backupModels) raw.push(...this.models.backupModels());
      if (this.models.backupModel) raw.push(this.models.backupModel());
    }
    const seen = new Set<string>();
    const unique: Model<Api>[] = [];
    for (const model of raw) {
      if (!model) continue;
      const key = modelKey(model);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(model);
    }
    return unique;
  }

  private orderedCandidates(current: Model<Api>, now = Date.now()): Model<Api>[] {
    const currentKey = modelKey(current);
    const configured = this.candidateModels().filter(model => modelKey(model) !== currentKey);
    const remaining = configured.filter(model => !this.triedThisRun.has(modelKey(model)));
    if (!remaining.length) return [];
    const healthy = remaining.filter(model => !backupHealth.isCoolingDown(modelKey(model), now));
    if (healthy.length > 0) return healthy;
    // WHY: 单备用处于冷却期直接跳过，避免反复空等失联备用；多备用全部冷却时保留最后一个做保底尝试不死锁。
    if (configured.length > 1 && !this.switchedThisRun) return [remaining[remaining.length - 1]!];
    return [];
  }

  private async acquireBackup(previous: Model<Api>): Promise<Model<Api> | undefined> {
    const candidates = this.orderedCandidates(previous);
    for (const candidate of candidates) {
      if (this.stopped) return undefined;
      let usable: Model<Api> | undefined = candidate;
      if (this.backupPattern) {
        const available = await this.models.getAvailable(candidate.provider).catch(() => []);
        usable = available.find(model => model.provider === candidate.provider && model.id === candidate.id);
      }
      if (!usable || this.stopped) {
        this.triedThisRun.add(modelKey(candidate));
        continue;
      }
      if (await this.inner.setModel(usable).then(() => true, () => false)) return usable;
      this.triedThisRun.add(modelKey(usable));
    }
    return undefined;
  }

  private continueRun(): Promise<void> {
    return this.inner.resume ? this.inner.resume() : this.inner.agent.continue();
  }

  private emit(event: AgentSessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private waitForIdle(): Promise<void> {
    if (!this.running) return this.inner.agent.waitForIdle();

    return new Promise(resolve => { this.idleWaiters.push(resolve); });
  }
}

function lastAssistant(messages: readonly AgentMessage[]): AssistantMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];

    if (message?.role === "assistant") return message;
  }

  return undefined;
}
