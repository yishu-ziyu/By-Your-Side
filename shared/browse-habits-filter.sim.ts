import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowseDay } from "./browse-habits.js";
import { filterBrowsingDays, parseBrowseLogLine } from "./browse-habits-filter.js";

test("parseBrowseLogLine extracts host, kind and normalized path shapes while tagging auth noise", () => {
  const visit = parseBrowseLogLine("09:10 打开 github.com/acme/repo/issues/42?tab=comments 「Issue #42」");
  assert.equal(visit.kind, "visit");
  assert.equal(visit.host, "github.com");
  assert.equal(visit.pathShape, "/acme/repo/issues/*?tab");
  assert.equal(visit.authNoise, false);

  const auth = parseBrowseLogLine("09:12 打开 auth.example.com/oauth/login 「Sign in」");
  assert.equal(auth.authNoise, true);

  const click = parseBrowseLogLine("09:15 在 github.com 点「Docs」 → docs.acme.dev/install");
  assert.equal(click.kind, "click");
  assert.equal(click.signature, "click:docs");
});

test("filterBrowsingDays drops pure one-off visits and login-only traffic with zero model work", () => {
  const days: BrowseDay[] = [
    {
      day: "2026-12-28",
      hosts: ["news.example", "auth.example", "random.example"],
      lines: [
        "08:00 打开 news.example/ 「首页」",
        "08:05 打开 auth.example/login 「登录」",
        "08:06 在 auth.example 点「登录」",
        "08:10 打开 random.example/post/1 「随便看看」",
      ],
    },
    {
      day: "2026-12-29",
      hosts: ["news.example", "other.example"],
      lines: [
        "09:00 打开 news.example/ 「首页」",
        "09:15 打开 other.example/about 「关于」",
      ],
    },
  ];
  const filtered = filterBrowsingDays(days);
  assert.equal(filtered.reason, "no_repeatable_signal");
  assert.deepEqual(filtered.days, []);
  assert.equal(filtered.droppedLines, 6);
});

test("filterBrowsingDays retains cross-day repeatable routines and co-occurring hosts while trimming unrelated noise", () => {
  const days: BrowseDay[] = [
    {
      day: "2026-12-28",
      hosts: ["github.com", "docs.acme.dev", "noise-1.example"],
      lines: [
        "10:00 打开 github.com/acme/alpha 「alpha」",
        "10:01 在 github.com 点「Docs」 → docs.acme.dev/alpha",
        "10:02 打开 docs.acme.dev/alpha 「Docs」",
        "10:05 打开 noise-1.example/a 「一次性页面」",
      ],
    },
    {
      day: "2026-12-29",
      hosts: ["github.com", "docs.acme.dev", "noise-2.example"],
      lines: [
        "11:00 打开 github.com/acme/beta 「beta」",
        "11:01 在 github.com 点「Docs」 → docs.acme.dev/beta",
        "11:02 打开 docs.acme.dev/beta 「Docs」",
        "11:09 打开 noise-2.example/b 「另一条噪音」",
      ],
    },
  ];
  const filtered = filterBrowsingDays(days);
  assert.equal(filtered.reason, "eligible");
  assert.deepEqual(filtered.eligibleHosts, ["docs.acme.dev", "github.com"]);
  assert.equal(filtered.keptLines, 6);
  assert.equal(filtered.droppedLines, 2);
  assert.ok(!JSON.stringify(filtered.days).includes("noise-1.example"));
  assert.ok(!JSON.stringify(filtered.days).includes("noise-2.example"));
});

test("filterBrowsingDays preserves a clear same-day interactive routine", () => {
  const days: BrowseDay[] = [
    {
      day: "2026-12-30",
      hosts: ["video.example", "noise.example"],
      lines: [
        "14:00 打开 video.example/v/1 「课程 1」",
        "14:01 在 video.example 点「AI 字幕」",
        "14:02 在 video.example 点「1.5x」",
        "14:20 打开 video.example/v/2 「课程 2」",
        "14:21 在 video.example 点「AI 字幕」",
        "14:30 打开 noise.example/x 「无关页面」",
      ],
    },
  ];
  const filtered = filterBrowsingDays(days);
  assert.equal(filtered.reason, "eligible");
  assert.deepEqual(filtered.eligibleHosts, ["video.example"]);
  assert.equal(filtered.keptLines, 5);
  assert.equal(filtered.droppedLines, 1);
});
