import { NUDGE_ACT, NUDGE_AUTO_HIDE_MS, NUDGE_DISMISS, NUDGE_DWELL_MS, NUDGE_KEY, NUDGE_PAGE, NUDGE_SHOW, isNudgeCard, isNudgeOn, isHttpUrl, type NudgeCard, type NudgePageMessage } from '../shared/nudge.js';
import { OVERLAY_ATTR } from '../shared/overlay.js';
import { extensionAlive, tell } from './alive.js';
import { onPageChange } from './page-change.js';

const RESEND_MS = 30_000;

const MIN_TEXT_CHARS = 100;

const STYLE = `
:host{all:initial}
.card{position:fixed;right:20px;bottom:20px;width:300px;box-sizing:border-box;padding:12px 14px 12px;border-radius:12px;pointer-events:auto;
  background:#fff;color:#1d1d1f;border:1px solid rgba(0,0,0,.1);box-shadow:0 10px 30px rgba(0,0,0,.14),0 1px 3px rgba(0,0,0,.08);
  font:13px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif;animation:in .22s cubic-bezier(.23,1,.32,1)}
@keyframes in{from{opacity:0;transform:translateY(8px)}}
.head{display:flex;align-items:flex-start;gap:8px}
.sentence{flex:1;font-size:14px;font-weight:600;padding-top:1px}
.close{all:unset;flex:none;width:22px;height:22px;border-radius:6px;display:grid;place-items:center;cursor:pointer;color:#86868b;font-size:16px;line-height:1}
.close:hover{background:rgba(0,0,0,.06);color:#1d1d1f}
.evidence{margin-top:4px;color:#6e6e73;font-size:12px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.action{all:unset;box-sizing:border-box;margin-top:10px;padding:5px 14px;border-radius:8px;cursor:pointer;background:#1d1d1f;color:#fff;font-weight:600}
.action:hover{background:#3a3a3c}
.close:focus-visible,.action:focus-visible{outline:2px solid #0a84ff;outline-offset:2px}
@media (prefers-color-scheme:dark){.card{background:#2c2c2e;color:#f5f5f7;border-color:rgba(255,255,255,.12)}.evidence{color:#a1a1a6}.close:hover{background:rgba(255,255,255,.1);color:#f5f5f7}.action{background:#f5f5f7;color:#1d1d1f}.action:hover{background:#d2d2d7}}
@media (prefers-reduced-motion:reduce){.card{animation:none}}`;

function mainText(): string {
  const root = document.querySelector<HTMLElement>('article') ?? document.querySelector<HTMLElement>('main,[role=main]') ?? document.body;

  return (root?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000);
}

function selectedText(): string {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const element = node instanceof Element ? node : node?.parentElement;

  if (!selection || selection.isCollapsed || element?.closest('input,textarea,[contenteditable]')) return '';

  return selection.toString().trim().slice(0, 2000);
}

function createCard(release: () => void) {
  const host = document.createElement('div');
  host.setAttribute(OVERLAY_ATTR, 'nudge');
  host.style.cssText = 'all:initial;position:fixed;inset:auto 0 0 auto;z-index:2147483645;pointer-events:none';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${STYLE}</style><div class="card" role="dialog" aria-label="By Your Side 建议"><div class="head"><div class="sentence"></div><button type="button" class="close" aria-label="关闭这条建议">×</button></div><div class="evidence"></div><button type="button" class="action"></button></div>`;
  const card = root.querySelector<HTMLElement>('.card')!;
  const sentence = root.querySelector<HTMLElement>('.sentence')!;
  const evidence = root.querySelector<HTMLElement>('.evidence')!;
  const action = root.querySelector<HTMLButtonElement>('.action')!;
  let shown: NudgeCard | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const observer = new MutationObserver(() => { if (shown && !host.isConnected) document.documentElement.append(host); });
  const hide = () => { clearTimeout(hideTimer); observer.disconnect(); shown = null; host.remove(); release(); };

  const armHide = () => { clearTimeout(hideTimer); hideTimer = setTimeout(hide, NUDGE_AUTO_HIDE_MS); };

  card.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  card.addEventListener('pointerleave', () => { if (shown) armHide(); });
  card.addEventListener('focusin', () => clearTimeout(hideTimer));
  action.addEventListener('click', () => { if (shown) void tell({ type: NUDGE_ACT, id: shown.id }); hide(); });
  root.querySelector('.close')!.addEventListener('click', () => { if (shown) void tell({ type: NUDGE_DISMISS, id: shown.id }); hide(); });

  const show = (next: NudgeCard) => {
    shown = next;
    sentence.textContent = `${next.actionLabel}${next.sentence}`;
    const quote = `「${next.evidence}」`;
    evidence.textContent = next.source && next.source !== next.evidence ? `${quote} · ${next.source}` : quote;
    action.textContent = next.actionLabel;

    if (!host.isConnected) document.documentElement.append(host);
    observer.observe(document.documentElement, { childList: true });
    armHide();
  };

  return { show, hide };
}

function observePage(signal: AbortSignal, hide: () => void): void {
  let url = location.href;
  let remaining = NUDGE_DWELL_MS;
  let visibleSince: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interacted = false;
  type Phase = 'unreported' | 'sending' | 'view_reported' | 'interaction_reported' | 'done';
  let state: { phase: Phase; lastSent: number } = { phase: 'unreported', lastSent: 0 };

  function schedule() {
    clearTimeout(timer);
    if (signal.aborted || !extensionAlive()) return;
    const now = Date.now();
    if (location.href !== url) {
      url = location.href;
      state = { phase: 'unreported', lastSent: 0 };
      remaining = NUDGE_DWELL_MS;
      interacted = false;
      hide();
    } else if (visibleSince !== undefined) {
      remaining = Math.max(0, remaining - Math.max(0, now - visibleSince));
    }
    visibleSince = document.hidden ? undefined : now;
    if (document.hidden || state.phase === 'done' || state.phase === 'sending') return;
    if (state.phase === 'unreported') timer = setTimeout(report, remaining);
    else if (interacted) {
      const delay = state.phase === 'view_reported' ? 0 : Math.max(0, state.lastSent + RESEND_MS - now);
      timer = setTimeout(report, delay);
    }
  }

  function report() {
    if (signal.aborted || !extensionAlive()) return;
    if (document.hidden || location.href !== url) return schedule();
    const text = mainText();
    if (text.length < MIN_TEXT_CHARS) {
      state.phase = 'done';
      return;
    }
    const selection = selectedText();
    const message: NudgePageMessage = { type: NUDGE_PAGE, title: document.title, text, interacted };
    if (selection) message.selection = selection;
    const reporting = state;
    const observed = interacted ? 'interaction_reported' : 'view_reported';
    reporting.phase = 'sending';
    reporting.lastSent = Date.now();
    void tell(message).then(reply => {
      if (reporting !== state || signal.aborted) return;
      reporting.phase = (reply as { again?: boolean } | undefined)?.again === false ? 'done' : observed;
      schedule();
    });
  }

  function markInteracted(event: Event) {
    if (interacted || document.hidden || state.phase === 'done') return;
    if (event.type === 'selectionchange' && !selectedText()) return;
    interacted = true;
    schedule();
  }

  window.addEventListener('scroll', markInteracted, { passive: true, capture: true, signal });
  document.addEventListener('selectionchange', markInteracted, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  onPageChange(schedule, signal);
  schedule();
}

export function installNudge(signal?: AbortSignal): void {
  if (!isHttpUrl(location.href)) return;
  let view: ReturnType<typeof createCard> | undefined;
  let active: AbortController | undefined;

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!active || sender.id !== chrome.runtime.id || message?.type !== NUDGE_SHOW) return;
    if (isNudgeCard(message.card)) (view ??= createCard(() => { view = undefined; })).show(message.card);
  });

  function disable() {
    active?.abort();
    active = undefined;
    view?.hide();
    view = undefined;
  }

  function apply(on: boolean) {
    if (!on) return disable();
    if (active || signal?.aborted) return;
    active = new AbortController();
    observePage(active.signal, () => view?.hide());
  }

  signal?.addEventListener('abort', disable, { once: true });
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(NUDGE_KEY in changes)) return;
    changed = true;
    apply(isNudgeOn(changes[NUDGE_KEY]!.newValue));
  });
  void chrome.storage.local.get(NUDGE_KEY).then(stored => {
    if (!changed) apply(isNudgeOn(stored[NUDGE_KEY]));
  }, () => {});
}
