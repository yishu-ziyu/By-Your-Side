import assert from 'node:assert/strict';
import test from 'node:test';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import { parseJsonReply, sideJudgment, type SideCallHost } from './side-judgment.js';

const THINKING_TOKENS = 300;

const model = { provider: 'minimax-cn', id: 'MiniMax-M3.1-Flash-Preview', api: 'anthropic-messages', reasoning: true, compat: { forceAdaptiveThinking: true }, contextWindow: 200_000, maxTokens: 32_000 } as unknown as Model<Api>;

function thinkingHost(seen: number[]): SideCallHost {
  return {
    models: {
      completeSimple: async (_model, _context, options) => {
        const ceiling = options?.maxTokens ?? Infinity;
        seen.push(ceiling);
        const answer = '{"scope":"whole"}';
        const fits = ceiling >= THINKING_TOKENS + answer.length;
        const reply = {
          role: 'assistant', api: 'anthropic-messages', provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash-Preview', timestamp: Date.now(),
          content: fits ? [{ type: 'thinking', thinking: 'x'.repeat(THINKING_TOKENS) }, { type: 'text', text: answer }] : [{ type: 'thinking', thinking: 'x'.repeat(ceiling) }],
          stopReason: fits ? 'stop' : 'length',
          usage: { input: 10, output: Math.min(ceiling, THINKING_TOKENS + answer.length), cacheRead: 0, cacheWrite: 0, totalTokens: 10 + Math.min(ceiling, THINKING_TOKENS + answer.length), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        } as unknown as AssistantMessage;
        return reply;
      },
    },
  };
}

const isScope = (value: unknown): value is { scope: string } => !!value && typeof value === 'object' && 'scope' in value;

test('a short judgment from a model that thinks before answering is not cut off by its answer budget', async () => {
  for (const maxTokens of [20, 80, 240]) {
    const seen: number[] = [];
    const scope = await sideJudgment(thinkingHost(seen), model, {
      purpose: 'probe', systemPrompt: 'Return JSON {"scope":"whole"}.', content: 'x', maxTokens, timeoutMs: 2000, retry: 'none', effort: 'low',
      parse: text => parseJsonReply(text, isScope).scope,
    });
    assert.equal(scope, 'whole', `answer budget ${maxTokens}`);
    assert.equal(seen.length, 1, 'answered in one request');
  }
});

test('sideJudgment 遇 401/403/404 永久性鉴权错立即失败不原地重试，503 瞬态错仍重试一次', async () => {
  const errReply = (errorMessage: string) => ({
    role: 'assistant', api: 'anthropic-messages', provider: 'inception', model: 'mercury-3', timestamp: Date.now(),
    content: [], stopReason: 'error', errorMessage,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  }) as unknown as AssistantMessage;

  for (const permanent of ['401 Unauthorized', '403 Forbidden', '404 model_not_found']) {
    let calls = 0;
    await assert.rejects(
      sideJudgment({
        models: { completeSimple: async () => { calls += 1; return errReply(permanent); } },
      }, model, {
        purpose: 'title', systemPrompt: 'Return JSON', content: 'x', maxTokens: 64, timeoutMs: 2000, retry: 'any',
        parse: text => parseJsonReply(text, isScope).scope,
      }),
    );
    assert.equal(calls, 1, `retry:'any' must not retry permanent error: ${permanent}`);
  }

  let thrownCalls = 0;
  await assert.rejects(
    sideJudgment({
      models: { completeSimple: async () => { thrownCalls += 1; throw new Error('Invalid API key'); } },
    }, model, {
      purpose: 'memory', systemPrompt: 'Return JSON', content: 'x', maxTokens: 64, timeoutMs: 2000, retry: 'any',
      parse: text => parseJsonReply(text, isScope).scope,
    }),
  );
  assert.equal(thrownCalls, 1, 'thrown permanent auth error must not retry');

  let transientCalls = 0;
  const recovered = await sideJudgment({
    models: {
      completeSimple: async () => {
        transientCalls += 1;
        if (transientCalls === 1) return errReply('503 Service Unavailable');
        return {
          ...errReply(''),
          stopReason: 'stop',
          errorMessage: undefined,
          content: [{ type: 'text', text: '{"scope":"whole"}' }],
        } as unknown as AssistantMessage;
      },
    },
  }, model, {
    purpose: 'goal_check', systemPrompt: 'Return JSON', content: 'x', maxTokens: 64, timeoutMs: 2000, retry: 'any',
    parse: text => parseJsonReply(text, isScope).scope,
  });
  assert.equal(recovered, 'whole');
  assert.equal(transientCalls, 2, 'transient 503 should still retry once under retry:any');
});
