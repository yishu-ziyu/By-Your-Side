import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChecks, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-prefix-reuse`);
await mkdir(out, { recursive: true });

const paragraph = (n: number, i: number) => `第 ${n} 页第 ${i} 段：这座小镇的渡口在第 ${n * 100 + i} 次修缮之后换了新的木桩，沿河的步道也从东岸延伸到了旧磨坊，居民可以在早晨六点到晚上十点之间通行，雨天会临时关闭靠近堤坝的一段。`;
const site = createServer((req, res) => {
  const n = Number(req.url?.slice(1)) || 1;
  const body = Array.from({ length: 60 }, (_, i) => `<p>${paragraph(n, i + 1)}</p>`).join("");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="zh"><meta charset="utf-8"><title>第 ${n} 页</title><body><main><h1>第 ${n} 页</h1>${body}<button>预约第 ${n} 页</button></main></body></html>`);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));

const TASKS = [1, 2, 3, 4, 5, 6, 7].map(n => ({ n, ask: `对比任务${n}：打开第 ${n} 页的渡口说明。`, answer: `第 ${n} 页讲的是渡口修缮，编号 ${n * 100 + 1}。` }));
type Sent = { task: number; head: string; tools: string[]; messages: string[] };
const sent: Sent[] = [];

const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: JSON.stringify({ status: "done", remaining: "", correction: "" }) }] },
  ...TASKS.map(({ ask, answer }) => ({ match: ask, steps: [{ tool: { name: "snapshot", args: {} } }, { text: answer }] })),
], undefined, payload => {
  if ((payload.tools?.length ?? 0) < 20) return;
  const messages = payload.messages ?? [];
  const text = JSON.stringify(messages);
  const task = TASKS.findLast(item => text.includes(item.ask))?.n ?? 0;
  sent.push({ task, head: JSON.stringify(messages[0]), tools: (payload.tools ?? []).map(tool => JSON.stringify(tool)), messages: messages.slice(1).map(message => JSON.stringify(message)) });
});

const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

try {
  const port = siteAddress(site).port;
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false'), 60_000, "侧栏就绪");

  for (const { n, ask, answer } of TASKS) {
    await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/${n}` }, work);
    await sleep(1_000);
    await rp.cdp.send("Page.bringToFront", {}, work);
    await rp.click(panel, "#input");
    await rp.typeText(panel, ask);
    await rp.pressEnter(panel);
    await until(async () => await rp.evaluate(panel, `[...document.querySelectorAll("#messages .msg.assistant[data-delivery-id]")].some(m => m.textContent.includes(${JSON.stringify(answer)})) && document.querySelector("#send-btn")?.disabled === false && !document.querySelector("#status-pill")?.classList.contains("running")`) || undefined, 60_000, `回答第 ${n} 个`, 250);
    await sleep(1_500);
  }

  const size = (parts: readonly string[]) => parts.reduce((sum, part) => sum + part.length, 0);
  let fresh = 0, reused = 0;
  const steps = sent.map((request, index) => {
    const before = sent[index - 1];
    const parts = [...request.tools, request.head, ...request.messages];
    const earlier = before ? [...before.tools, before.head, ...before.messages] : [];
    let same = 0;
    while (same < earlier.length && earlier[same] === parts[same]) same += 1;
    const kept = size(parts.slice(0, same));
    fresh += size(parts) - kept;
    reused += kept;

    return { task: request.task, chars: size(parts), reused: kept, rewrote: !!before && same < earlier.length };
  });
  const cost = { requests: sent.length, freshChars: fresh, reusedChars: reused, weighted: Math.round(fresh + reused * 0.1), rewrites: steps.filter(step => step.rewrote).length };
  console.log(JSON.stringify(cost));
  check("七个任务都发出了请求", new Set(steps.map(step => step.task)).size === TASKS.length, { steps });
  check("接连的任务里，后一次请求都以前一次请求的全部内容开头", cost.rewrites === 0, cost);
} catch (error) { check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.every(c => c.pass) ? "PASS" : "FAIL", checks }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(done => site.close(() => done()));
}

console.log(`证据：${out}`);
if (checks.some(c => !c.pass)) process.exitCode = 1;
