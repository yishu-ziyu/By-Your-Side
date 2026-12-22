const WEIGHTS = { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5 };
const FIELDS = Object.keys(WEIGHTS);
const BACKGROUND = new Set(['browse_habits', 'reading_kind', 'reading_answer', 'reading_repair', 'nudge', 'prompt_warm', 'page_point']);
const OLD_HABIT_INPUT = 8000;
const TOKENS_PER_CHAR = 0.3;
const SETTLE_MS = 2 * 60_000;

const timeOf = event => Date.parse(event.time ?? '');
const pick = usage => Object.fromEntries(FIELDS.map(field => [field, usage[field] ?? 0]));
const inputOf = usage => usage.input + usage.cacheRead + usage.cacheWrite;
const weigh = usage => FIELDS.reduce((sum, field) => sum + usage[field] * WEIGHTS[field], 0);

function legacyCall(event, models) {
  const data = event.data ?? {};
  const known = data.usage && inputOf(pick(data.usage)) > 0 ? pick(data.usage) : null;
  const base = { time: timeOf(event), session: event.sessionId, runId: event.runId, usage: known, model: data.model ?? '' };
  if (event.type === 'turn_end') return { ...base, job: 'main', model: models.get(`${event.runId}:${event.turn}`) ?? '' };
  if (event.type === 'page_translation_request' && data.phase === 'model') return { ...base, job: 'page_translation' };
  if (event.type !== 'side_call') return null;
  // WHY: records before the job field shared one label; only the browsing job ever sent this much at once.
  const job = data.job ?? (data.purpose === 'memory' && known && inputOf(known) > OLD_HABIT_INPUT ? 'browse_habits' : data.purpose);
  return { ...base, job };
}

export function callsOf(events) {
  const models = new Map();
  const since = new Map();
  for (const event of events) {
    const message = event.type === 'message_end' ? event.data?.message : null;
    if (message?.role === 'assistant') models.set(`${event.runId}:${event.turn}`, `${message.provider}/${message.model}`);
    if (event.type === 'model_call') since.set(event.sessionId, Math.min(since.get(event.sessionId) ?? Infinity, timeOf(event) - (event.data?.ms ?? 0)));
  }
  return events.flatMap(event => {
    if (event.type === 'model_call') {
      const { job, model, usage, inputChars, outcome } = event.data;
      return [{ cut: outcome !== 'ok', time: timeOf(event), session: event.sessionId, runId: event.runId, job, model, usage: usage ? pick(usage) : null, inputChars }];
    }
    if (timeOf(event) >= (since.get(event.sessionId) ?? Infinity)) return [];
    const call = legacyCall(event, models);
    return call ? [call] : [];
  });
}

export function runsOf(events) {
  const runs = new Map();
  for (const event of events) {
    if (event.type === 'run_start' && !runs.has(event.runId)) runs.set(event.runId, { check: null, stop: null, start: timeOf(event), end: Infinity });
    const run = runs.get(event.runId);
    if (!run) continue;
    if (event.type === 'agent_settled') run.end = timeOf(event);
    if (event.type === 'agent_start') run.end = Infinity;
    if (event.type === 'goal_check' && event.data?.status) run.check = event.data.status;
    if (event.type === 'message_end' && event.data?.message?.role === 'assistant') run.stop = event.data.message.stopReason;
  }
  return runs;
}

const during = (run, time) => !!run && time >= run.start && time <= run.end + SETTLE_MS;
const finished = run => run.check === null ? run.stop === 'stop' : run.check === 'done';

export function costOf(events) {
  const runs = runsOf(events);
  const jobs = new Map();
  const totals = { task: 0, background: 0, estimated: 0 };
  let unknown = 0, partial = 0;
  for (const call of callsOf(events)) {
    const background = BACKGROUND.has(call.job) || !during(runs.get(call.runId), call.time);
    const key = `${call.job}|${call.model}`;
    const row = jobs.get(key) ?? { job: call.job, model: call.model, calls: 0, unknown: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0 };
    row.calls += 1;
    if (call.usage) {
      for (const field of FIELDS) row[field] += call.usage[field];
      if (call.cut) partial += 1;
      row.cost += weigh(call.usage);
      totals[background ? 'background' : 'task'] += weigh(call.usage);
    } else {
      row.unknown += 1;
      unknown += 1;
      totals.estimated += (call.inputChars ?? 0) * TOKENS_PER_CHAR;
    }
    jobs.set(key, row);
  }
  const days = new Set(events.filter(event => event.time).map(event => new Date(event.time).toLocaleDateString('sv'))).size;
  const done = [...runs.values()].filter(finished).length;
  return { runs: runs.size, done, days, unknown, partial, ...totals, perDone: done ? totals.task / done : null, backgroundPerDay: days ? totals.background / days : 0, jobs: [...jobs.values()].sort((a, b) => b.cost - a.cost) };
}

export function printCost(events) {
  const cost = costOf(events);
  if (!cost.jobs.length) { console.log('这段时间没有模型调用。'); return; }
  const total = cost.task + cost.background;
  const n = value => Math.round(value).toLocaleString('en-US');
  console.table(cost.jobs.map(row => ({ 用途: row.job, 模型: row.model, 次数: row.calls, 没记到用量: row.unknown, 新输入: n(row.input), 缓存输入: n(row.cacheRead), 输出: n(row.output), 折算: n(row.cost), 占比: `${(100 * row.cost / Math.max(1, total)).toFixed(1)}%` })));
  console.log(`任务 ${cost.runs} 次，完成 ${cost.done} 次（最后一次核对为 done；没有核对的，看回答是否正常结束）。`);
  console.log(`每次完成任务折算 ${cost.perDone === null ? '-' : n(cost.perDone)}；与任务无关的花费每天折算 ${n(cost.backgroundPerDay)}（${cost.days} 天）。`);
  console.log(`折算：新输入 ×1、缓存输入 ×0.1、写缓存 ×1.25、输出 ×5，不是真实价格，也不能跨模型换成钱。`);
  if (cost.unknown) console.log(`有 ${cost.unknown} 次没拿到用量（多为中途取消），没算进上面；按字数粗估输入约 ${n(cost.estimated)}（中文多时偏低）。实时语音不在这里。`);
  if (cost.partial) console.log(`另有 ${cost.partial} 次中途结束但报了用量，输出可能少记。`);
}
