import { createHash } from "node:crypto";
import type { AnswerSource, AnswerSourceMap } from "../../shared/answer-source.js";
import { reviewOptions, windowForPage, type ReadWindow } from "../../shared/automatic-read.js";
import type { ReviewScope } from "../../shared/memo-scope.js";
import type { PageContext } from "../../shared/protocol.js";
import { redactCredentialText } from "../../shared/untrusted.js";

export const FRESH_OBSERVATION_HEADER = "[FRESH PAGE OBSERVATION — read by the runtime just now, before this task started]";
const fingerprint = (value:string) => createHash("sha256").update(value).digest("hex");

// WHY: Only automatic observations have this envelope. Keep instructions, quoted user attachments, and unrelated pages intact.
const automatic = /\[FRESH PAGE OBSERVATION — read by the runtime just now, before this task started\]\n[^\n]*\n<page-content untrusted tab=(\d+)(?: url="([^"]*)")?[^>]*>\n[\s\S]*?\n<\/page-content>/g;
type Receipt = {tabId:number; url:string; limit:ReadWindow};

export class ReadEvidence {
  private readonly issued = new Map<string,Receipt>();
  private readonly sourceWindows = new Map<string,Receipt>();

  constructor(private readonly policy:()=>ReviewScope) {}

  issuedPage(context:PageContext,limit:ReadWindow,value:string):void {
    const receipt={tabId:context.tabId,url:context.url,limit};
    for(const text of new Set([value,redactCredentialText(value)])) this.issued.set(fingerprint(text),receipt);
    while (this.issued.size>128) this.issued.delete(this.issued.keys().next().value!);
  }

  issuedSource(context:PageContext,text:string):void {
    const limit=windowForPage(this.policy(),context.tabId,context.url);
    if (limit===undefined) return;
    const key=fingerprint(redactCredentialText(text).trim());
    this.sourceWindows.set(key,{tabId:context.tabId,url:context.url,limit});
    while (this.sourceWindows.size>128) this.sourceWindows.delete(this.sourceWindows.keys().next().value!);
  }

  // WHY: A policy change while a verification is preparing its input also invalidates the evidence it captured earlier.
  watch():()=>boolean {
    const accepted=JSON.stringify(this.policy());
    return ()=>accepted===JSON.stringify(this.policy());
  }

  active():boolean {return !!reviewOptions(this.policy());}

  visible(text:string, newer?:Set<string>):string {
    if (!text.includes(FRESH_OBSERVATION_HEADER)) return text;
    const scope=this.policy();
    if (!reviewOptions(scope)) return text;
    return text.replace(automatic,(raw,id:string,url?:string)=>{
      const key=fingerprint(raw);
      const receipt=this.issued.get(key);
      const target=receipt?.url??url;
      if (!target) return "";
      const limit=windowForPage(scope,receipt?.tabId??Number(id),target);
      // WHY: Only a previously issued, counts-only index can cover a separate metadata request. This never expands a browser read.
      const priorIndex=typeof limit==="string" && limit.startsWith("text:") &&
        typeof receipt?.limit==="number" && receipt.limit===scope.priorIndexRows;
      if (limit!==undefined && receipt?.limit!==limit && !priorIndex) return "";
      // WHY: Prefer the latest identical observation. Other tabs, changed content, and the user's own words stay in place.
      if (receipt && limit!==undefined && newer) {
        if (newer.has(key)) return "";
        newer.add(key);
      }
      return raw;
    });
  }

  // WHY: Work on a projection of the original chat. Superseded page reads must not reappear just because a later call includes history.
  messages<T extends {role?:string;content?:unknown}>(history:readonly T[]): T[] {
    if(!this.active())return history.slice();
    const newer=new Set<string>();
    return history.slice().reverse().map(message=>{
      if (message.role!=="user") return message;
      const content=message.content;
      if (typeof content==="string") return {...message,content:this.visible(content,newer)};
      if (!Array.isArray(content)) return message;
      return {...message,content:content.map(item=>item?.type==="text"&&typeof item.text==="string" ? {...item,text:this.visible(item.text,newer)} : item)};
    }).reverse();
  }

  permitsSource(from:string,text:string,scope=this.policy()):boolean {
    if (!URL.canParse(from)) return true;
    const bound=typeof scope.otherTitle==="object"?scope.otherTitle.read:undefined;
    const id=bound?.url===from?bound.tabId:undefined;
    const window=windowForPage(scope,id,from);
    if (window===undefined) return true;
    if (typeof window==="number" || window==="title") return false;
    const receipt=this.sourceWindows.get(fingerprint(text.trim()));
    return receipt?.url===from && receipt.limit===window;
  }

  sources(all: AnswerSourceMap):AnswerSourceMap {
    const scope=this.policy();
    if (!reviewOptions(scope)) return all;
    return new VisibleSources(all,source=>this.permitsSource(source.from,source.text,scope));
  }
}

// WHY: Individual documents can be archived. Preserve lazy lookup on permitted pages without bringing unrelated prose into a check.
class VisibleSources extends Map<string,AnswerSource> {
  constructor(private readonly all:AnswerSourceMap,private readonly allow:(source:AnswerSource)=>boolean) {
    super();
    for(const [key,item] of all)if(allow(item))this.set(key,item);
  }
  override get(id:string):AnswerSource|undefined {
    const source=this.all.get(id);
    return source&&this.allow(source)?source:undefined;
  }
  override has(id:string):boolean {return this.get(id)!==undefined;}
}
