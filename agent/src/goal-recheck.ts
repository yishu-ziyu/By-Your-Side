import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";
import { redactCredentialText } from "../../shared/untrusted.js";
import type { CheckPage } from "./answer-check-host.js";
import type { ContinuePolicy } from "./continue-policy.js";
import { checkGoal, goalReadEvidence, recordHostGoalCheck, recordUnavailableGoalCheck, type GoalCheckInput, type GoalCheckTraceContext, type GoalVerdict, type GoalVerification, type GoalVerificationTarget } from "./goal-check.js";
import { goalEvidence, GOAL_PAGE_EVIDENCE_CHARS } from "./goal-evidence.js";
import type { SideCallHost } from "./side-judgment.js";

const READ_TIMEOUT_MS = 4_000;
const READ_BUDGET_CHARS = 64_000;

export interface RecheckContext {
  model: Model<Api>;
  side: SideCallHost;
  headers: Record<string, string> | undefined;
  trace: GoalCheckTraceContext;
  page: CheckPage | null;
  runId: string | null;
  tabId: number | null;
  pageText: string;
  endedOn: string;
  priorReads: readonly GoalVerificationTarget[];
  policy: Pick<ContinuePolicy, "seenEvidence">;
  progressVersion: () => number;
  current: () => boolean;
  record: (data: Record<string, unknown>) => void;
}

type ElementRead = { target: string; tabId: number; data: string; content: string };
type ReadOutcome = ElementRead | "unreadable" | "covered_by_snapshot" | null;
type Evidence = { reads: GoalVerification["reads"]; contents: string[]; page: GoalCheckInput["page"]; failed: boolean };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
const textIn = (value: unknown, key: string): string | null => isObject(value) && typeof value[key] === "string" ? value[key] : null;
const withoutRefs = (text: string) => text.replace(/\[ref=\d+\]/g, "");

async function readTarget(page: CheckPage, tabId: number, probe: GoalVerificationTarget, context: RecheckContext): Promise<ReadOutcome> {
  const { target } = probe;
  const readTabId = probe.tabId ?? tabId;
  const unreadable = target === "body" && readTabId === tabId ? "covered_by_snapshot" : "unreadable";

  if (!context.current()) return null;

  try {
    let referencePage = context.pageText;

    if (readTabId !== tabId) {
      referencePage = textIn(await page.call("snapshot", { tabId: readTabId }, READ_TIMEOUT_MS), "text") ?? "";

      if (!context.current()) return null;
    }

    if (target.startsWith("@") && (!/^@\d+$/.test(target) || !referencePage.includes(`[ref=${target.slice(1)}]`))) return unreadable;
    const value = await page.call("read_element", { tabId: readTabId, target }, READ_TIMEOUT_MS);
    const evidence = goalReadEvidence(value);

    if (evidence === null) return unreadable;

    return { target, tabId: readTabId, data: redactCredentialText(evidence), content: textIn(value, "value") ?? textIn(value, "text") ?? "" };
  } catch {
    return unreadable;
  }
}

async function readTargets(evidence: Evidence, targets: readonly GoalVerificationTarget[], page: CheckPage, tabId: number, context: RecheckContext): Promise<void> {
  let size = 0;

  for (const read of await Promise.all(targets.map(probe => readTarget(page, tabId, probe, context)))) {
    if (!read) return;

    if (read === "covered_by_snapshot") continue;

    if (read === "unreadable" || size + read.data.length > READ_BUDGET_CHARS) { evidence.failed = true; return; }
    size += read.data.length;
    evidence.reads.push({ target: read.target, tabId: read.tabId, data: read.data });
    evidence.contents.push(read.content);
  }
}

async function readWholePage(evidence: Evidence, original: GoalVerdict, input: GoalCheckInput, page: CheckPage, tabId: number, endedOn: string): Promise<void> {
  const fresh = await page.call("snapshot", { tabId }, READ_TIMEOUT_MS).catch(() => null);
  const shown = textIn(fresh, "text"), url = textIn(fresh, "url");

  if (shown === null || url === null || (endedOn && url !== endedOn)) { evidence.failed = true; return; }
  const text = redactCredentialText(shown);
  evidence.page = { title: input.page?.title ?? "", url, tabId, text };
  evidence.reads.push({ target: "body", tabId, source: "page_snapshot", truncated: text.length > GOAL_PAGE_EVIDENCE_CHARS,
    data: goalEvidence(text, GOAL_PAGE_EVIDENCE_CHARS, [...input.goal, original.evidence ?? "", original.correction ?? ""].join("\n")) });
}

function evidenceFingerprint(original: GoalVerdict, input: GoalCheckInput, evidence: Evidence, context: RecheckContext): string {
  const proof = original.verificationSubject === "file" ? input.files?.map(file => [file.filename, file.content])
    : original.verificationSubject === "answer" ? input.lastReply
      : evidence.reads.length ? [context.endedOn, evidence.reads.map(read => [read.tabId, read.target, withoutRefs(read.source === "page_snapshot" ? evidence.page?.text ?? read.data : read.data)])]
        : [context.endedOn, context.pageText];

  return createHash("sha256").update(JSON.stringify([original.verificationSubject ?? "page", proof, original.repair === "complete_task" ? context.progressVersion() : null])).digest("hex");
}

function pageStillShows(original: GoalVerdict, before: GoalCheckInput["page"], evidence: Evidence, tabId: number | null, contentsRepeat: boolean): boolean {
  if (!before || !evidence.page || !original.evidence || contentsRepeat || !evidence.contents.length) return false;

  if (before.text.length > GOAL_PAGE_EVIDENCE_CHARS || withoutRefs(before.text) !== withoutRefs(evidence.page.text)) return false;

  return evidence.reads.some(read => read.data.includes(original.evidence!))
    && evidence.reads.every(read => read.tabId === tabId)
    && evidence.contents.every((content, index) => content.length > 0 && evidence.reads[index]?.data === `text:\n${content}` && before.text.includes(content));
}

export async function recheckGoal(original: GoalVerdict, input: GoalCheckInput, context: RecheckContext): Promise<{ verdict: GoalVerdict; retryFingerprint: string | null } | null> {
  const { model, trace, page, tabId } = context;
  const evidence: Evidence = { reads: [], contents: [], page: input.page, failed: false };
  const needsPage = !original.verifiedByHost && original.verificationSubject !== "file" && original.verificationSubject !== "answer";
  // SAFETY: 核对模型只选择当前页或本轮已读过的跨页目标，不能自行增加其他页面。
  const requested = (original.verificationTargets?.length ? original.verificationTargets : [{ target: "body" }])
    .filter(probe => probe.tabId === undefined || probe.tabId === tabId ||
      context.priorReads.some(read => read.tabId === probe.tabId && read.target === probe.target));
  const targets = needsPage ? [...new Map([...requested, ...context.priorReads].map(probe => [`${probe.tabId ?? tabId}:${probe.target}`, probe])).values()] : [];

  if (page && tabId !== null && targets.length) await readTargets(evidence, targets, page, tabId, context);
  const { contents } = evidence;
  const contentMatches = contents.flatMap((text, left) => contents.flatMap((other, right) => right > left && text && other ? [{ left, right, equal: text === other }] : []));

  if (needsPage && page && tabId !== null && context.current()) await readWholePage(evidence, original, input, page, tabId, context.endedOn);
  const { reads } = evidence;
  const recheckInput = { ...input, page: evidence.page, verification: { finding: original, reads, contentMatches } };

  if (!context.current()) {
    recordUnavailableGoalCheck(model, recheckInput, trace, "cancelled", "host:cancelled");

    return null;
  }

  const settle = (verdict: GoalVerdict, retryFingerprint: string | null = null) => {
    context.record({ initial: original.status, status: verdict.status, cause: verdict.cause, targets: reads.map(read => read.target) });

    return { verdict, retryFingerprint };
  };

  if (evidence.failed || (targets.length > 0 && !reads.length)) {
    const verdict: GoalVerdict = { ...original, status: "open", cause: "retry_read_unavailable" };
    recordHostGoalCheck(model, recheckInput, "retry_read_unavailable", verdict, trace, { readFailed: evidence.failed, targets: targets.map(read => read.target), reads: reads.length });

    return settle(verdict);
  }

  const fingerprint = evidenceFingerprint(original, input, evidence, context);

  if (context.policy.seenEvidence(JSON.stringify([context.runId, input.goal]), fingerprint)) {
    const verdict: GoalVerdict = { ...original, status: "open", cause: "retry_evidence_unchanged" };
    recordHostGoalCheck(model, recheckInput, "retry_evidence_unchanged", verdict, trace, { fingerprint, seenEvidence: true });

    return settle(verdict);
  }

  let verdict = original;

  if (needsPage && pageStillShows(original, input.page, evidence, tabId, contentMatches.some(match => match.equal))) {
    recordHostGoalCheck(model, recheckInput, "fresh_evidence_unchanged", original, trace, { needsPageReread: needsPage, confirmsOriginal: true });
  } else if (needsPage) {
    verdict = await checkGoal(context.side, model, recheckInput, AbortSignal.timeout(20_000), context.headers, trace);
  }

  return settle(verdict, verdict.status === "continue" ? fingerprint : null);
}
