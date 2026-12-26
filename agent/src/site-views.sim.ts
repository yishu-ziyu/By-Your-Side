import { test } from "node:test";
import assert from "node:assert/strict";
import { siteMethodHint, siteMethodsFor } from "../../shared/site-methods.js";
import { sitePage, sitePreview, type Post, type SiteView } from "../../shared/site-views.js";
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

function runtime(view: SiteView, next = view.url) {
  const calls: string[] = [];
  return { calls, check() {}, async call(name: string, args: Record<string, unknown>) {
    calls.push(name);
    if (name === "list_tabs") return {tabs: [{id: 1, working: true, url: calls.length === 1 ? view.url : next}]};
    assert.equal(name, "page_text");
    assert.deepEqual(args, {tabId: 1, siteView: "read"});
    return {siteView: view};
  }};
}

test("only matching page kinds receive the read commands; no route leaks into unrelated sites", () => {
  assert.equal(sitePage("https://x.com.malicious.example/k/status/123"), null);
  assert.equal(sitePage("https://www.youtube.com.example.org/watch?v=id"), null);
  assert.equal(sitePage("https://x.com/messages"), null);
  assert.equal(sitePage("https://x.com/i/bookmarks"), "bookmarks");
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
  const nearby = await runSiteMethod({id: "x.thread"}, runtime(thread));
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
  const comments=await runSiteMethod({id:"youtube.comments"},runtime(video));
  assert.deepEqual(comments.comments,video.comments);
  assert.equal((await runSiteMethod({id:"youtube.comments"},runtime({...video,comments:[]}))).status,"unavailable");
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
  const result = await runSiteMethod({id:"youtube.videos",seenIds:["b"]},runtime(list));
  assert.deepEqual(result.videos,[list.videos[0],list.videos[2]]);
  await assert.rejects(runSiteMethod({id:"youtube.videos",seenIds:["a".repeat(500)]},runtime(list)),/prior IDs/);
});

test("read-only method cannot run when snapshot permission is disabled",async()=>{
  const host = runtime(thread);
  const tool = createBrowserTools(host as never, undefined, (name: string) => name === "tabs").find(t => t.name === "browser_run")!;
  await assert.rejects(tool.execute("s",{code:'return await browser.siteMethod({id:"x.read-post"})'} as never,undefined,undefined,undefined as never),/snapshot/);
  assert.ok(!host.calls.includes("page_text"));
});
