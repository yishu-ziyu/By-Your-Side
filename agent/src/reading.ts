import { READING_ACT_MARKER, type ReadingEvent, type ReadingTranscript } from '../../shared/reading.js';
import { classifyModelError } from '../../shared/user-facing.js';
import { SideCallError } from './side-judgment.js';

export class ReadingSetupError extends Error {
  constructor(reason: 'session' | 'model') {
    super(reason === 'session' ? '无法打开阅读会话' : '尚未连接模型，请先在设置里连接');
  }
}

export class ReadingProviderError extends Error {
  constructor(detail: string, model: string) {
    // WHY: 复用侧栏的故障分类，服务端原文可能含请求内容，不能发到网页。
    super(classifyModelError(detail, model).title);
  }
}

type ReadingGenerate = (transcript: ReadingTranscript, signal: AbortSignal, onText: (text: string) => void) => Promise<string>;

export class ReadingRequests {
  get busy(): boolean { return this.active.size > 0; }
  private readonly active = new Map<string, { requestId: string; abort: AbortController }>();
  async run(requestId: string, transcript: ReadingTranscript, generate: ReadingGenerate, emit: (event: ReadingEvent) => void): Promise<void> {
    const threadId = transcript.threadId;

    if (this.active.get(threadId)?.requestId === requestId) return;
    this.active.get(threadId)?.abort.abort();
    const abort = new AbortController();
    const run = { requestId, abort };

    if (this.active.size >= 16 && !this.active.has(threadId)) {
      emit({type: 'reading_event', threadId, requestId, state: 'error', text: '', error: '同时进行的阅读请求过多，请先停止一个。'});

      return;
    }

    this.active.set(threadId, run);
    let text = '';
    const current = () => this.active.get(threadId) === run;

    const publish = (state: ReadingEvent['state'], error?: string) => {
      if (!current()) return;
      if (state === 'done' && transcript.canAct && text.trim() === READING_ACT_MARKER) return emit({type: 'reading_event', threadId, requestId, state, text: '', act: true});
      emit(error ? {type: 'reading_event', threadId, requestId, state, text, error} : {type: 'reading_event', threadId, requestId, state, text});
    };

    publish('pending');

    try {
      text = await generate(transcript, AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]), value => {
        if (!current() || abort.signal.aborted) return;
        text = value;
        publish('streaming');
      });
      publish(abort.signal.aborted ? 'stopped' : 'done');
    } catch (error) {
      const reason = error instanceof SideCallError || error instanceof ReadingSetupError || error instanceof ReadingProviderError ? error.message : '阅读服务异常';
      if (abort.signal.aborted) publish('stopped');
      else publish('error', `${reason}。问题已保留，可以重试。`);
    } finally {
      if (current()) this.active.delete(threadId);
    }
  }
  cancel(threadId: string, requestId: string): void {
    const run = this.active.get(threadId);

    if (run?.requestId === requestId) run.abort.abort();
  }
  clear(): void {
    const runs = [...this.active.values()];
    this.active.clear();

    for (const run of runs) run.abort.abort();
  }
}
