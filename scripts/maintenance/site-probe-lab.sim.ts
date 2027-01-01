import assert from "node:assert/strict";
import { test } from "node:test";
import { compressionPct, countViewItems, formatRepairBrief, sanitizeCapturedHtml } from "./site-probe-lab.mts";

test("sanitizeCapturedHtml strips scripts, styles, inline handlers and credentials", () => {
  const dirty = '<div onclick="evil()"><script>alert(1)</script><style>body{}</style><p>Contact alice@example.com with Bearer sk-12345678901234567890123456</p></div>';
  const clean = sanitizeCapturedHtml(dirty);
  assert.ok(!clean.includes("<script"));
  assert.ok(!clean.includes("<style"));
  assert.ok(!clean.includes("onclick"));
  assert.ok(!clean.includes("alice@example.com"));
  assert.ok(!clean.includes("sk-12345678901234567890123456"));
  assert.ok(clean.includes("[redacted-email]"));
});

test("compressionPct, countViewItems and formatRepairBrief report drift clearly", () => {
  assert.equal(compressionPct(1000, 150), 85);
  assert.equal(compressionPct(0, 0), 0);
  assert.equal(countViewItems({ kind: "x", url: "https://x.com/i/history", posts: [{ text: "a" }, { text: "b" }] }), 2);

  const brief = formatRepairBrief("x", [{
    id: "x-history-bookmarks",
    site: "x",
    label: "X 书签",
    url: "https://x.com/i/history",
    ok: false,
    routeActual: null,
    routeExpected: "bookmarks",
    indexableActual: false,
    itemCount: 0,
    rawChars: 2400,
    previewChars: 0,
    reductionPct: 100,
    probeBytes: 9100,
    failures: ["路由不匹配：期望 bookmarks，实际 null"],
    preview: "",
  }]);
  assert.match(brief, /npm run site:lab -- eval --site x/);
  assert.match(brief, /路由不匹配/);
});
