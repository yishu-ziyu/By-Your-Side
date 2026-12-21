import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createChecks, launchRealPath, requireHeadless, REPO, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-translate-followup-in-page`);
await mkdir(out, { recursive: true });

const page = '<article><h1>Weather notes</h1><p id="first">The north station <em>opened in April</em>.</p><p id="second">The harbor received <a href="/data">the second instrument</a> on Friday.</p><p id="third">The river rose after midnight.</p></article>';
const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(page));
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${siteAddress(server).port}/article`;

const firstTwoScope = { url, quotes: ["north station opened in April", "the second instrument on Friday"] };
let holdTranslation: Promise<void> | undefined;
let releaseTranslation: (() => void) | undefined;
const hold = () => {
  holdTranslation = new Promise<void>(resolve => { releaseTranslation = resolve; });
};
const release = () => { releaseTranslation?.(); holdTranslation = undefined; };

const model = await startScriptedModel([
  {
    match: "将前两段翻译成中文",
    steps: [{ text: "北站于四月启用。港口于周五收到了第二台仪器。" }],
  },
  {
    match: "在页面上翻译",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "bilingual", scope: firstTwoScope } } },
      { text: "已把前两段译文写进页面。" },
    ],
  },
  {
    match: "只保留译文覆盖第一段",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "translated", scope: { url, quotes: ["north station opened in April"] } } } },
      { text: "第一段已切换为纯译文。" },
    ],
  },
  {
    match: "中途停止测试",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "bilingual", scope: { url, quotes: ["The river rose after midnight."] } } } },
      { text: "第三段已翻译。" },
    ],
  },
  {
    match: "错误来源测试",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "bilingual", scope: { url: `${url}-other`, quotes: ["The river rose after midnight."] } } } },
      { text: "错误来源已处理。" },
    ],
  },
  {
    match: "还原原文",
    steps: [
      { tool: { name: "page_translation", args: { action: "restore" } } },
      { text: "已还原成原文。" },
    ],
  },
], { delayMs: 80 }, async payload => {
  if (payload.messages?.some(m => m.role === "system" && typeof m.content === "string" && m.content.startsWith("Translate the supplied webpage text"))) {
    await holdTranslation;
  }
});

type DomNode = { nodeName?: string; nodeValue?: string; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
const kids = (node: DomNode) => [...(node.children ?? []), ...(node.shadowRoots ?? [])];
const texts = (node: DomNode): string => node.nodeName === "STYLE" ? "" : [node.nodeValue ?? "", ...kids(node).map(texts)].join(" ");
const edgeTab = (node: DomNode): DomNode | null => {
  const at = node.attributes?.indexOf("data-sideagent-overlay") ?? -1;
  if (at >= 0 && node.attributes?.[at + 1] === "edge-tab") return node;
  for (const child of kids(node)) {
    const found = edgeTab(child);
    if (found) return found;
  }
  return null;
};

const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();
const MID_Y = 84;

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url }, work);
  await until(async () => await rp.evaluate(work, 'document.querySelectorAll("article p").length === 3'), 15_000, "练习页就绪");
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  const ready = 'document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false && !document.querySelector("#status-pill")?.classList.contains("running")';
  await until(async () => await rp.evaluate(panel, ready), 60_000, "侧栏就绪");
  await rp.cdp.send("Page.bringToFront", {}, work);

  const send = async (text: string) => {
    await rp.click(panel, "#input");
    await rp.typeText(panel, text);
    await rp.pressEnter(panel);
  };
  const say = async (request: string, answer: string) => {
    await send(request);
    await until(async () => await rp.evaluate(panel, `${ready} && (() => {
      const user = [...document.querySelectorAll('#messages .msg.user')].at(-1);
      return user?.innerText.includes(${JSON.stringify(request)}) && [...document.querySelectorAll('#messages .msg.assistant')].some(n =>
        (user.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) && n.innerText.includes(${JSON.stringify(answer)}));
    })()`), 60_000, answer);
  };

  await say("将前两段翻译成中文", "北站于四月启用。港口于周五收到了第二台仪器。");
  const afterSidebar = await rp.evaluate(work, "document.querySelector('article').outerHTML");
  check("首轮侧栏翻译不改动网页原文", afterSidebar === page, { unchanged: afterSidebar === page });

  const reqStart = model.requests.length;
  await say("在页面上翻译", "已把前两段译文写进页面。");
  const followupRequests = model.requests.slice(reqStart);
  const gateCalls = followupRequests.filter(r => r.rule === "page_translation_intent" || r.rule === "page_translation_targets").length;
  const bilingualState = await rp.evaluate(work, `(() => {
    const nodes = [...document.querySelectorAll('article [data-bys-translation="true"]')];
    return {
      ids: nodes.map(n => n.parentElement?.id ?? ""),
      thirdText: document.querySelector('#third')?.textContent ?? "",
      thirdTranslated: !!document.querySelector('#third [data-bys-translation]'),
    };
  })()`) as { ids: string[]; thirdText: string; thirdTranslated: boolean };
  check("追问「在页面上翻译」直接写入前两段且第三段不变", bilingualState.ids.join(",") === "first,second" && !bilingualState.thirdTranslated && bilingualState.thirdText === "The river rose after midnight.", bilingualState);
  check("追问写入过程不调用前置翻译审批模型", gateCalls === 0, { gateCalls, rules: followupRequests.map(r => r.rule) });

  await say("还原原文", "已还原成原文。");
  const restoredAfterBilingual = await rp.evaluate(work, "document.querySelector('article').outerHTML");
  check("双语翻译后可完整还原原文", restoredAfterBilingual === page, { restored: restoredAfterBilingual === page });

  await say("只保留译文覆盖第一段", "第一段已切换为纯译文。");
  const firstTranslatedText = await rp.evaluate(work, "document.querySelector('#first')?.textContent ?? ''") as string;
  check("纯译文模式已覆盖第一段正文", firstTranslatedText.includes("中文译文"), { firstTranslatedText });

  const width = await rp.evaluate(work, "document.documentElement.clientWidth") as number;
  const move = (x: number, y: number) => rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, work);
  const click = async (x: number, y: number) => {
    await move(x, y);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, work);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, work);
  };
  await move(width / 2, 300);
  await sleep(600);
  await move(width - 6, MID_Y);
  await sleep(900);
  const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
  const capsuleText = edgeTab(root) ? texts(edgeTab(root)!) : "";
  check("纯译文模式下悬停右侧边缘窄条显示「还原 原文」", capsuleText.includes("还原") && capsuleText.includes("原文"), { capsuleText: capsuleText.trim().slice(0, 40) });

  let restoredByEdge = false;
  if (firstTranslatedText.includes("中文译文")) {
    await click(width - 30, MID_Y);
    restoredByEdge = await until(async () => await rp.evaluate(work, "document.querySelector('article').outerHTML") === page || null, 10_000, "边缘窄条还原纯译文").then(() => true, () => false);
  }
  check("纯译文模式下点击边缘窄条可一键还原原文", restoredByEdge, { restoredByEdge });

  await say("错误来源测试", "错误来源已处理。");
  const afterWrongUrl = await rp.evaluate(work, "document.querySelector('article').outerHTML");
  check("错误来源网址的局部请求被拒且不扩成整页", afterWrongUrl === page, { unchanged: afterWrongUrl === page });

  hold();
  await send("中途停止测试");
  await until(async () => await rp.evaluate(work, `!!document.querySelector('#third [data-bys-translation="pending"]')`), 15_000, "第三段开始翻译占位");
  await rp.click(panel, "#send-btn");
  release();
  await until(async () => await rp.evaluate(panel, `${ready} && !document.querySelector("#send-btn")?.classList.contains("stopping")`), 15_000, "停止后恢复空闲");
  await until(async () => await rp.evaluate(work, `!document.querySelector('[data-bys-translation]')`), 10_000, "停止后清除翻译占位");
  const afterStop = await rp.evaluate(work, "document.querySelector('article').outerHTML");
  check("用户中途停止后阻断迟到译文并保留原文", afterStop === page, { unchanged: afterStop === page });
} catch (error) {
  check("流程完成", false, String(error));
} finally {
  release();
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.every(c => c.pass) ? "PASS" : "FAIL", checks }, null, 2));
  await rp.close();
  await rp.remove();
  await model.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

console.log(`证据：${out}`);
if (checks.some(c => !c.pass)) process.exitCode = 1;
