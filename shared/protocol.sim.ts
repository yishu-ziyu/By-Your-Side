import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseClientMessage, parseServerMessage } from "./protocol.js";

describe("protocol messages without a check", () => {
  it("rejects message types and event kinds nobody declared", () => {
    assert.equal(parseClientMessage({ type: "made_up" }), null);
    assert.equal(parseClientMessage({ type: "memory_made_up", requestId: "r1" }), null);
    assert.equal(parseServerMessage({ type: "made_up" }), null);
    assert.equal(parseServerMessage({ type: "agent_event", event: { kind: "made_up" } }), null);
    assert.equal(parseServerMessage({ type: "agent_event" }), null);
  });

  it("keeps the messages that used to pass only by omission", () => {
    for (const message of [
      { type: "hello", token: "", client: "sidepanel" },
      { type: "warm_up" },
      { type: "tool_result", id: "t1", ok: true },
      {
        type: "tool_result",
        id: "t2",
        ok: true,
        tabActivity: {
          tabId: 7,
          tabRevision: 3,
          events: [{ kind: "user_submit", rev: 3, tabId: 7, via: "click", buttonLabel: "Send", clearedFieldLabel: "Message", fieldSlot: "editable:Message#0" }],
        },
      },
      {
        type: "tab_activity",
        tabId: 7,
        activity: {
          tabId: 7,
          tabRevision: 4,
          events: [{ kind: "user_navigate", rev: 4, tabId: 7, via: "spa_push", fromUrl: "https://x.com/i/chat/1", toUrl: "https://x.com/home" }],
        },
      },
      { type: "tool_waiting_user", id: "t1", waiting: false },
    ]) assert.ok(parseClientMessage(message), message.type);

    assert.equal(parseClientMessage({ type: "tab_activity", tabId: -1, activity: { tabId: -1, tabRevision: 1, events: [] } }), null);
    assert.equal(parseClientMessage({ type: "tab_activity", tabId: 7, activity: { tabId: 7, tabRevision: 1, events: [{ kind: "made_up", rev: 1, tabId: 7 }] } }), null);
    assert.equal(parseClientMessage({ type: "tool_result", id: "t3", ok: true, tabActivity: { tabId: 7, tabRevision: -2, events: [] } }), null);

    for (const message of [
      { type: "hello_ok", version: 1 },
      { type: "model_info", models: [] },
      ...[
        { kind: "text_delta", delta: "a" },
        { kind: "tool_start", toolCallId: "t1", name: "click", params: {} },
        { kind: "tool_end", toolCallId: "t1", name: "click", isError: false },
        { kind: "send_confirm_wait", waiting: true },
        { kind: "answer_sources", sources: [] },
        { kind: "agent_start" },
        { kind: "agent_end" },
        { kind: "run_stopped" },
      ].map((event) => ({ type: "agent_event", event })),
    ]) assert.ok(parseServerMessage(message), JSON.stringify(message));
  });
});

it("会话消息在对象和序列化输入下执行相同的结构限制", () => {
  const message = { type: "conversation_list", extra: { constructor: "unused" } };
  assert.equal(parseClientMessage(message), null);
  assert.equal(parseClientMessage(JSON.stringify(message)), null);
  assert.deepEqual(parseClientMessage('{"type":"conversation_list"}'), { type: "conversation_list" });
});

it("确认卡在两个协议入口使用相同的尺寸和字段限制", () => {
  const view = { id: "a", host: "example.com", label: "提交" };
  for (const value of [view, {...view, host: 1}, {...view, label: "a".repeat(65536)}, {...view, extra: {}}, {...view, route: "other"}]) {
    assert.equal(!!parseClientMessage({type:"tool_waiting_user",id:"t",waiting:true,send:value}), value === view);
    assert.equal(!!parseServerMessage({type:"agent_event", event:{kind:"send_confirm_wait",waiting:true,confirm:value}}), value === view);
  }
});
