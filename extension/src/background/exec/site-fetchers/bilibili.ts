import type { CollectionKind, CollectionRead, ReadOptions, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// WHY: executeScript serializes this function into an isolated world with no module imports.
export function probeBili(page: CollectionKind, mode: CollectionRead, pick: ReadOptions = {}): SiteCollection | null {
  const index = mode === "index";
  const url = location.href;
  const value = (el?: Element | null, limit = 200) => (el?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, limit);
  const text = (el: ParentNode, selector: string, limit?: number) => value(el.querySelector(selector), limit);
  const videoPath = /\/video\/(BV[\w]+|av\d+)(?:\/|$)/i;
  const items: SiteItem[] = [];
  const facts: SiteCollection["facts"] = {};
  function list(): SiteCollection | null {
    const rows = index && page === "biliList" ? pick.cardRows?.filter(n => Number.isInteger(n) && n >= 6 && n <= 10).slice(0, 2) ?? [] : [];
    const limit = Math.max(6, ...rows);
    const visited = new Set<string>();
    const cards = document.querySelectorAll(".bili-video-card, .small-item, .fav-video-list .video-item, .bili-card-video");
    for (const el of cards) {
      if (visited.size >= (index ? limit : 36)) break;
      if (!el.getClientRects().length || el.closest(".bili-video-card.is-ad, .ad-report, [data-ad-id]") || el.querySelector(".bili-video-card__info--ad,.bili-video-card__info--ad-text")) continue;
      const link = el.querySelector<HTMLAnchorElement>('a[href*="/video/"]');
      const id = link?.pathname.match(videoPath)?.[1];
      const title = text(el, "h3, .bili-video-card__info--tit, .title, .bili-card-video__title") || link?.title?.slice(0, 200);
      if (!id || !title || visited.has(id)) continue;
      visited.add(id);
      const requestedRow = rows.includes(visited.size) ? visited.size : undefined;
      if (index && visited.size > 6 && !requestedRow) continue;
      items.push({ id, title, ...(requestedRow ? {requestedRow} : {}), url: "https://www.bilibili.com/video/" + id + "/",
        author: text(el, ".bili-video-card__info--author, .up-name, .up, .bili-card-video__author"),
        duration: text(el, ".bili-video-card__stats__duration, .duration, .length, .bili-cover-card__stats__duration"),
        date: text(el, ".bili-video-card__info--date, .pubdate, .time", 40),
        metric: text(el, ".bili-video-card__stats--item, .play", 50) });
    }
    const author = text(document, ".nickname, .h-name, .space-name, .h-basic .username");
    if (author) facts.creator = author;
    if (!items.length && !author) return null;
    return { kind: "collection", page, url, heading: document.title.slice(0, 160), facts, items, scope: index
        ? "First video cards in page order, marked ads excluded. BV | title | uploader | date | duration | plays | watch URL. Only later rows are omitted."
        : "Rendered video cards in document order, up to 36. Not all results." };
  }
  if (page !== "biliVideo") return list();

  const id = location.pathname.match(videoPath)?.[1];
  const heading = text(document, "h1.video-title, h1");
  if (!id || !heading) return null;
  const canonical = document.querySelector<HTMLLinkElement>('link[rel=canonical]')?.href.match(videoPath)?.[1];
  if (canonical && canonical !== id) return null;
  facts.videoId = id;
  facts.author = text(document, ".up-name, .up-info-container .username, .up-info .name");
  const name = text(document, ".video-pod__header, .multi-page .head");
  const count = name.match(/(\d+)\s*\/\s*(\d+)/);
  const parts = [...document.querySelectorAll(".video-pod__item, .multi-page .cur-list li")];
  const selected = parts.findIndex(el => el.matches(".active, .on, [aria-current=true]"));
  const requested = Number(new URL(url).searchParams.get("p") || 0);
  const current = Number(count?.[1]) || selected + 1;
  const total = Number(count?.[2]) || 0;
  const verified = (!requested || current === requested) && (selected < 0 || selected + 1 === current);
  const multipart = !!total && current > 0 && current <= total && total === parts.length && verified && /视频选集|分集|Episodes|選集/i.test(name); // WHY: hardcode-ok Only an explicit part list, never a multi-video collection, supports ?p links.
  if (name) facts.list = name;
  if (multipart) { facts.currentPart = current; facts.totalParts = total; }
  else if (parts.length) facts.listStatus = "Unverified or incomplete playlist; don't infer part numbers or URLs.";
  function collectEpisodes() {
    const next = index && pick.nextPart && multipart && current < total ? current + 1 : 0;
    for (const [i, el] of parts.entries()) {
      if (i >= (index ? 25 : 100) && i !== selected && i + 1 !== next) continue;
      const title = text(el, ".title-txt, .part, .title") || el.querySelector<HTMLElement>("[title]")?.title.slice(0, 200);
      if (!title) continue;
      const link = el.querySelector<HTMLAnchorElement>('a[href*="/video/"]');
      const linked = link?.pathname.match(videoPath)?.[1];
      const part = multipart ? i + 1 : undefined;
      const linkedPart = link && new URL(link.href).searchParams.get("p");
      const suffix = linkedPart && /^\d+$/.test(linkedPart) ? "?p=" + linkedPart : "";
      items.push({id: part ? "P" + part : "Item " + (i + 1), title, duration: text(el,".duration"),
        ...(part ? { url: "https://www.bilibili.com/video/" + id + "/?p=" + part } : linked && link ? {url:"https://www.bilibili.com" + link.pathname + suffix} : {}),
        ...(part && part === next ? {requestedRow:part} : {}), active: verified && current === i + 1 });
    }
  }
  if (mode !== "discussion") {
    collectEpisodes();
    return {kind:"collection",page,url,heading,facts,items,
      ...(!index ? {excerpt:text(document,"#v_desc .desc-info-text, #v_desc .desc-info, .video-desc-container",1600)} : {}),
      scope:"Rendered video and episode metadata only, not a transcript."};
  }
  const comments: SiteItem[] = [];
  const roots: ParentNode[] = [document.querySelector("bili-comments")?.shadowRoot ?? document];
  for (const root of roots) {
    for (const host of root.querySelectorAll("bili-comment-thread-renderer, bili-comment-renderer, bili-comment-replies-renderer, bili-comment-reply-renderer")) {
      if (comments.length >= 20 || roots.length >= 70) break;
      const inner = host.shadowRoot;
      if (!inner) continue;
      roots.push(inner);
      const body = inner.querySelector("bili-rich-text")?.shadowRoot;
      const user = inner.querySelector("bili-comment-user-info")?.shadowRoot;
      const title = body && value(body.querySelector("#contents, #content"), 480);
      if (title) comments.push({id: String(comments.length+1), title, author: user ? text(user,"#user-name, #name") : ""});
    }
  }
  const danmaku = [...document.querySelectorAll(".bpx-player-row-dm-wrap .bpx-player-row-dm")].slice(0, 24).map(el=>value(el,130)).filter(Boolean);
  return {kind:"collection",page,url,heading,facts,items,comments,danmaku,scope:"Loaded discussion only."};
}
