import type { Columns, Plot } from "../../shared/draft-scope.js";

export function renderPlot(chart: HTMLElement, source: Columns, scope: Plot) {
  const col = source.columns[scope.column]!;
  const values = col.data.slice(scope.first,scope.last+1);
  const low=Math.min(...values), high=Math.max(...values);
  const pad=Math.max((high-low)*.16, Math.abs(high)*.01, .1);
  const bottom=scope.bars ? Math.min(0,low) : low-pad;
  const top=scope.bars ? Math.max(0,high)+pad : high+pad;
  const x=(i:number)=> 8+(i+.5)*308/values.length;
  const y=(v:number)=>14+(top-v)/(top-bottom)*78;
  const points=values.map((v,i)=>`${x(i)},${y(v)}`).join(" ");
  const peak=values.indexOf(high);
  const bars=values.map((v,i)=>`<rect x="${x(i)-Math.min(13,90/values.length)}" y="${Math.min(y(v),y(0))}" width="${Math.min(26,180/values.length)}" height="${Math.max(1,Math.abs(y(0)-y(v)))}" rx="3" fill="currentColor" opacity="${i===peak?1:.6}"/>`).join("");
  const line=`<polygon points="${x(0)},96 ${points} ${x(values.length-1)},96" fill="currentColor" opacity=".08"/><polyline fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" points="${points}"/>`;
  const dots=values.map((v,i)=>`<circle cx="${x(i)}" cy="${y(v)}" r="${i===peak?4:2.8}" fill="currentColor"/>`).join("");
  chart.innerHTML=`<svg viewBox="0 0 324 116" role="img"><path d="M6 32H318M6 63H318M6 95H318" stroke="currentColor" stroke-dasharray="2 3" opacity=".19"/>${scope.bars?bars:line+dots}<text x="${Math.max(23,Math.min(301,x(peak)))}" y="${Math.min(86,y(high)-8)}" text-anchor="middle" font-size="12" fill="currentColor" font-weight="600">${high}</text></svg>`;
  const svg=chart.querySelector("svg")!;
  svg.setAttribute("aria-label",`${col.name}，${col.unit}。${values.map((v,i)=>source.rows[scope.first+i]+" "+v).join("，")}`);
  values.forEach((v,i)=>{
    const title=source.rows[scope.first+i]!;
    if (values.length>7 && i%2!==0 && i!==values.length-1 || values.length>7 && i===values.length-2) return;
    const label=document.createElementNS(svg.namespaceURI,"text");
    label.setAttribute("x",String(x(i))); label.setAttribute("y","111"); label.setAttribute("fill","var(--text-secondary)");
    label.setAttribute("text-anchor","middle"); label.setAttribute("font-size","11");
    label.textContent=title.split("年").pop()!.slice(-5); svg.append(label);
  });
}
