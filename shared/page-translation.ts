export type TranslationFont = 'original' | 'songti';

export type TranslationPageResult = Omit<TranslationReceipt, 'tabId'> | {error: string; executionFact: 'not_executed' | 'unknown'};

export type TranslationMode = 'bilingual' | 'translated';

export interface TranslationSegment { id: string; text: string }

export interface TranslationBlock { id: string; segments: TranslationSegment[] }

export interface TranslationReceipt {
  tabId: number;
  document: string;
  language: string;
  mode: TranslationMode;
  fontSize: number | null;
  fontFamily?: TranslationFont;
  color?: string;
  translated: number;
  remaining: number;
  unsupported: number;
  controls?: number;
  blocks: TranslationBlock[];
  applied?: number;
  incompleteReason?: 'page-changing' | 'batch-limit' | 'model-output';
}

export type TranslationTargetHop = string | { childIndex: number; tail?: string };

export type ResolvedTranslationTarget =
  | { raw: string; kind: 'path'; hops: TranslationTargetHop[] }
  | { raw: string; kind: 'ref'; n: number }
  | { raw: string; kind: 'selector'; selector: string }
  | { raw: string; kind: 'domops'; target: string };

export interface TranslationScope {
  url: string;
  quotes?: string[];
  targets?: string[];
}

function validateTranslationScope(scope: TranslationScope, action: TranslationCommand['action']): void {
  if (action !== 'begin' || !scope || typeof scope.url !== 'string' || !URL.canParse(scope.url)) throw new Error('限定翻译需要来源网址，以及目标元素或原文摘录。');
  const { quotes, targets } = scope;
  const badQuotes = quotes !== undefined && (!Array.isArray(quotes) || quotes.length > 64 || quotes.some(quote => typeof quote !== 'string' || !quote.trim() || quote.length > 12000));
  const badTargets = targets !== undefined && (!Array.isArray(targets) || targets.length > 64 || targets.some(target => typeof target !== 'string' || !target.trim() || target.length > 500));

  if (badQuotes || badTargets || (quotes?.length ?? 0) + (targets?.length ?? 0) === 0) throw new Error('限定翻译需要来源网址，以及目标元素或原文摘录。');
}

export interface TranslationCommand {
  scope?: TranslationScope;
  tabId?: number;
  action: 'begin' | 'collect' | 'apply' | 'display' | 'restore' | 'settle' | 'peek';
  document?: string;
  language?: string;
  mode?: TranslationMode;
  fontSize?: number;
  fontFamily?: TranslationFont;
  color?: string;
  translations?: TranslationSegment[];
  delayMs?: number;
  exclude?: string[];
  maxBlocks?: number;
}

export interface TranslationRequest {
  scope?: TranslationScope;
  tabId?: number;
  action: 'translate' | 'display' | 'restore';
  language?: string;
  mode?: TranslationMode;
  fontSize?: number;
  fontFamily?: TranslationFont;
  color?: string;
  document?: string;
}

export function validateTranslationCommand(p: TranslationCommand): void {
  if (!p || !['begin', 'collect', 'apply', 'display', 'restore', 'settle', 'peek'].includes(p.action)) throw new Error('未知翻译操作');

  if (p.mode !== undefined && !['bilingual', 'translated'].includes(p.mode)) throw new Error('无效的翻译显示方式');

  if (p.language !== undefined && (typeof p.language !== 'string' || !p.language.trim() || p.language.length > 80)) throw new Error('无效的目标语言');

  if (p.fontSize !== undefined && (!Number.isFinite(p.fontSize) || p.fontSize < 10 || p.fontSize > 48)) throw new Error('译文字号范围为 10–48 像素');

  if (p.fontFamily !== undefined && !['original', 'songti'].includes(p.fontFamily)) throw new Error('无效的译文字体');

  if (p.color !== undefined && (typeof p.color !== 'string' || !p.color || p.color.length > 40)) throw new Error('无效的译文颜色');

  if (p.document !== undefined && (typeof p.document !== 'string' || p.document.length > 100)) throw new Error('无效的文档身份');

  if (p.scope !== undefined) validateTranslationScope(p.scope, p.action);

  if (p.delayMs !== undefined && (p.action !== 'settle' || !Number.isFinite(p.delayMs) || p.delayMs < 0 || p.delayMs > 60_000)) throw new Error('无效的收尾延迟');

  if (p.exclude !== undefined && (p.action !== 'collect' || !Array.isArray(p.exclude) || p.exclude.length > 512 || p.exclude.some(id => String(id) !== id || !/^\d{1,20}$/.test(id)))) throw new Error('无效的排除段落');

  if (p.maxBlocks !== undefined && ((p.action !== 'collect' && p.action !== 'peek') || !Number.isInteger(p.maxBlocks) || p.maxBlocks < 1 || p.maxBlocks > (p.action === 'peek' ? 32 : 8))) throw new Error('无效的批次上限');

  if (p.action === 'apply' && (!p.document || !Array.isArray(p.translations) || p.translations.length > 64 || p.translations.some(s => !s || typeof s.id !== 'string' || s.id.length > 80 || typeof s.text !== 'string' || s.text.length > 24000))) throw new Error('无效的译文批次');
}

export interface TranslationDisplayState {
  document: string;
  mode: TranslationMode;
  fontFamily: TranslationFont;
  color: string;
  translated: number;
  displayValid: boolean;
}
