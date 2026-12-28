import type { ReadOptions } from "../../shared/site-collections.js";
import { parseTimedCaptions } from "../../shared/timed-captions.js";
import { canUsePageIndex, sitePage, type SiteView } from "../../shared/site-views.js";
import { SITE_METHODS, siteMethodsFor, siteOfUrl } from "../../shared/site-methods.js";
import type { ToolName } from "../../shared/protocol.js";

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : null;

interface MethodRuntime {
  call(name: ToolName, params: Fields): Promise<unknown>;
  check(): void;
}

function projectView(method: string, view: SiteView, seenIds: string[]): Fields {
  const missing = { status: "unavailable", reason: "No matching items on this page yet. Check the page before drawing a conclusion." };
  if (view.kind === "collection") {
    if (method.endsWith(".comments") || method === "bilibili.discussion") { // WHY: hardcode-ok Bilibili exposes a separate timed discussion panel.
      if (!view.comments?.length && !view.danmaku?.length) return missing;
      return { status: "partial", comments: view.comments, danmaku: view.danmaku, scope: "Loaded excerpts only. No assumption of completeness." };
    }
    const items = view.items.filter(v => !seenIds.includes(v.id));
    return { status: "partial", heading: view.heading, facts: view.facts, items, excerpt: view.excerpt, scope: view.scope,
      ...(view.nextOffset !== undefined ? {nextOffset:view.nextOffset} : {}) };
  }
  if (view.kind === "video") {
    const { comments, ...video } = view;
    if (method === "youtube.comments") return comments.length ? { status: "partial", videoId: video.videoId, comments, scope: "Loaded comments only, up to 15, excerpted." } : missing; // WHY: hardcode-ok Keep comment text out of the metadata-only command.
    return { ...video, status: video.author && video.duration ? "observed" : "partial", scope: video.duration ? "Loaded metadata and description excerpt, up to 100 chapters and 25 external links. Not a transcript." : "No verified total duration from this player or its metadata. Report duration unavailable. Chapters and related videos do not establish it." };
  }
  if (view.kind === "videos") {
    const videos = view.videos.filter(v => !seenIds.includes(v.id));
    return { status: "partial", videos, channel: view.channel, scope: "Loaded ordinary videos in DOM order, at most 30 unseen videos. Not a full playlist." };
  }
  const known = new Set(seenIds);
  const posts = view.posts.filter(p => {
    if (!p.statusId || known.has(p.statusId)) return false;
    known.add(p.statusId);
    return true;
  });
  if (method === "x.read-post" || method === "x.thread") {
    const id = new URL(view.url).pathname.match(/^\/\w+\/status\/(\d+)/)?.[1];
    const post = posts.find(p => p.statusId === id && p.permalink);
    if (!post || !id) return missing;
    if (method === "x.thread") return { status: "partial", post, nearby: posts.filter(p => p !== post), scope: "Loaded conversation in display order. Nearby posts may include recommendations; do not assume a reply relationship." };
    return { ...post, postId: id, url: view.url, author: post.authorHandle || post.authorName, publishedAt: post.timestamp,
      status: post.needsExpansion || !post.text ? "partial" : "observed", scope: "Only this rendered post. Media links do not establish media content." };
  }
  return { status: "partial", profile: view.profile, posts, scope: "Loaded slice only, at most 40 before deduplication. Scroll to load more. An empty slice is not proof of the end." };
}

function transcript(text: string, phrase?: string): { text: string; format: string } | null {
  const parsed = parseTimedCaptions(text);

  if (phrase && parsed) {
    const q = phrase.toLowerCase();
    const matches = parsed.cues.filter(cue => cue.text.toLowerCase().includes(q));
    return { format: parsed.format, text: matches.length
      ? matches.slice(0, 30).map(c => "[" + c.start + "s] " + c.text).join("\n") + (matches.length > 30 ? "\n[first 30 matches]" : "")
      : "No single cue matched. The phrase may span multiple cues." };
  }
  return parsed && { text: parsed.cues.map(cue => cue.text).join("\n"), format: parsed.format };
}

const READ_FLOMO = String.raw`(() => {
  const editor = document.querySelector('#fl_editor .tiptap');
  const memos = [...document.querySelectorAll('.memos-list .memo')].map(memo => {
    const link = memo.querySelector('a[href*="memo_id="]');
    const href = link ? (link.getAttribute('href') || link.href || '') : '';
    const match = href.match(/[?&]memo_id=([^&#]+)/);
    let id = null;
    if (match) { try { id = decodeURIComponent(match[1].replace(/\+/g, ' ')); } catch { id = match[1]; } }
    return { id, text: (memo.querySelector('.richText') ?? memo).innerText.trim() };
  }).filter(memo => memo.id);
  const bar = document.querySelector('#fl_editor .pin-right');
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const index = bar ? [...bar.children].findIndex(el => el.localName === 'svg' && el.classList.contains('saveBtn') && visible(el)) : -1;
  return { editor: !!editor, draft: editor ? editor.innerText.trim() : '', refused: /^(?:403|401|429)\b|forbidden|denied/i.test(document.title), signedOut: /login|signin/i.test(location.pathname) || !!document.querySelector('a[href*="login"], form [type="password"]'), memos, save: index >= 0 ? '#fl_editor .pin-right > :nth-child(' + (index + 1) + ')' : null };
})()`;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const squash = (text: string) => text.replace(/\s+/g, "");

async function addFlomoMemo(params: Fields, method: (typeof SITE_METHODS)[number], tab: Fields, call: (name: ToolName, args: Fields) => Promise<Fields | null>): Promise<Fields> {
  if (params.source !== undefined && typeof params.source !== "boolean") throw new Error("INVALID_ARGUMENT: source must be true or false");
  const memo = typeof params.text === "string" ? params.text.trim() : "";
  if (!memo || memo.length > 5000) throw new Error("INVALID_ARGUMENT: flomo.add-memo needs text of 1–5000 characters: the memo exactly as the user wants it saved");
  let tabId = Number(tab.id);
  let sourceUrl = String(tab.url);
  const from = params.source === true && siteOfUrl(sourceUrl) !== "flomo" && /^https?:/.test(sourceUrl) && !memo.includes(sourceUrl) ? `（来源：${String(tab.title ?? "").trim().slice(0, 200) || sourceUrl} ${sourceUrl}）` : "";
  const text = memo + from;
  if (siteOfUrl(sourceUrl) !== "flomo") {
    const opened = await call("open_tab", { url: "https://v.flomoapp.com/mine" });
    if (typeof opened?.tabId !== "number") return { method: method.id, version: method.version, status: "unavailable", reason: "flomo could not be opened." };
    tabId = opened.tabId;
    sourceUrl = String(opened.url ?? "https://v.flomoapp.com/mine");
  }
  const base = { method: method.id, version: method.version, tabId, sourceUrl };
  const read = async () => fields((await call("js", { tabId, code: READ_FLOMO }))?.value);
  let page = await read();
  for (let i = 0; i < 16 && !page?.editor; i++) { await pause(500); page = await read(); }
  if (!page?.editor) return { ...base, status: page?.signedOut ? "login_required" : "unavailable", reason: page?.signedOut ? "flomo is not signed in in this browser; nothing was saved." : page?.refused ? "flomo refused this browser (the page is an access error); nothing was saved." : "flomo's editor did not appear; nothing was saved." };
  if (page.draft && squash(String(page.draft)) !== squash(text)) return { ...base, status: "draft_present", reason: "flomo's editor holds text the user has not sent. It was left untouched and nothing was saved. Tell the user, and ask them to send or clear that draft first; do not clear or send it yourself." };
  const before = new Set((Array.isArray(page.memos) ? page.memos : []).map(memo => fields(memo)?.id));
  await call("fill", { tabId, target: "loc=css:#fl_editor .tiptap", value: text });
  page = await read();
  if (typeof page?.save !== "string") return { ...base, status: "partial", reason: "The text is in flomo's editor but its send button did not appear; nothing was sent." };
  await call("click", { tabId, target: `loc=css:${page.save}` });
  const wanted = squash(text).slice(0, 200);
  let shown: Fields | undefined;
  for (let i = 0; i < 20; i++) {
    await pause(500);
    page = await read();
    const added = (Array.isArray(page?.memos) ? page.memos : []).map(fields).find(memo => memo && !before.has(memo.id) && squash(String(memo.text)).includes(wanted));
    if (added) shown = added;
    if (added && !String(added.id).startsWith("local_")) return { ...base, status: "observed", memoId: added.id, text: String(added.text).slice(0, 500), scope: "Saved to the user's flomo (synced id) and read back from the memo list. Do not send it again." };
  }
  if (shown) return { ...base, status: "unconfirmed", reason: "The memo shows in flomo's list but has not synced to flomo's server yet. Do not send again; ask the user to check flomo." };
  return { ...base, status: "unconfirmed", reason: "Send was clicked but the new memo did not appear in the memo list. Do not send again; ask the user to check flomo." };
}

export async function runSiteMethod(params: Fields, runtime: MethodRuntime): Promise<Fields> {
  const method = SITE_METHODS.find(item => item.id === params.id);
  if (!method) throw new Error("INVALID_ARGUMENT: unknown built-in website method; use an id offered for the current site");
  if (Object.keys(params).some(key => !["id", "query", "tabId", "language", "text", "source", "seenIds", "section", "offset", "position", "memoId", "tag", "from", "until"].includes(key))) throw new Error("INVALID_ARGUMENT: siteMethod accepts only id, query, tabId, language, text, source, seenIds, section, offset, position, memoId, tag, from and until");
  if (params.tabId !== undefined && (!Number.isSafeInteger(params.tabId) || Number(params.tabId) <= 0)) throw new Error("INVALID_ARGUMENT: tabId must be a positive integer");
  const call = async (name: ToolName, args: Fields) => { runtime.check(); const value = await runtime.call(name, args); runtime.check(); return fields(value); };
  const tabs = await call("list_tabs", {});
  const listed = Array.isArray(tabs?.tabs) ? tabs.tabs.map(fields) : [];
  const bound = listed.find(item => item && (params.tabId === undefined ? item.working === true : item.id === params.tabId));
  const tab = bound ?? (params.tabId === undefined ? fields((await call("get_active_tab", {}))?.tab) : null);
  if (!tab || typeof tab.id !== "number" || typeof tab.url !== "string") throw new Error("IDENTITY_CHANGED: no matching working tab for the website method");
  if (method.operation === "write") return addFlomoMemo(params, method, tab, call);
  const tabId = tab.id;
  const sourceUrl = tab.url;
  if (siteOfUrl(sourceUrl) !== method.site) throw new Error("INVALID_ARGUMENT: this website method does not apply to the current page; no page action was performed");
  const base = { method: method.id, version: method.version, tabId, sourceUrl };
  const unchanged = async () => {
    const latest = await call("list_tabs", {});
    const same = Array.isArray(latest?.tabs) ? latest.tabs.map(fields).find(item => item?.id === tabId) : null;
    if (same?.url !== sourceUrl) throw new Error("IDENTITY_CHANGED: the page changed while reading; the old result was discarded");
  };

  if (method.operation === "search") {
    if (params.tabId !== undefined && tab.working !== true) throw new Error("INVALID_ARGUMENT: search methods only navigate the current working tab");
    if (typeof params.query !== "string" || !params.query.trim() || params.query.length > 500) throw new Error("INVALID_ARGUMENT: search query must contain 1–500 characters");
    const query = params.query.trim();
    const url = new URL(method.site === "youtube" ? "https://www.youtube.com/results" : method.site === "bilibili" ? "https://search.bilibili.com/all" : "https://x.com/search");
    url.searchParams.set(method.site === "youtube" ? "search_query" : method.site === "bilibili" ? "keyword" : "q", query);
    // WHY: bilibili.search 从 www.bilibili.com 跨子域跳到 search.bilibili.com；不传 inPlace 会被 keepUserPage 另开后台页，导致后续 snapshot 仍读原页。
    const navigation = await call("navigate", { tabId, url: url.href, inPlace: true });
    if (["timeout", "error_page", "download"].includes(String(navigation?.readiness))) return { ...base, status: "unavailable", reason: "The search page did not load normally.", navigation };
    const page = await call("snapshot", { tabId });
    const actual = typeof page?.url === "string" ? new URL(page.url) : null;
    const matches = actual && siteOfUrl(actual.href) === method.site && actual.searchParams.get(method.site === "youtube" ? "search_query" : method.site === "bilibili" ? "keyword" : "q") === query;
    return { ...base, status: matches ? "observed" : "unavailable", query, url: page?.url, text: page?.text ?? "", instruction: "Inspect the actual results and access barriers. Navigation is not proof that the requested content was found." };
  }

  if (method.operation === "post" || method.operation === "view") {
    return readViewMethod(method.id, params, sourceUrl, base, call, unchanged);
  }

  const phrase = captionPhrase(params.query);
  const result = await call("video_captions", { tabId });
  await unchanged();
  if (result?.identityVerified !== true) return { ...base, status: "unavailable", reason: "The current video's identity could not be verified.", evidence: result?.text ?? "" };
  const tracks = Array.isArray(result.captionTracks) ? result.captionTracks.map(fields).filter((item): item is Fields => !!item) : [];
  const language = params.language;
  if (language !== undefined && (typeof language !== "string" || language.length > 30)) throw new Error("INVALID_ARGUMENT: language must be a short caption language code");
  const readable = tracks.filter(item => typeof item.url === "string");
  const lang = (item: Fields) => String(item.lang ?? "").toLowerCase();
  const wanted = typeof language === "string" ? language.toLowerCase() : "";
  const ranked = [...readable].sort((a, b) => Number(a.auto === true) - Number(b.auto === true));
  const track = !wanted ? ranked[0] : ranked.find(item => lang(item) === wanted) ?? ranked.find(item => lang(item).split("-")[0] === wanted.split("-")[0]);
  const available = tracks.map(item => ({ language: item.lang, label: item.label, automatic: item.auto === true }));
  if (!track && !tracks.length && result.loginRequired === true) return { ...base, status: "login_required", reason: "The site only provides subtitles after sign-in and this browser is not signed in. This does not mean the video has no subtitles.", evidence: result.text };
  if (!track) return { ...base, ...noCaptionOutcome(tracks.length, result.lists), evidence: result.text, available };
  let body = await call("fetch", { url: track.url, method: "GET" });
  await unchanged();
  if (body?.ok !== true || typeof body.text !== "string") return { ...base, status: "unavailable", reason: "The player's caption URL could not be read.", httpStatus: body?.status, evidence: result.text };
  if (method.site === "youtube" && !String(body.text).trim()) {
    const timedtext = Array.isArray(result.timedtextUrls) ? result.timedtextUrls.filter((u): u is string => typeof u === "string") : [];
    const ownUrl = timedtext.filter(u => {
      try {
        const parsed = new URL(u);
        return parsed.origin === "https://www.youtube.com" && parsed.pathname === "/api/timedtext" && parsed.searchParams.get("v") === String(result.videoId) && parsed.searchParams.get("lang") === String(track.lang) && parsed.searchParams.has("pot"); // WHY: hardcode-ok 仅允许从 YouTube 播放器自己的官方 timedtext 地址读取字幕。
      } catch { return false; }
    }).pop() ?? null;
    if (!ownUrl) return { ...base, status: "unavailable", language: track.lang, automatic: track.auto === true, videoId: result.videoId, available, reason: "YouTube returned an empty caption body for this track. It loads once this track's captions (CC) have been turned on in the player; ask the user to turn them on, or turn them on only if the user asked you to operate the player." };
    body = await call("fetch", { url: ownUrl, method: "GET" });
    await unchanged();
    if (body?.ok !== true || typeof body.text !== "string") return { ...base, status: "unavailable", reason: "The player's caption URL could not be read.", httpStatus: body?.status, evidence: result.text };
  }
  const parsed = transcript(body.text, phrase);
  return { ...base, status: body.truncated === true || !parsed ? "partial" : "observed", language: track.lang, automatic: track.auto === true, videoId: result.videoId, ...(result.title ? { title: result.title } : {}), ...(result.part ? { part: result.part } : {}), trackSource: track.source, available, format: parsed?.format ?? "unparsed", text: parsed?.text ?? body.text, truncated: body.truncated === true, scope: "Caption text has already been fetched from this video's selected player track. For another language, call this method again with language from available. This is one source, not independent corroboration. Do not fetch the same track again. Automatic captions may contain transcription errors." };
}

function noCaptionOutcome(tracksCount: number, lists: unknown): { status: "partial" | "no_captions" | "unavailable"; reason: string } {
  if (tracksCount) return { status: "partial", reason: "No readable track matches the requested language; available lists the tracks this video has." };
  if (lists) return { status: "no_captions", reason: "Already checked the player via video_captions: this video's caption list is empty (no subtitles available). Report this directly without calling video_captions or probing subtitle APIs again." };

  return { status: "unavailable", reason: "No verified readable caption track was found." };
}

function captionPhrase(query: unknown): string | undefined {
  if (query === undefined) return undefined;
  if (typeof query !== "string" || !query.trim() || query.length > 200) throw new Error("INVALID_ARGUMENT: query must be a phrase of 1–200 characters");
  return query.trim();
}

async function readViewMethod(
  id: string, params: Fields, sourceUrl: string, base: Fields,
  call: (name: ToolName, args: Fields) => Promise<Fields | null>, unchanged: () => Promise<void>,
): Promise<Fields> {
  if (!siteMethodsFor(sourceUrl).some(m => m.id === id)) throw new Error("INVALID_ARGUMENT: this method needs a different page on the site");
  if (id.startsWith("zhihu.") || id.startsWith("flomo.")) { // WHY: hardcode-ok These two sites filter selected results in the isolated document, before returning text.
    const pick = readOptions(id,params);
    const data = await call("page_text", {tabId:base.tabId, siteView:id.endsWith(".comments") ? "discussion" : "read", pick});
    await unchanged();
    const view = data?.siteView as SiteView | undefined;
    const cleanBase = {...base, sourceUrl:sourceUrl.split(/[?#]/)[0]};
    if (!view || view.kind !== "collection" || view.url !== sourceUrl || view.page !== sitePage(sourceUrl) || data?.tabId !== base.tabId)
      return {...cleanBase,status:"unavailable",reason:"The selected site item could not be verified."};
    if (id === "flomo.read") return selectedMemo(view.items, pick, cleanBase);
    return {...cleanBase,...projectView(id,view,[])};
  }
  if (params.section === "text" && canUsePageIndex(sourceUrl)) {
    const offset = params.offset ?? 0;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 240_000) throw new Error("INVALID_ARGUMENT: invalid page text offset");
    const page = await call("page_text", { tabId: base.tabId, max: offset + 9000 });
    await unchanged();
    if (!page || page.url !== sourceUrl || page.tabId !== base.tabId || typeof page.text !== "string" || page.text.length <= offset) {
      return { ...base, status:"unavailable", reason:"No verified text at this offset. Inspect the page instead." };
    }
    const end = Math.min(page.text.length, offset + 9000);
    const more = typeof page.totalChars !== "number" || page.totalChars > end;
    const source = new URL(sourceUrl);
    const url = siteOfUrl(sourceUrl) === "xiaohongshu" ? source.origin + source.pathname : sourceUrl; // WHY: hardcode-ok Never project signed note query parameters.
    return { ...base, sourceUrl: url, url, text: page.text.slice(offset,end), offset, totalChars:page.totalChars,
      status: more || offset ? "partial" : "observed", ...(more && end <= 240_000 ? {nextOffset:end} : {}),
      scope:"Rendered main text. Read every requested segment before summarizing. A partial read is not the full page." };
  }
  if (params.section !== undefined || params.offset !== undefined) throw new Error("INVALID_ARGUMENT: section text and its offset are only available on indexed pages");
  const seen = params.seenIds ?? [];
  const priorId = id === "github.repositories" ? /^[\w.-]{1,100}\/[\w.-]{1,100}$/ : /^[\w-]{1,32}$/; // WHY: hardcode-ok Repository search returns owner/name pairs.
  if (!Array.isArray(seen) || seen.length > 500 || seen.some(v => typeof v !== "string" || !priorId.test(v))) throw new Error("INVALID_ARGUMENT: expected up to 500 prior IDs");
  const discussion = id === "x.thread" || (canUsePageIndex(sourceUrl) && (id.endsWith(".comments") || id.endsWith(".discussion")));
  const pick = id === "youtube.videos" && seen.length ? { seenIds: seen } : undefined; // WHY: hardcode-ok Skip already read cards before the video probe limits the list.
  const data = await call("page_text", { tabId: base.tabId, siteView: discussion ? "discussion" : "read", ...(pick ? {pick} : {}) });
  await unchanged();
  const view = data?.siteView as SiteView | undefined;
  if (!view || view.url !== sourceUrl) return { ...base, status: "unavailable", reason: "The requested page is not rendered or its identity could not be verified." };
  const result = { ...base, ...projectView(id, view, seen) };
  if (view.kind === "collection" && view.page.startsWith("note")) {
    const url = new URL(sourceUrl);
    result.sourceUrl = url.origin + url.pathname;
  }
  return result;
}

function readOptions(id:string,params:Fields): ReadOptions {
  const filters: Record<string, readonly string[]> = {
    "flomo.read": ["position", "memoId", "section", "offset"],
    "flomo.find": ["query", "tag", "from", "until"],
    "zhihu.read": ["query", "section", "offset"],
    "zhihu.answers": ["query"],
    "zhihu.comments": [],
  };
  const allowed = filters[id] ?? [];
  if (Object.keys(params).some(k => k !== "id" && k !== "tabId" && !allowed.includes(k))) {
    throw new Error("INVALID_ARGUMENT: unsupported selection for " + id);
  }
  const opts:ReadOptions={};
  if (id === "flomo.read") {
    if (params.memoId !== undefined) {
      if (params.position !== undefined || !isMemoRef(params.memoId)) throw new Error("INVALID_ARGUMENT: use a single memoId from this view");
      opts.memoId = params.memoId;
    } else {
      const n = params.position;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > 10_000) throw new Error("INVALID_ARGUMENT: select by memoId or a positive position");
      if (params.offset !== undefined && params.offset !== 0) throw new Error("INVALID_ARGUMENT: continuing a memo requires its memoId and original section");
      opts.position = n;
    }
  }
  if (params.section!==undefined) {
    const allowed=id==="flomo.read" ? ["text","bold","tags","links"] : ["text","links"];
    if (typeof params.section!=="string" || !allowed.includes(params.section)) throw new Error("INVALID_ARGUMENT: unsupported section");
    opts.section=params.section as ReadOptions["section"];
  }
  for(const key of ["query","tag","from","until"] as const){
    const value=params[key];
    if(value===undefined)continue;
    if (typeof value!=="string" || !value.trim() || value.length>160) throw new Error("INVALID_ARGUMENT: empty or overlong filter");
    if (key==="tag" && !value.trim().replace(/^#/,"").trim()) throw new Error("INVALID_ARGUMENT: tag cannot be empty");
    if (key==="from"||key==="until") {
      const parsed = new Date(value);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==value) throw new Error("INVALID_ARGUMENT: use YYYY-MM-DD");
    }
    opts[key]=value.trim();
  }
  if(id==="flomo.find"&&!opts.query&&!opts.tag&&!opts.from&&!opts.until)throw new Error("INVALID_ARGUMENT: supply a filter to search loaded memos");
  if (opts.from && opts.until && opts.from>opts.until) throw new Error("INVALID_ARGUMENT: reversed date interval");
  if (params.offset!==undefined) {
    if(typeof params.offset!=="number"||!Number.isSafeInteger(params.offset)||params.offset<0||params.offset>240_000) throw new Error("INVALID_ARGUMENT: invalid offset");
    opts.offset=params.offset;
  }
  return opts;
}

function isMemoRef(value: unknown): value is string {
  return typeof value === "string" && /^memo-[a-f0-9]{16}$/.test(value);
}

function selectedMemo(items: import("../../shared/site-collections.js").SiteItem[], pick: ReadOptions, base: Fields): Fields {
  const item=items[0];
  if (!item || items.length !== 1 || !isMemoRef(item.id) ||
      (pick.memoId ? item.id !== pick.memoId : item.position !== pick.position)) {
    return {...base,status:"unavailable",reason:"The requested saved memo could not be verified in this list."};
  }
  const section=pick.section ?? "text";
  const offset=pick.offset ?? 0;
  return {...base,memoId:item.id,position:item.position,date:item.date,section,text:item.title,offset,
    status:item.nextOffset!==undefined || offset ? "partial":"observed",
    ...(item.nextOffset!==undefined ? {nextOffset:item.nextOffset}:{}),
    scope:"Only the selected field of one rendered saved memo. A missing attachment or link is not an empty note."};
}
