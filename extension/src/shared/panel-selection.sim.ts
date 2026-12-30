import assert from "node:assert/strict";
import test from "node:test";
import { resolveBackgroundSyncTarget, resolvePanelSelection } from "./conversation-sync.js";

const LISTED = new Set(["default", "older", "reading"]);

type Up = { select?: true; id: string; selection: number; blank: boolean };
type Down = { id: string; selection: number };

// WHY: 两个方向各排一条队，自己决定谁先送达；切换规则用产品里的两个函数。
function pair(start: string) {
  const up: Up[] = [], down: Down[] = [];
  const panel = { selected: start, blankId: null as string | null, issued: 0 };
  const background = { selected: start, selection: 0 };
  const choose = (id: string) => {
    if (id !== panel.blankId) panel.blankId = null;
    panel.selected = id;
    panel.issued += 1;
    const message = { id, selection: panel.issued, blank: id === panel.blankId };
    up.push({ ...message, select: true }, message);
  };
  return {
    panel, down, choose,
    clickNew() { panel.blankId = "blank"; choose("blank"); },
    broadcast() { down.push({ id: background.selected, selection: background.selection }); },
    openFromPage(id: string) { background.selected = id; this.broadcast(); },
    backgroundReads() {
      const message = up.shift()!;
      background.selection = message.selection;
      background.selected = message.select ? message.id : resolveBackgroundSyncTarget({
        selectedConversationId: background.selected, clearGeneration: "", listKnown: true, knownIds: LISTED,
        requestedId: message.id, validRequestedId: true, requestedBlank: message.blank,
      }).targetId;
      this.broadcast();
    },
    panelReads() {
      const message = down.shift()!;
      const next = resolvePanelSelection({
        selectedConversationId: message.id, selection: message.selection, issuedSelection: panel.issued,
        listKnown: true, knownIds: LISTED, blankId: panel.blankId,
      });
      if (next !== null && next !== panel.selected) choose(next);
    },
    settle() {
      for (let step = 0; step < 100 && (up.length || down.length); step++) {
        if (down.length) this.panelReads();
        else this.backgroundReads();
      }
      return up.length + down.length;
    },
  };
}

test("点新建之前发出的会话列表迟到，不会把侧栏带回旧会话", () => {
  const link = pair("reading");
  link.broadcast();
  link.clickNew();
  link.panelReads();
  assert.equal(link.panel.selected, "blank");
  assert.equal(link.settle(), 0, "两边收敛，不来回切换");
  assert.equal(link.panel.selected, "blank");
});

test("连续切换以最后一次为准", () => {
  const link = pair("reading");
  link.choose("older");
  link.backgroundReads();
  link.clickNew();
  assert.equal(link.settle(), 0);
  assert.equal(link.panel.selected, "blank");
  link.broadcast();
  link.choose("older");
  assert.equal(link.settle(), 0);
  assert.equal(link.panel.selected, "older");
});

test("后台处理完点击后，从网页打开的会话仍会切过来", () => {
  const link = pair("reading");
  link.clickNew();
  link.settle();
  link.openFromPage("older");
  assert.equal(link.settle(), 0);
  assert.equal(link.panel.selected, "older");
});

test("首次打开恢复上次会话，已删除的会话回到默认会话", () => {
  const input = { issuedSelection: 0, listKnown: true, knownIds: LISTED, blankId: null };
  assert.equal(resolvePanelSelection({ ...input, selectedConversationId: "reading" }), "reading");
  assert.equal(resolvePanelSelection({ ...input, selectedConversationId: "deleted" }), "default");
});

test("后台重启后重连，空白新会话留在原处，已删除的会话不会复活", () => {
  const input = { selectedConversationId: "reading", clearGeneration: "", listKnown: true, knownIds: LISTED, validRequestedId: true };
  assert.equal(resolveBackgroundSyncTarget({ ...input, requestedId: "blank", requestedBlank: true }).targetId, "blank");
  assert.equal(resolveBackgroundSyncTarget({ ...input, requestedId: "deleted" }).targetId, "default");
  assert.equal(resolveBackgroundSyncTarget({ ...input, requestedId: "blank", requestedBlank: true, clearGeneration: "new", panelClearGeneration: "old" }).targetId, "default");
});
