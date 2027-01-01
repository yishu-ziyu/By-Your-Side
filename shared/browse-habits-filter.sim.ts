import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowseDay } from "./browse-habits.js";
import { filterBrowsingDays, parseBrowseLogLine } from "./browse-habits-filter.js";

test("parseBrowseLogLine extracts host, targetHost, labels with corner quotes and auth noise", () => {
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
  assert.equal(click.targetHost, "docs.acme.dev");

  const nextBtn = parseBrowseLogLine("09:16 在 docs.acme.dev 点「下一步」");
  assert.equal(nextBtn.authNoise, false);

  const quotedInput = parseBrowseLogLine("09:17 在 docs.acme.dev 的「搜索「文档」」输入并回车「install」");
  assert.equal(quotedInput.kind, "input");
  assert.equal(quotedInput.host, "docs.acme.dev");
});

test("filterBrowsingDays drops pure one-off visits, login-only traffic and unrecognized noise lines", () => {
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

test("filterBrowsingDays keeps cross-project follow-up hosts reached by clicks from eligible hosts", () => {
  const days: BrowseDay[] = [
    {
      day: "2026-12-28",
      hosts: ["github.com", "vitejs.dev", "noise-1.example"],
      lines: [
        "10:00 打开 github.com/vitejs/vite 「vite」",
        "10:01 在 github.com 点「Docs」 → vitejs.dev/guide",
        "10:02 打开 vitejs.dev/guide 「Vite Docs」",
        "10:03 在 vitejs.dev 的「Search」输入并回车「install」",
        "10:05 打开 noise-1.example/a 「一次性页面」",
        "malformed unmatched line should be dropped",
      ],
    },
    {
      day: "2026-12-29",
      hosts: ["github.com", "tailwindcss.com", "noise-2.example"],
      lines: [
        "11:00 打开 github.com/tailwindlabs/tailwindcss 「tailwindcss」",
        "11:01 在 github.com 点「Docs」 → tailwindcss.com/docs",
        "11:02 打开 tailwindcss.com/docs 「Tailwind Docs」",
        "11:03 在 tailwindcss.com 的「Search」输入并回车「install」",
        "11:09 打开 noise-2.example/b 「另一条噪音」",
      ],
    },
  ];
  const filtered = filterBrowsingDays(days);
  assert.equal(filtered.reason, "eligible");
  assert.equal(filtered.keptLines, 8);
  assert.equal(filtered.droppedLines, 3);
  const serialized = JSON.stringify(filtered.days);
  assert.ok(serialized.includes("vitejs.dev"));
  assert.ok(serialized.includes("tailwindcss.com"));
  assert.ok(!serialized.includes("noise-1.example"));
  assert.ok(!serialized.includes("noise-2.example"));
  assert.ok(!serialized.includes("malformed unmatched line"));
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
