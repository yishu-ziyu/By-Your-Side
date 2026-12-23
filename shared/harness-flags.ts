import { isObjectValue as isRecord } from "./record.js";

export const HARNESS_FLAGS_KEY = "sideagent_harness_flags";

const DEFAULTS = { batchArchive: true, shortStateNote: true, treeWithoutRepeats: true, steadyRewriteEffort: true, adaptiveHedge: true };

export type HarnessFlag = keyof typeof DEFAULTS;

let overrides = new Map<string, boolean>();

export function receiveHarnessFlags(value: unknown): void {
  overrides = new Map(isRecord(value) ? Object.entries(value).filter((entry): entry is [string, boolean] => entry[0] in DEFAULTS && typeof entry[1] === "boolean") : []);
}

export const harnessFlag = (name: HarnessFlag): boolean => overrides.get(name) ?? DEFAULTS[name];
