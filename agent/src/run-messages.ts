import type { AgentLoop } from "./agent-loop.js";
import { UNSAVED_FIELDS_ALERT } from "../../shared/effect.js";

export type AgentEndEvent = Extract<Parameters<Parameters<AgentLoop["subscribe"]>[0]>[0], { type: "agent_end" }>;

export function finalAssistantText(messages: ReadonlyArray<{ role: string; content?: unknown }>): string {
  const last = messages.filter(message => message.role === "assistant").at(-1);

  if (!last || !Array.isArray(last.content)) return "";

  return last.content.filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("").trim();
}

export function lastAssistantStopReason(messages: ReadonlyArray<{ role: string; stopReason?: unknown }>): string | null {
  const last = [...messages].reverse().find(message => message.role === "assistant");

  return typeof last?.stopReason === "string" ? last.stopReason : null;
}

export function lastAssistantHasToolCall(messages: ReadonlyArray<{ role: string; content?: unknown }>): boolean {
  const last = [...messages].reverse().find(message => message.role === "assistant");

  if (!last || !Array.isArray(last.content)) return false;

  return last.content.some(part => !!part && typeof part === "object" && (part as { type?: unknown }).type === "toolCall");
}

export function lastAssistantError(messages: unknown): string | null {
  if (!Array.isArray(messages)) return null;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; errorMessage?: unknown };

    if (m && m.role === "assistant" && typeof m.errorMessage === "string" && m.errorMessage) {
      return m.errorMessage;
    }
  }

  return null;
}

export function detailsHaveUnsavedAlert(details: unknown): boolean {
  if (!details || typeof details !== "object" || !("effect" in details)) return false;
  const effect = details.effect;
  if (!effect || typeof effect !== "object" || !("alerts" in effect) || !Array.isArray(effect.alerts)) return false;
  return effect.alerts.some(alert => typeof alert === "string" && alert.includes(UNSAVED_FIELDS_ALERT));
}

export function unsavedFieldsSeenInMessages(messages: readonly { role: string; content?: unknown; details?: unknown }[]): boolean {
  let start = messages.length - 1;
  while (start >= 0 && messages[start]?.role !== "user") start -= 1;
  for (let i = start + 1; i < messages.length; i += 1) {
    const message = messages[i];
    if (message?.role !== "toolResult") continue;
    if (detailsHaveUnsavedAlert(message.details)) return true;
    const content = message.content;
    if (typeof content === "string") {
      if (content.includes(UNSAVED_FIELDS_ALERT)) return true;
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part && typeof part === "object" && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string" && part.text.includes(UNSAVED_FIELDS_ALERT)) {
        return true;
      }
    }
  }
  return false;
}

export function memoryChangedInRun(messages: readonly { role: string; toolName?: string; isError?: boolean; details?: unknown }[]): boolean {
  return messages.some((m) => m.role === "toolResult" && m.toolName === "user_memory" && !m.isError
    && !!m.details && typeof m.details === "object" && "action" in m.details
    && (m.details.action === "saved" || m.details.action === "updated" || m.details.action === "forgotten"));
}
