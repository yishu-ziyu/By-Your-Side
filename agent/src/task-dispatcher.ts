import { createHash } from 'node:crypto';
import { isTaskReceipt, type TaskActionRequest, type TaskReceipt, type TaskRecovery } from '../../shared/task-actions.js';
import { inputFingerprint, materialKey } from './input-plan.js';
import { canonicalValue } from './canonical-value.js';

type RecordEntry = { inputHash?: string; material?: string; fingerprint: string; pending: boolean; receipt: TaskReceipt; internal?: true };

type ActionResult = Pick<TaskReceipt,'status'|'message'|'runId'> & Partial<Pick<TaskReceipt,'action'|'diff'|'busyConflict'|'separatePhase'|'taskState'|'recovery'>>;

const keyOf = (a: Pick<TaskActionRequest,'conversationId'|'requestId'>) => `${a.conversationId}:${a.requestId}`;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export class TaskActionRejected extends Error {
  constructor(message: string, readonly recovery: TaskRecovery) { super(message); }
}

const rejection = (error: TaskActionRejected) => ({ status: 'rejected' as const, message: error.message, recovery: error.recovery });

export class TaskActionFailed extends Error {}

class TaskReceiptStore {
  private readonly records = new Map<string, RecordEntry>();
  private readonly keysByConversation = new Map<string, Set<string>>();

  save(key: string, record: RecordEntry): void {
    this.records.set(key, record);
    this.index(record.receipt.conversationId, key);

    if (record.receipt.originConversationId) this.index(record.receipt.originConversationId, key);
  }
  read(key: string): RecordEntry | undefined { return this.records.get(key); }
  settle(receipt: TaskReceipt): void {
    const record = this.records.get(keyOf(receipt));
    if (record) this.records.set(keyOf(receipt), { ...record, receipt });
  }
  private index(conversationId: string, key: string): void {
    const keys = this.keysByConversation.get(conversationId) ?? new Set<string>();
    keys.add(key);
    this.keysByConversation.set(conversationId, keys);
  }
  list(conversationId: string): TaskReceipt[] {
    return [...(this.keysByConversation.get(conversationId) ?? [])].slice(-5000)
      .flatMap(key => this.records.get(key) ?? [])
      .filter(r => !r.internal && isTaskReceipt(r.receipt))
      .map(r => this.receipt(r)).sort((a, b) => a.updatedAt - b.updatedAt);
  }
  receipt(record: RecordEntry): TaskReceipt {
    return record.pending ? {...record.receipt,status:'unknown',message:'这条请求的执行结果尚无法确认；不会自动重做。'} : {...record.receipt};
  }
  isInternal(receipt: TaskReceipt): boolean { return this.records.get(keyOf(receipt))?.internal === true; }
  clear(): void {
    this.records.clear();
    this.keysByConversation.clear();
  }
  forget(conversationId: string): void {
    for (const key of this.keysByConversation.get(conversationId) ?? []) this.records.delete(key);
    this.keysByConversation.delete(conversationId);
  }
}

const CONTROL_ACTIONS = new Set<TaskActionRequest['action']>(['pause','abort','resume']);

export class TaskDispatcher {
  private readonly active = new Map<string,{fingerprint:string;promise:Promise<TaskReceipt>}>();
  private readonly tails = new Map<string,Promise<unknown>>();
  private readonly controlTails = new Map<string,Promise<unknown>>();
  constructor(readonly store = new TaskReceiptStore()) {}
  clear(): void {
    this.active.clear();
    this.tails.clear();
    this.controlTails.clear();
    this.store.clear();
  }
  forget(conversationId: string): void {
    for (const key of this.active.keys()) if (key.startsWith(`${conversationId}:`)) this.active.delete(key);
    this.tails.delete(conversationId);
    this.controlTails.delete(conversationId);
    this.store.forget(conversationId);
  }
  // WHY: 最早收到的那次才是用户的原话。后来因内容不符被拒的尝试，不能反过来当依据。
  differsFromFirst(request: TaskActionRequest, attempts: string[]): boolean {
    const first = attempts.map(requestId => this.store.read(keyOf({conversationId: request.conversationId, requestId}))).find(saved => saved?.inputHash);
    return !!first && (first.inputHash !== inputFingerprint(request) || first.material !== materialKey(request));
  }
  get(conversationId:string,requestId:string):TaskReceipt|undefined {
    const value=this.store.read(keyOf({conversationId,requestId}));

return value?this.store.receipt(value):undefined;
  }
  // WHY: 上次的答复会过期：任务可能随后被取消或删除。重复送达时按存档重新回答，但绝不因此再执行。
  private async answerAgain(saved: RecordEntry, key: string, recheck?: () => Promise<ActionResult | undefined>): Promise<TaskReceipt> {
    const previous = this.store.receipt(saved);
    if (!recheck || previous.status === 'unknown') return previous;
    const now = await recheck().catch(error => error instanceof TaskActionRejected ? { ...rejection(error), runId: previous.runId }
      : { status: 'unknown' as const, message: '执行结果尚无法确认；不会自动重做。', runId: previous.runId });
    if (!now || now.status === previous.status) return previous;
    const { followUp: _followUp, taskState: _taskState, recovery: _recovery, partial: _partial, ...rest } = previous;
    const receipt: TaskReceipt = { ...rest, ...now, updatedAt: Date.now() };
    if (now.status !== 'unknown') this.store.save(key, { ...saved, receipt });
    return receipt;
  }
  dispatch(request:TaskActionRequest, targetTitle:string, execute:()=>Promise<ActionResult>, options?:{deferredResume?:boolean; internal?:boolean; recheck?:()=>Promise<ActionResult|undefined>}):Promise<TaskReceipt> {
    const key=keyOf(request), fingerprint=hash(canonicalValue(request));
    const base:TaskReceipt={requestId:request.requestId,conversationId:request.conversationId,source:request.source,action:request.action,runId:request.expectedRunId,text:request.text??'',targetTitle,status:'unknown',message:'执行结果尚无法确认。',updatedAt:Date.now()};

    if (request.retry) base.retryOf = request.retry.of;
    if (request.originConversationId) base.originConversationId = request.originConversationId;
    const conflict=()=>({...base,status:'rejected' as const,recovery:'none' as const,message:'同一请求编号的内容发生变化，操作未执行。'});
    const pending=this.active.get(key);

    if(pending)return pending.fingerprint===fingerprint?pending.promise:Promise.resolve(conflict());
    const conversationId=request.conversationId,control=CONTROL_ACTIONS.has(request.action)&&!(request.action==='resume'&&options?.deferredResume);
    const controlTail=this.controlTails.get(conversationId)??Promise.resolve();
    const prior=control?controlTail:Promise.all([this.tails.get(conversationId)??Promise.resolve(),controlTail]);

    const promise=prior.catch(()=>{}).then(async()=>{
      const record:RecordEntry={fingerprint,pending:true,receipt:base,...(options?.internal?{internal:true}: {})};
      if (request.source === 'text' && !options?.internal) Object.assign(record, {inputHash: inputFingerprint(request), material: materialKey(request)});
      const existing=this.store.read(key);

      if(existing)return existing.fingerprint===fingerprint?this.answerAgain(existing,key,options?.recheck):conflict();
      this.store.save(key,record);

      let receipt:TaskReceipt;

      try { receipt={...base,...await execute(),updatedAt:Date.now()}; }
      catch(error) {
        receipt = { ...base, updatedAt: Date.now(), ...(error instanceof TaskActionRejected ? rejection(error)
          : error instanceof TaskActionFailed ? { status: 'failed' as const, message: error.message }
          : { status: 'unknown' as const, message: '执行结果尚无法确认；不会自动重做。' }) };

        if (error instanceof TaskActionRejected && request.action === 'start') {
          if (error.recovery === 'busy' || error.recovery === 'new_conversation') receipt.busyConflict = true;
          if (error.recovery === 'new_conversation') receipt.newConversationRequest = structuredClone(request);
        }
      }

      this.store.save(key,{...record,pending:false,receipt});

      return receipt;
    });

    const tails=control?this.controlTails:this.tails;
    this.active.set(key,{fingerprint,promise});tails.set(conversationId,promise);
    void promise.finally(()=>{this.active.delete(key);

if(tails.get(conversationId)===promise)tails.delete(conversationId);}).catch(()=>{});

    return promise;
  }
}
