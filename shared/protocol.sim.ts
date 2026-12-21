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
      { type: "tool_waiting_user", id: "t1", waiting: false },
    ]) assert.ok(parseClientMessage(message), message.type);

    for (const message of [
      { type: "hello_ok", version: 1 },
      { type: "hello_error", error: "x" },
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
