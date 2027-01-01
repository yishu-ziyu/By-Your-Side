import { canIndex, collectionPage, collectionPreview, type SiteCollection } from "./site-collections.js";

export interface PostContent {
  statusId?: string;
  authorName?: string;
  authorHandle?: string;
  timestamp?: string;
  permalink?: string;
  text: string;
  needsExpansion?: boolean;
  photos?: string[];
  images?: string[];
  videos?: number;
  links?: string[];
}

export interface Post extends PostContent {
  quoted?: PostContent;
  engagement?: string;
  pinned?: boolean;
}

export interface VideoItem {
  id: string;
  title: string;
  channel: string;
  duration: string;
  url: string;
  metadata: string;
}

export type SiteView =
  | SiteCollection
  | { kind: "x"; url: string; posts: Post[]; nearby?: PostContent[]; profile?: { name: string; bio: string } }
  | { kind: "videos"; url: string; videos: VideoItem[]; channel?: string }
  | { kind: "video"; url: string; videoId: string; title: string; author: string; duration: string;
      description: string; durationStatus?: "verified" | "player_error" | "not_exposed"; chapterCount?: number; chapterSource?: "panel" | "cards"; links: Array<{ label: string; url: string }>; chapters: Array<{ time: string; title: string }>;
      comments: Array<{ author: string; text: string; url?: string; pinned: boolean; creator: boolean }> };

export function sitePage(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname;
  if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)) {
    if (/^\/\w+\/status\/\d+(?:\/|$)/.test(path)) return "post";
    if (/^\/i\/(?:bookmarks(?:\/|$)|history(?:\/likes)?\/?$)/.test(path)) return "bookmarks";
    if (/^\/(?:home|explore|search)\/?$/.test(path)) return "timeline";
    if (/^\/(?!i(?:\/|$)|settings|messages|notifications|compose|login|logout|account|intent|jobs)\w{1,15}(?:\/(?:media|with_replies|likes))?\/?$/.test(path)) return "profile";
  }
  if (/^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)) { // WHY: hardcode-ok Restrict site-specific selectors to supported YouTube hosts.
    if (path === "/watch" && url.searchParams.has("v")) return "video";
    if (/^\/(?:results|playlist|feed\/[^/]+|@[^/]+(?:\/[^/]+)?|channel\/[^/]+(?:\/[^/]+)?)?\/?$/.test(path)) return "videos";
  }
  return collectionPage(url);
}

// WHY: Article viewers, media overlays and incomplete video routes need the full existing page reader.
export function canUsePageIndex(value: string): boolean {
  const page = sitePage(value);
  if (!page) return false;
  const url = new URL(value);
  if (page === "post") return /^\/\w+\/status\/\d+\/?$/.test(url.pathname);
  if (page === "video") return /^[\w-]{11}$/.test(url.searchParams.get("v") ?? "");
  return page === "videos" || page === "timeline" || page === "bookmarks" || page === "profile" || canIndex(value);
}

function postBlock(label: string, post: PostContent, max: number): string {
  const cut = post.needsExpansion || post.text.length > max;
  return [
    [label, post.authorName, post.authorHandle, post.timestamp, post.permalink].filter(Boolean).join(" | "),
    post.text.slice(0, max) + (cut ? " [excerpt]" : ""),
    post.photos?.length && "Photos (" + post.photos.length + "): " + post.photos.join(" "),
    post.images?.length && "Image source: " + post.images.join(" "),
    post.videos && "Videos: " + post.videos,
  ].filter(Boolean).join("\n");
}

function postIndex(view: Extract<SiteView, {kind:"x"}>): string {
  const target = new URL(view.url).pathname.match(/^\/\w+\/status\/(\d+)/)?.[1];
  if (target) {
    const main = view.posts.find(p => p.statusId === target && p.permalink);
    if (!main) return "";
    const mediaLength = [main, main.quoted].reduce((n,p) => n + (p?.images?.join(" ").length ?? 0) + (p?.photos?.join(" ").length ?? 0), 0);
    const textBudget = Math.max(1100, 4350 - mediaLength);
    const quoteBudget = main.quoted ? Math.min(850, main.quoted.text.length, Math.floor(textBudget/3)) : 0;
    const body = [
      postBlock("Current post",main,Math.min(2500,textBudget-quoteBudget)),
      main.engagement && "Current post counts: " + main.engagement,
      main.quoted && postBlock("Quoted post",main.quoted,quoteBudget),
      "Media URLs do not establish image contents.",
    ].filter(Boolean).join("\n");
    const context = (view.nearby ?? []).map(p => postBlock("Nearby",p,320)).join("\n");
    if (!context || context.length > 900 || body.length + context.length > 5100) return body + "\nFor replies use x.thread.";
    return body + "\nSeparate posts shown below (not part of either post; the page may mix replies and recommendations):\n" + context;
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  if (view.profile) lines.push([view.profile.name,view.profile.bio].join(" | "));
  for (const post of view.posts) {
    if (!post.permalink || seen.has(post.permalink)) continue;
    seen.add(post.permalink);
    const item = postBlock(post.pinned ? "Pinned" : "Post",post,240);
    if ([...lines,item].join("\n").length > 2900 || seen.size > 5) break;
    lines.push(item);
  }
  return lines.length ? "Loaded feed preview, not a full list.\n" + lines.join("\n") : "";
}

function videoIndex(view: Extract<SiteView, {kind:"video"}>): string {
  const header = ["Current video", view.title, view.author, view.duration ? "Duration " + view.duration : "Duration unavailable for this video (other card times belong to other videos)", view.videoId].join(" | ");
  const lines = [header];
  if (!view.duration) lines.push("Total duration: unknown. " + (view.durationStatus === "player_error" ? "Player shows an error. " : "") + "Player and same-video page metadata already checked. No verified time is available.");
  if (view.chapterCount === view.chapters.length && view.chapterCount > 0) lines.push("Verified chapter count: " + view.chapterCount + ". Rows numbered from 1; from end: 1 means last.");
  else if (view.chapters.length) lines.push("Loaded chapter rows only, total unverified. Do not infer the last chapter from this list.");
  if (view.description) lines.push("Description excerpt: " + view.description);
  let shortened = false;
  let budget = 1750;
  for (const [i,chapter] of view.chapters.entries()) {
    const rank = view.chapterCount === view.chapters.length
      ? "#" + (i+1) + " (from end: " + (view.chapters.length-i) + ") " : "#" + (i+1) + " ";
    const line = rank + chapter.time + " " + chapter.title;
    if (line.length > budget) { shortened = true; break; }
    lines.push(line);
    budget -= line.length + 1;
  }
  budget = 1050;
  for (const link of view.links) {
    const line = "Description link: " + link.label + " " + link.url;
    if (line.length > budget) { shortened = true; break; }
    lines.push(line);
    budget -= line.length + 1;
  }
  if (shortened || view.chapters.length >= 33 || view.links.length >= 9) lines.push("[Index shortened; use youtube.video for more.]");
  return lines.join("\n");
}

export function sitePreview(view: SiteView): string {
  if (view.kind === "collection") return collectionPreview(view);
  if (view.kind === "x") return postIndex(view);
  if (view.kind === "videos") {
    if (!view.videos.length) return "";
    const rows = ["First loaded ordinary videos in page order, excluding Shorts, grouped courses and marked ads. Channel | title | duration | URL"];
    let chars = 0;
    for (const v of view.videos.slice(0,12)) {
      const row = [v.channel, v.title, v.duration, v.url].join(" | ");
      if (chars + row.length > 2100) break;
      rows.push(row);
      chars += row.length + 1;
    }
    if (rows.length - 1 < view.videos.length) rows.push("[More available with youtube.videos]");
    return rows.join("\n");
  }
  return videoIndex(view);
}
