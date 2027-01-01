import type { Api, Model } from "@earendil-works/pi-ai";
import { calculationIssue, interfaceIssue } from "../../shared/answer-cards.js";
import { UNSAVED_FIELDS_ALERT } from "../../shared/effect.js";
import { harnessFlag } from "../../shared/harness-flags.js";
import type { AgentUiEvent } from "../../shared/protocol.js";
import { programIssue } from "../../shared/ui-program.js";
import { deliveryTextWithNote, type TaskProgressSnapshot, type UserDelivery } from "../../shared/voice.js";
import { answerIdOf, type AnswerCheckHost } from "./answer-check-host.js";
import type { CheckingAnswer } from "./answer-gate.js";
import { citationEvidence } from "./answer-sources.js";
import { patchCitations } from "./citation-patch.js";
import { ContinuePolicy } from "./continue-policy.js";
import type { CopyCheck } from "./copied-fields.js";
import { FactReview } from "./fact-review.js";
import { collectVisitedUrlsFromMessages, runStartIndex, secondarySourceRuleIssue } from "./fact-check.js";
import { asksUser, checkGoal, defersWork, GOAL_CHECK_PROMPT, GOAL_CHECK_PROMPT_SHA, GOAL_GATE_WAIT_MS, recordHostGoalCheck, recordUnavailableGoalCheck, type GoalCheckInput, type GoalVerdict } from "./goal-check.js";
import { GoalCheckLog } from "./goal-check-log.js";
import { recheckGoal } from "./goal-recheck.js";
import { finalAssistantText, lastAssistantError, unsavedFieldsSeenInMessages, type AgentEndEvent } from "./run-messages.js";
import { SideCallError } from "./side-judgment.js";

type GoalCheckEvent = Extract<AgentUiEvent, { kind: "goal_check" }>;
type Continuation = ReturnType<ContinuePolicy["next"]>;
type PageView = { text?: unknown; url?: unknown; title?: unknown; translation?: unknown };

interface Pass {
  event: AgentEndEvent;
  check: CheckingAnswer;
  log: GoalCheckLog;
  runId: string | null;
  epoch: number;
  tabId: number | null;
  snapshot: TaskProgressSnapshot | null;
  current: () => boolean;
  pageText?: string;
  endedOn: string;
  pageNow: string | null;
}

interface Judgement {
  verdict: GoalVerdict | null;
  retryFingerprint: string | null;
  copyUnavailable: boolean;
}

interface HostIssue {
  rule: string;
  verdict: GoalVerdict;
  facts?: Record<string, unknown>;
}

const answerIssue = (rule: string, remaining: string, finding: string, issue: { evidence: string; correction: string }): HostIssue => ({
  rule, facts: { ...issue },
  verdict: { status: "continue", remaining, verificationSubject: "answer", verifiedByHost: true, evidence: issue.evidence, finding, correction: issue.correction },
});

function writtenAnswerIssue(reply: string): HostIssue | null {
  const calculation = calculationIssue(reply);

  if (calculation) return answerIssue("calculation_contract", "给出可计算且一致的结果", "计算结果还未完成核对", calculation);
  const unfinished = interfaceIssue(reply);

  if (unfinished) return answerIssue("interface_contract", "把没写完的界面补完", "界面没有写完", unfinished);
  const broken = programIssue(reply);

  return broken ? answerIssue("interface_program", "修好界面程序", "界面程序有错，显示出来会缺内容", broken) : null;
}

const UNSAVED_ISSUE: HostIssue = {
  rule: "unsaved_fields",
  verdict: { status: "continue", remaining: "确认填写是否真的保存了", verificationSubject: "answer", verifiedByHost: true, evidence: UNSAVED_FIELDS_ALERT, finding: "保存后页面上还是别的值", correction: "After the save, the page showed a different value in the field you filled, so the save may not have taken effect. Read the place where the saved result shows, such as the list or a reloaded record. Do not submit again. Then tell the user plainly whether it was saved." },
};

const EN_COMPLETE_GOAL_RE = /\b(?:all|every|each|complete|full|entire|exhaustive|list\s+all|every\s+single)\b/i;
const ZH_COMPLETE_GOAL_RE = /(?:全部|所有|完整|全量|逐[条个项行]|每一[条个项行]|列出.{0,12}(?:清单|列表|日志|检查|项目)|汇总.{0,12}(?:全部|所有|完整))/u; // WHY: hardcode-ok 仅识别通用的全量/完整枚举要求，不涉及特定站点或业务名词。

const EN_EXHAUSTIVE_REPLY_RE = /\b(?:in\s+total|all\s+\d+|total\s+of\s+\d+|complete\s+list|full\s+list|entire\s+log|all\s+items|everything\s+listed)\b/i;
const ZH_EXHAUSTIVE_REPLY_RE = /(?:共(?:有|计)?\s*\d+|一共\s*\d+|总计|总共|全部(?:如下|列表|清单|日志|检查项)|所有(?:列表|清单|日志|检查项)|完整(?:清单|列表|日志|结果)|以上(?:就是|为)?(?:全部|所有))/u; // WHY: hardcode-ok 仅判断草稿是否做出穷举或全量统计断语，不按主题硬编码。
const LIST_ITEM_RE = /^\s*(?:[-*•]|\d+[.)、])\s+\S/gm;

const EN_SCOPE_DISCLOSURE_RE = /\b(?:truncat(?:ed|ion)|partial|incomplete|cut\s*off|not\s+(?:the\s+)?(?:full|complete|entire|all)|only\s+(?:the\s+)?(?:first|visible|shown|available)|first\s+\d+\s+(?:lines?|chars?|characters?|items?|entries)|excerpt|collapsed|unexpanded|remaining\s+(?:lines?|chars?|content|part)\s+(?:were\s+)?not\s+read)\b/i;
const ZH_SCOPE_DISCLOSURE_RE = /(?:截断|部分|不完整|非完整|未完整|未展开|折叠|仅(?:显示|读取|读到|包含|基于|列出|覆盖)|只(?:读|看|显示|包含|列出)了?(?:前|当前|部分|可见)|前\s*\d+\s*(?:行|字|条|项|字符)|当前可见|剩余.{0,8}(?:未读|未显示|省略)|范围限于|其余.{0,6}(?:未读|省略))/u; // WHY: hardcode-ok 草稿已如实披露截断或覆盖范围时直接放行，绝不误杀诚实回答。

const TRUNCATION_TEXT_PATTERNS: ReadonlyArray<{ re: RegExp; describe: (match: RegExpMatchArray) => string }> = [
  { re: /\[This is the first (\d+) of (\d+) characters of the page's main text\./, describe: m => `page main text truncated (${m[1]} of ${m[2]} chars)` },
  { re: /\[Showing the first (\d+) of (\d+) characters; the rest is not/, describe: m => `tool output truncated (${m[1]} of ${m[2]} chars)` },
  { re: /\[Shown: characters 1[–-](\d+) of (\d+)\. The rest is not in this message:/, describe: m => `attachment truncated (${m[1]} of ${m[2]} chars)` },
  { re: /\[truncated: showed (\d+) of (\d+) chars/, describe: m => `script output truncated (${m[1]} of ${m[2]} chars)` },
  { re: /\[(?:Accessibility tree|[^\]]+) shortened to its first (\d+) characters\.\]/, describe: m => `accessibility tree shortened to first ${m[1]} chars` },
  { re: /\[same-page observation truncated\]/, describe: () => "same-page observation truncated" },
  { re: /\bNext: offset (\d+)\./, describe: m => `attachment slice unread from offset ${m[1]}` },
  { re: /\(text was cut off at the size limit/, describe: () => "attachment cut off at size limit" },
  { re: /… \[truncated\]/, describe: () => "tool output truncated" },
  { re: /\[Partial index of current tab \d+\./, describe: () => "only partial page index read" },
];

const ATTACHMENT_SLICE_HEAD_RE = /^([^\n:]+):\s*characters\s+(\d+)[–-](\d+)\s+of\s+(\d+)/;
const ATTACHMENT_PREVIEW_SHOWN_RE = /\[Shown: characters 1[–-](\d+) of (\d+)\. The rest is not in this message:[^\]]*call read_attachment with name "([^"]+)"[^\]]*\]/g;
const ATTACHMENT_PREVIEW_CUT_RE = /\[Attached file \d+: "([^"]+)"[^\n]*\(text was cut off at the size limit\)\]/g;
const PAGE_URL_ATTR_RE = /<page-content\b[^>]*\burl="([^"]+)"/;
const FRESH_OBS_HEAD_URL_RE = /\[FRESH PAGE OBSERVATION[^\n]*?\((https?:\/\/[^)\s]+)\)/;

interface TruncationRecord {
  key: string;
  summary: string;
  toolCallId?: string;
}

function normalizeSourceUrl(url: string): string {
  return url.split("#")[0] ?? url;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "").join("\n");
}

function structuredTruncation(details: unknown): { truncated: boolean; complete: boolean; coversDocument: boolean; summary?: string; url?: string } {
  if (!details || typeof details !== "object") return { truncated: false, complete: false, coversDocument: false };
  const d = details as Record<string, unknown>;
  const url = typeof d.url === "string" ? normalizeSourceUrl(d.url) : undefined;
  const coversDocument = d.coversDocument === true;
  if (typeof d.totalChars === "number" && typeof d.text === "string") {
    if (d.totalChars > d.text.length) return { truncated: true, complete: false, coversDocument: false, summary: `text truncated (${d.text.length} of ${d.totalChars} chars)`, url };
    if (d.totalChars === d.text.length && d.text.length > 0 && d.truncated !== true) return { truncated: false, complete: true, coversDocument, url };
  }
  if (typeof d.total === "number" && Array.isArray(d.elements)) {
    if (d.total > d.elements.length) return { truncated: true, complete: false, coversDocument: false, summary: `elements truncated (${d.elements.length} of ${d.total})`, url };
    if (d.total === d.elements.length && d.truncated !== true) return { truncated: false, complete: true, coversDocument, url };
  }
  if (typeof d.totalLines === "number" && typeof d.shownLines === "number") {
    if (d.totalLines > d.shownLines) return { truncated: true, complete: false, coversDocument: false, summary: `lines truncated (${d.shownLines} of ${d.totalLines} lines)`, url };
    if (d.totalLines === d.shownLines && d.truncated !== true) return { truncated: false, complete: true, coversDocument, url };
  }
  if (typeof d.totalBytes === "number" && typeof d.readBytes === "number" && d.totalBytes > d.readBytes) {
    return { truncated: true, complete: false, coversDocument: false, summary: `response truncated (${d.readBytes} of ${d.totalBytes} bytes)`, url };
  }
  if (typeof d.omitted === "number" && d.omitted > 0) return { truncated: true, complete: false, coversDocument: false, summary: `${d.omitted} items omitted`, url };
  if (d.truncated === true) return { truncated: true, complete: false, coversDocument: false, summary: "tool result marked truncated", url };
  if (d.truncated === false) return { truncated: false, complete: true, coversDocument, url };
  return { truncated: false, complete: false, coversDocument, url };
}

function textTruncation(text: string): string | null {
  for (const pattern of TRUNCATION_TEXT_PATTERNS) {
    const match = text.match(pattern.re);
    if (match) return pattern.describe(match);
  }
  return null;
}

function sourceKeyForMessage(
  message: { role?: string; toolName?: string; toolCallId?: string; details?: unknown },
  text: string,
  url?: string,
): string {
  const sliceMatch = text.match(ATTACHMENT_SLICE_HEAD_RE);
  if (sliceMatch) return `file:${sliceMatch[1]!.trim()}`;
  const details = message.details && typeof message.details === "object" ? (message.details as Record<string, unknown>) : undefined;
  const pageUrl = url ?? text.match(PAGE_URL_ATTR_RE)?.[1] ?? text.match(FRESH_OBS_HEAD_URL_RE)?.[1];
  const normalizedUrl = pageUrl ? normalizeSourceUrl(pageUrl) : undefined;
  if (message.toolName === "read_element") {
    const rawTarget = typeof details?.persistentTarget === "string" ? details.persistentTarget : typeof details?.target === "string" ? details.target : "";
    const target = rawTarget.trim();
    if (normalizedUrl) return target ? `element:${normalizedUrl}:${target}` : `element:${normalizedUrl}`;
    return target ? `element::${target}` : "tool:read_element";
  }
  if (message.toolName === "read_elements") {
    const selector = typeof details?.selector === "string" ? details.selector.trim() : "";
    if (normalizedUrl) return selector ? `elements:${normalizedUrl}:${selector}` : `elements:${normalizedUrl}`;
    return selector ? `elements::${selector}` : "tool:read_elements";
  }
  if (normalizedUrl) return `url:${normalizedUrl}`;
  return message.toolName ? `tool:${message.toolName}` : "page";
}

interface ObservedRangeState {
  total: number;
  spans: Array<[number, number]>;
}

function addObservedRange(map: Map<string, ObservedRangeState>, key: string, start: number, end: number, total: number): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total) || total <= 0 || end < start) return;
  const entry = map.get(key) ?? { total, spans: [] };
  entry.total = Math.max(entry.total, total);
  entry.spans.push([start, end]);
  map.set(key, entry);
}

function hasFullRangeCoverage(map: Map<string, ObservedRangeState>, key: string): boolean {
  const entry = map.get(key);
  if (!entry || !entry.spans.length || entry.total <= 0) return false;
  const sorted = [...entry.spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let [curStart, curEnd] = sorted[0]!;
  if (curStart > 1) return false;
  for (let i = 1; i < sorted.length; i += 1) {
    const [nextStart, nextEnd] = sorted[i]!;
    if (nextStart > curEnd + 1) return false;
    if (nextEnd > curEnd) curEnd = nextEnd;
  }
  return curEnd >= entry.total;
}

function extractPreviewAttachmentTruncations(
  text: string,
  observedRanges: Map<string, ObservedRangeState>,
): { records: TruncationRecord[]; strippedText: string } {
  const records: TruncationRecord[] = [];
  let stripped = text.replace(ATTACHMENT_PREVIEW_SHOWN_RE, (_full, shown: string, total: string, name: string) => {
    const key = `file:${name.trim()}`;
    addObservedRange(observedRanges, key, 1, Number(shown), Number(total));
    records.push({ key, summary: `attachment truncated (${shown} of ${total} chars)` });
    return "";
  });
  stripped = stripped.replace(ATTACHMENT_PREVIEW_CUT_RE, (_full, name: string) => {
    records.push({ key: `file-cut:${name.trim()}`, summary: "attachment cut off at size limit" });
    return "";
  });
  return { records, strippedText: stripped };
}

function collectUnresolvedTruncations(
  messages: ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; content?: unknown; details?: unknown }>,
  observations?: GoalCheckInput["observations"],
  wholeSource?: GoalCheckInput["wholeSource"],
): TruncationRecord[] {
  const unresolved = new Map<string, TruncationRecord>();
  const resolvedKeys = new Set<string>();
  const resolvedCallIds = new Set<string>();
  const observedRanges = new Map<string, ObservedRangeState>();
  const wholeUrl = wholeSource?.url ? normalizeSourceUrl(wholeSource.url) : null;

  for (const message of messages) {
    if (message.role !== "toolResult" && message.role !== "user") continue;
    const text = messageText(message.content);
    const meta = message.role === "toolResult" ? structuredTruncation(message.details) : { truncated: false, complete: false, coversDocument: false, url: undefined };

    let scanText = text;
    if (message.role === "user") {
      const preview = extractPreviewAttachmentTruncations(text, observedRanges);
      for (const rec of preview.records) {
        resolvedKeys.delete(rec.key);
        unresolved.set(rec.key, rec);
      }
      scanText = preview.strippedText;
    }

    const key = sourceKeyForMessage(message, scanText, meta.url);
    const sliceMatch = scanText.match(ATTACHMENT_SLICE_HEAD_RE);
    if (sliceMatch) {
      addObservedRange(observedRanges, key, Number(sliceMatch[2]), Number(sliceMatch[3]), Number(sliceMatch[4]));
      if (hasFullRangeCoverage(observedRanges, key)) {
        unresolved.delete(key);
        resolvedKeys.add(key);
        const earlierMatch = key.match(/^file:earlier:(.+)$/);
        if (earlierMatch) resolvedCallIds.add(earlierMatch[1]!);
        continue;
      }
    }

    if (scanText.includes("This is the end of the file.")) {
      if (!observedRanges.has(key) || hasFullRangeCoverage(observedRanges, key)) {
        unresolved.delete(key);
        resolvedKeys.add(key);
        const earlierMatch = key.match(/^file:earlier:(.+)$/);
        if (earlierMatch) resolvedCallIds.add(earlierMatch[1]!);
      } else if (!unresolved.has(key)) {
        unresolved.set(key, { key, summary: "attachment has unread gaps before end of file", ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}) });
      }
      continue;
    }

    const textReason = textTruncation(scanText);
    if (meta.truncated || textReason) {
      const summary = meta.summary ?? textReason ?? "truncated read";
      resolvedKeys.delete(key);
      unresolved.set(key, { key, summary, ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}) });
    } else if (message.role === "toolResult" && (meta.complete || meta.coversDocument)) {
      unresolved.delete(key);
      resolvedKeys.add(key);
      if (meta.coversDocument && meta.url) {
        const pageKey = `url:${meta.url}`;
        unresolved.delete(pageKey);
        resolvedKeys.add(pageKey);
      }
    }
  }

  for (const obs of observations ?? []) {
    if (obs.earlier) continue;
    const reason = textTruncation(obs.text);
    if (!reason) continue;
    const key = sourceKeyForMessage({ toolName: obs.tool }, obs.text);
    if (!resolvedKeys.has(key) && !unresolved.has(key)) unresolved.set(key, { key, summary: reason });
  }

  return [...unresolved.values()].filter(item => {
    if (item.toolCallId && resolvedCallIds.has(item.toolCallId)) return false;
    if (wholeUrl && item.key === `url:${wholeUrl}`) return false;
    return true;
  });
}

function truncatedEnumerationIssue(
  goals: readonly string[],
  reply: string,
  messages: ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; content?: unknown; details?: unknown }>,
  observations?: GoalCheckInput["observations"],
  wholeSource?: GoalCheckInput["wholeSource"],
): { issue: HostIssue; fingerprint: string } | null {
  const goalText = goals.join("\n").trim();
  const trimmedReply = reply.trim();
  if (!goalText || trimmedReply.length < 20 || asksUser(trimmedReply) || defersWork(trimmedReply)) return null;
  if (!EN_COMPLETE_GOAL_RE.test(goalText) && !ZH_COMPLETE_GOAL_RE.test(goalText)) return null;
  if (EN_SCOPE_DISCLOSURE_RE.test(trimmedReply) || ZH_SCOPE_DISCLOSURE_RE.test(trimmedReply)) return null;

  const listCount = [...trimmedReply.matchAll(LIST_ITEM_RE)].length;
  const exhaustiveClaim = listCount >= 2 || EN_EXHAUSTIVE_REPLY_RE.test(trimmedReply) || ZH_EXHAUSTIVE_REPLY_RE.test(trimmedReply);
  if (!exhaustiveClaim) return null;

  const unresolved = collectUnresolvedTruncations(messages, observations, wholeSource);
  if (!unresolved.length) return null;

  const summary = unresolved.map(item => item.summary).slice(0, 3).join("; ");
  const fingerprint = unresolved.map(item => `${item.key}:${item.summary}`).sort().join("|");
  return {
    fingerprint,
    issue: {
      rule: "truncated_enumeration",
      facts: { truncatedSources: unresolved.map(item => ({ key: item.key, summary: item.summary })), listCount },
      verdict: {
        status: "continue",
        needsWrite: false,
        verificationSubject: "answer",
        verifiedByHost: true,
        remaining: "补读完整内容或标明已读范围",
        finding: "已读取的原始资料被截断，回答尚未补读完整或说明覆盖范围",
        evidence: summary,
        correction: `Host evidence shows your read was truncated (${summary}), so you have not verified the complete content. Do not present a partial list or log summary as complete. Either use read-only tools (read_element, read_attachment with offset, or snapshot) to read the remaining content completely, or keep the verified items and explicitly state the exact range you read and that the rest was truncated.`,
      },
    },
  };
}

function collectRunEvidenceUrls(
  messages: ReadonlyArray<{ role?: string; content?: unknown; details?: unknown; isError?: boolean }>,
  endedOnUrl: string | null,
  goalPage: TaskProgressSnapshot["goalPage"],
  observations?: GoalCheckInput["observations"],
): string[] {
  const extras: Array<string | null | undefined> = [goalPage?.url, endedOnUrl];
  for (const obs of observations ?? []) {
    if (!obs.earlier) extras.push(obs.text);
  }
  return collectVisitedUrlsFromMessages(messages, extras);
}

export class AnswerCheck {
  readonly facts: FactReview;
  private readonly policy = new ContinuePolicy();
  private readonly unsavedSeen = new Set<string>();
  private readonly unsavedRaised = new Set<string>();
  private readonly truncationRaised = new Set<string>();
  private readonly secondarySourceRaised = new Set<string>();

  constructor(private readonly host: AnswerCheckHost) {
    this.facts = new FactReview(host, messages => this.replyText(messages));
  }

  private reviewSources() {
    const {reads,sources} = this.host.evidence;
    return reads?.sources(sources) ?? sources;
  }

  reset(): void {
    this.policy.reset();
    this.truncationRaised.clear();
    this.secondarySourceRaised.clear();
  }

  noteUnsavedFields(runId: string | null): void {
    this.unsavedSeen.add(runId ?? "");
  }

  forgetUnsavedFields(): void {
    this.unsavedSeen.delete("");
    this.unsavedRaised.delete("");
  }

  needed(runId: string, messages: AgentEndEvent["messages"], usedTools: boolean): boolean {
    const reply = this.replyText(messages);
    const goals = this.host.run.snapshot()?.recoveryInput?.requirements ?? [this.host.run.goal()];
    const hasDeterministicGuard = !usedTools && (
      truncatedEnumerationIssue(goals, reply, this.currentRunMessages(messages)) !== null
      || secondarySourceRuleIssue({ goals, answer: reply, urls: collectRunEvidenceUrls(this.currentRunMessages(messages), null, this.host.run.snapshot()?.goalPage) }) !== null
    );

    if (!usedTools && !hasDeterministicGuard && !asksUser(reply) && !defersWork(reply) && !citationEvidence(reply, this.reviewSources()).items.length && !writtenAnswerIssue(reply)) return false;

    return this.policy.mayCheck(runId);
  }

  start(event: AgentEndEvent, holdAnswer: boolean, finish: () => void): void {
    const { gate, output } = this.host;
    const check = gate.startCheck(finish);
    output.emit({ kind: "goal_check", status: "checking", ...(holdAnswer ? { held: true } : {}) });

    if (!holdAnswer) {
      gate.release();
      output.deliverUnsentText(event);
    }

    void this.run(event, check);
  }

  private async run(event: AgentEndEvent, check: CheckingAnswer): Promise<void> {
    const { gate, output } = this.host;
    const trace = this.host.trace(), correlation = trace.traceCorrelation();

    const timer = setTimeout(() => {
      if (!gate.isCurrent(check) || !check.held) return;
      trace.record("goal_gate", { released: "timeout" });
      gate.release();
      output.deliverUnsentText(event);
    }, GOAL_GATE_WAIT_MS);

    trace.recordAt(correlation, "goal_check_span", { phase: "start" });

    try {
      await this.checkThenAct(this.begin(event, check));
    } finally {
      clearTimeout(timer);
      this.letGo(check);
      trace.recordAt(correlation, "goal_check_span", { phase: "end" });
    }
  }

  private begin(event: AgentEndEvent, check: CheckingAnswer): Pass {
    const { run } = this.host;
    const runId = run.id(), epoch = run.epoch(), snapshot = run.snapshot();
    const delegation = snapshot?.continuation;
    const unchanged = this.host.evidence.reads?.watch();

    const current = () => {
      if (run.id() !== runId || run.epoch() !== epoch || run.userHasPage() || unchanged?.()===false) return false;

      if (!delegation) return true;
      const live = run.snapshot()?.continuation;

      return live?.goalVersion === delegation.goalVersion && live.controlVersion === delegation.controlVersion && ["RUNNING", "VERIFYING"].includes(live.state);
    };

    return { event, check, runId, epoch, snapshot, current, tabId: this.host.page()?.tab() ?? null, log: new GoalCheckLog(this.host.trace()), endedOn: "", pageNow: null };
  }

  private async checkThenAct(pass: Pass): Promise<void> {
    const { log, current } = pass;
    this.host.trace().prompt(GOAL_CHECK_PROMPT_SHA, GOAL_CHECK_PROMPT);
    const judged = await this.judge(pass);

    if (!judged) {
      if (this.host.gate.isCurrent(pass.check)) return this.abandon(pass, null);
      log.flush();
      return;
    }

    let { verdict } = judged;

    if (!verdict && asksUser(this.replyText(pass.event.messages))) {
      verdict = { status: "needs_user", remaining: "回复助手的问题" };
      log.adjustLast("asksUser", verdict);
    }

    if (!verdict) log.flush();

    if (!current()) return this.abandon(pass, verdict);

    if (judged.copyUnavailable) this.host.output.emit({ kind: "notice", message: "原样搬运要求暂时无法判断，复制结果没有完成独立核对。" });

    if (!verdict) return this.conclude(pass, { kind: "goal_check", status: "unavailable" });

    if (verdict.status === "done") this.host.evidence.ledger.confirmGoal(pass.snapshot?.recoveryInput?.requirements ?? []);
    const movedTo = verdict.status === "continue" ? await this.pageMovedTo(pass) : null;

    if (!current()) return this.abandon(pass, verdict);
    const progress = this.host.run.progress();
    const next = this.policy.next(verdict, { runId: pass.runId, snapshot: pass.snapshot, goal: this.host.run.goal(), failed: this.host.evidence.ledger.failuresFor(pass.runId), progress: progress?.progressVersion, stoppedForNoProgress: progress?.hasStopped });

    if ("prompt" in next && movedTo === null) return this.askAgain(pass, verdict, next.prompt, judged.retryFingerprint);
    this.settle(pass, verdict, next, movedTo);
  }

  private async judge(pass: Pass): Promise<Judgement | null> {
    const { host } = this;
    const { log } = pass;
    const found: Judgement = { verdict: null, retryFingerprint: null, copyUnavailable: false };
    let model: Model<Api> | null = null;
    let input: GoalCheckInput | null = null;

    try {
      const startedAt = Date.now();
      model = host.models()?.fastModel?.() ?? host.loop()?.model ?? null;
      const page = await this.readPage(pass);
      if (!pass.current()) return null;

      if (host.run.id() === pass.runId) host.output.emit({ kind: "goal_check", status: "checking", pageRead: true });
      const reply = this.replyText(pass.event.messages);
      const inputFor = (copies: CopyCheck[], lastReply = reply) => host.evidence.ledger.input({ snapshot: pass.snapshot, goal: host.run.goal(), requestStartedAt: host.run.requestStartedAt(), copies, files: host.evidence.files(), lastReply, tabId: pass.tabId, page, userTookOver: pass.runId !== null && host.run.userTookOver() });
      input = model ? inputFor([]) : null;
      const ruled = this.ruleBeforeModel(pass, reply, input);

      if (!model || !input) return { ...found, verdict: ruled?.verdict ?? null };

      if (ruled) {
        recordHostGoalCheck(model, input, ruled.rule, ruled.verdict, log.begin(startedAt), ruled.facts);

        return { ...found, verdict: ruled.verdict };
      }

      const copies = await host.evidence.copies(pass.current);

      if (!copies || !pass.current()) return null;

      if (copies.checks.length) host.trace().record("copy_check", { copies: copies.checks });
      found.copyUnavailable = copies.unavailable;
      input = inputFor(copies.checks);
      const verdict = await this.firstVerdict(pass, model, input, reply, startedAt, lastReply => inputFor(copies.checks, lastReply));
      if (!pass.current()) return null;
      found.verdict = verdict;

      if (verdict.status === "continue") {
        const rechecked = await recheckGoal(verdict, input, {
          model, side: host.side()!, headers: host.headers(model), trace: log.followUp(), page: host.page(), runId: pass.runId, tabId: pass.tabId,
          pageText: pass.pageText ?? "", endedOn: pass.endedOn, priorReads: host.evidence.ledger.targets(host.evidence.copyScope()), policy: this.policy,
          progressVersion: () => host.run.progress()?.progressVersion ?? 0, current: pass.current, record: data => host.trace().record("goal_reverification", data),
        });

        if (!rechecked) return null;
        Object.assign(found, rechecked);
      }

      if (found.copyUnavailable && found.verdict.status === "done") {
        found.verdict = null;
        log.adjustLast("copy_policy", { status: "unavailable" });
      }

      return found;
    } catch (error) {
      if (model && input && log.last?.verdict.status !== "unavailable") {
        const reason = error instanceof SideCallError ? error.reason : undefined;

        if (log.last) log.adjustLast("check_error", { status: "unavailable", ...(reason ? { reason } : {}) });
        else recordUnavailableGoalCheck(model, input, log.begin(), reason, "host:check_setup");
      }

      return { ...found, verdict: null };
    }
  }

  private async readPage(pass: Pass): Promise<PageView | null> {
    const page = this.host.page(), { tabId } = pass;
    let failure: string | undefined;

    const view = page && tabId !== null
      ? await (page.call("snapshot", { tabId }, 4_000) as Promise<PageView | null>).catch((error: unknown) => { failure = (error instanceof Error ? error.message : String(error)).slice(0, 160); return null; })
      : null;

    if (!view) {
      pass.log.pageRead = { ok: false, tabId, ...(failure ? { error: failure } : {}) };

      return null;
    }

    pass.pageText = String(view.text ?? "");
    pass.endedOn = String(view.url ?? "");
    pass.pageNow = `${pass.endedOn}\n${pass.pageText}`;
    pass.log.pageRead = { ok: true, tabId, url: pass.endedOn, chars: pass.pageText.length };

    return view;
  }

  private currentRunMessages(eventMessages: AgentEndEvent["messages"]): ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; content?: unknown; details?: unknown; isError?: boolean }> {
    const history = this.host.loop()?.agent.state.messages;
    if (!history?.length) return eventMessages as ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; content?: unknown; details?: unknown; isError?: boolean }>;
    const start = runStartIndex(history, this.host.run.goal());
    return history.slice(start) as ReadonlyArray<{ role?: string; toolName?: string; toolCallId?: string; content?: unknown; details?: unknown; isError?: boolean }>;
  }

  private ruleBeforeModel(pass: Pass, reply: string, input?: GoalCheckInput | null): HostIssue | null {
    let rule = "email_step";
    let facts: Record<string, unknown> | undefined;
    const delivery = this.host.gate.heldDelivery() ?? pass.snapshot?.conversationContext?.latestDelivery;
    const verdict = this.policy.beforeCheck({ runId: pass.runId, reply, partial: this.isPartial(delivery, pass.runId, reply), pageNow: pass.pageNow, pageText: pass.pageText ?? "", goalPage: pass.snapshot?.goalPage, progress: this.host.run.progress()?.progressVersion },
      (seenRule, seenFacts) => { rule = seenRule; facts = seenFacts; });

    if (verdict) return { rule, verdict, ...(facts ? { facts } : {}) };

    const goals = pass.snapshot?.recoveryInput?.requirements?.length ? pass.snapshot.recoveryInput.requirements : [this.host.run.goal()];
    const runMessages = this.currentRunMessages(pass.event.messages);
    const runKey = pass.runId ?? "";

    const truncated = truncatedEnumerationIssue(goals, reply, runMessages, input?.observations, input?.wholeSource);
    if (truncated) {
      const dedupeKey = `${runKey}\0${truncated.fingerprint}`;
      if (!this.truncationRaised.has(dedupeKey)) {
        this.truncationRaised.add(dedupeKey);
        return truncated.issue;
      }
    }

    if (!this.secondarySourceRaised.has(runKey)) {
      const urls = collectRunEvidenceUrls(runMessages, pass.endedOn || null, pass.snapshot?.goalPage, input?.observations);
      const secondary = secondarySourceRuleIssue({ goals, answer: reply, urls });
      if (secondary) {
        this.secondarySourceRaised.add(runKey);
        return {
          rule: "secondary_source_rules",
          facts: { secondaryUrls: secondary.urls },
          verdict: {
            status: "continue",
            needsWrite: false,
            verificationSubject: "answer",
            verifiedByHost: true,
            remaining: "核查官方一手条款或注明来源局限",
            finding: "规则或资格结论仅依据社区讨论帖，尚未核查官方一手条款",
            evidence: secondary.evidence,
            correction: secondary.correction,
          },
        };
      }
    }

    return null;
  }

  private async firstVerdict(pass: Pass, model: Model<Api>, input: GoalCheckInput, reply: string, startedAt: number, inputFor: (reply: string) => GoalCheckInput): Promise<GoalVerdict> {
    const { host } = this;
    const { log } = pass;
    const issue = this.unsavedIssue(pass) ?? writtenAnswerIssue(reply);

    if (issue) {
      recordHostGoalCheck(model, input, issue.rule, issue.verdict, log.begin(startedAt), issue.facts);

      return issue.verdict;
    }

    const headers = host.headers(model);
    const verdict = await checkGoal(host.side()!, model, input, AbortSignal.timeout(20_000), headers, log.begin(startedAt));

    return this.withCitationsPatched(pass, verdict, model, headers, patched => checkGoal(host.side()!, model, inputFor(patched), AbortSignal.timeout(20_000), headers, log.followUp()));
  }

  private unsavedIssue(pass: Pass): HostIssue | null {
    const key = pass.runId ?? "";

    if (this.unsavedRaised.has(key) || !(this.unsavedSeen.has(key) || unsavedFieldsSeenInMessages(pass.event.messages))) return null;
    this.unsavedRaised.add(key);

    return UNSAVED_ISSUE;
  }

  private async withCitationsPatched(pass: Pass, verdict: GoalVerdict, model: Model<Api>, headers: Record<string, string> | undefined, recheck: (reply: string) => Promise<GoalVerdict>): Promise<GoalVerdict> {
    if (!verdict.citationFix || !pass.current()) return verdict;
    const trace = this.host.trace(), correlation = trace.traceCorrelation(), startedAt = Date.now();
    const patched = await patchCitations(this.host.side()!, model, this.replyText(pass.event.messages).trim(), this.reviewSources(), verdict.citationFix, AbortSignal.timeout(16_000), headers).catch(() => null);
    // WHY: the patch replaces an answer the user is already reading, so it must pass the same full check the rewritten answer would have faced.
    // WHY: Rechecking would resubmit the page captured before the patch. A correction while waiting invalidates that snapshot.
    const checked = patched === null || !pass.current() ? null : await recheck(patched).catch(() => null);
    const applied = patched !== null && checked?.status === "done" && pass.current();
    trace.recordAt(correlation, "citation_patch", { ms: Date.now() - startedAt, citations: verdict.citationFix.length, patched: patched !== null, applied });

    if (applied) {
      this.facts.useRevised(pass.event, patched);

      return checked;
    }

    if (patched !== null) pass.log.adjustLast("citation_patch_rejected", verdict);

    return verdict;
  }

  private async askAgain(pass: Pass, verdict: GoalVerdict, prompt: string, retryFingerprint: string | null): Promise<void> {
    const { gate, output, run } = this.host;
    const { check } = pass;
    const loop = this.host.loop()!;

    for (let waited = 0; loop.isStreaming && waited < 3_000; waited += 50) await new Promise(done => setTimeout(done, 50));

    if (!pass.current() || loop.isStreaming || !gate.isCurrent(check)) return this.abandon(pass, verdict);
    const attempt = this.policy.started(pass.runId, retryFingerprint, pass.pageNow);

    const event: GoalCheckEvent = {
      kind: "goal_check", status: "continue",
      ...(verdict.remaining ? { remaining: verdict.remaining } : {}),
      ...(verdict.correction ? { correction: verdict.correction } : {}),
      ...(verdict.finding ? { finding: verdict.finding } : {}),
    };

    if (check.held) {
      this.host.trace().record("goal_gate", { released: "continue" });
      event.held = true;
      const items = verdict.items ?? [], at = items.findIndex(item => !item.done);

      if (items.length >= 2 && at >= 0) event.step = { at: at + 1, of: items.length };
    }

    const continued = gate.continueRun(check.finish, check.held ? this.earlierAnswer(pass.event, check.held) : null);
    output.emit(event);
    output.running();
    pass.log.flush({ attempt, progressVersion: run.progress()?.progressVersion ?? 0 });

    this.host.repair(prompt, {
      // WHY: another effort level drops the provider's cache for the whole conversation, and rewriting an answer needs no deeper thinking.
      raiseEffort: !harnessFlag("steadyRewriteEffort") || (verdict.repair !== "ask_user" && verdict.verificationSubject !== "answer"),
      failed: () => gate.continueFailed(continued),
    });
  }

  private earlierAnswer(event: AgentEndEvent, held: AgentUiEvent[]): () => void {
    const { output } = this.host;
    const finalText = !output.delivered() && !lastAssistantError(event.messages) ? finalAssistantText(event.messages) : "";

    return () => {
      for (const kept of held) output.emitHeld(kept);

      if (held.some(kept => kept.kind === "user_delivery" && kept.delivery.kind !== "ack")) output.markDelivered();

      if (finalText) output.deliverText(finalText);
    };
  }

  private settle(pass: Pass, verdict: GoalVerdict, next: Continuation, movedTo: string | null): void {
    const { gate, output } = this.host;
    const { snapshot, log, check } = pass;

    if (verdict.status === "done" && snapshot?.runId && snapshot.goal && pass.endedOn) {
      this.host.verified({ runId: snapshot.runId, goal: snapshot.recoveryInput?.requirements ?? [snapshot.goal], goalPage: snapshot.goalPage ?? null, endedOn: pass.endedOn, at: Date.now(), ...answerIdOf(this.host, snapshot.runId) });
    }

    const needsWrite = "needsWrite" in next && !!next.needsWrite;
    const event: GoalCheckEvent = { kind: "goal_check", ...(verdict.items ? {items:verdict.items} : {}), status: "settle" in next ? next.settle : "open", ...(needsWrite ? { canContinue: true } : {}), ...(verdict.remaining ? { remaining: verdict.remaining } : {}) };

    if (event.status === "open" && (verdict.verificationSubject === "answer" || needsWrite) && verdict.finding) event.finding = verdict.finding;

    if (needsWrite) log.adjustLast("needs_write_continuation", { status: "open", remaining: verdict.remaining, ...(verdict.finding ? { finding: verdict.finding } : {}), cause: "needs_write_continuation" });

    if (gate.isCurrent(check) && check.held) this.host.trace().record("goal_gate", { released: "verdict" });
    this.conclude(pass, event);

    if (verdict.cause === "copy_changed") output.emit({ kind: "notice", message: "核对发现：复制后的内容已变化，尚未确认符合你的要求。" });

    if (verdict.cause === "copy_unverified") output.emit({ kind: "notice", message: "复制结果暂时无法核对，不能确认已完成。" });
    log.flush({ ...(movedTo ? { pageMovedTo: movedTo } : {}), ...("overBudget" in next ? { overBudget: true } : {}) });
  }

  private abandon(pass: Pass, verdict: GoalVerdict | null): void {
    const { run } = this.host;
    const sameRun = run.id() === pass.runId, sameEpoch = run.epoch() === pass.epoch, held = run.userHasPage();
    pass.log.record("goal_continue_skipped", { verdict: verdict?.status ?? null, sameRun, sameEpoch, held, streaming: !!this.host.loop()?.isStreaming, continuation: run.snapshot()?.continuation?.state ?? null });
    pass.log.flush();

    if (!sameRun) this.conclude(pass);
    else if (verdict?.status === "continue" && sameEpoch && !held) this.conclude(pass, { kind: "goal_check", status: "open", ...(verdict.remaining ? { remaining: verdict.remaining } : {}), ...(verdict.finding ? { finding: verdict.finding } : {}) });
    else this.conclude(pass, { kind: "goal_check", status: "unavailable" });
  }

  private conclude(pass: Pass, result?: GoalCheckEvent): void {
    const { gate, output } = this.host;

    if (gate.isCurrent(pass.check)) gate.release();

    if (result) output.emit(result);
    this.letGo(pass.check);

    if (result && pass.current()) void this.facts.review(pass.event, pass.pageText);
  }

  private letGo(check: CheckingAnswer): void {
    if (this.host.gate.isCurrent(check)) this.host.gate.settle();
  }

  private replyText(messages: AgentEndEvent["messages"]): string {
    const text = finalAssistantText(messages);

    if (text) return text;
    const snapshot = this.host.run.snapshot();
    const delivery = this.host.gate.heldDelivery() ?? snapshot?.conversationContext?.latestDelivery;

    return delivery && delivery.runId === snapshot?.runId ? deliveryTextWithNote(delivery) : "";
  }

  private isPartial(delivery: UserDelivery | null | undefined, runId: string | null, reply: string): boolean {
    if (!delivery || delivery.runId !== runId || (delivery.facts?.outcome !== "partial" && !delivery.unfinished?.length)) return false;

    return deliveryTextWithNote(delivery) === reply || this.host.output.delivered();
  }

  private async pageMovedTo(pass: Pass): Promise<string | null> {
    const page = this.host.page();

    if (!page || pass.tabId === null) return null;
    if (!pass.endedOn) return "";
    const view = await (page.call("snapshot", { tabId: pass.tabId }, 4_000) as Promise<PageView | null>).catch(() => null);
    const now = view?.url ? String(view.url) : "";
    const withoutHash = (url: string) => url.split("#")[0];

    return !now || withoutHash(now) !== withoutHash(pass.endedOn) ? now : null;
  }
}
