import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export function runRepoHygiene(repo = defaultRepo) {
  const tracked = execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const violations = [...checkTrackedPaths(tracked)];

  for (const file of tracked) {
    if (file.endsWith(".sim.ts")) {
      violations.push(...checkSimDeterminism(file, readFileSync(path.join(repo, file), "utf8")));
    }
    if (file.startsWith("extension/src/background/") && /\.(?:ts|tsx|mts|js|mjs)$/.test(file) && !file.endsWith(".sim.ts")) {
      violations.push(...checkBackgroundFetchCloning(file, readFileSync(path.join(repo, file), "utf8")));
    }
    if (file.startsWith("scripts/acceptance/real-path/") && file.endsWith(".mts")) {
      violations.push(...checkAcceptanceReadiness(file, readFileSync(path.join(repo, file), "utf8")));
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
