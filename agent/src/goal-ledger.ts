import { FRESH_OBSERVATION_HEADER, type ReadEvidence } from "./read-evidence.js";
import { discussionFor } from "./discussion-context.js";
import type { QuestionPage, PageReferences } from "./tab-context.js";
import type { AnswerSourceMap } from "../../shared/answer-source.js";
import { redactCredentialText, wrapPageContent } from "../../shared/untrusted.js";
import { answerMarkdown, splitAnswer } from "../../shared/answer-cards.js";
import type { ProgramStep } from "./browser-program.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import { deferReadWords, GOAL_CHECK_BOOKKEEPING_TOOLS, isPageReading, staleReads, newReadIndex, readWords, type GoalCheckInput, type GoalVerificationTarget } from "./goal-check.js";
import { localDateOf } from "../../shared/memory.js";
import { PageTrail } from "./goal-facts.js";
import { readsBehind } from "./goal-evidence.js";
import { citationEvidence } from './answer-sources.js';
import { isHostControlMessageText } from './continue-policy.js';
import { fetchShown, RUN_CONTEXT_HEADER } from './context-fit.js';
import { isToolImageRefPart } from './tool-image-ref.js';

function replyCards(text: string): NonNullable<GoalCheckInput["replyCards"]> {
  return splitAnswer(text).flatMap(part => ("card" in part && part.card ? [part.card] : []))
    .map(card => ({ title: card.title, inputs: card.blocks.flatMap(block => (block.kind === "inputs" ? block.items.map(item => item.label) : [])) }))
    .filter(card => card.inputs.length);
}

const READS_KEPT = 24;
const READS_CHECKED = 6;

type Failure = { tool: string; reason: string };
type GoalRun = {
  snapshot: TaskProgressSnapshot | null;
  goal: string;
  requestStartedAt: number;
  copies: GoalCheckInput["copies"];
  files: GoalCheckInput["files"];
  lastReply: string;
  tabId: number | null;
  page: { text?: unknown; url?: unknown; title?: unknown; translation?: unknown } | null;
  userTookOver: boolean;
};

const DIGIT_RE = /[0-9]/;

function* extractRestoredTexts(messages: ReadonlyArray<{ role: string; toolName?: string; content?: unknown }>): Iterable<string> {
  for (const message of messages) {
    if (message.role !== "toolResult" && message.role !== "user") continue;
    const content = message.content;
    const text = typeof content === "string" ? content : Array.isArray(content)
      ? content.map((part: unknown) => part && typeof part === "object" && "text" in part && typeof part.text === "string" && !isToolImageRefPart(part) ? part.text : "").join("\n") : "";
    if (!text || (message.role === "user" && isHostControlMessageText(text))) continue;
    const shown = message.toolName === "fetch" ? fetchShown(text) : text;
    // WHY: redactCredentialText only masks alphanumeric tokens containing digits; skipping it on digit-free restored text avoids cloning strings while keeping word pairs identical.
    yield DIGIT_RE.test(shown) ? redactCredentialText(shown) : shown;
  }
}

function firstFailureText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return "";
  for (const block of result.content) {
    if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string" && !isToolImageRefPart(block)) return block.text.slice(0, 500);
  }
  return "";
}

export class GoalLedger {
  constructor(private readonly sources?: AnswerSourceMap, private readonly view?: ReadEvidence) {}
  private observations: Array<{ at: number; tool: string; text: string }> = [];
  private readonly words = newReadIndex();
  // WHY: Non-automatic tool results survive restarts and scope changes. Under a limit, page observations are checked separately after projection.
  private readonly independent = newReadIndex();
  private readonly programs = new Map<string, { reads: Array<{ url: string; text: string }>; readOnly: boolean }>();
  private elementReads: { scope: string; targets: GoalVerificationTarget[] } | null = null;
  private failures: { runId: string | null; items: Failure[] } = { runId: null, items: [] };
  private readonly trail = new PageTrail();
  private wholeSource: { url: string; text: string } | null = null;
  private confirmed: readonly string[] = [];
  private refused: string[] = [];

  private priorEdits: string[] = [];
  private editedHere = false;
  private documentId?: string;
  private questions: QuestionPage[] = [];
  private askedOn?: QuestionPage;
  private pageReferences?: PageReferences;

  earlierPages(): readonly QuestionPage[] { return this.questions; }
  setPageReferences(references?: PageReferences): void { this.pageReferences = references; }

  beginRequest(page: { tabId?: number; url?: string; documentId?: string } | null): void {
    if (!this.askedOn || page?.tabId !== this.askedOn.tabId || page.url !== this.askedOn.url || !page.documentId || page.documentId !== this.documentId) {
      this.priorEdits = [];
      this.confirmed = [];
    }
    this.documentId = page?.documentId;
    this.editedHere = false;
    this.pageReferences = undefined;
    if (this.askedOn) this.questions = [...this.questions, this.askedOn].slice(-6);
    this.askedOn = page?.tabId && page.url ? { tabId: page.tabId, url: page.url } : undefined;
    this.trail.begin(page);
    this.wholeSource = null;
    this.refused = [];
  }

  recordAnswer(button: string, refused: boolean): void {
    this.refused = [...this.refused.filter(item => item !== button), ...(refused ? [button] : [])];
  }

  previousEdits(): readonly string[] { return this.priorEdits; }

  confirmGoal(requirements: readonly string[]): void {
    if (this.editedHere && this.askedOn && this.documentId) {
      const prior = this.priorEdits;
      const next = requirements.map(text => redactCredentialText(text).slice(0, 600));
      this.priorEdits = [...prior, ...next].slice(-8);
      this.editedHere = false;
    }
    this.confirmed = [...requirements];
  }

  recordWholeSource(url: string, text: string): void {
    this.wholeSource = { url, text: redactCredentialText(text) };
  }

  observeCall(name: string, params: Record<string, unknown>, result: unknown): void {
    this.trail.observe(name, params, result);
    if (this.askedOn && params.tabId === this.askedOn.tabId && ["fill","type_text","select_option"].includes(name)) this.editedHere = true;
  }

  writeActionCount(): number {
    return this.trail.writeActionCount();
  }

  record(tool: string, given: string): void {
    const text = tool === "fetch" ? fetchShown(given) : given;
    if (isPageReading(tool) && text.includes("is unchanged since your earlier observation")) return;
    if (tool === "page_at_start") this.trail.noteStartPage(text);
    const safe = redactCredentialText(text);
    const all = [...this.observations, { at: Date.now(), tool, text: safe }];
    readWords(safe, this.words);
    if (this.view && !isPageReading(tool)) readWords(safe,this.independent);
    const pages = all.filter(item => isPageReading(item.tool)).slice(-2);
    const tools = all.filter(item => !isPageReading(item.tool)).slice(-READS_KEPT);
    this.observations = all.filter(item => pages.includes(item) || tools.includes(item));
  }

  observeProgramStep(step: ProgramStep): void {
    if (step.phase !== 'end') return;
    // WHY: The host's arrival snapshot is already included in its parent read. Independent reads and failed snapshots still disqualify the navigation-only mapping.
    if (step.name === "snapshot" && step.arrivalSnapshot && !step.error) return;
    if (!this.programs.has(step.parentId) && this.programs.size >= 32) this.programs.delete(this.programs.keys().next().value!);
    const program = this.programs.get(step.parentId) ?? { reads: [], readOnly: true };
    this.programs.set(step.parentId, program);
    const result = step.read;
    if (step.error || step.name !== 'navigate' || !result || typeof result !== 'object'
      || !('text' in result) || typeof result.text !== 'string'
      || !('url' in result) || typeof result.url !== 'string' || program.reads.length >= 8) {
      program.readOnly = false;
      return;
    }
    program.reads.push({ url: result.url, text: result.text });
  }

  recordProgramResult(id: string, text: string, result: unknown, failed: boolean): void {
    const program = this.programs.get(id);
    this.programs.delete(id);
    const details = result && typeof result === 'object' && 'details' in result ? result.details : null;
    const value = details && typeof details === 'object' && 'value' in details ? details.value : null;
    const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
    const values = entries.map(([, value]) => value);
    const used = new Set<number>();
    const sources: Array<{ key: string; url: string; text: string }> = [];
    if (!failed && text.length > 8_000 && program?.readOnly && values.length >= 2 && values.length <= 8) {
      for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) break;
        const matches = program.reads.flatMap((read, index) => read.text.startsWith(value) ? [index] : []);
        if (matches.length !== 1 || used.has(matches[0]!)) break;
        const index = matches[0]!;
        used.add(index);
        sources.push({ key: entries[sources.length]![0], url: program.reads[index]!.url, text: redactCredentialText(value) });
      }
    }
    if (sources.length !== values.length || new Set(sources.map(source => source.url)).size < 2) {
      this.record('browser_run', text);
      return;
    }
    this.record('browser_run', sources.map(source => wrapPageContent(
      `Result key: ${JSON.stringify(source.key)}\nSource URL: ${JSON.stringify(source.url)}\n${source.text}`,
    )).join('\n\n'));
    const fullResult=() => [redactCredentialText(text)];
    deferReadWords(fullResult,this.words);
    if (this.view) deferReadWords(fullResult,this.independent);
  }

  restore(messages: ReadonlyArray<{ role: string; toolName?: string; content?: unknown }>): void {
    this.priorEdits = [];
    this.confirmed = [];
    this.editedHere = false;
    this.questions = [];
    this.askedOn = undefined;
    this.documentId = undefined;
    this.pageReferences = undefined;
    if (!messages.length) return;
    const snapshot = messages.slice();
    deferReadWords(() => extractRestoredTexts(snapshot), this.words);
    if (this.view) deferReadWords(function* () {
      for (const text of extractRestoredTexts(snapshot)) {
        if (!text.startsWith(RUN_CONTEXT_HEADER) && !text.includes(FRESH_OBSERVATION_HEADER)) yield text;
      }
    },this.independent);
  }

  recordFailure(runId: string | null, tool: string, isError: boolean, result: unknown): void {
    if (GOAL_CHECK_BOOKKEEPING_TOOLS.has(tool)) return;
    const details = result && typeof result === "object" && "details" in result ? result.details : null;
    const readiness = details && typeof details === "object" && "readiness" in details ? details.readiness : null;
    const raw = isError ? firstFailureText(result) : readiness === "timeout" ? "page did not finish loading (document timeout)" : readiness === "error_page" ? "page did not open (Chrome error page)" : null;

    if (raw === null) return;
    const reason = (raw.split(/<page-content|<\/?untrusted/i)[0] ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "failed";
    if (this.failures.runId !== runId) this.failures = { runId, items: [] };
    const items = this.failures.items.filter(item => item.tool !== tool || item.reason !== reason);
    items.push({ tool, reason });
    this.failures.items = items.slice(-6);
  }

  forgetFailures(runId: string | null, startsWith: string): void {
    if (this.failures.runId === runId) this.failures.items = this.failures.items.filter(item => !item.reason.startsWith(startsWith));
  }

  failuresFor(runId: string | null): readonly Failure[] {
    return this.failures.runId === runId ? this.failures.items : [];
  }

  recordElementRead(scope: string, probe: GoalVerificationTarget): void {
    const previous = this.elementReads?.scope === scope ? this.elementReads.targets : [];
    this.elementReads = { scope, targets: [...previous.filter(item => item.tabId !== probe.tabId || item.target !== probe.target), probe].slice(-4) };
  }

  targets(scope: string): readonly GoalVerificationTarget[] {
    return this.elementReads?.scope === scope ? this.elementReads.targets : [];
  }

  input(run: GoalRun): GoalCheckInput {
    const scoped=this.view?.active()?this.view:undefined;
    const sources=scoped && this.sources?scoped.sources(this.sources):this.sources;
    const newer=new Set<string>();
    const observations=scoped ? this.observations.slice().reverse().flatMap(item=>{
      const text=scoped.visible(item.text,newer);
      return text.trim()?[{...item,text}]:[];
    }).reverse() : this.observations;
    const words=scoped ? this.independent : this.words;
    const reply=scoped?.assistantText(run.lastReply) ?? run.lastReply;
    const { snapshot, page, tabId } = run;
    const history = snapshot?.conversationContext?.recentTurns??[];
    const asked = snapshot?.recoveryInput?.requirements?.length ? snapshot.recoveryInput.requirements : [run.goal];
    const earlier = asked.length > this.confirmed.length && this.confirmed.every((text, index) => asked[index] === text) ? this.confirmed.length : 0;
    const goal = asked.slice(earlier);
    const stale = staleReads(observations);
    const reads = readsBehind(observations.filter(item => !isPageReading(item.tool)), reply, READS_CHECKED);
    return {
      copies: run.copies,
      pageReferences: this.pageReferences,
      discussion: discussionFor(scoped ? scoped.conversation(history) : history, sources),
      ...(this.priorEdits.length ? { priorEdits: [...this.priorEdits] } : {}),
      goal,
      ...(earlier ? { earlierDone: asked.slice(0, earlier) } : {}),
      today: localDateOf(Date.now()),
      goalPage: snapshot?.goalPage ?? null,
      facts: this.trail.facts(asked, snapshot?.goalPage ?? null),
      files: run.files,
      observations: observations.filter(item => isPageReading(item.tool) || reads.includes(item)).map(item => ({ tool: item.tool, text: item.text, ...(stale.has(item) ? {stale:true} : {}), ...(item.at < run.requestStartedAt ? { earlier: true } : {}) })),
      readWords: words,
      lastReply: answerMarkdown(reply, sources),
      replyCards: replyCards(reply),
      sourceCitations: citationEvidence(reply, sources),
      wholeSource: this.wholeSource && (!scoped || scoped.permitsSource(this.wholeSource.url,this.wholeSource.text)) ? this.wholeSource : undefined,
      replyForm: splitAnswer(run.lastReply).some(part => "card" in part && !!part.card?.blocks.some(block => block.kind === "fields")) || undefined,
      page: page ? { ...(tabId === null ? {} : { tabId }), title: String(page.title ?? ""), url: String(page.url ?? ""), ...(page.translation ? { translation: page.translation } : {}), text: redactCredentialText(String(page.text ?? "")) } : null,
      userTookOver: run.userTookOver,
      refusedByUser: this.refused,
    };
  }
}
