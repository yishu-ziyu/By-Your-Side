import { answerSpeech, cardPreview, type CardPreview } from '../../../shared/answer-cards.js';
import type { ServerMessage } from '../../../shared/protocol.js';
import type { TaskView } from '../../../shared/task-view.js';
import { PTT_CAPSULE, PTT_LEVEL, type PttCapsule, type PttSpeechReply } from '../shared/ptt.js';

const SETTLE_MS = 800;

interface Tracked {
  tabId: number; conversationId: string; heard: string; sawRun: boolean; result: string | null; card: CardPreview | null; settle?: ReturnType<typeof setTimeout>;
  spokenText?: string; utterance: number; speaking?: boolean; queue: string[]; last?: Extract<PttCapsule, { phase: 'doing' | 'done' | 'waiting' }>; ack: string | null; ackUtterance?: number;
  timingId?: string; marked: Set<string>;
}

export type PttTiming = (pttId: string, conversationId: string, point: string, at?: number) => void;

const ACK_FALLBACK = '好，马上做。';

const ACK_QUESTION = '好，我看一下。';

const ACK_MAX = 14;

const ACK_FILLER = /^(?:能不能帮我|可不可以帮我|能不能|可不可以|麻烦你|麻烦|帮忙|请你|请|帮我|给我|替我|嗯|呃|(?:那|好|你)(?![个的们好]))/;

const ACK_BARE = /^(?:嗯+|呃+|啊+|那个|这个|好的?|好吧|行|对|ok|okay)$/i;

const ACK_HESITANT = /^(?:不用了?|算了|我?再?想想|没事|等等|等一下|先别|取消)[。！？!，,\s]*$/; // WHY: hardcode-ok 仅独立的犹豫短语抑制本地语音确认，不影响任务识别和派发。

const ACK_UNSAFE = /[我你他她]|不要|别|就行|就好|就可以|即可|也行|都行|最好/;

function ackFor(heard: string): string | null {
  if (ACK_HESITANT.test(heard.trim())) return null;

  if (/[?？]|吗|什么|怎么|为什么|多少|哪/.test(heard)) return ACK_QUESTION;
  const clauses = heard.split(/[，,。！!；;…\n]+/).map(part => part.trim()).filter(part => part && !ACK_BARE.test(part)).map(part => {
    let rest = part;

    for (let before = ''; before !== rest;) { before = rest; rest = rest.replace(ACK_FILLER, ''); }

    return rest.replace(/一下/g, '').replace(/(?:吧|呢|啊|呀|哦|啦|谢谢)+$/, '').trim();
  }).filter(Boolean);
  const task = clauses.length === 1 ? clauses[0]! : '';

  return task.length >= 2 && task.length <= ACK_MAX && /[\u4e00-\u9fff]/.test(task) && !ACK_UNSAFE.test(task) ? `好，${task}。` : ACK_FALLBACK;
}

function firstSentence(text: string): string {
  const plain = text.replace(/[#*`>_[\]]/g, '').replace(/\s+/g, ' ').trim();
  const end = plain.search(/[。！？!?](\s|$)|[。！？]/);
  const sentence = end >= 0 ? plain.slice(0, end + 1) : plain;

  return sentence.length > 80 ? `${sentence.slice(0, 79)}…` : sentence;
}

const stepOf = (view: TaskView) => view.active.at(-1)?.action ?? view.lastAction?.action ?? null;

export interface PttVoice { prepare(): void; speak(text: string, conversationId: string, quiet?: boolean): Promise<PttSpeechReply> | null; hush(): void }

function speechFor(capsule: PttCapsule): string | null {
  if (capsule.phase === 'done') return capsule.left ? `${capsule.result} 留给你的：${capsule.left}` : capsule.result;

  if (capsule.phase === 'waiting') return `需要你：${capsule.reason}`;

  return null;
}

export function installPttCapsule(onChange: () => void, voice: PttVoice, timing: PttTiming = () => {}) {
  type Capture = { phase: "idle" } | { phase: "recording" | "failed"; tabId: number } | { phase: "tracking"; task: Tracked };
  let capture: Capture = { phase: "idle" };
  const trackedTask = () => capture.phase === "tracking" ? capture.task : null;

  const show = (tabId: number, capsule: PttCapsule | null) => {
    void chrome.tabs.sendMessage(tabId, { type: PTT_CAPSULE, capsule }).catch(() => {  });
  };

  const mark = (t: Tracked, point: string, at = Date.now()) => {
    if (!t.timingId || t.marked.has(point)) return;
    t.marked.add(point);
    timing(t.timingId, t.conversationId, point, at);
  };

  const current = (t: Tracked) => t.last ? (t.speaking ? { ...t.last, speaking: true as const } : t.last) : null;

  const start = (t: Tracked, text: string, ack = false) => {
    const id = ++t.utterance;
    t.ackUtterance = ack ? id : undefined;
    const speaking = voice.speak(text, t.conversationId, ack);
    t.speaking = !!speaking;
    void speaking?.then(reply => {
      if (reply.ok || reply.reason === 'hushed') if (reply.startedAt) mark(t, ack ? 'ack_audio' : 'result_audio', reply.startedAt);

      if (trackedTask() !== t || t.utterance !== id) return;
      t.speaking = false;
      const next = reply.ok ? t.queue.shift() : undefined;

      if (!reply.ok) t.queue = [];

      if (next) start(t, next);
      const capsule = current(t);

      if (trackedTask() === t && capsule) show(t.tabId, capsule);
    });
  };

  const showAndSay = (t: Tracked, capsule: Extract<PttCapsule, { phase: 'done' | 'waiting' }>) => {
    t.last = capsule;
    const text = speechFor(capsule);

    if (text && text !== t.spokenText) {
      const before = t.spokenText;
      t.spokenText = text;
      const rest = before && text.startsWith(before) ? text.slice(before.length).trim() : null;

      if (rest && t.speaking) t.queue.push(rest);
      else { t.queue = []; start(t, rest ?? text); }
    }

    show(t.tabId, current(t)!);
  };

  const silence = (t: Tracked, keepAck = false) => {
    if (!(keepAck && t.speaking && t.ackUtterance === t.utterance)) {
      if (t.speaking) voice.hush();
      t.utterance += 1;
      t.speaking = false;
    }
    t.queue = [];
    t.spokenText = undefined;
    t.last = undefined;
  };

  const settle = (view: TaskView) => {
    const t = trackedTask();

    if (!t) return;

    if (view.state === 'cancelled' || view.state === 'failed') silence(t);

    if (view.state === 'cancelled') return show(t.tabId, { phase: 'stopped', heard: t.heard });

    if (view.state === 'failed') return show(t.tabId, { phase: 'failed', reason: '出错了，回侧栏看看。' });
    const goal = view.goalStatus;

    if (goal?.status === 'waiting') return showAndSay(t, { phase: 'waiting', heard: t.heard, reason: goal.remaining ?? '需要你回一句', ...(t.card ? {card:t.card} : {}) });
    const left = goal && goal.status !== 'done' ? goal.remaining ?? view.latestDelivery?.unfinished?.[0] ?? null : null;
    showAndSay(t, { phase: 'done', heard: t.heard, result: t.result ? firstSentence(t.result) : '做完了。', left, ...t.card ? { card: t.card } : {} });
  };

  const onView = (view: TaskView) => {
    const t = trackedTask();

    if (!t || view.conversationId !== t.conversationId) return;
    clearTimeout(t.settle);

    if (view.state === 'running') {
      t.sawRun = true;
      mark(t, 'task_start');
      silence(t, true);
      t.last = { phase: 'doing', heard: t.heard, step: stepOf(view), ack: t.ack };
      show(t.tabId, current(t)!);
    } else if (view.state === 'paused') {
      showAndSay(t, { phase: 'waiting', heard: t.heard, reason: '页面现在归你。操作完，点「继续」。' });
    } else if (t.sawRun && (view.state === 'idle' || view.state === 'cancelled' || view.state === 'failed')) {
      mark(t, 'task_end');

      if (view.state !== 'idle') return settle(view);
      if (t.ackUtterance === t.utterance && t.speaking) {
        voice.hush();
        t.utterance++;
        t.speaking = false;
      }
      t.settle = setTimeout(() => settle(view), SETTLE_MS);
    }
  };

  const hideOtherTab = (nextTabId: number) => {
    const tracked = trackedTask();
    if (tracked) silence(tracked);
    if (tracked && tracked.tabId !== nextTabId) {
      clearTimeout(tracked.settle);
      show(tracked.tabId, null);
    }
    if ((capture.phase === "recording" || capture.phase === "failed") && capture.tabId !== nextTabId) show(capture.tabId, null);
  };

  return {
    // WHY: after a reconnect only the end state comes back, without the answer, and it may belong to a later task; so the capsule stops here and points to the side panel.
    disconnected() {
      const t = trackedTask();

      if (!t) return;
      const last = t.last;
      clearTimeout(t.settle);
      silence(t);
      capture = { phase: "idle" };
      if (last) show(t.tabId, last.phase === 'doing' ? { phase: 'waiting', heard: t.heard, reason: '助手断线了。在侧栏看做到哪了，没做完就点「继续原任务」。' } : last);
      onChange();
    },
    tabId: () => capture.phase === "recording" || capture.phase === "failed" ? capture.tabId : trackedTask()?.tabId ?? null,
    replay(tabId: number) {
      if (capture.phase === "failed" && capture.tabId === tabId) { capture = {phase:"idle"}; onChange(); }
      const task = trackedTask();
      if (task?.tabId === tabId) show(tabId, current(task));
    },
    recording(tabId: number) {
      voice.hush();
      hideOtherTab(tabId);

      clearTimeout(trackedTask()?.settle);
      capture = { phase: "recording", tabId }; onChange();
    },
    level(level: number) { if (capture.phase === "recording") void chrome.tabs.sendMessage(capture.tabId, { type: PTT_LEVEL, level }).catch(() => {}); },
    handedOff(tabId: number, conversationId: string, heard: string, timingId?: string) {
      hideOtherTab(tabId);
      clearTimeout(trackedTask()?.settle);
      const t: Tracked = { tabId, conversationId, heard, sawRun: false, result: null, card: null, utterance: 0, queue: [], ack: ackFor(heard), marked: new Set(), ...timingId ? { timingId } : {} };
      capture = { phase: "tracking", task: t };
      t.last = { phase: 'doing', heard, step: null, ack: t.ack };
      if (t.ack) start(t, t.ack, true);
      show(tabId, current(t)!);
      onChange();
    },
    failed(tabId: number, reason: string, heard?: string) {
      hideOtherTab(tabId);
      clearTimeout(trackedTask()?.settle);
      capture = { phase: "failed", tabId };
      show(tabId, heard ? { phase: 'failed', reason, heard } : { phase: 'failed', reason });
      onChange();
    },
    closed(tabId: number) {
      if (capture.phase === "tracking" && capture.task.tabId === tabId) { clearTimeout(capture.task.settle); silence(capture.task); capture = { phase: "idle" }; voice.hush(); }

      if ((capture.phase === "recording" || capture.phase === "failed") && capture.tabId === tabId) capture = { phase: "idle" };
      onChange();
    },
    dismiss(tabId: number) {
      if ((capture.phase === "recording" || capture.phase === "failed") && capture.tabId === tabId) capture = { phase: "idle" };
      show(tabId, null);
      onChange();
    },
    hush() { voice.hush(); },
    conversationId: () => trackedTask()?.conversationId ?? null,
    server(msg: ServerMessage) {
      if (msg.type === 'task_view') onView(msg.view);

      const tracked = trackedTask();
      if (msg.type === 'agent_event' && tracked && msg.conversationId === tracked.conversationId && msg.event.kind === 'user_delivery') {
        tracked.result = answerSpeech(msg.event.delivery.text, msg.event.delivery.sources);
        const card = cardPreview(msg.event.delivery.text);
        tracked.card = card && tracked.result.split('；').includes(card.title) ? { ...card, title: '' } : card;
      }
    },
  };
}
