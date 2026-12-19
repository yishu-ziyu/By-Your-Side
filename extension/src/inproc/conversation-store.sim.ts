import assert from "node:assert/strict";
import { test } from "node:test";
import { validSummaries } from "./conversation-store.js";

test("conversation-store validSummaries 保留 isUntitled 与 unread 布尔字段并重置运行态", () => {
  const restored = validSummaries([
    {
      id: "conv-unread",
      title: "新会话",
      createdAt: 1000,
      updatedAt: 2000,
      state: "running",
      mode: "act",
      isUntitled: false,
      unread: true,
    },
    {
      id: "conv-legacy",
      title: "旧存档",
      createdAt: 1000,
      updatedAt: 1500,
      state: "idle",
      mode: "act",
    },
  ]);

  assert.equal(restored.length, 2);
  assert.equal(restored[0]?.state, "idle");
  assert.equal(restored[0]?.isUntitled, false);
  assert.equal(restored[0]?.unread, true);
  assert.equal(restored[1]?.isUntitled, undefined);
  assert.equal(restored[1]?.unread, undefined);
});
