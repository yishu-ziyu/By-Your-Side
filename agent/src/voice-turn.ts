import type { TaskProgressSnapshot, UserDelivery, UserDeliveryStream, VoiceInputContext, VoiceTarget } from '../../shared/voice.js';

export interface VoiceTurnInput {
  turn: number;
  snapshot: TaskProgressSnapshot | null;
  targets?: VoiceTarget[];
  input?: VoiceInputContext;
  context: { phase: "pending" | "ready" } | { phase: "failed"; error: string };
}

const contextWaiters = new WeakMap<VoiceTurnInput, Set<() => void>>();

export function notifyVoiceContext(turn: VoiceTurnInput): void {
  const waiters = contextWaiters.get(turn);

  if (!waiters || waiters.size === 0) return;
  contextWaiters.delete(turn);

  for (const wake of [...waiters]) wake();
}

export function onVoiceContextSettled(turn: VoiceTurnInput, wake: () => void): () => void {
  let waiters = contextWaiters.get(turn);

  if (!waiters) {
    waiters = new Set();
    contextWaiters.set(turn, waiters);
  }

  waiters.add(wake);

  return () => {
    waiters?.delete(wake);

    if (waiters && waiters.size === 0 && contextWaiters.get(turn) === waiters) contextWaiters.delete(turn);
  };
}

export function voiceContextWaiterCount(turn: VoiceTurnInput): number {
  return contextWaiters.get(turn)?.size ?? 0;
}

export function commitVoiceInput(turn: VoiceTurnInput, input: VoiceInputContext | undefined, pending?: boolean): void {
  turn.input = input;
  if (turn.context.phase !== "failed") {
    turn.context = { phase: pending ? "pending" : "ready" };
    if (!pending) notifyVoiceContext(turn);
  }
}

export function receiveVoiceContext(turn: VoiceTurnInput, input: VoiceInputContext | undefined, error?: string): void {
  turn.input = input;
  turn.context = error ? { phase: "failed", error } : { phase: "ready" };
  notifyVoiceContext(turn);
}

const VOICE_TURN_PHASES = ['PREPARING', 'COMMITTED', 'COMPLETED', 'DISCARDED', 'INTERRUPTED'] as const;

type VoiceTurnPhase = (typeof VOICE_TURN_PHASES)[number];

export type DeliveryStreamDecision = 'pass' | 'held' | 'dropped';

interface ReleasedVoiceOutput { streams: UserDeliveryStream[]; deliveries: UserDelivery[] }

const EMPTY_OUTPUT = (): ReleasedVoiceOutput => ({streams: [], deliveries: []});

interface Turn {
  conversationId: string;
  phase: VoiceTurnPhase;
  held: Map<string, UserDeliveryStream>;
  heldDeliveries: Map<string, UserDelivery>;
  dropped: Set<string>;
}

const MAX_TRACKED_TURNS = 32;

export class VoiceTurnGate {
  private readonly turns = new Map<string, Turn>();
  private readonly order: string[] = [];

  begin(turnId: string, conversationId: string): void {
    this.turns.set(turnId, { conversationId, phase: 'PREPARING', held: new Map(), heldDeliveries: new Map(), dropped: new Set() });
    this.order.push(turnId);

    while (this.order.length > MAX_TRACKED_TURNS) {
      const oldest = this.order.shift()!;

      if (oldest !== turnId) this.turns.delete(oldest);
    }
  }
  phase(turnId: string): VoiceTurnPhase | null { return this.turns.get(turnId)?.phase ?? null; }
  conversationOf(turnId: string): string | null { return this.turns.get(turnId)?.conversationId ?? null; }
  preparing(conversationId?: string): string[] {
    return this.order.filter(id => this.turns.get(id)?.phase === 'PREPARING'
      && (conversationId === undefined || this.turns.get(id)!.conversationId === conversationId));
  }
  committed(conversationId?: string): string[] {
    return this.order.filter(id => this.turns.get(id)?.phase === 'COMMITTED'
      && (conversationId === undefined || this.turns.get(id)!.conversationId === conversationId));
  }

  holdDeliveryStream(stream: UserDeliveryStream, conversationId?: string): DeliveryStreamDecision {
    const abandoned = [...this.turns.values()].some(turn => turn.dropped.has(stream.id));

    if (abandoned) return 'dropped';
    const preparing = this.preparing(conversationId);

    if (!preparing.length) return 'pass';

    for (const turnId of preparing) this.turns.get(turnId)!.held.set(stream.id, stream);

    return 'held';
  }

  holdUserDelivery(delivery: UserDelivery, conversationId?: string): DeliveryStreamDecision {
    const preparing = this.preparing(conversationId);

    if (!preparing.length) return 'pass';

    for (const turnId of preparing) this.turns.get(turnId)!.heldDeliveries.set(delivery.id, delivery);

    return 'held';
  }

  commit(turnId: string): ReleasedVoiceOutput | null {
    const turn = this.turns.get(turnId);

    if (!turn || turn.phase !== 'PREPARING') return null;
    turn.phase = 'COMMITTED';

    return this.take(turn);
  }

  discard(turnId: string): ReleasedVoiceOutput { return this.abandon(turnId, 'DISCARDED'); }
  interrupt(turnId: string): ReleasedVoiceOutput { return this.abandon(turnId, 'INTERRUPTED'); }
  complete(turnId: string): void {
    const turn = this.turns.get(turnId);

    if (!turn) return;
    turn.phase = 'COMPLETED';
    turn.held.clear();
    turn.heldDeliveries.clear();
  }
  clear(): void {
    this.turns.clear();
    this.order.length = 0;
  }

  private abandon(turnId: string, phase: VoiceTurnPhase): ReleasedVoiceOutput {
    const turn = this.turns.get(turnId);

    if (!turn) return EMPTY_OUTPUT();
    turn.phase = phase;

    for (const id of turn.held.keys()) turn.dropped.add(id);
    turn.held.clear();
    const deliveries = [...turn.heldDeliveries.values()];
    turn.heldDeliveries.clear();

    return {streams: [], deliveries};
  }
  private take(turn: Turn): ReleasedVoiceOutput {
    const streams = [...turn.held.values()];
    const deliveries = [...turn.heldDeliveries.values()];
    turn.held.clear();
    turn.heldDeliveries.clear();

    return {streams, deliveries};
  }
}
