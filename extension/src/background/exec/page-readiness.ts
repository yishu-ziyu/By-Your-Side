import type {NavigationDownload,PageReadinessValue} from "../../../../shared/protocol.js";
import {savedFileName} from "../../../../shared/page-event-ledger.js";
import {sendCommand} from "../debugger.js";
import {downloadOrigins} from "../page-events.js";
import {withTimeout} from "../timeout.js";
import {isRestrictedPage} from '../../../../shared/restricted-page.js';
import {pendingRequests} from '../../../../shared/effect.js';
import {networkRingFor} from '../network-log.js';

export interface PageReadiness {
  readiness:PageReadinessValue;
  documentId?:string;
  waitMs:number;
  quietMs?:number;
  retryMs?:number;
  download?:NavigationDownload;
}

async function probeDocument(tabId:number):Promise<{doc:{documentId:string;url:string;readyState:DocumentReadyState;shown:number;contentType?:string;domCount?:number}|null;error?:string}> {
  try {
    // WHY: piggyback contentType and DOM element count onto the initial readiness/identity probe so snapshotTab skips two extra sequential executeScript round-trips on HTML tabs.
    const [frame]=await chrome.scripting.executeScript({target:{tabId},injectImmediately:true,world:'ISOLATED',func:()=>({url:location.href,readyState:document.readyState,shown:document.readyState==='loading'?document.body?.innerText.trim().length??0:0,contentType:document.contentType,domCount:typeof document.getElementsByTagName==='function'?document.getElementsByTagName('*').length:typeof document.querySelectorAll==='function'?document.querySelectorAll('*').length:undefined})});

    return {doc:frame?.documentId&&frame.result?{documentId:frame.documentId,...frame.result}:null};
  } catch (error) { return {doc:null,error:error instanceof Error?error.message:String(error)}; }
}

export async function readCurrentDocument(tabId:number) {
  return (await probeDocument(tabId)).doc;
}

export async function showsErrorPage(tabId:number):Promise<boolean> {
  const {doc,error}=await probeDocument(tabId);

  return !doc&&!!error&&ERROR_PAGE.test(error);
}

function unscriptableByDesign(url:string|undefined):boolean { return isRestrictedPage(url) || url === 'about:blank'; }

export const ERROR_PAGE_NOTE="Chrome shows its own error page for this address (for example the site could not be reached); the page did not open.";

// WHY: A connection that closed after sending the request cannot be replayed safely, even for a link.
const TRANSIENT_NET_ERRORS=new Set(['ERR_CONNECTION_REFUSED','ERR_CONNECTION_FAILED','ERR_CONNECTION_TIMED_OUT','ERR_INTERNET_DISCONNECTED']);

const RETRY_DELAY_MS=1000;

async function readNetErrorName(tabId:number):Promise<string|undefined> {
  try{
    const reply=await sendCommand<{result?:{value?:unknown}}>(tabId,'Runtime.evaluate',{expression:"location.protocol==='chrome-error:'?(document.querySelector('.error-code')?.textContent??''):''",returnByValue:true},undefined,1500);
    const name=typeof reply?.result?.value==='string'?reply.result.value.trim().replace(/^net::/,''):'';

    return /^ERR_[A-Z0-9_]+$/.test(name)?name:undefined;
  }catch{return undefined;}
}

async function tabAfterWait(tabId:number,errorUrl:string|undefined,error:string):Promise<'changed'|'reloading'|'error_page'> {
  const tab=await chrome.tabs.get(tabId).catch(()=>null);
  let where='';

  try{where=new URL(errorUrl??'').href;}catch{return 'changed';}

  if(!tab||!sameUrl(tab.pendingUrl??tab.url,where))return 'changed';

  if(tab.status==='complete'&&!tab.pendingUrl&&await readNetErrorName(tabId)===error) {
    const current = await chrome.tabs.get(tabId).catch(()=>null);
    return current && current.status==='complete' && !current.pendingUrl && sameUrl(current.url,where) ? 'error_page' : 'changed';
  }

  return 'reloading';
}

export async function retryTransientErrorPage(tabId:number,url:string,ready:PageReadiness,timeoutMs:number,cancelled?:()=>boolean):Promise<{ready:PageReadiness;retry?:string}> {
  if(ready.readiness!=='error_page')return {ready};
  const before = await chrome.tabs.get(tabId).catch(()=>null);
  if (!before?.url || before.pendingUrl || !sameUrl(before.url,url)) return {ready};
  const error=await readNetErrorName(tabId);

  if(!error||!TRANSIENT_NET_ERRORS.has(error))return {ready};
  const errorUrl=(await chrome.tabs.get(tabId).catch(()=>null))?.url;
  if (!errorUrl || !sameUrl(errorUrl,before.url)) return {ready};
  const first=`The first attempt hit ${error} (a one-off network error)`;
  const userTookOver={ready,retry:`${first}; it was not retried because the user took over the page or the task stopped.`};

  for(const started=Date.now();Date.now()-started<RETRY_DELAY_MS;){
    if(cancelled?.())return userTookOver;
    await new Promise(resolve=>setTimeout(resolve,100));
  }

  if(cancelled?.())return userTookOver;
  const state=await tabAfterWait(tabId,errorUrl,error);

  if(state==='changed')return {ready,retry:`${first}; it was not retried because the page changed while waiting.`};
  const budget=Math.max(RETRY_DELAY_MS,timeoutMs-ready.waitMs-RETRY_DELAY_MS);

  if(state==='reloading'){
    const reloaded=await waitForInteractive(tabId,budget,{cancelled,requestedUrl:url});

    reloaded.retryMs=reloaded.waitMs+RETRY_DELAY_MS;
    reloaded.waitMs+=ready.waitMs+RETRY_DELAY_MS;

    return {ready:reloaded,retry:reloaded.readiness==='interactive'||reloaded.readiness==='complete'?`${first}; the page then reloaded by itself and opened.`
      :reloaded.readiness==='error_page'?`${first}; the page then reloaded by itself and still failed.`
      :`${first}; the page then reloaded by itself; result: document ${reloaded.readiness}.`};
  }

  if(cancelled?.())return userTookOver;
  const again=await waitForInteractive(tabId,budget,{cancelled,requestedUrl:url,dispatch:()=>chrome.tabs.update(tabId,{url})});

  again.retryMs=again.waitMs+RETRY_DELAY_MS;
  again.waitMs+=ready.waitMs+RETRY_DELAY_MS;
  const head=`${first}, so it was retried once automatically`;

  return {ready:again,retry:again.readiness==='interactive'||again.readiness==='complete'?`${head}; the retry succeeded.`
    :again.readiness==='error_page'?`${head}; the retry also failed.`
    :`${head}; the retry's result: document ${again.readiness}.`};
}

const ERROR_PAGE=/showing error page/i;

const DOWNLOAD_SETTLE_MS=3000;

const sameUrl=(a:string|undefined,b:string)=>{
  if(!a)return false;

  try{return new URL(a).href===b;}catch{return false;}
};

export function describeDownload(item:chrome.downloads.DownloadItem):NavigationDownload {
  const base=savedFileName(item.filename)||(()=>{try{return decodeURIComponent(new URL(item.finalUrl||item.url).pathname.split('/').pop()??'');}catch{return '';}})();

  return {
    filename:base||'(no name yet)',
    state:item.state as NavigationDownload['state'],
    bytes:item.state==='complete'?(item.fileSize>=0?item.fileSize:item.bytesReceived):undefined,
    error:item.error,
    danger:item.danger&&item.danger!=='safe'&&item.danger!=='accepted'?item.danger:undefined,
  };
}

export function downloadNote(d:NavigationDownload,tab:'stays'|'closed'='stays'):string {
  const where=tab==='closed'?'Chrome closed the new tab it had opened for it':'the tab stays on its current page';
  const head=`This address started a download instead of opening a page; ${where}. Download "${d.filename}"`;

  if(d.state==='complete')return `${head}: Chrome's downloads API reports it complete and saved${d.bytes!==undefined?` (${d.bytes} B)`:''}.`;

  if(d.state==='interrupted')return `${head}: Chrome reports it failed (${d.error??'interrupted'}); no complete file was saved.`;

  if(d.danger)return `${head}: Chrome flagged it as ${d.danger} and holds it until the user chooses Keep in Chrome's downloads. Not saved yet.`;

  return `${head}: Chrome has not reported it finished yet, so it is not saved yet.`;
}

export async function waitForInteractive(tabId:number,timeoutMs:number,options:{previousDocumentId?:string;requestedUrl?:string;dispatch?:()=>Promise<unknown>;cancelled?:()=>boolean}={}):Promise<PageReadiness> {
  const {previousDocumentId}=options;
  const started=Date.now();let stopped=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let requested='';

  try{requested=options.requestedUrl?new URL(options.requestedUrl).href:'';}catch{}

  let onDownload:((item:chrome.downloads.DownloadItem)=>void)|undefined;
  let onTab:((id:number,info:chrome.tabs.OnUpdatedInfo,tab:chrome.tabs.Tab)=>void)|undefined;
  let matched:chrome.downloads.DownloadItem|undefined;
  let downloadTimer:ReturnType<typeof setTimeout>|undefined;
  const downloadResult=(item:chrome.downloads.DownloadItem):PageReadiness=>({
    readiness:'download',download:describeDownload(item),waitMs:Date.now()-started,
  });
  // WHY: Chrome 已经报告下载开始。到期时再异步查询一次，会让页面轮询抢先返回“网页超时”。
  const atDeadline=():PageReadiness=>matched?downloadResult(matched):{readiness:'timeout',waitMs:Date.now()-started};

  const download=new Promise<PageReadiness>(resolve=>{
    if(!requested||!chrome.downloads?.onCreated)return;
    const taken=new Set<number>();
    const take=(item:chrome.downloads.DownloadItem)=>{
      if(taken.has(item.id)||stopped||!(sameUrl(item.url,requested)||sameUrl(item.finalUrl,requested)))return;
      taken.add(item.id);
      matched??=item;
      const deadline=Date.now()+DOWNLOAD_SETTLE_MS;
      const check=async()=>{
        const [current]=await Promise.resolve(chrome.downloads.search({id:item.id})).catch(()=>[]);
        const origin=(await downloadOrigins()).get(item.id);

        if(stopped)return;
        const own=!matched||matched.id===item.id,latest=current??item;

        if(origin&&origin.tabId!==tabId){if(own)matched=undefined;return;}
        if(own)matched=latest;

        if(latest.state!=='in_progress'||Date.now()>=deadline)resolve(downloadResult(latest));
        else downloadTimer=setTimeout(check,150);
      };
      void check();
    };
    onDownload=take;
    chrome.downloads.onCreated.addListener(take);
    if(!options.dispatch)void Promise.resolve(chrome.downloads.search({startedAfter:new Date(started-1000).toISOString()})).then(items=>items.forEach(take),()=>{});
  });

  const loaded=new Promise<PageReadiness>(resolve=>{
    let loading=false;
    onTab=(id,info,tab)=>{
      if(id!==tabId||stopped)return;

      if(info.status==='loading'){loading=true;return;}

      if(info.status!=='complete'||!loading||(tab.url==='about:blank'&&requested!=='about:blank'))return;
      void probeDocument(tabId).then(({doc,error})=>{
        if(stopped)return;

        if(doc){
          if(doc.documentId!==previousDocumentId)resolve({readiness:'complete',documentId:doc.documentId,waitMs:Date.now()-started});

          return;
        }

        if(error&&ERROR_PAGE.test(error))resolve({readiness:'error_page',waitMs:Date.now()-started});
        else if(unscriptableByDesign(tab.url))resolve({readiness:'complete',waitMs:Date.now()-started});
      });
    };
    chrome.tabs.onUpdated.addListener(onTab);
  });

  const timeout=new Promise<PageReadiness>(resolve=>{timer=setTimeout(()=>{
    stopped=true;

    resolve(atDeadline());
  },timeoutMs);});

  const poll=async():Promise<PageReadiness>=>{
    let seen='',since=Date.now();

    while(!stopped){
      const probe=await probeDocument(tabId);
      const first=probe.doc;

      if(stopped)break;

      if(!first&&probe.error&&ERROR_PAGE.test(probe.error)){
        const tab=await chrome.tabs.get(tabId).catch(()=>null);

        if(stopped)break;

        if(tab&&tab.status==='complete'&&!tab.pendingUrl&&(!requested||sameUrl(tab.url,requested)))return {readiness:'error_page',waitMs:Date.now()-started};
      }

      // WHY: one script that never answers keeps the whole document "loading" long after its content is on screen and usable.
      const now=first&&first.documentId!==previousDocumentId&&first.shown?`${first.documentId}:${first.shown}`:'';

      if(now!==seen){seen=now;since=Date.now();}
      else if(now&&Date.now()-since>=LOADING_STILL_MS)return {readiness:'timeout',documentId:first!.documentId,waitMs:Date.now()-started};

      if(first&&first.documentId!==previousDocumentId&&first.url!=='about:blank'&&first.readyState!=='loading'){
        const second=await readCurrentDocument(tabId);

        if(stopped)break;
        const tab=await chrome.tabs.get(tabId);

        if(stopped)break;

        if(second?.documentId===first.documentId&&second.url===first.url&&second.readyState!=='loading'&&!tab.pendingUrl&&tab.url===second.url){
          return {readiness:second.readyState==='complete'?'complete':'interactive',documentId:second.documentId,waitMs:Date.now()-started};
        }
      }

      await new Promise(resolve=>setTimeout(resolve,100));
    }

    return atDeadline();
  };

  try{
    await options.dispatch?.();

    const cancel=new Promise<never>((_resolve,reject)=>{
      const check=()=>{
        if(stopped||!options.cancelled)return;

        if(options.cancelled())reject(new Error("用户接管了页面或任务已停止，这次打开网页已停下。"));
        else setTimeout(check,100);
      };
      check();
    });

    return await Promise.race([poll(),download,loaded,timeout,cancel]);
  }
  finally{
    stopped=true;
    if(timer)clearTimeout(timer);
    if(downloadTimer)clearTimeout(downloadTimer);
    if(onDownload)chrome.downloads.onCreated.removeListener(onDownload);
    if(onTab)chrome.tabs.onUpdated.removeListener(onTab);
  }
}

const DOM_QUIET_MS=400;
const LOADING_STILL_MS=4000;

const DOM_QUIET_BOUND_MS=3000;
const SPARSE_TEXT=200;

export function settlesContent(readiness:PageReadinessValue|undefined):boolean {
  return readiness==='interactive'||readiness==='complete';
}

// WHY: ads, clocks and carousels change real pages all the time, so waiting for the whole page to hold still used up the limit on most sites, while a page that shows a shell first was read before its content came. Only the content counts: how much text there is, how many things can be used, and, while there is hardly any, whether the page is still fetching.
export async function waitForQuietDom(tabId:number):Promise<number> {
  const started=Date.now();
  const left=()=>DOM_QUIET_BOUND_MS-(Date.now()-started);
  let seen:{documentId?:string;text:number;controls:number}|undefined,since=started;

  try{
    while(left()>0){
      const [frame]=await withTimeout(chrome.scripting.executeScript({target:{tabId},injectImmediately:true,world:'ISOLATED',func:readContentInPage}),left()+500,'等页面内容稳定超时');
      const now=frame?.result;

      if(!now||(seen&&frame.documentId!==seen.documentId))break;
      const grew=!seen||Math.abs(now.text-seen.text)>Math.max(20,seen.text/50)||Math.abs(now.controls-seen.controls)>Math.max(2,seen.controls/50);

      if(grew){seen={documentId:frame.documentId,text:now.text,controls:now.controls};since=Date.now();}
      const still=Math.min(Date.now()-since,now.loadedMs);

      const settled=now.text>=SPARSE_TEXT||now.complete&&now.text+now.controls>0&&!pendingRequests(networkRingFor(tabId)?.entries??[],now.openedAt,now.url,true);

      if(still>=DOM_QUIET_MS&&settled)break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }catch{}

  return Date.now()-started;
}

function readContentInPage():{text:number;controls:number;complete:boolean;loadedMs:number;openedAt:number;url:string} {
  const navigation=performance.getEntriesByType('navigation')[0];
  const loadedAt=navigation instanceof PerformanceNavigationTiming?navigation.domContentLoadedEventEnd:0;

  return {
    text:document.body?.innerText.trim().length??0,
    controls:document.querySelectorAll('a[href],button,input,select,textarea,img,video,canvas,iframe').length,
    complete:document.readyState==='complete',
    loadedMs:document.readyState==='loading'?0:performance.now()-loadedAt,
    openedAt:performance.timeOrigin,
    url:location.href,
  };
}
