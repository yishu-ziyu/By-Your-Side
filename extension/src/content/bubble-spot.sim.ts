import assert from "node:assert/strict";
import test from "node:test";
import { pickSpot, type Spot } from "./bubble-spot.js";

const size = { width: 240, height: 40 };
const picked = { x: 100, y: 110, width: 190, height: 40 };
const next = { x: 100, y: 160, width: 190, height: 40 };
const below: Spot = { name: "below", x: 170, y: 160 };
const right: Spot = { name: "right", x: 300, y: 115 };

test("the input bar leaves the next field free to be pointed at", () => {
  assert.equal(pickSpot([below, right], size, picked, [next], "")?.name, "right");
  assert.equal(pickSpot([below, right], size, picked, [next], "below")?.name, "right");
});

test("with nothing to cover it keeps its place", () => {
  assert.equal(pickSpot([below, right], size, picked, [], "")?.name, "below");
  assert.equal(pickSpot([below, right], size, picked, [], "right")?.name, "right");
});

test("when every place covers a field, the far one is covered", () => {
  const far = { x: 100, y: 700, width: 900, height: 40 };
  assert.equal(pickSpot([below, { name: "corner", x: 600, y: 700 }], size, picked, [next, far], "")?.name, "corner");
  assert.equal(pickSpot([], size, picked, [next], ""), undefined);
});
