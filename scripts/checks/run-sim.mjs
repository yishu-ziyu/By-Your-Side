import { spawnSync } from "node:child_process";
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

export function buildSimNodeArgs(argv = []) {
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
    "tsx",
    "--test",
    // WHY: product timers (the debugger lets go of a page after 15 idle seconds) would keep a finished file waiting and block a slot.
    "--test-force-exit",
    ...flags,
    ...(targets.length > 0 ? targets : DEFAULT_SIM_GLOBS),
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = spawnSync(process.execPath, buildSimNodeArgs(process.argv.slice(2)), {
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
