import { collectionPage, collectionPreview, type SiteCollection } from "./site-collections.js";

export interface PostContent {
  statusId?: string;
  authorName?: string;
  authorHandle?: string;
  timestamp?: string;
  permalink?: string;
  text: string;
  needsExpansion?: boolean;
  photos?: string[];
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
  | { kind: "x"; url: string; posts: Post[]; profile?: { name: string; bio: string } }
  | { kind: "videos"; url: string; videos: VideoItem[]; channel?: string }
  | { kind: "video"; url: string; videoId: string; title: string; author: string; duration: string;
      description: string; links: Array<{ label: string; url: string }>; chapters: Array<{ time: string; title: string }>;
      comments: Array<{ author: string; text: string; url?: string; pinned: boolean; creator: boolean }> };

export function sitePage(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname;
  if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)) {
    if (/^\/\w+\/status\/\d+(?:\/|$)/.test(path)) return "post";
    if (/^\/i\/bookmarks(?:\/|$)/.test(path)) return "bookmarks";
    if (/^\/(?:home|explore|search)\/?$/.test(path)) return "timeline";
    if (/^\/(?!i(?:\/|$)|settings|messages|notifications|compose|login|logout|account|intent|jobs)\w{1,15}(?:\/(?:media|with_replies|likes))?\/?$/.test(path)) return "profile";
  }
  if (/^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)) { // WHY: hardcode-ok Restrict site-specific selectors to supported YouTube hosts.
    if (path === "/watch" && url.searchParams.has("v")) return "video";
    if (/^\/(?:results|playlist|feed\/[^/]+|@[^/]+(?:\/[^/]+)?|channel\/[^/]+(?:\/[^/]+)?)?\/?$/.test(path)) return "videos";
  }
  return collectionPage(url);
}

// WHY: Extra evidence alongside the original page, never a replacement for the transcript or full source.
export function sitePreview(view: SiteView): string {
  if (view.kind === "collection") return collectionPreview(view);
  if (view.kind === "x") return "";
  if (view.kind === "videos") {
    return ["Loaded standard video cards, in page order (partial list, excludes shelves of Shorts/ads):",
      ...view.videos.slice(0, 10).map(v => [v.channel, v.title, v.duration, v.url].join(" | "))].join("\n");
  }
  return [
    ["Current video", view.title, view.author, view.duration ? "Duration " + view.duration : "Duration unavailable for this video (other card times belong to other videos)", view.videoId].join(" | "),
    ...view.chapters.slice(0, 32).map(c => c.time + " " + c.title),
    ...view.links.slice(0, 10).map(l => "Description link: " + l.label + " " + l.url),
    view.chapters.length > 32 || view.links.length > 10 ? "(preview shortened)" : "",
  ].filter(Boolean).join("\n");
}
