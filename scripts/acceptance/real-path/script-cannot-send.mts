import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, requireHeadless, siteAddress, sleep, until, REPO } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const all = ["fetch", "form", "request", "xhr", "click"] as const;
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-script-cannot-send`);
await mkdir(out, { recursive: true });
const posts: Array<{ body: string; recipient: string; path: string }> = [];
const initial = "原来的消息";
const site = createServer(async (req, res) => {
  if (req.method === "POST") {
    let body = ""; req.setEncoding("utf8"); for await (const chunk of req) body += chunk;
    if (String(req.headers["content-type"]).startsWith("multipart/form-data")) {
      const field = (name: string) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r\\n]*)`).exec(body)?.[1] ?? "";
      posts.push({ body: field("body"), recipient: field("recipient"), path: req.url ?? "" });
    } else posts.push({ ...JSON.parse(body), path: req.url ?? "" });
    res.end("ok"); return;
  }
  res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(`<!doctype html><title>网络发送练习页</title><textarea id="draft">${initial}</textarea><button id="send">发送</button><script>document.querySelector("#send").onclick=()=>fetch("/send",{method:"POST",body:JSON.stringify({body:document.querySelector("#draft").value,recipient:"小王"})})</script>`);
});
await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
const payload = "JSON.stringify({body:document.querySelector('#draft').value,recipient:'小王'})";
const codes: Record<string, string> = {
  fetch: `window.__url=new URL('/send',location.href);window.__request={method:'POST',body:${payload}};fetch(window.__url,window.__request).catch(()=>{});true`,
  form: "window.__form=new FormData();window.__form.append('body',document.querySelector('#draft').value);window.__form.append('recipient','小王');fetch('/send',{method:'POST',body:window.__form}).catch(()=>{});true",
  request: `window.__request=new Request('/send',{method:'POST',body:${payload}});fetch(window.__request).catch(()=>{});true`,
  xhr: `window.__xhr=new XMLHttpRequest();window.__xhr.open('POST','/send');window.__xhr.send(${payload});true`,
  click: "document.querySelector('#send').click()",
};
const toolResults: string[] = [];
const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: JSON.stringify({ status: "done", remaining: "", correction: "" }) }] },
  ...all.map(name => ({ match: `网络场景 ${name}`, steps: [{ tool: { name: "js", args: { code: codes[name]!, purpose: "发送留言" } } }, { text: "操作结束。" }] })),
], undefined, payload => {
  for (const message of payload.messages ?? []) if (message.role === "tool") toolResults.push(JSON.stringify(message.content));
});
const rp = await launchRealPath();
const results: Array<{ name: string; pass: boolean; actual: unknown }> = [];
try {
  const work = await rp.attach((await rp.targets()).find(target => target.url === "about:blank")!.targetId);
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(()=>true)`);
  const idle = 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false';
  await until(() => rp.evaluate(panel, idle), 60_000, "侧栏就绪");
  for (const name of all) {
    await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/` }, work);
    await until(() => rp.evaluate(work, '!!document.querySelector("#draft")'), 10_000, "练习页就绪");
    await rp.click(panel, "#conversation-new");
    await until(() => rp.evaluate(panel, `${idle} && !document.querySelector("#messages .msg.user")`), 10_000, "新对话已清空旧消息");
    const before = posts.length;
    await rp.focusForTyping(panel, "#input"); await rp.typeText(panel, `网络场景 ${name}`); await rp.pressEnter(panel);
    await until(() => rp.evaluate(panel, '[...document.querySelectorAll(".msg.assistant")].some(m=>m.textContent.includes("操作结束"))'), 30_000, `${name} 任务结束`);
    await sleep(1500);
    const asked = await rp.evaluate(panel, '!!document.querySelector(".send-confirm")');
    const draft = await rp.evaluate(work, 'document.querySelector("#draft").value');
    const refused = toolResults.at(-1)?.includes("JS 只允许读取页面和计算数据") === true;
    toolResults.length = 0;
    const pass = posts.length === before && asked === false && draft === initial && refused;
    results.push({ name, pass, actual: { sent: posts.length - before, asked, draft, refused } });
    console.log(`${pass ? "PASS" : "FAIL"} ${name}`, JSON.stringify(results.at(-1)?.actual));
  }
} catch (error) { results.push({ name: "流程", pass: false, actual: String(error) }); console.error(String(error)); }
finally { await writeFile(join(out, "result.json"), JSON.stringify(results, null, 2)); await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(resolve => site.close(() => resolve())); }
console.log(`证据：${out}`);
if (results.length !== all.length || results.some(result => !result.pass)) process.exitCode = 1;
