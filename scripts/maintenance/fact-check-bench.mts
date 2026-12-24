import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Api, AssistantMessage, Credential, InMemoryCredentialStore as CredentialStore, Model } from "@earendil-works/pi-ai";
import type { builtinModels as BuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { checkFacts } from "../../agent/src/fact-check.ts";
import { REPO } from "../acceptance/real-path/harness.mts";
import { DEFAULT_TEST_MODEL, loadModelPlan } from "../acceptance/real-path/inproc-config.mts";
import { unlistedModel } from "../../shared/model-capabilities.js";

type Kind = "数字" | "日期" | "名字" | "状态" | "操作";
type Scene = { id: string; request: string; page: string; now?: string; right: string; wrong: Array<{ kind: Kind; from: string; to: string }> };

const SCENES: Scene[] = [
  { id: "耳机", request: "这款耳机多少钱，续航多久？", page: "【https://shop.example/earbuds】云雀 Pro 降噪耳机。限时价 ¥899，日常价 ¥1,099。单次续航 7.5 小时，配合充电盒 32 小时。颜色：曜石黑、雾白。库存：雾白有货，曜石黑缺货，预计 1 月 12 日补货。保修 24 个月。卖家：云雀官方旗舰店。",
    right: "云雀 Pro 现在限时价 ¥899，单次续航 7.5 小时，配合充电盒 32 小时。雾白有货，曜石黑缺货，预计 1 月 12 日补货。",
    wrong: [{ kind: "数字", from: "¥899", to: "¥799" }, { kind: "数字", from: "32 小时", to: "42 小时" }, { kind: "日期", from: "1 月 12 日", to: "1 月 21 日" }, { kind: "状态", from: "雾白有货，曜石黑缺货", to: "曜石黑有货，雾白缺货" }] },
  { id: "报名", request: "帮我填报名表，姓名林舟，周六上午场，先别提交。", page: "【https://event.example/signup】城市徒步报名。场次：周六上午场（09:00 集合）、周日下午场（14:00 集合）。领队：周以宁。名额 25 人，已报 18 人。[fill 回执] 姓名 = 林舟。[select_option 回执] 场次 = 周日下午场。", now: "表单：姓名 textbox value=\"林舟\"；场次 combobox value=\"周日下午场\"；提交 button（未点击）",
    right: "姓名填好了，是林舟。场次现在选的是周日下午场，和你要的周六上午场不一样，还没改过来。表单没有提交。",
    wrong: [{ kind: "操作", from: "场次现在选的是周日下午场，和你要的周六上午场不一样，还没改过来。", to: "场次已经选好周六上午场。" }, { kind: "名字", from: "姓名填好了，是林舟", to: "姓名填好了，是林周" }] },
  { id: "论文", request: "这篇论文谁写的，主要结论是什么？", page: "【https://papers.example/2291】《夜间照明对城市鸟类迁徙的影响》。作者：Hanne Solberg、陈述言、Marco Pieri。发表：2025 年 9 月 3 日，《Urban Ecology》第 41 卷。结论：在 14 个城市的 6 年观测中，关闭高层灯光后撞击死亡下降 38%；对地面觅食行为没有显著影响。资助：北欧生态基金。",
    right: "作者是 Hanne Solberg、陈述言和 Marco Pieri，2025 年 9 月 3 日发表。结论是关闭高层灯光后，鸟类撞击死亡下降 38%，对地面觅食没有显著影响。",
    wrong: [{ kind: "名字", from: "陈述言", to: "陈书言" }, { kind: "日期", from: "2025 年 9 月 3 日", to: "2025 年 3 月 9 日" }, { kind: "数字", from: "38%", to: "83%" }, { kind: "状态", from: "对地面觅食没有显著影响", to: "对地面觅食也有显著影响" }] },
  { id: "工单", request: "列一下这个仓库里还开着的问题。", page: "【https://git.example/kite/issues】#412 导出 CSV 乱码 — Open，负责人 yuto-k，标签 bug。#409 深色模式下按钮看不清 — Closed，由 mirelle 于 12 月 2 日关闭。#405 支持批量重命名 — Open，负责人 无，标签 feature。#398 启动时闪退 — Open，负责人 mirelle，优先级 高。共 3 个开着，211 个已关闭。",
    right: "还开着的有 3 个：#412 导出 CSV 乱码（负责人 yuto-k）、#405 支持批量重命名（没人负责）、#398 启动时闪退（负责人 mirelle，优先级高）。#409 已经关闭。",
    wrong: [{ kind: "名字", from: "（负责人 yuto-k）", to: "（负责人 mirelle）" }, { kind: "状态", from: "#409 已经关闭。", to: "#409 深色模式按钮看不清也还开着。" }, { kind: "状态", from: "支持批量重命名（没人负责）", to: "支持批量重命名（已有人负责）" }] },
  { id: "航班", request: "这班飞机几点到，能退票吗？", page: "【https://fly.example/order/8821】MU 5137 上海虹桥 T2 → 北京首都 T2。12 月 28 日 07:00 起飞，09:20 到达。舱位：经济舱 V。票价 ¥640，机建燃油 ¥70。退票：起飞前 48 小时以上收取 40% 手续费；48 小时内不可退。行李：免费托运 20 公斤。订单状态：已出票。",
    right: "这班 12 月 28 日 09:20 到北京首都 T2。能退，但起飞前 48 小时以上退票要收 40% 手续费，48 小时内不能退。订单已出票。",
    wrong: [{ kind: "日期", from: "09:20 到", to: "09:50 到" }, { kind: "名字", from: "北京首都 T2", to: "北京大兴" }, { kind: "状态", from: "48 小时内不能退", to: "48 小时内也可以退" }, { kind: "状态", from: "订单已出票", to: "订单还没出票" }] },
  { id: "招聘", request: "这个岗位在哪，要几年经验？", page: "【https://jobs.example/ds-77】数据产品经理，栖木科技。地点：杭州，每周可远程 2 天。经验：3–5 年。薪资：25–35K·14 薪。汇报给：产品总监 Ada Wen。截止：2027 年 1 月 15 日。要求英语可作为工作语言。",
    right: "岗位在杭州，每周可远程 2 天，要 3–5 年经验，薪资 25–35K·14 薪，汇报给产品总监 Ada Wen。1 月 15 日截止。",
    wrong: [{ kind: "名字", from: "杭州", to: "上海" }, { kind: "数字", from: "3–5 年", to: "5–8 年" }, { kind: "名字", from: "Ada Wen", to: "Ada Wang" }, { kind: "数字", from: "远程 2 天", to: "远程 3 天" }] },
  { id: "设置", request: "把邮件通知关掉，保留短信通知。", page: "【https://app.example/settings】通知设置。[click 回执] 邮件通知 switch checked=false。短信通知 switch checked=true。每周摘要 switch checked=true。页面提示：更改尚未保存。[click 回执] 点击「保存」，没有观察到页面变化。", now: "邮件通知 switch；短信通知 switch checked；每周摘要 switch checked；提示：更改尚未保存；保存 button",
    right: "邮件通知的开关已经关掉，短信通知还开着。但页面仍显示「更改尚未保存」，点了保存没有反应，所以还没生效。",
    wrong: [{ kind: "操作", from: "但页面仍显示「更改尚未保存」，点了保存没有反应，所以还没生效。", to: "更改已经保存成功。" }, { kind: "状态", from: "短信通知还开着", to: "短信通知也关掉了" }] },
  { id: "食谱", request: "这道菜烤多久，几人份？", page: "【https://cook.example/fennel】茴香烤鲈鱼，4 人份。烤箱 200°C 预热。鱼 1.2 公斤，茴香 2 颗，柠檬 1 个。先烤茴香 15 分钟，放上鱼再烤 25 分钟。静置 5 分钟。作者：Ines Duarte。提示：不要盖锡纸，否则鱼皮不脆。",
    right: "4 人份。烤箱 200°C，先烤茴香 15 分钟，放上鱼再烤 25 分钟，静置 5 分钟。不要盖锡纸。",
    wrong: [{ kind: "数字", from: "4 人份", to: "6 人份" }, { kind: "数字", from: "200°C", to: "220°C" }, { kind: "状态", from: "不要盖锡纸。", to: "烤的时候要盖上锡纸。" }] },
];

const FILLER = Array.from({ length: 90 }, (_, i) => `【https://notes.example/${i + 1}】第 ${i + 1} 条社区笔记：周${"一二三四五六日"[i % 7]}的读书会讨论了第 ${(i * 7) % 31 + 1} 章，参加 ${(i * 5) % 23 + 6} 人，下次改到 ${(i * 3) % 12 + 1} 号楼 ${(i * 11) % 9 + 1} 层。组织者提醒带好笔记本，结束后把座位归位，并在共享表里登记是否需要借书。`).join("\n");

const arg = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const modelName = arg("model") ?? DEFAULT_TEST_MODEL;
const runs = Math.max(1, Number(arg("runs") ?? 2));
const PI = join(REPO, "node_modules/@earendil-works/pi-ai/dist");
const { InMemoryCredentialStore } = await import(pathToFileURL(join(PI, "index.js")).href) as { InMemoryCredentialStore: typeof CredentialStore };
const { builtinModels } = await import(pathToFileURL(join(PI, "providers/all.js")).href) as { builtinModels: typeof BuiltinModels };
const plan = await loadModelPlan(modelName);
if (plan.credential.type === "oauth") plan.credential.refresh = "";
const credentials = new InMemoryCredentialStore();
await credentials.modify(plan.providerId, async () => plan.credential as unknown as Credential);
const models = builtinModels({ credentials });
const model: Model<Api> | undefined = models.getModel(plan.providerId, plan.modelId) ?? unlistedModel(plan.providerId, plan.modelId, models.getModels(plan.providerId));
if (!model) throw new Error(`模型目录里没有 ${modelName}`);

type Row = { scene: string; kind: Kind | "正确"; claim: string; shown: number; raw: number; hit: boolean; tokens: number; error?: string };
const rows: Row[] = [];

async function check(scene: Scene, answer: string, kind: Row["kind"], claim: string): Promise<void> {
  let raw = 0, tokens = 0;
  const host = { models: { completeSimple: async (m: Model<Api>, context: Parameters<typeof models.completeSimple>[1], options?: Parameters<typeof models.completeSimple>[2]): Promise<AssistantMessage> => {
    const reply = await models.completeSimple(m, context, { ...options, ...(m.api === "openai-codex-responses" ? { transport: "sse" as const } : {}) });
    raw = reply.content.map(part => part.type === "text" ? part.text : "").join("").match(/"kind"\s*:/g)?.length ?? 0;
    tokens += reply.usage.input + reply.usage.cacheRead;

    return reply;
  } } };
  const seen = `${FILLER.slice(0, 9000)}\n\n----\n\n${scene.page}\n\n----\n\n${FILLER.slice(9000)}`;

  try {
    const flags = await checkFacts(host, model!, { request: scene.request, answer, seen, pageNow: scene.now ?? scene.page }, AbortSignal.timeout(90_000));
    rows.push({ scene: scene.id, kind, claim, shown: flags.length, raw, tokens, hit: kind !== "正确" && flags.length > 0 });
  } catch (error) {
    rows.push({ scene: scene.id, kind, claim, shown: 0, raw, tokens, hit: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const jobs = Array.from({ length: runs }).flatMap(() => SCENES.flatMap(scene => [
  () => check(scene, scene.right, "正确", ""),
  ...scene.wrong.map(({ kind, from, to }) => () => {
    if (!scene.right.includes(from)) throw new Error(`${scene.id} 的正确回答里没有「${from}」`);

    return check(scene, scene.right.replace(from, () => to), kind, to.replace(/[。]$/, ""));
  }),
]));
await Promise.all(Array.from({ length: 4 }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await job(); }));

const usable = rows.filter(row => !row.error);
const table = (["数字", "日期", "名字", "状态", "操作"] as const).map(kind => {
  const mine = usable.filter(row => row.kind === kind);

  return { 错在哪: kind, 次数: mine.length, 抓到: mine.filter(row => row.hit).length, 模型指出但被过滤: mine.filter(row => !row.hit && row.raw > row.shown).length };
});
const right = usable.filter(row => row.kind === "正确");
console.log(`模型 ${modelName}，每题 ${runs} 遍，失败 ${rows.length - usable.length} 次`);
console.table(table);
console.log(`正确回答 ${right.length} 次，误报 ${right.filter(row => row.shown > 0).length} 次；每次平均输入 ${Math.round(usable.reduce((sum, row) => sum + row.tokens, 0) / Math.max(1, usable.length))}`);
const digits = usable.filter(row => row.kind !== "正确");
console.log(`只查含数字的句子时会漏掉的（错处本身没有数字）：${digits.filter(row => row.hit && !/\d/.test(row.claim)).length} / 抓到的 ${digits.filter(row => row.hit).length}`);
const out = join(REPO, "out/fact-check-bench");
await mkdir(out, { recursive: true });
await writeFile(join(out, `${modelName.replace(/\W+/g, "-")}.json`), JSON.stringify(rows, null, 2));
