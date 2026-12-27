import assert from "node:assert/strict";
import { test } from "node:test";
import { animateSentBubble } from "./sent-bubble.js";

class Motion {
  constructor(readonly animationName: string, readonly finished: Promise<void>) {}
}

test("发送的入场标记只保留到这次动画结束或取消，首帧之前取消也不重播", async t => {
  let reduce = false;
  for (const [key, value] of Object.entries({
    document: { hidden: false },
    matchMedia: () => ({ matches: reduce }),
    CSSAnimation: Motion,
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (before) Object.defineProperty(globalThis, key, before); else Reflect.deleteProperty(globalThis, key); });
  }
  const classes = new Set<string>();
  let fades = 0;
  const pane = { animate: () => { fades++; } } as unknown as HTMLElement;
  const play = (...effects: Motion[]) => animateSentBubble({
    classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
    getAnimations: () => effects,
  } as unknown as HTMLElement, pane);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));

  play();
  await settle();
  assert.equal(classes.size, 0);
  let cancel!: () => void;
  const sheen = new Promise<void>((_, reject) => { cancel = reject; });
  play(new Motion("sentRise", Promise.resolve()), new Motion("sentSheen", sheen), new Motion("other", new Promise(() => {})));
  await settle();
  assert.equal(classes.has("just-sent"), true);
  cancel();
  await settle();
  assert.equal(classes.size, 0);
  assert.equal(fades, 2);

  reduce = true;
  play();
  assert.equal(classes.size, 0);
  assert.equal(fades, 2);
});
