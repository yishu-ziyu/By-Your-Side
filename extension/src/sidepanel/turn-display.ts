import type { TaskReceipt } from "../../../shared/task-actions.js";

export interface TurnPageChipInput {
  text: string;
  pageName: string;
  pageTitleKey: string;
  prevPageTitleKey: string | null;
  hasSelection: boolean;
  hasExplicitPages: boolean;
}

const PAGE_DEICTIC = /(?:这页|本页|当前页|这个网页|这网页|当前网页|这篇|这段|这一段|页面上|这上面|网页里|翻译|总结|概括|提炼|解读|核对这|帮我看|看一下这|this page|current page|this article|translate|summarize)/i; // WHY: hardcode-ok 纯界面展示过滤，仅决定是否显示「来自页面」标签，不影响模型上下文或路由

const LATIN_WORD = /[a-z0-9]{3,}/gi;

const CJK_RUN = /[\u4e00-\u9fff]{2,}/g;

export const MAX_VISIBLE_CARD_ACTIONS = 2;

function sharesPageTopic(text: string, pageName: string): boolean {
  const lowerName = pageName.toLowerCase();
  const latinWords = text.toLowerCase().match(LATIN_WORD) ?? [];
  if (latinWords.some((word) => lowerName.includes(word))) return true;
  const cjkRuns = text.match(CJK_RUN) ?? [];
  let hits = 0;
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      if (pageName.includes(run.slice(i, i + 2))) hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

export function shouldShowTurnPageChip(input: TurnPageChipInput): boolean {
  const name = input.pageName.trim();
  if (!name) return false;
  if (input.hasSelection || input.hasExplicitPages) return true;
  if (input.prevPageTitleKey !== null && input.prevPageTitleKey === input.pageTitleKey) return false;
  const text = input.text.trim();
  if (!text) return false;
  if (PAGE_DEICTIC.test(text)) return true;
  return sharesPageTopic(text, name);
}

export function isForkDecisionSuppressed(receipt: TaskReceipt): boolean {
  if (!receipt.newConversationRequest || receipt.status !== "rejected") return false;
  if (receipt.busyConflict) return true;
  return receipt.message.includes("当前任务还在执行"); // WHY: hardcode-ok 兼容已落盘历史回执，仅抑制普通忙锁而非页面归用户或网页关注
}

export function isCollapsedQueuedStart(receipt: TaskReceipt, selectedConversationId: string): boolean {
  return receipt.conversationId === selectedConversationId && receipt.action === "start" && receipt.status === "queued";
}

export function splitCardActions<T>(buttons: readonly T[]): { visible: T[]; overflow: T[] } {
  return {
    visible: buttons.slice(0, MAX_VISIBLE_CARD_ACTIONS),
    overflow: buttons.slice(MAX_VISIBLE_CARD_ACTIONS),
  };
}
