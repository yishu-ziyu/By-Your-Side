import type { AgentUiEvent } from "../../../shared/protocol.js";
import type { TaskReceipt } from "../../../shared/task-actions.js";
import type { PanelHistoryEntry, UserTurnContext } from "../relay.js";

export type StreamChannel = "transcript" | "ephemeral" | "gate" | "inspector" | "drop";

export interface EventChannelDecision {
  channel: StreamChannel;
  durable: boolean;
}

export interface TurnPageChipInput {
  text: string;
  pageName: string;
  pageTitleKey: string;
  prevPageTitleKey: string | null;
  hasSelection: boolean;
  hasExplicitPages: boolean;
}

export interface ProjectedTurn {
  seq: number;
  userText: string;
  showPageChip: boolean;
  hasProcess: boolean;
  toolCount: number;
  answerText: string | null;
  hasActions: boolean;
  inspectorCount: number;
  settled: boolean;
  ephemeralAck: string | null;
}

export interface ConversationProjection {
  turns: ProjectedTurn[];
  activeGate: string | null;
  inspectorTotal: number;
  ephemeralStatus: string | null;
  lastPageTitleKey: string | null;
}

const PAGE_DEICTIC = /(?:这页|本页|当前页|这个网页|这网页|当前网页|这篇|这段|这一段|页面上|这上面|网页里|翻译|总结|概括|提炼|解读|核对这|帮我看|看一下这|this page|current page|this article|translate|summarize)/i; // WHY: hardcode-ok 纯界面展示过滤，仅决定是否显示「来自页面」标签，不影响模型上下文或路由

const LATIN_WORD = /[a-z0-9]{3,}/gi;

const CJK_RUN = /[\u4e00-\u9fff]{2,}/g;

export const MAX_DURABLE_SLOTS_PER_TURN = 4;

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

export function classifyAgentEvent(event: AgentUiEvent, selectedConversationId: string): EventChannelDecision {
  switch (event.kind) {
    case "user_delivery":
      return event.delivery.kind === "ack"
        ? { channel: "ephemeral", durable: false }
        : { channel: "transcript", durable: true };
    case "user_delivery_stream":
      return event.stream.kind === "ack"
        ? { channel: "ephemeral", durable: false }
        : { channel: "transcript", durable: true };
    case "text_delta":
    case "artifact":
      return { channel: "transcript", durable: true };
    case "send_confirm_wait":
    case "guide_wait":
    case "error":
      return { channel: "gate", durable: false };
    case "goal_check":
      return event.status === "open" && event.canContinue
        ? { channel: "gate", durable: false }
        : { channel: "ephemeral", durable: false };
    case "memory":
    case "memory_ask":
    case "site_notes":
    case "answer_sources":
    case "fact_check":
    case "context_usage":
      return { channel: "inspector", durable: false };
    case "notice": {
      if (event.progress || event.aside) return { channel: "ephemeral", durable: false };
      if (event.receipt) {
        if (event.receipt.needsModel) return { channel: "gate", durable: false };
        if (isCollapsedQueuedStart(event.receipt, selectedConversationId)) return { channel: "ephemeral", durable: false };
        if (isForkDecisionSuppressed(event.receipt)) return { channel: "drop", durable: false };
        if (event.receipt.newConversationRequest && event.receipt.status === "rejected") return { channel: "gate", durable: false };
        return { channel: "ephemeral", durable: false };
      }
      return { channel: "ephemeral", durable: false };
    }
    case "execution_feedback":
      return { channel: "drop", durable: false };
    default:
      return { channel: "ephemeral", durable: false };
  }
}

export function countDurableSlots(turn: ProjectedTurn): number {
  let slots = 1;
  if (turn.hasProcess) slots += 1;
  if (turn.answerText !== null) slots += 1;
  if (turn.hasActions) slots += 1;
  return slots;
}

export function splitCardActions<T>(buttons: readonly T[]): { visible: T[]; overflow: T[] } {
  return {
    visible: buttons.slice(0, MAX_VISIBLE_CARD_ACTIONS),
    overflow: buttons.slice(MAX_VISIBLE_CARD_ACTIONS),
  };
}

export function createEmptyProjection(): ConversationProjection {
  return {
    turns: [],
    activeGate: null,
    inspectorTotal: 0,
    ephemeralStatus: null,
    lastPageTitleKey: null,
  };
}

function pageKeyOf(context: UserTurnContext | undefined): { pageName: string; pageTitleKey: string } {
  if (!context) return { pageName: "", pageTitleKey: "" };
  let host = "";
  try {
    host = context.url ? new URL(context.url).host.replace(/^www\./, "") : "";
  } catch {
    host = "";
  }
  const pageName = (context.title || host).trim();
  const pageTitleKey = [context.title, context.url].filter(Boolean).join("\n");
  return { pageName, pageTitleKey };
}

export function reduceProjection(state: ConversationProjection, entry: PanelHistoryEntry, selectedConversationId: string): ConversationProjection {
  const turns = state.turns.map((t) => ({ ...t }));
  let { activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey } = state;

  if (entry.item.kind === "user") {
    const prev = turns.at(-1);
    if (prev) prev.ephemeralAck = null;
    const { pageName, pageTitleKey } = pageKeyOf(entry.item.context);
    const showPageChip = shouldShowTurnPageChip({
      text: entry.item.text,
      pageName,
      pageTitleKey,
      prevPageTitleKey: lastPageTitleKey,
      hasSelection: !!entry.item.context?.selection,
      hasExplicitPages: !!(entry.item.context?.pages && entry.item.context.pages.length > 0),
    });
    if (showPageChip && pageTitleKey) lastPageTitleKey = pageTitleKey;
    turns.push({
      seq: entry.seq,
      userText: entry.item.text,
      showPageChip,
      hasProcess: false,
      toolCount: 0,
      answerText: null,
      hasActions: false,
      inspectorCount: 0,
      settled: false,
      ephemeralAck: null,
    });
    return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };
  }

  const msg = entry.item.msg;
  if (msg.type !== "agent_event") return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };

  const ev = msg.event;
  const decision = classifyAgentEvent(ev, selectedConversationId);
  const current = turns.at(-1);

  if (decision.channel === "inspector") {
    inspectorTotal += 1;
    if (current) current.inspectorCount += 1;
    return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };
  }

  if (decision.channel === "gate") {
    if (ev.kind === "send_confirm_wait") activeGate = ev.waiting ? "send_confirm" : null;
    else if (ev.kind === "guide_wait") activeGate = ev.waiting ? "guide_wait" : null;
    else activeGate = ev.kind;
    return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };
  }

  if (decision.channel === "transcript") {
    if (ev.kind === "user_delivery" && current) {
      current.answerText = ev.delivery.text;
      current.hasActions = ev.delivery.text.trim().length > 0;
      current.ephemeralAck = null;
      if (current.toolCount === 0) current.hasProcess = false;
      activeGate = null;
    } else if (ev.kind === "user_delivery_stream" && current) {
      current.answerText = ev.stream.text;
    } else if (ev.kind === "text_delta" && current) {
      current.answerText = (current.answerText ?? "") + ev.delta;
    }
    return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };
  }

  if (decision.channel === "ephemeral") {
    if (ev.kind === "tool_start" && current) {
      current.toolCount += 1;
      current.hasProcess = true;
      ephemeralStatus = ev.name;
    } else if (ev.kind === "user_delivery" && ev.delivery.kind === "ack" && current && !current.settled) {
      current.ephemeralAck = ev.delivery.text;
      ephemeralStatus = ev.delivery.text;
    } else if (ev.kind === "agent_end") {
      ephemeralStatus = null;
      if (current) {
        current.settled = true;
        current.ephemeralAck = null;
        if (current.toolCount === 0) current.hasProcess = false;
      }
    } else if (ev.kind === "notice" && ev.receipt && isCollapsedQueuedStart(ev.receipt, selectedConversationId)) {
      ephemeralStatus = ev.receipt.message;
    }
  }

  return { turns, activeGate, inspectorTotal, ephemeralStatus, lastPageTitleKey };
}

export function projectConversationTurns(entries: readonly PanelHistoryEntry[], selectedConversationId: string): ConversationProjection {
  return entries.reduce((acc, entry) => reduceProjection(acc, entry, selectedConversationId), createEmptyProjection());
}
