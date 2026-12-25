import assert from "node:assert/strict";
import { test } from "node:test";
import { answerUiNet } from "./answer-ui-net.js";

test("断网时没找到图片，恢复后再找同一个地方会重新去找", async () => {
  let asked = 0;
  Object.assign(globalThis, { fetch: async () => { asked += 1; throw new TypeError("Failed to fetch"); } });
  assert.deepEqual(await answerUiNet("photos", "西湖"), []);
  const before = asked;
  await answerUiNet("photos", "西湖");
  assert.ok(asked > before);
});
