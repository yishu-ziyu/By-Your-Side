import assert from "node:assert/strict";
import test from "node:test";
import type { AgentUiEvent } from "../../../shared/protocol.js";
import type { PanelHistoryEntry } from "../relay.js";
import {
  MAX_DURABLE_SLOTS_PER_TURN,
  MAX_VISIBLE_CARD_ACTIONS,
  classifyAgentEvent,
  countDurableSlots,
  createEmptyProjection,
  isForkDecisionSuppressed,
  projectConversationTurns,
  reduceProjection,
  shouldShowTurnPageChip,
  splitCardActions,
} from "./turn-projection.js";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function randomHistory(seed: number, length: number): PanelHistoryEntry[] {
  const next = rng(seed);
  const entries: PanelHistoryEntry[] = [];
  let seq = 0;

  const pushUser = (text: string, title: string, url: string) => {
    entries.push({
      seq: ++seq,
      item: { kind: "user", text, context: { title, url } },
    });
  };
  const pushEv = (event: AgentUiEvent) => {
    entries.push({
      seq: ++seq,
      item: { kind: "server", msg: { type: "agent_event", conversationId: "default", event } },
    });
  };

  const prompts = ["打开 youtube", "我有 YouTube 会员有什么用", "翻译这页", "总结当前页要点", "帮我看一下这段"];
  const pages = [
    ["By Your Side 外观与交互全景", "http://127.0.0.1:4870/bys-ui-atlas/"],
    ["YouTube", "https://www.youtube.com/"],
    ["CRISPR - Wikipedia", "https://en.wikipedia.org/wiki/CRISPR"],
  ] as const;

  pushUser(prompts[0]!, pages[0][0], pages[0][1]);

  for (let i = 0; i < length; i++) {
    const r = next();
    if (r < 0.16) {
      const p = prompts[Math.floor(next() * prompts.length)]!;
      const pg = pages[Math.floor(next() * pages.length)]!;
      pushUser(p, pg[0], pg[1]);
    } else if (r < 0.30) {
      pushEv({ kind: "tool_start", toolCallId: `tc-${i}`, name: "open_tab", params: {} });
    } else if (r < 0.42) {
      pushEv({
        kind: "user_delivery",
        delivery: { id: `ack-${i}`, conversationId: "default", runId: "r1", kind: "ack", text: "我会新开一个标签页。", status: "composed", composedAt: i },
      });
    } else if (r < 0.56) {
      pushEv({
        kind: "memory",
        action: "used",
        entries: [],
        tasks: [{ id: `t-${i}`, conversationId: "default", goal: "打开第二行第一个视频", revisions: [], hosts: ["youtube.com"], outcome: "complete", summary: "已打开", done: "已打开", unfinished: [], startedAt: i, endedAt: i }],
      });
    } else if (r < 0.66) {
      pushEv({ kind: "site_notes", host: "youtube.com", title: "YouTube", notes: ["点击跳过广告"] });
    } else if (r < 0.76) {
      pushEv({
        kind: "notice",
        message: "当前任务还在执行。要另开会话处理这个新任务吗？",
        receipt: {
          requestId: `fork-${i}`,
          conversationId: "default",
          source: "text",
          action: "start",
          runId: "r1",
          text: "我有会员",
          targetTitle: "默认",
          status: "rejected",
          message: "当前任务还在执行。要另开会话处理这个新任务吗？",
          updatedAt: i,
          newConversationRequest: { requestId: `fork-${i}`, conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "我有会员" },
        },
      });
    } else if (r < 0.88) {
      pushEv({
        kind: "user_delivery",
        delivery: { id: `rep-${i}`, conversationId: "default", runId: "r1", kind: "reply", text: `回答 ${i}`, status: "composed", composedAt: i },
      });
    } else {
      pushEv({ kind: "agent_end" });
    }
  }

  pushEv({ kind: "agent_end" });
  return entries;
}

test("TurnProjection 性质：实时增量与批量重放同构、单回合永不超 4 槽、记忆不污染正文、定稿无瞬态残留", () => {
  for (const seed of [7, 19, 42, 99, 2026]) {
    const entries = randomHistory(seed, 80);

    let incremental = createEmptyProjection();
    for (const entry of entries) {
      incremental = reduceProjection(incremental, entry, "default");
      for (const turn of incremental.turns) {
        assert.ok(countDurableSlots(turn) <= MAX_DURABLE_SLOTS_PER_TURN, `seed=${seed} slots<=4`);
      }
    }

    const replayed = projectConversationTurns(entries, "default");
    assert.deepEqual(incremental, replayed, `seed=${seed} live == replay`);

    assert.equal(replayed.ephemeralStatus, null, `seed=${seed} settled clears ephemeralStatus`);
    for (const turn of replayed.turns) {
      assert.ok(countDurableSlots(turn) <= MAX_DURABLE_SLOTS_PER_TURN);
      if (turn.settled) {
        assert.equal(turn.ephemeralAck, null, `seed=${seed} settled turn drops ephemeral ack`);
      }
    }
  }
});

test("shouldShowTurnPageChip：全局指令不挂无关当前页，显式指代或划词才显示", () => {
  assert.equal(
    shouldShowTurnPageChip({
      text: "打开 youtube",
      pageName: "By Your Side 外观与交互全景",
      pageTitleKey: "By Your Side 外观与交互全景\nhttp://127.0.0.1:4870/bys-ui-atlas/",
      prevPageTitleKey: null,
      hasSelection: false,
      hasExplicitPages: false,
    }),
    false,
  );
  assert.equal(
    shouldShowTurnPageChip({
      text: "我现在有 YouTube 的会员，但是我不知道会员有什么用",
      pageName: "By Your Side 外观与交互全景",
      pageTitleKey: "By Your Side 外观与交互全景\nhttp://127.0.0.1:4870/bys-ui-atlas/",
      prevPageTitleKey: null,
      hasSelection: false,
      hasExplicitPages: false,
    }),
    false,
  );
  assert.equal(
    shouldShowTurnPageChip({
      text: "翻译这页",
      pageName: "CRISPR - Wikipedia",
      pageTitleKey: "CRISPR - Wikipedia\nhttps://en.wikipedia.org/wiki/CRISPR",
      prevPageTitleKey: null,
      hasSelection: false,
      hasExplicitPages: false,
    }),
    true,
  );
  assert.equal(
    shouldShowTurnPageChip({
      text: "总结当前页",
      pageName: "CRISPR - Wikipedia",
      pageTitleKey: "CRISPR - Wikipedia\nhttps://en.wikipedia.org/wiki/CRISPR",
      prevPageTitleKey: "CRISPR - Wikipedia\nhttps://en.wikipedia.org/wiki/CRISPR",
      hasSelection: false,
      hasExplicitPages: false,
    }),
    false,
  );
  assert.equal(
    shouldShowTurnPageChip({
      text: "什么意思",
      pageName: "CRISPR - Wikipedia",
      pageTitleKey: "CRISPR - Wikipedia\nhttps://en.wikipedia.org/wiki/CRISPR",
      prevPageTitleKey: "CRISPR - Wikipedia\nhttps://en.wikipedia.org/wiki/CRISPR",
      hasSelection: true,
      hasExplicitPages: false,
    }),
    true,
  );
});

test("通道分级与卡片视觉预算：记忆走 inspector、普通忙锁另开会话被抑制、卡片按钮最多显 2 个", () => {
  assert.equal(classifyAgentEvent({ kind: "memory", action: "used", entries: [] }, "default").channel, "inspector");
  assert.equal(classifyAgentEvent({ kind: "site_notes", host: "x.com", notes: ["n"] }, "default").channel, "inspector");
  assert.equal(
    isForkDecisionSuppressed({
      requestId: "r1",
      conversationId: "default",
      source: "text",
      action: "start",
      runId: "run1",
      text: "会员有什么用",
      targetTitle: "默认",
      status: "rejected",
      message: "当前任务还在执行。要另开会话处理这个新任务吗？",
      updatedAt: 1,
      newConversationRequest: { requestId: "r1", conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "会员有什么用" },
    }),
    true,
  );
  assert.equal(
    isForkDecisionSuppressed({
      requestId: "r2",
      conversationId: "default",
      source: "text",
      action: "start",
      runId: "run1",
      text: "新问题",
      targetTitle: "默认",
      status: "rejected",
      message: "原来的网页关注还在进行。要另开会话处理这个新问题吗？",
      updatedAt: 1,
      newConversationRequest: { requestId: "r2", conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "新问题" },
    }),
    false,
  );
  assert.equal(
    isForkDecisionSuppressed({
      requestId: "r3",
      conversationId: "default",
      source: "text",
      action: "start",
      runId: "run1",
      text: "新问题",
      targetTitle: "默认",
      status: "rejected",
      message: "页面现在归你。请继续原任务，或另开会话。",
      updatedAt: 1,
      newConversationRequest: { requestId: "r3", conversationId: "default", source: "text", action: "start", expectedRunId: null, text: "新问题" },
    }),
    false,
  );

  const split = splitCardActions(["a", "b", "c", "d"]);
  assert.equal(split.visible.length, MAX_VISIBLE_CARD_ACTIONS);
  assert.deepEqual(split.overflow, ["c", "d"]);
});
