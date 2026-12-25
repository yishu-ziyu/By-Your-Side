import test from "node:test";
import assert from "node:assert/strict";
import { PanelHistory } from "../extension/src/background/panel-history.js";

test("PanelHistory suppresses late voice delivery status updates after single-message delete", () => {
  const history = new PanelHistory();
  const delivery = {
    id: "del-voice-1",
    conversationId: "default",
    runId: "run-1",
    kind: "reply" as const,
    text: "已完成的语音回复",
    status: "composed" as const,
    createdAt: 1,
  };

  const entry = history.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "default",
      event: { kind: "user_delivery", delivery },
    },
  });

  const removed = history.deleteEntries([entry.seq]);
  assert.deepEqual(removed, [entry.seq]);
  assert.equal(history.since().length, 0);

  const speakingItem = {
    kind: "server" as const,
    msg: {
      type: "agent_event" as const,
      conversationId: "default",
      event: { kind: "user_delivery" as const, delivery: { ...delivery, status: "speaking" as const } },
    },
  };
  assert.equal(history.isSuppressed(speakingItem), true, "删除后同一 deliveryId 的 speaking 更新应被抑制");

  const restored = new PanelHistory();
  restored.restore({
    updatedAt: Date.now(),
    entries: history.persistWindow(64 * 1024),
    seqFloor: history.seqFloor(),
    deletedDeliveryIds: history.deletedDeliveries(),
  });
  assert.equal(restored.isSuppressed(speakingItem), true, "重启恢复后 tombstone 仍应抑制旧 deliveryId");

  restored.clear();
  assert.equal(restored.isSuppressed(speakingItem), false, "clear() 后应清空 tombstone");
});

const piece = (delta: string, sessionId?: string) => ({ kind: "server" as const, msg: { type: "agent_event" as const, conversationId: "default", runId: "run-1", ...(sessionId ? { sessionId } : {}), event: { kind: "text_delta" as const, delta } } });
const ended = { kind: "server" as const, msg: { type: "agent_event" as const, conversationId: "default", runId: "run-1", event: { kind: "agent_end" as const } } };
const textOf = (history: PanelHistory, after = 0) => history.since(after).map(({ item }) => item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "text_delta" ? item.msg.event.delta : "").join("");

test("a finished answer is stored as one entry, and a panel that already showed it is not sent it again", () => {
  const history = new PanelHistory();
  history.record({ kind: "user", text: "问" });
  const pieces = ["春眠", "不觉", "晓"].map(text => history.record(piece(text)).seq);
  history.record(piece("成员的话", "member"));
  history.record(ended);
  const restored = new PanelHistory();
  restored.restore({ updatedAt: 1, entries: history.persistWindow(64 * 1024), seqFloor: history.seqFloor() });
  assert.deepEqual([restored.since().length, textOf(restored)], [4, "春眠不觉晓成员的话"]);
  assert.deepEqual(pieces.map(seq => textOf(restored, seq)), ["不觉晓成员的话", "晓成员的话", "成员的话"]);
  const again = new PanelHistory();
  again.restore({ updatedAt: 1, entries: restored.persistWindow(64 * 1024), seqFloor: restored.seqFloor() });
  assert.equal(textOf(again, pieces[0]), "不觉晓成员的话");
  assert.deepEqual(restored.deleteEntries(pieces), [pieces.at(-1)]);
});

test("an answer still arriving keeps its pieces, so a panel that comes back gets only what it has not shown", () => {
  const history = new PanelHistory();
  history.record({ kind: "user", text: "问" });
  const [, second] = ["春眠", "不觉", "晓"].map(text => history.record(piece(text)).seq);
  const restored = new PanelHistory();
  restored.restore({ updatedAt: 1, entries: history.persistWindow(64 * 1024), seqFloor: history.seqFloor() });
  assert.equal(textOf(restored, second), "晓");
});

test("an answer larger than the whole budget still leaves its latest part", () => {
  const history = new PanelHistory();
  history.record({ kind: "user", text: "问" });
  for (let i = 0; i < 300; i++) history.record(piece(String(i % 10).repeat(1_000)));
  history.record(ended);
  const kept = new PanelHistory();
  kept.restore({ updatedAt: 1, entries: history.persistWindow(256 * 1024), seqFloor: history.seqFloor() });
  assert.ok(textOf(kept).length > 200_000);
  assert.ok(textOf(kept).endsWith("9".repeat(1_000)));
});
