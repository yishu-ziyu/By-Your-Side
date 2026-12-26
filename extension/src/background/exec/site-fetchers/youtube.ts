import type { SiteView, VideoItem } from "../../../../../shared/site-views.js";

// WHY: Executed in Chrome's isolated world. Keep all runtime helpers self-contained.
export function probeYouTube(): SiteView | null {
  const url = location.href;
  const clean = (value: string | null | undefined, limit = 220) => (value || "").trim().replace(/\s+/g, " ").slice(0, limit);
  const text = (root: Element, selector: string, limit?: number) => clean(root.querySelector(selector)?.textContent, limit);
  const parse = (href: string) => {
    try {
      const parsed = new URL(href, url);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) return parsed;
    } catch { return null; }
    return null;
  };
  const watchId = (a: HTMLAnchorElement) => {
    const target = parse(a.href);
    return target?.origin === location.origin && target.pathname === "/watch" ? target.searchParams.get("v") : null;
  };
  function videoCards(): SiteView | null {
    const videos: VideoItem[] = [];
    const seen = new Set<string>();
    for (const el of document.querySelectorAll("ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer")) {
      if (videos.length >= 30) break;
      if (!el.getClientRects().length || el.closest("ytd-ad-slot-renderer, ytd-promoted-video-renderer, ytd-reel-shelf-renderer") || el.querySelector("ytd-ad-slot-renderer, ytd-promoted-sparkles-web-renderer")) continue;
      const a = el.querySelector<HTMLAnchorElement>("a#video-title, a#video-title-link, a.yt-lockup-metadata-view-model__title");
      const id = a && watchId(a);
      const title = a && clean(a.title || a.textContent);
      if (!id || !/^[\w-]{11}$/.test(id) || !title || seen.has(id)) continue;
      const duration = [...el.querySelectorAll("#overlays badge-shape, ytd-thumbnail-overlay-time-status-renderer #text, .yt-badge-shape__text, #time-status #text")]
        .map(n => clean(n.textContent)).find(t => /^\d+(:\d{2}){1,2}$/.test(t)) ?? "";
      const channel = text(el, "ytd-channel-name a, ytd-channel-name #text, .yt-content-metadata-view-model__metadata-row a");
      videos.push({ id, title, duration, channel, url: "https://www.youtube.com/watch?v=" + id, metadata: text(el, "#metadata-line, .yt-content-metadata-view-model__metadata-row:last-child", 120) });
      seen.add(id);
    }
    if (!videos.length) return null;
    const channel = clean(document.querySelector("#channel-header-container #channel-name, yt-page-header-renderer h1")?.textContent);
    return { kind: "videos", url, videos, ...(channel ? { channel } : {}) };
  }

  if (location.pathname !== "/watch") return videoCards();
  const videoId = new URL(url).searchParams.get("v");
  const flex = document.querySelector("ytd-watch-flexy");
  const meta = flex?.querySelector("ytd-watch-metadata");
  if (!meta || !videoId || !/^[\w-]{11}$/.test(videoId) || flex?.getAttribute("video-id") !== videoId) return null;
  const title = text(meta, "h1");
  const author = text(meta, "#owner ytd-channel-name a, #owner #channel-name #text");
  if (!title) return null;
  const player = flex.querySelector("#movie_player");
  const video = player?.querySelector("video");
  const length = video?.duration ?? NaN;
  const clock = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
    return (minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) : minutes) + ":" + pad(seconds % 60);
  };
  const displayed = player && text(player, ".ytp-time-duration");
  const duration = player && !player.classList.contains("ad-showing")
    ? (displayed && /[1-9]/.test(displayed) ? displayed : Number.isFinite(length) && length > 0 ? clock(length) : "") : "";
  const matchingTime = () => {
    const videoMeta = document.querySelector<HTMLMetaElement>('meta[itemprop="videoId"]');
    if (videoMeta?.content !== videoId) return "";
    const iso = document.querySelector<HTMLMetaElement>('meta[itemprop="duration"]')?.content;
    const found = iso?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!found) return "";
    const seconds = Number(found[1] || 0) * 3600 + Number(found[2] || 0) * 60 + Number(found[3] || 0);
    return seconds > 0 ? clock(seconds) : "";
  };
  const desc = meta.querySelector("#description-inline-expander");
  const links: Array<{label: string; url: string}> = [];
  const chapters: Array<{time: string; title: string}> = [];
  if (desc) {
    for (const card of desc.querySelectorAll("ytd-macro-markers-list-item-renderer")) {
      const a = card.querySelector<HTMLAnchorElement>("a#endpoint");
      const time = text(card, "#time");
      const name = text(card, "#details a#endpoint, #details h4, #details #title") || clean(card.querySelector("a#endpoint:not(:has(#time))")?.textContent);
      if (a && watchId(a) === videoId && name && /^\d+(:\d\d){1,2}$/.test(time) && !chapters.some(c => c.time === time)) chapters.push({ time, title: name });
      if (chapters.length >= 100) break;
    }
    for (const a of desc.querySelectorAll<HTMLAnchorElement>("#snippet-text a[href], #attributed-description a[href], #description-text a[href]")) {
      if (a.closest("ytd-macro-markers-list-item-renderer, ytd-horizontal-card-list-renderer, ytd-video-description-infocards-section-renderer")) continue;
      let target = parse(a.href);
      if (!target || target.origin === location.origin && target.pathname !== "/redirect") continue;
      if (target.origin === location.origin) {
        const q = target.searchParams.get("q");
        target = q && /^https:\/\//i.test(q) ? parse(q) : null;
      }
      if (!target || target.href.length > 500 || links.some(l => l.url === target.href)) continue;
      links.push({ label: clean(a.textContent, 100), url: target.href });
      if (links.length >= 25) break;
    }
  }
  const comments: Extract<SiteView, {kind:"video"}>["comments"] = [];
  for (const node of flex.querySelectorAll("ytd-comments ytd-comment-view-model")) {
    if (comments.length >= 15) break;
    const body = text(node, "#content-text", 700);
    if (!body || !node.getClientRects().length) continue;
    const link = node.querySelector<HTMLAnchorElement>("#published-time-text a");
    const id = link && watchId(link) === videoId ? parse(link.href)?.searchParams.get("lc") : null;
    comments.push({ author: text(node, "#author-text"), text: body,
      ...(id && /^[\w.-]{1,120}$/.test(id) ? { url: "https://www.youtube.com/watch?v=" + videoId + "&lc=" + id } : {}),
      pinned: !!node.querySelector("ytd-pinned-comment-badge-renderer"), creator: !!node.querySelector("#author-text.ytd-channel-name[is-owner], #author-text.yt-simple-endpoint.is-channel-owner") });
  }
  return { kind:"video", url, videoId, title, author, duration: duration || matchingTime(), description: text(meta, "#description-inline-expander #attributed-description, #description-inline-expander #snippet-text", 2600), links, chapters, comments };
}
