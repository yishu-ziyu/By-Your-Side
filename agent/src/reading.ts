import { READING_ACT_MARKER, type ReadingEvent, type ReadingFailureStage, type ReadingTranscript } from '../../shared/reading.js';
import { isPermanentModelError } from '../../shared/permanent-model-error.js';
import { makeAbortReason } from '../../shared/run-trace-core.js';
import { classifyModelError } from '../../shared/user-facing.js';
import { SideCallError } from './side-judgment.js';

export class ReadingSetupError extends Error {
  readonly failureStage = 'setup' as const;
  constructor(reason: 'session' | 'model') {
    super(reason === 'session' ? '无法打开阅读会话' : '尚未连接模型，请先在设置里连接');
  }
}

export class ReadingProviderError extends Error {
  readonly failureStage: ReadingFailureStage;
  constructor(detail: string, model: string) {
    // WHY: 复用侧栏的故障分类，服务端原文可能含请求内容，不能发到网页。
    const classified = classifyModelError(detail, model);
    super(classified.title);
    this.failureStage = classified.kind === 'auth' || isPermanentModelError(detail)
      ? 'auth'
      : classified.kind === 'network'
        ? 'stream_interrupted'
        : 'provider';
  }
}

type ReadingGenerate = (transcript: ReadingTranscript, signal: AbortSignal, onText: (text: string) => void) => Promise<string>;

function failureStageFor(error: unknown, streamed: boolean): ReadingFailureStage {
  if (error instanceof ReadingSetupError) return error.failureStage;
  if (error instanceof ReadingProviderError) {
    if (error.failureStage === 'auth') return 'auth';
    return streamed ? 'stream_interrupted' : error.failureStage;
  }
  if (error instanceof SideCallError) {
    if (error.reason === 'timeout') return streamed ? 'stream_interrupted' : 'timeout';
    return streamed ? 'stream_interrupted' : 'provider';
  }
  return streamed ? 'stream_interrupted' : 'provider';
}

export class ReadingRequests {
  get busy(): boolean { return this.active.size > 0; }
  private readonly active = new Map<string, { requestId: string; abort: AbortController }>();
  async run(requestId: string, transcript: ReadingTranscript, generate: ReadingGenerate, emit: (event: ReadingEvent) => void): Promise<void> {
    const threadId = transcript.threadId;

    if (this.active.get(threadId)?.requestId === requestId) return;
    this.active.get(threadId)?.abort.abort(makeAbortReason('superseded'));
    const abort = new AbortController();
    const run = { requestId, abort };

    if (this.active.size >= 16 && !this.active.has(threadId)) {
      emit({type: 'reading_event', threadId, requestId, state: 'error', text: '', error: '同时进行的阅读请求过多，请先停止一个。', failureStage: 'setup'});

      return;
    }

    this.active.set(threadId, run);
    let text = '';
    let streamed = false;
    const current = () => this.active.get(threadId) === run;

    const publish = (state: ReadingEvent['state'], error?: string, failureStage?: ReadingFailureStage) => {
      if (!current()) return;
      if (state === 'done' && transcript.canAct && text.trim() === READING_ACT_MARKER) return emit({type: 'reading_event', threadId, requestId, state, text: '', act: true});
      emit(error
        ? {type: 'reading_event', threadId, requestId, state, text, error, ...(failureStage ? {failureStage} : {})}
        : {type: 'reading_event', threadId, requestId, state, text});
    };

    publish('pending');

    try {
      text = await generate(transcript, AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]), value => {
        if (!current() || abort.signal.aborted) return;
        if (value) streamed = true;
        text = value;
        publish('streaming');
      });
      publish(abort.signal.aborted ? 'stopped' : 'done');
    } catch (error) {
      const reason = error instanceof SideCallError || error instanceof ReadingSetupError || error instanceof ReadingProviderError ? error.message : '阅读服务异常';
      if (abort.signal.aborted) publish('stopped');
      else publish('error', `${reason}。问题已保留，可以重试。`, failureStageFor(error, streamed));
    } finally {
      if (current()) this.active.delete(threadId);
    }
  }
  cancel(threadId: string, requestId: string): void {
    const run = this.active.get(threadId);

    if (run?.requestId === requestId) run.abort.abort(makeAbortReason('user_cancel'));
  }
  clear(): void {
    const runs = [...this.active.values()];
    this.active.clear();

    for (const run of runs) run.abort.abort(makeAbortReason('user_cancel'));
  }
}
