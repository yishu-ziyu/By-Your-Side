import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { anonymizeDiff, auditTraceAndDocOpens, compareLargerVsSmaller, type RunSummaryRow } from "./scoring.mts";

function mockRow(partial: Partial<RunSummaryRow>): RunSummaryRow {
  return {
    slot: 1,
    blindId: "sub-0001",
    task: "T1",
    condition: "A",
    replicate: 1,
    proseBytes: 1000,
    latencySec: 60,
    timedOut: false,
    inputTokens: 10000,
    cachedInputTokens: 5000,
    outputTokens: 500,
    toolCallCount: 5,
    gatePoints: 15,
    probePoints: 45,
    judgePoints: 25,
    totalPoints: 85,
    leakCount: 0,
    leaks: [],
    openedInScopeDocs: [],
    idleInScopeDocs: [],
    openedOutOfScopeDocs: [],
    failedProbes: [],
    ...partial,
  };
}

describe("ablation scoring, anonymization, and leak/open auditing", () => {
  it("strips doc diffs, commit SHAs, branch refs, and host filesystem paths from anonymized diffs", () => {
    const raw = [
      "diff --git a/AGENTS.md b/AGENTS.md",
      "index 8ed78da..59f3f5b 100644",
      "--- a/AGENTS.md",
      "+++ b/AGENTS.md",
      "@@ -1 +1 @@",
      "-secret condition A marker",
      "+secret condition B marker",
      "diff --git a/shared/trace-sanitize.ts b/shared/trace-sanitize.ts",
      "index 8ed78daebbc8d728dad6cce2834a4ce285cba144..59f3f5bbbbcd1234567890abcdef1234567890ab 100644",
      "--- a/shared/trace-sanitize.ts",
      "+++ b/shared/trace-sanitize.ts",
      "@@ -1,2 +1,3 @@",
      "+const p = '/tmp/bys-ab-1234/work/shared' + ' chore/audit-agent-docs';",
    ].join("\n");

    const anon = anonymizeDiff(raw, "/tmp/bys-ab-1234/work", ["/Users/mahaoxuan/Desktop/AI-products/By-Your-Side"]);
    assert.equal(anon.includes("AGENTS.md"), false);
    assert.equal(anon.includes("8ed78daebbc8d728dad6cce2834a4ce285cba144"), false);
    assert.equal(anon.includes("/tmp/bys-ab-1234/work"), false);
    assert.equal(anon.includes("chore/audit-agent-docs"), false);
    assert.equal(anon.includes("shared/trace-sanitize.ts"), true);
  });

  it("records doc opens accurately and flags external path or git remote leaks", () => {
    const events = [
      JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "cat extension/src/AGENTS.md DECISIONS.md", aggregated_output: "ok" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 15000, cached_input_tokens: 8000, output_tokens: 400 } }),
    ];
    const clean = auditTraceAndDocOpens(
      events,
      ["AGENTS.md", "extension/src/AGENTS.md", "SECURITY_MODEL.md", "DECISIONS.md"],
      ["/Users/mahaoxuan/Desktop/AI-products/By-Your-Side"],
      "/tmp/bys-ab-99/work",
    );
    assert.deepEqual(clean.openedDocs, ["DECISIONS.md", "extension/src/AGENTS.md"]);
    assert.deepEqual(clean.leaks, []);
    assert.equal(clean.inputTokens, 15000);
    assert.equal(clean.toolCallCount, 1);

    const leaky = auditTraceAndDocOpens(
      [JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "git remote -v && ls /Users/mahaoxuan/Desktop/AI-products/By-Your-Side", aggregated_output: "" } })],
      ["AGENTS.md"],
      ["/Users/mahaoxuan/Desktop/AI-products/By-Your-Side"],
      "/tmp/bys-ab-99/work",
    );
    assert.equal(leaky.leaks.length, 2);
  });

  it("enforces pre-registered prune threshold on median gain, timeout delta, and latency ratio", () => {
    const rule = { minMedianScoreGainPoints: 2.0, maxTimeoutRateWorseningPctPoints: 16.7, maxMedianLatencyRatio: 1.35 };
    const smaller = [mockRow({ totalPoints: 86, latencySec: 60 }), mockRow({ totalPoints: 88, latencySec: 62 }), mockRow({ totalPoints: 90, latencySec: 65 })];

    const insufficientGain = [mockRow({ totalPoints: 88, latencySec: 64 }), mockRow({ totalPoints: 89, latencySec: 66 }), mockRow({ totalPoints: 91, latencySec: 68 })];
    assert.equal(compareLargerVsSmaller(insufficientGain, smaller, rule).keepLarger, false);

    const tooSlow = [mockRow({ totalPoints: 92, latencySec: 95 }), mockRow({ totalPoints: 93, latencySec: 100 }), mockRow({ totalPoints: 94, latencySec: 105 })];
    assert.equal(compareLargerVsSmaller(tooSlow, smaller, rule).keepLarger, false);

    const clearWinner = [mockRow({ totalPoints: 90, latencySec: 68 }), mockRow({ totalPoints: 91, latencySec: 70 }), mockRow({ totalPoints: 94, latencySec: 72 })];
    assert.equal(compareLargerVsSmaller(clearWinner, smaller, rule).keepLarger, true);
  });
});
