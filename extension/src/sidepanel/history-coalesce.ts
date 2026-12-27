import type { PanelHistoryEntry, PanelHistoryServerMessage } from "../relay.js";
import type { TaskHistoryEntry } from "../../../shared/task-history.js";

type TextDeltaServerMessage = Extract<PanelHistoryServerMessage, { type: "agent_event" }> & {
  event: Extract<Extract<PanelHistoryServerMessage, { type: "agent_event" }>["event"], { kind: "text_delta" }>;
};

type TextDeltaHistoryEntry = PanelHistoryEntry & {
  item: { kind: "server"; msg: TextDeltaServerMessage };
};

export interface CoalescedHistoryStep {
  entry: PanelHistoryEntry;
  seqs: number[];
  lastSeq: number;
}

function isTextDeltaEntry(entry: PanelHistoryEntry): entry is TextDeltaHistoryEntry {
  return entry.item.kind === "server"
    && entry.item.msg.type === "agent_event"
    && entry.item.msg.event.kind === "text_delta";
}

function sameDeltaStream(a: TextDeltaServerMessage, b: TextDeltaServerMessage): boolean {
  return a.conversationId === b.conversationId
    && a.sessionId === b.sessionId
    && a.runId === b.runId;
}

// WHY: 重放历史时连续 text_delta 逐条触发整段 Markdown/DOMPurify/高亮会退化为 O(K^2)；预合并为单次写入并保留全部原始 seq，既加速重放又不遗漏单条删除所需的 seq 映射。
export function coalesceHistoryEntries(entries: readonly PanelHistoryEntry[], afterSeq: number): CoalescedHistoryStep[] {
  const out: CoalescedHistoryStep[] = [];
  let seenSeq = afterSeq;
  let open: { first: TextDeltaHistoryEntry; parts: string[]; seqs: number[]; lastSeq: number } | null = null;

  const flush = () => {
    if (!open) return;
    if (open.seqs.length === 1) {
      out.push({ entry: open.first, seqs: open.seqs, lastSeq: open.lastSeq });
    } else {
      const msg = open.first.item.msg;
      const merged: PanelHistoryEntry = {
        ...open.first,
        item: {
          kind: "server",
          msg: {
            ...msg,
            event: { ...msg.event, delta: open.parts.join("") },
          },
        },
      };
      out.push({ entry: merged, seqs: open.seqs, lastSeq: open.lastSeq });
    }
    open = null;
  };

  for (const entry of entries) {
    if (entry.seq <= seenSeq) continue;
    seenSeq = entry.seq;

    if (isTextDeltaEntry(entry)) {
      if (open && sameDeltaStream(open.first.item.msg, entry.item.msg)) {
        open.parts.push(entry.item.msg.event.delta);
        open.seqs.push(entry.seq);
        open.lastSeq = entry.seq;
      } else {
        flush();
        open = {
          first: entry,
          parts: [entry.item.msg.event.delta],
          seqs: [entry.seq],
          lastSeq: entry.seq,
        };
      }
      continue;
    }

    flush();
    out.push({ entry, seqs: [entry.seq], lastSeq: entry.seq });
  }

  flush();
  return out;
}

export function indexLatestTasks(tasks: readonly TaskHistoryEntry[]): Map<string, TaskHistoryEntry> {
  const byConversation = new Map<string, TaskHistoryEntry>();
  for (const task of tasks) {
    const existing = byConversation.get(task.conversationId);
    if (!existing || task.endedAt > existing.endedAt) byConversation.set(task.conversationId, task);
  }
  return byConversation;
}

// WHY: 当增量不含星号与换行时，不可能闭合新的粗体标记或触发多换行折叠，可直接 O(1) 追加到末尾文本节点。
export function canAppendTraceFast(delta: string): boolean {
  return delta.length > 0 && !delta.includes("*") && !delta.includes("\n");
}
