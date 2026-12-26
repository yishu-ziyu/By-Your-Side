import type { CollectionKind, CollectionRead, ReadOptions, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// SAFETY: The first read exposes metadata only. Filter inside the page before returning any memo text.
export function probeMemos(page: CollectionKind, mode: CollectionRead, pick: ReadOptions = {}): SiteCollection | null {
  const nodes = [...document.querySelectorAll<HTMLElement>(".memos-list .memo")];
  const noMatches = (): SiteCollection => ({kind:"collection",page,url:location.href,heading:"flomo",facts:{},items:[],
    scope:"No saved memos with dates verified in this view. Check loading and sign-in; do not treat editable drafts as saved notes."});
  const seen=new Set<string>();
  const memos=nodes.flatMap(n=>{
    if(!n.getClientRects().length || n.closest("#fl_editor,form,[contenteditable=true],[aria-hidden=true]"))return [];
    const content=n.querySelector<HTMLElement>(".mainContent .richText, .richText");
    const stamp=n.querySelector<HTMLElement>(".time");
    const date=(stamp?.innerText || "").match(/\d{4}-\d\d-\d\d \d\d:\d\d/)?.[0];
    if(!content || !date || content.isContentEditable || content.querySelector('[contenteditable=true]'))return [];
    const key=n.dataset.slug || n.querySelector<HTMLAnchorElement>('a[href*="memo_id="]')?.href;
    if (key && seen.has(key)) return [];
    if (key) seen.add(key);
    return [{n,content,date}];
  }).sort((a,b)=>b.date.localeCompare(a.date));
  if(!memos.length)return noMatches();
  const items: SiteItem[]=[];
  const facts: SiteCollection["facts"]={loaded:memos.length};
  const index=mode==="index";
  const tag=pick.tag?.replace(/^#/,"").toLowerCase();
  const query=pick.query?.toLowerCase();
  const limit=index?6:pick.position?1:12;
  for (const [order,entry] of memos.entries()){
    if (items.length>=limit)break;
    if (pick.position && order+1!==pick.position)continue;
    const {content,n,date}=entry;
    const day=date.slice(0,10);
    if (pick.from && day<pick.from || pick.until && day>pick.until)continue;
    const id=String(order+1);
    const links=content.querySelectorAll('a[href^="http"]').length;
    const bold=content.querySelectorAll("strong,b").length;
    const photos=n.querySelectorAll(".files .memo-image-thumb-wrap").length;
    const label="links="+links+" bold="+bold+" pictures="+photos;
    if(index){items.push({id,date,title:"",label});continue}
    const text=content.innerText.trim();
    const tags=[...new Set([...(text.match(/(?:^|\s)#[^\s#]+/g)||[]).map(t=>t.trim()),...[...content.querySelectorAll('[data-tag],.tag')].map(t=>"#"+(t.textContent||"").trim().replace(/^#/,""))])];
    if(tag&&!tags.some(t=>t.slice(1).toLowerCase()===tag))continue;
    if(query&&!text.toLowerCase().includes(query))continue;
    const slice=pick.section==="bold" ? [...content.querySelectorAll("strong,b")].map(el=>el.textContent?.trim()).filter(Boolean).join("\n")
      :pick.section==="links" ? [...content.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')].filter(a=>!a.username&&!a.password).map(a=>a.href).join("\n")
      :pick.section==="tags"?tags.join(" "):text;
    const start=pick.offset ?? (query && !pick.position && !pick.section ? Math.max(0, text.toLowerCase().indexOf(query)-80) : 0);
    const end=start+(pick.position?6500:240);
    if (start && start>=slice.length) continue;
    items.push({id,date,title:slice.slice(start,end),label,...(slice.length>end?{nextOffset:end}:{})});
  }
  return {kind:"collection",page,url:location.href,heading:"flomo",facts,items,
    scope:"Loaded saved memos only, newest first by displayed date (ignore pinned order). Numbers are 1-based in this view. No drafts. Never infer a whole account count."};
}
