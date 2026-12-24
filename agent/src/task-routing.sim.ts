import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRecord } from '../../shared/task-record.js';
import { firstRouting, parseTaskRouting, taskInputClauses, type TaskRoutingStep } from './task-routing.js';

const task = (id: string, state = 'running') => ({ id, state, goal: id, revision: 0 }) as unknown as TaskRecord;
const tasks = [task('t1'), task('t2')];
const route = (steps: object[], text: string) => parseTaskRouting(JSON.stringify({ steps }), tasks, text).map(({ action, taskId, text: part }) => [action, taskId, part]);

test('one sentence can act on several tasks', () => {
  assert.deepEqual(route([{ action: 'abort', taskId: 't1', through: 0 }, { action: 'abort', taskId: 't2' }], '两件都停'), [['abort', 't1', '两件都停'], ['abort', 't2', '两件都停']]);
});

test('whatever index the model gives the last step, nothing the user said is dropped', () => {
  const text = '比较时只看免费方案，总结那件停掉，谢谢';
  assert.deepEqual(route([{ action: 'steer', taskId: 't1', through: 0 }, { action: 'abort', taskId: 't2', through: 1 }], text), [['steer', 't1', '比较时只看免费方案，'], ['abort', 't2', '总结那件停掉，谢谢']]);
  assert.deepEqual(route([{ action: 'abort', taskId: 't1', through: 0 }], text), [['abort', 't1', text]]);
  assert.equal(taskInputClauses(text).join(''), text);
});

test('steps that go backwards or point at unknown tasks are refused', () => {
  assert.throws(() => route([{ action: 'steer', taskId: 't1', through: 1 }, { action: 'abort', taskId: 't2', through: 0 }, { action: 'pause', taskId: 't1' }], '甲，乙，丙'));
  assert.throws(() => route([{ action: 'abort', taskId: 't9' }], '停'));
  assert.throws(() => route([{ action: 'steer', taskId: 't1' }, { action: 'chat', taskId: null }], '甲，乙'));
});

test('the fast model decides about known tasks at once; everything else is left to the main model', async () => {
  const steps = (action: TaskRoutingStep['action'], taskId: string | null): TaskRoutingStep[] => [{ action, taskId, text: 'x' }];
  const never = new Promise<TaskRoutingStep[]>(() => {}), failed = () => Promise.reject(new Error('offline'));
  assert.equal((await firstRouting(Promise.resolve(steps('abort', 't1')), never))[0]!.action, 'abort');
  assert.equal((await firstRouting(Promise.resolve(steps('start', null)), Promise.resolve(steps('steer', 't1'))))[0]!.action, 'steer');
  assert.equal((await firstRouting(failed(), Promise.resolve(steps('chat', null))))[0]!.action, 'chat');
  await assert.rejects(firstRouting(Promise.resolve(steps('start', null)), failed()), /offline/);
});
