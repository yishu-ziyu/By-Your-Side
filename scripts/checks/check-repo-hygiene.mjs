import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkRoster } from "../acceptance/promises.mjs";

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const MEDIA_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|mp4|webm|mov)$/i;
const ALLOWED_MEDIA_PREFIX = /^(?:extension\/|scripts\/acceptance\/fixtures\/)/;
const UNCOLLECTED_TEST_RE = /(?:^|\/)(?!vendor\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const SIM_ROOT_RE = /^(?:agent\/src|extension\/src|shared|scripts)\//;
const VERSION_RE = /^\d+\.\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REQUIRED_SANDBOX_CSP = [
  "default-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
];

function stripLiteralsAndBlockComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      const end = nl < 0 ? source.length : nl;
      out += source.slice(i, end);
      i = end;
    } else if (ch === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      const end = close < 0 ? source.length : close + 2;
      out += source.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      out += q;
      i++;
      while (i < source.length && source[i] !== q) {
        if (source[i] === "\\") {
          out += "  ";
          i += 2;
        } else {
          out += source[i] === "\n" ? "\n" : " ";
          i++;
        }
      }
      if (i < source.length) {
        out += q;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function hasInlineExemption(line, tag) {
  const m = line.match(new RegExp(`\\/\\/+\\s*WHY:\\s*${tag}\\b(.*)$`));
  return !!m && m[1].trim().length >= 4;
}

export function checkTrackedPaths(paths) {
  const violations = [];
  for (const raw of paths) {
    const file = raw.split(path.sep).join("/").trim();
    if (!file) continue;
    if (file === "docs" || file.startsWith("docs/")) {
      violations.push(`${file}: docs/ directory is banned; put enforceable rules in checks and decisions in DECISIONS.md`);
    }
    if (MEDIA_EXT_RE.test(file) && !ALLOWED_MEDIA_PREFIX.test(file)) {
      violations.push(`${file}: screenshots and media artifacts belong in out/ (only extension/ and scripts/acceptance/fixtures/ may track media)`);
    }
    if (!file.includes("/vendor/") && UNCOLLECTED_TEST_RE.test(file)) {
      violations.push(`${file}: *.test.* and *.spec.* are ignored by npm run sim; colocate as *.sim.ts instead`);
    }
    if (file.endsWith(".sim.ts") && !SIM_ROOT_RE.test(file)) {
      violations.push(`${file}: *.sim.ts outside npm run sim discovery roots (agent/src, extension/src, shared, scripts)`);
    }
  }
  return violations;
}

export function checkSimDeterminism(file, source) {
  if (!file.endsWith(".sim.ts")) return [];
  const scrubbed = stripLiteralsAndBlockComments(source);
  const violations = [];
  scrubbed.split("\n").forEach((line, index) => {
    const codePart = line.replace(/\/\/.*$/, "");
    if (/\bMath\.random\s*\(/.test(codePart) && !hasInlineExemption(line, "sim-random-ok")) {
      violations.push(`${file}:${index + 1}: unseeded Math.random() in *.sim.ts breaks reproducible failures; pass a fixed seed or annotate // WHY: sim-random-ok <reason>`);
    }
  });
  return violations;
}

export function checkBackgroundFetchCloning(file, source) {
  const norm = file.split(path.sep).join("/");
  if (!norm.startsWith("extension/src/background/") || norm.endsWith(".sim.ts")) return [];
  const scrubbed = stripLiteralsAndBlockComments(source);
  const violations = [];
  scrubbed.split("\n").forEach((line, index) => {
    const codePart = line.replace(/\/\/.*$/, "");
    if (/\bnew\s+Request\s*\(/.test(codePart) && !hasInlineExemption(line, "request-clone-ok")) {
      violations.push(`${file}:${index + 1}: new Request(...) drops targetAddressSpace in Chromium; pass url and init directly to fetch()`);
    }
  });
  return violations;
}

const PAGE_CODE_RE = /^extension\/src\/(?:content\/|shared\/page-translation\.ts$)/;

export function checkInsecurePageApis(file, source) {
  const norm = file.split(path.sep).join("/");
  if (!PAGE_CODE_RE.test(norm) || norm.endsWith(".sim.ts")) return [];
  return stripLiteralsAndBlockComments(source).split("\n").flatMap((line, index) => {
    const used = line.replace(/\/\/.*$/, "").match(/\bcrypto\.randomUUID\b|\bnavigator\.clipboard\b/)?.[0];
    return used ? [`${file}:${index + 1}: ${used} is missing on plain http sites; use shared/random-id or shared/copy-text`] : [];
  });
}

export function checkManifestSecurity(manifest, sandboxOfflineSource) {
  const violations = [];
  if (!manifest || typeof manifest !== "object") {
    return ["extension/manifest.json: invalid manifest object"];
  }
  if (manifest.manifest_version !== 3) {
    violations.push(`extension/manifest.json: manifest_version must be 3 (got ${String(manifest.manifest_version)})`);
  }
  if (typeof manifest.version !== "string" || !VERSION_RE.test(manifest.version)) {
    violations.push(`extension/manifest.json: invalid version "${String(manifest.version)}"`);
  }
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const optionalPerms = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : [];
  if (perms.includes("nativeMessaging")) {
    violations.push("extension/manifest.json: nativeMessaging must stay in optional_permissions, never default permissions");
  }
  if (!optionalPerms.includes("nativeMessaging")) {
    violations.push("extension/manifest.json: optional_permissions must retain nativeMessaging");
  }
  const sandboxCsp = String(manifest.content_security_policy?.sandbox ?? "");
  for (const directive of REQUIRED_SANDBOX_CSP) {
    if (!sandboxCsp.includes(directive)) {
      violations.push(`extension/manifest.json: sandbox CSP missing "${directive}"`);
    }
  }
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  for (const entry of scripts) {
    for (const pattern of entry?.matches ?? []) {
      if (pattern !== "http://*/*" && pattern !== "https://*/*") {
        violations.push(`extension/manifest.json: content_scripts match "${String(pattern)}" exceeds http(s) boundary`);
      }
    }
  }
  if (typeof sandboxOfflineSource === "string") {
    for (const symbol of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
      if (!sandboxOfflineSource.includes(symbol)) {
        violations.push(`extension/src/sidepanel/sandbox-offline.ts: must strip ${symbol}`);
      }
    }
  }
  return violations;
}

export function checkAcceptanceReadiness(file, source) {
  const norm = file.split(path.sep).join("/");
  if (!norm.startsWith("scripts/acceptance/real-path/") || !norm.endsWith(".mts") || norm.endsWith("/harness.mts")) return [];
  const opensPanelDirectly = source.includes("sidepanel.html") && !source.includes("openSidePanel") && !source.includes("waitForPanelReady");
  if (!opensPanelDirectly) return [];
  const checksSendBtn = source.includes("#send-btn");
  const checksConvNew = source.includes("#conversation-new");
  const exempted = source.split("\n").some((line) => hasInlineExemption(line, "panel-ready-ok"));
  if (checksSendBtn && !checksConvNew && !exempted) {
    return [`${file}: direct sidepanel.html startup waits on #send-btn without #conversation-new (use openSidePanel/waitForPanelReady)`];
  }
  return [];
}

const ARIA_UI_FILE_RE = /^(?:extension\/[^/]+\.html|extension\/src\/(?:sidepanel|settings|content|shared)\/(?!vendor\/).+\.(?:ts|tsx|js|mjs))$/;
const FOCUSABLE_MARKUP_RE = /<(?:button|select|textarea)\b|<input\b(?![^>]*\btype\s*=\s*["']hidden["'])|<a\b[^>]*\bhref\s*=|\btabindex\s*=\s*["'](?!-1\b)\d+["']/i;

function hasHtmlExemption(snippet, tag) {
  const m = snippet.match(new RegExp(`<!--\\s*WHY:\\s*${tag}\\b([\\s\\S]*?)-->`));
  return !!m && m[1].trim().length >= 4;
}

export function checkAriaHiddenFocus(file, source) {
  const norm = file.split(path.sep).join("/");
  if (!ARIA_UI_FILE_RE.test(norm) || norm.endsWith(".sim.ts")) return [];
  const violations = [];
  const lines = source.split("\n");

  const containerTagRe = /<(div|span|section|aside|header|footer|p|li|ul|ol|nav)\b[^>]*\baria-hidden\s*=\s*["']true["'][^>]*>((?:(?!<\1\b)[\s\S])*?)<\/\1>/gi;
  for (const match of source.matchAll(containerTagRe)) {
    const full = match[0];
    const inner = match[2] ?? "";
    if (!FOCUSABLE_MARKUP_RE.test(inner)) continue;
    const lineNum = source.slice(0, match.index ?? 0).split("\n").length;
    const rawLine = lines[lineNum - 1] ?? "";
    if (hasInlineExemption(rawLine, "aria-hidden-ok") || hasHtmlExemption(full, "aria-hidden-ok")) continue;
    violations.push(
      `${file}:${lineNum}: aria-hidden="true" container wraps focusable control (WCAG aria-hidden-focus); move aria-hidden to non-interactive child or annotate WHY: aria-hidden-ok`,
    );
  }

  if (!norm.endsWith(".html")) {
    const codeLines = source
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
      .split("\n")
      .map((line) => line.replace(/\/\/.*$/, ""));

    codeLines.forEach((codeLine, idx) => {
      const m = codeLine.match(/(?<![.\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.setAttribute\(\s*["']aria-hidden["']\s*,\s*["']true["']\s*\)/);
      if (!m) return;
      const containerVar = m[1];
      const escapedVar = containerVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rawLine = lines[idx] ?? "";
      if (hasInlineExemption(rawLine, "aria-hidden-ok")) return;
      const guardContext = `${codeLines[idx - 1] ?? ""} ${codeLine}`;
      if (/!\s*(?:has|with)?(?:Controls|Interactive|Action|Actions|Buttons|Dismiss|Focusable)/i.test(guardContext)) return;

      let scopeStart = Math.max(0, idx - 40);
      for (let i = idx; i >= scopeStart; i--) {
        if (/^\s*(?:export\s+)?(?:async\s+)?function\b/.test(codeLines[i])) {
          scopeStart = i;
          break;
        }
      }
      let scopeEnd = Math.min(codeLines.length, idx + 65);
      for (let i = idx + 1; i < scopeEnd; i++) {
        if (/^\s*(?:export\s+)?(?:async\s+)?function\b/.test(codeLines[i])) {
          scopeEnd = i;
          break;
        }
      }
      const scopeSlice = codeLines.slice(scopeStart, scopeEnd).join("\n");
      const afterSlice = codeLines.slice(idx + 1, scopeEnd).join("\n");
      const removeRe = new RegExp(`(?<![.\\w$])${escapedVar}\\.removeAttribute\\(\\s*["']aria-hidden["']\\s*\\)`);
      const inertRe = new RegExp(`(?<![.\\w$])${escapedVar}(?:\\.inert\\s*=\\s*true|\\.setAttribute\\(\\s*["']inert["'])`);
      if (removeRe.test(afterSlice) || inertRe.test(scopeSlice)) return;

      const focusableVars = new Set();
      const createRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[A-Za-z_$][\w$]*\.)?(?:createElement|el)\(\s*["'](?:button|input|select|textarea)["']/g;
      for (const cm of scopeSlice.matchAll(createRe)) focusableVars.add(cm[1]);

      if (focusableVars.size > 0) {
        const wrapperRe = /(?<![.\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.(?:append|appendChild)\(([^)]*)\)/g;
        for (const wm of scopeSlice.matchAll(wrapperRe)) {
          const target = wm[1];
          const args = wm[2];
          const touchesFocusable = [...focusableVars].some((v) => new RegExp(`\\b${v}\\b`).test(args));
          if (touchesFocusable && target !== containerVar) focusableVars.add(target);
        }
      }

      const appendRe = new RegExp(`(?<![.\\w$])${escapedVar}\\.(?:append|appendChild)\\(([^)]*)\\)`, "g");
      for (const am of scopeSlice.matchAll(appendRe)) {
        const args = am[1];
        const inlineFocusable = /(?:createElement|el)\(\s*["'](?:button|input|select|textarea)["']/.test(args);
        const varFocusable = [...focusableVars].some((v) => new RegExp(`\\b${v}\\b`).test(args));
        if (inlineFocusable || varFocusable) {
          violations.push(
            `${file}:${idx + 1}: focusable control appended into "${containerVar}" with aria-hidden="true" (WCAG aria-hidden-focus); put aria-hidden on text child only`,
          );
          break;
        }
      }
    });
  }

  return violations;
}

export function runRepoHygiene(repo = defaultRepo) {
  const tracked = execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const violations = [...checkTrackedPaths(tracked), ...checkRoster(tracked)];

  for (const file of tracked) {
    if (file.endsWith(".sim.ts")) {
      violations.push(...checkSimDeterminism(file, readFileSync(path.join(repo, file), "utf8")));
    }
    if (file.startsWith("extension/src/background/") && /\.(?:ts|tsx|mts|js|mjs)$/.test(file) && !file.endsWith(".sim.ts")) {
      violations.push(...checkBackgroundFetchCloning(file, readFileSync(path.join(repo, file), "utf8")));
    }
    if (PAGE_CODE_RE.test(file)) violations.push(...checkInsecurePageApis(file, readFileSync(path.join(repo, file), "utf8")));
    if (file.startsWith("scripts/acceptance/real-path/") && file.endsWith(".mts")) {
      violations.push(...checkAcceptanceReadiness(file, readFileSync(path.join(repo, file), "utf8")));
    }
    if (ARIA_UI_FILE_RE.test(file) && !file.endsWith(".sim.ts")) {
      violations.push(...checkAriaHiddenFocus(file, readFileSync(path.join(repo, file), "utf8")));
    }
  }

  const manifest = JSON.parse(readFileSync(path.join(repo, "extension/manifest.json"), "utf8"));
  const sandboxOffline = readFileSync(path.join(repo, "extension/src/sidepanel/sandbox-offline.ts"), "utf8");
  violations.push(...checkManifestSecurity(manifest, sandboxOffline));
  return { trackedCount: tracked.length, violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { trackedCount, violations } = runRepoHygiene(defaultRepo);
  if (violations.length) {
    console.error(`check:hygiene failed (${violations.length}):\n  ${violations.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`check:hygiene ok (${trackedCount} tracked files).`);
}
