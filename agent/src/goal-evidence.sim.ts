import assert from "node:assert/strict";
import { test } from "node:test";
import { allowsGoalRepairTool } from "./continue-policy.js";
import { recordHostGoalCheck, type GoalCheckInput } from "./goal-check.js";
import { readsBehind } from "./goal-evidence.js";

const reads = (...texts: string[]) => texts.map(text => ({ text }));

test("the read an answer rests on stays with the checker however many came after it", () => {
  const source = '{"title":"Shanghai Handbook","downloads":4700}', noise = Array.from({ length: 9 }, (_, i) => `empty page ${i}`);
  const kept = readsBehind(reads(source, ...noise), "最高的是《Shanghai Handbook》，约 4,700 次。", 6).map(read => read.text);
  assert.deepEqual(kept, [source, ...noise.slice(-5)]);
  assert.deepEqual(readsBehind(reads(...noise), "没有数字的回答", 6).map(read => read.text), noise.slice(-6));
});

test("an older read does not push out one that already backs the answer", () => {
  const texts = ["A 111", "B 222", "C 333"];
  assert.deepEqual(readsBehind(reads(...texts), "111、222、333", 2).map(read => read.text), ["B 222", "C 333"]);
  assert.deepEqual(readsBehind(reads("旧 222", "新 222", "x"), "222", 2).map(read => read.text), ["新 222", "x"]);
});

test("while an answer is being corrected, reading an address again is allowed and sending is not", () => {
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/" }), true);
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/", method: "post" }), false);
  assert.equal(allowsGoalRepairTool("fetch", { url: "https://a.example/", body: "x" }), false);
  assert.equal(allowsGoalRepairTool("click", {}), false);
});

test("one long page does not leave the read that proves the answer with nothing", () => {
  let sent = "";
  const input = { copies: [], goal: ["浏览量最高的是哪本"], lastReply: "《Shanghai Handbook》，4,700 次", page: null, observations: [
    { tool: "fetch", text: `{"title":"Shanghai Handbook","downloads":4700,"rest":"${"y".repeat(3_000)}"}` },
    { tool: "snapshot", text: `Shanghai Handbook ${"z".repeat(40_000)}` },
    { tool: "fetch", text: `Beta Phone is waterproof ${"x".repeat(30_000)}` },
  ] } as unknown as GoalCheckInput;
  recordHostGoalCheck({ provider: "p", id: "m", reasoning: false } as never, input, "sim", { status: "done", remaining: null }, { checkId: "c", record: (event: { input?: unknown }) => { sent = event.input as string; } } as never);
  const seen = (JSON.parse(sent) as { observations: Array<{ text: string }> }).observations.map(item => item.text);
  assert.ok(seen.some(text => text.includes("4700") && text.length > 3_000), "含证据的那份完整");
  assert.ok(seen.some(text => text.includes("waterproof") && text.length > 2_000), "没有数字的那份也留一部分");
  assert.ok(seen.reduce((sum, text) => sum + text.length, 0) <= 16_500);
});
