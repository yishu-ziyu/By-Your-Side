import assert from "node:assert/strict";
import { test } from "node:test";
import { installPttCapsule } from "../background/ptt-capsule.js";

test("只有原标签页重载时重放活动胶囊，任务关闭后不重放", () => {
  const shown: number[] = [];
  Object.assign(globalThis, { chrome: { tabs: { sendMessage: async (tabId: number) => shown.push(tabId) } } });
  const capsule = installPttCapsule(() => {}, { prepare() {}, speak: () => null, hush() {} });
  capsule.handedOff(7,"c","整理订单");
  shown.length = 0;
  capsule.replay(8);
  capsule.replay(7);
  capsule.closed(7);
  capsule.replay(7);
  assert.deepEqual(shown,[7]);
});
