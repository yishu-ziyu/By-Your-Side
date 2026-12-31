import { observeSourceInput } from "./source-input.js";
import { prepareSourceVisit, revokeSourceVisit } from "./source-visit.js";
import type { SourcePage, SourceVisit } from "../shared/source-visit.js";
import { scrollToSource, sourceInView } from "./source-scroll.js";
import { isPageInteractionMessage, type PageElementSource } from '../../../shared/protocol.js';
import { LEAD_COLOR } from '../../../shared/cast.js';
import { findPhraseSource, findUniqueSource, resolveSource, sourceBox, documentIdentity } from './page-sources.js';
import { OVERLAY_ATTR } from '../shared/overlay.js';
import { GUIDE_DRAW_MS, GUIDE_ROUGHNESS, sketchFrame } from '../shared/rough/index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SHOW_MS = 1800;

const PEEK_FADE_MS = 160;

const SETTLE_MS = 1500;

type Box = Pick<Element, 'getBoundingClientRect'>;

export function installSonarPinpoint(): void {
  observeSourceInput();
  let host: HTMLElement | null = null;
  let raf: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  let cancelPending: (() => void) | undefined;
  const clear = () => {
    cancelPending?.();
    cancelPending = undefined;
    clearTimeout(timer);

    if (raf !== undefined) cancelAnimationFrame(raf);
    raf = undefined;
    host?.remove();
    host = null;
  };

  let peekHost: HTMLElement | null = null;
  let peekRaf: number | undefined;

  function unpeek(): void {
    if (peekRaf !== undefined) cancelAnimationFrame(peekRaf);
    peekRaf = undefined;
    const leaving = peekHost;
    peekHost = null;

    if (!leaving) return;

    if (reduced.matches) { leaving.remove();

      return; }
    leaving.style.opacity = '0';
    setTimeout(() => leaving.remove(), PEEK_FADE_MS);
  }

  function showPeek(element: Box): void {
    unpeek();
    const hostEl = document.createElement('div');
    hostEl.setAttribute(OVERLAY_ATTR, 'cite-peek');
    hostEl.style.cssText = `position:fixed;inset:0;pointer-events:none;z-index:2147483646;opacity:0;transition:opacity ${PEEK_FADE_MS}ms ease-out`;
    const shadow = hostEl.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;border-radius:6px;background:rgb(234 196 84 / .28);box-shadow:0 0 0 3px rgb(234 196 84 / .28)';
    shadow.append(box);
    document.documentElement.append(hostEl);
    peekHost = hostEl;

    const place = () => {
      const r = element.getBoundingClientRect();
      box.style.left = `${r.left - 2}px`;
      box.style.top = `${r.top - 2}px`;
      box.style.width = `${r.width + 4}px`;
      box.style.height = `${r.height + 4}px`;
      peekRaf = requestAnimationFrame(place);
    };

    place();
    requestAnimationFrame(() => { hostEl.style.opacity = '1'; });
  }

  function reveal(source: PageElementSource, element: HTMLElement, respond: (reply: { ok: boolean; error?: string; cancelled?: boolean }) => void, visit: SourceVisit): void {
    clear();
    const box = sourceBox(source, element);
    if (!sourceInView(element, box)) scrollToSource(element, box, reduced.matches, visit.signal);
    let previous = box.getBoundingClientRect();
    let still = 0;

    const finish = () => {
      cancelPending = undefined;
      if (visit.check() !== "ready") {
        clear();
        respond({ ok: false, cancelled: true, error: "定位已取消。" });
        return;
      }
      let verified = false;
      try { verified = resolveSource(source) === element && sourceInView(element, box); } catch { verified = false; }
      if (!verified) {
        clear();
        respond({ ok: false, error: '原文已变化或不可见，未能定位。' });
        return;
      }
      visit.stop("located");
      showCircle(box);
      respond({ ok: true });
    };
    const wait = () => {
      const now = box.getBoundingClientRect();
      still = now.top === previous.top && now.left === previous.left ? still + 1 : 0;
      previous = now;

      if (still >= 4) finish();
      else raf = requestAnimationFrame(wait);
    };

    cancelPending = () => respond({ ok: false, error: '定位已取消。' });
    timer = setTimeout(finish, SETTLE_MS);
    raf = requestAnimationFrame(wait);
  }

  function showCircle(element: Box): void {
    clear();
    host = document.createElement('div');
    host.setAttribute(OVERLAY_ATTR, 'sonar');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;opacity:1';
    const shadow = host.attachShadow({ mode: 'closed' });
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;overflow:visible');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', LEAD_COLOR);
    path.setAttribute('stroke-width', '2.5');
    path.setAttribute('stroke-linecap', 'round');
    svg.append(path);
    shadow.append(svg);
    document.documentElement.append(host);

    const padY = element instanceof Range ? 1 : 6;

    const draw = () => {
      const r = element.getBoundingClientRect();

      if (r.width <= 0 || r.height <= 0) return;

      const outline = sketchFrame(
        { x: r.left - 6, y: r.top - padY, w: r.width + 12, h: r.height + padY * 2 },
        { seed: 42, roughness: GUIDE_ROUGHNESS },
      );

      path.setAttribute('d', outline.d);
    };

    draw();

    if (!reduced.matches) {
      const len = Math.ceil(path.getTotalLength());
      path.style.strokeDasharray = `${len}`;
      path.style.strokeDashoffset = `${len}`;
      path.getBoundingClientRect();
      path.style.transition = `stroke-dashoffset ${GUIDE_DRAW_MS}ms ease-in-out`;
      path.style.strokeDashoffset = '0';
    }

    const follow = () => {
      draw();
      raf = requestAnimationFrame(follow);
    };

    raf = requestAnimationFrame(follow);

    timer = setTimeout(() => {
      if (!host) return;
      host.style.transition = 'opacity .2s ease-out';
      host.style.opacity = '0';
      timer = setTimeout(clear, 220);
    }, SHOW_MS);
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (!isPageInteractionMessage(message)) return;

    if (message?.type !== 'PINPOINT_DOM_TARGET') return;

    if (message.action === 'revoke') {
      revokeSourceVisit(message.sourceJump, message.order);
      respond({ ok: true });
      return;
    }

    if (message.action === 'prepare') {
      const state = prepareSourceVisit(message.sourceJump, message.order, message.url, message.previousJump);
      respond({ ok: true, state, url: location.href });
      return;
    }

    if (message.action === 'identity') { respond({ ok: true, ...documentIdentity() });

      return; }

    if (message.action === 'resolve') {
      const identity = documentIdentity();

      if (message.document !== identity.document || message.url !== identity.url) { respond({ ok: false, error: '请求的原页面已变化，未生成引用。' });

        return; }

      const source = message.near === undefined
        ? findUniqueSource(message.query, message.context ?? [], message.strictContext === true)
        : findPhraseSource(message.query, message.before ?? '', message.near);
      respond(source ? { ok: true, source } : { ok: false, error: '没有唯一的原文位置，未生成引用。' });

      return;
    }

    if (message.action === 'peek') {
      const target = message.source ? resolveSource(message.source) : null;

      if (target && message.source) showPeek(sourceBox(message.source, target));
      else unpeek();
      respond({ ok: !!target || !message.source });

      return;
    }

    if (message.action !== 'reveal') return;
    const visit = (globalThis as SourcePage).bysSourceVisit;
    if (!visit || visit.id !== message.sourceJump || visit.check() !== "ready") {
      respond({ ok: false, cancelled: true, error: "定位已取消。" });
      return;
    }
    unpeek();
    const element = resolveSource(message.source);

    if (!element) { respond({ ok: false, error: '原文已变化，请重新核对来源。' });

      return; }

    reveal(message.source, element, respond, visit);
    return true;
  });
  window.addEventListener('pagehide', () => { clear(); unpeek(); });
}
