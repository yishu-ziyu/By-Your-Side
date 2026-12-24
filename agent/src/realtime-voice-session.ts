import { commitVoiceInput, notifyVoiceContext, onVoiceContextSettled, receiveVoiceContext, type VoiceTurnInput as Input } from './voice-turn.js';
import { realtimeBrowserError, type ExecuteRealtimeBrowserTool } from './realtime-browser-tools.js';
import { aboutTask, progressSpeech, taskName } from './voice-receipt.js';
import { randomUUID } from 'node:crypto';
import { stateIs } from '../../shared/task-state.js';
import type WebSocket from 'ws';
import { RealtimeVoiceConnection, type RealtimeTaskAction } from './realtime-voice-connection.js';
import { isExplicitTaskAbort } from './voice-confirm.js';
import type { TaskActionRequest } from '../../shared/task-actions.js';
import { deliveryTextWithNote, type RealtimeVoiceModel, type VoiceCommand, type VoiceEvent, type VoiceInputContext, type VoiceRouteContext, type VoiceRouteResult, type VoiceTarget, type TaskProgressSnapshot, type UserDelivery, type UserDeliveryStream } from '../../shared/voice.js';
import { base64Bytes } from '../../shared/bytes.js';
import { withoutFailureReasons } from '../../shared/task-results.js';

import { answerSpeech } from '../../shared/answer-cards.js';
export type RealtimeVoiceDependencies = {
  model?: RealtimeVoiceModel;
  voiceId?: string;
  voice?: string;
  persona?: string;
  diagnosticMode?: boolean;
  diagnostic?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
  getSnapshot: () => TaskProgressSnapshot | null;
  snapshotOf?: (conversationId: string) => TaskProgressSnapshot | null;
  getDeliverySnapshot?: (stream: UserDeliveryStream) => TaskProgressSnapshot | null;
  getTargets?: () => VoiceTarget[];
  emit: (event: VoiceEvent) => void;
  route?: (text: string, startedAt: number | null, stillCurrent: () => boolean, context: VoiceRouteContext) => Promise<VoiceRouteResult>;
  connect?: (key: string) => WebSocket;
  onPlayback?: (deliveryId: string, status: "speaking" | "played") => void;
  browserTool?: ExecuteRealtimeBrowserTool;
  readPage?: (input: VoiceInputContext) => Promise<unknown>;
  dispatchTask?: (request: TaskActionRequest, stillCurrent: () => boolean) => Promise<unknown>;
  createConnection?: (options: ConstructorParameters<typeof RealtimeVoiceConnection>[0]) => RealtimeVoiceConnection;
};


export function spokenDeliveryText(delivery: Pick<UserDelivery, 'kind' | 'text' | 'facts' | 'hostNote'>, owner: TaskProgressSnapshot | null | undefined, currentConversationId: string | undefined): string {
  const remaining = delivery.facts ? delivery.facts.remaining.length + (delivery.facts.omittedRemaining ?? 0) : 0;
  const task = owner && owner.conversationId !== currentConversationId ? taskName(owner) : '这项任务';

  if (delivery.kind === 'finding' && delivery.facts && delivery.facts.outcome !== 'complete') {
    return remaining ? `${task}还有 ${remaining} 项结果没完成或还没确认，具体内容在侧栏。` : `${task}的结果还没确认，具体内容在侧栏。`;
  }

  return answerSpeech(owner?.goalCheck?.status === 'done' ? delivery.text : deliveryTextWithNote(delivery));
}

export class RealtimeVoiceSession {
  private connection: RealtimeVoiceConnection | null = null;
  private phase: 'idle' | 'connecting' | 'ready' | 'closed' = 'idle';
  private get closed(): boolean { return this.phase === 'closed'; }
  private turn = 1;
  private input: Input = { turn: 1, snapshot: null, context: { phase: 'pending' } };
  private readonly inputHistory = new Map<number, Input>();
  private mutedEmit = false;
  private seq = 0;
  private readonly responses = new Map<string, string>();
  private readonly spoken = new Set<string>();
  private readonly notices = new Set<string>();
  private readonly cancelled = new Set<string>();
  constructor(private readonly deps: RealtimeVoiceDependencies) {
  }
  start(key: string): void {
    if (this.phase !== 'idle') {
      return;
    }

    this.phase = 'connecting';
    this.emit({ kind: 'state', state: 'connecting', detail: '正在连接语音服务' });
    const create = this.deps.createConnection ?? (o => new RealtimeVoiceConnection(o));
    this.connection = create({
      key, model: this.deps.model, connect: this.deps.connect, diagnostic: this.deps.diagnosticMode,
      send: e => this.receive(e),
      log: e => this.deps.diagnostic?.(String(e.type), { detail: JSON.stringify(e) }),
      voiceId: this.deps.voiceId,
      voice: this.deps.voice,
      persona: this.deps.persona,
      holdForTranscript: () => !!this.deps.dispatchTask && this.controllable(),
      claimTranscript: text => !!this.deps.dispatchTask && this.controllable() && isExplicitTaskAbort(text),
      runClaimed: text => this.abortCurrent(text),
      ...(this.deps.model === "stepaudio-2.5-realtime" && !this.deps.diagnosticMode ? { routeTranscript: (text: string, current: () => boolean) => this.routePlanTranscript(text, current) } : {}),
      tools: {
        ...(!this.deps.diagnosticMode && this.deps.browserTool ? { browserTool: async (call: Parameters<ExecuteRealtimeBrowserTool>[0], signal: AbortSignal) => {
          const origin = this.input;
          await this.waitForInput(origin);

          if (this.closed || signal.aborted || this.input !== origin || !origin.input) throw realtimeBrowserError('语音页面资料已过期，未执行。', 'not_executed');

          return this.deps.browserTool!({...call,inputId:`${this.deps.voiceId}:${call.inputId}`},origin.input,signal);
        }} : {}),
        ...(!this.deps.diagnosticMode && this.deps.dispatchTask ? { task_action: (text: string, action: RealtimeTaskAction, sequences?: number[]) => this.dispatchTask(text, action, sequences) } : {}),
        browser_request: async (text, sequences) => {
          if (this.deps.diagnosticMode || !this.deps.route) {
            throw new Error('此语音连接不能执行任务。');
          }

          const origin = this.input;
          await this.waitForInput(origin);
          this.assertInputSources(origin, sequences);

          if (this.closed || this.input !== origin) {
            throw new Error('这句话的页面资料已过期，未执行操作。');
          }

          const snapshot = origin.snapshot;
          const routeStart = Date.now();
          const result = await this.deps.route(text, snapshot?.startedAt ?? null, () => !this.closed, {
            requestId: randomUUID(), runId: snapshot?.runId ?? null, controlVersion: snapshot?.controlVersion,
            voiceId: this.deps.voiceId ?? 'realtime3', turn: origin.turn, input: origin.input, targets: this.deps.getTargets?.(),
          });
          this.deps.diagnostic?.('voice_route', { turn: origin.turn, path: 'browser_request', routeMs: Date.now() - routeStart, kind: result.kind });

          return result;
        },
        read_page: async () => {
          if (this.deps.diagnosticMode || !this.deps.readPage) {
            throw new Error('当前没有可读取的页面资料。');
          }

          const origin = this.input;
          await this.waitForInput(origin);

          if (this.closed || this.input !== origin || !origin.input) {
            throw new Error('页面资料已过期，未读取。');
          }

          return this.deps.readPage(origin.input);
        },
        task_status: async () => {
          const snapshot = this.deps.getSnapshot();

          return { snapshot: snapshot?.results ? { ...snapshot, results: withoutFailureReasons(snapshot.results) } : snapshot, targets: this.deps.getTargets?.() ?? [] };
        },
      }
    });
    this.connection.start();
  }
  private async abortCurrent(text: string): Promise<string | null> {
    const origin = this.input;
    const snapshot = origin.snapshot;

    if (!snapshot || !this.deps.dispatchTask) return '任务没有停止：当前没有可中止的任务。';

    try {
      const receipt = await this.deps.dispatchTask({
        requestId: randomUUID(), conversationId: snapshot.conversationId, source: 'voice', action: 'abort',
        expectedRunId: snapshot.runId ?? null, expectedControlVersion: snapshot.controlVersion, text,
      }, () => !this.closed) as { status?: string; message?: string } | undefined;

      return receipt?.status === 'applied' || receipt?.status === 'accepted' ? null : `任务没有停止：${receipt?.message ?? '中止没有生效'}`;
    } catch (error) {
      return `任务没有停止：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  private controllable(): boolean {
    return ['running', 'paused', 'interrupted'].includes(this.deps.getSnapshot()?.state ?? '');
  }
  private assertInputSources(origin: Input, sequences?: number[]): void {
    if (!sequences || sequences.length <= 1) {
      return;
    }

    const current = origin.input?.context;

    if (!current || !sequences.every(seq => {
      const input = this.inputHistory.get(seq + 1);
      const context = input?.input?.context;

      return input?.context.phase === 'ready' && context?.tabId === current.tabId && context.url === current.url && input.snapshot?.runId === origin.snapshot?.runId && input.snapshot?.controlVersion === origin.snapshot?.controlVersion;
    })) {
      throw new Error('未执行的前后两段来自不同页面或任务状态，不能拼接操作；请明确当前完整要求。');
    }
  }
  private async routePlanTranscript(text: string, connectionCurrent: () => boolean): Promise<{ native: boolean; spokenText?: string }> {
    const origin = this.input;
    const current = () => !this.closed && this.input === origin && connectionCurrent();
    const waitStart = Date.now();
    await this.waitForInput(origin);
    if (!current() || !this.deps.route) throw new Error('语音任务分流不可用，未执行。');
    const snapshot = origin.snapshot;
    const routeStart = Date.now();
    const result = await this.deps.route(text, snapshot?.startedAt ?? null, current, {
      nativeChat: true, requestId: randomUUID(), runId: snapshot?.runId ?? null,
      controlVersion: snapshot?.controlVersion, voiceId: this.deps.voiceId ?? 'realtime-plan',
      turn: origin.turn, input: origin.input, targets: origin.targets,
    });
    this.deps.diagnostic?.('voice_route', { turn: origin.turn, path: 'plan', waitMs: routeStart - waitStart, routeMs: Date.now() - routeStart, kind: result.kind });
    if (!current()) throw new Error('这句话已过期，未执行。');
    if (result.kind === 'none' && result.nativeChat) return { native: true };
    if (result.kind === 'none') return { native: false, spokenText: result.spokenText };
    if (result.kind === 'clarify') return { native: false, spokenText: result.message };
    if (result.kind === 'action' || result.kind === 'steer') return { native: false, ...(!result.awaitDelivery ? { spokenText: result.message } : {}) };
    return { native: false };
  }
  private async dispatchTask(text: string, action: RealtimeTaskAction, sequences?: number[]): Promise<unknown> {
    const origin = this.input;
    await this.waitForInput(origin);
    this.assertInputSources(origin, sequences);
    const current = () => !this.closed && this.input === origin;

    if (!current() || !origin.snapshot || !this.deps.dispatchTask) {
      throw new Error('任务输入已过期，未执行');
    }

    const id = action.targetId ?? origin.snapshot.conversationId;
    const target = id === origin.snapshot.conversationId ? { id, runId: origin.snapshot.runId, controlVersion: origin.snapshot.controlVersion } : origin.targets?.find(t => t.id === id);

    if (!target) {
      throw new Error('目标任务不在本轮观察中，未执行');
    }

    if (action.action === 'start' && target.id !== origin.snapshot.conversationId) {
      throw new Error('不能在其他任务会话隐式开始新任务，请明确另开要求');
    }

    return this.deps.dispatchTask((action.action === 'start' || action.action === 'steer') ? {
      requestId: randomUUID(), conversationId: target.id, originConversationId: origin.snapshot.conversationId, source: 'voice', action: action.action,
      expectedRunId: target.runId ?? null, expectedControlVersion: target.controlVersion, text, context: origin.input?.context, attachments: origin.input?.attachments
    } : {
      requestId: randomUUID(), conversationId: target.id, originConversationId: origin.snapshot.conversationId, source: 'voice', action: action.action,
      expectedRunId: target.runId ?? null, expectedControlVersion: target.controlVersion, text
    }, current);
  }
  private async waitForInput(origin: Input): Promise<void> {
    if (origin.context.phase === 'pending' && !this.closed && this.input === origin) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancelWait: (() => void) | undefined;
      const settled = new Promise<void>(resolve => {
        cancelWait = onVoiceContextSettled(origin, resolve);
      });
      const timedOut = new Promise<void>(resolve => {
        timer = setTimeout(resolve, 5000);
      });

      try {
        if (origin.context.phase === 'pending' && !this.closed && this.input === origin) {
          await Promise.race([settled, timedOut]);
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        cancelWait?.();
      }
    }

    if (this.closed || this.input !== origin || origin.context.phase !== 'ready') {
      throw new Error(origin.context.phase === 'failed' ? origin.context.error : '页面资料没有及时到达，未执行这句话。');
    }
  }
  command(command: VoiceCommand): void {
    if (this.closed) {
      return;
    }

    switch (command.kind) {
      case 'stop':
        this.close();

        return;
      case 'audio':
        this.connection?.handle({ type: 'audio', data: command.data });

        if (this.deps.diagnosticMode) {
          this.emit({ kind: 'diag', record: { type: 'append', seq: ++this.seq, eventId: `pcm-${this.seq}`, turn: command.turn, frame: command.frame ?? null, samples: Math.floor(base64Bytes(command.data).length / 2), audio: command.data } });
        }

        return;
      case 'interrupt':
        if (this.deps.diagnosticMode) {
          notifyVoiceContext(this.input);
          this.turn = command.turn;
          this.input = { turn: this.turn, snapshot: null, context: { phase: 'ready' } };
        }

        this.connection?.handle({ type: 'stop_speech' });

        return;
      case 'barge_in':
        if (!this.deps.diagnosticMode) this.connection?.handle({ type: 'barge_in' });

        return;
      case 'commit':
        if (this.deps.diagnosticMode) {
          this.emit({ kind: 'diag', record: { type: 'commit', seq: ++this.seq, eventId: `commit-${this.seq}`, turn: command.turn } });
          this.connection?.handle({ type: 'commit_audio' });

          return;
        }

        if (command.turn !== this.input.turn) {
          return;
        }

        commitVoiceInput(this.input, command.input, command.contextPending);

        return;
      case 'input_context':
        if (command.turn !== this.input.turn) {
          return;
        }

        receiveVoiceContext(this.input, command.input, command.error);

        return;
      case 'playback_done': {
        const delivery = this.responses.get(command.responseId);

        if (delivery) {
          if (this.spoken.has(command.responseId)) {
            this.deps.onPlayback?.(delivery, 'played');
          }
          else {
            this.deps.diagnostic?.('delivery_without_audio', { deliveryId: delivery, responseId: command.responseId });
          }

          this.responses.delete(command.responseId);
        }

        this.connection?.handle({ type: 'playback_done', responseId: command.responseId });

        return;
      }

      default: return;
    }
  }
  private receive(event: Record<string, unknown>): void {
    if (this.closed) {
      return;
    }

    switch (event.type) {
      case 'ready':
        this.phase = 'ready';
        const ready: Extract<VoiceEvent, {kind:'state'}> = { kind: 'state', state: 'ready', detail: '已连接，可以说了' };

        if (!this.deps.diagnosticMode) ready.inputMode = 'server_vad';
        this.emit(ready);

        if (this.deps.diagnosticMode) {
          this.emit({ kind: 'diag', record: { type: 'ready', sampleRate: 24000, maxSeconds: 60 } });
        }

        return;
      case 'status':
        if (this.phase === 'ready') {
          this.emit({ kind: 'state', state: event.phase === 'idle' ? 'ready' : 'answering', detail: String(event.text ?? '') });
        }

        return;
      case 'input_start':
        if (this.deps.diagnosticMode) {
          return;
        }

        notifyVoiceContext(this.input);
        this.turn++;
        this.input = { turn: this.turn, snapshot: this.deps.getSnapshot(), targets: this.deps.getTargets?.(), context: { phase: 'pending' } };
        this.inputHistory.set(this.turn, this.input);

        for (const turn of this.inputHistory.keys()) {
          if (turn < this.turn - 4) {
            this.inputHistory.delete(turn);
          }
        }

        this.emit({ kind: 'input_turn', turn: this.turn });

        return;
      case 'transcript': {
        const role = event.role === 'user' ? 'user' : 'assistant';

        if (this.deps.diagnosticMode && role === 'assistant') {
          return;
        }

        const text = String(event.text ?? '');
        const eventTurn = !this.deps.diagnosticMode && typeof event.turn === 'number' ? event.turn : this.turn;

        if (role === 'user') {
          const itemId = typeof event.itemId === 'string' ? event.itemId : `asr-${this.turn}`;
          this.emit({ kind: 'diag', record: { type: 'asr', turn: eventTurn, itemId, outcome: event.current === false ? 'filtered' : 'current', text } });
          this.emit({ kind: 'diag', record: { type: 'forward', turn: eventTurn, itemId, text } });
        }

        this.emit({ kind: 'text', turn: eventTurn, role, text });

        return;
      }

      case 'audio': {
        if (this.deps.diagnosticMode) {
          return;
        }

        const responseId = String(event.responseId);
        const delivery = this.responses.get(responseId);

        if (delivery && !this.spoken.has(responseId)) {
          this.spoken.add(responseId);
          this.deps.onPlayback?.(delivery, 'speaking');
        }

        this.emit({ kind: 'audio', turn: this.turn, data: String(event.data), responseId, itemId: responseId });

        return;
      }

      case 'metric':
        if (typeof event.name === 'string' && typeof event.value === 'number') this.deps.diagnostic?.('voice_metric', { turn: this.turn, name: event.name, ms: event.value });

        return;
      case 'delivery_response':
        this.responses.set(String(event.responseId), String(event.deliveryId));

        return;
      case 'response_done':
        if (this.deps.diagnosticMode) {
          this.connection?.handle({ type: 'playback_done', responseId: event.responseId });

          return;
        }

        this.emit({ kind: 'response_end', turn: this.turn, responseId: String(event.responseId) });

        return;
      case 'clear_audio':
        this.emit({ kind: 'reset_output', turn: this.turn });

        return;
      case 'error': {
        const failed: Extract<VoiceEvent, {kind:'state'}> = { kind: 'state', state: 'error', detail: String(event.message), recoverable: event.recoverable === true };

        if (event.sayAgain === true) failed.sayAgain = true;
        this.emit(failed);

        return;
      }

      case 'closed':
        this.phase = 'closed';
        notifyVoiceContext(this.input);
        this.emit({ kind: 'state', state: 'closed' });

        return;
      default: return;
    }
  }
  private emit(event: VoiceEvent): void {
    if (!this.mutedEmit) {
      this.deps.emit(event);
    }
  }
  notify(snapshot: TaskProgressSnapshot): boolean {
    const delivery = snapshot.conversationContext?.latestDelivery;
    const name = snapshot.conversationId !== this.deps.getSnapshot()?.conversationId ? taskName(snapshot) : undefined;
    if (delivery && delivery.runId === snapshot.runId) {
      return this.completeDelivery(name ? { ...delivery, text: aboutTask(name, delivery.text) } : delivery);
    }
    return this.connection?.notifyTask(progressSpeech(snapshot, name)) ?? false;
  }
  streamDelivery(stream: UserDeliveryStream): void {
    if (stream.phase === 'cancelled') {
      this.cancelled.add(stream.id);
    }
  }
  completeDelivery(delivery: Pick<UserDelivery, 'id' | 'runId' | 'kind' | 'text' | 'facts' | 'hostNote'> & {
    voiceTurn?: number;
  }): boolean {
    if (this.closed || !this.connection || this.deps.diagnosticMode || this.cancelled.has(delivery.id)) return false;
    if (this.notices.has(delivery.id)) return true;

    this.notices.add(delivery.id);
    const text = spokenDeliveryText(delivery, this.deps.getDeliverySnapshot?.({ ...delivery, phase: 'streaming' }), this.deps.getSnapshot()?.conversationId);

    const accepted = this.connection.notifyTask(text, delivery.id, () => {
      const current = this.deps.getDeliverySnapshot?.({ ...delivery, phase: 'streaming' }) ?? this.deps.getSnapshot();

      return !this.closed && !this.cancelled.has(delivery.id) && current?.runId === delivery.runId && !stateIs(current.state, 'cancelled', 'failed');
    });
    if (accepted === false) this.notices.delete(delivery.id);
    return accepted !== false;
  }
  close(emit = true): void {
    if (this.closed) {
      return;
    }

    this.phase = 'closed';
    notifyVoiceContext(this.input);
    this.mutedEmit = !emit;
    this.connection?.close();

    if (emit) {
      this.deps.emit({ kind: 'state', state: 'closed' });
    }
  }
}
