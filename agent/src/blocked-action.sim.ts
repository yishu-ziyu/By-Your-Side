import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContinuePolicy } from './continue-policy.js';
import { GoalLedger } from './goal-ledger.js';
import type { GoalVerdict } from './goal-verdict.js';

const refusal = '无法核对内嵌页面中的操作目标，未点击；请由用户自己操作。';
const admission: GoalVerdict = {
  status: 'continue', remaining: '展开示例', verificationSubject: 'answer', repair: 'complete_task', needsWrite: false,
  evidence: '点击被安全校验拦截（提示“无法核对内嵌页面中的操作目标”），所以我没有实际展开它。',
  items: [{ text: '展开示例', done: false }, { text: '读出文字', done: true }],
};

function next(tool: string, reason: string, change: Partial<GoalVerdict> = {}, runId = 'current') {
  const ledger = new GoalLedger();
  ledger.recordFailure('current', tool, true, { content: [{ type: 'text', text: reason }] });
  return new ContinuePolicy().next({ ...admission, ...change }, { runId, goal: '展开示例并读出文字', snapshot: null, failed: ledger.failuresFor(runId) });
}

test('the reply already reported the host refusal for the only unfinished action, so leave it unfinished without a read-only retry', () => {
  for (const tool of ['click', 'browser_run']) {
    assert.deepEqual(next(tool, refusal + '\n[After this program ...]'), { settle: 'open', needsWrite: true });
  }
});

test('a different run, missing proof, an answer correction or another unfinished item still gets its own check', () => {
  assert.ok('prompt' in next('click', refusal, {}, 'other'));
  assert.ok('prompt' in next('click', '目标被覆盖'));
  assert.ok('prompt' in next('click', refusal, { evidence: '还有一段没有读完' }));
  assert.ok('prompt' in next('browser_run', refusal, { repair: undefined }));
  assert.ok('prompt' in next('click', refusal, { items: [{ text: '展开', done: false }, { text: '读出文字', done: false }] }));
});
