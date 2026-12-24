import { randomUUID } from "node:crypto";
import type { CheckTrace } from "./answer-check-host.js";
import type { GoalCheckTrace, GoalCheckTraceContext } from "./goal-check.js";

type PageRead = { ok: boolean; tabId: number | null; url?: string; chars?: number; error?: string };

export class GoalCheckLog {
  pageRead: PageRead | null = null;
  private readonly checks: GoalCheckTrace[] = [];
  private readonly correlation: ReturnType<CheckTrace["traceCorrelation"]>;
  private rootId: string | null = null;
  private written = 0;

  constructor(private readonly trace: CheckTrace) {
    this.correlation = trace.traceCorrelation();
  }

  get last(): GoalCheckTrace | undefined {
    return this.checks.at(-1);
  }

  begin(startedAt = Date.now()): GoalCheckTraceContext {
    return this.context(undefined, startedAt);
  }

  followUp(): GoalCheckTraceContext {
    return this.context(this.rootId ?? undefined, Date.now());
  }

  adjustLast(rule: string, verdict: GoalCheckTrace["verdict"]): void {
    const check = this.last;

    if (!check) return;
    check.decidedBy = `host:${rule}`;
    check.adjustedBy = check.adjustedBy ? `${check.adjustedBy}+${rule}` : rule;
    check.verdict = verdict;
  }

  record(type: string, data: Record<string, unknown>): void {
    this.trace.recordAt(this.correlation, type, data);
  }

  flush(last: { attempt?: number; pageMovedTo?: string; overBudget?: boolean; progressVersion?: number } = {}): void {
    const pending = this.checks.slice(this.written);

    for (const [index, check] of pending.entries()) {
      const extra = index === pending.length - 1 ? last : {};
      this.record("goal_check", {
        ...check, ...check.verdict, attempt: extra.attempt ?? null,
        ...(this.pageRead ? { pageRead: this.pageRead } : {}),
        ...(extra.pageMovedTo ? { pageMovedTo: extra.pageMovedTo } : {}),
        ...(extra.overBudget ? { overBudget: true } : {}),
        ...(extra.progressVersion !== undefined ? { progressVersion: extra.progressVersion } : {}),
      });
    }

    this.written = this.checks.length;
  }

  private context(parentCheckId: string | undefined, startedAt: number): GoalCheckTraceContext {
    const checkId = randomUUID();

    if (!parentCheckId) this.rootId ??= checkId;

    return {
      checkId, ...(parentCheckId ? { parentCheckId } : {}), startedAt,
      savePrompt: (hash, text) => this.trace.prompt(hash, text),
      record: check => { this.checks.push(check); },
    };
  }
}
