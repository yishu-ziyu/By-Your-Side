interface SideAgentRect {
  fragmentKey?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SideAgentDomOps {
  readField: typeof import("./shared/field-read-in-page.js").readFieldInPage;
  resolve(target: string): Element | null;
  rectOf(target: string): SideAgentRect;
  confirmForClick(target: string, fragmentKey?: string | null): import("./shared/aim.js").AimedRect;
  hitTestAt(target: string, x: number, y: number, fragmentKey?: string | null, href?: string | null): { hit: true };
  rememberPoint(x: number, y: number): { remembered: true; tag: string };
  confirmPoint(x: number, y: number): { same: true };
  click(target: string): { clicked: true };
  fill(target: string, value: string): import("./shared/write-value.js").Written;
  selectOption(target: string, values: import("./shared/choose-options.js").OptionSpec | Array<import("./shared/choose-options.js").OptionSpec>): ReturnType<typeof import("./shared/choose-options.js").chooseOptions>;
  scrollBy(dy: number | null): { atBottom: boolean };
  scrollToBottom(maxSteps?: number): Promise<{ atBottom: boolean }>;
}

interface SideAgentEffect {
  begin(input: { token: string; point?: [number, number]; selector?: string }): Promise<{ ok: true }>;
  watch(token: string): { ok: true };
  diff(token: string): import("../../shared/effect.js").EffectReport | null;
  finish(token: string): { roots: Array<{ sel: string; field?: true }> | "many" } | null;
  finishWatch(token: string): Array<{ sel: string; field?: true }> | "many" | null;
  quietMs(token: string): number | null;
  end(token: string): { ok: true };
}

interface MarkOptions {
  style?: "rect" | "sketch";
  motion?: "grow" | "boil";
  seed?: number;
  step?: number;
}

interface CrossPageMember {
  sessionId: string; title: string; tabId?: number; state?: "waiting" | "reading" | "translating" | "done" | "failed";
}

interface CrossPageView {
  sessionId?: string; title?: string; tabId?: number; state?: CrossPageMember["state"]; members?: CrossPageMember[];
}

interface SideAgentCursor {
  beginAction(id: string, kind: "click" | "fill" | "hover", rect?: SideAgentRect, anchor?: Element, label?: string): void;
  endAction(id: string, outcome: "done" | "failed" | "unknown", point?: [number, number]): void;
  companion?(view: { point: { x: number; y: number } | null; voice: "listening" | "transcribing" | "thinking" | "speaking" | null; fly?: boolean; quiet?: boolean; avoid?: SideAgentRect } | null): void;
  companionLevel?(level: number): void;
  setStatus?(view?: { state: "waiting" | "reading" | "translating" | "done" | "failed"; text?: string; detail?: string; autoHideMs?: number }): void;
  clearStatus?(): void;
  showCrossPage?(view?: CrossPageView): void;
  hideCrossPage?(): void;
  setGlow?(on: boolean): void | Promise<void>;
  showFeedback?(view?: import("./shared/feedback-pill.js").FeedbackPillView): void;
  hideFeedback?(): void;
  expect?(x: number, y: number): void;
  move(x: number, y: number): number;
  gaze?(view: { mode: "at"; rects: SideAgentRect[] } | { mode: "rest" } | { mode: "off" }): void;
  arrive(x: number, y: number): void;
  click(x: number, y: number): void;
  park?(): void;
  replay?(points: Array<{ x: number; y: number; click: boolean }>): void;
  stopReplay?(): void;
  hide(): void;
  leaveTowardPanel?(): Promise<void>;
  returnFromPanel?(): Promise<void>;
  inspect?(rect: SideAgentRect, caption?: string, point?: boolean): void;
  clearInspect?(): Promise<void>;
  showUserControl?(view?: {
    status?: string;
    sub?: string;
    ask?: string;
    action?: string;
    actionEnabled?: boolean;
    members?: Array<{ id: string; initial: string; color: string }>;
  }): void;
  hideUserControl?(): void;
  mark?(
    rect: SideAgentRect,
    label?: string,
    target?: string,
    actions?: Array<{ id: "confirm" | "cancel"; label: string }>,
    options?: MarkOptions,
    observedNode?: Node | Range,
  ): void;
  guide?(rect: SideAgentRect, say: string, target: string, portName: string, options?: MarkOptions, observedNode?: Node): { name: string };
  handoffMark?(rect: SideAgentRect, target: string, options?: MarkOptions, observedNode?: Node): void;
  handoffLabels?(): void;
  releaseHold?(): void;
  clearMarks?(): void;
  for(instanceId: string): SideAgentCursor;
}

interface SideAgentNamespace {
  readMainText?: typeof import("./content/read-main-text.js").readMainText;
  refs?: Map<number, Element>;
  snapshot?: (scope?: string) => string;
  dom?: SideAgentDomOps;
  effect?: SideAgentEffect;
  cursor?: SideAgentCursor;
  cursorState?: (id?: string) => {
    action: string | null; phase: string | null; label: string; labelRect: SideAgentRect | null;
    targetRect: SideAgentRect | null; hidden: boolean; resting: boolean; x: number; y: number; size: number;
  } | null;
  marksState?: () => import("../../shared/host-marks.js").HostDrawnMark[];
  handoffState?: () => Array<{ kind: "field" | "button"; name: string; label: string; labelRect: SideAgentRect | null; faded: boolean; shown: boolean }>;
  edgeTab?: () => import("./content/edge-tab.js").EdgeTabState | null;
  uncoverPageTarget?: (target: Element, x: number, y: number, token: string) => boolean;
  restorePageTarget?: (token: string) => void;
  floatCard?: { uncover(target: Element, x: number, y: number, token: string): boolean; restore(token: string): void };
}

interface Window {
  __sideagent?: SideAgentNamespace;
}
