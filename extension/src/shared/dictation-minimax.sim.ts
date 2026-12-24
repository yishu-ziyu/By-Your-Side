import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { chooseMiniMaxDictation, DICTATION_CONFIG_KEY, readDictationSettings, readMiniMaxConnection } from "./dictation-config.js";
import { withModelSettings } from "./connections.js";
import { dictationWav, transcribeDictation } from "./dictation-service.js";

const PLAN_KEY = "sk-cp-fixture-not-real";
const chosen = { [DICTATION_CONFIG_KEY]: { provider: "minimax-cn", keySource: "own" } };
const connected = (key: string, provider = "minimax-cn") => ({ [`inproc_cred:${provider}`]: { type: "api_key", key } });
let stored: Record<string, unknown> = {};
let lastLock: Promise<unknown> = Promise.resolve();
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "sim", locks: { request: (_name: string, run: () => Promise<unknown>) => (lastLock = lastLock.then(run)) } } });

beforeEach(() => {
  stored = {};
  Object.assign(globalThis, { chrome: { storage: { local: { set: async (values: Record<string, unknown>) => { Object.assign(stored, values); }, get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in stored).map((key) => [key, stored[key]])) } } } });
});

test("the connected plan key is used as it is now, without a second copy", async () => {
  stored = { ...chosen, ...connected(PLAN_KEY) };
  assert.equal((await readDictationSettings()).key, PLAN_KEY);
  stored = { ...stored, ...connected(`${PLAN_KEY}-renewed`) };
  assert.equal((await readDictationSettings()).key, `${PLAN_KEY}-renewed`);
});

test("a pay-as-you-go key and the international connection are never taken for a plan", async () => {
  stored = { ...chosen, ...connected("sk-api-fixture-not-real") };
  assert.deepEqual(await readMiniMaxConnection(), { state: "not_plan", key: "" });
  assert.equal((await readDictationSettings()).key, "");
  stored = { ...chosen, ...connected(PLAN_KEY, "minimax") };
  assert.deepEqual(await readMiniMaxConnection(), { state: "missing", key: "" });
  assert.equal((await readDictationSettings()).key, "");
});

test("losing the connection keeps the choice, and connecting alone chooses nothing", async () => {
  stored = { ...chosen, "dictation_key:siliconflow": "fixture-other" };
  assert.deepEqual(await readDictationSettings(), { provider: "minimax-cn", keySource: "own", key: "" });
  stored = connected(PLAN_KEY);
  assert.equal((await readDictationSettings()).provider, "chrome");
  stored = { ...stored, [DICTATION_CONFIG_KEY]: { provider: "siliconflow", keySource: "own" }, "dictation_key:siliconflow": "fixture-other" };
  assert.deepEqual(await readDictationSettings(), { provider: "siliconflow", keySource: "own", key: "fixture-other" });
});

test("only the connection that was tested can be switched on", async () => {
  stored = connected(PLAN_KEY);
  assert.equal(await chooseMiniMaxDictation(PLAN_KEY), true);
  assert.equal((await readDictationSettings()).provider, "minimax-cn");

  for (const now of [connected(`${PLAN_KEY}-other`), connected("sk-api-fixture-not-real"), {}]) {
    stored = { ...now };
    assert.equal(await chooseMiniMaxDictation(PLAN_KEY), false);
    assert.deepEqual(stored, now);
  }
});

test("a change of connection already under way is waited for before switching on", async () => {
  stored = connected(PLAN_KEY);
  let finish: () => void = () => {};
  const changing = withModelSettings(async () => {
    await new Promise<void>((done) => { finish = done; });
    stored = connected(`${PLAN_KEY}-other`);
  });
  const choosing = chooseMiniMaxDictation(PLAN_KEY);
  await new Promise((done) => setImmediate(done));
  finish();
  await changing;
  assert.equal(await choosing, false);
  assert.equal(stored[DICTATION_CONFIG_KEY], undefined);
});

async function answering<T>(status: number, body: unknown, run: (seen: Request[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const seen: Request[] = [];
  globalThis.fetch = async (input, init) => {
    seen.push(new Request(input, { method: init?.method, headers: init?.headers, body: init?.body }));

    return new Response(JSON.stringify(body), { status });
  };

  try { return await run(seen); } finally { globalThis.fetch = original; }
}

const transcribe = () => transcribeDictation("minimax-cn", PLAN_KEY, dictationWav([new ArrayBuffer(480)]), new AbortController().signal);

test("the recording goes to MiniMax as asr-1.0 and its text comes back", () => answering(200, { text: " 今天天气很好。 ", duration: 1.5 }, async (seen) => {
  assert.equal(await transcribe(), "今天天气很好。");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, "https://api.minimax.cn/v1/speech_to_text");
  assert.equal(seen[0]?.headers.get("authorization"), `Bearer ${PLAN_KEY}`);
  const form = await seen[0]!.formData();
  assert.equal(form.get("model"), "asr-1.0");
  const file = form.get("file");
  assert.ok(file instanceof File && file.name.endsWith(".wav"));
}));

test("a refused key, a used-up plan and an outage each say so", async () => {
  await answering(401, {}, () => assert.rejects(transcribe, /密钥/));
  await answering(402, {}, () => assert.rejects(transcribe, /额度不足/));
  await answering(429, {}, () => assert.rejects(transcribe, /额度不足或请求过多/));
  await answering(500, {}, () => assert.rejects(transcribe, /暂时不可用/));
});
