import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const CSS_DIRS = ["extension/src/sidepanel", "extension/src/settings"];
const TS_DIRS = ["extension/src/sidepanel", "extension/src/content", "extension/src/settings", "extension/src/shared"];

const RADIUS_FREE = /^(0|50%|999px|9999px|inherit)$/;
const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/gi;
const EMOJI = /\p{Extended_Pictographic}/u;
const EMOJI_ALL = /\p{Extended_Pictographic}/gu;

export const LABEL = { fontSize: "写死的字号", radius: "写死的圆角", color: "写死的颜色", emoji: "界面里的 emoji" };

async function filesUnder(repo, dir, match) {
  const out = [];

  for (const entry of await readdir(path.join(repo, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== "vendor") out.push(...await filesUnder(repo, rel, match));
    } else if (match.test(entry.name) && !entry.name.endsWith(".sim.ts")) out.push(rel);
  }

  return out;
}

function declarations(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "").split(/[;{}]/).map(part => part.trim()).filter(part => /^[a-z-]+\s*:/i.test(part) && !part.startsWith("--"));
}

export function countCss(css) {
  let fontSize = 0, radius = 0, color = 0;

  for (const decl of declarations(css)) {
    const [prop, ...rest] = decl.split(":");
    const value = rest.join(":").trim();
    const name = prop.trim().toLowerCase();

    const bare = value.replace(/var\([^)]*\)/g, "");

    if ((name === "font-size" && /[\d.]+(px|rem|em)\b/.test(bare)) || (name === "font" && /(^|\s)[\d.]+(px|rem|em)(\/|\s|!|$)/.test(bare))) fontSize++;
    if (name === "border-radius" && bare.split(/[\s/]+/).some(part => /\d/.test(part) && !RADIUS_FREE.test(part))) radius++;
    color += (bare.match(COLOR) ?? []).length;
  }

  return { fontSize, radius, color };
}

function stringLiterals(ts) {
  const out = [];

  for (let i = 0; i < ts.length; i++) {
    const ch = ts[i];

    if (ch === "/" && ts[i + 1] === "/") i = ts.indexOf("\n", i) < 0 ? ts.length : ts.indexOf("\n", i);
    else if (ch === "/" && ts[i + 1] === "*") i = ts.indexOf("*/", i + 2) < 0 ? ts.length : ts.indexOf("*/", i + 2) + 1;
    else if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;

      while (j < ts.length && ts[j] !== ch && !(ch !== "`" && ts[j] === "\n")) j += ts[j] === "\\" ? 2 : 1;
      out.push(ts.slice(i + 1, j));
      i = j;
    }
  }

  return out;
}

export function countEmoji(ts) {
  return stringLiterals(ts).filter(literal => EMOJI.test(literal)).length;
}

export function countHtmlEmoji(html) {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  return (stripped.match(EMOJI_ALL) ?? []).length;
}

function luminance(hex) {
  const n = hex.replace("#", "");
  const full = n.length === 3 ? [...n].map((c) => c + c).join("") : n;
  const rgb = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

export function checkContrastTokens(styles) {
  const token = (name) => {
    const m = styles.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,8})`));
    return m?.[1] ?? "";
  };
  const pairs = [
    ["--text-tertiary", "--wallpaper"],
    ["--text-tertiary", "--content-bg"],
    ["--text-quaternary", "--wallpaper"],
    ["--text-quaternary", "--content-bg"],
    ["--text-secondary", "--wallpaper"],
  ];
  return pairs.flatMap(([fg, bg]) => {
    const a = token(fg);
    const b = token(bg);
    if (!a || !b) return [];
    const ratio = contrast(a, b);
    return ratio + 1e-6 < 4.5 ? [`${fg} 在 ${bg} 上 ${ratio.toFixed(2)}:1`] : [];
  });
}

export function compareStyleBaseline(counts, baseline) {
  const worse = [];
  const stale = [];
  const allFiles = new Set([...Object.keys(counts), ...Object.keys(baseline)]);

  for (const file of [...allFiles].sort()) {
    const now = counts[file] ?? { fontSize: 0, radius: 0, color: 0, emoji: 0 };
    for (const key of Object.keys(LABEL)) {
      const limit = baseline[file]?.[key] ?? 0;
      const current = now[key] ?? 0;
      if (current > limit) worse.push(`${file}：${LABEL[key]} ${limit} → ${current}`);
      else if (current < limit) stale.push(`${file}：${LABEL[key]} ${limit} → ${current}`);
    }
  }

  return { worse, stale };
}

export async function collectStyleCounts(repo = defaultRepo) {
  const counts = {};

  for (const file of (await Promise.all(CSS_DIRS.map(dir => filesUnder(repo, dir, /\.css$/)))).flat()) {
    counts[file] = { ...countCss(await readFile(path.join(repo, file), "utf8")), emoji: 0 };
  }

  for (const file of (await Promise.all(TS_DIRS.map(dir => filesUnder(repo, dir, /\.ts$/)))).flat()) {
    const emoji = countEmoji(await readFile(path.join(repo, file), "utf8"));
    if (emoji) counts[file] = { ...(counts[file] ?? { fontSize: 0, radius: 0, color: 0 }), emoji };
  }

  for (const name of await readdir(path.join(repo, "extension"))) {
    if (!name.endsWith(".html")) continue;
    const rel = `extension/${name}`;
    const emoji = countHtmlEmoji(await readFile(path.join(repo, rel), "utf8"));
    if (emoji) counts[rel] = { ...(counts[rel] ?? { fontSize: 0, radius: 0, color: 0 }), emoji };
  }

  return counts;
}

async function main() {
  const update = process.argv.includes("--update");
  const baselineFile = path.join(defaultRepo, "scripts/checks/style-baseline.json");
  const counts = await collectStyleCounts(defaultRepo);
  const total = Object.values(counts).reduce((sum, c) => ({ fontSize: sum.fontSize + c.fontSize, radius: sum.radius + c.radius, color: sum.color + c.color, emoji: sum.emoji + c.emoji }), { fontSize: 0, radius: 0, color: 0, emoji: 0 });
  const contrastFails = checkContrastTokens(await readFile(path.join(defaultRepo, "extension/src/sidepanel/styles.css"), "utf8"));

  if (update) {
    await writeFile(baselineFile, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`✓ 样式上限已更新：${Object.entries(total).map(([k, v]) => `${LABEL[k]} ${v}`).join("，")}`);
    return;
  }

  const baseline = JSON.parse(await readFile(baselineFile, "utf8"));
  const { worse, stale } = compareStyleBaseline(counts, baseline);

  console.log(`样式现状：${Object.entries(total).map(([k, v]) => `${LABEL[k]} ${v}`).join("，")}`);

  if (worse.length) {
    console.error(`✗ 新增了写死的值，请改用 styles.css 开头的 token（--fs-*、--r*、颜色变量）：\n  ${worse.join("\n  ")}`);
    process.exit(1);
  }

  if (contrastFails.length) {
    console.error(`✗ 灰字对比度低于 4.5:1：\n  ${contrastFails.join("\n  ")}`);
    process.exit(1);
  }

  if (stale.length) {
    console.error(`✗ 样式基线已松弛，请运行 node scripts/checks/check-style-tokens.mjs --update 收紧上限：\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }

  console.log("✓ 没有新增写死的样式值");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
