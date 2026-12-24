export interface Spot { name: string; x: number; y: number }
interface Rect { x: number; y: number; width: number; height: number }

const covers = (spot: Spot, size: { width: number; height: number }, rect: Rect) => spot.x < rect.x + rect.width && rect.x < spot.x + size.width && spot.y < rect.y + rect.height && rect.y < spot.y + size.height;

export function pickSpot(options: readonly Spot[], size: { width: number; height: number }, from: Rect, fields: readonly Rect[], held: string): Spot | undefined {
  // WHY: people usually point at the next field over, so hiding a near one costs more than hiding a far one.
  const cost = (spot: Spot) => fields.reduce((sum, field) => sum + (covers(spot, size, field) ? 1 / (1 + Math.hypot(field.x - from.x, field.y - from.y) / 100) : 0), 0);
  let best: { spot: Spot; cost: number } | undefined;

  for (const spot of [...options].sort((a, b) => Number(b.name === held) - Number(a.name === held))) {
    const now = cost(spot);
    if (!best || now < best.cost - 1e-6) best = { spot, cost: now };
  }

  return best?.spot;
}
