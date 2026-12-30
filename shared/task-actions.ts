import type { Attachment, PageContext } from './protocol.js';
import { TASK_RECORD_STATES, type TaskRecordState } from './task-state.js';

export const TASK_TEXT_MAX = 12_000;

export const TASK_ACTIONS = ['start', 'steer', 'status', 'pause', 'resume', 'abort'] as const;

export type TaskAction = typeof TASK_ACTIONS[number];

export interface TaskActionRequest {
  taskId?: string;
  forkedFrom?: { conversationId: string; requestId: string };
  requestId: string;
  conversationId: string;
  originConversationId?:string;
  source: 'text' | 'voice';
  action: TaskAction;
  expectedRunId: string | null;
  expectedControlVersion?:number;
  scope?:'task'|'page';
  tabId?:number;
  text?: string;
  context?: PageContext;
  pages?: PageContext[];
  attachments?: Attachment[];
  supplement?: true;
  retry?: { of: string; attempt: number };
}

export interface TaskReceiptChange {
  attribute: string;
  from: string;
  to: string;
}

export interface TaskReceiptDiff {
  target: string;
  changed: TaskReceiptChange[];
  preserved: string[];
}

// WHY: 被拒绝的请求要说清原样重发有没有用。只有 retry（瞬时原因）给重试；busy 是当前任务占着，new_conversation 还可以另开会话。
export const TASK_RECOVERIES = ['retry', 'none', 'busy', 'new_conversation'] as const;

export type TaskRecovery = typeof TASK_RECOVERIES[number];

export interface TaskReceipt {
  recovery?: TaskRecovery;
  // WHY: 一句话拆成几项、只送到一部分时，界面不能把整句写成没送达。
  partial?: true;
  retryOf?: string;
  followUp?: { ticket: string; state: 'waiting' | 'ready' | 'unknown' | 'cancelled' };
  taskId?: string;
  taskState?: TaskRecordState;
  newConversationRequest?: TaskActionRequest;
  requestId: string;
  conversationId: string;
  originConversationId?:string;
  source: 'text' | 'voice';
  action: TaskAction;
  runId: string | null;
  text: string;
  targetTitle: string;
  status: 'queued' | 'accepted' | 'applied' | 'rejected' | 'failed' | 'unknown';
  message: string;
  updatedAt: number;
  diff?: TaskReceiptDiff;
  needsModel?: true;
  busyConflict?: true;
  separatePhase?: 'active' | 'merged' | 'stopped';
  result?: { text: string; at: number };
}

export const taskId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);

export function isTaskActionRequest(v: unknown): v is TaskActionRequest {
  if (!v || typeof v !== 'object') return false;
  const a = v as TaskActionRequest;
  if (a.taskId !== undefined && !taskId(a.taskId)) return false;

  return (a.forkedFrom === undefined || a.action === 'start' && taskId(a.forkedFrom.conversationId) && taskId(a.forkedFrom.requestId)) && taskId(a.requestId) && taskId(a.conversationId) && ['text','voice'].includes(a.source)
    && (a.originConversationId===undefined||taskId(a.originConversationId))
    && (a.expectedControlVersion===undefined||Number.isSafeInteger(a.expectedControlVersion)&&a.expectedControlVersion>=0)
    && TASK_ACTIONS.includes(a.action) && (a.expectedRunId === null || taskId(a.expectedRunId))
    && (a.scope===undefined||a.scope==='task'||a.scope==='page') && (a.tabId===undefined||Number.isSafeInteger(a.tabId)&&a.tabId>0)
    && (a.text === undefined || typeof a.text === 'string' && a.text.length <= TASK_TEXT_MAX)
    && (a.supplement === undefined || a.supplement === true && a.action === 'abort')
    && (a.retry === undefined || taskId(a.retry?.of) && Number.isSafeInteger(a.retry.attempt) && a.retry.attempt > 0 && a.retry.attempt <= 1000)
    && (!['start','steer'].includes(a.action) || typeof a.text === 'string' && !!a.text.trim() || Array.isArray(a.attachments)&&a.attachments.length>0);
}

const receiptChange = (v: unknown): v is TaskReceiptChange => !!v && typeof v === 'object'
  && typeof (v as TaskReceiptChange).attribute === 'string' && (v as TaskReceiptChange).attribute.length > 0 && (v as TaskReceiptChange).attribute.length <= 32
  && typeof (v as TaskReceiptChange).from === 'string' && (v as TaskReceiptChange).from.length > 0 && (v as TaskReceiptChange).from.length <= 64
  && typeof (v as TaskReceiptChange).to === 'string' && (v as TaskReceiptChange).to.length > 0 && (v as TaskReceiptChange).to.length <= 64;

const receiptDiff = (v: unknown): v is TaskReceiptDiff => !!v && typeof v === 'object'
  && typeof (v as TaskReceiptDiff).target === 'string' && (v as TaskReceiptDiff).target.length > 0 && (v as TaskReceiptDiff).target.length <= 120
  && Array.isArray((v as TaskReceiptDiff).changed) && (v as TaskReceiptDiff).changed.length >= 1 && (v as TaskReceiptDiff).changed.length <= 4 && (v as TaskReceiptDiff).changed.every(receiptChange)
  && Array.isArray((v as TaskReceiptDiff).preserved) && (v as TaskReceiptDiff).preserved.length <= 4 && (v as TaskReceiptDiff).preserved.every(p => typeof p === 'string' && p.length > 0 && p.length <= 32);

const retryLinks = (r: TaskReceipt): boolean => (r.retryOf === undefined || taskId(r.retryOf))
  && (r.followUp === undefined || !!r.followUp && taskId(r.followUp.ticket) && ['waiting','ready','unknown','cancelled'].includes(r.followUp.state));

const refusalMarks = (r: TaskReceipt): boolean => [r.needsModel, r.busyConflict, r.partial].every(mark => mark === undefined || mark === true && r.status === 'rejected')
  && (r.recovery === undefined || TASK_RECOVERIES.includes(r.recovery));

export function isTaskReceipt(v: unknown): v is TaskReceipt {
  if (!v || typeof v !== 'object') return false;
  const r = v as TaskReceipt;
  if (!retryLinks(r)) return false;
  if (r.taskId !== undefined && !taskId(r.taskId)) return false;
  if (r.taskState !== undefined && !TASK_RECORD_STATES.includes(r.taskState)) return false;

  return (r.newConversationRequest === undefined || r.status === 'rejected' && r.action === 'start' && isTaskActionRequest(r.newConversationRequest) && r.newConversationRequest.action === 'start' && r.newConversationRequest.requestId === r.requestId && r.newConversationRequest.conversationId === r.conversationId) && taskId(r.requestId) && taskId(r.conversationId) && ['text','voice'].includes(r.source)
    && (r.originConversationId===undefined||taskId(r.originConversationId))
    && TASK_ACTIONS.includes(r.action) && (r.runId === null || taskId(r.runId))
    && ['queued','accepted','applied','rejected','failed','unknown'].includes(r.status)
    && typeof r.text === 'string' && r.text.length <= 12000 && typeof r.targetTitle === 'string' && r.targetTitle.length <= 120
    && typeof r.message === 'string' && r.message.length <= 14000 && Number.isFinite(r.updatedAt)
    && (r.diff === undefined || receiptDiff(r.diff))
    && refusalMarks(r)
    && (r.separatePhase === undefined || ['active', 'merged', 'stopped'].includes(r.separatePhase))
    && (r.result === undefined || !!r.result && typeof r.result.text === 'string' && r.result.text.length <= 14000 && Number.isFinite(r.result.at) && r.originConversationId !== undefined);
}
