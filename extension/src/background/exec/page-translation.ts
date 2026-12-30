import { validateTranslationCommand, type TranslationCommand, type TranslationReceipt } from '../../../../shared/page-translation.js';
import { GUARDED_LABEL } from '../../shared/mark-actions.js';
import { originalWordsInPage } from '../../shared/original-words.js';
import { translationInPage } from '../../shared/page-translation.js';
import { pluginOn, pluginOnNow } from '../plugins.js';
import { resolveWorkingTab } from '../state.js';

const NEEDS_PLUGIN: ReadonlySet<TranslationCommand['action']> = new Set(['begin', 'collect', 'apply', 'display']);

function requirePlugin(action: TranslationCommand['action'], on: boolean): void {
  if (!on && NEEDS_PLUGIN.has(action)) throw Object.assign(new Error('翻译插件已关闭，没有改动网页。可以在「设置 → 插件」里打开。'), {executionFact: 'not_executed' as const});
}

const runInPage = async (tabId: number, command: TranslationCommand) => {
  const where = {injectImmediately: true, target: {tabId}, world: 'ISOLATED'} as const;
  if (command.action !== 'restore' && command.action !== 'settle') await chrome.scripting.executeScript({...where, func: originalWordsInPage});
  return chrome.scripting.executeScript({...where, func: translationInPage, args: [command, GUARDED_LABEL]});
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
  const [frame] = await runInPage(tabId, params);

  if (!frame?.result) throw new Error('页面翻译没有返回结果，结果未知；请先核查当前页面。');

  if ('error' in frame.result) throw Object.assign(new Error(frame.result.error), {executionFact: frame.result.executionFact});

  return {...frame.result, tabId};
}
