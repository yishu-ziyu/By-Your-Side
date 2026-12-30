import { strict as assert } from "node:assert";
import test from "node:test";
import { probeBili } from "./bilibili.js";
import { probeNotes } from "./rednote.js";
import { sitePreview } from "../../../../../shared/site-views.js";

function sampleEpisode({count=40, current=29, requested=current, selected=current, loaded=count}: {count?:number;current?:number;requested?:number;selected?:number;loaded?:number}={}) {
  const location=new URL("https://www.bilibili.com/video/BV123/?p="+requested);
  const parts=Array.from({length:loaded},(_,i)=>({
    matches:()=>i+1===selected,
    querySelector:(s:string)=>s.includes(".title-txt")?{textContent:"Lesson "+(i+1)}:s===".duration"?{textContent:"02:34"}:null,
  }));
  const document={
    querySelectorAll:()=>parts,
    querySelector:(s:string)=>s.startsWith("h1")?{textContent:"Course"}:s.includes(".video-pod__header")?{textContent:"视频选集 "+current+"/"+count}:null,
  };
  Object.assign(globalThis,{document,location});
  const before=probeBili("biliVideo","index")!;
  const after=probeBili("biliVideo","index",{nextPart:true})!;
  return {before:sitePreview(before),after:sitePreview(after),items:after.items};
}

test("an adjacent episode comes from the same verified list without copying captions, description or extra parts",()=>{
  const {before,after,items}=sampleEpisode();
  assert.ok(after.startsWith(before));
  assert.match(after,/Current . P29/);
  assert.match(after,/P30 . Lesson 30 . 02:34 . https:.*BV123.*p=30/);
  assert.doesNotMatch(after,/Lesson 2[678]|Lesson 31/);
  assert.deepEqual(items.filter(i=>i.requestedRow).map(i=>i.id),["P30"]);
  for(const options of [{current:40},{current:3},{loaded:31},{requested:28},{selected:28}]) {
    const result=sampleEpisode(options);
    assert.equal(result.after,result.before);
  }
  const edge=sampleEpisode({current:24});
  assert.equal(edge.after.match(/Lesson 25/g)?.length,1);
});

test("card position counts visible, unique, non-ad cards without serializing intermediate results",()=>{
  for (const notes of [false,true]) {
    const cards=[1,2,2,-1,3,4,0,5,6,7,8,9,10,11].map(n=>({
      closest:()=>n===-1?{}:null,
      getClientRects:()=>n?[{}]:[],
      querySelector:(s:string)=>{
        if (s.includes("ad-"))return n===-1?{}:null;
        if (s.startsWith("a["))return {pathname:notes?"/explore/"+String(n).padStart(24,"0"):"/video/BV"+n};
        if (s.includes(".title")||s.startsWith("h3"))return {textContent:"Title "+n};
        if (s.includes("author"))return {textContent:"User "+n};
        return null;
      },
    }));
    Object.assign(globalThis,{document:{title:"Search",querySelectorAll:()=>cards,querySelector:()=>null},
      location:new URL(notes?"https://www.xiaohongshu.com/search_result":"https://search.bilibili.com/all")});
    const read=(mode:"index"|"read",rows:number[])=>notes?probeNotes("notes",mode,{cardRows:rows})!:probeBili("biliList",mode,{cardRows:rows})!;
    const before=read("index",[]), after=read("index",[8,10]);
    const preview=sitePreview(after);
    assert.ok(preview.startsWith(sitePreview(before)));
    assert.match(preview,/#8: .*Title 8 .*User 8/);
    assert.match(preview,/#10: .*Title 10 .*User 10/);
    assert.doesNotMatch(preview,/Title [679]|Title 11/);
    assert.doesNotMatch(JSON.stringify(after),/Title 7|Title 9|Title 11/);
    assert.equal(after.excerpt,undefined);
    assert.equal(after.comments,undefined);
    assert.equal(sitePreview(read("index",[11,99])),sitePreview(before));
    assert.deepEqual(read("read",[8,10]),read("read",[]));
  }
});
