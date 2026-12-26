import type { CollectionKind, CollectionRead, SiteCollection, SiteItem } from "../../../../../shared/site-collections.js";

// WHY: All summaries come from links on this document. Never infer a release from tag ordering.
export function probeRepository(page: CollectionKind, mode: CollectionRead): SiteCollection | null {
  const index = mode === "index";
  const url = location.href;
  const site = location.origin;
  const repo = location.pathname.split("/").slice(1, 3).join("/");
  const prefix = "/" + repo + "/";
  const clean = (e?: Element | null, max = 150) => (e?.textContent || "").trim().replace(/\s+/g, " ").slice(0, max);
  const path = (a: HTMLAnchorElement) => a.origin === site ? a.pathname : "";
  const date = (el: Element) => {
    const raw = el.querySelector("relative-time[datetime], time[datetime]")?.getAttribute("datetime");
    return raw && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(raw) ? raw.slice(0,10) + " " + raw.slice(11,19) + " UTC" : undefined;
  };
  const items: SiteItem[] = [];
  const facts: SiteCollection["facts"] = {};
  const main = document.querySelector("main");
  if (!main) return null;
  const add = (item: SiteItem) => { if (items.length < 60 && !items.some(i=>i.id===item.id)) items.push(item); };
  const anchors = (el: Element, selector: string) => [...el.querySelectorAll<HTMLAnchorElement>(selector)];
  if (page === "repoSearch") {
    for (const result of main.querySelectorAll('[data-testid="results-list"] > div, .repo-list-item')) {
      if (index && items.length >= 6) break;
      const a = result.querySelector<HTMLAnchorElement>("h3 a[href], a[data-testid=results-list-item-link]");
      if (!a || !/^\/[\w.-]+\/[\w.-]+$/.test(path(a))) continue;
      add({id:path(a).slice(1),title:clean(result,230),url:site+path(a)});
    }
    return items.length ? {kind:"collection",page,url,heading:document.title.slice(0,120),facts,items,scope:"Rendered repository results only."} : null;
  }
  const actual = document.querySelector<HTMLMetaElement>('meta[name="octolytics-dimension-repository_nwo"]')?.content;
  if (actual && actual.toLowerCase() !== repo.toLowerCase()) return null;
  const heading = repo;
  const view = (scope:string, excerpt?:string): SiteCollection => ({kind:"collection",page,url,heading,facts,items,scope,...(excerpt ? {excerpt} : {})});
  const release = (a: HTMLAnchorElement, container: Element) => {
    const relative = path(a), tag = relative.slice((prefix + "releases/tag/").length);
    if (!tag || !relative.startsWith(prefix + "releases/tag/")) return;
    const latest = anchors(container, 'a[href$="/releases/latest"]').some(link => path(link) === prefix + "releases/latest" && !link.closest(".markdown-body"));
    add({ id: tag, title: clean(a), url: site + relative, date: date(container), label: latest ? "Latest" : /\bPre-release\b/.test(clean(container)) ? "Pre-release" : "" });
  };
  function releases(main: Element) {
    for (const a of anchors(main,'a[href*="/releases/tag/"]')) {
      if (index && items.length >= 25) break;
      const card = a.closest("section, .release-entry");
      if (!card || a.closest(".markdown-body, nav, aside")) continue;
      release(a,card);
    }
    if (!index && location.pathname.includes("/releases/tag/")) {
      const tag = location.pathname.split("/releases/tag/")[1];
      if (tag && !items.length && main.querySelector("h1, h2")) add({id:tag,title:clean(main.querySelector("h1, h2")),date:date(main),url:location.origin+location.pathname});
      for (const a of anchors(main,'a[href*="/releases/download/"]')) {
        if (tag && path(a).startsWith(prefix+"releases/download/"+tag+"/")) add({id:path(a).split("/").pop()!,title:clean(a),url:site+path(a),label:"asset"});
      }
    }
    return items.length ? view("Rendered GitHub releases. Dates come from the release heading. Only explicitly labelled releases are Latest.", index ? undefined : clean(main.querySelector(".markdown-body"),1800)) : null;
  }
  if (page === "releases") return releases(main);
  if (page === "issue") {
    const title = clean(main.querySelector(".js-issue-title, [data-testid=issue-title], h1"));
    if (!title) return null;
    facts.title = title;
    facts.state = clean(main.querySelector(".State, [data-testid=issue-state]"));
    for (const a of anchors(main,'a[href*="#issuecomment-"], a[href*="#discussion_r"], a[href*="#pullrequestreview-"]')) {
      if (path(a)!==location.pathname || !/^#(?:issuecomment-|discussion_r|pullrequestreview-)\d+$/.test(a.hash)) continue;
      const card = a.closest(".timeline-comment, [data-testid=issue-comment], .review-comment, .review-summary");
      if (card) add({id:a.hash,title:clean(card.querySelector(".comment-body,.markdown-body"),360),author:clean(card.querySelector(".author, [data-testid=issue-comment-header] a")),date:date(card),url:site+path(a)+a.hash});
    }
    return view("Rendered discussion. A closed issue is not proof that a change shipped.",clean(main.querySelector(".comment-body,.markdown-body"),1800));
  }

  const branch = clean(main.querySelector("button.overview-ref-selector, #branch-select-menu, button[data-testid=anchor-button][aria-label*=branch i], .branch-select-menu"));
  if (branch) facts[page==="repository"?"defaultBranch":"selectedRef"]=branch;
  const license = anchors(main, 'a[href^="#"], a[href*="license" i]').find(a =>
    /\blicen[cs]e$/i.test(clean(a)) && !a.closest(".markdown-body, tr") && clean(a).toUpperCase() !== "LICENSE");
  if (license) facts.license = clean(license);
  const paths = anchors(main,'a[href*="/blob/"],a[href*="/tree/"]');
  for (const a of paths) {
    if (index && items.length >= 24) break;
    if (!a.closest('tr, [role=row], .react-directory-filename-column, .js-navigation-item')) continue;
    const file = path(a);
    if (!file.startsWith(prefix+"blob/") && !file.startsWith(prefix+"tree/")) continue;
    const label = file.startsWith(prefix+"tree/") ? "directory" : "file";
    const title = clean(a);
    if (title && (!index || label === "file")) add({id:file,title,url:site+file,label});
  }
  const latest = anchors(main,'a[href*="/releases/tag/"]').find(a=>path(a).startsWith(prefix+"releases/tag/") && !a.closest("article,.markdown-body"));
  if (latest) {
    facts.releaseLink = site + path(latest);
    facts.release = latest.innerText.trim().replace(/\s+/g," ").slice(0,160);
  }
  const readme = main.querySelector("article.markdown-body, #readme .markdown-body");
  for (const a of !index && readme ? anchors(readme,'a[href]') : []) {
    if (items.length>=48) break;
    if (!path(a).startsWith(prefix+"blob/") || !clean(a)) continue;
    add({id:path(a),title:clean(a),url:site+path(a),label:"README reference"});
  }
  if (page==="code") facts.path=location.pathname.slice(prefix.length,360);
  if (!items.length && !branch && !readme) return null;
  return view("Current repository and rendered files. README links are references, not installation results.", index ? undefined : clean(readme,2600));
}
