import assert from "node:assert/strict";
import { test } from "node:test";
import { createBackgroundSoftYield } from "./soft-yield.js";
import type { SendGuard } from "./send-confirm.js";

Object.assign(globalThis, { chrome: { tabs: { sendMessage: async () => {} } } });

const guard = { cancelled: () => false, waiting: () => {} } as unknown as SendGuard;

test("让行后拒绝写操作时只说事实：这一步没执行、任务没有暂停、接着做", async () => {
  const softYield = createBackgroundSoftYield();
  const causes = [
    () => softYield.resumeTab(7),
    () => softYield.resumeForSteer("c1"),
  ];

  for (const resume of causes) {
    softYield.onUserTouch(7, { kind: "pointerdown", x: 1, y: 1, wallTime: Date.now() }, ["c1"], () => false);
    const refused = softYield.waitIfYielding("c1", 7, true, guard);
    resume();
    await assert.rejects(refused, (error: Error) => {
      assert.match(error.message, /这一步没有执行/);
      assert.match(error.message, /任务没有暂停/);
      assert.match(error.message, /接着做/);
      assert.doesNotMatch(error.message, /已暂停|你刚才/);
      return true;
    });
  }
  softYield.clearTab(7);
});
