import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildForeignObjectSvg,
  isSafeAssetUrl,
  isSafeXmlAttrName,
  isStandaloneSvg,
  parseSvgIntrinsicSize,
  resolveRenderSize,
  sanitizeCssText,
} from "./render-image-core.js";
import { bytesToBase64 } from "../../../shared/bytes.js";

test("isSafeAssetUrl permits only internal fragments and base64 raster data images", () => {
  assert.equal(isSafeAssetUrl("#grad-1"), true);
  assert.equal(isSafeAssetUrl("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(isSafeAssetUrl("data:image/jpeg;base64,/9j/4AAQ"), true);
  assert.equal(isSafeAssetUrl("https://evil.example/a.png"), false);
  assert.equal(isSafeAssetUrl("http://127.0.0.1:8080/x"), false);
  assert.equal(isSafeAssetUrl("javascript:alert(1)"), false);
  assert.equal(isSafeAssetUrl("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeAssetUrl("data:image/svg+xml,<svg onload=alert(1)>"), false);
});

test("sanitizeCssText strips @import, expressions, and external urls while preserving fragment and data-image urls", () => {
  const dirty = [
    "@import url('https://fonts.googleapis.com/css2?family=Inter');",
    ".a { background: url(https://evil.example/bg.png); }",
    ".b { fill: url(#shadow-grad); }",
    ".c { background-image: url('data:image/png;base64,AAAA'); }",
    ".d { width: expression(alert(1)); }",
  ].join("\n");
  const clean = sanitizeCssText(dirty);

  assert.equal(clean.includes("@import"), false);
  assert.equal(clean.includes("evil.example"), false);
  assert.equal(clean.includes("expression("), false);
  assert.equal(clean.includes("url(#shadow-grad)"), true);
  assert.equal(clean.includes("url('data:image/png;base64,AAAA')"), true);
});

test("isStandaloneSvg detects raw SVG with optional XML declaration and comments", () => {
  assert.equal(isStandaloneSvg('<svg viewBox="0 0 100 100"></svg>'), true);
  assert.equal(isStandaloneSvg('<?xml version="1.0"?><!-- note --><svg width="640" height="480"></svg>'), true);
  assert.equal(isStandaloneSvg("<div><svg></svg></div>"), false);
  assert.equal(isStandaloneSvg("<!doctype html><html><body>hi</body></html>"), false);
});

test("parseSvgIntrinsicSize extracts explicit dimensions or viewBox fallback", () => {
  assert.deepEqual(parseSvgIntrinsicSize({ width: "800px", height: "600" }), { width: 800, height: 600 });
  assert.deepEqual(parseSvgIntrinsicSize({ width: "100%", viewBox: "0 0 1080 1350" }), { width: 1080, height: 1350 });
  assert.deepEqual(parseSvgIntrinsicSize({ width: "500", viewBox: "0 0 1000 1200" }), { width: 500, height: 1200 });
});

test("resolveRenderSize validates bounds and scale limits", () => {
  assert.deepEqual(resolveRenderSize({}), { width: 1080, height: 1350, scale: 1, outputWidth: 1080, outputHeight: 1350 });
  assert.deepEqual(resolveRenderSize({ width: 1080, height: 1350, scale: 2 }), { width: 1080, height: 1350, scale: 2, outputWidth: 2160, outputHeight: 2700 });
  assert.throws(() => resolveRenderSize({ width: 10, height: 100 }), /范围/);
  assert.throws(() => resolveRenderSize({ width: 2400, height: 2400, scale: 2 }), /像素过大/);
  assert.throws(() => resolveRenderSize({ width: 500, height: 500, scale: 3 }), /scale/);
});

test("isSafeXmlAttrName rejects malformed HTML5 attribute names", () => {
  assert.equal(isSafeXmlAttrName("class"), true);
  assert.equal(isSafeXmlAttrName("data-card-id"), true);
  assert.equal(isSafeXmlAttrName("xlink:href"), true);
  assert.equal(isSafeXmlAttrName("@click"), false);
  assert.equal(isSafeXmlAttrName("123invalid"), false);
});

test("buildForeignObjectSvg and bytesToBase64 format output cleanly", () => {
  const svg = buildForeignObjectSvg('<html xmlns="http://www.w3.org/1999/xhtml"><body>Jensen &amp; Meckling</body></html>', 1080, 1350);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350"><foreignObject'));
  assert.equal(bytesToBase64(new Uint8Array([72, 105])), "SGk=");
});
