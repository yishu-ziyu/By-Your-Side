import type { CollectionKind, CollectionRead, ReadOptions, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// SAFETY: The first read exposes metadata only. Filter inside the page before returning any memo text.
export function probeMemos(page: CollectionKind, mode: CollectionRead, pick: ReadOptions = {}): SiteCollection | null {
  const nodes = [...document.querySelectorAll<HTMLElement>(".memos-list .memo")];
  const noMatches = (): SiteCollection => ({kind:"collection",page,url:location.href,heading:"flomo",facts:{},items:[],
    scope:"No saved memos with dates verified in this view. Check loading and sign-in; do not treat editable drafts as saved notes."});
  const visible = (el: Element) => el.getClientRects().length > 0
    && !el.closest('[hidden],[aria-hidden=true]') && getComputedStyle(el).visibility === "visible";
  const seen=new Set<string>();
  const memos=nodes.flatMap(n=>{
    if(!visible(n) || n.closest("#fl_editor,form,[contenteditable=true]"))return [];
    const content=n.querySelector<HTMLElement>(".mainContent .richText, .richText");
    const stamp=n.querySelector<HTMLElement>(".time");
    const date=(stamp?.innerText || "").match(/\d{4}-\d\d-\d\d \d\d:\d\d/)?.[0];
    if(!content || !date || !visible(content) || content.isContentEditable || content.querySelector('[contenteditable=true]'))return [];
    // WHY: 置顶和搜索会让一条笔记出现多次，尚未同步的本地记录没有正式编号。
    const link = stamp?.closest<HTMLAnchorElement>('a[href*="memo_id="]');
    const linked = link && URL.canParse(link.href) ? new URL(link.href).searchParams.get("memo_id") : null;
    const key = n.dataset.slug || linked;
    if (!key || key.startsWith("local_") || (linked && linked !== key) || seen.has(key)) return [];
    seen.add(key);
    return [{n,content,date,key}];
  }).sort((a,b)=>b.date.localeCompare(a.date));
  // WHY: 同一地址同步后，排序可能变化。只在当前隔离文档保留编号映射，不向模型暴露真实标识或缓存笔记内容。
  const doc = document as Document & { __bysMemoRefs?: Map<string,string> };
  const refs = doc.__bysMemoRefs ??= new Map<string,string>();
  for (const key of refs.keys()) if (!seen.has(key)) refs.delete(key);
  const reference = (key: string) => {
    const existing = refs.get(key);
    if (existing) return existing;
    const id = "memo-" + Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(16).padStart(8, "0")).join("");
    refs.set(key, id);
    return id;
  };
  if(!memos.length)return noMatches();
  const items: SiteItem[]=[];
  const facts: SiteCollection["facts"]={loaded:memos.length};
  const index=mode==="index";
  const tag=pick.tag?.replace(/^#/,"").toLowerCase();
  const query=pick.query?.toLowerCase();
  const single = pick.memoId !== undefined || pick.position !== undefined;
  const memoRows=Number.isInteger(pick.memoRows)?Math.max(1,Math.min(20,Number(pick.memoRows))):5;
  const boundedText=mode==="read" && pick.memoRows!==undefined && !single;
  const limit=index || boundedText ? memoRows : single ? 1 : 12;
  for (const [order,entry] of memos.entries()){
    if (items.length>=limit || (boundedText && order>=limit))break;
    if (pick.position && order+1!==pick.position)continue;
    const {content,n,date,key}=entry;
    if (pick.memoId !== undefined && refs.get(key) !== pick.memoId) continue;
    const day=date.slice(0,10);
    if (pick.from && day<pick.from || pick.until && day>pick.until)continue;
    const position = order + 1;
    const links=[...content.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')].filter(a=>visible(a)&&!a.username&&!a.password);
    const bold=[...content.querySelectorAll<HTMLElement>("strong,b")].filter(visible);
    const photos=n.querySelectorAll(".files .memo-image-thumb-wrap").length;
    const label="links="+links.length+" bold="+bold.length+" pictures="+photos;
    if(index){items.push({id:reference(key),position,date,title:"",label});continue}
    const text=content.innerText.trim();
    if (boundedText) {
      const end=Math.min(6500,Math.floor(24000/limit));
      items.push({id:reference(key),position,date,label,title:text.slice(0,end),...(text.length>end?{nextOffset:end}:{})});
      continue;
    }
    const tags=[...new Set([...(text.match(/(?:^|\s)#[^\s#]+/g)||[]).map(t=>t.trim()),...[...content.querySelectorAll('[data-tag],.tag')].filter(visible).map(t=>"#"+(t.textContent||"").trim().replace(/^#/,""))])];
    if(tag&&!tags.some(t=>t.slice(1).toLowerCase()===tag))continue;
    if(query&&!text.toLowerCase().includes(query))continue;
    const slice=pick.section==="bold" ? bold.map(el=>el.innerText.trim()).filter(Boolean).join("\n")
      :pick.section==="links" ? links.map(a=>a.href).join("\n")
      :pick.section==="tags"?tags.join(" "):text;
    const start=pick.offset ?? (query && !single && !pick.section ? Math.max(0, text.toLowerCase().indexOf(query)-80) : 0);
    const end=start+(single?6500:240);
    if (start && start>=slice.length) continue;
    items.push({id:reference(key),position,date,title:slice.slice(start,end),label,...(single && slice.length>end && end<=240_000?{nextOffset:end}:{})});
  }
  return {kind:"collection",page,url:location.href,heading:"flomo",facts,items,...(index||boundedText?{memoRows}:{}),
    scope:"Loaded saved memos only, newest first by displayed date (ignore pinned order). Use memoId from the index or id from a match to keep reading the same item if the order changes. No drafts. Never infer a whole account count."};
}
