import assert from "node:assert/strict";
import test from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import { cleanReply, cleanReplyStream } from "./clean-reply.js";

const ZWSP = String.fromCodePoint(0x200b);
const EMAIL = "smoke@example.com";

const message = (content: AssistantMessage["content"]): AssistantMessage => ({
  role: "assistant", content, api: "openai-completions", provider: "demo", model: "m", stopReason: "stop", timestamp: 1,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});

async function collect(events: AssistantMessageEvent[]) {
  const source = createAssistantMessageEventStream();
  const out = cleanReplyStream(source);
  for (const event of events) source.push(event);
  const seen: AssistantMessageEvent[] = [];
  for await (const event of out) seen.push(event);

  return { seen, result: await out.result() };
}

test("回答里的邮箱：边出字边显示的、最后定稿的，都不夹看不见的字符", async () => {
  const pieces = ["邮箱是 sm", ZWSP, "oke@example", `${ZWSP}.com`];
  let text = "";
  const events: AssistantMessageEvent[] = [{ type: "start", partial: message([]) }];
  for (const delta of pieces) { text += delta; events.push({ type: "text_delta", contentIndex: 0, delta, partial: message([{ type: "text", text }]) }); }
  events.push({ type: "text_end", contentIndex: 0, content: text, partial: message([{ type: "text", text }]) }, { type: "done", reason: "stop", message: message([{ type: "text", text }]) });
  const { seen, result } = await collect(events);

  assert.equal(seen.flatMap(event => event.type === "text_delta" ? [event.delta] : []).join(""), `邮箱是 ${EMAIL}`);
  assert.equal(seen.length, events.length, "事件一个不少");
  assert.deepEqual(result.content, [{ type: "text", text: `邮箱是 ${EMAIL}` }]);
  assert.equal(JSON.stringify(seen).includes(ZWSP), false);
});

test("要填进网页的值也干净；思考内容带签名，一个字都不改", async () => {
  const dirty = `sm${ZWSP}oke@example.com`;
  const reply = message([{ type: "thinking", thinking: dirty, thinkingSignature: "sig" }, { type: "toolCall", id: "t", name: "fill", arguments: { target: "@1", value: dirty } }]);
  const expected = [{ type: "thinking", thinking: dirty, thinkingSignature: "sig" }, { type: "toolCall", id: "t", name: "fill", arguments: { target: "@1", value: EMAIL } }];
  assert.deepEqual(cleanReply(reply).content, expected);
  const { result } = await collect([{ type: "done", reason: "toolUse", message: reply }]);
  assert.deepEqual(result.content, expected);
});

test("没有这种字符时原样通过，不复制、不改动", async () => {
  const partial = message([{ type: "text", text: "正常" }]);
  const events: AssistantMessageEvent[] = [{ type: "text_delta", contentIndex: 0, delta: "正常", partial }, { type: "done", reason: "stop", message: partial }];
  const { seen, result } = await collect(events);
  assert.equal(seen[0], events[0]);
  assert.equal(result, partial);
});

test("出错和中断照样传到，不会一直等", async () => {
  const failed = { ...message([]), stopReason: "error" as const, errorMessage: "503" };
  const { seen, result } = await collect([{ type: "error", reason: "error", error: failed }]);
  assert.equal(seen.length, 1);
  assert.equal(result.errorMessage, "503");
});

test("流式工具参数含 JSON 转义零宽字符时及时清洗，普通工具流式增量零拷贝直通", async () => {
  const cleanPartial = message([{ type: "toolCall", id: "c1", name: "fill", arguments: { target: "@1", value: EMAIL } }]);
  const cleanDelta: AssistantMessageEvent = { type: "toolcall_delta", contentIndex: 0, delta: '{"value":"smoke@example.com"}', partial: cleanPartial };
  const { seen: cleanSeen } = await collect([cleanDelta, { type: "done", reason: "toolUse", message: cleanPartial }]);
  assert.equal(cleanSeen[0], cleanDelta);

  const dirtyPartial = message([{ type: "toolCall", id: "c2", name: "fill", arguments: { target: "@1", value: `sm${ZWSP}oke@example.com` } }]);
  const { seen: dirtySeen, result: dirtyResult } = await collect([
    { type: "toolcall_delta", contentIndex: 0, delta: '{"value":"sm\\u20', partial: message([{ type: "toolCall", id: "c2", name: "fill", arguments: {} }]) },
    { type: "toolcall_delta", contentIndex: 0, delta: '0boke@example.com"}', partial: dirtyPartial },
    { type: "done", reason: "toolUse", message: dirtyPartial },
  ]);
  assert.equal(JSON.stringify(dirtySeen).includes(ZWSP), false);
  assert.deepEqual(dirtyResult.content, [{ type: "toolCall", id: "c2", name: "fill", arguments: { target: "@1", value: EMAIL } }]);

  const sharedBlock: Extract<AssistantMessage["content"][number], { type: "toolCall" }> = {
    type: "toolCall",
    id: "c3",
    name: "send_user_message",
    arguments: {},
  };
  const inPlacePartial = message([sharedBlock]);
  const inPlaceSource = createAssistantMessageEventStream();
  const inPlaceOut = cleanReplyStream(inPlaceSource);
  const inPlaceSeen: AssistantMessageEvent[] = [];
  const drainPromise = (async () => {
    for await (const ev of inPlaceOut) inPlaceSeen.push(ev);
  })();
  inPlaceSource.push({ type: "toolcall_start", contentIndex: 0, partial: inPlacePartial });
  await Promise.resolve();
  sharedBlock.arguments = { kind: "ack", content: `sm${ZWSP}oke@example.com` };
  inPlaceSource.push({ type: "toolcall_delta", contentIndex: 0, delta: '{"kind":"ack","content":"sm\\u200boke@example.com"}', partial: inPlacePartial });
  await Promise.resolve();
  inPlaceSource.push({ type: "done", reason: "toolUse", message: inPlacePartial });
  inPlaceSource.end();
  await drainPromise;
  assert.equal(JSON.stringify(inPlaceSeen).includes(ZWSP), false, "in-place mutated toolCall block after toolcall_start must be cleaned on delta");
});

test("句尾暂挂零宽字符后接中文与原地复用 partial 时，每一步增量快照都与整段清洗完全一致", async () => {
  const source = createAssistantMessageEventStream();
  const out = cleanReplyStream(source);
  const reader = out[Symbol.asyncIterator]();
  const partial = message([]);
  const block = { type: "text" as const, text: "" };

  source.push({ type: "start", partial });
  await reader.next();
  partial.content.push(block);
  source.push({ type: "text_start", contentIndex: 0, partial });
  await reader.next();

  const steps = [`a${ZWSP}`, "中", `b${ZWSP}`, "c", `${ZWSP}`];
  const deltas: string[] = [];
  for (const delta of steps) {
    block.text += delta;
    source.push({ type: "text_delta", contentIndex: 0, delta, partial });
    const next = (await reader.next()).value as AssistantMessageEvent;
    assert.equal(next.type, "text_delta");
    deltas.push(next.delta);
    const expectedPartial = cleanReply(message([{ type: "text", text: block.text }]));
    assert.deepEqual(next.partial.content, expectedPartial.content);
    if (block.text === `a${ZWSP}中`) assert.equal(next.partial, partial);
  }

  block.text = `改写终稿 sm${ZWSP}oke@example.com`;
  source.push({ type: "text_end", contentIndex: 0, content: block.text, partial });
  const ended = (await reader.next()).value as AssistantMessageEvent;
  assert.equal(ended.type, "text_end");
  assert.equal(ended.content, `改写终稿 ${EMAIL}`);
  assert.deepEqual(ended.partial.content, [{ type: "text", text: `改写终稿 ${EMAIL}` }]);

  source.push({ type: "done", reason: "stop", message: partial });
  const done = (await reader.next()).value as AssistantMessageEvent;
  source.end();
  assert.equal(deltas.join(""), `a${ZWSP}中bc`);
  assert.equal(done.type, "done");
  assert.deepEqual(done.message.content, [{ type: "text", text: `改写终稿 ${EMAIL}` }]);
});

test("跨块 JSON 转义、原地变异同一 arguments 容器及同长非前缀改写均与整段清洗完全一致", async () => {
  const source = createAssistantMessageEventStream();
  const out = cleanReplyStream(source);
  const reader = out[Symbol.asyncIterator]();

  const partial = message([]);
  const textBlock = { type: "text" as const, text: "" };
  const inPlaceArgs: { code: string; items: string[] } = { code: "init", items: ["ok"] };
  const tool = { type: "toolCall" as const, id: "tc-mut", name: "run", arguments: inPlaceArgs };

  source.push({ type: "start", partial });
  await reader.next();
  partial.content.push(textBlock, tool);

  textBlock.text = "ab";
  source.push({ type: "text_delta", contentIndex: 0, delta: "ab", partial });
  assert.deepEqual(((await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage }).partial.content[0], { type: "text", text: "ab" });

  textBlock.text = `x${ZWSP}y`;
  source.push({ type: "text_delta", contentIndex: 0, delta: "y", partial });
  assert.deepEqual(((await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage }).partial.content[0], { type: "text", text: "xy" });

  textBlock.text = "1234";
  source.push({ type: "text_delta", contentIndex: 0, delta: "4", partial });
  assert.deepEqual(((await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage }).partial.content[0], { type: "text", text: "1234" });

  inPlaceArgs.code = `init_a${ZWSP}b`;
  source.push({ type: "toolcall_delta", contentIndex: 1, delta: "\\", partial });
  const mut1 = (await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage };
  assert.deepEqual((mut1.partial.content[1] as typeof tool).arguments, { code: "init_ab", items: ["ok"] });

  inPlaceArgs.code = `init_a${ZWSP}b\n`;
  inPlaceArgs.items.push(`m${ZWSP}n`);
  source.push({ type: "toolcall_delta", contentIndex: 1, delta: "n", partial });
  const mut2 = (await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage };
  assert.deepEqual((mut2.partial.content[1] as typeof tool).arguments, { code: "init_ab\n", items: ["ok", "mn"] });

  inPlaceArgs.code = `a${ZWSP}`;
  source.push({ type: "toolcall_delta", contentIndex: 1, delta: "\\", partial });
  await reader.next();
  inPlaceArgs.code = `a${ZWSP}\n`;
  source.push({ type: "toolcall_delta", contentIndex: 1, delta: "n", partial });
  const mut3 = (await reader.next()).value as AssistantMessageEvent & { partial: AssistantMessage };
  assert.equal((mut3.partial.content[1] as typeof tool).arguments.code, `a${ZWSP}\n`);

  const detachedTool = { ...tool, arguments: { code: `z${ZWSP}w`, items: [] } };
  source.push({ type: "toolcall_end", contentIndex: 1, toolCall: detachedTool, partial });
  const endEv = (await reader.next()).value as Extract<AssistantMessageEvent, { type: "toolcall_end" }>;
  assert.equal((endEv.toolCall.arguments as { code: string }).code, "zw");

  source.push({ type: "done", reason: "toolUse", message: partial });
  await reader.next();
  source.end();
});
