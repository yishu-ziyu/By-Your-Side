import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { assistantReply, fixtureModel, makeModels } from "../../scripts/acceptance/fixtures/agent-session.js";
import { streamThrough } from "./model-stream.js";

function routingStream() {
  const source = createAssistantMessageEventStream();
  let cut!: () => boolean;
  let pending: Promise<void> | undefined;
  const stream = streamThrough(makeModels(fixtureModel, () => source), () => {}, undefined, undefined, undefined,
    (next, live) => { if (live) cut = next; }, undefined, () => pending);
  const abort = new AbortController();
  const output = stream(fixtureModel, { messages: [] } as never, { signal: abort.signal });
  const hold = () => {
    let resolve!: () => void;
    pending = new Promise<void>(done => { resolve = done; });
    return () => { pending = undefined; resolve(); };
  };
  return { source, output, hold, cut, abort };
}

test("归属判断比正文晚返回，改方向时截断到插话前，避免供应商复用对象带回后文", async () => {
  const { source, output, hold, cut } = routingStream();
  const partial = assistantReply("第一句");
  const events = output[Symbol.asyncIterator]();
  source.push({ type: "text_delta", delta: "第一句", contentIndex: 0, partial });
  await events.next();
  const release = hold();
  Object.assign(partial.content[0]!, { text: "第一句第二句" });
  source.push({ type: "text_delta", delta: "第二句", contentIndex: 0, partial });
  source.push({ type: "done", reason: "stop", message: partial });
  await new Promise<void>(done => setImmediate(done));
  assert.equal(cut(), true);
  release();
  assert.deepEqual((await output.result()).content, [{ type: "text", text: "第一句" }]);
  assert.equal((await events.next()).value.type, "done");
});

test("首字前收到独立追问，判断结束后原回答完整送达一次", async () => {
  const { source, output, hold } = routingStream();
  const release = hold();
  const message = assistantReply("原回答");
  const received: string[] = [];
  const read = (async () => { for await (const event of output) received.push(event.type); })();
  source.push({ type: "text_delta", contentIndex: 0, delta: "原回答", partial: message });
  source.push({ type: "done", reason: "stop", message });
  await new Promise<void>(done => setImmediate(done));
  assert.deepEqual(received, []);
  release();
  await read;
  assert.deepEqual(received, ["text_delta", "done"]);
  assert.deepEqual((await output.result()).content, message.content);
});

test("插话分派期间手动停止，立即退出且不放出已缓存的回答", async () => {
  const { source, output, hold, abort } = routingStream();
  const release = hold();
  const message = assistantReply("迟到的回答");
  source.push({ type: "start", partial: message });
  source.push({ type: "done", reason: "stop", message });
  await new Promise<void>(done => setImmediate(done));
  abort.abort();
  const result = await output.result();
  assert.equal(result.stopReason, "aborted");
  assert.deepEqual(result.content, []);
  release();
});
