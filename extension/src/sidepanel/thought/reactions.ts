import { hasSecretText } from "../../../../shared/cursor-ask.js";
import { redactCredentialText } from "../../../../shared/untrusted.js";
import { validInput, type Reaction, type IntentInput, type Choice } from "../../shared/thought.js";

export const REACTION_IDLE = 1900;
export const MAX_REQUESTS = 8;

export function cleanText(text: unknown, limit: number) {
  if (typeof text !== "string" || text.length > 6000 || hasSecretText(text) || redactCredentialText(text) !== text) return "";
  return text.replace(/\s+/g, " ").trim().slice(0, limit);
}

const actions = new Set<Reaction["action"]>([
  "click",
  "input",
  "adjust",
  "drag",
  "select",
  "opened",
  "dismissed",
  "back",
  "source",
  "write",
  "undo",
  "reply",
]);
function safeValue(value: unknown) {
  if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") return value;
  if (typeof value === "string" && value.length <= 240 && (value === "" || cleanText(value, 240))) return value;
  return undefined;
}

export function reaction(view: string, act: Reaction["action"], subject: string, value?: unknown): Reaction | undefined {
  if (!actions.has(act)) return;
  const title = cleanText(view, 80),
    label = cleanText(subject, 120),
    choice = safeValue(value);
  if (!title || !label || (value !== undefined && choice === undefined)) return;
  return { view: title, action: act, label, ...(choice !== undefined ? { value: choice } : {}) };
}

// WHY: 一次连续输入只留下最终文本。多次调节可以看出方向的改变，不能把来回试验当作一次最终选择。
export class ReactionHistory {
  private entries: Reaction[] = [];
  private merge = false;
  clear() {
    this.entries = [];
    this.merge = false;
  }
  discardUnfinishedInput() {
    if (this.merge && this.entries.at(-1)?.action === "input") this.entries.pop();
    this.merge = false;
  }
  changed(view: string, before: Record<string, Choice>, after: Record<string, Choice>) {
    const last = this.entries.at(-1);
    if (!last || last.view !== view || !this.merge) return;
    const changes = last.changes ?? Object.create(null);
    for (const [k, value] of Object.entries(after)) {
      if (value === before[k] || typeof value === "string" || typeof value !== typeof before[k] || !cleanText(k, 40)) continue;
      if (!changes[k] && Object.keys(changes).length >= 4) continue;
      const pair = changes[k] ?? [before[k], value];
      changes[k] = [pair[0], value];
      if (pair[0] === value) delete changes[k];
    }
    if (Object.keys(changes).length) last.changes = changes;
  }
  remember(item: Reaction) {
    const last = this.entries.at(-1);
    const same = last && last.action === item.action && last.view === item.view && last.label === item.label;
    if (same && (item.action === "select" || item.action === "source") && item.value === last.value) return false;
    if (same && item.action === "input" && this.merge) {
      if (last.hintShown && !item.hintShown) item.hintShown = last.hintShown;
      this.entries[this.entries.length - 1] = item;
    } else if (same && item.action === "adjust" && typeof item.value === "number" && this.merge) {
      const a = last.from,
        b = last.value,
        c = item.value;
      const reversal = typeof a === "number" && typeof b === "number" && typeof c === "number" && (b - a) * (c - b) < 0;
      const change = { ...item, from: reversal ? b : (a ?? b) };
      if (reversal) this.entries.push(change);
      else this.entries[this.entries.length - 1] = change;
    } else this.entries.push(item);
    this.merge = true;
    if (this.entries.length > 8) this.entries.shift();
    return true;
  }
  snapshot() {
    this.merge = false;
    return this.entries.slice();
  }
}

export function continuedInput(
  input: IntentInput,
  previous: {
    title: string;
    values: Record<string, Choice>;
    visible: string;
    draft: string;
  },
  history: ReactionHistory,
  follow: boolean,
): IntentInput {
  const p: NonNullable<IntentInput["prior"]> = {
    title: cleanText(previous.title, 80),
    values: Object.fromEntries(
      Object.entries(previous.values).filter(([k, v]) => cleanText(k, 40) && safeValue(v) !== undefined),
    ),
    visible: cleanText(previous.visible, 480),
    reactions: history.snapshot(),
  };
  if (input.draft !== previous.draft && input.draft.startsWith(previous.draft)) p.previousDraft = cleanText(previous.draft, 460);
  const next: IntentInput = { ...input, prior: p, ...(follow ? { follow: true } : {}) };
  while (!validInput(next) && p.reactions && p.reactions.length > 1) p.reactions.shift();
  if (!validInput(next)) p.values = {};
  if (!validInput(next)) {
    delete p.previousDraft;
    delete p.visible;
  }
  return next;
}
