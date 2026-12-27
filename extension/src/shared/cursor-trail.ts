const TRAIL_CAP = 40;

export type TrailPoint = {
  tabId: number;
  x: number;
  y: number;
  click: boolean;
};

export type StoredTrail = {
  tabId: number;
  sessionId: string;
  points: TrailPoint[];
};

export function appendTrail(points: TrailPoint[], next: TrailPoint, cap = TRAIL_CAP): TrailPoint[] {
  const out = [...points, next];

  return out.length > cap ? out.slice(out.length - cap) : out;
}

export function documentPoint(viewportX: number, viewportY: number, scrollX: number, scrollY: number): {
  x: number;
  y: number;
} {
  return { x: Math.round(viewportX + scrollX), y: Math.round(viewportY + scrollY) };
}

export function pointsOnTab(trail: StoredTrail, tabId: number): TrailPoint[] {
  return trail.points.filter((p) => p.tabId === tabId);
}

export function isReplayRequest(text: string): boolean {
  const t = text.trim();

  if (!t || t.length > 60) return false;

  // WHY: hardcode-ok 只识别完整的本地轨迹快捷命令，含同名词的自然语言问题由会话处理。
  const zh = t.replace(/\s+/g, "").replace(/^(?:请)?(?:(?:帮|给)我)?/, "").replace(/[吧。！？!?.]+$/, "");
  if (/^回放(?:一下|一遍)?(?:(?:刚才|刚刚|上次|上一次|上一遍|上一步|上一个)?的?(?:操作|步骤|轨迹|鼠标轨迹|光标轨迹))?$/.test(zh)) return true; // WHY: hardcode-ok 保留点名轨迹或操作的回放命令。
  if (/^(?:把)?(?:刚才|刚刚|上一次|上次)的?(?:操作|步骤|轨迹)?再(?:看|演|播放|回放)一遍$/.test(zh)) return true; // WHY: hardcode-ok 兼容旧的整句重演命令。
  return /^(?:please\s+)?replay(?:\s+(?:the\s+)?(?:(?:last|previous)\s+)?(?:action|steps?|cursor trail|mouse trail))?[.!?]?$/i.test(t);
}
