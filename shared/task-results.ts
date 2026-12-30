import { taskId } from "./task-actions.js";
import { isWriteTool } from './effect-policy.js';
import { isHeldReason, type HeldReason } from './protocol.js';

export const TASK_RESULT_STATES = ["unregistered", "pending", "satisfied", "blocked", "unknown"] as const;

export type TaskResultState = (typeof TASK_RESULT_STATES)[number];

export const TASK_RESULT_ITEM_STATUSES = ["pending", "satisfied", "blocked", "unknown"] as const;

export type TaskResultItemStatus = (typeof TASK_RESULT_ITEM_STATUSES)[number];

export interface TaskResultRegistration {
  id: string;
  description: string;
  tool: string;
  target: string | null;
}

export interface TaskResultEvidence {
  toolCallId: string;
  tool: string;
  target: string | null;
  member: string;
  runId: string;
  observedAt?: number;
  effectful?: true;
  submitPressed?: true;
  awaitingConfirmation?: true;
  callKey?: string;
}

export interface TaskResultItem extends TaskResultRegistration {
  status: TaskResultItemStatus;
  evidence: TaskResultEvidence | null;
  reason?: string;
  supersededBy?: string;
}

// WHY: a write that never ran is a fact about the task but not an item of it, so it is kept apart: never listed or called a failure, and the task is not done while it stands.
export interface UnrunAttempt {
  tool: string;
  target: string | null;
  description: string;
  // WHY: what was asked for, as an opaque mark; only the same call carries the same one.
  callKey?: string;
  heldReason?: HeldReason;
  // WHY: the page has been read since, so the same thing may now answer to another ref.
  reread?: true;
  // WHY: the user has moved the task on, so nothing is being waited for any more while the write is still not done.
  dismissed?: true;
}

export const MAX_UNRUN_ATTEMPTS = 16;

type Step = Pick<UnrunAttempt, "tool" | "target"> & { description?: string; callKey?: string | undefined };

// SAFETY: asking again word for word answers only for a step nobody is waited on for; a held one still needs its own gate.
const repeatsCall = (attempt: UnrunAttempt, other: Step): boolean =>
  !attempt.heldReason && attempt.callKey !== undefined && attempt.tool === other.tool && attempt.callKey === other.callKey;

// WHY: a bare verb (a click at a point, say) names no particular thing, so two of them are not the same step.
export function sameAttempt(attempt: UnrunAttempt, other: Step): boolean {
  if (attempt.tool !== other.tool) return false;

  if (repeatsCall(attempt, other) || other.target !== null && attempt.target === other.target) return true;

  return attempt.description === other.description && attempt.description !== deriveResultDescription(attempt.tool, undefined, null);
}

const writeKind = (tool: string) => tool === "double_click" ? "click" : FILL_RESULT_TOOLS.has(tool) ? "fill" : tool;

// WHY: an element ref names a thing only until the next read, so after one any successful write of the same kind answers for the attempt.
// SAFETY: a held step is answered only by its own gate: the same target going through, or a confirmed send. A payment the assistant never presses, so only the unchanged ref answers for it, never a later read's.
export function coversAttempt(attempt: UnrunAttempt, done: Step & { sendConfirmed?: boolean }): boolean {
  const sameTarget = done.target !== null && attempt.tool === done.tool && attempt.target === done.target;

  if (attempt.heldReason === "pay") return sameTarget && !attempt.reread;

  if (sameTarget) return true;

  if (attempt.heldReason && done.sendConfirmed !== true) return false;

  return sameAttempt(attempt, done) || !!attempt.reread && writeKind(attempt.tool) === writeKind(done.tool);
}

export function resultToolHasWriteEffect(tool:string):boolean {
  return isWriteTool(tool)&&!['switch_tab','scroll','hover','ask_user_to_point'].includes(tool);
}

export function resultHasWriteEffect(item:Pick<TaskResultItem,'tool'|'evidence'>):boolean {
  return resultToolHasWriteEffect(item.tool)||item.evidence?.effectful===true;
}

const NO_REPEAT_HARM_WRITES: ReadonlySet<string> = new Set([
  'tab_ownership', 'worker_tabs', 'navigate', 'open_tab', 'switch_tab', 'close_tab',
  'scroll', 'hover', 'mark', 'clear_marks', 'page_skim', 'page_transform', 'ask_user_to_point',
  'arm_event', 'wait_event', 'disarm_event', 'dismiss_dialog',
]);

export function resultLocksWhenUnknown(item:{tool:string;evidence?:{effectful?:boolean}|null}):boolean {
  if (item.tool === 'fetch') return item.evidence?.effectful === true;
  return isWriteTool(item.tool) && !NO_REPEAT_HARM_WRITES.has(item.tool);
}

const FILL_RESULT_TOOLS = new Set(["fill", "type_text", "page_operation", "select_option"]);

const SUBMIT_HINT = /提交|发送|submit|send/i;

export interface FoldedEffects {
  acted: boolean;
  committed: boolean;
  filled: boolean;
  pressed: boolean;
  submitted: boolean;
}

function submittedResult(item:Pick<TaskResultItem, "tool" | "status" | "target" | "description" | "evidence">):boolean {
  return item.status === "satisfied" && ((item.tool === "click" && SUBMIT_HINT.test(`${item.target ?? ""} ${item.description}`))
    || item.tool === "fetch" && item.evidence?.effectful === true);
}

type SummaryResult = Pick<TaskResultItem, "tool" | "status" | "target" | "description" | "evidence">;

function submissionAfterLastFill(results:readonly SummaryResult[], previous?:FoldedEffects) {
  let filled = previous?.filled === true, pressed = previous?.pressed === true, submitted = previous?.submitted === true;
  const ordered = results.filter(item=>item.status==="satisfied").sort((a,b)=>(a.evidence?.observedAt ?? 0)-(b.evidence?.observedAt ?? 0));
  for (const item of ordered) {
    if (FILL_RESULT_TOOLS.has(item.tool)) {
      filled = true;
      pressed = item.tool === "fill" && item.evidence?.submitPressed === true;
      submitted = false;
    } else if (submittedResult(item)) submitted = true;
  }
  return {filled,pressed,submitted};
}

export function foldedEffects(results:readonly TaskResultItem[], previous?: FoldedEffects): FoldedEffects {
  const done = results.filter(item => item.status === "satisfied");
  return {
    acted: previous?.acted === true || done.some(resultHasWriteEffect),
    committed: previous?.committed === true || done.some(resultLocksWhenUnknown),
    ...submissionAfterLastFill(results,previous),
  };
}

export function endingFromResults(
  results: ReadonlyArray<Pick<TaskResultItem, "tool" | "status" | "target" | "description" | "evidence">>,
  outcome: import("./task-state.js").TaskOutcome,
  folded?: FoldedEffects,
): string {
  const fills = new Set(results.flatMap(item => {
    const target = item.evidence?.target?.trim() || item.target?.trim();
    return FILL_RESULT_TOOLS.has(item.tool) && item.status === "satisfied" && target ? [target] : [];
  }));
  const {submitted,pressed} = submissionAfterLastFill(results, folded);
  // WHY: earlier fields may be edited again, so a sum of the two windows would double-count them.
  if (folded?.filled) return submitted ? "已填写并提交" : pressed ? "已填写，已按回车" : "已填写，没提交";
  if (fills.size && pressed && !submitted) return `填好 ${fills.size} 栏，已按回车`;
  if (fills.size) return submitted ? `填好 ${fills.size} 栏并提交了` : `填好 ${fills.size} 栏，没提交`;
  if (outcome === "stopped") return "你中止了任务";
  if (outcome === "error") return "上次出错";
  if (outcome === "partial") return "上次没做完";
  if (outcome === "complete") return "做完了";

  return "";
}

const TASK_RESULT_META_TOOLS = ["record_task_results", "send_user_message"] as const;

export const RESULT_VERIFY_READ_TOOLS = ["read_element", "read_elements", "snapshot"] as const;

export const RESULT_OBSERVATION_TEXT_MAX = 50_000;

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length >= 1 && v.length <= max;

function isToolCallId(value: unknown): value is string {
  return text(value, 512) && !/[\s\u0000-\u001f\u007f-\u009f]/u.test(value);
}

function isTaskResultEvidence(v: unknown): v is TaskResultEvidence {
  if (!v || typeof v !== "object") return false;
  const e = v as TaskResultEvidence;

  return isToolCallId(e.toolCallId) && text(e.tool, 100) && text(e.member, 128) && taskId(e.runId)
    && (e.target === null || text(e.target, 500))
    && (e.observedAt === undefined || Number.isFinite(e.observedAt))
    && (e.effectful === undefined || e.effectful === true)
    && (e.submitPressed === undefined || e.submitPressed === true)
    && (e.awaitingConfirmation === undefined || e.awaitingConfirmation === true)
    && (e.callKey === undefined || text(e.callKey, 64));
}

export function isTaskResultItem(v: unknown): v is TaskResultItem {
  if (!v || typeof v !== "object") return false;
  const r = v as TaskResultItem;

  return taskId(r.id) && text(r.description, 600) && text(r.tool, 100)
    && (r.target === null || text(r.target, 500))
    && TASK_RESULT_ITEM_STATUSES.includes(r.status)
    && (r.evidence === null || isTaskResultEvidence(r.evidence))
    && (r.reason === undefined || text(r.reason, 100))
    && (r.supersededBy === undefined || typeof r.supersededBy === 'string' && taskId(r.supersededBy));
}

export function isUnrunAttempt(v: unknown): v is UnrunAttempt {
  if (!v || typeof v !== "object") return false;
  const a = v as UnrunAttempt;

  return text(a.tool, 100) && text(a.description, 600) && (a.target === null || text(a.target, 500))
    && (a.callKey === undefined || text(a.callKey, 64))
    && (a.heldReason === undefined || isHeldReason(a.heldReason))
    && (a.reread === undefined || a.reread === true) && (a.dismissed === undefined || a.dismissed === true);
}

export function withoutFailureReasons(items: readonly TaskResultItem[]): TaskResultItem[] {
  return items.map(({ reason: _reason, ...item }) => item);
}

export function isSupersededUnknown(item: Pick<TaskResultItem,'id'|'status'|'supersededBy'>, items: readonly TaskResultItem[]): boolean {
  return item.status === 'unknown' && typeof item.supersededBy === 'string'
    && items.some(candidate => candidate.id === item.supersededBy && candidate.status === 'satisfied');
}

export function isTaskResultState(v: unknown): v is TaskResultState {
  return typeof v === "string" && (TASK_RESULT_STATES as readonly string[]).includes(v);
}

export function resultStateOf(items: readonly TaskResultItem[]): TaskResultState {
  if (items.length === 0) return "unregistered";

  if (items.some(item => item.status === "unknown" && !isSupersededUnknown(item, items))) return "unknown";

  if (items.some(item => item.status === "blocked")) return "blocked";

  if (items.some(item => item.status === "pending")) return "pending";

  return "satisfied";
}

export function isResultMetaTool(name: string): boolean {
  return (TASK_RESULT_META_TOOLS as readonly string[]).includes(name);
}

export function normalizeTaskResultRegistration(v: unknown): TaskResultRegistration | null {
  if (!v || typeof v !== "object") return null;
  const r = v as TaskResultRegistration;

  if (!taskId(r.id) || !text(r.description, 600) || !text(r.tool, 100) || isResultMetaTool(r.tool)) return null;
  const rawTarget = r.target == null || r.target === 'null' || r.target === '' ? null : r.target;

  if (!(rawTarget === null || text(rawTarget, 500))) return null;

  return { id: r.id, description: r.description.trim(), tool: r.tool, target: typeof rawTarget === "string" ? normalizeResultTarget(rawTarget) : null };
}

export function normalizeResultTarget(target: string): string {
  const clean = target.trim();

  return clean.startsWith('loc=css:') ? clean.slice('loc=css:'.length).trim() : clean;
}

export function extractResultTarget(params: Record<string, unknown> | undefined, tool?: string): string | null {
  if ((tool === 'switch_tab' || tool === 'tabs' && params?.action === 'switch') && Number.isSafeInteger(params?.tabId)) return `tab:${params!.tabId}`;
  const target = params?.target;

  return typeof target === "string" && target.trim() ? normalizeResultTarget(target) : null;
}

export function resultCanUseExecution(item: Pick<TaskResultItem, "tool" | "target" | "status">, tool: string, target: string | null): boolean {
  if (item.status !== "pending" || item.tool !== tool || isResultMetaTool(tool)) return false;

  return item.target === target;
}

export const AUTO_RESULT_ID_PREFIX = "auto-";

export const MAX_TASK_RESULTS = 64;

type ResultBinding =
  | { kind: "exact"; itemId: string }
  | { kind: "rebind"; itemId: string }
  | { kind: "create" }
  | { kind: "none" };

export function selectResultBinding(items: readonly TaskResultItem[], tool: string, target: string | null, description?: string): ResultBinding {
  if (isResultMetaTool(tool)) return { kind: "none" };

  const retry = (item: TaskResultItem) => item.status === "blocked" || item.status === "unknown";
  const exact = items.find(item => (!item.evidence || retry(item))
    && resultCanUseExecution(retry(item) ? { ...item, status: "pending" } : item, tool, target));

  if (exact) return { kind: "exact", itemId: exact.id };

  const retried = description ? items.find(item => item.status === "blocked" && item.id.startsWith(AUTO_RESULT_ID_PREFIX) && item.tool === tool && item.description === description) : undefined;

  if (retried) return { kind: "rebind", itemId: retried.id };

  if (items.some(item => item.tool === tool && item.target === target && item.status !== 'satisfied')) return { kind: "none" };
  const unlocated = items.filter(item => item.status === "pending" && item.evidence === null && item.tool === tool && item.target === null);

  if (unlocated.length === 1) return { kind: "rebind", itemId: unlocated[0]!.id };

  return { kind: "create" };
}

const RESULT_ACTION_LABELS: Record<string, string> = {
  click: "点击", double_click: "双击", upload_file: "上传文件", cdp: "CDP 调用", hover: "悬停", fill: "填写", page_operation: "修改字段", page_translation: "翻译网页", type_text: "输入文字",
  press_key: "按键", select_option: "选择选项",
  navigate: "打开页面", open_tab: "打开标签页", switch_tab: "切换标签页",
  close_tab: "关闭标签页", scroll: "滚动页面", mark: "标注页面", clear_marks: "清除标注", page_skim: "原页标重点", page_transform: "整理页面",
  js: "执行页面脚本", tab_ownership: "调整页面归属", worker_tabs: "调整页面归属", share_tab: "设置协作页面",
};

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().replace(/\s+/g, " ");

  if (!clean) return null;

  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function deriveResultDescription(name: string, params: Record<string, unknown> | undefined, target: string | null): string {
  const p = params ?? {};
  const tabTool = name === 'tabs' && ['open', 'switch', 'close'].includes(String(p.action)) ? `${p.action}_tab` : name;
  const action = RESULT_ACTION_LABELS[tabTool] ?? name;
  const label = shortText(p.label, 40);
  const url = shortText(p.url, 80);
  const key = shortText(p.key, 20);
  let text: string;

  switch (name) {
    case 'tabs':
      text = action;
      break;
    case "click":
    case "double_click":
    case "hover":
    case "mark":
      if (name === "mark" && Array.isArray(p.text) && p.text.length) { text = `${action}「${shortText(p.text.join("、"), 40)}」`; break; }
      text = label ? `${action}「${label}」` : shortText(target, 120) ? `${action} ${shortText(target, 120)}` : action;
      break;
    case "navigate":
    case "open_tab":
      text = url ? `${action} ${url}` : action;
      break;
    case "press_key":
      text = key ? `${action} ${key}` : action;
      break;
    default:
      text = shortText(target, 120) ? `${action} ${shortText(target, 120)}` : action;
      break;
  }

  return text.length > 600 ? text.slice(0, 599) : text;
}
