import { canUsePageIndex, sitePage } from "./site-views.js";

export type SiteName = "youtube" | "bilibili" | "x" | "flomo" | "github" | "xiaohongshu" | "zhihu";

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
  { id:"flomo.read", pages:["memos"], site:"flomo", version:1, operation:"view", purpose:"Read the indicated memo or select by 1-based position (newest first) for a fresh read", inputs:["memoId or position","section: text|bold|links|tags","offset with memoId"], outcome:"Never includes a draft." },
  { id:"flomo.find", pages:["memos"], site:"flomo", version:1, operation:"view", purpose:"Filter loaded saved memos locally by keyword, tag or date. For each matching excerpt use its id as memoId", inputs:["query","tag","from, until (YYYY-MM-DD)"], outcome:"Empty result only applies to this list." },
  { id:"zhihu.read", pages:["zhAnswer","zhArticle"], site:"zhihu", version:1, operation:"view", purpose:"Read the specified answer or column article; query chooses a heading or matching paragraphs", inputs:["query (optional)","section: text|links","offset"], outcome:"Check item identity and truncation." },
  { id:"zhihu.answers", pages:["zhQuestion","zhSearch"], site:"zhihu", version:1, operation:"view", purpose:"List loaded answer or search previews with their author and own URL", inputs:["query (optional)"], outcome:"Loaded results only." },
  { id:"zhihu.comments", pages:["zhAnswer","zhArticle"], site:"zhihu", version:1, operation:"view", purpose:"Loaded comments under this item only; question comments are separate", inputs:[], outcome:"An unloaded thread is not an empty thread." },
  { id: "bilibili.video", pages: ["biliVideo"], site: "bilibili", version: 1, purpose: "Current BV, author, part, time, ordered episode links and description", operation: "view", inputs: [], outcome: "Only verified multi-part lists have P numbers and links." },
  { id: "bilibili.discussion", pages: ["biliVideo"], site: "bilibili", version: 1, purpose: "Loaded comments and visible timed danmaku", operation: "view", inputs: [], outcome: "Rendered entries only. They are not captions." },
  { id: "bilibili.videos", pages: ["biliList", "biliSpace", "biliFavorites"], site: "bilibili", version: 1, purpose: "Read loaded videos, uploader, duration, date and URL in page order", operation: "view", inputs: ["seenIds (optional)"], outcome: "No assurance that all results or favorites are loaded." },
  { id: "github.repository", pages: ["repository"], site: "github", version: 1, purpose: "Default branch, license, file links, release, README excerpt and docs links", operation: "view", inputs: [], outcome: "Root files and README references differ." },
  { id: "github.releases", pages: ["releases"], site: "github", version: 1, purpose: "Tags, UTC release dates, release URLs, Latest and loaded assets", operation: "view", inputs: [], outcome: "Use only explicit Latest labels." },
  { id: "github.discussion", pages: ["issue"], site: "github", version: 1, purpose: "Current issue or PR status, description and rendered comment links", operation: "view", inputs: [], outcome: "Closing an issue does not establish a release." },
  { id: "github.files", pages: ["code"], site: "github", version: 1, purpose: "Selected file or directory and links to rendered files", operation: "view", inputs: [], outcome: "Read the page text for code." },
  { id: "github.repositories", pages: ["repoSearch"], site: "github", version: 1, purpose: "Repository results and links", operation: "view", inputs: ["seenIds (optional)"], outcome: "Loaded results only." },
  { id: "xiaohongshu.note", pages: ["note"], site: "xiaohongshu", version: 1, purpose: "Current note, author, tags, text, and distinct carousel positions", operation: "view", inputs: [], outcome: "Do not infer image content or count comment pictures." },
  { id: "xiaohongshu.comments", pages: ["note"], site: "xiaohongshu", version: 1, purpose: "Loaded top-level comments and replies with author flags", operation: "view", inputs: [], outcome: "Excerpted comments only." },
  { id: "xiaohongshu.notes", pages: ["notes", "notebook"], site: "xiaohongshu", version: 1, purpose: "Loaded note cards, author, date, likes and profile info", operation: "view", inputs: ["seenIds (optional)"], outcome: "Use the rendered cards to open notes. No hidden share parameters." },
  { id: "youtube.video", pages: ["video"], site: "youtube", version: 1, purpose: "Current video details, duration, description excerpt, external links and loaded chapters", operation: "view", inputs: [], outcome: "Use only the verified current duration. If missing report unknown; never infer it from chapters or related videos." },
  { id: "youtube.comments", pages: ["video"], site: "youtube", version: 1, purpose: "Loaded video comments and visible replies", operation: "view", inputs: [], outcome: "Only rendered comments; scroll to load more." },
  { id: "youtube.videos", pages: ["videos"], site: "youtube", version: 1, purpose: "Loaded video cards, in order, with duration, channel and watch URL", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Excludes Shorts, ads and grouped results; partial list." },
  { id: "x.thread", pages: ["post"], site: "x", version: 1, purpose: "Focal post, quoted content, media and nearby posts with permalinks", operation: "view", inputs: [], outcome: "Nearby posts are not necessarily replies." },
  { id: "x.timeline", pages: ["timeline"], site: "x", version: 1, purpose: "Loaded feed or search results with post IDs and links", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only loaded items." },
  { id: "x.profile", pages: ["profile"], site: "x", version: 1, purpose: "Profile name, bio, pinned and recent loaded posts", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only this profile page." },
  { id: "x.bookmarks", pages: ["bookmarks"], site: "x", version: 1, purpose: "Read the open bookmarks or likes history list, deduplicate by post ID", operation: "view", inputs: ["seenIds (optional list of IDs to skip)"], outcome: "Only loaded items; scroll then read again." },
  { id: "youtube.search", site: "youtube", version: 1, purpose: "Search YouTube videos", operation: "search", inputs: ["query"], outcome: "The results page contains the requested query; read actual results before choosing a video." },
  { id: "youtube.captions", pages: ["video", null], site: "youtube", version: 1, purpose: "Read the current YouTube video's caption tracks", operation: "captions", inputs: ["language (optional)", "query (optional phrase for timestamped matches)"], outcome: "Tracks belong to the current video; no captions and unavailable evidence are separate outcomes." },
  { id: "bilibili.search", site: "bilibili", version: 1, purpose: "Search Bilibili videos", operation: "search", inputs: ["query"], outcome: "The results page contains the requested query; read actual results before choosing a video." },
  { id: "bilibili.captions", pages: ["biliVideo", null], site: "bilibili", version: 1, purpose: "Read the current Bilibili video's caption tracks", operation: "captions", inputs: ["language (optional code such as en or zh-CN; pass the language the user asked for)"], outcome: "Only the current video's player data is used; do not guess unsigned player API addresses." },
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
  if (host === "github.com") return "github"; // WHY: hardcode-ok Limit repository tools to GitHub itself.
  if (host === "xiaohongshu.com" || host === "www.xiaohongshu.com") return "xiaohongshu"; // WHY: hardcode-ok Match the public Rednote web app only.
  if (["zhihu.com","www.zhihu.com","zhuanlan.zhihu.com"].includes(host)) return "zhihu"; // WHY: hardcode-ok Match only the question site and official column host.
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
const NAMES_MEMORY = /记住|(?:记录?|保存|存)(?:在|到|进|入)\s*(?:你的)?记忆|\bremember\b/i; // WHY: hardcode-ok 明确写入记忆时不能附带写入外部服务。
const RECORD_VERB = /记下|记一下|记一笔|记录(?:下来|一下)|帮我记|存下来|note (?:this|it|that) down|write (?:this|it|that) down/i;
const NOT_RECORD = /(?:不用|不要|别|无需|不必)(?:再)?(?:帮我)?(?:记|存)/;
const OTHER_PLACE = /(?:记录?|保存|存)(?:到|进|在|入)(?!\s*(?:flomo|浮墨|记忆|你的记忆|这|那|里|下))\s*\S/i; // WHY: hardcode-ok 明确指定保存目的地时必须禁用默认双写。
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
  if (canUsePageIndex(value)) {
    const primary = methods[0]!.id;
    const page = sitePage(value);
    if (page === "memos") return [
      "# Loaded saved memos, most recent first. Do not count pin order or read the draft.",
      'For requested body fields only: return await browser.siteMethod({id:"flomo.read",position:1,section:"text"}) via browser_run. Use position only to pick by current rank. For an indexed memo use its memoId. For a find result pass memoId:item.id instead of position. The requested field is in result.text. To continue, keep the same section and pass memoId:result.memoId and offset:result.nextOffset. If the item disappeared, report it or search again. Never use a write method for retrieval. Empty or partial results do not establish the entire notebook.',
      ...methods.map(m => m.id + " (" + m.inputs.join(", ") + "): " + m.purpose),
    ].join("\n");
    if (page === "zhQuestion" || page === "zhSearch") return [
      "# Loaded question or search results",
      'For more previews use return await browser.siteMethod({id:"zhihu.answers"}) via browser_run. Filter with query if requested. Read an individual answer or article at its own URL. A preview is not the full item.',
    ].join("\n");
    if (page === "zhAnswer" || page === "zhArticle") return [
      "# Only the selected item: distinguish its author and counters from the question.",
      'Use the supplied evidence if sufficient. For missing text use return await browser.siteMethod({id:"zhihu.read",query:"<heading>"}) via browser_run. The selection is in result.excerpt. Omit query for the whole loaded item. While result.nextOffset exists, pass it as offset with the same selection. Use section:"links" for links, or zhihu.comments for displayed comments.',
    ].join("\n");
    const guidance = page === "post" ? "Use x.thread only when the supplied posts do not cover the discussion you need. Use x.read-post for more of the post itself."
      : page === "video" ? "For speech use youtube.captions; titles and chapters are not the transcript. Comments require youtube.comments. If total duration is unknown after the host checked the player and metadata, report it as unavailable. Never substitute a remembered or estimated time."
      : "For comments choose the discussion method.";
    return [
      "# Page-specific reads via browser_run",
      'Use supplied index fields directly. For more loaded entries call return await browser.siteMethod({id:"' + primary + '"}). For page prose use the same call with section:"text" and follow nextOffset if needed. ' + guidance + " Read calls accept tabId. Check the source and limits.",
      ...methods.map(m => m.id + " (" + m.inputs.join(", ") + "): " + m.purpose),
    ].join("\n");
  }
  if (sitePage(value)) {
    return "# Built-in website methods\nUse the page evidence already supplied when sufficient. For missing fields via browser_run: return await browser.siteMethod({id:" + JSON.stringify(methods[0]!.id) + (input && !methods[0]!.pages ? ', ' + input + ':"..."' : '') + "}). Read methods accept tabId. Check status, source and limits.\n" +
      methods.map(m => "- " + m.id + " (" + m.inputs.join(", ") + "): " + m.purpose + ". " + m.outcome).join("\n");
  }
  return `# Built-in website methods\nUse a matching method through browser_run: await browser.siteMethod({id:"${methods[0]!.id}"${input ? `,${input}:"..."` : ""}}). Methods are bundled with this extension, use the normal browser permissions, and verify the current site before acting. Read methods accept optional tabId; searches act on the current working tab. Only use a method when its purpose matches the user's request. Inspect its outcome and source; unavailable/partial results are not completion. If it fails, observe the page and change approach rather than repeating it.\n` + methods.map(method => `- ${method.id} v${method.version}: ${method.purpose}; inputs: ${method.inputs.join(", ") || "none"}; verify: ${method.outcome}`).join("\n");
}
