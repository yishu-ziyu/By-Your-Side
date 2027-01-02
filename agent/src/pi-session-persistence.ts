import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionLogEntry, SessionLogPort } from './session-log.js';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';

function customEntries(branch: readonly SessionLogEntry[]): SessionEntry[] {
  return branch.flatMap(entry => entry.type === 'custom' ? [{ type:'custom' as const, id:entry.id, parentId:entry.parentId, timestamp:new Date(entry.timestamp).toISOString(), customType:entry.customType ?? '', data:entry.data }] : []);
}

const COALESCED_CUSTOM_TYPE = 'sideagent-task-results-v1';

type QueuedCustomWrite = {
  kind: 'custom';
  customType: string;
  durable: Parameters<SessionLogPort['appendCustomEntry']>[1];
  waiters: Array<{ resolve: (id: string) => void; reject: (err: unknown) => void }>;
};

type QueuedTaskWrite = {
  kind: 'task';
  run: () => Promise<void>;
};

export class PiSessionPersistence {
  private entries: SessionEntry[] = [];
  private hadMessages = false;
  private tail: Promise<void> = Promise.resolve();
  private readonly pendingQueue: Array<QueuedCustomWrite | QueuedTaskWrite> = [];
  private draining = false;
  private error: unknown;
  private constructor(readonly native: SessionLogPort) {}
  static async open(native: SessionLogPort): Promise<{ persistence: PiSessionPersistence; messages: AgentMessage[] }> {
    const persistence = new PiSessionPersistence(native);
    const branch = await native.findEntriesOnBranch({order:'oldestFirst'});
    persistence.entries = customEntries(branch);
    const messages = branchMessages(branch);
    persistence.hadMessages = native.hasMessageEntries?.() ?? messages.length > 0;

    return {persistence, messages};
  }
  getBranch(): SessionEntry[] { return [...this.entries]; }
  hasError(): boolean { return this.error !== undefined; }
  hasMessageEntries(): boolean { return this.native.hasMessageEntries?.() ?? this.hadMessages; }
  appendCustomEntry(customType: string, data?: Parameters<SessionManager['appendCustomEntry']>[1]): Promise<string> {
    const durable = data === undefined ? undefined : JSON.parse(JSON.stringify(data));

    // WHY: coalesce back-to-back sideagent-task-results-v1 snapshots queued behind an in-flight IDB write so intermediate superseded states do not open redundant IDB transactions.
    if (customType === COALESCED_CUSTOM_TYPE && this.draining) {
      const last = this.pendingQueue.at(-1);
      if (last && last.kind === 'custom' && last.customType === COALESCED_CUSTOM_TYPE) {
        last.durable = durable;
        return new Promise<string>((resolve, reject) => {
          last.waiters.push({ resolve, reject });
        });
      }
    }

    return new Promise<string>((resolve, reject) => {
      this.pendingQueue.push({ kind: 'custom', customType, durable, waiters: [{ resolve, reject }] });
      this.ensureDrain();
    });
  }
  appendMessage(message: AgentMessage): Promise<string> {
    const durable: AgentMessage = JSON.parse(JSON.stringify(message));
    this.hadMessages = true;

    return this.enqueue(() => this.native.appendMessage(durable));
  }
  replaceMessages(messages: readonly AgentMessage[]): Promise<void> {
    const durable: AgentMessage[] = JSON.parse(JSON.stringify(messages));

    return this.enqueue(async () => {
      await this.native.replaceMessages(durable);
      this.hadMessages = durable.length > 0;
      const branch = await this.native.findEntriesOnBranch({ order: 'oldestFirst' });
      this.entries = customEntries(branch);
    });
  }
  clearMessages(options?: { bestEffort?: boolean }): Promise<void> {
    if (options?.bestEffort) {
      return new Promise<void>((resolve, reject) => {
        this.pendingQueue.push({
          kind: 'task',
          run: async () => {
            if (this.error || !(this.native.hasMessageEntries?.() ?? this.hadMessages)) {
              resolve();
              return;
            }
            try {
              await this.native.replaceMessages([]);
              this.hadMessages = false;
              const branch = await this.native.findEntriesOnBranch({ order: 'oldestFirst' });
              this.entries = customEntries(branch);
              resolve();
            } catch (err) {
              // WHY: 启动期旧副本清理失败不得锁死后续检查点写入，留待下次打开或删消息时重试。
              reject(err);
            }
          },
        });
        this.ensureDrain();
      });
    }
    return this.enqueue(async () => {
      if (!(this.native.hasMessageEntries?.() ?? this.hadMessages)) return;
      await this.native.replaceMessages([]);
      this.hadMessages = false;
      const branch = await this.native.findEntriesOnBranch({ order: 'oldestFirst' });
      this.entries = customEntries(branch);
    });
  }
  async flush(): Promise<void> {
    await this.tail;

    if (this.error) throw this.error;
  }
  private enqueue<T>(write: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pendingQueue.push({
        kind: 'task',
        run: async () => {
          if (this.error) {
            reject(this.error);
            return;
          }
          try {
            resolve(await write());
          } catch (err) {
            this.error = err;
            reject(err);
          }
        },
      });
      this.ensureDrain();
    });
  }
  private ensureDrain(): void {
    if (this.draining) return;
    this.draining = true;
    this.tail = this.tail.then(async () => {
      try {
        while (this.pendingQueue.length > 0) {
          const next = this.pendingQueue.shift()!;
          if (next.kind === 'task') {
            await next.run();
            continue;
          }
          if (this.error) {
            for (const w of next.waiters) w.reject(this.error);
            continue;
          }
          try {
            const id = await this.native.appendCustomEntry(next.customType, next.durable);
            const entry = await this.native.getEntry(id);
            if (!entry || entry.type !== 'custom') throw new Error('Pi检查点保存后无法读取');
            this.entries.push({ type: 'custom', id, parentId: entry.parentId, timestamp: new Date(entry.timestamp).toISOString(), customType: next.customType, data: next.durable });
            for (const w of next.waiters) w.resolve(id);
          } catch (err) {
            this.error = err;
            for (const w of next.waiters) w.reject(err);
          }
        }
      } finally {
        this.draining = false;
        if (this.pendingQueue.length > 0) this.ensureDrain();
      }
    });
  }
}

function branchMessages(branch: SessionLogEntry[]): AgentMessage[] {
  return branch.flatMap(entry => {
    if (entry.type !== 'message') return [];
    const message = entry.message as AgentMessage;

    return message.role === 'assistant' && message.stopReason === 'deferred' ? [] : [message];
  });
}
