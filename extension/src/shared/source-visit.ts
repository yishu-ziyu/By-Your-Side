export type VisitResult = "ready" | "unknown" | "intervened" | "stale" | "missing" | "located";

export interface SourceVisit {
  id: string;
  order: number;
  signal: AbortSignal;
  ownsNavigation(): boolean;
  check(): VisitResult;
  stop(reason: VisitResult): void;
  follow(): void;
  fragment(hash: string, reused: boolean): Promise<VisitResult>;
}

export type SourcePage = typeof globalThis & { bysSourceVisit?: SourceVisit };

export const SOURCE_VISIT_TTL = 16_000;

// WHY: 各上下文的 performance 时钟在电脑睡眠后会彼此错开，跨上下文比较点击和输入的先后只能用系统时间。
// 平时保留亚毫秒精度，只有和系统时间明显错开时才补上差值。
export function wallTime(at = performance.now()): number {
  const slept = Date.now() - (performance.timeOrigin + performance.now());
  return performance.timeOrigin + at + (Math.abs(slept) < 20 ? 0 : slept);
}

// WHY: 网页里同名的元素或内嵌框也会出现在这个全局名字上，读跨站内嵌框的属性还会抛错；它们不是自有属性。
export function activeVisit(): SourceVisit | undefined {
  if (!Object.hasOwn(globalThis, "bysSourceVisit")) return undefined;
  const visit = (globalThis as SourcePage).bysSourceVisit;
  return typeof visit?.stop === "function" ? visit : undefined;
}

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
