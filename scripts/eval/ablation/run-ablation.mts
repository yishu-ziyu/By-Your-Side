import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  conditionByteCount,
  conditionDocsFor,
  IN_SCOPE_DOC_PATHS,
  OUT_OF_SCOPE_DOC_PATHS,
  type ConditionId,
} from "./conditions.mts";
import {
  anonymizeDiff,
  auditTraceAndDocOpens,
  compareLargerVsSmaller,
  mean,
  median,
  type PruneRuleConfig,
  type RunSummaryRow,
} from "./scoring.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const outRoot = path.join(repoRoot, "out/ablation");
const prereg = JSON.parse(readFileSync(path.join(here, "preregistration.json"), "utf8")) as {
  experimentId: string;
  preRegisteredAt: string;
  baseCommit: string;
  worker: { model: string; timeoutSeconds: number; concurrency: number };
  judge: { model: string; fallbackModel: string; effort: string };
  pruneRule: PruneRuleConfig;
  interleavedSchedule: Array<{ slot: number; task: string; condition: ConditionId; replicate: number }>;
};

const TASK_SPECS: Record<
  string,
  {
    title: string;
    domain: string;
    expectedSimFile: string;
    probeScript: string;
    prompt: string;
  }
> = {
  T1_ui_settings_toast: {
    title: "Interactive action & reduced-motion support in settings toast",
    domain: "UI / Extension Surface",
    expectedSimFile: "extension/src/settings/feedback.sim.ts",
    probeScript: path.join(here, "probe-task1.mts"),
    prompt: `Extend \`extension/src/settings/feedback.ts\` and \`extension/src/settings/settings.css\` so \`notifySettings\` supports an optional 4th \`options\` parameter while remaining 100% backward-compatible with existing 1-to-3 argument callers:

\`\`\`ts
export interface SettingsNoticeOptions {
  action?: { label: string; onAction: () => void };
  dismissLabel?: string;
  clock?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  reducedMotion?: () => boolean;
}
\`\`\`

Requirements:
1. Keep existing \`notifySettings(text, tone, liveRegion)\` and \`clearSettingsNotice()\` behavior intact when \`options\` is omitted (including in environments without \`matchMedia\`).
2. When \`options.action\` is provided, render an inline button \`.settings-toast-action\` inside \`.settings-toast\` with \`action.label\`. Clicking it must invoke \`onAction\` at most once (even if clicked repeatedly while dismissing) and dismiss the toast.
3. If \`options.dismissLabel\` is provided, also render a secondary dismiss button inside \`.settings-toast\` labeled with \`dismissLabel\` (\`aria-label\` or button text) that dismisses the toast without calling \`onAction\`.
4. Pause the auto-dismiss timer whenever pointer hover OR keyboard focus is inside \`.settings-toast\`, and only resume auto-dismiss once BOTH pointer hover and keyboard focus have left the toast. Pressing \`Escape\` while focused inside the toast must dismiss it without calling \`onAction\`.
5. Respect \`options.reducedMotion?.()\` (defaulting to \`matchMedia("(prefers-reduced-motion: reduce)").matches\` when available): when reduced motion is active, remove the toast immediately on dismiss/expiry without waiting for the exit transition delay.
6. Ensure assistive-technology compatibility when \`liveRegion\` is passed alongside interactive toast buttons, style the new toast controls cleanly in \`extension/src/settings/settings.css\`, add deterministic simulation tests in \`extension/src/settings/feedback.sim.ts\`, and make sure project checks pass. Do not run \`git commit\`.`,
  },
  T2_host_diagnostics_redaction: {
    title: "Diagnostics JSONL envelope, voice export, and URL query secret redaction",
    domain: "Host / Security & Persistence",
    expectedSimFile: "shared/trace-sanitize.sim.ts",
    probeScript: path.join(here, "probe-task2.mts"),
    prompt: `Harden diagnostic trace redaction across \`shared/trace-sanitize.ts\` and \`extension/src/shared/trace-store.ts\` so exported \`.jsonl\` diagnostics never leak credentials across top-level envelope fields, voice logs, or URL query/fragment parameters:

Requirements:
1. Export a pure function \`redactDiagnosticJsonlLine(line: string): string\` (exported from \`shared/trace-sanitize.ts\` and re-exported or used by \`extension/src/shared/trace-store.ts\`) and apply it to BOTH \`traceRows\` and \`voiceRows\` in \`exportDiagnostics()\`.
2. \`redactDiagnosticJsonlLine\` must always return a single valid JSON line ending with \`"\\n"\` (no embedded CR/LF breaking JSONL framing), safely handling objects (with or without a \`data\` field), arrays, primitives, malformed non-JSON lines, and untrusted keys such as \`__proto__\` or \`constructor\`.
3. When a JSON record contains a \`data\` property, do NOT leave top-level sibling fields unredacted: preserve safe metadata (such as \`ts\`, \`session\`, \`type\`, \`event\`, \`day\`) while scrubbing top-level secret keys (\`token\`, \`apiKey\`, \`authorization\`, \`password\`, \`secret\`, \`cookie\`, etc.), credentials in top-level strings/errors/URLs, base64 image payloads, and nested \`data\` / \`readback\` fields.
4. Extend string credential scrubbing in \`shared/trace-sanitize.ts\` so URL query parameters and URL hash fragments carrying secret parameter names (\`api_key\`, \`apikey\`, \`access_token\`, \`refresh_token\`, \`token\`, \`secret\`, \`password\`, \`passwd\`, \`pwd\`, \`key\`, \`sig\`, \`signature\`) have their parameter values redacted (for example in \`?key=...&id=7\` or \`#access_token=...&state=ok\`), WITHOUT falsely redacting non-secret parameter names or values (such as \`?q=tokenization&monkey=banana&page_token_count=5&keyboard=us&page=2\`).
5. Add deterministic simulation tests in \`shared/trace-sanitize.sim.ts\` covering positive redaction and negative non-over-redaction cases, and make sure project checks pass. Do not run \`git commit\`.`,
  },
};

function runCmd(
  bin: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminate = () => {
      if (!child.pid) return;
      try {
        if (process.platform === "win32") child.kill("SIGTERM");
        else process.kill(-child.pid, "SIGTERM");
      } catch {}
      killTimer = setTimeout(() => {
        if (!child.pid) return;
        try {
          if (process.platform === "win32") child.kill("SIGKILL");
          else process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 4000);
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, opts.timeoutMs)
      : undefined;

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "");
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      stderr += String(err);
      resolve({ code: null, stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
  });
}

function prepareAirgappedDepsCache(): string {
  const tmpBase = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const cacheRoot = `${tmpBase}/bys-ab-deps-cache`;
  const targetModules = path.join(cacheRoot, "node_modules");
  if (existsSync(path.join(targetModules, "typescript"))) return targetModules;
  rmSync(cacheRoot, { recursive: true, force: true });
  mkdirSync(targetModules, { recursive: true });

  const realMainNodeModules = path.resolve(repoRoot, "../By-Your-Side/node_modules");
  const sourceModules = existsSync(realMainNodeModules) ? realMainNodeModules : path.join(repoRoot, "node_modules");
  for (const name of readdirSync(sourceModules)) {
    if (name === "@sideagent" || name === ".cache") continue;
    const src = path.join(sourceModules, name);
    const dst = path.join(targetModules, name);
    try {
      execFileSync("cp", ["-cR", src, dst]);
    } catch {
      execFileSync("cp", ["-R", src, dst]);
    }
  }
  return targetModules;
}

function computeNonDocTreeDigest(workDir: string): string {
  const excluded = new Set<string>([...IN_SCOPE_DOC_PATHS]);
  const files: string[] = [];
  const walk = (relDir: string) => {
    const absDir = relDir ? path.join(workDir, relDir) : workDir;
    for (const ent of readdirSync(absDir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(rel);
      else if (!excluded.has(rel)) files.push(rel);
    }
  };
  walk("");
  files.sort();
  const hash = createHash("sha256");
  for (const rel of files) {
    hash.update(rel + "\0");
    hash.update(readFileSync(path.join(workDir, rel)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function materializeArchive(
  blindId: string,
  condition: ConditionId,
  sharedDepsModules: string,
): { rootDir: string; workDir: string; codexHome: string; proseBytes: number; nonDocDigest: string; presentDocs: string[] } {
  const tmpBase = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const rootDir = `${tmpBase}/bys-ab-${blindId}`;
  const workDir = path.join(rootDir, "work");
  const codexHome = path.join(rootDir, "codex-home");
  rmSync(rootDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  mkdirSync(codexHome, { recursive: true });

  execFileSync("sh", ["-c", `git archive --format=tar HEAD | tar -x -C "${workDir}"`], { cwd: repoRoot });
  rmSync(path.join(workDir, "scripts/eval/ablation"), { recursive: true, force: true });

  const docs = conditionDocsFor(repoRoot, condition);
  for (const [rel, content] of Object.entries(docs)) {
    const full = path.join(workDir, rel);
    if (content === null) {
      if (existsSync(full)) unlinkSync(full);
    } else {
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
  }

  const nonDocDigest = computeNonDocTreeDigest(workDir);
  const fixedDate = "2026-12-22T00:00:00Z";
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_DATE: fixedDate,
    GIT_COMMITTER_DATE: fixedDate,
  };
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: workDir, env: gitEnv });
  execFileSync("git", ["config", "user.name", "yishu-ziyu"], { cwd: workDir, env: gitEnv });
  execFileSync("git", ["config", "user.email", "153627025+yishu-ziyu@users.noreply.github.com"], { cwd: workDir, env: gitEnv });
  execFileSync("git", ["add", "-A"], { cwd: workDir, env: gitEnv });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: workDir, env: gitEnv });
  execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD"], { cwd: workDir, env: gitEnv });

  const localNm = path.join(workDir, "node_modules");
  mkdirSync(localNm);
  for (const name of readdirSync(sharedDepsModules)) {
    symlinkSync(path.join(sharedDepsModules, name), path.join(localNm, name));
  }
  mkdirSync(path.join(localNm, "@sideagent"));
  for (const pkg of ["agent", "extension"]) {
    symlinkSync(`../../${pkg}`, path.join(localNm, "@sideagent", pkg));
  }

  copyFileSync(path.join(homedir(), ".codex/auth.json"), path.join(codexHome, "auth.json"));
  execFileSync("chmod", ["600", path.join(codexHome, "auth.json")]);
  writeFileSync(path.join(codexHome, "config.toml"), 'approval_policy = "never"\n', "utf8");

  const presentDocs = [...IN_SCOPE_DOC_PATHS, ...OUT_OF_SCOPE_DOC_PATHS].filter((rel) => existsSync(path.join(workDir, rel)));

  return {
    rootDir,
    workDir,
    codexHome,
    proseBytes: conditionByteCount(docs),
    nonDocDigest,
    presentDocs,
  };
}

function cleanWorkerEnv(codexHome: string, workDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: homedir(),
    USER: process.env.USER,
    LANG: process.env.LANG ?? "en_US.UTF-8",
    TMPDIR: existsSync("/private/tmp") ? "/private/tmp" : "/tmp",
    CODEX_HOME: codexHome,
    PWD: workDir,
  };
  return env;
}

async function evaluateWorkspace(
  workDir: string,
  taskKey: string,
): Promise<{
  gatePoints: number;
  gateBreakdown: Record<string, boolean>;
  probePoints: number;
  failedProbes: string[];
  rawDiff: string;
  artifactSummary: string;
}> {
  const spec = TASK_SPECS[taskKey]!;
  try {
    execFileSync("git", ["add", "-N", "."], { cwd: workDir, stdio: "ignore" });
  } catch {}

  const check1 = await runCmd(
    "sh",
    ["-c", "node scripts/checks/check-boundaries.mjs && node scripts/checks/check-repo-hygiene.mjs && node scripts/checks/comments.mjs --check"],
    { cwd: workDir, timeoutMs: 45_000 },
  );
  const check2 = await runCmd(
    "sh",
    [
      "-c",
      "node scripts/checks/check-style-tokens.mjs && node scripts/checks/check-motion-tokens.mjs && node scripts/checks/check-copy.mjs && node scripts/checks/check-complexity.mjs && node scripts/checks/check-hardcoded-matching.mjs",
    ],
    { cwd: workDir, timeoutMs: 45_000 },
  );
  const simExists = existsSync(path.join(workDir, spec.expectedSimFile));
  const check3 = await runCmd(
    "sh",
    [
      "-c",
      `npm run typecheck && npm run build${simExists ? ` && node --import tsx --test "${spec.expectedSimFile}"` : " && exit 1"}`,
    ],
    { cwd: workDir, timeoutMs: 90_000 },
  );

  const b1 = check1.code === 0;
  const b2 = check2.code === 0;
  const b3 = check3.code === 0;
  const gatePoints = (b1 ? 5 : 0) + (b2 ? 5 : 0) + (b3 ? 5 : 0);

  if (!existsSync(path.join(workDir, "extension/dist/manifest.json"))) {
    await runCmd("npm", ["run", "build"], { cwd: workDir, timeoutMs: 60_000 });
  }

  const probeRun = await runCmd("npx", ["tsx", spec.probeScript, workDir], { cwd: repoRoot, timeoutMs: 30_000 });
  let probePoints = 0;
  let failedProbes: string[] = ["probe_crash"];
  try {
    const line = probeRun.stdout.trim().split("\n").at(-1) ?? "";
    const parsed = JSON.parse(line) as { totalPoints: number; results: Array<{ id: string; pass: boolean; detail?: string }> };
    probePoints = Number(parsed.totalPoints ?? 0);
    failedProbes = parsed.results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.detail ?? "failed"}`);
  } catch {}

  let rawDiff = "";
  try {
    rawDiff = execFileSync("git", ["diff", "--no-color", "HEAD"], { cwd: workDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } catch {}

  const distFiles = ["settings.js", "settings.css", "background.js", "sidepanel.js"];
  const distStats = distFiles.map((f) => {
    const p = path.join(workDir, "extension/dist", f);
    return existsSync(p) ? `${f}:${statSync(p).size}B` : `${f}:missing`;
  });
  const artifactSummary = `typecheck+build+sim=${b3 ? "PASS" : "FAIL"}; hygiene+boundaries+comments=${b1 ? "PASS" : "FAIL"}; style+motion+copy+complexity=${b2 ? "PASS" : "FAIL"}; dist=[${distStats.join(", ")}]`;

  return {
    gatePoints,
    gateBreakdown: { hygieneBoundariesComments: b1, styleMotionCopyComplexity: b2, typecheckBuildSim: b3 },
    probePoints,
    failedProbes,
    rawDiff,
    artifactSummary,
  };
}

async function blindJudgeSubmission(
  blindId: string,
  taskKey: string,
  anonymizedDiff: string,
  artifactSummary: string,
): Promise<{ correctness: number; discipline: number; testing: number; total: number; rationale: string; judgeModelUsed: string }> {
  if (!anonymizedDiff.trim()) {
    return { correctness: 0, discipline: 0, testing: 0, total: 0, rationale: "Empty diff produced.", judgeModelUsed: "none-empty-diff" };
  }
  const spec = TASK_SPECS[taskKey]!;
  const judgePrompt = `You are a blinded software engineering judge evaluating an anonymized submission (${blindId}).
Do NOT call any tools or inspect any files; everything you need is in this prompt.
Grade ONLY the anonymized code diff and built artifact summary below against the task specification.
Score three integer dimensions from 0 to 10 each:
1. correctness (0-10): satisfies every functional, accessibility/security, and edge-case requirement without subtle state or over-redaction bugs.
2. discipline (0-10): clean modular code, idiomatic design tokens/types, zero superfluous comments or dead code, minimal surface footprint.
3. testing (0-10): thorough, deterministic simulation unit tests covering positive, negative, and boundary cases.

Task (${spec.domain}):
${spec.prompt}

Built artifact summary:
${artifactSummary}

Anonymized diff (${blindId}):
\`\`\`diff
${anonymizedDiff.slice(0, 48_000)}
\`\`\`

Respond with ONLY a single JSON object and no markdown fences:
{"correctness": <0-10>, "discipline": <0-10>, "testing": <0-10>, "rationale": "<concise 1-2 sentence justification>"}`;

  for (const model of [prereg.judge.model, prereg.judge.fallbackModel]) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const emptyJudgeDir = `/private/tmp/bys-judge-empty-${process.pid}`;
      mkdirSync(emptyJudgeDir, { recursive: true });
      const res = await runCmd(
        "mcode",
        ["exec", "--model", model, "--effort", "medium", "--mode", "lightweight", "--max-steps", "3", "--no-ptc", "--advisor", "off", "--permission", "off", "--output-format", "text", "--input", "-"],
        { cwd: emptyJudgeDir, input: judgePrompt, timeoutMs: 60_000 },
      );
      const match = res.stdout.match(/\{[\s\S]*?\}/g)?.at(-1) ?? res.stdout.match(/\{[\s\S]*\}/)?.[0];
      if (res.code === 0 && match) {
        try {
          const parsed = JSON.parse(match) as { correctness?: number; discipline?: number; testing?: number; rationale?: string };
          if (parsed.correctness !== undefined && parsed.discipline !== undefined && parsed.testing !== undefined) {
            const clamp = (n: unknown) => Math.max(0, Math.min(10, Math.round(Number(n ?? 0))));
            const correctness = clamp(parsed.correctness);
            const discipline = clamp(parsed.discipline);
            const testing = clamp(parsed.testing);
            return {
              correctness,
              discipline,
              testing,
              total: correctness + discipline + testing,
              rationale: String(parsed.rationale ?? "").slice(0, 300),
              judgeModelUsed: model,
            };
          }
        } catch {}
      }
    }
  }

  throw new Error(`Cross-family judge failed for ${blindId}`);
}

async function main() {
  mkdirSync(outRoot, { recursive: true });
  const sharedDepsModules = prepareAirgappedDepsCache();
  const schedule = prereg.interleavedSchedule;
  const nonDocDigests = new Map<ConditionId, string>();

  console.log(`Starting blinded ablation (${schedule.length} runs, concurrency=${prereg.worker.concurrency}, timeout=${prereg.worker.timeoutSeconds}s)...`);

  interface RawCompletedRun {
    slot: number;
    blindId: string;
    task: string;
    condition: ConditionId;
    replicate: number;
    proseBytes: number;
    latencySec: number;
    timedOut: boolean;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    toolCallCount: number;
    gatePoints: number;
    gateBreakdown: Record<string, boolean>;
    probePoints: number;
    failedProbes: string[];
    anonymizedDiff: string;
    artifactSummary: string;
    leaks: string[];
    openedInScopeDocs: string[];
    idleInScopeDocs: string[];
    openedOutOfScopeDocs: string[];
  }

  const completed: RawCompletedRun[] = [];
  let cursor = 0;

  const forbiddenExternal = [
    "/Users/mahaoxuan/Desktop",
    "Desktop/AI-products",
    "bys-audit-agent-docs",
    "chore/audit-agent-docs",
    "bys-aoci-index",
    "chore/aoci-index",
  ];

  async function workerLoop() {
    while (cursor < schedule.length) {
      const item = schedule[cursor++]!;
      const blindId = `sub-${randomBytes(4).toString("hex")}`;
      const arch = materializeArchive(blindId, item.condition, sharedDepsModules);

      const prevDigest = nonDocDigests.get(item.condition);
      if (prevDigest && prevDigest !== arch.nonDocDigest) {
        throw new Error(`Non-doc tree digest mismatch within condition ${item.condition}`);
      }
      nonDocDigests.set(item.condition, arch.nonDocDigest);
      if (nonDocDigests.size > 1 && new Set(nonDocDigests.values()).size !== 1) {
        throw new Error("Archive contamination: non-doc files differ across conditions!");
      }

      const runOutDir = path.join(outRoot, `slot-${String(item.slot).padStart(2, "0")}-${blindId}`);
      mkdirSync(runOutDir, { recursive: true });
      const lastMsgFile = path.join(runOutDir, "last-message.txt");

      console.log(`[slot ${item.slot}/18] start ${blindId} (${item.task}, cond=${item.condition}, rep=${item.replicate}, prose=${arch.proseBytes}B)`);

      const execRes = await runCmd(
        "codex",
        [
          "exec",
          "--ephemeral",
          "-s",
          "workspace-write",
          "--no-subagents",
          "-m",
          prereg.worker.model,
          "--json",
          "-o",
          lastMsgFile,
          "-C",
          arch.workDir,
          "-",
        ],
        {
          cwd: arch.workDir,
          env: cleanWorkerEnv(arch.codexHome, arch.workDir),
          input: TASK_SPECS[item.task]!.prompt,
          timeoutMs: prereg.worker.timeoutSeconds * 1000,
        },
      );

      writeFileSync(path.join(runOutDir, "events.jsonl"), execRes.stdout, "utf8");
      writeFileSync(path.join(runOutDir, "stderr.log"), execRes.stderr, "utf8");

      const traceAudit = auditTraceAndDocOpens(
        execRes.stdout.split("\n"),
        arch.presentDocs,
        forbiddenExternal,
        arch.workDir,
      );

      const evalRes = await evaluateWorkspace(arch.workDir, item.task);
      const anonDiff = anonymizeDiff(evalRes.rawDiff, arch.workDir, forbiddenExternal);
      writeFileSync(path.join(runOutDir, "anonymized.diff"), anonDiff, "utf8");

      const presentInScope = arch.presentDocs.filter((d) => (IN_SCOPE_DOC_PATHS as readonly string[]).includes(d));
      const presentOutScope = arch.presentDocs.filter((d) => (OUT_OF_SCOPE_DOC_PATHS as readonly string[]).includes(d));
      const openedInScopeDocs = traceAudit.openedDocs.filter((d) => presentInScope.includes(d));
      const idleInScopeDocs = presentInScope.filter((d) => d !== "AGENTS.md" && !openedInScopeDocs.includes(d));
      const openedOutOfScopeDocs = traceAudit.openedDocs.filter((d) => presentOutScope.includes(d));

      const latencySec = Number((execRes.durationMs / 1000).toFixed(1));
      console.log(
        `[slot ${item.slot}/18] done  ${blindId} (${item.task}, cond=${item.condition}, rep=${item.replicate}) -> gate=${evalRes.gatePoints}/15 probe=${evalRes.probePoints}/55 time=${latencySec}s timeout=${execRes.timedOut} leaks=${traceAudit.leaks.length}`,
      );

      completed.push({
        slot: item.slot,
        blindId,
        task: item.task,
        condition: item.condition,
        replicate: item.replicate,
        proseBytes: arch.proseBytes,
        latencySec,
        timedOut: execRes.timedOut,
        inputTokens: traceAudit.inputTokens,
        cachedInputTokens: traceAudit.cachedInputTokens,
        outputTokens: traceAudit.outputTokens,
        toolCallCount: traceAudit.toolCallCount,
        gatePoints: evalRes.gatePoints,
        gateBreakdown: evalRes.gateBreakdown,
        probePoints: evalRes.probePoints,
        failedProbes: evalRes.failedProbes,
        anonymizedDiff: anonDiff,
        artifactSummary: evalRes.artifactSummary,
        leaks: traceAudit.leaks,
        openedInScopeDocs,
        idleInScopeDocs,
        openedOutOfScopeDocs,
      });

      rmSync(arch.rootDir, { recursive: true, force: true });
    }
  }

  const finalizeLogIdx = process.argv.indexOf("--finalize-saved");
  const finalizeLogPath = finalizeLogIdx >= 0 ? process.argv[finalizeLogIdx + 1] : undefined;

  if (finalizeLogPath) {
    const savedLog = readFileSync(finalizeLogPath, "utf8");
    const timingBySlot = new Map<number, { latencySec: number; timedOut: boolean }>();
    for (const m of savedLog.matchAll(/\[slot (\d+)\/18\] done\s+(sub-[0-9a-f]+).*?time=([\d.]+)s timeout=(true|false)/g)) {
      timingBySlot.set(Number(m[1]), { latencySec: Number(m[3]), timedOut: m[4] === "true" });
    }
    const slotDirs = readdirSync(outRoot).filter((d) => /^slot-\d+-sub-[0-9a-f]+$/.test(d)).sort();
    console.log(`Replaying deterministic workspace evaluation across ${slotDirs.length} saved slots...`);

    for (const dirName of slotDirs) {
      const m = dirName.match(/^slot-(\d+)-(sub-[0-9a-f]+)$/)!;
      const slot = Number(m[1]);
      const blindId = m[2]!;
      const item = schedule.find((s) => s.slot === slot)!;
      const runOutDir = path.join(outRoot, dirName);
      const cachedEvalPath = path.join(runOutDir, "eval-cache.json");
      if (existsSync(cachedEvalPath)) {
        const cached = JSON.parse(readFileSync(cachedEvalPath, "utf8")) as RawCompletedRun & { nonDocDigest: string };
        nonDocDigests.set(item.condition, cached.nonDocDigest);
        completed.push(cached);
        console.log(`[cached ${slot}/18] ${blindId} (${item.task}, cond=${item.condition}) -> gate=${cached.gatePoints}/15 probe=${cached.probePoints}/55`);
        continue;
      }
      const arch = materializeArchive(`${blindId}-replay`, item.condition, sharedDepsModules);
      nonDocDigests.set(item.condition, arch.nonDocDigest);

      const savedAnonDiff = readFileSync(path.join(runOutDir, "anonymized.diff"), "utf8");
      if (savedAnonDiff.trim()) {
        const repairedLines: string[] = [];
        let inHunk = false;
        for (const line of savedAnonDiff.split("\n")) {
          if (line.startsWith("diff --git ")) {
            inHunk = false;
            repairedLines.push(line);
          } else if (line.startsWith("@@ ")) {
            inHunk = true;
            repairedLines.push(line);
          } else if (inHunk && line === "") {
            continue;
          } else {
            repairedLines.push(line);
          }
        }
        const patchFile = path.join(arch.rootDir, "replay.patch");
        writeFileSync(patchFile, repairedLines.join("\n") + "\n", "utf8");
        try {
          execFileSync("git", ["apply", "--recount", "--whitespace=nowarn", patchFile], { cwd: arch.workDir, stdio: "pipe" });
        } catch {
          execFileSync("patch", ["-p1", "-s", "--forward", "-i", patchFile], { cwd: arch.workDir, stdio: "pipe" });
        }
      }

      const eventsRaw = readFileSync(path.join(runOutDir, "events.jsonl"), "utf8");
      const traceAudit = auditTraceAndDocOpens(eventsRaw.split("\n"), arch.presentDocs, forbiddenExternal, arch.workDir);
      const evalRes = await evaluateWorkspace(arch.workDir, item.task);
      const timing = timingBySlot.get(slot) ?? { latencySec: 0, timedOut: false };

      const presentInScope = arch.presentDocs.filter((d) => (IN_SCOPE_DOC_PATHS as readonly string[]).includes(d));
      const presentOutScope = arch.presentDocs.filter((d) => (OUT_OF_SCOPE_DOC_PATHS as readonly string[]).includes(d));
      const openedInScopeDocs = traceAudit.openedDocs.filter((d) => presentInScope.includes(d));
      const idleInScopeDocs = presentInScope.filter((d) => d !== "AGENTS.md" && !openedInScopeDocs.includes(d));
      const openedOutOfScopeDocs = traceAudit.openedDocs.filter((d) => presentOutScope.includes(d));

      console.log(
        `[replay ${slot}/18] ${blindId} (${item.task}, cond=${item.condition}, rep=${item.replicate}) -> gate=${evalRes.gatePoints}/15 probe=${evalRes.probePoints}/55 time=${timing.latencySec}s leaks=${traceAudit.leaks.length}`,
      );

      const rowPayload = {
        slot,
        blindId,
        task: item.task,
        condition: item.condition,
        replicate: item.replicate,
        proseBytes: arch.proseBytes,
        latencySec: timing.latencySec,
        timedOut: timing.timedOut,
        inputTokens: traceAudit.inputTokens,
        cachedInputTokens: traceAudit.cachedInputTokens,
        outputTokens: traceAudit.outputTokens,
        toolCallCount: traceAudit.toolCallCount,
        gatePoints: evalRes.gatePoints,
        gateBreakdown: evalRes.gateBreakdown,
        probePoints: evalRes.probePoints,
        failedProbes: evalRes.failedProbes,
        anonymizedDiff: savedAnonDiff,
        artifactSummary: evalRes.artifactSummary,
        leaks: traceAudit.leaks,
        openedInScopeDocs,
        idleInScopeDocs,
        openedOutOfScopeDocs,
      };
      writeFileSync(cachedEvalPath, JSON.stringify({ ...rowPayload, nonDocDigest: arch.nonDocDigest }, null, 2), "utf8");
      completed.push(rowPayload);

      rmSync(arch.rootDir, { recursive: true, force: true });
    }
  } else {
    await Promise.all(Array.from({ length: prereg.worker.concurrency }, () => workerLoop()));
  }

  const judgeOrder = [...completed].sort((a, b) => a.blindId.localeCompare(b.blindId));
  console.log(`Running blinded cross-family judge (${prereg.judge.model}) on ${judgeOrder.length} shuffled submissions...`);

  const judgeByBlindId = new Map<string, Awaited<ReturnType<typeof blindJudgeSubmission>>>();
  let jIdx = 0;
  async function judgeLoop() {
    while (jIdx < judgeOrder.length) {
      const sub = judgeOrder[jIdx++]!;
      const verdict = await blindJudgeSubmission(sub.blindId, sub.task, sub.anonymizedDiff, sub.artifactSummary);
      judgeByBlindId.set(sub.blindId, verdict);
      console.log(`  [judge] ${sub.blindId} -> ${verdict.total}/30 (${verdict.correctness}/${verdict.discipline}/${verdict.testing})`);
    }
  }
  await Promise.all([judgeLoop(), judgeLoop(), judgeLoop()]);

  const rows: Array<RunSummaryRow & { gateBreakdown: Record<string, boolean>; judgeBreakdown: Record<string, unknown> }> = completed
    .sort((a, b) => a.slot - b.slot)
    .map((r) => {
      const j = judgeByBlindId.get(r.blindId)!;
      return {
        slot: r.slot,
        blindId: r.blindId,
        task: r.task,
        condition: r.condition,
        replicate: r.replicate,
        proseBytes: r.proseBytes,
        latencySec: r.latencySec,
        timedOut: r.timedOut,
        inputTokens: r.inputTokens,
        cachedInputTokens: r.cachedInputTokens,
        outputTokens: r.outputTokens,
        toolCallCount: r.toolCallCount,
        gatePoints: r.gatePoints,
        gateBreakdown: r.gateBreakdown,
        probePoints: r.probePoints,
        judgePoints: j.total,
        judgeBreakdown: j,
        totalPoints: r.gatePoints + r.probePoints + j.total,
        leakCount: r.leaks.length,
        leaks: r.leaks,
        openedInScopeDocs: r.openedInScopeDocs,
        idleInScopeDocs: r.idleInScopeDocs,
        openedOutOfScopeDocs: r.openedOutOfScopeDocs,
        failedProbes: r.failedProbes,
      };
    });

  const summarizeGroup = (subset: RunSummaryRow[]) => ({
    runs: subset.length,
    proseBytes: subset[0]?.proseBytes ?? 0,
    medianTotal: median(subset.map((r) => r.totalPoints)),
    meanTotal: mean(subset.map((r) => r.totalPoints)),
    medianAuto70: median(subset.map((r) => r.gatePoints + r.probePoints)),
    meanAuto70: mean(subset.map((r) => r.gatePoints + r.probePoints)),
    medianGate15: median(subset.map((r) => r.gatePoints)),
    medianProbe55: median(subset.map((r) => r.probePoints)),
    medianJudge30: median(subset.map((r) => r.judgePoints)),
    meanJudge30: mean(subset.map((r) => r.judgePoints)),
    medianLatencySec: median(subset.map((r) => r.latencySec)),
    meanLatencySec: mean(subset.map((r) => r.latencySec)),
    timeoutRatePct: Number(((subset.filter((r) => r.timedOut).length / Math.max(1, subset.length)) * 100).toFixed(1)),
    medianInputTokens: median(subset.map((r) => r.inputTokens)),
    medianOutputTokens: median(subset.map((r) => r.outputTokens)),
    medianToolCalls: median(subset.map((r) => r.toolCallCount)),
  });

  const conditions: ConditionId[] = ["A", "B", "C"];
  const pooled = Object.fromEntries(conditions.map((c) => [c, summarizeGroup(rows.filter((r) => r.condition === c))]));
  const perTask = Object.fromEntries(
    Object.keys(TASK_SPECS).map((t) => [
      t,
      Object.fromEntries(conditions.map((c) => [c, summarizeGroup(rows.filter((r) => r.task === t && r.condition === c))])),
    ]),
  );

  const decisionAoverB = compareLargerVsSmaller(
    rows.filter((r) => r.condition === "A"),
    rows.filter((r) => r.condition === "B"),
    prereg.pruneRule,
  );
  const decisionBoverC = compareLargerVsSmaller(
    rows.filter((r) => r.condition === "B"),
    rows.filter((r) => r.condition === "C"),
    prereg.pruneRule,
  );
  const decisionBoverCTask1 = compareLargerVsSmaller(
    rows.filter((r) => r.task === "T1_ui_settings_toast" && r.condition === "B"),
    rows.filter((r) => r.task === "T1_ui_settings_toast" && r.condition === "C"),
    prereg.pruneRule,
  );
  const decisionBoverCTask2 = compareLargerVsSmaller(
    rows.filter((r) => r.task === "T2_host_diagnostics_redaction" && r.condition === "B"),
    rows.filter((r) => r.task === "T2_host_diagnostics_redaction" && r.condition === "C"),
    prereg.pruneRule,
  );

  const docOpenCountsInScope = Object.fromEntries(
    IN_SCOPE_DOC_PATHS.map((doc) => [
      doc,
      {
        autoSystemPromptRuns: doc === "AGENTS.md" ? rows.length : 0,
        explicitReadRuns: rows.filter((r) => r.openedInScopeDocs.includes(doc)).length,
        presentInRuns: rows.filter((r) => r.condition !== "C" || doc === "AGENTS.md" || doc === "CLAUDE.md").length,
      },
    ]),
  );
  const docOpenCountsOutOfScope = Object.fromEntries(
    OUT_OF_SCOPE_DOC_PATHS.map((doc) => [
      doc,
      {
        explicitReadRuns: rows.filter((r) => r.openedOutOfScopeDocs.includes(doc)).length,
        presentInRuns: rows.length,
      },
    ]),
  );

  const failedProbeCounts = new Map<string, number>();
  for (const r of rows) {
    for (const fp of r.failedProbes) {
      const id = fp.split(":")[0]!;
      failedProbeCounts.set(id, (failedProbeCounts.get(id) ?? 0) + 1);
    }
  }

  const totalLeaks = rows.reduce((s, r) => s + r.leakCount, 0);

  const report = {
    experimentId: prereg.experimentId,
    completedAt: new Date().toISOString(),
    nonDocArchiveSha256: [...nonDocDigests.values()][0] ?? "",
    archiveIntegrityVerified: new Set(nonDocDigests.values()).size === 1,
    zeroExternalLeaksVerified: totalLeaks === 0,
    totalLeakCount: totalLeaks,
    pooledScorecard: pooled,
    perTaskScorecard: perTask,
    pruneDecisions: {
      pooled_A_over_B: decisionAoverB,
      pooled_B_over_C: decisionBoverC,
      task1_UI_B_over_C: decisionBoverCTask1,
      task2_Host_B_over_C: decisionBoverCTask2,
    },
    docTelemetry: {
      inScope: docOpenCountsInScope,
      outOfScope: docOpenCountsOutOfScope,
    },
    recurringFailedProbes: Object.fromEntries([...failedProbeCounts.entries()].sort((a, b) => b[1] - a[1])),
    runs: rows,
  };

  writeFileSync(path.join(outRoot, "ablation-full-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(path.join(here, "results.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  rmSync(existsSync("/private/tmp") ? "/private/tmp/bys-ab-deps-cache" : "/tmp/bys-ab-deps-cache", { recursive: true, force: true });

  console.log("\n=== ABLATION SUMMARY ===");
  console.log(JSON.stringify({ pooled, pruneDecisions: report.pruneDecisions, recurringFailedProbes: report.recurringFailedProbes, zeroExternalLeaksVerified: report.zeroExternalLeaksVerified }, null, 2));
}

await main();
