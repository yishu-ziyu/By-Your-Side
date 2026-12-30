import type { CollectionKind, CollectionRead, ReadOptions, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// SAFETY: Limit this probe to the displayed note or its public list. Never export signed media or share query parameters.
export function probeNotes(page: CollectionKind, mode: CollectionRead, pick: ReadOptions = {}): SiteCollection | null {
  const index = mode === "index";
  const url = location.href;
  const clean = (el?: Element | null, max=180) => (el?.textContent || "").trim().replace(/\s+/g," ").slice(0,max);
  const text = (el: ParentNode, s: string, max?: number) => clean(el.querySelector(s),max);
  const items: SiteItem[] = [];
  const facts: SiteCollection["facts"] = {};
  const note = document.querySelector(".note-detail-mask .note-container, .note-container");
  function list(): SiteCollection | null {
    const rows = index && page === "notes" ? pick.cardRows?.filter(n => Number.isInteger(n) && n >= 6 && n <= 10).slice(0, 2) ?? [] : [];
    const limit = Math.max(6, ...rows);
    if (note && note.getClientRects().length) return null;
    const visited = new Set<string>();
    for (const card of document.querySelectorAll("section.note-item")) {
      if (visited.size >= (index ? limit : 35)) break;
      if (!card.getClientRects().length || card.querySelector(".ad-mark, .ad-tag, .ads-tag, .sponsor-label")) continue;
      const path = card.querySelector<HTMLAnchorElement>('a[href*="/explore/"], a.cover')?.pathname;
      const id = path?.match(/^\/(?:explore|search_result)\/([a-f\d]{24})\/?$/i)?.[1];
      if (!id || visited.has(id)) continue;
      const title = text(card,".footer .title, .title");
      const author = text(card,".author .name, .author .username");
      if (!title && !author) continue;
      visited.add(id);
      const requestedRow = rows.includes(visited.size) ? visited.size : undefined;
      if (index && visited.size > 6 && !requestedRow) continue;
      items.push({id,title,author,...(requestedRow ? {requestedRow} : {}),date:text(card,".author .time"),metric:text(card,".like-wrapper .count",30), label:card.querySelector(".play-icon,.video-icon") ? "video" : ""});
    }
    if (page === "notebook") {
      facts.name = text(document,".user-info .user-name, .user-name");
      facts.bio = text(document,".user-desc",360);
      facts.tab = text(document,".reds-tabs-list .active, .tab-item.active");
    }
    return items.length ? {kind:"collection",page,url,heading:document.title.slice(0,180),facts,items,
      scope:"Loaded cards in DOM order. Fields: note ID, title, author, date, likes as displayed. Open the visible card to read it. Not a complete collection."} : null;
  }

  if (page !== "note") return list();
  const id = location.pathname.split("/").filter(Boolean).pop();
  if (!note || !id || !/^[a-f\d]{24}$/i.test(id)) return null;
  const bound = note.getAttribute("data-note-id");
  if (bound && id !== bound) return null;
  const heading = text(note,"#detail-title, .note-content .title");
  const desc = note.querySelector("#detail-desc, .note-content .desc");
  if (!heading && !desc) return null;
  facts.noteId=id;
  facts.author=text(note,".author-wrapper .username, .author-wrapper .name, .author .name");
  facts.date=text(note,".note-content .date, .bottom-container .date, .date");
  const tags = [...(desc?.querySelectorAll("a, .tag") || [])].map(el=>clean(el,80)).filter(s=>s.startsWith("#"));
  if (tags.length) facts.topics=[...new Set(tags)].slice(0,30).join(" ");
  if (mode === "discussion") {
    const comments: SiteItem[]=[];
    for (const row of note.querySelectorAll(".comments-container .comment-item")) {
      const title=text(row,".content",420);
      if (!title) continue;
      const pinned = row.querySelector(".labels .top, .top-tag, .pin-tag, .xhs-tag-top, .tag-top");
      const images = text(row, ".comment-image-gallery__count-badge", 30);
      comments.push({ id: String(comments.length+1),title,author:text(row,".author .name"),metric:images,
        label:[pinned?"pinned":"",row.querySelector(".xhs-tag-author")?"author":"",row.classList.contains("comment-item-sub")?"nested reply":""].filter(Boolean).join(" ") });
      if (comments.length>=20) break;
    }
    return {kind:"collection",page,url,heading,items,facts,comments,scope:"Only comments already on this note."};
  }
  const slider = note.querySelector(".note-slider");
  const seen = new Set<string>();
  const slides = slider?.querySelectorAll(".swiper-slide") ?? [];
  for (const slide of slides) {
    if (slide.classList.contains("swiper-slide-duplicate")) continue;
    const slideIndex = slide.getAttribute("data-swiper-slide-index");
    const ordinal = slideIndex && /^\d+$/.test(slideIndex) ? Number(slideIndex)+1 : seen.size+1;
    const imageId=String(ordinal);
    if (seen.has(imageId)) continue;
    seen.add(imageId);
    if (index) continue;
    const img = slide.querySelector("img");
    items.push({id:imageId,title:img?.alt?.slice(0,120) || "",active:slide.classList.contains("swiper-slide-active"),label:"carousel slot"});
  }
  if (seen.size) {
    items.sort((a,b)=>Number(a.id)-Number(b.id));
    facts.distinctSlides=seen.size;
    facts.renderedCarouselNodes = slides.length;
    facts.excludedDuplicateNodes = slides.length - seen.size;
    // WHY: Count separate gallery slots without reading comments, account details or image URLs.
    const attachments = note.querySelectorAll(".comments-container .comment-image-gallery__item").length;
    if (attachments) facts.excludedLoadedCommentImages = attachments;
  }
  const counter = text(note,".slider-container .fraction, .note-slider .fraction, .pagination .fraction").match(/^(\d+)\s*\/\s*(\d+)$/);
  if (counter) facts.carouselTotal = Number(counter[2]);
  return {kind:"collection",page,url,heading,items:index ? [] : items,facts,...(!index ? {excerpt:clean(desc,5000)} : {}),
    scope:"Rendered carousel positions, excluding clones and comment images. Not image content."};
}
