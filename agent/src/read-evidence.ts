import { createHash } from "node:crypto";
import { filterSourceCites, type AnswerSource, type AnswerSourceMap } from "../../shared/answer-source.js";
import { reviewOptions, windowForPage, type ReadWindow } from "../../shared/automatic-read.js";
import type { ReviewScope } from "../../shared/memo-scope.js";
import type { PageContext } from "../../shared/protocol.js";
import { RUN_CONTEXT_HEADER } from "./context-fit.js";
import { isRecord } from "../../shared/record.js";
import { redactCredentialText } from "../../shared/untrusted.js";

export const FRESH_OBSERVATION_HEADER = "[FRESH PAGE OBSERVATION — read by the runtime just now, before this task started]";
const fingerprint = (value:string) => createHash("sha256").update(value).digest("hex");

// WHY: Only automatic observations have this envelope. Keep instructions, quoted user attachments, and unrelated pages intact.
const automatic = /\[FRESH PAGE OBSERVATION — read by the runtime just now, before this task started\]\n[^\n]*\n<page-content untrusted tab=(\d+)(?: url="([^"]*)")?[^>]*>\n[\s\S]*?\n<\/page-content>/g;
type Receipt = {tabId:number; url:string; limit:ReadWindow};

export class ReadEvidence {
  private readonly issued = new Map<string,Receipt>();
  private readonly sourceWindows = new Map<string,Receipt>();
  private readonly independent = new Map<string,Receipt>();

  constructor(private readonly policy:()=>ReviewScope, private readonly catalog?:AnswerSourceMap) {}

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

  // WHY: A saved memo returned by the host has a verified position. An arbitrary element or program slice must instead be part of an authorised source.
  independentRead(tabId:number,url:string,text:string,position?:number):void {
    const scope=this.policy();
    if (!scope.textRows || !Number.isSafeInteger(tabId)) return;
    const limit=windowForPage(scope,tabId,url);
    if (limit!=="text:"+scope.textRows) return;
    const safe=redactCredentialText(text).trim();
    if (position===undefined) {
      if (!this.catalog) return;
      for (const source of this.catalog.values()) {
        if (source.from===url && this.derivedSource(source,safe,tabId)) return;
      }
      return;
    }
    if (!Number.isSafeInteger(position) || position<1 || position>scope.textRows) return;
    this.rememberIndependent(safe,{tabId,url,limit});
  }

  private rememberIndependent(text:string,receipt:Receipt):void {
    this.independent.set(fingerprint(receipt.url+"\0"+text),receipt);
    while (this.independent.size>128) this.independent.delete(this.independent.keys().next().value!);
  }

  derivedSource(source:AnswerSource,slice:string,tabId?:number):boolean {
    if (!this.policy().textRows || !source.text.includes(slice)) return false;
    const receipt=this.independent.get(fingerprint(source.from+"\0"+source.text)) ?? this.sourceWindows.get(fingerprint(source.text));
    if (!receipt || receipt.url!==source.from || (tabId!==undefined && receipt.tabId!==tabId)) return false;
    if (receipt.limit!==windowForPage(this.policy(),receipt.tabId,receipt.url)) return false;
    this.rememberIndependent(slice,receipt);
    return true;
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

  private allowedId(id: unknown): boolean {
    const source=typeof id==="string" ? this.catalog?.get(id) : undefined;
    return !!source && this.permitsSource(source.from,source.text);
  }

  // WHY: The anchor in an assistant citation is copied from the page. Keep the visible label and never rewrite the user's words.
  assistantText(text: string): string {
    if (!this.catalog || !text.includes("<cite") || !this.active()) return text;
    return filterSourceCites(text,id=>this.allowedId(id));
  }

  conversation<T extends {role:string;text:string}>(turns:readonly T[]):T[] {
    return turns.map(turn=>turn.role==="assistant" ? {...turn,text:this.assistantText(turn.text)} : turn);
  }

  // WHY: A previous run can already contain the resolved quote in addition to the source reference.
  private priorContext(text: string): string {
    if (!this.catalog || !text.startsWith(RUN_CONTEXT_HEADER)) return text;
    return text.split("\n").map(line=>{
      if (!line.startsWith("{") || (!line.includes("excerpts") && !line.includes("<cite"))) return line;
      let state: unknown;
      try { state=JSON.parse(line); } catch { return line; }
      if (!isRecord(state) || !Array.isArray(state.conversationHistory)) return line;
      const discussion=state.discussion;
      if (isRecord(discussion)) {
        if (Array.isArray(discussion.excerpts)) discussion.excerpts=discussion.excerpts.filter(item=>isRecord(item) && this.allowedId(item.source));
        if (typeof discussion.lastReply==="string") discussion.lastReply=this.assistantText(discussion.lastReply);
      }
      for (const turn of state.conversationHistory) {
        if (turn?.role==="assistant" && typeof turn.text==="string") turn.text=this.assistantText(turn.text);
      }
      const report=state.assistantReport;
      if (isRecord(report) && typeof report.text==="string") report.text=this.assistantText(report.text);
      return JSON.stringify(state);
    }).join("\n");
  }

  // WHY: Work on a projection of the original chat. Superseded page reads must not reappear just because a later call includes history.
  messages<T extends {role?:string;content?:unknown}>(history:readonly T[]): T[] {
    if(!this.active()) return history.slice();
    const newer=new Set<string>();
    return history.slice().reverse().map(message=>{
      if (message.role!=="user" && message.role!=="assistant") return message;
      const project=(value:string)=>message.role==="assistant" ? this.assistantText(value) : this.visible(this.priorContext(value),newer);
      const content=message.content;
      if (typeof content==="string") return {...message,content:project(content)};
      if (!Array.isArray(content)) return message;
      return {...message,content:content.map(item=>item?.type==="text"&&typeof item.text==="string" ? {...item,text:project(item.text)} : item)};
    }).reverse();
  }

  permitsSource(from:string,text:string,scope=this.policy()):boolean {
    if (!URL.canParse(from)) return true;
    const bound=typeof scope.otherTitle==="object"?scope.otherTitle.read:undefined;
    const id=bound?.url===from?bound.tabId:undefined;
    const window=windowForPage(scope,id,from);
    if (window===undefined) return true;
    if (typeof window==="number" || window==="title") return false;
    const part=this.independent.get(fingerprint(from+"\0"+text.trim()));
    if (part && part.limit===window) return true;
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
