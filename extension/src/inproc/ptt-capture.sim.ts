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
    const runtime = { id: 'own', onMessage: { addListener: (fn: typeof receive) => { receive = fn; } } };
    const declarativeNetRequest = {
      RuleActionType: {}, HeaderOperation: {}, ResourceType: {},
      updateSessionRules: async () => { opens++; throw new Error('unexpected connection'); },
    };
    for (const [key, value] of Object.entries({ chrome: { runtime, declarativeNetRequest, storage: { local: { get: () => stored } } }, AudioContext: UnwantedDevice, WebSocket: UnwantedDevice })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
    }
    installPushToTalk();
    const start = send('start');
    await send(phase);
    resolveSettings({ dictation_config: { provider }, ['dictation_key:' + provider]: 'fixture' });
    const result = await start;
    assert.equal(opens, 0);
    assert.ok(!result.ok && result.reason === 'cancelled');
  });
}
