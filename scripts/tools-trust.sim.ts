import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { validatePlan } from "./maintenance/dev-pipeline-state.mjs";

const REPO = resolve(import.meta.dirname, "..");
const TSX = pathToFileURL(createRequire(join(REPO, "package.json")).resolve("tsx")).href;
const scratch = (t: TestContext) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "bys-t-"))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test("派任务的一方等得很短：说还没确认、别重复派；接下来能查到在跑，不带旧报错", async (t) => {
  const home = scratch(t), sockets: Socket[] = [];
  const bridge = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    socket.on("data", (data) => { const { taskId } = JSON.parse(String(data)); setTimeout(() => socket.write(`${JSON.stringify({ type: "accepted", taskId })}\n`), 1300); });
  });
  await new Promise<void>((done) => bridge.listen(join(home, "connector.sock"), done));
  const mcp = spawn(process.execPath, [join(REPO, "connector/bys-connector.mjs"), "mcp"], { env: { ...process.env, BYS_CONNECTOR_HOME: home } });
  t.after(() => { mcp.kill(); sockets.forEach((socket) => socket.destroy()); bridge.close(); });
  let rest = "";
  const replies = new Map<number, (value: { content: Array<{ text: string }>; isError?: boolean }) => void>();
  mcp.stdout.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop()!;
    for (const line of lines) { const { id, result } = JSON.parse(line); replies.get(id)?.(result); }
  });
  const call = (id: number, name: string, args: object) => new Promise<{ content: Array<{ text: string }>; isError?: boolean }>((done) => { replies.set(id, done); mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`); });
  const first = await call(1, "by_your_side_run_task", { task: "看一下", wait_seconds: 1 });
  const text = first.content[0]!.text;
  assert.ok(!first.isError);
  assert.match(text, /status: starting/);
  assert.match(text, /Do not run it again/);
  const second = (await call(2, "by_your_side_task_status", { task_id: /task_id: (\w+)/.exec(text)![1], wait_seconds: 1 })).content[0]!.text;
  assert.match(second, /status: running/);
  assert.doesNotMatch(second, /error:/);
  const long = await call(3, "by_your_side_run_task", { task: "长".repeat(4001), wait_seconds: 1 });
  assert.ok(long.isError);
  assert.match(long.content[0]!.text, /4001 characters/);
});

function ledger(t: TestContext, git: boolean) {
  const repo = scratch(t), cases = join(repo, "scripts/acceptance/real-path");
  mkdirSync(cases, { recursive: true });
  copyFileSync(join(REPO, "scripts/acceptance/runs-ledger.mjs"), join(repo, "scripts/acceptance/runs-ledger.mjs"));
  writeFileSync(join(repo, ".gitignore"), "out/\n");
  if (git) for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a"]]) execFileSync("git", args, { cwd: repo });
  return (name: string, body: string) => {
    writeFileSync(join(cases, `${name}.mts`), `import "../runs-ledger.mjs";\n${body}\n`);
    return spawnSync(process.execPath, ["--import", TSX, join(cases, `${name}.mts`)], { cwd: repo, encoding: "utf8", env: { ...process.env, BYS_RERUN: "", GIT_CEILING_DIRECTORIES: tmpdir() } }).status;
  };
}

for (const git of [true, false]) test(`同样的代码失败两次才拦；${git ? "还没提交的新用例" : "没有版本记录的机器上"}改了就能再跑`, (t) => {
  const run = ledger(t, git);
  assert.deepEqual([1, 2, 3].map(() => run("probe", "process.exit(1);")), [1, 1, 2]);
  assert.equal(run("probe", "process.exit(0); // 修好了"), 0);
});

test("多机一起跑的总控脚本不当成一条用例", (t) => {
  const run = ledger(t, true);
  assert.deepEqual([1, 2, 3].map(() => run("shard-run", "process.exit(1);")), [1, 1, 1]);
});

const JUDGE_VERSION = /JUDGE_VERSION = "([^"]+)"/.exec(readFileSync(join(REPO, "eval/harness/judge.mjs"), "utf8"))![1];
const TASK = "BYS-012";
function abRun(t: TestContext, verdicts: boolean) {
  const run = scratch(t);
  writeFileSync(join(run, "run.json"), JSON.stringify({ runId: "ab", models: ["m/x"], tasks: [TASK], arms: { base: {}, cand: {} }, repeats: 1 }));
  for (const [arm, answer] of [["base", "旧版答案"], ["cand", "新版答案"]] as const) {
    const slug = `${arm}--r1--m_x`;
    mkdirSync(join(run, slug));
    writeFileSync(join(run, slug, `${TASK}.json`), JSON.stringify({ id: TASK, model: "m/x", category: "other", prompt: "问", status: "done", final_answer_verbatim: answer, errors: [], seconds_total: 3 }));
    if (!verdicts) continue;
    mkdirSync(join(run, "judge", slug), { recursive: true });
    writeFileSync(join(run, "judge", slug, `${TASK}.json`), JSON.stringify({ verdict: arm === "base" ? "fail" : "pass", pass: arm === "cand", reason: "" }));
  }
  return run;
}

test("新旧两版对比的评测：复核页和统计里两边各算各的", (t) => {
  const run = abRun(t, true);
  execFileSync(process.execPath, [join(REPO, "eval/harness/review.mjs"), run, "--all"], { stdio: "ignore" });
  const keys = [...readFileSync(join(run, "review.html"), "utf8").matchAll(/data-key="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(keys.sort(), [`ab|${TASK}|base--r1--m/x`, `ab|${TASK}|cand--r1--m/x`]);
  execFileSync("python3", [join(REPO, "eval/harness/analyze.py"), run], { stdio: "ignore" });
  const report = JSON.parse(readFileSync(join(run, "report.json"), "utf8")) as { per_task: Array<{ model: string; pass_: boolean }> };
  assert.deepEqual(report.per_task.map((row) => [row.model, row.pass_]).sort(), [["base--r1--m/x", false], ["cand--r1--m/x", true]]);
});

test("没有可判的结果时，原来的成绩表不动", (t) => {
  const run = scratch(t);
  writeFileSync(join(run, "run.json"), JSON.stringify({ models: ["m/x"], tasks: [TASK] }));
  writeFileSync(join(run, "summary.csv"), "旧成绩\n");
  assert.equal(spawnSync(process.execPath, [join(REPO, "eval/harness/judge.mjs"), run], { stdio: "ignore" }).status, 1);
  assert.equal(readFileSync(join(run, "summary.csv"), "utf8"), "旧成绩\n");
});

test("重新打分：旧成绩少了一条或打分程序坏了，成绩表和逐题成绩都不动", (t) => {
  const run = abRun(t, false), bin = scratch(t), table = join(run, "summary.csv");
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(bin, "codex"), 0o755);
  const tasks = join(bin, "tasks.jsonl");
  writeFileSync(tasks, `${JSON.stringify({ id: TASK, category: "other", prompt: "问", success_rule: "答对", site_url: "https://x.example/" })}\n`);
  const slugs = ["base--r1--m_x", "cand--r1--m_x"], verdict = (slug: string) => join(run, "judge", slug, `${TASK}.json`);
  for (const slug of slugs) {
    const sha = createHash("sha256").update(readFileSync(join(run, slug, `${TASK}.json`))).digest("hex").slice(0, 16);
    mkdirSync(join(run, "judge", slug), { recursive: true });
    writeFileSync(verdict(slug), JSON.stringify({ task: TASK, model: "m/x", verdict: "pass", pass: true, judge_version: JUDGE_VERSION, result_sha: sha }));
  }
  const judge = (...flags: string[]) => spawnSync(process.execPath, [join(REPO, "eval/harness/judge.mjs"), run, ...flags], { encoding: "utf8", env: { ...process.env, BYS_TASKS: tasks, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(judge("--skip-judged").status, 0);
  const good = readFileSync(table, "utf8");
  assert.match(good, /base--r1--m\/x[\s\S]*cand--r1--m\/x/);
  renameSync(join(run, slugs[1]!), join(run, "_moved"));
  const refused = judge("--skip-judged");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /cand--r1--m\/x/);
  assert.equal(readFileSync(table, "utf8"), good);
  renameSync(join(run, "_moved"), join(run, slugs[1]!));
  assert.equal(judge().status, 1);
  assert.equal(readFileSync(table, "utf8"), good);
  for (const slug of slugs) assert.equal(JSON.parse(readFileSync(verdict(slug), "utf8")).verdict, "pass");
});

test("一边完全没有结果：不把另一边单独做的题算成同题对比", (t) => {
  const run = abRun(t, true);
  rmSync(join(run, "cand--r1--m_x"), { recursive: true });
  execFileSync("python3", [join(REPO, "eval/harness/analyze.py"), run], { stdio: "ignore" });
  assert.deepEqual(JSON.parse(readFileSync(join(run, "report.json"), "utf8")).head_to_head_task_ids, []);
});

test("判分中途坏掉：不接着出报告", (t) => {
  const run = abRun(t, false), bin = scratch(t);
  for (const [name, body] of [["node", "echo 判了一半; exit 2"], ["python3", `touch "${run}/reported"`]] as const) { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); }
  const done = spawnSync("bash", [join(REPO, "eval/harness/finalize.sh"), run], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(done.status, 1);
  assert.match(done.stderr, /没有生成报告/);
  assert.throws(() => readFileSync(join(run, "reported")));
});

test("自动开发的执行任务不能改检查规则", () => {
  const plan = (file: string) => ({ summary: "s", tasks: [{ id: "a", title: "t", goal: "g", kind: "chore", sourceIds: ["i1"], files: [file], cases: [], dependsOn: [], acceptance: ["ok"], needsDecision: false, decision: "" }] });
  const snapshot = { sources: [{ id: "i1", trusted: true }], cases: [] };
  for (const file of ["scripts/checks/run-checks.mjs", "scripts/checks/comments.mjs", "scripts/checks/complexity-baseline.json", "scripts/maintenance/dev-atlas.mjs"]) assert.throws(() => validatePlan(plan(file), snapshot), /不能修改/);
  assert.doesNotThrow(() => validatePlan(plan("scripts/maintenance/logs.mjs"), snapshot));
});
