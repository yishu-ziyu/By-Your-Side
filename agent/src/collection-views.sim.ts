import assert from "node:assert/strict";
import { test } from "node:test";
import type { SiteCollection } from "../../shared/site-collections.js";
import { siteMethodsFor } from "../../shared/site-methods.js";
import { sitePage, sitePreview } from "../../shared/site-views.js";
import { runSiteMethod } from "./site-methods.js";

const kind = (url: string) => siteMethodsFor(url).map(m => m.id);
test("offers only the tools for the current view, including localized paths", () => {
  assert.equal(sitePage("https://www.bilibili.com/zh-Hans/video/BV123XYZ/?p=2"), "biliVideo");
  assert.equal(sitePage("https://search.bilibili.com/zh-Hans/all?keyword=birds"),"biliList");
  assert.equal(sitePage("https://space.bilibili.com/25/favlist"),"biliFavorites");
  assert.equal(sitePage("https://space.bilibili.com/25/video"),"biliSpace");
  assert.ok(kind("https://www.bilibili.com/video/BV123XYZ").includes("bilibili.captions"));
  assert.deepEqual(kind("https://github.com/cli/cli"),["github.repository"]);
  assert.deepEqual(kind("https://github.com/cli/cli/releases/tag/v1.1"),["github.releases"]);
  assert.deepEqual(kind("https://github.com/cli/cli/pull/55/files"),["github.discussion"]);
  assert.deepEqual(kind("https://github.com/cli/cli/blob/trunk/go.mod"),["github.files"]);
  assert.deepEqual(kind("https://github.com/search?q=cli&type=repositories"),["github.repositories"]);
  assert.deepEqual(kind("https://www.xiaohongshu.com/search_result?keyword=test"),["xiaohongshu.notes"]);
  assert.equal(sitePage("https://www.xiaohongshu.com/user/profile/123456789012345678901234"),"notebook");
  for (const url of ["https://www.xiaohongshu.com/website-login/error","https://github.com/settings/tokens",
    "https://github.com.invalid/cli/cli","https://github.com/cli/cli/settings","https://other.bilibili.com/video/BV123", "file:///video/BV123"]) assert.equal(sitePage(url),null,url);
});

const sample: SiteCollection = {
  kind:"collection", page:"note",url:"https://www.xiaohongshu.com/explore/123456789012345678901234?from=feed",
  heading:"A note",facts:{author:"author",distinctSlides:2},scope:"partial",items:[{id:"1",title:"first"},{id:"2",title:"second"}],
  comments:[{id:"c",title:"A reply",author:"reader"}],excerpt:"A note body",
};
function runtime(data: SiteCollection, last = data.url) {
  let tabReads = 0;
  return {check() {},async call(name: string, args: Record<string,unknown>) {
    if (name === "list_tabs") return { tabs:[{id:4,url:tabReads++ === 0 ? data.url : last,working:true}] };
    assert.equal(name,"page_text");
    assert.deepEqual(args,{tabId:4,siteView:"read"});
    return {siteView:data};
  }};
}
test("note content never incorporates comment images, replies or URL query parameters",async()=>{
  const data=await runSiteMethod({id:"xiaohongshu.note"},runtime(sample));
  assert.equal(data.sourceUrl,sample.url.split("?")[0]);
  assert.deepEqual(data.items,sample.items);
  assert.doesNotMatch(sitePreview(sample)+JSON.stringify(data),/A reply|from=feed/);
  const comments=await runSiteMethod({id:"xiaohongshu.comments"},runtime(sample));
  assert.deepEqual(comments.comments,sample.comments);
  assert.equal(comments.items,undefined);
  assert.equal((await runSiteMethod({id:"xiaohongshu.comments"},runtime({...sample,comments:[]}))).status,"unavailable");
  await assert.rejects(runSiteMethod({id:"xiaohongshu.notes"},runtime(sample)),/different page/);
  await assert.rejects(runSiteMethod({id:"xiaohongshu.note"},runtime(sample,"https://www.xiaohongshu.com/explore")),/IDENTITY_CHANGED/);
});
test("video cards keep page order and honor prior IDs; supplementary text has a bounded size",async()=>{
  const feed:SiteCollection={...sample,page:"biliList",url:"https://search.bilibili.com/all?keyword=learning",items:
    Array.from({length:30},(_,i)=>({id:"BV"+i,title:"Title "+i,duration:"12:01",author:"Teacher"}))};
  const read=await runSiteMethod({id:"bilibili.videos",seenIds:["BV0"]},runtime(feed));
  assert.deepEqual(read.items,feed.items.slice(1));
  const preview=sitePreview(feed);
  assert.match(preview,/BV0 .*Title 0 .*Teacher .*12:01/);
  assert.match(preview,/preview shortened/);
  assert.doesNotMatch(preview,/Title 19/);
  assert.equal(read.status,"partial");
});
test("Bilibili timed discussion and captions are independent",async()=>{
  const movie:SiteCollection={...sample,page:"biliVideo",url:"https://www.bilibili.com/video/BV123",danmaku:["0:01 hi"]};
  const read=await runSiteMethod({id:"bilibili.discussion"},runtime(movie));
  assert.deepEqual(read.danmaku,movie.danmaku);
  assert.deepEqual(read.comments,movie.comments);
  assert.doesNotMatch(JSON.stringify(await runSiteMethod({id:"bilibili.video"},runtime(movie))),/0:01 hi|A reply/);
});
