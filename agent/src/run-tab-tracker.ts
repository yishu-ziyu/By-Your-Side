const isTabId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? value as Record<string, unknown> : {});

const READONLY_TAB_LIST_TOOLS: ReadonlySet<string> = new Set(["list_tabs", "get_active_tab"]);

function openedTabIdOf(name: string, params: Record<string, unknown>, result: unknown): number | null {
  const data = record(result);

  if (name === "open_tab" && !data.tabClosed && isTabId(data.tabId)) return data.tabId;

  if (name === "navigate" && isTabId(data.workingTabId) && data.workingTabId !== params.tabId) return data.workingTabId;

  if (name === "click" || name === "double_click" || name === "press_key") {
    const newTab = record(data.newTab);

    if (isTabId(newTab.tabId)) return newTab.tabId;
  }

  return null;
}

export class RunTabTracker {
  private runId: string | null = null;
  private touched = new Set<number>();
  private opened: number[] = [];

  private syncRun(runId: string | null): void {
    if (this.runId === runId) return;
    this.runId = runId;
    this.touched = new Set();
    this.opened = [];
  }

  noteCall(runId: string | null, name: string, params: Record<string, unknown>, result: unknown, workingTabId: number | null): void {
    if (!runId || READONLY_TAB_LIST_TOOLS.has(name)) return;
    this.syncRun(runId);
    const data = record(result);

    if (name === "close_tab") {
      const closedId = isTabId(params.tabId) ? params.tabId : workingTabId;

      if (data.closed === true && isTabId(closedId)) {
        this.touched.delete(closedId);
        this.opened = this.opened.filter(id => id !== closedId);
      }

      return;
    }

    const openedId = openedTabIdOf(name, params, result);

    if (openedId !== null) {
      this.touched.add(openedId);
      this.opened = [...this.opened.filter(id => id !== openedId), openedId];

      return;
    }

    const target = isTabId(data.tabId) ? data.tabId
      : isTabId(data.workingTabId) ? data.workingTabId
      : isTabId(params.tabId) ? params.tabId
      : workingTabId;

    if (isTabId(target)) this.touched.add(target);
  }

  wasOpenedInRun(runId: string | null, tabId: number | null): boolean {
    return !!runId && this.runId === runId && isTabId(tabId) && this.opened.includes(tabId);
  }

  deliveryTabId(runId: string | null, workingTabId: number | null, originTabId: number | null): number | undefined {
    if (!runId || this.runId !== runId) return undefined;
    const latestOtherOpened = [...this.opened].reverse().find(id => id !== originTabId);

    if (isTabId(workingTabId) && this.touched.has(workingTabId)) {
      if (workingTabId !== originTabId) return workingTabId;

      return latestOtherOpened ?? workingTabId;
    }

    return latestOtherOpened ?? this.opened.at(-1);
  }
}
