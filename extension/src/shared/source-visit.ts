export type VisitResult = "ready" | "unknown" | "intervened" | "stale" | "missing" | "located";

export interface SourceVisit {
  id: string;
  order: number;
  signal: AbortSignal;
  ownsNavigation(): boolean;
  check(): VisitResult;
  stop(reason: VisitResult): void;
  fragment(hash: string, reused: boolean): Promise<VisitResult>;
}

export type SourcePage = typeof globalThis & { bysSourceVisit?: SourceVisit };

export const SOURCE_VISIT_TTL = 16_000;

export interface SourceRequest {
  type: "SOURCE_REQUEST";
  action: "claim" | "check" | "cancel";
  windowId: number;
  id: string;
  order: number;
}

export function isSourceRequest(value: unknown): value is SourceRequest {
  const m = value as Partial<SourceRequest> | null;
  return m?.type === "SOURCE_REQUEST" && (m.action === "claim" || m.action === "check" || m.action === "cancel")
    && Number.isSafeInteger(m.windowId) && m.windowId! > 0 && Number.isFinite(m.order)
    && typeof m.id === "string" && m.id.length > 0 && m.id.length <= 80;
}
