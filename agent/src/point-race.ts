import { parsePointReply, pointReplyStrays } from "../../shared/page-point.js";

export interface PointLane {
  waitMs: number;
  run(signal: AbortSignal, onText: (text: string) => void): Promise<string | null>;
}

interface PointRaceHooks {
  onText(text: string): void;
  onRestart(): void;
  onJoin(): void;
}

type Gate = "wait" | "go" | "pass";

export function pointGate(text: string): Gate {
  if (pointReplyStrays(text)) return "pass";
  const first = parsePointReply(text, false)[0];

  if (!first) return "wait";

  return first.op === "look" ? "pass" : "go";
}

export function racePointLanes(lanes: readonly PointLane[], outer: AbortSignal, hooks: PointRaceHooks): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const live = new Map<number, AbortController>();
    let next = 0, winner = -1, settled = false, lastError: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (settle: () => void, reason?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outer.removeEventListener("abort", cancel);
      for (const lane of live.values()) lane.abort(reason);
      live.clear();
      settle();
    };
    const cancel = () => finish(() => reject(outer.reason), outer.reason);

    const arm = () => {
      clearTimeout(timer);
      if (settled || winner >= 0 || next >= lanes.length) return;
      timer = setTimeout(() => { hooks.onJoin(); launch(); }, lanes[next]!.waitMs);
    };

    const drop = (index: number, error?: unknown, reason?: unknown) => {
      if (settled || !live.has(index)) return;
      live.get(index)!.abort(reason);
      live.delete(index);
      if (error !== undefined) lastError = error;
      if (winner === index) { winner = -1; hooks.onRestart(); }
      if (live.size) return;
      if (next < lanes.length) launch();
      else finish(() => { if (lastError === undefined) resolve(null); else reject(lastError); });
    };

    const launch = () => {
      const index = next++;
      const controller = new AbortController();
      live.set(index, controller);
      arm();
      const hear = (text: string) => {
        if (settled || !live.has(index)) return;
        if (winner < 0) {
          const gate = pointGate(text);
          if (gate === "pass") { drop(index, undefined, "pass"); return; }
          if (gate === "wait") return;
          winner = index;
          clearTimeout(timer);
          for (const [other, lane] of live) if (other !== index) { lane.abort("lost"); live.delete(other); }
        }
        hooks.onText(text);
      };
      lanes[index]!.run(controller.signal, hear).then(text => {
        if (settled || !live.has(index)) return;
        if (text === null) { drop(index); return; }
        hear(text);
        if (live.has(index) && winner === index) { live.delete(index); finish(() => resolve(text), "lost"); }
        else drop(index);
      }, error => drop(index, error));
    };

    if (outer.aborted) { reject(outer.reason); return; }
    outer.addEventListener("abort", cancel, { once: true });
    launch();
  });
}
