import { localDateOf } from '../../../shared/memory.js';
import { BROWSE_DAY_LIMIT, BROWSE_LINE_LIMIT, type BrowseDay, type BrowseHabitResult } from '../../../shared/browse-habits.js';
import type { ClientMessage } from '../../../shared/protocol.js';
import type { TaskView } from '../../../shared/task-view.js';
import { BROWSE_ASK_EVERY_MS, BROWSE_CONTROL, BROWSE_DISMISSED_KEY, BROWSE_EVENT, BROWSE_FOUND_KEY, BROWSE_LOG_KEY, BROWSE_ON_KEY, induceDue, isBrowseOn, isBrowseStep, readBrowseEvents, readBrowseFound, readDismissed, type BrowseStep } from '../shared/browse-habits.js';
import { browseLogStore } from '../shared/browse-log-store.js';
import { watchSelfUse } from '../shared/self-use.js';
import { debuggerAttached } from './debugger.js';
import { takeFirstView } from './quiet-tabs.js';
import { isPanelUrl } from './target-window.js';
import { isHttpUrl } from '../shared/nudge.js';

type Deps = { send: (message: ClientMessage) => boolean; shown: () => string | null };

const MAX_EVENTS = 4000;

const PANEL_SETTLE_MS = 2_000;

const KEEP_MS = BROWSE_DAY_LIMIT * 24 * 60 * 60_000;

type Pace = { since: number; lastAt: number; askedAt: number };

function line(step: BrowseStep, url: URL, at: number): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const where = `${url.hostname}${url.pathname}`.slice(0, 160);

  if (step.kind === 'visit') return `${time} 打开 ${where}${url.search ? url.search.slice(0, 80) : ''} 「${step.title}」`;

  if (step.kind === 'click') return `${time} 在 ${url.hostname} 点「${step.label}」${step.href ? ` → ${step.href.replace(/^https?:\/\//, '').slice(0, 160)}` : ''}`;

  return `${time} 在 ${url.hostname} 的「${step.label}」${step.kind === 'submit' ? '输入并回车' : '填'}「${step.value}」`;
}

export function installBrowseHabits(deps: Deps, steps: typeof browseLogStore = browseLogStore) {
  const selfUse = watchSelfUse();

  const views = new Map<string, TaskView>();
  const pending = new Set<string>();
  let waiting: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const withLog = <T>(fn: (log: Pace) => T | Promise<T>): Promise<T> => {
    const next = queue.then(async () => {
      const stored: unknown = (await chrome.storage.local.get(BROWSE_LOG_KEY))[BROWSE_LOG_KEY];
      const meta = stored && typeof stored === 'object' ? stored as Partial<Pace> : {};
      const earlier = readBrowseEvents(stored);
      if (earlier.length) await steps.add(earlier, Date.now() - KEEP_MS, MAX_EVENTS);
      const log: Pace = { since: typeof meta.since === 'number' ? meta.since : 0, lastAt: typeof meta.lastAt === 'number' ? meta.lastAt : 0, askedAt: typeof meta.askedAt === 'number' ? meta.askedAt : 0 };
      const out = await fn(log);
      await chrome.storage.local.set({ [BROWSE_LOG_KEY]: log });

      return out;
    });
    queue = next.catch(() => {});

    return next;
  };

  const assistantOn = (tabId: number) => debuggerAttached(tabId) || [...views.values()].some(view => view.state === 'running' && (!view.page || view.page.tabId === tabId));

  const watching = async () => isBrowseOn((await chrome.storage.local.get(BROWSE_ON_KEY))[BROWSE_ON_KEY]);

  const induce = async (log: Pace) => {
    const conversationId = deps.shown();

    // WHY: the only use of the answer is a question in the open panel, so a closed panel must not send the whole browsing record.
    if (!conversationId || !induceDue(log, Date.now())) return;
    const byDay = new Map<string, string[]>();

    const hostsByDay = new Map<string, Set<string>>();

    for (const event of await steps.all()) {
      let lines = byDay.get(event.day);

      if (!lines) {
        lines = [];
        byDay.set(event.day, lines);
      }
      lines.push(event.line);

      let hosts = hostsByDay.get(event.day);

      if (!hosts) {
        hosts = new Set();
        hostsByDay.set(event.day, hosts);
      }
      hosts.add(event.host);
    }

    const days: BrowseDay[] = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-BROWSE_DAY_LIMIT)
      .map(([day, lines]) => ({ day, lines: lines.slice(-BROWSE_LINE_LIMIT).map(l => l.slice(0, 400)), hosts: [...hostsByDay.get(day) ?? []].slice(0, 200) }));
    const dismissed = readDismissed((await chrome.storage.local.get(BROWSE_DISMISSED_KEY))[BROWSE_DISMISSED_KEY]).slice(-500);
    const requestId = crypto.randomUUID();

    if (!deps.send({ type: 'browse_habit_request', requestId, conversationId, days, dismissed })) return;
    pending.add(requestId);
    log.since = 0;
    log.lastAt = Date.now();
  };

  const ask = (log: Pace, key: string): boolean => {
    const conversationId = deps.shown();
    if (!conversationId || !deps.send({ type: 'browse_habit_ask', requestId: crypto.randomUUID(), conversationId, key })) {
      waiting = key;
      return false;
    }
    waiting = null;
    log.askedAt = Date.now();

    return true;
  };

  const catchUp = async (log: Pace) => {
    const key = waiting;

    if (key && Date.now() - log.askedAt >= BROWSE_ASK_EVERY_MS && !readDismissed((await chrome.storage.local.get(BROWSE_DISMISSED_KEY))[BROWSE_DISMISSED_KEY]).includes(key) && ask(log, key)) return;
    await induce(log);
  };

  const record = async (step: BrowseStep, tabId: number, rawUrl: string) => {
    if (step.kind === 'visit' && takeFirstView(tabId)) return;

    if (!await watching() || assistantOn(tabId)) return;
    const url = new URL(rawUrl);
    const at = Date.now();

    await withLog(async log => {
      await steps.add([{ at, day: localDateOf(at), host: url.hostname, line: line(step, url, at) }], at - KEEP_MS, MAX_EVENTS);
      log.since += 1;
      await induce(log);
    });
  };

  const control = (message: { action?: unknown; key?: unknown }) => withLog(async log => {
    pending.clear();
    waiting = null;

    if (message.action === 'clear') {
      await steps.clear();
      log.since = 0;
      await chrome.storage.local.remove(BROWSE_FOUND_KEY);

      return;
    }

    if (message.action !== 'dismiss' || typeof message.key !== 'string') return;
    const key = message.key;
    const stored = await chrome.storage.local.get([BROWSE_DISMISSED_KEY, BROWSE_FOUND_KEY]);
    await chrome.storage.local.set({
      [BROWSE_DISMISSED_KEY]: [...readDismissed(stored[BROWSE_DISMISSED_KEY]).filter(k => k !== key), key].slice(-500),
      [BROWSE_FOUND_KEY]: readBrowseFound(stored[BROWSE_FOUND_KEY]).filter(h => h.key !== key),
    });
  });

  // WHY: moves a log kept the old way over as soon as this version starts, instead of at the next step taken.
  chrome.runtime.onInstalled.addListener(() => { void withLog(() => {}).catch(() => {}); });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === BROWSE_CONTROL && sender.id === chrome.runtime.id && isPanelUrl(sender.url)) {
      void control(message).then(() => respond({ ok: true }), () => respond({ ok: false }));

      return true;
    }

    if (message?.type !== BROWSE_EVENT || sender.id !== chrome.runtime.id || !sender.tab?.id || sender.tab.incognito || sender.frameId !== 0 || !isHttpUrl(sender.url) || !isBrowseStep(message.step)) return;
    if (selfUse()) return;
    void record(message.step, sender.tab.id, sender.url!).catch(() => {});
  });

  return {
    view(view: TaskView) { views.set(view.conversationId, view); },
    panelOpened() {
      if (selfUse()) return;
      // WHY: an opening panel may move to a fresh conversation at once; asking before that puts the question where nobody looks.
      setTimeout(() => { void (async () => { if (deps.shown() && await watching()) await withLog(catchUp); })().catch(() => {}); }, PANEL_SETTLE_MS);
    },
    disconnected() { views.clear(); pending.clear(); waiting = null; },
    async receive(result: BrowseHabitResult) {
      if (!pending.has(result.requestId) || !result.habits.length) return;
      await withLog(async log => {
        if (!pending.delete(result.requestId)) return;
        const dismissed = readDismissed((await chrome.storage.local.get(BROWSE_DISMISSED_KEY))[BROWSE_DISMISSED_KEY]);
        const kept = result.habits.filter(h => !dismissed.includes(h.key));
        await chrome.storage.local.set({ [BROWSE_FOUND_KEY]: kept });

        const next = kept.find(h => h.ready);

        if (next && Date.now() - log.askedAt >= BROWSE_ASK_EVERY_MS) ask(log, next.key);
      });
    },
  };
}
