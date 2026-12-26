import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { connectorFileViolations, dependencyViolations } from "./check-boundaries.mjs";
import { commentPolicyError, commentViolations } from "./comments.mjs";
import { checkContrastTokens, compareStyleBaseline, countCss, countEmoji, countHtmlEmoji } from "./check-style-tokens.mjs";
import { scanMotionSource, verifyMotionTokenDefinitions } from "./check-motion-tokens.mjs";
import {
  checkAcceptanceReadiness,
  checkAriaHiddenFocus,
  checkBackgroundFetchCloning,
  checkInsecurePageApis,
  checkManifestSecurity,
  checkSimDeterminism,
  checkTrackedPaths,
} from "./check-repo-hygiene.mjs";
import { DEFAULT_SIM_GLOBS, buildSimNodeArgs } from "./run-sim.mjs";
import { GROUPS } from "./run-checks.mjs";
import { checkRoster } from "../acceptance/promises.mjs";

describe("check-boundaries: 5 extension surfaces and single-file zero-dep connector", () => {
  it("allows shared contracts and privileged ProviderAuth imports while blocking cross-surface and content leaks", async () => {
    assert.deepEqual(
      await dependencyViolations(
        "extension/src/settings/main.ts",
        'import { mountReadingSettings } from "../shared/reading-settings.js";\nimport { INPROC_CONFIG_KEY } from "../inproc/shared.js";\nexport const x = [mountReadingSettings, INPROC_CONFIG_KEY];',
      ),
      [],
    );
    assert.deepEqual(
      await dependencyViolations(
        "extension/src/inproc/main.ts",
        'import { startHostCore } from "@sideagent/agent/browser-core";\nexport const h = startHostCore;',
      ),
      [],
    );

    const settingsToSidepanel = await dependencyViolations(
      "extension/src/settings/main.ts",
      'import { OPEN_THREADS_KEY } from "../sidepanel/open-threads.js";\nexport const k = OPEN_THREADS_KEY;',
    );
    assert.equal(settingsToSidepanel.length, 1);
    assert.match(settingsToSidepanel[0]!, /extension surfaces communicate through relay\/contracts/);

    const contentToInproc = await dependencyViolations(
      "extension/src/content/ask.ts",
      'import { INPROC_CREDENTIAL_PREFIX } from "../inproc/shared.js";\nexport const p = INPROC_CREDENTIAL_PREFIX;',
    );
    assert.equal(contentToInproc.length, 1);

    const contentToSettings = await dependencyViolations(
      "extension/src/content/cursor.ts",
      'import { renderSettings } from "../settings/view.js";\nexport const r = renderSettings;',
    );
    assert.equal(contentToSettings.length, 1);

    const inprocToBackground = await dependencyViolations(
      "extension/src/inproc/browser-host.ts",
      'import { Uplink } from "../background/uplink.js";\nexport const u = Uplink;',
    );
    assert.equal(inprocToBackground.length, 1);
  });

  it("enforces single-file zero-dependency connector and handles special filenames", async () => {
    assert.deepEqual(
      await dependencyViolations(
        "connector/bys-connector.mjs",
        'import net from "node:net";\nimport fs from "node:fs";\nexport const ok = [net, fs];',
      ),
      [],
    );
    assert.deepEqual(
      connectorFileViolations(["connector/bys-connector.mjs", "connector/bys-connector.v2-rc.1.sim.ts", "connector/types.d.ts"]),
      [],
    );

    const thirdPartyDep = await dependencyViolations(
      "connector/bys-connector.mjs",
      'import WebSocket from "ws";\nexport const w = WebSocket;',
    );
    assert.equal(thirdPartyDep.length, 1);
    assert.match(thirdPartyDep[0]!, /zero-dependency/);

    const relativeDep = await dependencyViolations(
      "connector/bys-connector.mjs",
      'import { CONNECTOR_ENABLED_KEY } from "../shared/connector.js";\nexport const c = CONNECTOR_ENABLED_KEY;',
    );
    assert.equal(relativeDep.length, 1);

    const extraFile = connectorFileViolations(["connector/bys-connector.mjs", "connector/helper.mjs"]);
    assert.equal(extraFile.length, 1);
  });
});

describe("comments: WHY/SAFETY rationale, history/ID ban, and exemptions", () => {
  it("accepts concrete WHY, directive exemptions, prerelease/CalVer versions, license headers, and narrow SAFETY helpers", () => {
    assert.equal(commentPolicyError("// WHY: Chrome 156 drops targetAddressSpace when cloning Request."), null);
    assert.equal(commentPolicyError("// WHY: hardcode-ok 2025财年 and v2026.12.21-rc.1 are fiscal/version tokens, not dates."), null);
    assert.equal(commentPolicyError("/* SPDX-License-Identifier: MIT */"), null);
    assert.equal(commentPolicyError('/// <reference types="chrome" />'), null);

    const typedSafety = [
      "function asInput(el: Element): HTMLInputElement {",
      "  // SAFETY: caller verified el.tagName === 'INPUT' before narrowing DOM node.",
      "  return el as HTMLInputElement;",
      "}",
    ].join("\n");
    assert.deepEqual(commentViolations("extension/src/content/dom.ts", typedSafety), []);
  });

  it("rejects ordinary comments, empty rationales, dates, ticket/PR IDs, and SAFETY on unvalidated external input", () => {
    assert.match(commentPolicyError("// increment counter") ?? "", /missing WHY: or SAFETY:/);
    assert.match(commentPolicyError("// WHY:   ") ?? "", /concrete non-obvious constraint/);
    assert.match(commentPolicyError("// WHY: copy-ok") ?? "", /concrete non-obvious constraint/);
    assert.match(commentPolicyError("// WHY: workaround added on 2026-12-21 for layout bug") ?? "", /dates/);
    assert.match(commentPolicyError("// WHY: temporary patch for BYS-140") ?? "", /ticket, issue, or PR/);
    assert.match(commentPolicyError("// WHY: see PR #92 for details") ?? "", /ticket, issue, or PR/);

    const badExternalSafety = "const msg = JSON.parse(raw) as ServerMessage; // SAFETY: trust wire payload from socket";
    const externalViolations = commentViolations("extension/src/background/uplink.ts", badExternalSafety);
    assert.equal(externalViolations.length, 1);
    assert.match(externalViolations[0]!.error, /validation functions/);

    const multilineBlockExternalSafety = [
      "function parseLine(raw: string): Record<string, unknown> {",
      "  /*",
      "   * SAFETY: assume diagnostic line is always a valid JSON record",
      "   */",
      "  let parsed: unknown;",
      "  parsed = JSON.parse(raw);",
      "  return parsed as Record<string, unknown>;",
      "}",
    ].join("\n");
    const blockViolations = commentViolations("shared/trace-sanitize.ts", multilineBlockExternalSafety);
    assert.equal(blockViolations.length, 1);
    assert.match(blockViolations[0]!.error, /validation functions/);

    const floatingSafety = "// SAFETY: global module banner with no type narrowing\nconst count = 1;\n";
    const floatingViolations = commentViolations("shared/count.ts", floatingSafety);
    assert.equal(floatingViolations.length, 1);
    assert.match(floatingViolations[0]!.error, /typed narrowing helper/);
  });
});

describe("check-style-tokens and check-motion-tokens: tight ratchets and exemptions", () => {
  it("counts CSS/TS/HTML tokens accurately, ignores HTML script/style blocks, and enforces bidirectional baseline ratchet", () => {
    assert.deepEqual(countCss(".card { font-size: var(--fs-read); border-radius: 999px; color: var(--text-primary); }"), {
      fontSize: 0,
      radius: 0,
      color: 0,
    });
    assert.deepEqual(countCss(".bad { font-size: 13px; border-radius: 6px; color: #ff00aa; }"), {
      fontSize: 1,
      radius: 1,
      color: 1,
    });
    assert.equal(countEmoji('const label = "保存"; // 🚀 ignored in comment'), 0);
    assert.equal(countEmoji('const label = "🚀 启动";'), 1);
    assert.equal(countHtmlEmoji("<div><script>const x = '🚀';</script><span>纯文字</span></div>"), 0);
    assert.equal(countHtmlEmoji("<button>✨ 生成</button>"), 1);

    const exact = compareStyleBaseline(
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 46, emoji: 0 } },
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 46, emoji: 0 } },
    );
    assert.deepEqual(exact, { worse: [], stale: [] });

    const slack = compareStyleBaseline(
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 46, emoji: 0 } },
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 54, emoji: 0 } },
    );
    assert.equal(slack.stale.length, 1);

    const regressed = compareStyleBaseline(
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 47, emoji: 0 } },
      { "extension/src/sidepanel/styles.css": { fontSize: 0, radius: 10, color: 46, emoji: 0 } },
    );
    assert.equal(regressed.worse.length, 1);

    assert.deepEqual(
      checkContrastTokens(":root { --wallpaper: #ffffff; --content-bg: #ffffff; --text-secondary: #222222; --text-tertiary: #595959; --text-quaternary: #666666; }"),
      [],
    );
    assert.equal(
      checkContrastTokens(":root { --wallpaper: #ffffff; --content-bg: #ffffff; --text-tertiary: #aaaaaa; }").length > 0,
      true,
    );
  });

  it("allows motion tokens and 0ms/0s reduced-motion resets while rejecting raw durations and curves in settings/sidepanel", () => {
    assert.deepEqual(
      scanMotionSource(
        "extension/src/settings/settings.css",
        ".btn { transition: transform var(--d-tap) var(--e-enter); }\n@media (prefers-reduced-motion: reduce) { .btn { transition-duration: 0ms; animation-duration: 0.0s; } }",
        true,
      ),
      [],
    );
    const bad = scanMotionSource(
      "extension/src/settings/settings.css",
      ".spin { animation: spin 900ms linear infinite; transition-timing-function: cubic-bezier(0.2, 0, 0, 1); }",
      true,
    );
    assert.equal(bad.length, 2);
    assert.equal(verifyMotionTokenDefinitions(":root {}", "").length > 0, true);
  });
});

describe("page code runs on plain http sites", () => {
  it("rejects secure-context-only APIs in page code and leaves other surfaces alone", () => {
    assert.equal(checkInsecurePageApis("extension/src/content/page-pick.ts", "const id = crypto.randomUUID();\nawait navigator.clipboard.writeText(id);").length, 2);
    assert.equal(checkInsecurePageApis("extension/src/shared/page-translation.ts", "const id = crypto.randomUUID();").length, 1);
    assert.deepEqual(checkInsecurePageApis("extension/src/content/page-pick.ts", 'const id = randomId(); const note = "crypto.randomUUID()";'), []);
    assert.deepEqual(checkInsecurePageApis("extension/src/sidepanel/main.ts", "const id = crypto.randomUUID();"), []);
  });
});

describe("browser case roster: one in, one out", () => {
  const dir = "scripts/acceptance/real-path";
  const promises = { "发送前要用户点头": ["send-confirm"], "停得下来": ["handoff"] };
  const listed = [`${dir}/send-confirm.mts`, `${dir}/handoff.mts`, `${dir}/harness.mts`];

  it("accepts listed cases and support files", () => {
    assert.deepEqual(checkRoster(listed, promises, 2), []);
  });

  it("rejects a case that guards no promise, a missing file, a duplicate and going over the cap", () => {
    assert.match(checkRoster([...listed, `${dir}/fix-typo-once.mts`], promises, 2).join(), /fix-typo-once\.mts: guards none/);
    assert.match(checkRoster(listed.slice(1), promises, 2).join(), /"send-confirm" has no file/);
    assert.match(checkRoster(listed, { ...promises, again: ["handoff"] }, 3).join(), /listed twice/);
    assert.match(checkRoster(listed, promises, 1).join(), /exceed the cap of 1/);
  });
});

describe("check-repo-hygiene: paths, sim seeds, background Request cloning, manifest CSP, and panel readiness", () => {
  it("accepts valid paths, special filenames, fixture media, prerelease versions, and documented exemptions", () => {
    assert.deepEqual(
      checkTrackedPaths([
        "DECISIONS.md",
        "extension/assets/demo/fill-a-form.v0.3.0-rc.1.png",
        "scripts/acceptance/fixtures/files/scan-page.png",
        "agent/src/context-fit.v2-beta.1.sim.ts",
        "extension/src/vendor/openui/foo.test.js",
      ]),
      [],
    );

    assert.deepEqual(
      checkSimDeterminism(
        "shared/rng.sim.ts",
        'const note = "Math.random() mentioned in string";\nconst r = Math.random(); // WHY: sim-random-ok verifying entropy fallback against CSPRNG',
      ),
      [],
    );

    assert.deepEqual(
      checkBackgroundFetchCloning(
        "extension/src/background/exec/fetch-url.ts",
        'const note = "new Request(existing)";\nreturn fetch(request.url, init);\nconst req = new Request(url); // WHY: request-clone-ok local Cache API lookup without targetAddressSpace',
      ),
      [],
    );

    const validManifest = {
      manifest_version: 3,
      version: "0.3.0-beta.2+20261222",
      permissions: ["tabs", "storage", "sidePanel", "offscreen"],
      optional_permissions: ["nativeMessaging"],
      content_security_policy: {
        sandbox: "sandbox allow-scripts; default-src 'none'; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'",
      },
      content_scripts: [{ matches: ["http://*/*", "https://*/*"], js: ["content-ask.js"] }],
    };
    assert.deepEqual(
      checkManifestSecurity(validManifest, 'for (const n of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Reflect.deleteProperty(window, n);'),
      [],
    );

    assert.deepEqual(
      checkAcceptanceReadiness(
        "scripts/acceptance/real-path/sample.mts",
        'const panel = await rp.openSidePanel();\nawait rp.click(panel, "#send-btn");',
      ),
      [],
    );
  });

  it("rejects docs/, stray screenshots, uncollected *.test.ts, misplaced *.sim.ts, unseeded Math.random, new Request, and CSP regressions", () => {
    const pathErrors = checkTrackedPaths([
      "docs/STATUS.md",
      "screenshot-final.png",
      "out/leak.mp4",
      "extension/test/foo.test.ts",
      "connector/orphan.sim.ts",
    ]);
    assert.equal(pathErrors.length, 5);

    const simErrors = checkSimDeterminism("agent/src/flaky.sim.ts", "const seed = Math.random();\n");
    assert.equal(simErrors.length, 1);

    const hidden = checkSimDeterminism("agent/src/flaky.sim.ts", 'const q = /["\'`]/g;\nconst id = `x-${Math.random()}-${{ a: 1 }.a}`;\nconst note = `Math.random() in ${"text"} only`;\nconst half = a / 2; const r = Math.random() / 2;\n');
    assert.deepEqual(hidden.map(line => Number(/:(\d+):/.exec(line)?.[1])), [2, 4]);
    const slashes = checkSimDeterminism("agent/src/flaky.sim.ts", 'if (ok(s.trim())) /["]/.test(s); Math.random();\nif (ok) /["]/.test(s); say("Math.random()");\ni++ / Math.random() / 2;\n');
    assert.deepEqual(slashes.map(line => Number(/:(\d+):/.exec(line)?.[1])), [1, 3]);
    assert.equal(checkInsecurePageApis("extension/src/content/a.ts", "const id = `x-${crypto.randomUUID()}`;\n").length, 1);

    const cloneErrors = checkBackgroundFetchCloning(
      "extension/src/background/exec/bad.ts",
      "const cloned = new Request(existing, { headers });\n",
    );
    assert.equal(cloneErrors.length, 1);

    const badManifest = {
      manifest_version: 3,
      version: "not-a-semver",
      permissions: ["tabs", "nativeMessaging"],
      optional_permissions: [],
      content_security_policy: { sandbox: "sandbox allow-scripts; default-src 'none'" },
      content_scripts: [{ matches: ["<all_urls>"] }],
    };
    const manifestErrors = checkManifestSecurity(badManifest, "export function removeWebRtc() {}");
    assert.equal(manifestErrors.length >= 6, true);

    const readinessErrors = checkAcceptanceReadiness(
      "scripts/acceptance/real-path/broken-startup.mts",
      'await cdp.send("Target.createTarget", { url: `chrome-extension://${id}/sidepanel.html` });\nawait until(() => rp.evaluate(panel, `document.querySelector("#send-btn")?.disabled === false`), 60_000, "ready");',
    );
    assert.equal(readinessErrors.length, 1);
  });

  it("enforces WCAG aria-hidden-focus across HTML templates and DOM builders while honoring guards and exemptions", () => {
    assert.deepEqual(
      checkAriaHiddenFocus(
        "extension/src/settings/feedback.ts",
        [
          "export function renderToast(liveRegion?: HTMLElement, hasControls = false) {",
          '  const note = document.createElement("div");',
          '  if (liveRegion && !hasControls) note.setAttribute("aria-hidden", "true");',
          '  const textEl = document.createElement("span");',
          '  if (liveRegion && hasControls) textEl.setAttribute("aria-hidden", "true");',
          '  const btn = document.createElement("button");',
          "  note.append(textEl, btn);",
          "}",
        ].join("\n"),
      ),
      [],
    );

    assert.deepEqual(
      checkAriaHiddenFocus(
        "extension/src/content/ask.ts",
        'const html = `<button class="act"><span class="icon" aria-hidden="true"></span><span>解释</span></button>`;',
      ),
      [],
    );

    assert.deepEqual(
      checkAriaHiddenFocus(
        "extension/settings.html",
        '<div aria-hidden="true"><!-- WHY: aria-hidden-ok inert offscreen measurement template --><button disabled>measure</button></div>',
      ),
      [],
    );

    assert.deepEqual(
      checkAriaHiddenFocus(
        "extension/src/content/edge-tab.ts",
        [
          "function mount() {",
          "  function build() { const el = document.createElement('div'); const b = document.createElement('button'); el.append(b); return { el }; }",
          "  function fadeOut(item: { el: HTMLElement }) { item.el.setAttribute('aria-hidden', 'true'); item.el.inert = true; }",
          "  return { build, fadeOut };",
          "}",
        ].join("\n"),
      ),
      [],
    );

    const domBug = checkAriaHiddenFocus(
      "extension/src/settings/feedback.ts",
      [
        "export function brokenToast(liveRegion?: HTMLElement) {",
        '  const note = document.createElement("div");',
        '  if (liveRegion) note.setAttribute("aria-hidden", "true");',
        '  const actions = document.createElement("div");',
        '  const btn = document.createElement("button");',
        "  actions.append(btn);",
        "  note.append(actions);",
        "}",
      ].join("\n"),
    );
    assert.equal(domBug.length, 1);
    assert.match(domBug[0]!, /aria-hidden-focus/);

    const htmlBug = checkAriaHiddenFocus(
      "extension/src/sidepanel/card.ts",
      'const tpl = `<div class="banner" aria-hidden="true"><span>提示</span><button type="button">重试</button></div>`;',
    );
    assert.equal(htmlBug.length, 1);
    assert.match(htmlBug[0]!, /aria-hidden-focus/);
  });
});

describe("run-sim: targeted file and flag forwarding", () => {
  it("uses default workspace globs when no file targets are given and isolates targeted files with flags", () => {
    const full = buildSimNodeArgs([]);
    assert.deepEqual(full.slice(-DEFAULT_SIM_GLOBS.length), DEFAULT_SIM_GLOBS);
    assert.ok(full.includes("--test-force-exit"));
    assert.ok(full.some(flag => flag.endsWith("/good-tests.mjs")));
    assert.deepEqual(
      buildSimNodeArgs(["extension/src/settings/feedback.sim.ts"]),
      ["--import", "tsx", "--test", "--test-force-exit", "extension/src/settings/feedback.sim.ts"],
    );
    assert.deepEqual(
      buildSimNodeArgs(["extension/src/settings/feedback.sim.ts", "--test-name-pattern", "hover"]),
      ["--import", "tsx", "--test", "--test-force-exit", "--test-name-pattern", "hover", "extension/src/settings/feedback.sim.ts"],
    );
    assert.deepEqual(
      buildSimNodeArgs(["--test-name-pattern=url", "--", "shared/trace-sanitize.sim.ts"]),
      ["--import", "tsx", "--test", "--test-force-exit", "--test-name-pattern=url", "shared/trace-sanitize.sim.ts"],
    );
  });
});

describe("run-checks: checks run side by side", () => {
  it("leaves out no check:* script that package.json defines", () => {
    const { scripts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    const single = Object.keys(scripts).filter((name) => name.startsWith("check:") && !["check:all", "check:code", "check:ui"].includes(name));
    assert.deepEqual(single.filter((name) => !GROUPS.all.includes(name)), []);
    assert.deepEqual(GROUPS.code.filter((name) => !GROUPS.all.includes(name)), []);
  });
});
