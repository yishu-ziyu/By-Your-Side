import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CASES = join(REPO, "scripts/acceptance/real-path");
const OUT = join(REPO, "out/acceptance/real-path");
const MAIN = mainCheckout();
const MAIN_OUT = join(MAIN, "out/acceptance/real-path");
const LEDGER = join(MAIN_OUT, "runs.jsonl");
const KEEP_DAYS = 7;
const MAX_SAME_FAILURES = 2;
const HASHED = ["scripts", "agent", "shared", "extension", "eval/harness", "package.json", "package-lock.json"];
const NOT_CODE = new Set(["node_modules", "dist", "out"]);

const script = process.argv[1] ? resolve(process.argv[1]) : "";
const name = basename(script).replace(/\.mts$/, "");

if (dirname(script) === CASES && !["harness", "run-all", "shard-run"].includes(name)) start();

function mainCheckout() {
  try {
    return dirname(resolve(REPO, git(["rev-parse", "--git-common-dir"]).trim()));
  } catch {
    return REPO;
  }
}

function git(args) {
  return execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
}

function contentsOf(paths) {
  const hash = createHash("sha256");
  const add = (path) => {
    const info = statSync(path, { throwIfNoEntry: false });
    if (info?.isDirectory()) for (const entry of readdirSync(path).sort()) { if (!NOT_CODE.has(entry)) add(join(path, entry)); }
    else if (info?.isFile()) hash.update(relative(REPO, path)).update(readFileSync(path));
  };
  for (const path of paths) add(resolve(REPO, path));
  return hash.digest("hex").slice(0, 8);
}

function codeState() {
  try {
    const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
    const dirty = git(["diff", "HEAD"]) + git(["status", "--porcelain"]) + (untracked.length ? contentsOf(untracked) : "");
    return `${git(["rev-parse", "--short", "HEAD"]).trim()}${dirty ? `+${createHash("sha256").update(dirty).digest("hex").slice(0, 8)}` : ""}`;
  } catch {
    return `files-${contentsOf([...HASHED, ...(process.env.SIDEAGENT_ACCEPTANCE_DIST ? [process.env.SIDEAGENT_ACCEPTANCE_DIST] : [])])}`;
  }
}

function readLedger() {
  if (!existsSync(LEDGER)) return [];
  return readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

function citations() {
  const found = [];
  for (const cwd of new Set([REPO, MAIN])) {
    try {
      found.push(execFileSync("git", ["grep", "--untracked", "-ohE", "out/acceptance/real-path/[^ )`'\"]+", "--", "docs", "scripts", "eval"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
    } catch (error) {
      if (error.status !== 1) return null;
    }
  }
  return found.join("\n");
}

function prune(out, cited) {
  const keep = cited.split("\n").filter(Boolean).map((ref) => ref.slice("out/acceptance/real-path/".length).split("/")[0])
    .filter((part) => /^\d{4}-\d\d-\d\d/.test(part))
    .map((part) => new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`));
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
  let removed = 0;

  if (!existsSync(out)) return;
  for (const dir of readdirSync(out, { withFileTypes: true })) {
    const day = dir.name.slice(0, 10);
    if (!dir.isDirectory() || !/^\d{4}-\d\d-\d\d$/.test(day) || day >= cutoff) continue;
    if (keep.some((pattern) => pattern.test(dir.name))) continue;
    rmSync(join(out, dir.name), { recursive: true, force: true });
    removed += 1;
  }

  if (removed) console.log(`[runs] 清理了 ${out} 里 ${removed} 个 ${KEEP_DAYS} 天前、没被文档引用的运行目录`);
}

function buildRole() {
  const dist = process.env.SIDEAGENT_ACCEPTANCE_DIST;

  return process.env.SIDEAGENT_BUILD_ROLE || (dist && resolve(dist) === join(MAIN, "extension/dist") ? "daily" : undefined);
}

function start() {
  mkdirSync(MAIN_OUT, { recursive: true });
  const args = process.argv.slice(2).filter((arg) => arg !== "--headless");
  const state = codeState();
  const role = buildRole();
  const tag = role ? { role } : {};
  const same = (row) => row.case === name && row.args.join(" ") === args.join(" ") && row.code === state && row.role === role;
  const failures = readLedger().filter((row) => same(row) && row.ok === false).length;

  if (failures >= MAX_SAME_FAILURES && process.env.BYS_RERUN !== "1") {
    console.error(
      `[runs] ${name} 在同样的代码上已经失败 ${failures} 次，这次不跑：再跑只是在测模型的随机性。\n` +
        `       先看上两次的失败原因（npm run runs，或 out/acceptance/real-path/ 里最新的 *-${name}*）。确实要再跑：BYS_RERUN=1。`,
    );
    appendFileSync(LEDGER, `${JSON.stringify({ case: name, args, code: state, ...tag, at: new Date().toISOString(), ok: null, blocked: true, seconds: 0 })}\n`);
    process.exit(2);
  }

  try {
    const cited = citations();
    if (cited !== null) for (const out of new Set([OUT, MAIN_OUT])) prune(out, cited);
  } catch (error) {
    console.error(`[runs] 清理旧目录失败：${error.message}`);
  }

  const startedAt = Date.now();
  let recorded = false;
  const record = (exit, signal) => {
    if (recorded) return;
    recorded = true;
    const ok = signal || exit === 2 ? null : exit === 0;
    appendFileSync(LEDGER, `${JSON.stringify({ case: name, args, code: state, ...tag, at: new Date(startedAt).toISOString(), ok, signal, seconds: Math.round((Date.now() - startedAt) / 1000) })}\n`);
  };
  process.on("exit", code => record(process.exitCode ?? code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.prependOnceListener(signal, () => {
    record(null, signal);
    if (!process.listenerCount(signal)) process.kill(process.pid, signal);
  });
}
