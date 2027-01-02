import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { cleanHidden, hasHidden, HiddenCharacterFilter, withoutHidden } from "../../../shared/hidden-characters.js";

type Content = AssistantMessage["content"][number];

interface CleanTextState {
  partRef: Content;
  lastRaw: string;
  cleanLen: number;
  seam: string;
  dirty: boolean;
}

interface StreamCleanState {
  filters: Map<number, HiddenCharacterFilter>;
  textStates: Map<number, CleanTextState>;
  dirtyToolIndices: Set<number>;
  cleanObjects: WeakMap<object, Content>;
}

const SEAM_LEN = 16;

function cleanContent(part: Content): Content {
  if (part.type === "text") {
    const text = withoutHidden(part.text);
    return text === part.text ? part : { ...part, text };
  }
  return part.type === "toolCall" ? cleanHidden(part) : part;
}

export function cleanReply(reply: AssistantMessage): AssistantMessage {
  let changed = false;
  const content = new Array<Content>(reply.content.length);
  for (let i = 0; i < reply.content.length; i += 1) {
    const part = reply.content[i]!;
    const cleaned = cleanContent(part);
    if (cleaned !== part) changed = true;
    content[i] = cleaned;
  }

  return changed ? { ...reply, content } : reply;
}

function cleanStreamTextPart(
  part: Extract<Content, { type: "text" }>,
  index: number,
  event: Exclude<AssistantMessageEvent, { type: "done" | "error" }>,
  state: StreamCleanState,
): Content {
  const raw = part.text;
  const prev = state.textStates.get(index);
  // WHY: avoid O(N^2) full-text scans and V8 ConsString flattening across streaming deltas by verifying exact delta append at the active contentIndex (or object identity on inactive blocks), while done/error always run full cleanReply.
  if (prev && !prev.dirty) {
    if (raw === prev.lastRaw) return part;
    if (event.type !== "text_delta" || event.contentIndex !== index) {
      if (prev.partRef === part && raw.length === prev.cleanLen) return part;
    } else if (
      raw.length === prev.cleanLen + event.delta.length &&
      raw.slice(prev.cleanLen) === event.delta &&
      raw.slice(Math.max(0, prev.cleanLen - SEAM_LEN), prev.cleanLen) === prev.seam
    ) {
      if (!event.delta || !hasHidden(event.delta)) {
        prev.partRef = part;
        prev.lastRaw = raw;
        prev.cleanLen = raw.length;
        prev.seam = raw.slice(Math.max(0, raw.length - SEAM_LEN));
        return part;
      }
      prev.dirty = true;
    }
  }
  if (!hasHidden(raw)) {
    state.textStates.set(index, {
      partRef: part,
      lastRaw: raw,
      cleanLen: raw.length,
      seam: raw.slice(Math.max(0, raw.length - SEAM_LEN)),
      dirty: false,
    });
    return part;
  }
  state.textStates.set(index, { partRef: part, lastRaw: "", cleanLen: 0, seam: "", dirty: true });
  const text = withoutHidden(raw);
  return text === raw ? part : { ...part, text };
}

function mayIntroduceJsonHidden(delta: string): boolean {
  return delta.includes("\\") || hasHidden(delta);
}

function cleanStreamPartial(partial: AssistantMessage, event: Exclude<AssistantMessageEvent, { type: "done" | "error" }>, state: StreamCleanState): AssistantMessage {
  if (event.type === "start") {
    state.textStates.clear();
    state.dirtyToolIndices.clear();
  } else if (event.type === "text_start") {
    state.textStates.delete(event.contentIndex);
  } else if (event.type === "toolcall_delta" && mayIntroduceJsonHidden(event.delta)) {
    state.dirtyToolIndices.add(event.contentIndex);
  }
  let changed = false;
  let out: Content[] | null = null;
  const list = partial.content;
  for (let i = 0; i < list.length; i += 1) {
    const part = list[i]!;
    let cleaned: Content = part;
    if (part.type === "text") {
      cleaned = cleanStreamTextPart(part, i, event, state);
    } else if (part.type === "toolCall") {
      if (event.type === "toolcall_delta" && event.contentIndex === i && !state.dirtyToolIndices.has(i)) {
        cleaned = part;
      } else {
        const cached = state.cleanObjects.get(part);
        if (cached) {
          cleaned = cached;
        } else {
          cleaned = cleanHidden(part);
          if (cleaned !== part) state.dirtyToolIndices.add(i);
          else if (event.type !== "toolcall_delta" || event.contentIndex !== i) state.cleanObjects.set(part, part);
        }
      }
    }
    if (cleaned !== part) {
      if (!out) out = list.slice(0, i);
      changed = true;
    }
    if (out) out.push(cleaned);
  }
  return changed && out ? { ...partial, content: out } : partial;
}

function cleanEvent(event: AssistantMessageEvent, state: StreamCleanState): AssistantMessageEvent {
  if (event.type === "done") {
    const message = cleanReply(event.message);

    return message === event.message ? event : { ...event, message };
  }

  if (event.type === "error") {
    const error = cleanReply(event.error);

    return error === event.error ? event : { ...event, error };
  }

  const partial = cleanStreamPartial(event.partial, event, state);
  let next = partial === event.partial ? event : { ...event, partial };

  if (next.type === "text_delta") {
    let filter = state.filters.get(next.contentIndex);
    if (!filter) {
      filter = new HiddenCharacterFilter();
      state.filters.set(next.contentIndex, filter);
    }
    const delta = filter.push(next.delta);
    if (delta !== next.delta) next = { ...next, delta };
  } else if (next.type === "text_end") {
    const content = cleanHidden(next.content);
    if (content !== next.content) next = { ...next, content };
  } else if (next.type === "toolcall_end") {
    const toolCall = cleanHidden(next.toolCall);
    if (toolCall !== next.toolCall) next = { ...next, toolCall };
  }

  return next;
}

export function cleanReplyStream(source: AssistantMessageEventStream): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  const state: StreamCleanState = {
    filters: new Map(),
    textStates: new Map(),
    dirtyToolIndices: new Set(),
    cleanObjects: new WeakMap(),
  };

  void (async () => {
    for await (const event of source) out.push(cleanEvent(event, state));
    out.end();
  })();

  return out;
}
