import { stateIs } from "../../../shared/task-state.js";
import { clipText } from "../shared/display.js";
import type { TaskView } from "../../../shared/task-view.js";
import type { TaskActionRequest } from "../../../shared/task-actions.js";
import type { PageContext } from "../../../shared/protocol.js";
import { plainStep } from "../../../shared/user-facing.js";

const RESUME_PENDING_TIMEOUT_MS = 15_000;

const CHECK_COVERS_WAITING = new Set(["tool_failed", "unknown_with_baseline", "unknown_without_baseline"]);

interface ResumeAvailability {
  available: boolean;
  reason: string | null;
}

function resumeAvailability(view: TaskView | null, checkpointUnavailable: boolean): ResumeAvailability {
  if (!view) return { available: false, reason: "还没有当前任务的状态" };

  if (checkpointUnavailable) return { available: false, reason: "原任务无法接着做。新任务要另开一个会话。" };

  if (declaredUnfinished(view).length) return { available: false, reason: "回答里已说明没做完的部分，直接回复就行" };

  if (view.state === "interrupted" || stateIs(view.state, "idle", "failed")) {
    if (!view.resumable) return { available: false, reason: "找不到原任务的记录，不会自己继续" };

    if (!view.runId) return { available: false, reason: "找不到原任务，不能接着做" };

    return { available: true, reason: null };
  }

  return { available: false, reason: "当前没有需要接续的原任务" };
}

interface ResumeSummary {
  visible: boolean;
  failed: boolean;
  nextStep: string;
  resume: ResumeAvailability;
  gaps: string[];
  line: string;
  note: string | null;
}

function declaredUnfinished(view: TaskView): string[] {
  return view.state === "idle" ? view.latestDelivery?.unfinished ?? [] : [];
}

function checkedRemaining(view: TaskView): string[] | null {
  const status = view.goalStatus;

  if (!status) return null;

  if (status.status === "done") return [];

  return status.remaining ? [status.remaining] : null;
}

function unverifiedGoal(view: TaskView, item: { status: string }): boolean {
  return view.goalsListed === true && item.status === "pending";
}

function compactLine(view: TaskView, checkpointUnavailable: boolean, remaining: { description: string; status: string }[], blocking: string | null): string {
  if (checkpointUnavailable) return "原任务无法接着做，不会自己重做";

  const declared = declaredUnfinished(view);

  // WHY: only a check that ran and found it blocked may call a named request a failure; without one the wording stays neutral.
  const stopped = view.state === "interrupted" || view.state === "cancelled";
  const verb = stopped ? "还没做" : view.goalStatus?.status === "waiting" ? "等你决定" : view.goalStatus?.status === "blocked" ? "没做成" : "还没做";
  const phrase = (head: string, items: string[]) => `${head}：${clipText(items[0]!, 24)}${items.length > 1 ? ` 等 ${items.length} 件` : ""}`;
  const notDone = (items: string[]) => phrase(verb, items);

  const told = checkedRemaining(view) ?? (declared.length ? declared : view.latestDelivery?.unfinished?.length ? view.latestDelivery.unfinished : null);

  if (view.state === "idle" && told?.length) return notDone(told);
  const unverifiedOnly = remaining.length > 0 && remaining.every((r) => unverifiedGoal(view, r));
  const listed = remaining.map((r) => r.description);
  const every = (status: string) => remaining.length > 0 && remaining.every((r) => r.status === status);
  const ownList = () => {
    if (!listed.length) return null;

    if (unverifiedOnly) return phrase("还没确认完成", listed);

    // WHY: listed goals are the user's own names; only execution entries are named by a guess.
    if (every("blocked") && !view.goalsListed) return failedLine(view, listed.length);

    return !stopped && every("unknown") ? phrase("结果未知", listed) : notDone(listed);
  };
  const left = told ? (told.length ? notDone(told) : null) : ownList();

  const midway = !told && remaining.length > 0 && remaining.every((r) => r.status === "unknown");

  if (view.state === "cancelled" && midway) return `已中止，${clipText(listed[0]!, 24)}${listed.length > 1 ? ` 等 ${listed.length} 件` : ""}停在中途，不会自己继续`;

  if (view.state === "cancelled") return left ? `已中止，${left}，不会自己继续` : "已中止";

  if (view.state === "interrupted") return left ? `任务中断了，${left}` : "任务中断了";

  if (view.state === "failed") return left ? `任务出错未能继续，${left}` : "任务出错未能继续，点下方继续或重发";

  if (left) return !every("unknown") && remaining.some(r => r.status === "unknown") ? `${left}（结果未知）` : left;

  if (view.waiting?.reason === "tool_failed") return failedLine(view, 1);

  return blocking ?? "这一轮还需要你看一下";
}

// WHY: a failed step is named by a selector or a guess at one, so it is reported by count and cause.
function failedLine(view: TaskView, count: number): string {
  const head = count > 1 ? `有 ${count} 步没做成` : "有一步没做成";

  return view.failureReason ? `${head}：${view.failureReason}` : head;
}

export function buildResumeSummary(view: TaskView | null, checkpointUnavailable = false, resumeNote: string | null = null): ResumeSummary {
  if (!view) {
    return { visible: false, failed: false, nextStep: "", resume: { available: false, reason: null }, gaps: [], line: "", note: null };
  }

  const checkedDone = checkedRemaining(view)?.length === 0;

  const remaining = view.outstanding.filter((r) => !(checkedDone && unverifiedGoal(view, r)))
    .map((r) => ({ description: plainStep(r.description), status: r.status }));

  const unknown = remaining.filter((r) => r.status === "unknown").length;
  const blocked = remaining.filter((r) => r.status === "blocked").length;
  const interruptionDetail = view.waiting?.reason === "restart_checkpoint" ? view.waiting.detail : null;
  const blocking = view.waiting ? (interruptionDetail ? `${view.waiting.text}（${interruptionDetail}）` : view.waiting.text) : unknown ? "有 1 步结果未知，不会自己重做" : blocked ? "有 1 步没做成" : null;
  const resume = resumeAvailability(view, checkpointUnavailable);

  const nextStep = (() => {
    if (checkpointUnavailable) return "原任务无法接着做。原来的记录还在。新任务要另开一个会话。";

    if (resume.available) {
      return unknown || blocked
        ? "点「继续原任务」，助手先重读当前页面，再核验。结果未知的步骤，要等你决定。助手不会重复提交。"
        : "点「继续原任务」，助手先重读当前页面，再做剩下的步骤。做完的步骤不会重做。";
    }

    if (view.state === "cancelled") return "你中止了任务。会话记录还在。要做新任务，就重新说一遍。";

    if (unknown) return "结果未知的步骤，要等你决定。助手不会重复提交。";

    if (blocked) return "助手会看当前页面，换个做法继续。做不到的部分，助手会告诉你。";

    if (!checkedDone && declaredUnfinished(view).length) return "还有要求未完成，可以继续提问。";

    if (remaining.length) return "还有步骤没做完。点「继续原任务」，从剩下的部分接着做。";

    if (view.waiting || view.resumable) return "这一轮结束了。还有事要你看一下。";

    return "这一轮结束了。列出的步骤都做完了。这不代表每个要求都核验过。";
  })();

  const gaps: string[] = [];

  if (checkpointUnavailable) gaps.push("原任务无法接着做。原来的记录还在。新任务要另开一个会话");
  else if (view.state !== "interrupted" && view.state !== "running" && view.state !== "cancelled" && view.state !== "paused") gaps.push(resume.reason ?? "");

  if (unknown) gaps.push(`${unknown} 步结果未知。助手不会重复提交，要等你决定`);

  if (blocked) gaps.push(`${blocked} 步没做成，助手要换个做法`);

  const coveredByCheck = checkedDone && view.state === "idle";
  const waitingShows = !!view.waiting && !(coveredByCheck && CHECK_COVERS_WAITING.has(view.waiting.reason));

  const visible = checkpointUnavailable
    || stateIs(view.state, "interrupted", "failed")
    || (view.state === "cancelled" && (remaining.length > 0 || !!view.waiting))
    || (view.state === "idle" && ((!coveredByCheck && declaredUnfinished(view).length > 0) || remaining.some((r) => !(coveredByCheck && (r.status === "unknown" || r.status === "blocked"))) || waitingShows));

  return {
    visible,
    failed: view.state === "failed" && !checkpointUnavailable,
    nextStep,
    resume,
    gaps: [...new Set([...gaps, ...(resumeNote ? [resumeNote] : [])].filter(Boolean))],
    line: compactLine(view, checkpointUnavailable, remaining, blocking),
    note: resumeNote,
  };
}

interface ResumeEntryOptions {
  root: HTMLElement;
  sendResume: (request: TaskActionRequest) => boolean;
  getContext: () => Promise<PageContext | null>;
}

const ELEMENT_TAG = "resume-entry";

const CHECK_HOLD_MS = 25_000;

export class ResumeEntry {
  private view: TaskView | null = null;
  private checkpointUnavailable = false;
  private request: { phase: "idle" } | { phase: "preparing" | "waiting"; id: string } | { phase: "failed"; runId: string | null; note: string } = { phase: "idle" };
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private get pendingRequestId(): string | null { return "id" in this.request ? this.request.id : null; }
  private get note(): string | null { return this.request.phase === "failed" ? this.request.note : null; }
  private checkHold: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: ResumeEntryOptions) {}

  apply(view: TaskView | null, options: { checkpointUnavailable?: boolean } = {}): void {
    this.view = view;
    this.checkpointUnavailable = options.checkpointUnavailable === true;

    if (this.pendingRequestId && view?.state === "running") this.clearPending();

    if (this.request.phase === "failed" && view && (view.runId !== this.request.runId || view.state === "running")) this.request = { phase: "idle" };
    this.rerender();
  }

  holdForCheck(on: boolean): void {
    if (this.checkHold) clearTimeout(this.checkHold);
    this.checkHold = on ? setTimeout(() => { this.checkHold = null; this.rerender(); }, CHECK_HOLD_MS) : null;
    this.rerender();
  }

  private rerender(): void {
    const summary = buildResumeSummary(this.view, this.checkpointUnavailable, this.note);
    this.render(this.checkHold && this.view?.state === "idle" ? { ...summary, visible: false } : summary);
  }

  clear(): void {
    this.clearPending();
    if (this.checkHold) clearTimeout(this.checkHold);
    this.checkHold = null;
    this.view = null;
    this.checkpointUnavailable = false;
    this.opts.root.hidden = true;
    this.opts.root.replaceChildren();
  }

  noteReceipt(receipt: { requestId: string; status: string }): void {
    if (!this.pendingRequestId || receipt.requestId !== this.pendingRequestId) return;

    if (receipt.status === "accepted" || receipt.status === "applied" || receipt.status === "queued") {
      return;
    }

    // WHY: 原因写在对话里的回执上，这里只把按钮还给用户。
    this.clearPending();
    this.rerender();
  }

  private failRequest(note: string): void {
    this.clearPending();
    this.request = { phase: "failed", note, runId: this.view?.runId ?? null };
    this.render(buildResumeSummary(this.view, this.checkpointUnavailable, note));
  }

  private clearPending(): void {
    this.request = { phase: "idle" };

    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  private async requestResume(): Promise<void> {
    if (this.pendingRequestId || !this.view) return;
    const check = resumeAvailability(this.view, this.checkpointUnavailable);

    if (!check.available) return;
    const requestId = globalThis.crypto.randomUUID();
    this.request = { phase: "preparing", id: requestId };
    this.render(buildResumeSummary(this.view, this.checkpointUnavailable, "正在继续原任务…"));
    let context: PageContext | null;

    try {
      context = await this.opts.getContext();
    } catch {
      context = null;
    }

    if (this.pendingRequestId !== requestId) return;

    if (!context) {
      this.failRequest("看不到当前浏览器页面，未发送继续请求；请先打开原任务的页面。");

      return;
    }

    const request: TaskActionRequest = {
      requestId,
      conversationId: this.view.conversationId,
      source: "text",
      action: "resume",
      expectedRunId: this.view.runId ?? null,
      expectedControlVersion: this.view.controlVersion,
      text: "继续原任务",
      context,
    };

    this.request = { phase: "waiting", id: requestId };
    if (!this.opts.sendResume(request)) {
      this.failRequest("连接不可用，继续请求没有发出去；原任务记录不变。");

      return;
    }

    if (this.pendingRequestId !== requestId) return;
    this.pendingTimer = setTimeout(() => {
      if (this.pendingRequestId !== requestId) return;
      this.pendingTimer = null;
      this.failRequest("继续请求还没有得到确认，可以再试一次；不会重复执行已确认的步骤。");
    }, RESUME_PENDING_TIMEOUT_MS);
  }

  private render(summary: ResumeSummary): void {
    const root = this.opts.root;

    if (!summary.visible) {
      root.hidden = true;
      root.replaceChildren();

      return;
    }

    root.hidden = false;
    ensureStyles();
    const section = document.createElement(ELEMENT_TAG);
    if (summary.failed) section.dataset.tone = "blocked";
    const line = document.createElement("p");
    line.className = "resume-line";
    line.textContent = summary.line;
    line.title = [summary.nextStep, ...summary.gaps.filter(gap => gap !== summary.note)].filter(Boolean).join("\n");
    section.append(line);

    if (summary.note) {
      const note = document.createElement("p");
      note.className = "resume-note";
      note.textContent = summary.note;
      section.append(note);
    }

    if (summary.resume.available) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "resume-action";
      button.dataset.pending = String(!!this.pendingRequestId);
      button.disabled = !!this.pendingRequestId;
      button.textContent = this.pendingRequestId ? "正在继续…" : "继续原任务";
      button.onclick = () => void this.requestResume();
      section.append(button);
    }

    root.replaceChildren(section);
  }
}

function ensureStyles(): void {
  if (document.getElementById("resume-entry-styles")) return;
  const style = document.createElement("style");
  style.id = "resume-entry-styles";
  style.textContent = [
    "resume-entry{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:6px 0 8px;font-size:12.5px;line-height:1.5;color:var(--text-secondary,#686459)}",
    "resume-entry .resume-line{margin:0;flex:1 1 auto;min-width:0}",
    "resume-entry[data-tone=blocked] .resume-line{color:var(--err,#b74536)}",
    "resume-entry .resume-note{margin:0;flex-basis:100%;order:3;font-size:11.5px;color:var(--warn,#9b682b)}",
    "resume-entry .resume-action{flex:none;padding:3px 12px;border-radius:999px;border:1px solid var(--content-border,#ded8cd);background:transparent;color:var(--text-primary,#292821);font:inherit;font-size:12px;cursor:pointer;transition:background var(--d-micro) var(--e-enter),border-color var(--d-micro) var(--e-enter)}",
    "resume-entry .resume-action:hover:not([disabled]){background:var(--content-subtle,#ece7de)}",
    "resume-entry .resume-action:focus-visible{outline:2px solid var(--accent,#79523b);outline-offset:2px}",
    "resume-entry .resume-action[disabled]{opacity:.6;cursor:default}",
  ].join("");
  document.head.append(style);
}
