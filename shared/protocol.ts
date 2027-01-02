import { isGoalReview } from "./task-goals.js";
import { FIX_MAX, isExperienceId, isExperienceText, PROBLEM_MAX } from "./site-experience.js";
import { isDemonstrationLabel, isDemonstrationPlan, isDemonstratedStep, isWebDemonstration, type DemonstrationInput, type DemonstrationPlan, type DemonstratedStep, type WebDemonstration } from "./demonstrated-skill.js";
import { isReadingClientMessage, isReadingEvent, isReadingKindResult, isReadingRouteResult, isReadingTranscript, type ReadingClientMessage, type ReadingEvent, type ReadingKindResult, type ReadingRouteResult, type ReadingTranscript } from "./reading.js";
import { isNudgeClientMessage, isNudgeResult, type NudgeClientMessage, type NudgeResult } from "./nudge.js";
import { isBrowseHabitClientMessage, isBrowseHabitResult, type BrowseHabitClientMessage, type BrowseHabitResult } from "./browse-habits.js";
import { isPagePointClientMessage, isPagePointEvent, type PagePointClientMessage, type PagePointEvent } from "./page-point.js";
import { isPagePick, type PagePick } from "./page-pick.js";
import { isQuoteAttachment, type QuoteAttachment } from "./quote.js";
import { isExecutionFeedback } from "./execution-feedback.js";

import { isMemoryEntry, isMemoryScope, MEMORY_TEXT_MAX, isStoredMemoryEntry, normalizeMemoryHostname, upgradeMemoryEntry, validMemoryId, validMemoryText, validMemoryVersion, type MemoryEntry, type MemoryScope } from "./memory.js";
import { isTaskHistoryEntry, type TaskHistoryEntry } from "./task-history.js";
import { isUserDelivery, isVoiceClientMessage, isVoiceServerMessage, type UserDelivery, type VoiceClientMessage, type VoiceServerMessage } from "./voice.js";
import { isTaskActionRequest, isTaskReceipt, taskId, type TaskActionRequest, type TaskReceipt } from "./task-actions.js";
import { isTaskView } from "./task-view.js";
import type { CopyTextRange } from "./copy-range.js";
import { isJsonObject, isJsonSchema, isLearnedOperationResult, type JsonObject, type JsonSchema, type LearnedOperationResult } from "./learned-operations.js";
import { isLiveTabActivityPayload, type LiveTabActivityPayload } from "./tab-activity.js";
export type { CopyTextRange } from "./copy-range.js";

export const PROTOCOL_VERSION = 1;

export const LEAD_SESSION_ID = "main";

export const DEFAULT_CONVERSATION_ID = "default";

export const WORKING_TABS_STORAGE_KEY = "workingTabs";

export function executionKey(conversationId: string, sessionId: string = LEAD_SESSION_ID): string {
  const cid = conversationId || DEFAULT_CONVERSATION_ID;
  const sid = sessionId || LEAD_SESSION_ID;

  if (cid === DEFAULT_CONVERSATION_ID) return encodeURIComponent(sid);

  return `${encodeURIComponent(cid)}::${encodeURIComponent(sid)}`;
}

export function normalizeConversationId(id?: string | null): string { return id ?? DEFAULT_CONVERSATION_ID; }

export type FieldReadbackMatch = "same" | "reformatted" | "not_held" | "different" | "unreadable";

export interface FieldReadback { name: string; match: FieldReadbackMatch; requested?: string; observed?: string; sensitive?: true; truncated?: true;  select?: true;  slot?: string }

export const FIELD_READBACK_MAX = 1000;

export interface FillSource { tabId?: number; target: string; range?: CopyTextRange }

export const CONVERSATION_TITLE_MAX = 120;

export interface ConversationSummary {
  id: string; title: string; createdAt: number; updatedAt: number;
  state: AgentRunState; model?: string; mode: AgentMode; runId?: string | null;
  checkpoint?: "interrupted" | "unavailable";
  ending?: string;
  site?: string;
  isUntitled?: boolean;
  renamed?: boolean;
  unread?: boolean;
  waiting?: boolean;
  continuing?: boolean;
}

export function isLeadSession(sessionId?: string | null): boolean {
  return sessionId == null || sessionId === "" || sessionId === LEAD_SESSION_ID;
}

export function normalizeSessionId(sessionId?: string | null): string {
  return isLeadSession(sessionId) ? LEAD_SESSION_ID : sessionId!;
}

export type AgentMode = "act";

export interface PageContext {
  tabId: number;
  previousTabId?: number;
  documentId?: string;
  title: string;
  url: string;
  selection?: { text: string };
}

const CIRCLE_NOTE_MAX = 600;

export interface ImageAttachment {
  id: string;
  type: "image";
  name: string;
  dataBase64: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  note?: string;
  circle?: number;
  pick?: PagePick;
  thumbnail?: string;
  blobId?: string;
}

export const FILE_READ_MAX_BYTES = 50 * 1024 * 1024;

export const FILE_TEXT_MAX = 400_000;

export const FILE_BYTES_KEEP_MAX = 5 * 1024 * 1024;

export const FILE_PAGE_IMAGES_MAX = 4;

export const FILE_FORMATS = ["pdf", "docx", "xlsx", "pptx", "csv", "text", "html", "image"] as const;

export type FileFormat = (typeof FILE_FORMATS)[number];

export interface FileAttachment {
  id: string;
  type: "file";
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  format: FileFormat;
  text: string;
  parts?: { kind: "page" | "sheet" | "slide"; count: number };
  truncated?: true;
  pageImages?: Array<{ page: number; mimeType: "image/jpeg"; dataBase64: string }>;
  dataBase64?: string;
  note?: string;
}

export interface PickAttachment {
  type: "pick";
  id: string;
  name: string;
  pick: PagePick;
}

export type Attachment = ImageAttachment | FileAttachment | QuoteAttachment | PickAttachment;

function isFileAttachment(a: Record<string, unknown>): boolean {
  if (typeof a.name !== "string" || !a.name || a.name.length > 256) return false;

  if (typeof a.mimeType !== "string" || a.mimeType.length > 128) return false;

  if (!Number.isSafeInteger(a.size) || Number(a.size) < 0) return false;

  if (typeof a.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(a.sha256)) return false;

  if (!FILE_FORMATS.includes(a.format as FileFormat)) return false;

  if (typeof a.text !== "string" || a.text.length > FILE_TEXT_MAX) return false;

  if (a.parts !== undefined) {
    const parts = a.parts as Record<string, unknown> | null;

    if (!parts || !["page", "sheet", "slide"].includes(parts.kind as string) || !Number.isSafeInteger(parts.count) || Number(parts.count) < 0) return false;
  }

  if (a.truncated !== undefined && a.truncated !== true) return false;

  if (a.pageImages !== undefined) {
    if (!Array.isArray(a.pageImages) || a.pageImages.length > FILE_PAGE_IMAGES_MAX) return false;

    for (const image of a.pageImages as Array<Record<string, unknown> | null>) {
      if (!image || !Number.isSafeInteger(image.page) || image.mimeType !== "image/jpeg" || typeof image.dataBase64 !== "string" || !image.dataBase64) return false;
    }
  }

  if (a.dataBase64 !== undefined && (typeof a.dataBase64 !== "string" || a.dataBase64.length > Math.ceil(FILE_BYTES_KEEP_MAX / 3) * 4)) return false;

  return a.note === undefined || (typeof a.note === "string" && a.note.length <= 600);
}

export function isAttachment(v: unknown): v is Attachment {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;

  if (typeof a.id !== "string" || !a.id || a.id.length > 128) return false;

  if (a.type === "file") return isFileAttachment(a);

  if (a.type === "quote") return isQuoteAttachment(a);

  if (a.type === "pick") return typeof a.name === "string" && !!a.name && a.name.length <= 256 && isPagePick(a.pick);

  if (a.type !== "image") return false;

  if (typeof a.name !== "string" || a.name.length > 256) return false;

  if (typeof a.dataBase64 !== "string" || !a.dataBase64) return false;

  if (a.note !== undefined && (typeof a.note !== "string" || a.note.length > CIRCLE_NOTE_MAX)) return false;

  if (a.pick !== undefined && !isPagePick(a.pick)) return false;

  if (a.circle !== undefined && !(Number.isSafeInteger(a.circle) && Number(a.circle) >= 1 && Number(a.circle) <= 99)) return false;

  if (a.thumbnail !== undefined && (typeof a.thumbnail !== "string" || a.thumbnail.length > 32_768)) return false;

  if (a.blobId !== undefined && (typeof a.blobId !== "string" || !a.blobId || a.blobId.length > 128)) return false;

  if (
    a.mimeType !== "image/png" &&
    a.mimeType !== "image/jpeg" &&
    a.mimeType !== "image/webp" &&
    a.mimeType !== "image/gif"
  ) {
    return false;
  }

  return true;
}

export type AgentRunState = "idle" | "running" | "user";

function isAgentRunState(v: unknown): v is AgentRunState {
  return v === "idle" || v === "running" || v === "user";
}

export type TeamMemberRole = "lead" | "worker";

const TEAM_MEMBER_PHASES = ["running", "waiting_tool", "waiting_message", "draining", "user", "restoring", "restored", "paused_tab_closed", "paused_snapshot_failed", "aborted", "idle"] as const;

export type TeamMemberPhase = (typeof TEAM_MEMBER_PHASES)[number];

const TEAM_PHASES = ["idle", "draining", "user", "restoring", "partial", "restored", "aborted"] as const;

export type TeamPhase = (typeof TEAM_PHASES)[number];

export interface TeamMemberView {
  sessionId: string;
  role: TeamMemberRole;
  phase: TeamMemberPhase;
  activity?: "running" | "waiting_tool" | "waiting_message";
  tabId?: number;
  title?: string;
  url?: string;
  reason?: string;
  capturedAt?: number;
}

export interface TeamView {
  groupId: string;
  generation: number;
  phase: TeamPhase;
  members: TeamMemberView[];
  capturedAt: number;
}

export interface TeamFrozenMember {
  sessionId: string;
  role: TeamMemberRole;
  tabId?: number;
  activity?: "running" | "waiting_tool" | "waiting_message";
  title?: string;
  url?: string;
}

export type TeamMemberHandback =
  | {
      sessionId: string;
      context: PageContext;
      snapshot: string;
      capturedAt?: number;
    }
  | {
      sessionId: string;
      closed: true;
      reason?: string;
      capturedAt?: number;
    }
  | {
      sessionId: string;
      snapshotFailed: true;
      reason?: string;
      context?: PageContext;
      capturedAt?: number;
    };

export type ToolExecutionFact = "not_executed" | "unknown" | "executed";

const HELD_REASONS = ["pay", "declined", "commit_declined", "commit_stopped", "commit_left", "commit_timeout", "repeat", "busy", "stopped", "left", "timeout", "send_changed", "send_unverified", "guide_stopped", "guide_left", "guide_no_change", "guide_timeout"] as const;
export type HeldReason = typeof HELD_REASONS[number];

export function isHeldReason(v: unknown): v is HeldReason {
  return (HELD_REASONS as readonly unknown[]).includes(v);
}

export interface ModelConnectionTarget { provider: string; modelId: string; baseUrl?: string }
export interface ModelConnectionIdentity { provider: string; modelId: string; runId: string; endpointHash?: string }

export type HistoryBoundary = { role: "user" | "assistant"; text: string; fromEnd: number };

export type ChatTurn = { timestamp?: number } & (
  | { role: "user"; text: string; context?: PageContext; attachments?: Attachment[] }
  | { role: "assistant"; text: string }
);

export type ClientMessage = ConversationEnvelope & (
  | VoiceClientMessage
  | ReadingClientMessage
  | NudgeClientMessage
  | BrowseHabitClientMessage
  | (PagePointClientMessage & { conversationId?: string })
  | { type: "memory_list"; requestId: string }
  | { type: "memory_update"; requestId: string; id: string; expectedVersion: number; text: string; scope: MemoryScope }
  | { type: "memory_forget"; requestId: string; id: string; expectedVersion: number }
  | { type: "memory_restore"; requestId: string; id: string; expectedVersion: number }
  | { type: "memory_ask_answer"; requestId: string; askId: string; answer: "remember" | "once"; text?: string }
  | { type: "memory_site"; requestId: string; id: string; expectedVersion: number; hostname: string; off: boolean }
  | { type: "memory_unforget"; requestId: string; entries: MemoryEntry[] }
  | { type: "task_history_list"; requestId: string }
  | { type: "task_history_forget"; requestId: string; id: string | null }
  | { type: "task_history_site"; requestId: string; id: string; hostname: string; off: boolean }
  | { type: "task_history_restore"; requestId: string; task: TaskHistoryEntry }
  | { type: "skill_operations_list"; requestId: string }
  | { type: "skill_operation_delete"; requestId: string; id: string }
  | { type: "skill_operation_rename"; requestId: string; id: string; name: string }
  | ({ type: "skill_demonstration"; requestId: string } & (
      | { action: "learn"; demonstration: WebDemonstration; tabId: number }
      | { action: "edit"; id: string; tabId: number }
      | { action: "retarget"; draftId: string; index: number; step: DemonstratedStep }
      | { action: "trial"; draftId: string; input: JsonObject }
      | { action: "save"; draftId: string; name: string }
    ))
  | { type: "skill_operation_run"; requestId: string; id: string; input: JsonObject; tabId?: number }
  | { type: "site_note_delete"; requestId: string; host: string; text: string; runId: string }
  | { type: "site_note_list"; requestId: string }
  | { type: "experience_answer"; requestId: string; id: string; keep: boolean }
  | { type: "conversation_create"; requestId: string; title?: string; reading?: ReadingTranscript }
  | { type: "conversation_rename"; conversationId: string; title: string }
  | { type: "conversation_delete"; conversationId: string }
  | { type: "conversation_list"; requestId?: string }
  | { type: "conversations_clear"; requestId: string }
  | { type: "conversation_replace_history"; requestId: string; conversationId: string; turns: ChatTurn[]; windowStart?: HistoryBoundary }
  | { type: "hello"; token: string; client: "sidepanel"; protocol?: number }
  | { type: "user_message"; text: string; context?: PageContext; attachments?: Attachment[]; spoken?: true }
  | { type: "task_action"; request: TaskActionRequest }
  | { type: "follow_up_action"; ticket: string; action: "cancel" | "continue" }
  | { type: "task_view_query"; requestId: string }
  | { type: "steer"; text: string; context?: PageContext; attachments?: Attachment[]; spoken?: true }
  | { type: "abort"; taskRequestId?:string }
  | { type:'task_control_result';requestId:string;action:'pause'|'resume'|'abort';runId:string;ok:boolean;reason?:string;uncertain?:boolean;partial?:boolean }
  | {
      type: "takeover";
      requestId: string;
      taskRequestId?: string;
      groupId?: string;
      generation?: number;
      members?: TeamFrozenMember[];
    }
  | {
      type: "handback";
      requestId: string;
      taskRequestId?: string;
      context?: PageContext;
      snapshot?: string;
      members?: TeamMemberHandback[];
      groupId?: string;
      generation?: number;
    }
  | { type: "set_model"; model: string }
  | { type: "set_thinking"; model: string; level: ThinkingLevel | null; restore?: true }
  | { type: "warm_up"; context?: PageContext; connection?: true }
  | { type: "page_translate"; context?: PageContext }
  | { type: "retry_after_error"; keySaveRequestId?: string; target?: ModelConnectionTarget; expectedRunId?: string; auto?: true }
  | { type: "model_key_test"; requestId: string; key: string; target: ModelConnectionTarget; expectedRunId: string }
  | { type: "model_key_save"; requestId: string; key: string; target: ModelConnectionTarget; expectedRunId: string; roles: string; connection: string; credentialHash: string }
  | { type: "model_key_cancel"; requestId: string }
  | { type: "tool_result"; id: string; ok: boolean; data?: unknown; error?: string; executionFact?: ToolExecutionFact; tabActivity?: LiveTabActivityPayload }
  | { type: "tab_activity"; tabId: number; activity: LiveTabActivityPayload }
  | { type: "tool_waiting_user"; id: string; waiting: boolean;  guide?: GuideWait;  send?: SendConfirmView });

export type SendConfirmOutcome = "send" | "decline" | "stopped" | "left" | "timeout";

export interface WrittenField { tabId: number; name: string; state: "kept" | "before" | "changed"; undone?: true }

export interface SendConfirmFieldChange {
  changedSinceTakeover?: true;
  previousValue?: string;
}

export type SendConfirmField = SendConfirmFieldChange & (
  | { name: string; value: string }
  | { name: string; picked: string | null }
  | { name: string; checked: string[]; unchecked: string[]; moreChecked?: number; moreUnchecked?: number }
);

export interface SendConfirmFields { items: SendConfirmField[]; empty: string[]; omitted?: number }

export interface SendConfirmView {
  id: string;
  host: string;
  label: string;
  content?: string;
  fields?: SendConfirmFields;
  recipient?: string;
  route?: "click" | "script" | "enter" | "request";
  outcome?: SendConfirmOutcome;
  clicked?: "yes" | "no" | "unknown" | "changed" | "unverified";
  kind?: "search" | "send" | "request" | "network" | "submit" | "delete" | "fill";
  query?: string;
  path?: string;
  method?: string;
  body?: string;
  startedAt?: number;
  expiresAt?: number;
}

const confirmTextLimits = { id: 64, host: 1024, label: 4096, content: 65_536, recipient: 4096, query: 4096, path: 32_768, method: 64, body: 262_144 };
const confirmChoices: Record<string, readonly string[]> = {
  route: ["click", "script", "enter", "request"], kind: ["search", "send", "request", "network", "submit", "delete", "fill"],
  outcome: ["send", "decline", "stopped", "left", "timeout"], clicked: ["yes", "no", "unknown", "changed", "unverified"],
};

const CONFIRM_LIST_MAX = 128;

function confirmNames(value: unknown): boolean {
  return Array.isArray(value) && value.length <= CONFIRM_LIST_MAX && value.every(name => typeof name === "string" && name.length <= 1024);
}

export function isSendConfirmFields(value: unknown): value is SendConfirmFields {
  if (!value || typeof value !== "object") return false;
  const { items, empty, omitted } = value as Record<string, unknown>;

  return confirmNames(empty) && (omitted === undefined || Number.isSafeInteger(omitted)) && Array.isArray(items) && items.length <= CONFIRM_LIST_MAX && items.every(item => {
    if (!item || typeof item !== "object") return false;
    const { name, value: text, picked, checked, unchecked, moreChecked, moreUnchecked, changedSinceTakeover, previousValue } = item as Record<string, unknown>;
    if ([moreChecked, moreUnchecked].some(count => count !== undefined && !Number.isSafeInteger(count))) return false;
    if (changedSinceTakeover !== undefined && changedSinceTakeover !== true) return false;
    if (previousValue !== undefined && (typeof previousValue !== "string" || previousValue.length > 1024)) return false;
    if (typeof name !== "string" || name.length > 1024) return false;
    if (typeof text === "string") return text.length <= 1024;
    return picked === null || typeof picked === "string" || confirmNames(checked) && confirmNames(unchecked);
  });
}

function validSendConfirm(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const view = value as Record<string, unknown>;
  if (typeof view.id !== "string" || !view.id || typeof view.host !== "string" || typeof view.label !== "string") return false;
  return Object.entries(view).every(([key, item]) => {
    if (key === "startedAt" || key === "expiresAt") return item === undefined || Number.isFinite(item);
    if (key === "fields") return item === undefined || isSendConfirmFields(item);
    if (Object.hasOwn(confirmChoices, key)) return item === undefined || (typeof item === "string" && confirmChoices[key]!.includes(item));
    return Object.hasOwn(confirmTextLimits, key) && (item === undefined || typeof item === "string" && item.length <= confirmTextLimits[key as keyof typeof confirmTextLimits]);
  });
}

export interface ConversationEnvelope { conversationId?: string }

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === 'string' && THINKING_LEVELS.some(level => level === value);
}
export interface ThinkingInfo { model: string; base: ThinkingLevel; actual: ThinkingLevel }

export interface ModelOption {
  id: string;
  provider: string;
  modelId: string;
  name: string;
  featured?: boolean;
  thinking?: { levels: ThinkingLevel[]; default: ThinkingLevel };
}


export type ServerMessage = ConversationEnvelope & {epochs?:Record<string,number>;runId?:string|null} & (
  | ReadingEvent
  | ReadingRouteResult
  | ReadingKindResult
  | NudgeResult
  | BrowseHabitResult
  | PagePointEvent
  | {type:'task_control';requestId:string;action:'pause'|'resume'|'abort';runId:string;scope?:'task'|'page';tabId?:number;ask?:string;targets?:string[]}
  | {type:'task_control_ack';requestId:string;action:'abort';ok:boolean}
  | VoiceServerMessage
  | { type: "memory_result"; requestId: string; action: "list" | "update" | "forget" | "restore" | "ask" | "site" | "unforget"; ok: boolean; entries?: MemoryEntry[]; entry?: MemoryEntry; deletedId?: string; error?: string;  rev?: number; alreadySaved?: true;  askClosed?: true }
  | { type: "task_history_result"; requestId: string; ok: boolean; tasks?: TaskHistoryEntry[]; error?: string }
  | { type: "skill_operations_result"; requestId: string; ok: boolean; operations?: SkillOperationSummary[]; error?: string }
  | { type: "skill_demonstration_result"; requestId: string; draftId?: string; plan?: DemonstrationPlan; result?: LearnedOperationResult; saved?: true; error?: string }
  | { type: "skill_operation_run_result"; requestId: string; ok: boolean; result?: LearnedOperationResult; error?: string }
  | { type: "site_note_delete_result"; requestId: string; ok: boolean; error?: string }
  | { type: "experience_answer_result"; requestId: string; ok: boolean; error?: string }
  | { type: "site_note_list_result"; requestId: string; ok: boolean; notes?: Array<{ host: string; text: string; runId: string }>; error?: string }
  | { type: "model_key_test_result"; requestId: string; ok: boolean; ms?: number; reason?: string; detail?: string }
  | { type: "model_key_save_result"; requestId: string; ok: boolean }
  | { type: "conversation_created"; requestId: string; conversation: ConversationSummary }
  | { type: "conversation_list"; requestId?: string; conversations: ConversationSummary[] }
  | { type: "conversation_updated"; conversation: ConversationSummary }
  | { type: "conversation_deleted"; conversationId: string; conversations: ConversationSummary[] }
  | { type: "conversations_cleared"; requestId: string; ok: boolean; conversations: ConversationSummary[]; error?: string }
  | { type: "hello_ok"; version: number; model?: string; models?: ModelOption[] }
  | { type: "model_info"; model?: string; models: ModelOption[] }
  | { type: "status"; state: AgentRunState; sessionId?: string }
  | { type: "task_view"; view: import('./task-view.js').TaskView }
  | {
      type: "control_result";
      requestId: string;
      action: "takeover" | "handback";
      ok: boolean;
      state: AgentRunState;
      reason?: string;
      team?: TeamView;
    }
  | { type: "team_status"; team: TeamView | null }
  | { type: "tool_call"; id: string; voiceFill?: true; name: ToolName; params: Record<string, unknown>; sessionId?: string; programId?: string; programDeadline?: number;  sdkId?: string }
  | { type: "tool_cancel"; id: string }
  | { type: "agent_event"; event: AgentUiEvent; sessionId?: string });

export type AgentUiEvent =
  | ({ kind: "thinking_level" } & ThinkingInfo)
  | { kind: "memory"; action: "saved" | "used" | "updated" | "forgotten"; entries: MemoryEntry[]; message?: string;  rev?: number;
      tasks?: TaskHistoryEntry[];
      hostname?: string;
      replaced?: MemoryEntry[] }
  | { kind: "memory_ask"; askId: string; rule: string; scope: MemoryScope; replaces?: { id: string; text: string }; hostname?: string; outcome?: "remembered" | "already" | "once" | "closed"; learned?: MemoryEntry;  habit?: true;  evidence?: string[];  quotes?: string[] }
  | { kind: "experience_ask"; id: string; site: string; problem: string; fix: string; outcome?: "kept" | "declined"; answerId?: string }
  | { kind: "answer_sources"; sources: import("./answer-source.js").AnswerSource[] }
  | { kind: "fact_check"; status: "done"; answer: string; problems: string[]; replacement?: string; answerId?: string }
  | { kind: "text_delta"; delta: string }
  | { kind: "thinking_delta"; delta: string }
  | { kind: "tool_start"; toolCallId: string; name: string; params: Record<string, unknown>; detail?: { text: string; href?: string }; valueHash?: string }
  | { kind: "tool_end"; callKey?: string; parentToolCallId?: string; submitPressed?: true; closedTabId?: number; toolCallId: string; name: string; isError: boolean; resultText?: string; pageTitle?: string; timeout?: { copy: string; retry: boolean }; executionFact?: ToolExecutionFact;  reason?: string;  repeatRefused?: true;  heldReason?: HeldReason;  sendConfirmed?: true;  readback?: FieldReadback;  pageTarget?: { target: string; label: string; tabId: number; url: string };  skill?: { id: string; name: string; outcome: "saved" | "used" | "unused" } }
  | { kind: "tool_observation"; toolCallId: string; name: string; target: string | null; tabId: number | null; workingTab: boolean; text: string; truncated: boolean; tabIds?: number[]; url?:string; title?:string }
  | { kind: "send_confirm_wait"; waiting: boolean; confirm?: SendConfirmView }
  | { kind: "guide_wait"; waiting: boolean; guide?: GuideWait }
  | { kind: "tool_late_result"; toolCallId: string; name: string; ok: boolean; executionFact: ToolExecutionFact; heldReason?: HeldReason; sendConfirmed?: true }
  | { kind: "execution_feedback"; feedback: import('./execution-feedback.js').ExecutionFeedback }
  | { kind: "turn_start" }
  | { kind: "turn_end" }
  | { kind: "context_usage"; used: number; window: number; model: string }
  | { kind: "agent_start"; deliveryMode?: "explicit" }
  | { kind: "agent_end" }
  | { kind: "run_stopped" }
  | { kind: "goal_check"; items?: import("./task-goals.js").ReviewedGoal[]; status: "done" | "needs_user" | "continue" | "open" | "blocked" | "checking" | "unavailable";  pageRead?: boolean; remaining?: string; correction?: string;  finding?: string;  held?: boolean;  step?: { at: number; of: number }; canContinue?: boolean; }
  | { kind: "user_delivery"; delivery: UserDelivery }
  | { kind: "artifact"; action: "saved" | "deleted"; filename: string; content?: string; encoding?: "base64"; bytes?: number; chars?: number; lines?: number; thumbnail?: string }
  | { kind: "user_delivery_stream"; stream: import('./voice.js').UserDeliveryStream }
  | { kind: "notice"; message: string; receipt?: TaskReceipt;plan?:import("./voice.js").VoicePlanSummary;
      progress?: true;
      aside?: true }
  | { kind: "error"; message: string; modelConnection?: ModelConnectionIdentity };

export const TOOL_NAMES = [
  "fetch",
  "network",
  "video_captions",
  "video_keyframes",
  "tab_ownership",
  "page_translation",
  "read_element",
  "read_elements",
  "list_tabs",
  "get_active_tab",
  "open_tab",
  "switch_tab",
  "close_tab",
  "navigate",
  "snapshot",
  "page_text",
  "click",
  "hover",
  "fill",
  "type_text",
  "press_key",
  "scroll",
  "js",
  "screenshot",
  "observe_page",
  "mark",
  "clear_marks",
  "guide_step",
  "page_skim",
  "page_transform",
  "double_click",
  "arm_event",
  "wait_event",
  "disarm_event",
  "consume_events",
  "accept_dialog",
  "dismiss_dialog",
  "dialog_info",
  "download_url",
  "select_option",
  "upload_file",
  "field_history",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface UploadFilePayload { name: string; type: string; text?: string; base64?: string }

export interface AnchorSource {
  tag?: string | null;
  role?: string | null;
  type?: string | null;
  name?: string | null;
  id?: string | null;
  placeholder?: string | null;
  ariaLabel?: string | null;
  label?: string | null;
  text?: string | null;
  title?: string | null;
  alt?: string | null;
  ancestorText?: string | null;
  autocomplete?: string | null;
}

export interface DownloadReceipt {
  capturedFile?: { dataBase64: string; mimeType: string };
  attachment?: { id: string; name: string; truncated?: true };
  attachmentError?: string;
  downloadId: string;
  tabId: number;
  url: string;
  suggestedFilename: string;
  filename?: string;
  failure: string | null;
  completed: boolean;
  cancelled: boolean;
  bytes?: number;
  danger?: string;
}

export type MarkActionId = "confirm" | "cancel";

export type MarkLabelSpot = "clear" | "over_media" | "over_content";

export interface MarkAction {
  id: MarkActionId;
  label: string;
}

export interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
  windowId: number;
  working: boolean;
}

export type PageReadinessValue = "interactive" | "complete" | "timeout" | "download" | "error_page";

export interface NavigationDownload {
  filename: string;
  state: "in_progress" | "interrupted" | "complete";
  bytes?: number;
  error?: string;
  danger?: string;
}

export interface SwitchTabVerification {
  verified: boolean;
  activeTabId?: number;
  windowId?: number;
  windowFocused?: boolean;
  workingTabId?: number | null;
}

export interface ToolContract {
  page_translation: { params: import('./page-translation.js').TranslationCommand; data: import('./page-translation.js').TranslationReceipt };
  fetch: {
    params: { url: string; method?: "GET" | "POST"; headers?: Record<string, string>; body?: string; savePath?: string; pages?: { from: number; to: number; step?: number } };
    data: { url: string; status: number; ok: boolean; contentType: string; bytes: number; truncated: boolean; text: string; readBytes?: number; totalBytes?: number | null; stoppedReason?: "complete" | "limit" | "deadline" | "abort"; timingsMs?: { confirmation: number; dispatch: number; response: number; body: number } };
  };
  network: {
    params: { tabId?: number; urlContains?: string; types?: string[] | "all"; limit?: number; clear?: boolean };
    data: {
      text: string;
      tabId: number;
      total: number;
      matched: number;
      shown: number;
      dropped: number;
      inFlight: number;
      excludedInFlight: number;
      lastActivityAt: number;
      generation: number;
      integrity: "none" | "ok" | "late" | "detached" | "gap" | "restart";
      attached: boolean;
    };
  };
  video_captions: { params: { tabId?: number }; data: { text: string; tabId: number; tracks: number; lists: number; loginRequired?: boolean; sourceUrl?: string; videoId?: string | null; title?: string; part?: { index: number; title: string; count: number } | null; identityVerified?: boolean; captionTracks?: Array<{ source: string; lang: string; label: string; auto: boolean; url?: string; cues?: number | null }> } };
  video_keyframes: {
    params: {
      tabId?: number;
      target?: string;
      startSec?: number;
      endSec?: number;
      count?: number;
    };
    data: {
      tabId: number;
      url: string;
      title: string;
      videoCount: number;
      currentTime: number;
      duration: number | null;
      paused: boolean;
      videoWidth: number;
      videoHeight: number;
      range: { startSec: number; endSec: number };
      timestamps: number[];
      grid: { cols: number; rows: number; tileWidth: number; tileHeight: number };
      imageBase64?: string;
      mediaType?: "image/jpeg" | "image/webp";
      width?: number;
      height?: number;
      tainted?: true;
      degradedReason?: string;
      note?: string;
    };
  };
  tab_ownership: { params: { action: "inspect" | "claim"; tabId?: number; expectedConversationId?: string | null; orActive?: boolean; overrideUserHold?: boolean }; data: { tabId?: number; owned?: boolean; conversationId?: string | null; foreign?: boolean; members?: string[] } };
  read_element: {
    params: import("./automatic-read.js").ReviewOptions & { tabId?: number; target: string; any?: true; readback?: {documentId:string;deadline:number;nodeIdentity?: {kind:'ax';backendNodeId:number}};  copyRead?: {documentId:string;deadline:number;nodeIdentity:{kind:'ax';backendNodeId:number}} } & import('./element-state.js').ElementReadOptions;
    data: { tabId: number; target: string; tagName: string; persistentTarget?: string; url?: string; text?: string; value?: string; scopeLabels?:string[]; documentId?: string; nodeIdentity?: {kind:'ax';backendNodeId:number}; anchorSource?: AnchorSource;  fullText?: string;  truncated?: boolean; coversDocument?: true; inputRange?: import('./page-readout.js').InputRange & { problem?: import('./page-readout.js').RangeProblem };  properties?: Partial<Record<import('./element-state.js').ElementProperty, import('./element-state.js').ElementValue | null>>;  note?: string; check?: { matched: true; property: import('./element-state.js').ElementProperty; elapsedMs: number } };
  };
  read_elements: {
    params: { tabId?: number; selector: string; limit?: number };
    data: {
      tabId: number; documentId?: string; selector: string;
      total: number; truncated: boolean;
      elements: Array<{
        index: number; tagName: string; text: string; visible: boolean;
        target?: string;
        rect: { x: number; y: number; width: number; height: number };
        style: { backgroundColor: string; color: string; outline: string; border: string; textDecoration: string; fontWeight: string };
        scopeLabels?: string[];
        src?: string;
        frameTitle?: string;
        crossOrigin?: boolean;
      }>;
    };
  };
  list_tabs: { params: Record<string, never>; data: { tabs: TabInfo[] } };
  field_history: { params: Record<string, never>; data: { fields: WrittenField[] } };
  get_active_tab: { params: Record<string, never>; data: { tab: TabInfo | null } };
  open_tab: { params: { url?: string }; data: { tabId: number; url: string; title: string; readiness?: PageReadinessValue; waitMs?:number; quietMs?:number; retryMs?:number; documentId?:string; download?: NavigationDownload; note?: string;  retry?: string;  tabClosed?: true } };
  switch_tab: { params: { tabId: number;  show?: boolean }; data: { tabId: number; verification?: SwitchTabVerification } };
  close_tab: { params: { tabId?: number }; data: { closed: true; tabId?: number } };
  navigate: { params: { tabId?: number; url: string; timeout?: number; inPlace?: boolean; operationOrigin?: string }; data: { url: string; title: string; readiness?: PageReadinessValue; waitMs?:number; quietMs?:number; retryMs?:number; documentId?:string; download?: NavigationDownload; note?: string;  retry?: string;  workingTabId?: number } };
  snapshot: { params: import("./automatic-read.js").ReviewOptions & { reviewSourceUrl?: string; tabId?: number; scope?: "full_page" | "viewport"; voiceGrid?:{row:number;column:number}; includeTextEvidence?: boolean }; data: { text: string; tabId: number; documentId?:string; textEvidence?:import("./page-text-evidence.js").PageTextEvidence; url?:string; translation?:import("./page-translation.js").TranslationDisplayState|null;marks?:import("./host-marks.js").HostDrawnMark[];observation?:import('./browser-decision.js').BrowserObservation } };
  page_text: { params: { reviewMemoTextRows?:number; reviewSourceUrl?: string; tabId?: number; max?: number; siteView?: "preview" | import("./site-collections.js").CollectionRead; pick?: import("./site-collections.js").ReadOptions }; data: { reviewScope?:"text"; siteView?: import("./site-views.js").SiteView; sitePreview?: string; documentId?:string; text: string; totalChars: number; tabId: number; url?: string; title?: string; links?: Array<{ text: string; href: string }>; source?: "dom" | "pdf" | "site-fetcher" } };
  click: {
    params: {
      tabId?: number;
      target?: string;
      point?: [number, number];
      position?: import('./pointer-input.js').ElementPosition;
      button?: import('./pointer-input.js').MouseButton;
      clickCount?: number;
      force?: boolean;
      label?: string;
      awaitPage?: boolean;
    };
    data: { clicked: true; effect?: import('./effect.js').EffectReport;  appeared?: import('./effect.js').PageAppeared; newTab?: { tabId: number; url?: string }; untakenTab?: { tabId: number; url?: string }; dialog?: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string };  sendConfirmed?: true; timing?: Record<string, number>; page?: ToolContract["snapshot"]["data"] };
  };
  double_click: {
    params: {
      tabId?: number;
      target?: string;
      point?: [number, number];
      position?: import('./pointer-input.js').ElementPosition;
      button?: import('./pointer-input.js').MouseButton;
      force?: boolean;
      label?: string;
      awaitPage?: boolean;
    };
    data: { doubleClicked: true; effect?: import('./effect.js').EffectReport; appeared?: import('./effect.js').PageAppeared; newTab?: { tabId: number; url?: string }; untakenTab?: { tabId: number; url?: string }; dialog?: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } } | { doubleClicked: false; dialog: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } };
  };
  arm_event: {
    params: {
      tabId?: number;
      type: "popup" | "download" | "filechooser";
      timeoutMs?: number;
    };
    data: { token: string; type: "popup" | "download" | "filechooser"; tabId: number; timeoutMs: number };
  };
  wait_event: {
    params: { token: string; timeoutMs?: number };
    data: {
      token: string;
      type: "popup" | "download" | "filechooser";
      tabId: number;
      popup?: { tabId: number; url?: string; targetId?: string; label: string };
      download?: {
        downloadId: string;
        url: string;
        suggestedFilename: string;
        tabId: number;
        failure: string | null;
        completed: boolean;
        filename?: string;
        bytes?: number;
        danger?: string;
        capturedFile?: { dataBase64: string; mimeType: string };
        attachment?: { id: string; name: string; truncated?: true };
        attachmentError?: string;
      };
      fileChooser?: { chooserId: string; multiple: boolean; backendNodeId: number };
    };
  };
  disarm_event: {
    params: { token: string };
    data: { disarmed: true; token: string; status: string };
  };
  consume_events: {
    params: { tabId?: number; clear?: boolean };
    data: { tabId: number; events: Array<{ kind: string; at: number; payload: Record<string, unknown> }> };
  };
  accept_dialog: {
    params: { tabId?: number; promptText?: string };
    data: { accepted: boolean; dialog?: { type: string; message: string; tabId: number; url?: string } };
  };
  dismiss_dialog: {
    params: { tabId?: number };
    data: { dismissed: boolean; dialog?: { type: string; message: string; tabId: number; url?: string } };
  };
  dialog_info: {
    params: { tabId?: number };
    data: { dialog: null | { type: string; message: string; tabId: number; url?: string; defaultPrompt?: string } };
  };
  download_url: {
    params: { url: string; filename?: string; timeoutMs?: number; tabId?: number };
    data: DownloadReceipt;
  };
  hover: {
    params: { tabId?: number; target?: string; point?: [number, number]; label?: string };
    data: { hovered: true };
  };
  fill: { params: { tabId?: number; target: string;  value?: string;  replace?: string;  from?: FillSource;  copyRange?: CopyTextRange;  submit?: boolean;  blur?: boolean;  expectedDocumentId?: string; expectedBackendNodeId?: number;  memory?: { id: string; text: string; createdAt: number } }; data: { filled: true;  copyProof?: import('./copied-field.js').CopiedFieldProof; appeared?: import('./effect.js').PageAppeared;  typing?: "failed";  submit?: { refused: string } | { uncertain: string } | { pressed: true; singleLineInput?: true; effect?: import('./effect.js').EffectReport; appeared?: import('./effect.js').PageAppeared; dialog?: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } } | { pressed: false; dialog: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } };  rangeIssue?: import('./page-readout.js').RangeIssue;  readback?: FieldReadback;  source?: { chars: number; head: string; tail: string; early?: true };  refound?: true } };
  select_option: {
    params: {
      tabId?: number;
      target: string;
      values: string | { value?: string; label?: string; index?: number } | Array<string | { value?: string; label?: string; index?: number }> | null;
      expectedDocumentId?: string;
      expectedBackendNodeId?: number;
    };
    data: { selected: string[]; labels: string[];  refound?: true; appeared?: import('./effect.js').PageAppeared };
  };
  upload_file: {
    params: { tabId?: number; target?: string; files: UploadFilePayload[] };
    data: { files: Array<{ name: string; size: number; type: string }> };
  };
  type_text: { params: { tabId?: number; text: string; }; data: { typed: true;  readback?: FieldReadback } };
  press_key: { params: { tabId?: number; key: string; }; data: { pressed: true; effect?: import('./effect.js').EffectReport; appeared?: import('./effect.js').PageAppeared;  singleLineInput?: true; dialog?: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } } | { pressed: false; dialog: { type: "alert" | "confirm" | "prompt" | "beforeunload"; message: string; defaultPrompt?: string } } };
  scroll: { params: { tabId?: number; dy?: number; toBottom?: boolean }; data: { atBottom: boolean } };
  js: { params: { tabId?: number; code: string }; data: { value: unknown; note?: string } };
  observe_page: {params:{token:string;mode?:'text'|'image'};data:unknown};
  screenshot: {
    params: {
      tabId?: number;
      fullPage?: boolean;
      clip?: { x: number; y: number; width: number; height: number; scale?: number };
      scale?: "css" | "raw";
      keepMarks?: boolean;
    };
    data: {
      imageBase64: string;
      mediaType: "image/png";
      width: number;
      height: number;
      pixelWidth: number;
      pixelHeight: number;
      cssWidth: number;
      cssHeight: number;
      devicePixelRatio: number;
      tabId: number;
      url: string;
      title: string;
      capturedAt: number;
      source: "cdp" | "visible-tab";
      fullPage?: boolean;
      clip?: { x: number; y: number; width: number; height: number; scale?: number };
      scale?: "css" | "raw";
      documentId?: string;
      coordinates?: {
        origin: { x: number; y: number };
        scroll: { x: number; y: number };
        viewport: { width: number; height: number };
        pixelsPerCssPixel: number;
        space: "document";
      } | null;
    };
  };
  mark: { params: { tabId?: number; target?: string; through?: string; label?: string; actions?: MarkAction[]; text?: string[] }; data: { marked: true; label?: MarkLabelSpot; counts?: Array<{ text: string; count: number }> } };
  clear_marks: { params: {tabId?: number}; data: { cleared: true } };
  guide_step: { params: { tabId?: number; target: string; say: string; step: number }; data: GuideStepResult };
  page_skim: { params: { tabId?: number; points?: Array<{ id: string; quote: string; note: string }>; clear?: boolean }; data: { ok: boolean; matched?: number; missed?: string[]; placement?: import("./page-assist.js").SkimPlacement; cleared?: boolean } };
  page_transform: { params: { tabId?: number; actions?: Array<{ type: "enhance_table" | "hide_elements" | "collapse_elements"; selector: string; text?: string; label?: string }>; restore?: boolean }; data: { ok: boolean; affected?: number; report?: string[]; count?: number; restored?: number } };
}

export interface GuideWait { step: number; say: string; state: "waiting" | "no_change";  target?: string }

export interface GuideStepResult {
  outcome: "done" | "handoff";
  misses: number;
  noChangeClicks: number;
  changed?: "dom" | "url" | "document" | "input" | "select" | "new_tab";
  after?: string;
}

export interface SkillOperationSummary { id: string; name: string; purpose: string; site: string; inputSchema: JsonSchema; inputs?: DemonstrationInput[] }

function isSkillOperationSummary(value: unknown): value is SkillOperationSummary {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;

  return validMemoryId(item.id) && isShortText(item.name) && isShortText(item.purpose) && isShortText(item.site) && isJsonSchema(item.inputSchema, true)
    && (item.inputs === undefined || Array.isArray(item.inputs) && item.inputs.length <= 24 && item.inputs.every(field => isJsonObject(field) && typeof field.key === "string" && /^p[0-9]+$/.test(field.key) && isDemonstrationLabel(field.label)));
}

function isShortText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000;
}

function isModelConnectionTarget(value: unknown): value is ModelConnectionTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  if (typeof target.provider !== "string" || !target.provider || target.provider.length > 200 || typeof target.modelId !== "string" || !target.modelId || target.modelId.length > 300) return false;
  if (target.provider !== "custom") return target.baseUrl === undefined;
  if (typeof target.baseUrl !== "string" || target.baseUrl.length > 2048) return false;
  try { return ["http:", "https:"].includes(new URL(target.baseUrl).protocol); } catch { return false; }
}

type ClientOf<T extends ClientMessage["type"]> = Extract<ClientMessage, { type: T }>;

const SELF_CHECKED_CLIENT = {
  reading_request: isReadingClientMessage,
  reading_cancel: isReadingClientMessage,
  reading_route: isReadingClientMessage,
  reading_kind: isReadingClientMessage,
  reading_import: isReadingClientMessage,
  nudge_request: isNudgeClientMessage,
  nudge_validate: isNudgeClientMessage,
  browse_habit_request: isBrowseHabitClientMessage,
  browse_habit_ask: isBrowseHabitClientMessage,
  page_point_request: (msg) => isPagePointClientMessage(msg),
  page_point_cancel: (msg) => isPagePointClientMessage(msg),
} satisfies { [T in ClientMessage["type"]]?: (msg: ClientOf<T>) => boolean };

type MemoryClientType = Extract<ClientMessage["type"], `memory_${string}`>;

const MEMORY_CLIENT_CHECKS: { [T in MemoryClientType]: (msg: ClientOf<T>) => boolean } = {
  memory_list: () => true,
  memory_unforget: (msg) => Array.isArray(msg.entries) && msg.entries.length > 0 && msg.entries.length <= 100 && msg.entries.every(isMemoryEntry),
  memory_site: (msg) => typeof msg.hostname === "string" && normalizeMemoryHostname(msg.hostname) === msg.hostname && typeof msg.off === "boolean" && validMemoryId(msg.id) && validMemoryVersion(msg.expectedVersion),
  memory_ask_answer: (msg) => validMemoryId(msg.askId) && (msg.answer === "remember" || msg.answer === "once") && (msg.text === undefined || (typeof msg.text === "string" && msg.text.length <= MEMORY_TEXT_MAX)),
  memory_update: (msg) => validMemoryId(msg.id) && validMemoryVersion(msg.expectedVersion) && validMemoryText(msg.text) && isMemoryScope(msg.scope),
  memory_forget: (msg) => validMemoryId(msg.id) && validMemoryVersion(msg.expectedVersion),
  memory_restore: (msg) => validMemoryId(msg.id) && validMemoryVersion(msg.expectedVersion),
};

function validUserTurnMessage(msg: ClientOf<"user_message" | "steer">): boolean {
  if (msg.context !== undefined && !isPageContext(msg.context)) return false;
  if (msg.spoken !== undefined && msg.spoken !== true) return false;
  if (msg.attachments !== undefined && (!Array.isArray(msg.attachments) || !msg.attachments.every(isAttachment))) return false;

  return true;
}

const CLIENT_CHECKS: { [T in Exclude<ClientMessage["type"], MemoryClientType | keyof typeof SELF_CHECKED_CLIENT>]: (msg: ClientOf<T>) => boolean } = {
  hello: (msg) => typeof msg.token === "string",
  warm_up: () => true,
  tool_result: (msg) => typeof msg.id === "string" && typeof msg.ok === "boolean" && (msg.tabActivity === undefined || isLiveTabActivityPayload(msg.tabActivity)),
  tab_activity: (msg) => typeof msg.tabId === "number" && Number.isSafeInteger(msg.tabId) && msg.tabId >= 0 && isLiveTabActivityPayload(msg.activity) && msg.activity.tabId === msg.tabId,
  tool_waiting_user: (msg) => typeof msg.id === "string" && typeof msg.waiting === "boolean" && validSendConfirm(msg.send),
  conversation_create: (msg) => (msg.reading === undefined || isReadingTranscript(msg.reading)) && validRequestId(msg.requestId) && (msg.title === undefined || (typeof msg.title === "string" && msg.title.length <= CONVERSATION_TITLE_MAX)),
  conversation_rename: (msg) => validConversationId(msg.conversationId) && typeof msg.title === "string" && msg.title.length <= CONVERSATION_TITLE_MAX,
  conversation_delete: (msg) => validConversationId(msg.conversationId),
  voice: (msg) => {
    if (!isVoiceClientMessage(msg)) return false;
    if ((msg.command.kind === "commit" || msg.command.kind === "input_context") && msg.command.input !== undefined) {
      const input = msg.command.input;
      if (input?.observation !== undefined && (!input.observation || !validRequestId(input.observation.token) || !Number.isSafeInteger(input.observation.tabId))) return false;
      if (!input || typeof input !== "object" || Array.isArray(input) || (input.context !== undefined && !isPageContext(input.context)) || (input.attachments !== undefined && (!Array.isArray(input.attachments) || !input.attachments.every(isAttachment)))) return false;
    }

    return true;
  },
  task_action: (msg) => {
    const r = msg.request;

    return isTaskActionRequest(r) && r.conversationId === msg.conversationId
      && (r.context === undefined || isPageContext(r.context))
      && (r.pages === undefined || (Array.isArray(r.pages) && r.pages.length <= 8 && r.pages.every(isPageContext)))
      && (r.attachments === undefined || (Array.isArray(r.attachments) && r.attachments.every(isAttachment)));
  },
  follow_up_action: msg => taskId(msg.conversationId) && taskId(msg.ticket) && (msg.action === "cancel" || msg.action === "continue"),
  task_view_query: (msg) => validRequestId(msg.requestId),
  task_control_result: (msg) => validRequestId(msg.requestId) && taskId(msg.runId) && ["pause", "resume", "abort"].includes(msg.action) && typeof msg.ok === "boolean"
    && (msg.reason === undefined || (typeof msg.reason === "string" && msg.reason.length <= 1000)) && (msg.uncertain === undefined || typeof msg.uncertain === "boolean") && (msg.partial === undefined || typeof msg.partial === "boolean"),
  abort: (msg) => msg.taskRequestId === undefined || validRequestId(msg.taskRequestId),
  takeover: (msg) => {
    if (msg.taskRequestId !== undefined && !validRequestId(msg.taskRequestId)) return false;
    if (!validRequestId(msg.requestId)) return false;
    if (msg.members !== undefined) {
      if (!Array.isArray(msg.members) || msg.members.length === 0 || !msg.members.every(isTeamFrozenMember)) return false;
      if (msg.groupId !== undefined && (typeof msg.groupId !== "string" || !msg.groupId || msg.groupId.length > 64)) return false;
      if (msg.generation !== undefined && (typeof msg.generation !== "number" || !Number.isFinite(msg.generation))) return false;
    }

    return true;
  },
  handback: (msg) => {
    if (msg.taskRequestId !== undefined && !validRequestId(msg.taskRequestId)) return false;
    if (!validRequestId(msg.requestId)) return false;
    const members = msg.members;
    if (members !== undefined) return Array.isArray(members) && members.length > 0 && members.every(isTeamMemberHandback);

    return isPageContext(msg.context) && typeof msg.snapshot === "string";
  },
  task_history_list: (msg) => validRequestId(msg.requestId),
  skill_operations_list: (msg) => validRequestId(msg.requestId),
  site_note_delete: (msg) => validRequestId(msg.requestId) && typeof msg.host === "string" && normalizeMemoryHostname(msg.host) === msg.host && typeof msg.text === "string" && msg.text.length > 0 && msg.text.length <= 200 && typeof msg.runId === "string" && msg.runId.length > 0 && msg.runId.length <= 200,
  site_note_list: (msg) => validRequestId(msg.requestId),
  experience_answer: (msg) => validRequestId(msg.requestId) && isExperienceId(msg.id) && typeof msg.keep === "boolean",
  skill_operation_rename: msg => validRequestId(msg.requestId) && validMemoryId(msg.id) && isDemonstrationLabel(msg.name, 80),
  skill_demonstration: msg => {
    if (!validRequestId(msg.requestId)) return false;
    if (msg.action === "learn") return isWebDemonstration(msg.demonstration) && Number.isSafeInteger(msg.tabId) && msg.tabId >= 0;
    if (msg.action === "edit") return validMemoryId(msg.id) && Number.isSafeInteger(msg.tabId) && msg.tabId >= 0;
    if (msg.action === "retarget") return validMemoryId(msg.draftId) && Number.isSafeInteger(msg.index) && msg.index >= 0 && isDemonstratedStep(msg.step);
    if (msg.action === "trial") return validMemoryId(msg.draftId) && isJsonObject(msg.input) && JSON.stringify(msg.input).length <= 16_384;

    return msg.action === "save" && validMemoryId(msg.draftId) && isDemonstrationLabel(msg.name, 80);
  },
  skill_operation_delete: (msg) => validRequestId(msg.requestId) && validMemoryId(msg.id),
  skill_operation_run: (msg) => validRequestId(msg.requestId) && validMemoryId(msg.id) && isJsonObject(msg.input) && JSON.stringify(msg.input).length <= 16_384
    && (msg.tabId === undefined || (Number.isSafeInteger(msg.tabId) && msg.tabId >= 0)),
  task_history_forget: (msg) => validRequestId(msg.requestId) && (msg.id === null || validMemoryId(msg.id)),
  task_history_site: (msg) => validRequestId(msg.requestId) && validMemoryId(msg.id) && typeof msg.hostname === "string" && normalizeMemoryHostname(msg.hostname) === msg.hostname && typeof msg.off === "boolean",
  task_history_restore: (msg) => validRequestId(msg.requestId) && isTaskHistoryEntry(msg.task),
  conversation_list: (msg) => msg.requestId === undefined || validRequestId(msg.requestId),
  conversations_clear: (msg) => validRequestId(msg.requestId),
  conversation_replace_history: msg => validRequestId(msg.requestId) && validConversationId(msg.conversationId)
    && (msg.windowStart === undefined || (!!msg.windowStart && typeof msg.windowStart.text === "string"
      && (msg.windowStart.role === "user" || msg.windowStart.role === "assistant")
      && Number.isSafeInteger(msg.windowStart.fromEnd) && msg.windowStart.fromEnd > 0))
    && Array.isArray(msg.turns) && msg.turns.every(turn => turn && typeof turn.text === "string"
      && (turn.timestamp === undefined || Number.isSafeInteger(turn.timestamp)) && (
      turn.role === "assistant" || (turn.role === "user" && (turn.context === undefined || isPageContext(turn.context))
        && (turn.attachments === undefined || (Array.isArray(turn.attachments) && turn.attachments.every(isAttachment))))
    )),
  set_model: (msg) => typeof msg.model === "string" && Boolean(msg.model),
  set_thinking: (msg) => typeof msg.model === "string" && msg.model.includes("/") && msg.model.length <= 240 && (msg.level === null || isThinkingLevel(msg.level)) && (msg.restore === undefined || msg.restore === true),
  retry_after_error: (msg) => (msg.auto === undefined || msg.auto === true) && (msg.target === undefined || (isModelConnectionTarget(msg.target) && validRequestId(msg.expectedRunId) && validRequestId(msg.keySaveRequestId))) && (msg.expectedRunId === undefined || validRequestId(msg.expectedRunId)),
  model_key_test: (msg) => validRequestId(msg.requestId) && typeof msg.key === "string" && Boolean(msg.key.trim()) && msg.key.length <= 4096 && isModelConnectionTarget(msg.target) && validRequestId(msg.expectedRunId),
  model_key_save: (msg) => validRequestId(msg.requestId) && typeof msg.key === "string" && Boolean(msg.key.trim()) && msg.key.length <= 4096 && isModelConnectionTarget(msg.target) && validRequestId(msg.expectedRunId) && typeof msg.roles === "string" && msg.roles.length <= 8192 && typeof msg.connection === "string" && msg.connection.length <= 4096 && typeof msg.credentialHash === "string" && /^[a-f0-9]{64}$/.test(msg.credentialHash),
  model_key_cancel: (msg) => validRequestId(msg.requestId),
  user_message: validUserTurnMessage,
  steer: validUserTurnMessage,
  page_translate: (msg) => msg.context === undefined || isPageContext(msg.context),
};

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

function hasSafeObjectGraph(value: unknown, seen = new Set<object>(), budget = { remaining: 200_000 }): boolean {
  if (budget.remaining <= 0) return false;
  budget.remaining -= 1;

  if (value === null || value === undefined || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;

  if (typeof value !== "object") return false;

  if (seen.has(value)) return false;
  const isArr = Array.isArray(value);

  if (!isArr && !isPlainObject(value)) return false;
  seen.add(value);

  for (const key of Object.getOwnPropertyNames(value)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) {
      seen.delete(value);

      return false;
    }

    const desc = Object.getOwnPropertyDescriptor(value, key);

    if (!desc || !("value" in desc) || !hasSafeObjectGraph(desc.value, seen, budget)) {
      seen.delete(value);

      return false;
    }
  }

  seen.delete(value);

  return true;
}

function decodeMessageInput(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    raw = JSON.parse(raw);
  }

  if (!isPlainObject(raw) || !hasSafeObjectGraph(raw)) return null;

  return raw;
}

export function parseClientMessage(raw: unknown): ClientMessage | null {
  try {
    const msg = decodeMessageInput(raw) as ClientMessage | null;

    if (!msg || typeof msg.type !== "string" || UNSAFE_OBJECT_KEYS.has(msg.type)) return null;

    if (msg.conversationId !== undefined && !validConversationId(msg.conversationId)) return null;
    const self = checkFor(SELF_CHECKED_CLIENT, msg.type);

    if (self) return self(msg as never) ? msg : null;

    if (msg.type.startsWith("memory_")) {
      const mem = checkFor(MEMORY_CLIENT_CHECKS, msg.type);

      return mem && validRequestId((msg as { requestId?: unknown }).requestId) && mem(msg as never) ? msg : null;
    }

    return checkFor(CLIENT_CHECKS, msg.type)?.(msg as never) ? msg : null;
  } catch {
    return null;
  }
}

function isPageContext(v: unknown): v is PageContext {
  if (typeof v !== "object" || v === null) return false;
  const c = v as PageContext;

  if (typeof c.tabId !== "number" || typeof c.title !== "string" || typeof c.url !== "string") return false;

  if (c.documentId !== undefined && (typeof c.documentId !== "string" || !c.documentId || c.documentId.length > 128)) return false;
  if (c.previousTabId !== undefined && (!Number.isSafeInteger(c.previousTabId) || c.previousTabId < 1 || c.previousTabId === c.tabId)) return false;
  if (c.selection === undefined) return true;

  if (typeof c.selection !== "object" || c.selection === null) return false;
  const text = c.selection.text;

  return typeof text === "string" && text.length >= 1 && text.length <= 2000;
}

function isValidMemoryEntries(value: unknown): value is MemoryEntry[] {
  return Array.isArray(value) && value.every(isStoredMemoryEntry);
}

function mapUpgradedMemoryEntries(value: MemoryEntry[]): MemoryEntry[] {
  let changed = false;
  const next = value.map((entry) => {
    const upgraded = upgradeMemoryEntry(entry);

    if (upgraded !== entry) changed = true;

    return upgraded;
  });

  return changed ? next : value;
}

function isValidErrorModelConnection(c: ModelConnectionIdentity | undefined): boolean {
  if (!c) return false;

  return typeof c.provider === "string" && Boolean(c.provider) && c.provider.length <= 200
    && typeof c.modelId === "string" && Boolean(c.modelId) && c.modelId.length <= 300
    && validRequestId(c.runId)
    && (c.endpointHash === undefined || (typeof c.endpointHash === "string" && /^[a-f0-9]{64}$/.test(c.endpointHash)))
    && (c.provider !== "custom" || Boolean(c.endpointHash));
}

function normalizeParsedServerMessage(msg: ServerMessage): ServerMessage {
  if (msg.type === "memory_result") {
    const entries = msg.entries !== undefined ? mapUpgradedMemoryEntries(msg.entries) : undefined;
    const entry = msg.entry !== undefined ? upgradeMemoryEntry(msg.entry) : undefined;

    if (entries === msg.entries && entry === msg.entry) return msg;

    return { ...msg, ...(entries !== undefined ? { entries } : {}), ...(entry !== undefined ? { entry } : {}) };
  }

  if (msg.type !== "agent_event" || !msg.event || typeof msg.event !== "object") return msg;

  if (msg.event.kind === "memory") {
    const entries = mapUpgradedMemoryEntries(msg.event.entries);
    const replaced = msg.event.replaced !== undefined ? mapUpgradedMemoryEntries(msg.event.replaced) : undefined;

    if (entries === msg.event.entries && replaced === msg.event.replaced) return msg;

    return { ...msg, event: { ...msg.event, entries, ...(replaced !== undefined ? { replaced } : {}) } };
  }

  if (msg.event.kind === "error" && msg.event.modelConnection !== undefined && !isValidErrorModelConnection(msg.event.modelConnection)) {
    const { modelConnection: _dropped, ...rest } = msg.event;

    return { ...msg, event: rest };
  }

  return msg;
}

type ServerOf<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
type AgentEventMessage = ServerOf<"agent_event">;
type AgentEventOf<K extends AgentEventMessage["event"]["kind"]> = AgentEventMessage & { event: Extract<AgentEventMessage["event"], { kind: K }> };

// WHY: 这几种消息自己把关，历来不走通用的 sessionId 检查；并入下面的表会改变它们的接收范围。
const SELF_CHECKED_SERVER = {
  reading_event: (msg: ServerOf<"reading_event">) => isReadingEvent(msg),
  reading_route_result: (msg: ServerOf<"reading_route_result">) => isReadingRouteResult(msg),
  reading_kind_result: (msg: ServerOf<"reading_kind_result">) => isReadingKindResult(msg),
  browse_habit_result: (msg: ServerOf<"browse_habit_result">) => isBrowseHabitResult(msg),
  page_point_event: (msg: ServerOf<"page_point_event">) => isPagePointEvent(msg),
  task_control: (msg: ServerOf<"task_control">) => validRequestId(msg.requestId)&&taskId(msg.runId)&&['pause','resume','abort'].includes(msg.action)&&(msg.scope===undefined||msg.scope==='task'||msg.scope==='page')&&(msg.tabId===undefined||Number.isSafeInteger(msg.tabId)&&msg.tabId>0)&&(msg.ask===undefined||typeof msg.ask==='string'&&msg.ask.length<=200)&&(msg.targets===undefined||Array.isArray(msg.targets)&&msg.targets.length<=6&&msg.targets.every(t=>typeof t==='string'&&t.length<=200)),
  task_control_ack: (msg: ServerOf<"task_control_ack">) => validRequestId(msg.requestId)&&msg.action==='abort'&&typeof msg.ok==='boolean',
  voice: (msg: ServerOf<"voice">) => isVoiceServerMessage(msg),
  nudge_result: (msg: ServerOf<"nudge_result">) => isNudgeResult(msg),
  nudge_validation: (msg: ServerOf<"nudge_validation">) => isNudgeResult(msg),
} satisfies { [T in ServerMessage["type"]]?: (msg: ServerOf<T>) => boolean };

const AGENT_EVENT_CHECKS: { [K in AgentEventMessage["event"]["kind"]]: (msg: AgentEventOf<K>) => boolean } = {
  notice: (msg) => {
    if(msg.event.plan!==undefined){
      const p=msg.event.plan;

      if(!p||!validRequestId(p.id)||p.conversationId!==msg.conversationId||!Number.isFinite(p.updatedAt)||!Array.isArray(p.steps)||p.steps.length<1||p.steps.length>3||!p.steps.every(s=>s&&typeof s.action==='string'&&typeof s.text==='string'&&s.text.length<=12000&&validConversationId(s.targetId)&&(s.targetTitle===undefined||typeof s.targetTitle==='string'&&s.targetTitle.length<=120)&&['pending','complete','unexecuted'].includes(s.status)&&(s.receipt===undefined||isTaskReceipt(s.receipt)&&s.receipt.conversationId===s.targetId)))return false;
    }

    if (msg.event.receipt !== undefined
      && (!isTaskReceipt(msg.event.receipt) || (msg.event.receipt.conversationId !== msg.conversationId && msg.event.receipt.originConversationId !== msg.conversationId))) return false;

    if (msg.event.receipt?.newConversationRequest) {
      const input = msg.event.receipt.newConversationRequest;

      if (input.context !== undefined && !isPageContext(input.context)) return false;

      if (input.attachments !== undefined && (!Array.isArray(input.attachments) || !input.attachments.every(isAttachment))) return false;
    }

    return true;
  },
  context_usage: (msg) => {
      const { used, window, model } = msg.event;

      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(window) || window <= 0 || typeof model !== "string" || !model || model.length > 200) return false;

    return true;
  },
  user_delivery: (msg) => {
      if (!isUserDelivery(msg.event.delivery)) return false;

      if (msg.conversationId === undefined || msg.event.delivery.conversationId !== msg.conversationId) return false;

    return true;
  },
  user_delivery_stream: (msg) => {
      const s = msg.event.stream;

      if (!msg.conversationId || !s || !validRequestId(s.id) || (s.runId !== null && !validRequestId(s.runId))
        || !['ack','finding','reply'].includes(s.kind) || !['streaming','cancelled'].includes(s.phase)
        || typeof s.text !== 'string' || s.text.length > 2000) return false;

    return true;
  },
  execution_feedback: (msg) => isExecutionFeedback(msg.event.feedback),
  memory_ask: (msg) => {
      const event = msg.event;

      if (!validMemoryId(event.askId) || !validMemoryText(event.rule) || !isMemoryScope(event.scope)) return false;

      if (event.replaces !== undefined && (!event.replaces || !validMemoryId(event.replaces.id) || !validMemoryText(event.replaces.text))) return false;

      if (event.hostname !== undefined && (typeof event.hostname !== "string" || normalizeMemoryHostname(event.hostname) !== event.hostname)) return false;

      if (event.outcome !== undefined && !["remembered", "already", "once", "closed"].includes(event.outcome)) return false;

      if (event.habit !== undefined && event.habit !== true) return false;

      if (event.evidence !== undefined && !(Array.isArray(event.evidence) && event.evidence.length <= 14 && event.evidence.every(line => typeof line === "string" && line.length <= 300))) return false;

      if (event.learned !== undefined && (!isMemoryEntry(event.learned) || event.learned.kind !== "method" || event.learned.status !== "active")) return false;

    return true;
  },
  experience_ask: ({ event }) => isExperienceId(event.id) && isShortText(event.site) && isExperienceText(event.problem, PROBLEM_MAX) && isExperienceText(event.fix, FIX_MAX) && (event.outcome === undefined || event.outcome === "kept" || event.outcome === "declined") && (event.answerId === undefined || typeof event.answerId === "string"),
  memory: (msg) => {
      const event = msg.event;

      if (!["saved", "used", "updated", "forgotten"].includes(event.action) || !isValidMemoryEntries(event.entries)) return false;

      if (event.message !== undefined && typeof event.message !== "string") return false;

      if (event.rev !== undefined && !(Number.isInteger(event.rev) && event.rev >= 0)) return false;

      if (event.tasks !== undefined && (!Array.isArray(event.tasks) || !event.tasks.every(isTaskHistoryEntry))) return false;

      if (event.hostname !== undefined && (typeof event.hostname !== "string" || normalizeMemoryHostname(event.hostname) !== event.hostname)) return false;

      if (event.replaced !== undefined && !isValidMemoryEntries(event.replaced)) return false;

    return true;
  },
  error: () => true,
  text_delta: (msg) => typeof msg.event.delta === "string",
  thinking_delta: (msg) => typeof msg.event.delta === "string",
  tool_start: (msg) => typeof msg.event.toolCallId === "string" && typeof msg.event.name === "string",
  tool_end: (msg) => typeof msg.event.toolCallId === "string" && typeof msg.event.name === "string" && typeof msg.event.isError === "boolean",
  tool_observation: (msg) => typeof msg.event.toolCallId === "string" && typeof msg.event.text === "string",
  tool_late_result: (msg) => typeof msg.event.toolCallId === "string" && typeof msg.event.ok === "boolean",
  send_confirm_wait: (msg) => typeof msg.event.waiting === "boolean" && validSendConfirm(msg.event.confirm),
  guide_wait: (msg) => typeof msg.event.waiting === "boolean",
  goal_check: (msg) => typeof msg.event.status === "string" && (msg.event.items === undefined || isGoalReview(msg.event.items)),
  artifact: (msg) => typeof msg.event.filename === "string"
    && ["saved", "deleted"].includes(msg.event.action)
    && (msg.event.bytes === undefined || (Number.isSafeInteger(msg.event.bytes) && msg.event.bytes >= 0))
    && (msg.event.chars === undefined || (Number.isSafeInteger(msg.event.chars) && msg.event.chars >= 0))
    && (msg.event.lines === undefined || (Number.isSafeInteger(msg.event.lines) && msg.event.lines >= 0))
    && (msg.event.thumbnail === undefined || (typeof msg.event.thumbnail === "string" && msg.event.thumbnail.length <= 32_768)),
  answer_sources: (msg) => Array.isArray(msg.event.sources),
  fact_check: (msg) => typeof msg.event.answer === "string" && Array.isArray(msg.event.problems),
  thinking_level: () => true,
  turn_start: () => true,
  turn_end: () => true,
  agent_start: () => true,
  agent_end: () => true,
  run_stopped: () => true,
};

const SERVER_CHECKS: { [T in Exclude<ServerMessage["type"], keyof typeof SELF_CHECKED_SERVER>]: (msg: ServerOf<T>) => boolean } = {
  agent_event: (msg) => checkFor(AGENT_EVENT_CHECKS, msg.event?.kind)?.(msg as never) ?? false,
  model_key_save_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean",
  model_key_test_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && (msg.ms === undefined || Number.isFinite(msg.ms)) && (msg.reason === undefined || isShortText(msg.reason)) && (msg.detail === undefined || isShortText(msg.detail)),
  experience_answer_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && (msg.error === undefined || isShortText(msg.error)),
  site_note_delete_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && (msg.error === undefined || isShortText(msg.error)),
  site_note_list_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && (msg.error === undefined || isShortText(msg.error)) && (msg.notes === undefined || Array.isArray(msg.notes) && msg.notes.length <= 1000 && msg.notes.every((n: unknown) => { const v = n as { host?: unknown; text?: unknown; runId?: unknown } | null; return !!v && typeof v.host === "string" && normalizeMemoryHostname(v.host) === v.host && typeof v.text === "string" && v.text.length > 0 && v.text.length <= 200 && typeof v.runId === "string" && v.runId.length > 0 && v.runId.length <= 200; })),
  skill_demonstration_result: msg => validRequestId(msg.requestId)
    && (msg.error === undefined || isShortText(msg.error))
    && (msg.draftId === undefined || validMemoryId(msg.draftId))
    && (msg.plan === undefined || isDemonstrationPlan(msg.plan))
    && (msg.result === undefined || isLearnedOperationResult(msg.result))
    && (msg.saved === undefined || msg.saved === true),
  skill_operation_run_result: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && (msg.result === undefined || isLearnedOperationResult(msg.result)) && (msg.error === undefined || isShortText(msg.error)) && (msg.ok ? !!msg.result : typeof msg.error === "string" && !!msg.error),
  status: (msg) => isAgentRunState(msg.state),
  task_view: (msg) => isTaskView(msg.view),
  conversation_list: (msg) => Array.isArray(msg.conversations) && msg.conversations.every(isConversationSummary),
  tool_call: (msg) => (!(msg.programId !== undefined && !validRequestId(msg.programId))) && (!(msg.programDeadline !== undefined && (!Number.isSafeInteger(msg.programDeadline) || msg.programDeadline < 0 || !msg.programId))),
  conversation_updated: (msg) => isConversationSummary(msg.conversation),
  conversation_deleted: (msg) => validConversationId(msg.conversationId) && Array.isArray(msg.conversations) && msg.conversations.every(isConversationSummary),
  conversation_created: (msg) => isConversationSummary(msg.conversation) && validRequestId(msg.requestId),
  conversations_cleared: (msg) => validRequestId(msg.requestId) && typeof msg.ok === "boolean" && Array.isArray(msg.conversations) && msg.conversations.every(isConversationSummary) && (msg.error === undefined || isShortText(msg.error)),
  skill_operations_result: (msg) => {
      if (!validRequestId(msg.requestId) || (msg.ok !== true && msg.ok !== false)) return false;

      if (msg.operations !== undefined && (!Array.isArray(msg.operations) || !msg.operations.every(isSkillOperationSummary))) return false;

      if (msg.error !== undefined && !isShortText(msg.error)) return false;

    return true;
  },
  task_history_result: (msg) => {
      if (!validRequestId(msg.requestId) || (msg.ok !== true && msg.ok !== false)) return false;

      if (msg.tasks !== undefined && (!Array.isArray(msg.tasks) || !msg.tasks.every(isTaskHistoryEntry))) return false;

      if (msg.error !== undefined && !isShortText(msg.error)) return false;

    return true;
  },
  memory_result: (msg) => {
      if (!validRequestId(msg.requestId) || typeof msg.ok !== "boolean" || !["list", "update", "forget", "restore", "ask", "site", "unforget"].includes(msg.action)) return false;

      if (msg.entries !== undefined && !isValidMemoryEntries(msg.entries)) return false;

      if (msg.entry !== undefined && !isStoredMemoryEntry(msg.entry)) return false;

      if (msg.deletedId !== undefined && !validMemoryId(msg.deletedId)) return false;

      if (msg.error !== undefined && typeof msg.error !== "string") return false;

      if (msg.rev !== undefined && !(Number.isInteger(msg.rev) && msg.rev >= 0)) return false;

      if (msg.alreadySaved !== undefined && (msg.alreadySaved !== true || msg.action !== "ask" || !msg.entry)) return false;

      if (msg.askClosed !== undefined && (msg.askClosed !== true || msg.action !== "ask" || msg.ok)) return false;

      if (msg.ok && ((msg.action === "list" && !msg.entries) || (msg.action === "update" && !msg.entry) || (msg.action === "forget" && !msg.deletedId) || (msg.action === "restore" && !msg.entries?.length) || (msg.action === "site" && !msg.entry) || (msg.action === "unforget" && !msg.entries?.length))) return false;

      if (!msg.ok && (typeof msg.error !== "string" || !msg.error)) return false;

    return true;
  },
  control_result: (msg) => {
      if (!validRequestId(msg.requestId)) return false;

      if (msg.action !== "takeover" && msg.action !== "handback") return false;

      if (typeof msg.ok !== "boolean" || !isAgentRunState(msg.state)) return false;

      if (msg.reason !== undefined && typeof msg.reason !== "string") return false;

      if (msg.team !== undefined && !isTeamView(msg.team)) return false;

    return true;
  },
  team_status: (msg) => msg.team === null || isTeamView(msg.team),
  tool_cancel: (msg) => typeof msg.id === "string" && msg.id.length > 0 && msg.id.length <= 128,
  hello_ok: (msg) => typeof msg.version === "number",
  model_info: (msg) => Array.isArray(msg.models),
};

function validServerEnvelope(msg: ServerMessage): boolean {
  if (msg.conversationId !== undefined && !validConversationId(msg.conversationId)) return false;

  if (msg.runId !== undefined && msg.runId !== null && !taskId(msg.runId)) return false;

  if(msg.epochs!==undefined&&(!msg.epochs||typeof msg.epochs!=='object'||Array.isArray(msg.epochs)||!Object.entries(msg.epochs).every(([id,n])=>validOptionalSessionId(id)&&Number.isSafeInteger(n)&&n>=0)))return false;

  return true;
}

// WHY: 类型名来自外部消息，"constructor" 这样的名字会从原型链查到函数，只能认表里自己的项。
function checkFor(table: object, key: unknown): ((msg: never) => boolean) | undefined {
  return typeof key === "string" && Object.hasOwn(table, key) ? (table as Record<string, (msg: never) => boolean>)[key] : undefined;
}

export function parseServerMessage(raw: unknown): ServerMessage | null {
  try {
    const msg = decodeMessageInput(raw) as ServerMessage | null;

    if (!msg || typeof msg.type !== "string" || UNSAFE_OBJECT_KEYS.has(msg.type) || !validServerEnvelope(msg)) return null;
    const self = checkFor(SELF_CHECKED_SERVER, msg.type);

    if (self) return self(msg as never) ? msg : null;

    if ("sessionId" in msg && !validOptionalSessionId((msg as { sessionId?: unknown }).sessionId)) return null;

    if (!checkFor(SERVER_CHECKS, msg.type)?.(msg as never)) return null;

    return normalizeParsedServerMessage(msg);
  } catch {
    return null;
  }
}

function validOptionalSessionId(value: unknown): boolean {
  if (value === undefined) return true;

  return typeof value === "string" && value.length > 0 && value.length <= 32;
}

function validRequestId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 96;
}


function isTeamMemberView(v: unknown): v is TeamMemberView {
  if (!isTeamFrozenMember(v)) return false;
  const m = v as TeamMemberView;

  return TEAM_MEMBER_PHASES.includes(m.phase) && (m.reason === undefined || typeof m.reason === "string") && (m.capturedAt === undefined || typeof m.capturedAt === "number");
}

export function isTeamView(v: unknown): v is TeamView {
  if (!v || typeof v !== "object") return false;
  const t = v as TeamView;

  if (typeof t.groupId !== "string" || !t.groupId || t.groupId.length > 64) return false;

  if (typeof t.generation !== "number" || !Number.isFinite(t.generation)) return false;

  if (!TEAM_PHASES.includes(t.phase)) return false;

  if (typeof t.capturedAt !== "number" || !Number.isFinite(t.capturedAt)) return false;

  if (!Array.isArray(t.members) || t.members.length === 0 && t.phase !== "aborted") return false;

  return t.members.every(isTeamMemberView);
}

function isTeamFrozenMember(v: unknown): v is TeamFrozenMember {
  if (!v || typeof v !== "object") return false;
  const m = v as TeamFrozenMember;

  if (typeof m.sessionId !== "string" || !m.sessionId || m.sessionId.length > 32) return false;

  if (m.role !== "lead" && m.role !== "worker") return false;

  if (m.tabId !== undefined && typeof m.tabId !== "number") return false;

  if (m.title !== undefined && typeof m.title !== "string") return false;

  if (m.url !== undefined && typeof m.url !== "string") return false;

  if (m.activity !== undefined && m.activity !== "running" && m.activity !== "waiting_tool" && m.activity !== "waiting_message") {
    return false;
  }

  return true;
}

function isTeamMemberHandback(v: unknown): v is TeamMemberHandback {
  if (!v || typeof v !== "object") return false;
  const m = v as TeamMemberHandback;

  if (typeof m.sessionId !== "string" || !m.sessionId || m.sessionId.length > 32) return false;

  if ("closed" in m && (m as { closed?: unknown }).closed === true) {
    const reason = (m as { reason?: unknown }).reason;

    if (reason !== undefined && typeof reason !== "string") return false;

    return true;
  }

  if ("snapshotFailed" in m && (m as { snapshotFailed?: unknown }).snapshotFailed === true) {
    const reason = (m as { reason?: unknown }).reason;

    if (reason !== undefined && typeof reason !== "string") return false;
    const ctx = (m as { context?: unknown }).context;

    if (ctx !== undefined && !isPageContext(ctx)) return false;

    return true;
  }

  const open = m as { context?: unknown; snapshot?: unknown; capturedAt?: unknown };

  if (!isPageContext(open.context)) return false;

  if (typeof open.snapshot !== "string") return false;

  if (open.capturedAt !== undefined && typeof open.capturedAt !== "number") return false;

  return true;
}

export function validConversationId(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value); }

export function isConversationSummary(value: unknown): value is ConversationSummary {
  if (!value || typeof value !== "object") return false;
  const item = value as ConversationSummary;

  return validConversationId(item.id) && typeof item.title === "string" && item.title.length <= CONVERSATION_TITLE_MAX &&
    Number.isFinite(item.createdAt) && Number.isFinite(item.updatedAt) && isAgentRunState(item.state) &&
    (item.mode === "act" || (item.mode as string) === "teach") && (item.model === undefined || typeof item.model === "string")
    && (item.runId === undefined || item.runId === null || taskId(item.runId))
    && (item.checkpoint === undefined || item.checkpoint === "interrupted" || item.checkpoint === "unavailable")
    && (item.isUntitled === undefined || typeof item.isUntitled === "boolean")
    && (item.renamed === undefined || typeof item.renamed === "boolean")
    && (item.unread === undefined || typeof item.unread === "boolean")
    && (item.waiting === undefined || typeof item.waiting === "boolean")
    && (item.continuing === undefined || typeof item.continuing === "boolean");
}

export interface PageElementSource {
  document: string;
  id: string;
  url: string;
  title: string;
  text: string;
  kind: 'section' | 'table' | 'code' | 'card' | 'selection';
}

export type MarginaliaMode = 'off' | 'source' | 'ai';

export interface ViewportSectionUpdate { source: PageElementSource; position: number; viewportHeight: number; index: number; tabId: number }

export type PageInteractionMessage =
  | { type: 'PINPOINT_DOM_TARGET'; action: 'revoke'; tabId: number; sourceJump: string; order: number }
  | { type: 'PINPOINT_DOM_TARGET'; action: 'prepare'; tabId: number; url: string; sourceJump: string; order: number; previousJump?: string; documentId?: string }
  | { type: 'PINPOINT_DOM_TARGET'; action: 'identity'; tabId: number; url: string }
  | { type: 'PINPOINT_DOM_TARGET'; action: 'resolve'; query: string; before?: string; near?: string; context?: string[]; strictContext?: boolean; tabId: number; document: string; url: string }
  | { type: 'PINPOINT_DOM_TARGET'; action: 'reveal'; source: PageElementSource; tabId: number; sourceJump: string }
  | { type: 'PINPOINT_DOM_TARGET'; action: 'peek'; source: PageElementSource | null; tabId: number }
  | { type: 'VIEWPORT_ACTIVE_SECTION'; action: 'update'; source: PageElementSource; position: number; viewportHeight: number; index: number }
  | { type: 'VIEWPORT_ACTIVE_SECTION'; action: 'track'; tabId: number; mode: MarginaliaMode }
  | { type: 'VIEWPORT_ACTIVE_SECTION'; action: 'track'; enabled: boolean }
  | { type: 'VIEWPORT_ACTIVE_SECTION'; action: 'ready' | 'clear' }
  | { type: 'GHOST_QUICK_ACTION'; action: GhostQuickAction | 'probe' }
  | { type: 'MEMORY_FIELD_MARK'; token: string; memory: { id: string; text: string; createdAt: number } }
  | { type: 'MEMORY_FIELD_FORGET'; id: string; requestId: string }

export const GHOST_QUICK_ACTIONS = ['toggle_play', 'next', 'toggle_code'] as const;

export type GhostQuickAction = (typeof GHOST_QUICK_ACTIONS)[number];

export type GhostQuickReply =
  | { ok: true; available: GhostQuickAction[]; playing: boolean; codeFolded: boolean }
  | { ok: boolean; message: string; elapsedMs: number; playing: boolean; codeFolded: boolean };

export function isPageElementSource(value: unknown): value is PageElementSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Partial<PageElementSource>;

  return typeof source.document === 'string' && source.document.length <= 80
    && typeof source.id === 'string' && source.id.length <= 80
    && typeof source.url === 'string' && source.url.length <= 4000
    && typeof source.title === 'string' && source.title.length <= 160
    && typeof source.text === 'string' && source.text.length > 0 && source.text.length <= 8000
    && source.kind !== undefined && ['section', 'table', 'code', 'card', 'selection'].includes(source.kind);
}

interface PageDocumentIdentity { document: string; url: string }

export function isPageDocumentIdentity(value: unknown): value is PageDocumentIdentity {
  if (!value || typeof value !== 'object') return false;
  const identity = value as Partial<PageDocumentIdentity>;

  return typeof identity.document === 'string' && identity.document.length > 0 && identity.document.length <= 80
    && typeof identity.url === 'string' && identity.url.length > 0 && identity.url.length <= 4000;
}

function isPinpointMessage(message: Partial<Extract<PageInteractionMessage, { type: 'PINPOINT_DOM_TARGET' }>>, token: (input: unknown) => input is string): boolean {
  if (message.action === 'revoke') return token(message.sourceJump) && Number.isFinite(message.order);
  if (message.action === 'prepare') return (message.documentId === undefined || token(message.documentId)) && token(message.sourceJump) && (message.previousJump === undefined || token(message.previousJump)) && Number.isFinite(message.order) && typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 4000;
  if (message.action === 'reveal') return isPageElementSource(message.source) && token(message.sourceJump);

  if (message.action === 'peek') return message.source === null || isPageElementSource(message.source);

  if (message.action === 'identity') return typeof message.url === 'string' && message.url.length > 0 && message.url.length <= 4000;

  if (message.action !== 'resolve') return false;
  const validContext = message.context === undefined || (Array.isArray(message.context) && message.context.length <= 16 && message.context.every(item => typeof item === 'string' && item.length > 0 && item.length <= 40));
  const validStrict = message.strictContext === undefined || typeof message.strictContext === 'boolean';

  return token(message.document) && typeof message.url === 'string' && message.url.length <= 4000
    && typeof message.query === 'string' && message.query.length > 0 && message.query.length <= 200
    && (message.before === undefined || typeof message.before === 'string' && message.before.length <= 400)
    && (message.near === undefined || typeof message.near === 'string' && message.near.length <= 400)
    && validContext && validStrict;
}

export function isPageInteractionMessage(value: unknown): value is PageInteractionMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<PageInteractionMessage>;
  const token = (input: unknown): input is string => typeof input === 'string' && input.length > 0 && input.length <= 80;
  const tab = (input: number | undefined) => input !== undefined && Number.isSafeInteger(input) && input > 0;

  if (message.type === 'PINPOINT_DOM_TARGET') return tab(message.tabId) && isPinpointMessage(message, token);

  if (message.type === 'MEMORY_FIELD_MARK') {
    const memory = message.memory;

    return token(message.token) && !!memory && typeof memory === 'object' && token(memory.id) && typeof memory.text === 'string' && Number.isFinite(memory.createdAt);
  }

  if (message.type === 'MEMORY_FIELD_FORGET') return token(message.id) && token(message.requestId);

  if (message.type === 'GHOST_QUICK_ACTION') return message.action === 'probe' || GHOST_QUICK_ACTIONS.includes(message.action as GhostQuickAction);

  if (message.type !== 'VIEWPORT_ACTIVE_SECTION') return false;

  if (message.action === 'ready' || message.action === 'clear') return true;

  if (message.action === 'track') return 'enabled' in message ? typeof message.enabled === 'boolean' : 'tabId' in message && 'mode' in message && tab(message.tabId) && ['off', 'source', 'ai'].includes(message.mode ?? '');

  return message.action === 'update' && isPageElementSource(message.source) && message.position !== undefined && Number.isFinite(message.position)
    && message.position >= 0 && message.position <= 1 && message.viewportHeight !== undefined && Number.isFinite(message.viewportHeight) && message.viewportHeight > 0 && message.viewportHeight <= 20000 && message.index !== undefined && Number.isInteger(message.index) && message.index > 0 && message.index <= 2000;
}
