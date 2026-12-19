import { randomUUID } from "node:crypto";

export interface HostDirectCall {
  readonly id: string;
  readonly kind: "display" | "peek";
  readonly pageTranslationControl: boolean;
}

const HOST_DIRECT_CALL_MAX = 256;
const hostDirectCallIds = new Map<string, HostDirectCall>();

export function createHostDirectCall(kind: HostDirectCall["kind"] = "display", pageTranslationControl = false): HostDirectCall {
  const id = `host-direct-${randomUUID()}`;
  const entry: HostDirectCall = { id, kind, pageTranslationControl };
  hostDirectCallIds.set(id, entry);
  while (hostDirectCallIds.size > HOST_DIRECT_CALL_MAX) {
    const oldest = hostDirectCallIds.keys().next().value;
    if (oldest === undefined) break;
    hostDirectCallIds.delete(oldest);
  }
  return entry;
}

export function isHostDirectCallId(toolCallId: string | undefined): boolean {
  return typeof toolCallId === "string" && hostDirectCallIds.has(toolCallId);
}
