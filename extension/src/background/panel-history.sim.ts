import assert from "node:assert/strict";
import { test } from "node:test";
import { HISTORY_PERSIST_BUDGET_BYTES, PanelHistory, type StoredPanelHistory } from "./panel-history.js";
import type { PanelHistoryEntry, PanelHistoryItem } from "../relay.js";

test("PanelHistory: 满 5,000 条历史下的流式去重、淘汰、严格递增 seq 与 256KB 尾窗拼接", () => {
  const history = new PanelHistory(5_000);
  for (let i = 0; i < 4_800; i += 1) {
    history.record({
      kind: "server",
      msg: {
        type: "agent_event",
        conversationId: "default",
        sessionId: "main",
        runId: `run-${Math.floor(i / 40)}`,
        event: { kind: "text_delta", delta: `片段-${i}。` },
      },
    });
  }

  let lastStreamSeq = 0;
  let lastUsageSeq = 0;
  for (let k = 0; k < 400; k += 1) {
    const s = history.record({
      kind: "server",
      msg: {
        type: "agent_event",
        conversationId: "default",
        event: { kind: "user_delivery_stream", stream: { id: "del-1", text: `流式语音-${k}`, runId: "run-999" } } as never,
      },
    });
    assert.ok(s.seq > lastStreamSeq);
    lastStreamSeq = s.seq;

    const u = history.record({
      kind: "server",
      msg: {
        type: "agent_event",
        conversationId: "default",
        event: { kind: "context_usage", usedTokens: 1_000 + k, contextWindow: 128_000, percent: 1 } as never,
      },
    });
    assert.ok(u.seq > lastUsageSeq);
    lastUsageSeq = u.seq;
  }

  const all = history.since();
  assert.ok(all.length <= 5_000);
  for (let i = 1; i < all.length; i += 1) {
    assert.ok(all[i]!.seq > all[i - 1]!.seq, "entries must remain strictly ordered by seq");
  }

  const streamRows = all.filter((e) => e.item.kind === "server" && e.item.msg.type === "agent_event" && e.item.msg.event.kind === "user_delivery_stream");
  const usageRows = all.filter((e) => e.item.kind === "server" && e.item.msg.type === "agent_event" && e.item.msg.event.kind === "context_usage");
  assert.equal(streamRows.length, 1);
  assert.equal(usageRows.length, 1);
  assert.equal(streamRows[0]!.seq, lastStreamSeq);
  assert.equal(usageRows[0]!.seq, lastUsageSeq);

  const completed = history.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "default",
      event: { kind: "user_delivery", delivery: { id: "del-1", conversationId: "default", text: "最终播报", status: "composed" } } as never,
    },
  });
  const upgraded = history.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "default",
      event: { kind: "user_delivery", delivery: { id: "del-1", conversationId: "default", text: "最终播报", status: "played" } } as never,
    },
  });
  assert.equal(upgraded.seq, completed.seq);
  assert.equal(
    history.since().filter((e) => e.item.kind === "server" && e.item.msg.type === "agent_event" && e.item.msg.event.kind === "user_delivery_stream").length,
    0,
  );
  assert.equal(history.hasPersistable(), true);

  const tailOnly = history.since(lastUsageSeq);
  assert.equal(tailOnly.length, 1);
  assert.equal(tailOnly[0]!.seq, completed.seq);
});

test("PanelHistory: taskPlan/taskReceipt 更新去重、超 16KB 回答分段拼接、hasPersistable 与删除屏蔽", () => {
  const history = new PanelHistory(100);
  history.record({ kind: "server", msg: { type: "status", conversationId: "c1", state: "idle" } });
  history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", event: { kind: "thinking_level", level: "medium" } } as never });
  assert.equal(history.hasPersistable(), false);

  const u = history.record({ kind: "user", text: "第一问" });
  assert.equal(history.hasPersistable(), true);
  history.markUndelivered(u.seq, { type: "user_message", text: "第一问" });
  assert.deepEqual(history.retryTarget(u.seq, "第一问"), { original: { type: "user_message", text: "第一问" } });
  history.markDelivered(u.seq);
  assert.equal(history.retryTarget(u.seq, "第一问"), "delivered");

  const p1 = history.record({
    kind: "server",
    msg: { type: "agent_event", conversationId: "c1", event: { kind: "notice", message: "计划", plan: { id: "p1", conversationId: "c1", updatedAt: 10, steps: [] } } as never },
  });
  const pStale = history.record({
    kind: "server",
    msg: { type: "agent_event", conversationId: "c1", event: { kind: "notice", message: "旧计划", plan: { id: "p1", conversationId: "c1", updatedAt: 5, steps: [] } } as never },
  });
  assert.equal(pStale.seq, p1.seq);
  const pNew = history.record({
    kind: "server",
    msg: { type: "agent_event", conversationId: "c1", event: { kind: "notice", message: "新计划", plan: { id: "p1", conversationId: "c1", updatedAt: 20, steps: [] } } as never },
  });
  assert.ok(pNew.seq > p1.seq);

  const chunk = "甲".repeat(6_000);
  const d1 = history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", runId: "r1", event: { kind: "text_delta", delta: chunk } } });
  const d2 = history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", runId: "r1", event: { kind: "text_delta", delta: chunk } } });
  const d3 = history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", runId: "r1", event: { kind: "text_delta", delta: chunk } } });
  history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", runId: "r1", event: { kind: "agent_end" } } });

  const persisted = history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES);
  const textEntries = persisted.filter((e) => e.item.kind === "server" && e.item.msg.type === "agent_event" && e.item.msg.event.kind === "text_delta");
  assert.equal(textEntries.length, 2);
  assert.equal(textEntries[0]!.seq, d2.seq);
  assert.equal(textEntries[0]!.occurredAt, d1.occurredAt);
  assert.equal(textEntries[1]!.seq, d3.seq);

  const restored = new PanelHistory(100);
  const saved: StoredPanelHistory = { updatedAt: Date.now(), entries: persisted, seqFloor: history.seqFloor() };
  restored.restore(saved);
  const sliced = restored.since(d1.seq);
  const firstDelta = sliced.find((e) => e.item.kind === "server" && e.item.msg.type === "agent_event" && e.item.msg.event.kind === "text_delta");
  assert.ok(firstDelta && firstDelta.item.kind === "server" && firstDelta.item.msg.type === "agent_event" && firstDelta.item.msg.event.kind === "text_delta");
  assert.equal(firstDelta.item.msg.event.delta.length, 6_000);

  const delItem: PanelHistoryItem = {
    kind: "server",
    msg: { type: "agent_event", conversationId: "c1", event: { kind: "user_delivery", delivery: { id: "del-x", conversationId: "c1", text: "hi", status: "played" } } as never },
  };
  const delEntry = restored.record(delItem);
  assert.deepEqual(restored.deleteEntries([delEntry.seq]), [delEntry.seq]);
  assert.equal(restored.isSuppressed(delItem), true);
  assert.deepEqual(restored.deletedDeliveries(), ["del-x"]);
});

test("PanelHistory: restore 含重复旧 context_usage 时新记录会全部清理且不残留索引", () => {
  const history = new PanelHistory(20);
  const dup = (seq: number): PanelHistoryEntry => ({
    seq,
    item: { kind: "server", msg: { type: "agent_event", conversationId: "c1", event: { kind: "context_usage", usedTokens: seq, contextWindow: 1000, percent: 1 } } as never },
  });
  history.restore({ updatedAt: 1, entries: [dup(1), dup(2)] });
  const latest = history.record(dup(3).item);
  const kept = history.since();
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.seq, latest.seq);
});

test("长中文来源跨重启保留可核对的引用片段，历史仍在原预算内",async()=>{
  const {capturedCite}=await import("../../../shared/answer-source.js");
  const history=new PanelHistory(100);
  const anchor="经复核共计四十份",id="s12345678";
  const source={id,from:"https://example.org/report",text:"甲".repeat(90000)+anchor+"乙".repeat(1000)};
  history.record({kind:"user",text:"结果如何？"});
  history.record({kind:"server",msg:{type:"agent_event",event:{kind:"answer_sources",sources:[source]}}});
  history.record({kind:"server",msg:{type:"agent_event",event:{kind:"text_delta",delta:`<cite source="${id}" anchor="${anchor}">40 份</cite>`}}});
  const stored=history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES);
  assert.ok(new TextEncoder().encode(JSON.stringify(stored)).length<=HISTORY_PERSIST_BUDGET_BYTES);
  const restored=new PanelHistory(100);
  restored.restore(stored);
  const items=restored.since();
  assert.ok(items.some(e=>e.item.kind==="user"));
  const sources=items.flatMap(({item})=>item.kind==="server"&&item.msg.type==="agent_event"&&item.msg.event.kind==="answer_sources"?item.msg.event.sources:[]);
  assert.ok(capturedCite({source:id,anchor},new Map(sources.map(s=>[s.id,s]))));
  assert.equal(source.text.length,91000+anchor.length);
});

test("压缩历史分别解析每条回复，重复使用示意 ID 不会互相覆盖", () => {
  const history = new PanelHistory();
  const sources = ["悬停显示简短提示", "点击展开更多设置"].map((anchor, i) => ({
    id: i ? "s22222222" : "s11111111", from: "https://example.org/" + i, text: "甲".repeat(48000) + anchor,
  }));
  history.record({ kind: "server", msg: { type: "agent_event", event: { kind: "answer_sources", sources } } });
  for (const [i, source] of sources.entries()) {
    const text = `<sketch id="same" name="示意${i}" /><cite node="same" source="${source.id}" anchor="${source.text.slice(48000)}"></cite>`;
    const delivery = { id: "answer-" + i, conversationId: "default", kind: "reply" as const, status: "composed" as const, text, composedAt: 100 + i, runId: null };
    history.record({ kind: "server", msg: { type: "agent_event", event: { kind: "user_delivery", delivery } } });
  }
  const saved = history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES);
  const restored = new PanelHistory();
  restored.restore(saved);
  assert.ok(new TextEncoder().encode(JSON.stringify(saved)).length <= HISTORY_PERSIST_BUDGET_BYTES);
  const kept = restored.since().flatMap(({ item }) => item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "answer_sources" ? item.msg.event.sources : []);
  assert.deepEqual(kept.map((s) => s.id), sources.map((s) => s.id));
  for (const [i, source] of kept.entries()) assert.ok(source.text.endsWith(sources[i]!.text.slice(48000)));
});

const partialSketch = '比较两种浮层。\n<card><sketch name="提示" body="只收到这些';
const streamed = (text: string, phase: "streaming" | "cancelled" = "streaming", runId = "r1"): PanelHistoryItem => ({
  kind: "server", msg: { type: "agent_event", conversationId: "test", runId,
    event: { kind: "user_delivery_stream", stream: { id: "reply", kind: "reply", runId, phase, text } } },
});
function streamStates(history: PanelHistory) {
  return history.since().flatMap(({ item }) => item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "user_delivery_stream" ? [item.msg.event.stream] : []);
}

test("取消示意只保留最后收到的快照和取消状态，重开后旧增量不能复活，正式答案可替换", () => {
  const history = new PanelHistory();
  history.record(streamed(partialSketch.slice(0, -2)));
  history.record(streamed(partialSketch));
  history.record(streamed("", "cancelled"));
  const copy = new PanelHistory();
  copy.restore(history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES));
  copy.record(streamed("", "cancelled"));
  copy.record(streamed(partialSketch + "迟到的字"));
  const states = streamStates(copy);
  assert.deepEqual(states.filter(s => s.text).map(s => s.text), [partialSketch]);
  assert.equal(states.at(-1)?.phase, "cancelled");
  const delivery = { id: "reply", conversationId: "test", runId: "r1", kind: "reply" as const, status: "composed" as const, text: "正式回答", composedAt: 123 };
  copy.record({ kind: "server", msg: { type: "agent_event", conversationId: "test", event: { kind: "user_delivery", delivery } } });
  assert.deepEqual(streamStates(copy), []);
  assert.equal(copy.since().length, 1);
});

test("普通文字和代码示例仍然沿用原有取消语义", () => {
  for (const [text, run] of [["普通回答", "r1"], ["`<sketch name=\"提示\" />`", "r1"], ["```\n" + partialSketch, "r1"]] as const) {
    const history = new PanelHistory();
    history.record(streamed(text));
    history.record(streamed("", "cancelled", run));
    assert.deepEqual(streamStates(history).map(s => s.text), [""]);
  }
});

test("另一轮迟到的同编号取消不能删掉当前示意", () => {
  const history = new PanelHistory();
  history.record(streamed(partialSketch));
  history.record(streamed("", "cancelled", "r2"));
  assert.deepEqual(streamStates(history).map(s => [s.phase, s.text]), [["streaming", partialSketch]]);
});

test("压缩后同轮重新收到完整原文，旧回答和后续引用都能核对，冲突原文不能顶替", async () => {
  const { AnswerSourceTurns, capturedCite } = await import("../../../shared/answer-source.js");
  const history = new PanelHistory();
  const doc = { id: "s12345678", from: "https://example.org/page", text: "甲".repeat(40000) + "第一条定位原句" + "乙".repeat(30000) + "后续新增的原文" + "丙".repeat(20000) + "第二条定位原句" };
  const cite = (anchor: string) => ({ source: doc.id, anchor });

  history.record({ kind: "server", msg: { type: "agent_event", event: { kind: "answer_sources", sources: [doc] } } });
  for (const anchor of ["第一条定位原句", "第二条定位原句"]) {
    const delta = `<cite source="${doc.id}" anchor="${anchor}">原文</cite>`;
    history.record({ kind: "server", msg: { type: "agent_event", event: { kind: "text_delta", delta } } });
  }
  const entries = history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES);
  const saved = entries.flatMap(({ item }) => item.kind === "server" && item.msg.type === "agent_event" && item.msg.event.kind === "answer_sources" ? item.msg.event.sources : []);
  assert.equal(saved.length, 1);
  assert.ok(saved[0]!.text.length < doc.text.length);
  const turns = new AnswerSourceTurns();
  turns.receive(JSON.parse(JSON.stringify(saved)));
  const old = turns.current;
  assert.ok(capturedCite(cite("第一条定位原句"), old));
  turns.receive([doc]);
  assert.ok(capturedCite(cite("第二条定位原句"), old));
  assert.ok(capturedCite(cite("后续新增的原文"), turns.current));
  turns.receive(saved);
  assert.equal(turns.current.get(doc.id), doc);
  for (const changed of [{ ...doc, from: "https://example.org/other" }, { ...doc, text: doc.text.replace("第一条", "不一致") }]) {
    const conflict = new AnswerSourceTurns();
    conflict.receive(saved);
    conflict.receive([changed]);
    assert.equal(conflict.current.has(doc.id), false);
  }
});

test("PanelHistory：带 blobId 的用户图片附件在 SW 历史与落盘窗口去掉数 MB Base64、只留微缩略图引用", () => {
  const history = new PanelHistory();
  const huge = "A".repeat(2_000_000);
  const thumb = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

  for (let i = 0; i < 10; i += 1) {
    history.record({
      kind: "user",
      text: `看图 ${i}`,
      attachments: [{ type: "image", id: `img-${i}`, blobId: `img-${i}`, name: `shot-${i}.png`, mimeType: "image/png", dataBase64: huge, thumbnail: thumb }],
    });
  }

  const all = history.since();
  assert.equal(all.length, 10);
  const serializedAll = JSON.stringify(all);
  assert.ok(!serializedAll.includes(huge.slice(0, 64)), "SW 内存历史不常驻 2MB Base64");
  assert.ok(serializedAll.includes(thumb), "保留微缩略图供侧栏秒渲染");

  const persisted = history.persistWindow(HISTORY_PERSIST_BUDGET_BYTES);
  assert.equal(persisted.length, 10, "10 条带图消息轻松留在 256KB 落盘预算内");
  assert.ok(new TextEncoder().encode(JSON.stringify(persisted)).length < 16_000);

  const retained = history.retainedTurns(new Set());
  assert.equal(retained.length, 10);
  const first = retained[0];
  assert.equal(first?.role === "user" ? first.attachments : undefined, undefined, "retainedTurns 过滤已剥离正文的图片以免触发协议拒收");
});

test("PanelHistory.retainedTurnsWithBlobs：删单条消息时按需回填保留轮次的用户图片，且 SW 内存节点保持零正文", async () => {
  const history = new PanelHistory();
  const thumb = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  const originalA = "QUFBQQ==";
  const originalB = "QkJCQg==";
  const u1 = history.record({
    kind: "user",
    text: "第一轮看图",
    attachments: [{ type: "image", id: "img-a", blobId: "img-a", name: "a.png", mimeType: "image/png", dataBase64: originalA, thumbnail: thumb }],
  });
  history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", event: { kind: "text_delta", delta: "回复1" } } });
  history.record({ kind: "server", msg: { type: "agent_event", conversationId: "c1", sessionId: "main", event: { kind: "agent_end" } } });
  const u2 = history.record({
    kind: "user",
    text: "第二轮删掉",
    attachments: [{ type: "image", id: "img-b", blobId: "img-b", name: "b.png", mimeType: "image/png", dataBase64: originalB, thumbnail: thumb }],
  });

  const blobs = new Map<string, string>([["img-a", originalA], ["img-b", originalB]]);
  const loadedIds: string[] = [];
  const turns = await history.retainedTurnsWithBlobs(new Set([u2.seq]), async blobId => {
    loadedIds.push(blobId);
    return blobs.get(blobId);
  });

  assert.deepEqual(loadedIds, ["img-a"], "只回填未删除轮次的附图，不读已删轮次");
  assert.equal(turns.length, 2);
  const keptUser = turns[0]!;
  assert.equal(keptUser.role, "user");
  assert.equal(keptUser.attachments?.length, 1);
  assert.equal(keptUser.attachments?.[0]?.type === "image" ? keptUser.attachments[0].dataBase64 : "", originalA);

  const memItem = history.since().find(e => e.seq === u1.seq)?.item;
  assert.equal(memItem?.kind === "user" && memItem.attachments?.[0]?.type === "image" ? memItem.attachments[0].dataBase64 : "wrong", "", "回填不污染 SW 内存链表节点");

  const missingTurns = await history.retainedTurnsWithBlobs(new Set([u2.seq]), async () => undefined);
  assert.equal(missingTurns[0]?.role === "user" ? missingTurns[0].attachments : "bad", undefined, "Blob 缺失时优雅跳过不阻塞删除");
});

test("PanelHistory.persistWindow: UTF-8 多字节精确计长，且 markUndelivered/markDelivered/delivery升级/原地context更新立即失效缓存", () => {
  const history = new PanelHistory(100);
  const first = history.record({ kind: "user", text: "旧提问🚀🧪 café 中文" });
  const second = history.record({ kind: "user", text: "当前提问" });

  const exactTwoBytes = new TextEncoder().encode(JSON.stringify(history.since())).length - 1;
  assert.equal(history.persistWindow(exactTwoBytes).length, 2);

  history.markUndelivered(second.seq, { type: "user_message", text: "超长未送达负载".repeat(40) });
  assert.equal(history.persistWindow(exactTwoBytes).length, 1, "markUndelivered 增大字节后必须立刻失效旧缓存");

  history.markDelivered(second.seq);
  assert.equal(history.persistWindow(exactTwoBytes).length, 2, "markDelivered 移除负载后恢复原窗口大小");

  if (second.item.kind === "user") {
    second.item.context = {
      title: "外部异步附加标题",
      url: "https://example.org/ctx",
      pages: [{ title: "提及页", url: "https://example.org/p", tabId: 9, status: "pending" }],
    };
  }
  const withPendingBytes = new TextEncoder().encode(JSON.stringify(history.since())).length - 1;
  assert.equal(history.persistWindow(withPendingBytes).length, 2);
  if (second.item.kind === "user" && second.item.context?.pages?.[0]) {
    second.item.context.pages[0].status = "unread";
    second.item.context.pages[0].reason = "那一页已经关掉了，体积变大";
  }
  assert.equal(history.persistWindow(withPendingBytes).length, 1, "原地更新 context.pages[].reason 后必须重新计长而不超预算");

  const delHistory = new PanelHistory(20);
  delHistory.record({ kind: "user", text: "播报前旧记录" });
  delHistory.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "c1",
      event: { kind: "user_delivery", delivery: { id: "d1", conversationId: "c1", text: "语音文本🚀", status: "played" } } as never,
    },
  });
  const tightBudget = new TextEncoder().encode(JSON.stringify(delHistory.since())).length - 1;
  assert.equal(delHistory.persistWindow(tightBudget).length, 2);

  const h2 = new PanelHistory(20);
  h2.record({ kind: "user", text: "播报前旧记录" });
  const dComposed = h2.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "c1",
      event: { kind: "user_delivery", delivery: { id: "d2", conversationId: "c1", text: "语音文本🚀", status: "composed" } } as never,
    },
  });
  const composedBudget = new TextEncoder().encode(JSON.stringify(h2.since())).length - 1;
  assert.equal(h2.persistWindow(composedBudget - 2).length, 1);
  const dPlayed = h2.record({
    kind: "server",
    msg: {
      type: "agent_event",
      conversationId: "c1",
      event: { kind: "user_delivery", delivery: { id: "d2", conversationId: "c1", text: "语音文本🚀", status: "played" } } as never,
    },
  });
  assert.equal(dPlayed.seq, dComposed.seq);
  assert.equal(h2.persistWindow(composedBudget - 2).length, 2, "delivery.status 原地从 composed(8B) 升级为 played(6B) 后必须失效缓存");

  const hThumb = new PanelHistory(20);
  hThumb.record({ kind: "user", text: "第一条保留判断" });
  const withImg = hThumb.record({
    kind: "user",
    text: "带图待生成缩略图",
    attachments: [{ type: "image", id: "i1", blobId: "b1", name: "a.png", mimeType: "image/png", dataBase64: "QUFB" }],
  });
  const preThumbBudget = new TextEncoder().encode(JSON.stringify(hThumb.since())).length - 1;
  assert.equal(hThumb.persistWindow(preThumbBudget).length, 2);
  if (withImg.item.kind === "user" && withImg.item.attachments?.[0]?.type === "image") {
    withImg.item.attachments[0].thumbnail = "data:image/webp;base64," + "T".repeat(400);
  }
  assert.equal(hThumb.persistWindow(preThumbBudget).length, 1, "异步原地回填 att.thumbnail 后必须立即重算字节数防超预算");
  assert.equal(first.seq, 1);
});
