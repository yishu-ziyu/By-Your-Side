import assert from "node:assert/strict";
import test from "node:test";
import { racePointLanes, type PointLane } from "./point-race.js";

const OK = "@@say\n好\n@@end";

function lane(waitMs: number, afterMs: number, text: string | null | Error, seen: { started: number; aborted: number }): PointLane {
  return { waitMs, run: (signal, onText) => new Promise((resolve, reject) => {
    seen.started += 1;
    const timer = setTimeout(() => { if (text instanceof Error) reject(text); else { if (text) onText(text); resolve(text); } }, afterMs);
    signal.addEventListener("abort", () => { clearTimeout(timer); seen.aborted += 1; reject(new Error("aborted")); }, { once: true });
  }) };
}

const seen = () => ({ started: 0, aborted: 0 });
const hooks = () => { const log: string[] = []; return { log, onText: (t: string) => { log.push(t); }, onRestart: () => { log.push("restart"); }, onJoin: () => { log.push("join"); } }; };

test("a slow first model is never hung up on; it still wins when it answers first", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = seen(), b = seen(), h = hooks();
  const race = racePointLanes([lane(0, 60, OK, a), lane(20, 500, OK, b)], new AbortController().signal, h);
  t.mock.timers.tick(20);
  assert.equal(b.started, 1);
  t.mock.timers.tick(40);
  assert.equal(await race, OK);
  assert.deepEqual([a.started, b.started, b.aborted], [1, 1, 1]);
  assert.deepEqual(h.log.slice(0, 2), ["join", OK]);
});

test("a quick first model leaves the others unasked", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const b = seen(), h = hooks();
  const race = racePointLanes([lane(0, 5, OK, seen()), lane(40, 5, OK, b)], new AbortController().signal, h);
  t.mock.timers.tick(5);
  await race;
  t.mock.timers.tick(60);
  assert.equal(b.started, 0);
});

test("a model that needs the picture hands over at once and shows nothing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = hooks(), backup = seen();
  const race = racePointLanes([lane(0, 5, "@@look\n@@end", seen()), lane(5_000, 5, OK, backup)], new AbortController().signal, h);
  t.mock.timers.tick(5);
  assert.equal(backup.started, 1);
  t.mock.timers.tick(5);
  assert.equal(await race, OK);
  assert.ok(!h.log.some(line => line.includes("look")));
});

test("a failed model does not fail the request while another can answer", async () => {
  assert.equal(await racePointLanes([lane(0, 5, new Error("down"), seen()), lane(5_000, 5, OK, seen())], new AbortController().signal, hooks()), OK);
  await assert.rejects(racePointLanes([lane(0, 5, new Error("down"), seen())], new AbortController().signal, hooks()), /down/);
});

test("a reply that breaks off is taken back before the next model writes", async () => {
  const h = hooks();
  const broken: PointLane = { waitMs: 0, run: async (_signal, onText) => { onText("@@say\n写了一"); return null; } };
  assert.equal(await racePointLanes([broken, lane(5_000, 5, OK, seen())], new AbortController().signal, h), OK);
  assert.ok(h.log.indexOf("restart") > 0 && h.log.indexOf("restart") < h.log.indexOf(OK));
});

test("stopping aborts every model that is still running", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = seen(), b = seen(), stop = new AbortController();
  const run = racePointLanes([lane(0, 5_000, OK, a), lane(10, 5_000, OK, b)], stop.signal, hooks());
  t.mock.timers.tick(10);
  stop.abort(new Error("stopped"));
  await assert.rejects(run, /stopped/);
  assert.deepEqual([a.aborted, b.aborted], [1, 1]);
});
