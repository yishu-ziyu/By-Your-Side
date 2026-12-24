import type { AgentUiEvent } from "../../shared/protocol.js";
import type { UserDelivery } from "../../shared/voice.js";

export type CheckingAnswer = { phase: "checking"; held: AgentUiEvent[] | null; finish: () => void };
export type ContinuedRun = { phase: "continuing"; finish: () => void; fallback: (() => void) | null };

type GateState =
  | { phase: "working"; held: AgentUiEvent[]; fallback: (() => void) | null }
  | CheckingAnswer
  | ContinuedRun
  | { phase: "settled" };

export class AnswerGate {
  private state: GateState = { phase: "settled" };

  constructor(private readonly show: (event: AgentUiEvent) => void) {}

  get held(): AgentUiEvent[] | null {
    return this.state.phase === "working" || this.state.phase === "checking" ? this.state.held : null;
  }

  heldDelivery(): UserDelivery | null {
    for (const event of [...this.held ?? []].reverse()) if (event.kind === "user_delivery") return event.delivery;

    return null;
  }

  runStarted(): void {
    const fallback = this.state.phase === "continuing" ? this.state.fallback : null;

    if (this.state.phase !== "continuing") this.settle();
    this.state = { phase: "working", held: [], fallback };
  }

  runEnded(answered: boolean): void {
    if (this.state.phase !== "working") return;
    const showEarlierAnswer = this.state.fallback;
    this.state.fallback = null;

    if (!answered) showEarlierAnswer?.();
  }

  startCheck(finish: () => void): CheckingAnswer {
    const check: CheckingAnswer = { phase: "checking", held: this.held ?? [], finish };
    this.state = check;

    return check;
  }

  continueRun(finish: () => void, fallback: (() => void) | null = null): ContinuedRun {
    const run: ContinuedRun = { phase: "continuing", finish, fallback };
    this.state = run;

    return run;
  }

  continueFailed(run: ContinuedRun): void {
    if (this.state !== run) return;
    this.state = { phase: "settled" };
    run.fallback?.();
    run.finish();
  }

  get checking(): boolean {
    return this.state.phase === "checking";
  }

  isCurrent(check: CheckingAnswer): boolean {
    return this.state === check;
  }

  release(): void {
    const state = this.state;

    if (state.phase !== "working" && state.phase !== "checking") return;
    const events = state.held ?? [];

    if (state.phase === "working") state.held = [];
    else state.held = null;

    for (const event of events) this.show(event);
  }

  settle(): void {
    const state = this.state;

    this.release();
    this.state = { phase: "settled" };

    if (state.phase === "checking") state.finish();
  }

  drop(): void {
    this.state = { phase: "settled" };
  }
}
