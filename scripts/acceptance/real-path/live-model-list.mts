import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, sleep, until, type JsonRecord } from "./harness.mts";
import { loadModelPlan } from "./inproc-config.mts";

requireHeadless();
const live = process.argv.includes("--live");
const dist = process.argv.find((arg) => arg.startsWith("--dist="))?.slice("--dist=".length);
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-live-model-list`);
await mkdir(out, { recursive: true });

const entry = (id: string): JsonRecord => ({
  id, object: "model", type: "model", display_name: id.toUpperCase(), context_length: 1_048_576, supports_reasoning: true,
  think_efforts: { support: true, valid_efforts: ["low", "high", "max"] }, modalities: { input: ["text", "image"], output: ["text"] },
});
let offered = ["kimi-for-coding", "k3", "k9-flash"];
let broken = false;
const credential = live ? (await loadModelPlan("kimi-coding/kimi-for-coding")).credential : { type: "api_key", key: "fixture-kimi-key" };
const published = live ? (await fetch("https://api.kimi.com/coding/v1/models", { headers: { authorization: `Bearer ${String(credential.access)}` } }).then((r) => r.json()) as { data: { id: string }[] }).data.map((m) => m.id) : offered;

const rp = await launchRealPath(dist ? { dist } : {});
const evidence: JsonRecord = { live, published };
let error: string | undefined;
let page = "";

try {
  const host = await until(async () => (await rp.targets()).find((t) => t.url.endsWith("/inproc.html")), 30_000, "后台模型宿主");
  const hostSession = await rp.attach(host.targetId);
  const asked: string[] = [];
  const renewals: string[] = [];

  if (!live) {
    rp.cdp.onEvent("Fetch.requestPaused", (event: { sessionId?: string; params?: { requestId: string; request: { url: string; postData?: string } } }) => {
      if (!event.sessionId || ![hostSession, page].includes(event.sessionId) || !event.params) return;
      const { requestId, request } = event.params;
      const answer = (code: number, type: string, body: string) => rp.cdp.send("Fetch.fulfillRequest", { requestId, responseCode: code, responseHeaders: [{ name: "Content-Type", value: type }, { name: "Access-Control-Allow-Origin", value: "*" }, { name: "Access-Control-Allow-Headers", value: "*" }], body: Buffer.from(body).toString("base64") }, event.sessionId);

      if (request.url.includes("auth.kimi.com")) {
        const spent = new URLSearchParams(request.postData ?? "").get("refresh_token") ?? "";
        renewals.push(spent);
        const reused = renewals.filter((token) => token === spent).length > 1;
        void sleep(800).then(() => answer(reused ? 400 : 200, "application/json", JSON.stringify(reused ? { error: "invalid_grant" } : { access_token: "fixture-access-1", refresh_token: "fixture-refresh-1", expires_in: 900, token_type: "Bearer" })));
      } else if (request.url.endsWith("/chat/completions")) {
        const chunk = (delta: JsonRecord, finish: string | null) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        void answer(200, "text/event-stream", chunk({ role: "assistant", content: "OK" }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
      } else {
        asked.push(request.url);
        void answer(broken ? 503 : 200, "application/json", JSON.stringify(broken ? { error: "busy" } : { data: offered.map(entry) }));
      }
    });
    await rp.cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*.kimi.com/*", requestStage: "Request" }] }, hostSession);
  }

  const target = await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html` });
  page = await rp.attach(target.targetId);
  if (!live) await rp.cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*.kimi.com/*", requestStage: "Request" }] }, page);
  const ready = () => until(async () => await rp.evaluate(page, `document.readyState === "complete" && !!document.querySelector('[data-settings-page="models"]')`) || undefined, 15_000, "设置页");
  const meta = async () => String(await rp.evaluate(page, `document.querySelector("#model-meta")?.innerText ?? ""`));
  const options = async () => {
    if (!await rp.evaluate(page, `document.querySelector("#model-options").matches(":popover-open")`)) await rp.click(page, "#model-toggle");
    return await rp.evaluate(page, `[...document.querySelectorAll("#model-options [role=option]")].map((o) => o.dataset.id)`) as string[];
  };
  const openKimi = async () => {
    await rp.evaluate(page, `document.querySelector('[data-settings-page="models"]').click()`);
    await until(async () => await rp.evaluate(page, `!!document.querySelector('.provider-option[data-provider="kimi-coding"]')`) || undefined, 15_000, "Kimi 连接");
    await rp.click(page, '.provider-option[data-provider="kimi-coding"]');
  };
  const closeList = () => rp.evaluate(page, `document.querySelector("#model-options").hidePopover()`);

  await ready();
  await rp.evaluate(page, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "kimi-coding", modelId: "kimi-for-coding" }, "inproc_cred:kimi-coding": credential })})`);
  await openKimi();
  const updated = await until(async () => (await meta()).includes("已更新") || undefined, 20_000, "打开连接后自动更新列表").catch(() => false);
  const first = await options();
  evidence.first = { meta: await meta(), options: first };
  await rp.screenshot(page, join(out, "1-list.png"));
  for (const id of published) assert.ok(first.includes(id), `服务商现在提供的 ${id} 应该在列表里`);
  assert.ok(updated, "列表标明已更新");
  assert.equal(new Set(first).size, first.length, "没有重复");
  await closeList();

  if (live) {
    const bundled = ["k3", "k3-256k", "k3.1-pro", "k3.1-pro-highspeed", "kimi-for-coding", "kimi-for-coding-highspeed"];
    const newest = published.find((id) => !bundled.includes(id));
    if (newest) {
      await rp.evaluate(page, `(() => { const input = document.querySelector("#model-id"); input.value = ${JSON.stringify(newest)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await closeList();
      await rp.click(page, "#model-test");
      evidence.probe = await until(async () => { const text = String(await rp.evaluate(page, `document.querySelector("#model-status").innerText`)); return /通过|失败/.test(text) ? text : undefined; }, 30_000, "新模型连接测试");
      await rp.screenshot(page, join(out, "2-new-model-test.png"));
      assert.match(String(evidence.probe), /测试通过/);
    }
  } else {
    offered = [...offered, "k9-pro"];
    assert.equal(await rp.evaluate(page, `document.querySelector("#codex-refresh").hidden`), false, "可以手动刷新");
    await rp.click(page, "#codex-refresh");
    const second = await until(async () => { const list = await options(); return list.includes("k9-pro") ? list : (await closeList(), undefined); }, 15_000, "手动刷新拿到刚上架的模型");
    evidence.second = second;
    await closeList();

    broken = true;
    await rp.click(page, "#codex-refresh");
    await until(async () => (await meta()).includes("更新失败，显示上次结果") || undefined, 20_000, "失败提示");
    assert.deepEqual(await options(), second, "更新失败时保留上次的列表");
    evidence.failed = await meta();
    await closeList();

    await rp.evaluate(page, "location.reload()");
    await ready();
    await openKimi();
    await until(async () => (await meta()).includes("更新失败，显示上次结果") || undefined, 20_000, "重开设置后的失败提示");
    assert.deepEqual(await options(), second, "重开设置后仍显示上次的列表");
    await rp.screenshot(page, join(out, "2-offline.png"));
    evidence.asked = asked.length;
    await closeList();

    broken = false;
    offered = [...offered, "k9-new-key"];
    await rp.click(page, "#key-change");
    await rp.click(page, "#api-key");
    await rp.typeText(page, "fixture-second-key");
    await rp.click(page, "#model-save");
    await until(async () => String(await rp.evaluate(page, `document.querySelector("#model-status").innerText`)).includes("已保存连接") || undefined, 20_000, "换密钥后保存");
    await until(async () => (await meta()).includes("已更新") || undefined, 15_000, "换密钥后自动重新查询");
    assert.ok((await options()).includes("k9-new-key"), "列表来自新密钥");
    await closeList();

    await rp.evaluate(page, `chrome.storage.local.set({ "inproc_cred:kimi-coding": { type: "oauth", access: "fixture-access-0", refresh: "fixture-refresh-0", expires: 1 } })`);
    await sleep(500);
    const twice = await rp.evaluate(page, `Promise.all([1, 2].map((_, i) => new Promise((done) => setTimeout(done, i * 200)).then(() => chrome.runtime.sendMessage({ type: "refresh_live_models", providers: ["kimi-coding"], force: true }))))`);
    evidence.renewals = renewals;
    assert.deepEqual(twice, [{ "kimi-coding": true }, { "kimi-coding": true }], "同时查两次都成功");
    assert.deepEqual(renewals, ["fixture-refresh-0"], "一份登录凭据只用一次");
    assert.ok(asked.length > 0 && asked.every((url) => url === "https://api.kimi.com/coding/v1/models"), "只向服务商自己的清单地址请求");
  }

  const panel = await rp.attach(await rp.openSidePanel());
  await until(async () => await rp.evaluate(panel, `document.querySelector("#send-btn")?.disabled === false`) || undefined, 60_000, "侧栏就绪");
  await rp.click(panel, "#think-chip");
  await until(async () => await rp.evaluate(panel, `!!document.querySelector(".mm-model-link")`) || undefined, 10_000, "模型菜单");
  await sleep(350);
  await rp.click(panel, ".mm-model-link");
  const newest = live ? published.at(-1) : "k9-flash";
  await until(async () => await rp.evaluate(panel, `!!document.querySelector('.mm-all [data-model="kimi-coding/${newest}"]')`) || undefined, 15_000, "侧栏能选到新模型");
  await sleep(350);
  await rp.screenshot(panel, join(out, "3-panel.png"));
} catch (e) {
  error = e instanceof Error ? e.stack ?? e.message : String(e);
  if (page) await rp.screenshot(page, join(out, "failure.png")).catch(() => {});
} finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: error ? "FAIL" : "PASS", error, evidence }, null, 2));
  await rp.close();
  await rp.remove();
}
console.log(JSON.stringify({ status: error ? "FAIL" : "PASS", error, evidence, out }));
if (error) process.exitCode = 1;
