// WHY: 只记同窗口相邻的两次激活，不保存位置、标题、正文或完整浏览轨迹。
const RECENT_SWITCH_MS = 5 * 60_000;

export class TabFocus {
  private readonly windows = new Map<number, { current: number; previous?: number; since: number }>();

  constructor(private readonly now = Date.now) {}

  activate(windowId: number, tabId: number): void {
    const last = this.windows.get(windowId);
    if (last?.current === tabId) return;
    this.windows.set(windowId, { current: tabId, previous: last?.current, since: this.now() });
  }

  previous(tabId: number): number | undefined {
    for (const entry of this.windows.values()) {
      if (entry.current !== tabId || this.now() - entry.since >= RECENT_SWITCH_MS) continue;
      return entry.previous;
    }
    return undefined;
  }

  navigate(tabId: number): void {
    for (const entry of this.windows.values()) if (entry.previous === tabId) delete entry.previous;
  }

  remove(tabId: number): void {
    this.navigate(tabId);
    for (const [id, entry] of this.windows) if (entry.current === tabId) this.windows.delete(id);
  }

  close(windowId: number): void { this.windows.delete(windowId); }
}
