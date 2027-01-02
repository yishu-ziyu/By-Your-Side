import {immediateNavigation} from './live-navigation.js';
import {runDirect, type DirectAction} from './voice-direct.js';
import type {ToolContract} from '../../shared/protocol.js';
import { demonstrationInputs, type DemonstrationPlan } from "../../shared/demonstrated-skill.js";
import { schemaMatches } from "../../shared/learned-operations.js";
import { demonstrationSchema, runDemonstration } from "./demonstrated-skills.js";
import { PausableAbort } from "./program-budget.js";
import { SideCallError } from "./side-judgment.js";
import type { ReadingKind } from "../../shared/reading.js";
import { realtimeBrowserError, validateRealtimeBrowserTool, type RealtimeBrowserCall } from './realtime-browser-tools.js';
import type { VoiceInputContext } from '../../shared/voice.js';
import {isMerged, TaskQueue, type QueuedTask} from "./task-queue.js";
import {TASK_CHECKPOINT_UNAVAILABLE} from '../../shared/task-recovery.js';
import {answerSpeech} from '../../shared/answer-cards.js';
import { ReadingRequests, ReadingSetupError } from "./reading.js";
import { PagePointRequests } from "./page-point.js";
import { isHostDirectCallId } from "./host-direct-call.js";
import type { UserInputOptions } from "./session.js";
import {VoicePlanStore,type VoicePlanStep,type VoiceProposal} from "./voice-plan-store.js";
import {isControlConfirm,isControlReject,isProposalConfirm} from "./voice-confirm.js";
import { createHash, randomUUID } from "node:crypto";
import {
  DEFAULT_CONVERSATION_ID, CONVERSATION_TITLE_MAX, isLeadSession, normalizeConversationId,
  type ClientMessage, type ConversationSummary, type ServerMessage,
  type PageContext,
} from "../../shared/protocol.js";
import type { UserDelivery, UserDeliveryKind, UserDeliveryStream } from "../../shared/voice.js";
import { deliveryTextWithNote } from "../../shared/voice.js";
import { createUserDelivery, projectDeliveryFacts, factsForDelivery } from "./user-delivery.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import type { createConversationRuntime } from "./conversation-runtime.js";
import type { MemoryStore } from "./memory-store.js";
import type { MemoryEntry } from "../../shared/memory.js";
import { MEMORY_ASK_EXPIRED, MemoryAskClosed } from "./memory-runtime.js";
import { TaskProgress } from "./task-progress.js";
import { TaskContinuationObserver } from './task-continuation.js';
import type { TaskContinuation } from '../../shared/task-continuation.js';
import type { TaskProgressSnapshot, UserDeliveryFacts, VoiceRouteContext, VoiceRouteResult, VoiceTarget } from "../../shared/voice.js";
import { projectTaskView, undoneAttempts } from "../../shared/task-view.js";
import { isTaskActionRequest, type TaskActionRequest, type TaskReceipt } from "../../shared/task-actions.js";
import { TaskDispatcher, TaskActionRejected, TaskActionFailed } from "./task-dispatcher.js";
import {normalizeSpeech,progressSpeech} from './voice-receipt.js';
import {TaskControlBroker} from './task-control.js';
import {VoiceTurnGate} from './voice-turn.js';
import {isFactFreeClosedUtterance,isVoiceBackchannel,isVoiceSilenceRequest,type VoiceIntentPlan} from './voice-intent.js';
import {matchQuickNavTab,parseQuickNavIntent} from '../../shared/quick-nav.js';
import type {VoiceTurnPreparation} from './voice-model.js';
import { VoiceIntentError } from "./voice-errors.js";
import { FollowUpJournal, type FollowUp } from './follow-up-journal.js';
import {pageRecoveryKey} from './task-recovery.js';
import {redactTaskSecrets, type TaskHistoryStore} from './task-history.js';
import { runLearnedOperation, type LearnedOperationStore } from './learned-operations.js';
import type { SiteNotesStore } from './site-notes.js';
import {memoryHostOfUrl} from '../../shared/memory.js';
import type {BrowseHabit} from '../../shared/browse-habits.js';
import {asksUser} from './goal-check.js';
import {endingFromResults,resultHasWriteEffect,resultLocksWhenUnknown} from '../../shared/task-results.js';
import { outcomeOf, queueEndOf, recordStateOf, stateIs } from '../../shared/task-state.js';
import type {TaskHistoryEntry} from '../../shared/task-history.js';
import { warmUpStarted } from './warm-connection.js';
import { confirmsHandback, continuationInput, handoffVeto, RESUME_UNCONFIRMED, splitResume } from '../../shared/handoff-choice.js';
import { HELD_BY_OTHER_TASK_ERROR } from "../../shared/control.js";
import { TaskRecordStore } from './task-record-store.js';
import { TASK_RECORD_TEXT_MAX, type TaskRecord } from '../../shared/task-record.js';
import { InProcessLock } from './document-persistence.js';
import { normalizeStaleTextSteer } from './text-task-routing.js';
import { sanitizeTrace } from '../../shared/trace-sanitize.js';
import { inputFingerprint, planInput, sameMaterial, taskRecordId, textInputId, workerId, type InputPlan } from './input-plan.js';
import { attemptId } from '../../shared/task-retry.js';

type Runtime = Awaited<ReturnType<typeof createConversationRuntime>>;
type RetryOutcome = Pick<TaskReceipt, 'action' | 'status' | 'runId' | 'message' | 'recovery' | 'partial'>;

const delivered = (receipt: TaskReceipt) => ['accepted','applied','queued'].includes(receipt.status);

// WHY: 分项里只要有一项重发也没用，整句重发就不该被推荐。
function sharedRecovery(receipts: readonly TaskReceipt[]): NonNullable<TaskReceipt['recovery']> {
  const refused = receipts.filter(receipt => !delivered(receipt));
  return refused.length && refused.every(receipt => receipt.recovery === 'retry') ? 'retry' : 'none';
}

// WHY: 聚合回执是这句话唯一的文字记录。送到了一部分却写成整句没送达，用户重打一遍会把做过的再做一次。
function refusal(message: string, receipts: readonly TaskReceipt[], partial: boolean) {
  return { status: 'rejected' as const, recovery: sharedRecovery(receipts),
    ...(partial ? { partial: true as const, message: `部分未送达：${message}` } : { message }) };
}

type DispatchOptions = UserInputOptions & {rootInput?:string; handoffInput?:string; multipleActions?:boolean; pinnedRun?:boolean};

function isInterruptedResumeText(text:string):boolean { return continuationInput(text)!==null; }

// WHY: 同意继续只在这里拆一次：话里有没有马上继续的指令，要交给续做路径的补充是什么。拆不出来就拒绝。
function resumeConsent(request: TaskActionRequest, handedOver: boolean, input?: DispatchOptions): { amendment?: string } {
  // WHY: 继续按钮不带话。
  if (request.source !== 'voice' && request.text === undefined) return {};
  const text = request.text ?? '';
  // WHY: 只拆出一步时，规划器的复述不能替掉用户原话；拆出多步时，其余内容由各自的步骤送达。
  const said = input?.multipleActions ? text : input?.handoffInput ?? text;
  const compound = continuationInput(said);
  const split = compound ? null : splitResume(said);
  // WHY: 整句确认只管交接。页面没交给用户时，回话不能让人去找不存在的交还按钮。
  const whole = request.source === 'text' && isInterruptedResumeText(text) || confirmsHandback(text);
  if (handoffVeto(input?.handoffInput ?? text) || !compound && !split || handedOver && !whole) {
    throw new TaskActionRejected(handedOver ? "任务仍在暂停。请明确说“继续”或点「交还」。" : "这句没有当作继续，什么都没执行。要接着做，请说“继续”。", 'none');
  }
  const amendment = compound ? compound.amendment : split?.supplement ? said.trim() : undefined;
  return amendment ? { amendment } : {};
}

type StagedRequirement = { keep(): void; revoke(): Promise<void> };

interface ConversationEntry { summary: ConversationSummary; runtime: Runtime; creationRequestId?: string }

function tabOwnerIdle(input: { busy: boolean; snapshot: TaskProgressSnapshot | null }): boolean {
  if (input.busy) return false;
  const snapshot = input.snapshot;

  if (!snapshot) return true;

  return !(['running', 'paused', 'interrupted'].includes(snapshot.state) || snapshot.active.length);
}

function reconcileCancelledRestore(
  savedState: string | undefined,
  progress: TaskProgress,
  summary: ConversationSummary,
  persist: ((snapshot: TaskProgressSnapshot) => void | Promise<void>) | undefined,
  restoredInterrupted: boolean,
): boolean {
  if (savedState !== 'cancelled') return restoredInterrupted;
  progress.abort();
  delete summary.checkpoint;
  summary.state = 'idle';
  void Promise.resolve(persist?.(progress.snapshot())).catch(() => {});

  return false;
}

function shouldRestoreContinuation(restoredResults: TaskProgressSnapshot | null | undefined, savedState: string | undefined): boolean {
  return Boolean(restoredResults?.continuation && savedState !== 'cancelled');
}

function hostOfPageUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function openTaskMatchesRequestSite(request: TaskActionRequest, snapshot: TaskProgressSnapshot, visitedUrls: readonly string[]): boolean {
  if (continuationInput(request.text ?? '') !== null) return true;
  const reqHost = hostOfPageUrl(request.context?.url);
  if (!reqHost) return true;
  const knownHosts = new Set<string>();
  for (const url of [snapshot.goalPage?.url, snapshot.continuation?.url, ...visitedUrls]) {
    const host = hostOfPageUrl(url);
    if (host) knownHosts.add(host);
  }

  return knownHosts.size === 0 || knownHosts.has(reqHost);
}

const WARM_UP_INTERVAL_MS = 30_000;
const MAX_IDLE_ENTRIES = 2;
const TRANSIENT_STREAM_EVENTS: ReadonlySet<string> = new Set([
  "text_delta",
  "thinking_delta",
  "user_delivery_stream",
  "context_usage",
]);

const INTERRUPTED_DROPPED_EVENTS: ReadonlySet<string> = new Set([
  "agent_start",
  "agent_end",
  "turn_start",
  "turn_end",
  "text_delta",
  "thinking_delta",
  "user_delivery",
  "user_delivery_stream",
  "tool_start",
  "tool_end",
]);

function isActiveContinuation(c: Readonly<TaskContinuation> | undefined): boolean {
  return !!c && !["COMPLETED", "STOPPED", "FAILED"].includes(c.state);
}

function syncSummaryContinuation(summary: ConversationSummary, c: Readonly<TaskContinuation> | undefined): boolean {
  const active = isActiveContinuation(c);
  if (active === summary.continuing) return false;
  summary.continuing = active;
  return true;
}

function summaryChanged(before: ConversationSummary | undefined, after: ConversationSummary): boolean {
  if (!before) return true;
  return before.title !== after.title
    || before.state !== after.state
    || before.model !== after.model
    || (before.runId ?? null) !== (after.runId ?? null)
    || before.checkpoint !== after.checkpoint
    || before.ending !== after.ending
    || before.site !== after.site
    || before.isUntitled !== after.isUntitled
    || before.renamed !== after.renamed
    || before.unread !== after.unread
    || before.waiting !== after.waiting
    || before.continuing !== after.continuing
    || before.updatedAt !== after.updatedAt;
}

// WHY: 这些请求是全局的，回答时只借会话编号带回去，不看会话本身
function isEntryFreeMessage(message: ClientMessage): boolean {
  return message.type.startsWith("memory_") || message.type.startsWith("task_history_")
    || message.type === "task_view_query" || message.type === "set_thinking" || message.type === "set_model";
}

function isUntitledConversation(summary: Pick<ConversationSummary, "title" | "isUntitled">): boolean {
  return summary.isUntitled ?? summary.title === "新会话"; // WHY: hardcode-ok 兼容旧存档缺失 isUntitled 字段时的未命名会话回退判断
}

function updateSummaryUnread(summary: ConversationSummary, prevState: ConversationSummary["state"], isSelected: boolean): void {
  if (summary.state === "running") summary.unread = false;
  else if (prevState === "running" && summary.state === "idle" && !summary.checkpoint && !isSelected) summary.unread = true;
}

// WHY: a run stopped at a question for the user still counts as running, so the list would say 进行中 while nothing moves until the user answers.
function noteSummary(summary: ConversationSummary, message: ServerMessage): boolean {
  if (message.type === "status" && message.state !== "running") delete summary.waiting;

  if (message.type === "model_info") summary.model = message.model;
  else if (message.type === "agent_event" && (message.event.kind === "send_confirm_wait" || message.event.kind === "guide_wait")) summary.waiting = message.event.waiting;
  else return false;

  return true;
}

export class ConversationManager {
  taskRecords = new TaskRecordStore();
  private readonly taskRecordLock = new InProcessLock();
  private readonly inputDispatcher: TaskDispatcher;
  private readonly taskMutations = new Map<string,number>();
  private readonly skillDrafts = new Map<string, { id: string; plan: DemonstrationPlan; tabId: number; verified: boolean; checkingRepair?: true; original?: { id: string; source: string } }>();
  private readonly skillRuns = new Set<number>();
  private selectedConversationId: string | null = null;

  private selectConversation(id: string | null): void {
    this.selectedConversationId = id;
    if (id) {
      this.touchEntry(id);
      this.markConversationRead(id);
    }
  }

  setSelectedConversation(id: string | null): void {
    this.selectConversation(id);
    void this.evictIdleEntries(id ?? undefined);
  }

  markConversationRead(id: string): void {
    const summary = this.entries.get(id)?.summary ?? this.unopened.get(id);
    if (!summary || !summary.unread) return;
    summary.unread = false;
    this.saveCatalog();
    this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...summary } });
  }

  renameConversation(id: string, title: string): void {
    const summary = this.entries.get(id)?.summary ?? this.unopened.get(id);
    const clean = title.trim().slice(0, CONVERSATION_TITLE_MAX);

    if (!summary || !clean || clean === summary.title) return;
    summary.title = clean;
    summary.isUntitled = false;
    summary.renamed = true;
    this.saveCatalog();
    this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...summary } });
  }

  private readonly deletions = new Map<string, Promise<ConversationSummary[]>>();

  deleteConversation(id: string): Promise<ConversationSummary[]> {
    const pending = this.deletions.get(id);
    if (pending) return pending;
    const deletion = this.forgetConversation(id).finally(() => { this.deletions.delete(id); });
    this.deletions.set(id, deletion);
    return deletion;
  }

  private async forgetConversation(id: string): Promise<ConversationSummary[]> {
    await this.pending.get(id)?.catch(() => {});
    await this.evicting.get(id)?.catch(() => {});
    if (!this.entries.has(id) && !this.unopened.has(id)) return this.catalog();
    const entry = this.entries.get(id);
    const creationRequestId = entry?.creationRequestId ?? this.creationRequestIds.get(id);
    if (creationRequestId) {
      this.requests.set(creationRequestId, null);
      this.creationRequestIds.delete(id);
    }

    // WHY: 先让运行停下，再等已经排队的记录写完，避免删除后被迟到的写入恢复。
    if (entry) {
      this.disposeStaleRuntime(entry.runtime);
      await entry.runtime.session.flushPersistence?.().catch(() => {});
    }
    this.progress.get(id)?.abort();
    this.observers.get(id)?.dispose();
    this.voiceTurnAborts.get(id)?.abort();
    this.taskQueue.forget(id);
    this.dispatcher.forget(id);
    this.inputDispatcher.forget(id);
    await this.pendingTextFollowUps.forget(id);
    this.voicePlans.forget(id);
    this.voiceTurns.forget(id);

    const keyed: ReadonlyArray<{ delete(key: string): boolean }> = [
      this.entries, this.unopened, this.progress, this.observers, this.voiceTurnAborts, this.drainingFollowUps, this.handingOver,
      this.pendingStarts, this.merging, this.checkpointResumes, this.taskPages, this.taskNames, this.voiceConfirmations,
      this.controlVersions, this.pendingHandoffs, this.messagePumps, this.lastTaskViews, this.taskViewQueued,
      this.taskMutations, this.skillDrafts, this.directVoiceInputs, this.goalContinuing,
      this.entryLru, this.entryVersions, this.activeOps, this.creationRequestIds,
    ];
    for (const table of keyed) table.delete(id);
    if (this.selectedConversationId === id) this.selectedConversationId = null;

    this.saveCatalog();
    await this.taskRecordLock.run(() => this.taskRecords.deleteConversation(id));
    await this.store?.forget?.(id);

    if (this.catalog().length === 0) {
      await this.create(DEFAULT_CONVERSATION_ID, "新会话", undefined, true);
      this.saveCatalog();
    }

    this.pumpTasks();
    return this.catalog();
  }

  private async rememberTask(request: TaskActionRequest, snapshot: TaskProgressSnapshot, rootInput?: string): Promise<void> {
    await this.taskRecordLock.run(async () => {
      const job = this.taskQueue.get(request.conversationId);
      const queued = job?.request.requestId === request.requestId;
      const prior = await this.taskRecords.findExecution(request.conversationId, snapshot.runId ?? null)
        ?? (queued ? await this.taskRecords.findExecution(request.conversationId, null) : undefined);
      // WHY: A retry has a distinct transport ID, but its successful acceptance belongs to the root input.
      const root = rootInput && taskRecordId(request.conversationId, rootInput);
      const id = prior?.id ?? (root && !await this.taskRecords.get(root) ? root : taskRecordId(request.conversationId, request.requestId));
      if (!prior && await this.taskRecords.get(id)) throw new Error('任务编号已被其他记录使用，原记录未改动。');
      await this.taskRecords.put({ id, inputHash: prior?.inputHash ?? inputFingerprint(request), originConversationId: prior?.originConversationId ?? request.originConversationId ?? request.conversationId,
        executionConversationId: request.conversationId, runId: snapshot.runId ?? null, goal: snapshot.goal ?? request.text ?? '使用所选资料',
        revision: prior?.revision ?? 0, controlVersion: snapshot.controlVersion ?? 0, state: 'running', updatedAt: Date.now() });
    });
  }

  private async syncTask(id: string, revised = false, snapshot = this.getTaskProgress(id)): Promise<TaskRecord | undefined> {
    return this.taskRecordLock.run(async () => {
      const queued = this.taskQueue.get(id);
      const job = queued && (queued.receipt.runId ?? null) === (snapshot?.runId ?? null) ? queued : undefined;
      const prior = await this.taskRecords.findExecution(id,snapshot?.runId ?? null);
      if (!prior) return;
      if (!job && !snapshot?.runId && !prior.runId) return prior;
      if (prior.state === 'cancelled' && snapshot?.state !== 'cancelled') return prior;
      const hasActiveContinuation = isActiveContinuation(snapshot?.continuation);
      const state = recordStateOf({ live: snapshot?.state, queued: job?.state, checkedDone: !hasActiveContinuation && snapshot?.goalCheck?.status === 'done', resumable: () => hasActiveContinuation || (!!snapshot && (projectTaskView(snapshot).resumable || undoneAttempts(snapshot).length > 0)) });
      const delivery = snapshot?.conversationContext?.latestDelivery;
      const revision = prior.revision + (revised ? 1 : 0);
      const next: TaskRecord = { ...prior, runId: snapshot?.runId ?? prior.runId, state,
        goal: (snapshot?.recoveryInput?.requirements.join('\n') || job?.request.text || prior.goal).slice(-12000),
        revision, controlVersion: Math.max(prior.controlVersion, snapshot?.controlVersion ?? 0), updatedAt: Date.now() };
      if (revised) delete next.delivery;
      else if (!this.taskMutations.has(id) && state === 'completed' && delivery?.kind === 'finding' && delivery.runId === next.runId) {
        next.delivery = { id: delivery.id, text: delivery.text.slice(0, TASK_RECORD_TEXT_MAX), revision };
      }
      if (!revised && next.goal === prior.goal && next.state === prior.state && next.runId === prior.runId && next.controlVersion === prior.controlVersion && JSON.stringify(next.delivery) === JSON.stringify(prior.delivery)) return prior;
      await this.taskRecords.put(next);
      return next;
    });
  }

  private async taskCatalog(origin: string): Promise<TaskRecord[]> {
    for (const [id] of this.entries) {
      const job = this.taskQueue.get(id), snapshot = this.getTaskProgress(id);
      if (id !== origin && job?.request.originConversationId !== origin || !snapshot?.runId || !snapshot.goal) continue;
      if (!await this.taskRecords.findExecution(id,snapshot.runId)) await this.rememberTask({requestId:`legacy-${snapshot.runId}`,conversationId:id,originConversationId:job?.request.originConversationId,source:'text',action:'start',expectedRunId:snapshot.runId,text:snapshot.goal},snapshot);
    }
    for (const task of await this.taskRecords.list(origin)) {
      const snapshot = this.getTaskProgress(task.executionConversationId);
      if ((snapshot?.runId ?? null) === task.runId) await this.syncTask(task.executionConversationId,false,snapshot);
    }
    return (await this.taskRecords.list(origin)).sort((a,b) => b.updatedAt-a.updatedAt).slice(0,12);
  }

  private async queueRoutedStart(request: TaskActionRequest, requestId: string, text: string): Promise<TaskReceipt> {
    const origin = request.conversationId;
    const targetId = workerId(origin, requestId);
    const id = taskRecordId(origin, requestId);
    const prior = await this.taskRecords.get(id);
    const job = this.taskQueue.get(targetId);
    if (job) {
      if (job.request.requestId !== requestId || job.request.taskId !== id || job.state === 'cancelled') {
        throw new TaskActionRejected('原待办已变化或取消，没有重做。', 'none');
      }
      return job.receipt;
    }
    if (prior && (prior.executionConversationId !== targetId || prior.runId || prior.goal !== text || !['failed', 'queued'].includes(prior.state))) {
      throw new TaskActionRejected('这项任务已有其他记录，请先核对原任务。', 'none');
    }
    const record: TaskRecord = { id, originConversationId: origin, executionConversationId: targetId, runId: null,
      goal: text, revision: 0, controlVersion: 0, state: 'queued', updatedAt: Date.now() };
    const { retry: _retry, ...plain } = request;
    const queued: TaskActionRequest = { ...plain, requestId, taskId: id, conversationId: targetId, originConversationId: origin,
      action: 'start', expectedRunId: null, text, context: undefined,
      pages: request.pages?.length ? request.pages : request.context ? [request.context] : undefined };
    try {
      await this.taskRecords.put(record);
      const receipt = await this.taskQueue.addPersisted(queued, text.slice(0, 36));
      if (receipt.status === 'rejected') await this.taskRecords.put({...record, state: 'failed', updatedAt: Date.now()});
      else this.pumpTasks();
      return receipt;
    } catch (error) {
      if (this.taskQueue.get(targetId)) throw error;
      await this.taskRecords.put({...record, state: 'failed', updatedAt: Date.now()}).catch(() => {});
      throw new TaskActionRejected('待办未能保存，没有启动。请重试。', 'retry');
    }
  }

  private async coordinateInput(request: TaskActionRequest, stillCurrent = () => true, internal = false, rootInput?: string): Promise<{ receipts?: TaskReceipt[]; question?: string; chat?: true } | null> {
    const origin = request.conversationId, session = this.entries.get(origin)?.runtime.session;
    if (!session || !request.text?.trim() || request.taskId || request.forkedFrom) return null;
    const catalog = await this.taskCatalog(origin);
    if (!catalog.some(task => !['completed','cancelled','failed'].includes(task.state))) return null;
    let steps: Awaited<ReturnType<typeof session.routeTaskInput>>;
    try { steps = await session.routeTaskInput(request.text, catalog, request.attachments?.some(a => a.type === 'quote')); }
    catch (error) {
      if (error instanceof SideCallError) return null;
      throw error;
    }
    if (!stillCurrent()) throw new TaskActionRejected('要求已变化，这条没有执行。', 'none');
    if (steps[0]?.action === 'chat') return {chat:true};
    if (steps[0]?.action === 'clarify') {
      const progress = this.progress.get(origin)!;
      progress.recordRoutingQuestion(request.text,steps[0].text);
      await session.persistTaskResults(progress.snapshot());
      return {question:steps[0].text};
    }
    const plan = planInput(request, steps, catalog, rootInput);
    if (internal) {
      try { await this.taskRecords.savePlan(plan); }
      // WHY: 补充没有分派记录就没法安全重试，重新分派可能落到另一项任务上。
      catch { throw new TaskActionRejected('分派要求未能保存，没有启动。请重试。', request.action === 'start' ? 'retry' : 'none'); }
    }
    const receipts = await this.executePlan(request, plan, stillCurrent, internal, false);
    if (!internal) this.emitReceipt({requestId:request.requestId,conversationId:origin,source:request.source,action:request.action,runId:this.getTaskProgress(origin)?.runId??null,
      text:request.text,targetTitle:'任务安排',updatedAt:Date.now(),
      ...(receipts.every(delivered) ? {status:'accepted' as const,message:'已分派到对应任务。'}
        : refusal(receipts.map(receipt=>receipt.message).join('；'), receipts, receipts.some(delivered)))});
    return {receipts};
  }

  private async assertStartKept(origin: string, stable: string): Promise<void> {
    const record = this.latestTask(await this.taskRecords.get(taskRecordId(origin, stable)));
    const job = this.taskQueue.get(workerId(origin, stable));
    if (job?.state === 'cancelled' || record?.state === 'cancelled') throw new TaskActionRejected('已取消的部分没有重做，请核对各项任务。', 'none');
    if (!job && !record?.runId) throw new TaskActionRejected('未找到对应的待办或执行记录，请核对原任务。', 'none');
    if (job?.state === 'failed' || record?.state === 'failed') throw new TaskActionRejected('独立任务已失败，请在原任务中核对启动情况。', 'none');
    if (job?.state === 'unknown' && !job.receipt.runId) throw new Error('待办是否已启动尚无法确认。');
  }

  private async executePlan(request: TaskActionRequest, plan: InputPlan, stillCurrent: () => boolean, durable: boolean, retry: boolean) {
    const receipts: TaskReceipt[] = [];
    try {
      await this.deliverParts(request, plan, receipts, stillCurrent, durable, retry);
    } catch (error) {
      // WHY: 别的分项已经送到，这一项的拒绝只能算在它自己头上，不能让整句变成没送达。
      if (!(error instanceof TaskActionRejected) || plan.parts.length === 1 || !plan.parts.some(part => part.state === 'accepted')) throw error;
      receipts.push({ requestId: request.requestId, conversationId: plan.origin, source: request.source, action: request.action, runId: request.expectedRunId,
        text: request.text ?? '', targetTitle: '任务安排', status: 'rejected', recovery: error.recovery, message: error.message, updatedAt: Date.now() });
    }
    return receipts;
  }

  private async deliverParts(request: TaskActionRequest, plan: InputPlan, receipts: TaskReceipt[], stillCurrent: () => boolean, durable: boolean, retry: boolean): Promise<void> {
    const origin = plan.origin;
    const attempt = retry ? textInputId(origin, request.requestId) : request.requestId;
    const partId = (prefix: string, i: number) => plan.parts.length === 1 ? prefix : `${prefix}-${i}`;
    for (const [index, part] of plan.parts.entries()) {
      if (!stillCurrent()) throw new TaskActionRejected('要求已变化，这条没有执行。', 'none');
      const stable = partId(plan.input, index);
      if (part.state === 'accepted') {
        if (part.action === 'start') await this.assertStartKept(origin, stable);
        continue;
      }
      if (part.state === 'sending') throw new Error('无法确认上次分派的执行结果。');
      const text = part.spans.map(([start, end]) => request.text!.slice(start, end)).join('');
      let receipt: TaskReceipt;
      if (part.action === 'start') {
        // WHY: The same durable queue slot makes a start idempotent even across a crash before the plan update.
        receipt = await this.queueRoutedStart(request, stable, text);
      } else {
        const target = part.target!;
        const current = await this.taskRecords.get(target.id);
        const handoff = current ? this.pendingHandoffs.get(current.executionConversationId) : undefined;
        const handedToUser = !retry && part.action === 'steer' && current?.state === 'paused' && current.runId === target.runId
          && handoff?.runId === target.runId && handoff?.version === current.controlVersion
          && handoff?.version === this.controlVersions.get(current.executionConversationId);
        if (!current || current.originConversationId !== origin || current.executionConversationId !== target.executionConversationId
            || current.runId !== target.runId || current.revision !== target.revision
            || (current.controlVersion !== target.controlVersion && !handedToUser)
            || (retry && part.action === 'steer' && ['completed','failed','cancelled'].includes(current.state))) {
          throw new TaskActionRejected('原任务已变化，未把补充转给其他任务。请核对原任务。', 'none');
        }
        // WHY: A crash between an effect and its confirmation must not turn into a second submission.
        if (durable) {
          part.state = 'sending';
          await this.taskRecords.savePlan(plan);
        }
        try {
          receipt = await this.dispatchTaskAction({requestId:partId(attempt,index),taskId:target.id,conversationId:target.executionConversationId,
            ...(target.executionConversationId !== origin ? {originConversationId:origin} : {}),source:request.source,action:part.action,
            expectedRunId:current.runId,expectedControlVersion:current.controlVersion,text,
            context:target.executionConversationId === origin ? request.context : undefined,
            pages:request.pages?.length?request.pages:request.context?[request.context]:undefined,attachments:request.attachments},stillCurrent,
            {handoffInput:request.text,multipleActions:plan.parts.length>1,pinnedRun:retry},durable && target.executionConversationId === origin);
        } catch (error) {
          if (durable && error instanceof TaskActionRejected) {
            part.state = 'pending';
            await this.taskRecords.savePlan(plan);
          }
          throw error;
        }
      }
      receipts.push(receipt);
      const received = ['accepted','applied','queued'].includes(receipt.status);
      part.state = received ? 'accepted' : receipt.status === 'rejected' ? 'pending' : 'sending';
      if (received && part.target) {
        const updated = await this.taskRecords.get(part.target.id);
        for (const later of plan.parts.slice(index + 1)) {
          if (updated && later.target?.id === updated.id && later.target.runId === updated.runId) {
            later.target.revision = updated.revision;
            later.target.controlVersion = updated.controlVersion;
          }
        }
      }
      if (durable) await this.taskRecords.savePlan(plan);
      if (!received && part.action !== 'start') break;
    }
  }

  continuationEnabled: () => boolean = () => false;
  async refreshCatalogModels(): Promise<void> {
    await Promise.all([...this.entries.values()].map((entry) => entry.runtime.session.refreshModel()));
  }
  private readonly observers = new Map<string, TaskContinuationObserver>();
  private async saveContinuation(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('委托会话不可用。');
    const progress = this.progress.get(id)!;
    if (syncSummaryContinuation(entry.summary, progress.currentContinuation())) this.saveCatalog();
    await entry.runtime.session.persistTaskResults(progress.snapshot());
    await entry.runtime.session.flushPersistence();
  }
  private async wakeContinuation(id: string, pending: TaskContinuation): Promise<boolean> {
    const entry = this.entries.get(id), progress = this.progress.get(id);
    if (!entry || !progress || !pending.requestId || !pending.pendingVersion || !this.connected || this.runningTasks() >= 2) return false;
    const request: TaskActionRequest = { requestId: pending.requestId, conversationId: id, source: 'text', action: 'resume', expectedRunId: progress.snapshot().runId ?? null, text: '条件已复核，继续原委托' };
    const receipt = await this.dispatcher.dispatch(request, entry.summary.title, async () => {
      const live = progress.snapshot().continuation;
      if (!this.continuationEnabled() || !live || live.id !== pending.id || live.goalVersion !== pending.goalVersion || live.controlVersion !== pending.controlVersion || live.state !== 'WAITING_CONDITION' || live.pendingVersion !== pending.pendingVersion || entry.runtime.session.isStreaming() || entry.runtime.session.isHeld() || Date.now() >= live.expiresAt) throw new TaskActionRejected('等待条件已失效，未自动继续。', 'none');
      const running: TaskContinuation = { ...live, state: 'RUNNING', processingVersion: live.pendingVersion, pendingVersion: null, segmentStartedAt: Date.now() };
      progress.setContinuation(running);
      await this.saveContinuation(id);
      if (progress.snapshot().continuation?.controlVersion !== running.controlVersion || progress.snapshot().continuation?.state !== 'RUNNING') throw new TaskActionRejected('委托已中止，未自动继续。', 'none');
      this.pendingStarts.add(id);
      try { await entry.runtime.session.continueCondition(progress.snapshot()); }
      catch (error) { this.pendingStarts.delete(id); throw error; }
      return { status: 'accepted', runId: request.expectedRunId, message: '页面条件已满足，正在继续原任务。' };
    }, { deferredResume: true });
    if (receipt.status !== 'accepted') await this.observers.get(id)?.control('pause', receipt.message);
    return receipt.status === 'accepted';
  }
  private readonly taskQueue:TaskQueue;
  // WHY: keep the spoken reference with its waiting job without persisting a voice transcript in the queue.
  private readonly queuedVoiceTurns = new WeakMap<object, NonNullable<UserInputOptions["voiceHistory"]>>();
  private readonly pendingStarts=new Set<string>();
  private readonly merging=new Set<string>();
  private readonly checkpointResumes=new Set<string>();
  private readonly taskPages=new Map<string,number>();
  private readonly taskNames=new Map<string,{key:string;busy:boolean;count:number;stale?:boolean}>();
  private readonly reading = new ReadingRequests();
  private readonly pagePoint = new PagePointRequests(event => this.emit(event));
  private readonly memoryForgetRequests = new Map<string, { id: string; version: number; result: Promise<MemoryEntry[]> }>();
  private readonly entries = new Map<string, ConversationEntry>();
  private readonly entryLru = new Set<string>();
  private readonly entryVersions = new Map<string, number>();
  private readonly activeOps = new Map<string, number>();
  private readonly evicting = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, Promise<ConversationEntry>>();
  private readonly requests = new Map<string, Promise<ConversationEntry> | string | null>();
  private readonly creationRequestIds = new Map<string, string>();
  private readonly blankModels = new Map<string, string>();
  private preferredNewModel: string | undefined;
  private pendingUserModel: string | undefined;
  private readonly progress = new Map<string, TaskProgress>();
  private readonly voiceConfirmations=new Map<string,VoiceProposal>();
  private readonly controlVersions=new Map<string,number>();
  private readonly pendingHandoffs = new Map<string, { runId: string; version: number; choices?:string[] }>();
  private readonly makeupRuns=new Set<string>();
  private readonly voicePlans:VoicePlanStore;
  private readonly voiceTurns=new VoiceTurnGate();
  private readonly voiceTurnAborts=new Map<string,AbortController>();
  private readonly pendingTextFollowUps: FollowUpJournal;
  private readonly drainingFollowUps=new Set<string>();
  private readonly handingOver=new Map<string,Promise<void>>();
  private readonly messagePumps=new Map<string,(message:ServerMessage)=>void>();
  private clearGeneration = 0;
  voiceTargets(){return [...this.catalog().map(c=>({id:c.id,title:c.title,runId:this.progress.get(c.id)?.currentRunId()??c.runId??null,controlVersion:this.controlVersions.get(c.id)??0})),...this.taskQueue.list().filter(j=>['queued','suspended'].includes(j.state)&&!this.entries.has(j.request.conversationId)&&!this.unopened.has(j.request.conversationId)).map(j=>({id:j.request.conversationId,title:j.title,runId:null,controlVersion:0}))];}
  isVoiceTask(origin:string,target:string){const job=this.taskQueue.get(target);

return !!job&&job.request.originConversationId===origin&&job.receipt.runId===(this.progress.get(target)?.currentRunId()??null);}
  private lifecycle: "connected" | "disconnected" | "disposed" = "connected";
  private get connected(): boolean { return this.lifecycle === "connected"; }
  private connections = 0;
  reconnect(): void {
    if (this.lifecycle === "disposed") return;
    this.lifecycle = "connected";
    this.connections += 1;
    for (const id of this.entries.keys()) void this.drainPendingTextFollowUp(id);
    this.pumpTasks();
  }
  private pumpTasks(){if(this.connected)void this.taskQueue.pump().catch(()=>this.emit({type:'agent_event',conversationId:DEFAULT_CONVERSATION_ID,event:{kind:'error',message:'待办调度未能保存状态，请核对任务记录；不会自动重做。'}}));}
  private canSleep(): boolean {
    if (this.runningTasks() || this.editingHistory || this.pending.size || this.deletions.size ||
      this.evicting.size || this.activeOps.size ||
      this.voicePlans.busy || this.taskMutations.size || this.pendingHandoffs.size || this.skillRuns.size ||
      this.reading.busy || this.pagePoint.busy || this.pendingTextFollowUps.list().length ||
      this.taskQueue.list().some(job => !["completed", "cancelled", "failed"].includes(job.state))) return false;

    for (const { summary, runtime } of this.entries.values()) {
      if (summary.state !== "idle" || summary.waiting || summary.continuing || runtime.session.isHeld() ||
        runtime.control.isGroupHeld() || isActiveContinuation(this.progress.get(summary.id)?.snapshot().continuation)) return false;
    }
    return true;
  }

  async prepareSleep(): Promise<boolean> {
    if (!this.canSleep()) return false;
    await Promise.all([this.taskQueue.persisted(), ...[...this.entries.values()].map(e => e.runtime.session.flushPersistence?.())]);
    return this.canSleep();
  }

  private runningTasks(){return new Set([...this.pendingStarts,...[...this.entries.values()].flatMap(e => e.runtime.session.isStreaming()||this.progress.get(e.summary.id)?.currentState()==='running' ? [e.summary.id] : [])]).size;}
  readonly controls:TaskControlBroker;
  constructor(
    private readonly factory: (id: string, emit: (message: ServerMessage) => void, summary?: ConversationSummary) => Promise<Runtime>,
    private readonly emit: (message: ServerMessage) => void,
    private readonly store?: ConversationPersistence,
    private readonly memoryStore?: MemoryStore,
    readonly dispatcher = new TaskDispatcher(),
  ) {this.inputDispatcher=new TaskDispatcher(dispatcher.store);this.controls=new TaskControlBroker(emit);this.voicePlans=new VoicePlanStore();
    this.pendingTextFollowUps = new FollowUpJournal(store?.followUps);
    this.taskQueue=new TaskQueue({persist:store?.taskQueue,maxRunning:2,maxWaiting:8,
      enabled:()=>this.connected,
      running:()=>this.runningTasks(),
      blocked:request=>request.context?.tabId!==undefined&&[...this.taskPages].some(([id,tab])=>tab===request.context!.tabId&&(this.pendingStarts.has(id)||['running','paused'].includes(this.progress.get(id)?.currentState()??''))),
      execute:async request=>{
        if(!this.connected)throw new TaskActionRejected('连接已关闭，任务未启动。', 'retry');
        this.pendingStarts.add(request.conversationId);

        try{
          const entry=await this.create(request.conversationId,request.text?.slice(0,36)||'独立任务',undefined,false);

          if(this.lifecycle === "disposed"){entry.runtime.dispose();throw new TaskActionRejected('连接已关闭，任务未启动。', 'retry');}
          if (this.taskQueue.get(request.conversationId)?.state !== 'starting') throw new TaskActionRejected('任务已取消或暂停，没有启动。', 'none');
          const earlier=request.originConversationId?this.getTaskProgress(request.originConversationId)?.conversationContext?.recentTurns:undefined;

          if(earlier?.length)this.progress.get(request.conversationId)?.inheritTurns(earlier);

          const job = this.taskQueue.get(request.conversationId);
          const voiceHistory = job && this.queuedVoiceTurns.get(job);
          const options: UserInputOptions = request.context ? {} : {pageObservation:"on-demand"};
          if (voiceHistory) options.voiceHistory = voiceHistory;
          const receipt=await this.dispatchTaskAction(request,()=>true,options);
          if (job) this.queuedVoiceTurns.delete(job);

          if(receipt.status!=='accepted')this.pendingStarts.delete(request.conversationId);

          return receipt;
        }catch(error){this.pendingStarts.delete(request.conversationId);throw error;}
      },
      changed:job=>{ const receipt=structuredClone(job.receipt); void this.taskQueue.persisted().then(()=>this.emitReceipt(receipt),()=>this.emitReceipt({...receipt,status:'unknown',message:'任务状态未能保存，请核对已有结果；不会自动重做。'})); },
    });}

  // WHY: a saved conversation that would not open stays in the saved list, and is opened again when the user goes back to it.
  private readonly unopened = new Map<string, ConversationSummary>();
  private bootedGeneration = -1;
  private deferCatalogSave = 0;
  private catalogSavePending = false;

  private bumpEntryVersion(id: string): void {
    this.entryVersions.set(id, (this.entryVersions.get(id) ?? 0) + 1);
  }

  private touchEntry(id: string): void {
    this.bumpEntryVersion(id);
    if (!this.entries.has(id)) return;
    this.entryLru.delete(id);
    this.entryLru.add(id);
  }

  private async withEntryOp<T>(id: string, run: () => Promise<T>): Promise<T> {
    this.activeOps.set(id, (this.activeOps.get(id) ?? 0) + 1);
    this.touchEntry(id);
    try {
      return await run();
    } finally {
      const next = (this.activeOps.get(id) ?? 1) - 1;
      if (next > 0) this.activeOps.set(id, next);
      else this.activeOps.delete(id);
    }
  }

  private onEntryStatus(id: string, state: ConversationSummary["state"]): void {
    this.touchEntry(id);
    if (state === "idle") void this.evictIdleEntries(id);
  }

  private hasActiveConversationWork(id: string): boolean {
    if (this.pendingStarts.has(id) || this.checkpointResumes.has(id) || this.merging.has(id)
      || this.drainingFollowUps.has(id) || this.handingOver.has(id) || this.goalContinuing.has(id)
      || this.taskMutations.has(id) || this.pendingHandoffs.has(id) || this.voiceConfirmations.has(id)
      || this.skillDrafts.has(id) || this.voiceTurnAborts.has(id) || this.taskNames.get(id)?.busy) return true;
    if (this.pendingTextFollowUps.size(id) > 0) return true;
    return this.taskQueue.list().some(job => !["completed", "cancelled", "failed"].includes(job.state)
      && (job.request.conversationId === id || job.request.originConversationId === id));
  }

  private isDisposed(): boolean {
    return this.lifecycle === "disposed";
  }

  private canEvictEntry(id: string, protectId?: string, ignoreSelfEvicting = false): boolean {
    if (id === protectId || id === this.selectedConversationId) return false;
    if (this.editingHistory || this.voicePlans.busy || (!ignoreSelfEvicting && this.evicting.has(id))
      || this.deletions.has(id) || this.pending.has(id) || (this.activeOps.get(id) ?? 0) > 0) return false;
    const entry = this.entries.get(id);
    if (!entry) return false;
    const { summary, runtime } = entry;
    if (summary.state !== "idle" || summary.waiting || summary.continuing || summary.checkpoint !== undefined) return false;
    if (runtime.session.isStreaming() || runtime.session.isHeld() || runtime.control.isGroupHeld()) return false;
    if (this.hasActiveConversationWork(id)) return false;
    const snap = this.progress.get(id)?.snapshot();
    if (!snap) return true;
    if (snap.runId && this.makeupRuns.has(snap.runId)) return false;
    return !["running", "paused", "interrupted"].includes(snap.state) && snap.active.length === 0 && !isActiveContinuation(snap.continuation);
  }

  private async evictEntry(id: string, protectId?: string): Promise<boolean> {
    if (this.evicting.has(id)) return false;
    const entry = this.entries.get(id);
    if (!entry || !this.canEvictEntry(id, protectId)) return false;
    const generation = this.clearGeneration;
    const version = this.entryVersions.get(id) ?? 0;
    const run = (async () => {
      try {
        await entry.runtime.session.flushPersistence?.();
      } catch (error) {
        console.error("[conversation] flush before unload failed", error);
        return false;
      }
      // WHY: 卸载前落盘是异步的，若期间会话被切回、发消息或清空，必须放弃卸载。
      if (this.isDisposed() || generation !== this.clearGeneration) return false;
      if ((this.entryVersions.get(id) ?? 0) !== version) return false;
      if (this.entries.get(id) !== entry || !this.canEvictEntry(id, protectId, true)) return false;

      const latestSummary: ConversationSummary = { ...entry.summary };
      this.observers.get(id)?.dispose();
      this.observers.delete(id);
      this.entries.delete(id);
      this.progress.delete(id);
      this.messagePumps.delete(id);
      this.lastTaskViews.delete(id);
      this.taskViewQueued.delete(id);
      this.taskNames.delete(id);
      this.taskPages.delete(id);
      this.directVoiceInputs.delete(id);
      this.entryLru.delete(id);
      this.unopened.set(id, latestSummary);
      entry.runtime.dispose();
      return true;
    })();
    const tracked = run.then(() => {});
    this.evicting.set(id, tracked);
    try {
      return await run;
    } finally {
      if (this.evicting.get(id) === tracked) this.evicting.delete(id);
    }
  }

  private async evictIdleEntries(protectId?: string): Promise<void> {
    if (this.isDisposed() || this.editingHistory || this.voicePlans.busy) return;
    const skipped = new Set<string>();
    while (!this.isDisposed() && !this.editingHistory && !this.voicePlans.busy) {
      const candidates = [...this.entryLru].filter(id => !skipped.has(id) && this.canEvictEntry(id, protectId));
      if (candidates.length <= MAX_IDLE_ENTRIES) break;
      const victim = candidates[0]!;
      const evicted = await this.evictEntry(victim, protectId);
      if (!evicted) skipped.add(victim);
    }
  }

  private async eagerRestorePlan(summaries: readonly ConversationSummary[], generation: number): Promise<{ eagerIds: Set<string>; probeOnlyIds: Set<string> }> {
    const eagerIds = new Set<string>();
    const nonProbeIds = new Set<string>();
    const markNonProbe = (id: string) => {
      eagerIds.add(id);
      nonProbeIds.add(id);
    };
    for (const summary of summaries) {
      if (summary.id === DEFAULT_CONVERSATION_ID
        || summary.state !== "idle"
        || summary.checkpoint !== undefined
        || summary.continuing === true) {
        markNonProbe(summary.id);
      } else if (summary.continuing === undefined && summary.runId != null) {
        // WHY: old versions could label a live watch completed. Inspect its saved run once, then persist an explicit true or false.
        eagerIds.add(summary.id);
      }
    }
    for (const row of this.pendingTextFollowUps.list()) markNonProbe(row.conversationId);
    for (const job of this.taskQueue.list()) {
      if (!["completed", "cancelled", "failed"].includes(job.state)) {
        markNonProbe(job.request.conversationId);
        if (job.request.originConversationId) markNonProbe(job.request.originConversationId);
      }
    }
    try {
      const runs = new Map(summaries.map(s => [s.id, s.runId ?? null]));
      const { active, versions } = await this.taskRecords.restoreIndex(runs);
      if (this.isInvalidCreation(generation)) return { eagerIds, probeOnlyIds: new Set() };
      for (const id of active) markNonProbe(id);
      for (const [id, version] of versions) {
        if (this.unopened.has(id)) this.controlVersions.set(id, Math.max(this.controlVersions.get(id) ?? 0, version));
      }
    } catch (error: unknown) {
      console.error("[conversation] could not scan task records for eager restore", error);
    }
    const probeOnlyIds = new Set([...eagerIds].filter(id => !nonProbeIds.has(id)));
    return { eagerIds, probeOnlyIds };
  }

  async ensureDefault(): Promise<ConversationEntry> {
    const generation = this.clearGeneration;
    if (this.bootedGeneration === generation) {
      const existing = this.entries.get(DEFAULT_CONVERSATION_ID);
      if (existing) return existing;
      const own = this.unopened.get(DEFAULT_CONVERSATION_ID);
      return own ? this.reopen(own) : this.create(DEFAULT_CONVERSATION_ID, "新会话", undefined, true);
    }
    const summaries = this.store?.load() ?? [];
    for (const summary of summaries) {
      if (!this.entries.has(summary.id) && !this.unopened.has(summary.id)) this.unopened.set(summary.id, summary);
    }

    const { eagerIds, probeOnlyIds } = await this.eagerRestorePlan(summaries, generation);
    if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
    // WHY: 先串行探测旧会话并即刻释放，最后再开默认会话，避免多个大历史并行反序列化叠加峰值。
    const eager = [
      ...summaries.filter(summary => probeOnlyIds.has(summary.id) && !this.entries.has(summary.id)),
      ...summaries.filter(summary => eagerIds.has(summary.id) && !probeOnlyIds.has(summary.id) && summary.id !== DEFAULT_CONVERSATION_ID && !this.entries.has(summary.id)),
      ...summaries.filter(summary => eagerIds.has(summary.id) && summary.id === DEFAULT_CONVERSATION_ID && !this.entries.has(summary.id)),
    ];

    this.deferCatalogSave += 1;
    try {
      for (const summary of eager) {
        const opened = await this.reopen(summary).catch((error: unknown) => {
          console.error("[conversation] could not open a saved conversation", error);
          return undefined;
        });
        if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
        if (opened && probeOnlyIds.has(summary.id) && opened.summary.continuing === false) {
          await this.evictEntry(summary.id);
          if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
        }
      }

      const own = this.unopened.get(DEFAULT_CONVERSATION_ID);
      const entry = own ? await this.reopen(own) : await this.create(DEFAULT_CONVERSATION_ID, "新会话", undefined, true);
      if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
      await this.evictIdleEntries(DEFAULT_CONVERSATION_ID);
      if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
      this.bootedGeneration = generation;
      return entry;
    } finally {
      this.deferCatalogSave -= 1;
      if (this.deferCatalogSave === 0 && this.catalogSavePending && !this.isInvalidCreation(generation)) {
        this.catalogSavePending = false;
        this.store?.save(this.catalog());
      }
    }
  }

  private reopen(summary: ConversationSummary): Promise<ConversationEntry> {
    return this.create(summary.id, summary.title, summary);
  }

  private async openEntry(id: string): Promise<ConversationEntry | undefined> {
    this.bumpEntryVersion(id);
    const live = this.entries.get(id);
    if (live) {
      this.touchEntry(id);
      return live;
    }
    await this.evicting.get(id)?.catch(() => {});
    if (id === DEFAULT_CONVERSATION_ID && this.bootedGeneration !== this.clearGeneration) return this.ensureDefault();
    const summary = this.unopened.get(id);
    if (!summary) return undefined;

    const entry = await this.reopen(summary).catch(() => { throw new Error("这个会话暂时打不开，内容没有丢。请稍后再试，或点右上角「＋」先用新会话。"); });
    await this.evictIdleEntries(id);
    return entry;
  }

  async ensureOpen(id: string): Promise<ConversationEntry | undefined> {
    const existing = this.entries.get(id);
    if (existing) {
      this.touchEntry(id);
      return existing;
    }
    return this.openEntry(id);
  }

  firstOpen(): ConversationEntry | undefined {
    return this.entries.values().next().value;
  }

  setUnopenedModel(model: string): void {
    let changed = false;
    for (const summary of this.unopened.values()) {
      if (summary.model !== model) {
        summary.model = model;
        changed = true;
      }
    }
    if (changed) this.saveCatalog();
  }

  catalog(): ConversationSummary[] { return [...this.list(), ...[...this.unopened.values()].map(summary => ({ ...summary }))]; }
  private saveCatalog(): void {
    if (this.deferCatalogSave > 0) {
      this.catalogSavePending = true;
      return;
    }
    this.store?.save(this.catalog());
  }
  get(id: string): ConversationEntry | undefined { return this.entries.get(id); }

  private warmedAt = new Map<string, number>();

  private warmUp(id: string, context?: PageContext, connectionOnly = false): void {
    const session = (this.entries.get(id) ?? [...this.entries.values()][0])?.runtime.session;
    const origin = session?.modelOrigin();

    if (session && !connectionOnly) void session.warmPageObservation(context);
    if (!session || !origin) return;
    const now = Date.now();

    if (now - (this.warmedAt.get(origin) ?? 0) < WARM_UP_INTERVAL_MS) {
      if (!connectionOnly) void session.warmPromptCache();
      return;
    }
    this.warmedAt.set(origin, now);
    const settle = warmUpStarted(origin, now);
    void fetch(origin, { method: "HEAD", credentials: "omit", cache: "no-store" })
      .then(() => true, () => false)
      .then(ok => {
        settle(ok, Date.now());
        if (ok && !connectionOnly) void session.warmPromptCache();
      });
  }
  getTaskProgress(id: string): TaskProgressSnapshot | null { const snapshot=this.progress.get(id)?.snapshot();

return snapshot?{...snapshot,controlVersion:this.controlVersions.get(id)??0}:null; }

  private readonly lastTaskViews = new Map<string, string>();
  private readonly taskViewQueued = new Set<string>();
  private queueTaskView(conversationId: string): void {
    if (this.lifecycle === "disposed" || this.taskViewQueued.has(conversationId)) return;
    this.taskViewQueued.add(conversationId);
    queueMicrotask(() => {
      this.taskViewQueued.delete(conversationId);

      if (this.lifecycle === "disposed") return;
      this.emitTaskView(conversationId);
    });
  }
  private conversationIdle(conversationId: string): boolean {
    const entry = this.entries.get(conversationId);

    return tabOwnerIdle({
      busy: entry?.summary.state === 'running' || !!entry?.runtime.session.isStreaming() || !!entry?.runtime.session.isHeld(),
      snapshot: this.progress.get(conversationId)?.snapshot() ?? null,
    });
  }

  private emitTaskView(conversationId: string, force = false): void {
    const progress = this.progress.get(conversationId);

    if (!progress) return;
    const snapshot = { ...progress.snapshot(), controlVersion: this.controlVersions.get(conversationId) ?? 0 };
    const view = projectTaskView(snapshot);
    const { observedAt: _omit, ...content } = view;
    const key = JSON.stringify(content);

    if (!force && this.lastTaskViews.get(conversationId) === key) return;
    this.lastTaskViews.set(conversationId, key);
    this.emit({ type: "task_view", conversationId, view });
  }
  markDeliveryPlayback(conversationId: string, deliveryId: string, status: "speaking" | "played"): void {
    const updated = this.progress.get(conversationId)?.markPlayback(deliveryId, status);

    if (!updated) return;
    this.emit({ type: "agent_event", conversationId, event: { kind: "user_delivery", delivery: updated } });
  }
  async routeVoiceInput(id: string, text: string, stillCurrent: () => boolean, route?: VoiceRouteContext):Promise<VoiceRouteResult> {
    return this.withEntryOp(id, async () => {
      if (!this.entries.has(id) && this.unopened.has(id)) await this.openEntry(id);
      if (this.entries.get(id)?.summary.checkpoint === 'unavailable') throw new TaskActionRejected(TASK_CHECKPOINT_UNAVAILABLE, 'none');

      if(route&&!route.resumeReadOnly){
        const result=await this.voicePlans.run(id,route.requestId,{text,voiceId:route.voiceId,turn:route.turn,runId:route.runId,input:route.input,targets:route.targets,controlVersion:route.controlVersion},()=>this.executeVoiceInput(id,text,stillCurrent,route));

        if(result.plan&&result.plan.steps.length>1)this.emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:'语音计划',plan:result.plan}});

        return result;
      }

      return this.executeVoiceInput(id,text,stillCurrent,route);
    });
  }
  private async executeVoiceInput(id:string,text:string,stillCurrent:()=>boolean,route?:VoiceRouteContext):Promise<VoiceRouteResult>{
    const session = this.entries.get(id)?.runtime.session;

    if (!session || !text.trim() || text.length > 2000) throw new Error("这句话没有听清或过长，请重新说。");
    const before=this.getTaskProgress(id)!;

    if (['none','idle'].includes(before.state) && session.isStreaming()) before.state='running';

    if(route?.recentTurns?.length)before.conversationContext={latestResult:null,...before.conversationContext,recentTurns:[...(before.conversationContext?.recentTurns??[]),...route.recentTurns].slice(-12)};
    const catalog=route?.targets??this.voiceTargets();
    const pending=route?.resumeReadOnly?undefined:this.voiceConfirmations.get(id)??(route?this.voicePlans.proposal(id,route.voiceId,route.turn-1):undefined);
    const short=normalizeSpeech(text);

    const preplanReply = await this.resolveVoicePreplanReply(id, text, short, stillCurrent, route, pending);
    if (preplanReply) return preplanReply;

    route?.reportStage?.('classifying');

    const answering = !route?.resumeReadOnly && !pending && this.answeringHandoff(id,text);
    const coordinatedReply = answering ? null : await this.tryCoordinateVoiceInput(id, text, before, session, stillCurrent, route, pending);
    if (coordinatedReply) return coordinatedReply;
    const navigation = immediateNavigation(route,text,before.state,Boolean(pending));
    if (navigation && route?.directSignal) return this.quickVoiceAction(id,text,navigation,route,route.directSignal,stillCurrent);

    const prepared=route?.resumeReadOnly
      ?{plan:{steps:[{action:route.resumeReadOnly,target:null,text}]},replyText:null,protocol:'plan' as const}
      :answering ? {plan:{steps:[{action:'steer' as const,target:null,text}]},replyText:null,protocol:'plan' as const}
      :before.state==='interrupted'&&isInterruptedResumeText(text)
        ?{plan:{steps:[{action:'resume' as const,target:null,text}]},replyText:null,protocol:'plan' as const}
      :await this.proposeVoiceTurn(id,session,text,before,catalog,route);

    const plan=prepared.plan;
    const single=plan.steps.length===1?plan.steps[0]:undefined;

    const willStart=!route?.resumeReadOnly&&!route?.pendingDelegation&&single?.target===null&&['none','idle'].includes(before.state)
      &&(['observe','chat'].includes(single.action)||single.action==='steer'&&!before.recoveryInput)&&!session.isHeld()&&!session.isStreaming();

    route?.onInputDecision?.(plan.steps.every(step=>['chat','status','observe','silence','listen'].includes(step.action)),single?.action==='listen');

    if(single?.action==='listen')return {kind:'listening'};
    await route?.awaitInputDecision?.();

    if (!stillCurrent()) return this.resolveInterruptedVoicePlan(id, plan, catalog);

    if(willStart||plan.steps.some(step=>!['status','observe','silence','clarify','listen'].includes(step.action))){
      this.consumeVoiceConfirmation(id, stillCurrent, route, pending);
    }

    if (route?.directSignal && plan.direct && !pending && !route.input?.attachments?.length && !route.input?.context?.selection && ['none','idle'].includes(before.state)) {
      return this.quickVoiceAction(id,text,plan.direct,route,route.directSignal,stillCurrent);
    }
    if(!route?.resumeReadOnly)this.progress.get(id)?.recordUserTurn(text,route?.requestId);
    const versions=new Map(catalog.map(c=>[c.id,c.controlVersion??0]));
    versions.set(id,route?.controlVersion??before.controlVersion??0);
    const expected=new Map(catalog.map(c=>[c.id,c.runId]));
    expected.set(id,route?route.runId:before.runId??null);
    const requestId=route?.requestId??randomUUID();
    const singleReply = await this.tryExecuteSingleVoiceStep(id, text, prepared, willStart, requestId, before, versions, session, stillCurrent, route);
    if (singleReply) return singleReply;

    const resolvedTargets = this.resolveVoicePlanTargets(id, plan.steps, catalog);
    if (!Array.isArray(resolvedTargets)) return resolvedTargets;

    return this.executeVoicePlanSteps(id, text, plan, resolvedTargets, requestId, before, versions, expected, stillCurrent, route);
  }

  private consumeVoiceConfirmation(
    id: string,
    stillCurrent: () => boolean,
    route: VoiceRouteContext | undefined,
    pending: VoiceProposal | undefined,
  ): void {
    if (route?.resumeReadOnly) return;
    if (!stillCurrent()) throw new TaskActionRejected('语音已结束或你正在说新指令，本句未发送。', 'none');
    if (this.voiceConfirmations.get(id) === pending) this.voiceConfirmations.delete(id);
    if (pending) this.voicePlans.update(id, pending.id, { proposal: { ...pending, expiresAt: 0 } });
  }

  private async resolveVoicePendingProposal(
    id: string,
    text: string,
    short: string,
    stillCurrent: () => boolean,
    route: VoiceRouteContext | undefined,
    pending: VoiceProposal | undefined,
  ): Promise<VoiceRouteResult | null> {
    if (!pending || !route || pending.voiceId !== route.voiceId || route.turn !== pending.turn + 1 || Date.now() >= pending.expiresAt) return null;
    const openReply = short.replace(/(?:另开会话|另开|开吧)$/, ''); // WHY: hardcode-ok 保持重构前原有的语音另开会话确认短语剥离逻辑
    const matchedOpen = openReply !== short && (!openReply || isProposalConfirm(openReply, route.interruptedSpeech));
    if (isProposalConfirm(text, route.interruptedSpeech) || short === '同意' || matchedOpen) { // WHY: hardcode-ok 保持重构前原有的语音另开会话确认词判断
      route.onInputDecision?.(false);
      if (!stillCurrent()) throw new TaskActionRejected('语音已结束或你正在说新指令，本句未发送。', 'none');
      this.consumeVoiceConfirmation(id, stillCurrent, route, pending);
      const entry = await this.create(pending.conversationId, pending.text.slice(0, 36), undefined, false);
      this.emit({ type: 'conversation_updated', conversationId: entry.summary.id, conversation: { ...entry.summary } });
      const receipt = await this.dispatchTaskAction({
        requestId: route.requestId,
        conversationId: entry.summary.id,
        originConversationId: id,
        source: 'voice',
        action: 'start',
        expectedRunId: null,
        text: pending.text,
        ...pending.input,
      }, stillCurrent);
      return { kind: 'action', ok: receipt.status === 'accepted', status: receipt.status, message: receipt.message, receipts: [receipt] };
    }
    if (isControlReject(text) || /^(不另开|不要另开会话)$/.test(short)) { // WHY: hardcode-ok 保持重构前原有的语音拒绝另开会话短语判断
      this.consumeVoiceConfirmation(id, stillCurrent, route, pending);
      route.onInputDecision?.(false);
      return { kind: 'clarify', message: '没有另开会话，原任务保持原状。' };
    }
    return null;
  }

  private async resolveVoicePreplanReply(
    id: string,
    text: string,
    short: string,
    stillCurrent: () => boolean,
    route: VoiceRouteContext | undefined,
    pending: VoiceProposal | undefined,
  ): Promise<VoiceRouteResult | null> {
    if (route && pending?.voiceId === route.voiceId && route.turn <= pending.turn) {
      route.onInputDecision?.(false);
      return { kind: 'clarify', message: '这句回应已过期，当前待确认要求保持不变。' };
    }
    const pendingReply = await this.resolveVoicePendingProposal(id, text, short, stillCurrent, route, pending);
    if (pendingReply) return pendingReply;
    if (route && !route.resumeReadOnly && pending && (pending.voiceId !== route.voiceId || route.turn > pending.turn + 1 || Date.now() >= pending.expiresAt)) {
      this.consumeVoiceConfirmation(id, stillCurrent, route, pending);
    }
    if (!route?.resumeReadOnly && isVoiceBackchannel(text) && route?.interruptedSpeech) {
      route.onInputDecision?.(true);
      return { kind: 'silent' };
    }
    if (route && !route.resumeReadOnly && isControlConfirm(text) && (pending || short.includes('确认'))) { // WHY: hardcode-ok 保持重构前原有的过期确认兜底判断
      this.consumeVoiceConfirmation(id, stillCurrent, route, pending);
      route.onInputDecision?.(false);
      return {
        kind: 'clarify',
        message: pending
          ? '刚才那项操作已失效，我没有执行。请重新说明要做什么。'
          : '目前没有等待确认的操作，我没有执行新动作。',
      };
    }
    if (!route?.resumeReadOnly && isVoiceSilenceRequest(text)) {
      route?.onInputDecision?.(true);
      return { kind: 'silent', quiet: true };
    }
    if (!route?.resumeReadOnly && isVoiceBackchannel(text) && (route?.interruptedSpeech || route?.recentTurns?.some(t => t.role === 'assistant'))) {
      route?.onInputDecision?.(true);
      return { kind: 'silent' };
    }
    return null;
  }

  private async tryCoordinateVoiceInput(
    id: string,
    text: string,
    before: TaskProgressSnapshot,
    session: Runtime['session'],
    stillCurrent: () => boolean,
    route: VoiceRouteContext | undefined,
    pending: VoiceProposal | undefined,
  ): Promise<VoiceRouteResult | null> {
    if (!route || route.resumeReadOnly || pending || (await this.taskRecords.list(id)).length <= 1) return null;
    const coordinated = await this.coordinateInput({ requestId: route.requestId, conversationId: id, source: 'voice', action: 'steer', expectedRunId: route.runId, text, ...route.input }, stillCurrent);
    if (coordinated === null) return null;
    if (coordinated.question) return { kind: 'clarify', message: coordinated.question };
    if (coordinated.chat) return this.answerSourcedChat(id, text, before, stillCurrent, session, route.turn);
    const receipts = coordinated.receipts ?? [];
    const last = receipts.at(-1);
    return last
      ? { kind: 'action', ok: receipts.every(r => ['accepted', 'applied', 'queued'].includes(r.status)), status: last.status, message: receipts.map(r => r.message).join('；'), receipts }
      : { kind: 'none' };
  }

  private resolveInterruptedVoicePlan(id: string, plan: VoiceIntentPlan, catalog: VoiceTarget[]): VoiceRouteResult {
    const action = plan.steps.length === 1 ? plan.steps[0]?.action : undefined;
    if (action === 'observe' && plan.steps[0]?.target !== null) return { kind: 'clarify', message: '页面问答只读取当前页面，请先切到要看的页面。' };
    if (action === 'status') {
      const name = plan.steps[0]?.target;
      const exact = name ? catalog.filter(c => c.title === name) : [];
      const matches = name ? (exact.length ? exact : catalog.filter(c => c.title.includes(name))) : catalog.filter(c => c.id === id);
      if (matches.length !== 1) return { kind: 'clarify', message: '指定会话不明确，请重新说出完整名称。' };
      return { kind: 'none', resumeReadOnly: 'status', resumeTargetId: matches[0]!.id };
    }
    if (action === 'chat' || action === 'observe') return { kind: 'none', resumeReadOnly: action };
    throw new TaskActionRejected('语音已结束或你正在说新指令，本句未发送。', 'none');
  }

  private async executeVoiceObservation(
    id: string,
    text: string,
    target: string | null,
    before: TaskProgressSnapshot,
    session: Runtime['session'],
    stillCurrent: () => boolean,
    route?: VoiceRouteContext,
  ): Promise<VoiceRouteResult> {
    if (target !== null) return { kind: 'clarify', message: '这次页面问答只查看你当前选中的浏览器页面，请先切到要看的页面。' };
    const observation = route?.input?.observation;
    if (!observation) return { kind: 'none', spokenText: '还没有取得当前浏览器页面，请先打开要看的标签页。' };
    try {
      const rpc = this.entries.get(id)!.runtime.rpc;
      if (!stillCurrent()) throw new Error('本次观察已取消。');
      route?.reportStage?.('observing');
      const page = await rpc.call('observe_page', { token: observation.token }, 15000) as { tabId: number; url: string; title: string; text: string; imageBase64: string; documentId: string; capturedAt: number; scope: string };
      if (!stillCurrent()) throw new Error('本次观察已取消。');
      if (page?.tabId !== observation.tabId || !page.documentId || page.scope !== 'viewport' || !page.imageBase64 || !Number.isFinite(page.capturedAt)) throw new Error('页面观察来源无效。');
      const answer = await session.answerVoiceObservation(text, page, stillCurrent);
      if (!stillCurrent()) throw new Error('本次观察已取消。');
      const originRun = before.runId ?? null, originControl = this.controlVersions.get(id) ?? 0;
      const now = this.getTaskProgress(id);
      if (!now || now.runId !== originRun || (this.controlVersions.get(id) ?? 0) !== originControl) return { kind: 'silent' };
      const delivery = this.publishDelivery(id, 'reply', answer, text, { runId: originRun, controlVersion: originControl });
      this.emit({ type: 'agent_event', conversationId: id, event: { kind: 'notice', message: `已查看当前页面：${page.title}\n${answer}` } });
      const published = this.getTaskProgress(id);
      return { kind: 'none', resumeReadOnly: 'observe', snapshot: published ?? now, spokenText: delivery?.text ?? answer };
    } catch {
      return { kind: 'none', resumeReadOnly: 'observe', spokenText: '这次没有完成当前页面的读取，请稍后再试。' };
    }
  }

  private async tryExecuteSingleVoiceStep(
    id: string,
    text: string,
    prepared: { plan: VoiceIntentPlan; replyText: string | null; protocol: 'free_reply' | 'plan' },
    willStart: boolean,
    requestId: string,
    before: TaskProgressSnapshot,
    versions: Map<string, number>,
    session: Runtime['session'],
    stillCurrent: () => boolean,
    route?: VoiceRouteContext,
  ): Promise<VoiceRouteResult | null> {
    const only = prepared.plan.steps.length === 1 ? prepared.plan.steps[0] : undefined;
    const context = before.conversationContext;
    const sourced = context?.latestResult || (context?.latestDelivery && context.latestDelivery.kind !== "ack");
    if (route?.nativeChat && only?.action === 'chat' && !sourced) return { kind: 'none', nativeChat: true };
    if (only?.action === 'chat' && route?.pendingDelegation) return { kind: 'none', resumeReadOnly: 'chat' };
    if (prepared.replyText && only?.action === 'chat' && isFactFreeClosedUtterance(text)) {
      if (!stillCurrent()) return { kind: 'none', resumeReadOnly: 'chat' };
      return this.deliverVoiceReply(id, text, prepared.replyText, before, stillCurrent, route?.turn);
    }
    if (route?.resumeReadOnly === 'status') {
      const targetId = route.resumeTargetId ?? id;
      return this.withEntryOp(targetId, async () => {
        if (!this.entries.has(targetId) && this.unopened.has(targetId)) {
          await this.openEntry(targetId).catch(() => undefined);
        }
        const target = this.getTaskProgress(targetId);
        const targetEntry = this.entries.get(targetId);
        return target && targetEntry
          ? this.answerSourcedChat(targetId, text, target, stillCurrent, targetEntry.runtime.session, route.turn, 'status')
          : { kind: 'clarify', message: '原目标会话已不可用，请重新询问。' };
      });
    }
    if (willStart) {
      const inputOptions: UserInputOptions = {
        ...(only?.action === 'chat' ? { pageObservation: 'on-demand' as const, conversationOnly: true } : {}),
        ...(route?.nativeChat && route.recentTurns?.length ? { voiceHistory: route.recentTurns } : {}),
      };
      const receipt = await this.dispatchTaskAction({ requestId, conversationId: id, source: 'voice', action: 'start', expectedRunId: before.runId ?? null, expectedControlVersion: versions.get(id), text, ...route?.input }, stillCurrent, inputOptions);
      if (route && !route.resumeReadOnly && receipt.status === 'accepted') {
        this.voicePlans.update(id, route.requestId, { steps: [{ action: 'start', text, targetId: id, targetTitle: this.entries.get(id)?.summary.title, status: 'complete', receipt }] });
      }
      return { kind: 'action', ok: receipt.status === 'accepted', status: receipt.status, message: receipt.message, receipts: [receipt], awaitDelivery: receipt.status === 'accepted', turn: { branch: 'read_only', phase: 'COMMITTED', protocol: prepared.protocol } };
    }
    if (only?.action === 'observe') return this.executeVoiceObservation(id, text, only.target, before, session, stillCurrent, route);
    if (only?.action === 'chat') return this.answerSourcedChat(id, text, before, stillCurrent, session, route?.turn);
    if (only?.action === 'silence') return { kind: 'silent', quiet: true };
    return null;
  }

  private resolveVoicePlanTargets(id: string, steps: ReadonlyArray<VoiceIntentPlan['steps'][number] & { targetConversationId?: string | null }>, catalog: VoiceTarget[]): string[] | VoiceRouteResult {
    let previousTarget=id;
    const targetIds:string[]=[];

    for(const step of steps){
      let targetId=/当前会话|这个会话/.test(step.text)?id:previousTarget;
      const explicitId = typeof step.targetConversationId === 'string' ? step.targetConversationId.trim() : '';

      if (explicitId) {
        const byId = catalog.find(c => c.id === explicitId);
        if (!byId) return { kind: 'clarify', message: '没有找到指定的会话，请确认目标会话。' };
        targetId = byId.id;
      } else if(step.target!==null){
        const name=step.target.trim();
        const byId = name ? catalog.find(c => c.id === name) : undefined;
        if (byId) {
          targetId = byId.id;
        } else {
          const exact=catalog.filter(c=>c.title===name);
          const matches=exact.length?exact:catalog.filter(c=>c.title.includes(name));

          if(matches.length!==1)return {kind:'clarify',message:matches.length?'有多个同名会话，请说出完整且唯一的会话名称。':'没有找到这个会话，请确认完整名称。'};
          targetId=matches[0]!.id;
        }
      }

      targetIds.push(targetId);previousTarget=targetId;
    }
    return targetIds;
  }

  private async enqueueBusyVoiceStart(
    id: string,
    step: VoiceIntentPlan['steps'][number],
    index: number,
    stepCount: number,
    requestId: string,
    receipts: TaskReceipt[],
    journal: VoicePlanStep[],
    save: () => void,
    stillCurrent: () => boolean,
    route?: VoiceRouteContext,
  ): Promise<VoiceRouteResult | null> {
    if (!route || !stillCurrent()) throw new TaskActionRejected('请求已变化，未登记新任务。', 'none');
    const target = 'voice-' + createHash('sha256').update(id + ':' + requestId + ':' + index).digest('hex').slice(0, 32);
    const newPage = /(新(的)?标签页|新(的)?窗口)/.test(step.text); // WHY: hardcode-ok 保持重构前原有的语音新建标签页/窗口意图判断
    const receipt = this.taskQueue.add({
      requestId: stepCount === 1 ? requestId : `${requestId}-${index}`,
      conversationId: target,
      originConversationId: id,
      source: 'voice',
      action: 'start',
      expectedRunId: null,
      text: step.text,
      ...(!newPage && route.input?.context ? { context: route.input.context } : {}),
      ...(route.input?.attachments ? { attachments: route.input.attachments } : {}),
    }, step.text.slice(0, 36));
    const job = this.taskQueue.get(target);
    if (job && route.nativeChat && route.recentTurns?.length && !this.queuedVoiceTurns.has(job)) {
      this.queuedVoiceTurns.set(job, structuredClone(route.recentTurns.slice(-12)));
    }
    await this.taskQueue.persisted();
    receipts.push(receipt);
    journal[index]!.targetId = target;
    journal[index]!.targetTitle = receipt.targetTitle;
    journal[index]!.status = 'complete';
    journal[index]!.receipt = receipt;
    save();
    if (receipt.status === 'rejected') return { kind: 'action', ok: false, status: receipt.status, message: receipt.message, receipts };
    await this.taskQueue.pump();
    const current = this.taskQueue.get(target)!.receipt;
    receipts[receipts.length - 1] = current;
    journal[index]!.receipt = current;
    save();
    if (!['queued', 'accepted', 'applied'].includes(current.status)) {
      return { kind: 'action', ok: false, status: current.status, message: current.message, receipts };
    }
    return null;
  }

  private async executeVoicePlanSteps(
    id: string,
    text: string,
    plan: VoiceIntentPlan,
    targetIds: string[],
    requestId: string,
    before: TaskProgressSnapshot,
    versions: Map<string, number>,
    expected: Map<string, string | null>,
    stillCurrent: () => boolean,
    route?: VoiceRouteContext,
  ): Promise<VoiceRouteResult> {
    const receipts: TaskReceipt[] = [];
    const journal:VoicePlanStep[]=plan.steps.map((step,index)=>({action:step.action,text:step.text,targetId:targetIds[index]!,targetTitle:this.entries.get(targetIds[index]!)?.summary.title ?? this.unopened.get(targetIds[index]!)?.title,status:'unexecuted'}));
    const save=()=>{if(route&&!route.resumeReadOnly)this.voicePlans.update(id,route.requestId,{steps:journal});};

    save();

    for(const [index,step] of plan.steps.entries()) {
      if(step.action==='observe')return {kind:'clarify',message:'请先单独说出要查看的页面问题。'};

      if(step.action==='chat')return {kind:'none'};

      if(step.action==='silence')return {kind:'silent',quiet:true};

      if(step.action==='listen')return {kind:'listening'};

      if(step.action==='clarify')return {kind:'clarify',message:/^(停止|停|停下)[。！!？?\s]*$/.test(step.text.trim())?'你是想停止播报，还是暂停任务？':'请说出目标会话的名称。'};
      const targetId=targetIds[index]!;

      if(step.action==='start'&&targetId===id&&(['running','paused'].includes(before.state)||this.pendingStarts.has(id)||this.runningTasks()>=2)){
        const busyFailure = await this.enqueueBusyVoiceStart(id, step, index, plan.steps.length, requestId, receipts, journal, save, stillCurrent, route);
        if (busyFailure) return busyFailure;
        continue;
      }

      const stepFailure = await this.dispatchVoicePlanStep(id, step, step.action, index, plan.steps.length, targetId, requestId, receipts, journal, save, versions, expected, stillCurrent, text, route);
      if (stepFailure) return stepFailure;
    }

    const last=receipts.at(-1);

    if(!last)return {kind:'none'};

    if(receipts.length===1&&last.action==='status') {
      const target = this.getTaskProgress(last.conversationId);
      const targetSession = this.entries.get(last.conversationId)?.runtime.session;
      if (target && targetSession) return this.answerSourcedChat(last.conversationId,text,target,stillCurrent,targetSession,route?.turn,'status');
      return {kind:'clarify',message:'原目标会话已不可用，请重新询问。'};
    }

    return {kind:receipts.length===1&&last.action==='steer'?'steer':'action',ok:true,status:last.status,message:receipts.map(r=>r.message).join('；'),receipts,turn:{branch:'control',phase:'COMMITTED',protocol:'plan'}};
  }

  private async dispatchVoicePlanStep(
    id: string,
    step: VoiceIntentPlan['steps'][number],
    action: TaskActionRequest['action'],
    index: number,
    stepCount: number,
    targetId: string,
    requestId: string,
    receipts: TaskReceipt[],
    journal: VoicePlanStep[],
    save: () => void,
    versions: Map<string, number>,
    expected: Map<string, string | null>,
    stillCurrent: () => boolean,
    handoffInput: string,
    route?: VoiceRouteContext,
  ): Promise<VoiceRouteResult | null> {
    const sharesInput = targetId === id || /(当前页面|当前页|所选资料|所选图片|所选内容|所选文字|选中的)/.test(step.text); // WHY: hardcode-ok 保持重构前原有的语音上下文共享判断
    if (['pause', 'resume', 'abort'].includes(action)) route?.reportStage?.('controlling');
    journal[index]!.status = 'pending';
    save();
    const resumeCheckpoint = action === 'resume' && (stateIs(this.getTaskProgress(targetId)?.state, 'interrupted', 'idle', 'failed') || this.taskQueue.get(targetId)?.state === 'suspended');
    const inputOptions = action === 'start' && targetId === id && route?.nativeChat && route.recentTurns?.length ? { voiceHistory: route.recentTurns } : undefined;
    const receipt = await this.dispatchTaskAction({
      expectedControlVersion: versions.get(targetId) ?? 0,
      requestId: stepCount === 1 ? requestId : `${requestId}-${index}`,
      conversationId: targetId,
      ...(targetId !== id ? { originConversationId: id } : {}),
      source: 'voice',
      action,
      expectedRunId: expected.get(targetId) ?? null,
      text: step.text,
      ...(((action === 'start' || action === 'steer') && sharesInput || resumeCheckpoint) ? {
        ...(route?.input?.context ? { context: route.input.context } : {}),
        ...(route?.input?.attachments ? { attachments: route.input.attachments } : {}),
      } : {}),
    }, stillCurrent, {...inputOptions,handoffInput,multipleActions:stepCount>1});
    receipts.push(receipt);
    journal[index]!.status = 'complete';
    journal[index]!.receipt = receipt;
    save();
    if (receipt.status !== 'queued' && receipt.status !== 'accepted' && receipt.status !== 'applied') {
      if (action === 'start' && receipt.busyConflict && route && stepCount === 1) {
        const proposal: VoiceProposal = {
          id: route.requestId,
          conversationId: 'voice-' + createHash('sha256').update(id + ':' + route.requestId).digest('hex').slice(0, 32),
          voiceId: route.voiceId,
          turn: route.turn,
          expiresAt: Date.now() + 90000,
          text: step.text,
          ...(sharesInput ? { input: route.input } : {}),
        };
        this.voiceConfirmations.set(id, proposal);
        this.voicePlans.update(id, route.requestId, { proposal });
        return { kind: 'clarify', message: '当前任务还在执行。要另开会话处理这个新任务吗？' };
      }
      return { kind: action === 'steer' ? 'steer' : 'action', ok: false, status: receipt.status, message: receipt.message, receipts, turn: { branch: 'control', phase: 'COMMITTED', protocol: 'plan' } };
    }
    expected.set(targetId, receipt.runId);
    if (['pause', 'abort'].includes(action) || (action === 'resume' && !resumeCheckpoint)) {
      versions.set(targetId, (versions.get(targetId) ?? 0) + 1);
    }
    return null;
  }

  private publishDelivery(conversationId: string, kind: UserDeliveryKind, text: string, replyTo?: string, expected?: { runId: string | null; controlVersion?: number; states?: TaskProgressSnapshot["state"][] }, deliveryId?: string): UserDelivery | null {
    const snap = this.getTaskProgress(conversationId);

    if (!snap) return null;

    if (kind === "finding" && !(expected?.runId ?? snap.runId)) return null;

    if (expected) {
      if (snap.runId !== expected.runId) return null;

      if (expected.controlVersion !== undefined && (this.controlVersions.get(conversationId) ?? 0) !== expected.controlVersion) return null;

      if (expected.states && !expected.states.includes(snap.state)) return null;
    }

    const runId = expected && "runId" in expected ? expected.runId : snap.runId ?? null;

    try {
      const facts = kind === "finding" ? this.deliveryFactsOf(conversationId) : undefined;
      const delivery = createUserDelivery({ conversationId, runId, kind, text, replyTo, ...(deliveryId?{id:deliveryId}:{}), ...(facts ? { facts } : {}) });
      const message: ServerMessage = { type: "agent_event", conversationId, event: { kind: "user_delivery", delivery } };
      this.progress.get(conversationId)?.observe(message);
      this.emit(message);

      return delivery;
    } catch {
      return null;
    }
  }
  private deliveryFactsOf(conversationId: string): UserDeliveryFacts | undefined {
    const progress = this.progress.get(conversationId);

    if (!progress) return undefined;
    const facts = progress.deliveryFacts();
    const snap = this.getTaskProgress(conversationId);

    return projectDeliveryFacts(factsForDelivery(facts,snap?.nextStep), snap?.nextStep);
  }
  private async proposeVoiceTurn(id:string,session:Runtime['session'],text:string,before:TaskProgressSnapshot,catalog:VoiceTarget[],route?:VoiceRouteContext):Promise<{plan:VoiceIntentPlan;replyText:string|null;protocol:'free_reply'|'plan'}>{
    const titles=catalog.flatMap(c=>text.includes(c.title) ? [c.title] : []);

    const turnId=route?.requestId??`${route?.voiceId??id}-${route?.turn??randomUUID()}`;
    this.voiceTurnAborts.get(id)?.abort();
    const abort=new AbortController();
    this.voiceTurnAborts.set(id,abort);

    for(const previous of this.voiceTurns.preparing(id)){
      if(previous===turnId)continue;
      this.releaseVoiceOutput(id,this.voiceTurns.discard(previous));
    }

    for(const previous of this.voiceTurns.committed?.(id)??[])this.voiceTurns.complete(previous);
    this.voiceTurns.begin(turnId,id);
    const protocol=!route?.nativeChat&&isFactFreeClosedUtterance(text)?'free_reply' as const:'plan' as const;
    let prepared:VoiceTurnPreparation;

    try{
      prepared=await session.prepareVoiceTurn({text,state:before.state,allowDirect:!!route?.directSignal && ['none','idle'].includes(before.state),conversationTitles:titles,task:{goal:before.goal,requestId:route?.requestId},conversation:before.conversationContext},{cancel:abort.signal,protocol});
    }catch(error){
      if(this.voiceTurnAborts.get(id)===abort)this.voiceTurnAborts.delete(id);
      this.releaseVoiceOutput(id,this.voiceTurns.discard(turnId));
      throw error;
    }

    if(this.voiceTurnAborts.get(id)===abort)this.voiceTurnAborts.delete(id);
    const released=this.voiceTurns.commit(turnId);

    if(!released)throw new VoiceIntentError('classifier_invalid_reply','turn_superseded');
    this.releaseVoiceOutput(id,released);

    return {plan:prepared.plan,replyText:prepared.replyText,protocol:prepared.protocol};
  }
  private releaseVoiceOutput(id:string,released:{streams:UserDeliveryStream[];deliveries:UserDelivery[]}):void{
    for(const stream of released.streams)this.emit({type:'agent_event',conversationId:id,event:{kind:'user_delivery_stream',stream}});

    for(const delivery of released.deliveries){
      const message:ServerMessage={type:'agent_event',conversationId:id,event:{kind:'user_delivery',delivery}};
      this.progress.get(id)?.observe(message);
      this.emit(message);
    }
  }
  private deliverVoiceReply(id:string,asked:string,text:string,before:TaskProgressSnapshot,stillCurrent:()=>boolean,voiceTurn?:number):VoiceRouteResult{
    const originRun=before.runId??null,originControl=this.controlVersions.get(id)??0;
    const streaming=this.beginDeliveryStream(id,'reply',before,stillCurrent,voiceTurn);

    if(streaming.onText(text)===false){streaming.cancel();

return {kind:'none',resumeReadOnly:'chat'};}

    const delivery=this.publishDelivery(id,'reply',text,asked,{runId:originRun,controlVersion:originControl},streaming.id);

    if(!delivery){streaming.cancel();

return {kind:'none',resumeReadOnly:'chat'};}

    const published=this.getTaskProgress(id);

    return {kind:'none',resumeReadOnly:'chat',snapshot:published??undefined,spokenText:answerSpeech(delivery.text,delivery.sources),turn:{branch:'reply',phase:'COMMITTED',protocol:'free_reply'}};
  }
  private beginDeliveryStream(conversationId:string,kind:UserDeliveryKind,before:TaskProgressSnapshot,stillCurrent:()=>boolean,voiceTurn?:number){
    const id=randomUUID(),runId=before.runId??null,control=this.controlVersions.get(conversationId)??0;
    let sent=false;

    return {id,onText:(text:string)=>{
      const now=this.getTaskProgress(conversationId);

      if(!stillCurrent()||!now||now.runId!==runId||(this.controlVersions.get(conversationId)??0)!==control||stateIs(now.state,'paused','cancelled','failed'))return false;
      sent=true;this.emit({type:'agent_event',conversationId,event:{kind:'user_delivery_stream',stream:{id,runId,kind,text,phase:'streaming',...(voiceTurn!==undefined?{voiceTurn}:{})}}});

return true;
    },cancel:()=>{if(sent)this.emit({type:'agent_event',conversationId,event:{kind:'user_delivery_stream',stream:{id,runId,kind,text:'',phase:'cancelled'}}});}};
  }
  private async answerSourcedChat(id: string, text: string, before: TaskProgressSnapshot, stillCurrent: () => boolean, session: Runtime["session"],voiceTurn?:number,readOnly:'chat'|'status'='chat'): Promise<VoiceRouteResult> {
    const facts = JSON.stringify({ currentStatus: progressSpeech(before), ...session.voiceTaskEvidence(before) });

    if (typeof session.composeUserDelivery !== "function") return { kind: "none", resumeReadOnly: "chat" };
    const originRun = before.runId ?? null;
    const originControl = this.controlVersions.get(id) ?? 0;
    const streaming=this.beginDeliveryStream(id,'reply',before,stillCurrent,voiceTurn);

    try {
      const spoken = await session.composeUserDelivery({
        question: text,
        facts,
        recentTurns: before.conversationContext?.recentTurns ?? [],
        latestDelivery: before.conversationContext?.latestDelivery ?? null,
      },streaming.onText);

      const now = this.getTaskProgress(id);

      if (!stillCurrent() || !now || now.runId !== originRun || (this.controlVersions.get(id) ?? 0) !== originControl) {streaming.cancel();

return { kind: "silent" };}

      if (now.state !== before.state && stateIs(now.state, "failed", "cancelled", "paused")) {streaming.cancel();

return { kind: "silent" };}

      const delivery = this.publishDelivery(id, "reply", spoken, text, { runId: originRun, controlVersion: originControl },streaming.id);

      if (!delivery) {streaming.cancel();

return { kind: "silent" };}

      const published = this.getTaskProgress(id);

      return { kind: "none", resumeReadOnly: readOnly, snapshot: published ?? now, spokenText: delivery.text };
    } catch {
      streaming.cancel();
      const now = this.getTaskProgress(id);

      if (!now || now.runId !== originRun) return { kind: "silent" };

      return { kind: "none", spokenText: "这一轮的正式回答还没有交出来。" };
    }
  }
  private makeupFacts(snap: TaskProgressSnapshot): string | null {
    const latest = snap.conversationContext?.latestResult?.text?.trim();

    if (latest) return latest;
    const results = snap.results ?? [];

    if (results.length) {
      return results.map((item) => `${item.description}：${item.status}`).join("\n").slice(0, 6000);
    }

    if (snap.lastAction) {
      return `最后动作：${snap.lastAction.action}${snap.lastAction.failed ? "（未成功）" : ""}。`;
    }

    if (snap.startedAt !== null && snap.goal) return `任务「${snap.goal}」已结束，没有形成文字结果。`;

    return null;
  }
  private answeringHandoff(id: string, text: string): boolean {
    const pending = this.pendingHandoffs.get(id);
    return !!pending && pending.version === this.controlVersions.get(id)
      && this.getTaskProgress(id)?.runId === pending.runId && !!this.entries.get(id)?.runtime.session.isHeld()
      && confirmsHandback(text, pending.choices);
  }

  private async handToUser(id:string,ask:string,targets?:string[],choices?:string[]):Promise<void>{
    const runId=this.getTaskProgress(id)?.runId;

    if(!runId)throw new Error('没有正在执行的任务，页面没有交给用户。');
    const version = (this.controlVersions.get(id) ?? 0) + 1;
    this.controlVersions.set(id, version);
    this.pendingHandoffs.delete(id);
    const result=await this.controls.request(id,randomUUID(),'pause',runId,'page',undefined,ask,targets);

    if(!result.ok)throw new Error(result.reason??'页面没有交给用户。');
    if (this.getTaskProgress(id)?.runId === runId && this.controlVersions.get(id) === version) this.pendingHandoffs.set(id, { runId, version, choices });
  }

  private async continuesOpenTask(request:TaskActionRequest,snapshot:TaskProgressSnapshot,entry:ConversationEntry):Promise<boolean>{
    if(request.source!=='text'||request.action!=='start'||request.forkedFrom||!request.text?.trim())return false;

    if(!stateIs(snapshot.state,'idle','failed')||!snapshot.runId||!snapshot.goal||!snapshot.recoveryInput||!request.context?.tabId)return false;
    if(!openTaskMatchesRequestSite(request,snapshot,this.progress.get(request.conversationId)?.visitedUrls()??[]))return false;
    const delegating=!!snapshot.continuation&&!['COMPLETED','STOPPED','FAILED'].includes(snapshot.continuation.state);
    const view=projectTaskView(snapshot);

    if(!view.resumable&&!delegating)return false;
    const session=entry.runtime.session;

    if(!session.available||session.isStreaming())return false;
    const lastReply=[...(snapshot.conversationContext?.recentTurns??[])].reverse().find(turn=>turn.role==='assistant')?.text??'';

    return view.goalStatus?.status==='waiting'||asksUser(lastReply);
  }
  taskHistory?: TaskHistoryStore;
  learnedOperations?: LearnedOperationStore;
  siteNotes?: SiteNotesStore;
  private readonly thinkingPreferences = new Map<string, import('../../shared/protocol.js').ThinkingLevel | null>();

  private readonly goalContinuing = new Set<string>();

  private async yieldGoalContinues(except: string, full: () => boolean): Promise<void> {
    for (const id of [...this.goalContinuing]) {
      if (!full()) return;
      const entry = this.entries.get(id);

      if (id === except || !entry?.runtime.session.isStreaming() || entry.runtime.session.isHeld()) continue;
      this.goalContinuing.delete(id);
      this.controlVersions.set(id, (this.controlVersions.get(id) ?? 0) + 1);
      this.progress.get(id)?.abort();
      entry.runtime.handleMessage({ type: 'abort' });
      await this.persistAbortedConversation(id, entry);
      this.emit({ type: 'agent_event', conversationId: id, event: { kind: 'notice', message: '你发了新任务，这条回答不再接着做。回答保持不变。' } });
    }
  }

  private nameTask(id:string,snap:TaskProgressSnapshot,pages:Array<{url:string;title?:string}>):void{
    const entry=this.entries.get(id),session=entry?.runtime.session;

    if(!session?.nameTask||entry?.summary.renamed||!snap.runId||!snap.goal)return;
    const runId=snap.runId,goal=snap.goal;
    const originalPages = JSON.stringify(pages);
    const hosts=[...new Set(pages.flatMap(page=>{const host=memoryHostOfUrl(page.url);

return host?[`${host}${pages.some(other=>other.title&&memoryHostOfUrl(other.url)===host)?'+':''}`]:[];}))].sort();
    const key=`${runId}|${hosts.join(',')}`;
    const state=this.taskNames.get(id);

    if(state?.busy || (state?.key === key && !state.stale)) return;
    const count=state?.key.startsWith(`${runId}|`)?state.count:0;

    if(count>=4)return;
    const attempt = {key, busy:true, count:count+1, stale:false};
    this.taskNames.set(id,attempt);
    void session.nameTask({goal,pages}).then(title=>{
      const entry=this.entries.get(id),progress=this.progress.get(id);

      if (!entry || !progress || this.taskNames.get(id) !== attempt || progress.snapshot().runId !== runId || entry.summary.renamed) return;
      attempt.stale = JSON.stringify(progress.visitedPages()) !== originalPages;
      if (attempt.stale || !title || entry.summary.title === title) return;
      entry.summary.title=title;
      entry.summary.isUntitled=false;
      this.saveCatalog();
      this.emit({type:'conversation_updated',conversationId:id,conversation:{...entry.summary}});
    }).catch(()=>{}).finally(()=>{
      const latest=this.taskNames.get(id),progress=this.progress.get(id);

      if (latest !== attempt) return;
      latest.busy=false;
      if(progress)this.nameTask(id,progress.snapshot(),progress.visitedPages());
    });
  }

  private recordTaskHistory(id: string): void {
    const history=this.taskHistory,progress=this.progress.get(id),snap=this.getTaskProgress(id);

    if(!history||!progress||!snap?.runId||!snap.goal||!stateIs(snap.state,'idle','cancelled','failed'))return;

    const acted=snap.foldedResults?.effects?.acted || (snap.results??[]).some(item=>resultHasWriteEffect(item));
    const committed=snap.foldedResults?.effects?.committed || (snap.results??[]).some(item=>resultLocksWhenUnknown(item));
    const view=projectTaskView(snap);
    const undone=undoneAttempts(snap).length>0;
    const delivery=snap.conversationContext?.latestDelivery;
    const lastReply=[...(snap.conversationContext?.recentTurns??[])].reverse().find(turn=>turn.role==='assistant')?.text??'';

    const hosts=[...new Set(progress.visitedUrls().flatMap(url=>{const host=memoryHostOfUrl(url);

return host?[host]:[];}))].slice(0,16);

    const clip=(text:string,max:number)=>text.length>max?`${text.slice(0,max-1)}…`:text;
    const listed=snap.goalCheck?(snap.goalCheck.status!=='done'&&snap.goalCheck.remaining?[snap.goalCheck.remaining]:[]):delivery?.unfinished?.length?delivery.unfinished:view.outstanding.map(item=>item.description);
    // WHY: only the user can pay and the extension cannot see whether they did, so history says it is unconfirmed rather than leaving it out.
    const unpaid=undoneAttempts(snap).some(attempt=>attempt.heldReason==='pay')?['付款是否完成没法核实']:[];
    const unfinished=[...unpaid,...listed].slice(0,16).map(text=>clip(text,300));

    const raw:TaskHistoryEntry={
      id:snap.runId,conversationId:id,goal:clip(snap.goal,600),
      revisions:(snap.recoveryInput?.requirements??[]).filter(text=>text!==snap.goal).slice(-16).map(text=>clip(text,600)),
      hosts,
      outcome:outcomeOf(snap.state,snap.goalCheck?snap.goalCheck.status==='done':!view.resumable&&!unfinished.length&&!undone),
      summary:clip(answerSpeech((delivery?deliveryTextWithNote(delivery):'')||lastReply,delivery?.sources).replace(/\s+/g,' ').trim(),600),
      unfinished,startedAt:snap.startedAt,endedAt:Date.now(),
    };

    if(snap.goalPage?.title)raw.page=clip(snap.goalPage.title,200);
    const entrySummary = this.entries.get(id)?.summary;
    if (entrySummary) {
      const line = endingFromResults(snap.results ?? [], raw.outcome, snap.foldedResults?.effects);
      if (line) entrySummary.ending = line;
      if (hosts[0]) entrySummary.site = hosts[0];
      else delete entrySummary.site;
      this.saveCatalog();
      this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...entrySummary } });
    }
    const entry=redactTaskSecrets(raw);
    const session=this.entries.get(id)?.runtime.session;

    if(acted)void session?.noticeHabit?.(entry).catch(()=>{});

    if(!committed&&!undone&&(!snap.goalCheck||snap.goalCheck.status==='done'))return;
    const written=history.record(entry).catch(()=>{});

    const dating=(session?.datePastTask?.(entry)??Promise.resolve(null)).catch(()=>null);
    void Promise.all([written,dating]).then(([,dated])=>dated?history.patchDate(entry.id,entry.endedAt,dated):undefined).catch(()=>{});
    const labeling=(session?.labelPastTask?.(entry)??Promise.resolve(null)).catch(()=>null);
    void Promise.all([written,labeling]).then(([,label])=>label?history.patchLabel(entry.id,entry.endedAt,label):undefined).catch(()=>{});
    const describing=(session?.describePastTaskDone?.(entry)??Promise.resolve(null)).catch(()=>null);
    void Promise.all([written,describing]).then(([,done])=>done?history.patchDone(entry.id,entry.endedAt,done):undefined).catch(()=>{});

  }
  private async fulfillOwedDelivery(id: string): Promise<void> {
    const progress = this.progress.get(id);
    const session = this.entries.get(id)?.runtime.session;
    const snap = this.getTaskProgress(id);
    const facts = snap ? this.makeupFacts(snap) : null;

    if (!progress || !snap || !facts || snap.state !== "idle" || !snap.runId) return;
    const existing = snap.conversationContext?.latestDelivery;

    if (progress.hasFinding() || (existing && existing.kind !== "ack" && existing.runId === snap.runId)) return;

    if(snap.nextStep?.delivery==='none')return;

    if(snap.nextStep?.delivery==='partial'){
      const count=(snap.results??[]).filter(item=>item.status==='satisfied').length+(snap.foldedResults?.count??0);

      if(!count)return;
      const edits = snap.foldedResults?.effects?.acted || snap.results?.some(item => item.status === "satisfied" && resultHasWriteEffect(item));
      this.publishDelivery(id,'finding',edits ? '助手没给出最后的回答就停了。页面上可能已经改了一部分，请看一下。' : '这次没有给出最后的回答。',
        undefined,{runId:snap.runId,controlVersion:snap.controlVersion,states:['idle']});

      return;
    }

    if (typeof session?.composeUserDelivery !== "function") return;

    if (this.makeupRuns.has(snap.runId)) {
      this.emit({ type: "agent_event", conversationId: id, event: { kind: "notice", message: "这一轮有来源结果，但正式回答还没有交出来。" } });

      return;
    }

    const originRun = snap.runId;
    const originControl = this.controlVersions.get(id) ?? 0;
    this.makeupRuns.add(originRun);
    const streaming=this.beginDeliveryStream(id,'finding',snap,()=>this.getTaskProgress(id)?.state==='idle');

    try {
      const spoken=await session.composeUserDelivery({question:snap.goal,facts,
        recentTurns:snap.conversationContext?.recentTurns??[],latestDelivery:snap.conversationContext?.latestDelivery??null},streaming.onText);

      const now = this.getTaskProgress(id);

      if (!now || now.runId !== originRun || now.state !== "idle" || (this.controlVersions.get(id) ?? 0) !== originControl) {streaming.cancel();

return;}

      if (this.progress.get(id)?.hasFinding() || (now.conversationContext?.latestDelivery && now.conversationContext.latestDelivery.kind !== "ack")) {streaming.cancel();

return;}

      if (!this.publishDelivery(id, "finding", spoken, undefined, { runId: originRun, controlVersion: originControl, states: ["idle"] },streaming.id)) {streaming.cancel();

return;}
    } catch {
      streaming.cancel();
      const now = this.getTaskProgress(id);

      if (now?.runId === originRun && now.state === "idle" && !progress.hasFinding()) {
        this.emit({ type: "agent_event", conversationId: id, event: { kind: "notice", message: "这一轮有来源结果，但正式回答还没有交出来。" } });
      }
    }
  }
  private async mergeSeparateAsk(id: string, here?: PageContext): Promise<void> {
    const job=this.taskQueue.get(id);

    if(!job?.request.originConversationId||job.request.source!=='text'||job.receipt.result||isMerged(job)||this.merging.has(id))return;
    this.merging.add(id);

    try{
      const origin=job.request.originConversationId,originSession=this.entries.get(origin)?.runtime.session;
      const running=originSession?.isStreaming() || originSession?.isHeld();
      const currentRun=this.getTaskProgress(id)?.runId??null;
      const separateRun=job.receipt.runId&&job.receipt.runId!==currentRun?null:currentRun;
      const sent=await this.dispatchTaskAction({requestId:`merge-${randomUUID()}`,conversationId:origin,source:'text',action:running?'steer':'start',
        expectedRunId:this.getTaskProgress(origin)?.runId??null,text:job.request.text,...(job.request.context??here?{context:job.request.context??here}:{}),...(job.request.pages?{pages:job.request.pages}:{}),...(job.request.attachments?{attachments:job.request.attachments}:{})}).catch((error:unknown)=>({status:'rejected' as const,message:error instanceof Error?error.message:String(error)}));

      if(!['accepted','applied','queued'].includes(sent.status)){
        this.emit({type:'agent_event',conversationId:origin,event:{kind:'notice',message:`没能并回上一件：${sent.message.replace(/[。.]+$/,'')}。另开的那件照常在做。`}});
        this.emitReceipt(job.receipt);

        return;
      }

      const stopped=['queued','suspended'].includes(job.state) ? this.taskQueue.cancel(id)
        : this.entries.has(id) && separateRun ? await this.dispatchTaskAction({requestId:`merge-abort-${randomUUID()}`,conversationId:id,source:'text',action:'abort',expectedRunId:separateRun}).catch(()=>undefined)
        : undefined;
      if (stopped?.status === "applied") this.taskQueue.settleSeparate(id,{merged:true});
      else this.emit({type:"agent_event",conversationId:origin,event:{kind:"notice",message:"已把补充交给上一件，没能确认另开的任务是否已中止。请查看它的进度。"}});
    }finally{this.merging.delete(id);}
  }

  private async relaySeparateAnswer(id: string): Promise<void> {
    if(this.taskMutations.has(id))return;
    const record=await this.syncTask(id);
    const job=this.queueRun(id),snapshot=this.getTaskProgress(id);
    const delivery=snapshot?.conversationContext?.latestDelivery;
    if(!job?.request.originConversationId)return;
    if (this.taskMutations.has(id) || snapshot?.state==='running' || record && record.runId !== snapshot?.runId) return;

    if(snapshot?.state!=='cancelled'&&snapshot?.state!=='failed'&&delivery&&delivery.kind!=='ack'&&delivery.text.trim()&&delivery.runId===snapshot?.runId)this.taskQueue.settleSeparate(id,{text:delivery.text});
    else if(snapshot?.state==='failed'||snapshot?.state==='cancelled')this.taskQueue.settleSeparate(id,{failed:snapshot.state==='cancelled'?'已停下，没有做完。':'没做成，出错了。'});
  }

  private emitReceipt(receipt: TaskReceipt): void {
    if (this.dispatcher.store.isInternal(receipt)) return;
    for(const id of new Set([receipt.conversationId,...(receipt.originConversationId?[receipt.originConversationId]:[])]))this.emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:receipt.message,
      ...(receipt.message.startsWith('同一请求编号')?{}:{receipt})}});
  }
  private publishRunIdentity(conversationId: string): void {
    const entry = this.entries.get(conversationId);
    const snapshot = this.getTaskProgress(conversationId);

    if (!entry || !snapshot) return;
    entry.summary.runId = snapshot.runId ?? null;

    if(snapshot.state==='interrupted')entry.summary.checkpoint='interrupted';
    else delete entry.summary.checkpoint;
    entry.summary.updatedAt = Date.now();
    this.saveCatalog();
    this.emit({ type: "conversation_updated", conversationId, conversation: { ...entry.summary } });
  }
  private async quickVoiceAction(id:string,text:string,action:DirectAction,route:VoiceRouteContext,signal:AbortSignal,stillCurrent:()=>boolean):Promise<VoiceRouteResult> {
    const runtime=this.entries.get(id)?.runtime;
    if (!runtime) return {kind:'silent'};
    const current=()=>{
      const live=this.getTaskProgress(id);
      return stillCurrent() && this.entries.get(id)?.runtime===runtime && !!live && live.runId===route.runId &&
        (live.controlVersion??0)===(route.controlVersion??0) && ['idle','none'].includes(live.state) && !runtime.session.isHeld() && !runtime.session.isStreaming();
    };
    const read=async <K extends 'snapshot'|'get_active_tab'>(name:K,params:ToolContract[K]['params'])=>
      await runtime.rpc.call(name,params,3000,undefined,undefined,undefined,undefined,signal) as ToolContract[K]['data'];
    return runDirect(action,{
      current,signal,inputId:route.requestId,text,tabId:route.input?.observation?.tabId,
      active:async()=>(await read('get_active_tab',{})).tab,
      observe:async(tabId,voiceGrid)=>(await read('snapshot',{tabId,voiceGrid})).observation,
      run:call=>this.executeRealtimeBrowserTool(id,call,route.input??{},signal),
    });
  }

  private readonly directVoiceInputs = new Map<string, {inputId: string; runId: string | null}>();

  async executeRealtimeBrowserTool(id: string, call: RealtimeBrowserCall, input: VoiceInputContext, signal: AbortSignal): Promise<unknown> {
    validateRealtimeBrowserTool(call.name, call.args);
    return this.withEntryOp(id, async () => {
      if (!this.entries.has(id) && this.unopened.has(id)) await this.openEntry(id);
      const entry = this.entries.get(id), progress = this.progress.get(id);

      if (!entry || !progress || !this.connected || signal.aborted) throw realtimeBrowserError('语音会话或浏览器连接已失效，未执行。', 'not_executed');
      const snapshot = progress.snapshot();

      const readOnly = ['snapshot','read_element','read_elements'].includes(call.name)
        || call.name === 'tabs' && ['list','active'].includes(String(call.args.action));

      if (entry.runtime.session.isStreaming() || entry.runtime.session.isHeld() || this.pendingStarts.has(id) || ['running','paused'].includes(snapshot.state)
        || snapshot.state === 'interrupted' && !readOnly) {
        throw realtimeBrowserError('原任务仍在执行、接管或等待恢复；请先处理原任务，未并发操作页面。', 'not_executed');
      }

      const previous = this.directVoiceInputs.get(id);

      if (previous?.inputId === call.inputId && previous.runId !== snapshot.runId) throw realtimeBrowserError('原任务已变化，旧语音工具未执行。', 'not_executed');

      if (previous?.inputId !== call.inputId) {
        const before = snapshot;

        if (snapshot.state !== 'interrupted') progress.request(call.text,input.context,input.attachments);
        else progress.recordUserTurn(call.text,call.inputId);

        try { await entry.runtime.session.persistAcceptedTask(progress.snapshot(),input.attachments); }
        catch (error) { progress.restoreResults(before); throw realtimeBrowserError(error, 'not_executed'); }

        entry.runtime.session.prepareRealtimeBrowserInput(call.text,input.context);
        this.directVoiceInputs.set(id,{inputId:call.inputId,runId:progress.snapshot().runId ?? null});
        this.publishRunIdentity(id);
      }

      return entry.runtime.session.executeRealtimeBrowserTool(call.name,call.args,signal,{inputId:call.inputId,runId:progress.snapshot().runId ?? null});
    });
  }

  private async tryQuickNavSwitch(request: TaskActionRequest, entry: ConversationEntry): Promise<Pick<TaskReceipt, 'status' | 'message' | 'runId'> | null> {
    const intent = parseQuickNavIntent(request.text ?? '');

    if (!intent) return null;

    const tabs = await entry.runtime.session.quickNavTabList?.().catch(() => null) ?? null;

    if (!tabs?.length) return null;

    const tab = matchQuickNavTab(intent.target, tabs);

    if (!tab) return null;

    const targetProgress = this.progress.get(request.conversationId)!;
    const beforeAccept = targetProgress.snapshot();
    targetProgress.request(request.text ?? '', request.context, request.attachments);
    targetProgress.goals.clear();
    const acceptedRunId = targetProgress.snapshot().runId ?? null;

    try {
      await entry.runtime.session.persistAcceptedTask(targetProgress.snapshot(), request.attachments);
    } catch (error) {
      targetProgress.restoreResults(beforeAccept);
      throw new TaskActionRejected(`任务未能保存到本地，尚未接收、没有启动：${error instanceof Error ? error.message : String(error)}`, 'retry');
    }

    this.taskQueue.bindRun(request.conversationId, acceptedRunId);
    if (isUntitledConversation(entry.summary)) {
      entry.summary.title = (request.text ?? '').trim().slice(0, 36) || entry.summary.title;
      entry.summary.isUntitled = false;
    }
    this.publishRunIdentity(request.conversationId);
    this.pendingStarts.add(request.conversationId);
    setTimeout(() => { void this.completeQuickNavSwitch(request.conversationId, entry, tab, acceptedRunId); }, 0);

    return { status: 'accepted', runId: acceptedRunId, message: `已接收新任务：${request.text ?? ''}` };
  }

  private async completeQuickNavSwitch(conversationId: string, entry: ConversationEntry, tab: { id: number; title: string; url: string }, runId: string | null): Promise<void> {
    try {
      const landed = await entry.runtime.session.runQuickNavSwitch(tab.id);

      if (!landed.shown) throw new Error('标签页存在，但没能确认它已切到你眼前。');

      const delivery = createUserDelivery({ conversationId, runId, kind: 'finding', text: `已切到「${tab.title}」（${tab.url}）。` });
      this.messagePumps.get(conversationId)?.({ type: 'agent_event', event: { kind: 'user_delivery', delivery } });
      this.messagePumps.get(conversationId)?.({ type: 'agent_event', event: { kind: 'goal_check', status: 'done' } });
    } catch (error) {
      this.messagePumps.get(conversationId)?.({ type: 'agent_event', event: { kind: 'notice', message: `快速切换没有完成：${error instanceof Error ? error.message : String(error)}` } });
    } finally {
      this.pendingStarts.delete(conversationId);
    }
  }

  async dispatchTaskAction(request: TaskActionRequest, stillCurrent = () => true, inputOptions?: DispatchOptions, internal = false): Promise<TaskReceipt> {
    if (!isTaskActionRequest(request)) throw new Error('无效的任务请求');
    return this.withEntryOp(request.conversationId, async () => {
      if (!this.entries.has(request.conversationId) && this.unopened.has(request.conversationId)) await this.openEntry(request.conversationId);
      const record = request.taskId ? await this.taskRecords.get(request.taskId) : undefined;
      if (!inputOptions?.pinnedRun && !request.retry && record && record.executionConversationId === request.conversationId && request.expectedRunId === null && record.runId !== null && ['running','paused','waiting'].includes(record.state)) request = {...request,expectedRunId:record.runId};
      if (request.taskId && (!record || record.executionConversationId !== request.conversationId || record.runId !== request.expectedRunId)) throw new TaskActionRejected('任务身份已变化，操作未执行。', 'none');
      if (record?.state === 'cancelled' && request.action !== 'status') throw new TaskActionRejected('任务已经取消，不能继续。', 'none');
      const mutation = ['steer','abort','pause','resume'].includes(request.action);
      const replay = !!this.dispatcher.get(request.conversationId,request.requestId);
      if (mutation) this.taskMutations.set(request.conversationId,(this.taskMutations.get(request.conversationId) ?? 0)+1);
      try {
        const receipt = await this.dispatchExecutionAction(request,stillCurrent,inputOptions,internal);
        const accepted = ['accepted','applied','queued'].includes(receipt.status);
        const task = await this.syncTask(request.conversationId,accepted && request.action === 'steer' && !replay);
        const result = { ...receipt, ...(task ? {taskId:task.id,taskState:task.state,targetTitle:task.goal.split('\n')[0]!.slice(0,36)} : {}) };
        if (accepted) this.taskQueue.applyControl(request.conversationId,result);
        if (this.taskQueue.get(request.conversationId)) await this.taskQueue.persisted();
        if (!internal) this.emitReceipt(result);
        return result;
      } finally {
        if (mutation) {
          const count=(this.taskMutations.get(request.conversationId) ?? 1)-1;
          if (count) this.taskMutations.set(request.conversationId,count);
          else {
            this.taskMutations.delete(request.conversationId);
            if (request.action === 'steer' || request.action === 'resume') void this.relaySeparateAnswer(request.conversationId).catch(()=>this.emit({type:'agent_event',conversationId:request.originConversationId??request.conversationId,event:{kind:'error',message:'结果尚未保存并交付，请核对原任务。'}}));
          }
        }
      }
    });
  }

  private normalizeTextRequest(request: TaskActionRequest): TaskActionRequest {
    const entry = this.entries.get(request.conversationId);
    return normalizeStaleTextSteer({
      request,
      snapshot: this.getTaskProgress(request.conversationId) ?? null,
      streaming: entry?.runtime.session.isStreaming() ?? false,
      held: entry?.runtime.session.isHeld() ?? false,
      settleChecking: () => entry?.runtime.session.settleAnswerGate() ?? false,
    });
  }

  private async dispatchExecutionAction(request: TaskActionRequest, stillCurrent = () => true, inputOptions?: DispatchOptions, internal = false): Promise<TaskReceipt> {
    if (!isTaskActionRequest(request)) throw new Error('无效的任务请求');

    request = this.normalizeTextRequest(request);

    if (['start', 'steer', 'abort'].includes(request.action)) this.goalContinuing.delete(request.conversationId);

    const waiting=this.taskQueue.get(request.conversationId);

    if(waiting&&(['queued','suspended'].includes(waiting.state)||waiting.state==='starting'&&!waiting.receipt.runId)&&request.action!=='start'){
      if(!stillCurrent()||request.expectedRunId!==null)throw new TaskActionRejected('待办身份已变化，操作未执行。', 'none');

      const receipt=await this.dispatcher.dispatch(request,waiting.title,async()=>{
        if (this.entries.get(request.conversationId)?.summary.checkpoint === 'unavailable') throw new TaskActionRejected(TASK_CHECKPOINT_UNAVAILABLE, 'none');

        if(request.action==='resume'&&!this.connected)throw new TaskActionRejected('连接尚未恢复，待办仍保留。', 'retry');

        if(request.action==='resume'&&waiting.request.context){
          const original=pageRecoveryKey(waiting.request.context.tabId,waiting.request.context.url);

          if(!original||!request.context||pageRecoveryKey(request.context.tabId,request.context.url)?.urlHash!==original.urlHash)throw new TaskActionRejected('请先打开这项待办原来的页面再继续；原要求和附件仍保留。', 'none');
        }

        const amendment=request.action==='resume'?resumeConsent(request,false,inputOptions).amendment:undefined;

        if(amendment&&waiting.state==='suspended'){
          try{this.taskQueue.revise(request.conversationId,amendment,request);}
          catch(error){throw new TaskActionRejected(error instanceof Error?error.message:'修改未保存。','none');}
        }

        const result=request.action==='abort'?this.taskQueue.cancel(request.conversationId):request.action==='steer'?this.taskQueue.revise(request.conversationId,request.text??'',request):request.action==='status'?this.taskQueue.get(request.conversationId)?.receipt:request.action==='resume'?this.taskQueue.resumePending(request.conversationId,request.context):undefined;

        if(!result)throw new TaskActionRejected('待办已变化，这条操作未执行。', 'none');

        return {...result,status:request.action==='steer'?'accepted':request.action==='status'?'applied':result.status};
      }, {internal});

if(request.action==='resume'&&receipt.status==='queued')this.pumpTasks();

return receipt;
    }

    const currentSummary = this.entries.get(request.conversationId)?.summary;
    const title = request.action==='start' && currentSummary && isUntitledConversation(currentSummary)
      ? request.text?.trim().slice(0,36) || currentSummary.title
      : currentSummary?.title ?? '会话不可用';
    const originalRequest = request;

    const receipt = await this.dispatcher.dispatch(
      originalRequest,
      title,
      () => this.executeDispatchedTaskAction(originalRequest, title, stillCurrent, inputOptions),
      { internal, deferredResume: request.action === 'resume' && stateIs(this.getTaskProgress(request.conversationId)?.state, 'interrupted', 'idle', 'failed') },
    );

    return receipt;
  }

  private async executeDispatchedTaskAction(
    originalRequest: TaskActionRequest,
    title: string,
    stillCurrent: () => boolean,
    inputOptions?: DispatchOptions,
  ) {
    // WHY: 先等上一件的结果交回主会话，再看当前状态；新任务一开始，那份结果就对不上任务编号了。
    if (originalRequest.action === 'start') await this.handingOver.get(originalRequest.conversationId);
    if (!stillCurrent()) throw new TaskActionRejected('语音已结束或你正在说新指令，本句未发送。', 'none');
    const entry = this.entries.get(originalRequest.conversationId);
    const initialSnapshot = this.getTaskProgress(originalRequest.conversationId);
    if (!entry || !initialSnapshot) throw new TaskActionRejected('目标会话不可用，操作未执行。', 'none');
    if (entry.summary.checkpoint === 'unavailable') throw new TaskActionRejected(TASK_CHECKPOINT_UNAVAILABLE, 'none');

    const resolved = await this.resolveDispatchedRequest(originalRequest, entry, initialSnapshot, inputOptions?.conversationOnly);
    let request = resolved.request;
    let snapshot = initialSnapshot;
    const consent = this.consentToResume(request, resolved.explicitAmendment, entry, snapshot, inputOptions);
    request = consent.request;

    const delegated = await this.handleDelegationAction(request, entry, snapshot);
    if (delegated.receipt) return delegated.receipt;
    snapshot = delegated.snapshot;

    if (request.action === 'status') return { status: 'applied' as const, runId: snapshot.runId ?? null, message: progressSpeech(snapshot) };
    if (!this.connected && request.action !== 'abort') throw new TaskActionRejected('连接尚未恢复，原任务和待办已保留。', 'retry');

    const prepared = await this.prepareCheckpointContinuation(originalRequest, request, consent.amendment, consent.explicitAmendment, entry, snapshot);
    request = prepared.request;
    snapshot = prepared.snapshot;

    let checkpointReceipt;
    try { checkpointReceipt = await this.resumeOrPauseInterruptedTask(request, entry, snapshot, stillCurrent); }
    catch (error) {
      if (error instanceof TaskActionRejected) await prepared.staged?.revoke();
      throw error;
    }
    prepared.staged?.keep();
    if (checkpointReceipt) return checkpointReceipt;
    if (request.action === 'start') return this.startDispatchedTask(request, title, entry, snapshot, stillCurrent, inputOptions);
    if (request.action === 'pause' || request.action === 'resume' || request.action === 'abort') {
      return this.controlDispatchedTask(request, request.action, entry, snapshot, consent.amendment);
    }
    if (request.action !== 'steer') throw new TaskActionRejected('这项调度能力尚未开放。', 'none');
    return this.steerDispatchedTask(request, entry, snapshot, inputOptions, stillCurrent);
  }

  private async resolveDispatchedRequest(
    originalRequest: TaskActionRequest,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    conversationOnly = false,
  ): Promise<{ request: TaskActionRequest; explicitAmendment: boolean }> {
    const settledRequest = this.normalizeTextRequest(originalRequest);
    const continuation = !conversationOnly && settledRequest.source === 'text' ? continuationInput(settledRequest.text ?? '') : null;
    const explicitAmendment = !!continuation?.amendment && !!snapshot.runId && !!snapshot.recoveryInput;

    let request = settledRequest.source === 'text' && settledRequest.action === 'start' && !settledRequest.forkedFrom
      && continuation
      && (snapshot.state === 'interrupted' || stateIs(snapshot.state, 'idle', 'failed') && (projectTaskView(snapshot).resumable || explicitAmendment))
      ? { ...originalRequest, action: 'resume' as const } : originalRequest;

    if (!conversationOnly && snapshot.continuation && !['COMPLETED', 'STOPPED', 'FAILED'].includes(snapshot.continuation.state) && originalRequest.source === 'text' && originalRequest.action === 'start') {
      const command = (originalRequest.text ?? '').trim().replace(/[。！!？?\s]/g, '');
      if (['停止', '停止关注', '中止', '中止关注', '取消关注'].includes(command)) request = { ...originalRequest, action: 'abort' };
      else if (['暂停', '暂停关注'].includes(command)) request = { ...originalRequest, action: 'pause' };
      else if (continuation) request = continuation.amendment ? { ...originalRequest, action: 'steer', text: continuation.amendment } : { ...originalRequest, action: 'resume' };
    }
    if (request === originalRequest) request = settledRequest;
    if (!conversationOnly && request === settledRequest && await this.continuesOpenTask(settledRequest, snapshot, entry)) request = { ...settledRequest, action: 'steer' as const };

    if (request.expectedRunId !== (snapshot.runId ?? null)) throw new TaskActionRejected('原任务已停止或发生变化，操作未执行。', 'none');
    if (request.expectedControlVersion !== undefined && request.expectedControlVersion !== (this.controlVersions.get(request.conversationId) ?? 0)) {
      throw new TaskActionRejected('页面归属又变了，旧计划的后续步骤没有执行。', 'none');
    }
    return { request, explicitAmendment };
  }

  private consentToResume(
    request: TaskActionRequest,
    explicitAmendment: boolean,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    inputOptions?: DispatchOptions,
  ): { request: TaskActionRequest; amendment?: string; explicitAmendment: boolean } {
    if (request.action !== 'resume') return { request, explicitAmendment };
    const handedOver = entry.runtime.session.isHeld() || entry.runtime.control.isGroupHeld();
    const { amendment } = resumeConsent(request, handedOver, inputOptions);
    if (!amendment) return { request, explicitAmendment };
    const delegation = snapshot.continuation;
    if (delegation && this.observers.has(request.conversationId) && !['COMPLETED', 'STOPPED', 'FAILED'].includes(delegation.state)) {
      if (handedOver) throw new TaskActionRejected('页面还在你手上，这句没有执行。请先单独说“继续”，再说要改什么。', 'none');
      // WHY: 网页关注的“继续”只恢复观察，带着要求时按修改原委托办。
      return { request: { ...request, action: 'steer', text: amendment }, explicitAmendment };
    }
    return { request, amendment, explicitAmendment: explicitAmendment || !!snapshot.runId && projectTaskView(snapshot).resumable };
  }

  private async handleDelegationAction(
    request: TaskActionRequest,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
  ): Promise<{ receipt?: { status: 'accepted' | 'applied'; runId: string | null; message: string }; snapshot: TaskProgressSnapshot }> {
    const observer = this.observers.get(request.conversationId), delegation = snapshot.continuation;
    if (!observer || !delegation || ['COMPLETED', 'STOPPED', 'FAILED'].includes(delegation.state) || !['pause', 'abort', 'steer', 'start', 'resume'].includes(request.action)) {
      return { snapshot };
    }
    if (request.action === 'pause' || request.action === 'abort') {
      await observer.control(request.action === 'abort' ? 'stop' : 'pause', request.action === 'abort' ? '用户停止' : '用户暂停');
      this.controlVersions.set(request.conversationId, (this.controlVersions.get(request.conversationId) ?? 0) + 1);
      this.queueTaskView(request.conversationId);
      if (entry.runtime.session.isStreaming()) entry.runtime.session.abort();
      if (request.action === 'abort') {
        await this.cancelFollowUps(request.conversationId);
        this.progress.get(request.conversationId)!.abort();
      }
      await this.saveContinuation(request.conversationId);
      return { snapshot, receipt: { status: 'applied', runId: snapshot.runId ?? null, message: request.action === 'abort' ? '关注已停止，已有结果保留。' : '关注已暂停，等待你继续。' } };
    }
    if (request.action === 'start') throw new TaskActionRejected('原来的网页关注还在进行。要另开会话处理这个新问题吗？', 'new_conversation');
    if (request.action === 'resume') {
      if (delegation.state === 'WAITING_CONDITION') return { snapshot, receipt: { status: 'applied', runId: snapshot.runId ?? null, message: `仍在关注：${delegation.condition.description}` } };
      if (delegation.state === 'RUNNING' || delegation.state === 'VERIFYING') return { snapshot, receipt: { status: 'applied', runId: snapshot.runId ?? null, message: '正在按原委托处理。' } };
      try { await observer.resume(request.context); }
      catch (error) { throw new TaskActionRejected(error instanceof Error ? error.message : '未能继续关注。', 'none'); }
      this.queueTaskView(request.conversationId);
      return { snapshot, receipt: { status: 'applied', runId: snapshot.runId ?? null, message: '已继续关注，条件满足后自动处理。' } };
    }
    if (request.action === 'steer' && !entry.runtime.session.isStreaming()) {
      if (!request.context || request.context.url !== delegation.url) throw new TaskActionRejected('请先回到原委托页面。', 'none');
      await observer.control('revise', '用户修改了原委托');
      const current = this.progress.get(request.conversationId)!;
      const revoke = current.recordRequirement(request.text ?? '', request.context, request.attachments);
      current.recordUserTurn(request.text ?? '', request.requestId);
      current.reviseResults();
      const live = current.snapshot().continuation!;
      current.setContinuation({ ...live, state: 'RUNNING', processingVersion: live.observedVersion, segmentStartedAt: Date.now() });
      await this.saveContinuation(request.conversationId);
      try { await entry.runtime.session.continueCondition(current.snapshot(), true); }
      catch (error) {
        if (error instanceof TaskActionRejected) revoke();
        await observer.control('pause', error instanceof Error ? error.message : '未能继续原委托');
        if (error instanceof TaskActionRejected) await this.saveContinuation(request.conversationId);
        throw error;
      }
      return { snapshot, receipt: { status: 'accepted', runId: snapshot.runId ?? null, message: '正在按当前要求继续原委托。' } };
    }
    if (request.action === 'steer') {
      await observer.control('revise', '用户修改了目标，旧条件已撤销');
      const c = this.progress.get(request.conversationId)!.snapshot().continuation!;
      this.progress.get(request.conversationId)!.setContinuation({ ...c, state: 'RUNNING', segmentStartedAt: Date.now() });
    }
    return { snapshot: this.getTaskProgress(request.conversationId)! };
  }

  private async prepareCheckpointContinuation(
    originalRequest: TaskActionRequest,
    initialRequest: TaskActionRequest,
    amendment: string | undefined,
    explicitAmendment: boolean,
    entry: ConversationEntry,
    initialSnapshot: TaskProgressSnapshot,
  ): Promise<{ request: TaskActionRequest; snapshot: TaskProgressSnapshot; staged?: StagedRequirement }> {
    let request = initialRequest;
    let snapshot = initialSnapshot;
    let staged: StagedRequirement | undefined;
    const picksUp = request.action === 'resume'
      && (snapshot.state === 'interrupted' || stateIs(snapshot.state, 'idle', 'failed') && (projectTaskView(snapshot).resumable || explicitAmendment));
    // WHY: 先确认接得下去再写记录。写完才拒绝的话，回执写着未送达，原任务里却已经多了这句。
    if (picksUp) this.assertCanResume(request, entry, snapshot);
    if (amendment && picksUp) {
      staged = await this.stageRequirement(request, entry, amendment, undefined, originalRequest.text ?? '');
      snapshot = this.progress.get(request.conversationId)!.snapshot();
    }
    if (request.action === 'steer' && stateIs(snapshot.state, 'idle', 'failed') && !entry.runtime.session.isStreaming()) {
      if (!snapshot.runId || !snapshot.recoveryInput || !request.context?.tabId || !entry.runtime.session.available) {
        throw new TaskActionRejected('续接需要原任务记录、当前页面和可用模型；补充尚未发送。', entry.runtime.session.available ? 'none' : 'retry');
      }
      if (this.runningTasks() >= 2) throw new TaskActionRejected('当前执行名额已满；这条续接未执行，原任务记录保持不变。', 'retry');
      staged = await this.stageRequirement(request, entry, request.text ?? '', request.context, request.text ?? '');
      const progress = this.progress.get(request.conversationId)!;
      progress.interrupt('manual_continuation');
      snapshot = progress.snapshot();
      request = { ...request, action: 'resume' };
    }
    if (stateIs(snapshot.state, 'idle', 'failed') && (projectTaskView(snapshot).resumable || explicitAmendment)
      && (request.action === 'resume' || request.action === 'start' && isInterruptedResumeText(request.text ?? ''))) {
      if (request.action !== 'resume') throw new TaskActionRejected('请继续原任务，不要将未完成事项重新登记为新任务。', 'none');
      this.progress.get(request.conversationId)!.interrupt('manual_continuation');
      snapshot = this.getTaskProgress(request.conversationId)!;
      this.publishRunIdentity(request.conversationId);
    }
    return { request, snapshot, ...(staged ? { staged } : {}) };
  }

  // WHY: the resume that follows needs the requirement already saved, and can still be refused; what the user said is noted only once it is not.
  private async stageRequirement(request: TaskActionRequest, entry: ConversationEntry, text: string, context: PageContext | undefined, said: string): Promise<StagedRequirement> {
    const progress = this.progress.get(request.conversationId)!;
    const rollback = progress.recordRequirement(text, context, request.attachments);
    try {
      await entry.runtime.session.persistAcceptedTask(progress.snapshot(), request.attachments);
    } catch (error) { rollback(); throw error; }

    return {
      keep: () => this.progress.get(request.conversationId)?.recordUserTurn(said, request.requestId),
      revoke: async () => {
        rollback();
        await entry.runtime.session.persistTaskResults?.(progress.snapshot());
      },
    };
  }

  private assertCanResume(request: TaskActionRequest, entry: ConversationEntry, snapshot: TaskProgressSnapshot): void {
    const available = entry.runtime.session.available;
    if (snapshot.state === 'interrupted') {
      if (!request.expectedRunId || !snapshot.goal) throw new TaskActionRejected('没有可以接着做的原任务。', 'none');
      if (this.checkpointResumes.has(request.conversationId)) throw new TaskActionRejected('正在恢复原任务，不用再点继续。', 'none');
    } else if (!request.context?.tabId || !available) {
      throw new TaskActionRejected('继续前需要当前页面和可用模型，原任务的未完成记录保持不变。', available ? 'none' : 'retry');
    }
    if (this.runningTasks() >= 2) throw new TaskActionRejected('现在同时做的任务太多，原任务还在，稍后再继续。', 'retry');
    if (!available) throw new TaskActionRejected('当前模型不可用，原任务还在。', 'retry');
  }

  private async resumeOrPauseInterruptedTask(
    request: TaskActionRequest,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    stillCurrent: () => boolean,
  ) {
    if (request.action === 'resume' && snapshot.state === 'interrupted') {
      this.assertCanResume(request, entry, snapshot);
      this.pendingStarts.add(request.conversationId);
      this.checkpointResumes.add(request.conversationId);
      const version = this.controlVersions.get(request.conversationId) ?? 0;
      try {
        await entry.runtime.session.waitForStop?.();
        const context = await entry.runtime.session.recoveryContext(snapshot, request.context);
        const now = this.getTaskProgress(request.conversationId);
        if (!this.connected || !stillCurrent() || !now || now.runId !== snapshot.runId || now.state !== 'interrupted' || version !== (this.controlVersions.get(request.conversationId) ?? 0)) {
          throw new TaskActionRejected('原任务已取消或变了，没有恢复。', this.connected ? 'none' : 'retry');
        }
        this.taskPages.set(request.conversationId, context.tabId);
        this.progress.get(request.conversationId)!.prepareResume();
        await entry.runtime.session.resumeInterruptedTask(snapshot, context, request.attachments, request.pages);
      } catch (error) {
        this.pendingStarts.delete(request.conversationId);
        this.checkpointResumes.delete(request.conversationId);
        throw error;
      }
      return { action: 'resume' as const, status: 'accepted' as const, runId: request.expectedRunId, message: '已从检查点继续原任务；先重新读取当前页面，再处理未完成项。' };
    }
    if (request.action === 'pause' && snapshot.state === 'interrupted') {
      this.controlVersions.set(request.conversationId, (this.controlVersions.get(request.conversationId) ?? 0) + 1);
      this.pendingStarts.delete(request.conversationId);
      this.checkpointResumes.delete(request.conversationId);
      this.progress.get(request.conversationId)!.interrupt(snapshot.interruptionReason ?? 'manual_continuation');
      entry.runtime.session.abort();
      await entry.runtime.session.persistTaskResults?.(this.progress.get(request.conversationId)!.snapshot());
      return { status: 'applied' as const, runId: request.expectedRunId, message: '恢复已停止，原任务仍保留在检查点；没有继续执行。' };
    }
    return null;
  }

  private handOverRun(id: string, ended: TaskProgressSnapshot): void {
    if (this.pendingTextFollowUps.peek(id)?.after === ended.runId && ended.state !== 'interrupted') this.pendingTextFollowUps.release(id);
    const handedOver = this.fulfillOwedDelivery(id).then(async () => { this.recordTaskHistory(id); await this.relaySeparateAnswer(id); });
    const waited = handedOver.catch(() => {}).then(() => { if (this.handingOver.get(id) === waited) this.handingOver.delete(id); });
    if (this.queueRun(id) || this.pendingTextFollowUps.size(id)) this.handingOver.set(id, waited);
    void handedOver.then(async () => { await waited; await this.drainPendingTextFollowUp(id); })
      .catch(() => this.emit({ type: 'agent_event', conversationId: id, event: { kind: 'error', message: '结果尚未保存并交付，请核对原任务。' } }));
  }

  // WHY: 排队任务答完后，它的会话还能接着问。旧的排队记录只管它自己那一次，不能替后来的问题作决定。
  private queueRun(id: string): QueuedTask | undefined {
    const job = this.taskQueue.get(id);

    return job && job.receipt.runId === (this.progress.get(id)?.currentRunId() ?? null) ? job : undefined;
  }

  private queueAllowsStart(request: TaskActionRequest): boolean {
    const job = this.taskQueue.get(request.conversationId);
    if (!job) return true;

    return job.request.requestId === request.requestId ? job.state === 'starting' : ['completed', 'cancelled', 'failed'].includes(job.state);
  }

  private async startDispatchedTask(
    request: TaskActionRequest,
    title: string,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    stillCurrent: () => boolean,
    inputOptions?: DispatchOptions,
  ) {
    const { rootInput, ...given } = inputOptions ?? {};
    const sessionOptions: DispatchOptions | undefined = Object.keys(given).length ? given : undefined;
    const reserved = this.taskQueue.get(request.conversationId);
    const ownsReservation = reserved?.state === 'starting' && reserved.request.requestId === request.requestId;
    if ((this.pendingStarts.has(request.conversationId) && !ownsReservation) || snapshot.state === 'running' || entry.runtime.session.isStreaming()) {
      throw new TaskActionRejected('当前任务还在执行。要另开会话处理这个新任务吗？', 'new_conversation');
    }
    if (snapshot.state === 'paused' || entry.runtime.session.isHeld()) throw new TaskActionRejected('页面现在归你。请继续原任务，或另开会话。', 'busy');
    if (this.runningTasks() - (ownsReservation ? 1 : 0) >= 2) {
      await this.yieldGoalContinues(request.conversationId, () => this.runningTasks() - (ownsReservation ? 1 : 0) >= 2);
    }
    if (this.runningTasks() - (ownsReservation ? 1 : 0) >= 2) throw new TaskActionRejected('当前执行名额已满，请等待运行中的任务完成。', 'retry');
    if (request.context?.tabId !== undefined) this.taskPages.set(request.conversationId, request.context.tabId);
    if (!entry.runtime.session.available) throw new TaskActionRejected('当前执行模型不可用，任务未启动。', 'retry');

    if (!inputOptions?.conversationOnly && request.source === 'text' && !request.attachments?.length && !request.pages?.length && !this.taskQueue.get(request.conversationId)) {
      const quickReceipt = await this.tryQuickNavSwitch(request, entry);
      if (quickReceipt) return quickReceipt;
    }

    if (request.forkedFrom) {
      const source = request.forkedFrom;
      const original = this.dispatcher.get(source.conversationId, source.requestId);
      if (!original?.newConversationRequest) throw new TaskActionRejected('原请求已变化，请重新确认任务内容。', 'none');
      const proposal = this.voiceConfirmations.get(source.conversationId);
      if (proposal?.id === source.requestId) {
        this.voiceConfirmations.delete(source.conversationId);
        this.voicePlans.update(source.conversationId, proposal.id, { proposal: { ...proposal, expiresAt: 0 } });
      }
    }

    // WHY: 要在改动任务记录之前拦下。登记之后再拒绝，会把还能继续的旧任务顶掉。
    if (!stillCurrent() || !this.queueAllowsStart(request)) throw new TaskActionRejected('任务已取消或暂停，没有启动。', 'none');

    const targetProgress = this.progress.get(request.conversationId)!;
    const beforeAccept = targetProgress.snapshot();
    targetProgress.request(request.text ?? '', request.context, request.attachments);
    if (inputOptions?.conversationOnly) targetProgress.goals.clear();
    const acceptedRunId = targetProgress.snapshot().runId ?? null;

    let snapshotSaved = false;
    try {
      await entry.runtime.session.persistAcceptedTask(targetProgress.snapshot(), request.attachments);
      snapshotSaved = true;
      await this.rememberTask(request, targetProgress.snapshot(), rootInput);
    } catch (error) {
      if (targetProgress.currentRunId() !== acceptedRunId) throw error;
      targetProgress.restoreResults(beforeAccept);
      // WHY: 两份存档分开写。只恢复内存会让重启把这条从未启动的问题当成中断任务。
      if (snapshotSaved) {
        try {
          await entry.runtime.session.persistTaskResults(beforeAccept);
          await entry.runtime.session.flushPersistence?.();
        } catch {
          throw new TaskActionRejected('新问题没有启动，之前的进度也未能恢复到本地。请先核对原任务。', 'none');
        }
      }
      throw new TaskActionRejected(`任务未能保存到本地，尚未接收、没有启动：${error instanceof Error ? error.message : String(error)}`, 'retry');
    }

    if (!this.queueAllowsStart(request) || !stillCurrent() || this.lifecycle === "disposed") {
      targetProgress.abort();
      this.publishRunIdentity(request.conversationId);
      await entry.runtime.session.persistTaskResults?.(targetProgress.snapshot());
      await this.syncTask(request.conversationId, false, targetProgress.snapshot());
      throw new TaskActionRejected('任务已取消或暂停，没有启动。', 'none');
    }
    const priorTitle = { title: entry.summary.title, isUntitled: entry.summary.isUntitled };
    this.taskQueue.bindRun(request.conversationId, acceptedRunId);
    if (isUntitledConversation(entry.summary)) {
      entry.summary.title = title;
      entry.summary.isUntitled = false;
    }
    this.publishRunIdentity(request.conversationId);
    this.pendingStarts.add(request.conversationId);

    try {
      const options = request.pages?.length || request.source === 'voice'
        ? { ...sessionOptions, ...(request.pages?.length ? { pages: request.pages } : {}), ...(request.source === 'voice' ? { spoken: true } : {}) }
        : sessionOptions;
      if (options) entry.runtime.session.startTask(request.text ?? '', request.context, request.attachments, options);
      else entry.runtime.session.startTask(request.text ?? '', request.context, request.attachments);
    } catch (error) {
      this.pendingStarts.delete(request.conversationId);
      if (targetProgress.currentRunId() === acceptedRunId) {
        targetProgress.abort();
        const cancelled = targetProgress.snapshot();
        targetProgress.restoreResults(beforeAccept);
        if (entry.summary.title === title && !entry.summary.renamed) Object.assign(entry.summary, priorTitle);
        this.publishRunIdentity(request.conversationId);
        await Promise.all([
          this.syncTask(request.conversationId, false, cancelled),
          entry.runtime.session.persistTaskResults?.(beforeAccept),
        ]);
      }
      throw error;
    }

    return { action: 'start' as const, status: 'accepted' as const, runId: entry.summary.runId ?? null, message: `已接收新任务：${request.text ?? '使用所选资料'}` };
  }

  private async controlDispatchedTask(
    request: TaskActionRequest,
    action: 'pause' | 'resume' | 'abort',
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    amendment?: string,
  ) {
    if (!request.expectedRunId) throw new TaskActionRejected('当前没有可控制的任务。', 'none');
    if (action === 'resume' && !entry.runtime.session.isHeld() && !entry.runtime.control.isGroupHeld()) {
      throw new TaskActionRejected(snapshot.state === 'cancelled' ? '任务已经中止，不能继续原任务。'
        : snapshot.state === 'running' ? '任务正在进行，不需要继续。' : '现在没有可以接着做的任务，什么都没执行。', 'none');
    }
    if (action !== 'resume' && !stateIs(snapshot.state, 'running', 'paused', ...(action === 'abort' ? ['cancelled', 'interrupted'] as const : []))) {
      throw new TaskActionRejected('当前没有正在执行的任务，操作未执行。', 'none');
    }
    const expectedRunId = request.expectedRunId;
    let outcome: { ok: boolean; reason?: string; uncertain?: boolean; partial?: boolean } = { ok: false };
    const control = async () => {
      this.controlVersions.set(request.conversationId, (this.controlVersions.get(request.conversationId) ?? 0) + 1);
      outcome = await this.controls.request(request.conversationId, request.requestId, action, expectedRunId, request.scope, request.tabId);
      // WHY: only a plain refusal means nothing took effect; thrown here so whatever was stored for this resume is taken back.
      if (!outcome.ok && !outcome.uncertain && !outcome.partial) throw new TaskActionRejected(outcome.reason ?? '页面控制没有生效。', 'none');
    };
    // WHY: 交还一生效就接着做，补充要先存进去。
    if (amendment) await this.deliverRequirement({ ...request, text: amendment }, entry, expectedRunId, async () => {
      const withdraw = entry.runtime.session.queueSteerForResume(amendment, request.context, request.attachments, request.pages);
      try { await control(); }
      catch (error) {
        if (error instanceof TaskActionRejected) withdraw();
        throw error;
      }
    });
    else await control();
    if (!outcome.ok) {
      if (outcome.uncertain) throw new Error('Control outcome unknown');
      throw new TaskActionFailed(outcome.reason ?? '部分成员已继续，其余仍暂停。');
    }
    if (this.getTaskProgress(request.conversationId)?.runId !== request.expectedRunId) throw new Error('Run changed during control');
    const message = action === 'pause'
      ? (request.scope === 'page' ? '当前页面已接管，你可以操作。' : '任务已暂停，页面现在归你。')
      : action === 'resume' ? '原任务已恢复。' : '任务已中止。';
    return { status: 'applied' as const, runId: request.expectedRunId, message };
  }

  private async deliverRequirement(request: TaskActionRequest, entry: ConversationEntry, runId: string | null, deliver: () => unknown): Promise<void> {
    const progress = this.progress.get(request.conversationId)!;
    const revoke = progress.recordRequirement(request.text ?? '', request.context, request.attachments);

    try { await deliver(); }
    catch (error) {
      if (error instanceof TaskActionRejected) {
        revoke();
        await entry.runtime.session.persistTaskResults?.(progress.snapshot());
      }
      throw error;
    }

    const current = this.progress.get(request.conversationId);
    const sameRun = !!current && (current.snapshot().runId ?? null) === runId;
    if (sameRun) {
      current.reviseResults();
      current.recordUserTurn(request.text ?? '', request.requestId);
    }
    // WHY: the change is already with the task, so a failed save is a warning; reporting it as undelivered would invite sending it twice.
    try {
      await entry.runtime.session.persistRecoveryAttachments?.(runId, request.attachments);
      if (sameRun) await entry.runtime.session.persistTaskResults?.(current.snapshot());
    } catch { this.emit({ type: 'agent_event', conversationId: request.conversationId, event: { kind: 'error', message: '修改已经收到，但没能存下来。要是任务中途断了，继续前需要重说一次。' } }); }
  }

  private async steerDispatchedTask(
    request: TaskActionRequest,
    entry: ConversationEntry,
    snapshot: TaskProgressSnapshot,
    inputOptions?: DispatchOptions,
    stillCurrent = () => true,
  ) {
    if (snapshot.state === 'interrupted') {
      if (this.checkpointResumes.has(request.conversationId)) throw new TaskActionRejected('正在恢复原任务，这条修改还没发送。', 'retry');
      const progress = this.progress.get(request.conversationId)!;
      const revoke = progress.recordRequirement(request.text ?? '', undefined, request.attachments);
      try {
        // WHY: one record for the request and its files, so a refused change leaves neither behind.
        await entry.runtime.session.persistAcceptedTask(progress.snapshot(), request.attachments);
      } catch (error) {
        revoke();
        throw error instanceof TaskActionRejected ? error : new TaskActionRejected('这条修改没能存下来，原任务没变。请再发一次。', 'retry');
      }
      progress.reviseResults();
      progress.recordUserTurn(request.text ?? '', request.requestId);
      try { await entry.runtime.session.persistTaskResults?.(progress.snapshot()); } catch {}
      return { status: 'accepted' as const, runId: snapshot.runId ?? null, message: '修改已保存到原任务；明确说“继续原任务”后再执行。' };
    }

    if (entry.runtime.session.isHeld()) {
      const originRun = snapshot.runId;
      const handoff = this.pendingHandoffs.get(request.conversationId);
      await this.deliverRequirement(request, entry, originRun ?? null, () =>
        entry.runtime.session.queueSteerForResume(request.text ?? '', request.context, request.attachments, request.pages));
      const answer = inputOptions?.handoffInput ?? request.text ?? "";
      if (handoff && this.pendingHandoffs.get(request.conversationId) === handoff && originRun === handoff.runId
        && !inputOptions?.multipleActions && stillCurrent() && this.answeringHandoff(request.conversationId, answer)
        && confirmsHandback(request.text ?? "", handoff.choices)) {
        this.pendingHandoffs.delete(request.conversationId);
        this.controlVersions.set(request.conversationId, handoff.version + 1);
        let reason = '页面控制没有确认';
        try {
          const resumed = await this.controls.request(request.conversationId, randomUUID(), 'resume', handoff.runId);
          if (resumed.ok) return { status: 'accepted' as const, runId: originRun, message: '已收到，正在继续原任务。' };
          reason = resumed.reason ?? reason;
        } catch (error) { reason = error instanceof Error ? error.message : reason; }
        return { status: 'accepted' as const, runId: originRun, message: `${RESUME_UNCONFIRMED}：${reason}。请先查看当前页面状态。` };
      }
      return { status: 'accepted' as const, runId: originRun ?? null, message: `修改已保存，继续后生效：${request.text ?? '所选资料'}` };
    }

    if (!request.expectedRunId || snapshot.runId !== request.expectedRunId || !['running', 'idle'].includes(snapshot.state) || !entry.runtime.session.isStreaming()) {
      throw new TaskActionRejected('原任务已中止或变了，修改没有发送。', 'none');
    }
    const originRun = snapshot.runId;
    await this.deliverRequirement(request, entry, originRun ?? null, () =>
      entry.runtime.session.steerCurrentTask(request.text!, request.context, request.attachments, {
        rewrite: request.source === 'text',
        pages: request.pages,
        spoken: request.source === 'voice' || inputOptions?.spoken,
      }));
    return { status: 'accepted' as const, runId: originRun, message: `${request.source === 'voice' ? '语音修改' : '修改'}已送达当前任务：${request.text}` };
  }
  list(): ConversationSummary[] { return [...this.entries.values()].map(({ summary }) => ({ ...summary })); }
  private epochs(runtime:Runtime){
    return {main:runtime.session.executionEpoch?.()??0};
  }

  private shouldDropWhileInterrupted(id: string, message: ServerMessage, progress: TaskProgress): boolean {
    if (progress.currentState() !== "interrupted" || this.checkpointResumes.has(id)) return false;
    return message.type === "status" || (message.type === "agent_event" && INTERRUPTED_DROPPED_EVENTS.has(message.event.kind));
  }

  private emitTransientStream(id: string, message: ServerMessage, progress: TaskProgress, summary: ConversationSummary): boolean {
    if (message.type !== "agent_event" || !TRANSIENT_STREAM_EVENTS.has(message.event.kind)) return false;
    // WHY: transient streaming deltas do not change persisted task progress, checkpoint, or identity headers, so skipping snapshot() avoids per-token structuredClone storms.
    if (progress.currentState() === "interrupted") summary.checkpoint = "interrupted";
    else delete summary.checkpoint;
    summary.runId = progress.currentRunId();
    this.emit({ ...message, conversationId: id });
    return true;
  }

  private shouldSkipPump(generation: number, summary: ConversationSummary): boolean {
    return generation !== this.clearGeneration || summary.checkpoint === "unavailable";
  }

  private persistPumpProgress(id: string, message: ServerMessage, snapshot: TaskProgressSnapshot): void {
    if (message.type === "agent_event" && TRANSIENT_STREAM_EVENTS.has(message.event.kind)) return;
    this.entries.get(id)?.runtime.session.persistTaskResults?.(snapshot);
  }

  private pumpNeedsSnapshot(message: ServerMessage, progressChanged: boolean): boolean {
    if (progressChanged) return true;
    return message.type === "agent_event"
      && ["agent_start", "tool_end", "agent_end", "goal_check", "error", "tool_observation"].includes(message.event.kind);
  }

  private syncPumpCheckpoint(summary: ConversationSummary, progress: TaskProgress, snapshot: TaskProgressSnapshot | null): string | null {
    const liveState = snapshot ? snapshot.state : progress.currentState();
    if (liveState === "interrupted") summary.checkpoint = "interrupted";
    else delete summary.checkpoint;
    return (snapshot ? snapshot.runId : progress.currentRunId()) ?? null;
  }

  private handlePumpPreEmit(id: string, message: ServerMessage, progress: TaskProgress, snapshot: TaskProgressSnapshot | null): boolean {
    if (!snapshot || message.type !== "agent_event") return false;
    const kind = message.event.kind;
    if (isLeadSession(message.sessionId) && ["agent_end", "goal_check", "error"].includes(kind)) {
      void this.syncTask(id, false, snapshot).catch(() => this.emit({ type: "agent_event", conversationId: id, event: { kind: "error", message: "任务状态未能保存，请核对已有结果。" } }));
    }
    if (["agent_start", "tool_end", "agent_end"].includes(kind)) {
      this.nameTask(id, snapshot, progress.visitedPages());
    }
    if (kind === "tool_observation") {
      this.entries.get(id)?.runtime.session.persistTaskResults?.(snapshot);
      return true;
    }
    return false;
  }

  private handlePumpPostEmit(id: string, message: ServerMessage, progress: TaskProgress, snapshot: TaskProgressSnapshot | null): void {
    if (message.type !== "agent_event") return;
    const kind = message.event.kind;
    const lead = isLeadSession(message.sessionId);
    if (lead && kind === "agent_start") this.taskQueue.resumeSeparate(id);
    if (lead && kind === "goal_check" && message.event.status === "continue") this.goalContinuing.add(id);
    if (lead && kind === "agent_end") this.goalContinuing.delete(id);
    if (snapshot && kind === "agent_end" && lead && !snapshot.continuation) {
      this.handOverRun(id, snapshot);
      try { this.taskQueue.finish(id, queueEndOf(progress.currentState())); } catch { this.emit({ type: "agent_event", conversationId: id, event: { kind: "error", message: "任务结束状态未能保存，请核对已有结果。" } }); }
      this.pumpTasks();
    }
    if (lead && kind === "goal_check" && ["done", "needs_user", "open", "blocked", "unavailable"].includes(message.event.status)) {
      void this.observers.get(id)?.settled(message.event.status as "done" | "needs_user" | "open" | "blocked" | "unavailable").catch(error => console.error("[continuation] could not save verification", error));
    }
    if (snapshot && kind === "agent_end" && snapshot.continuation) this.pumpTasks();
    if (snapshot && kind === "error" && snapshot.continuation) void this.observers.get(id)?.settled("unavailable").catch(error => console.error("[continuation] failure checkpoint unavailable", error));
  }

  private noteCommittedUserModel(sourceId: string, message: ServerMessage): void {
    if (message.type !== "model_info" || !message.model || this.pendingUserModel !== message.model) return;
    const committed = message.model;
    this.pendingUserModel = undefined;
    this.preferredNewModel = committed;
    this.setUnopenedModel(committed);
    for (const [otherId, other] of this.entries) {
      if (otherId !== sourceId && other.summary.model !== committed && !other.runtime.session.isStreaming()) {
        other.runtime.handleMessage({ type: "set_model", conversationId: otherId, model: committed });
      }
    }
  }

  private isInvalidCreation(generation: number): boolean {
    return generation !== this.clearGeneration || this.lifecycle === "disposed";
  }

  private create(id: string, title: string, restored?: ConversationSummary, initialUntitled?: boolean, initialModel?: string): Promise<ConversationEntry> {
    const existing = this.entries.get(id);

    if (existing) return Promise.resolve(existing);
    const pending = this.pending.get(id);

    if (pending) return pending;
    const generation = this.clearGeneration;
    const restoredSnapshot = restored ? { ...restored } : undefined;
    const summary: ConversationSummary = {
      id,
      title,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      state: "idle",
      mode: "act",
      ...restored,
      ...(!restored && initialModel ? { model: initialModel } : {}),
      ...(!restored && initialUntitled !== undefined ? { isUntitled: initialUntitled } : {}),
      runId: null,
    };
    const states = new Map<string, "idle" | "running" | "user">();
    const progress = new TaskProgress(id);
    this.progress.set(id, progress);
    progress.onUpdate = () => this.queueTaskView(id);

    const pump = (message: ServerMessage) => {
      if (this.progress.get(id) !== progress || this.deletions.has(id) || this.shouldSkipPump(generation, summary)) return;
      const currentRun=progress.currentRunId();
      const stale=typeof message.runId==='string'&&currentRun!==null&&message.runId!==currentRun;

      if(stale){
        this.emit({...message,conversationId:id});

        return;
      }

      if (this.shouldDropWhileInterrupted(id, message, progress)) return;

      if(message.type==='agent_event'&&isLeadSession(message.sessionId)&&['agent_start','agent_end','error'].includes(message.event.kind)){this.pendingStarts.delete(id);this.checkpointResumes.delete(id);}

      if(message.type==='status'&&isLeadSession(message.sessionId)&&message.state==='running'){this.pendingStarts.delete(id);this.checkpointResumes.delete(id);}

      const progressChanged = progress.observe(message);
      if (this.emitTransientStream(id, message, progress, summary)) return;
      if (message.type === 'agent_event' && isLeadSession(message.sessionId) && message.event.kind === 'goal_check') {
        const c = progress.currentContinuation();
        if (c && message.event.status === 'checking' && c.state === 'RUNNING') progress.setContinuation({ ...c, state: 'VERIFYING' });
        if (c && message.event.status === 'continue' && c.state === 'VERIFYING') progress.setContinuation({ ...c, state: 'RUNNING' });
      }
      // WHY: skip cloning full TaskProgressSnapshot and JSON-stringifying durableTaskSnapshot on UI-only events (turn_start, turn_end, answer_sources, thinking_level, notice) that do not alter TaskProgress.
      const progressSnapshot = this.pumpNeedsSnapshot(message, progressChanged) ? progress.snapshot() : null;
      const liveRunId = this.syncPumpCheckpoint(summary, progress, progressSnapshot);
      if (this.handlePumpPreEmit(id, message, progress, progressSnapshot)) return;

      if (progressSnapshot) this.persistPumpProgress(id, message, progressSnapshot);
      summary.runId = liveRunId;
      const live=this.entries.get(id)?.runtime;
      const carriesIdentity=['tool_call','control_result','team_status','status'].includes(message.type)||(message.type==='agent_event'&&message.event.kind==='agent_start');
      const scoped:ServerMessage = { ...message, conversationId: id, ...(live&&carriesIdentity?{epochs:{...this.epochs(live),...message.epochs}}:{}) };
      const freshDisplayCall = message.type === 'tool_call' && typeof message.sdkId === 'string' && isHostDirectCallId(message.sdkId);

      if(carriesIdentity&&scoped.type!=='task_control'&&!freshDisplayCall)scoped.runId=liveRunId;
      this.emit(scoped);
      this.handlePumpPostEmit(id, message, progress, progressSnapshot);

      if (message.type === 'agent_event' && message.event.kind === 'goal_check' && message.event.status !== 'continue' && message.event.status !== 'checking' && isLeadSession(message.sessionId) && progress.currentState() === 'idle') {
        this.recordTaskHistory(id);
        void this.drainPendingTextFollowUp(id);
      }

      if (message.type === 'agent_event' && message.event.kind === 'agent_start') this.emit({type:'conversation_updated',conversationId:id,conversation:{...summary}});

      if (message.type === "status") {
        const prevState = summary.state;
        states.set(message.sessionId ?? "main", message.state);
        summary.state = [...states.values()].includes("running") ? "running" : [...states.values()].includes("user") ? "user" : "idle";
        summary.updatedAt = Date.now();
        updateSummaryUnread(summary, prevState, id === this.selectedConversationId);
        if (summary.state === "user") summary.ending = "页面现在归你";
        else if (summary.ending === "页面现在归你") delete summary.ending;
        this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...summary } });
        this.onEntryStatus(id, summary.state);
      }

      if (noteSummary(summary, message)) this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...summary } });
      this.noteCommittedUserModel(id, message);

      if (message.type === "status" || message.type === "model_info") this.saveCatalog();
    };
    this.messagePumps.set(id, pump);
    const promise = this.factory(id, pump, summary).then(async (runtime) => {
      if (this.isInvalidCreation(generation)) {
        this.disposeStaleRuntime(runtime);
        throw new Error("CONVERSATION_CLEARED");
      }
      // WHY: Other requests sharing this creation must not see a session before its reading handoff is imported.
      if (restored && this.store?.readingFor) {
        try {
          const reading = await this.store.readingFor(id);
          if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
          if (reading) await runtime.session.importReading(reading);
          if (this.isInvalidCreation(generation)) throw new Error("CONVERSATION_CLEARED");
        } catch (error) {
          this.disposeStaleRuntime(runtime);
          throw error;
        }
      }
      summary.model = runtime.session.modelName();
      runtime.onHandToUser?.((ask, targets, choices) => this.handToUser(id, ask, targets, choices));
      runtime.control.setTabCoordinator?.(async (owner, members, userNamedThisPage) => {
        const held = this.entries.get(owner);
        const source = held?.runtime;

        if (!source) return {};

        if (source.session.isHeld()) {
          const title = held!.summary.title;
          if (!userNamedThisPage) throw new Error(`${HELD_BY_OTHER_TASK_ERROR}。占着它的任务是「${title}」。只有用户最新一句话明确要操作这一页时，才调用 take_tab 并带 userNamedThisPage:true；否则不要再试，直接告诉用户：可以回到那个任务交还，或明确说要操作这一页。`);

          runtime.session.notifyUser(`已接手这一页；任务「${title}」仍暂停，之后可以回到它接着做。`);

          return { pausedTask: title };
        }
        await source.control.stopMembersForForeignTakeover(members);

        return {};
      });
      runtime.control.setIdleOwnerCheck?.(owner => this.conversationIdle(owner));
      const entry = { summary, runtime };
      let restoredResults: TaskProgressSnapshot | null | undefined;

      try {
        restoredResults = runtime.session.readPersistedTaskResults?.();

        if (restoredResults && restoredResults.conversationId !== id) throw new Error(TASK_CHECKPOINT_UNAVAILABLE);
      } catch {
        summary.state = 'idle';
        summary.runId = restored?.runId ?? null;
        summary.checkpoint = 'unavailable';
        restoredResults = null;
        progress.observe({type:'agent_event',event:{kind:'error',message:TASK_CHECKPOINT_UNAVAILABLE}});
      }

      let restoredInterrupted=false;

      if (restoredResults) {
        progress.restoreResults(restoredResults);
        const restoredSnapshot=progress.snapshot();
        summary.runId = restoredSnapshot.runId;
        restoredInterrupted=restoredSnapshot.state==='interrupted';

        if(restoredInterrupted){summary.state='idle';summary.checkpoint='interrupted';summary.updatedAt=Date.now();}
        else { if (summary.state === 'running') summary.state = 'idle'; delete summary.checkpoint; }
      }
      else if (summary.checkpoint !== 'unavailable') delete summary.checkpoint;
      runtime.session.bindTaskResults?.({
        getSnapshot: () => progress.snapshot(),
        stopAfterFailures: () => { progress.stopAfterFailures(); runtime.session.persistTaskResults?.(progress.snapshot()); },
        stopForRestrictedPage: () => { progress.stopForRestrictedPage(); runtime.session.persistTaskResults?.(progress.snapshot()); },
        register: items => {
          if (!progress.currentRunId() || progress.currentState() === "cancelled") throw new Error("当前没有可登记结果的任务");
          progress.registerResults(items); runtime.session.persistTaskResults?.(progress.snapshot());
        },
        deliveryFacts: () => progress.deliveryFacts(),
        answerSources: () => progress.answerSources(),
        releasableAfterHandback: () => progress.releasableAfterHandback(),
        releaseAfterHandback: ids => { progress.releaseAfterHandback(ids); runtime.session.persistTaskResults?.(progress.snapshot()); },
      });
      runtime.session.bindDeliveryRun?.(() => this.progress.get(id)?.currentRunId() ?? null);

      for (const [model, level] of this.thinkingPreferences) runtime.session.setThinking(model, level, true);
      runtime.session.emitThinkingLevel();
      runtime.session.bindVoiceTurnGate?.(this.voiceTurns);
      runtime.session.bindConversationContext?.(() => this.getTaskProgress(id));
      runtime.session.bindVisitedUrls?.(() => this.progress.get(id)?.visitedUrls() ?? []);
      const savedTask = await this.taskRecords.findExecution(id,progress.currentRunId() ?? null).catch((error: unknown) => { runtime.dispose(); throw error; });
      if (this.isInvalidCreation(generation)) {
        this.disposeStaleRuntime(runtime);
        throw new Error("CONVERSATION_CLEARED");
      }
      // WHY: 恢复历史消息时用户仍可在列表改名，不能让刚打开的旧副本覆盖新标题。
      const latest = this.unopened.get(id);
      if (latest?.renamed) Object.assign(summary, { title: latest.title, isUntitled: false, renamed: true });
      if (latest && !latest.unread && summary.unread) summary.unread = false;
      this.entries.set(id, entry);
      this.touchEntry(id);
      this.unopened.delete(id);
      if (savedTask) this.controlVersions.set(id,Math.max(this.controlVersions.get(id) ?? 0,savedTask.controlVersion));
      restoredInterrupted = reconcileCancelledRestore(savedTask?.state, progress, summary, snapshot => runtime.session.persistTaskResults?.(snapshot), restoredInterrupted);
      syncSummaryContinuation(summary, progress.currentContinuation());
      const observer = new TaskContinuationObserver({
        rpc: runtime.rpc, enabled: () => this.continuationEnabled() && this.connected,
        snapshot: () => progress.snapshot(), update: value => progress.setContinuation(value),
        save: () => this.saveContinuation(id), changed: () => {
          this.queueTaskView(id);
          const c = progress.currentContinuation();
          if (syncSummaryContinuation(summary, c)) this.saveCatalog();
          if (c?.state === 'COMPLETED') {
            this.taskQueue.finish(id, 'completed');
            void this.syncTask(id).catch(() => {});
            void this.fulfillOwedDelivery(id).then(async () => { this.recordTaskHistory(id); await this.relaySeparateAnswer(id); }).catch(()=>this.emit({type:'agent_event',conversationId:id,event:{kind:'error',message:'结果尚未保存并交付，请核对原任务。'}}));
          }
          if (c?.state === 'STOPPED') {
            this.taskQueue.finish(id, 'cancelled');
            void this.syncTask(id).catch(() => {});
          }
          if (c?.state === 'FAILED') void this.syncTask(id).catch(() => {});
        },
        idle: () => !runtime.session.isStreaming() && !runtime.session.isHeld() && this.runningTasks() < 2,
        modelCalls: () => progress.modelCalls(),
        wake: value => this.wakeContinuation(id, value),
        stopExecution: () => { if (runtime.session.isStreaming()) runtime.session.abort(); },
      });
      this.observers.set(id, observer);
      runtime.rpc.continuationPage = () => {
        const c = progress.currentContinuation();
        return c && !['COMPLETED','STOPPED','FAILED'].includes(c.state) ? { tabId: c.tabId, url: c.url, documentId: c.documentId } : undefined;
      };
      runtime.onWaitForCondition?.(input => observer.register(input));
      if (shouldRestoreContinuation(restoredResults, savedTask?.state)) void observer.restore().catch(error => console.error('[continuation] restore stopped', error));
      if (summaryChanged(restoredSnapshot, summary)) this.saveCatalog();
      if (this.pending.get(id) === promise) this.pending.delete(id);

      if (summary.checkpoint === 'unavailable') {
        this.emit({type:'conversation_updated',conversationId:id,conversation:{...summary}});
        this.emit({type:'agent_event',conversationId:id,event:{kind:'error',message:TASK_CHECKPOINT_UNAVAILABLE}});
      }

      if(restoredInterrupted){
        this.emit({type:'conversation_updated',conversationId:id,conversation:{...summary}});
        this.emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:progressSpeech(progress.snapshot())}});
      }

      return entry;
    }).catch((error: unknown) => { if (this.pending.get(id) === promise) this.pending.delete(id); throw error; });

    this.pending.set(id, promise);

    return promise;
  }

  private editingHistory = false;

  async handleMessage(message: ClientMessage): Promise<void> {
    if (message.type === "tab_activity") {
      const id = normalizeConversationId(message.conversationId);
      const entry = this.entries.get(id);

      if (entry && entry.summary.checkpoint !== "unavailable") {
        entry.runtime.session.noteLiveTabActivity(message.activity);
      }

      return;
    }

    if (this.editingHistory && message.type !== "conversation_list") throw new Error("正在更新聊天记录，请稍后重试。");
    if (await this.handleReadingOrNudgeMessage(message)) return;
    if (await this.handleConversationLifecycleMessage(message)) return;

    const id = normalizeConversationId((message as { conversationId?: string }).conversationId);
    if (await this.handlePreEntryMessage(id, message)) return;
    if (await this.handleGlobalStoreMessage(id, message)) return;
    if (!this.entries.has(id) && !this.unopened.has(id) && isEntryFreeMessage(message)) {
      // WHY: 侧栏停在还没建的新会话上时，记忆、过往任务、模型设置这类不依赖会话的请求也会带着那个编号来，不能报"会话不存在"
      if (message.type === "set_model") await this.handleBlankSetModel(id, message);
      else await this.handleTaskServiceMessage(id, message);
      return;
    }

    const wasUnopened = !this.entries.has(id) && this.unopened.has(id);
    await this.withEntryOp(id, async () => {
      const entry = this.entries.get(id) ?? await this.openEntry(id);
      if (!entry) throw new Error(`CONVERSATION_NOT_FOUND: ${id}`);

      if (entry.summary.checkpoint === 'unavailable' && message.type !== 'task_action' && message.type !== 'task_view_query') {
        this.emit({ type: 'agent_event', conversationId: id, event: { kind: 'error', message: TASK_CHECKPOINT_UNAVAILABLE } });
        return;
      }
      if (message.type === 'task_control_result') {
        this.controls.receive({ ...message, conversationId: id });
        return;
      }
      if (await this.preprocessControlMessage(id, entry, message)) return;
      if (await this.handleTaskServiceMessage(id, message, wasUnopened)) return;
      if (await this.handleStoreClientMessage(id, entry, message)) return;
      await this.handleRuntimeTurnMessage(id, entry, message);
    });
  }

  private async entryOrDefault(conversationId?: string): Promise<ConversationEntry | undefined> {
    const id = normalizeConversationId(conversationId);
    return this.get(id) ?? await this.openEntry(id);
  }

  private async readingSession(id?: string): Promise<Runtime['session']> {
    // WHY: 点「＋」只生成草稿编号。划词自带上下文，可用默认模型，但不能把选段导入另一个对话。
    try {
      const entry = await this.entryOrDefault(id) ?? await this.ensureDefault();
      return entry.runtime.session;
    } catch {
      throw new ReadingSetupError('session');
    }
  }

  private async handleReadingOrNudgeMessage(message: ClientMessage): Promise<boolean> {
    if (message.type === 'reading_cancel') { this.reading.cancel(message.threadId, message.requestId);

 return true; }

    if (message.type === 'reading_request') {
      await this.reading.run(message.requestId, message.transcript, async (transcript, signal, onText) => {
        const session = await this.readingSession(message.conversationId);
        signal.throwIfAborted();
        return session.answerReading(transcript, signal, onText, message.requestId);
      }, event => this.emit(event));

      return true;
    }

    if (message.type === 'reading_import') {
      await (await this.entryOrDefault(message.conversationId))?.runtime.session.importReading(message.transcript);

      return true;
    }

    if (message.type === 'page_point_request' || message.type === 'page_point_cancel') {
      const entry = message.type === 'page_point_request' ? await this.entryOrDefault(message.conversationId).catch(() => undefined) : undefined;
      await this.pagePoint.handle(message, entry && ((ask, signal, onText, onRestart, onJoin) => entry.runtime.session.answerPagePoint(ask, signal, onText, onRestart, onJoin)));

      return true;
    }

    const ask = async <T>(run: (session: Runtime['session']) => Promise<T>, fallback: T): Promise<T> => {
      try {
        if (message.type === 'reading_kind' || message.type === 'reading_route') return await run(await this.readingSession(message.conversationId));
        const entry = await this.entryOrDefault(message.conversationId);
        return entry ? await run(entry.runtime.session) : fallback;
      } catch { return fallback; }
    };

    if (message.type === 'reading_kind') {
      this.emit({ type: 'reading_kind_result', requestId: message.requestId, kind: await ask<ReadingKind>(session => session.judgeReadingKind(message.selection), 'none') });

      return true;
    }

    if (message.type === 'reading_route') {
      this.emit({ type: 'reading_route_result', requestId: message.requestId, route: await ask<'reading' | 'task'>(session => session.judgeReadingRoute(message), 'task') });

      return true;
    }

    if (message.type === 'nudge_validate') {
      this.emit({ type: 'nudge_validation', requestId: message.requestId, valid: await ask(session => session.validateNudgeMemory(message.memory, message.url), false) });

      return true;
    }

    if (message.type === 'browse_habit_ask') {
      await ask<unknown>(session => session.askBrowsing(message.key), undefined);

      return true;
    }

    if (message.type === 'browse_habit_request') {
      this.emit({ type: 'browse_habit_result', requestId: message.requestId, habits: await ask<BrowseHabit[]>(session => session.noticeBrowsing(message.days, message.dismissed), []) });

      return true;
    }

    if (message.type === 'nudge_request') {
      this.emit({ type: 'nudge_result', requestId: message.requestId, nudge: await ask<Awaited<ReturnType<Runtime['session']['judgeNudge']>>>(session => session.judgeNudge(message.context), null) });

      return true;
    }
    return false;
  }

  private async handleConversationLifecycleMessage(message: ClientMessage): Promise<boolean> {
    if (message.type === "conversation_create") {
      const generation = this.clearGeneration;
      let request = this.requests.get(message.requestId);
      // WHY: 删除时释放旧运行时，保留请求已处理的标记，重连重发不能再创建同一个会话。
      if (request === null) return true;
      if (typeof request === "string") {
        const summary = this.entries.get(request)?.summary ?? this.unopened.get(request);
        if (summary) this.emit({ type: "conversation_created", requestId: message.requestId, conversationId: summary.id, conversation: { ...summary } });
        return true;
      }

      if (!request) {
        const id = randomUUID();
        const explicitTitle = message.title?.trim();
        const chosenModel = this.blankModels.get(message.requestId) ?? this.preferredNewModel;
        this.blankModels.delete(message.requestId);
        request = this.withEntryOp(id, async () => {
          const entry = await this.create(id, explicitTitle || "新会话", undefined, !explicitTitle, chosenModel);
          if (generation !== this.clearGeneration) throw new Error("CONVERSATION_CLEARED");

          entry.creationRequestId = message.requestId;
          if (message.reading) {
            await entry.runtime.session.importReading(message.reading);
            if (generation !== this.clearGeneration) throw new Error("CONVERSATION_CLEARED");
            await this.store?.saveReading(entry.summary.id, message.reading);
          }

          if (generation === this.clearGeneration && this.entries.get(entry.summary.id) === entry && this.requests.get(message.requestId) !== null) {
            // WHY: 创建完成后只保留会话 ID 字符串，避免 requests Map 永久强引用被 LRU 卸载的运行时。
            this.creationRequestIds.set(entry.summary.id, message.requestId);
            this.requests.set(message.requestId, entry.summary.id);
          }

          return entry;
        });
        this.requests.set(message.requestId, request);
      }

      let entry: ConversationEntry;

      try { entry = await request; }
      catch (error) {
        if (generation !== this.clearGeneration) {
          if (this.requests.get(message.requestId) === request) this.requests.delete(message.requestId);

          return true;
        }
        if (!message.reading) throw error;
        this.requests.delete(message.requestId);
        this.emit({type: 'reading_event', threadId: message.reading.threadId, requestId: message.requestId, state: 'error', text: '', error: '未能建立侧栏会话，阅读内容已保留，请重试。'});

        return true;
      }

      if (generation !== this.clearGeneration || this.requests.get(message.requestId) === null) return true;
      const summary = this.entries.get(entry.summary.id)?.summary ?? this.unopened.get(entry.summary.id);
      if (!summary) return true;
      await this.evictIdleEntries(entry.summary.id);
      if (generation !== this.clearGeneration) return true;
      const latest = this.entries.get(entry.summary.id)?.summary ?? this.unopened.get(entry.summary.id);
      if (!latest) return true;
      this.emit({ type: "conversation_created", requestId: message.requestId, conversationId: latest.id, conversation: { ...latest } });

      return true;
    }

    if (message.type === "conversation_rename") {
      this.renameConversation(message.conversationId, message.title);

      return true;
    }

    if (message.type === "conversation_delete") {
      this.emit({ type: "conversation_deleted", conversationId: message.conversationId, conversations: await this.deleteConversation(message.conversationId) });

      return true;
    }

    if (message.type === "conversation_list") {
      this.emit({ type: "conversation_list", requestId: message.requestId, conversations: this.catalog() });
      this.replayState(this.emit);

      return true;
    }

    if (message.type === "conversations_clear" || message.type === "conversation_replace_history") {
      this.editingHistory = true;
      try {
        if ((message.type === "conversation_replace_history" && this.pending.size) || this.runningTasks() || this.voicePlans.busy || this.taskMutations.size ||
          this.taskQueue.list().some(job => ["queued", "starting", "running"].includes(job.state)) ||
          [...this.entries.values()].some(entry => entry.runtime.session.isHeld())) {
          throw new Error("有任务正在进行，请先停止任务再删除。");
        }
        if (message.type === "conversation_replace_history") {
          const entry = this.entries.get(message.conversationId) ?? await this.openEntry(message.conversationId);
          if (!entry) throw new Error("会话尚未加载，请重新打开后再试。");
          const imported = await this.store?.readingFor?.(message.conversationId);
          await entry.runtime.session.replaceHistory(message.turns, imported ? undefined : message.windowStart);
          if (imported) await this.store?.forgetReading?.(message.conversationId);
          const progress = this.progress.get(message.conversationId)!;
          progress.replaceTurns(message.turns);
          await entry.runtime.session.persistTaskResults(progress.snapshot());
          this.emit({ type: "conversations_cleared", requestId: message.requestId, ok: true, conversations: this.catalog() });
          return true;
        }
        const conversations = await this.clearAll();
        this.emit({ type: "conversations_cleared", requestId: message.requestId, ok: true, conversations });
        this.emit({ type: "conversation_list", conversations });
      } catch (error) {
        this.emit({
          type: "conversations_cleared",
          requestId: message.requestId,
          ok: false,
          conversations: this.catalog(),
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.editingHistory = false;
      }

      return true;
    }
    return false;
  }

  private async persistAbortedConversation(id: string, entry: ConversationEntry): Promise<void> {
    this.pendingStarts.delete(id);
    this.checkpointResumes.delete(id);
    await this.cancelFollowUps(id);
    const progress = this.progress.get(id);
    progress?.abort();
    this.taskQueue.finish(id, 'cancelled');
    delete entry.summary.checkpoint;
    if (entry.summary.state !== 'idle') entry.summary.state = 'idle';
    entry.summary.updatedAt = Date.now();
    if (progress) {
      const cancelled = progress.snapshot();
      try {
        await this.syncTask(id, false, cancelled);
        if (progress.currentRunId() === cancelled.runId) {
          await entry.runtime.session.persistTaskResults?.(cancelled);
          await entry.runtime.session.flushPersistence?.();
        }
        await this.taskQueue.persisted();
      } finally {
        if (progress.currentRunId() === cancelled.runId) await entry.runtime.session.waitForStop?.();
      }
      if (progress.currentRunId() !== cancelled.runId) return;
    }
    this.saveCatalog();
    this.emit({ type: 'conversation_updated', conversationId: id, conversation: { ...entry.summary } });
  }

  private async handlePreEntryMessage(id: string, message: ClientMessage): Promise<boolean> {
    if(message.type==='task_action'&&message.request.action==='abort'&&message.request.supplement){await this.mergeSeparateAsk(message.request.conversationId,message.request.context);

      return true;}

    const stopped=message.type==='task_action'&&message.request.action==='resume'?this.taskQueue.get(message.request.conversationId):undefined;
    if(message.type==='task_action'&&stopped?.state==='unknown'&&stopped.request.originConversationId){
      const receipt=await this.dispatchTaskAction(message.request);

      if(!['accepted','applied'].includes(receipt.status))this.emitReceipt({...stopped.receipt,message:`还没做完，没能接着做：${receipt.message}`,updatedAt:Date.now()});

      return true;
    }

    if(message.type==='task_action'&&['queued','suspended'].includes(this.taskQueue.get(message.request.conversationId)?.state??'')){await this.dispatchTaskAction(message.request);

return true;}

    if (message.type === "warm_up") {
      this.warmUp(id, message.context, message.connection === true);

      return true;
    }

    if (message.type === "page_translate") {
      const fallback = this.entries.get(id) ? undefined : await this.ensureDefault();
      (this.entries.get(id) ?? fallback)?.runtime.handleMessage(message);

      return true;
    }
    return false;
  }

  private async preprocessControlMessage(id: string, entry: ConversationEntry, message: ClientMessage): Promise<boolean> {
    if(message.type==='user_message'||message.type==='steer'||message.type==='abort'||message.type==='takeover')entry.runtime.session.settleAnswerGate();

    if((message.type==='takeover'||message.type==='handback'||message.type==='abort')&&!message.taskRequestId){
      this.controlVersions.set(id,(this.controlVersions.get(id)??0)+1);
    }

    if((message.type==='takeover'||message.type==='handback'||message.type==='abort')&&message.taskRequestId){
      const action=message.type==='takeover'?'pause':message.type==='handback'?'resume':'abort';
      const snapshot=this.getTaskProgress(id)!;

      const valid=this.controls.permits(id,message.taskRequestId,action,snapshot.runId??null)
        &&(action==='abort'||action==='pause'&&['running','paused'].includes(snapshot.state)||action==='resume'&&(entry.runtime.session.isHeld()||entry.runtime.control.isGroupHeld()));

      if(!valid){
        if(message.type==='abort')this.emit({type:'task_control_ack',conversationId:id,requestId:message.taskRequestId,action:'abort',ok:false});
        else this.emit({type:'control_result',conversationId:id,requestId:message.requestId,action:message.type,ok:false,state:entry.summary.state,reason:'控制请求已过期，操作未执行。'});

        return true;
      }


      if(message.type==='abort'){
        this.progress.get(id)?.abort();entry.runtime.handleMessage(message);

        try{await this.persistAbortedConversation(id,entry);this.emit({type:'task_control_ack',conversationId:id,requestId:message.taskRequestId,action:'abort',ok:true});}
        catch{this.emit({type:'task_control_ack',conversationId:id,requestId:message.taskRequestId,action:'abort',ok:false});}

        return true;
      }
    }
    return false;
  }

  private isConversationActivelyRunning(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    return this.pendingStarts.has(id) || this.progress.get(id)?.currentState() === 'running' || entry.runtime.session.isStreaming();
  }

  private followUpReceipt(row: FollowUp, cancelled = false): TaskReceipt {
    const id = row.conversationId;
    const snap = this.getTaskProgress(id);
    const uncertain = row.state === 'unknown' || row.state === 'starting';
    const head = this.pendingTextFollowUps.peek(id);
    const ready = !uncertain && head?.ticket === row.ticket && snap?.state === 'idle' && snap.runId === row.after;
    const state = cancelled ? 'cancelled' : uncertain ? 'unknown' : ready ? 'ready' : 'waiting';
    const message = cancelled ? '已取消这条追问。' : uncertain ? '追问是否启动尚未确认，已暂停后续追问，请核对原任务。'
      : ready ? '已恢复追问，等待继续。' : row.after !== snap?.runId ? '原任务已变化，追问已保留，没有转给新任务。'
      : snap?.state === 'interrupted' ? '已保留追问，继续原任务后按顺序回答。' : '已保存追问，上一件完成后接着回答。';
    return { requestId: row.visible, ...(row.root !== row.visible ? {retryOf:row.root} : {}),
      conversationId:id, action:'start', source:'text', runId:row.after, text:row.request?.text ?? '',
      targetTitle:'排队追问', status:cancelled?'applied':uncertain?'unknown':'queued', message,
      followUp:{ticket:row.ticket,state},updatedAt:Date.now() };
  }

  private showFollowUps(id: string, emit = this.emit): void {
    if (this.pendingTextFollowUps.unavailable) {
      emit({type:'agent_event',conversationId:id,event:{kind:'error',message:'追问存档无法读取，已保留原数据。请先核对历史，未重放或覆盖。'}});
      return;
    }
    for (const row of this.pendingTextFollowUps.list(id)) {
      const receipt = this.followUpReceipt(row);
      emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:receipt.message,receipt}});
    }
  }

  private async cancelFollowUps(id: string, ticket?: string): Promise<void> {
    const removed = await this.pendingTextFollowUps.cancel(id, ticket);
    for (const row of removed) {
      const receipt = this.followUpReceipt(row,true);
      this.dispatcher.store.settle(receipt);
      this.emitReceipt(receipt);
    }
    if (ticket) this.showFollowUps(id);
  }

  private async drainPendingTextFollowUp(id: string): Promise<void> {
    const queue = this.pendingTextFollowUps;
    if (!this.connected || this.drainingFollowUps.has(id) || this.handingOver.has(id)) return;
    const entry = this.entries.get(id), snap = this.getTaskProgress(id);
    const next = queue.peek(id);
    if (!entry || !snap || !next?.request || next.state !== 'waiting' || queue.pausedAtBoot(next)) return;
    if (this.isConversationActivelyRunning(id) || entry.runtime.session.isHeld() || snap.state === 'paused'
        || this.goalContinuing.has(id) || next.after !== (snap.runId ?? null)) return;
    const queueGen = queue.generation(id), connection = this.connections;
    const version = this.controlVersions.get(id) ?? 0;
    const stillCurrent = () => this.connected && this.connections === connection && this.entries.get(id) === entry
      && queue.generation(id) === queueGen && (this.controlVersions.get(id) ?? 0) === version;
    this.drainingFollowUps.add(id);
    let drainAgain = false;
    try {
      const claimed = await queue.claim(next);
      if (!stillCurrent() || this.getTaskProgress(id)?.runId !== next.after) {
        if (this.lifecycle !== 'disposed') await queue.settle(claimed,'waiting');
        drainAgain = this.connected && this.connections !== connection;
        return;
      }
      const reply = await this.dispatchTaskAction({...next.request,expectedRunId:next.after},stillCurrent,
        {...(next.chat ? {conversationOnly:true,pageObservation:'on-demand' as const} : {}),rootInput:textInputId(id,next.root)},true);
      if (this.lifecycle === 'disposed') return;
      if (reply.busyConflict || (reply.status==='rejected' && this.connections!==connection)) {
        await queue.settle(claimed,'waiting');
        drainAgain = this.connected && this.connections!==connection;
        return;
      }
      const accepted = reply.status === 'accepted' || reply.status === 'applied';
      const row = await queue.settle(claimed, accepted?'accepted':reply.status==='rejected'?'retryable':'unknown',reply.runId);
      if (!row) return;
      const receipt: TaskReceipt = { ...reply, requestId:row.visible, ...(row.visible!==row.root?{retryOf:row.root}:{}),
        conversationId:id,source:'text',action:'start',text:next.request.text ?? '',updatedAt:Date.now() };
      this.dispatcher.store.settle(receipt);
      if (stillCurrent()) this.emitReceipt(receipt);
      drainAgain = accepted && stillCurrent() && !this.isConversationActivelyRunning(id);
    } catch {
      if (stillCurrent()) {
        const current = queue.peek(id);
        if (current) { queue.pause(current); this.showFollowUps(id); }
        this.emit({type:'agent_event',conversationId:id,event:{kind:'error',message:'追问状态未能确认，已暂停自动处理。请先核对原任务。'}});
      }
    } finally {
      this.drainingFollowUps.delete(id);
      if (drainAgain) void this.drainPendingTextFollowUp(id);
    }
  }

  private async replayPlan(request: TaskActionRequest, plan: InputPlan): Promise<RetryOutcome> {
    const base = { action: request.action, runId: request.expectedRunId };
    const outstanding = plan.parts.some(part => part.state !== 'accepted');
    const receipts = await this.executePlan(request, plan, () => true, true, true);
    const failed = receipts.find(r => !['accepted', 'queued', 'applied'].includes(r.status));
    if (failed?.status === 'rejected') return { ...base, ...refusal(failed.message, [failed], plan.parts.some(part => part.state === 'accepted')) };
    if (failed) return { ...base, status: failed.status, message: failed.message };
    return { ...base, status: 'accepted', message: outstanding ? '已补交之前未送达的部分。' : '这条已经收到，不会再做一遍。' };
  }

  private taskAnswer(request: TaskActionRequest, task: TaskRecord): RetryOutcome {
    if (task.state === 'cancelled') throw new TaskActionRejected('这个问题之前已经取消，没有重做。还要做的话，请重新输入发送。', 'none');
    if (task.state === 'failed' || !task.runId) throw new TaskActionRejected('原任务未完成，请核对原任务。', 'none');
    return { action: request.action, status: 'accepted', runId: task.runId, message: '这条已经收到，不会再做一遍。' };
  }

  // WHY: 停止时记录可能没写成。回答前看一眼这一轮的当前状态，不把已停的说成还在做。
  private latestTask(task: TaskRecord | undefined): TaskRecord | undefined {
    const live = task?.runId ? this.getTaskProgress(task.executionConversationId) : undefined;
    return task && live?.runId === task.runId && live.state === 'cancelled' ? { ...task, state: 'cancelled' } : task;
  }

  private assertUnchanged(request: TaskActionRequest, saved: { fingerprint: string; material?: string }): void {
    if (inputFingerprint(request) !== saved.fingerprint) throw new TaskActionRejected('这条消息的内容或材料已经变化，未重试。', 'none');
    if (!sameMaterial(saved.material, request)) throw new TaskActionRejected('这条消息当时的网页或选中的文字已经变化，未重试。请重新发送。', 'none');
  }

  // WHY: 一次提问从头到尾只有最初那个编号，每次重试只是再送一次。做没做过，任务和分派存档说了算；
  // 追问记录只说明当时那次排队的去向，它写着「已取消」不代表后来没有重试成功。
  private async recordedAnswer(request: TaskActionRequest, mayAct: boolean): Promise<RetryOutcome | undefined> {
    const { conversationId } = request;
    const root = request.retry?.of ?? request.requestId;
    const queue = this.pendingTextFollowUps;
    const follow = queue.find(conversationId, root);
    if (follow) {
      this.assertUnchanged(request, follow);
      if (follow.state === 'accepted') {
        const task = follow.runId ? this.latestTask(await this.taskRecords.findExecution(conversationId, follow.runId)) : undefined;
        return task ? this.taskAnswer(request, task) : { action: 'start', status: 'accepted', runId: follow.runId ?? null, message: '这条追问已经收到，不会再做一遍。' };
      }
      if (follow.state === 'unknown' || (follow.state === 'starting' && queue.pausedAtBoot(follow))) {
        return { action: 'start', status: 'unknown', runId: follow.after, message: '追问是否启动尚未确认，未重复发送。' };
      }
      if (follow.state === 'retryable' && !mayAct) throw new TaskActionRejected('上次未能启动，请明确重试。', 'retry');
      if (follow.state !== 'cancelled') return { action: 'start', status: 'queued', runId: follow.after, message: '追问已保存，等待原任务完成。' };
    }

    const input = await this.taskRecords.resolvedInput(conversationId, root, inputFingerprint(request));
    const plan = await this.taskRecords.inputPlan(conversationId, input);
    if (plan) {
      this.assertUnchanged(request, plan);
      if (!mayAct && plan.parts.some(p => p.state === 'sending')) return { action: request.action, runId: request.expectedRunId, status: 'unknown', message: '执行结果尚无法确认，请核对原任务。' };
      if (!mayAct && plan.parts.some(p => p.state === 'pending')) throw new TaskActionRejected('上次分派未完成，请重试未送达的部分。', 'retry');
      return this.replayPlan(request, plan);
    }
    const task = this.latestTask(await this.taskRecords.get(taskRecordId(conversationId, input)));
    if (task?.inputHash) {
      this.assertUnchanged(request, { fingerprint: task.inputHash });
      return this.taskAnswer(request, task);
    }
    if (follow && !(mayAct && follow.stoppedWithParent && request.action === 'start')) throw new TaskActionRejected('这条追问已取消，未重新发送。', 'none');
    return undefined;
  }

  private async takenAttempt(request: TaskActionRequest): Promise<RetryOutcome | undefined> {
    const { conversationId, retry } = request;
    const textInput = request.source === 'text' && !request.taskId && !request.forkedFrom && ['start', 'steer'].includes(request.action);
    const attempts = retry ? Array.from({ length: retry.attempt }, (_, i) => attemptId(retry.of, i)) : [];
    if (textInput) {
      const queue = this.pendingTextFollowUps;
      if (queue.unavailable) throw new Error('追问存档不可用。');
      const unsure = attempts.map(id => this.inputDispatcher.get(conversationId, id)).find(earlier => earlier?.status === 'unknown');
      if (unsure) return { action: unsure.action, status: 'unknown', runId: unsure.runId, message: unsure.message };
      if (retry && await queue.retryFailed(request, this.getTaskProgress(conversationId)?.runId ?? null)) {
        return { action: 'start', status: 'queued', runId: request.expectedRunId, message: '追问已保存，等待原任务完成。' };
      }
      const answer = await this.recordedAnswer(request, !!retry);
      const follow = queue.find(conversationId, retry?.of ?? request.requestId);
      if (follow && answer?.status === 'queued' && retry) await queue.address(follow, request);
      if (answer || follow) return answer;
      if (this.inputDispatcher.differsFromFirst(request, attempts)) throw new TaskActionRejected('这条消息的内容，或当时的网页、选中的文字已经变化，未重试。请重新发送。', 'none');
    }
    return this.unindexedAttempt(request, textInput ? 'text' : 'control');
  }

  // WHY: 更早的版本没给记录留内容指纹，只能逐个编号核对原文。查不清就停下，不猜。
  private async unindexedAttempt(request: TaskActionRequest, kind: 'text' | 'control'): Promise<RetryOutcome | undefined> {
    const { conversationId, retry } = request;
    if (!retry && kind === 'control') return undefined;
    const saved = new Map((await this.taskRecords.list(conversationId)).map(record => [record.id, record]));
    const root = retry?.of ?? request.requestId;

    for (let attempt = retry ? retry.attempt - 1 : 0; attempt >= 0; attempt -= 1) {
      const id = attemptId(root, attempt);
      const earlier = retry ? this.inputDispatcher.get(conversationId, id) : undefined;
      if (earlier?.status === 'unknown') return { action: earlier.action, status: 'unknown', runId: earlier.runId, message: earlier.message };
      if (earlier && ['accepted', 'applied'].includes(earlier.status)) return { action: earlier.action, status: 'accepted', runId: earlier.runId, message: '这条已经收到，不会再做一遍。' };
      const input = textInputId(conversationId, id);
      // WHY: A pre-upgrade split has no complete list of destinations. Never infer the missing steps.
      if ([0, 1, 2].some(i => saved.has(taskRecordId(conversationId, `${input}-${i}`)))) {
        throw new TaskActionRejected('旧分项记录不完整，无法确认哪些已送达。请核对各项任务。', 'none');
      }
      if (earlier && earlier.status !== 'queued') continue;
      const record = saved.get(taskRecordId(conversationId, input));
      if (!record || record.inputHash) continue;
      if (record.state === 'failed') {
        if (record.runId) throw new TaskActionRejected('原任务执行中失败，请核对原任务，未重复启动。', 'none');
        continue;
      }
      // WHY: 发生过存档冲突时，旧编号对应的可能是另一项任务。修改要求会追加在原文之后。
      const text = String(sanitizeTrace(request.text ?? '')).trim();
      if (record.executionConversationId === conversationId && text && record.goal !== text &&
          !record.goal.startsWith(text + '\n') && record.goal !== String(sanitizeTrace(request.text!.slice(0, 600)))) {
        if (record.goal.length >= 12000) throw new TaskActionRejected('旧任务的原始要求不完整，请核对后再操作。', 'none');
        continue;
      }
      if (!record.runId && !this.taskQueue.get(record.executionConversationId)) {
        throw new TaskActionRejected('没有找到已保存的待办，请核对原任务。', 'none');
      }
      return record.runId ? this.taskAnswer(request, record)
        : { action: request.action, status: 'accepted', runId: null, message: '这条已经收到，不会再做一遍。' };
    }

    return undefined;
  }

  private readonly directRefusals = new Set<string>();

  private refusedHere({ conversationId, retry }: TaskActionRequest): boolean {
    return !!retry && this.directRefusals.has(`${conversationId}:${attemptId(retry.of, retry.attempt - 1)}`);
  }

  private routedReply(request: TaskActionRequest, routed: NonNullable<Awaited<ReturnType<ConversationManager['coordinateInput']>>>) {
    if (routed.question) {
      this.emit({type:'agent_event',conversationId:request.conversationId,event:{kind:'notice',message:routed.question}});
      return {status:'accepted' as const, runId:this.getTaskProgress(request.conversationId)?.runId??null, message:routed.question};
    }
    const uncertain = routed.receipts?.find(receipt => receipt.status === 'unknown');
    if (uncertain) return { status: 'unknown' as const, runId: uncertain.runId, message: uncertain.message };
    const accepted = routed.receipts?.every(receipt => ['accepted','applied','queued'].includes(receipt.status));
    const waiting = routed.receipts?.find(receipt => (receipt.taskState === 'interrupted' || receipt.taskState === 'paused') && receipt.conversationId === request.conversationId);
    if (accepted && waiting) return { action: waiting.action, status: waiting.status, runId: waiting.runId, message: waiting.message, taskState: waiting.taskState };
    const receipts = routed.receipts ?? [];
    return {...(accepted ? {status:'accepted' as const,message:'已分派到对应任务。'}
      : refusal(receipts.map(receipt=>receipt.message).join('；') || '任务没有分派。', receipts, receipts.some(delivered))),
      runId:this.getTaskProgress(request.conversationId)?.runId??null};
  }

  private async dispatchTextInput(request: TaskActionRequest): Promise<void> {
    const session = this.entries.get(request.conversationId)?.runtime.session;
    const release = request.action === 'steer' && session?.isStreaming() && !session.isHeld()
      ? session.holdTextForRouting?.() : undefined;
    const generation = this.pendingTextFollowUps.generation(request.conversationId);
    const receipt = await this.inputDispatcher.dispatch(request, '任务安排', async () => {
      const taken = await this.takenAttempt(request);
      if (taken) return taken;
      // WHY: 重试补充时先核原轮次。重新分派会用新任务的轮次替掉用户当时指向的那一轮。
      // 上一次没经分派、明确没送出的例外：仍直接交给本会话原来那一轮，不重新分派。
      const direct = this.refusedHere(request);
      if (request.retry && request.action === 'steer' && !direct) {
        throw new TaskActionRejected('没有可核对的原任务分派记录，未把补充发给其他任务。请回到原任务核对。', 'none');
      }
      const { retry: _retry, ...plain } = this.normalizeTextRequest(request);
      const normalized: TaskActionRequest = { ...plain, requestId: textInputId(request.conversationId, request.requestId) };
      const waitingHead = this.pendingTextFollowUps.peek(request.conversationId);
      const behindQueue = normalized.action === 'start' && !!waitingHead && !continuationInput(request.text ?? '')
        && (this.handingOver.has(request.conversationId) || this.drainingFollowUps.has(request.conversationId)
          || this.pendingTextFollowUps.pausedAtBoot(waitingHead) || waitingHead.state !== 'waiting');
      const routed = direct || behindQueue || this.answeringHandoff(request.conversationId, request.text ?? "")
        ? null : await this.coordinateInput(normalized, () => true, true, textInputId(request.conversationId, request.retry?.of ?? request.requestId));
      if (routed === null || routed.chat) {
        const entry = this.entries.get(request.conversationId);
        const snap = this.getTaskProgress(request.conversationId);
        const busy = this.isConversationActivelyRunning(request.conversationId);
        const held = !!entry?.runtime.session.isHeld() || snap?.state === 'paused';
        const hasDelegation = !!snap?.continuation && !['COMPLETED', 'STOPPED', 'FAILED'].includes(snap.continuation.state);
        const inputOptions = routed?.chat ? { conversationOnly: true, pageObservation: 'on-demand' as const } : undefined;
        if ((busy || behindQueue) && !held && !hasDelegation && (routed?.chat || normalized.action === 'start')) {
          if (waitingHead && waitingHead.after !== (snap?.runId ?? null) && waitingHead.state !== 'starting') {
            throw new TaskActionRejected('旧追问属于其他轮次，未把这条消息加入旧任务。请先核对原追问。', 'none');
          }
          try {
            await this.pendingTextFollowUps.add(request,normalized,snap?.runId??null,!!routed?.chat,generation);
          } catch (error) {
            if (error instanceof TaskActionRejected) throw error;
            throw new TaskActionRejected('追问没有保存，尚未排队。请重试。', 'retry');
          }
          if (this.pendingTextFollowUps.generation(request.conversationId)!==generation) throw new TaskActionRejected('追问已中止。', 'none');
          return { action: 'start' as const, status: 'queued' as const, runId: snap?.runId ?? null, requestId: request.requestId, text: request.text ?? '', message: '上一件完成后接着回答。' };
        }
        const options = request.retry ? {...inputOptions,rootInput:textInputId(request.conversationId,request.retry.of)} : inputOptions;
        const reply = await this.dispatchTaskAction(routed?.chat ? {...normalized, action:'start'} : normalized, () => true,
          options, true);
        if (request.action === 'steer' && reply.recovery === 'retry') this.directRefusals.add(`${request.conversationId}:${request.requestId}`);
        return {...reply, requestId:request.requestId, text:request.text??'',
          ...(reply.newConversationRequest ? {newConversationRequest:{...reply.newConversationRequest,requestId:request.requestId}} : {})};
      }
      return this.routedReply(request, routed);
    }, { recheck: () => this.recordedAnswer(request, false) }).finally(release);
    const waiting = receipt.status === 'queued' ? this.pendingTextFollowUps.find(request.conversationId, request.retry?.of ?? request.requestId) : undefined;
    this.emitReceipt(waiting?.request ? this.followUpReceipt(waiting) : receipt);
    if (receipt.status === 'queued') void this.drainPendingTextFollowUp(request.conversationId);
  }

  private async handleTaskServiceMessage(id: string, message: ClientMessage, freshlyOpened = false): Promise<boolean> {
    if (message.type === 'task_action') {
      const request=message.request;

      if (request.source === 'text' && ['start','steer'].includes(request.action) && !request.taskId && !request.forkedFrom) {
        await this.dispatchTextInput(request);
        return true;
      }

      const taken = await this.takenAttempt(request);
      if (taken) {
        this.emitReceipt(await this.dispatcher.dispatch(request, this.entries.get(request.conversationId)?.summary.title ?? '', async () => taken));
        return true;
      }

      await this.dispatchTaskAction(request);

      return true;
    }

    if (message.type === 'follow_up_action') {
      try {
        if (message.action === 'cancel') await this.cancelFollowUps(id,message.ticket);
        else {
          const row = this.pendingTextFollowUps.peek(id);
          if (!row || row.ticket !== message.ticket || this.followUpReceipt(row).followUp?.state !== 'ready') {
            throw new TaskActionRejected('原任务状态已变化，未继续追问。', 'none');
          }
          if (row.state === 'retryable') await this.pendingTextFollowUps.address(row,{...row.request!,requestId:randomUUID()});
          this.pendingTextFollowUps.release(id);
          await this.drainPendingTextFollowUp(id);
        }
      } catch (error) {
        this.emit({ type:'agent_event',conversationId:id,event:{kind:'error',message:error instanceof TaskActionRejected ? error.message : '追问状态没有保存，未确认操作成功。'} });
        this.showFollowUps(id);
      }
      return true;
    }
    if (message.type === 'task_view_query') {
      this.showFollowUps(id);
      this.selectConversation(id);
      if (freshlyOpened) {
        const entry = this.entries.get(id);
        if (entry && entry.summary.checkpoint !== "unavailable") {
          this.emit({ type: "status", conversationId: id, epochs: this.epochs(entry.runtime), state: entry.runtime.session.isHeld() ? "user" : entry.runtime.session.isStreaming() ? "running" : "idle" });
          if (typeof entry.runtime.session.availableModels === "function") {
            void entry.runtime.session.availableModels().then(models => {
              this.emit({ type: "model_info", conversationId: id, model: entry.runtime.session.modelName(), models });
              const thinking = entry.runtime.session.thinkingInfo?.();
              if (thinking) this.emit({ type: "agent_event", conversationId: id, event: { kind: "thinking_level", ...thinking } });
            });
          }
        }
      }
      this.emitTaskView(id, true);
      await this.evictIdleEntries(id);

      return true;
    }

    if (message.type === "set_thinking") {
      const current = this.entries.get(id)?.runtime.session;
      this.thinkingPreferences.set(message.model, message.level);
      if (current) current.setThinking(message.model, message.level, message.restore);
      for (const entry of this.entries.values()) if (entry.runtime.session !== current) entry.runtime.session.setThinking(message.model,message.level,true);

      return true;
    }

    if (message.type === "memory_list" || message.type === "memory_update" || message.type === "memory_forget" || message.type === "memory_restore" || message.type === "memory_ask_answer" || message.type === "memory_site" || message.type === "memory_unforget") {
      await this.handleMemoryMessage(message, id);

      return true;
    }

    if (message.type === "task_history_list" || message.type === "task_history_forget" || message.type === "task_history_site" || message.type === "task_history_restore") {
      try {
        if (!this.taskHistory) throw new Error("过往任务记录不可用");
        const history = this.taskHistory;

        const tasks = message.type === "task_history_list" ? await history.list()
          : message.type === "task_history_site" ? await history.setNotHere(message.id, message.hostname, message.off)
            : message.type === "task_history_restore" ? await history.record(message.task).then(() => history.list())
              : await history.forget(message.id);

        this.emit({ type: "task_history_result", conversationId: id, requestId: message.requestId, ok: true, tasks });
      } catch (error) {
        this.emit({ type: "task_history_result", conversationId: id, requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }

      return true;
    }
    return false;
  }

  private async withSkillTab<T>(entry: ConversationEntry, tabId: number | undefined, run: (runtime: import("./learned-operations.js").LearnedOperationRuntime) => Promise<T>): Promise<T> {
    const { runtime, summary } = entry;
    const id = summary.id;
    const session = runtime.session;
    const busy = () => session.isStreaming() || session.isHeld() || this.pendingStarts.has(id);
    if (tabId === undefined || this.skillRuns.has(tabId) || busy()) throw new Error("请结束当前操作，再从工作网页运行技能。");
    const runId = this.getTaskProgress(id)?.runId;
    const epoch = session.executionEpoch();
    const assertCurrent = () => {
      if (this.getTaskProgress(id)?.runId !== runId || session.executionEpoch() !== epoch || busy()) {
        throw new Error("会话已接手其他操作，技能已停止。");
      }
    };
    this.skillRuns.add(tabId);
    const timer = new PausableAbort(45_000, new Error("技能运行超时，请检查网页后重试。"));
    const program = randomUUID();
    const unwatch = runtime.rpc.watchProgramWait(program, waiting => timer.setWaiting(waiting));
    const call: import("./learned-operations.js").LearnedOperationRuntime["call"] = (name, params) =>
      runtime.rpc.call(name, params, undefined, undefined, program, epoch, undefined, timer.signal, undefined, assertCurrent);
    try {
      await call("dialog_info", { tabId });
      const result = await run({ call, signal: timer.signal, tabId });
      assertCurrent();

      return result;
    } finally {
      unwatch();
      timer.dispose();
      this.skillRuns.delete(tabId);
    }
  }

  private async handleSkillDemonstration(id: string, entry: ConversationEntry, message: Extract<ClientMessage, { type: "skill_demonstration" }>): Promise<void> {
    const send = (fields: Omit<Extract<ServerMessage, { type: "skill_demonstration_result" }>, "type" | "requestId" | "conversationId">) =>
      this.emit({ type: "skill_demonstration_result", conversationId: id, requestId: message.requestId, ...fields });
    try {
      if (message.action === "learn") {
        this.skillDrafts.delete(id);
        const plan = await entry.runtime.session.learnWebDemonstration(message.demonstration);
        const draftId = randomUUID();
        this.skillDrafts.set(id, { id: draftId, plan, tabId: message.tabId, verified: false });
        send({ draftId, plan });

        return;
      }
      if (message.action === "edit") {
        const operation = await this.learnedOperations?.get(message.id);
        if (!operation || operation.effect !== "demonstrated") throw new Error("这个示范技能不存在。");
        const { demonstration, name, purpose } = operation;
        const plan = { ...demonstration, name, purpose };
        const draftId = randomUUID();
        this.skillDrafts.set(id, { id: draftId, plan, tabId: message.tabId, verified: false, original: { id: operation.id, source: operation.sourceRunId } });
        send({ draftId, plan });

        return;
      }
      const draft = this.skillDrafts.get(id);
      if (!draft || draft.id !== message.draftId) throw new Error("这次示范已失效，请重新示范。");
      if (draft.checkingRepair) throw new Error("正在核对新控件，请稍候。");
      if (message.action === "retarget") {
        if (this.skillRuns.has(draft.tabId)) throw new Error("请等这次试跑结束。");
        const old = draft.plan.steps[message.index];
        if (!old || old.action !== message.step.action || old.path !== message.step.path) throw new Error("请在这一步的原网页点选同一类控件。");
        const steps = [...draft.plan.steps];
        steps[message.index] = message.step;
        const plan = { ...draft.plan, steps };
        draft.checkingRepair = true;
        try {
          await entry.runtime.session.learnWebDemonstration(plan, { preserveSteps: true });
          if (this.skillDrafts.get(id) !== draft) throw new Error("这次修正已失效，请重新点选。");
          draft.plan = plan;
          draft.verified = false;
          send({ draftId: draft.id, plan });
        } finally {
          delete draft.checkingRepair;
        }

        return;
      }
      const inputSchema = demonstrationSchema(draft.plan);
      if (message.action === "trial") {
        if (!schemaMatches(inputSchema, message.input)) throw new Error("请先填好本次试跑的查询条件。");
        draft.verified = false;
        const result = await this.withSkillTab(entry, draft.tabId, runtime => runDemonstration(draft.id, draft.plan, message.input, runtime));
        draft.verified = result.status === "observed";
        send({ result });

        return;
      }

      if (!draft.verified || !this.learnedOperations) throw new Error("先试跑并确认读到了结果，再保存技能。");
      draft.verified = false;
      const { site, startPath, steps, purpose } = draft.plan;
      try {
        const update = {
          site, name: message.name.trim(), purpose, inputSchema, outputSchema: { type: "string" },
          demonstration: { site, startPath, steps }, sourceRunId: draft.id,
        };
        if (draft.original) await this.learnedOperations.repair(draft.original.id, draft.original.source, update);
        else await this.learnedOperations.add(update);
      } catch (error) {
        draft.verified = true;
        throw error;
      }
      if (this.skillDrafts.get(id) === draft) this.skillDrafts.delete(id);
      send({ saved: true });
    } catch (error) {
      send({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async handleGlobalStoreMessage(id: string, message: ClientMessage): Promise<boolean> {
    if (message.type === "site_note_delete" || message.type === "site_note_list") {
      try {
        if (!this.siteNotes) throw new Error("站点笔记不可用");
        if (message.type === "site_note_list") {
          const { notes } = await this.siteNotes.list();
          this.emit({ type: "site_note_list_result", conversationId: id, requestId: message.requestId, ok: true, notes });
        } else {
          await this.siteNotes.remove(message.host, message.text, message.runId);
          this.emit({ type: "site_note_delete_result", conversationId: id, requestId: message.requestId, ok: true });
        }
      } catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        if (message.type === "site_note_list") this.emit({ type: "site_note_list_result", conversationId: id, requestId: message.requestId, ok: false, error: errorText });
        else this.emit({ type: "site_note_delete_result", conversationId: id, requestId: message.requestId, ok: false, error: errorText });
      }
      return true;
    }

    if (message.type === "skill_operations_list" || message.type === "skill_operation_delete" || message.type === "skill_operation_rename") {
      try {
        if (!this.learnedOperations) throw new Error("可直接运行的技能不可用");
        if (message.type === "skill_operation_delete") await this.learnedOperations.delete(message.id);
        if (message.type === "skill_operation_rename") await this.learnedOperations.rename(message.id, message.name);
        const operations = (await this.learnedOperations.list()).map(operation => {
          const { id, name, purpose, site, inputSchema } = operation;
          const inputs = operation.effect === "demonstrated" ? demonstrationInputs(operation.demonstration.steps) : undefined;

          return { id, name, purpose, site, inputSchema, ...(inputs ? { inputs } : {}) };
        });
        this.emit({ type: "skill_operations_result", conversationId: id, requestId: message.requestId, ok: true, operations });
      } catch (error) {
        this.emit({ type: "skill_operations_result", conversationId: id, requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }

      return true;
    }

    return false;
  }

  private async handleStoreClientMessage(id: string, entry: ConversationEntry, message: ClientMessage): Promise<boolean> {
    if (message.type === "skill_demonstration") {
      await this.handleSkillDemonstration(id, entry, message);

      return true;
    }

    if (message.type === "experience_answer") {
      try {
        await entry.runtime.session.answerExperience(message.id, message.keep);
        this.emit({ type: "experience_answer_result", conversationId: id, requestId: message.requestId, ok: true });
      } catch (error) {
        this.emit({ type: "experience_answer_result", conversationId: id, requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }

    if (message.type === "skill_operation_run") {
      try {
        if (!this.learnedOperations) throw new Error("可直接运行的技能不可用");
        const operation = await this.learnedOperations.get(message.id);
        if (!operation) {
          this.emit({ type: "skill_operation_run_result", conversationId: id, requestId: message.requestId, ok: true, result: { status: "invalid_input", operationId: message.id, reason: "这个技能已经删除。请在技能管理里移除它的入口。", steps: 0 } });
          return true;
        }
        if (!entry.runtime.session.operationOn(operation.id)) {
          this.emit({ type: "skill_operation_run_result", conversationId: id, requestId: message.requestId, ok: true, result: { status: "unavailable", operationId: operation.id, reason: "这个做法已关掉，没有运行。可以在「设置 → 插件」里打开。", steps: 0 } });
          return true;
        }
        if (operation.effect === "read" && message.tabId !== undefined) await entry.runtime.rpc.call("dialog_info", { tabId: message.tabId });
        const result = operation.effect === "demonstrated"
          ? await this.withSkillTab(entry, message.tabId, runtime => runLearnedOperation(operation, message.input, runtime))
          : await runLearnedOperation(operation, message.input, { call: (name, params) => entry.runtime.rpc.call(name, params) });
        await this.learnedOperations.recordRun(operation.id, result).catch(() => {});
        this.emit({ type: "skill_operation_run_result", conversationId: id, requestId: message.requestId, ok: true, result });
      } catch (error) {
        this.emit({ type: "skill_operation_run_result", conversationId: id, requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }

      return true;
    }
    return false;
  }

  private async handleRuntimeTurnMessage(id: string, entry: ConversationEntry, message: ClientMessage): Promise<void> {
    if (await this.handleUserMessageCheckpoint(id, entry, message)) return;

    if(message.type==='user_message'&&!entry.runtime.session.isStreaming()&&!entry.runtime.session.isHeld()&&this.runningTasks()>=2)await this.yieldGoalContinues(id,()=>this.runningTasks()>=2);

    if(message.type==='user_message'&&!entry.runtime.session.isStreaming()&&!entry.runtime.session.isHeld()&&this.runningTasks()>=2){
      this.emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:'当前执行名额已满，这项新任务尚未接收；请等待运行中的任务完成。'}});

return;
    }

    if (message.type === "user_message" && entry.runtime.session.isHeld()) {
      entry.runtime.handleMessage(message);
      return;
    }
    if(message.type==='user_message'&&message.context?.tabId!==undefined)this.taskPages.set(id,message.context.tabId);

    if (message.type === "user_message") {
      this.markConversationRead(id);
      if (isUntitledConversation(entry.summary)) {
        entry.summary.title = message.text.trim().slice(0, 36) || "新会话";
        entry.summary.isUntitled = false;
      }
      const progress = this.progress.get(id);
      const before = progress?.snapshot().runId ?? null;
      progress?.request(message.text,message.context,message.attachments);
      await entry.runtime.session.persistRecoveryAttachments?.(progress?.snapshot().runId??null,message.attachments);

      if (progress) {
        const snapshot = progress.snapshot();
        await entry.runtime.session.persistTaskResults?.(snapshot);
        const registerTask = async () => {
          await this.rememberTask({
            requestId: `user-${snapshot.runId ?? randomUUID()}`,
            conversationId: id,
            originConversationId: this.taskQueue.get(id)?.request.originConversationId,
            source: message.spoken ? 'voice' : 'text',
            action: 'start',
            expectedRunId: snapshot.runId ?? null,
            text: message.text,
          }, snapshot);
        };
        if ((snapshot.runId ?? null) !== before) {
          await registerTask();
          this.publishRunIdentity(id);
        } else if (!await this.syncTask(id, true, snapshot)) {
          await registerTask();
        }
      }
    }

    if (message.type === "abort") {this.pendingTextFollowUps.invalidate(id);this.pendingStarts.delete(id);this.checkpointResumes.delete(id);this.progress.get(id)?.abort();}

    if (message.type === 'user_message' || message.type === 'steer' || message.type === 'abort') this.goalContinuing.delete(id);

    if(message.type==='user_message'&&!entry.runtime.session.isStreaming()&&!entry.runtime.session.isHeld())this.pendingStarts.add(id);

    if(message.type==='steer'&&entry.runtime.session.isStreaming()&&!entry.runtime.session.isHeld()){
      await this.dispatchTaskAction({requestId:`steer-${randomUUID()}`,conversationId:id,source:'text',action:'steer',expectedRunId:this.getTaskProgress(id)?.runId??null,text:message.text,context:message.context,attachments:message.attachments},undefined,message.spoken?{spoken:true}:undefined);

      return;
    }

    if (message.type === "set_model") this.pendingUserModel = message.model;

    try{entry.runtime.handleMessage(message);}catch(error){this.pendingStarts.delete(id);throw error;}

    if (message.type === 'abort') await this.persistAbortedConversation(id, entry);

    if (message.type === "user_message") {
      entry.summary.updatedAt = Date.now();
      this.saveCatalog();
      this.emit({ type: "conversation_updated", conversationId: id, conversation: { ...entry.summary } });
    }
  }

  private async handleUserMessageCheckpoint(id: string, entry: ConversationEntry, message: ClientMessage): Promise<boolean> {
    if(message.type==='user_message'){
      const checkpoint=this.getTaskProgress(id);
      if (checkpoint?.continuation && !['COMPLETED','STOPPED','FAILED'].includes(checkpoint.continuation.state)) {
        await this.dispatchTaskAction({ requestId: `continuation-input-${randomUUID()}`, conversationId: id, source: 'text', action: 'start', expectedRunId: checkpoint.runId ?? null, text: message.text, context: message.context, attachments: message.attachments });
        return true;
      }

      if(checkpoint&&(checkpoint.state==='interrupted'||stateIs(checkpoint.state,'idle','failed')&&checkpoint.nextStep?.delivery==='partial')&&isInterruptedResumeText(message.text)){
        const requestId=`restart-${randomUUID()}`;
        this.progress.get(id)?.recordUserTurn(message.text,requestId);
        entry.summary.updatedAt=Date.now();
        this.saveCatalog();
        await this.dispatchTaskAction({requestId,conversationId:id,source:'text',action:'resume',expectedRunId:checkpoint.runId??null,expectedControlVersion:this.controlVersions.get(id)??0,text:message.text,context:message.context,attachments:message.attachments});

        return true;
      }

      if(checkpoint?.state==='interrupted'&&!this.checkpointResumes.has(id)){
        await this.dispatchTaskAction({requestId:`amend-${randomUUID()}`,conversationId:id,source:'text',action:'steer',expectedRunId:checkpoint.runId??null,text:message.text,context:message.context,attachments:message.attachments});

        return true;
      }
    }

    if(message.type==='user_message'&&this.checkpointResumes.has(id)&&!entry.runtime.session.isStreaming()){
      this.emit({type:'agent_event',conversationId:id,event:{kind:'notice',message:'任务正在启动或恢复，这条要求还没发送；等它开始后再补充。'}});

      return true;
    }
    return false;
  }

  private async handleMemoryMessage(
    message: Extract<ClientMessage, { type: "memory_list" | "memory_update" | "memory_forget" | "memory_restore" | "memory_ask_answer" | "memory_site" | "memory_unforget" }>,
    conversationId: string,
  ): Promise<void> {
    const action = message.type === "memory_list" ? "list" : message.type === "memory_update" ? "update" : message.type === "memory_restore" ? "restore" : message.type === "memory_ask_answer" ? "ask"
      : message.type === "memory_site" ? "site" : message.type === "memory_unforget" ? "unforget" : "forget";

    try {
      if (!this.memoryStore) throw new Error("记忆存储不可用");

      if (message.type === "memory_list") {
        const rev = await this.memoryStore.currentRev();
        const entries = await this.memoryStore.list();
        this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, entries, rev });

        return;
      }

      if (message.type === "memory_update") {
        const changed = await this.memoryStore.update({
          id: message.id,
          expectedVersion: message.expectedVersion,
          text: message.text,
          scope: message.scope,
        });

        this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, entry: changed, rev: await this.memoryStore.currentRev() });

        return;
      }

      if (message.type === "memory_ask_answer") {
        const session = this.entries.get(conversationId)?.runtime.session;

        if (!session?.answerMemoryAsk) throw new MemoryAskClosed(MEMORY_ASK_EXPIRED);
        const answered = await session.answerMemoryAsk(message.askId, message.answer, message.text);
        const result: Extract<ServerMessage, { type: "memory_result" }> = { type: "memory_result", conversationId, requestId: message.requestId, action, ok: true };

        if (answered.rev !== undefined) result.rev = answered.rev;

        if (answered.entry) result.entry = answered.entry;

        if (answered.entries) result.entries = answered.entries;

        if (answered.alreadySaved) result.alreadySaved = true;
        this.emit(result);

        return;
      }

      if (message.type === "memory_restore") {
        const entries = await this.memoryStore.restore({ id: message.id, expectedVersion: message.expectedVersion });
        this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, entries, rev: await this.memoryStore.currentRev() });

        return;
      }

      if (message.type === "memory_site") {
        const entry = await this.memoryStore.setNotHere({ id: message.id, expectedVersion: message.expectedVersion, hostname: message.hostname, off: message.off });
        this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, entry, rev: await this.memoryStore.currentRev() });

        return;
      }

      if (message.type === "memory_unforget") {
        const entries = await this.memoryStore.unforget(message.entries);
        this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, entries, rev: await this.memoryStore.currentRev() });

        return;
      }

      let pending = this.memoryForgetRequests.get(message.requestId);

      if (pending && (pending.id !== message.id || pending.version !== message.expectedVersion)) throw new Error("同一个操作编号不能用于不同的记忆。");
      if (!pending) {
        pending = { id: message.id, version: message.expectedVersion, result: this.memoryStore.forget({ id: message.id, expectedVersion: message.expectedVersion }) };
        this.memoryForgetRequests.set(message.requestId, pending);
        const captured = pending;
        const expire = () => {
          const timer = setTimeout(() => { if (this.memoryForgetRequests.get(message.requestId) === captured) this.memoryForgetRequests.delete(message.requestId); }, 30_000);
          if (typeof timer === "object" && "unref" in timer) timer.unref();
        };
        void pending.result.then(expire, expire);
      }
      const removed = await pending.result;
      this.emit({ type: "memory_result", conversationId, requestId: message.requestId, action, ok: true, deletedId: message.id, entries: removed, rev: await this.memoryStore.currentRev() });
    } catch (error) {
      const rev = await this.memoryStore?.currentRev().catch(() => undefined);

      const result: Extract<ServerMessage, { type: "memory_result" }> = {
        type: "memory_result",
        conversationId,
        requestId: message.requestId,
        action,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(rev === undefined ? {} : { rev }),
      };

      if (error instanceof MemoryAskClosed) result.askClosed = true;
      this.emit(result);

      if (error instanceof MemoryAskClosed) error.announce?.();
    }
  }

  replayState(emit: (message: ServerMessage) => void, preloadedModels?: Awaited<ReturnType<Runtime["session"]["availableModels"]>>): void {
    for(const job of this.taskQueue.list())if(job.request.originConversationId)emit({type:'agent_event',conversationId:job.request.originConversationId,event:{kind:'notice',message:job.receipt.message,receipt:job.receipt}});

    let modelsPromise: Promise<Awaited<ReturnType<Runtime["session"]["availableModels"]>>> | null = preloadedModels ? Promise.resolve(preloadedModels) : null;

    for (const { summary, runtime } of this.entries.values()) {
      if (summary.checkpoint === 'unavailable') {
        emit({type:'agent_event',conversationId:summary.id,event:{kind:'error',message:TASK_CHECKPOINT_UNAVAILABLE}});
        this.emitTaskView(summary.id, true);
        continue;
      }

      for(const result of this.voicePlans.list(summary.id))if(result.plan)emit({type:'agent_event',conversationId:summary.id,event:{kind:'notice',message:'语音计划',plan:result.plan}});

      for (const receipt of this.dispatcher.store.list(summary.id)) emit({type:'agent_event',conversationId:summary.id,event:{kind:'notice',message:receipt.message,receipt}});
      this.showFollowUps(summary.id, emit);
      emit({ type: "status", conversationId: summary.id, epochs:this.epochs(runtime),state: runtime.session.isHeld() ? "user" : runtime.session.isStreaming() ? "running" : "idle" });
      this.emitTaskView(summary.id, true);
      modelsPromise ??= runtime.session.availableModels();
      void modelsPromise.then((models) => {
        emit({ type: "model_info", conversationId: summary.id, model: runtime.session.modelName(), models });
        const thinking = runtime.session.thinkingInfo();
        if (thinking) emit({type:'agent_event',conversationId:summary.id,event:{kind:'thinking_level',...thinking}});
      });

      const team = runtime.control.teamView();

      if (team) emit({ type: "team_status", conversationId: summary.id, team });
    }
  }

  disconnect(): void {
    if (this.lifecycle !== "disposed") this.lifecycle = "disconnected";
    this.controls.disconnect();

    try{this.taskQueue.suspendPending();}catch{this.emit({type:'agent_event',event:{kind:'error',message:'待办暂停状态未能保存；连接恢复后请核对，不会自动执行。'}});}

    for (const { summary, runtime } of this.entries.values()) {
      const progress=this.progress.get(summary.id)!;
      const before=progress.snapshot();
      this.controlVersions.set(summary.id,(this.controlVersions.get(summary.id)??0)+1);
      this.voiceTurnAborts.get(summary.id)?.abort();

      if(!runtime.session.keepsRunAfterDisconnect && (['running','interrupted'].includes(before.state)||this.pendingStarts.has(summary.id))){
        progress.interrupt('connection_lost');
        summary.state='idle';summary.checkpoint='interrupted';

        try{runtime.session.persistTaskResults?.(progress.snapshot());this.publishRunIdentity(summary.id);}
        catch{this.emit({type:'agent_event',conversationId:summary.id,event:{kind:'error',message:'中断时没有保存完整，任务已中止。请核对原记录，不要重复操作。'}});}
      }

      this.pendingStarts.delete(summary.id);this.checkpointResumes.delete(summary.id);
      runtime.rpc.rejectAll(new Error("Extension disconnected"));

      if (!runtime.session.keepsRunAfterDisconnect && !runtime.session.isHeld() && !runtime.control.isGroupHeld()) {
        runtime.session.abort();
        runtime.control.abortTeam();
      }
    }
  }
  private disposeStaleRuntime(runtime: Runtime): void {
    runtime.rpc.rejectAll(new Error("会话已清空"));
    runtime.session.abort();
    runtime.control.abortTeam();
    runtime.dispose();
  }

  private async handleBlankSetModel(id: string, message: Extract<ClientMessage, { type: "set_model" }>): Promise<void> {
    const host = this.entries.get(DEFAULT_CONVERSATION_ID) ?? this.entries.values().next().value ?? await this.ensureDefault();
    const session = host.runtime.session as Runtime["session"] & {
      resolveModelSelection?: (modelId: string) => Promise<{
        model: string;
        models: Awaited<ReturnType<Runtime["session"]["availableModels"]>>;
        thinking: NonNullable<ReturnType<Runtime["session"]["thinkingInfo"]>>;
      }>;
    };
    if (typeof session.resolveModelSelection !== "function") {
      host.runtime.handleMessage(message);
      return;
    }
    try {
      // WHY: 空白新会话还没有自身会话条目；必须把 model_info 与 thinking_level 带回该空白页编号，侧栏芯片才会立刻更新，并在首次发送建会话时沿用所选模型。
      const resolved = await session.resolveModelSelection(message.model);
      this.blankModels.set(id, resolved.model);
      this.preferredNewModel = resolved.model;
      this.setUnopenedModel(resolved.model);
      for (const entry of this.entries.values()) {
        if (!entry.runtime.session.isStreaming()) {
          entry.runtime.handleMessage({ type: "set_model", conversationId: entry.summary.id, model: resolved.model });
        }
      }
      this.emit({ type: "agent_event", conversationId: id, event: { kind: "thinking_level", ...resolved.thinking } });
      this.emit({ type: "model_info", conversationId: id, model: resolved.model, models: resolved.models });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.emit({ type: "agent_event", conversationId: id, event: { kind: "error", message: `切换模型失败：${detail}` } });
    }
  }

  async clearAll(): Promise<ConversationSummary[]> {
    this.clearGeneration += 1;
    this.blankModels.clear();
    this.preferredNewModel = undefined;
    this.pendingUserModel = undefined;
    this.pendingTextFollowUps.invalidateAll();
    const inFlight = [...this.pending.values()];
    const inFlightEvictions = [...this.evicting.values()];
    this.pending.clear();
    this.evicting.clear();
    this.requests.clear();
    this.creationRequestIds.clear();

    this.reading.clear();
    this.pagePoint.clear();
    for (const observer of this.observers.values()) observer.dispose();
    for (const abort of this.voiceTurnAborts.values()) abort.abort();
    // WHY: this only waits for writes still under way; one that failed must not keep the user from deleting everything.
    await Promise.allSettled([...this.entries.values()].map(entry => entry.runtime.session.flushPersistence?.()));
    for (const { runtime } of this.entries.values()) this.disposeStaleRuntime(runtime);

    await Promise.allSettled([...inFlight, ...inFlightEvictions]);

    this.observers.clear();
    this.voiceTurnAborts.clear();
    this.voiceTurns.clear();
    await this.pendingTextFollowUps.clear();
    this.drainingFollowUps.clear();
    this.entries.clear();
    this.entryLru.clear();
    this.entryVersions.clear();
    this.activeOps.clear();
    this.unopened.clear();
    this.progress.clear();
    this.pendingStarts.clear();
    this.merging.clear();
    this.checkpointResumes.clear();
    this.taskPages.clear();
    this.taskNames.clear();
    this.voiceConfirmations.clear();
    this.controlVersions.clear();
    this.pendingHandoffs.clear();
    this.makeupRuns.clear();
    this.messagePumps.clear();
    this.lastTaskViews.clear();
    this.taskViewQueued.clear();
    this.taskMutations.clear();
    this.skillDrafts.clear();
    this.skillRuns.clear();
    this.memoryForgetRequests.clear();
    this.warmedAt.clear();
    this.goalContinuing.clear();
    this.directVoiceInputs.clear();
    this.taskQueue.clear();
    this.dispatcher.clear();
    this.inputDispatcher.clear();
    this.voicePlans.clear();
    this.selectedConversationId = null;
    this.bootedGeneration = -1;
    this.catalogSavePending = false;
    await this.taskRecords.clear();
    await this.store?.clear?.();
    await this.create(DEFAULT_CONVERSATION_ID, "新会话", undefined, true);
    const list = this.list();
    this.store?.save(list);

    return list;
  }

  dispose(): void { this.lifecycle="disposed";this.blankModels.clear();this.preferredNewModel=undefined;this.pendingUserModel=undefined;this.entryLru.clear();this.taskViewQueued.clear();this.reading.clear();this.pagePoint.clear();this.voiceTurns.clear();this.pendingTextFollowUps.invalidateAll();this.drainingFollowUps.clear();this.controls.disconnect();
    for (const observer of this.observers.values()) observer.dispose();

for (const { runtime } of this.entries.values()) runtime.dispose(); }
}
