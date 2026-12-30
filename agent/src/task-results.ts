import { isWriteTool } from "../../shared/effect-policy.js";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { defineTool } from "./define-tool.js";
import { Type } from "typebox";
import {
  AUTO_RESULT_ID_PREFIX,
  MAX_TASK_RESULTS,
  deriveResultDescription,
  isResultMetaTool,
  isSupersededUnknown,
  isTaskResultItem,
  isUnrunAttempt,
  coversAttempt,
  sameAttempt,
  MAX_UNRUN_ATTEMPTS,
  normalizeTaskResultRegistration,
  resultCanUseExecution,
  resultStateOf,
  resultLocksWhenUnknown,
  selectResultBinding,
  withoutFailureReasons,
  type TaskResultEvidence,
  type TaskResultItem,
  type TaskResultRegistration,
  type TaskResultState,
  type UnrunAttempt,
} from "../../shared/task-results.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import type { HeldReason } from "../../shared/protocol.js";


const AUTO_RESULT_EXCLUDED_TOOLS: ReadonlySet<string> = new Set(["tab_ownership", "share_tab", "js", "scroll", "hover", "ask_user_to_point"]);

export class TaskResultBook {
  private items: TaskResultItem[] = [];
  private autoSeq = 0;

  constructor(private readonly clock: () => number = Date.now) {}

  private nextAutoId(): string {
    this.autoSeq += 1;

    return `${AUTO_RESULT_ID_PREFIX}${this.autoSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  private foldedIds = new Set<string>();
  // WHY: keyed by call, not item, because a registration may rename the item while the call is in flight. null means the call created it.
  private beforeAttempt = new Map<string, TaskResultItem | null>();
  private unrun: UnrunAttempt[] = [];

  clear(): void { this.items = []; this.foldedIds.clear(); this.beforeAttempt.clear(); this.unrun = []; }

  unrunAttempts(): UnrunAttempt[] { return this.unrun.map(attempt => ({ ...attempt })); }

  private withdraw(item: TaskResultItem, prior: TaskResultItem | null): boolean {
    if (prior?.id === item.id) {
      delete item.reason;
      Object.assign(item, prior);

      return false;
    }

    if (!prior && item.id.startsWith(AUTO_RESULT_ID_PREFIX)) {
      this.items = this.items.filter(candidate => candidate !== item);

      return true;
    }

    item.status = "pending";
    item.evidence = null;
    delete item.reason;

    return false;
  }

  private noteUnrun(attempt: UnrunAttempt): void {
    const kept = [...this.unrun.filter(candidate => !sameAttempt(candidate, attempt) || !!candidate.heldReason && !attempt.heldReason), attempt];

    // WHY: when full, a step someone is waited on for is the last to be forgotten.
    while (kept.length > MAX_UNRUN_ATTEMPTS) kept.splice(Math.max(0, kept.findIndex(candidate => !candidate.heldReason)), 1);
    this.unrun = kept;
  }

  private noteDone(done: Parameters<typeof coversAttempt>[1]): void {
    this.unrun = this.unrun.filter(attempt => !coversAttempt(attempt, done));
  }

  noteRead(): void {
    this.unrun = this.unrun.map(attempt => ({ ...attempt, reread: true }));
  }

  // WHY: the user moving the task on ends the waiting, not the fact that the step never ran; a gate that still applies stops the next try and records it afresh.
  dismissWaiting(): void {
    this.unrun = this.unrun.map(attempt => ({ ...attempt, dismissed: true }));
  }

  clearUnrun(): void {
    this.unrun = [];
  }

  fold(): string[] {
    const settled = this.items.filter(item => item.status === "satisfied" || isSupersededUnknown(item, this.items));
    this.items = this.items.filter(item => !settled.includes(item));

    for (const item of settled) this.foldedIds.add(item.id);

    return settled.filter(item => item.status === "satisfied").map(item => item.description);
  }

  releasableAfterHandback(): Array<{ id: string; description: string }> {
    return this.items
      .filter(item => item.status === "unknown" && !isSupersededUnknown(item, this.items) || item.status === "pending" && item.evidence !== null && item.tool !== undefined)
      .map(item => ({ id: item.id, description: item.description }));
  }

  releaseAfterHandback(ids: readonly string[]): void {
    this.dismissWaiting();
    const open = this.releasableAfterHandback().filter(item => ids.includes(item.id)).map(item => item.id);
    this.items = this.items.filter(item => !open.includes(item.id));
  }

  list(): TaskResultItem[] {
    return this.items.map(item => ({ ...item, evidence: item.evidence ? { ...item.evidence } : null }));
  }

  state(): TaskResultState { return resultStateOf(this.items); }

  register(intents: readonly unknown[]): void {
    if (!Array.isArray(intents) || intents.length > 64) throw new Error("结果登记最多64项");
    const normalized = intents.map(normalizeTaskResultRegistration);

    if (normalized.some(item => !item)) throw new Error("结果登记格式无效");
    const additions = new Set(normalized.flatMap(item => !this.foldedIds.has(item!.id) && !this.items.some(existing => existing.id === item!.id) ? [item!.id] : []));

    if (this.items.length + additions.size > 64) throw new Error("结果登记最多64项，不能丢弃未完成项");

    for (const intent of normalized as TaskResultRegistration[]) {
      if (this.foldedIds.has(intent.id)) continue;
      const existing = this.items.find(item => item.id === intent.id);

      if (!existing) {
        const auto = this.items.find(item => item.id.startsWith(AUTO_RESULT_ID_PREFIX) && item.tool === intent.tool
          && (item.target === intent.target || (intent.target === null && item.status === "pending" && item.evidence === null)));

        if (auto) { auto.id = intent.id; auto.description = intent.description; continue; }

        this.items.push({ ...intent, status: "pending", evidence: null });
        continue;
      }

      if (existing.status === "satisfied") continue;

      if (existing.status === "pending" && existing.evidence) continue;
      Object.assign(existing, intent, { status: "pending", evidence: null });
      delete existing.reason;
    }
  }

  revise(): void {
    // WHY: what an attempt was waiting for belongs to the old request.
    this.dismissWaiting();

    for (const item of this.items) {
      if (item.status !== "pending" && item.status !== "blocked") continue;

      if (item.status === "pending" && item.evidence) { if (resultLocksWhenUnknown(item)) item.status = "unknown"; continue; }

      item.status = "pending";
      item.target = null;
      item.evidence = null;
      delete item.reason;
    }
  }

  abandonMember(member: string): void {
    for (const item of this.items) {
      if (item.status !== "pending" || item.evidence?.member !== member) continue;

      if (resultLocksWhenUnknown(item)) item.status = "unknown";
      else item.evidence = null;
    }
  }

  restore(snapshot: Pick<TaskProgressSnapshot, "results" | "runId" | "unrunAttempts">): void {
    // WHY: not cleared here; resuming restores in the same process, where a late outcome can still arrive.
    this.unrun = Array.isArray(snapshot.unrunAttempts) ? snapshot.unrunAttempts.filter(isUnrunAttempt).slice(-MAX_UNRUN_ATTEMPTS).map(attempt => ({ ...attempt })) : [];

    if (!Array.isArray(snapshot.results) || snapshot.results.length > 64) { this.items = [];

 return; }

    this.items = snapshot.results.filter(isTaskResultItem).map(item => {
      let evidence = item.evidence && item.evidence.runId === snapshot.runId && item.evidence.tool === item.tool && item.evidence.target === item.target ? { ...item.evidence } : null;
      const status = item.status === "satisfied" && !evidence || item.status === "pending" && item.evidence && resultLocksWhenUnknown(item) ? "unknown" : item.status;

      if (status === "pending") evidence = null;

      const mapped: TaskResultItem = { id: item.id, description: item.description, tool: item.tool, target: item.target, status, evidence };

      if (item.supersededBy) mapped.supersededBy = item.supersededBy;

      if (item.reason) mapped.reason = item.reason;

      return mapped;
    });
  }

  noteStart(input: { toolCallId: string; name: string; target: string | null; member: string; runId: string | null; description?: string; effectful?:boolean; recordResult?:boolean }): void {
    if (!input.runId) return;

    if(this.items.some(item=>item.evidence?.toolCallId===input.toolCallId&&item.evidence.member===input.member&&item.evidence.runId===input.runId))return;
    const resolved = this.resolveStartItem(input);

    if (!resolved) return;
    const { item, prior } = resolved;
    this.beforeAttempt.set(`${input.member}:${input.toolCallId}`, prior);
    item.status = "pending";
    delete item.reason;
    const evidence: TaskResultEvidence = { toolCallId: input.toolCallId, tool: input.name, target: input.target, member: input.member, runId: input.runId, observedAt: this.clock() };

    if (input.effectful && !isWriteTool(input.name)) evidence.effectful = true;
    item.evidence = evidence;
  }

  private resolveStartItem(input: { name: string; target: string | null; description?: string; effectful?:boolean; recordResult?:boolean }): { item: TaskResultItem; prior: TaskResultItem | null } | null {
    const binding = selectResultBinding(this.items, input.name, input.target, input.description);

    if (binding.kind === "exact" || binding.kind === "rebind") {
      const item = this.items.find(candidate => candidate.id === binding.itemId)!;
      const prior = { ...item };

      if (binding.kind === "rebind") item.target = input.target;

      return { item, prior };
    }

    if (binding.kind !== "create") return null;

    if ((!isWriteTool(input.name)&&!input.effectful&&!input.recordResult) || (AUTO_RESULT_EXCLUDED_TOOLS.has(input.name)&&!input.effectful) || this.items.length >= MAX_TASK_RESULTS) return null;

    const item: TaskResultItem = {
      id: this.nextAutoId(),
      description: input.description ?? deriveResultDescription(input.name, undefined, input.target),
      tool: input.name,
      target: input.target,
      status: "pending",
      evidence: null,
    };

    this.items.push(item);

    return { item, prior: null };
  }

  noteEnd(input: { toolCallId: string; name: string; target: string | null; member: string; runId: string | null; failed: boolean; executionFact?: import("../../shared/protocol.js").ToolExecutionFact; effectful?:boolean; submitPressed?:true; sendConfirmed?:true; callKey?: string; reason?: string; unrun?: { heldReason?: HeldReason; repeatsStep?: true } }): void {
    if (!input.runId) return;
    const key = `${input.member}:${input.toolCallId}`;
    const prior = this.beforeAttempt.get(key) ?? null;
    this.beforeAttempt.delete(key);
    const write=resultLocksWhenUnknown({tool:input.name,evidence:{effectful:input.effectful}});
    let item = this.items.find(candidate => (candidate.status === "pending" || candidate.status === "unknown") && candidate.evidence?.toolCallId === input.toolCallId && candidate.evidence.member === input.member && candidate.evidence.tool === input.name && candidate.evidence.runId === input.runId && candidate.evidence.target === input.target);

    if(!item&&write&&(input.failed||input.executionFact==='unknown')&&input.executionFact!=='not_executed'&&!input.unrun&&this.items.length<MAX_TASK_RESULTS){
      item={id:this.nextAutoId(),description:deriveResultDescription(input.name,undefined,input.target),tool:input.name,target:input.target,status:'pending',evidence:null};
      this.items.push(item);
    }

    const usable = item && resultCanUseExecution(item.status === "unknown" ? {...item,status:"pending"} : item, input.name, input.target) ? item : null;

    if (!input.failed && input.executionFact !== 'not_executed') {
      this.noteDone({ tool: input.name, target: input.target, description: usable?.description, sendConfirmed: input.sendConfirmed, callKey: input.callKey });
    }

    // WHY: trying without running leaves what is already owed (a registered step, an unconfirmed write, a real failure) exactly as it was.
    if (input.unrun) {
      const attempt: UnrunAttempt = { tool: input.name, target: input.target, description: usable?.description ?? deriveResultDescription(input.name, undefined, input.target), ...(input.callKey ? { callKey: input.callKey } : {}) };
      if (usable) this.withdraw(usable, prior);
      const heldReason = input.unrun.heldReason;
      const owed = !!heldReason || resultLocksWhenUnknown({ tool: input.name, evidence: { effectful: input.effectful } });

      if (owed && !input.unrun.repeatsStep) this.noteUnrun(heldReason ? { ...attempt, heldReason } : attempt);

      return;
    }

    if (!usable) return;
    item = usable;

    if (!input.failed) {
      delete item.reason;

      if (input.executionFact === "not_executed") {
        if (prior) this.withdraw(item, prior);
        else { item.status = "pending"; item.evidence = null; }

        return;
      } else {
        item.status = write&&input.executionFact==='unknown'?'unknown':"satisfied";
      }
    } else {
      if (input.reason) item.reason = input.reason;
      else delete item.reason;
      if (input.name === "page_translation" && input.executionFact === "executed") {
        item.status = "blocked";
      } else if (write) {
        item.status = "unknown";
      } else {
        item.status = "blocked";
      }
    }

    const evidence: TaskResultEvidence = { toolCallId: input.toolCallId, tool: input.name, target: input.target, member: input.member, runId: input.runId, observedAt: this.clock() };

    if (input.effectful && !isWriteTool(input.name)) evidence.effectful = true;
    if (input.name === "fill" && input.submitPressed && !input.failed) evidence.submitPressed = true;
    // WHY: a late outcome arrives without the call's parameters, so the mark waits here for it.
    if (item.status === "unknown" && input.callKey) evidence.callKey = input.callKey;
    item.evidence = evidence;

    // WHY: an unknown outcome may still arrive as "never ran", and then what this call replaced has to come back.
    if (item.status === "unknown") this.beforeAttempt.set(key, prior);
  }

  resolveLateResult(input: { toolCallId: string; runId: string; ok: boolean; data?: unknown; executionFact?:import('../../shared/protocol.js').ToolExecutionFact; heldReason?: HeldReason; sendConfirmed?: true }): boolean {
    if(input.executionFact==='unknown'||!input.ok&&input.executionFact!=='not_executed')return false;
    const item = this.items.find(candidate => candidate.status === "unknown" && candidate.evidence?.toolCallId === input.toolCallId && candidate.evidence.runId === input.runId);

    if (!item) return false;

    if (input.executionFact === 'not_executed') {
      if (input.heldReason || resultLocksWhenUnknown(item)) this.noteUnrun({ tool: item.tool, target: item.target, description: item.description, ...(input.heldReason ? { heldReason: input.heldReason } : {}), ...(item.evidence?.callKey ? { callKey: item.evidence.callKey } : {}) });
      const key = `${item.evidence!.member}:${input.toolCallId}`;
      const prior = this.beforeAttempt.get(key);

      // WHY: with nothing known about what came before, the record stays rather than risk erasing a send that ran.
      if (prior !== undefined) this.withdraw(item, prior);
      this.beforeAttempt.delete(key);

      return true;
    }

    this.noteDone({ tool: item.tool, target: item.target, description: item.description, sendConfirmed: input.sendConfirmed, callKey: item.evidence?.callKey });
    item.status = 'satisfied';
    delete item.reason;

    return true;
  }
}

export function createTaskResultsTool(opts: {
  getSnapshot: () => TaskProgressSnapshot;
  register: (items: TaskResultRegistration[]) => void;
  isToolActive?: (name: string) => boolean;
  toolHasTarget?: (name: string) => boolean;
}): ToolDefinition {
  return defineTool({
    name: "record_task_results",
    label: "Record execution steps",
    description:
      "Optionally name EXECUTION steps and their receipts. These entries cannot establish that the user request is complete. This is optional: observing and acting do not require registration, and executed actions are recorded automatically from their real receipts. With one unlocated pending item per tool, the actual target binds to it at execution time; use this tool to name the plan, not to unlock actions. On a user correction, UPDATE the existing pending item using its SAME id and new description/target. IDs are opaque: even an id containing the old object name must be reused. A new id ADDS an obligation and cannot replace an old one. If you change the implementation method, update the SAME still-pending id with the new tool/target BEFORE executing it (for example click to browser_run); do not leave an obsolete click obligation behind. These entries track execution receipts, not independent business success; verify the actual requested state with read_element expect or a relevant page observation. Declare intent only. Each item names an existing executable tool and, once located, its selector. Description is the human outcome, target is the locator. For tools with a target parameter, use target null until observation binds it. For tools without a target parameter, target null represents the tool invocation itself. This tool does not write the page or mark results complete. Do not register this tool or send_user_message as evidence.",
    parameters: Type.Object({
      results: Type.Array(Type.Object({
        id: Type.String({ description: "Stable opaque id. On correction reuse the existing id, even when its wording mentions the old target." }),
        description: Type.String({ description: "Short execution-step description; not a user-goal completion claim or selector" }),
        tool: Type.String({ description: "Existing executable tool that will produce this result" }),
        target: Type.Optional(Type.Union([Type.String({ description: "Exact tool target parameter (CSS or @ref), not object text" }), Type.Null()], { description: "Omit until located or when the tool has no target parameter. Copy the exact upcoming target after observation." })),
      }), {maxItems:64}),
    }),
    execute: async (_id, params) => {
      const registered: TaskResultRegistration[] = [];

      for (const raw of params.results ?? []) {
        if (isResultMetaTool(raw?.tool)) throw new Error(`不能把 ${raw.tool} 登记为结果证据。`);
        const intent = normalizeTaskResultRegistration(raw);

        if (!intent) throw new Error("结果登记无效：需要稳定编号、说明、现有执行工具和可选目标，不能把完成状态写进来。");

        if (opts.isToolActive && !opts.isToolActive(intent.tool)) throw new Error(`工具 ${intent.tool} 当前未启用，结果未登记。`);

        if (opts.toolHasTarget && !opts.toolHasTarget(intent.tool) && intent.target !== null) throw new Error(`${intent.tool}没有target参数，该结果target必须填null；对象说明写在description里。`);
        registered.push(intent);
      }

      opts.register(registered);
      const snapshot = opts.getSnapshot();
      const details = { executionState: snapshot.executionState ?? snapshot.resultState ?? "unregistered", resultState: snapshot.resultState ?? "unregistered", results: withoutFailureReasons(snapshot.results ?? []) };

      return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
    },
  });
}
