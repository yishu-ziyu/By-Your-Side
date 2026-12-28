import { isRecord } from '../../shared/record.js';
import { knownSiteHome } from '../../shared/request-confirm.js';
import type { ToolContract } from '../../shared/protocol.js';
import type { VoiceRouteResult } from '../../shared/voice.js';
import { parseVoiceDecision, type VoiceIntentPlan } from './voice-intent.js';
import type { RealtimeBrowserCall } from './realtime-browser-tools.js';

export type DirectAction = {open:string} | {row:number;column:number};
export const DIRECT_PROMPT = `
空闲时有两种可以一步做完的导航。在原 JSON 的 steps 之外加一个同级 direct 字段，只有本轮 text 明确要求马上做一个动作时才加：
打开单个网站首页，open 原样摘录 text 中的站名或完整网址，不猜域名：{"steps":[{"action":"start","target":null}],"direct":{"open":"GitHub"}}。
按明确的行列位置打开单个网页链接或视频，行列从1开始：{"steps":[{"action":"start","target":null}],"direct":{"row":2,"column":4}}。
只对单个 start 或空闲时衔接页面的 steer 使用。不用于假设、否定、引用、指代不明、其他会话、按钮、提交、下载、发送、购买或多步请求。其余只输出原 steps。`;

function home(label:string, text:string):string | undefined {
  if (!label || !text.includes(label)) return;
  const known = knownSiteHome(label);
  if (known) return known;
  try {
    const url = new URL(label);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && url.href === url.origin + '/') return url.href;
  } catch { return; }
}

export function parseDirectPlan(raw:string,text:string,titles?:readonly string[]):VoiceIntentPlan {
  let obj;
  try { obj = JSON.parse(raw); } catch { return parseVoiceDecision(raw,text,titles); }
  if (!obj || typeof obj !== 'object' || !('direct' in obj)) return parseVoiceDecision(raw,text,titles);
  const {direct,...base} = obj;
  const plan = parseVoiceDecision(JSON.stringify(base),text,titles);
  const step = plan.steps[0];
  if (!step || plan.steps.length !== 1 || base.steps.length !== 1 || step.target !== null || !['start','steer'].includes(step.action) || !direct || typeof direct !== 'object') return plan;
  if (typeof direct.open === 'string' && Object.keys(direct).length === 1) {
    const url = home(direct.open,text);
    if (url) plan.direct = {open:url};
  } else if (Object.keys(direct).length === 2 && [direct.row,direct.column].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 30)) {
    plan.direct = {row:direct.row,column:direct.column};
  }
  return plan;
}

type Tab=ToolContract['get_active_tab']['data']['tab'];
type Grid=NonNullable<ToolContract['snapshot']['data']['observation']>;
interface DirectHost {
  inputId:string; text:string; signal:AbortSignal; tabId?:number;
  current:()=>boolean;
  active:()=>Promise<Tab>;
  observe:(tabId:number,grid:{row:number;column:number})=>Promise<Grid|undefined>;
  run:(call:RealtimeBrowserCall)=>Promise<unknown>;
}

export async function runDirect(action:DirectAction,host:DirectHost):Promise<VoiceRouteResult> {
  const stop = ():VoiceRouteResult=>({kind:'silent',quiet:true});
  const ask = (message:string):VoiceRouteResult=>({kind:'clarify',message});
  const valid=()=>!host.signal.aborted && host.current();
  const site = 'open' in action;
  let expected:string, args:Record<string,unknown>;
  try {
    if (!valid()) return stop();
    if (site) { expected=action.open; args={action:'show',url:expected}; }
    else {
      const tab = await host.active();
      if (!valid()) return stop();
      if (!tab || tab.id !== host.tabId) return ask('页面变了，请再指一下。');
      const page = await host.observe(tab.id,action);
      if (!valid()) return stop();
      const hit = page?.voiceGrid;
      const link = page?.controls.find(c=>c.ref===hit?.target);
      if (!page || page.tabId!==tab.id || page.url!==tab.url || !hit || hit.row!==action.row || hit.column!==action.column || !link?.url || link.role!=='link' || link.disabled || link.protected || !/^https?:\/\//.test(link.url)) return ask('没看清这个位置，请指一下要打开的链接。');
      expected=link.url;
      args={target:link.ref,tabId:tab.id,decisionGuard:{observationId:page.id,operation:'click',target:link.ref}};
    }
  } catch { return valid()?ask('没能确认当前页面，请再指一下。'):stop(); }
  if (!valid()) return stop();
  try {
    const result = await host.run({name:site?'tabs':'click',args,text:host.text,inputId:host.inputId,callId:host.inputId});
    if (host.signal.aborted) return stop();
    const after=await host.active();
    if (host.signal.aborted) return stop();
    const target = isRecord(result) && result.ok === true && typeof result.openedTabId === "number" ? result.openedTabId : host.tabId;
    if (after?.url===expected && (site || after.id===target)) return {kind:'action',ok:true,message:site?'网站已打开。':'链接已打开。'};
  } catch (error) {
    if (host.signal.aborted) return stop();
    if (error instanceof Error && error.message.includes('DECISION_STALE')) return ask('刚才的页面位置变了，请再指一下。');
  }
  return ask('没能确认页面是否打开，请看一下当前页面。');
}
