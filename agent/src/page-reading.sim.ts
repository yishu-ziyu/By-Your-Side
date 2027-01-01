import test from 'node:test';
import { assistantReply } from "../../scripts/acceptance/fixtures/agent-session.js";
import assert from 'node:assert/strict';
import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import { isPageIndependentRequest, PAGE_READ_SCOPE_MAX_TOKENS, pageReading, pageReadScope } from './page-reading.js';
import { SideCallError, type SideCallHost } from './side-judgment.js';

const customModel: Model<Api> = {
  id: 'custom-reasoning',
  name: 'custom-reasoning',
  api: 'openai-completions',
  provider: 'custom',
  baseUrl: 'http://127.0.0.1:3425/v1',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 131072,
  maxTokens: 8192,
};

function scriptedHost(outputs: string[], seen: Array<{ context: Context; options?: SimpleStreamOptions }>): SideCallHost {
  let index = 0;
  return {
    models: {
      completeSimple: async (_model, context, options) => {
        seen.push({ context, options });
        return assistantReply(outputs[Math.min(index++, outputs.length - 1)] ?? '');
      },
    },
  };
}

test('pageReadScope 放宽自定义端点预算且首轮有效 JSON 不触发重试', async () => {
  for (const expected of ['local', 'whole', 'none'] as const) {
    const seen: Array<{ context: Context; options?: SimpleStreamOptions }> = [];
    const scope = await pageReadScope(scriptedHost([JSON.stringify({ scope: expected })], seen), customModel, ['查看规范版本']);
    assert.equal(scope, expected);
    assert.equal(seen.length, 1);
    assert.ok((seen[0]!.options?.maxTokens ?? 0) >= PAGE_READ_SCOPE_MAX_TOKENS);
  }
});

test('pageReadScope 首次空回或畸形 JSON 时按格式重试一次并恢复', async () => {
  for (const bad of ['', 'local', '{"scope":']) {
    const seen: Array<{ context: Context; options?: SimpleStreamOptions }> = [];
    const scope = await pageReadScope(scriptedHost([bad, '{"scope":"local"}'], seen), customModel, ['Array.prototype.toSorted 在第几节？']);
    assert.equal(scope, 'local');
    assert.equal(seen.length, 2);
  }
});

test('pageReadScope 两次非法或越界枚举时失败关闭', async () => {
  for (const bad of ['{"scope":"partial"}', 'not json']) {
    const seen: Array<{ context: Context; options?: SimpleStreamOptions }> = [];
    await assert.rejects(
      () => pageReadScope(scriptedHost([bad, bad], seen), customModel, ['总结整篇文章']),
      error => error instanceof SideCallError && error.reason === 'bad_format',
    );
    assert.equal(seen.length, 2);
  }
});

test('pageReadScope 仅保留最近 4 条请求并脱敏密钥文本', async () => {
  const seen: Array<{ context: Context; options?: SimpleStreamOptions }> = [];
  const secret = 'sk-proj-1234567890abcdefghijklmnop';
  const scope = await pageReadScope(
    scriptedHost(['{"scope":"local"}'], seen),
    customModel,
    ['r1', 'r2', 'r3', 'r4', `r5 ${secret}`],
  );
  assert.equal(scope, 'local');
  const sent = String(seen[0]!.context.messages[0]?.content ?? '');
  assert.ok(!sent.includes(secret));
  assert.ok(!sent.includes('"r1"'));
  assert.ok(sent.includes('"r2"'));
});

test('pageReading 接受完整结构并拒绝总字数小于正文长度的损坏结果', () => {
  assert.deepEqual(pageReading({ text: 'hello', totalChars: 5, url: 'https://example.com' }), { text: 'hello', totalChars: 5, url: 'https://example.com' });
  assert.equal(pageReading({ text: 'hello', totalChars: 3, url: 'https://example.com' }), null);
  assert.equal(pageReading({ text: 'hello', totalChars: 5 }), null);
  assert.equal(pageReading(null), null);
});

test('isPageIndependentRequest 仅对无歧义纯算术单句短路，不误杀日期、百分比、普通提问或多轮补充', () => {
  for (const math of ['37 * 48 = ?', ' 123 + 456 ', '(12.5 + 3.5) / 4 =', '2^10', '10 % 3', '100 - 37', '37×48', '99 ÷ 3 = ?']) {
    assert.equal(isPageIndependentRequest([math]), true, math);
  }
  for (const nonMath of ['', '   ', '12345', '-5', '100%', '2026-01-01', '2026/05/01', '12:30', '总结这篇文章', '37 * 48 等于多少']) {
    assert.equal(isPageIndependentRequest([nonMath]), false, nonMath);
  }
  assert.equal(isPageIndependentRequest(['先看第一段', '37 * 48 = ?']), false);
});

test('pageReadScope 透传取消信号并在系统提示词中明确独立计算与通用问答归为 none', async () => {
  const controller = new AbortController();
  let seenPrompt = '';
  let seenSignal: AbortSignal | undefined;
  const host: SideCallHost = {
    models: {
      completeSimple: async (_model, context, options) => {
        seenPrompt = context.systemPrompt ?? '';
        seenSignal = options?.signal;
        controller.abort();
        throw new Error('aborted');
      },
    },
  };
  await assert.rejects(
    () => pageReadScope(host, customModel, ['解释 HTTP/3 的优势'], { signal: controller.signal }),
    error => error instanceof SideCallError && error.reason === 'cancelled',
  );
  assert.equal(seenSignal?.aborted, true);
  assert.match(seenPrompt, /pure math\/calculation/);
  assert.match(seenPrompt, /general knowledge/);
});
