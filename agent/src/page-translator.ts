import type { Api, AssistantMessage, Context, Model, ModelThinkingLevel, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { TranslationBlock, TranslationCommand, TranslationReceipt, TranslationSegment } from "../../shared/page-translation.js";
import { redactCredentialText } from "../../shared/untrusted.js";
import { isProviderThrottle, isUntranslatedSentence, needsTranslation, restoreTranslationWhitespace, salvageTranslations, translateWithMemory, translationModelBlocks, translationPrompt, type TranslateMeta } from "./page-translation.js";
import { translationMemory } from "./translation-memory.js";

const WHOLE_PAGE_TRANSLATION = /^(?:请?(?:帮我)?(?:把(?:这个?页面?|当前页面?|这一页|整页|这页|全文|网页)?翻(?:译)?成(?:简体)?中文|(?:重新)?(?:全页)?翻(?:译)?(?:一下)?(?:这个?页面?|当前页面?|这一页|整页|这页|网页))(?:[，,\s]*(?:只保留译文|双语(?:对照)?))?[。！!]?|(?:please )?translate (?:this|the current) (?:web)?page(?: (?:to|into) (?:simplified )?chinese)?[.!]?)$/iu; // WHY: hardcode-ok 仅作整页翻译的首屏预取与免预读性能快路径，不控制工具权限；只匹配明确整页中文指令避免误预取非整页请求。
const PREFETCH_BLOCKS = 16;
const PREFETCH_LANES = 4;
const PREFETCH_AFTER_MAIN_MS = 100;
const PREFETCH_WAIT_MAIN_MS = 5_000;

export function asksForWholePageTranslation(request: string): boolean {
  return WHOLE_PAGE_TRANSLATION.test(request.trim());
}

export interface PageTranslatorHost {
  model(): Model<Api> | null;
  style(): string;
  effort(model: Model<Api>): ModelThinkingLevel;
  complete(model: Model<Api>, context: Context, options: SimpleStreamOptions): Promise<AssistantMessage>;
  peek(command: TranslationCommand & { tabId: number }): Promise<TranslationReceipt>;
  trace(type: string, data: Record<string, unknown>): void;
  errorText(message: string): string;
}

export class PageTranslator {
  private prefetching: AbortController | null = null;
  private mainRequestWaiters: Array<() => void> = [];

  constructor(private readonly host: PageTranslatorHost) {}

  prefetch(tabId: number): void {
    this.dropPrefetch();
    const model = this.modelName();

    if (!model) return;
    const language = "简体中文";
    const abort = new AbortController();
    this.prefetching = abort;
    const startedAt = Date.now();

    const mainSent = new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), PREFETCH_WAIT_MAIN_MS);
      this.mainRequestWaiters.push(() => { clearTimeout(timer); setTimeout(() => resolve(true), PREFETCH_AFTER_MAIN_MS); });
    });
    const peek = this.host.peek({ action: "peek", tabId, language, maxBlocks: PREFETCH_BLOCKS });

    void Promise.all([peek, mainSent]).then(([peeked, sent]) => {
      if (this.prefetching !== abort || !sent || !Array.isArray(peeked?.blocks)) return;
      const unknown = (block: TranslationBlock) => !translationMemory.get(translationMemory.key(model, language, this.host.style(), block));
      const fresh = peeked.blocks.filter(unknown);
      const batches: TranslationBlock[][] = [];

      for (let at = 0; at < fresh.length; at += 2) batches.push(fresh.slice(at, at + 2));
      let next = 0;

      const lane = async () => {
        while (next < batches.length && !abort.signal.aborted) {
          const batch = batches[next++]!.filter(unknown);

          if (batch.length) await this.translateAndRemember(batch, language, abort.signal, { batch: 0, depth: 0, retry: false, prefetch: true }).catch(() => {});
        }
      };

      for (let i = 0; i < PREFETCH_LANES; i += 1) void lane();
      this.host.trace("page_translation_prefetch", { tabId, blocks: peeked.blocks.length, remembered: peeked.blocks.length - fresh.length, ms: Date.now() - startedAt });
    }, () => {});
  }

  mainRequestStarted(): void {
    for (const release of this.mainRequestWaiters.splice(0)) release();
  }

  dropPrefetch(): void {
    this.prefetching?.abort();
    this.prefetching = null;
  }

  private modelName(): string | null {
    const model = this.host.model();

    return model ? `${model.provider}/${model.id}` : null;
  }

  private usable(block: TranslationBlock, language: string, texts: Array<string | undefined>): texts is string[] {
    return texts.length === block.segments.length && texts.every((text, i) => text !== undefined && !isUntranslatedSentence(block.segments[i]!.text, text, language));
  }

  private translateAndRemember(blocks: TranslationBlock[], language: string, signal: AbortSignal, meta: TranslateMeta): Promise<TranslationSegment[]> {
    const model = this.modelName();
    const request = this.request(blocks, language, signal, meta);

    if (model) {
      const texts = request.then(segments => new Map(segments.map(segment => [segment.id, segment.text])), () => new Map<string, string>());

      for (const block of blocks) {
        const key = translationMemory.key(model, language, this.host.style(), block);
        translationMemory.remember(key, texts.then(got => {
          const values = block.segments.map(segment => got.get(segment.id));
          return this.usable(block, language, values) ? values : null;
        }));
      }
    }

    return request;
  }

  async translateBatch(blocks: TranslationBlock[], language: string, signal: AbortSignal, meta?: TranslateMeta): Promise<TranslationSegment[]> {
    const model = this.modelName();
    const style = this.host.style();
    const batchMeta = meta ?? { batch: 0, depth: 0, retry: false };

    return translateWithMemory(blocks, signal, {
      lookup: block => model && !meta?.retry ? translationMemory.get(translationMemory.key(model, language, style, block)) : undefined,
      isUsable: (block, texts) => this.usable(block, language, texts),
      translate: missing => this.translateAndRemember(missing, language, signal, batchMeta),
      onRemembered: (count, waitedMs) => this.host.trace("page_translation_request", { ...meta, phase: "remembered", blocks: count, waitedMs }),
    });
  }

  private async request(blocks: TranslationBlock[], language: string, signal: AbortSignal, meta?: TranslateMeta): Promise<TranslationSegment[]> {
    const model = this.host.model();

    if (!model) throw new Error('当前翻译模型不可用。');
    const modelBlocks = translationModelBlocks(blocks);

    if (!modelBlocks.length) return restoreTranslationWhitespace([], blocks);

    const effort = this.host.effort(model);
    const done = new Map<string, string>();
    let ask = modelBlocks;

    for (let attempt = 0; attempt < 2 && ask.length; attempt++) {
      const startedAt = Date.now();

      const reply = await this.host.complete(model, {
        systemPrompt: translationPrompt(this.host.style()) + (attempt ? '\nThe previous answer was malformed. Return one complete JSON array only, with every supplied segment id, no prose or extra JSON.' : ''),
        messages: [{role: 'user', content: JSON.stringify({language, blocks:ask}), timestamp: Date.now()}],
      }, {signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), maxTokens: 10000, ...(effort === 'off' ? {} : {reasoning: effort})});

      const record = {...meta, phase:'model', attempt, stopReason:reply.stopReason, elapsedMs:Date.now()-startedAt,
        blocks:ask.length, inputChars:JSON.stringify(ask).length, segments:ask.reduce((n,b)=>n+b.segments.length,0), usage:reply.usage,
        ...(reply.errorMessage ? {error:redactCredentialText(this.host.errorText(reply.errorMessage)).slice(0,600)} : {})};

      console.error('[page-translation]', JSON.stringify(record));
      this.host.trace('page_translation_request', record);

      if (reply.stopReason === 'error' || reply.stopReason === 'aborted' || reply.stopReason === 'length') throw Object.assign(new Error(`这批翻译未完成（${reply.stopReason}），已保留之前的译文。可以继续翻译。`), {stopReason: reply.stopReason, throttled: reply.stopReason === 'error' && isProviderThrottle(reply.errorMessage)});
      const text = reply.content.filter(part => part.type === 'text').map(part => part.text).join('');
      const got = salvageTranslations(text, ask);

      for (const [id, value] of got) done.set(id, value);
      const missing = ask.filter(b => b.segments.some(s => !done.has(s.id)));

      if (missing.length) {
        const invalid = {...meta, phase:'validation', attempt, reason: got.size ? 'partial' : 'no_segments', missingBlocks: missing.map(b => b.id), reply: redactCredentialText(text.slice(0, 200))};

        console.error('[page-translation]', JSON.stringify(invalid));
        this.host.trace('page_translation_request', invalid);
      }

      ask = missing;
    }

    const complete = blocks.filter(b => b.segments.every(s => !needsTranslation(s.text) || done.has(s.id)));

    if (!complete.length) throw Object.assign(new Error('模型未返回完整对应的译文，本批未写入。可以继续翻译。'), {malformed: true});

    return restoreTranslationWhitespace([...done].map(([id, text]) => ({id, text})), complete);
  }
}
