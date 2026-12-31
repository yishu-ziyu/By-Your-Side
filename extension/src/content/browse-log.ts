import { SENSITIVE_FIELD_NAME } from '../../../shared/trace-sanitize.js';
import { BROWSE_EVENT, keptOutOfLog, type BrowseStep } from '../shared/browse-habits.js';
import { looksLikeCard, readFieldInPage } from '../shared/field-read-in-page.js';
import { isHttpUrl } from '../shared/nudge.js';
import { OVERLAY_ATTR } from '../shared/overlay.js';
import { onPageChange } from './page-change.js';
import { extensionAlive, tell } from './alive.js';

const CLICKABLE = 'a,button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],input[type=submit],input[type=button],input[type=checkbox],input[type=radio]';

const squash = (s: string | null | undefined, max: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function send(step: BrowseStep): void {
  void tell({ type: BROWSE_EVENT, step });
}

function fieldLabel(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string {
  const byFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : '';
  const byIds = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => id && document.getElementById(id)?.textContent).filter(Boolean).join(' ');

  return squash(el.getAttribute('aria-label') || byIds || byFor || el.closest('label')?.textContent || ('placeholder' in el ? el.placeholder : '') || el.name || el.type, 60);
}

const secretField = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean =>
  looksLikeCard(el.value) || !!readFieldInPage.call(el, null, 0, SENSITIVE_FIELD_NAME.source)?.secret || keptOutOfLog(`${el.getAttribute('autocomplete') ?? ''} ${el.name} ${el.id} ${fieldLabel(el)}`);

const typedField = (t: EventTarget | null): t is HTMLInputElement | HTMLTextAreaElement =>
  (t instanceof HTMLInputElement && !['checkbox', 'radio', 'submit', 'button', 'hidden', 'file', 'range', 'color'].includes(t.type)) || t instanceof HTMLTextAreaElement;

export function installBrowseLog(paused: () => boolean = () => false, signal?: AbortSignal): void {
  if (!isHttpUrl(location.href) || window.top !== window) return;

  let visited = '';
  let pending = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  function visit() {
    const url = location.href;
    if (!document.hidden && pending === url) return;
    clearTimeout(timer);
    pending = '';
    if (document.hidden || visited === url || !extensionAlive()) return;
    pending = url;
    timer = setTimeout(() => {
      pending = '';
      if (document.hidden || location.href !== url || !extensionAlive()) return;
      visited = url;
      if (!paused()) send({ kind: 'visit', title: squash(document.title, 200) });
    }, 800);
  }

  onPageChange(visit, signal);
  signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
  visit();

  document.addEventListener('click', event => {
    if (paused() || !event.isTrusted || !(event.target instanceof Element) || event.target.closest(`[${OVERLAY_ATTR}]`)) return;
    const el = event.target.closest<HTMLElement>(CLICKABLE);

    if (!el) return;

    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return;
    const label = squash(el.getAttribute('aria-label') || el.innerText || (el as HTMLInputElement).value || el.title, 80);

    if (!label) return;
    const link = el.closest('a');

    send({ kind: 'click', label, ...(link?.href && !link.href.startsWith('javascript:') ? { href: link.href.slice(0, 500) } : {}) });
  }, { capture: true, signal });

  document.addEventListener('change', event => {
    const el = event.target;

    if (paused() || !event.isTrusted || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) || secretField(el)) return;
    const label = fieldLabel(el);
    let value: string;

    if (el instanceof HTMLSelectElement) value = squash(el.selectedOptions[0]?.textContent, 120);
    else if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) value = el.checked ? '选中' : '取消';
    else value = squash(el.value, 120);

    if (value) send({ kind: 'fill', label, value });
  }, { capture: true, signal });

  document.addEventListener('keydown', event => {
    const el = event.target;

    if (paused() || !event.isTrusted || event.key !== 'Enter' || event.isComposing || !typedField(el) || el instanceof HTMLTextAreaElement || secretField(el)) return;
    const value = squash(el.value, 120);

    if (value) send({ kind: 'submit', label: fieldLabel(el), value });
  }, { capture: true, signal });
}
