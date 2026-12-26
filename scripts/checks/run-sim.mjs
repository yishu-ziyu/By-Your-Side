import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import * as modules from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SIM_GLOBS = [
  "agent/src/**/*.sim.ts",
  "extension/src/**/*.sim.ts",
  "shared/**/*.sim.ts",
  "scripts/**/*.sim.ts",
];

const VALUE_TAKING_TEST_FLAGS = new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard",
  "-t",
]);

export function buildSimNodeArgs(argv = [], loader = "tsx") {
  const flags = [];
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      targets.push(...argv.slice(i + 1).filter(Boolean));
      break;
    }
    if (VALUE_TAKING_TEST_FLAGS.has(arg)) {
      flags.push(arg);
      if (i + 1 < argv.length) flags.push(argv[++i]);
      continue;
    }
    if (arg.startsWith("-")) {
      flags.push(arg);
      continue;
    }
    targets.push(arg);
  }
  if (argv.length === 0) {
    flags.push(`--test-reporter=${process.stdout.isTTY ? "spec" : "tap"}`, "--test-reporter-destination=stdout",
      `--test-reporter=${new URL("./good-tests.mjs", import.meta.url).href}`, "--test-reporter-destination=stdout");
  }
  return [
    "--import",
    loader,
    "--test",
    // WHY: product timers (the debugger lets go of a page after 15 idle seconds) would keep a finished file waiting and block a slot.
    "--test-force-exit",
    ...flags,
    ...(targets.length > 0 ? targets : DEFAULT_SIM_GLOBS),
  ];
}

async function runSim(argv) {
  // WHY: 指定用例或旧版 Node 继续按需加载；整套测试摊薄转译开销，仍由 Node 给每个文件单开进程。
  if (argv.length || !modules.registerHooks) return spawnSync(process.execPath, buildSimNodeArgs(argv), { stdio: "inherit" });

  const { prepareSim } = await import("./prepare-sim.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "bys-sim-"));
  try {
    prepareSim(dir, DEFAULT_SIM_GLOBS);
    const loader = new URL("./sim-loader.mjs", import.meta.url).href;
    const concurrency = Math.min(8, availableParallelism() + 2);
    const args = ["--enable-source-maps", `--test-concurrency=${concurrency}`, ...buildSimNodeArgs([], loader)];
    return spawnSync(process.execPath, args, {
      env: { ...process.env, BYS_SIM_DIR: dir, NODE_COMPILE_CACHE: path.join(dir, ".cache") },
      stdio: "inherit",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runSim(process.argv.slice(2));
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
