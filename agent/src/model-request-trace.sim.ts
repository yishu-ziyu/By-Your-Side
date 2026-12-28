import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { AssistantMessage, ImageContent, Message, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { RUN_CONTEXT_HEADER, STATE_NOTE_HEADER } from "./context-fit.js";
import { ModelRequestTrace } from "./model-request-trace.js";
import { RequestShapeMeter } from "./request-shape.js";

function refSentText(message: Message): string {
  return JSON.stringify(message, (key, value: unknown) => {
    if (key === "details" || key === "timestamp" || key === "usage") return undefined;
    if (value && typeof value === "object" && "type" in value && value.type === "image" && "data" in value && typeof value.data === "string") {
      return `image:${value.data.length}:${value.data.slice(-32)}`;
    }
    return value;
  });
}

function refHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

test("RequestShapeMeter 输出与 replacer 参考实现逐项一致，覆盖嵌套字段、图片与多种消息角色", () => {
  const imgData = Buffer.from("sample-png-binary-payload-for-shape-test").toString("base64");
  const img: ImageContent = { type: "image", data: imgData, mimeType: "image/png" };
  const assistant: AssistantMessage = {
    role: "assistant",
    timestamp: 1003,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    stopReason: "toolUse",
    usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 600, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [
      { type: "text", text: "准备执行工具" },
      { type: "toolCall", id: "c1", name: "inspect", arguments: { details: { secret: 1 }, timestamp: 999, usage: { x: 1 }, img: { type: img.type, data: img.data, mimeType: img.mimeType } } },
    ],
  };
  const toolRes: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "inspect",
    isError: false,
    timestamp: 1004,
    details: { tabId: 42, raw: "ignored" },
    content: [{ type: "text", text: "结果正文" }, img],
  };
  const messages: Message[] = [
    { role: "user", timestamp: 1001, content: `${RUN_CONTEXT_HEADER}\n上下文内容` },
    { role: "user", timestamp: 1002, content: `${STATE_NOTE_HEADER}\n状态更新` },
    { role: "user", timestamp: 1002, content: [{ type: "text", text: "带图提问" }, img] },
    assistant,
    toolRes,
  ];

  const meter = new RequestShapeMeter();
  const prefix = "sys-hash-tools-hash";
  const first = meter.measure(prefix, messages);
  const expectedTexts = [prefix, ...messages.map(refSentText)];
  const expectedChars = expectedTexts.reduce((s, t) => s + t.length, 0);
  assert.equal(first.messages, messages.length);
  assert.equal(first.chars, expectedChars);
  assert.equal(first.sharedMessages, 0);
  assert.equal(first.sharedChars, 0);
  assert.equal(first.byKind.run_context, expectedTexts[1]!.length);
  assert.equal(first.byKind.state_note, expectedTexts[2]!.length);
  assert.equal(first.byKind.user, expectedTexts[3]!.length);
  assert.equal(first.byKind.assistant, expectedTexts[4]!.length);
  assert.equal(first.byKind.toolResult, expectedTexts[5]!.length);

  const extra: Message = { role: "user", timestamp: 2000, content: "追问一句" };
  const second = meter.measure(prefix, [...messages, extra]);
  assert.equal(second.sharedMessages, messages.length);
  assert.equal(second.sharedChars, expectedChars);
  assert.equal(refHash(expectedTexts[0]!), refHash(prefix));
});

test("ModelRequestTrace 精确计算图片摘要与字节数，绝不以完整 Base64 字符串作强引用 Map Key，并复用未变 systemPrompt 与 tools 摘要", () => {
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const trace = new ModelRequestTrace((type, data) => events.push({ type, data: data as Record<string, unknown> }));

  const rawBytes = Buffer.alloc(64_000);
  for (let i = 0; i < rawBytes.length; i += 1) rawBytes[i] = (i * 73 + 19) & 0xff;
  const b64 = rawBytes.toString("base64");
  const expectedSha = createHash("sha256").update(rawBytes).digest("hex");

  const img1: ImageContent = { type: "image", data: b64, mimeType: "image/png" };
  const imgClone: ImageContent = { type: "image", data: b64, mimeType: "image/png" };
  const sharedParams = { type: "object", properties: { q: { type: "string" } } } as never;
  const makeTools = (): Tool[] => [{ name: "search", description: "Search page", parameters: sharedParams }];
  const sys = "System prompt body\n".repeat(50);

  trace.observe({ systemPrompt: sys, tools: makeTools(), messages: [{ role: "user", timestamp: 1, content: [img1] }] });
  trace.observe({ systemPrompt: sys, tools: makeTools(), messages: [{ role: "user", timestamp: 2, content: [img1] }] });
  trace.observe({ systemPrompt: sys, tools: makeTools(), messages: [{ role: "user", timestamp: 3, content: [imgClone] }] });

  const reqEvents = events.filter(e => e.type === "model_request");
  assert.equal(reqEvents.length, 3);
  for (const ev of reqEvents) {
    assert.deepEqual(ev.data.images, [{ sha256: expectedSha, mimeType: "image/png", bytes: rawBytes.length }]);
    assert.equal(ev.data.systemPromptSha256, createHash("sha256").update(sys).digest("hex"));
    assert.equal(ev.data.toolsSha256, createHash("sha256").update(JSON.stringify(makeTools())).digest("hex"));
  }
  assert.equal(events.filter(e => e.type === "system_prompt").length, 1);
  assert.equal(events.filter(e => e.type === "tools_manifest").length, 1);

  const fallbackMap = (trace as unknown as { imageFallbackCache: Map<string, unknown> }).imageFallbackCache;
  assert.equal(fallbackMap.size, 1);
  for (const key of fallbackMap.keys()) {
    assert.ok(key.length < 64, `兜底缓存键必须是短指纹而非完整 Base64 字符串，实际长度=${key.length}`);
  }
});

test("同长度图片内容变化后，追踪记录与实际图片一致", () => {
  const events: unknown[] = [];
  const trace = new ModelRequestTrace((type, data) => {
    if (type === "model_request") events.push((data as { images: unknown }).images);
  });
  const bytes = Buffer.alloc(64_000);
  const first: ImageContent = { type: "image", data: bytes.toString("base64"), mimeType: "image/png" };
  const observe = (img: ImageContent) => {
    trace.observe({ systemPrompt: "", tools: [], messages: [{ role: "user", timestamp: 1, content: [img] }] });
    assert.deepEqual(events.at(-1), [{ sha256: createHash("sha256").update(bytes).digest("hex"), mimeType: img.mimeType, bytes: bytes.length }]);
  };
  observe(first);
  bytes[192] = 1;
  observe({ ...first, data: bytes.toString("base64") });
  bytes[193] = 2;
  first.data = bytes.toString("base64");
  observe(first);
});

test("同一轮连续记录大截图时不通过 WeakRef 延长所有截图的存活期", () => {
  const trace = new ModelRequestTrace(() => {});
  const img: ImageContent = { type: "image", data: Buffer.alloc(1_500_000).toString("base64"), mimeType: "image/png" };
  trace.observe({ systemPrompt: "", tools: [], messages: [{ role: "user", timestamp: 1, content: [img] }] });
  const fallback = (trace as unknown as { imageFallbackCache: Map<string, unknown> }).imageFallbackCache;
  assert.equal(fallback.size, 0);
});

test("统计响应头耗时不含请求摘要的准备时间",t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  let elapsed:unknown;
  const trace=new ModelRequestTrace((type,data)=>{
    if(type==="model_request")t.mock.timers.tick(1000);
    if(type==="response_headers")elapsed=data?.sinceRequestMs;
  });
  trace.observe({systemPrompt:"",messages:[],tools:[]});
  t.mock.timers.tick(40);
  trace.response(200);
  assert.equal(elapsed,40);
});
