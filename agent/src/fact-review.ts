import type { Message } from "@earendil-works/pi-ai";
import { answerIdOf, type AnswerCheckHost } from "./answer-check-host.js";
import { appendCorrections, canFactCheckModel, checkFacts, collectVisitedUrlsFromMessages, runStartIndex, secondarySourceRuleIssue, seenThisRun, worthChecking, type FactCheckInput } from "./fact-check.js";
import { lastAssistantError, type AgentEndEvent } from "./run-messages.js";
import { hydrateToolImages } from "./tool-image-ref.js";

const BUSY_WAIT_MS = 5_000;
const BUSY_POLL_MS = 100;

export class FactReview {
  private readonly revised = new WeakMap<AgentEndEvent, string>();

  constructor(private readonly host: AnswerCheckHost, private readonly replyText: (messages: AgentEndEvent["messages"]) => string) {}

  useRevised(event: AgentEndEvent, answer: string): void {
    this.revised.set(event, answer);
  }

  async review(event: AgentEndEvent, knownPage?: string): Promise<void> {
    const { host } = this;
    const { run, output } = host;
    const epoch = run.epoch(), runId = run.id();
    const unchanged=host.evidence.reads?.watch();
    const current = () => epoch === run.epoch() && runId === run.id() && unchanged?.()!==false;
    const written = this.replyText(event.messages).trim();
    const answer = this.revised.get(event) ?? written;
    const withId = answerIdOf(host, runId), { answerId } = withId;

    if (answer !== written) {
      output.emit({ kind: "fact_check", status: "done", answer: written, problems: [], replacement: answer, ...withId });
      await this.noteRevised(answer);

      if (!current()) return;
    }

    const request = run.goal();
    const history = host.loop()?.agent.state.messages ?? event.messages;
    const readable = host.evidence.reads?.messages(history) ?? history;
    const start = runStartIndex(readable, request);
    const toolImageStore = host.evidence.toolImageStore?.();
    // WHY: 仅水合当前活跃轮次切片里的外置工具图片供事实核对审阅，不触碰历史已完结轮次的 Blob。
    const currentSlice = toolImageStore ? await hydrateToolImages(readable.slice(start) as Message[], toolImageStore) : readable.slice(start);
    const seen = seenThisRun(currentSlice, request);
    const input: FactCheckInput = { request, answer:host.evidence.reads?.assistantText(answer) ?? answer, seen: seen.text, images: seen.images, pageNow: "" };
    const side = host.side(), model = host.models()?.fastModel?.() ?? host.loop()?.model;
    const trace = host.trace(), correlation = trace.traceCorrelation();
    const facts = { seenChars: seen.text.length, images: seen.images.length, roles: seen.roles };
    const skip = (reason: string) => trace.recordAt(correlation, "fact_check", { skipped: reason, ...facts });

    if (lastAssistantError(event.messages)) return skip("model_error");
    if (run.stoppedByUser() || run.userHasPage()) return skip("stopped");
    if (!request) return skip("no_request");
    if (!side || !model) return skip("no_model");
    if (!worthChecking(input)) return skip("nothing_to_check");
    if (!canFactCheckModel(model, seen.images)) return skip("model_no_image");
    for (let waited = 0; run.streaming() && waited < BUSY_WAIT_MS; waited += BUSY_POLL_MS) await new Promise(resolve => setTimeout(resolve, BUSY_POLL_MS));
    if (run.streaming() || !current()) return skip("busy");
    const startedAt = Date.now();

    try {
      const livePage = knownPage === undefined ? await this.readPage() : null;
      input.pageNow = knownPage ?? livePage?.text ?? "";
      if (!current() || run.streaming() || run.userHasPage()) return skip("busy");
      const problems = await checkFacts(side, model, input, AbortSignal.timeout(100_000));
      const knownFirstLine = knownPage?.split("\n", 1)[0]?.trim() ?? "";
      const pageNowUrl = livePage?.url ?? (/^https?:\/\/\S+$/i.test(knownFirstLine) ? knownFirstLine : null);
      const observedUrls = collectVisitedUrlsFromMessages(currentSlice, [run.snapshot()?.goalPage?.url, pageNowUrl]);
      const secondaryIssue = secondarySourceRuleIssue({ goals: [request], answer, urls: observedUrls });
      trace.recordAt(correlation, "fact_check", { ms: Date.now() - startedAt, problems: problems.length, findings: problems, pageNow: input.pageNow.length > 0, ...(secondaryIssue ? { secondarySourceAdvisory: true, secondaryUrls: secondaryIssue.urls } : {}), ...facts });
      const latestId = this.latestDelivery()?.id;

      if (!current() || run.streaming() || (answerId && latestId && latestId !== answerId)) {
        trace.recordAt(correlation, "fact_check_delivery", { disposition: "superseded", problems: problems.length });

        return;
      }

      const withCorrections = problems.length ? appendCorrections(answer, problems) : answer;
      const replacement = secondaryIssue
        ? `${withCorrections}\n\n${secondaryIssue.advisory}`
        : (problems.length ? withCorrections : undefined);

      if (replacement) {
        await this.noteRevised(replacement);

        if (!current() || run.streaming()) return;
      }

      output.emit({ kind: "fact_check", status: "done", answer, problems: [], ...(replacement ? { replacement } : {}), ...withId });
      trace.recordAt(correlation, "fact_check_delivery", { disposition: "sent_to_ui", problems: problems.length });
    } catch (error) {
      trace.recordAt(correlation, "fact_check", { ms: Date.now() - startedAt, failed: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
    }
  }

  private latestDelivery() {
    return this.host.gate.heldDelivery() ?? this.host.run.snapshot()?.conversationContext?.latestDelivery;
  }

  private async readPage(): Promise<{ text: string; url: string | null }> {
    const page = this.host.page(), tabId = page?.tab() ?? null;
    const shown = page && tabId !== null ? await page.call("snapshot", { tabId }, 4_000).catch(() => null) : null;
    const text = shown && typeof shown === "object" && "text" in shown && typeof shown.text === "string" ? shown.text : "";
    const url = shown && typeof shown === "object" && "url" in shown && typeof shown.url === "string" ? shown.url : null;
    return { text, url };
  }

  private async noteRevised(answer: string): Promise<void> {
    await this.host.loop()?.sendCustomMessage({ customType: "fact-resolution", display: false,
      content: `本次运行的上下文，不是用户消息。上一份回答已按证据修订，后续引用以此为准：\n${answer}` }, { triggerTurn: false });
  }
}
