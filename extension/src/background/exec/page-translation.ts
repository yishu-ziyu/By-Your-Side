import { validateTranslationCommand, type ResolvedTranslationTarget, type TranslationCommand, type TranslationReceipt, type TranslationTargetHop } from '../../../../shared/page-translation.js';
import { GUARDED_LABEL } from '../../shared/mark-actions.js';
import { originalWordsInPage } from '../../shared/original-words.js';
import { translationInPage } from '../../shared/page-translation.js';
import { parseTarget } from '../../shared/target.js';
import { axBackendNodeFor, snapshotRefKind } from '../axstate.js';
import { withIsolatedReadContext } from '../isolated-read-context.js';
import { pluginOn, pluginOnNow } from '../plugins.js';
import { resolveWorkingTab } from '../state.js';
import { ensureDomOps, notExecuted, readOnBackendNode } from './page-call.js';

const NEEDS_PLUGIN: ReadonlySet<TranslationCommand['action']> = new Set(['begin', 'collect', 'apply', 'display']);

function requirePlugin(action: TranslationCommand['action'], on: boolean): void {
  if (!on && NEEDS_PLUGIN.has(action)) throw Object.assign(new Error('翻译插件已关闭，没有改动网页。可以在「设置 → 插件」里打开。'), {executionFact: 'not_executed' as const});
}

function normalizeTranslationTarget(raw: string): string {
  const trimmed = raw.trim();
  const eRef = /^@e(\d+)$/i.exec(trimmed);
  return eRef ? `@${eRef[1]}` : trimmed;
}

// WHY: AX refs resolve in a separate CDP isolated world from scripting.executeScript, so we serialize a read-only selector hop chain (supporting open shadow roots) without mutating the page DOM.
function elementHopsInPage(this: Node): TranslationTargetHop[] {
  const esc = (value: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value);
  const unique = (root: ParentNode, selector: string): boolean => root.querySelectorAll(selector).length === 1;
  const hopIn = (start: Element, root: Document | ShadowRoot): TranslationTargetHop => {
    const isDoc = root.nodeType === 9;
    const stop = isDoc ? (root as Document).body : null;
    const parts: string[] = [];
    let top: Element = start;
    for (let cur: Element | null = start; cur && cur !== stop && cur !== document.documentElement; cur = cur.parentElement) {
      top = cur;
      const tag = cur.tagName.toLowerCase();
      const classes = cur.classList ? [...cur.classList] : [];
      const anchor = (cur.id && unique(root, `#${esc(cur.id)}`) ? `#${esc(cur.id)}` : undefined)
        ?? classes.map(name => `${tag}.${esc(name)}`).find(sel => unique(root, sel));
      if (anchor) return [anchor, ...parts].join(' > ');
      const siblings = cur.parentElement ? [...cur.parentElement.children] : [...root.children];
      const same = siblings.filter(child => child.tagName === cur.tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
    }
    if (isDoc) {
      if (start === document.documentElement) return 'html';
      return ['body', ...parts].join(' > ');
    }
    const selector = parts.join(' > ');
    if (selector && unique(root, selector)) return selector;
    const childIndex = [...root.children].indexOf(top);
    const tail = parts.slice(1).join(' > ');
    return tail ? { childIndex, tail } : { childIndex };
  };
  const start = this?.nodeType === 1 ? (this as Element) : this?.parentElement;
  if (!start || !start.isConnected) throw new Error('TARGET_STALE');
  const hops: TranslationTargetHop[] = [];
  let cur: Element | null = start;
  while (cur) {
    const root = cur.getRootNode();
    if (root.nodeType === 9) {
      if (root !== document) throw new Error('TARGET_IFRAME');
      hops.unshift(hopIn(cur, root as Document));
      break;
    }
    if (root.nodeType === 11 && 'host' in root) {
      hops.unshift(hopIn(cur, root as ShadowRoot));
      cur = (root as ShadowRoot).host;
      continue;
    }
    throw new Error('TARGET_STALE');
  }
  return hops;
}

async function resolveTranslationTargets(
  tabId: number,
  targets: readonly string[],
  beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void},
): Promise<ResolvedTranslationTarget[]> {
  const resolved: ResolvedTranslationTarget[] = [];
  let needsDomOps = false;
  for (const raw of targets) {
    const normalized = normalizeTranslationTarget(raw);
    const parsed = parseTarget(normalized);
    if (!parsed || (parsed.kind === 'css' && normalized.startsWith('loc='))) {
      throw notExecuted(new Error(`无效的目标定位：${raw}。请传入 snapshot 的 @ref、loc=css: 或唯一 CSS 选择器，未翻译页面。`));
    }
    if (parsed.kind === 'ref') {
      const backendNodeId = axBackendNodeFor(tabId, parsed.n);
      if (backendNodeId !== undefined) {
        try {
          const hops = await withIsolatedReadContext(tabId, executionContextId => readOnBackendNode<TranslationTargetHop[]>(
            tabId,
            backendNodeId,
            `function() { return (${elementHopsInPage.toString()}).call(this); }`,
            undefined,
            executionContextId,
            undefined,
            beforeDispatch,
          ));
          resolved.push({ raw, kind: 'path', hops });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes('TARGET_IFRAME')) {
            throw notExecuted(new Error('暂不支持翻译内嵌框架（iframe）中的元素，未翻译页面。'));
          }
          if ((error as { staleNode?: boolean } | null)?.staleNode === true || msg.includes('TARGET_STALE')) {
            throw notExecuted(new Error(`目标引用 ${raw} 已失效，未翻译页面。请重新 snapshot 后使用新的 ref。`));
          }
          throw notExecuted(error);
        }
      } else if (snapshotRefKind(tabId) === 'ax') {
        throw notExecuted(new Error(`目标引用 ${raw} 已过期或不属于当前页面快照，未翻译页面。请重新 snapshot 后使用新的 ref。`));
      } else {
        resolved.push({ raw, kind: 'ref', n: parsed.n });
      }
    } else if (parsed.kind === 'loc' || parsed.kind === 'css') {
      resolved.push({ raw, kind: 'selector', selector: parsed.sel });
    } else {
      needsDomOps = true;
      resolved.push({ raw, kind: 'domops', target: normalized });
    }
  }
  if (needsDomOps) await ensureDomOps(tabId, beforeDispatch);
  return resolved;
}

const runInPage = async (tabId: number, command: TranslationCommand, resolvedTargets?: ResolvedTranslationTarget[]) => {
  const where = {injectImmediately: true, target: {tabId}, world: 'ISOLATED'} as const;
  // WHY: originalWordsInPage installs a document-lifetime singleton on globalThis.__bysTranslation; re-injecting it on every collect/apply batch doubles cross-process executeScript IPC calls.
  if (command.action === 'begin' || command.action === 'peek') await chrome.scripting.executeScript({...where, func: originalWordsInPage});
  const args: [TranslationCommand, string] | [TranslationCommand, string, ResolvedTranslationTarget[]] = resolvedTargets
    ? [command, GUARDED_LABEL, resolvedTargets]
    : [command, GUARDED_LABEL];
  return chrome.scripting.executeScript({...where, func: translationInPage, args});
};

export async function restoreTranslation(tabId: number): Promise<void> {
  await runInPage(tabId, {action: 'restore'});
}

export async function pageTranslation(params: TranslationCommand, sessionId: string, beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void}): Promise<TranslationReceipt> {
  let tab: chrome.tabs.Tab;

  try {
    validateTranslationCommand(params);
    requirePlugin(params.action, await pluginOn('translation'));
    tab = await resolveWorkingTab(params.tabId, sessionId);
  }
  catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), {executionFact: 'not_executed' as const}); }

  const tabId = tab.id!;
  await beforeDispatch?.();
  beforeDispatch?.checkNow?.();
  requirePlugin(params.action, pluginOnNow('translation'));
  const resolvedTargets = params.action === 'begin' && params.scope?.targets?.length
    ? await resolveTranslationTargets(tabId, params.scope.targets, beforeDispatch)
    : undefined;
  const [frame] = await runInPage(tabId, params, resolvedTargets);

  if (!frame?.result) throw new Error('页面翻译没有返回结果，结果未知；请先核查当前页面。');

  if ('error' in frame.result) throw Object.assign(new Error(frame.result.error), {executionFact: frame.result.executionFact});

  return {...frame.result, tabId};
}
