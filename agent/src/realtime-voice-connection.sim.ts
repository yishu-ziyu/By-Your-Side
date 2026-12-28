import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MODEL, RealtimeVoiceConnection } from './realtime-voice-connection.js';

type Event = Record<string, unknown>;

const AUDIO = Buffer.alloc(2 * 24_000 * 2).toString('base64');

function setup(t: TestContext, plan?: "normal" | "omit-asr") {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const provider: Event[] = [];
  const client: Event[] = [];
  const listeners = new Map<string, (data: string) => void>();
  let finishRead: (value: unknown) => void = () => {};
  const socket = {
    readyState: 1,
    on(event: string, listener: (data: string) => void) { listeners.set(event, listener); },
    send(data: string) { provider.push(JSON.parse(data)); },
    close() {},
  };
  const connection = new RealtimeVoiceConnection({
    key: 'sim',
    ...(plan ? {model: 'stepaudio-2.5-realtime' as const} : {}),
    connect: () => socket as never,
    send: event => client.push(event),
    tools: {
      browser_request: async () => ({ ok: true }),
      read_page: () => new Promise(resolve => { finishRead = resolve; }),
      task_status: async () => ({ ok: true }),
    },
  });
  const server = (event: Event) => listeners.get('message')!(JSON.stringify(event));

  connection.start();
  server({ type: 'session.created', session: { model: plan?'stepaudio-2.5-realtime':MODEL } });
  const session = {...provider.find(e => e.type === 'session.update')!.session as Event};
  if (plan === 'omit-asr') delete session.input_audio_transcription;
  server({ type: 'session.updated', session });

  return {
    connection,
    server,
    sentSince: (from: number) => provider.slice(from).map(e => e.type === 'conversation.item.create' ? `item:${String((e.item as Event).type)}` : String(e.type)),
    providerCount: () => provider.length,
    noticeItem: (text: string) => provider.find(e => e.type === 'conversation.item.create' && JSON.stringify(e.item).includes(text))?.item as Event | undefined,
    statuses: () => client.filter(e=>e.type === "status"),
    clientErrors: () => client.filter(e => e.type === 'error' || e.type === 'closed'),
    clientAudio: (responseId: string) => client.filter(e => e.type === 'audio' && e.responseId === responseId).length,
    finishRead: async (value: unknown) => { finishRead(value); await new Promise(resolve => setImmediate(resolve)); },
  };
}

function askAndReply(sim: ReturnType<typeof setup>, done: boolean) {
  sim.server({ type: 'input_audio_buffer.speech_started', item_id: 'u1' });
  sim.server({ type: 'input_audio_buffer.speech_stopped', item_id: 'u1' });
  sim.server({ type: 'response.created', response: { id: 'r1' } });
  sim.server({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '这个页面写了什么' });
  sim.server({ type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'c1', name: 'read_page', arguments: '{}' });
  sim.server({ type: 'response.audio.delta', response_id: 'r1', delta: AUDIO });

  if (done) sim.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
}

function notifyAndAccept(sim: ReturnType<typeof setup>, text: string) {
  sim.connection.notifyTask(text);
  const item = sim.noticeItem(text);

  assert.ok(item, '任务通知没有发给语音服务');
  sim.server({ type: 'conversation.item.created', item });
}

test('生成已结束、声音还在播时停声：工具回来不续答，之后的任务通知照常念，通话不断', async t => {
  const sim = setup(t);

  askAndReply(sim, true);
  sim.connection.handle({ type: 'stop_speech' });
  const stopped = sim.providerCount();

  await sim.finishRead({ ok: true, title: '订单', text: '已付款' });
  assert.ok(!sim.sentSince(stopped).includes('response.create'), '被停的这一轮又请求了回答');

  t.mock.timers.tick(120_000);
  assert.deepEqual(sim.clientErrors(), [], '停声后通话被判死');

  const before = sim.providerCount();

  notifyAndAccept(sim, '机票已经订好');
  assert.deepEqual(sim.sentSince(before), ['item:message', 'response.create']);
});

test('回答还在生成时停声：它发起的工具回来后不续答', async t => {
  const sim = setup(t);

  askAndReply(sim, false);
  sim.connection.handle({ type: 'stop_speech' });
  sim.server({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  const stopped = sim.providerCount();

  await sim.finishRead({ ok: true, title: '订单', text: '已付款' });
  assert.deepEqual(sim.sentSince(stopped), ['item:function_call_output'], '被停的这一轮又请求了回答');

  const before = sim.providerCount();

  notifyAndAccept(sim, '机票已经订好');
  assert.deepEqual(sim.sentSince(before), ['item:message', 'response.create']);
});

test('已请求回答、还没开始时停声：迟到的那次被取消且不出声，之后的任务通知照常念', async t => {
  const sim = setup(t);

  askAndReply(sim, true);
  await sim.finishRead({ ok: true, title: '订单', text: '已付款' });
  assert.deepEqual(sim.sentSince(0).slice(-2), ['item:function_call_output', 'response.create']);
  sim.connection.handle({ type: 'stop_speech' });
  const stopped = sim.providerCount();

  sim.server({ type: 'response.created', response: { id: 'r2' } });
  sim.server({ type: 'response.audio.delta', response_id: 'r2', delta: AUDIO });
  sim.server({ type: 'response.done', response: { id: 'r2', status: 'cancelled' } });
  assert.deepEqual(sim.sentSince(stopped), ['response.cancel']);
  assert.equal(sim.clientAudio('r2'), 0, '被拦的回答出声了');

  const before = sim.providerCount();

  notifyAndAccept(sim, '机票已经订好');
  assert.deepEqual(sim.sentSince(before), ['item:message', 'response.create']);
});

test("新一轮开口后，上一轮等转写的回答不能在超时后播出", t => {
  const sim = setup(t);
  const conn = sim.connection as unknown as { options: { holdForTranscript: () => boolean }; held: {id:string} | null };
  conn.options.holdForTranscript = () => true;
  sim.server({ type: 'input_audio_buffer.speech_started', item_id: 'u1' });
  sim.server({ type: 'input_audio_buffer.speech_stopped', item_id: 'u1' });
  sim.server({ type: 'response.created', response: { id: 'r1' } });
  assert.equal(conn.held?.id, 'r1');
  sim.server({ type: 'response.audio.delta', response_id: 'r1', delta: AUDIO });
  sim.server({ type: 'input_audio_buffer.speech_started', item_id: 'u2' });
  assert.equal(conn.held, null);
  t.mock.timers.tick(5000);
  assert.equal(sim.clientAudio('r1'), 0);
});

test("套餐语音未确认转写配置时拒绝就绪", t=>{
  const sim=setup(t,"omit-asr");
  assert.match(JSON.stringify(sim.clientErrors()),/转写/);
});

test("改口后按明确的输入编号接收第二句回复", t=>{
  const sim=setup(t,"normal");
  for(const item_id of ["one","two"]) {
    sim.server({type:"input_audio_buffer.speech_started",item_id});
    sim.server({type:"input_audio_buffer.speech_stopped",item_id});
  }
  const start=sim.providerCount();
  sim.server({type:"response.created",response:{id:"new",input_item_id:"two"}});
  assert.ok(!sim.sentSince(start).includes("response.cancel"));
});

test("打断后两句都说完才收到旧回复，不能把它播给用户或占用新回复", t=>{
  const sim=setup(t,"normal");
  for(const item_id of ["one","two"]) {
    sim.server({type:"input_audio_buffer.speech_started",item_id});
    sim.server({type:"input_audio_buffer.speech_stopped",item_id});
  }
  const start=sim.providerCount();
  sim.server({type:"response.created",response:{id:"late"}});
  assert.ok(sim.sentSince(start).includes("response.cancel"));
  sim.server({type:"response.done",response:{id:"late",status:"cancelled"}});
  const beforeCurrent=sim.providerCount();
  sim.server({type:"response.created",response:{id:"current"}});
  assert.ok(!sim.sentSince(beforeCurrent).includes("response.cancel"));
});

test("两句话只等到一条无法归属的回复，提醒重说，不让旧超时关闭通话", t=>{
  const sim=setup(t,"normal");
  for(const item_id of ["one","two"]) {
    sim.server({type:"input_audio_buffer.speech_started",item_id});
    sim.server({type:"input_audio_buffer.speech_stopped",item_id});
  }
  sim.server({type:"response.created",response:{id:"only"}});
  sim.server({type:"response.audio.delta",response_id:"only",delta:AUDIO});
  sim.server({type:"response.done",response:{id:"only",status:"cancelled"}});
  t.mock.timers.tick(21000);
  assert.equal(sim.clientAudio("only"), 0);
  assert.deepEqual(sim.clientErrors(),[]);
  assert.ok(sim.statuses().some(e=>String(e.text).includes('回复来源')));
  sim.server({type:"input_audio_buffer.speech_started",item_id:"three"});
  sim.server({type:"input_audio_buffer.speech_stopped",item_id:"three"});
  const start = sim.providerCount();
  sim.server({type:"response.created",response:{id:"very-late"}});
  assert.ok(sim.sentSince(start).includes("response.cancel"));
  sim.server({type:"response.done",response:{id:"very-late",status:"cancelled"}});
  const next = sim.providerCount();
  sim.server({type:"response.created",response:{id:"third"}});
  assert.ok(!sim.sentSince(next).includes("response.cancel"));
});

test("通知等待生成时停声，不会把同一条再放回播放队列", t=>{
  const sim=setup(t);
  notifyAndAccept(sim,"完成了第一件");
  sim.connection.handle({type:"stop_speech"});
  sim.server({type:"response.created",response:{id:"late"}});
  const n=sim.providerCount();
  sim.server({type:"response.done",response:{id:"late",status:"cancelled"}});
  t.mock.timers.tick(1000);
  assert.ok(!sim.sentSince(n).includes("item:message"));
});
