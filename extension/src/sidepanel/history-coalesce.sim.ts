import assert from "node:assert/strict";
import test from "node:test";
import { coalesceHistoryEntries, canAppendTraceFast, indexLatestTasks } from "./history-coalesce.js";
import type { PanelHistoryEntry } from "../relay.js";
import type { TaskHistoryEntry } from "../../../shared/task-history.js";

function deltaEntry(
  seq: number,
  delta: string,
  opts: { conversationId?: string; sessionId?: string; runId?: string; occurredAt?: number } = {},
): PanelHistoryEntry {
  return {
    seq,
    occurredAt: opts.occurredAt ?? seq * 100,
    item: {
      kind: "server",
      msg: {
        type: "agent_event",
        conversationId: opts.conversationId ?? "default",
        ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
        ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
        event: { kind: "text_delta", delta },
      },
    },
  };
}

test("coalesceHistoryEntries merges consecutive compatible text_delta entries and preserves every seq", () => {
  const entries: PanelHistoryEntry[] = [
    { seq: 1, occurredAt: 10, item: { kind: "user", text: "你好" } },
    { seq: 2, occurredAt: 20, item: { kind: "server", msg: { type: "agent_event", conversationId: "default", runId: "r1", event: { kind: "agent_start" } } } },
    deltaEntry(3, "第一", { runId: "r1", occurredAt: 30 }),
    deltaEntry(4, "段", { runId: "r1", occurredAt: 40 }),
    deltaEntry(5, "内容", { runId: "r1", occurredAt: 50 }),
    { seq: 6, occurredAt: 60, item: { kind: "server", msg: { type: "agent_event", conversationId: "default", runId: "r1", event: { kind: "agent_end" } } } },
  ];

  const steps = coalesceHistoryEntries(entries, 0);
  assert.equal(steps.length, 4);
  assert.deepEqual(steps[2]!.seqs, [3, 4, 5]);
  assert.equal(steps[2]!.lastSeq, 5);
  assert.equal(steps[2]!.entry.seq, 3);
  assert.equal(steps[2]!.entry.occurredAt, 30);
  assert.equal(
    steps[2]!.entry.item.kind === "server" && steps[2]!.entry.item.msg.type === "agent_event" && steps[2]!.entry.item.msg.event.kind === "text_delta"
      ? steps[2]!.entry.item.msg.event.delta
      : "",
    "第一段内容",
  );
  // WHY: 验证合并不会原地篡改输入数组里的原始历史条目。
  assert.equal(
    entries[2]!.item.kind === "server" && entries[2]!.item.msg.type === "agent_event" && entries[2]!.item.msg.event.kind === "text_delta"
      ? entries[2]!.item.msg.event.delta
      : "",
    "第一",
  );
});

test("coalesceHistoryEntries skips overlapping seqs after reconnect and splits across different runId/sessionId/conversationId", () => {
  const entries: PanelHistoryEntry[] = [
    deltaEntry(1, "旧A", { runId: "r1" }),
    deltaEntry(2, "旧B", { runId: "r1" }),
    deltaEntry(3, "新1", { runId: "r1", sessionId: "lead" }),
    deltaEntry(4, "新2", { runId: "r1", sessionId: "lead" }),
    deltaEntry(4, "重复4", { runId: "r1", sessionId: "lead" }),
    deltaEntry(5, "切轮", { runId: "r2", sessionId: "lead" }),
    deltaEntry(6, "子代理", { runId: "r2", sessionId: "worker-1" }),
    deltaEntry(7, "他会话", { conversationId: "c2", runId: "r2", sessionId: "worker-1" }),
  ];

  const steps = coalesceHistoryEntries(entries, 2);
  assert.equal(steps.length, 4);
  assert.deepEqual(steps.map((s) => s.seqs), [[3, 4], [5], [6], [7]]);
  assert.deepEqual(steps.map((s) => s.lastSeq), [4, 5, 6, 7]);
  assert.equal(
    steps[0]!.entry.item.kind === "server" && steps[0]!.entry.item.msg.type === "agent_event" && steps[0]!.entry.item.msg.event.kind === "text_delta"
      ? steps[0]!.entry.item.msg.event.delta
      : "",
    "新1新2",
  );
});

test("indexLatestTasks indexes latest task per conversationId in O(T) and picks max endedAt", () => {
  const mk = (id: string, conversationId: string, endedAt: number): TaskHistoryEntry => ({
    id,
    conversationId,
    goal: id,
    revisions: [],
    outcome: "complete",
    summary: id,
    startedAt: endedAt - 100,
    endedAt,
    hosts: [],
    unfinished: [],
  });
  const map = indexLatestTasks([
    mk("t1", "c1", 100),
    mk("t2", "c1", 300),
    mk("t3", "c1", 200),
    mk("t4", "c2", 50),
  ]);
  assert.equal(map.get("c1")?.id, "t2");
  assert.equal(map.get("c2")?.id, "t4");
  assert.equal(map.get("c3"), undefined);
});

test("canAppendTraceFast matches exact safe incremental trace chunks", () => {
  assert.equal(canAppendTraceFast("正在核对字段123"), true);
  assert.equal(canAppendTraceFast(""), false);
  assert.equal(canAppendTraceFast("含*星号"), false);
  assert.equal(canAppendTraceFast("含**粗体**"), false);
  assert.equal(canAppendTraceFast("第一行\n第二行"), false);
});
