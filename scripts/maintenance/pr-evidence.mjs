import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

// WHY: Logs also mention private request dumps, scratch profiles and unrelated runs. Only known case outputs belong in the downloadable report.
const shots = {
  "error-recovery": /^(?:auth-(?:card|sheet|final)|busy-card|net-(?:card|final)|failure)$/,
  "target-gone": /^(?:rename-on-hover|swap-on-hover|control|mark-rerender-point)-sidebar$/,
  "sidebar-interaction": /^(?:selection-cite|(?:0-model-open|1-idle|2-running|3-done)-\d+)$/,
  "handoff": /^(?:handed-(?:page|panel)|handoff-options|card-filled-page|resumed-panel|learned-method-panel|second-handed-page|stopped-(?:page|panel))$/,
  "composer-expand": /^(?:01-idle|02-focus|02b-press|03-has-text|04-tile|05-connect|06-return|07-narrow)$/,
  "panel-send-confirm": /^(?:p1-panel-(?:waiting|done)|p2-panel-card|p4-panel-(?:reopened|replay)|p6-(?:other-conversation|other-task-row|result)|failure)$/,
  "pay-stop": /^(?:[afgh]-page|[adg]-panel)$/,
  "retry-after-unknown": /^sidebar$/,
  "restart-resume": /^panel$/,
  "file-attachments": /^(?:a-composer|b-sent(?:-folded)?|c-quick)$/,
  "snapshot-privacy": /^sidebar$/,
  "readback-privacy": /^(?:normal|otp|toggled|named|card|camel|sms|idnote|ship)$/,
  "open-in-front": /^(?:a|d)-panel$/,
};

export function evidencePaths(text) {
  const paths = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, "").trim();
    const value = /^(?:证据|录屏|(?:\d+\/\d+ 通过；)?截图和读数)：\s*(.+?)\s*$/.exec(line)?.[1];
    if (value) paths.add(value);
    if (!/"(?:artifacts|out)"/.test(line)) continue;
    try {
      const field = /^"(?:artifacts|out)"\s*:\s*("(?:[^"\\]|\\.)*"),?$/.exec(line);
      const data = field ? null : JSON.parse(line);
      const path = field ? JSON.parse(field[1]) : data?.artifacts ?? data?.out;
      if (typeof path === "string") paths.add(path);
    } catch {}
  }
  return paths;
}

async function currentFile(file, start) {
  try {
    const stat = await lstat(file);
    return stat.isFile() && stat.nlink === 1 && stat.mtimeMs >= start && await realpath(file) === file;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function checkPrRun(repo, summary, output, data) {
  const root = join(repo,"out/acceptance/real-path");
  const stamp = /^summary-([0-9TZ-]+)\.json$/.exec(basename(summary))?.[1];
  const since = Date.parse(data.startedAt);
  if (data.runKind !== "pr" || !stamp || !Number.isFinite(since) || new Date(since).toISOString() !== data.startedAt ||
      dirname(summary) !== root || data.logDir !== join(root,"logs-"+stamp) || await realpath(data.logDir) !== data.logDir ||
      !await currentFile(summary, since) || output !== join(repo, "out/pr-cases-report") ||
      data.results.some(row => !Object.hasOwn(shots, row.name))) throw new Error("无法确认本次 PR 验收的来源或目录");
  const existing = await lstat(output).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (existing) throw new Error("报告目录非本轮新建，不能混入旧文件");
}

export async function readCaseLog(log, since) {
  if (!await currentFile(log,since)) return "";
  return readFile(log,"utf8");
}

function decision(value) {
  if (typeof value?.pass === "boolean") return value.pass;
  const status = String(value?.status ?? "").toUpperCase();
  return status === "PASS" ? true : status === "FAIL" ? false : null;
}
async function diagnostic(file) {
  if ((await lstat(file)).size > 8_000_000) return null;
  let data;
  try { data = JSON.parse(await readFile(file, "utf8")); } catch { return null; }
  const list = Array.isArray(data) ? data : data?.checks ?? data?.results ?? [];
  const checks = Array.isArray(list) ? list.map(decision) : [];
  const result = decision(data);
  if (result === null && !checks.length) return null;
  return { status: result === null ? "UNSPECIFIED" : result ? "PASS" : "FAIL", checks };
}

export async function caseEvidence(repo, name, paths, since) {
  const files = new Set(), diagnostics = new Map();
  for (const candidate of paths) {
    if (!candidate || candidate.includes("\0")) continue;
    const dir = resolve(repo,candidate);
    const rel = relative(join(repo,"out"),dir).split(sep);
    const recorded = rel.length === 2 && rel[0] === "recordings" && rel[1].startsWith(name+"-") && /^\d{4}-\d{6}$/.test(rel[1].slice(name.length+1));
    const legacy = (name === "sidebar-interaction" && rel[2] === "run") || (name === "handoff" && rel[2] === "candidate");
    const pathCase = rel[1] === "real-path" && /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-/.test(rel[2]) && rel[2].slice(25) === name;
    if (!recorded && !(rel.length === 3 && rel[0] === "acceptance" && (pathCase || (legacy && rel[1] === name)))) continue;
    if (await realpath(dir).catch(() => "") !== dir) continue;
    for (const file of await readdir(dir)) {
      const path = join(dir,file);
      if (!await currentFile(path, since)) continue;
      if (recorded) {
        if (/^(?:overview\.jpg|run\.mp4|slow\.mp4)$/.test(file)) files.add(path);
      } else if (file === "result.json" || file === "summary.json") {
        const data = await diagnostic(path);
        if (data) diagnostics.set(file,data);
      } else if (file.endsWith(".png") && shots[name]?.test(file.replace(/(?:\.dark)?\.png$/, ""))) files.add(path);
    }
  }
  return { files, diagnostics };
}
