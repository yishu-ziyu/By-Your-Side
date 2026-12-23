import type { Message } from "@earendil-works/pi-ai";
import { RUN_CONTEXT_HEADER, STATE_NOTE_HEADER } from "./context-fit.js";

export interface RequestShape {
  messages: number;
  chars: number;
  sharedMessages: number;
  sharedChars: number;
  byKind: Record<string, number>;
}

function hashText(text: string): number {
  let hash = 0x811c9dc5;

  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);

  return hash >>> 0;
}

const opening = (message: Message): string => {
  if (typeof message.content === "string") return message.content.slice(0, 80);
  const first = message.content[0];

  return first?.type === "text" ? first.text.slice(0, 80) : "";
};

function kindOf(message: Message): string {
  if (message.role !== "user") return message.role;
  const text = opening(message);

  if (text.startsWith(RUN_CONTEXT_HEADER)) return "run_context";

  return text.startsWith(STATE_NOTE_HEADER) ? "state_note" : "user";
}

const sentText = (message: Message): string => JSON.stringify(message, (key, value: unknown) => {
  if (key === "details" || key === "timestamp" || key === "usage") return undefined;

  if (value && typeof value === "object" && "type" in value && value.type === "image" && "data" in value && typeof value.data === "string") return `image:${value.data.length}:${value.data.slice(-32)}`;

  return value;
});

export class RequestShapeMeter {
  private last: number[] = [];

  measure(prefix: string, messages: readonly Message[]): RequestShape {
    const texts = [prefix, ...messages.map(sentText)];
    const hashes = texts.map(hashText);
    let shared = 0;

    while (shared < hashes.length && hashes[shared] === this.last[shared]) shared += 1;
    this.last = hashes;
    const byKind: Record<string, number> = {};
    messages.forEach((message, index) => { const kind = kindOf(message); byKind[kind] = (byKind[kind] ?? 0) + texts[index + 1]!.length; });
    const sum = (list: readonly string[]) => list.reduce((total, text) => total + text.length, 0);

    return { messages: messages.length, chars: sum(texts), sharedMessages: Math.max(0, shared - 1), sharedChars: sum(texts.slice(0, shared)), byKind };
  }
}
