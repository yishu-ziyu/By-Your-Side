import { test } from "node:test";
import assert from "node:assert/strict";
import { siteMethodHint, siteMethodsFor } from "../../shared/site-methods.js";
import { canUsePageIndex, sitePage, sitePreview, type Post, type SiteView } from "../../shared/site-views.js";
import { xFetcher } from "../../shared/site-fetchers/x.js";
import { createBrowserTools } from "./tools.js";
import { runSiteMethod } from "./site-methods.js";

const url = "https://x.com/k/status/123";
const post: Post = { statusId: "123", permalink: url, text: "Main", timestamp: "2026-12-24 12:00:00 UTC", quoted: {
  text: "Quote", statusId: "456", permalink: "https://x.com/q/status/456", photos: ["https://x.com/q/status/456/photo/1"] } };
const reply: Post = { statusId: "777", text: "Reply", permalink: "https://x.com/r/status/777" };
const thread: SiteView = { kind: "x", posts: [reply, post, reply], url };
const video: SiteView = { kind: "video", url: "https://www.youtube.com/watch?v=abcde123456", videoId: "abcde123456",
  title: "Title", author: "Author", duration: "", description: "intro", chapters: [{time:"0:00",title:"Intro"}],
  links: [{label:"More",url:"https://example.org/learn"}], comments: [{author:"viewer",text:"private-to-comments",pinned:false,creator:false}] };

function runtime(view: SiteView, next = view.url, mode: "discussion" | "read" = "read", seenIds?: string[]) {
  const calls: string[] = [];
  return { calls, check() {}, async call(name: string, args: Record<string, unknown>) {
    calls.push(name);
    if (name === "list_tabs") return {tabs: [{id: 1, working: true, url: calls.length === 1 ? view.url : next}]};
    assert.equal(name, "page_text");
    assert.deepEqual(args, {tabId: 1, siteView: mode, ...(seenIds ? {pick:{seenIds}} : {})});
    return {siteView: view};
  }};
}

test("only matching page kinds receive the read commands; no route leaks into unrelated sites", () => {
  assert.equal(sitePage("https://x.com.malicious.example/k/status/123"), null);
  assert.equal(sitePage("https://www.youtube.com.example.org/watch?v=id"), null);
  assert.equal(sitePage("https://x.com/messages"), null);
  assert.equal(sitePage("https://x.com/i/bookmarks"), "bookmarks");
  assert.equal(sitePage("https://x.com/i/history"), "bookmarks");
  assert.equal(sitePage("https://x.com/i/history/likes"), "bookmarks");
  assert.equal(sitePage("https://x.com/i/history/settings"), null);
  assert.equal(sitePage("https://www.youtube.com/@channel/videos"), "videos");
  assert.ok(!siteMethodHint("https://x.com/home")!.includes("x.read-post"));
  assert.deepEqual(siteMethodsFor("https://www.youtube.com/results?search_query=birds").map(m=>m.id), ["youtube.videos","youtube.search"]);
  assert.deepEqual(siteMethodsFor("https://www.bilibili.com/").map(m=>m.id), ["bilibili.search","bilibili.captions"]);
});

test("matching the post ID excludes replies, preserves quoted links and refuses stale reads", async () => {
  const main = await runSiteMethod({id: "x.read-post"}, runtime(thread));
  assert.equal(main.text,"Main");
  assert.deepEqual(main.quoted,post.quoted);
  assert.doesNotMatch(JSON.stringify(main),/Reply/);
  const nearby = await runSiteMethod({id: "x.thread"}, runtime(thread,url,"discussion"));
  assert.equal(nearby.status,"partial");
  assert.deepEqual(nearby.nearby,[reply]);
  assert.equal((await runSiteMethod({id:"x.read-post"},runtime({...thread,posts:[reply]}))).status,"unavailable");
  await assert.rejects(runSiteMethod({id:"x.read-post"},runtime(thread,url+"4")),/IDENTITY_CHANGED/);
  await assert.rejects(runSiteMethod({id:"x.bookmarks"},runtime(thread)),/different page/);
});

test("bookmark slices deduplicate IDs across reads without implying completeness", async () => {
  const page = {...thread, url: "https://x.com/i/bookmarks"};
  const list = await runSiteMethod({id:"x.bookmarks",seenIds:["123"]},runtime(page));
  assert.deepEqual(list.posts,[reply]);
  assert.equal(list.status,"partial");
});

test("first-turn X text retains the post, quoted picture and reply links",async () => {
  const read = (tweets:Post[]) => xFetcher.fetch({url:new URL(url),title:"",max:5000,signal:new AbortController().signal,
    fetchSameSession:async()=>null,readPageProbe:async<T,>()=>({url,tweets}) as T});
  const result = await read(thread.posts);
  assert.ok(result);
  assert.ok(result.text.includes(url));
  assert.ok(result.text.includes("https://x.com/q/status/456/photo/1"));
  assert.ok(result.text.includes(reply.permalink!));
  assert.equal(await read([reply]),null);
});

test("current video details keep duration unknown, chapters and clean links separate from comments", async () => {
  const summary = sitePreview(video);
  assert.match(summary,/Duration unavailable/);
  assert.match(summary,/0:00 Intro/);
  assert.match(summary,/https:\/\/example.org\/learn/);
  const result=await runSiteMethod({id:"youtube.video"},runtime(video));
  assert.equal(result.status,"partial");
  assert.doesNotMatch(JSON.stringify(result)+summary,/private-to-comments/);
  const comments=await runSiteMethod({id:"youtube.comments"},runtime(video,video.url,"discussion"));
  assert.deepEqual(comments.comments,video.comments);
  assert.equal((await runSiteMethod({id:"youtube.comments"},runtime({...video,comments:[]},video.url,"discussion"))).status,"unavailable");
});

test("browser_run can read a site view under the normal snapshot permission",async()=>{
  const host=runtime(thread);
  const tool=createBrowserTools(host as never,undefined,(name: string) => name === "tabs" || name === "snapshot").find(t=>t.name==="browser_run")!;
  const result=await tool.execute("s",{code:'return await browser.siteMethod({id:"x.read-post"})'} as never,undefined,undefined,undefined as never);
  assert.ok(host.calls.includes("page_text"));
  assert.match(JSON.stringify(result.content),/Main/);
});

test("caption query keeps cue time and full transcript remains available", async () => {
  const host = {
    check() {},
    async call(name: string) {
      if (name === "list_tabs") return { tabs: [{ id: 1, working: true, url: video.url }] };
      if (name === "video_captions") return { identityVerified: true, videoId: video.videoId, captionTracks: [{ lang: "en", url: "https://example.org/cues" }] };
      assert.equal(name, "fetch");
      return { ok: true, text: JSON.stringify({events:[
        {tStartMs: 100, segs:[{utf8:"Opening title"}]}, {tStartMs:62400, segs:[{utf8:"Hidden layers"}]},
      ]}) };
    },
  };
  const found = await runSiteMethod({ id: "youtube.captions", query: "LAYERS" }, host);
  assert.equal(found.text, "[62.4s] Hidden layers");
  const transcript = await runSiteMethod({ id: "youtube.captions" }, host);
  assert.equal(transcript.text, "Opening title\nHidden layers");
});

test("seen IDs exclude only requested videos and keep the rendered order",async()=>{
  const list: SiteView = {kind:"videos",url:"https://www.youtube.com/results?search_query=botany",
    videos:["a","b","c"].map(id => ({id,title:id,channel:"Study",duration:"1:03",metadata:"",url:"https://www.youtube.com/watch?v="+id}))};
  const result = await runSiteMethod({id:"youtube.videos",seenIds:["b"]},runtime(list,list.url,"read",["b"]));
  assert.deepEqual(result.videos,[list.videos[0],list.videos[2]]);
  await assert.rejects(runSiteMethod({id:"youtube.videos",seenIds:["a".repeat(500)]},runtime(list)),/prior IDs/);
});

test("read-only method cannot run when snapshot permission is disabled",async()=>{
  const host = runtime(thread);
  const tool = createBrowserTools(host as never, undefined, (name: string) => name === "tabs").find(t => t.name === "browser_run")!;
  await assert.rejects(tool.execute("s",{code:'return await browser.siteMethod({id:"x.read-post"})'} as never,undefined,undefined,undefined as never),/snapshot/);
  assert.ok(!host.calls.includes("page_text"));
});

test("post preview matches the URL and keeps the quotation separately attributed without reading replies",()=>{
  const preview=sitePreview({...thread,posts:[reply,{...post,engagement:"5 likes",photos:[url+"/photo/1"]}]});
  assert.match(preview,/Current post.*123/);
  assert.match(preview,/Quoted post.*456/);
  assert.match(preview,/5 likes/);
  assert.ok(preview.includes("123/photo/1")&&preview.includes("456/photo/1"));
  assert.doesNotMatch(preview,/Reply|777/);
  assert.equal(sitePreview({...thread,posts:[reply]}),"");
  assert.match(sitePreview({...thread,posts:[{...post,text:"A".repeat(2600)+"tail"}]}),/excerpt/);
  assert.ok(!sitePreview({...thread,posts:[{...post,text:"A".repeat(2600)+"tail"}]}).includes("tail"));
});

test("only recognized routes get a bounded first read",()=>{
  for(const address of [url,video.url,"https://x.com/i/bookmarks","https://x.com/i/history","https://x.com/i/history/likes","https://www.youtube.com/results?search_query=how"]) assert.ok(canUsePageIndex(address));
  for(const address of [url+"/photo/1","https://x.com/messages","https://x.com/p/article/456","https://www.youtube.com/watch?v=short","https://www.youtube.com/shorts/123","https://x.com.example.net/test/status/8"]) assert.ok(!canUsePageIndex(address));
  assert.ok(canUsePageIndex("https://github.com/cli/cli/releases"));
  assert.ok(!canUsePageIndex("https://github.com/cli/cli/issues/5"));
});

test("home and bookmarks previews stay bounded and remove duplicate post links",()=>{
  const feed = {...thread,url:"https://x.com/home",posts:[post,post,reply]};
  const summary=sitePreview(feed);
  assert.equal(summary.split("Main").length,2);
  assert.doesNotMatch(summary,/Quote/);
  assert.match(summary,/Reply/);
});

test("chapter and link budgets never cut a URL or import comment contents",()=>{
  const longUrl="https://example.com/"+"s".repeat(479);
  const summary=sitePreview({...video,chapters:Array.from({length:40},(_,i)=>({time:i+":00",title:"Title".repeat(21)})),links:[{label:"one",url:longUrl},{label:"two",url:longUrl.replace("example","another")},{label:"three",url:longUrl}]});
  assert.match(summary,/Index shortened/);
  assert.ok(summary.includes(longUrl));
  assert.ok(!summary.includes("Description link: three"));
  assert.doesNotMatch(summary,/private-to-comments/);
  assert.ok(summary.length<3200);
});

test("chapter ranks are reversible only when the panel and player agree",()=>{
  const chapters=Array.from({length:14},(_,i)=>({title:"Section "+(i+1),time:i+":00"}));
  const text=sitePreview({...video,chapters,chapterCount:14});
  assert.match(text,/#12 \(from end: 3\) 11:00 Section 12/);
  assert.match(text,/#14 \(from end: 1\) 13:00 Section 14/);
  const partial=sitePreview({...video,chapters:chapters.slice(0,8)});
  assert.doesNotMatch(partial,/from end:|Verified chapter count/);
  assert.match(partial,/total unverified/);
});

test("a blocked player with chapters gives no guessed total duration",async()=>{
  const blocked={...video,durationStatus:"player_error" as const};
  const meta=await runSiteMethod({id:"youtube.video"},runtime(blocked));
  assert.equal(meta.status,"partial");
  assert.equal(meta.duration,"");
  assert.match(String(meta.scope),/Report duration unavailable/);
  assert.match(sitePreview(blocked),/Player shows an error/);
  assert.match(siteMethodHint(video.url)!,/Never substitute a remembered/);
});

test("only short separately identified context fits beside a post; large threads defer",()=>{
  const brief=sitePreview({...thread,nearby:[reply]});
  assert.ok(brief.includes("Separate posts shown below"));
  assert.ok(brief.indexOf("Reply")>brief.indexOf("Quoted post"));
  const large=sitePreview({...thread,nearby:Array.from({length:4},()=>({...reply,text:"z".repeat(310)}))});
  assert.ok(!large.includes("zzzzz"));
  assert.ok(large.includes("x.thread"));
});

test("媒体叠层保留主帖讨论", async () => {
  for (const route of ["/photo/1", "/video/1"]) {
    const media = {...thread, url: url + route};
    const nearby = await runSiteMethod({id: "x.thread"}, runtime(media, media.url, "discussion"));
    assert.deepEqual(nearby.nearby, [reply]);
  }
});
