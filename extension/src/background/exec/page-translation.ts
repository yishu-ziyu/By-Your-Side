import { validateTranslationCommand, type TranslationCommand, type TranslationReceipt } from '../../../../shared/page-translation.js';
import { readNamesInPage } from '../../shared/control-names.js';
import { GUARDED_LABEL, GUARDED_LINK_LABEL } from '../../shared/mark-actions.js';
import { translationInPage } from '../../shared/page-translation.js';
import { pluginOn, pluginOnNow } from '../plugins.js';
import { resolveWorkingTab } from '../state.js';

const NEEDS_PLUGIN: ReadonlySet<TranslationCommand['action']> = new Set(['begin', 'collect', 'apply', 'display']);

function requirePlugin(action: TranslationCommand['action'], on: boolean): void {
  if (!on && NEEDS_PLUGIN.has(action)) throw Object.assign(new Error('翻译插件已关闭，没有改动网页。可以在「设置 → 插件」里打开。'), {executionFact: 'not_executed' as const});
}

const runInPage = (tabId: number, command: TranslationCommand) => chrome.scripting.executeScript({injectImmediately:true,target: {tabId}, world: 'ISOLATED', func: translationInPage, args: [command, GUARDED_LABEL, GUARDED_LINK_LABEL]});

// WHY: buttons are named by the same code the confirmation step uses. Sent right before the translation script with no wait between, so nothing can be switched off in the gap; without it the translation script stops and leaves the page alone.
const shareControlNames = (tabId: number) => chrome.scripting.executeScript({injectImmediately: true, target: {tabId}, world: 'ISOLATED', func: readNamesInPage, args: [null, 0, 0, true]});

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
  if (params.action !== 'restore' && params.action !== 'settle') shareControlNames(tabId).catch(() => {});
  const [frame] = await runInPage(tabId, params);

  if (!frame?.result) throw new Error('页面翻译没有返回结果，结果未知；请先核查当前页面。');

  if ('error' in frame.result) throw Object.assign(new Error(frame.result.error), {executionFact: frame.result.executionFact});

  return {...frame.result, tabId};
}
