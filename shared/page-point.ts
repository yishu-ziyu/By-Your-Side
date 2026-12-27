import type { PagePick } from "./page-pick.js";
import { isPagePick, PICK_MAX } from "./page-pick.js";
import type { TabFileKind } from "./tab-icon.js";

export const PAGE_POINT_PORT = "page-point";

export const POINT_SLOTS_MAX = 60;
export const POINT_SLOT_VALUE_MAX = 1500;
const QUESTION_MAX = 2000;
const HISTORY_MAX = 8;
const ANSWER_MAX = 6000;

export type PointSlotKind = "field" | "select" | "check" | "text";

export interface PointSlot {
  id: string;
  pick: number;
  kind: PointSlotKind;
  label: string;
  value: string;
  options?: string[];
  edited?: boolean;
}

export interface PointImage { number: number; dataBase64: string; mimeType: "image/jpeg" }

export interface PointTurn { question: string; answer: string }

export interface PointTab { id: number; title: string; host: string; fileKind?: TabFileKind; iconDataUrl?: string }

export interface PointAsk {
  question: string;
  title: string;
  url: string;
  picks: PagePick[];
  slots: PointSlot[];
  images: PointImage[];
  history: PointTurn[];
}

export type PagePointClientMessage =
  | ({ type: "page_point_request"; requestId: string } & PointAsk)
  | { type: "page_point_cancel"; requestId: string };

export interface PagePointEvent {
  type: "page_point_event";
  requestId: string;
  state: "writing" | "waiting" | "restart" | "done" | "error" | "needs_model";
  text: string;
  error?: string;
}

export type PointToBackground =
  | { type: "capture"; id: string; rect: { x: number; y: number; width: number; height: number }; viewport: { width: number; height: number } }
  | ({ type: "ask"; requestId: string; shown: string } & PointAsk)
  | { type: "open"; requestId: string; url: string; shown: string; ask: PointAsk }
  | { type: "guide"; requestId: string; shown: string; ask: PointAsk }
  | { type: "agent"; requestId: string; shown: string; ask: PointAsk }
  | { type: "dictate"; id: string; phase: "start" | "stop" | "cancel" }
  | { type: "connect_model"; requestId: string }
  | { type: "exchange"; requestId: string; shown: string; answer: string; picks: PagePick[]; images: PointImage[] }
  | { type: "switch_tab"; tabId: number }
  | { type: "stop"; requestId: string };

export type PointFromBackground =
  | { type: "model_ready"; requestId: string }
  | { type: "captured"; id: string; dataUrl: string | null }
  | { type: "reply"; requestId: string; state: PagePointEvent["state"]; text: string; error?: string }
  | { type: "step"; requestId: string; text: string }
  | { type: "result"; requestId: string; text: string; error?: string; tab?: PointTab }
  | { type: "dictated"; id: string; phase: "listening" | "level" | "transcribing" | "done" | "error"; text?: string; level?: number; error?: string }
  | { type: "tab_gone"; tabId: number; closed?: boolean };

export type PointOp = "edit" | "insert" | "answer" | "chart" | "say" | "guide" | "agent" | "open" | "look";

export interface PointBlock { op: PointOp; slot: string; text: string; open: boolean }

const END = /^@{2,3}end[ \t]*$/;

const DIRECTIVE = /^@{2,3}(edit|insert|answer|chart|say|guide|agent|open|look)(?:[ \t]+([\w-]{1,40}))?[ \t]*$/;

// WHY: the reply is applied to the page while it is still arriving, so a last line that may yet turn into a directive must wait instead of being typed into a field.
const maybeDirective = (line: string) => line.startsWith("@@") || line === "@";

const linesOf = (text: string) => text.replace(/\r\n?/g, "\n").split("\n");

// WHY: without thinking, some models keep going after the reply with unrelated text; the end line is the only reliable place to stop listening.
export const pointReplyEnded = (text: string): boolean => linesOf(text).some(line => END.test(line));

// WHY: some models finish an answer normally but leave out the end line; throwing it away makes the user wait for a second model to say the same thing. A reply that writes into the page still needs the end line, because a half-written field is worse than a wait.
export const pointReplyWhole = (text: string): boolean => {
  const blocks = parsePointReply(text, true);

  return blocks.length > 0 && !pointReplyStrays(text) && blocks.every(block => block.op !== "edit" && block.op !== "insert" && (block.op === "agent" || block.op === "guide" || block.op === "look" || block.op === "chart" || (!!block.text.trim() && !linesOf(block.text).some(maybeDirective))));
};

export const pointReplyStrays = (text: string): boolean => {
  const start = text.trimStart().slice(0, 2);

  return !!start && !"@@".startsWith(start);
};

export function parsePointReply(text: string, done: boolean): PointBlock[] {
  const all = linesOf(text);
  const end = all.findIndex(line => END.test(line));
  const lines = end < 0 ? all : all.slice(0, end);
  if (end >= 0) done = true;
  const tail = lines.length - 1;
  const blocks: PointBlock[] = [];
  let body: string[] = [];
  let current: PointBlock | null = null;

  const close = (open: boolean) => {
    if (!current) return;
    current.text = body.join("\n").replace(/^\n+/, "");
    if (!open) current.text = current.text.replace(/\s+$/, "");
    current.open = open;
    body = [];
  };

  for (const [index, line] of lines.entries()) {
    const unfinished = index === tail && !done;

    if (unfinished && maybeDirective(line)) break;
    const directive = unfinished ? null : DIRECTIVE.exec(line);

    if (directive) {
      close(false);
      current = { op: directive[1] as PointOp, slot: directive[2] ?? "", text: "", open: true };
      blocks.push(current);
    } else if (current) body.push(line);
    else if (line.trim()) {
      current = { op: "answer", slot: "", text: "", open: true };
      blocks.push(current);
      body.push(line);
    }
  }

  close(!done);

  return blocks;
}

const string = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

function isSlot(v: unknown): v is PointSlot {
  const s = v as PointSlot;

  return !!s && typeof s === "object" && string(s.id, 40) && /^[\w-]+$/.test(s.id) && Number.isSafeInteger(s.pick)
    && ["field", "select", "check", "text"].includes(s.kind) && string(s.label, 160) && string(s.value, POINT_SLOT_VALUE_MAX)
    && (s.options === undefined || (Array.isArray(s.options) && s.options.length <= 30 && s.options.every(o => string(o, 160))))
    && (s.edited === undefined || typeof s.edited === "boolean");
}

export function isPointAsk(v: unknown): v is PointAsk {
  const a = v as PointAsk;

  return !!a && typeof a === "object" && string(a.question, QUESTION_MAX) && !!a.question.trim() && string(a.title, 500) && string(a.url, 4096)
    && Array.isArray(a.picks) && a.picks.length <= PICK_MAX && a.picks.every(isPagePick)
    && Array.isArray(a.slots) && a.slots.length <= POINT_SLOTS_MAX && a.slots.every(isSlot)
    && Array.isArray(a.images) && a.images.length <= PICK_MAX && a.images.every(i => !!i && Number.isSafeInteger(i.number) && i.mimeType === "image/jpeg" && string(i.dataBase64, 3_500_000))
    && Array.isArray(a.history) && a.history.length <= HISTORY_MAX && a.history.every(t => !!t && string(t.question, QUESTION_MAX) && string(t.answer, ANSWER_MAX));
}

export const pointHistory = (turns: readonly PointTurn[]): PointTurn[] => turns.slice(-HISTORY_MAX).map(turn => ({ question: turn.question.slice(0, QUESTION_MAX), answer: turn.answer.slice(0, ANSWER_MAX) }));

export function isPagePointClientMessage(v: PagePointClientMessage): boolean {
  if (!string(v.requestId, 120) || !v.requestId) return false;

  return v.type === "page_point_cancel" || isPointAsk(v);
}

export function isPagePointEvent(v: PagePointEvent): boolean {
  return string(v.requestId, 120) && !!v.requestId && ["writing", "waiting", "restart", "done", "error", "needs_model"].includes(v.state) && string(v.text, 40_000) && (v.error === undefined || string(v.error, 500));
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\u3000\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001\u300d\u300f\u3011\uff09\u201d\u2019\u300b\u3009]+/gi;
const TRAILING_PUNCT = /[.,;:!?'"`\]}>]+$/;

function normalizeWebUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());

    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch { return null; }
}

function trimCandidateUrl(raw: string): string {
  let out = raw;

  while (out) {
    const stripped = out.replace(TRAILING_PUNCT, "");

    if (stripped !== out) { out = stripped; continue; }

    if (out.endsWith(")") && out.split(")").length > out.split("(").length) { out = out.slice(0, -1); continue; }
    break;
  }

  return out;
}

export function pickedUrl(ask: Pick<PointAsk, "picks">, wanted: string): string | null {
  const target = normalizeWebUrl(wanted);

  if (!target) return null;
  const allowed = new Set<string>();

  for (const pick of ask.picks) {
    for (const link of pick.links ?? []) {
      const href = normalizeWebUrl(link.href);

      if (href) allowed.add(href);
    }

    for (const match of pick.text.matchAll(URL_IN_TEXT)) {
      const href = normalizeWebUrl(trimCandidateUrl(match[0]));

      if (href) allowed.add(href);
    }
  }

  return allowed.has(target) ? target : null;
}
