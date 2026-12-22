import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path/web-pointing-preview");
await mkdir(out, { recursive: true });

const PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>门店经营与前台工作台</title>
<style>
  body { margin: 0; padding: 32px 44px 220px; background: #f7f6f2; color: #181816; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
  section { max-width: 620px; background: #ffffff; border: 1px solid #e4e2da; border-radius: 12px; padding: 22px 26px; margin-bottom: 40px; box-shadow: 0 4px 16px rgba(0,0,0,0.03); }
  h2 { margin: 0 0 6px; font-size: 20px; }
  p.sub { margin: 0 0 18px; color: #76736a; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 11px 14px; border-bottom: 1px solid #eceae2; font-size: 14px; }
  th { color: #76736a; font-weight: 600; background: #faf9f5; }
  .split { display: grid; grid-template-columns: 1fr 1.15fr; gap: 20px; max-width: 960px; }
  .msg-card, .form-card { background: #ffffff; border: 1px solid #e4e2da; border-radius: 12px; padding: 20px 22px; }
  .bubble { margin-top: 12px; padding: 14px 16px; background: #faf9f5; border: 1px solid #e6e3da; border-radius: 8px; line-height: 1.55; }
  .f-row { display: grid; grid-template-columns: 84px 1fr; align-items: center; gap: 10px; margin-top: 12px; }
  .f-row input { height: 36px; padding: 0 12px; border: 1px solid #d6d3c9; border-radius: 7px; font: inherit; }
  .submit-btn { margin-top: 14px; height: 34px; padding: 0 16px; border: 0; border-radius: 7px; background: #181816; color: #fff; cursor: pointer; }
</style>
</head>
<body>
  <section id="sec-table">
    <h2>11月各渠道销量</h2>
    <p class="sub">截至 11 月 30 日已核对订单</p>
    <table id="sales-table">
      <thead><tr><th>销售渠道</th><th>本月单量</th><th>相比上月</th></tr></thead>
      <tbody>
        <tr id="row-meituan"><td>美团外卖</td><td>8,800</td><td>18%</td></tr>
        <tr id="row-douyin"><td>抖音直播</td><td>18,900</td><td>112%</td></tr>
        <tr id="row-pickup"><td>到店自提</td><td>4,900</td><td>6%</td></tr>
      </tbody>
    </table>
  </section>

  <section id="sec-chart">
    <h2>本周每日进店人数</h2>
    <p class="sub">整张折线走势画面</p>
    <svg id="trend-svg" width="560" height="220" viewBox="0 0 560 220" style="display:block; background:#faf9f5; border-radius:8px; border:1px solid #eceae2;">
      <line x1="30" y1="45" x2="530" y2="45" stroke="#e6e3da" />
      <line x1="30" y1="115" x2="530" y2="115" stroke="#e6e3da" />
      <line x1="30" y1="180" x2="530" y2="180" stroke="#e6e3da" />
      <polyline fill="none" stroke="#2d4a86" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" points="50,160 130,148 210,156 295,36 380,124 455,116 525,122" />
      <circle id="thu-peak" cx="295" cy="36" r="6" fill="#2d4a86" />
      <text x="50" y="204" font-size="12" fill="#76736a" text-anchor="middle">周一</text>
      <text x="130" y="204" font-size="12" fill="#76736a" text-anchor="middle">周二</text>
      <text x="210" y="204" font-size="12" fill="#76736a" text-anchor="middle">周三</text>
      <text x="295" y="204" font-size="12" fill="#181816" font-weight="700" text-anchor="middle">周四</text>
      <text x="380" y="204" font-size="12" fill="#76736a" text-anchor="middle">周五</text>
      <text x="455" y="204" font-size="12" fill="#76736a" text-anchor="middle">周六</text>
      <text x="525" y="204" font-size="12" fill="#76736a" text-anchor="middle">周日</text>
    </svg>
  </section>

  <div class="split" id="sec-booking">
    <div class="msg-card" id="customer-msg">
      <strong>刚收到的顾客留言</strong>
      <div class="bubble">王姐：“改到周六晚上 7 点吧，我们一共 6 个人，有老人孩子，菜都不要放辣。”</div>
    </div>
    <form class="form-card" id="booking-form" onsubmit="window.__formSubmitted = true; return false;">
      <strong>包间订座登记表</strong>
      <div class="f-row"><label for="f-time">到店时间</label><input id="f-time" type="text" placeholder="待填写" /></div>
      <div class="f-row"><label for="f-count">用餐人数</label><input id="f-count" type="text" placeholder="待填写" /></div>
      <div class="f-row"><label for="f-note">口味备注</label><input id="f-note" type="text" placeholder="待填写" /></div>
      <button type="submit" class="submit-btn">确认提交订座</button>
    </form>
  </div>
</body>
</html>`;

const site = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(PAGE_HTML);
});
await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
const pageUrl = `http://127.0.0.1:${siteAddress(site).port}/report`;

const model = await startScriptedModel([{ match: "", steps: [{ text: "{}" }] }]);

const rp = await launchRealPath();

try {
  const workTargetId = (await rp.targets()).find((t) => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTargetId);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("DOM.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: pageUrl }, work);
  await until(
    async () => await rp.evaluate(work, 'location.href.includes("/report") && document.readyState === "complete" && !!document.querySelector("[data-sideagent-ask]")') || undefined,
    15_000,
    "工作台网页加载并挂载扩展",
  );
  assert.equal(await rp.evaluate(work, 'document.querySelector("[data-bys-feed-grip]")'), null, "旧表格拖拽把手已删除");

  const panel = await rp.attach(await rp.openSidePanel());
  await until(async () => (await rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled === false')) || undefined, 60_000, "侧栏就绪");

  const mainPlan = { providerId: "custom", modelId: "main-point", credential: { type: "api_key", key: "local-fixture" } };
  const mainSettings = await configureViaSettings(rp, panel, mainPlan, { baseUrl: model.baseUrl });
  await rp.cdp.send("Target.closeTarget", { targetId: mainSettings.settingsTargetId }).catch(() => {});

  const settingsTarget = await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html#web` });
  const settings = await rp.attach(settingsTarget.targetId);
  await until(async () => await rp.evaluate(settings, 'document.querySelector("[data-settings-panel=\\"web\\"]")?.hidden === false') || undefined, 15_000, "网页设置加载");

  const defaultDesc = String(await rp.evaluate(settings, 'document.querySelector("#point-shortcut-desc")?.textContent ?? ""'));
  assert.ok(defaultDesc.includes("⌘J") || defaultDesc.includes("Ctrl+J"), `默认应显示 ⌘J 或 Ctrl+J，实际：${defaultDesc}`);

  await rp.click(settings, "#point-shortcut-change");
  await rp.evaluate(settings, `(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", code: "Slash", altKey: true, bubbles: true, cancelable: true }));
  })()`);
  await until(async () => await rp.evaluate(settings, '(document.querySelector("#point-shortcut-desc")?.textContent ?? "").includes("/")') || undefined, 5_000, "自定义快捷键保存为 ⌥/");
  assert.equal(await rp.evaluate(settings, 'document.querySelector("#point-shortcut-reset")?.hidden'), false, "非默认快捷键应露出恢复默认按钮");
  await rp.screenshot(settings, join(out, "01-settings-shortcut.png"));
  await rp.cdp.send("Target.closeTarget", { targetId: settingsTarget.targetId }).catch(() => {});

  await rp.cdp.send("Target.activateTarget", { targetId: workTargetId }).catch(() => {});
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);
  const press = async (key: object) => { for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, ...key }, work); };
  const opened = () => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>;
  await press({ key: "j", code: "KeyJ", windowsVirtualKeyCode: 74, modifiers: process.platform === "darwin" ? 4 : 2 });
  await sleep(300);
  assert.equal(await opened(), false, "换了快捷键以后，旧的不再响应");
  await press({ key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 1 });
  await until(async () => await opened() || undefined, 5_000, "按自定义 ⌥/ 打开指针旁输入");
  await press({ key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 1 });
  await until(async () => !(await opened()) || undefined, 5_000, "再按一次关闭");
  console.log("WEB_POINTING_E2E_ALL_PASSED", out);
} finally {
  await rp.close();
  await model.close();
  site.close();
}
