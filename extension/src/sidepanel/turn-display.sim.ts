import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_VISIBLE_CARD_ACTIONS,
  isForkDecisionSuppressed,
  shouldShowTurnPageChip,
  splitCardActions,
} from "./turn-display.js";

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

test("回执与卡片按钮：普通忙锁另开会话被抑制、卡片按钮最多显 2 个", () => {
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
