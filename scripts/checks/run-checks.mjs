import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const CODE = [
  "check:contributors", "check:hardcoded-matching", "check:hygiene", "check:comments", "check:complexity",
  "typecheck -w @sideagent/extension", "typecheck -w @sideagent/agent",
];

export const GROUPS = {
  code: CODE,
  all: ["check:copy", "check:style", "check:motion", "check:architecture", ...CODE],
};

function run(script) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn("npm", ["run", "-s", ...script.split(" ")], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", (error) => done({ script, ok: false, output: String(error), ms: Date.now() - started }));
    child.on("close", (code) => done({ script, ok: code === 0, output, ms: Date.now() - started }));
  });
}

function report({ script, ok, output, ms }) {
  console.log(`${ok ? "✓" : "✗"} ${script}（${(ms / 1000).toFixed(1)} 秒）`);
  if (output.trim()) console.log(output.trimEnd().replace(/^/gm, "  "));
  return ok;
}

export async function runGroup(name) {
  const scripts = GROUPS[name];
  if (!scripts) throw new Error(`没有这组检查：${name}（可用：${Object.keys(GROUPS).join("、")}）`);
  // WHY: the build regenerates two source files that the type check and the other checks read, so it finishes before they start.
  if (!report(await run("build"))) return false;
  const results = await Promise.all(scripts.map((script) => run(script).then(report)));
  return results.every(Boolean);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runGroup(process.argv[2] ?? "code").then((ok) => process.exit(ok ? 0 : 1), (error) => {
    console.error(error.message);
    process.exit(1);
  });
}
