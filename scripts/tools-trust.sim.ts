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
import { createAcceptanceReport } from "./maintenance/acceptance-report.mjs";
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
  const loader = process.features.typescript ? [] : ["--import", TSX];
  mkdirSync(cases, { recursive: true });
  copyFileSync(join(REPO, "scripts/acceptance/runs-ledger.mjs"), join(repo, "scripts/acceptance/runs-ledger.mjs"));
  writeFileSync(join(repo, ".gitignore"), "out/\n");
  if (git) for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a"]]) execFileSync("git", args, { cwd: repo });
  return (name: string, body: string) => {
    writeFileSync(join(cases, `${name}.mts`), `import "../runs-ledger.mjs";\n${body}\n`);
    return spawnSync(process.execPath, [...loader, join(cases, `${name}.mts`)], { cwd: repo, encoding: "utf8", env: { ...process.env, BYS_RERUN: "", GIT_CEILING_DIRECTORIES: tmpdir() } }).status;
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

test("插话题也进评测报告", (t) => {
  const run = abRun(t, true), tasks = join(run, "tasks.jsonl");
  for (const slug of ["base--r1--m_x", "cand--r1--m_x"]) for (const dir of [slug, `judge/${slug}`]) writeFileSync(join(run, dir, "BYS-D01.json"), readFileSync(join(run, dir, `${TASK}.json`), "utf8").replaceAll(TASK, "BYS-D01"));
  writeFileSync(tasks, [TASK, "BYS-D01"].map((id) => JSON.stringify({ id, category: id === TASK ? "other" : "duplex", prompt: "问", success_rule: "答对", site_url: "https://x.example/" })).join("\n"));
  execFileSync("python3", [join(REPO, "eval/harness/analyze.py"), run], { stdio: "ignore", env: { ...process.env, BYS_TASKS: tasks } });
  const report = JSON.parse(readFileSync(join(run, "report.json"), "utf8")) as { per_task: Array<{ task: string }> };
  assert.equal(report.per_task.filter((row) => row.task === "BYS-D01").length, 2);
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
  const kept = readFileSync(verdict(slugs[0]!), "utf8");
  const refused = judge();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /cand--r1--m\/x/);
  assert.equal(readFileSync(verdict(slugs[0]!), "utf8"), kept);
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

test("派任务的软件关掉后，连接程序跟着退出，不一直留在后台", async (t) => {
  const home = scratch(t), sockets: Socket[] = [];
  const bridge = createServer((socket) => { sockets.push(socket); socket.on("error", () => {}); });
  await new Promise<void>((done) => bridge.listen(join(home, "connector.sock"), done));
  const mcp = spawn(process.execPath, [join(REPO, "connector/bys-connector.mjs"), "mcp"], { env: { ...process.env, BYS_CONNECTOR_HOME: home } });
  t.after(() => { mcp.kill("SIGKILL"); sockets.forEach((socket) => socket.destroy()); bridge.close(); });
  const answered = new Promise((done) => mcp.stdout.once("data", done));
  for (const id of [1, 2]) mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "by_your_side_cancel_task", arguments: {} } })}\n`);
  await answered;
  assert.equal(sockets.length, 1);
  const closed = new Promise((done) => mcp.once("close", done));
  mcp.stdin.end();
  assert.equal(await Promise.race([closed, new Promise((done) => setTimeout(done, 5_000, "还在跑").unref())]), 0);
});

test("统计运行代码行数：文件头不算删除，整份删掉的文件算进去", (t) => {
  const repo = scratch(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
  mkdirSync(join(repo, "shared"));
  writeFileSync(join(repo, "shared/a.ts"), "1\n2\n");
  writeFileSync(join(repo, "shared/b.ts"), "1\n2\n3\n");
  writeFileSync(join(repo, "shared/c.ts"), "1\n");
  git("init", "-q"); git("add", "."); git("commit", "-qm", "a");
  writeFileSync(join(repo, "shared/a.ts"), "1\n2\n3\n");
  rmSync(join(repo, "shared/b.ts"));
  writeFileSync(join(repo, "shared/c.ts"), "-- x\n");
  const check = () => spawnSync(process.execPath, [join(REPO, "scripts/checks/check-hardcoded-matching.mjs"), "HEAD"], { cwd: repo, encoding: "utf8" });
  assert.match(check().stdout, /净增 -2 行（新增 2，删除 4）/);
  git("config", "diff.noprefix", "true");
  writeFileSync(join(repo, "shared/中文 名.ts"), 'if (host === "google.com") go();\n');
  git("add", ".");
  assert.match(check().stderr, /中文 名\.ts:1 网站名/);
});

test("开发入口不带命令或打错命令，都列出能用的命令", () => {
  const lab = (...args: string[]) => spawnSync(process.execPath, [join(REPO, "scripts/maintenance/lab.mjs"), ...args], { encoding: "utf8" });
  assert.match(lab().stdout, /npm run lab -- case/);
  const wrong = lab("nope");
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /没有「nope」[\s\S]*npm run lab -- case/);
});

for (const recorded of [false, true]) test(`验收报告：${recorded ? "要录屏却没有录屏，标出来" : "本来就没要录屏，不标缺少"}`, async (t) => {
  const repo = scratch(t), logDir = join(repo, "out/logs"), summary = join(repo, "out/summary.json");
  mkdirSync(join(repo, "out/shots"), { recursive: true });
  mkdirSync(logDir);
  writeFileSync(join(repo, "out/shots/a.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  writeFileSync(join(logDir, "one.log"), `证据：${join(repo, "out/shots")}\n`);
  writeFileSync(summary, JSON.stringify({ commit: "a".repeat(40), dirty: false, startedAt: "2026-12-25T00:00:00Z", logDir, selectedCases: ["one"], buildSha256: "b".repeat(64), recorded, results: [{ name: "one", status: "pass", exitCode: 0, seconds: 1 }] }));
  await createAcceptanceReport({ repo, summary, output: join(repo, "out/report") });
  assert.deepEqual(JSON.parse(readFileSync(join(repo, "out/report/manifest.json"), "utf8")).cases[0].issues, recorded ? ["缺少录屏"] : []);
  if (!recorded) return;
  writeFileSync(join(logDir, "one.log"), `录屏：不录\n证据：${join(repo, "out/shots")}\n`);
  await createAcceptanceReport({ repo, summary, output: join(repo, "out/report2") });
  assert.deepEqual(JSON.parse(readFileSync(join(repo, "out/report2/manifest.json"), "utf8")).cases[0].issues, []);
});

test("假模型里的检查没过：用例判失败，但能照常收尾", (t) => {
  const script = join(scratch(t), "case.mts");
  writeFileSync(script, `const { startScriptedModel } = await import(${JSON.stringify(join(REPO, "scripts/acceptance/real-path/scripted-model.mts"))});
const model = await startScriptedModel([], undefined, () => { throw new Error("检查没过"); });
const reply = await fetch(model.baseUrl + "/chat/completions", { method: "POST", body: "{}" });
await model.close();
console.log("收尾完成", reply.status);
process.exit(0);\n`);
  const done = spawnSync(process.execPath, ["--import", TSX, script], { encoding: "utf8" });
  assert.equal(done.status, 1);
  assert.match(done.stdout, /收尾完成 400/);
  assert.match(done.stderr, /检查没过/);
});
