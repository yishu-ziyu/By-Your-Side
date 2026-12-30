import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration } from "./steps.js";
import { VoiceDiagnosticLog } from "./voice-diagnostic.js";

test("步骤用时不出现 60 秒", () => {
  assert.deepEqual([119_600, 179_600, 61_000, 59_400].map(ms => formatDuration(ms)), ["2m 0s", "3m 0s", "1m 1s", "59s"]);
});

test("语音诊断：同一句「出现过异常」只说一次", () => {
  const log = new VoiceDiagnosticLog();
  const capture = { endedAt: 1, samples: 1, upstream: [], notes: [{ code: "closed", at: 1 }, { code: "drop", at: 1 }, { code: "timeout", at: 1 }] };
  assert.equal(log.status(capture as never).reasons.filter(reason => reason === "出现过异常").length, 1);
});

test("语音诊断：导出时去掉能识别出的密码和密钥，核对结果照旧", () => {
  const log = new VoiceDiagnosticLog();
  const said = "密码是 say_a1，帮我登录";
  log.sessionStarted({ voiceId: "voice-1", conversationId: "conversation-1", diagnostic: true });
  log.confirmedBy({ sampleRate: 24_000, maxSeconds: 60 });
  log.captureStarted({ turn: 1, sampleRate: 24_000, track: null });
  log.apply({ type: "asr", turn: 1, itemId: "item-1", outcome: "current", text: said });
  log.apply({ type: "forward", turn: 1, itemId: "item-1", text: said });
  log.textEvent("user", 1, said);
  const exported = log.exportJSON();
  assert.doesNotMatch(exported, /say_a1/);
  assert.match(exported, /帮我登录/);
  assert.equal(JSON.parse(exported).captures[0].checks.rawMatchesForward, true);
});
