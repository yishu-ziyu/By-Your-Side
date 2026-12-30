const PERSONAL_STEP = /密码|口令|验证码|安全码|卡号|有效期|安全验证|身份验证|二次验证|付款|支付|银行卡|授权|password|passcode|captcha|verification|security code|card number|expir|\bcvv\b|\bcvc\b|two.factor|\b2fa\b|payment|authori[sz]/i;

export function handoffChoices(ask: unknown, kind: unknown, options: unknown): string[] | null {
  if (kind !== 'choice' || typeof ask !== 'string' || !Array.isArray(options)) return null;
  if (PERSONAL_STEP.test(ask)) return null;
  const choices = options.filter((v): v is string => typeof v === 'string').map(v => v.trim());
  return choices.length >= 2 && choices.length <= 6 && choices.every(v => v.length >= 2 && v.length <= 50) && new Set(choices.map(v => v.toLowerCase())).size === choices.length ? choices : null;
}

export const RESUME_UNCONFIRMED = "已保存，自动继续未确认";

// SAFETY: 路由可能把“先别，等我说继续”拆成多项。明确同意须同时符合整句和当前动作。
export function handoffVeto(text: string): boolean {
  return /[?？]|吗|呢|是否|能否|可否|要不要|怎么|如何|为什么|(?:^|[，,。！\s])不(?:[，,。！\s]|$)|先别|不要|不用|不必|不能|不可|不行|不选|不需|不想|不同意|不继续|不交还|不恢复|不操作|不执行|不确定|不允许|不再|先不|暂不|拒绝|算了|还没|别动|等一|等等|稍等|稍后|等我|等到|等会|待会|一会儿|先停|停下|暂停|再说|以后再|等候|延后|取消|如果|假如|要是|他说|她说|说过|引用|复述|[“”"‘’`「」『』]|\b(?:no|not|never|don't|wait|stop|pause|cancel|decline|if|later|could|would|should)\b/i.test(text); // WHY: hardcode-ok 对自动交还使用保守的否定、提问和等待限制。
}

const resumeNow = /^(?:(?:我已经|我|已经|已)?(?:做好了|填好了|完成了|弄好了|好了)[,、 ]*)?(?:请|可以|现在|然后|接着|再)?(?:继续(?:操作|执行|原任务|刚才的任务|当前任务|这个任务|任务)?|交还(?:给你)?(?:继续)?|接着做|恢复任务)(?:吧|了)?$/u; // WHY: hardcode-ok 交还页面需要完整的控制指令，普通补充和闲聊继续等待。
const normalize = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
// WHY: 同一句指令说两遍还是这一句。只折叠整段重复，不认任何应答词；长句不会是口头重复。
const once = (text: string) => text.length > 60 ? text : text.replace(/^(.+?)(?:[\s,、。.!;]*\1)+$/u, "$1");

export function confirmsHandback(reply: string, choices?: readonly string[]): boolean {
  if (!reply || handoffVeto(reply)) return false;
  const text = normalize(reply).replace(/[。.!]+$/u, "").trim();
  const command = once(text);
  if (resumeNow.test(command) || /^(?:(?:please |you can )?(?:continue|resume)(?: (?:the )?(?:previous |current )?task)?|go ahead)$/.test(command)) return true;
  if (!choices?.length) return false;
  const exact = choices.filter(option => normalize(option) === text);
  if (exact.length) return exact.length === 1 && !handoffVeto(exact[0]!);
  const selection = text.replace(/^(?:我(?:要)?选(?:择)?|选择?|用|就用|choose |use )\s*/u, ""); // WHY: hardcode-ok 选择前缀只能用于本轮提供的选项。
  const named = choices.filter(option => normalize(option) === selection);
  if (named.length) return named.length === 1 && !handoffVeto(named[0]!);
  const ordinal = /^(?:第([一二三四五六1-6])(?:个|项|种)|([1-6]))$/u.exec(selection); // WHY: hardcode-ok 只有本轮候选范围内的完整选项编号才代表选择。
  const position = ordinal?.[1] ?? ordinal?.[2];
  if (!position) return false;
  const option = choices[(Number(position) || "一二三四五六".indexOf(position) + 1) - 1];
  return !!option && !handoffVeto(option);
}

const particles = /啊|呀|哈|啦|哦|喔|嘛|呗|一下/gu; // WHY: hardcode-ok 语气词不带要求。

// WHY: 应答和交代“我自己弄好了”只是在说情况，没有给助手新要求。
const acknowledged = /^(?:好的?|行|嗯+|可以了|没问题|收到|ok(?:ay)?)$/i; // WHY: hardcode-ok 整个分句只有应答。
const selfReport = /^(?:我?(?:已经|已)?(?:(?:改|做|填|弄|处理|选|登录|验证|付)(?:好|完)了?|(?:好|完成)了)|[^帮请给把让替要想]{0,10}我自己(?:已经)?(?:改|做|换|填|选|弄|设|输|处理)(?:好|过|完)?了)$/u; // WHY: hardcode-ok 只认主语是用户自己的完成交代，带托付词的不算。

const clausesOf = (text: string) => text.split(/[，,。.;；!！、\n]+/u).map(clause => clause.replace(particles, "").trim()).filter(Boolean);
const statesRequirement = (clause: string) => !confirmsHandback(clause) && !acknowledged.test(clause) && !selfReport.test(clause);

export function continuationInput(text: string): { amendment?: string } | null {
  const request = text.trim().replace(/^(?:请\s*|please\s+)/i, '');
  if (handoffVeto(request)) return null;
  const compound = request.match(/^(继续原任务|继续刚才的任务|继续刚才任务|从中断处继续|接着完成原任务|resume previous task|continue the previous task)\s*[，,；;。:：]\s*(\S[\s\S]*)$/i); // WHY: hardcode-ok 续做原任务只认完整的固定指令。
  if (compound) return clausesOf(compound[2]!).some(statesRequirement) ? { amendment: compound[2]!.trim() } : {};
  const command = request.replace(/[\s。！!？?，,；;：:]+/g, '').toLowerCase();
  return [
    '继续', '继续原任务', '继续刚才的任务', '继续刚才任务', '从中断处继续', '接着完成原任务',
    'continue', 'resumeprevioustask', 'continuetheprevioustask',
  ].includes(command) ? {} : null;
}

// WHY: 一句话有没有新要求只由 statesRequirement 决定：同意继续、续接提示和“别人改过的栏还拦不拦”必须同一个答案。
export function asksNothingNew(text: string | undefined): boolean {
  if (!text) return true;
  const resume = continuationInput(text);
  if (resume) return !resume.amendment;
  return confirmsHandback(text) || !clausesOf(text).some(statesRequirement);
}

// WHY: 页面没交给用户时，话里要有一个分句本身就是马上执行的继续指令，其余分句算补充；“明天再继续”“别继续了”拆不出这样的分句。
export function splitResume(text: string): { supplement: boolean } | null {
  if (handoffVeto(text)) return null;
  if (confirmsHandback(text)) return { supplement: false };
  const clauses = clausesOf(text);
  return clauses.some(clause => confirmsHandback(clause)) ? { supplement: clauses.some(statesRequirement) } : null;
}

// WHY: keep the question intact. Number labels in place when all choices are already named, otherwise show an ordered list.
export function numberedHandoffQuestion(ask: string, choices: readonly string[]): string | null {
  let result = "", start = 0;
  for (const [index, label] of choices.entries()) {
    const at = ask.indexOf(label, start);
    if (at < 0) return null;
    const before = ask.slice(start, at);
    const numbered = /(?:^|[\s，,、；;:：])[(（]?([1-6])[.．、）)]\s*$/.exec(before);
    result += before + (numbered && Number(numbered[1]) === index + 1 ? "" : `（${index + 1}）`) + label;
    start = at + label.length;
  }
  return result + ask.slice(start);
}
