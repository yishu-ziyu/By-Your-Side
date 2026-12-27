import {test} from "node:test";
import assert from "node:assert/strict";
import {VoicePlanStore} from "./voice-plan-store.js";

test("清空后旧语音计划不能覆盖重建的同名计划或删除它的运行标志", async () => {
  const store = new VoicePlanStore();
  let finish!: () => void;
  let release!: () => void;
  const old = store.run("voice", "one", {}, async () => {
    await new Promise<void>(done => { finish = done; });
    return {kind:"clarify",message:"old"};
  });
  await Promise.resolve();
  store.clear();
  const current = store.run("voice", "one", {}, async () => {
    await new Promise<void>(done => { release = done; });
    return {kind:"clarify",message:"current"};
  });
  await Promise.resolve();
  finish();
  await old;
  assert.equal(store.busy, true);
  assert.doesNotMatch(JSON.stringify(store.get("voice","one")), /"old"/);
  release();
  const result = await current;
  assert.ok(result.kind === "clarify" && result.message === "current");
  assert.equal(store.busy,false);
});

test("语音计划在执行前已清空就不启动", async () => {
  const store = new VoicePlanStore();
  let calls = 0;
  const work = store.run("voice", "two", {}, async () => { calls++; return {kind:"clarify",message:"late"}; });
  store.clear();
  await work;
  assert.equal(calls,0);
  assert.equal(store.get("voice","two"),undefined);
});
