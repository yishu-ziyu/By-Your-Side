import { savePageNote } from './page-notes.js';
import { normalizePageNoteUrl } from '../shared/page-notes-store.js';
import { stateIs } from '../../../shared/task-state.js';
import { answerMarkdown } from '../../../shared/answer-cards.js';
import type { PageContext } from '../../../shared/protocol.js';
import type { TaskView } from '../../../shared/task-view.js';
import { isReadingTranslation, isReadingTranscript, isReadingTurnSource, READING_ANSWER_LIMIT, READING_KIND_SELECTION_LIMIT, READING_ROUTE_SELECTION_LIMIT, READING_TURN_LIMIT, type ReadingEvent, type ReadingFailureStage, type ReadingKind, type ReadingKindResult, type ReadingRoute, type ReadingRouteResult, type ReadingSource } from '../../../shared/reading.js';
import type { ClientMessage, ServerMessage } from '../../../shared/protocol.js';
import { readingBusy, type ReadingRecord } from '../shared/reading-state.js';
import type { PttVoice } from './ptt-capsule.js';
import { READING_VOICE, type ReadingVoiceMessage } from '../shared/ptt.js';

import { detectTrafficSource, TraceRecorder, type TraceSink } from '../../../shared/run-trace-core.js';
import { watchSelfUse } from '../shared/self-use.js';
import { createTraceSink } from '../shared/trace-store.js';

const STORE = 'readingRecords';

const DIAGNOSTICS_MAX = 64;

const ROUTE_WAIT_MS = 12_000;

const KIND_WAIT_MS = 7_000;

const PREFETCH_MS = ROUTE_WAIT_MS + 8_000;

const SETTLE_MS = 800;

const stepOf = (view: TaskView) => (view.active.at(-1)?.action ?? view.lastAction?.action ?? '正在处理').slice(0, 200);

const transcriptKey = (record: ReadingRecord) => JSON.stringify({...record, requestId: undefined, updatedAt: undefined, handoffError: undefined});

const SENTENCE_END = /[。！？!?；;\n]/g;

const FIRST_CLAUSE_MIN = 10;

const CLAUSE_END = /[，：]/g;

function firstClauseEnd(text: string): number {
  for (const match of text.matchAll(CLAUSE_END)) if (match.index + 1 >= FIRST_CLAUSE_MIN) return match.index + 1;

  return 0;
}

function sentencesEnd(text: string): number {
  let end = 0;

  for (const match of text.matchAll(SENTENCE_END)) end = match.index + 1;

  return end;
}

function speakable(markdown: string): string {
  return markdown.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ').replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '').replace(/[*_~|]/g, '').replace(/\s+/g, ' ').trim();
}

// WHY: Only cut plain speech, never a Markdown link still arriving from the model.
export function speechPart(rest: string, done: boolean, first: boolean) {
  let consumed = done ? rest.length : sentencesEnd(rest) || (first ? firstClauseEnd(rest) : 0);
  if (!done) {
    const cut = rest.slice(0, consumed).search(/\[[^\]]*(?:\]\([^)]*)?$/);
    if (cut >= 0) consumed = cut;
  }
  const spoken = speakable(rest.slice(0,consumed));
  return {consumed, text:spoken.slice(0, speechCut(spoken)), pending:spoken.slice(speechCut(spoken))};
}

function speechCut(text:string):number {
  if (text.length <= 120) return text.length;
  const end = sentencesEnd(text.slice(0,120));
  return end || (/[\uD800-\uDBFF]/.test(text[119]!) ? 119 : 120);
}

type Dependencies = {
  ready?: () => Promise<boolean>;
  send: (message: ClientMessage) => boolean;
  selected: () => string;
  import: (conversationId: string, record: ReadingRecord) => Promise<void>;
  select: (conversationId: string, tabId: number) => void;
  voice: PttVoice;
  act: (conversationId: string, text: string, context: PageContext) => Promise<boolean>;
  stopTask: (conversationId: string) => void;
  traceSink?: (sessionName: string) => TraceSink;
};

function createSelfUseReader(): () => boolean {
  if (typeof chrome !== 'undefined' && typeof chrome.storage?.local?.get === 'function' && typeof chrome.storage?.onChanged?.addListener === 'function') {
    return watchSelfUse();
  }
  return () => false;
}

export function installReading(deps: Dependencies) {
  const records = new Map<string, ReadingRecord>();
  const isSelfUse = createSelfUseReader();
  const readingTrafficSource = () => (isSelfUse() ? 'automation' as const : detectTrafficSource());
  // WHY: key diagnostics by requestId with an immutable per-selection selectionId so rapid consecutive selections on the same threadId never overwrite or cross-contaminate logs.
  const diagnostics = new Map<string, { requestId: string; selectionId: string; threadId: string; trace: TraceRecorder; terminal: string; displayed: boolean }>();
  const pruneThreadDiagnostics = (threadId: string) => {
    for (const [id, entry] of diagnostics) if (entry.threadId === threadId) diagnostics.delete(id);
  };
  const beginDiagnostic = (record: ReadingRecord): string | undefined => {
    if (!record.requestId) return undefined;
    const selectionId = crypto.randomUUID();
    if (diagnostics.size >= DIAGNOSTICS_MAX) {
      const oldestKey = diagnostics.keys().next().value;
      if (oldestKey !== undefined) diagnostics.delete(oldestKey);
    }
    const trace = new TraceRecorder(deps.traceSink ?? createTraceSink, { trafficSource: readingTrafficSource });
    trace.setRun(record.requestId);
    diagnostics.set(record.requestId, { requestId: record.requestId, selectionId, threadId: record.threadId, trace, terminal: '', displayed: false });
    trace.record('reading_start', { selectionId, requestId: record.requestId, threadId: record.threadId, transcript: record });
    return selectionId;
  };
  const finishDiagnostic = (record: ReadingRecord) => {
    const requestId = record.requestId;
    const diagnostic = requestId ? diagnostics.get(requestId) : undefined;
    const turn = record.turns.at(-1);
    if (!diagnostic || diagnostic.threadId !== record.threadId || !turn || readingBusy(record)) return;
    const key = JSON.stringify(turn);
    if (diagnostic.terminal === key) return;
    diagnostic.terminal = key;
    diagnostic.trace.record('reading_result', {
      selectionId: diagnostic.selectionId,
      requestId,
      threadId: record.threadId,
      ...(turn.failureStage ? { failureStage: turn.failureStage } : {}),
      turn,
    });
  };
  const opening = new Map<number, { requestId?: string }>();
  const finishOpening = (record: ReadingRecord) => {
    const tabId = record.source.tabId;
    if (record.handoffRequestId && opening.get(tabId)?.requestId === record.handoffRequestId) opening.delete(tabId);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const routes = new Map<string, (route: ReadingRoute) => void>();
  const kinds = new Map<string, (kind: ReadingKind) => void>();

  const judgeKind = (selection: string): Promise<ReadingKind> => {
    const requestId = crypto.randomUUID();

    return new Promise(resolve => {
      const done = (kind: ReadingKind) => { clearTimeout(wait); kinds.delete(requestId); resolve(kind); };
      const wait = setTimeout(() => done('none'), KIND_WAIT_MS);
      kinds.set(requestId, done);

      if (!selection.trim() || !deps.send({type: 'reading_kind', requestId, conversationId: deps.selected(), selection: selection.slice(0, READING_KIND_SELECTION_LIMIT)})) done('none');
    });
  };
  let speaking: { threadId: string; requestId: string; said: number; busy: boolean; pending?: string } | null = null;
  let voiced: ReadingRecord | null = null;
  let prefetched: { threadId: string; requestId: string; key: string; latest?: ReadingEvent; timer: ReturnType<typeof setTimeout>; decide: (route: ReadingRoute | null) => void } | null = null;
  const runs = new Map<string, { threadId: string; sawRun: boolean; settle?: ReturnType<typeof setTimeout>; deliveries: string[]; text: string }>();

  const removeRun = (id: string) => {
    const run = runs.get(id);
    if (!run) return false;
    clearTimeout(run.settle);
    return runs.delete(id);
  };

  let prefetchTurn: number | undefined;
  let prefetchGeneration = 0;
  const cancelPrefetch = (turn?:number) => {
    if (turn !== undefined && turn !== prefetchTurn) return;
    prefetchGeneration++;
    if (!prefetched) return;
    clearTimeout(prefetched.timer);
    prefetched.decide(null);
    deps.send({type: 'reading_cancel', threadId: prefetched.threadId, requestId: prefetched.requestId});
    prefetched = null;
  };

  const compose = (record: ReadingRecord, raw: { question?: unknown; retry?: unknown; correction?: unknown; depth?: unknown; spoken?: unknown; source?: unknown }) => {
    const busy = readingBusy(record);

    if (busy && raw.correction !== true) throw new Error('先点「停止回答」。');
    const question = typeof raw.question === 'string' ? raw.question.trim() : '';

    if (!question || question.length > 2000) throw new Error('问题要在 1–2000 字之间。');
    const last = record.turns.at(-1);
    const retry = last && (raw.retry === true || last.state === 'error') && ['stopped', 'error'].includes(last.state) && last.question === question;
    const resumed = !busy && !retry && raw.correction === true && last?.state === 'stopped' && record.interruptedTurn === record.turns.length - 1;
    const correction = busy || resumed;
    const previousTurns = retry ? record.turns.slice(0, -1) : record.turns;
    const given = raw.source && typeof raw.source === 'object' ? raw.source as Record<string, unknown> : undefined;
    const pointed = given && typeof given.text === 'string' && typeof given.surrounding === 'string'
      ? {text: given.text, surrounding: given.surrounding, ...(typeof given.truncated === 'boolean' ? {truncated: given.truncated} : {}), ...(typeof given.location === 'string' ? {location: given.location} : {})} : retry ? last.source : undefined;

    if (pointed && !isReadingTurnSource(pointed)) throw new Error('选中的文字太长，或读不出来。');
    const source = pointed ?? [...previousTurns].reverse().find(turn => turn.source)?.source ?? record.source;
    if (isReadingTranslation(question) && source.truncated) throw new Error('选中的文字太长，无法完整翻译。请缩小选区后重试。');

    if (previousTurns.length >= READING_TURN_LIMIT) throw new Error('这段问答太长了。点「在侧栏继续」。');
    const depth = raw.depth === 'deep' ? 'deep' as const : 'fast' as const;
    const spoken = raw.spoken === true;
    const turn = {question, answer: '', state: 'pending' as const, ...(spoken ? {spoken} : {}), ...(pointed ? {source: pointed} : {})};
    const candidate = {...record, depth, turns: [...previousTurns, turn]};

    if (!isReadingTranscript(candidate) || JSON.stringify(candidate).length + READING_ANSWER_LIMIT > 64000) throw new Error('这段问答太长了。点「在侧栏继续」。');

    return {candidate, turn, retry, last, busy, correction, spoken};
  };

  const advance = (record: ReadingRecord, composed: ReturnType<typeof compose>) => {
    if (composed.correction) record.correctedTurns = [...(record.correctedTurns ?? []), composed.candidate.turns.length - 1];
    record.interruptedTurn = undefined;
    record.retryCount = composed.retry ? (record.retryCount ?? 0) + 1 : undefined;
    record.depth = composed.candidate.depth;
    record.canAct = true;
    record.turns = composed.candidate.turns;
    record.transferredConversationId = undefined;
    finishOpening(record);
    record.handoffRequestId = undefined;
  };

  const apply = (record: ReadingRecord, event: ReadingEvent) => {
    if (event.act) return handToAgent(record);
    const failureStage: ReadingFailureStage | undefined = event.state === 'error'
      ? (event.failureStage ?? (event.text.trim() ? 'stream_interrupted' : 'provider'))
      : undefined;
    Object.assign(record.turns.at(-1)!, {state: event.state, answer: event.text, error: event.error, failureStage});
    publish(record);
    say(record);
  };

  const agentTurn = (record: ReadingRecord) => readingBusy(record) && record.turns.at(-1)?.agent ? record.turns.at(-1) : undefined;

  const failAgent = (record: ReadingRecord, error: string, failureStage: ReadingFailureStage = 'provider') => {
    const turn = agentTurn(record);

    if (!turn) return;
    if (record.agentConversationId) removeRun(record.agentConversationId);
    Object.assign(turn, {state: 'error', error, failureStage, step: undefined});
    publish(record);
  };

  const syncAgent = async (record: ReadingRecord, conversationId: string) => {
    const unseen = record.turns.slice(record.agentSynced ?? 0).filter(turn => !turn.agent);

    if (record.agentSynced === undefined || unseen.length) {
      deps.send({type: 'reading_import', requestId: crypto.randomUUID(), conversationId, transcript: {threadId: record.threadId, source: record.source, turns: unseen}});
      await deps.import(conversationId, {...record, turns: unseen});
    }

    record.agentSynced = record.turns.length;
  };

  const dispatchAgent = async (record: ReadingRecord) => {
    const conversationId = record.agentConversationId!, turn = agentTurn(record);

    if (!turn) return;
    await syncAgent(record, conversationId);
    if (agentTurn(record) !== turn) return;
    removeRun(conversationId);
    const source = [...record.turns].reverse().find(t => t.source)?.source ?? record.source;
    runs.set(conversationId, {threadId: record.threadId, sawRun: false, deliveries: [], text: ''});
    const context: PageContext = {tabId: record.source.tabId, title: record.source.title, url: record.source.url, selection: {text: source.text.slice(0, 2000)}};

    if (!await deps.act(conversationId, turn.question, context)) failAgent(record, '未连接到助手。内容已保留，连接恢复后可重试。', 'disconnected');
  };

  const handToAgent = (record: ReadingRecord) => {
    hush(record.threadId);
    Object.assign(record.turns.at(-1)!, {agent: true, state: 'streaming', answer: '', error: undefined, failureStage: undefined, step: '交给助手'});
    publish(record);

    if (record.agentConversationId) return void dispatchAgent(record).catch(() => failAgent(record, '没能交给助手。再试一次。', 'setup'));
    record.agentRequestId ??= crypto.randomUUID();

    if (!deps.send({type: 'conversation_create', requestId: record.agentRequestId, title: `阅读 · ${record.source.text.slice(0, 28)}`})) failAgent(record, '未连接到助手。内容已保留，连接恢复后可重试。', 'disconnected');
  };

  const finishAgent = (record: ReadingRecord, view: TaskView) => {
    const conversationId = record.agentConversationId!, run = runs.get(conversationId), turn = agentTurn(record);
    removeRun(conversationId);

    if (!turn) return;
    turn.step = undefined;

    if (!turn.answer.trim() && run?.text.trim()) turn.answer = answerMarkdown(run.text).slice(0, READING_ANSWER_LIMIT);

    if (view.state === 'cancelled') turn.state = 'stopped';
    else if (view.state === 'failed' || !turn.answer.trim()) Object.assign(turn, {state: 'error', error: '助手没做完。点「继续聊天」在侧栏看过程。', failureStage: turn.answer.trim() ? 'stream_interrupted' : 'provider'});
    else turn.state = 'done';
    publish(record);
  };

  const toPage = (record: ReadingRecord, message: object) => {
    const options = record.documentKey.startsWith('document:') ? {documentId: record.documentKey.slice(9)} : undefined;
    void chrome.tabs.sendMessage(record.source.tabId, message, options).catch(() => {});
  };

  const quiet = () => {
    if (!voiced) return;
    toPage(voiced, {type: READING_VOICE, phase: 'quiet', threadId: voiced.threadId} satisfies ReadingVoiceMessage);
    voiced = null;
  };

  const loud = (record: ReadingRecord) => {
    if (voiced?.threadId === record.threadId) return;
    quiet();
    voiced = record;
    toPage(record, {type: READING_VOICE, phase: 'speaking', threadId: record.threadId} satisfies ReadingVoiceMessage);
  };

  const endSpeaking = () => {
    speaking = null;
    quiet();
  };

  const hush = (threadId?: string) => {
    if (!speaking || (threadId && speaking.threadId !== threadId)) return;
    endSpeaking();
    deps.voice.hush();
  };

  const say = (record: ReadingRecord) => {
    const s = speaking, turn = record.turns.at(-1);

    if (!s || !turn || s.busy || s.threadId !== record.threadId || s.requestId !== record.requestId) return;
    const rest = turn.answer.slice(s.said);
    const next = s.pending
      ? { consumed: 0, text: s.pending.slice(0,speechCut(s.pending)), pending: s.pending.slice(speechCut(s.pending)) }
      : speechPart(turn.state === "done" || turn.state === "streaming" ? rest : "", turn.state === "done", s.said === 0);

    if (!next.consumed && !next.text) {
      if (turn.state !== 'streaming' && turn.state !== 'pending') endSpeaking();

      return;
    }

    s.said += next.consumed;
    s.pending = next.pending;
    const {text} = next;

    if (!text) return say(record);
    const playing = deps.voice.speak(text, record.modelConversationId, true);

    if (!playing) { endSpeaking();

 return; }
    s.busy = true;
    loud(record);
    void playing.then(reply => {
      if (speaking !== s) return;
      s.busy = false;

      if (!reply.ok) { endSpeaking();

 return; }
      const current = records.get(s.threadId);

      if (current) say(current);
    });
  };

  const ready = chrome.storage.session.get(STORE).then(saved => {
    for (const value of (Array.isArray(saved[STORE]) ? saved[STORE] : []).slice(-16)) {
      const record = value as ReadingRecord;

      if (!isReadingTranscript(record) || typeof record.documentKey !== 'string') continue;

      if (readingBusy(record)) {
        const last = record.turns.at(-1)!;
        Object.assign(last, {state: 'error', error: '连接已恢复，上次回答未完成，可以重试。', failureStage: last.answer.trim() ? 'stream_interrupted' : 'disconnected'});
      }
      records.set(record.threadId, record);
    }
  });

  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { void chrome.storage.session.set({[STORE]: [...records.values()]}); }, 100);
  };

  const publish = (record: ReadingRecord) => {
    record.updatedAt = Date.now();
    finishDiagnostic(record);
    persist();
    toPage(record, {type: 'reading_update', record});
  };

  const stop = (record: ReadingRecord, announce = true) => {
    hush(record.threadId);
    if (!record.requestId || !readingBusy(record)) return;
    const turn = record.turns.at(-1)!;

    if (!turn.agent) deps.send({type: 'reading_cancel', threadId: record.threadId, requestId: record.requestId});
    else if (record.agentConversationId && removeRun(record.agentConversationId)) deps.stopTask(record.agentConversationId);
    turn.state = 'stopped';
    turn.step = undefined;
    finishDiagnostic(record);

    if (announce) publish(record);
  };

  const handoff = async (record: ReadingRecord, attempt: {requestId?: string}, finish: () => void) => {
    if (opening.get(record.source.tabId) !== attempt) throw new Error('阅读页面已变化，请重新选择。');

    if (readingBusy(record) && !agentTurn(record)) throw new Error('先停止回答，或等回答写完，再在侧栏继续。');

    if (record.transferredConversationId) {
      finish();
      deps.select(record.transferredConversationId, record.source.tabId);
      return {ok: true, record};
    }

    if (record.agentConversationId) {
      await syncAgent(record, record.agentConversationId);
      if (opening.get(record.source.tabId) !== attempt) throw new Error('阅读页面已变化，请重新选择。');
      finish();
      deps.select(record.agentConversationId, record.source.tabId);
      record.transferredConversationId = record.agentConversationId;
      publish(record);

      return {ok: true, record};
    }

    record.handoffError = undefined;
    record.handoffRequestId ??= crypto.randomUUID();
    attempt.requestId = record.handoffRequestId;
    persist();

    if (!deps.send({type: 'conversation_create', requestId: record.handoffRequestId, title: `阅读 · ${record.source.text.slice(0, 28)}`, reading: record})) throw new Error('没有连接到助手，现在不能转到侧栏。');

    return {ok: true, record};
  };

  const sendReading = async (record: ReadingRecord, raw: Parameters<typeof compose>[1]) => {
    const composed = compose(record, raw);
    const {turn, retry, last, busy, spoken} = composed;

    if (composed.correction && busy) stop(record, false);
    advance(record, composed);
    const adopted = prefetched && prefetched.threadId === record.threadId && prefetched.key === transcriptKey(record) ? prefetched : null;

    if (adopted) { clearTimeout(adopted.timer); adopted.decide('reading'); prefetched = null; } else cancelPrefetch();
    record.requestId = adopted?.requestId ?? crypto.randomUUID();
    const selectionId = beginDiagnostic(record);
    hush();

    if (spoken) speaking = {threadId: record.threadId, requestId: record.requestId, said: 0, busy: false};

    const issued = record.requestId;
    const connected = adopted || !deps.ready || await deps.ready();
    // WHY: a stop or navigation during cold start must take precedence over a delayed request.
    if (records.get(record.threadId) !== record || record.requestId !== issued || !readingBusy(record)) return {ok: true, record, ...(selectionId ? {selectionId} : {})};
    if (!adopted && (!connected || !deps.send({type: 'reading_request', requestId: record.requestId, transcript: record, conversationId: record.modelConversationId}))) {
      hush(record.threadId);
      Object.assign(turn, {state: 'error', answer: retry && last ? last.answer : '', error: '未连接到助手。内容已保留，连接恢复后可重试。', failureStage: 'disconnected' as const});
    }

    publish(record);

    if (adopted?.latest) apply(record, adopted.latest);
    await diagnostics.get(issued)?.trace.flush();

    return {ok: true, record, ...(selectionId ? {selectionId} : {})};
  };

  const documentKey = (sender: chrome.runtime.MessageSender) => sender.documentId ? `document:${sender.documentId}` : `url:${sender.url}`;
  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    if (!raw || typeof raw.type !== 'string' || !raw.type.startsWith('reading_') || !sender.tab?.id || sender.frameId !== 0) return;
    const tab = sender.tab;
    if (raw.type === 'reading_note') {
      if (!sender.url || normalizePageNoteUrl(sender.url) !== raw.pageKey) return;
      void savePageNote(sender.url, raw).then(() => respond({ok: true}), () => respond({ok: false}));
      return true;
    }

    const attempt: { requestId?: string } = {};
    if (raw.type === 'reading_handoff') opening.set(tab.id!, attempt);
    const finish = () => { if (opening.get(tab.id!) === attempt) opening.delete(tab.id!); };
    const opened = raw.type === 'reading_handoff' ? chrome.sidePanel.open({tabId: tab.id!}) : Promise.resolve();
    void (async () => {
      await ready;
      if (deps.ready && ['reading_handoff','reading_kind'].includes(raw.type) && !await deps.ready()) {
        throw new Error('助手尚未连接，请稍后重试。');
      }
      const ownedDocument = (r: ReadingRecord) => r.source.tabId === tab.id && r.documentKey === documentKey(sender);
      const owned = (r: ReadingRecord) => ownedDocument(r) && r.source.url === sender.url;
      let record = typeof raw.threadId === 'string' ? records.get(raw.threadId) : [...records.values()].filter(owned).sort((a,b)=>a.updatedAt-b.updatedAt).at(-1);

      if (record && !owned(record)) record = undefined;

      if (raw.type === 'reading_kind') return {ok: true, kind: await judgeKind(typeof raw.text === 'string' ? raw.text : '')};

      if (raw.type === 'reading_get') return {ok: true, record};

      if (raw.type === 'reading_leave') { for (const r of records.values()) if (ownedDocument(r) && !agentTurn(r)) stop(r);

 return {ok: true}; }

      if (raw.type === 'reading_open') {
        const source: ReadingSource = {...raw.source, tabId: tab.id!, title: (tab.title ?? '').slice(0, 500), url: sender.url ?? tab.url ?? ''};

        if (!isReadingTranscript({threadId: 'validate', source, turns: []})) throw new Error('选中的文字太长，或读不出来。');
        record = [...records.values()].find(r => owned(r) && r.source.text === source.text && r.source.location === source.location && r.source.surrounding === source.surrounding);

        for (const r of records.values()) if (owned(r) && r.threadId !== record?.threadId && agentTurn(r)) stop(r);

        if (!record) {
          if (records.size >= 16) {
            const oldest = [...records.values()].filter(r => !readingBusy(r)).sort((a,b) => a.updatedAt - b.updatedAt)[0];

            if (!oldest) throw new Error('打开的阅读卡太多了。先关掉一张。');
            finishOpening(oldest);
            records.delete(oldest.threadId);
            pruneThreadDiagnostics(oldest.threadId);
          }

          record = {threadId: crypto.randomUUID(), source, turns: [], documentKey: documentKey(sender), modelConversationId: deps.selected(), updatedAt: Date.now()};
          records.set(record.threadId, record);
          persist();
        }

        record.updatedAt = Date.now(); persist();

        return {ok: true, record};
      }

      if (!record) throw new Error('这段问答已过期。重新选中文字。');

      if (raw.type === 'reading_stop') { stop(record);

 return {ok: true, record}; }

      if (raw.type === 'reading_rendered') {
        const requestId = typeof raw.requestId === 'string' ? raw.requestId : '';
        const diagnostic = requestId ? diagnostics.get(requestId) : undefined;
        if (diagnostic && diagnostic.threadId === record.threadId && diagnostic.terminal !== '' && !diagnostic.displayed
          && typeof raw.text === 'string' && raw.text.length <= READING_ANSWER_LIMIT * 2) {
          diagnostic.displayed = true;
          const surface = raw.surface === 'card' || raw.surface === 'note' || raw.surface === 'translation' ? raw.surface : undefined;
          diagnostic.trace.record('reading_display', {
            selectionId: diagnostic.selectionId,
            requestId,
            threadId: record.threadId,
            ...(surface ? { surface } : {}),
            text: raw.text,
          });
          await diagnostic.trace.flush();
        }
        return {ok: true};
      }

      if (raw.type === 'reading_send') return sendReading(record, raw);

      if (raw.type === 'reading_handoff') {
        await opened;
        return handoff(record, attempt, finish);
      }

      throw new Error('未知阅读操作。');
    })().then(respond, error => { finish(); respond({ok: false, error: error instanceof Error ? error.message : '阅读操作失败。'}); });
    void opened.catch(() => {});

    return true;
  });

  const dropTab = (tabId: number) => {
    opening.delete(tabId);
    void ready.then(() => { for (const [key, r] of records) if (r.source.tabId === tabId) {if (!agentTurn(r)) stop(r); records.delete(key); pruneThreadDiagnostics(key);}

 persist(); });
  };

  chrome.tabs.onRemoved.addListener(dropTab);
  chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.status === 'loading') dropTab(tabId); });

  return {
    interrupt(tabId: number) {
      hush();
      cancelPrefetch();
      void ready.then(() => {
        for (const r of records.values()) {
          if (r.source.tabId !== tabId || !readingBusy(r) || agentTurn(r)) continue;
          r.interruptedTurn = r.turns.length - 1;
          stop(r);
        }
      });
    },
    prefetch(tabId: number, question: string, source: unknown, turn?: number): Promise<ReadingRoute | null> {
      cancelPrefetch();
      prefetchTurn = turn;
      const generation = prefetchGeneration;
      return ready.then(() => {
        if (generation !== prefetchGeneration) return null;
        const record = [...records.values()].filter(r => r.source.tabId === tabId).sort((a, b) => a.updatedAt - b.updatedAt).at(-1);

        if (!record || readingBusy(record)) return null;
        let next: ReadingRecord;

        try {
          next = structuredClone(record);
          advance(next, compose(next, {question, correction: true, depth: 'fast', spoken: true, source}));
        } catch { return null; }
        const requestId = crypto.randomUUID();

        const transcript: ReadingRecord = {...next, requestId};

        if (!deps.send({type: 'reading_request', requestId, transcript, conversationId: next.modelConversationId})) return null;
        return new Promise<ReadingRoute | null>(resolve => {
          prefetched = {threadId: record.threadId, requestId, key: transcriptKey(next), timer: setTimeout(() => cancelPrefetch(), PREFETCH_MS), decide: resolve};
        });
      });
    },
    cancelPrefetch,
    route(utterance: string, selection: string, asked?: string): Promise<ReadingRoute> {
      const requestId = crypto.randomUUID();

      return new Promise(resolve => {
        const done = (route: ReadingRoute) => { clearTimeout(wait); routes.delete(requestId); resolve(route); };
        const wait = setTimeout(() => done('task'), ROUTE_WAIT_MS);
        routes.set(requestId, done);

        if (!deps.send({type: 'reading_route', requestId, conversationId: deps.selected(), utterance: utterance.slice(0, 2000), selection: selection.slice(0, READING_ROUTE_SELECTION_LIMIT), ...(asked ? {asked: asked.slice(0, 2000)} : {})})) done('task');
      });
    },
    routed(result: ReadingRouteResult) { routes.get(result.requestId)?.(result.route); },
    judged(result: ReadingKindResult) { kinds.get(result.requestId)?.(result.kind); },
    resumeOnOpen: (id: string) => opening.size > 0 || [...records.values()].some(r => r.transferredConversationId === id),
    receive(event: ReadingEvent) {
      void ready.then(() => {
        const record = records.get(event.threadId);

        if (record && record.agentRequestId === event.requestId && event.state === 'error') {
          record.agentRequestId = undefined; failAgent(record, event.error ?? '没能交给助手。再试一次。', event.failureStage ?? 'setup');

 return;
        }

        if (record && record.handoffRequestId === event.requestId && event.state === 'error') {
          finishOpening(record); record.handoffError = event.error ?? '没能转到侧栏。再试一次。'; record.handoffRequestId = undefined; publish(record);

 return;
        }

        if (prefetched?.requestId === event.requestId) {
          prefetched.latest = event;
          if (event.act) prefetched.decide(record?.agentConversationId && record.turns.at(-1)?.agent ? 'reading' : 'task');
          else if (event.text.trim()) prefetched.decide('reading');
          else if (event.state === 'error' || event.state === 'stopped') prefetched.decide(null);

 return; }

        if (!record || record.requestId !== event.requestId || !readingBusy(record) || agentTurn(record)) return;
        apply(record, event);
      });
    },
    server(msg: ServerMessage) {
      const conversationId = msg.type === 'task_view' ? msg.view.conversationId : msg.type === 'agent_event' ? msg.conversationId : undefined;
      const run = conversationId ? runs.get(conversationId) : undefined;

      if (!conversationId || !run) return;
      const record = records.get(run.threadId);

      if (!record || record.agentConversationId !== conversationId || !agentTurn(record)) { removeRun(conversationId);

 return; }
      const turn = agentTurn(record)!;

      if (msg.type === 'agent_event') {
        const event = msg.event;

        if (event.kind === 'user_delivery' && event.delivery.kind !== 'ack') {
          run.deliveries.push(answerMarkdown(event.delivery.text));
          turn.answer = run.deliveries.join('\n\n').slice(0, READING_ANSWER_LIMIT);
          publish(record);
        } else if (event.kind === 'text_delta') run.text += event.delta;
        else if (event.kind === 'tool_start') run.text = '';

        return;
      }

      if (msg.type !== 'task_view') return;
      const view = msg.view;
      clearTimeout(run.settle);

      if (view.state === 'running') { run.sawRun = true; turn.step = stepOf(view); publish(record); }
      else if (view.state === 'paused') { turn.step = '页面现在归你，操作完在侧栏点「交还」'; publish(record); }
      else if (run.sawRun && stateIs(view.state, 'idle', 'cancelled', 'failed', 'interrupted')) run.settle = setTimeout(() => { if (runs.get(conversationId) === run) finishAgent(record, view); }, SETTLE_MS);
    },
    busy: () => !!speaking || !!prefetched || !!runs.size || !!opening.size || [...records.values()].some(readingBusy),
    disconnected() {
      if (speaking) hush();
      cancelPrefetch();
      opening.clear();
      for (const id of runs.keys()) removeRun(id);
      void ready.then(() => {
        for (const r of records.values()) {
          if (!readingBusy(r)) continue;
          const last = r.turns.at(-1)!;
          Object.assign(last, {
            state: 'error',
            error: '连接中断，已保留回答。恢复连接后可以重试。',
            failureStage: last.answer.trim() ? 'stream_interrupted' : 'disconnected',
          });
          publish(r);
        }
      });
    },
    created(message: Extract<ServerMessage, {type: 'conversation_created'}>) {
      void ready.then(async () => {
        const asking = [...records.values()].find(r => r.agentRequestId === message.requestId);

        if (asking) {
          asking.agentRequestId = undefined;
          asking.agentConversationId = message.conversation.id;
          persist();
          await dispatchAgent(asking).catch(() => failAgent(asking, '没能交给助手。再试一次。', 'setup'));

          return;
        }

        const record = [...records.values()].find(r => r.handoffRequestId === message.requestId);

        if (!record || record.transferredConversationId === message.conversation.id) return;
        const attempt = opening.get(record.source.tabId);
        if (!attempt || attempt.requestId !== message.requestId) return;
        try {
          await deps.import(message.conversation.id, record);
          if (opening.get(record.source.tabId) !== attempt) return;
          deps.select(message.conversation.id, record.source.tabId);
          record.transferredConversationId = message.conversation.id;
          record.handoffError = undefined;
        } catch {
          if (opening.get(record.source.tabId) !== attempt) return;
          record.handoffError = '没能转到侧栏。再试一次。';
        } finally {
          if (opening.get(record.source.tabId) === attempt) {
            finishOpening(record);
            publish(record);
          }
        }
      });
    },
  };
}
