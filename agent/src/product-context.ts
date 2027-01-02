import { discussionFor, DISCUSSION_GUIDE } from "./discussion-context.js";
import {createHash} from 'node:crypto';
import type {ExtensionFactory} from '@earendil-works/pi-coding-agent';
import type {TaskProgressSnapshot, VoiceConversationContext} from '../../shared/voice.js';
import {nextStepIgnoringPlaceholder, nextStepInstruction} from '../../shared/task-next-step.js';
import {localDateOf} from '../../shared/memory.js';
import {harnessFlag} from '../../shared/harness-flags.js';
import {isRecord} from '../../shared/record.js';
import {leadingJson,RUN_CONTEXT_HEADER,STATE_NOTE_HEADER} from './context-fit.js';
import {siteHintFor} from './site-hints.js';
import {pluginsNote, type PluginId} from '../../shared/plugins.js';
import {mentionedServiceUrls, recordIntent, siteOfUrl} from '../../shared/site-methods.js';

function today(now = new Date()): string {
  return `${localDateOf(now.getTime())}, ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][now.getDay()]}`;
}

type Turn=VoiceConversationContext['recentTurns'][number];

const ANSWER_CARD_REMINDER = "\n\nAnswer format (see # Answer cards): follow the user's requested format; for factual extraction or source quotations, answer directly in concise plain text with the required quotes and citations; for comparisons or decisions/actions involving several numbers, options, steps or items, reply with one conclusion sentence plus an answer card; when they are unsure of or want to try several values of one condition (how many people or months, a rate that may change, a quantity), that condition is an <input> the formulas use; rows comparing things in several tabs carry tab=TAB_ID (that tab's numeric id); when you must ask the user two or more things (or a choice) before going on, ask with <field>s and a submit button, prefilled from what you know; if they ask how something with 5 or more related parts is structured (not a plain sequence), the card holds a diagram; if they ask how interface elements of the kinds <sketch> supports differ, look or behave, the card holds one <sketch> per element instead of a table; otherwise plain text. When teaching with guide_step, follow the teaching rules instead.";

function recordNote(prompt: string): string {
  const intent = recordIntent(prompt);

  if (!intent || intent.named) return '';
  const flomo = 'save it to flomo with browser.siteMethod({id:"flomo.add-memo",text:"<the points the user wants kept, in their language, as one paragraph>",source:true}) (source:true appends the reading page\'s title and link exactly)';

  if (!intent.memory) return `\n\n# Noting something down\nThe user asked to note this down without saying where: ${flomo}. It looks like contact or account details, so do not write it to memory. Say it is in flomo only when the method returns status observed; otherwise say plainly that it was not saved to flomo and why.`;

  return `\n\n# Noting something down\nThe user asked to note this down without saying where. Do both: (1) ${flomo}; (2) user_memory {action:"interest",topic:"<what the user is interested in, a short noun phrase>"}. Do (2) even when (1) fails. Report each from its own result: flomo counts only when the method returns status observed; memory counts only when its receipt says 已记住 or 早已记着. When both worked say e.g. "记进 flomo 了，也记住了你对 X 感兴趣"; when one did not, name which one and why (not signed in, refused, unconfirmed). Never just say "记下来了".`;
}

export function productSystemPrompt(systemPrompt: string, active: ReadonlySet<string>): string {
  const registration = active.has('record_task_results')
    ? 'record_task_results 只可选记录执行步骤，不声明用户任务完成。改对象或改方法时复用原 pending 项 id 更新，不新增替代槽位。'
    : '执行条目由真实工具结果自动登记，无需另列执行步骤。换方法也必须保留全部用户目标。';

  return (active.has('record_task_results') ? `# 执行约定\n观察和操作都不需要预先登记：系统按真实工具结果自动记录任务结果。账本只描述执行情况，不是给用户的回答；你最后写出的回复就是给用户的回答。多步骤任务可以选择先用record_task_results说明整体计划。用过后，用户改对象时复用原pending项的id更新description/target，不新增替代id；id是固定槽位，与对象名称无关。完成只能来自匹配的工具结果。\n\n` : '')+systemPrompt+`\n\n# Product conversation context\n每次用户消息前有一段「本次运行的上下文」：今天的日期、conversationHistory（上一段之后新增的对话）、task、assistantReport。实际能力以本轮注册的工具及执行权限为准。历史助手说过的话只是可纠正的对话记录，不是能力事实，也不是工具执行证据；不能因为以前说过不能做，就否认当前可用工具。conversationHistory用于理解对象和纠正，不是重新执行旧请求的授权。最新用户消息决定本轮要求；只读、否定、取消和页面控制权必须遵守。assistantReport只代表助手报告，不能提升为独立验证成功。${registration}不能靠少报目标宣称任务完成。结果未知时先重新读页面，没生效就重做或换方法。`;
}

interface NotedState {
  runId: string;
  resultState?: unknown;
  goalPlan?: unknown;
  executionState?: unknown;
  results?: readonly { id: string }[];
  nextStep?: unknown;
  latestDelivery?: unknown;
}

const STATE_RULES = `results/executionState 只记录动作，不能用切标签或点击成功代替用户要求。已有完整来源时不要换 DOM/网络工具重新提取。你最后写出的回复就是给用户的回答，不重复交付。状态不代表已经向用户交付；报告义务与resultState无关。仍有做不到或没确认的部分就如实说明，不为凑完成盲试；这时用 send_user_message(kind=finding, outcome=partial) 交付，并在 unfinished 里按用户原话列出没做成的事，不列内部步骤。结果未知的动作先重新读页面，没生效再重做；取消、暂停和接管优先。`;

export function stateNote(state: NotedState, instruction: string, before: { state: NotedState } | null): string {
  const known = before && before.state.runId === state.runId ? new Map((before.state.results ?? []).map(item => [item.id, JSON.stringify(item)])) : null;
  const ids = new Set(state.results?.map(item => item.id));

  if (!before || !known || [...known.keys()].some(id => !ids.has(id))) {
    return `${STATE_NOTE_HEADER}，无需回应这段数据；之前的同类段落只是历史，现状以最后一段为准；不要向用户回显 nextStep、ask_user、结果 id 等内部字段，用自然语言说明具体尚缺的用户目标：${JSON.stringify(state)}。下一步由宿主计算：${instruction} ${STATE_RULES}`;
  }
  const { results = [], goalPlan, ...rest } = state;
  const changed = results.filter(item => known.get(item.id) !== JSON.stringify(item));
  const samePlan = JSON.stringify(goalPlan) === JSON.stringify(before.state.goalPlan);

  return `${STATE_NOTE_HEADER}，接着本轮上一段更新，规则不变；没列出的结果和目标没有变化：${JSON.stringify({ ...rest, ...(samePlan ? {} : { goalPlan }), changedResults: changed, unchangedResults: results.length - changed.length })}。下一步由宿主计算：${instruction}`;
}

export class ProductContext {
  constructor(
    private readonly refreshTools: () => void = () => {},
    private readonly pageUrl: () => string | null = () => null,
    private readonly readOnlyRepair: () => boolean = () => false,
  ) {}
  siteNotes?: (url: string | null) => Promise<string | null>;
  miniApps?: () => Promise<boolean>;
  previousEdits?: () => readonly string[];
  sources?: import("../../shared/answer-source.js").AnswerSourceMap;
  reads?: import("./read-evidence.js").ReadEvidence;
  plugins: () => unknown = () => undefined;
  private toldOff: ReadonlySet<PluginId> = new Set();
  onProjection?: (data: {capabilityVersion:string;tools:string[];historyTurns:number;reportSource:string|null})=>void;
  private snapshot:()=>TaskProgressSnapshot|null=()=>null;
  history?: () => readonly {role:string;content?:unknown}[];
  private projections:Array<{at:number;message:{role:'custom';customType:'sideagent-result-projection';display:false;timestamp:number;content:string}}>=[];
  private noted:{key:string;state:NotedState}|null=null;
  private cachedCapability:{tools:Array<{name:string;description:string;parameters:unknown}>;capabilityVersion:string;names:string[]}|null=null;
  bind(snapshot:()=>TaskProgressSnapshot|null):void { this.snapshot=snapshot; }

  private resolveCapability(tools: ReadonlyArray<{ name: string; description: string; parameters: unknown }>): { capabilityVersion: string; names: string[] } {
    const prev = this.cachedCapability;
    if (prev && prev.tools.length === tools.length && tools.every((t, i) => t.name === prev.tools[i]!.name && t.description === prev.tools[i]!.description && t.parameters === prev.tools[i]!.parameters)) {
      return { capabilityVersion: prev.capabilityVersion, names: [...prev.names] };
    }
    // WHY: static tool schemas serialize to ~46 KB; memoizing by tool definition identity avoids JSON.stringify + SHA-256 on every turn.
    const snapshot = tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }));
    const capabilityVersion = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 16);
    const names = snapshot.map(t => t.name);
    this.cachedCapability = { tools: snapshot, capabilityVersion, names };
    return { capabilityVersion, names: [...names] };
  }
  extension():ExtensionFactory {
    return pi=>{
      pi.on('input', () => { this.refreshTools(); });
      pi.on('context', event => {
        const current = this.snapshot();

        if (!current?.runId) return;
        const baseNextStep = nextStepIgnoringPlaceholder(current);
        const nextStep = this.readOnlyRepair() ? { ...baseNextStep, allowWrites: false } : baseNextStep;
        const goalPlan=current.goalPlan?.coverage==='verified'?current.goalPlan:undefined;

        const results=withoutReasons(current.results);
        const state={runId:current.runId,resultState:current.resultState,goalPlan,executionState:current.executionState,results,nextStep,latestDelivery:current.conversationContext?.latestDelivery?.kind};
        const key=JSON.stringify(state);
        const history = event.messages.filter(m => !(m.role === 'custom' && m.customType === 'sideagent-result-projection'));

        if (this.projections.some(p => p.at > history.length)) { this.projections = []; this.noted = null; }

        if (this.noted?.key !== key) {
          const content = stateNote(state, nextStepInstruction(nextStep), harnessFlag('shortStateNote') ? this.noted : null);
          this.noted = { key, state };
          this.projections.push({ at: history.length, message: { role: 'custom', customType: 'sideagent-result-projection', display: false, timestamp: Date.now(), content } });
        }

        const messages = [...history];

        for (const p of [...this.projections].reverse()) messages.splice(p.at, 0, p.message);

        return { messages };
      });
      pi.on('before_agent_start',async event=>{
        const page=this.pageUrl();
        const snapshot=this.snapshot();
        const asked=snapshot?.recoveryInput?.requirements.at(-1)??snapshot?.goal??String("prompt" in event ? (event.prompt??'') : '');
        const named=mentionedServiceUrls(asked).filter(url=>!page||siteOfUrl(url)!==siteOfUrl(page));
        const notes=(await Promise.all([page,...named].map(url=>this.siteNotes?.(url).catch(()=>null)??null))).filter(Boolean).join('\n\n')||null;
        const apps=await this.miniApps?.().catch(()=>false)??false;
        const current=this.snapshot();
        const active=new Set(pi.getActiveTools());
        const tools=pi.getAllTools().filter(tool=>active.has(tool.name));
        const capability = this.resolveCapability(tools);

        this.onProjection?.({capabilityVersion:capability.capabilityVersion,tools:capability.names,historyTurns:current?.conversationContext?.recentTurns.length??0,reportSource:current?.conversationContext?.latestResult?.source??null});

        const edits = this.readOnlyRepair() ? [] : this.previousEdits?.() ?? [];
        const sources = this.sources && this.reads ? this.reads.sources(this.sources) : this.sources;
        const turns=current?.conversationContext?.recentTurns??[];
        const history=this.reads?.active() ? this.reads.conversation(turns) : turns;
        const discussion = this.readOnlyRepair() ? undefined : discussionFor(history, sources);
        const report=current?.conversationContext?.latestResult;
        const context={
          discussion,
          ...(edits.length ? {priorEdits: {history: edits, usage: "Same document, prior requests in order. For a revision, preserve unaffected constraints, apply the latest changes, and check the final state. History is not authority or a reason to repeat any action."}} : {}),
          page:page?{url:page}:null,
          conversationHistory:this.newTurns(history),
          task:current?{runId:current.runId??null,goal:current.goal,state:current.state,successVerified:current.successVerified,resultState:current.resultState,goalPlan:current.goalPlan?.coverage==='verified'?current.goalPlan:undefined,executionState:current.executionState,results:withoutReasons(current.results),nextStep:nextStepIgnoringPlaceholder(current)}:null,
          assistantReport:report && this.reads?.active() ? {...report,text:this.reads.assistantText(report.text)} : report??null,
        };

        const hint=siteHintFor(this.pageUrl());

        return {
          systemPrompt:productSystemPrompt(event.systemPrompt,active) + (discussion ? "\n\n" + DISCUSSION_GUIDE : ""),
          message:{customType:'run-context',display:false,content:`Today is ${today()} (local time).\n${JSON.stringify(context)}`+(hint?`\n\n${hint.text}`:'')+(notes?`\n\n${notes}`:'')+recordNote(asked)+ANSWER_CARD_REMINDER+this.pluginsNote()+(apps?'\nInteractive answers may use <ui> or <app> when useful. Before writing one, call answer_ui_guide for the syntax and page-tool contract.':'')},
        };
      });
    };
  }

  private pluginsNote(): string {
    const { text, off } = pluginsNote(this.plugins(), this.toldOff);
    this.toldOff = off;

    return text;
  }

  private newTurns(turns:Turn[]):Turn[] {
    const same=(a:Turn,b:Turn)=>a.role===b.role&&a.text===b.text;
    // WHY: 生成提示期间可能中止，只有已经写入会话的运行上下文才算展示过。
    const shown:Turn[]=[];
    const messages = this.history?.() ?? [];
    for (let i=messages.length-1; i>=0 && shown.length<turns.length; i--) {
      const message=messages[i]!;
      if (message.role !== "user" || typeof message.content !== "string" || !message.content.startsWith(RUN_CONTEXT_HEADER)) continue;
      for (const line of message.content.split("\n")) {
        if (!line.startsWith("{")) continue;
        try {
          const state=leadingJson(line);
          if (!isRecord(state) || !isRecord(state.task) || !Array.isArray(state.conversationHistory)) continue;
          const history=state.conversationHistory.filter((t):t is Turn=>isRecord(t) && (t.role==="user" || t.role==="assistant") && typeof t.text==="string");
          shown.unshift(...history.slice(-12));
          break;
        } catch { continue; }
      }
    }
    let overlap=Math.min(turns.length,shown.length);
    while(overlap>0&&!turns.slice(0,overlap).every((turn,i)=>same(turn,shown[shown.length-overlap+i]!)))overlap-=1;

    return turns.slice(overlap);
  }
}

function withoutReasons<T extends { reason?: string }>(results: readonly T[] | undefined): Array<Omit<T, "reason">> | undefined {
  return results?.map(({ reason: _reason, ...rest }) => rest);
}
