import assert from "node:assert/strict";
import { test } from "node:test";
import { RealtimeVoiceConnection } from "../../../agent/src/realtime-voice-connection.js";
import { GPT_LIVE_MODEL } from "../../../shared/voice.js";
import { openRealtimeDictation } from "../shared/dictation-realtime.js";
import { createDictation, type DictationSocket } from "./ptt-dictation.js";
import { resolveVoiceModel } from "./shared.js";
import { BrowserSocket } from "./voice/browser-socket.js";

// WHY: written out, not imported: StepFun's announcement is the source of these ids, not our own constant.
const RELEASED = "stepaudio-3-realtime";
const RETIRED = "stepaudio-3-realtime-preview";
const PLAN = "stepaudio-2.5-realtime";

class FakeSocket {
  static readonly OPEN = 1;
  static opened: FakeSocket[] = [];
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.opened.push(this); }
  private readonly listeners: Array<[string, (event: object) => void]> = [];
  addEventListener(type: string, listener: (event: object) => void): void { this.listeners.push([type, listener]); }
  fire(type: string, event: object): void { for (const [name, listener] of this.listeners) if (name === type) listener(event); }
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  closed = false;
  close(): void { this.closed = true; }
}

async function offline<T>(run: (rules: chrome.declarativeNetRequest.Rule[]) => Promise<T> | T): Promise<T> {
  const original = { WebSocket: globalThis.WebSocket, chrome: globalThis.chrome };
  const rules: chrome.declarativeNetRequest.Rule[] = [];
  FakeSocket.opened = [];
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    chrome: {
      runtime: { id: "sim" },
      declarativeNetRequest: {
        RuleActionType: { MODIFY_HEADERS: "modifyHeaders" }, HeaderOperation: { SET: "set" }, ResourceType: { WEBSOCKET: "websocket" },
        updateSessionRules: async (change: { addRules?: chrome.declarativeNetRequest.Rule[] }) => { rules.push(...change.addRules ?? []); },
      },
    },
  });

  try { return await run(rules); } finally { Object.assign(globalThis, original); }
}

const requested = (url: string) => {
  const { origin, pathname, searchParams } = new URL(url);

  return { channel: origin + pathname, model: searchParams.get("model") };
};

const PAY_AS_YOU_GO = "wss://api.stepfun.com/v1/realtime";

test("a saved preview choice, or none, means the released model; other choices stay as they were", () => {
  assert.equal(resolveVoiceModel(RETIRED), RELEASED);
  assert.equal(resolveVoiceModel(RELEASED), RELEASED);
  assert.equal(resolveVoiceModel(undefined), RELEASED);
  assert.equal(resolveVoiceModel(PLAN), PLAN);
  assert.equal(resolveVoiceModel(GPT_LIVE_MODEL), GPT_LIVE_MODEL);
  assert.throws(() => resolveVoiceModel("something-else"));
});

test("a voice call with a saved preview choice asks for the released model and accepts its session", () => offline(() => {
  const model = resolveVoiceModel(RETIRED);
  assert.notEqual(model, GPT_LIVE_MODEL);
  new BrowserSocket(model as ConstructorParameters<typeof BrowserSocket>[0]);
  new BrowserSocket();
  new BrowserSocket(PLAN);
  assert.deepEqual(FakeSocket.opened.map((socket) => requested(socket.url)), [
    { channel: PAY_AS_YOU_GO, model: RELEASED },
    { channel: PAY_AS_YOU_GO, model: RELEASED },
    { channel: "wss://api.stepfun.com/step_plan/v1/realtime", model: PLAN },
  ]);

  const events: Array<Record<string, unknown>> = [];
  const provider: Array<Record<string, unknown>> = [];
  let receive: (data: string) => void = () => {};
  const socket = {
    readyState: 1, close() {},
    on(event: string, listener: (data: string) => void) { if (event === "message") receive = listener; },
    send(data: string) { provider.push(JSON.parse(data) as Record<string, unknown>); },
  };
  const connection = new RealtimeVoiceConnection({
    key: "sim", model, connect: () => socket as never, send: (event) => { events.push(event); },
    tools: { browser_request: async () => ({ ok: true }), read_page: async () => ({ ok: true }), task_status: async () => ({ ok: true }) },
  });

  try {
    connection.start();
    receive(JSON.stringify({ type: "session.created", session: { model: RELEASED } }));
    receive(JSON.stringify({ type: "session.updated", session: provider.find((event) => event.type === "session.update")?.session }));
    assert.deepEqual(events.filter((event) => event.type === "ready" || event.type === "error"), [{ type: "ready", model: RELEASED }]);
  } finally { connection.handle({ type: "stop" }); }
}));

test("the voice service is busy while connecting: the retry survives the first connection closing", () => offline(() => {
  const events: Array<Record<string, unknown>> = [];
  const connection = new RealtimeVoiceConnection({
    key: "sim", model: RELEASED, connect: () => new BrowserSocket() as never, send: (event) => { events.push(event); },
    tools: { browser_request: async () => ({ ok: true }), read_page: async () => ({ ok: true }), task_status: async () => ({ ok: true }) },
  });

  try {
    connection.start();
    const say = (socket: FakeSocket | undefined, event: object) => socket?.fire("message", { data: JSON.stringify(event) });
    const [first] = FakeSocket.opened;
    say(first, { type: "error", error: { message: "server overloaded" } });
    const second = FakeSocket.opened[1];
    assert.ok(first?.closed && second, "旧连接要关掉，新连接要开");
    first.fire("error", {});
    first.fire("close", { code: 1011, reason: "overloaded" });
    say(first, { type: "error", error: { message: "late" } });
    assert.ok(!second.closed && FakeSocket.opened.length === 2);

    say(second, { type: "session.created", session: { model: RELEASED } });
    say(second, { type: "session.updated", session: second.sent.find((event) => event.type === "session.update")?.session });
    assert.deepEqual(events.filter((event) => ["ready", "error", "closed"].includes(String(event.type))), [{ type: "ready", model: RELEASED }]);
  } finally { connection.handle({ type: "stop" }); }
}));

test("holding the key to talk asks for the released model on the same channel", () => {
  const urls: string[] = [];
  const dictation = createDictation({ open: (url) => {
    urls.push(url);

    return { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null } satisfies DictationSocket;
  } });
  dictation.start();
  dictation.cancel();
  assert.deepEqual(urls.map(requested), [{ channel: PAY_AS_YOU_GO, model: RELEASED }]);
});

test("live dictation asks for the released model, signs that exact address and turns speech into text", () => offline(async (rules) => {
  const opening = openRealtimeDictation("sim", new AbortController().signal, () => {}, () => {});
  await new Promise((done) => setImmediate(done));
  const [socket] = FakeSocket.opened;
  assert.ok(socket);
  assert.deepEqual(requested(socket.url), { channel: PAY_AS_YOU_GO, model: RELEASED });
  assert.match(socket.url, new RegExp(rules[0]?.condition.regexFilter ?? "no rule"));

  const server = (event: object) => socket.onmessage?.({ data: JSON.stringify(event) });
  server({ type: "session.created", session: { model: RELEASED } });
  server({ type: "session.updated", session: { model: RELEASED, modalities: ["text", "audio"], input_audio_format: "pcm16", turn_detection: null } });
  const dictation = await opening;
  const text = dictation.finish();
  server({ type: "conversation.item.input_audio_transcription.completed", transcript: "今天天气很好" });
  assert.equal(await text, "今天天气很好");
}));
