import * as esbuild from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

const dist = process.env.SIDEAGENT_BUILD_DIST ? path.resolve(process.env.SIDEAGENT_BUILD_DIST) : path.join(root, "dist");

await rm(dist, { recursive: true, force: true });

await mkdir(dist, { recursive: true });

const pi = path.join(root, "../node_modules/@earendil-works");

const common = {
  absWorkingDir: root,
  bundle: true,
  platform: "browser",
  target: "chrome120",
  outdir: dist,
  logLevel: "info",
  charset: "utf8",
  // WHY: names and lines stay readable so an error from a user's browser still points at a function; dropping whitespace alone already removes a quarter.
  minifyWhitespace: true,
  minifySyntax: true,
  lineLimit: 200,
};

await esbuild.build({
  ...common,
  format: "esm",
  entryPoints: {
    background: "src/background/index.ts",
    sidepanel: "src/sidepanel/main.ts",
    "voice-permission": "src/sidepanel/voice-permission-page.ts",
    "artifact-viewer": "src/sidepanel/artifact-viewer-page.ts",
    "diagram-engine": "src/sidepanel/diagram-engine.ts",
    "diagram-engine-more": "src/sidepanel/diagram-engine-more.ts",
    "code-highlight-worker": "src/sidepanel/code-highlight-worker.ts",
    "file-read": "src/sidepanel/file-read/index.ts",
  },
});

await esbuild.build({
  ...common,
  format: "iife",
  entryPoints: { "artifact-sandbox": "src/sidepanel/artifact-sandbox.ts", "mini-app-sandbox": "src/sidepanel/mini-app-sandbox.ts" },
});

const openui = path.join(root, "src/vendor/openui/engine");

const openuiAlias = {
  "@openuidev/lang-core": path.join(root, "../shared/vendor/openui-lang-core/index.mjs"),
  "@openuidev/react-lang": path.join(openui, "react-lang/index.mjs"),
  "@openuidev/observability": path.join(openui, "observability/index.mjs"),
  "@openuidev/devtools": path.join(openui, "absent.mjs"),
  "ci-info": path.join(openui, "absent.mjs"),
};

// WHY: 沙箱的内容安全策略不许加载样式文件，只许内联 <style>，所以样式打进脚本里写入页面。
const inlineStyles = {
  name: "inline-styles",
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async (args) => {
      const css = await esbuild.build({
        entryPoints: [args.path], bundle: true, write: false, minify: true, logLevel: "silent", outdir: "/",
        loader: { ".woff2": "dataurl", ".png": "dataurl", ".woff": "empty", ".ttf": "empty" },
      });

      return { contents: `const style=document.createElement("style");style.textContent=${JSON.stringify(css.outputFiles[0].text)};document.head.append(style);`, loader: "js" };
    });
  },
};

await esbuild.build({
  ...common,
  format: "iife",
  minify: true,
  entryPoints: { "answer-ui-sandbox": "src/sidepanel/answer-ui-sandbox.tsx" },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
  alias: { ...openuiAlias, "react-dom/client": path.join(root, "../node_modules/react-dom/client.js") },
  plugins: [inlineStyles],
});

// WHY: the agent checks interface programs before the user sees them, and it must judge them by the same components the panel renders.
// The schema is generated from the panel's library on every build so the two cannot drift; leaflet and katex only matter when drawing.
{
  const tmp = path.join(os.tmpdir(), `bys-answer-ui-schema-${process.pid}.mjs`);
  const stub = { name: "draw-only", setup(build) { build.onResolve({ filter: /^(leaflet|katex)$/ }, () => ({ path: path.join(openui, "absent.mjs") })); } };
  await esbuild.build({
    entryPoints: [path.join(root, "src/vendor/openui/lib/library.ts")], bundle: true, platform: "node", format: "esm", outfile: tmp, jsx: "automatic", logLevel: "error",
    loader: { ".css": "empty", ".woff2": "empty", ".woff": "empty", ".ttf": "empty", ".png": "empty", ".svg": "empty" },
    define: { "process.env.NODE_ENV": '"production"' }, alias: openuiAlias, plugins: [stub],
  });
  Object.assign(globalThis, { addEventListener() {}, removeEventListener() {} });
  const { library } = await import(`${tmp}?${Date.now()}`);
  await rm(tmp, { force: true });
  const file = path.join(root, "../shared/answer-ui-schema.ts");
  const next = `export const ANSWER_UI_SCHEMA = ${JSON.stringify(library.toJSONSchema())} as const;\n`;
  if ((await readFile(file, "utf8").catch(() => "")) !== next) await writeFile(file, next);
}

// WHY: settings.html renders all provider/model choices and role hints without instantiating pi-ai's 1.3 MB builtinModels runtime; generate a <30 KB packed catalog index on build so it never drifts.
{
  const { builtinProviders } = await import(path.join(pi, "pi-ai/dist/providers/all.js"));
  const NEEDS_EXTRA = new Set(["amazon-bedrock", "google-vertex", "azure", "cloudflare-ai-gateway", "cloudflare-workers-ai", "radius"]);
  const OWN = new Set(["openai-codex", "custom", "opendesign", "commandcode", "antigravity", "github-copilot", "google-ai-ultra", "typesafe", ...NEEDS_EXTRA]);
  const OAUTH = new Set(["kimi-coding", "github-copilot", "xai", "openai-codex"]);
  const LABELS = new Map([["kimi-coding", "用 Kimi Code 账号登录"], ["xai", "用 SuperGrok 或 X Premium 登录"]]);
  const LIST_APIS = new Set(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"]);
  const EXT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const BIN_ORDER = ["high", "medium", "low", "minimal", "xhigh", "max"];
  const modelCaps = (m) => {
    const raw = !m.reasoning ? ["off"] : EXT_LEVELS.filter((level) => {
      const mapped = m.thinkingLevelMap?.[level];
      if (mapped === null) return false;
      if (level === "xhigh" || level === "max") return mapped !== undefined;
      return true;
    });
    const compat = m.api === "openai-completions" && m.compat && typeof m.compat === "object" ? m.compat : null;
    const binary = Boolean(compat && compat.supportsReasoningEffort === false && !compat.thinkingTokenBudgetField && !compat.chatTemplateKwargs && !compat.chatTemplateArgs);
    const supported = !binary ? raw : [
      ...(compat?.thinkingFormat && raw.includes("off") ? ["off"] : []),
      ...(BIN_ORDER.find((level) => raw.includes(level)) ? [BIN_ORDER.find((level) => raw.includes(level))] : []),
    ];
    const distinct = supported.filter((level) => {
      const mapped = m.thinkingLevelMap?.[level];
      return !(typeof mapped === "string" && mapped !== level && supported.includes(mapped));
    });
    const levels = distinct.length ? distinct : ["off"];
    return (m.reasoning ? 1 : 0)
      | (m.input?.includes("image") ? 2 : 0)
      | (!levels.includes("off") ? 4 : 0)
      | (!levels.includes("minimal") ? 8 : 0)
      | (m.thinkingLevelMap?.minimal === "instant" ? 16 : 0);
  };
  const rows = builtinProviders()
    .filter((p) => !NEEDS_EXTRA.has(p.id) && p.id !== "typesafe")
    .map((p) => {
      const ms = p.getModels();
      const liveList = !OWN.has(p.id) && ms.some((m) => LIST_APIS.has(m.api) && Boolean(m.baseUrl) && !m.baseUrl.includes("{"));
      const pFlags = (p.auth.apiKey ? 1 : 0) | (liveList ? 2 : 0);
      const oauthLabel = p.auth.oauth && OAUTH.has(p.id) ? LABELS.get(p.id) ?? p.auth.oauth.loginLabel ?? `用 ${p.name} 账号登录` : undefined;
      let prefix = "";
      const packed = ms.map((m) => {
        const cap = String.fromCharCode(97 + modelCaps(m));
        const slash = m.id.indexOf("/");
        if (slash > 0) {
          const nextPrefix = m.id.slice(0, slash + 1);
          if (nextPrefix === prefix) return `${cap}:${m.id.slice(slash + 1)}`;
          prefix = nextPrefix;
          return `${cap}${m.id}`;
        }
        prefix = "";
        return `${cap}${m.id}`;
      }).join("\n");
      return oauthLabel ? [p.id, p.name, pFlags, packed, oauthLabel] : [p.id, p.name, pFlags, packed];
    });
  const file = path.join(root, "src/shared/provider-catalog.generated.ts");
  const next = `export type PackedProviderRow = readonly [id: string, name: string, flags: number, models: string, oauthLabel?: string];\nexport const PROVIDER_CATALOG_INDEX: readonly PackedProviderRow[] = ${JSON.stringify(rows)};\n`;
  if ((await readFile(file, "utf8").catch(() => "")) !== next) await writeFile(file, next);
}

execFileSync(process.execPath, ["--import", path.join(root, "../node_modules/tsx/dist/loader.mjs"), path.join(root, "../scripts/voice/export-realtime-tools.mts")], { stdio: "ignore" });

const agentSrc = path.join(root, "../agent/src");

const shims = path.join(root, "src/inproc/shims");

const browserSwaps = {
  name: "inproc-browser-swaps",
  setup(build) {
    const swap = (filter, target, onlyFromAgent) => build.onResolve({ filter }, (args) =>
      !onlyFromAgent || args.importer.startsWith(agentSrc) ? { path: target } : undefined);

    swap(/^\.\/realtime-browser-tool-defs\.js$/, path.join(root, "src/inproc/voice/tool-defs.ts"), true);
    swap(/^ws$/, path.join(shims, "ws.ts"), false);
    swap(/^\.\/run-trace\.js$/, path.join(shims, "run-trace.ts"), true);
    swap(/^node:crypto$/, path.join(shims, "node-crypto.ts"), false);
    swap(/^(?:node:)?fs(?:\/promises)?$/, path.join(shims, "node-fs.ts"), false);
    swap(/^node:path$/, path.join(shims, "node-path.ts"), false);
    swap(/^node:os$/, path.join(shims, "node-os.ts"), false);
    swap(/^node:http$/, path.join(shims, "node-http.ts"), false);
  },
};

await esbuild.build({
  ...common,
  format: "esm",
  // WHY: provider SDKs are only imported when first used; without splitting they were all glued into every start.
  // Chunks sit beside inproc.js because the program sandbox looks for its .wasm next to the file that loads it.
  splitting: true,
  chunkNames: "chunk-[name]-[hash]",
  entryPoints: { inproc: "src/inproc/main.ts", "opfs-worker": "src/inproc/opfs-worker.ts", settings: "src/settings/main.ts" },
  external: ["node:*"],
  plugins: [browserSwaps],
  define: { "process.env": "{}" },
  alias: { "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"), "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist") },
  logLevel: "warning",
});

await esbuild.build({
  ...common,
  format: "iife",
  entryPoints: {
    "content-snapshot": "src/content/snapshot.ts",
    "content-domops": "src/content/domops.ts",
    "content-effect": "src/content/effect.ts",
    "content-cursor": "src/content/cursor.ts",
    "content-ask": "src/content/ask-shell.ts",
    "content-skills": "src/content/skills.ts",
  },
});

// WHY: content-ask.js is a thin <15 KB listener shell injected into every page; the full reading/pick/DOM UI and browse-log load via dynamic import() on demand.
await esbuild.build({
  ...common,
  format: "esm",
  entryPoints: { "content-ask-full": "src/content/ask.ts", "content-browse-log": "src/content/browse-log.ts" },
});

for (const [from, to] of [
  ["manifest.json", "manifest.json"],
  ["src/sidepanel/voice-worklet.js", "voice-worklet.js"],
  ["licenses/voiceorbs-MIT.txt", "voiceorbs-MIT.txt"],
  ["licenses/lobe-icons-MIT.txt", "lobe-icons-MIT.txt"],
  ["licenses/magpie-MIT.txt", "magpie-MIT.txt"],
  ["licenses/pele-MIT.txt", "pele-MIT.txt"],
  ["licenses/caveat-OFL.txt", "caveat-OFL.txt"],
  ["sidepanel.html", "sidepanel.html"],
  ["inproc.html", "inproc.html"],
  ["settings.html", "settings.html"],
  ["src/settings/settings.css", "settings.css"],
  ["voice-permission.html", "voice-permission.html"],
  ["artifact-viewer.html", "artifact-viewer.html"],
  ["artifact-sandbox.html", "artifact-sandbox.html"],
  ["mini-app.html", "mini-app.html"],
  ["answer-ui.html", "answer-ui.html"],
  ["src/vendor/openui/LICENSE", "openui-MIT.txt"],
  ["src/sidepanel/styles.css", "styles.css"],
  ["src/sidepanel/motion-tokens.css", "motion-tokens.css"],
  ["src/sidepanel/answer-cards.css", "answer-cards.css"],
]) {
  await copyFile(path.join(root, from), path.join(dist, to));
}

await copyFile(path.join(root, "../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm"), path.join(dist, "emscripten-module.wasm"));

await cp(path.join(root, "icons"), path.join(dist, "icons"), { recursive: true });

await cp(path.join(root, "../node_modules/pdfjs-dist/cmaps"), path.join(dist, "pdfjs/cmaps"), { recursive: true });

await copyFile(path.join(root, "../node_modules/pdfjs-dist/build/pdf.worker.min.mjs"), path.join(dist, "pdf.worker.mjs"));
await cp(path.join(root, "../node_modules/pdfjs-dist/standard_fonts"), path.join(dist, "pdfjs/standard_fonts"), { recursive: true });

await cp(path.join(root, "assets/voices"), path.join(dist, "voices"), { recursive: true });

await cp(path.join(root, "assets/orbs"), path.join(dist, "orbs"), { recursive: true });

await cp(path.join(root, "assets/fonts"), path.join(dist, "fonts"), { recursive: true });

console.log("dist/ 构建完成");
