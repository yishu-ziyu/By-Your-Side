import { draftPort, inFilter, tenth, type Source, type Scope, type Rental } from "../shared/draft-scope.js";

interface Page {
  source: Source;
  targets(selection: Scope): Element[];
}

function film(): Page | null {
  const video=[...document.querySelectorAll("video")].find(el=>{
    const r=el.getBoundingClientRect();
    return isFinite(el.duration) && el.duration>=1 && r.width>=160 && r.top<innerHeight && r.bottom>0 && r.left<innerWidth && r.right>0;
  });
  if (!video) return null;
  const article=video.closest("article")?.querySelector<HTMLElement>('[data-testid="tweetText"],p');
  return {
    source:{kind:"video",duration:tenth(video.duration),position:tenth(video.currentTime),article:article?.innerText.slice(0,360)??""},
    targets(selection){return selection.kind==="video" && selection.target==="article" && article?[article]:[video];},
  };
}

function monthly():Page|null {
  for(const t of Array.from(document.querySelectorAll("table")).slice(0,12)) {
    if(!t.getClientRects().length)continue;
    const head=t.rows[0];
    if(!head || t.rows.length<3 || head.cells.length<2)continue;
    const rows=Array.from(t.rows).slice(1).filter(r=>/^(\d{4}年)?\d{1,2}月$/.test(r.cells[0]?.innerText.trim()??"")).slice(-12);
    if(rows.length<2)continue;
    const cols=Array.from(head.cells).slice(1,7).flatMap((cell,i)=>{
      const data=rows.map(r=>parseFloat((r.cells[i+1]?.innerText??"").replaceAll(",","")));
      if(!data.every(Number.isFinite))return [];
      const [title,unit]=cell.innerText.trim().split(/[（(]/);
      return [{i,name:title!.trim().slice(0,16),unit:(unit??"").replace(/[)）]/g,"").slice(0,12),data}];
    }).slice(0,3);
    if(!cols.length)continue;
    return {
      source:{kind:"table",rows:rows.map(r=>r.cells[0]!.innerText.trim()),columns:cols},
      targets(v){return v.kind==="table"?rows.slice(v.first,v.last+1).map(row=>row.cells[cols[v.column]!.i+1]!).filter(Boolean):[];},
    };
  }
  return null;
}

function listings():Page|null {
  const entries=[...document.querySelectorAll<HTMLElement>(".content__list--item,[data-rental]")].slice(0,40).flatMap(el=>{
    const t=el.innerText;
    const price=t.match(/(\d+)\s*元\s*\/\s*月/);
    const size=t.match(/(\d+(?:\.\d+)?)\s*㎡/);
    if(!price||!size||!el.getClientRects().length||/\d\s*-\s*\d/.test(t))return [];
    const item:Rental={price:Number(price[1]),area:Number(size[1]),near:/近地铁/.test(t),name:""}; // WHY: hardcode-ok 只读取房源上明确标记的交通标签。
    return [{el,item}];
  });
  if (entries.length<2)return null;
  return {
    source:{kind:"homes",items:entries.map(e=>e.item)},
    targets(v){return v.kind==="homes"?entries.filter(e=>inFilter(e.item,v)).map(e=>e.el):[];},
  };
}
export function installDraftPreview(){
  if(window.top!==window)return;
  chrome.runtime.onConnect.addListener(port=>{
    if(port.name!==draftPort)return;
    const page=film()??monthly()??listings();
    if(!page){port.disconnect();return;}
    const marks=new Map<Element,Animation>();
    const clear=()=>{for (const item of marks.values())item.cancel();marks.clear();};
    port.onDisconnect.addListener(clear);
    const url=location.href;
    port.onMessage.addListener((v:Scope|null)=>{
      if(!v || url!==location.href){clear();return;}
      const next=new Set(page.targets(v));
      for(const [node,anim] of marks) if(!next.has(node)){anim.cancel();marks.delete(node);}
      for(const node of next) {
        if(marks.has(node)||!node.isConnected)continue;
        marks.set(node,node.animate([{outline:"2px solid #4979df",outlineOffset:"-2px",backgroundColor:"rgba(82,132,248,.1)"}],{duration:0,fill:"forwards"}));
      }
    });
    port.postMessage(page.source);
  });
}
