import { knownSiteHome } from '../../shared/request-confirm.js';
import type { VoiceRouteContext } from '../../shared/voice.js';
import type { DirectAction } from './voice-direct.js';

export const NAVIGATION_HINT = `
只有当用户这句话明确要求立即打开一个站点首页或按完整行列位置打开一个链接时，委派的文本只写一行 JSON，不能念出 JSON：
打开站点：{"browser_action":{"open":"站名或网址原文"}}；按位置打开页面里的链接：{"browser_action":{"row":2,"column":3}}（行列从一开始）。
不要猜位置、域名或动作。纠正后的新行列以用户最后一句为准。其他请求、否定、引用、多步、换任务及待确认事项照常用自然语言委派。`;

// SAFETY: A delegation can only propose a target. The complete, independently received utterance must authorize that exact navigation, never a quoted substring.
function ordinal(n: number):string {
  const digit = '零一二三四五六七八九';
  if (n < 10) return digit[n]!;
  return `${n < 20 ? '' : digit[Math.floor(n/10)]}十${n%10 ? digit[n%10] : ''}`;
}

function clean(text: string): string {
  return text.trim().normalize('NFKC').replace(/\s+/g,'').replace(/[。!，,]+$/u,'');
}

function validPosition(text:string,row:number,column:number):boolean {
  const parts = [row,column].map(n=>`(?:${n}|${ordinal(n)})`);
  // WHY: hardcode-ok 限制无需二次判断时的原话形状；多余子句、引用、否定、金额和按钮均不视为打开链接的授权。
  const shape = `^(?:等一下[,，]?)?(?:请)?(?:帮我)?(?:改成(?:点击|打开)?|改点|点击|点开|点|打开)第?${parts[0]}行第?${parts[1]}(?:列|个)(?:视频|链接|卡片)?$`;
  return new RegExp(shape,'u').test(clean(text));
}

export function fromDelegation(raw:string, transcript:string): DirectAction | undefined {
  let payload;
  try {payload=JSON.parse(raw);} catch {return;}
  if (!payload || typeof payload !== 'object' || Object.keys(payload).length!==1) return;
  const action=payload.browser_action;
  if (!action || typeof action!=='object' || Array.isArray(action)) return;
  const keys=Object.keys(action);
  if (keys.length===1 && typeof action.open==='string') {
    const label=action.open.trim();
    const command=clean(transcript).replace(/^(?:请)?(?:帮我)?(?:打开|进入|访问)/u,''); // WHY: hardcode-ok 只有整句去除祈使前缀后与目的地完全一致才允许免规划导航。
    if (command===clean(transcript) || !label || command.toLowerCase()!==clean(label).toLowerCase()) return;
    const known=knownSiteHome(label);
    if (known) return {open:known};
    if (!transcript.includes(label) || !URL.canParse(label)) return;
    const url=new URL(label);
    if (label!==url.origin+'/' && label!==url.origin) return;
    if (url.protocol==='https:' || url.protocol==='http:') return {open:url.href};
    return;
  }
  const {row,column}=action;
  if (keys.length!==2 || ![row,column].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=30)) return;
  if (validPosition(transcript,row,column)) return {row,column};
}

export function immediateNavigation(route:VoiceRouteContext|undefined,text:string,state:string,waiting:boolean) {
  if (!route?.nativeChat || !route.directSignal || !route.navigationProposal || route.directSignal.aborted || waiting) return;
  if (route.resumeReadOnly || route.pendingDelegation || route.input?.attachments?.length || route.input?.context?.selection || !['none','idle'].includes(state)) return;
  return fromDelegation(route.navigationProposal,text);
}
