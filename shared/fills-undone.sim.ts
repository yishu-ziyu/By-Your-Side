import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLiveTabActivityForModel, isLiveTabActivityPayload, TabActivityEngine, type LiveTabActivityPayload } from "./tab-activity.js";

test("撤回作为一条页面动态事实送给模型，写明撤回了哪些栏", () => {
  const engine = new TabActivityEngine(() => 1000);
  const payload = (engine as Partial<{ noteFillsUndone(tabId: number, fields: string[]): LiveTabActivityPayload }>).noteFillsUndone?.call(engine, 7, ["Customer name", "Pizza Size"]) ?? null;
  assert.ok(isLiveTabActivityPayload(payload), "撤回应当能走页面动态通道");
  const text = formatLiveTabActivityForModel(payload);
  assert.match(text, /restore button/);
  assert.ok(text.includes("Customer name") && text.includes("Pizza Size"));
});
