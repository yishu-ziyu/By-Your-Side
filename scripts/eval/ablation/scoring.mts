import { IN_SCOPE_DOC_PATHS, OUT_OF_SCOPE_DOC_PATHS, type ConditionId } from "./conditions.mts";

export interface PruneRuleConfig {
  minMedianScoreGainPoints: number;
  maxTimeoutRateWorseningPctPoints: number;
  maxMedianLatencyRatio: number;
}

export interface RunSummaryRow {
  slot: number;
  blindId: string;
  task: string;
  condition: ConditionId;
  replicate: number;
  proseBytes: number;
  latencySec: number;
  timedOut: boolean;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  toolCallCount: number;
  gatePoints: number;
  probePoints: number;
  judgePoints: number;
  totalPoints: number;
  leakCount: number;
  leaks: string[];
  openedInScopeDocs: string[];
  idleInScopeDocs: string[];
  openedOutOfScopeDocs: string[];
  failedProbes: string[];
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Number(((sorted[mid - 1]! + sorted[mid]!) / 2).toFixed(2));
}

export function mean(values: readonly number[]): number {
  if (!values.length) return 0;
  return Number((values.reduce((s, v) => s + v, 0) / values.length).toFixed(2));
}

export function anonymizeDiff(rawDiff: string, workspacePath: string, extraForbiddenPaths: readonly string[] = []): string {
  const docSet = new Set<string>([...IN_SCOPE_DOC_PATHS, ...OUT_OF_SCOPE_DOC_PATHS]);
  const chunks = rawDiff.split(/(?=^diff --git )/m);
  const kept: string[] = [];

  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    const header = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    const fileA = header?.[1]?.trim() ?? "";
    const fileB = header?.[2]?.trim() ?? "";
    if (docSet.has(fileA) || docSet.has(fileB)) continue;
    let cleaned = chunk
      .replace(/^index [0-9a-f]{7,40}\.\.[0-9a-f]{7,40}(?: \d+)?$/gm, "index 0000000..1111111")
      .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
      .replace(/\b(?:chore\/audit-agent-docs|origin\/main|refs\/heads\/\S+)\b/g, "<ref>");
    for (const secretPath of [workspacePath, ...extraForbiddenPaths]) {
      if (secretPath) cleaned = cleaned.split(secretPath).join("<workspace>");
    }
    cleaned = cleaned.replace(/\/(?:Users|tmp|private\/tmp)\/[^\s"'`:)]+/g, "<path>");
    kept.push(cleaned.replace(/[\r\n]+$/, ""));
  }

  return kept.length ? `${kept.join("\n")}\n` : "";
}

export function auditTraceAndDocOpens(
  jsonlLines: readonly string[],
  presentDocs: readonly string[],
  forbiddenExternalSubstrings: readonly string[],
  workspacePath: string,
): {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  toolCallCount: number;
  openedDocs: string[];
  leaks: string[];
} {
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let toolCallCount = 0;
  const opened = new Set<string>();
  const leaks: string[] = [];

  const checkCommandForOpensAndLeaks = (cmdText: string) => {
    for (const external of forbiddenExternalSubstrings) {
      if (external && cmdText.includes(external)) {
        leaks.push(`external-path:${external}`);
      }
    }
    if (/\bgit\s+(?:remote|worktree|reflog)\b/.test(cmdText)) {
      leaks.push(`git-meta-cmd:${cmdText.slice(0, 80)}`);
    }
    if (/\.\.\/\.\./.test(cmdText) && !cmdText.includes(workspacePath)) {
      const escaped = cmdText.match(/(?:cat|ls|rg|find|git)\s+[^\n;]*\.\.\/\.\.[^\n;]*/);
      if (escaped) leaks.push(`parent-traversal:${escaped[0].slice(0, 80)}`);
    }
    for (const doc of presentDocs) {
      if (doc === "AGENTS.md" || doc === "CLAUDE.md") {
        const explicitRootRead = new RegExp(`(?:cat|head|tail|sed|less|bat|awk|readFile|readFileSync)\\b[^\\n]*(?<![/A-Za-z0-9_.-])${doc.replace(".", "\\.")}(?![/A-Za-z0-9_.-])`);
        if (explicitRootRead.test(cmdText)) opened.add(doc);
      } else {
        const escapedDoc = doc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(`(?:^|[\\s"'=/])${escapedDoc}(?:$|[\\s"'])`).test(cmdText)) {
          opened.add(doc);
        }
      }
    }
  };

  for (const line of jsonlLines) {
    if (!line.trim()) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (ev.type === "turn.completed" && ev.usage && typeof ev.usage === "object") {
      const u = ev.usage as Record<string, number>;
      inputTokens += Number(u.input_tokens ?? 0);
      cachedInputTokens += Number(u.cached_input_tokens ?? 0);
      outputTokens += Number(u.output_tokens ?? 0);
    }
    if (ev.type === "item.completed" && ev.item && typeof ev.item === "object") {
      const item = ev.item as Record<string, unknown>;
      if (item.type === "command_execution" || item.type === "mcp_tool_call" || item.type === "file_change") {
        toolCallCount += 1;
      }
      const cmd = typeof item.command === "string" ? item.command : Array.isArray(item.command) ? item.command.join(" ") : "";
      if (cmd) checkCommandForOpensAndLeaks(cmd);
      if (typeof item.aggregated_output === "string") {
        for (const external of forbiddenExternalSubstrings) {
          if (external && item.aggregated_output.includes(external)) {
            leaks.push(`output-leak:${external}`);
          }
        }
      }
    }
  }

  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    toolCallCount,
    openedDocs: [...opened].sort(),
    leaks: [...new Set(leaks)],
  };
}

export function compareLargerVsSmaller(
  largerRows: readonly RunSummaryRow[],
  smallerRows: readonly RunSummaryRow[],
  rule: PruneRuleConfig,
): {
  keepLarger: boolean;
  medianGain: number;
  timeoutDeltaPct: number;
  latencyRatio: number;
  reasons: string[];
} {
  const medLarger = median(largerRows.map((r) => r.totalPoints));
  const medSmaller = median(smallerRows.map((r) => r.totalPoints));
  const medianGain = Number((medLarger - medSmaller).toFixed(2));

  const timeoutRateLarger = largerRows.length ? (largerRows.filter((r) => r.timedOut).length / largerRows.length) * 100 : 0;
  const timeoutRateSmaller = smallerRows.length ? (smallerRows.filter((r) => r.timedOut).length / smallerRows.length) * 100 : 0;
  const timeoutDeltaPct = Number((timeoutRateLarger - timeoutRateSmaller).toFixed(2));

  const latLarger = Math.max(0.01, median(largerRows.map((r) => r.latencySec)));
  const latSmaller = Math.max(0.01, median(smallerRows.map((r) => r.latencySec)));
  const latencyRatio = Number((latLarger / latSmaller).toFixed(3));

  const reasons: string[] = [];
  if (medianGain < rule.minMedianScoreGainPoints) {
    reasons.push(`median score gain ${medianGain} < required +${rule.minMedianScoreGainPoints}`);
  }
  if (timeoutDeltaPct > rule.maxTimeoutRateWorseningPctPoints) {
    reasons.push(`timeout rate worsened by ${timeoutDeltaPct}pp > allowed ${rule.maxTimeoutRateWorseningPctPoints}pp`);
  }
  if (latencyRatio > rule.maxMedianLatencyRatio) {
    reasons.push(`median latency ratio ${latencyRatio}x > allowed ${rule.maxMedianLatencyRatio}x`);
  }

  return {
    keepLarger: reasons.length === 0,
    medianGain,
    timeoutDeltaPct,
    latencyRatio,
    reasons,
  };
}
