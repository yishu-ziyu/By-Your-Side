import { activeTargetTab, targetWindowId } from "../target-window.js";
import { draftPort, type Source } from "../../shared/draft-scope.js";
import { mountLiveDraft } from "./view.js";

export function connectDraft(input:HTMLTextAreaElement) {
  let port:chrome.runtime.Port|undefined, serial=0, pending=false, rejected=false;
  const draft=mountLiveDraft({input,show(scope){
    if(port) {try{port.postMessage(scope);}catch{}}
  }});
  function clear(){
    serial++;pending=false; rejected=false;
    port?.disconnect();port=undefined;draft.setSource(null);
  }
  async function check(){
    if(!input.value.trim()) {clear();return;}
    if(port || pending || rejected)return;
    pending=true;
    const turn=++serial;
    const tab=await activeTargetTab().catch(()=>undefined);
    if(turn!==serial)return;
    pending=false;
    if(!tab?.id||!/^https?:/.test(tab.url??""))return;
    const link=chrome.tabs.connect(tab.id,{name:draftPort,frameId:0});
    port=link;
    link.onMessage.addListener((s:Source)=>{if(port===link)draft.setSource(s);});
    link.onDisconnect.addListener(()=>{
      void chrome.runtime.lastError;
      if(port===link){port=undefined;rejected=true;draft.setSource(null);}
    });
  }
  input.addEventListener("input",()=>void check());
  chrome.tabs.onActivated.addListener(async change=>{
    if(change.windowId===await targetWindowId()){clear();void check();}
  });
  chrome.tabs.onUpdated.addListener((id,change)=>{
    if(!change.url && change.status!=="complete")return;
    void activeTargetTab().then(t=>{if(t?.id===id && input.value.trim()){clear();void check();}});
  });
  return {sync(){ if(input.value.trim()){draft.refresh();void check();} else if(port||pending||rejected)clear(); }};
}
