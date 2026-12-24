import type { BrowserControl, BrowserObservation } from '../../../shared/browser-decision.js';
import { sendCommand } from './debugger.js';
import { withIsolatedReadContext } from './isolated-read-context.js';
import { activeTargetTabs } from './target-window.js';

export interface VoiceGridCell { row: number; column: number }

export interface VoiceGridLink { target: string; url: string; layout: string }

interface Box { left: number; top: number; width: number; height: number }

// WHY: 这两个函数会序列化后送进网页的隔离环境执行，不能引用模块里的其他名字。
export function pickGridCell(boxes: Box[], view: { width: number; height: number }, row: number, column: number): { through: number[]; target: number } | null {
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const even = (starts: number[], size: number) => {
    const pitch = starts[1]! - starts[0]!;

    return pitch >= size - 2 && pitch < size * 2 && starts.every((start, i) => i === 0 || near(start - starts[i - 1]!, pitch));
  };

  const grids: number[][][] = [];
  const seen = new Set<number>();

  for (const [seed, first] of boxes.entries()) {
    if (seen.has(seed)) continue;
    const members = [...boxes.keys()].filter(i => !seen.has(i) && near(boxes[i]!.width, first.width));
    members.forEach(i => seen.add(i));

    if (members.some(i => !near(boxes[i]!.height, first.height))) continue;
    const rows: number[][] = [];

    for (const i of members.sort((a, b) => boxes[a]!.top - boxes[b]!.top)) {
      const last = rows.at(-1);

      if (last && near(boxes[last[0]!]!.top, boxes[i]!.top)) last.push(i);
      else rows.push([i]);
    }

    rows.forEach(cells => cells.sort((a, b) => boxes[a]!.left - boxes[b]!.left));
    const top = rows[0]!;

    if (rows.length < 2 || top.length < 2) continue;
    if (rows.some((cells, r) => cells.length > top.length || (r < rows.length - 1 && cells.length !== top.length)
      || cells.some((i, c) => !near(boxes[i]!.left, boxes[top[c]!]!.left)))) continue;
    if (!even(top.map(i => boxes[i]!.left), first.width) || !even(rows.map(cells => boxes[cells[0]!]!.top), first.height)) continue;
    grids.push(rows);
  }

  if (grids.length !== 1) return null;
  const rows = grids[0]!;
  const cells = new Set(rows.flat());
  const cell = boxes[rows[0]![0]!]!;

  if (boxes.some((b, i) => !cells.has(i) && b.width * b.height >= cell.width * cell.height / 2)) return null;
  if ([...cells].some(i => boxes[i]!.top < 0 || boxes[i]!.left < 0 || boxes[i]!.left + boxes[i]!.width > view.width)) return null;
  const target = rows[row - 1]?.[column - 1];

  if (target === undefined || boxes[target]!.top + boxes[target]!.height > view.height) return null;

  return { through: rows.slice(0, row).flat(), target };
}

export function readGridInPage(pick: typeof pickGridCell, row: number, column: number): { element: Element; url: string; layout: string } | null {
  if (document.visibilityState !== 'visible' || getComputedStyle(document.documentElement).direction === 'rtl') return null;
  const links = new Map<string, { element: HTMLAnchorElement; box: Box }>();

  for (const element of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (typeof element.href !== 'string' || element.closest('[data-sideagent-overlay],[data-sideagent-ask]')) continue;
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rects = [element, ...element.querySelectorAll('img')].map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);

    if (!rects.length) continue;
    const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top));
    const box = { left, top, width: Math.max(...rects.map(r => r.right)) - left, height: Math.max(...rects.map(r => r.bottom)) - top };

    if (box.width < 8 || box.height < 8 || left >= innerWidth || top >= innerHeight || left + box.width <= 0 || top + box.height <= 0) continue;
    const known = links.get(element.href);

    if (!known || known.box.width * known.box.height < box.width * box.height) links.set(element.href, { element, box });
  }

  const all = [...links.values()];
  const picked = pick(all.map(link => link.box), { width: innerWidth, height: innerHeight }, row, column);

  if (!picked) return null;

  for (const { element, box } of picked.through.map(i => all[i]!)) {
    for (const [x, y] of [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]] as const) {
      const hit = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);

      if (hit?.closest('a,button,input,select,textarea,label,[role="button"]') !== element) return null;
    }
  }

  const { element } = all[picked.target]!;
  const role = element.getAttribute('role');

  if (!/^https?:$/.test(element.protocol) || element.hasAttribute('download') || (role !== null && role !== 'link')
    || element.closest('[aria-disabled="true"],[inert]') || (element.hash && element.href.split('#')[0] === location.href.split('#')[0])) return null;

  return { element, url: element.href, layout: JSON.stringify([innerWidth, innerHeight, picked.through.map(i => {
    const { element: link, box } = all[i]!;

    return [link.href, Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)];
  })]) };
}

async function isForeground(tabId: number): Promise<boolean> {
  return (await activeTargetTabs())[0]?.id === tabId;
}

export function assertVoiceGridParams({ voiceGrid, decision, fresh }: { voiceGrid?: VoiceGridCell; decision?: boolean; fresh?: boolean }): void {
  if (voiceGrid === undefined) return;
  if (!decision || !fresh) throw new Error('DECISION_INVALID: 按行列找链接需要全新的决策观察。');
  if (![voiceGrid?.row, voiceGrid?.column].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 50)) throw new Error('DECISION_INVALID: 行列必须是从 1 开始的整数。');
}

export async function locateVoiceGridLink(tabId: number, cell: VoiceGridCell | undefined): Promise<VoiceGridLink | null> {
  if (!cell || !await isForeground(tabId)) return null;
  const objectGroup = `bys-voice-grid-${crypto.randomUUID()}`;

  try {
    const found = await withIsolatedReadContext(tabId, async contextId => {
      const read = await sendCommand<{ result?: { objectId?: string }; exceptionDetails?: unknown }>(tabId, 'Runtime.evaluate', {
        expression: `(${readGridInPage.toString()})(${pickGridCell.toString()}, ${Number(cell.row)}, ${Number(cell.column)})`, contextId, objectGroup,
      });
      const objectId = read.exceptionDetails ? undefined : read.result?.objectId;

      if (!objectId) return null;
      const [element, facts] = await Promise.all([
        sendCommand<{ result?: { objectId?: string } }>(tabId, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function() { return this.element; }', objectGroup }),
        sendCommand<{ result?: { value?: { url: string; layout: string } } }>(tabId, 'Runtime.callFunctionOn', { objectId, functionDeclaration: 'function() { return { url: this.url, layout: this.layout }; }', returnByValue: true }),
      ]);

      if (!element.result?.objectId || !facts.result?.value) return null;
      const { node } = await sendCommand<{ node: { backendNodeId: number } }>(tabId, 'DOM.describeNode', { objectId: element.result.objectId });

      return { target: `@${node.backendNodeId}`, ...facts.result.value };
    });

    return found && await isForeground(tabId) ? found : null;
  } catch {
    return null;
  } finally {
    void sendCommand(tabId, 'Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}

export function placeVoiceGridLink(
  page: Pick<BrowserObservation, 'controls' | 'visibleCount' | 'voiceGrid'>, cell: VoiceGridCell | undefined, link: VoiceGridLink | null, collected: readonly BrowserControl[],
): VoiceGridLink | undefined {
  if (!cell || !link) return undefined;
  const control = collected.find(c => c.ref === link.target && c.role === 'link' && !c.disabled && !c.protected
    && !!c.url && URL.canParse(c.url) && new URL(c.url).href === link.url);

  if (!control) return undefined;
  page.voiceGrid = { row: cell.row, column: cell.column, target: control.ref };

  if (!page.controls.some(c => c.ref === control.ref)) {
    page.controls = [...page.controls, control];
    page.visibleCount = page.controls.length;
  }

  return link;
}
