import assert from "node:assert/strict";
import { test } from "node:test";
import { tabFileKind } from "./tab-icon.js";

test("detects common file kinds from URL pathnames and PDF viewer paths", () => {
  assert.equal(tabFileKind("https://example.edu/papers/jensen-1976.pdf"), "pdf");
  assert.equal(tabFileKind("https://example.edu/papers/jensen-1976.PDF?download=1#page=3"), "pdf");
  assert.equal(tabFileKind("https://example.org/pdf/2503.18813"), "pdf");
  assert.equal(tabFileKind("https://example.com/files/budget.xlsx"), "sheet");
  assert.equal(tabFileKind("https://example.com/files/export.csv"), "sheet");
  assert.equal(tabFileKind("https://example.com/files/proposal.docx"), "doc");
  assert.equal(tabFileKind("https://example.com/files/deck.pptx"), "slide");
  assert.equal(tabFileKind("https://example.com/media/chart.png"), "image");
  assert.equal(tabFileKind("https://example.com/media/demo.mp4"), "video");
  assert.equal(tabFileKind("https://example.com/media/clip.mp3"), "audio");
  assert.equal(tabFileKind("https://example.com/release/app.zip"), "archive");
  assert.equal(tabFileKind("https://example.com/data/schema.json"), "code");
  assert.equal(tabFileKind("https://example.com/docs/README.md"), "code");
});

test("detects file kind from title when server serves file from extensionless URL", () => {
  assert.equal(tabFileKind("https://example.edu/download?id=942", "jensen-1976.pdf"), "pdf");
  assert.equal(tabFileKind("https://example.com/blob/123", "sales-q4.xlsx"), "sheet");
});

test("returns null for ordinary web pages so they use website logos", () => {
  assert.equal(tabFileKind("https://example.com/"), null);
  assert.equal(tabFileKind("https://example.com/app/b2ed4c1267be6488", "Gemini"), null);
  assert.equal(tabFileKind("https://example.com/article.html", "论文笔记页"), null);
  assert.equal(tabFileKind("https://example.com/docs/intro", "Introduction"), null);
});
