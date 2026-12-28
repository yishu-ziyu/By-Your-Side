import assert from "node:assert/strict";
import test from "node:test";
import { probeYouTube } from "./youtube.js";
import { probeXThread } from "./probes.js";

test("视频翻页先排除已读条目，再取下一批", () => {
  const ids = Array.from({ length: 32 }, (_, i) => String(i).padStart(11, "0"));
  const location = new URL("https://www.youtube.com/results");
  const cards = ids.map(id => ({
    getClientRects: () => [{}], closest: () => null, querySelectorAll: () => [],
    querySelector: (selector: string) => selector.startsWith("a#video-title") ? { title: id, href: location.origin + "/watch?v=" + id } : null,
  }));
  Object.assign(globalThis, { location, document: { querySelectorAll: () => cards, querySelector: () => null } });
  const result = probeYouTube("read", ids.slice(0,30));
  assert.deepEqual(result?.kind === "videos" && result.videos.map(item => item.id), ids.slice(30));
  assert.deepEqual(probeYouTube("read", ids), {kind:"videos", url:location.href, videos:[]});
});

test("长帖超过采集上限时保留未读完标志", () => {
  const text = { nodeType: 3, textContent: "字".repeat(20_001) };
  const article = { closest: () => null, querySelector: () => null, querySelectorAll: (s: string) => s.includes("tweetText") ? [text] : [] };
  const scope = { querySelector: () => null, querySelectorAll: () => [article] };
  Object.assign(globalThis, { location: new URL("https://x.com/home"), Node: {TEXT_NODE:3, ELEMENT_NODE:1}, document: { querySelector: () => scope } });
  const tweet = probeXThread("read")?.tweets[0];
  assert.equal(tweet?.text.length, 20_000);
  assert.equal(tweet?.needsExpansion, true);
});
