import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationWorld, settle, type SavedWorld } from '../../scripts/acceptance/fixtures/conversation-world.js';
import { attemptId, retryRequest } from '../../shared/task-retry.js';
import type { TaskActionRequest } from '../../shared/task-actions.js';
import { taskRecordId, textInputId } from './input-plan.js';

const home = 'default';
type World = ReturnType<typeof conversationWorld>;
type Hooks = NonNullable<Parameters<typeof conversationWorld>[1]>;

const chat: Hooks = { route: text => [{ action: 'chat', text }] };
const split: Hooks = { route: text => [{ action: 'start', text }] };
const page = (over = {}) => ({ tabId: 1, documentId: 'doc-1', url: 'https://a.invalid/', title: '甲页', selection: { text: '第一段' }, ...over });

async function boot(saved?: SavedWorld, hooks: Hooks = chat): Promise<World> {
  const w = conversationWorld(saved, hooks);
  await w.manager.ensureDefault();
  await settle();
  return w;
}
async function reboot(w: World, hooks: Hooks = chat): Promise<World> {
  const saved = w.saved();
  w.manager.dispose();
  return boot(saved, hooks);
}
const stop = async (w: World, id = home) => { await w.manager.handleMessage({ type: 'abort', conversationId: id }); await settle(); };
const retry = (w: World, q: TaskActionRequest) => w.send(home, retryRequest(q, w.panelRun(home)));
const starts = (w: World, text: string) => [...w.sessions.values()].flatMap(s => s.started).filter(t => t === text).length;
const status = (w: World, q: TaskActionRequest) => w.last(home, q)?.status;
const ticketOf = (w: World, root: string) => w.saved().followUps!.rows.find(r => r.root === root)!.ticket;
const cancelOne = async (w: World, root: string) => {
  await w.manager.handleMessage({ type: 'follow_up_action', conversationId: home, action: 'cancel', ticket: ticketOf(w, root) });
  await settle();
};

async function stoppedWithParent(w: World, over: Partial<TaskActionRequest> = {}): Promise<TaskActionRequest> {
  await w.send(home, { text: '任务 A' });
  const b = await w.send(home, { text: '问题 B', ...over });
  assert.equal(status(w, b), 'queued');
  await stop(w);
  return b;
}

for (const rebuild of [true, false]) test('随整轮停止的提问重试成功后，任何一次重投都不再执行 ' + (rebuild ? '每步重建后台' : '原进程'), async () => {
  let w = await boot();
  const b = await stoppedWithParent(w);
  if (rebuild) w = await reboot(w);
  const first = await retry(w, b);
  assert.equal(status(w, first), 'accepted');
  assert.equal(starts(w, '问题 B'), 1);
  await w.finish(home, 'B 已完成');
  const before = starts(w, '问题 B');
  if (rebuild) w = await reboot(w);
  const base = rebuild ? 0 : before;
  const second = retryRequest(first, w.panelRun(home));
  await Promise.all([w.send(home, second), w.send(home, second), w.send(home, retryRequest(second, w.panelRun(home)))]);
  await w.send(home, first);
  await w.send(home, b);
  assert.equal(starts(w, '问题 B'), base);
  for (const q of [b, first, second]) assert.equal(status(w, q), 'accepted');
  assert.equal((await w.records()).filter(t => t.goal === '问题 B').length, 1);
  const fresh = await w.send(home, { text: '问题 B' });
  assert.equal(status(w, fresh), 'accepted');
  assert.equal(starts(w, '问题 B'), base + 1);
  w.manager.dispose();
});

test('重试成功的提问再被用户停止，之后的重试不复活它', async () => {
  let w = await boot();
  const b = await stoppedWithParent(w);
  const first = await retry(w, b);
  assert.equal(starts(w, '问题 B'), 1);
  await stop(w);
  const second = await retry(w, first);
  assert.equal(status(w, second), 'rejected');
  assert.equal(starts(w, '问题 B'), 1);
  w = await reboot(w);
  assert.equal(status(w, await retry(w, second)), 'rejected');
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('重试时任务记录没存下就没有启动，存储恢复后只执行一次', async () => {
  let fail = false;
  const hooks: Hooks = { ...chat, writeRecords: raw => { if (fail && raw.includes('问题 B')) throw Error('写入失败'); } };
  let w = await boot(undefined, hooks);
  const b = await stoppedWithParent(w);
  fail = true;
  const first = await retry(w, b);
  assert.equal(status(w, first), 'rejected');
  assert.equal(starts(w, '问题 B'), 0);
  fail = false;
  w = await reboot(w, hooks);
  const second = await retry(w, first);
  assert.equal(status(w, second), 'accepted');
  assert.equal(starts(w, '问题 B'), 1);
  w = await reboot(w, hooks);
  await retry(w, second);
  await w.send(home, first);
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('重试启动后没来得及存下完成状态，重建后不当成没做过', async () => {
  let fail = false;
  const hooks: Hooks = { ...chat, writeRecords: raw => { if (fail && raw.includes('"completed"')) throw Error('写入失败'); } };
  let w = await boot(undefined, hooks);
  const b = await stoppedWithParent(w);
  fail = true;
  const first = await retry(w, b);
  await w.finish(home, 'B 已完成');
  w = await reboot(w, hooks);
  await retry(w, first);
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('第二次重试才成功，重建后迟到的第一次重试和原消息都不再执行', async () => {
  let refuse = 2;
  const hooks: Hooks = { ...chat, persistAccepted: () => { if (refuse-- > 0) throw Error('未保存'); } };
  let w = await boot(undefined, hooks);
  const q = await w.send(home, { text: '只做一次' });
  const one = await retry(w, q), two = await retry(w, one);
  assert.deepEqual([q, one, two].map(r => status(w, r)), ['rejected', 'rejected', 'accepted']);
  await w.finish(home, '完成');
  w = await reboot(w);
  await w.send(home, one);
  await w.send(home, q);
  assert.equal(starts(w, '只做一次'), 0);
  assert.equal(status(w, one), 'accepted');
  w.manager.dispose();
});

test('第二次重试改由独立任务完成，之后的重试和迟到的前几次都不另开一份', async () => {
  let w = await boot(undefined, { ...split, persistAccepted: (_id, s) => { if (s.goal === '独立整理') throw Error('未保存'); } });
  const q = await w.send(home, { text: '独立整理' });
  assert.equal(status(w, q), 'rejected');
  let full = true;
  w = await reboot(w, { ...split, writeRecords: raw => { if (full && raw.includes('"plans"')) throw Error('未保存'); } });
  await w.send(home, { text: '主任务', source: 'voice' });
  const zero = await retry(w, q);
  assert.equal(status(w, zero), 'rejected');
  full = false;
  const one = await retry(w, zero);
  assert.equal(status(w, one), 'accepted');
  assert.equal(w.queue.list().length, 1);
  await w.finish(w.queue.list()[0]!.request.conversationId, '整理好了');
  w = await reboot(w, split);
  const two = await retry(w, one);
  for (const late of [zero, one, q]) await w.send(home, late);
  assert.equal(status(w, two), 'accepted');
  assert.equal(w.queue.list().length, 1);
  assert.equal(starts(w, '独立整理'), 0);
  w.manager.dispose();
});

for (const how of ['删除', '取消'] as const) test('子任务' + how + '后，原进程和重建后给出同一个答复', async () => {
  let w = await boot(undefined, split);
  const worker = await w.queued('独立整理');
  const q = w.sent.flatMap(m => m.type === 'agent_event' && m.event.kind === 'notice' && m.event.receipt?.text === '独立整理' && m.event.receipt.conversationId === home ? [m.event.receipt.requestId] : [])[0]!;
  const original: TaskActionRequest = { requestId: q, conversationId: home, source: 'text', action: 'start', expectedRunId: w.panelRun(home), text: '独立整理' };
  const one = await retry(w, original);
  assert.equal(status(w, one), 'accepted');
  if (how === '删除') await w.manager.handleMessage({ type: 'conversation_delete', conversationId: worker });
  else await stop(w, worker);
  await settle();
  const count = starts(w, '独立整理');
  const two = await retry(w, one);
  await w.send(home, one);
  assert.deepEqual([one, two].map(r => status(w, r)), ['rejected', 'rejected']);
  assert.equal(starts(w, '独立整理'), how === '删除' ? count : 1);
  w = await reboot(w, split);
  await w.send(home, one);
  assert.equal(status(w, one), 'rejected');
  assert.equal(starts(w, '独立整理'), 0);
  w.manager.dispose();
});

test('追问取消后，原编号、历次重试编号在原进程和重建后都答已取消', async () => {
  let w = await boot();
  await w.send(home, { text: '任务 A' });
  const b = await w.send(home, { text: '问题 B' });
  const one = await retry(w, b), two = await retry(w, one);
  await cancelOne(w, b.requestId);
  for (const again of [false, true]) {
    if (again) w = await reboot(w);
    for (const q of [b, one, two]) { await w.send(home, q); assert.equal(status(w, q), 'rejected'); }
  }
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('追问已经启动又被停止，重试答已取消，不答曾经收到', async () => {
  let w = await boot();
  await w.send(home, { text: '任务 A' });
  const b = await w.send(home, { text: '问题 B' });
  await w.finish(home, 'A 完成');
  assert.equal(starts(w, '问题 B'), 1);
  assert.equal(status(w, b), 'accepted');
  await stop(w);
  await w.send(home, b);
  assert.equal(status(w, b), 'rejected');
  w = await reboot(w);
  const one = await retry(w, b);
  assert.equal(status(w, one), 'rejected');
  assert.match(w.last(home, one)!.message, /取消/);
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('提问一排上队就带着取消入口，取消后不再执行', async () => {
  const w = await boot();
  await w.send(home, { text: '任务 A' });
  const b = await w.send(home, { text: '问题 B' });
  const ticket = w.last(home, b)?.followUp;
  assert.equal(ticket?.state, 'waiting');
  await w.manager.handleMessage({ type: 'follow_up_action', conversationId: home, action: 'cancel', ticket: ticket!.ticket });
  await settle();
  assert.equal(w.last(home, b)?.followUp?.state, 'cancelled');
  await w.finish(home, 'A 完成');
  assert.equal(starts(w, '问题 B'), 0);
  w.manager.dispose();
});

test('不管第几次重试、排没排过队，存档都落在最初编号下', async () => {
  let refuse = true, w = await boot(undefined, { ...split, writeRecords: raw => { if (refuse && raw.includes('"plans"')) throw Error('未保存'); } });
  await w.send(home, { text: '主任务' });
  const routed = await w.send(home, { text: '独立整理' });
  refuse = false;
  await retry(w, routed);
  assert.deepEqual(JSON.parse(w.saved().records!).plans.map((p: { input: string }) => p.input), [textInputId(home, routed.requestId)]);
  w.manager.dispose();
  w = await boot();
  await w.send(home, { text: '任务 A' });
  const queued = await w.send(home, { text: '问题 B' });
  await retry(w, queued);
  await stop(w);
  await w.send(home, { text: '任务 C' });
  await w.send(home, { ...retryRequest(queued, w.panelRun(home)), requestId: attemptId(queued.requestId, 2), retry: { of: queued.requestId, attempt: 2 } });
  await w.finish(home, 'C 完成');
  assert.equal(starts(w, '问题 B'), 1);
  assert.equal((await w.records()).find(t => t.goal === '问题 B')!.id, taskRecordId(home, textInputId(home, queued.requestId)));
  w.manager.dispose();
});

test('追问没存进队列，重试时换了网页也不入队', async () => {
  let fail = true;
  const w = await boot(undefined, { ...chat, saveFollowUps: async () => { if (fail) throw Error('未保存'); } });
  await w.send(home, { text: '任务 A' });
  const b = await w.send(home, { text: '问题 B', context: page() });
  fail = false;
  const bad = await w.send(home, { ...retryRequest(b, w.panelRun(home)), context: page({ url: 'https://b.invalid/' }) });
  assert.equal(status(w, bad), 'rejected');
  assert(!w.saved().followUps?.rows.length);
  const good = await w.send(home, { ...retryRequest(bad, w.panelRun(home)), context: page() });
  assert.equal(status(w, good), 'queued');
  w.manager.dispose();
});

test('首次没保存的提问，重试时换了网页或选文就不执行', async () => {
  for (const changed of [page({ url: 'https://b.invalid/' }), page({ selection: { text: '第二段' } }), undefined]) {
    let refuse = true;
    const w = await boot(undefined, { ...chat, persistAccepted: () => { if (refuse) throw Error('未保存'); } });
    const q = await w.send(home, { text: '解释这段', context: page() });
    refuse = false;
    const bad = await w.send(home, { ...retryRequest(q, w.panelRun(home)), context: changed });
    assert.equal(status(w, bad), 'rejected');
    assert.equal(starts(w, '解释这段'), 0);
    const good = await w.send(home, { ...retryRequest(bad, w.panelRun(home)), context: page({ tabId: 9, documentId: 'doc-9', title: '改名' }) });
    assert.equal(status(w, good), 'accepted');
    assert.equal(starts(w, '解释这段'), 1);
    w.manager.dispose();
  }
});

test('随整轮停止或仍在排队的提问，重建后也认得原来的网页和选文', async () => {
  let w = await boot();
  const b = await stoppedWithParent(w, { context: page() });
  w = await reboot(w);
  const bad = await w.send(home, { ...retryRequest(b, w.panelRun(home)), context: page({ selection: { text: '第二段' } }) });
  assert.equal(status(w, bad), 'rejected');
  assert.equal(starts(w, '问题 B'), 0);
  assert.equal(status(w, await retry(w, { ...b, retry: bad.retry })), 'accepted');
  assert.equal(starts(w, '问题 B'), 1);
  const c = await w.send(home, { text: '问题 C', context: page() });
  const swapped = await w.send(home, { ...retryRequest(c, w.panelRun(home)), context: page({ url: 'https://b.invalid/' }) });
  assert.equal(status(w, swapped), 'rejected');
  assert.equal(w.saved().followUps!.rows.find(r => r.root === c.requestId)!.request!.context!.url, 'https://a.invalid/');
  assert.doesNotMatch(JSON.stringify(w.saved().followUps!.rows.find(r => r.root === b.requestId)), /第一段|a\.invalid/);
  w.manager.dispose();
});

test('旧版按重试编号存下的成功记录，同编号换正文被拒，原正文认得出，同文新问照常', async () => {
  let w = await boot();
  const q = await w.send(home, { text: '历史原文' });
  await w.finish(home, '答');
  const saved = w.saved();
  w.manager.dispose();
  const old = JSON.parse(saved.records!);
  old.tasks[0].id = taskRecordId(home, textInputId(home, attemptId(q.requestId, 1)));
  saved.records = JSON.stringify(old);
  w = await boot(saved, split);
  await w.send(home, { text: '另一件正在做', source: 'voice' });
  const changed = await w.send(home, { ...q, text: '换成另一段' });
  assert.equal(status(w, changed), 'rejected');
  assert.equal(starts(w, '换成另一段'), 0);
  const late = await w.send(home, { ...retryRequest(q, w.panelRun(home)) });
  assert.equal(status(w, late), 'accepted');
  assert.equal(w.queue.list().length, 0);
  const fresh = await w.send(home, { text: '历史原文' });
  assert.equal(status(w, fresh), 'accepted');
  assert.equal(starts(w, '历史原文'), 1);
  w.manager.dispose();
});

test('更早版本没有内容指纹的记录，重建后迟到的原消息也不再执行', async () => {
  let w = await boot();
  const q = await w.send(home, { text: '更早的提问' });
  await w.finish(home, '答');
  const saved = w.saved();
  w.manager.dispose();
  const old = JSON.parse(saved.records!);
  delete old.tasks[0].inputHash;
  saved.records = JSON.stringify(old);
  w = await boot(saved);
  await w.send(home, q);
  assert.equal(status(w, q), 'accepted');
  assert.equal(starts(w, '更早的提问'), 0);
  w.manager.dispose();
});

for (const broken of ['任务记录', '追问记录'] as const) test('停止时' + broken + '没写成，重试不答还在做，重建后仍是已停止', async () => {
  let fail = false;
  const hooks: Hooks = { ...chat, writeRecords: () => { if (fail && broken === '任务记录') throw Error('写入失败'); },
    saveFollowUps: async () => { if (fail && broken === '追问记录') throw Error('写入失败'); } };
  let w = await boot(undefined, hooks);
  const a = await w.send(home, { text: '任务 A' });
  await w.send(home, { text: '问题 B' });
  fail = true;
  await stop(w).catch(() => {});
  fail = false;
  const one = await retry(w, a);
  assert.equal(status(w, one), 'rejected');
  w = await reboot(w, hooks);
  assert.equal(status(w, await retry(w, one)), 'rejected');
  assert.equal(starts(w, '任务 A'), 0);
  w.manager.dispose();
});

function random(seed: number): () => number {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

for (let seed = 1; seed <= 40; seed += 1) test('随机停止、取消、重试、迟到和重建，每个提问最多执行一次 #' + seed, async () => {
  const next = random(seed), pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
  let broken = false, count = 0;
  const hooks: Hooks = {
    route: text => [{ action: seed % 2 ? 'chat' : 'start', text }],
    persistAccepted: () => { if (broken) throw Error('未保存'); },
    saveFollowUps: async () => { if (broken) throw Error('未保存'); },
  };
  const total = new Map<string, number>(), dead = new Set<string>(), log: string[] = [];
  const asks: TaskActionRequest[][] = [];
  let w = await boot(undefined, hooks);
  const seen = new Map<string, number>();
  const tally = () => { for (const a of asks) { const t = a[0]!.text!; const n = starts(w, t); total.set(t, (total.get(t) ?? 0) + n - (seen.get(t) ?? 0)); seen.set(t, n); } };
  for (let i = 0; i < 28; i += 1) {
    const op = pick(['ask', 'ask', 'retry', 'retry', 'retry', 'late', 'late', 'stop', 'cancel', 'finish', 'finish', 'reboot', 'disk']);
    if (op === 'ask') asks.push([await w.send(home, { text: '提问' + (count += 1) })]);
    else if (op === 'disk') broken = !broken;
    else if (op === 'stop') await stop(w).catch(() => {});
    else if (op === 'finish') { for (const [id, s] of w.sessions) if (s.streaming) await w.finish(id, '答'); }
    else if (op === 'reboot') { tally(); w = await reboot(w, hooks); seen.clear(); }
    else if (op === 'cancel') {
      const row = pick(w.saved().followUps?.rows.filter(r => r.state === 'waiting') ?? []);
      if (row) { await cancelOne(w, row.root); if (w.saved().followUps!.rows.find(r => r.root === row.root)!.state === 'cancelled') dead.add(asks.find(a => a[0]!.requestId === row.root)![0]!.text!); }
    }
    else if (asks.length) {
      const line = pick(asks);
      if (op === 'late') await w.send(home, pick(line));
      else line.push(await retry(w, line.at(-1)!));
    }
    tally();
    log.push(op);
    for (const [text, n] of total) assert(n <= 1, text + ' 执行了 ' + n + ' 次：' + log.join(' → '));
    for (const text of dead) assert.equal(total.get(text) ?? 0, 0, text + ' 取消后又执行：' + log.join(' → '));
  }
  broken = false;
  const lines = asks.filter(a => a.length > 1);
  for (const line of lines) await w.send(home, line.at(-1)!);
  const live = lines.map(line => status(w, line.at(-1)!));
  tally();
  w = await reboot(w, hooks);
  seen.clear();
  for (const line of lines) await w.send(home, line.at(-1)!);
  lines.forEach((line, i) => {
    const after = status(w, line.at(-1)!);
    if (live[i] === 'accepted') assert.equal(after, 'accepted', line[0]!.text + ' 重建前后答复不一致：' + log.join(' → '));
    if (after === 'accepted' && (total.get(line[0]!.text!) ?? 0) === 1) assert.notEqual(live[i], 'queued');
  });
  tally();
  for (const [text, n] of total) assert(n <= 1, text + ' 重建后又执行：' + log.join(' → '));
  w.manager.dispose();
});
