import { BROWSE_HABIT_DAYS, type BrowseDay } from "./browse-habits.js";

const VISIT_LINE = /^\d{2}:\d{2}\s+打开\s+([^\s「]+)/u; // WHY: hardcode-ok matches the log format written by browse-habits.ts.
const CLICK_LINE = /^\d{2}:\d{2}\s+在\s+(\S+)\s+点「(.+?)」(?:\s+→\s+(\S+))?$/u; // WHY: hardcode-ok matches the log format written by browse-habits.ts.
const INPUT_LINE = /^\d{2}:\d{2}\s+在\s+(\S+)\s+的「(.+)」(?:输入并回车|填)「/u; // WHY: hardcode-ok matches the log format written by browse-habits.ts.

const AUTH_PATH = /\/(?:login|signin|sign-in|signup|sign-up|register|oauth2?|auth|sso|logout)(?:\/|$|\?)/i;
const AUTH_LABEL = /^(?:登录|登陆|注册|退出|登出|验证|验证码|log ?in|sign ?in|sign ?up|log ?out|verify)$/iu; // WHY: hardcode-ok filters explicit authentication controls excluded by BROWSE_HABIT_PROMPT.

interface ParsedLine {
  kind: "visit" | "click" | "input" | "other";
  host: string | null;
  targetHost: string | null;
  signature: string | null;
  pathShape: string | null;
  authNoise: boolean;
}

interface HostStats {
  days: Set<string>;
  interactiveDays: Set<string>;
  interactiveTotal: number;
  multiPageDays: Set<string>;
  dayPaths: Map<string, Set<string>>;
  signatures: Map<string, { count: number; days: Set<string>; interactive: boolean }>;
}

export interface FilteredBrowsing {
  days: BrowseDay[];
  eligibleHosts: string[];
  keptLines: number;
  droppedLines: number;
  reason: "eligible" | "empty" | "no_repeatable_signal";
}

function hostFromTarget(rawTarget: string): string | null {
  const cleaned = rawTarget.replace(/^https?:\/\//i, "");
  const slash = cleaned.indexOf("/");
  const query = cleaned.indexOf("?");
  const cut = slash >= 0 && query >= 0 ? Math.min(slash, query) : Math.max(slash, query);
  const host = (cut >= 0 ? cleaned.slice(0, cut) : cleaned).toLowerCase().trim();
  return host && /^[a-z0-9.-]+(?::\d+)?$/i.test(host) ? host : null;
}

function normalizePathShape(rawTarget: string): { host: string; pathShape: string; authNoise: boolean } | null {
  const slash = rawTarget.indexOf("/");
  const query = rawTarget.indexOf("?");
  const cut = slash >= 0 && query >= 0 ? Math.min(slash, query) : Math.max(slash, query);
  const host = (cut >= 0 ? rawTarget.slice(0, cut) : rawTarget).toLowerCase().trim();
  if (!host) return null;
  const tail = cut >= 0 ? rawTarget.slice(cut) : "/";
  const [rawPath = "/", rawQuery = ""] = tail.split("?", 2);
  const authNoise = AUTH_PATH.test(rawPath);
  const normalizedPath = rawPath
    .split("/")
    .map(segment => {
      if (!segment) return "";
      if (/^\d+$/.test(segment) || /^[0-9a-f]{8,}$/i.test(segment) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment)) return "*";
      return segment.toLowerCase();
    })
    .join("/") || "/";
  const queryKeys = rawQuery
    ? rawQuery.split("&").map(part => part.split("=", 1)[0] ?? "").filter(Boolean).sort().slice(0, 4).join(",")
    : "";
  const pathShape = queryKeys ? `${normalizedPath}?${queryKeys}` : normalizedPath;
  return { host, pathShape, authNoise };
}

export function parseBrowseLogLine(line: string): ParsedLine {
  const visit = VISIT_LINE.exec(line);
  if (visit) {
    const parsed = normalizePathShape(visit[1]!);
    if (!parsed) return { kind: "other", host: null, targetHost: null, signature: null, pathShape: null, authNoise: false };
    const isRoot = parsed.pathShape === "/";
    return {
      kind: "visit",
      host: parsed.host,
      targetHost: null,
      signature: isRoot ? null : `visit:${parsed.pathShape}`,
      pathShape: parsed.pathShape,
      authNoise: parsed.authNoise,
    };
  }
  const click = CLICK_LINE.exec(line);
  if (click) {
    const host = click[1]!.toLowerCase();
    const label = click[2]!.trim().toLowerCase().slice(0, 60);
    const targetHost = click[3] ? hostFromTarget(click[3]) : null;
    return {
      kind: "click",
      host,
      targetHost,
      signature: label ? `click:${label}` : null,
      pathShape: null,
      authNoise: AUTH_LABEL.test(label),
    };
  }
  const input = INPUT_LINE.exec(line);
  if (input) {
    const host = input[1]!.toLowerCase();
    const label = input[2]!.trim().toLowerCase().slice(0, 60);
    return {
      kind: "input",
      host,
      targetHost: null,
      signature: label ? `input:${label}` : null,
      pathShape: null,
      authNoise: AUTH_LABEL.test(label),
    };
  }
  return { kind: "other", host: null, targetHost: null, signature: null, pathShape: null, authNoise: false };
}

function emptyStats(): HostStats {
  return {
    days: new Set(),
    interactiveDays: new Set(),
    interactiveTotal: 0,
    multiPageDays: new Set(),
    dayPaths: new Map(),
    signatures: new Map(),
  };
}

function hostIsEligible(stats: HostStats): boolean {
  if (stats.interactiveDays.size >= BROWSE_HABIT_DAYS) return true;
  if (stats.multiPageDays.size >= BROWSE_HABIT_DAYS) return true;
  for (const sig of stats.signatures.values()) {
    if (sig.days.size >= BROWSE_HABIT_DAYS) return true;
    if (sig.interactive && stats.interactiveTotal >= 3 && sig.count >= 2) return true;
  }
  return false;
}

function addCooccurringCompanions(eligible: Set<string>, byHost: Map<string, HostStats>): void {
  const seeds = [...eligible];
  for (const [host, stats] of byHost) {
    if (eligible.has(host) || stats.days.size < BROWSE_HABIT_DAYS) continue;
    for (const seed of seeds) {
      const seedDays = byHost.get(seed)?.days;
      if (!seedDays) continue;
      let shared = 0;
      for (const day of stats.days) {
        if (seedDays.has(day)) shared += 1;
      }
      if (shared >= BROWSE_HABIT_DAYS) {
        eligible.add(host);
        break;
      }
    }
  }
}

export function filterBrowsingDays(days: readonly BrowseDay[]): FilteredBrowsing {
  let totalLines = 0;
  for (const day of days) totalLines += day.lines.length;
  if (totalLines === 0) {
    return { days: [], eligibleHosts: [], keptLines: 0, droppedLines: 0, reason: "empty" };
  }

  const byHost = new Map<string, HostStats>();
  const dayJumps = new Map<string, Map<string, Set<string>>>();
  const parsedDays = days.map(day => ({
    day,
    parsed: day.lines.map(line => ({ line, meta: parseBrowseLogLine(line) })),
  }));

  for (const { day, parsed } of parsedDays) {
    for (const { meta } of parsed) {
      if (!meta.host || meta.authNoise) continue;
      let stats = byHost.get(meta.host);
      if (!stats) {
        stats = emptyStats();
        byHost.set(meta.host, stats);
      }
      stats.days.add(day.day);
      if (meta.kind === "click" || meta.kind === "input") {
        stats.interactiveDays.add(day.day);
        stats.interactiveTotal += 1;
      }
      if (meta.targetHost && meta.targetHost !== meta.host) {
        let fromMap = dayJumps.get(day.day);
        if (!fromMap) { fromMap = new Map(); dayJumps.set(day.day, fromMap); }
        let targets = fromMap.get(meta.host);
        if (!targets) { targets = new Set(); fromMap.set(meta.host, targets); }
        targets.add(meta.targetHost);
      }
      if (meta.pathShape) {
        let paths = stats.dayPaths.get(day.day);
        if (!paths) { paths = new Set(); stats.dayPaths.set(day.day, paths); }
        paths.add(meta.pathShape);
        if (paths.size >= 2) stats.multiPageDays.add(day.day);
      }
      if (meta.signature) {
        let sig = stats.signatures.get(meta.signature);
        if (!sig) {
          sig = { count: 0, days: new Set(), interactive: meta.kind !== "visit" };
          stats.signatures.set(meta.signature, sig);
        }
        sig.count += 1;
        sig.days.add(day.day);
        if (meta.kind !== "visit") sig.interactive = true;
      }
    }
  }

  const eligible = new Set<string>();
  for (const [host, stats] of byHost) {
    if (hostIsEligible(stats)) eligible.add(host);
  }
  addCooccurringCompanions(eligible, byHost);

  if (eligible.size === 0) {
    return { days: [], eligibleHosts: [], keptLines: 0, droppedLines: totalLines, reason: "no_repeatable_signal" };
  }

  const followedByDay = new Map<string, Set<string>>();
  for (const [dayKey, fromMap] of dayJumps) {
    const allowed = new Set<string>();
    for (const [fromHost, targets] of fromMap) {
      if (!eligible.has(fromHost)) continue;
      for (const target of targets) allowed.add(target);
    }
    if (allowed.size) followedByDay.set(dayKey, allowed);
  }

  const keptDays: BrowseDay[] = [];
  let keptLines = 0;
  for (const { day, parsed } of parsedDays) {
    const dayFollowed = followedByDay.get(day.day);
    const isHostKept = (host: string) => eligible.has(host) || !!dayFollowed?.has(host);
    const lines: string[] = [];
    const hosts = new Set<string>();
    for (const { line, meta } of parsed) {
      if (meta.authNoise || !meta.host || !isHostKept(meta.host)) continue;
      lines.push(line);
      hosts.add(meta.host);
    }
    if (!lines.length) continue;
    for (const host of day.hosts) {
      if (isHostKept(host.toLowerCase())) hosts.add(host);
    }
    keptLines += lines.length;
    keptDays.push({ day: day.day, lines, hosts: [...hosts] });
  }

  return {
    days: keptDays,
    eligibleHosts: [...eligible].sort(),
    keptLines,
    droppedLines: totalLines - keptLines,
    reason: "eligible",
  };
}
