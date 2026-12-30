import type { PageContext } from "../../shared/protocol.js";
import type { ReadWindow } from "../../shared/automatic-read.js";

type Render = () => string | null;
export type DeferPage = (render: Render) => null;
type Read = (defer: DeferPage) => Promise<string | null>;
type Role = "current" | "mentioned";
type Pending = { page: PageContext; role: Role; read: Read; limit: ReadWindow; render: Render };

export function mentionedText(views: (string | null)[]): string {
  const text = views.filter(Boolean).join("\n\n");
  return text ? `\n\n[MENTIONED TABS — pages the user pulled in with @]\n${text}` : "";
}

// WHY: A completed RPC is still provisional until the prompt is sent. Keep rendering and publishing evidence behind the same decision.
export class PreparedPages {
  private readonly pages = new Map<number,Pending>();
  constructor(private readonly limit: (page:PageContext) => ReadWindow, private readonly issued: (page:PageContext,limit:ReadWindow,text:string)=>void) {}

  async capture(page: PageContext, role: Role, read: Read): Promise<null> {
    const target: Pending = {page,role,read,limit:this.limit(page),render:()=>null};
    this.pages.set(page.tabId,target);
    await this.load(target);
    return null;
  }

  private async load(target:Pending):Promise<void> {
    target.limit = this.limit(target.page);
    target.render = () => null;
    const text = await target.read(render => { target.render = render; return null; });
    if (text !== null) target.render = () => text;
  }

  // WHY: Different accepted corrections can refer to the same tab. Choose the latest observation for that tab, keeping the user's instructions separately.
  include(other: PreparedPages): void {
    for (const [id,entry] of other.pages) this.pages.set(id,entry);
  }

  refresh():Promise<unknown> | undefined {
    const stale = [...this.pages.values()].filter(entry=>this.limit(entry.page)!==entry.limit);
    if (stale.length) return Promise.all(stale.map(entry=>this.load(entry)));
  }

  finish(record: (text:string)=>void): string {
    const mentions: (string|null)[]=[], current:string[]=[];
    for (const entry of this.pages.values()) {
      if (entry.limit !== this.limit(entry.page)) continue;
      const text = entry.render();
      if (!text) continue;
      this.issued(entry.page,entry.limit,text);
      if (entry.role === "mentioned") mentions.push(text);
      else { record(text); current.push(text); }
    }
    return [mentionedText(mentions), ...current].filter(Boolean).join("\n\n");
  }
}
