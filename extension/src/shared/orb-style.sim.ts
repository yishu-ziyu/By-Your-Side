import assert from "node:assert/strict";
import { test } from "node:test";
import { mountVoiceOrb } from "./orb-style.js";

test("a mounted orb that is not on screen neither plays nor draws, and starts again when shown", async () => {
  let shown: (entries: Array<{ isIntersecting: boolean }>) => void = () => {};
  let nextFrame: (() => void) | null = null;
  let draws = 0;
  const video = { paused: true, playbackRate: 1, addEventListener() {}, removeAttribute() {}, load() {}, async play() { video.paused = false; }, pause() { video.paused = true; }, requestVideoFrameCallback(run: () => void) { nextFrame = run; } };
  const frame = () => { if (video.paused) return; const run = nextFrame; nextFrame = null; run?.(); };
  const context = new Proxy({}, { get: (_, name) => name === "drawImage" ? () => { draws++; } : () => {}, set: () => true });
  Object.assign(globalThis, {
    devicePixelRatio: 1,
    window: { matchMedia: () => ({ matches: false }) },
    document: { createElement: () => video },
    requestAnimationFrame: () => assert.fail("drawing must follow the video, not the screen"),
    IntersectionObserver: class { constructor(run: typeof shown) { shown = run; } observe() {} disconnect() {} },
    chrome: { runtime: { getURL: (path: string) => path }, storage: { local: { get: async () => ({}) }, onChanged: { addListener() {}, removeListener() {} } } },
  });
  const dispose = mountVoiceOrb({ dataset: {}, getContext: () => context } as unknown as HTMLCanvasElement, 26, () => "idle");
  await new Promise(done => setTimeout(done, 0));

  shown([{ isIntersecting: false }]);
  frame();
  assert.equal(draws, 0);

  shown([{ isIntersecting: true }]);
  frame();
  frame();
  assert.equal(draws, 2);

  shown([{ isIntersecting: true }, { isIntersecting: false }]);
  frame();
  assert.equal(draws, 2);
  dispose();
});
