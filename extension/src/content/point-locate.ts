import type { PickRect } from "../../../shared/page-pick.js";

export interface ScrollMark { top: number; left: number }

const AWAY_MIN_VISIBLE_PX = 48;
const AWAY_VISIBLE_SHARE = 0.25;
const AWAY_SCROLL_DRIFT_PX = 80;
const SMOOTH_MAX_SCREENS = 4;

export function intersectRect(a: PickRect, b: PickRect): PickRect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);

  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function isRectAway(rect: PickRect, clip: PickRect): boolean {
  if (rect.width <= 0 && rect.height <= 0) return false;
  const visible = intersectRect(rect, clip);
  const needW = Math.min(rect.width * AWAY_VISIBLE_SHARE, AWAY_MIN_VISIBLE_PX);
  const needH = Math.min(rect.height * AWAY_VISIBLE_SHARE, AWAY_MIN_VISIBLE_PX);

  return visible.width < needW || visible.height < needH;
}

export function scrollDrift(saved: readonly ScrollMark[], current: readonly ScrollMark[]): number {
  let max = 0;

  for (let i = 0; i < Math.min(saved.length, current.length); i += 1) {
    const d = Math.hypot(current[i]!.left - saved[i]!.left, current[i]!.top - saved[i]!.top);
    if (d > max) max = d;
  }

  return max;
}

export function isScrollDrifted(saved: readonly ScrollMark[], current: readonly ScrollMark[]): boolean {
  return scrollDrift(saved, current) > AWAY_SCROLL_DRIFT_PX;
}

export function locateBehavior(distancePx: number, viewportHeight: number, reducedMotion: boolean): ScrollBehavior {
  return reducedMotion || distancePx >= Math.max(1, viewportHeight) * SMOOTH_MAX_SCREENS ? "auto" : "smooth";
}
