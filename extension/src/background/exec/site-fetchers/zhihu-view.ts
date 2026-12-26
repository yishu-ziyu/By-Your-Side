import type { CollectionKind, CollectionRead, ReadOptions, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// WHY: The question and each answer have different authors, counters and timestamps. Resolve the answer before reading metadata.
export function probeZhihu(page: CollectionKind, mode: CollectionRead, pick: ReadOptions = {}): SiteCollection | null {
  const url=location.href;
  const plain=(s:string|null|undefined, limit=180)=>(s || "").replace(/[\u200b\ufeff]/g,"").trim().replace(/\s+/g," ").slice(0,limit);
  const text=(el:ParentNode,s:string,max?:number)=>plain(el.querySelector(s)?.textContent,max);
  const facts:SiteCollection["facts"]={};
  const items:SiteItem[]=[];
  const qid=location.pathname.match(/^\/question\/(\d+)/)?.[1];
  const wanted=location.pathname.match(/\/answer\/(\d+)/)?.[1];
  const post=page==="zhArticle";
  const visible = (el: Element) => el.getClientRects().length > 0
    && !el.closest('[hidden],[aria-hidden=true]') && getComputedStyle(el).visibility === "visible";
  // WHY: 路由可能先于文章切换。返回明确的未就绪提示，避免首轮退回整页读取，把旧正文当作新文章。
  const unavailable = (): SiteCollection | null => mode === "index" ? {
    kind:"collection",page,url,heading:"Zhihu",facts:{},items:[],
    scope:"No verified item on this page yet. Check loading and access before reading again.",
  } : null;
  const heading=text(document,post?".Post-Title, .ArticleItem h1":"h1.QuestionHeader-title, .QuestionHeader-title");
  const destination = (raw: string | undefined) => {
    if (!raw || !URL.canParse(raw,url)) return "";
    const link = new URL(raw,url);
    if (!["http:", "https:"].includes(link.protocol) || link.username || link.password) return "";
    const path = link.pathname.replace(/\/$/, "");
    if (link.hostname === "zhuanlan.zhihu.com" && /^\/p\/\d+$/.test(path)) return "https://zhuanlan.zhihu.com"+path; // WHY: hardcode-ok 只保留知乎专栏正文地址。
    if (/^(?:www\.)?zhihu\.com$/.test(link.hostname) && /^\/question\/\d+(?:\/answer\/\d+)?$/.test(path)) return "https://www.zhihu.com"+path; // WHY: hardcode-ok 只保留知乎问题和回答地址。
    return "";
  };
  const answerUrl = (el: Element) => destination(
    el.querySelector<HTMLMetaElement>('meta[itemprop=url][content*="/answer/"]')?.content ??
    el.querySelector<HTMLAnchorElement>('.ContentItem-time a[href*="/answer/"], .ContentItem-title a[href*="/answer/"]')?.href
  );
  function listing():SiteCollection|null{
    const rows=document.querySelectorAll<HTMLElement>(qid ? ".AnswerItem" : ".AnswerItem, .SearchResult-Card, .ArticleItem");
    const seen=new Set<string>();
    for(const el of rows){
      if(items.length>=(mode==="index"?6:24))break;
      if (!visible(el) || el.closest(".AdblockBanner, .AdvertImg, [data-ad-id]")) continue;
      const link=el.querySelector<HTMLAnchorElement>(".ContentItem-title a, a[href*='/answer/']");
      const id=el.matches(".AnswerItem") ? el.getAttribute("name") : null;
      const dest=answerUrl(el) || (!qid ? destination(link?.href) : "");
      if(!dest || seen.has(dest))continue;
      if(qid && (!id || !/^\d+$/.test(id) || new URL(dest).pathname!=="/question/"+qid+"/answer/"+id))continue;
      const title=text(el,".ContentItem-title, .RichContent-inner, .RichText",180);
      if(!title || (pick.query && !(el.innerText||"").toLowerCase().includes(pick.query.toLowerCase())))continue;
      seen.add(dest);
      items.push({id: id || String(items.length+1),url:dest,title,author:text(el,".AuthorInfo-name"),metric:el.querySelector<HTMLMetaElement>('meta[itemprop="upvoteCount"]')?.content});
    }
    return items.length ? {kind:"collection",page,url,heading:heading||document.title.slice(0,120),facts,items,scope:"Rendered results in page order, answer previews only. Excludes ads. Not a count of all answers."}:unavailable();
  }
  if(page==="zhSearch"||page==="zhQuestion")return listing();
  if(!heading)return unavailable();
  const item=post?document.querySelector(".Post-Main, article.Post, .Post-content"):
    [...document.querySelectorAll(".AnswerItem")].find(el=>el.getAttribute("name")===wanted && visible(el));
  if(!item || (!post && (!qid || !wanted)))return unavailable();
  const body=item.querySelector<HTMLElement>(post?".Post-RichText, .RichText.ztext":".RichContent-inner");
  if(!body || !visible(body))return unavailable();
  const meta=(name:string)=>plain(item.querySelector<HTMLMetaElement>('meta[itemprop="'+name+'"]')?.content,100);
  const canonical=destination(url);
  const anchor=post ? destination(item.querySelector<HTMLMetaElement>('meta[itemprop=url][content*="/p/"]')?.content
      ?? document.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content
      ?? document.querySelector<HTMLLinkElement>('link[rel=canonical]')?.href)
    : answerUrl(item);
  if(!canonical || anchor!==canonical)return unavailable();
  facts.permalink=canonical;
  if(wanted)facts.answerId=wanted;
  facts.author=text(item,".AuthorInfo-name") || plain(item.querySelector<HTMLMetaElement>('.AuthorInfo meta[itemprop=name]')?.content) ||
    [...item.querySelectorAll(".UserLink-link")].map(el=>plain(el.textContent)).find(Boolean) || "";
  for(const key of ["upvoteCount","commentCount","dateCreated","dateModified"]){
    const value=meta(key);
    if(value)facts[key]=value.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?Z$/,"$1 $2 UTC");
  }
  const topics=[...document.querySelectorAll(".QuestionHeader-topics .Tag-content")].slice(0,8).map(el=>plain(el.textContent,45));
  if(topics.length)facts.topics=topics.join(" / ");
  if(mode==="discussion"){
    const comments:SiteItem[]=[];
    for(const row of item.querySelectorAll<HTMLElement>(".CommentItem, .CommentItemV2, [data-comment-id]")){
      const title=text(row,".CommentItem-content, .CommentItemV2-content, .RichText",400);
      if(title && visible(row))comments.push({id:String(comments.length+1),title,author:text(row,".AuthorInfo-name") || text(row,".UserLink-link:not(:empty)")});
      if(comments.length>=15)break;
    }
    return {kind:"collection",page,url,heading,facts,items,comments,scope:"Rendered comments directly under the selected answer only."};
  }
  const heads=[...body.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(visible);
  for(const h of heads.slice(0,mode==="index"?24:60))items.push({id:h.tagName,title:plain(h.textContent,160)});
  if(!items.length)items.push({id:"Opening",title:plain(body.querySelector("p")?.textContent,220)});
  let excerpt:string|undefined;
  let nextOffset: number | undefined;
  if (body.closest(".is-collapsed, [aria-expanded=false]")) facts.coverage="Collapsed preview only, possibly incomplete";
  if (mode==="index") {
    const rendered = body.innerText.trim();
    if (rendered && rendered.length<=4600) {
      excerpt=rendered;
    }
  }
  if(mode==="read"){
    if (pick.section==="links") {
      excerpt=[...body.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(a=>visible(a)&&a.protocol==="https:"&&!a.username&&!a.password).slice(0,40).map(a=>plain(a.textContent,70)+" "+a.href).join("\n");
    } else if (pick.query) {
      const q=pick.query.toLowerCase();
      const head=heads.find(h=>plain(h.textContent).toLowerCase().includes(q));
      if(head){
        const sections=[plain(head.textContent)];
        for(let n=head.nextElementSibling;n;n=n.nextElementSibling){
          if(/^H[1-6]$/.test(n.tagName) && n.tagName<=head.tagName)break;
          if(visible(n))sections.push((n as HTMLElement).innerText||"");
        }
        excerpt=sections.join("\n");
      } else excerpt=[...body.querySelectorAll<HTMLElement>("p,li")].filter(visible).map(p=>p.innerText||"").filter(t=>t.toLowerCase().includes(q)).join("\n");
    } else excerpt=body.innerText;
    const start=pick.offset??0;
    if(excerpt.length>start+7000 && start+7000<=240_000)nextOffset=start+7000;
    excerpt=excerpt.slice(start,start+7000);
  }
  return {kind:"collection",page,url,heading,items,facts,excerpt,nextOffset,scope:"Current answer or article only. Metadata and headings are not the full text. Counts are for this item, not the question."};
}
