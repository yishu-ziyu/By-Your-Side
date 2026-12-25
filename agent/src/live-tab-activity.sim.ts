import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ToolRpc } from "./rpc.js";
import type { LiveTabActivityPayload } from "../../shared/tab-activity.js";

describe("agent runtime live tab activity integration", () => {
  it("accumulates tabActivity across multi-step tool results without overwriting earlier events", async () => {
    const sent: Array<{ id?: string }> = [];
    const rpc = new ToolRpc(frame => {
      if (frame.type === "tool_call") sent.push(frame);
    });

    const p1 = rpc.call("fill", { target: "@1", value: "hi" }, 5_000, undefined, "prog-1");
    const id1 = sent[0]!.id!;
    const ev1: LiveTabActivityPayload = {
      tabId: 5,
      tabRevision: 2,
      events: [{ kind: "user_submit", rev: 2, tabId: 5, via: "click", buttonLabel: "Send", clearedFieldLabel: "Message", fieldSlot: "editable:Message#0" }],
    };
    rpc.handleResult(id1, true, { filled: true }, undefined, "executed", ev1);
    await p1;

    const p2 = rpc.call("click", { target: "@2" }, 5_000, undefined, "prog-1");
    const id2 = sent[1]!.id!;
    rpc.handleResult(id2, false, undefined, "ref @2 已失效", "not_executed", undefined);
    await assert.rejects(p2);

    const drained = rpc.drainTabActivity();
    assert.ok(drained);
    assert.equal(drained.events.length, 1);
    assert.equal(drained.events[0]?.kind, "user_submit");
    assert.equal(rpc.drainTabActivity(), null);
  });
});
