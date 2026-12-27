import { createHash } from 'node:crypto';
import { taskRequirementId, isTaskGoalPlan, type TaskGoalPlan } from '../../shared/task-goals.js';

function goalRevision(requirements: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(requirements)).digest('hex');
}

export class TaskGoalBook {
  private plan: TaskGoalPlan | undefined;

  clear(): void { this.plan = undefined; }

  snapshot(): TaskGoalPlan | undefined { return this.plan ? structuredClone(this.plan) : undefined; }

  require(requirements: readonly string[]): void {
    if (!requirements.length) return;
    const revision = goalRevision(requirements);

    if (this.plan?.revision === revision) return;
    // WHY: 原始要求最多 64 条，兼容旧检查点的目标上限为 32。超出时只合并最早一组的索引，原文仍在 recoveryInput。
    const offset = Math.max(0, requirements.length - 32);
    const ids = requirements.map((_, index) => taskRequirementId(index));
    this.plan = {
      revision, coverage: 'unplanned',
      goals: requirements.slice(offset).map((text, index) => ({
        id: ids[offset + index]!,
        description: (text.length > 160 ? text.slice(0,159) + '…' : text) || '核对用户要求',
        criterion: '按先后核对仍然有效的要求，后来的修改只替换发生冲突的部分',
        requirements: index ? [ids[offset + index]!] : ids.slice(0, offset + 1),
        kind: 'condition', status: 'pending',
      })),
    };
  }

  restore(plan: TaskGoalPlan | undefined, refresh = true): void {
    if (plan !== undefined && !isTaskGoalPlan(plan)) throw new Error('用户目标检查点无效');
    this.plan = plan ? structuredClone(plan) : undefined;

    for (const goal of this.plan?.goals ?? []) {
      if (refresh && goal.status === 'satisfied' && !['material','answer'].includes(goal.kind)) {
        goal.status = 'pending';
        goal.reason = '恢复后需要重新核对当前页面';
        delete goal.evidence;
      }
    }
  }

  recordAnswerDelivery(id: string, at: number): void {
    if (this.plan?.coverage !== 'verified') return;

    for (const goal of this.plan.goals) {
      if (goal.kind === 'answer' && goal.status !== 'satisfied') {
        const next = { ...goal, status: 'satisfied' as const, reason: '答复已正式交付', evidence: { observationId: id, tabId: null, verifiedAt: at } };
        if (!isTaskGoalPlan({ ...this.plan, goals: this.plan.goals.map(g => g.id === goal.id ? next : g) })) throw new Error('核验证据无效');
        Object.assign(goal, next);
      }
    }
  }

  invalidatePage(tabId: number | null): void {
    for (const goal of this.plan?.goals ?? []) {
      if (['material','answer'].includes(goal.kind) || goal.status !== 'satisfied' || (tabId !== null && goal.evidence?.tabId !== tabId)) continue;
      goal.status = 'pending';
      goal.reason = '页面发生后续操作，需要重新核对';
      delete goal.evidence;
    }
  }
}
