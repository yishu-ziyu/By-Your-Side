import assert from "node:assert/strict";
import { test } from "node:test";
import * as savedTools from "./saved-tools.js";

test("SavedTool distinguishes article page tools from video caption tools and preserves legacy records", () => {
  const describe = (savedTools as Record<string, unknown>).describeSavedToolCapabilities as
    | ((tool: Pick<savedTools.SavedTool, "html" | "canSeek"> & { pageSurface?: "captions" | "page"; canJump?: boolean }, style?: "form" | "menu") => string)
    | undefined;
  const infer = (savedTools as Record<string, unknown>).inferSavedToolCapabilities as
    | ((html: string, surface?: "captions" | "page") => { pageSurface: "captions" | "page"; canJump: boolean })
    | undefined;

  assert.equal(typeof describe, "function", "应导出 describeSavedToolCapabilities");
  assert.equal(typeof infer, "function", "应导出 inferSavedToolCapabilities");

  const articleReadHtml = "<script>bys.page.read().then(console.log)</script>";
  const articleJumpHtml = "<script>bys.page.read().then(() => bys.page.jump(0))</script>";
  const captionReadHtml = "<script>bys.page.captions().then(console.log)</script>";
  const captionSeekHtml = "<script>bys.page.captions().then(() => bys.page.seek(12))</script>";

  assert.deepEqual(infer!(articleReadHtml), { pageSurface: "page", canJump: false });
  assert.deepEqual(infer!(articleJumpHtml), { pageSurface: "page", canJump: true });
  assert.deepEqual(infer!(captionReadHtml), { pageSurface: "captions", canJump: false });
  assert.deepEqual(infer!(captionSeekHtml), { pageSurface: "captions", canJump: true });

  assert.equal(describe!({ html: articleReadHtml, canSeek: false }, "form"), "读当前页面的文字");
  assert.equal(describe!({ html: articleReadHtml, canSeek: false }, "menu"), "读当前页面的文字");
  assert.equal(describe!({ html: articleJumpHtml, canSeek: true }, "form"), "读当前页面的文字；你点一节时跳到那一节");
  assert.equal(describe!({ html: articleJumpHtml, canSeek: false }, "form"), "读当前页面的文字；你点一节时跳到那一节");
  assert.equal(describe!({ html: articleJumpHtml, canSeek: false, pageSurface: "page", canJump: true }, "menu"), "读当前页面的文字，你点一节时跳到那一节");
  assert.equal(describe!({ html: captionReadHtml, canSeek: false }, "form"), "读当前视频的字幕");
  assert.equal(describe!({ html: captionSeekHtml, canSeek: true }, "form"), "读当前视频的字幕；你点一句时让视频跳转");
  assert.equal(describe!({ html: captionSeekHtml, canSeek: true }, "menu"), "读当前视频的字幕，点一句让视频跳转");
  assert.equal(describe!({ html: "<div>ok</div>", canSeek: true }, "form"), "读当前视频的字幕；你点一句时让视频跳转");
  assert.equal(describe!({ html: captionSeekHtml, canSeek: true, pageSurface: "captions", canJump: false }, "form"), "读当前视频的字幕");
  assert.equal(describe!({ html: articleReadHtml, canSeek: true, pageSurface: "page", canJump: false }, "form"), "读当前页面的文字");

  const sanitized = savedTools.sanitizeSavedTools([
    { id: "a1", name: "目录导航", site: "https://example.com", html: articleJumpHtml, canSeek: true },
    { id: "a2", name: "正文提取", site: "https://example.com", html: articleReadHtml, canSeek: false },
    { id: "v1", name: "字幕搜索", site: "https://example.com", html: captionSeekHtml, canSeek: true },
    { id: "v2", name: "旧字幕工具", site: "https://example.com", html: "<div>legacy</div>", canSeek: true },
    { id: "p1", name: "显式文章工具", site: "https://example.com", html: "<div>explicit</div>", canSeek: false, pageSurface: "page", canJump: false },
    { id: "p2", name: "显式禁跳工具", site: "https://example.com", html: articleJumpHtml, canSeek: true, pageSurface: "page", canJump: false },
  ]) as Array<savedTools.SavedTool & { pageSurface?: "captions" | "page"; canJump?: boolean }>;

  assert.equal(sanitized[0]?.pageSurface, "page");
  assert.equal(sanitized[0]?.canJump, true);
  assert.equal(sanitized[1]?.pageSurface, "page");
  assert.equal(sanitized[1]?.canJump, false);
  assert.equal(sanitized[2]?.pageSurface, "captions");
  assert.equal(sanitized[2]?.canJump, true);
  assert.equal(sanitized[3]?.pageSurface, "captions");
  assert.equal(sanitized[3]?.canJump, true);
  assert.equal(sanitized[4]?.pageSurface, "page");
  assert.equal(sanitized[4]?.canJump, false);
  assert.equal(sanitized[5]?.pageSurface, "page");
  assert.equal(sanitized[5]?.canJump, false);
});
