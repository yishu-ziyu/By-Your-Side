import type { TaskActionRequest } from "../../shared/task-actions.js";
import type { UserInputOptions } from "./session.js";

export interface QueuedTextFollowUp {
  request: TaskActionRequest;
  inputOptions?: UserInputOptions;
  originRequestId?: string;
  originText?: string;
}

const SEEN_CAP = 200;

export class TextFollowUpQueue {
  private readonly queues = new Map<string, QueuedTextFollowUp[]>();
  private readonly seen = new Map<string, Set<string>>();

  enqueue(conversationId: string, item: QueuedTextFollowUp): boolean {
    let ids = this.seen.get(conversationId);
    if (!ids) {
      ids = new Set();
      this.seen.set(conversationId, ids);
    }
    if (ids.has(item.request.requestId)) return false;
    ids.add(item.request.requestId);
    while (ids.size > SEEN_CAP) {
      const oldest = ids.values().next().value;
      if (oldest === undefined) break;
      ids.delete(oldest);
    }
    let list = this.queues.get(conversationId);
    if (!list) {
      list = [];
      this.queues.set(conversationId, list);
    }
    list.push(item);
    return true;
  }

  peek(conversationId: string): QueuedTextFollowUp | undefined {
    return this.queues.get(conversationId)?.[0];
  }

  shift(conversationId: string): QueuedTextFollowUp | undefined {
    const list = this.queues.get(conversationId);
    if (!list?.length) return undefined;
    const next = list.shift();
    if (!list.length) this.queues.delete(conversationId);
    return next;
  }

  size(conversationId: string): number {
    return this.queues.get(conversationId)?.length ?? 0;
  }

  clear(conversationId: string): number {
    const count = this.queues.get(conversationId)?.length ?? 0;
    this.queues.delete(conversationId);
    return count;
  }

  clearAll(): void {
    this.queues.clear();
    this.seen.clear();
  }
}
