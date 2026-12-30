import { randomUUID } from 'node:crypto';
import { parseClientMessage } from '../../shared/protocol.js';
import { taskId, type TaskActionRequest } from '../../shared/task-actions.js';
import { InProcessLock } from './document-persistence.js';
import { inputFingerprint, isDigest, materialKey, textInputId } from './input-plan.js';
import { TaskActionRejected } from './task-dispatcher.js';

// WHY: ticket identifies one queue admission. Retries can change the visible request ID but not the owner or position.
export interface FollowUp {
  conversationId: string;
  root: string;
  visible: string;
  ticket: string;
  fingerprint: string;
  material?: string;
  after: string | null;
  state: 'waiting' | 'starting' | 'unknown' | 'retryable' | 'accepted' | 'cancelled';
  request?: TaskActionRequest;
  chat?: true;
  stoppedWithParent?: true;
  runId?: string | null;
}

export interface FollowUpSnapshot { format: 1; version: number; rows: FollowUp[] }
export interface FollowUpPersistence {
  load(): unknown;
  commit(snapshot: FollowUpSnapshot, expectedVersion: number): Promise<void>;
}

const live = (r: FollowUp) => r.state !== 'accepted' && r.state !== 'cancelled';
const key = (c: string, id: string) => c + ':' + id;

function validSnapshot(value: unknown): value is FollowUpSnapshot {
  const s = value as FollowUpSnapshot;
  if (!s || s.format !== 1 || !Number.isSafeInteger(s.version) || s.version < 0 || !Array.isArray(s.rows)) return false;
  const ids = new Set<string>(), tickets = new Set<string>();
  return s.rows.every(row => {
    if (!row || !taskId(row.root) || !taskId(row.visible) || !taskId(row.ticket) || !taskId(row.conversationId)
        || !(row.after === null || taskId(row.after)) || !(row.runId == null || taskId(row.runId))
        || !isDigest(row.fingerprint) || !(row.material === undefined || isDigest(row.material)) || !['waiting','starting','unknown','retryable','accepted','cancelled'].includes(row.state)) return false;
    const id = key(row.conversationId, row.root);
    if (ids.has(id) || tickets.has(row.ticket)) return false;
    ids.add(id); tickets.add(row.ticket);
    if (!live(row)) return !row.request;
    const q = row.request;
    return !!q && q.conversationId === row.conversationId && q.source === 'text' && q.action === 'start'
      && !q.retry && !q.taskId && !q.forkedFrom && !q.originConversationId && q.expectedRunId === null
      && !!parseClientMessage({ type: 'task_action', conversationId: q.conversationId, request: q })
      && inputFingerprint(q) === row.fingerprint;
  });
}

export class FollowUpJournal {
  private readonly lock = new InProcessLock();
  private readonly generations = new Map<string, number>();
  private epoch = 0;
  private snapshot: FollowUpSnapshot = {format: 1, version: 0, rows: []};
  private blocked = false;
  private readonly paused = new Set<string>();
  // WHY: Keep one uncommitted draft per conversation only until its original owner changes.
  private readonly failed = new Map<string, {root:string; request:TaskActionRequest; after:string|null; chat:boolean; generation:string}>();

  constructor(private readonly store?: FollowUpPersistence) {
    try {
      const raw = store?.load();
      if (raw === undefined) return;
      if (!validSnapshot(raw)) throw Error();
      this.snapshot = structuredClone(raw);
      for (const row of this.snapshot.rows) {
        if (row.state === 'starting') row.state = 'unknown';
        if (live(row)) this.paused.add(row.ticket);
      }
    } catch { this.blocked = true; }
  }

  get unavailable() { return this.blocked; }
  generation(id: string) { return this.epoch + ':' + (this.generations.get(id) ?? 0); }
  invalidate(id: string) { this.failed.delete(id); this.generations.set(id, (this.generations.get(id) ?? 0) + 1); }
  invalidateAll() { this.epoch++; this.failed.clear(); }
  list(id?: string) { return this.snapshot.rows.filter(r => live(r) && (!id || r.conversationId === id)); }
  size(id: string) { return this.list(id).length; }
  peek(id: string) { return this.list(id)[0]; }
  pausedAtBoot(row: FollowUp) { return this.paused.has(row.ticket); }
  find(id: string, root: string) { return this.snapshot.rows.find(r => r.conversationId === id && r.root === root); }

  private mutate<T>(fn: (rows: FollowUp[]) => T): Promise<T> {
    return this.lock.run(async () => {
      if (this.blocked) throw Error('追问存档无法读取，已保留原记录。');
      const {version, rows} = this.snapshot;
      const changes = rows.map(r => ({ ...r }));
      const value = fn(changes);
      const next: FollowUpSnapshot = {format: 1, version: version + 1, rows: changes};
      await this.store?.commit(next, version);
      this.snapshot = next;
      return value;
    });
  }

  async retryFailed(request: TaskActionRequest, current: string | null): Promise<boolean> {
    const draft = this.failed.get(request.conversationId);
    if (!draft || request.retry?.of !== draft.root) return false;
    if (current !== draft.after || this.generation(request.conversationId) !== draft.generation
        || inputFingerprint(request) !== inputFingerprint(draft.request) || materialKey(request) !== materialKey(draft.request)) throw new TaskActionRejected('原追问已变化，未发送。', 'none');
    await this.add(request,draft.request,draft.after,draft.chat,draft.generation);
    return true;
  }

  async add(original: TaskActionRequest, normalized: TaskActionRequest, after: string | null, chat: boolean, generation: string) {
    const id = original.conversationId, root = original.retry?.of ?? original.requestId;
    return this.mutate(rows => {
      if (this.generation(id) !== generation) throw new TaskActionRejected('追问已中止。', 'none');
      const existing = rows.find(r => r.conversationId === id && r.root === root);
      if (existing) {
        if (existing.state !== 'cancelled' || !original.retry) throw new TaskActionRejected('追问已登记，请核对原消息。', 'none');
        rows.splice(rows.indexOf(existing), 1);
      }
      const first = rows.find(r => r.conversationId === id && live(r));
      const request = structuredClone({...normalized, action:'start' as const, expectedRunId:null});
      const row: FollowUp = {conversationId:id, root, visible:original.requestId, ticket:randomUUID(),
        fingerprint:inputFingerprint(original), material:materialKey(original), after:first ? first.after : after, state:'waiting', request, ...(chat ? {chat:true} : {})};
      rows.push(row);
      return row;
    }).then(row => {
      if (this.failed.get(id)?.root === root) this.failed.delete(id);
      return row;
    }, error => {
      if (!(error instanceof TaskActionRejected) && this.generation(id) === generation) {
        this.failed.set(id,{root,request:structuredClone(normalized),after,chat,generation});
        throw new TaskActionRejected('追问没有保存，尚未排队。请重试。', 'retry');
      }
      throw error;
    });
  }

  async address(row: FollowUp, request: TaskActionRequest) {
    return this.mutate(rows => {
      const item = rows.find(r => r.ticket === row.ticket);
      if (!item || !live(item)) throw new TaskActionRejected('追问状态已变化，请核对原消息。', 'none');
      item.visible = request.requestId;
      if (item.state === 'retryable') {
        item.state = 'waiting';
        item.request = {...item.request!,requestId:textInputId(item.conversationId,request.requestId)};
      }
      return item;
    });
  }

  async claim(row: FollowUp) {
    return this.mutate(rows => {
      const item = rows.find(r => r.conversationId === row.conversationId && live(r));
      if (!item || item.ticket !== row.ticket || item.state !== 'waiting' || item.after !== row.after) {
        throw new TaskActionRejected('当前追问已变化，没有启动。', 'none');
      }
      item.state = 'starting';
      return item;
    });
  }

  async settle(row: FollowUp, state: FollowUp['state'], runId?: string | null) {
    const result = await this.mutate(rows => {
      const current = rows.find(r => r.ticket === row.ticket);
      if (!current || current.state !== 'starting') return;
      current.state = state;
      if (state === 'waiting') current.request = {...current.request!,requestId:'input-'+randomUUID()};
      if (state === 'accepted') {
        current.runId = runId;
        delete current.request;
        for (const other of rows) {
          if (other.conversationId === row.conversationId && live(other) && other.after === row.after) other.after = runId ?? null;
        }
      }
      return current;
    });
    if (state === 'accepted') this.paused.delete(row.ticket);
    return result;
  }

  pause(row: FollowUp) { this.paused.add(row.ticket); }
  release(id: string) { for (const row of this.list(id)) this.paused.delete(row.ticket); }

  async cancel(id: string, ticket?: string) {
    if (!ticket) this.invalidate(id);
    return this.mutate(rows => {
      const removed: FollowUp[] = [];
      for (const row of rows) {
        if (row.conversationId !== id || !live(row) || (ticket && row.ticket !== ticket)) continue;
        if (row.state === 'starting' || row.state === 'unknown') {
          if (ticket) throw new TaskActionRejected('启动结果未知，无法确认取消，请核对原任务。', 'none');
          row.state = 'unknown';
          continue;
        }
        removed.push({...row});
        row.state = 'cancelled';
        if (!ticket) row.stoppedWithParent = true;
        delete row.request;
      }
      return removed;
    });
  }

  async forget(id: string) {
    this.invalidate(id);
    await this.mutate(rows => {
      for (let i=rows.length-1;i>=0;i--) if (rows[i]!.conversationId === id) rows.splice(i,1);
    });
  }

  async clear() {
    this.invalidateAll();
    await this.lock.run(async () => {
      if (this.store && !this.blocked) await this.store.commit({format:1,version:this.snapshot.version+1,rows:[]},this.snapshot.version);
      this.snapshot = {format:1,version:0,rows:[]};
      this.paused.clear();
      this.blocked = false;
    });
  }
}
