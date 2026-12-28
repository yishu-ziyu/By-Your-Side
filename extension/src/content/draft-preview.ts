import { draftPort, inFilter, tenth, type Source, type Scope, type DraftAction, type Rental } from "../shared/draft-scope.js";

import { rowsToGrid } from "../shared/data-grid.js";
import { tableCandidates, pickTableCells, type LinkedTable } from "./table-source.js";
import { evaluateCursorPrivacy, hasSecretText } from "../../../shared/cursor-ask.js";

interface Page {
  table?: LinkedTable;
  video?: HTMLVideoElement;
  root: Element;
  source: Source;
  targets(selection: Scope): Element[];
}

function film(): Page | null {
  const video = [...document.querySelectorAll("video")].find((el) => {
    const r = el.getBoundingClientRect();
    return (
      isFinite(el.duration) &&
      el.duration >= 1 &&
      r.width >= 160 &&
      r.top < innerHeight &&
      r.bottom > 0 &&
      r.left < innerWidth &&
      r.right > 0
    );
  });
  if (!video) return null;
  const article = video.closest("article")?.querySelector<HTMLElement>('[data-testid="tweetText"],p');
  return {
    root: video,
    video,
    source: {
      kind: "video",
      duration: tenth(video.duration),
      position: tenth(video.currentTime),
      article: article?.innerText.slice(0, 360) ?? "",
    },
    targets(selection) {
      return selection.kind === "video" && selection.target === "article" && article ? [article] : [video];
    },
  };
}

function listings(): Page | null {
  const entries = [...document.querySelectorAll<HTMLElement>(".content__list--item,[data-rental]")].slice(0, 40).flatMap((el) => {
    const t = el.innerText;
    if (hasSecretText(t)) return [];
    const price = t.replaceAll(",", "").match(/(\d+)\s*元\s*\/\s*月/);
    const size = t.match(/(\d+(?:\.\d+)?)\s*㎡/);
    if (!price || !size || !el.getClientRects().length || /\d\s*-\s*\d/.test(t)) return [];
    const item: Rental = {
      price: Number(price[1]),
      area: Number(size[1]),
      near: /(?:近地铁|地铁口)/.test(t), // WHY: hardcode-ok 只读取房源上明确标记的交通标签。
      name: (el.querySelector("h1,h2,h3,.content__list--item--title")?.textContent ?? "").trim().slice(0, 48),
    };
    return [{ el, item }];
  });
  if (entries.length < 2) return null;
  return {
    root: entries[0]!.el.parentElement!,
    source: { kind: "homes", items: entries.map((e) => e.item) },
    targets(v) {
      return v.kind === "homes" ? entries.filter((e) => inFilter(e.item, v)).map((e) => e.el) : [];
    },
  };
}
function offerList(): Page | null {
  const seen = new Set<Element>();
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[itemprop="price"],[class*="price" i]'))
    .slice(0, 260)
    .flatMap((price) => {
      const root = price.closest<HTMLElement>('article,li,[role=listitem],[itemtype$="/Product"]');
      if (!root || seen.has(root) || !root.getClientRects().length || root.closest("nav,aside,table,footer,[aria-hidden=true]")) return [];
      const value = price.innerText.trim();
      if (!/^[¥￥$£€]\s*[\d,]+(?:\.\d{1,2})?$|^[\d,]+(?:\.\d{1,2})?\s*元$/.test(value)) return [];
      const title = root.querySelector<HTMLElement>('[itemprop="name"],h2,h3,h4,[role=heading]')?.innerText.trim();
      if (!title || hasSecretText(title)) return [];
      seen.add(root);
      return [{ root, title, value }];
    });
  if (rows.length < 3) return null;
  const grid = rowsToGrid(
    ["名称", "价格"],
    rows.map((r) => [r.title, r.value]),
    "商品列表",
  );
  if (!grid) return null;
  grid.table.list = true;
  return {
    root: rows[0]!.root.parentElement!,
    source: grid.table,
    targets: (v) => (v.kind === "table" ? grid.rows.slice(v.first, v.last + 1).map((i) => rows[i]!.root) : []),
  };
}

function discover(): Page[] {
  if (evaluateCursorPrivacy({ url: location.href, hasPasswordInput: false, visibleTextSample: "" }).blocked) return [];
  const pages: Page[] = tableCandidates().map((table) => ({
    table,
    root: table.element,
    source: table.source,
    targets: (v) => (v.kind === "table" ? table.targets(v) : []),
  }));
  const media = film(),
    homes = listings();
  if (media) pages.push(media);
  if (homes) pages.push(homes);
  else {
    const offers = offerList();
    if (offers) pages.push(offers);
  }
  return pages;
}

function pagePreview(port: chrome.runtime.Port) {
  const marks = new Map<Element, Animation>(),
    events = new AbortController();
  let pages: Page[] = [],
    version = 0,
    timer = 0,
    stopPicking: (() => void) | undefined;
  let last = "",
    closed = false;
  function release() {
    stopPicking?.();
    stopPicking = undefined;
  }
  function highlight(nodes: Element[]) {
    const next = new Set(nodes);
    for (const [node, anim] of marks)
      if (!next.has(node)) {
        anim.cancel();
        marks.delete(node);
      }
    for (const node of next) {
      if (marks.has(node) || !node.isConnected) continue;
      marks.set(
        node,
        node.animate([{ outline: "2px solid #4979df", outlineOffset: "-2px", backgroundColor: "rgba(82,132,248,.12)" }], {
          duration: 0,
          fill: "forwards",
        }),
      );
    }
  }
  function post(value: unknown) {
    if (!closed)
      try {
        port.postMessage(value);
      } catch {
        dispose();
      }
  }
  const mutate = new MutationObserver(() => schedule(true));
  const url = location.href;
  const structure = new MutationObserver((changes) => {
    if (
      pages.some((p) => !p.root.isConnected) ||
      (!pages.length &&
        changes.some((change) =>
          Array.from(change.addedNodes).some(
            (el) => el instanceof Element && (el.matches("tr,table,video") || el.querySelector("table,video")),
          ),
        ))
    )
      schedule(true);
  });
  function scan() {
    if (closed) return;
    if (location.href !== url) {
      port.disconnect();
      dispose();
      return;
    }
    const next = discover();
    const key = JSON.stringify(next.map((p) => p.source));
    const same = last === key && next.every((p, i) => p.root === pages[i]?.root);
    last = key;
    mutate.disconnect();
    for (const p of next) if (!p.video) mutate.observe(p.root, { subtree: true, childList: true, characterData: true });
    if (same && !Array.from(marks.keys()).some((node) => !node.isConnected)) return;
    release();
    highlight([]);
    pages = next;
    version++;
    post({ sources: pages.map((p) => p.source), url, version });
  }
  function schedule(necessary = false) {
    if (timer) return;
    if (!necessary && pages.length && pages.every((p) => p.root.isConnected)) return;
    timer = window.setTimeout(() => {
      timer = 0;
      scan();
    }, 150);
  }
  function dispose() {
    structure.disconnect();
    closed = true;
    clearTimeout(timer);
    mutate.disconnect();
    events.abort();
    release();
    highlight([]);
  }
  port.onDisconnect.addListener(dispose);
  port.onMessage.addListener((m: DraftAction) => {
    if (!m || m.version !== version || location.href !== url) return;
    const p = pages[m.source],
      v = m.scope;
    if (!p || !v || p.source.kind !== v.kind) {
      release();
      highlight([]);
      return;
    }
    if (!p.root.isConnected) {
      scan();
      return;
    }
    if (v.kind === "video" && p.video && Number.isFinite(m.seek) && p.video.duration > 0) {
      p.video.pause();
      p.video.currentTime = Math.min(p.video.duration, Math.max(0, m.seek!));
    }
    const nodes = p.targets(v);
    highlight(nodes);
    if (m.reveal) nodes[0]?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    if (m.selecting === false) release();
    if (m.selecting && p.table) {
      release();
      p.root.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      stopPicking = pickTableCells(
        p.table,
        (start, end, column) => post({ source: m.source, version, start, end, column }),
        () => {
          release();
          post({ source: m.source, version, selecting: false });
        },
      );
    }
  });
  const opts = { signal: events.signal, capture: true };
  window.addEventListener("loadedmetadata", () => schedule(true), opts);
  window.addEventListener(
    "timeupdate",
    (e) => {
      const id = pages.findIndex((p) => p.video === e.target);
      if (id >= 0) post({ position: tenth(pages[id]!.video!.currentTime), source: id });
    },
    opts,
  );
  window.addEventListener("scroll", () => schedule(), opts);
  window.addEventListener(
    "pagehide",
    () => {
      port.disconnect();
      dispose();
    },
    opts,
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) schedule(true);
    },
    opts,
  );
  if (document.documentElement) structure.observe(document.documentElement, { childList: true, subtree: true });
  scan();
}

function installDraftPreview() {
  const world = globalThis as typeof globalThis & { bysDraftInstalled?: boolean };
  if (window.top !== window || world.bysDraftInstalled) return;
  world.bysDraftInstalled = true;
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === draftPort) pagePreview(port);
  });
}

installDraftPreview();
