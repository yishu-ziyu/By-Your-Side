import { sceneRuntime, nextWake, type SceneEvent } from "./scene.js";
import type { Choice } from "../../shared/thought.js";

type Start = { program: string; prior: Record<string, Choice>; width: number };
let player: Awaited<ReturnType<typeof sceneRuntime>> | undefined;
let alarm: ReturnType<typeof setTimeout> | undefined;
let pending: number | undefined;
let born = 0;
let stopped = false;
let pulses = 0;
const tell = (data: unknown) => globalThis.postMessage(data);

function stop() {
  if (stopped) return;
  stopped = true;
  clearTimeout(alarm);
  tell({ kind: "error" });
  player?.dispose();
}

function step(e: SceneEvent) {
  if (!player || stopped) return;
  clearTimeout(alarm);
  if (e.type !== "timer") pulses = 0;
  try {
    const scene = player.update({ ...e, time: Math.floor(performance.now() - born) });
    tell({ kind: "scene", scene, action: ["input", "click", "down", "move", "up"].includes(e.type) });
    pending = nextWake(pending, scene.after, e.type);
    if (pending && ++pulses <= 500) alarm = setTimeout(() => step({ type: "timer", width: e.width }), pending);
  } catch {
    stop();
  }
}

self.onmessage = async (event: MessageEvent<Start | SceneEvent>) => {
  const data = event.data;
  if (stopped) return;
  if ("program" in data) {
    if (player) return;
    try {
      player = await sceneRuntime(data.program, data.prior);
      born = performance.now();
      step({ type: "init", width: data.width });
    } catch {
      stop();
    }
  } else step(data);
};
