import { isTaskRecord, type TaskRecord } from '../../shared/task-record.js';
import { InProcessLock, type DocumentPersistence } from './document-persistence.js';

function recordsFrom(raw: string): TaskRecord[] {
  const file: unknown = JSON.parse(raw);

  if (!file || typeof file !== 'object' || Array.isArray(file)
    || Object.keys(file).some(key => key !== 'format' && key !== 'tasks')
    || !('format' in file) || file.format !== 1
    || !('tasks' in file) || !Array.isArray(file.tasks)
    || !file.tasks.every(isTaskRecord)
    || new Set(file.tasks.map(task => task.id)).size !== file.tasks.length) {
    throw new Error('任务记录无法读取，原记录已保留；未接收新改动。');
  }

  return file.tasks;
}

function compareRecords(a: TaskRecord, b: TaskRecord): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

const TERMINAL_TASK_STATES: ReadonlySet<TaskRecord['state']> = new Set(['completed', 'cancelled', 'failed']);

export class TaskRecordStore {
  private readonly lock = new InProcessLock();
  private records: TaskRecord[] = [];
  private loaded = false;

  constructor(private readonly doc?: DocumentPersistence) {}

  async list(origin?: string): Promise<TaskRecord[]> {
    return this.readLocked(records => structuredClone(
      origin === undefined ? [...records] : records.filter(record => record.originConversationId === origin),
    ));
  }

  async clear(): Promise<void> {
    await this.exclusive(async () => {
      if (this.doc) await this.doc.write(JSON.stringify({ format: 1, tasks: [] }));
      this.records = [];
      this.loaded = true;
    });
  }

  async deleteConversation(conversationId: string): Promise<void> {
    await this.exclusive(async () => {
      const current = await this.ensureLoaded();
      const records = current.filter(record => record.originConversationId !== conversationId && record.executionConversationId !== conversationId);
      if (current.length === records.length) return;
      if (this.doc) await this.doc.write(JSON.stringify({ format: 1, tasks: records }));
      this.records = records;
    });
  }

  async get(id: string): Promise<TaskRecord | undefined> {
    return this.readLocked(records => {
      const found = records.find(record => record.id === id);
      return found ? structuredClone(found) : undefined;
    });
  }

  async findExecution(conversationId: string, runId?: string | null): Promise<TaskRecord | undefined> {
    return this.readLocked(records => {
      const found = records.find(record => record.executionConversationId === conversationId && (runId === undefined || record.runId === runId));
      return found ? structuredClone(found) : undefined;
    });
  }

  async restoreIndex(runs: ReadonlyMap<string, string | null>) {
    return this.readLocked(records => {
      const seen = new Set<string>();
      const active = new Set<string>();
      const versions = new Map<string, number>();
      for (const record of records) {
        const id = record.executionConversationId;
        if (!versions.has(id) && runs.get(id) === record.runId) versions.set(id, record.controlVersion);
        // WHY: records are sorted newest-first, so only the latest record per execution conversation reflects its live checkpoint state.
        if (seen.has(record.executionConversationId)) continue;
        seen.add(record.executionConversationId);
        if (!TERMINAL_TASK_STATES.has(record.state)) active.add(record.executionConversationId);
      }
      return { active, versions };
    });
  }

  async put(record: TaskRecord): Promise<void> {
    if (!isTaskRecord(record)) throw new Error('任务记录无效，改动尚未保存。');
    const next = structuredClone(record);

    await this.exclusive(async () => {
      const records = await this.ensureLoaded();
      const prior = records.find(item => item.id === next.id);

      if (prior) {
        if (prior.originConversationId !== next.originConversationId || prior.executionConversationId !== next.executionConversationId) {
          throw new Error('任务归属不能改变，改动尚未保存。');
        }

        if (next.revision < prior.revision || next.controlVersion < prior.controlVersion || next.updatedAt < prior.updatedAt) {
          throw new Error('任务已有更新，旧状态未覆盖当前任务。');
        }

        if (next.revision === prior.revision && !next.delivery && prior.delivery) next.delivery = structuredClone(prior.delivery);

        if (next.delivery && prior.delivery?.id === next.delivery.id
          && (prior.delivery.revision !== next.delivery.revision || prior.delivery.text !== next.delivery.text)) {
          throw new Error('交付编号已用于其他结果，改动尚未保存。');
        }
      }

      const updated = records.filter(item => item.id !== next.id);
      updated.push(next);
      updated.sort(compareRecords);
      if (this.doc) await this.doc.write(JSON.stringify({ format: 1, tasks: updated }));
      this.records = updated;
      this.loaded = true;
    });
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    return this.lock.run(() => this.doc ? this.doc.exclusive(action) : action());
  }

  private readLocked<T>(action: (records: readonly TaskRecord[]) => T): Promise<T> {
    return this.lock.run(async () => {
      if (this.loaded || !this.doc) return action(this.records);
      return this.doc.exclusive(async () => action(await this.ensureLoaded()));
    });
  }

  private async ensureLoaded(): Promise<TaskRecord[]> {
    if (this.loaded || !this.doc) return this.records;
    const raw = await this.doc.read();
    if (raw === null) {
      this.records = [];
      this.loaded = true;
      return this.records;
    }

    let parsed: TaskRecord[];
    try {
      parsed = recordsFrom(raw);
    } catch {
      throw new Error('任务记录无法读取，原记录已保留；未接收新改动。');
    }

    parsed.sort(compareRecords);
    this.records = parsed;
    this.loaded = true;
    return this.records;
  }
}
