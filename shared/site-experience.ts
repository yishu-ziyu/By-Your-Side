import { operationOrigin } from "./learned-operations.js";
import { isRecord } from "./record.js";

export const EXPERIENCE_DOCUMENT = "site-notes";
export const PROBLEM_MAX = 120;
export const FIX_MAX = 240;
const MAX_PER_SITE = 30;
const MAX_TOTAL = 400;

export interface SiteExperience {
  id: string;
  origin: string;
  problem: string;
  fix: string;
  runId: string;
  at: number;
  state: "asked" | "kept" | "declined";
}

export const isExperienceText = (value: unknown, max: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= max && !/[\r\n]/.test(value);

export const isExperienceId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);

function isSiteExperience(value: unknown): value is SiteExperience {
  return isRecord(value) && isExperienceId(value.id) && typeof value.origin === "string" && operationOrigin(value.origin) === value.origin
    && isExperienceText(value.problem, PROBLEM_MAX) && isExperienceText(value.fix, FIX_MAX) && typeof value.runId === "string"
    && typeof value.at === "number" && ["asked", "kept", "declined"].includes(String(value.state));
}

// WHY: lessons share the document that holds the site notes of an older version; everything else in it must survive a write.
function parseDocument(text: string | null): Record<string, unknown> & { experiences: SiteExperience[] } | null {
  if (text === null) return { format: 1, sites: {}, experiences: [] };

  try {
    const value: unknown = JSON.parse(text);

    if (!isRecord(value) || value.format !== 1) return null;
    const experiences = value.experiences ?? [];

    return Array.isArray(experiences) && experiences.every(isSiteExperience) ? { ...value, experiences } : null;
  } catch { return null; }
}

export function experiencesIn(text: string | null): SiteExperience[] | null {
  return parseDocument(text)?.experiences ?? null;
}

export function withExperiences(text: string | null, change: (current: SiteExperience[]) => SiteExperience[]): string {
  const document = parseDocument(text);

  if (!document) throw new Error("已保存的经验无法读取，没有改动它。");
  const next = change(document.experiences);
  const newestFirst = [...next].sort((a, b) => b.at - a.at);
  const spare = newestFirst.filter(item => item.state !== "kept");
  const kept = newestFirst.filter(item => item.state === "kept");
  const perSite = new Map<string, number>();

  const room = new Set([...kept, ...spare].filter(item => {
    const count = (perSite.get(item.origin) ?? 0) + 1;
    perSite.set(item.origin, count);

    return count <= MAX_PER_SITE;
  }).slice(0, MAX_TOTAL));

  return `${JSON.stringify({ ...document, experiences: next.filter(item => room.has(item)) })}\n`;
}
