import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskRecord } from '../../shared/task-record.js';
import { fastRouteTaskInput, firstRouting, parseTaskRouting, taskInputClauses, type TaskRoutingStep } from './task-routing.js';

const task = (id: string, state = 'running') => ({ id, state, goal: id, revision: 0 }) as unknown as TaskRecord;
const tasks = [task('t1'), task('t2'), task('t3')];
const route = (steps: object[], text: string) => parseTaskRouting(JSON.stringify({ steps }), tasks, text).map(({ action, taskId, text: part }) => [action, taskId, part]);

test('fastRouteTaskInput resolves unambiguous short control commands in 0ms without calling a model', () => {
  const oneRunning = [task('t1', 'running')];
  const onePaused = [task('t1', 'paused')];
  const twoRunning = [task('t1', 'running'), task('t2', 'running')];

  assert.deepEqual(fastRouteTaskInput('停', oneRunning), [{ action: 'abort', taskId: 't1', text: '停' }]);
  assert.deepEqual(fastRouteTaskInput('别做了！', oneRunning), [{ action: 'abort', taskId: 't1', text: '别做了！' }]);
  assert.deepEqual(fastRouteTaskInput('stop', oneRunning), [{ action: 'abort', taskId: 't1', text: 'stop' }]);
  assert.deepEqual(fastRouteTaskInput('先停一下', oneRunning), [{ action: 'pause', taskId: 't1', text: '先停一下' }]);
  assert.deepEqual(fastRouteTaskInput('暂停', oneRunning), [{ action: 'pause', taskId: 't1', text: '暂停' }]);
  assert.deepEqual(fastRouteTaskInput('做到哪了？', oneRunning), [{ action: 'status', taskId: 't1', text: '做到哪了？' }]);
  assert.deepEqual(fastRouteTaskInput('继续', onePaused), [{ action: 'resume', taskId: 't1', text: '继续' }]);
  assert.deepEqual(fastRouteTaskInput('两件都停', twoRunning), [{ action: 'abort', taskId: 't1', text: '两件都停' }, { action: 'abort', taskId: 't2', text: '两件都停' }]);
});

test('fastRouteTaskInput defers ambiguous, negated, quoted or compound messages to the model', () => {
  const oneRunning = [task('t1', 'running')];
  const twoRunning = [task('t1', 'running'), task('t2', 'running')];
  const runningAndPaused = [task('t1', 'running'), task('t2', 'paused')];
  const pausedAndInterrupted = [task('t1', 'paused'), task('t2', 'interrupted')];

  for (const text of ['别停', '不要取消', '如果停了会怎样', '停，把图留着', '「停」是什么意思', '先停一下顺便总结', '停？', '取消？', '取消？！', '取消?!', '暂停？', '暂停？！', 'stop?', 'stop?!', '停了', '取消了', '停止了']) {
    assert.equal(fastRouteTaskInput(text, oneRunning), null, `should defer: ${text}`);
  }
  assert.equal(fastRouteTaskInput('继续？', [task('t1', 'paused')]), null);
  assert.equal(fastRouteTaskInput('继续？！', [task('t1', 'paused')]), null);
  assert.equal(fastRouteTaskInput('resume?', [task('t1', 'paused')]), null);
  assert.equal(fastRouteTaskInput('resume?!', [task('t1', 'paused')]), null);
  assert.equal(fastRouteTaskInput('算了', [task('t1', 'waiting')]), null);
  assert.equal(fastRouteTaskInput('取消', [task('t1', 'waiting')]), null);
  assert.deepEqual(fastRouteTaskInput('进度？', [task('t1', 'waiting')]), [{ action: 'status', taskId: 't1', text: '进度？' }]);
  assert.deepEqual(fastRouteTaskInput('进度？！', [task('t1', 'waiting')]), [{ action: 'status', taskId: 't1', text: '进度？！' }]);
  assert.equal(fastRouteTaskInput('停', twoRunning), null);
  assert.equal(fastRouteTaskInput('两件都停', tasks), null);
  assert.equal(fastRouteTaskInput('暂停', twoRunning), null);
  assert.equal(fastRouteTaskInput('继续', oneRunning), null);
  assert.equal(fastRouteTaskInput('继续', runningAndPaused), null);
  assert.equal(fastRouteTaskInput('继续', pausedAndInterrupted), null);
  assert.equal(fastRouteTaskInput('停', oneRunning, true), null);
  assert.equal(fastRouteTaskInput('停', [task('t1', 'completed')]), null);
});

test('an instruction shared by several tasks reaches each of them whole', () => {
  assert.deepEqual(route([{ action: 'abort', taskId: 't1', clauses: [0] }, { action: 'abort', taskId: 't2', clauses: [0] }], '两件都停'), [['abort', 't1', '两件都停'], ['abort', 't2', '两件都停']]);
  assert.deepEqual(route([{ action: 'steer', taskId: 't1', clauses: [0, 1] }, { action: 'steer', taskId: 't2', clauses: [0, 1] }, { action: 'abort', taskId: 't3', clauses: [2] }], '比较和总结都只看免费方案，并且必须能导出；邮件那件停掉'), [['steer', 't1', '比较和总结都只看免费方案，并且必须能导出；'], ['steer', 't2', '比较和总结都只看免费方案，并且必须能导出；'], ['abort', 't3', '邮件那件停掉']]);
});

test('whatever clauses the model lists, nothing the user said is dropped', () => {
  const text = '比较时只看免费方案，总结那件停掉，谢谢';
  assert.deepEqual(route([{ action: 'steer', taskId: 't1', clauses: [0] }, { action: 'abort', taskId: 't2', clauses: [1] }], text), [['steer', 't1', '比较时只看免费方案，'], ['abort', 't2', '总结那件停掉，谢谢']]);
  assert.deepEqual(route([{ action: 'steer', taskId: 't1', clauses: [1] }, { action: 'abort', taskId: 't2' }], text), [['steer', 't1', '总结那件停掉，'], ['abort', 't2', text]]);
  assert.deepEqual(route([{ action: 'abort', taskId: 't1', clauses: [0] }], text), [['abort', 't1', text]]);
  assert.equal(taskInputClauses(text).join(''), text);
});

test('steps with unknown clauses, unknown tasks or the same work twice are refused', () => {
  assert.throws(() => route([{ action: 'steer', taskId: 't1', clauses: [0] }, { action: 'abort', taskId: 't2', clauses: [3] }], '甲，乙，丙'));
  assert.throws(() => route([{ action: 'steer', taskId: 't1', clauses: [0] }, { action: 'steer', taskId: 't1', clauses: [0] }], '甲'));
  assert.throws(() => route([{ action: 'abort', taskId: 't9' }], '停'));
  assert.throws(() => route([{ action: 'steer', taskId: 't1', clauses: [0] }, { action: 'chat', taskId: null, clauses: [1] }], '甲，乙'));
});

test('the fast model decides about known tasks at once; everything else is left to the main model', async () => {
  const steps = (action: TaskRoutingStep['action'], taskId: string | null): TaskRoutingStep[] => [{ action, taskId, text: 'x' }];
  const never = new Promise<TaskRoutingStep[]>(() => {}), failed = () => Promise.reject(new Error('offline'));
  assert.equal((await firstRouting(Promise.resolve(steps('abort', 't1')), never))[0]!.action, 'abort');
  assert.equal((await firstRouting(Promise.resolve(steps('start', null)), Promise.resolve(steps('steer', 't1'))))[0]!.action, 'steer');
  assert.equal((await firstRouting(failed(), Promise.resolve(steps('chat', null))))[0]!.action, 'chat');
  await assert.rejects(firstRouting(Promise.resolve(steps('start', null)), failed()), /offline/);
});
