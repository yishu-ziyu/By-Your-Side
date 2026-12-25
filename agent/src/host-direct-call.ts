import { randomUUID } from "node:crypto";

const HOST_DIRECT_CALL_MAX = 256;
const hostDirectCallIds = new Set<string>();

export function createHostDirectCallId(): string {
  const id = `host-direct-${randomUUID()}`;
  hostDirectCallIds.add(id);
  if (hostDirectCallIds.size > HOST_DIRECT_CALL_MAX) hostDirectCallIds.delete(hostDirectCallIds.values().next().value!);
  return id;
}

export function isHostDirectCallId(toolCallId: string | undefined): boolean {
  return typeof toolCallId === "string" && hostDirectCallIds.has(toolCallId);
}
