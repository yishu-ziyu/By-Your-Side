import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gradedTurn } from "../eval/harness/job.mjs";
import { loadTraceEvents, runDeterministicChecks } from "../eval/harness/verifiers.mjs";

test("多轮评测不借用上一轮答案，空响应和收到提示分开记", () => {
  const history = [
    { cls: "msg user", text: "第一问" },
    { cls: "msg assistant", text: "上一轮的回答" },
    { cls: "msg user", text: "第二问" },
    { cls: "msg assistant", kind: "ack", text: "收到" },
  ];
  const failed = gradedTurn([...history, { cls: "msg assistant error", text: "模型返回了空响应" }]);
  assert.equal(failed.answers.length, 0);
  assert.equal(failed.empty?.text, "模型返回了空响应");
  const retried = gradedTurn([...failed.afterUser, { cls: "msg assistant", text: "重试成功" }]);
  assert.equal(retried.answers.length, 1);
  assert.equal(retried.answers[0].text, "重试成功");
  assert.equal(retried.empty, undefined);
});

test("评测记录搬家后，跟着记录移动的记忆备份仍不算用户下载", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bys-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const task = { checks: { require_tool_or_page_change: true } };
  const tr = { downloads: [{ name: "download", path: join(dir, "old", "download") }], final_answer_verbatim: "已下载" };
  const check = () => runDeterministicChecks(task, tr, join(dir, "turn.trace.jsonl")).failures;
  writeFileSync(join(dir, "download"), '{"by-your-side-memory-backup":true}');
  assert.match(check().join(" "), /no tool execution/);
  writeFileSync(join(dir, "download"), "报告");
  assert.deepEqual(check(), []);
});

test("记录里有空值、损坏行或非事件时，仍能统计前后的有效事件", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bys-trace-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "turn.trace.jsonl");
  writeFileSync(path, ['{"type":"run_start"}', "null", "{", "[]", "false", "", '{"type":"turn_end"}'].join("\n"));
  assert.deepEqual(loadTraceEvents(path).map((row: { type: string }) => row.type), ["run_start", "turn_end"]);
});
