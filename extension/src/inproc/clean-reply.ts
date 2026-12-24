import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { cleanHidden, HiddenCharacterFilter } from "../../../shared/hidden-characters.js";

type Content = AssistantMessage["content"][number];

function cleanContent(part: Content): Content {
  return part.type === "text" || part.type === "toolCall" ? cleanHidden(part) : part;
}

export function cleanReply(reply: AssistantMessage): AssistantMessage {
  const content = reply.content.map(cleanContent);

  return content.some((part, index) => part !== reply.content[index]) ? { ...reply, content } : reply;
}

function cleanEvent(event: AssistantMessageEvent, filters: Map<number, HiddenCharacterFilter>): AssistantMessageEvent {
  if (event.type === "done") {
    const message = cleanReply(event.message);

    return message === event.message ? event : { ...event, message };
  }

  if (event.type === "error") {
    const error = cleanReply(event.error);

    return error === event.error ? event : { ...event, error };
  }

  const partial = cleanReply(event.partial);
  let next = partial === event.partial ? event : { ...event, partial };

  if (next.type === "text_delta") {
    const filter = filters.get(next.contentIndex) ?? new HiddenCharacterFilter();
    filters.set(next.contentIndex, filter);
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
  const filters = new Map<number, HiddenCharacterFilter>();

  void (async () => {
    for await (const event of source) out.push(cleanEvent(event, filters));
    out.end();
  })();

  return out;
}
