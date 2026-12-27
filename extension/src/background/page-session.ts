// WHY: 空白页的临时编号只用来合并创建请求。正式会话编号必须来自目录或后台创建结果。
export type PageSession = { kind: "ready"; id: string } | { kind: "needs_model" } | { kind: "unavailable" };

export class ConversationOpenings {
  private readonly pending = new Map<string, { result: Promise<string | null>; done(id: string | null): void }>();

  constructor(private readonly create: (id: string) => boolean) {}

  has(requestId: string): boolean { return this.pending.has(requestId); }

  finish(requestId: string, id: string | null): void { this.pending.get(requestId)?.done(id); }

  disconnect(): void { for (const entry of this.pending.values()) entry.done(null); }

  open(requestId: string, select: (id: string) => void, alreadySent = false): Promise<string | null> {
    const existing = this.pending.get(requestId);
    if (existing) return existing.result;
    let resolve!: (id: string | null) => void;
    const result = new Promise<string | null>(done => { resolve = done; });
    const timer = setTimeout(() => this.finish(requestId, null), 10_000);
    this.pending.set(requestId, { result, done: id => {
      clearTimeout(timer);
      this.pending.delete(requestId);
      resolve(id);
      if (id) select(id);
    } });
    if (!alreadySent && !this.create(requestId)) this.finish(requestId, null);
    return result;
  }
}
