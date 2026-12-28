import { stateIs } from '../../shared/task-state.js';
import {NAVIGATION_HINT} from './live-navigation.js';
import { commitVoiceInput, receiveVoiceContext, type VoiceTurnInput as Input } from './voice-turn.js';
import { aboutTask, progressSpeech, taskName } from './voice-receipt.js';
import { createVoiceDelivery } from './voice-delivery.js';
import { spokenDeliveryText, type RealtimeVoiceDependencies } from './realtime-voice-session.js';
import type { VoiceCommand, VoiceRouteResult, TaskProgressSnapshot, UserDelivery, UserDeliveryStream } from '../../shared/voice.js';
import { utf8ByteLength } from '../../shared/bytes.js';
import { GPT_LIVE_CONTEXT_BYTES } from '../../shared/gpt-live.js';
import { VoiceIntentError } from './voice-errors.js';

const INSTRUCTIONS = `你是浏览器助手的实时语音层，自己没有任何工具。
用户要查资料、读网页、操作网页、问任务进度、停止或修改任务，或者任何需要真实信息、推理或动手的事，都委派给客户端。每个请求只委派一次，然后等结果。
用户新的追问、更正和明确的重试算新请求。回执和结果不是用户请求：不要再委派，也不要复述原请求。
委派的事在做的时候，可以自然地接话，但不要说进度，不要说"我这就去查""马上好"这类话。
commentary 通道送来的内容是静默背景，可以参考，但不要念出来。
speakable 通道送来的内容就是要交给用户的答案：照原意说出来，不加任何事实，不加客套、确认或进度说法。不要提通道或委派。
一律用中文回答，简短，一般一两句话。${NAVIGATION_HINT}`;

function chatgptAccountId(access: string): string | null {
  try {
    const payload = JSON.parse(atob(access.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, { chatgpt_account_id?: unknown } | undefined>;
    const id = payload['https://api.openai.com/auth']?.chatgpt_account_id;

    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  }
}

function speechText(text: string): string {
  return text.replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1').replace(/https?:\/\/[^\s)\]）。，；]+/g, '').replace(/<\/?[a-z][^>]*>/gi, '').replace(/\*\*|__|`/g, '').replace(/^[ \t]*#{1,6}\s+/gm, '').replace(/[ \t]{2,}/g, ' ').trim();
}

function liveContextText(raw: string, channel: 'speakable' | 'commentary', hostNote?: string): string {
  const text = speechText(raw);

  if (utf8ByteLength(text) <= GPT_LIVE_CONTEXT_BYTES) return text;
  const note = hostNote ? speechText(hostNote) : '';
  const suffix = channel === 'speakable' ? ' 完整内容在侧栏。' : ' 完整结果保留在客户端。';
  const prefix = `${note ? `${note} ` : ''}${channel === 'speakable' ? '先说开头：' : ''}`;
  let excerpt = '';

  for (const ending of text.matchAll(/[。！？!?]+[”」』"]*|\.(?=\s|$)/g)) {
    const next = text.slice(0, ending.index + ending[0].length).trim();

    if (/^(?:\d+|[a-z])\.$/i.test(next.split('\n').at(-1)?.trim() ?? '')) continue;

    if (utf8ByteLength(`${prefix}${next}${suffix}`) > GPT_LIVE_CONTEXT_BYTES) break;
    excerpt = next;
  }

  if (excerpt) return `${prefix}${excerpt}${suffix}`;

  if (note) return utf8ByteLength(note + suffix) <= GPT_LIVE_CONTEXT_BYTES ? note + suffix : '结果还有需要核对的部分，完整内容在侧栏。';

  return channel === 'speakable' ? '回答较长，完整内容在侧栏。' : '结果较长，完整内容保留在客户端。';
}

function normalizeWords(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, '');
}

function covers(whole: string, part: string): boolean {
  const needle = normalizeWords(part);

  return !needle || normalizeWords(whole).includes(needle);
}


type BoundDelegation = { phase: 'bound'; runId: string; owner?: string };
type Delegation = { id: string; text: string; viaSession?: true; state:
  | { phase: 'routing' | 'done' }
  | { phase: 'queued'; owner: string; request: string }
  | BoundDelegation };


const HOST_GATE_MS = 500;

type DelegationGroup = {
  key: string;
  texts: string[];
  usedText: string;
  phase: 'new' | 'routing' | 'routed';
  repaired: boolean;
  incomplete?: boolean;
  runId?: string | null;
  conversationId?: string;
  late: Delegation[];
};

// WHY: Delegation may precede the final transcript. Never bind a browser action to the assistant's paraphrase.
export class LiveSpeech {
  private active?: { id:string; cancel:AbortController; ready:Promise<void>; wake:()=>void };
  begin(id:string):void {
    if (this.active?.id === id) return;
    this.close();
    let wake!:()=>void;
    const ready = new Promise<void>(done=>{ wake = done; });
    this.active = {id,ready,wake,cancel:new AbortController()};
  }
  finish(id:string):void { if (this.active?.id === id) this.active.wake(); }
  close():void { this.active?.cancel.abort(); this.active?.wake(); this.active = undefined; }
  async confirmed(id:string):Promise<AbortSignal|undefined> {
    const active=this.active;
    if (!active || active.id !== id) return;
    // WHY: 以同轮最终转写为准。下一次发言或断开都会取消并唤醒当前等待。
    await active.ready;
    if (!active.cancel.signal.aborted) return active.cancel.signal;
  }
}

export class GptLiveSession {
  private closed = false;
  private turn = 1;
  private readonly inputs = new Map<number, Input>();
  private readonly delegations = new Map<string, Delegation>();
  private readonly groups = new Map<string, DelegationGroup>();

  private readonly speech = new LiveSpeech();
  private spokenOver: string | null = null;
  private readonly notices = new Set<string>();
  private readonly cancelled = new Set<string>();
  private readonly dialogue = new Map<string, { role: 'user' | 'assistant'; text: string }>();
  private readonly speaking = new Map<string, string>();
  private readonly gateTimers = new Set<ReturnType<typeof setTimeout>>();
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private readonly delivery = createVoiceDelivery({ now: () => Date.now() });
  constructor(private readonly deps: RealtimeVoiceDependencies) {
  }
  start(access: string): void {
    if (this.closed) return;
    this.deps.emit({ kind: 'state', state: 'connecting', detail: '正在连接 GPT-Live' });
    const accountId = chatgptAccountId(access);

    if (!accountId) {
      this.deps.emit({ kind: 'state', state: 'error', detail: 'ChatGPT 登录信息不完整：请在设置里重新用 ChatGPT 登录。' });
      this.close(false);

      return;
    }

    const persona = this.deps.persona?.trim();
    this.deps.emit({ kind: 'gpt_live_auth', access, accountId, instructions: persona ? `${INSTRUCTIONS}\n说话的语气：${persona}` : INSTRUCTIONS });
  }
  command(command: VoiceCommand): void {
    if (this.closed) return;

    switch (command.kind) {
      case 'stop':
        this.close();

        return;
      case 'gpt_live_user_start':
        this.speech.begin(command.turnId);
        this.spokenOver = command.overlap ? command.turnId : null;
        return;
      case 'gpt_live_connected':
        this.deps.emit({ kind: 'state', state: 'ready', detail: '已连接，可以说了', inputMode: 'server_vad' });

        return;
      case 'delegation':
        void this.delegate(command.delegationId, command.text, command.userTurnId);

        return;
      case 'gpt_live_transcript':
        if (command.role === 'user' && !command.text.trim()) {
          this.speech.finish(command.turnId);
          return;
        }
        this.dialogue.set(command.turnId, { role: command.role, text: command.text });

        while (this.dialogue.size > 12) this.dialogue.delete(this.dialogue.keys().next().value!);

        if (command.role === 'user') {
          this.speech.finish(command.turnId);
          this.delivery.handle({ type: 'user_spoke' });
          this.repairWithUserWords(command.turnId, command.text);
          this.gate(command.turnId, command.text);
        }

        return;
      case 'playback_done': {
        const delivery = this.speaking.get(command.responseId);

        if (!delivery) return;
        this.speaking.delete(command.responseId);
        this.deps.onPlayback?.(delivery, 'played');

        return;
      }

      case 'commit': {
        const input = this.inputs.get(command.turn);

        if (!input) return;
        commitVoiceInput(input, command.input, command.contextPending);

        return;
      }

      case 'input_context': {
        const input = this.inputs.get(command.turn);

        if (!input) return;
        receiveVoiceContext(input, command.input, command.error);

        return;
      }

      default: return;
    }
  }
  private talkedOver(userTurnId?: string): boolean {
    return this.spokenOver !== null && (userTurnId === undefined || userTurnId === this.spokenOver);
  }
  private gate(turnId: string, text: string): void {
    const timer = setTimeout(() => {
      this.gateTimers.delete(timer);

      if (this.closed || this.groups.has(turnId) || !text.trim()) return;
      this.deps.diagnostic?.('gpt_live_host_gate', { turnId, chars: text.length });
      void this.delegate(`host-${crypto.randomUUID()}`, text, turnId, true);
    }, HOST_GATE_MS);

    this.gateTimers.add(timer);
  }
  private async confirmInput(origin:Input,proposal:string,turnId?:string):Promise<{text?:string;signal?:AbortSignal}|null> {
    const [,signal] = await Promise.all([this.waitForInput(origin),turnId ? this.speech.confirmed(turnId) : undefined]);
    // SAFETY: A structured proposal without a turn cannot be used as the user's own words. The transcript gate handles the real turn separately.
    if (!turnId) return proposal.includes('browser_action') ? null : {};
    const original=this.dialogue.get(turnId);
    if (!signal || signal.aborted || original?.role !== 'user' || !original.text.trim()) return null;
    return {signal,text:original.text};
  }
  private async delegate(id: string, text: string, userTurnId?: string, viaSession = false): Promise<void> {
    if (this.delegations.has(id) || !this.deps.route) return;
    const group = this.groupFor(id, userTurnId);
    const record: Delegation = { id, text, state: { phase: 'routing' }, ...(viaSession ? { viaSession: true as const } : {}) };
    this.delegations.set(id, record);
    group.texts.push(text);

    if (group.phase === 'routed') { this.resolveJoiner(group, record); return; }

    if (group.phase === 'routing') { group.late.push(record); return; }
    group.phase = 'routing';
    const origin: Input = { turn: ++this.turn, snapshot: this.deps.getSnapshot(), targets: this.deps.getTargets?.(), context: { phase: 'pending' } };
    this.inputs.set(origin.turn, origin);
    this.deps.emit({ kind: 'input_turn', turn: origin.turn });
    const requestId = `gptlive-${crypto.randomUUID()}`;
    const recentTurns = userTurnId ? [...this.dialogue].filter(([turnId]) => turnId !== userTurnId).map(([, turn]) => turn) : [];
    let result: VoiceRouteResult;
    let userWords: string | undefined;
    let delegated = '';
    let requestText = '';
    let signal:AbortSignal|undefined;

    try {
      const confirmed = await this.confirmInput(origin,text,userTurnId);
      if (!confirmed) {
        group.phase = 'routed';
        this.answer(record,'commentary','这句话没有确认完整或已被新话替代，没有发起操作。');
        record.state = {phase:'done'};
        this.resolveLate(group);
        return;
      }
      this.deps.diagnostic?.('gpt_live_route_start', { delegationId: id });
      userWords = confirmed.text;
      signal = confirmed.signal;
      delegated = group.texts.join('');
      requestText = userWords ?? delegated;
      group.usedText = requestText;
      const snapshot = origin.snapshot;
      result = await this.deps.route(requestText, () => !this.closed && !signal?.aborted, {
        directSignal: viaSession ? undefined : signal,
        navigationProposal: group.texts.length === 1 ? text : undefined,
        nativeChat: true, requestId, runId: snapshot?.runId ?? null, controlVersion: snapshot?.controlVersion,
        voiceId: this.deps.voiceId ?? 'gpt-live', turn: origin.turn, input: origin.input, targets: origin.targets, recentTurns,
        interruptedSpeech: this.talkedOver(userTurnId),
      });
    } catch (error) {
      if (signal?.aborted || this.closed) {
        group.phase = 'routed';
        if (!this.closed) {
          this.answer(record,'commentary','用户已经改口，忽略上一次待处理的请求。');
          record.state = {phase:'done'};
          this.resolveLate(group);
        }
        return;
      }
      this.reportRouteFailure(record,group,error);
      return;
    } finally {
      this.inputs.delete(origin.turn);
    }

    this.deps.diagnostic?.('gpt_live_delegation', {
      delegationId: id, requestId, kind: result.kind,
      source: requestText === userWords ? 'user_words' : 'delegated',
      diverged: !!userWords && normalizeWords(userWords) !== normalizeWords(delegated),
      delegatedChars: delegated.length, userWordsChars: userWords?.length ?? 0,
      delegated: delegated.slice(0, 80), userWords: (userWords ?? '').slice(0, 80),
    });
    group.phase = 'routed';
    if (this.trackResult(result, record, group, userTurnId)) return;

    if (record.viaSession) {
      const differs = result.kind === 'action' || result.kind === 'steer' || result.kind === 'clarify' ? result.message : result.kind === 'none' ? result.spokenText : undefined;

      if (differs) this.answer(record, 'commentary', `客户端对用户刚才那句的处理：${differs}。你刚才的回答如果和它不一致，简短更正；一致就不用再说。`);
      record.state = { phase: 'done' };
      this.resolveLate(group);

      return;
    }

    if (result.kind === 'action' || result.kind === 'steer' || result.kind === 'clarify') this.answer(record, 'speakable', result.message);
    else if (result.kind === 'none' && result.spokenText) this.answer(record, 'speakable', result.spokenText);
    else if (result.kind === 'none' && result.nativeChat) this.answer(record, 'commentary', '这句是闲聊，客户端没有要做的事。请你直接简短回答用户。');
    else if (result.kind === 'listening') this.answer(record, 'commentary', '用户的话还没说完，等他说完再回答。');
    else if (result.kind === 'silent') this.answer(record, 'commentary', '用户不需要回答，保持安静。');
    else this.answer(record, 'commentary', '客户端没有可交给用户的结果。请你直接简短回答用户，不要编造事实。');

    this.resolveLate(group);
    record.state = { phase: 'done' };
  }
  private trackResult(result: VoiceRouteResult, record: Delegation, group: DelegationGroup, userTurnId?: string): boolean {
    const id = record.id;
    if ((result.kind === "listening" || result.kind === "clarify") && userTurnId) {
      group.incomplete = true;
      const latest = this.dialogue.get(userTurnId)?.text;
      if (latest && this.releaseIncomplete(group, latest)) this.gate(userTurnId, latest);
    }
    const receipt = result.kind === 'action' || result.kind === 'steer' ? result.receipts?.[0] : undefined;
    if ((result.kind === "action" || result.kind === "steer") && result.ok && result.receipts && result.receipts.length > 1
      && this.bindSeparateResults(record, result.receipts)) {
      this.answer(record, "commentary", result.message);
      this.resolveLate(group);
      return true;
    }

    if ((result.kind === 'action' || result.kind === 'steer') && result.ok && result.status === 'accepted' && receipt?.runId) {
      record.state = { phase: 'bound', owner: receipt.conversationId, runId: receipt.runId };
      this.delivery.handle({ type: 'bound', delegationId: id, runId: receipt.runId });
      this.watchProgress();
      group.runId = receipt.runId;
      group.conversationId = receipt.conversationId;
      this.deps.diagnostic?.("gpt_live_task_bound", {delegationId:id,runId:receipt.runId});
      this.answer(record, 'commentary', result.message);
      this.resolveLate(group);
      if (userTurnId) this.repairWithUserWords(userTurnId, this.dialogue.get(userTurnId)?.text ?? '');

      return true;
    }

    if (result.kind === 'action' && result.ok && result.status === 'queued' && receipt?.conversationId) {
      record.state = { phase: 'queued', owner: receipt.conversationId, request: receipt.requestId };
      this.deps.diagnostic?.('gpt_live_task_queued', { delegationId: id, conversationId: receipt.conversationId });
      this.answer(record, 'commentary', '这件事排在正在做的上一件后面，还没开始做，也还没有结果。可以简短告诉用户上一件做完就接着做；不要说已经做了、已经记下或已经保存。');
      this.resolveLate(group);

      return true;
    }

    return false;
  }
  private reportRouteFailure(record:Delegation,group:DelegationGroup,error:unknown):void {
    const message = error instanceof VoiceIntentError
      ? error.code === 'classifier_timeout' ? '处理请求的服务超时，这句话还没有执行，原任务没有改变。'
        : '处理语音请求的服务暂时失败，这句话还没有执行，原任务没有改变。'
      : `这句没有执行：${error instanceof Error ? error.message : String(error)}`;

    if (record.viaSession) { this.deps.diagnostic?.('gpt_live_host_gate_failed', { delegationId: record.id, detail: message.slice(0, 120) }); record.state = { phase: 'done' }; }
    else this.answer(record, 'speakable', message);
    group.phase = 'routed';
    this.resolveLate(group);

  }
  private groupFor(id: string, userTurnId?: string): DelegationGroup {
    const key = userTurnId ?? `item:${id}`;
    let group = this.groups.get(key);

    if (!group) {
      group = { key, texts: [], usedText: '', phase: 'new', repaired: false, late: [] };
      this.groups.set(key, group);
    }

    return group;
  }
  private resolveLate(group: DelegationGroup): void {
    for (const record of group.late.splice(0)) this.resolveJoiner(group, record);
  }
  private resolveJoiner(group: DelegationGroup, record: Delegation): void {
    if (!covers(group.usedText, record.text)) void this.steerInto(group, record.text, 'item');

    this.answer(record, 'commentary', '这句已并入同一句请求处理，不用另外回答。');
    record.state = { phase: 'done' };
  }
  private bindSeparateResults(record: Delegation, receipts: readonly import("../../shared/task-actions.js").TaskReceipt[]): boolean {
    let attached = false;
    for (const receipt of receipts) {
      if (receipt.status !== "queued" && !(receipt.status === "accepted" && receipt.runId)) continue;
      const part: Delegation = attached ? {id: crypto.randomUUID(), viaSession:true, text:record.text, state:{phase:"routing"}} : record;
      if (attached) this.delegations.set(part.id, part);
      attached = true;
      if (receipt.status === "queued") {
        part.state = {phase:"queued", owner:receipt.conversationId, request:receipt.requestId};
      } else {
        part.state = {phase:"bound", owner:receipt.conversationId, runId:receipt.runId!};
        this.delivery.handle({type:"bound", delegationId:part.id, runId:receipt.runId!});
        this.watchProgress();
      }
    }
    return attached;
  }
  private releaseIncomplete(group: DelegationGroup, words:string): boolean {
    if (!group.incomplete || !words.trim() || covers(group.usedText, words)) return false;
    return this.groups.delete(group.key);
  }
  private repairWithUserWords(turnId: string, userWords: string): void {
    const group = this.groups.get(turnId);
    if (group && this.releaseIncomplete(group, userWords)) return;

    if (!group?.runId || group.repaired || covers(group.usedText, userWords)) return;
    group.repaired = true;
    void this.steerInto(group, userWords, 'user_words');
  }
  private async steerInto(group: DelegationGroup, text: string, why: string): Promise<void> {
    group.usedText = `${group.usedText} ${text}`;

    if (!this.deps.dispatchTask || !group.runId || !group.conversationId) {
      this.deps.diagnostic?.('gpt_live_delegation_repair', { group: group.key, why, chars: text.length, status: 'unavailable' });

      return;
    }

    try {
      const outcome = await this.deps.dispatchTask({ requestId: `gptlive-fix-${crypto.randomUUID()}`, conversationId: group.conversationId, source: 'voice', action: 'steer', expectedRunId: group.runId, text }, () => !this.closed) as { status?: string } | undefined;
      this.deps.diagnostic?.('gpt_live_delegation_repair', { group: group.key, why, chars: text.length, status: outcome?.status ?? 'unknown' });
    } catch (error) {
      this.deps.diagnostic?.('gpt_live_delegation_repair', { group: group.key, why, chars: text.length, status: 'error', detail: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
    }
  }
  private answer(record: Delegation, channel: 'speakable' | 'commentary', raw: string, hostNote?: string): boolean {
    const text = liveContextText(raw, channel, hostNote);

    if (this.closed || record.state.phase === 'done' || !text.trim()) return false;

    if (channel === 'speakable') { record.state = { phase: 'done' }; this.delivery.handle({ type: 'done', delegationId: record.id }); }
    this.deps.diagnostic?.('gpt_live_delegation_context', { delegationId: record.id, channel, chars: text.length, viaSession: !!record.viaSession });
    this.deps.emit(record.viaSession ? { kind: 'live_context', channel, text } : { kind: 'delegation_context', delegationId: record.id, channel, text });

    return true;
  }
  private settle(runId: string | null | undefined): Delegation | undefined {
    const [latest, ...older] = [...this.delegations.values()].reverse().filter(d => d.state.phase === 'bound' && d.state.runId === runId);

    for (const record of older) {
      this.answer(record, 'commentary', '这次委派的结果已随后一次委派送达，不用另外回答。');
      record.state = { phase: 'done' };
      this.delivery.handle({ type: 'done', delegationId: record.id });
    }

    return latest;
  }
  endQueued(owner: string, requestId: string, text: string | null): void {
    const record = [...this.delegations.values()].find(d => d.state.phase === 'queued' && d.state.owner === owner && d.state.request === requestId);

    if (!record) return;
    this.deps.diagnostic?.('gpt_live_queued_ended', { delegationId: record.id, spoken: !!text });

    if (text) { this.answer(record, 'speakable', text); return; }
    this.answer(record, 'commentary', '这件事已经取消，没有开始做；用户已经知道，不用再提。');
    record.state = { phase: 'done' };
  }
  bindQueued(owner: string, runId: string): boolean {
    const record = [...this.delegations.values()].find(d => d.state.phase === 'queued' && d.state.owner === owner);

    if (!record) return false;
    record.state = { phase: 'bound', owner, runId };
    this.delivery.handle({ type: 'bound', delegationId: record.id, runId });
    this.watchProgress();

    return true;
  }
  private async waitForInput(origin: Input): Promise<void> {
    const end = Date.now() + 5000;

    while (origin.context.phase === 'pending' && !this.closed && Date.now() < end) {
      await new Promise(r => setTimeout(r, 20));
    }

    if (this.closed || origin.context.phase !== 'ready') {
      throw new Error(origin.context.phase === 'failed' ? origin.context.error : '页面资料没有及时到达，未执行这句话。');
    }
  }
  notify(snapshot: TaskProgressSnapshot): boolean {
    const delivery = snapshot.conversationContext?.latestDelivery;
    const name = snapshot.conversationId !== this.deps.getSnapshot()?.conversationId ? taskName(snapshot) : undefined;
    if (delivery && delivery.runId === snapshot.runId && delivery.kind !== "ack" && !this.cancelled.has(delivery.id)) {
      return this.completeDelivery(name ? { ...delivery, text: aboutTask(name, delivery.text) } : delivery);
    }

    const record = stateIs(snapshot.state, 'failed', 'cancelled', 'idle') ? this.settle(snapshot.runId) : undefined;
    return record ? this.answer(record, 'speakable', progressSpeech(snapshot, name)) : false;
  }
  streamDelivery(stream: UserDeliveryStream): void {
    if (stream.phase === 'cancelled') this.cancelled.add(stream.id);
  }
  completeDelivery(delivery: Pick<UserDelivery, 'id' | 'runId' | 'kind' | 'text' | 'facts' | 'hostNote'>): boolean {
    const blocked = this.closed ? 'closed' : delivery.kind === 'ack' ? 'ack' : this.notices.has(delivery.id) ? 'already_sent' : this.cancelled.has(delivery.id) ? 'cancelled' : null;
    if (blocked) { this.deps.diagnostic?.('gpt_live_delivery_skipped',{id:delivery.id,runId:delivery.runId,reason:blocked}); return blocked === 'already_sent'; }
    const record = this.settle(delivery.runId);

    if (!record) {this.deps.diagnostic?.('gpt_live_delivery_skipped',{id:delivery.id,runId:delivery.runId,reason:'no_waiting_delegation'});return false;}
    const owner = this.deps.getDeliverySnapshot?.({ ...delivery, phase: 'streaming' });

    if (!this.answer(record, 'speakable', spokenDeliveryText(delivery, owner, this.deps.getSnapshot()?.conversationId), owner?.goalCheck?.status === 'done' ? undefined : delivery.hostNote)) return false;
    this.notices.add(delivery.id);

    if (record.viaSession) return true;
    this.speaking.set(record.id, delivery.id);
    this.deps.onPlayback?.(delivery.id, 'speaking');
    return true;
  }
  private watchProgress(): void {
    this.progressTimer ??= setInterval(() => this.tickProgress(), 2_000);
  }
  private tickProgress(): void {
    const waiting = [...this.delegations.values()].filter((d): d is Delegation & { state: BoundDelegation } => d.state.phase === 'bound');

    if (!waiting.length || this.closed) { if (this.progressTimer) clearInterval(this.progressTimer); this.progressTimer = null; return; }
    const tick = waiting.map(record => {
      const snapshot = record.state.owner && this.deps.snapshotOf ? this.deps.snapshotOf(record.state.owner) : this.deps.getSnapshot();
      const running = snapshot?.state === 'running' && record.state.runId === snapshot.runId;

      return { delegationId: record.id, runId: record.state.runId, running, step: running ? snapshot.active.at(-1)?.action ?? null : null };
    });

    for (const action of this.delivery.handle({ type: 'tick', waiting: tick })) {
      this.deps.diagnostic?.('gpt_live_progress', { delegationId: action.delegationId, runId: action.runId, step: action.step, quietMs: action.quietMs });
      this.deps.emit({ kind: 'live_context', channel: 'speakable', text: action.text });
    }
  }
  close(emit = true): void {
    if (this.closed) return;
    this.closed = true;
    this.speech.close();

    if (this.progressTimer) clearInterval(this.progressTimer);
    this.progressTimer = null;

    for (const timer of this.gateTimers) clearTimeout(timer);
    this.gateTimers.clear();
    this.dialogue.clear();

    if (emit) this.deps.emit({ kind: 'state', state: 'closed' });
  }
}
