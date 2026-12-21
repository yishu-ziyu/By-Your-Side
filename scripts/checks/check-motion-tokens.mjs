import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tokenCss = "extension/src/sidepanel/motion-tokens.css";
const tokenTs = "extension/src/shared/motion-tokens.ts";
const UI_DIRS = ["extension/src/sidepanel", "extension/src/settings"];

const ALLOW = new Set([tokenCss, tokenTs]);

const DURATION = {
  tap: 90,
  micro: 140,
  state: 200,
  layout: 280,
  emph: 420,
};

const EASING = {
  enter: "cubic-bezier(0.23, 1, 0.32, 1)",
  exit: "cubic-bezier(0.23, 1, 0.32, 1)",
  move: "cubic-bezier(0.16, 1, 0.3, 1)",
  spring: "cubic-bezier(0.34, 1.4, 0.64, 1)",
};

async function filesUnder(dir, match) {
  const out = [];

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== "vendor") out.push(...await filesUnder(full, match));
    } else if (match.test(entry.name) && !entry.name.endsWith(".sim.ts")) out.push(full);
  }

  return out;
}

function stripComments(src, css) {
  return css
    ? src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    : src.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, (line) => line.replace(/\/\/.*/, (c) => " ".repeat(c.length)));
}

export function scanMotionSource(file, src, css) {
  const hits = [];
  const clean = stripComments(src, css);
  const lines = clean.split("\n");
  const note = (lineNo, text) => hits.push(`${file}:${lineNo}  ${text.trim().slice(0, 120)}`);

  lines.forEach((line, i) => {
    if (/cubic-bezier\s*\(/i.test(line)) note(i + 1, line);
    const msMatches = [...line.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)ms\b/g)];
    if (msMatches.some((m) => Number(m[1]) !== 0)) note(i + 1, line);
    const secMatches = [...line.matchAll(/(?<![\w-])(0*\.\d+)s\b/g)];
    if (secMatches.some((m) => Number(m[1]) !== 0)) note(i + 1, line);
  });

  return hits;
}

export function verifyMotionTokenDefinitions(css, js) {
  const hits = [];
  for (const [name, ms] of Object.entries(DURATION)) {
    if (!new RegExp(`--d-${name}:\\s*${ms}ms`).test(css)) hits.push(`${tokenCss}  缺少 --d-${name}: ${ms}ms`);
    if (!new RegExp(`export const D_${name.toUpperCase()} = ${ms}`).test(js)) hits.push(`${tokenTs}  缺少 D_${name.toUpperCase()} = ${ms}`);
  }

  for (const [name, value] of Object.entries(EASING)) {
    const compact = value.replace(/\s+/g, "\\s*").replace("(", "\\(").replace(")", "\\)");
    if (!new RegExp(`--e-${name}:\\s*${compact}`).test(css)) hits.push(`${tokenCss}  缺少 --e-${name}`);
    if (!js.includes(value)) hits.push(`${tokenTs}  缺少 ${name} 曲线`);
  }
  return hits;
}

export async function runMotionCheck(repo = defaultRepo) {
  const hits = [];

  for (const uiDir of UI_DIRS) {
    const cssFiles = (await filesUnder(path.join(repo, uiDir), /\.css$/)).map((full) => path.relative(repo, full).split(path.sep).join("/"));
    const tsFiles = (await filesUnder(path.join(repo, uiDir), /\.ts$/)).map((full) => path.relative(repo, full).split(path.sep).join("/"));
    for (const file of [...cssFiles, ...tsFiles]) {
      if (ALLOW.has(file)) continue;
      hits.push(...scanMotionSource(file, await readFile(path.join(repo, file), "utf8"), file.endsWith(".css")));
    }
  }

  const css = await readFile(path.join(repo, tokenCss), "utf8");
  const js = await readFile(path.join(repo, tokenTs), "utf8");
  hits.push(...verifyMotionTokenDefinitions(css, js));
  return hits;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMotionCheck(defaultRepo).then(hits => {
    if (hits.length) {
      console.error(`动效 token：${hits.length} 处裸的时长或曲线（只许写在 ${tokenCss} / ${tokenTs}）。\n${hits.join("\n")}`);
      process.exit(1);
    }
    console.log("动效 token：通过");
  }, error => {
    console.error(error);
    process.exit(1);
  });
}
