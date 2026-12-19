import test from "node:test";
import assert from "node:assert/strict";
import type { ConversationSummary } from "../shared/protocol.js";
import {
  didMissClearGeneration,
  pruneStaleConversationIds,
  resolveBackgroundSyncTarget,
} from "../extension/src/shared/conversation-sync.js";

function summary(id: string): ConversationSummary {
  return { id, title: id, mode: "act", state: "idle", createdAt: 1, updatedAt: 1 };
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

interface PanelModel {
  online: boolean;
  selectedId: string;
  observedGen: string | null;
  conversations: Set<string>;
  completed: Set<string>;
  renderedTurnCount: number;
  draft: string;
}

function runProtocolSequence(seed: number, fault: "none" | "unconditional_prune" | "resurrect_on_sync"): void {
  const rand = mulberry32(seed);
  let nextConv = 1;
  let nextGen = 1;
  let hostConversations = new Set<string>(["default"]);
  let bgSummaries = new Set<string>(["default"]);
  let bgListKnown = true;
  let bgClearGen = "";
  let bgSelectedId = "default";

  const panels: [PanelModel, PanelModel] = [
    { online: true, selectedId: "default", observedGen: "", conversations: new Set(["default"]), completed: new Set(), renderedTurnCount: 0, draft: "" },
    { online: true, selectedId: "default", observedGen: "", conversations: new Set(["default"]), completed: new Set(), renderedTurnCount: 0, draft: "" },
  ];

  const clearPanel = (p: PanelModel, list: Iterable<string>, gen: string) => {
    p.observedGen = gen;
    p.selectedId = "default";
    p.conversations = new Set(list);
    p.completed.clear();
    p.renderedTurnCount = 0;
    p.draft = "";
  };

  const broadcastBg = (p: PanelModel) => {
    if (didMissClearGeneration(p.observedGen, bgClearGen || undefined)) {
      clearPanel(p, bgSummaries, bgClearGen);
      return;
    }
    const list = [...bgSummaries].map(summary);
    const effectiveKnown = fault === "unconditional_prune" ? true : bgListKnown;
    for (const id of pruneStaleConversationIds(p.conversations, list, effectiveKnown)) {
      p.conversations.delete(id);
      p.completed.delete(id);
    }
    for (const id of bgSummaries) p.conversations.add(id);
    if (effectiveKnown && bgSummaries.size > 0 && !p.conversations.has(p.selectedId)) {
      p.selectedId = "default";
      p.renderedTurnCount = 0;
      p.draft = "";
    }
  };

  for (let step = 0; step < 80; step++) {
    const op = Math.floor(rand() * 7);
    const idx = rand() < 0.5 ? 0 : 1;
    const panel = panels[idx];

    if (op === 0) {
      const id = `conv-${nextConv++}`;
      hostConversations.add(id);
      bgSummaries = new Set(hostConversations);
      bgListKnown = true;
      bgSelectedId = id;
      for (const p of panels) {
        if (p.online) {
          p.conversations.add(id);
          if (p === panel) {
            p.selectedId = id;
            p.renderedTurnCount = 1;
            p.draft = `draft-${id}`;
          }
        }
      }
    } else if (op === 1) {
      for (const id of hostConversations) {
        if (id !== panel.selectedId && panel.online) panel.completed.add(id);
      }
    } else if (op === 2) {
      panel.online = false;
    } else if (op === 3) {
      bgSummaries = new Set();
      bgListKnown = false;
      for (const p of panels) {
        if (p.online) {
          broadcastBg(p);
          assert.ok(
            [...hostConversations].every(id => !p.conversations.has(id) || p.conversations.size > 0),
            `seed=${seed} step=${step}: 冷启动未加载完列表时不得把在线侧栏会话清空`,
          );
        }
      }
      bgSummaries = new Set(hostConversations);
      bgListKnown = true;
      for (const p of panels) if (p.online) broadcastBg(p);
    } else if (op === 4) {
      hostConversations = new Set(["default"]);
      bgSummaries = new Set(["default"]);
      bgListKnown = true;
      bgClearGen = `gen-${nextGen++}`;
      bgSelectedId = "default";
      for (const p of panels) {
        if (p.online) clearPanel(p, bgSummaries, bgClearGen);
      }
    } else if (op === 5) {
      if (!panel.online) {
        panel.online = true;
        const resolution = fault === "resurrect_on_sync"
          ? { missedClear: false, targetId: panel.selectedId, shouldSelectInPanel: true }
          : resolveBackgroundSyncTarget({
              selectedConversationId: bgSelectedId,
              clearGeneration: bgClearGen,
              listKnown: bgListKnown,
              knownIds: bgSummaries,
              requestedId: panel.selectedId,
              validRequestedId: true,
              panelClearGeneration: panel.observedGen ?? undefined,
            });
        if (resolution.shouldSelectInPanel) {
          bgSelectedId = resolution.targetId;
          if (bgListKnown && resolution.targetId !== "default") bgSummaries.add(resolution.targetId);
        }
        if (resolution.missedClear) clearPanel(panel, bgSummaries, bgClearGen);
        broadcastBg(panel);
      }
    } else {
      bgSummaries = new Set(hostConversations);
      bgListKnown = true;
      for (const p of panels) if (p.online) broadcastBg(p);
    }

    if (bgListKnown) {
      assert.ok(
        hostConversations.has(bgSelectedId),
        `seed=${seed} step=${step}: 后台当前选中会话 ${bgSelectedId} 必须存在于宿主会话集`,
      );
      for (const [pIdx, p] of panels.entries()) {
        if (!p.online) continue;
        assert.deepEqual(
          [...p.conversations].sort(),
          [...hostConversations].sort(),
          `seed=${seed} step=${step} panel=${pIdx}: 在线侧栏会话集必须与权威宿主一致`,
        );
        assert.ok(
          hostConversations.has(p.selectedId),
          `seed=${seed} step=${step} panel=${pIdx}: 在线侧栏不得停留在已删除会话 ${p.selectedId}`,
        );
        if (bgClearGen && hostConversations.size === 1 && p.renderedTurnCount > 0 && p.observedGen !== bgClearGen) {
          assert.fail(`seed=${seed} step=${step} panel=${pIdx}: 清空后重连侧栏残留旧消息`);
        }
      }
    }
  }
}

test("conversation sync preserves invariants across 50 randomized multi-panel sleep/clear/reconnect seeds", () => {
  for (let seed = 1; seed <= 50; seed++) {
    runProtocolSequence(seed, "none");
  }
});

test("planted faults violate conversation sync invariants as negative controls", () => {
  assert.throws(() => {
    for (let seed = 1; seed <= 25; seed++) runProtocolSequence(seed, "resurrect_on_sync");
  }, /宿主会话集|不得停留在已删除会话/);

  const existing = ["default", "conv-1"];
  assert.deepEqual(pruneStaleConversationIds(existing, [], false), [], "冷启动空列表不应删会话");
  assert.deepEqual(pruneStaleConversationIds(existing, [], true), ["default", "conv-1"], "权威空列表才会删会话");
});
