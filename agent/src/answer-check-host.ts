import type { Api, Model } from "@earendil-works/pi-ai";
import type { AnswerSourceMap } from "../../shared/answer-source.js";
import type { AgentUiEvent } from "../../shared/protocol.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";
import type { AnswerGate } from "./answer-gate.js";
import type { CopyCheck } from "./copied-fields.js";
import type { GoalCheckFile, GoalCheckInput } from "./goal-check.js";
import type { GoalLedger } from "./goal-ledger.js";
import type { AgentEndEvent } from "./run-messages.js";
import type { RunTrace } from "./run-trace.js";
import type { SideCallHost } from "./side-judgment.js";
import type { ToolImageStore } from "./tool-image-ref.js";

export type CheckTrace = Pick<RunTrace, "record" | "recordAt" | "prompt" | "traceCorrelation">;

export interface CheckedRun {
  id(): string | null;
  epoch(): number;
  goal(): string;
  requestStartedAt(): number;
  snapshot(): TaskProgressSnapshot | null;
  streaming(): boolean;
  stoppedByUser(): boolean;
  userHasPage(): boolean;
  userTookOver(): boolean;
  progress(): { progressVersion: number; hasStopped: boolean } | null;
}

export interface AnswerOutput {
  emit(event: AgentUiEvent): void;
  running(): void;
  emitHeld(event: AgentUiEvent): void;
  delivered(): boolean;
  markDelivered(): void;
  deliverText(text: string): void;
  deliverUnsentText(event: AgentEndEvent): void;
}

export interface CheckEvidence {
  ledger: GoalLedger;
  reads?: import("./read-evidence.js").ReadEvidence;
  sources: AnswerSourceMap;
  files(): GoalCheckFile[];
  copyScope(): string;
  copies(current: () => boolean): Promise<{ checks: CopyCheck[]; unavailable: boolean } | null>;
  toolImageStore?(): ToolImageStore | undefined;
}

export interface CheckPage {
  tab(): number | null;
  call(name: "snapshot" | "read_element", params: { tabId: number; target?: string }, timeoutMs: number): Promise<unknown>;
}

export interface VerifiedRun {
  runId: string;
  goal: string[];
  goalPage: GoalCheckInput["goalPage"];
  endedOn: string;
  at: number;
  answerId?: string;
}

export interface AnswerCheckHost {
  gate: AnswerGate;
  run: CheckedRun;
  output: AnswerOutput;
  evidence: CheckEvidence;
  page(): CheckPage | null;
  trace(): CheckTrace;
  loop(): AgentLoop | null;
  models(): ModelPort | null;
  side(): SideCallHost | null;
  headers(model: Model<Api>): Record<string, string> | undefined;
  repair(prompt: string, options: { raiseEffort: boolean; failed: () => void }): void;
  verified(run: VerifiedRun): void;
}

export function answerIdOf(host: Pick<AnswerCheckHost, "gate" | "run">, runId: string | null): { answerId?: string } {
  const delivery = host.gate.heldDelivery() ?? host.run.snapshot()?.conversationContext?.latestDelivery;

  return delivery?.runId === runId && (delivery.kind === "reply" || delivery.kind === "finding") ? { answerId: delivery.id } : {};
}
