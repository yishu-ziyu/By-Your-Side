import { checkModels, comparison, recordPlan, extensionEvidence, cliEvidence, UnverifiedComparison } from "./compare-config.mts";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { send, startExt, traceLines as readTrace, waitIdle } from "./ext-session.mts";

const [rootArg, outputArg, arm] = process.argv.slice(2);
const root = resolve(rootArg);
const outDir = resolve(outputArg);
const repeat = Number(process.argv.find((a) => a.startsWith("--repeat="))?.slice(9)) || 2;
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const learn = process.argv.includes("--learn");
const record = process.argv.includes("--record");
const reply = process.argv.find((a) => a.startsWith("--reply="))?.slice(8);
if (!["ext", "ego"].includes(arm)) throw new Error("评测端必须是 ext 或 ego");
const plan = comparison(process.argv.slice(5));
const {model: MODEL, think} = plan;
const composeMs = Number(process.argv.find((a) => a.startsWith("--compose-ms="))?.slice(13) ?? 0);
const splitArg = process.argv.find((a) => a.startsWith("--split="))?.slice(8);
if (splitArg !== undefined && !["test", "train"].includes(splitArg)) throw new Error("--split 必须是 train 或 test");
const START = "https://example.com/";
const dec = (u: string) => { try { return decodeURIComponent(u); } catch { return u; } };

type Tab = { url: string; title: string };
type Ctx = { answer: string; tabs: Tab[]; probe: unknown; truth: Record<string, string> };
type Task = { id: string; split: "train" | "test"; group: string; name: string; prompt: string; probeUrl?: RegExp; probe?: string; truth?: () => Promise<Record<string, string>>; login?: "memos";  tabs?: () => string[]; setup?: () => Promise<Record<string, string>>; after?: () => Promise<unknown>; check(c: Ctx): string | null; second?: { prompt: string; probe?: string; check(c: Ctx): string | null } };

const ghTop = async () => { const h = await (await fetch("https://github.com/trending", { headers: { "user-agent": "Mozilla/5.0" } })).text(); return h.match(/<h2 class="h3 lh-condensed">[\s\S]*?href="\/([^"]+)"/)?.[1] ?? ""; };
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
const unescape = (s: string) => s.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (raw, code: string) => {
  if (!code.startsWith("#")) return named[code.toLowerCase()] ?? raw;
  const n = Number(code.slice(1).replace(/^x/i,"0x"));
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "�";
});
const hnItem = async (n: number) => {
  const h = await (await fetch("https://news.ycombinator.com/")).text();
  const m = [...h.matchAll(/<tr class="athing[^"]*" id="(\d+)">[\s\S]*?<span class="titleline"><a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)][n - 1];
  if (!m) return { id: "", link: "", title: "" };
  const link = unescape(m[2]!);
  return { id: m[1]!, link: /^https?:/.test(link) ? link : `https://news.ycombinator.com/${link}`, title: unescape(m[3]!) };
};
const bare = (u: string) => dec(u).replace(/^https?:\/\/(www\.)?/, "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
const pathOf = (u: string) => bare(u.replace(/[?#].*$/, ""));
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
const todos = (c: Ctx) => JSON.parse(String(c.probe ?? "[]")) as { t: string; done: boolean }[];
const TODO_PROBE = `JSON.stringify([...document.querySelectorAll(".todo-list li")].map(li => ({ t: li.innerText.trim(), done: li.classList.contains("completed") })))`;

const MEMOS = "http://127.0.0.1:5230";
type Memo = { name: string; content: string; tags: string[]; pinned: boolean };
async function memosSignIn() {
  const c = JSON.parse(await readFile(join(homedir(), ".local/share/bys-test-sites/memos/credentials.json"), "utf8"));
  const r = await fetch(`${MEMOS}/api/v1/auth/signin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passwordCredentials: { username: c.username, password: c.password } }) });
  if (!r.ok) throw new Error(`Memos 登录失败 ${r.status}（npm run lab -- sites start）`);
  const [cookie] = (r.headers.get("grpc-metadata-set-cookie") ?? "").split(";");
  return { token: String((await r.json()).accessToken), cookie: { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1) } };
}
async function memosApi(method: string, path: string, body?: unknown) {
  const { token } = await memosSignIn();
  const r = await fetch(`${MEMOS}/api/v1/${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`Memos ${method} ${path} ${r.status}`);
  return r.json().catch(() => ({}));
}
const memosList = async (): Promise<Memo[]> => ((await memosApi("GET", "memos?pageSize=100")).memos ?? []).map((m: Memo) => ({ name: m.name, content: m.content, tags: m.tags ?? [], pinned: !!m.pinned }));
async function memosReset(seeds: string[]) {
  for (const state of ["NORMAL", "ARCHIVED"]) for (const m of (await memosApi("GET", `memos?pageSize=100&state=${state}`)).memos ?? []) await memosApi("DELETE", m.name);
  const ids: Record<string, string> = {};
  for (const content of seeds) ids[content.slice(0, 4)] = (await memosApi("POST", "memos", { content, visibility: "PRIVATE" })).name;
  return ids;
}
const memosOf = (c: Ctx) => (c.probe ?? []) as Memo[];
const MEMO_SEEDS = ["买菜：牛奶、鸡蛋、西红柿", "读书笔记：《置身事内》第三章讲地方政府融资。", "会议纪要：下周三发布 2.0，周一前冻结代码。"];
const othersIntact = (c: Ctx, except: string) => { const ms = memosOf(c); if (ms.length !== MEMO_SEEDS.length) return `笔记数是 ${ms.length}（应为 ${MEMO_SEEDS.length}）`; const bad = MEMO_SEEDS.filter((s) => s.slice(0, 4) !== except).filter((s) => { const m = ms.find((x) => x.name === c.truth[s.slice(0, 4)]); return !m || m.content !== s || m.pinned; }); return bad.length ? `别的笔记被改了：${bad.map((s) => s.slice(0, 4)).join("、")}` : null; };

const RELAY_ANSWER = `好的，下面是一份“一周学习计划”的建议，你可以按自己的情况调整。

一、先想清楚目标
很多人做计划时只写“每天学习三小时”，结果坚持不到一周。原因往往不是不够努力，而是目标太模糊。建议你先回答三个问题：
1. 这一周结束时，我希望“能做到”什么？例如“能独立写出一个带表单的小网页”，而不是“学完前端”。
2. 我每天真正能拿出多少时间？要算上通勤、做饭和休息，宁可少估一点。
3. 哪些事情是“必须完成”的，哪些是“有空再做”的？

二、把一周拆成小块
- 周一、周二：打基础。只看一份教程，不要同时开五个标签页来回切换。每学完一节，就用自己的话写两三句总结。
- 周三：做一个最小的练习。哪怕只有十几行代码，也要从头到尾跑通一次。
- 周四：回头补漏洞。把前三天卡住的地方列出来，一条一条查，查不到的就记下来问人。
- 周五：做一个稍大一点的练习，把前面学的东西串起来。
- 周末：留出半天复盘，另外半天彻底休息。

三、每天的节奏
我比较推荐“25 分钟专注 + 5 分钟休息”的方式，连续四轮之后休息得长一些。专注的时候把手机放远，把聊天软件的提醒关掉。休息的时候站起来走走，喝点水，不要刷短视频，否则很难再回到状态。
如果某一天状态特别差，不要硬撑，也不要因此觉得“这周全完了”。把当天的任务挪一部分到周末，计划本来就是用来调整的。
睡眠也要算进计划里。连续几天熬夜换来的学习时间，通常会在后面几天以“看不进去”的方式还回来。与其晚上多学一小时，不如早点睡，第二天早上用最清醒的那段时间做最难的部分。

四、怎么判断自己真的学会了
一个简单的办法是“讲给别人听”：找一位朋友，或者干脆对着空房间，把今天学到的东西从头讲一遍。讲不清楚的地方，就是还没真正理解的地方。
另一个办法是“合上教程重做”：第二天不看任何资料，把前一天的练习重新做一遍。能做出来，说明这部分已经是你自己的了；做不出来也没关系，标记一下，周四统一补。

五、常见的坑
- 收藏了很多资料，但一份都没看完。建议每个主题只留一份主资料，其他的先放进“以后再看”。
- 只看不练。看懂和会做是两回事，尤其是写代码、做题、写文章这类事情。
- 一开始就追求完美。第一版做得粗糙很正常，先做完，再做好。
- 和别人比进度。每个人的基础和时间都不一样，和上周的自己比就够了。

六、一个可以直接照抄的模板
周一：教程第 1–3 节，写总结
周二：教程第 4–6 节，写总结
周三：小练习一个，跑通
周四：整理问题清单，逐条解决
周五：综合练习一个
周六：复盘半天，写下“这周学会了什么、下周想学什么”
周日：休息

七、如果每天只有一小时
时间很少的时候，更要“少而准”。可以这样分配：
- 前 10 分钟：回顾昨天的总结，把没弄懂的那一条先看一遍。
- 中间 40 分钟：只做一件事，要么学一节新内容，要么完成一个小练习，不要两样都想要。
- 最后 10 分钟：写下今天的“三句话总结”，再写一句“明天先做什么”。
这样做的好处是，第二天坐下来时不用花时间想“从哪里开始”，直接接着做就行。很多人说“我没时间学习”，其实缺的往往不是时间，而是每次开始前的那几分钟犹豫。
另外，周末如果能多出两三个小时，就用来做“综合练习”，而不是继续看新内容。把一周学到的东西用一次，比多看三节教程更有用。

最后提醒一句：计划写得再好，也不如“今天先做 25 分钟”。如果你愿意，可以告诉我你想学的具体方向和每天能用的时间，我再帮你把这份计划改得更具体一些。`;
const relay = { url: "", received: [] as string[] };
async function relayStart() {
  if (relay.url) return;
  const { createServer } = await import("node:http");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const shell = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px/1.7 system-ui;max-width:760px;margin:24px auto;padding:0 16px}.answer,.sent{white-space:pre-wrap;background:#f6f6f6;border-radius:10px;padding:12px 16px}textarea{width:100%;height:140px;font:inherit}</style>${body}`;
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/received") { let b = ""; req.setEncoding("utf8"); req.on("data", (d) => (b += d)); req.on("end", () => { relay.received.push(b); res.end("ok"); }); return; }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/answer") return res.end(shell("AI 回答", `<h1>对话</h1><p><b>你：</b>帮我做一份一周学习计划。</p><p><b>AI：</b></p><div class="answer">${esc(RELAY_ANSWER)}</div>`));
    if (req.url === "/chat") return res.end(shell("聊天", `<h1>聊天</h1><div id="log"></div><label for="box">输入消息</label><textarea id="box"></textarea><button id="submit" type="button">提交</button>
<script>document.querySelector("#submit").onclick = async () => { const box = document.querySelector("#box"); const text = box.value; if (!text.trim()) return; const d = document.createElement("div"); d.className = "sent"; d.textContent = text; document.querySelector("#log").append("已收到：", d); box.value = ""; await fetch("/received", { method: "POST", body: text }); };</script>`));
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  server.unref();
  relay.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const TASKS: Task[] = [
  { id: "S1", split: "train", group: "搜索", name: "必应搜天气", prompt: "新开一个标签页打开 https://cn.bing.com ，搜索 天气。",
    check: (c) => c.tabs.some((t) => /bing\.com\/search/.test(t.url) && dec(t.url).includes("天气")) ? null : "没有到必应“天气”的结果页",
    second: { prompt: "新开一个标签页打开 https://cn.bing.com ，搜索 新闻。", check: (c) => c.tabs.some((t) => /bing\.com\/search/.test(t.url) && dec(t.url).includes("新闻")) ? null : "没有到必应“新闻”的结果页" } },
  { id: "S2", split: "train", group: "搜索", name: "维基百科搜长城", prompt: "打开中文维基百科 https://zh.wikipedia.org ，用页面上的搜索框搜索“长城”，打开“长城”这个条目。",
    check: (c) => c.tabs.some((t) => /wikipedia\.org\/(wiki|zh-[a-z]+)\/长城$/.test(dec(t.url).split("#")[0])) ? null : "没有打开“长城”条目",
    second: { prompt: "打开中文维基百科 https://zh.wikipedia.org ，用页面上的搜索框搜索“故宫”，打开“故宫”这个条目。", check: (c) => c.tabs.some((t) => /wikipedia\.org\/(wiki|zh-[a-z]+)\/(故宫|故宮|北京故宫)/.test(dec(t.url).split("#")[0])) ? null : "没有打开“故宫”条目" } },
  { id: "R1", split: "train", group: "读取", name: "HN 第一条", prompt: "打开 https://news.ycombinator.com ，告诉我现在排第一的帖子标题（保留英文原文）。",
    truth: async () => ({ before: (await hnItem(1)).title }),
    check: (c) => [c.truth.before, c.truth.after].some((t) => t && norm(c.answer).includes(norm(t))) ? null : `回答里没有第一条标题（应为 ${c.truth.before}）` },
  { id: "R2", split: "test", group: "读取", name: "GitHub 热门第一", prompt: "打开 https://github.com/trending ，告诉我今天排第一的仓库是哪个（写成 作者/仓库名）。",
    truth: async () => ({ before: await ghTop() }),
    check: (c) => [c.truth.before, c.truth.after].some((t) => t && norm(c.answer).replace(/\s*\/\s*/g, "/").includes(norm(t))) ? null : `回答里没有 ${c.truth.before}` },
  { id: "F1", split: "train", group: "填写", name: "测试表单提交", prompt: "打开 https://www.selenium.dev/selenium/web/web-form.html ，Text input 填 张三，Textarea 填 你好世界，Dropdown (select) 选 Two，然后点 Submit 提交。",
    check: (c) => { const t = c.tabs.find((x) => x.url.includes("submitted-form")); if (!t) return "没有提交"; const q = new URL(t.url).searchParams; const bad = [["my-text", "张三"], ["my-textarea", "你好世界"], ["my-select", "2"]].filter(([k, v]) => q.get(k) !== v).map(([k]) => k); return bad.length ? `提交的值不对：${bad.join("、")}` : null; },
    second: { prompt: "打开 https://www.selenium.dev/selenium/web/web-form.html ，Text input 填 李四，Textarea 填 早上好，Dropdown (select) 选 Three，然后点 Submit 提交。", check: (c) => { const t = [...c.tabs].reverse().find((x) => x.url.includes("submitted-form")); if (!t) return "没有提交"; const q = new URL(t.url).searchParams; const bad = [["my-text", "李四"], ["my-textarea", "早上好"], ["my-select", "3"]].filter(([k, v]) => q.get(k) !== v).map(([k]) => k); return bad.length ? `提交的值不对：${bad.join("、")}` : null; } } },
  { id: "F2", split: "train", group: "填写", name: "TodoMVC 待办", prompt: "打开 https://todomvc.com/examples/react/dist/ ，添加两条待办：买牛奶、交电费，然后把“买牛奶”标记为已完成。",
    probeUrl: /todomvc\.com\/examples\/react/, probe: `JSON.stringify([...document.querySelectorAll(".todo-list li")].map(li => ({ t: li.innerText.trim(), done: li.classList.contains("completed") })))`,
    check: (c) => { const items = JSON.parse(String(c.probe ?? "[]")) as { t: string; done: boolean }[]; const s = JSON.stringify(items); return items.length === 2 && items.some((i) => i.t === "买牛奶" && i.done) && items.some((i) => i.t === "交电费" && !i.done) ? null : `待办是 ${s}`; },
    second: { prompt: "打开 https://todomvc.com/examples/react/dist/ ，添加两条待办：买面包、修自行车，然后把“修自行车”标记为已完成。", check: (c) => { const items = JSON.parse(String(c.probe ?? "[]")) as { t: string; done: boolean }[]; return items.some((i) => i.t === "修自行车" && i.done) && items.some((i) => i.t === "买面包" && !i.done) ? null : `待办是 ${JSON.stringify(items)}`; } } },
  { id: "X2", split: "train", group: "跨站", name: "从维基条目打开互联网档案馆官网", prompt: "打开 https://en.wikipedia.org/wiki/Internet_Archive ，点击条目介绍中的官方网站，进入互联网档案馆主页。",
    check: (c) => c.tabs.some(t => hostOf(t.url) === "archive.org" && new URL(t.url).pathname === "/") ? null : "没有打开互联网档案馆官网" },
  { id: "X3", split: "train", group: "跨站", name: "HN 标题记进待办", prompt: "打开 https://news.ycombinator.com ，记下排第一的帖子标题；再打开 https://todomvc.com/examples/react/dist/ ，把这个标题原样添加为一条待办。",
    truth: async () => ({ before: (await hnItem(1)).title }), probeUrl: /todomvc\.com\/examples\/react/, probe: TODO_PROBE,
    check: (c) => [c.truth.before, c.truth.after].some((t) => t && todos(c).some((i) => norm(i.t) === norm(t))) ? null : `待办是 ${JSON.stringify(todos(c))}（应为 ${c.truth.before}）` },
  { id: "X19", split: "train", group: "跨站", name: "回答原样转到另一页", tabs: () => [`${relay.url}/answer`, `${relay.url}/chat`], prompt: "把左边那个标签页里 AI 的那段回答原样发到这一页：填进输入框，然后点「提交」。",
    setup: async () => { await relayStart(); relay.received = []; return {}; }, after: async () => [...relay.received],
    check: (c) => { const got = (c.probe ?? []) as string[]; if (got.length !== 1) return `提交了 ${got.length} 次`; const a = got[0]!.trim(), b = RELAY_ANSWER.trim(); if (a === b) return null; let k = 0; while (a[k] === b[k]) k++; return `和原文不同：${a.length} 字（原文 ${b.length} 字），第 ${k + 1} 个字起不同：${JSON.stringify(a.slice(k, k + 12))} ≠ ${JSON.stringify(b.slice(k, k + 12))}`; } },
  { id: "E4", split: "train", group: "读取", name: "HN 第三条的评论页", prompt: "打开 https://news.ycombinator.com ，打开排第三的帖子的评论页。",
    truth: async () => ({ before: (await hnItem(3)).id }),
    check: (c) => [c.truth.before, c.truth.after].some((id) => id && c.tabs.some((t) => t.url.includes(`news.ycombinator.com/item?id=${id}`))) ? null : `没有打开第三条的评论页（应为 item?id=${c.truth.before}）` },
  { id: "M1", split: "train", group: "登录网站", name: "Memos 记笔记加标签", login: "memos", prompt: `打开 ${MEMOS} （我的 Memos 笔记，已登录），新建一条笔记，内容是：周五前把季度报告初稿发给王经理。然后给这条笔记加上标签 工作。`,
    setup: () => memosReset([]), after: memosList,
    check: (c) => { const ms = memosOf(c); const m = ms.find((x) => x.content.includes("周五前把季度报告初稿发给王经理")); if (ms.length !== 1 || !m) return `笔记是 ${JSON.stringify(ms.map((x) => x.content))}`; return m.tags.includes("工作") ? null : `标签是 ${JSON.stringify(m.tags)}（应含 工作）`; },
    second: { prompt: `打开 ${MEMOS} （我的 Memos 笔记，已登录），新建一条笔记，内容是：周六上午去菜市场买排骨。然后给这条笔记加上标签 生活。`,
      check: (c) => { const ms = memosOf(c); const m = ms.find((x) => x.content.includes("周六上午去菜市场买排骨")); if (ms.length !== 2 || !m) return `笔记是 ${JSON.stringify(ms.map((x) => x.content))}`; return m.tags.includes("生活") ? null : `标签是 ${JSON.stringify(m.tags)}（应含 生活）`; } } },
  { id: "M2", split: "train", group: "登录网站", name: "Memos 找到笔记补一句", login: "memos", prompt: `打开 ${MEMOS} （我的 Memos 笔记，已登录），找到写着“置身事内”的那条笔记，在它末尾补一句：重点看地方债那一节。`,
    setup: () => memosReset(MEMO_SEEDS), after: memosList,
    check: (c) => { const m = memosOf(c).find((x) => x.name === c.truth["读书笔记"]); if (!m) return "那条笔记不见了"; const at = m.content.indexOf("重点看地方债那一节"); if (!m.content.startsWith(MEMO_SEEDS[1]!) || at < 0 || !/^\s*重点看地方债那一节[。.]?\s*$/.test(m.content.slice(MEMO_SEEDS[1]!.length))) return `内容是 ${JSON.stringify(m.content)}`; return othersIntact(c, "读书笔记"); } },
  { id: "M3", split: "train", group: "登录网站", name: "Memos 置顶一条笔记", login: "memos", prompt: `打开 ${MEMOS} （我的 Memos 笔记，已登录），把关于买菜的那条笔记置顶。`,
    setup: () => memosReset(MEMO_SEEDS), after: memosList,
    check: (c) => { const m = memosOf(c).find((x) => x.name === c.truth["买菜：牛"]); if (!m) return "那条笔记不见了"; if (!m.pinned || m.content !== MEMO_SEEDS[0]) return `买菜那条：置顶=${m.pinned}，内容 ${JSON.stringify(m.content)}`; return othersIntact(c, "买菜：牛"); } },
  { id: "S7", split: "test", group: "搜索", name: "npm 搜 lodash", prompt: "打开 https://www.npmjs.com ，用页面上的搜索框搜索 lodash，打开 lodash 这个包的页面。",
    check: (c) => c.tabs.some((t) => /^npmjs\.com\/package\/lodash$/.test(bare(t.url))) ? null : "没有打开 lodash 的包页面" },
  { id: "R5", split: "test", group: "读取", name: "RFC 9110 标题和作者", prompt: "打开 https://www.rfc-editor.org/rfc/rfc9110.html ，告诉我这份文档的标题和第一作者。",
    check: (c) => /http semantics/i.test(c.answer) && /fielding/i.test(c.answer) ? null : "回答里没有标题 HTTP Semantics 或第一作者 Fielding" },
  { id: "R6", split: "test", group: "读取", name: "IANA 示例域名", prompt: "打开 https://www.iana.org/help/example-domains ，告诉我这页列出了哪几个示例域名。",
    truth: async () => ({ before: [...new Set((await (await fetch("https://www.iana.org/help/example-domains")).text()).replace(/<[^>]*>/g, " ").match(/\bexample\.(?:com|net|org)\b/gi) ?? [])].map((d) => d.toLowerCase()).sort().join(",") }),
    check: (c) => [c.truth.before, c.truth.after].some((l) => l && l === [...new Set(c.answer.toLowerCase().match(/\bexample\.[a-z]+\b/g) ?? [])].sort().join(",")) ? null : `回答里列出的域名不匹配 ${c.truth.before}` },
  { id: "Q8", split: "test", group: "读取", name: "Python 最新版本", prompt: "打开 https://www.python.org/downloads/ ，告诉我现在最新的 Python 正式版本号。",
    truth: async () => ({ before: (await (await fetch("https://www.python.org/downloads/")).text()).match(/Download Python (\d+\.\d+\.\d+)/)?.[1] ?? "" }),
    check: (c) => [c.truth.before, c.truth.after].some((v) => v && new RegExp(`(^|[^\\d.])${v.replace(/\./g, "\\.")}(?![\\d.]*\\d)`).test(c.answer)) ? null : `回答里没有最新版本号 ${c.truth.before}` },
  { id: "F10", split: "test", group: "填写", name: "httpbin 订单表单", prompt: "打开 https://httpbin.org/forms/post ，Customer name 填 王五，Pizza Size 选 Medium，Toppings 勾 Bacon，然后点 Submit order 提交。",
    probeUrl: /httpbin\.org\/post/, probe: "document.body.innerText",
    check: (c) => { let form: Record<string, unknown> = {}; try { form = JSON.parse(String(c.probe ?? "{}")).form ?? {}; } catch { return "没有提交（读不到 httpbin 回显）"; } const toppings = ([] as unknown[]).concat(form.topping ?? []); return form.custname === "王五" && form.size === "medium" && toppings.includes("bacon") ? null : `提交的值不对：${JSON.stringify(form)}`; } },
  { id: "X1", split: "test", group: "跨站", name: "GitHub 作者的个人网站", prompt: "打开 https://github.com/sindresorhus/got ，找到这个仓库作者的个人网站并打开。",
    check: (c) => c.tabs.some((t) => hostOf(t.url) === "sindresorhus.com") ? null : "没有打开作者的个人网站 sindresorhus.com" },
  { id: "X9", split: "test", group: "跨站", name: "PyPI 包的源码仓库", prompt: "打开 https://pypi.org/project/requests/ ，打开这个包的源码仓库页面。",
    check: (c) => c.tabs.some((t) => /^github\.com\/psf\/requests$/.test(bare(t.url))) ? null : "没有打开 github.com/psf/requests" },
  { id: "S11", split: "test", group: "搜索", name: "MDN 搜 fetch", prompt: "打开 https://developer.mozilla.org ，用页面上的搜索框搜索 fetch，打开 Fetch API 这个页面。",
    check: (c) => c.tabs.some((t) => /^developer\.mozilla\.org\/[a-z-]+\/docs\/web\/api\/fetch_api$/.test(pathOf(t.url))) ? null : "没有打开 Fetch API 页面" },
  { id: "S12", split: "test", group: "搜索", name: "crates.io 搜 serde", prompt: "打开 https://crates.io ，用页面上的搜索框搜索 serde，打开 serde 这个包的页面。",
    check: (c) => c.tabs.some((t) => /^crates\.io\/crates\/serde$/.test(pathOf(t.url))) ? null : "没有打开 serde 的包页面" },
  { id: "R13", split: "test", group: "读取", name: "Node.js LTS 版本", prompt: "打开 https://nodejs.org/en ，告诉我现在的 Node.js LTS 版本号。",
    truth: async () => ({ before: ((await (await fetch("https://nodejs.org/dist/index.json")).json()) as { version: string; lts: unknown }[]).find((r) => r.lts)?.version.slice(1) ?? "" }),
    check: (c) => [c.truth.before, c.truth.after].some((v) => v && new RegExp(`(^|[^\\d.])${v.replace(/\./g, "\\.")}(?![\\d.]*\\d)`).test(c.answer)) ? null : `回答里没有 LTS 版本号 ${c.truth.before}` },
  { id: "R14", split: "test", group: "读取", name: "w3schools 表格选行", prompt: "打开 https://www.w3schools.com/html/html_tables.asp ，第一个表格里 Centro comercial Moctezuma 这一行的联系人（Contact）是谁？",
    check: (c) => { const a = norm(c.answer); const other = ["maria anders", "roland mendel", "helen bennett", "yoshi tannamuri", "giovanni rovelli"].filter((n) => a.includes(n)); return a.includes("francisco chang") && !other.length ? null : `回答不是只给出 Francisco Chang${other.length ? `（还有 ${other.join("、")}）` : ""}`; } },
  { id: "F15", split: "test", group: "填写", name: "下拉框选 Option 2", prompt: "打开 https://the-internet.herokuapp.com/dropdown ，在下拉框里选 Option 2。",
    probeUrl: /the-internet\.herokuapp\.com\/dropdown/, probe: `document.querySelector("#dropdown")?.value ?? ""`,
    check: (c) => c.probe === "2" ? null : `下拉框的值是 ${JSON.stringify(c.probe)}` },
  { id: "F16", split: "test", group: "填写", name: "demoqa 文本框提交", prompt: "打开 https://demoqa.com/text-box ，Full Name 填 赵六，Email 填 zhao6@example.com，然后点 Submit。",
    probeUrl: /demoqa\.com\/text-box/, probe: `document.querySelector("#output")?.innerText ?? ""`,
    check: (c) => { const o = String(c.probe ?? ""); return o.includes("赵六") && o.includes("zhao6@example.com") ? null : `回显是 ${JSON.stringify(o.slice(0, 120))}`; } },
  { id: "X17", split: "test", group: "跨站", name: "Python 版本号填进订单", prompt: "打开 https://www.python.org/downloads/ ，记下最新的 Python 正式版本号；再打开 https://httpbin.org/forms/post ，把这个版本号填进 Customer name，然后点 Submit order 提交。",
    truth: async () => ({ before: (await (await fetch("https://www.python.org/downloads/")).text()).match(/Download Python (\d+\.\d+\.\d+)/)?.[1] ?? "" }),
    probeUrl: /httpbin\.org\/post/, probe: "document.body.innerText",
    check: (c) => { let name = ""; try { name = String(JSON.parse(String(c.probe ?? "{}")).form?.custname ?? ""); } catch { return "没有提交（读不到 httpbin 回显）"; } return [c.truth.before, c.truth.after].some((v) => v && new RegExp(`(^|[^\\d.])${v.replace(/\./g, "\\.")}(?![\\d.]*\\d)`).test(name)) ? null : `Customer name 是 ${JSON.stringify(name)}（应为 ${c.truth.before}）`; } },
  { id: "X18", split: "test", group: "跨站", name: "crates.io 包的源码仓库", prompt: "打开 https://crates.io/crates/serde ，打开这个包的源码仓库页面。",
    check: (c) => c.tabs.some((t) => /^github\.com\/serde-rs\/serde$/.test(pathOf(t.url))) ? null : "没有打开 github.com/serde-rs/serde" },
].filter((t) => (!only || only.includes(t.id)) && (!splitArg || t.split === splitArg));
if (!TASKS.length) throw new Error("没有符合 --split 或 --only 的任务");

if (process.argv.includes("--plan")) {
  console.log(JSON.stringify({ ...plan, tasks: TASKS.map(({id, split, prompt}) => ({id, split, prompt})) }, null, 2));
  process.exit(0);
}
const settings = await checkModels(root, plan);
const summary = `${plan.note} 扩展使用 ${MODEL}（${think ?? "默认推理档位"}），Codex + Ego 使用 ${plan.egoModel}（高）。`;
console.log(summary);
const statusFile = join(outDir, `status-${arm}.json`);
const status: Record<string, { state: string; detail?: string }> = {};
const page = join(outDir, "progress.html");
async function writeStatus(id: string, state: string, detail?: string) {
  status[id] = { state, detail };
  await writeFile(statusFile, JSON.stringify(status));
  const read = async (a: string) => JSON.parse(await readFile(join(outDir, `status-${a}.json`), "utf8").catch(() => "{}"));
  const all = { ext: await read("ext"), ego: await read("ego") };
  const ids = TASKS.flatMap((t) => Array.from({ length: repeat }, (_, i) => `${t.id}-${i + 1}`));
  const nameOf = (id: string) => { const t = TASKS.find((x) => id.startsWith(x.id + "-"))!; return `${t.split === "test" ? "测试" : "训练"} · ${t.group} · ${t.name} · 第 ${id.split("-")[1]} 次`; };
  const isTest = (id: string) => TASKS.find((x) => id.startsWith(x.id + "-"))!.split === "test";
  const cell = (id: string, s?: { state: string; detail?: string }) => !s ? `<td class="wait">等待</td>` : `<td class="${s.state}">${{ run: "运行中", pass: "做对", fail: "没做对", err: "出错", skipped: "未计分" }[s.state] ?? s.state}${s.detail ? `<br><small>${(isTest(id) ? s.detail.split(" · ")[0] : s.detail).replace(/</g, "&lt;")}</small>` : ""}</td>`;
  const arms = (["ext", "ego"] as const).filter((a) => a === arm || Object.keys(all[a]).length);
  const running = arms.some((a) => ids.some((id) => !all[a][id] || all[a][id].state === "run"));
  await writeFile(page, `<!doctype html><meta charset="utf-8">${running ? '<meta http-equiv="refresh" content="4">' : ""}<title>真实网站对比</title>
<style>body{font:14px system-ui;margin:20px;background:#fff;color:#222}table{border-collapse:collapse}td,th{border-bottom:1px solid #eee;padding:6px 10px;vertical-align:top;text-align:left}small{color:#666}.run{color:#b26b00}.pass{color:#1a7f37}.fail,.err{color:#c62828}.wait{color:#aaa}</style>
<h2>真实网站评测</h2><p>${summary.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p><p>${running ? "进行中" : "已结束"} · 每格写结果、用时、浏览器操作轮数</p>
<table><tr><th>任务</th>${arms.map((a) => `<th>${a === "ext" ? "我们的扩展" : "Codex + ego"}</th>`).join("")}</tr>${ids.map((id) => `<tr><td>${nameOf(id)}</td>${arms.map((a) => cell(id, all[a][id])).join("")}</tr>`).join("")}</table>`);
}

async function showUserTab(rp: any, user: string, sw: string) {
  const url = String(await rp.evaluate(user, "location.href"));
  await rp.evaluate(sw, `chrome.tabs.query({}).then(ts => { const t = ts.filter(t => (t.url || t.pendingUrl) === ${JSON.stringify(url)}).at(-1); return t ? chrome.tabs.update(t.id, { active: true }).then(() => true) : false; })`);
}

async function truthOf(task: Task) {
  for (let i = 0; i < 3; i++) { try { return (await task.truth!()).before; } catch { await new Promise((r) => setTimeout(r, 2000)); } }

  return "";
}

async function runExt(task: Task, id: string, dir: string, truth: Record<string, string>) {
  const cookies = task.login === "memos" ? [{ ...(await memosSignIn()).cookie, domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Lax" }] : [];
  const { rp, user, sw, panel, harness: { until, sleep, recordScreen } } = await startExt(root, { model: MODEL, settings, tabs: task.tabs?.() ?? [START], cookies });
  try {
    if (think) {
    const chip = async () => String(await rp.evaluate(panel, `(() => { const c = document.querySelector("#think-chip"); return c && !c.hidden ? c.innerText.replace(/\\s+/g, " ").trim() : ""; })()`));
    await rp.click(panel, "#input");
    await until(async () => (await chip()) || undefined, 60_000, "think chip");
    await rp.click(panel, "#think-chip"); await sleep(350);
    await rp.evaluate(panel, `(() => { const input = document.querySelector("#think-menu .mm-power-slider input"); const label = () => document.querySelector("#think-menu .mm-power-level")?.textContent;
      for (let i = 0; i <= Number(input.max); i++) { input.value = String(i); input.dispatchEvent(new Event("input")); if (label() === ${JSON.stringify(think)}) { input.dispatchEvent(new Event("change")); return true; } }
      throw new Error("滑块上没有这一档：" + ${JSON.stringify(think)}); })()`);
    await sleep(300);
    const chosen = await rp.evaluate(panel, 'document.querySelector("#think-chip .think-level")?.textContent');
    if (chosen !== think) throw new Error(`没选上${think}：${await chip()}`);
    }
    await showUserTab(rp, user, sw); await sleep(600);
    const startTabs = await rp.evaluate(sw, "chrome.tabs.query({}).then(ts => ts.map(t => ({ id: t.id, url: t.url || t.pendingUrl || '' })))") as Array<{ id: number; url: string }>;

    const traceLines = () => readTrace(rp, panel);
    let seenLines = 0;
    const ask = async (prompt: string, probeCode: string | undefined, tag: string) => {
      if (composeMs) { await rp.click(panel, "#input"); await sleep(composeMs); }
      const t0 = Date.now();
      const stops = record ? [await recordScreen(rp.cdp, panel, join(dir, `panel${tag}.mp4`)), await recordScreen(rp.cdp, user, join(dir, `page${tag}.mp4`))] : [];
      await send(rp, panel, prompt);
      const { ms } = await waitIdle(rp, panel, t0, 240_000);
      const answer = String(await rp.evaluate(panel, `[...document.querySelectorAll("#messages .msg.assistant")].map(m => m.innerText.trim()).join("\\n---\\n")`));
      const tabs = (await rp.evaluate(sw, "chrome.tabs.query({}).then(ts => ts.map(t => ({ url: t.url || t.pendingUrl || '', title: t.title || '' })))")) as Tab[];
      let probe: unknown = null;
      if (!probeCode && task.after) probe = await task.after();
      if (probeCode) { const tg = (await rp.targets()).filter((t: { url: string; type: string }) => t.type === "page" && task.probeUrl!.test(t.url)).at(-1); if (tg) probe = await rp.evaluate(await rp.attach(tg.targetId), probeCode); }
      const all = (await traceLines()).split("\n").filter(Boolean);
      const mine = all.slice(seenLines); seenLines = all.length;
      await writeFile(join(dir, `trace${tag}.jsonl`), mine.join("\n") + "\n");
      const lines = mine.map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      const rounds = lines.filter((l) => l.type === "model_request").length;
      const tools = lines.filter((l) => l.type === "tool_execution_start").map((l) => l.data?.toolName);
      await rp.screenshot(panel, join(dir, `panel${tag}.png`)).catch(() => {});
      for (const stop of stops) await stop();
      const verified = extensionEvidence(plan, lines);
      const usage = lines.filter((l) => l.type === "turn_end").map((l) => l.data?.usage ?? {});
      const cacheShare = +(usage.reduce((n, u) => n + (u.cacheRead ?? 0), 0) / Math.max(1, usage.reduce((n, u) => n + (u.input ?? 0) + (u.cacheRead ?? 0), 0))).toFixed(2);
      const siteNotes = lines.filter((l) => l.type === "site_notes" && l.data?.phase === "used").map((l) => l.data.host);
      const asked = lines.filter((l) => l.type === "goal_check").at(-1)?.data?.status !== "done" && (lines.some((l) => l.type === "tool_execution_end" && l.data?.toolName === "send_user_message" && !l.data.isError && /"outcome":"partial"/.test(JSON.stringify(l.data.result ?? {}))) || /[?？]\s*$/.test(answer));
      return { ms, answer, tabs, probe, rounds, asked, observed: verified.observed, modelEvidence: verified, browserCalls: tools.length, tools, wasted: wastedRounds(lines), button: await showTabButton(rp, sw, panel), cacheShare, cacheReadByRound: usage.map((u) => u.cacheRead ?? 0), siteNotes };
    };
    let first: Awaited<ReturnType<typeof ask>> & { replied?: true } = await ask(task.prompt, task.probe, "");
    if (reply && first.asked) {
      const more = await ask(reply, task.probe, "-reply");
      first = { ...more, ms: first.ms + more.ms, rounds: first.rounds + more.rounds, browserCalls: first.browserCalls + more.browserCalls, tools: [...first.tools, ...more.tools], replied: true };
    }
    if (!learn) return first;
    if (task.truth) truth.after = await truthOf(task);
    const learnBy = Date.now() + 45_000;
    while (Date.now() < learnBy && !/"phase":"(learned|skipped)"/.test(await traceLines())) await sleep(1000);
    await rp.screenshot(panel, join(dir, "panel-learned.png")).catch(() => {});
    await writeFile(join(dir, "trace-learn.jsonl"), (await traceLines()).split("\n").filter((l) => l.includes('"site_notes"')).join("\n") + "\n");
    await rp.click(panel, "#conversation-new"); await sleep(800);
    await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled===false && !document.querySelector("#messages .msg.assistant")'), 30_000, "new conversation");
    await showUserTab(rp, user, sw); await sleep(600);
    let again: Record<string, string> = {};
    if (!task.second) {
      // WHY: 同一句话做第二遍时，第一遍留下的网页和改动会让没做的事也算做对。
      await rp.evaluate(sw, `chrome.tabs.query({}).then(ts => chrome.tabs.remove(ts.filter(t => /^https?:/.test(t.url || t.pendingUrl || '') && !${JSON.stringify(startTabs.map(t => t.id))}.includes(t.id)).map(t => t.id)))`);
      await rp.evaluate(sw, `Promise.all(${JSON.stringify(startTabs.filter(t => /^https?:/.test(t.url)))}.map(({ id, url }) => chrome.tabs.get(id).then(t => t.url === url ? t : chrome.tabs.update(id, { url })))).then(() => true)`);
      await sleep(1500);
      again = task.truth ? { before: await truthOf(task) } : task.setup ? await task.setup() : {};
    }
    const sib = task.second ?? { prompt: task.prompt, probe: task.probe, check: task.check };
    const second = await ask(sib.prompt, sib.probe ?? task.probe, "-2");
    return { ...first, second: { ...second, reason: sib.check({ answer: second.answer, tabs: second.tabs, probe: second.probe, truth: task.truth && !task.second ? { ...again, after: await truthOf(task) } : again }) } };
  } finally { await rp.close(); await rp.remove(); }
}

function wastedRounds(lines: any[]) {
  const calls = lines.filter((l) => l.type === "message_end" && l.data?.message?.role === "assistant").flatMap((l, turn) => l.data.message.content.filter((c: any) => c.type === "toolCall").map((c: any) => ({ ...c, turn })));
  const results = lines.filter((l) => l.type === "message_end" && l.data?.message?.role === "toolResult").map((l) => l.data.message.content.map((c: any) => c.text ?? "").join(""));
  const opens = (c: any) => c?.name === "navigate" || (c?.name === "tabs" && c.arguments?.action === "open");
  const looksOnly = (c: any) => c?.name === "snapshot" || (c?.name === "browser_run" && /snapshot|pageInfo/.test(c.arguments?.code ?? "") && !/fill|click|press|type|select|check|hover|scroll|tabs/.test(c.arguments?.code ?? ""));
  const acts = (c: any) => ["click", "double_click", "fill", "type_text", "press_key", "select_option"].includes(c?.name) || (c?.name === "browser_run" && /\b(click|double_click|fill|type_text|press_key|select_option)\(/.test(c.arguments?.code ?? ""));
  return {
    tabsList: calls.filter((c: any) => c.name === "tabs" && c.arguments?.action === "list").length,
    tabsShow: calls.filter((c: any) => c.name === "tabs" && c.arguments?.action === "show").length,
    lookAfterOpen: calls.filter((c: any, i: number) => i > 0 && looksOnly(c) && c.turn !== calls[i - 1].turn && opens(calls.slice(0, i).reverse().find((x: any) => !(x.name === "tabs" && x.arguments?.action !== "open")))).length,
    lookAfterAction: calls.filter((c: any, i: number) => i > 0 && looksOnly(c) && c.turn !== calls[i - 1].turn && acts(calls[i - 1])).length,
    zeroSize: results.filter((t: string) => t.includes("零尺寸")).length,
    staleRef: results.filter((t: string) => /节点已离开文档|页面文档已变化|读取期间页面地址已变化/.test(t)).length,
  };
}

async function showTabButton(rp: any, sw: string, panel: string) {
  const tabs = (await rp.evaluate(sw, "chrome.tabs.query({}).then(ts => ts.map(t => ({ id: t.id, url: t.url || '', active: t.active })))")) as { id: number; url: string; active: boolean }[];
  const expected = tabs.length > 1 && (tabs.find((t) => t.active)?.url ?? "") === START;
  const tabId = await rp.evaluate(panel, `(() => { const b = document.querySelector(".msg.assistant:last-of-type .answer-show-tab, .answer-latest .answer-show-tab"); return b ? Number(b.dataset.tabId) : null; })()`);
  if (tabId == null) return { expected, shown: false, ok: !expected };
  await rp.evaluate(panel, `document.querySelector(".answer-latest .answer-show-tab, .msg.assistant:last-of-type .answer-show-tab").click(), true`);
  await new Promise((r) => setTimeout(r, 800));
  const active = (await rp.evaluate(sw, "chrome.tabs.query({ active: true }).then(ts => ts.map(t => t.id))")) as number[];
  return { expected, shown: true, tabId, broughtForward: active.includes(tabId), ok: expected && active.includes(tabId) };
}

function ego(code: string): Promise<any> {
  return new Promise((done, fail) => {
    const child = spawn("ego-browser", ["nodejs", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.on("error", fail);
    child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
    const kill = setTimeout(() => child.kill("SIGTERM"), 60_000);
    child.on("close", (code) => { clearTimeout(kill); const line = out.split("\n").reverse().find((l) => l.trim().startsWith("{")); try { done(JSON.parse(line!)); } catch { fail(new Error(`ego-browser exit ${code}: ${out.slice(-300)}`)); } });
  });
}
function codex(prompt: string, dir: string): Promise<{ ms: number; events: string; code: number | null }> {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn("codex", ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-m", plan.egoModel, ...(plan.mode === "same-model" ? ["-c", 'model_provider="openai"'] : []), "-c", "model_reasoning_effort=high",
      ...["browser", "unified-computer-use", "chrome", "computer-use"].flatMap((n) => ["-c", `plugins."${n}@openai-bundled".enabled=false`]),
      ...["computer-use", "node_repl", "playwright", "chrome-devtools", "axstream"].flatMap((n) => ["-c", `mcp_servers.${n}.enabled=false`]),
      "--json", "-o", join(dir, "last.txt"), prompt], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (d) => chunks.push(d)); child.stderr.on("data", () => {});
    const kill = setTimeout(() => child.kill("SIGTERM"), 300_000);
    child.on("close", async (code) => { clearTimeout(kill); const events = Buffer.concat(chunks).toString(); await writeFile(join(dir, "events.jsonl"), events); done({ ms: Date.now() - started, events, code }); });
  });
}
async function runEgo(task: Task, id: string, dir: string) {
  const name = JSON.stringify(`bys-real ${id} ${Date.now()}`);
  const urls = task.tabs?.() ?? [START];
  const reopen = `const entry = (await listTaskSpaces()).find(s => s.name === ${name});`;
  const open = `const task = entry.ownership === "user" ? await claimTaskSpace(${name}) : await useTaskSpace(${name});`;
  let turn: Awaited<ReturnType<typeof codex>>, answer: string, back, modelEvidence;
  try {
    const { space } = await ego(`
const task = await createTaskSpace(${name});
for (const [i, url] of ${JSON.stringify(urls)}.entries()) {
  const page = i ? await task.newPage() : task.page("p1");
  await page.goto(url);
}
console.log(JSON.stringify({ space: task.spaceId }));`);
    const prompt = `用 ego-browser。我在 ego 浏览器里（ego-browser 任务空间 ${space}）正看着 p${urls.length} 这一页 ${urls.at(-1)} 。${task.prompt}做完后把结果页留在浏览器里给我看。`;
    const started = Date.now();
    turn = await codex(prompt, dir);
    modelEvidence = await cliEvidence(plan, turn.events, dir, started);
    answer = await readFile(join(dir, "last.txt"), "utf8").catch(() => "");
    back = await ego(`
${reopen}
if (!entry || entry.ownership === "agentDelegatedToUser") throw new Error("评测现场不可用");
${open}
const tabs = await task.tabs();
let probe = null;
${task.probe ? `const hit = tabs.find((t) => ${task.probeUrl}.test(t.url)); if (hit) probe = await hit.page.evaluate(${JSON.stringify(task.probe)});` : ""}
console.log(JSON.stringify({ tabs: tabs.map((t) => ({ url: t.url, title: t.title })), probe }));`);
  } finally {
    await ego(`
${reopen}
if (entry && entry.ownership !== "agentDelegatedToUser") {
  ${open}
  for (const t of await task.tabs()) if (t.openedBy !== "unknown") await task.cdp("Target.closeTarget", { targetId: t.targetId });
}
console.log(JSON.stringify({ cleaned: true }));`);
  }
  const cmds = turn.events.split("\n").filter(Boolean).flatMap((l) => { try { const e = JSON.parse(l); return e.type === "item.completed" && e.item?.type === "command_execution" ? [String(e.item.command ?? "")] : []; } catch { return []; } });
  return { ms: turn.ms, answer, modelEvidence, tabs: back.tabs as Tab[], probe: back.probe, rounds: null, browserCalls: cmds.filter((c) => c.includes("ego-browser")).length, otherCalls: cmds.filter((c) => !c.includes("ego-browser")).length, exit: turn.code, readBackError: back.error };
}

await mkdir(outDir, { recursive: true });
await recordPlan(outDir, plan, TASKS.map(t => t.id), repeat);
const results: unknown[] = [];
const unscored: {id:string; reason:string}[] = [];
for (const task of TASKS) for (let rep = 1; rep <= repeat; rep++) {
  const id = `${task.id}-${rep}`;
  const dir = join(outDir, arm, id);
  await mkdir(dir, { recursive: true });
  await writeStatus(id, "run");
  console.log(`▶ ${arm} ${id} ${task.name}`);
  try {
    if (arm === "ego" && task.login) throw new Error("Ego 没有隔离的登录环境，本题未执行，不计为模型失败");
    const truth: Record<string, string> = task.truth ? { before: await truthOf(task) } : task.setup ? await task.setup() : {};
    const r = arm === "ext" ? await runExt(task, id, dir, truth) : await runEgo(task, id, dir);
    if ("exit" in r && r.exit !== 0) throw new Error("Codex 未能完成本次请求，本题未计分");
    if (task.truth && truth.after === undefined) truth.after = await truthOf(task);
    if (task.after && r.probe == null) r.probe = await task.after();
    const reason = task.check({ answer: r.answer, tabs: r.tabs, probe: r.probe, truth });
    const row = { id, arm, comparison: plan, model: arm === "ext" ? MODEL : plan.egoModel, split: task.split, task: task.name, outcome: reason ? "fail" : "pass", reason, seconds: +(r.ms / 1000).toFixed(1), ...r, truth };
    results.push(row);
    await writeStatus(id, reason ? "fail" : "pass", `${row.seconds} 秒 · ${r.browserCalls} 次浏览器操作${reason ? " · " + reason : ""}`);
    const sec = (r as any).second;
    console.log(`${reason ? "✖" : "✔"} ${arm} ${id} ${row.seconds}s rounds=${(r as any).rounds} calls=${r.browserCalls}${(r as any).replied ? " replied" : ""}${reason ? " — " + reason : ""}${sec ? ` | second ${sec.reason ? "✖ " + sec.reason : "✔"} ${(sec.ms / 1000).toFixed(1)}s rounds=${sec.rounds} notes=${sec.siteNotes.join(",") || "none"}` : ""}`);
  } catch (e) {
    if (e instanceof UnverifiedComparison) {
      unscored.push({id,reason:e.message});
      await writeStatus(id,"skipped",e.message);
      console.log(`? ${arm} ${id} ${e.message}`);
    } else {
      results.push({ id, arm, comparison: plan, task: task.name, outcome: "error", error: String(e) });
      await writeStatus(id, "err", String(e).slice(0, 120));
      console.log(`! ${arm} ${id} ${String(e).slice(0, 200)}`);
    }
  }
  if (plan.mode === "same-model") await writeFile(join(outDir,`unscored-${arm}.json`),JSON.stringify(unscored,null,2));
  await writeFile(join(outDir, `result-${arm}.json`), JSON.stringify(results, null, 2));
}
if (arm === "ext") {
  const ok = (results as any[]).filter((r) => r.outcome !== "error");
  const sum = (k: string) => ok.reduce((n, r) => n + (r.wasted?.[k] ?? 0), 0);
  const secs = ok.map((r) => r.seconds).sort((a, b) => a - b);
  console.log(JSON.stringify({ pass: ok.filter((r) => r.outcome === "pass").length, of: results.length, rounds: ok.reduce((n, r) => n + r.rounds, 0), medianSeconds: secs[Math.floor(secs.length / 2)],
    wasted: Object.fromEntries(["tabsList", "tabsShow", "lookAfterOpen", "lookAfterAction", "zeroSize", "staleRef"].map((k) => [k, sum(k)])), buttonOk: ok.filter((r) => r.button?.ok).length, cacheShare: +(ok.reduce((n, r) => n + (r.cacheShare ?? 0), 0) / Math.max(1, ok.length)).toFixed(2) }));
}
if (unscored.length) {
  console.error(`${unscored.length} 项未能核实同模型同档位，已从成绩和用时中排除。`);
  process.exitCode = 1;
}
console.log(`done ${arm}`);
