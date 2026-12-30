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
  private readonly generations = new Map<string, number>();

  generation(conversationId: string): number {
    return this.generations.get(conversationId) ?? 0;
  }

  private bumpGeneration(conversationId: string): void {
    this.generations.set(conversationId, (this.generations.get(conversationId) ?? 0) + 1);
  }

  enqueue(conversationId: string, item: QueuedTextFollowUp): boolean {
    let ids = this.seen.get(conversationId);
    if (!ids) {
      ids = new Set();
      this.seen.set(conversationId, ids);
    }
    if (ids.has(item.request.requestId)) return false;
    ids.add(item.request.requestId);
    while (ids.size > SEEN_CAP) ids.delete(ids.values().next().value!);
    let list = this.queues.get(conversationId);
    if (!list) {
      list = [];
      this.queues.set(conversationId, list);
    }
    list.push(item);
    return true;
  }

  prepend(conversationId: string, item: QueuedTextFollowUp): void {
    let list = this.queues.get(conversationId);
    if (!list) {
      list = [];
      this.queues.set(conversationId, list);
    }
    list.unshift(item);
  }

  peek(conversationId: string): QueuedTextFollowUp | undefined {
    return this.queues.get(conversationId)?.[0];
  }

  waiting(conversationId: string, originRequestId: string): QueuedTextFollowUp | undefined {
    return this.queues.get(conversationId)?.find((item) => item.originRequestId === originRequestId);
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
    this.bumpGeneration(conversationId);
    return count;
  }

  clearAll(): void {
    for (const id of new Set([...this.queues.keys(), ...this.generations.keys()])) this.bumpGeneration(id);
    this.queues.clear();
    this.seen.clear();
  }
  forget(conversationId: string): void {
    this.bumpGeneration(conversationId);
    this.queues.delete(conversationId);
    this.seen.delete(conversationId);
  }
}
