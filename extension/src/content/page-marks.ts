type Anchor = Node | Range | null;

function detached(anchor: Anchor): boolean {
  if (!anchor) return false;
  if (anchor instanceof Range) return anchor.collapsed || !anchor.startContainer.isConnected || !anchor.endContainer.isConnected;
  return !anchor.isConnected;
}

export function createPageMarks(expire: (stale: ReadonlySet<HTMLDivElement>) => void, relayout: () => void) {
  const marks = new Map<HTMLDivElement, Anchor>();
  const watched = new Set<Node>();
  let url: string;
  let observer: MutationObserver | undefined;
  let events: AbortController | undefined;

  // WHY: A view can disappear without a navigation event. Watch only the marked nodes and their ancestor paths, never a full document subtree.
  function watch(node: Node | null): void {
    while (node && !watched.has(node)) {
      watched.add(node);
      observer?.observe(node, { childList: true, characterData: true, attributeFilter: ["class", "style", "hidden", "open"] });
      node = node instanceof ShadowRoot ? node.host : node.parentNode;
    }
  }

  function observe(anchor: Anchor): void {
    if (anchor instanceof Range) {
      watch(anchor.startContainer);
      if (anchor.endContainer !== anchor.startContainer) watch(anchor.endContainer);
    } else watch(anchor);
  }

  function refreshWatch(): void {
    observer?.disconnect();
    watched.clear();
    if (marks.size) {
      for (const anchor of marks.values()) observe(anchor);
      return;
    }
    events?.abort();
    events = undefined;
    observer = undefined;
  }

  function check(changes: MutationRecord[] = []): void {
    const navigated = location.href !== url;
    const stale = new Set<HTMLDivElement>();
    for (const [el, anchor] of marks) {
      if (navigated || detached(anchor)) {
        marks.delete(el);
        stale.add(el);
      }
    }
    if (stale.size) expire(stale);
    if (stale.size || changes.some(record => record.removedNodes.length)) refreshWatch();
    if (marks.size) relayout();
  }

  function start(): void {
    url = location.href;
    events = new AbortController();
    const { signal } = events;
    const changed = () => { if (location.href !== url) check(); };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener("currententrychange", changed, { signal });
    window.addEventListener("popstate", changed, { signal });
    window.addEventListener("hashchange", changed, { signal });
    observer = new MutationObserver(check);
  }

  return {
    add(el: HTMLDivElement, anchor: Anchor): void {
      if (marks.size && location.href !== url) check();
      if (!marks.size) start();
      marks.set(el, anchor);
      observe(anchor);
    },
    remove(el: HTMLDivElement): void {
      if (marks.delete(el)) refreshWatch();
    },
    clear(): void {
      marks.clear();
      refreshWatch();
    },
  };
}
