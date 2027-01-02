import { utf8ByteLength } from "./bytes.js";
import { sanitizeTraceForStore } from "./trace-sanitize.js";

const TRACE_SESSIONS_KEPT = 20;

export const TRACE_MAX_AGE_DAYS = 30;

export function expiredSessions(older: readonly string[], now = Date.now()): string[] {
  const sorted = [...older].sort();
  const cutoff = now - TRACE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

  return sorted.slice(0, Math.max(0, sorted.length - (TRACE_SESSIONS_KEPT - 1))).filter((name) => {
    const started = Number(/^(\d+)-/.exec(name)?.[1]);

    return !Number.isFinite(started) || started < cutoff;
  });
}

const LINE_MAX_BYTES = 256 * 1024;
const GOAL_CHECK_LINE_MAX_BYTES = 2 * 1024 * 1024;

const QUEUE_MAX = 128;

export interface TraceSink {
  prepare(): Promise<void>;
  append(line: string): Promise<void>;
  appendBatch?(lines: readonly string[]): Promise<void>;
  savePrompt?(hash: string, text: string): Promise<void>;
}

export type TraceCorrelation = { runId: string | null; goalRevision: string | null; turn: number };

export type TrafficSource = "user" | "automation";

export type TrafficSourceResolver = TrafficSource | (() => TrafficSource);

export type ModelAbortReason = "hedge_loser" | "timeout" | "user_cancel" | "superseded" | "error";

const MODEL_ABORT_REASONS = new Set<ModelAbortReason>(["hedge_loser", "timeout", "user_cancel", "superseded", "error"]);

const ABORT_REASON_PREFIX = "bys_abort:";

export function makeAbortReason(reason: ModelAbortReason): string {
  return `${ABORT_REASON_PREFIX}${reason}`;
}

export function parseAbortReason(reason: unknown): ModelAbortReason | null {
  if (typeof reason === "string") {
    const raw = reason.startsWith(ABORT_REASON_PREFIX) ? reason.slice(ABORT_REASON_PREFIX.length) : reason;
    if (MODEL_ABORT_REASONS.has(raw as ModelAbortReason)) return raw as ModelAbortReason;
  }
  if (reason && typeof reason === "object") {
    const tagged = (reason as { abortReason?: unknown }).abortReason;
    if (typeof tagged === "string" && MODEL_ABORT_REASONS.has(tagged as ModelAbortReason)) return tagged as ModelAbortReason;
    if ((reason as { name?: unknown }).name === "TimeoutError") return "timeout";
  }
  return null;
}

export function classifyAbortReason(signal: AbortSignal | undefined, errorMessage?: string): ModelAbortReason {
  const parsed = parseAbortReason(signal?.reason);
  if (parsed) return parsed;
  if (typeof errorMessage === "string" && /\btimeout\b|\btimed?\s*out\b/i.test(errorMessage)) return "timeout";
  return signal?.aborted ? "user_cancel" : "error";
}

function isEnvFlagEnabled(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

// WHY: keep browser-safe global checks so shared telemetry works identically across Node, service worker, and extension pages without Node imports.
export function detectTrafficSource(): TrafficSource {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> }; navigator?: { webdriver?: boolean } };
  const env = g.process?.env;
  if (env) {
    const explicit = env.SIDEAGENT_TRAFFIC_SOURCE?.trim().toLowerCase();
    if (explicit === "automation" || explicit === "user") return explicit;
    if (isEnvFlagEnabled(env.SIDEAGENT_SMOKE) || isEnvFlagEnabled(env.CI)) return "automation";
  }
  if (g.navigator?.webdriver === true) return "automation";
  return "user";
}

export interface TraceRecorderOptions {
  maxBytes?: number;
  trafficSource?: TrafficSourceResolver;
}

export class TraceRecorder {
  readonly sessionId = crypto.randomUUID();
  readonly sessionName = `${Date.now()}-${this.sessionId}`;
  private readonly sink: TraceSink;
  private readonly maxBytes: number;
  private trafficSourceResolver: TrafficSourceResolver;
  private runId: string | null = null;
  private goalRevision: string | null = null;
  private turn = 0;
  private started = 0;
  private turnStarted = 0;
  private responsePhase: "waiting" | "responding" | "text" = "waiting";
  private tools = new Map<string, number>();
  private prompts = new Set<string>();
  private queue = Promise.resolve();
  private readonly pendingLines: string[] = [];
  private drainingLines = false;
  private prepared = false;
  private bytes = 0;
  private queued = 0;
  private closed = false;
  private dropped = 0;

  constructor(createSink: (sessionName: string) => TraceSink, maxBytesOrOptions: number | TraceRecorderOptions = 8 * 1024 * 1024) {
    this.sink = createSink(this.sessionName);
    if (typeof maxBytesOrOptions === "number") {
      this.maxBytes = maxBytesOrOptions;
      this.trafficSourceResolver = detectTrafficSource;
    } else {
      this.maxBytes = maxBytesOrOptions.maxBytes ?? 8 * 1024 * 1024;
      this.trafficSourceResolver = maxBytesOrOptions.trafficSource ?? detectTrafficSource;
    }
  }

  setTrafficSource(source: TrafficSourceResolver): void {
    this.trafficSourceResolver = source;
  }

  private resolveTrafficSource(): TrafficSource {
    try {
      return typeof this.trafficSourceResolver === "function" ? this.trafficSourceResolver() : this.trafficSourceResolver;
    } catch {
      return "user";
    }
  }

  begin(text: string, context: unknown, model: unknown, correlation?: { runId?: string | null; goalRevision?: string | null }): void {
    this.runId = correlation?.runId ?? crypto.randomUUID();
    this.goalRevision = correlation?.goalRevision ?? null;
    this.turn = 0;
    this.started = Date.now();
    this.responsePhase = "waiting";
    this.tools.clear();
    this.record("run_start", { text, context, model });
  }

  setRun(runId: string | null): void {
    this.runId = runId;
  }

  event(event: { type: string; [key: string]: unknown }): void {
    const now = Date.now();

    if (event.type === "message_update") {
      if (this.responsePhase === "waiting") {
        this.responsePhase = "responding";
        this.record("first_response", { elapsedMs: now - this.turnStarted });
      }

      if (this.responsePhase !== "text" && (event.assistantMessageEvent as { type?: string } | undefined)?.type === "text_delta") {
        this.responsePhase = "text";
        this.record("first_text", { elapsedMs: now - this.turnStarted });
      }

      return;
    }

    if (event.type === "tool_execution_update") {
      const partial = event.partialResult as { details?: { programStep?: unknown } } | undefined;

      if ((event.toolName === "browser_run" || event.toolName === "learned_operation") && partial?.details?.programStep) {
        this.record("program_step", { parentToolCallId: event.toolCallId, step: partial.details.programStep });
      }

      return;
    }

    if (event.type === "turn_start") {
      this.turn++;
      this.turnStarted = now;
      this.responsePhase = "waiting";
    }

    if (event.type === "tool_execution_start") this.tools.set(String(event.toolCallId), now);
    const data: Record<string, unknown> = { ...event };
    delete data.type;

    if (event.type === "agent_end") {
      delete data.messages;
      data.elapsedMs = this.started ? now - this.started : undefined;
    }

    if (event.type === "turn_end") {
      const usage = (event.message as { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } } | undefined)?.usage;
      data.usage = usage && { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
      delete data.message;
      delete data.toolResults;
      data.elapsedMs = now - this.turnStarted;
    }

    if (event.type === "tool_execution_end") {
      const start = this.tools.get(String(event.toolCallId));
      data.elapsedMs = start === undefined ? undefined : now - start;
      this.tools.delete(String(event.toolCallId));
    }

    this.record(event.type, data);
  }

  prompt(hash: string, text: string): void {
    const save = this.sink.savePrompt;
    if (!save || this.prompts.has(hash) || !/^[a-f0-9]{64}$/.test(hash)) return;
    this.prompts.add(hash);
    this.queued++;
    this.queue = this.queue.then(async () => {
      if (!this.prepared) {
        await this.sink.prepare();
        this.prepared = true;
      }
      await save.call(this.sink, hash, text);
    }).catch(() => { this.prompts.delete(hash); }).finally(() => { this.queued--; });
  }

  traceCorrelation(): TraceCorrelation {
    return { runId: this.runId, goalRevision: this.goalRevision, turn: this.turn };
  }

  recordAt(correlation: TraceCorrelation, type: string, data: Record<string, unknown> = {}): void {
    this.write(type, data, correlation);
  }

  record(type: string, data: Record<string, unknown> = {}): void {
    this.write(type, data, this.traceCorrelation());
  }

  private write(type: string, data: Record<string, unknown>, correlation: TraceCorrelation): void {
    if (this.closed) return;

    if (this.queued >= QUEUE_MAX) {
      this.dropped++;

      return;
    }

    try {
      const droppedPiece = this.dropped ? { droppedEvents: this.dropped } : {};
      const trafficSource = this.resolveTrafficSource();
      const trace = { time: new Date().toISOString(), sessionId: this.sessionId, runId: correlation.runId, goalRevision: correlation.goalRevision, turn: correlation.turn, trafficSource, type, data: sanitizeTraceForStore(data), ...droppedPiece };
      let line = JSON.stringify(trace) + "\n";

      this.dropped = 0;

      if (utf8ByteLength(line) > (type === "goal_check" ? GOAL_CHECK_LINE_MAX_BYTES : LINE_MAX_BYTES)) {
        line = JSON.stringify({ time: new Date().toISOString(), sessionId: this.sessionId, runId: correlation.runId, goalRevision: correlation.goalRevision, turn: correlation.turn, trafficSource,
          type, toolCallId: data.toolCallId, truncated: true, originalBytes: utf8ByteLength(line), reason: "record size limit" }) + "\n";
      }

      if (this.bytes + utf8ByteLength(line) > this.maxBytes) {
        this.closed = true;
        line = JSON.stringify({ time: new Date().toISOString(), sessionId: this.sessionId, runId: correlation.runId, goalRevision: correlation.goalRevision, trafficSource,
          type: "trace_limit", truncated: true, reason: "session byte limit; subsequent events omitted" }) + "\n";
      }

      this.bytes += utf8ByteLength(line);
      this.queued++;
      this.pendingLines.push(line);
      this.scheduleLineDrain();
    } catch {  }
  }

  private scheduleLineDrain(): void {
    if (this.drainingLines) return;
    this.drainingLines = true;
    // WHY: coalesce bursts of diagnostic trace lines emitted in the same tick or while an IDB write is in flight into a single appendBatch transaction.
    this.queue = this.queue.then(async () => {
      try {
        while (this.pendingLines.length > 0) {
          if (!this.prepared) {
            await this.sink.prepare();
            this.prepared = true;
          }
          const batch = this.pendingLines.splice(0);
          try {
            if (this.sink.appendBatch) {
              await this.sink.appendBatch(batch);
            } else {
              for (const item of batch) await this.sink.append(item);
            }
          } catch {
          } finally {
            this.queued -= batch.length;
          }
        }
      } catch {
        const remaining = this.pendingLines.splice(0).length;
        this.queued -= remaining;
      } finally {
        this.drainingLines = false;
        if (this.pendingLines.length > 0) this.scheduleLineDrain();
      }
    });
  }

  flush(): Promise<void> { return this.queue; }
}
