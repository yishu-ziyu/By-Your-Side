import assert from "node:assert/strict";
import { parseTaskRouting, taskInputClauses } from "./task-routing.js";

const text = "引用 1「甲，乙」：为什么\n引用 2「丙」：成立吗";
const start = { action: "start", taskId: null };

assert.ok(taskInputClauses(text).length > 1);
assert.deepEqual(taskInputClauses(text, true), [text], "带引用的消息不切开");
assert.equal(parseTaskRouting(JSON.stringify({ steps: [start] }), [], text, true)[0]!.text, text);
assert.throws(() => parseTaskRouting(JSON.stringify({ steps: [{ ...start, clauses: [0] }, start] }), [], text, true), "不能把两块分给两件事");
console.log("PASS 带引用的消息整条分派");
