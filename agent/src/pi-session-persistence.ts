import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionLogEntry, SessionLogPort } from './session-log.js';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';

function customEntries(branch: readonly SessionLogEntry[]): SessionEntry[] {
  return branch.flatMap(entry => entry.type === 'custom' ? [{ type:'custom' as const, id:entry.id, parentId:entry.parentId, timestamp:new Date(entry.timestamp).toISOString(), customType:entry.customType ?? '', data:entry.data }] : []);
}

export class PiSessionPersistence {
  private entries: SessionEntry[] = [];
  private hadMessages = false;
  private tail: Promise<void> = Promise.resolve();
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
  hasMessageEntries(): boolean { return this.native.hasMessageEntries?.() ?? this.hadMessages; }
  appendCustomEntry(customType: string, data?: Parameters<SessionManager['appendCustomEntry']>[1]): Promise<string> {
    const durable = data === undefined ? undefined : JSON.parse(JSON.stringify(data));

    return this.enqueue(async () => {
      const id=await this.native.appendCustomEntry(customType,durable);
      const entry=await this.native.getEntry(id);

      if(!entry||entry.type!=='custom')throw new Error('Pi检查点保存后无法读取');
      this.entries.push({type:'custom',id,parentId:entry.parentId,timestamp:new Date(entry.timestamp).toISOString(),customType,data:durable});

      return id;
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
      const pending = this.tail.then(async () => {
        if (this.error || !(this.native.hasMessageEntries?.() ?? this.hadMessages)) return;
        await this.native.replaceMessages([]);
        this.hadMessages = false;
        const branch = await this.native.findEntriesOnBranch({ order: 'oldestFirst' });
        this.entries = customEntries(branch);
      });
      // WHY: 启动期旧副本清理失败不得锁死后续检查点写入，留待下次打开或删消息时重试。
      this.tail = pending.then(() => {}, () => {});
      return pending;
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
    const pending = this.tail.then(() => {
      if (this.error) throw this.error;

      return write();
    });

    this.tail=pending.then(()=>{},error=>{this.error=error;});
    void pending.catch(()=>{});

    return pending;
  }
}

function branchMessages(branch: SessionLogEntry[]): AgentMessage[] {
  return branch.flatMap(entry => {
    if (entry.type !== 'message') return [];
    const message = entry.message as AgentMessage;

    return message.role === 'assistant' && message.stopReason === 'deferred' ? [] : [message];
  });
}
