import assert from "node:assert/strict";
import test from "node:test";
import type { AgentUiEvent } from "../../shared/protocol.js";
import { isUserDelivery } from "../../shared/voice.js";
import { deliverUserMessage } from "./user-delivery.js";

function deliver(content: string, finalAnswer: boolean): string {
  const events: AgentUiEvent[] = [];
  deliverUserMessage({ conversationId: "c", getRunId: () => "run", emit: event => events.push(event) }, { id: "d", kind: "finding", content, finalAnswer });
  const [event] = events;
  assert.ok(event?.kind === "user_delivery" && isUserDelivery(event.delivery), "侧栏会认这份回答");

  return event.delivery.text;
}

test("最终回答写得再长也交给用户，不因为超过 12000 字整段丢掉", () => {
  const long = "字".repeat(20_000);
  assert.equal(deliver(long, true), long);
  assert.match(deliver("字".repeat(80_000), true), /后文已截断）$/);
  assert.throws(() => deliver(long, false), /不超过12000字/, "助手中途主动发的话仍要写短");
});
