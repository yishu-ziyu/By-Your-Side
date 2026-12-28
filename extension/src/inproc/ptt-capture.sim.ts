import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installPushToTalk } from './ptt-capture.js';
import { POINT_DICTATION_TARGET, type PointDictationCommand, type PointDictationReply } from '../shared/ptt.js';

for (const provider of ['stepfun', 'stepfun-realtime']) for (const phase of ['stop', 'cancel'] as const) {
  test(provider + ' 读取听写配置期间 ' + phase + ' 后不再启动录音或连接', async t => {
    let receive: (command: PointDictationCommand, sender: { id: string }, respond: (value: PointDictationReply) => void) => void;
    const send = (phase: PointDictationCommand['phase']) => new Promise<PointDictationReply>(respond => receive({ target: POINT_DICTATION_TARGET, id: 'point', phase }, { id: 'own' }, respond));
    let opens = 0;
    class UnwantedDevice { constructor() { opens++; throw new Error('unexpected device'); } }
    let resolveSettings!: (settings: Record<string, unknown>) => void;
    const stored = new Promise<Record<string, unknown>>(resolve => { resolveSettings = resolve; });
    let requested = false;
    const runtime = {
      id: 'own',
      onMessage: { addListener: (fn: typeof receive) => { receive = fn; } },
      connect: () => ({
        onMessage: { addListener: (fn: (result: unknown) => void) => { requested = true; void stored.then(fn); } },
        onDisconnect: { addListener() {} }, disconnect() {},
      }),
    };
    for (const [key, value] of Object.entries({ chrome: { runtime }, AudioContext: UnwantedDevice, WebSocket: UnwantedDevice })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
    }
    installPushToTalk();
    const start = send('start');
    assert.ok(requested, '录音页必须先向后台请求配置');
    await send(phase);
    resolveSettings({ provider, key: 'fixture', nonce: 'fixture' });
    const result = await start;
    assert.equal(opens, 0);
    assert.ok(!result.ok && result.reason === 'cancelled');
  });
}

test("识别设备已经开始初始化，立即停止会等启动完成并收回文字", async t => {
  let receive!: (command: PointDictationCommand, sender: { id: string }, respond: (value: PointDictationReply) => void) => void;
  const send = (phase: PointDictationCommand["phase"]) => new Promise<PointDictationReply>(respond => receive({target:POINT_DICTATION_TARGET,id:"s",phase},{id:"own"},respond));
  let ready!: () => void;
  const starting = new Promise<void>(resolve => { ready = resolve; });
  let finishOpening!: () => void;
  class Recognition {
    onstart!: () => void;
    onresult!: (event:unknown) => void;
    onend!: () => void;
    start() { finishOpening = () => this.onstart(); ready(); }
    stop() { this.onresult({results:[[{transcript:"简短输入"}]]}); this.onend(); }
    abort() {}
  }
  const runtime = { id:"own", onMessage:{addListener:(fn:typeof receive)=>{receive=fn;}}, connect:()=>({
    onMessage:{addListener:(fn:(v:unknown)=>void)=>queueMicrotask(()=>fn({provider:"chrome"}))},onDisconnect:{addListener(){}},disconnect(){},
  }) };
  for (const [key,value] of Object.entries({chrome:{runtime},window:{SpeechRecognition:Recognition}})) {
    const before = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(before) Object.defineProperty(globalThis,key,before); else Reflect.deleteProperty(globalThis,key);});
  }
  installPushToTalk();
  const start = send("start");
  await starting;
  const stop = send("stop");
  finishOpening();
  assert.ok((await start).ok);
  assert.deepEqual(await stop,{ok:true,text:"简短输入"});
});
