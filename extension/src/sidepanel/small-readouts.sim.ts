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
