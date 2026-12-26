import { globSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { buildSync } = createRequire(path.join(root, "extension/package.json"))("esbuild");

export function prepareSim(dir, globs) {
  const sources = globs.map(pattern => pattern.replace(".sim.ts", ".{ts,tsx,mts}"));
  const entryPoints = globSync(sources, { cwd: root }).filter(file => !/\.d\.m?ts$/.test(file));
  // WHY: 只转译一次，不合并模块。把内存中的输出按原目录写到临时位置，源映射仍相对原文件。
  const { outputFiles } = buildSync({
    absWorkingDir: root, entryPoints, outbase: root, outdir: root, write: false,
    platform: "node", target: "node22", format: "esm", keepNames: true,
    jsx: "automatic", sourcemap: "inline", sourcesContent: false,
  });
  for (const { path: output, contents } of outputFiles) {
    const dest = path.join(dir, path.relative(root, output));
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  }
}
