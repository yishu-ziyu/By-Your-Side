import type { VoiceCommand, VoiceDiagRecord } from "./voice.js";

export const VOICE_CAPTURE_MAX_AGE_DAYS = 14;

type VoiceCaptureCommand = Extract<VoiceCommand, { kind: "capture" }>;

type VoiceTimingCommand = Extract<VoiceCommand, { kind: "timing" }>;

const HOST_TIMING_EVENTS = new Set(["gpt_live_delegation", "gpt_live_task_bound", "gpt_live_task_queued", "gpt_live_delegation_context", "gpt_live_host_gate", "gpt_live_host_gate_failed", "gpt_live_route_start", "gpt_live_progress", "voice_metric", "voice_route"]);

const HOST_TIMING_FIELDS = new Set(["delegationId", "requestId", "kind", "source", "diverged", "delegatedChars", "userWordsChars", "runId", "conversationId", "channel", "chars", "viaSession", "turnId", "turn", "name", "ms", "waitMs", "routeMs", "path", "quietMs"]);

interface VoiceCaptureLine {
  at: number;
  voiceId: string;
  conversationId: string;
  turn: number | null;
  type: "ready" | "append" | "commit" | "asr" | "forward" | "gap" | "text" | "mark" | "timing" | "host";
  [field: string]: unknown;
}

export interface VoiceCaptureSink {
  appendLine(day: string, text: string): void;
  cleanup(now: number): void;
}

export const voiceCaptureDayKey = (at: number): string => {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export function pttTimingLine(at: number, pttId: string, conversationId: string, point: string): string {
  const line: VoiceCaptureLine = { at, voiceId: pttId, conversationId, turn: null, type: "timing", src: "ptt", point };

  return `${JSON.stringify(line)}\n`;
}

export class VoiceCaptureRecorder {
  private cleanedFor: string | null = null;

  constructor(private readonly sink: VoiceCaptureSink, private readonly log: (message: string) => void = () => {}, private readonly now: () => number = Date.now) {}

  begin(voiceId: string): void {
    if (this.cleanedFor === voiceId) return;
    this.cleanedFor = voiceId;

    try { this.sink.cleanup(this.now()); }
    catch (error) { this.log(`[voice-capture] 清理失败：${this.text(error)}`); }
  }

  record(voiceId: string, conversationId: string, record: VoiceDiagRecord): void {
    try {
      const at = this.now();

      switch (record.type) {
        case "ready":
          this.append({ at, voiceId, conversationId, turn: null, type: "ready", sampleRate: record.sampleRate, maxSeconds: record.maxSeconds });

          return;
        case "append": {
          const bytes = Math.floor(record.audio.length * 3 / 4) - (record.audio.endsWith("==") ? 2 : record.audio.endsWith("=") ? 1 : 0);

          this.append({ at, voiceId, conversationId, turn: record.turn, type: "append", seq: record.seq, eventId: record.eventId, frame: record.frame, samples: record.samples, bytes });

          return;
        }

        case "commit":
          this.append({ at, voiceId, conversationId, turn: record.turn, type: "commit", eventId: record.eventId });

          return;

        case "asr":
          this.append({ at, voiceId, conversationId, turn: record.turn, type: "asr", itemId: record.itemId, outcome: record.outcome, text: record.text });

          return;
        case "forward":
          this.append({ at, voiceId, conversationId, turn: record.turn, type: "forward", itemId: record.itemId, text: record.text });

          return;
      }
    } catch (error) {
      this.gap(voiceId, conversationId, null, this.text(error));
    }
  }

  command(voiceId: string, conversationId: string, command: VoiceCaptureCommand): void {
    try {
      const at = this.now();

      if (command.displayText !== undefined) this.append({ at, voiceId, conversationId, turn: command.turn, type: "text", source: "display", text: command.displayText });

      if (command.mark === true) {
        const mark: VoiceCaptureLine = { at, voiceId, conversationId, turn: command.turn, type: "mark" };

        if (command.note) mark.note = command.note;
        this.append(mark);
      }
    } catch (error) {
      this.gap(voiceId, conversationId, null, this.text(error));
    }
  }

  timing(voiceId: string, conversationId: string, command: VoiceTimingCommand): void {
    const line: VoiceCaptureLine = { at: command.at, voiceId, conversationId, turn: command.turn ?? null, type: "timing", src: "panel", point: command.point };

    if (command.key) line.key = command.key;

    if (command.ref) line.ref = command.ref;
    this.append(line);
  }

  host(event: string, fields: Record<string, unknown>): void {
    if (!HOST_TIMING_EVENTS.has(event)) return;

    try {
      const voiceId = typeof fields.voiceId === "string" ? fields.voiceId : "unknown";
      const conversationId = typeof fields.conversationId === "string" ? fields.conversationId : "default";
      const turn = typeof fields.turn === "number" ? fields.turn : null;
      const line: VoiceCaptureLine = { at: this.now(), voiceId, conversationId, turn, type: "host", event };

      for (const [key, value] of Object.entries(fields)) {
        if (!HOST_TIMING_FIELDS.has(key) || key === "turn" || key === "conversationId") continue;

        if (typeof value === "number" || typeof value === "boolean" || typeof value === "string" && value.length <= 160) line[key] = value;
      }

      this.append(line);
    } catch (error) {
      this.log(`[voice-capture] 记录失败：${this.text(error)}`);
    }
  }

  private text(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
  }

  private gap(voiceId: string, conversationId: string, turn: number | null, detail: string): void {
    this.append({ at: this.now(), voiceId, conversationId, turn, type: "gap", code: "write_failed", detail });
  }

  private append(line: VoiceCaptureLine): void {
    try {
      this.sink.appendLine(voiceCaptureDayKey(line.at), `${JSON.stringify(line)}\n`);
    } catch (error) {
      this.log(`[voice-capture] 记录失败：${this.text(error)}`);
    }
  }
}
