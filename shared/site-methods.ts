import { sitePage } from "./site-views.js";

export type SiteName = "youtube" | "bilibili" | "x" | "flomo";

export interface SiteMethod {
  id: string;
  site: SiteName;
  version: number;
  purpose: string;
  operation: "search" | "captions" | "post" | "view" | "write";
  inputs: readonly string[];
  outcome: string;
  pages?: readonly ReturnType<typeof sitePage>[];
}

export const SITE_METHODS: readonly SiteMethod[] = [
  { id: "youtube.video", pages: ["video"], site: "youtube", version: 1, purpose: "Current video details, duration, description excerpt, external links and loaded chapters", operation: "view", inputs: [], outcome: "Use only the verified current duration. If missing report unknown; never infer it from chapters or related videos." },
  { id: "youtube.comments", pages: ["video"], site: "youtube", version: 1, purpose: "Loaded video comments and visible replies", operation: "view", inputs: [], outcome: "Only rendered comments; scroll to load more." },
  { id: "youtube.videos", pages: ["videos"], site: "youtube", version: 1, purpose: "Loaded video cards, in order, with duration, channel and watch URL", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Excludes Shorts, ads and grouped results; partial list." },
  { id: "x.thread", pages: ["post"], site: "x", version: 1, purpose: "Focal post, quoted content, media and nearby posts with permalinks", operation: "view", inputs: [], outcome: "Nearby posts are not necessarily replies." },
  { id: "x.timeline", pages: ["timeline"], site: "x", version: 1, purpose: "Loaded feed or search results with post IDs and links", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only loaded items." },
  { id: "x.profile", pages: ["profile"], site: "x", version: 1, purpose: "Profile name, bio, pinned and recent loaded posts", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only this profile page." },
  { id: "x.bookmarks", pages: ["bookmarks"], site: "x", version: 1, purpose: "Read the open bookmarks list, deduplicate by post ID", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only loaded items; scroll then read again." },
  { id: "youtube.search", site: "youtube", version: 1, purpose: "Search YouTube videos", operation: "search", inputs: ["query"], outcome: "The results page contains the requested query; read actual results before choosing a video." },
  { id: "youtube.captions", pages: ["video", null], site: "youtube", version: 1, purpose: "Read the current YouTube video's caption tracks", operation: "captions", inputs: ["language (optional)", "query (optional phrase for timestamped matches)"], outcome: "Tracks belong to the current video; no captions and unavailable evidence are separate outcomes." },
  { id: "bilibili.search", site: "bilibili", version: 1, purpose: "Search Bilibili videos", operation: "search", inputs: ["query"], outcome: "The results page contains the requested query; read actual results before choosing a video." },
  { id: "bilibili.captions", site: "bilibili", version: 1, purpose: "Read the current Bilibili video's caption tracks", operation: "captions", inputs: ["language (optional code such as en or zh-CN; pass the language the user asked for)"], outcome: "Only the current video's player data is used; do not guess unsigned player API addresses." },
  { id: "x.search", site: "x", version: 1, purpose: "Search public posts on X", operation: "search", inputs: ["query"], outcome: "Read results or report a login/access barrier; opening the search URL alone is not success." },
  { id: "x.read-post", pages: ["post"], site: "x", version: 2, purpose: "Read the current post with quoted post, photos, links and time", operation: "post", inputs: [], outcome: "The post permalink matches the page's status ID; recommendations and replies are not the requested post." },
  { id: "flomo.add-memo", site: "flomo", version: 1, purpose: "Save a new memo to the user's flomo (opens flomo in a new tab when needed)", operation: "write", inputs: ["text (the memo exactly as the user wants it saved)", "source (optional true: the method appends the title and link of the page the user is reading)"], outcome: "observed only when the new memo is read back from the user's memo list; unconfirmed means do not send again, tell the user to check flomo; draft_present means nothing was saved because the user has unsent text there." },
];

export function siteOfUrl(value: string): SiteName | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const domain = (name: string) => host === name || host.endsWith(`.${name}`);
  if (domain("youtube.com") || host === "youtu.be") return "youtube";
  if (domain("bilibili.com")) return "bilibili";
  if (domain("x.com") || domain("twitter.com")) return "x";
  if (domain("flomoapp.com")) return "flomo";
  return null;
}

export function siteMethodsFor(value: string): readonly SiteMethod[] {
  const site = siteOfUrl(value);
  const page = sitePage(value);
  return SITE_METHODS.filter(m => m.site === site && (!m.pages || m.pages.includes(page)));
}

export interface RecordIntent { flomo: boolean; memory: boolean;  named: boolean }

const NAMES_FLOMO = /flomo|浮墨/i;
const NAMES_MEMORY = /记住|记(?:在|到|进)\s*(?:你的)?记忆|\bremember\b/i;
const RECORD_VERB = /记下|记一下|记一笔|记录(?:下来|一下)|帮我记|存下来|note (?:this|it|that) down|write (?:this|it|that) down/i;
const NOT_RECORD = /(?:不用|不要|别|无需|不必)(?:再)?(?:帮我)?(?:记|存)/;
const OTHER_PLACE = /(?:记|存)(?:到|进|在|入)(?!\s*(?:flomo|浮墨|记忆|你的记忆|这|那|里|下))\s*\S/i;
const PERSONAL_DATA = /电话|手机|号码|邮箱|地址|密码|口令|验证码|身份证|护照|银行卡|卡号|账号|@|\d{5,}/;

export function recordIntent(text: string): RecordIntent | null {
  if (!text.trim() || NOT_RECORD.test(text)) return null;
  const flomo = NAMES_FLOMO.test(text), memory = NAMES_MEMORY.test(text);
  if (flomo || memory) return flomo || !PERSONAL_DATA.test(text) ? { flomo, memory: memory && !PERSONAL_DATA.test(text), named: true } : null;
  if (!RECORD_VERB.test(text) || OTHER_PLACE.test(text)) return null;
  return { flomo: true, memory: !PERSONAL_DATA.test(text), named: false };
}

export function mentionedServiceUrls(text: string): string[] {
  return NAMES_FLOMO.test(text) || recordIntent(text)?.flomo ? ["https://v.flomoapp.com/mine"] : [];
}

export function siteMethodHint(value: string): string | null {
  const methods = siteMethodsFor(value);
  if (!methods.length) return null;
  const input = methods[0]!.inputs[0]?.split(" ")[0];
  if (sitePage(value)) {
    return "# Built-in website methods\nUse the page evidence already supplied when sufficient. For missing fields via browser_run: return await browser.siteMethod({id:" + JSON.stringify(methods[0]!.id) + (input && !methods[0]!.pages ? ', ' + input + ':"..."' : '') + "}). Read methods accept tabId. Check status, source and limits.\n" +
      methods.map(m => "- " + m.id + " (" + m.inputs.join(", ") + "): " + m.purpose + ". " + m.outcome).join("\n");
  }
  return `# Built-in website methods\nUse a matching method through browser_run: await browser.siteMethod({id:"${methods[0]!.id}"${input ? `,${input}:"..."` : ""}}). Methods are bundled with this extension, use the normal browser permissions, and verify the current site before acting. Read methods accept optional tabId; searches act on the current working tab. Only use a method when its purpose matches the user's request. Inspect its outcome and source; unavailable/partial results are not completion. If it fails, observe the page and change approach rather than repeating it.\n` + methods.map(method => `- ${method.id} v${method.version}: ${method.purpose}; inputs: ${method.inputs.join(", ") || "none"}; verify: ${method.outcome}`).join("\n");
}
