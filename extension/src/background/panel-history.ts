import { isAttachment, isLeadSession, type Attachment, type HistoryBoundary } from "../../../shared/protocol.js";
import type { ReadingTranscript } from "../../../shared/reading.js";
import type { PanelHistoryEntry, PanelHistoryItem, PanelHistoryServerMessage } from "../relay.js";
import { toolStartForUi } from "../../../shared/tool-event-for-ui.js";
import { toolEndForUi } from "../../../shared/user-facing.js";

import {AnswerSourceTurns, capturedCite, extractProseCites, type AnswerSource, type AnswerSourceMap} from "../../../shared/answer-source.js";
import {blockCites, hasAnswerSketch, splitAnswer} from "../../../shared/answer-cards.js";

function sourceWindows(entries: PanelHistoryEntry[]): Map<AnswerSource, AnswerSource> {
  const turns = new AnswerSourceTurns();
  const ranges=new Map<AnswerSource,Array<{start:number;end:number}>>();
  const collect=(cite:{source:string;anchor:string}, originals: AnswerSourceMap)=>{
    const match=capturedCite(cite,originals);
    if (!match) return;
    const list=ranges.get(match.source) ?? [];
    list.push({start:Math.max(0,match.start-500),end:Math.min(match.source.text.length,match.end+1200)});
    ranges.set(match.source,list);
  };
  // WHY: 同一个节点名可以在下一条回答里重用。只拼接同一段输出的增量，不能把独立回复当成一张卡片。
  const read = (text: string, sources: AnswerSourceMap) => {
    if (!text.includes("<cite")) return;
    for (const part of splitAnswer(text)) {
      if ("prose" in part) for (const cite of extractProseCites(part.prose)) collect(cite, sources);
      if ("card" in part && part.card) for (const block of part.card.blocks) {
        for (const cite of blockCites(block)) collect(cite, sources);
      }
    }
  };
  let pending = "";
  let previous: AnswerPiece | null = null;
  let pendingSources: AnswerSourceMap = turns.current;
  const flush = () => {
    read(pending, pendingSources);
    pending = "";
    previous = null;
  };

  for (const { item } of entries) {
    const piece = answerPiece(item);
    if (piece) {
      if (previous && (piece.runId !== previous.runId || piece.sessionId !== previous.sessionId || piece.conversationId !== previous.conversationId)) flush();
      turns.select(piece.runId);
      pendingSources = turns.current;
      pending += piece.event.delta;
      previous = piece;
      continue;
    }
    if (item.kind === "user") { flush(); turns.beginTurn(); continue; }
    if (item.msg.type !== "agent_event") {
      if (item.msg.type === "status" && item.msg.state === "idle") flush();
      continue;
    }
    const event = item.msg.event;
    if (event.kind === "answer_sources" || event.kind === "user_delivery" || event.kind === "user_delivery_stream" || event.kind === "fact_check") turns.select(item.msg.runId);
    if (event.kind === "answer_sources") turns.receive(event.sources);
    else if (event.kind === "user_delivery") { flush(); read(event.delivery.text, turns.current); }
    else if (event.kind === "user_delivery_stream") read(event.stream.text, turns.current);
    else if (event.kind === "fact_check" && event.replacement) read(event.replacement, turns.current);
    else if (["agent_start", "agent_end", "turn_start", "turn_end", "tool_start", "run_stopped"].includes(event.kind)) flush();
  }
  flush();
  const windows = new Map<AnswerSource, AnswerSource>();
  for (const [source, spans] of ranges) {
    const merged:Array<{start:number;end:number}>=[];
    for(const span of spans.sort((a,b)=>a.start-b.start)) {
      const last=merged.at(-1);
      if (last && last.end >= span.start) last.end=Math.max(last.end,span.end);
      else merged.push(span);
    }
    const text = merged.map(span => source.text.slice(span.start, span.end)).join("\n…\n");
    windows.set(source, source.window || text === source.text ? source : { ...source, text, window: { length: source.text.length, spans: merged } });
  }
  return windows;
}

const DEFAULT_PANEL_HISTORY_LIMIT = 5_000;

export const HISTORY_PERSIST_BUDGET_BYTES = 256 * 1024;

export type StoredPanelHistory = { updatedAt: number; entries: PanelHistoryEntry[]; seqFloor?: number; deletedDeliveryIds?: string[]; waiting?: WaitingExchange[] };

export type WaitingExchange = { text: string; answer: string; attachments: Attachment[]; transcript?: ReadingTranscript };

export function exchangeRows({ text, answer, attachments }: WaitingExchange, conversationId: string): PanelHistoryItem[] {
  const server = (msg: PanelHistoryServerMessage): PanelHistoryItem => ({ kind: "server", msg: { ...msg, conversationId } });

  return [
    { kind: "user", text, ...(attachments.length ? { attachments } : {}) },
    server({ type: "agent_event", event: { kind: "agent_start" } }),
    server({ type: "agent_event", event: { kind: "text_delta", delta: answer } }),
    server({ type: "agent_event", event: { kind: "agent_end" } }),
    server({ type: "status", state: "idle" }),
  ];
}

export function storedExchanges(value: unknown): WaitingExchange[] {
  const list = (value as StoredPanelHistory | null | undefined)?.waiting;

  return Array.isArray(list) ? list.filter((item) => typeof item?.text === "string" && typeof item.answer === "string" && Array.isArray(item.attachments)) : [];
}

const SEQ_RESERVE = 1_000;

const JOINED_ANSWER_MAX = 16_000;

const MAX_DELETED_DELIVERY_IDS = 500;

// WHY: computing UTF-8 byte counts directly from UTF-16 code units avoids allocating temporary Uint8Array buffers on every serialized history entry.
function utf8ByteLength(str: string): number {
  let bytes = str.length;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) {
      bytes += 1;
    } else {
      bytes += 2;
      if ((c & 0xfc00) === 0xd800 && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) i += 1;
    }
  }
  return bytes;
}

function entrySerializedSize(entry: PanelHistoryEntry): number {
  return utf8ByteLength(JSON.stringify(entry)) + 1;
}

// SAFETY: 确认卡上将要提交的内容（正文、逐栏清单、请求正文）不进历史条目；记录、清理旧档、恢复都只在这里去掉。
function withoutFormData(item: PanelHistoryItem): PanelHistoryItem {
  if (item?.kind !== "server" || item.msg.type !== "agent_event" || item.msg.event.kind !== "send_confirm_wait") return item;
  const confirm = item.msg.event.confirm;

  if (confirm?.content === undefined && confirm?.fields === undefined && confirm?.body === undefined) return item;
  const { content: _content, fields: _fields, body: _body, ...kept } = confirm;

  return { ...item, msg: { ...item.msg, event: { ...item.msg.event, confirm: kept } } };
}

// WHY: 用户图片附件正文已存进 IDB Blob；SW 历史只留微缩略图与 blobId 引用，避免每张图在 SW 堆与 256KB 落盘窗口重复驻留数 MB Base64。
function compactUserAttachments(item: PanelHistoryItem): PanelHistoryItem {
  if (item?.kind !== "user" || !item.attachments?.length) return item;
  let changed = false;
  const attachments = item.attachments.map(att => {
    if (att.type === "image" && att.blobId && att.dataBase64) {
      changed = true;

      return { ...att, dataBase64: "" };
    }

    return att;
  });

  return changed ? { ...item, attachments } : item;
}

function cleanEntry(entry: PanelHistoryEntry): PanelHistoryEntry | null {
  const item = entry?.item;

  if (item?.kind === "user") {
    const compacted = compactUserAttachments(item);

    return compacted === item ? entry : { ...entry, item: compacted };
  }

  if (item?.kind !== "server" || item.msg.type !== "agent_event") return entry;
  const event = item.msg.event;

  if (event.kind === "thinking_delta") return null;

  if (event.kind === "send_confirm_wait") return { ...entry, item: withoutFormData(item) };

  if (event.kind === "tool_start") return { ...entry, item: { ...item, msg: { ...item.msg, event: toolStartForUi(event) } } };

  if (event.kind === "tool_end" && "resultText" in event) return { ...entry, item: { ...item, msg: { ...item.msg, event: toolEndForUi(event) } } };

  return entry;
}

export function cleanStoredHistory(value: unknown): unknown {
  const list = Array.isArray(value) ? value : (value as StoredPanelHistory | null)?.entries;

  if (!Array.isArray(list)) return value;
  const entries = (list as PanelHistoryEntry[]).flatMap((entry) => { const clean = cleanEntry(entry); return clean ? [clean] : []; });

  return Array.isArray(value) ? entries : { ...(value as StoredPanelHistory), entries };
}

export function historyUpdatedAt(value: unknown): number {
  if (Array.isArray(value)) return 0;
  const at = (value as { updatedAt?: unknown } | null | undefined)?.updatedAt;

  return typeof at === "number" && Number.isFinite(at) ? at : 0;
}

export function historyKeysToDrop(records: Array<{ key: string; updatedAt: number }>, keep: number): string[] {
  return [...records]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(keep)
    .map((record) => record.key);
}

type AgentEventMessage = Extract<PanelHistoryServerMessage, { type: "agent_event" }>;

type AnswerPiece = AgentEventMessage & { event: Extract<AgentEventMessage["event"], { kind: "text_delta" }> };

export function answerPiece(item: PanelHistoryItem): AnswerPiece | null {
  if (item.kind !== "server" || item.msg.type !== "agent_event" || item.msg.event.kind !== "text_delta") return null;

  return { ...item.msg, event: item.msg.event };
}

interface CachedAnswerRun {
  startSeq: number;
  count: number;
  merged: Array<{ entry: PanelHistoryEntry; size: number }>;
}

interface HistoryNode {
  entry: PanelHistoryEntry;
  prev: HistoryNode | null;
  next: HistoryNode | null;
  serializedBytes?: number;
  cachedUserContext?: PanelHistoryItem extends infer T ? (T extends { kind: "user"; context?: infer C } ? C : never) : never;
  cachedThumbChars?: number;
  cachedRun?: CachedAnswerRun;
  streamKey?: string;
  stoppedSketch?: boolean;
  usageKey?: string;
  planKey?: string;
  receiptKey?: string;
  deliveryKey?: string;
  confirmKey?: string;
  live?: PanelHistoryItem;
}

function userThumbChars(item: Extract<PanelHistoryItem, { kind: "user" }>): number {
  let total = 0;
  if (item.attachments) {
    for (const att of item.attachments) {
      if (att.type === "image" && att.thumbnail) total += att.thumbnail.length;
    }
  }
  return total;
}

function nodeSerializedSize(node: HistoryNode): number {
  const { item } = node.entry;
  if (item.kind === "user") {
    // WHY: background turn setup attaches item.context, updates context.pages[].status, and populates att.thumbnail asynchronously in place on user entries after initial flushHistory().
    if (item.context?.pages?.length) {
      node.serializedBytes = undefined;
      return entrySerializedSize(node.entry);
    }
    const thumbChars = userThumbChars(item);
    if (node.serializedBytes !== undefined && node.cachedUserContext === item.context && node.cachedThumbChars === thumbChars) {
      return node.serializedBytes;
    }
    const size = entrySerializedSize(node.entry);
    node.serializedBytes = size;
    node.cachedUserContext = item.context;
    node.cachedThumbChars = thumbChars;
    return size;
  }
  if (node.serializedBytes !== undefined) return node.serializedBytes;
  const size = entrySerializedSize(node.entry);
  node.serializedBytes = size;
  return size;
}

function addToIndex(map: Map<string, Set<HistoryNode>>, key: string, node: HistoryNode): void {
  let set = map.get(key);

  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(node);
}

function removeFromIndex(map: Map<string, Set<HistoryNode>>, key: string, node: HistoryNode): void {
  const set = map.get(key);

  if (!set) return;
  set.delete(node);

  if (set.size === 0) map.delete(key);
}

function firstInIndex(map: Map<string, Set<HistoryNode>>, key: string): HistoryNode | undefined {
  return map.get(key)?.values().next().value;
}

function conversationKey(conversationId: string | undefined): string {
  return conversationId ?? "";
}

function sliceEntryForSince(entry: PanelHistoryEntry, afterSeq: number): PanelHistoryEntry {
  const shown = entry.pieces?.filter(([seq]) => seq <= afterSeq).at(-1)?.[1] ?? 0;
  const text = shown ? answerPiece(entry.item) : null;

  return shown && text
    ? { ...entry, item: { kind: "server" as const, msg: { ...text, event: { ...text.event, delta: text.event.delta.slice(shown) } } } }
    : entry;
}

function forPanel(node: HistoryNode): PanelHistoryEntry {
  return node.live ? { ...node.entry, item: node.live } : node.entry;
}

// WHY: chunking one contiguous answer run forward keeps merged piece boundaries, seq, and occurredAt identical to full-array joining without scanning entries older than the persistence budget.
function mergeAnswerRun(run: readonly PanelHistoryEntry[]): PanelHistoryEntry[] {
  const out: PanelHistoryEntry[] = [];
  let open: { entry: PanelHistoryEntry & Required<Pick<PanelHistoryEntry, "pieces">>; text: AnswerPiece } | null = null;

  for (const entry of run) {
    const piece = answerPiece(entry.item)!;
    const cuts = entry.pieces ?? [[entry.seq, piece.event.delta.length]];

    if (open && open.text.sessionId === piece.sessionId && open.text.runId === piece.runId && open.text.event.delta.length + piece.event.delta.length <= JOINED_ANSWER_MAX) {
      const shift = open.text.event.delta.length;
      open.entry.pieces.push(...cuts.map(([seq, end]): [number, number] => [seq, end + shift]));
      open.entry.seq = entry.seq;
      open.text.event.delta += piece.event.delta;
    } else {
      const text = { ...piece, event: { ...piece.event } };
      open = { text, entry: { seq: entry.seq, occurredAt: entry.occurredAt, item: { kind: "server", msg: text }, pieces: [...cuts] } };
      out.push(open.entry);
    }
  }

  return out;
}

export class PanelHistory {
  private head: HistoryNode | null = null;
  private tail: HistoryNode | null = null;
  private count = 0;
  private readonly bySeq = new Map<number, HistoryNode>();
  private readonly streamNodes = new Map<string, Set<HistoryNode>>();
  private readonly usageNodes = new Map<string, Set<HistoryNode>>();
  private readonly planNodes = new Map<string, Set<HistoryNode>>();
  private readonly receiptNodes = new Map<string, Set<HistoryNode>>();
  private readonly deliveryNodes = new Map<string, Set<HistoryNode>>();
  private readonly deletedDeliveryIds = new Set<string>();
  private nextSeq = 1;
  // WHY: 确认还没结果时侧栏可能重开，卡上的内容只留在内存里补给它；后台进程没了，这次确认也就没了。
  private readonly openConfirms = new Map<string, HistoryNode>();

  constructor(private readonly limit = DEFAULT_PANEL_HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError("PanelHistory limit must be a positive integer");
    }
  }

  private stopSketch(node: HistoryNode | undefined, runId?: string | null): void {
    if (!node) return;
    const stream = deliveryStream(node.entry.item);
    if (stream && stream.kind !== "ack" && (!runId || stream.runId === runId) && hasAnswerSketch(stream.text)) node.stoppedSketch = true;
  }

  private indexNode(node: HistoryNode): void {
    const item = node.entry.item;
    this.bySeq.set(node.entry.seq, node);

    if (item.kind !== "server" || item.msg.type !== "agent_event") return;
    const conv = conversationKey(item.msg.conversationId);
    const event = item.msg.event;

    if (event.kind === "user_delivery_stream") {
      const key = `${conv}\0${event.stream.id}`;
      if (event.stream.phase === "cancelled") this.stopSketch(firstInIndex(this.streamNodes, key), event.stream.runId);
      node.streamKey = key;
      addToIndex(this.streamNodes, key, node);
    } else if (event.kind === "run_stopped") {
      for (const [key, nodes] of this.streamNodes) {
        if (key.startsWith(`${conv}\0`)) this.stopSketch(nodes.values().next().value, item.msg.runId);
      }
    } else if (event.kind === "context_usage") {
      node.usageKey = conv;
      addToIndex(this.usageNodes, conv, node);
    } else if (event.kind === "user_delivery") {
      const key = `${conv}\0${event.delivery.id}`;
      node.deliveryKey = key;
      addToIndex(this.deliveryNodes, key, node);
    }

    if (event.kind === "notice") {
      if (event.plan) {
        const key = `${conversationKey(event.plan.conversationId)}\0${event.plan.id}`;
        node.planKey = key;
        addToIndex(this.planNodes, key, node);
      }

      if (event.receipt) {
        const key = `${conversationKey(event.receipt.conversationId)}\0${event.receipt.requestId}`;
        node.receiptKey = key;
        addToIndex(this.receiptNodes, key, node);
      }
    }
  }

  private appendNode(entry: PanelHistoryEntry): HistoryNode {
    const node: HistoryNode = { entry, prev: this.tail, next: null };

    if (this.tail) this.tail.next = node;
    else this.head = node;
    this.tail = node;
    this.count += 1;
    this.indexNode(node);

    return node;
  }

  private unlinkNode(node: HistoryNode): void {
    if (node.prev) node.prev.next = node.next;
    else this.head = node.next;

    if (node.next) node.next.prev = node.prev;
    else this.tail = node.prev;

    node.prev = null;
    node.next = null;
    this.count -= 1;
    this.bySeq.delete(node.entry.seq);

    if (node.streamKey !== undefined) removeFromIndex(this.streamNodes, node.streamKey, node);

    if (node.usageKey !== undefined) removeFromIndex(this.usageNodes, node.usageKey, node);

    if (node.planKey !== undefined) removeFromIndex(this.planNodes, node.planKey, node);

    if (node.receiptKey !== undefined) removeFromIndex(this.receiptNodes, node.receiptKey, node);

    if (node.deliveryKey !== undefined) removeFromIndex(this.deliveryNodes, node.deliveryKey, node);

    if (node.confirmKey !== undefined && this.openConfirms.get(node.confirmKey) === node) this.openConfirms.delete(node.confirmKey);
  }

  private trackConfirm(node: HistoryNode, shown: PanelHistoryItem): void {
    if (shown.kind !== "server" || shown.msg.type !== "agent_event" || shown.msg.event.kind !== "send_confirm_wait" || !shown.msg.event.confirm) return;
    const key = `${conversationKey(shown.msg.conversationId)}\0${shown.msg.event.confirm.id}`;
    delete this.openConfirms.get(key)?.live;
    this.openConfirms.delete(key);

    if (!shown.msg.event.waiting) return;
    node.live = shown;
    node.confirmKey = key;
    this.openConfirms.set(key, node);
  }

  private trimToLimit(): void {
    while (this.count > this.limit && this.head) {
      this.unlinkNode(this.head);
    }
  }

  private removeIndexed(map: Map<string, Set<HistoryNode>>, key: string): void {
    const existing = map.get(key);

    if (!existing) return;

    for (const node of [...existing]) this.unlinkNode(node);
  }

  // WHY: 一次重试会经过完整的发送流程。沿用原消息的序号，实时显示和重开历史才都是一条。
  private askedBefore(item: PanelHistoryItem, retryOf?: string): PanelHistoryEntry | undefined {
    if (item.kind !== "user" || !item.requestId) return undefined;
    const ids = [item.requestId, retryOf];
    for (let node = this.tail; node; node = node.prev) {
      const original = node.entry.item;
      if (original.kind === "user" && original.requestId && ids.includes(original.requestId) && original.text === item.text) return node.entry;
    }
    return undefined;
  }

  record(item: PanelHistoryItem, retryOf?: string): PanelHistoryEntry {
    const asked = this.askedBefore(item, retryOf);
    if (asked) return asked;
    const last = this.tail?.entry;

    if (last && sameStatus(last.item, item)) return last;

    if (item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "artifact" && item.msg.event.action === "saved") {
      const { content: _content, ...event } = item.msg.event;
      item = { ...item, msg: { ...item.msg, event } };
    }

    const stream = deliveryStream(item);
    const completed = item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "user_delivery" ? item.msg.event.delivery : null;

    if ((stream || completed) && item.kind === "server") {
      const key = `${conversationKey(item.msg.conversationId)}\0${stream?.id ?? completed!.id}`;
      const previous = firstInIndex(this.streamNodes, key);
      const prior = previous && deliveryStream(previous.entry.item);
      let keep = false;
      if (previous && prior && stream && prior.kind !== "ack" && stream.kind !== "ack") {
        if (previous.stoppedSketch && prior.runId === stream.runId) return previous.entry;
        if (stream.phase === "cancelled" && prior.phase === "streaming" && hasAnswerSketch(prior.text)) {
          if (prior.runId && stream.runId && prior.runId !== stream.runId) return previous.entry;
          // WHY: 保留实际显示过的最后一段和独立的取消事件，不能伪造正式答复。
          keep = true;
        }
      }
      if (!keep) this.removeIndexed(this.streamNodes, key);
    }

    if (contextUsage(item) && item.kind === "server") {
      this.removeIndexed(this.usageNodes, conversationKey(item.msg.conversationId));
    }

    const plan = taskPlan(item);

    if (plan) {
      const key = `${conversationKey(plan.conversationId)}\0${plan.id}`;
      const existingNode = firstInIndex(this.planNodes, key);

      if (existingNode) {
        if (taskPlan(existingNode.entry.item)!.updatedAt >= plan.updatedAt) return existingNode.entry;
        this.unlinkNode(existingNode);
      }
    }

    const receipt = taskReceipt(item);

    if (receipt) {
      const key = `${conversationKey(receipt.conversationId)}\0${receipt.requestId}`;
      const existingNode = firstInIndex(this.receiptNodes, key);

      if (existingNode) {
        const old = taskReceipt(existingNode.entry.item)!;

        if (old.updatedAt >= receipt.updatedAt) return existingNode.entry;
        this.unlinkNode(existingNode);
      }
    }

    const delivery = userDelivery(item);

    if (delivery) {
      const key = `${conversationKey(delivery.conversationId)}\0${delivery.id}`;
      const existingNode = firstInIndex(this.deliveryNodes, key);

      if (existingNode) {
        const existing = existingNode.entry;
        const old = userDelivery(existing.item)!;
        const oldRank = DELIVERY_STATUS_RANK[old.status] ?? -1;
        const newRank = DELIVERY_STATUS_RANK[delivery.status] ?? -1;

        if (newRank > oldRank && existing.item.kind === "server" && existing.item.msg.type === "agent_event") {
          const updated = { ...old, status: delivery.status };
          existing.item = {
            ...existing.item,
            msg: {
              ...existing.item.msg,
              event: {
                ...existing.item.msg.event,
                delivery: updated,
              } as any,
            },
          };
          existingNode.serializedBytes = undefined;
        }

        return existing;
      }
    }

    const shown = item;
    item = compactUserAttachments(withoutFormData(item));
    const entry = { seq: this.nextSeq++, item, occurredAt: Date.now() };
    this.trackConfirm(this.appendNode(entry), shown);
    this.trimToLimit();

    return shown.kind === "server" && shown !== item ? { ...entry, item: shown } : entry;
  }

  markUndelivered(seq: number, original: import("../../../shared/protocol.js").ClientMessage): void {
    const node = this.bySeq.get(seq);

    if (node?.entry.item.kind === "user") {
      node.entry.item.undelivered = { original };
      node.serializedBytes = undefined;
    }
  }

  retryTarget(seq: number, text: string): { original: import("../../../shared/protocol.js").ClientMessage } | "delivered" | "gone" {
    const entry = this.bySeq.get(seq)?.entry;

    if (entry?.item.kind !== "user" || entry.item.text !== text) return "gone";

    return entry.item.undelivered ? { original: entry.item.undelivered.original } : "delivered";
  }

  markDelivered(seq: number): void {
    const node = this.bySeq.get(seq);

    if (node?.entry.item.kind === "user") {
      delete node.entry.item.undelivered;
      node.serializedBytes = undefined;
    }
  }

  hasPersistable(): boolean {
    for (let node = this.tail; node; node = node.prev) {
      const item = node.entry.item;

      if (!(item.kind === "server" && (item.msg.type === "status" || (item.msg.type === "agent_event" && item.msg.event.kind === "thinking_level")))) {
        return true;
      }
    }

    return false;
  }

  // WHY: An async context update can arrive after a panel saw the original sequence. Replay the context without appending another user message.
  recentContexts(afterSeq:number): PanelHistoryEntry[] {
    const out: PanelHistoryEntry[] = [];
    for (let node = this.tail; node && out.length < 16; node = node.prev) {
      if (node.entry.seq <= afterSeq && node.entry.item.kind === "user" && node.entry.item.context) out.push(node.entry);
    }
    return out.reverse();
  }

  since(afterSeq = 0): PanelHistoryEntry[] {
    if (afterSeq <= 0) {
      const out: PanelHistoryEntry[] = [];

      for (let node = this.head; node; node = node.next) {
        out.push(sliceEntryForSince(forPanel(node), afterSeq));
      }

      return out;
    }

    const out: PanelHistoryEntry[] = [];

    for (let node = this.tail; node && node.entry.seq > afterSeq; node = node.prev) {
      out.push(sliceEntryForSince(forPanel(node), afterSeq));
    }

    return out.reverse();
  }

  // WHY: walking backwards from the tail stops as soon as the 256 KB persistence budget fills, avoiding O(N) re-joining and re-serialization of thousands of older entries on every save.
  persistWindow(budgetBytes: number): PanelHistoryEntry[] {
    let windows: Map<AnswerSource, AnswerSource> | undefined;
    const out: PanelHistoryEntry[] = [];
    let bytes = 0;
    let node = this.tail;

    while (node && answerPiece(node.entry.item)) {
      const entry = node.entry;
      const size = nodeSerializedSize(node);

      if (out.length > 0 && bytes + size > budgetBytes) return out.reverse();
      out.push(entry);
      bytes += size;
      node = node.prev;
    }

    while (node) {
      const piece = answerPiece(node.entry.item);

      if (!piece) {
        let entry = node.entry;
        let size = nodeSerializedSize(node);
        const item=entry.item;
        // WHY: 宿主会话保有完整原文。侧栏窗口容纳不下正文时，仅为已核对过的锚点保留上下文。
        if (bytes+size>budgetBytes && item.kind==="server" && item.msg.type==="agent_event" && item.msg.event.kind==="answer_sources") {
          const indexed = windows ??= sourceWindows(this.since());
          const sources = item.msg.event.sources.flatMap(source => indexed.get(source) ?? []);
          entry={...entry,item:{...item,msg:{...item.msg,event:{kind:"answer_sources",sources}}}};
          size=entrySerializedSize(entry);
          if (!sources.length || bytes+size>budgetBytes) { node=node.prev; continue; }
        }
        if (out.length > 0 && bytes + size > budgetBytes) break;
        out.push(entry);
        bytes += size;
        node = node.prev;
        continue;
      }

      const endNode = node;
      let startSeq = node.entry.seq;
      let count = 1;
      node = node.prev;

      while (node) {
        const prevPiece = answerPiece(node.entry.item);

        if (!prevPiece || prevPiece.sessionId !== piece.sessionId || prevPiece.runId !== piece.runId) break;
        startSeq = node.entry.seq;
        count += 1;
        node = node.prev;
      }

      let cached = endNode.cachedRun;
      if (!cached || cached.count !== count || cached.startSeq !== startSeq) {
        const run: PanelHistoryEntry[] = [];
        let cur: HistoryNode | null = endNode;
        for (let k = 0; k < count; k += 1) {
          run.push(cur!.entry);
          cur = cur!.prev;
        }
        run.reverse();
        const merged = mergeAnswerRun(run).map(entry => ({ entry, size: entrySerializedSize(entry) }));
        cached = { startSeq, count, merged };
        endNode.cachedRun = cached;
      }

      let full = false;

      for (let i = cached.merged.length - 1; i >= 0; i -= 1) {
        const { entry, size } = cached.merged[i]!;

        if (out.length > 0 && bytes + size > budgetBytes) {
          full = true;
          break;
        }
        out.push(entry);
        bytes += size;
      }

      if (full) break;
    }

    return out.reverse();
  }

  restore(value: unknown): void {
    const list = Array.isArray(value) ? value : (value as StoredPanelHistory | null)?.entries;

    if (!Array.isArray(list)) return;

    for (const entry of list) {
      if (!entry || !Number.isInteger(entry.seq) || !entry.item || entry.seq < this.nextSeq) continue;
      this.appendNode({ ...entry, item: compactUserAttachments(withoutFormData(entry.item)) });
      this.nextSeq = entry.seq + 1;
    }

    this.trimToLimit();
    const floor = value && typeof value === "object" && "seqFloor" in value ? value.seqFloor : undefined;

    if (typeof floor === "number" && Number.isSafeInteger(floor) && floor > this.nextSeq) this.nextSeq = floor;
    const deleted = value && typeof value === "object" && "deletedDeliveryIds" in value ? (value as StoredPanelHistory).deletedDeliveryIds : undefined;

    if (Array.isArray(deleted)) {
      for (const id of deleted) {
        if (typeof id === "string" && id) this.rememberDeletedDelivery(id);
      }
    }
  }

  private rememberDeletedDelivery(id: string): void {
    this.deletedDeliveryIds.delete(id);
    this.deletedDeliveryIds.add(id);

    if (this.deletedDeliveryIds.size > MAX_DELETED_DELIVERY_IDS) {
      const oldest = this.deletedDeliveryIds.values().next().value;
      if (oldest !== undefined) this.deletedDeliveryIds.delete(oldest);
    }
  }

  isSuppressed(item: PanelHistoryItem): boolean {
    const id = deliveryIdOf(item);

    return Boolean(id && this.deletedDeliveryIds.has(id));
  }

  deletedDeliveries(): string[] {
    return [...this.deletedDeliveryIds];
  }

  seqFloor(): number {
    return this.nextSeq + SEQ_RESERVE;
  }

  historyBoundary(): (HistoryBoundary & { timestamp?: number }) | undefined {
    if (!this.head || this.head.entry.seq === 1) return;
    const turns = this.retainedTurns(new Set());
    const first = turns[0];
    if (!first) return;
    const text = first.text.trim();
    const fromEnd = turns.filter(turn => turn.role === first.role && turn.text.trim() === text).length;
    return {
      role: first.role,
      text,
      fromEnd,
      ...(typeof first.timestamp === "number" && Number.isFinite(first.timestamp) ? { timestamp: first.timestamp } : {}),
    };
  }

  retainedTurns(drop: Set<number>): import("../../../shared/protocol.js").ChatTurn[] {
    const turns: import("../../../shared/protocol.js").ChatTurn[] = [];
    let partial = "";
    let startedAt: number | undefined;
    const finish = () => {
      if (partial.trim()) turns.push({ role: "assistant", text: partial, timestamp: startedAt });
      partial = "";
    };
    for (let node = this.head; node; node = node.next) {
      const { seq, item, occurredAt } = node.entry;
      if (item.kind === "user") {
        finish();
        if (drop.has(seq) || item.undelivered) continue;
        const page = item.context;
        const retained = item.attachments?.filter(isAttachment);
        turns.push({
          role: "user", text: item.text, ...(retained?.length ? { attachments: retained } : {}), timestamp: occurredAt,
          context: page ? {
            tabId: page.tabId ?? -1, title: page.title, url: page.url,
            ...(page.selection ? { selection: { text: page.selection } } : {}),
          } : undefined,
        });
        continue;
      }
      if (item.msg.type !== "agent_event" || !isLeadSession(item.msg.sessionId)) continue;
      const event = item.msg.event;
      if (event.kind === "text_delta" && !drop.has(seq)) {
        if (!partial) startedAt = occurredAt;
        partial += event.delta;
      }
      if (event.kind === "user_delivery") {
        partial = "";
        if (!drop.has(seq)) turns.push({ role: "assistant", text: event.delivery.text, timestamp: occurredAt });
      }
      if (event.kind === "agent_end") finish();
    }
    finish();
    return turns;
  }

  // WHY: 删单条消息重写宿主历史时，按需从 IDB 回填保留轮次的用户图片原文，同时保持 SW 内存节点仍为 dataBase64: "" 不膨胀。
  async retainedTurnsWithBlobs(
    drop: Set<number>,
    loadImageBase64: (blobId: string) => Promise<string | undefined>,
  ): Promise<import("../../../shared/protocol.js").ChatTurn[]> {
    const turns: import("../../../shared/protocol.js").ChatTurn[] = [];
    let partial = "";
    let startedAt: number | undefined;
    const finish = () => {
      if (partial.trim()) turns.push({ role: "assistant", text: partial, timestamp: startedAt });
      partial = "";
    };
    for (let node = this.head; node; node = node.next) {
      const { seq, item, occurredAt } = node.entry;
      if (item.kind === "user") {
        finish();
        if (drop.has(seq) || item.undelivered) continue;
        const page = item.context;
        const hydrated: Attachment[] = [];
        for (const att of item.attachments ?? []) {
          if (att.type === "image" && !att.dataBase64 && att.blobId) {
            const dataBase64 = await loadImageBase64(att.blobId).catch(() => undefined);
            const restored = dataBase64 ? { ...att, dataBase64 } : null;
            if (restored && isAttachment(restored)) hydrated.push(restored);
          } else if (isAttachment(att)) {
            hydrated.push(att);
          }
        }
        turns.push({
          role: "user", text: item.text, ...(hydrated.length ? { attachments: hydrated } : {}), timestamp: occurredAt,
          context: page ? {
            tabId: page.tabId ?? -1, title: page.title, url: page.url,
            ...(page.selection ? { selection: { text: page.selection } } : {}),
          } : undefined,
        });
        continue;
      }
      if (item.msg.type !== "agent_event" || !isLeadSession(item.msg.sessionId)) continue;
      const event = item.msg.event;
      if (event.kind === "text_delta" && !drop.has(seq)) {
        if (!partial) startedAt = occurredAt;
        partial += event.delta;
      }
      if (event.kind === "user_delivery") {
        partial = "";
        if (!drop.has(seq)) turns.push({ role: "assistant", text: event.delivery.text, timestamp: occurredAt });
      }
      if (event.kind === "agent_end") finish();
    }
    finish();
    return turns;
  }

  deleteEntries(seqs: Iterable<number>): number[] {
    const removed: number[] = [];

    for (const seq of new Set(seqs)) {
      const node = this.bySeq.get(seq);

      if (!node) continue;
      const deletedId = deliveryIdOf(node.entry.item);

      if (deletedId) this.rememberDeletedDelivery(deletedId);
      this.unlinkNode(node);
      removed.push(seq);
    }

    removed.sort((a, b) => a - b);

    return removed;
  }

  clear(): void {
    this.head = null;
    this.tail = null;
    this.count = 0;
    this.bySeq.clear();
    this.streamNodes.clear();
    this.usageNodes.clear();
    this.planNodes.clear();
    this.receiptNodes.clear();
    this.deliveryNodes.clear();
    this.openConfirms.clear();
    this.deletedDeliveryIds.clear();
  }
}

function sameStatus(a: PanelHistoryItem, b: PanelHistoryItem): boolean {
  return a.kind === "server" && b.kind === "server" && a.msg.type === "status" && b.msg.type === "status"
    && a.msg.state === b.msg.state && a.msg.conversationId === b.msg.conversationId && a.msg.sessionId === b.msg.sessionId;
}

function contextUsage(item: PanelHistoryItem): boolean {
  return item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "context_usage";
}

function taskReceipt(item: PanelHistoryItem) {
  return item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "notice" ? item.msg.event.receipt : undefined;
}

function taskPlan(item: PanelHistoryItem) {
  return item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "notice" ? item.msg.event.plan : undefined;
}

function userDelivery(item: PanelHistoryItem) {
  return item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "user_delivery" ? item.msg.event.delivery : undefined;
}

function deliveryStream(item: PanelHistoryItem) {
  return item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "user_delivery_stream" ? item.msg.event.stream : null;
}

function deliveryIdOf(item: PanelHistoryItem): string | undefined {
  if (item.kind !== "server" || item.msg.type !== "agent_event") return undefined;

  if (item.msg.event.kind === "user_delivery") return item.msg.event.delivery.id;

  if (item.msg.event.kind === "user_delivery_stream") return item.msg.event.stream.id;

  return undefined;
}

const DELIVERY_STATUS_RANK: Record<string, number> = {
  composed: 0,
  speaking: 1,
  played: 2,
};
