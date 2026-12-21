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

const model = await startScriptedModel([
  {
    match: "selection",
    steps: [{ text: JSON.stringify({ kind: "none" }) }],
  },
  {
    match: "这张表里的数字说明了什么",
    steps: [{ text: "抖音直播单量达 18,900 单（占全店 58%），相比上月翻了一倍多，是拉动增长的主力渠道。" }],
  },
  {
    match: "周四为什么突然涨这么高",
    steps: [{
      text: JSON.stringify({
        action: "answer",
        lead: "周四中午发了半价券活动，下午进店客流翻了 3 倍。",
        reply: "当天新增进店 420 人，到周末留存了四成回头客。",
        ref: null,
        label: null,
      }),
    }],
  },
  {
    match: "按 1 填进 2",
    steps: [{
      text: JSON.stringify({
        action: "fill",
        lead: "已按顾客留言填好 3 项订座信息",
        reply: "已按 [1] 填好 [2] 的 3 项内容，请核对后提交。",
        fills: [
          { fieldId: "t2_1", value: "周六 19:00" },
          { fieldId: "t2_2", value: "6 人" },
          { fieldId: "t2_3", value: "全部免辣（有老人孩子）" },
        ],
      }),
    }],
  },
]);

type DomNode = { backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };

const findShadowByAttr = (node: DomNode, attr: string): DomNode | null => {
  if ((node.attributes ?? []).includes(attr) && node.shadowRoots?.length) return node.shadowRoots[0]!;

  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const hit = findShadowByAttr(child, attr);
    if (hit) return hit;
  }

  return null;
};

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

  await rp.click(panel, "#attach-btn");
  await until(
    async () =>
      await rp.evaluate(
        panel,
        '(() => { const m = document.querySelector("#attach-menu"); return Boolean(m && !m.hasAttribute("hidden") && getComputedStyle(m).opacity === "1"); })()',
      ) || undefined,
    5_000,
    "侧栏加号菜单展开完成",
  );
  const menuText = String(await rp.evaluate(panel, 'document.querySelector("#menu-action-region")?.innerText ?? ""'));
  assert.ok(menuText.includes("去网页指一下") && menuText.includes("/"), `侧栏入口应更新为去网页指一下并同步新快捷键，实际：${menuText}`);
  await rp.screenshot(panel, join(out, "05-sidepanel-menu.png"));
  await rp.click(panel, "#attach-btn");

  await rp.cdp.send("Target.activateTarget", { targetId: workTargetId }).catch(() => {});
  await rp.cdp.send("Page.bringToFront", {}, work);
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);

  const shadowCall = async <T>(attr: string, fnBody: string): Promise<T | null> => {
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
    const shadow = findShadowByAttr(root, attr);
    if (!shadow) return null;
    const resolved = await rp.cdp.send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId }, work);
    const objectId = String(resolved.object.objectId);
    const res = await rp.cdp.send("Runtime.callFunctionOn", { objectId, functionDeclaration: fnBody, returnByValue: true }, work);

    return (res.result?.value ?? null) as T | null;
  };

  const pressAltSlash = async () => {
    const key = { key: "/", code: "Slash", windowsVirtualKeyCode: 191, nativeVirtualKeyCode: 191, modifiers: 1 };
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...key }, work);
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, work);
  };

  const rowPt = await rp.evaluate(work, `(() => {
    const r = document.querySelector("#row-douyin").getBoundingClientRect();
    return { x: Math.round(r.left + 90), y: Math.round(r.top + r.height / 2) };
  })()`) as { x: number; y: number };

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rowPt.x, y: rowPt.y }, work);
  await pressAltSlash();

  await until(async () => {
    const tag = await shadowCall<string>("data-sideagent-cursor-ask", `function() { return this.querySelector(".aim-tag")?.textContent ?? ""; }`);
    return tag && tag.length > 0 ? tag : undefined;
  }, 5_000, "按自定义 ⌥/ 进入指认瞄准框");

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: rowPt.x, y: rowPt.y, deltaX: 0, deltaY: -120 }, work);
  await sleep(80);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: rowPt.x, y: rowPt.y, deltaX: 0, deltaY: -120 }, work);
  const wholeTableTag = await until(async () => {
    const tag = await shadowCall<string>("data-sideagent-cursor-ask", `function() { return this.querySelector(".aim-tag")?.textContent ?? ""; }`);
    return tag?.includes("整张表格") ? tag : undefined;
  }, 5_000, "滚轮扩选到整张表格");
  assert.ok(wholeTableTag.includes("整张表格"), `滚轮应扩选至整张表格，实际：${wholeTableTag}`);

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rowPt.x, y: rowPt.y, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rowPt.x, y: rowPt.y, button: "left", clickCount: 1 }, work);

  const chartBtn = await until(async () => {
    return await shadowCall<{ x: number; y: number; label: string; hasMore: boolean }>("data-sideagent-ask", `function() {
      const ctx = this.querySelector(".bar .ctx");
      const more = this.querySelector(".bar .point-more");
      if (!ctx || ctx.hidden) return null;
      const r = ctx.getBoundingClientRect();
      return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: ctx.textContent || "", hasMore: Boolean(more && !more.hidden) } : null;
    }`) || undefined;
  }, 5_000, "纸色方角工具条弹出生成图表与再指一处");
  assert.equal(chartBtn.label, "生成图表");
  assert.equal(chartBtn.hasMore, true, "单块指认工具条应露出 + 再指一处");

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: chartBtn.x, y: chartBtn.y, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: chartBtn.x, y: chartBtn.y, button: "left", clickCount: 1 }, work);

  await until(async () => {
    return await shadowCall<boolean>("data-sideagent-ask", `function() {
      const ans = this.querySelector(".answer")?.textContent ?? "";
      const bars = [...this.querySelectorAll(".plot i")];
      return bars.length === 3 && bars[1].offsetHeight > 50 && ans.includes("18,900");
    }`) || undefined;
  }, 15_000, "图表批注卡与错峰生长柱子渲染完成");
  await sleep(320);

  const chartAudit = await shadowCall<{
    spinePx: string;
    maxBarW: number;
    peakShare: string;
    nonPeakOpacity: string;
    peakOpacity: string;
    footHidden: boolean;
    sendInsideComposer: boolean;
    firstBarPt: { x: number; y: number };
  }>("data-sideagent-ask", `function() {
    const s = this.querySelector(".surface.expanded");
    const bars = [...this.querySelectorAll(".plot i")];
    const badges = [...this.querySelectorAll(".plot b")];
    const foot = this.querySelector(".chart-foot");
    const comp = this.querySelector(".composer").getBoundingClientRect();
    const send = this.querySelector(".composer .send").getBoundingClientRect();
    const b0 = bars[0].getBoundingClientRect();
    const labels = [...this.querySelectorAll(".plot span")].map((sp) => sp.getBoundingClientRect());
    const labelsAligned = labels.length === 3 && Math.abs(labels[0].bottom - labels[1].bottom) <= 1.5 && labels[1].height >= 12;
    const shell = this.querySelector(".card-shell");
    return {
      spinePx: getComputedStyle(s).borderLeftWidth,
      shellRadius: getComputedStyle(shell).borderRadius,
      maxBarW: Math.max(...bars.map((b) => b.getBoundingClientRect().width)),
      peakShare: badges[1]?.dataset?.share ?? "",
      nonPeakOpacity: getComputedStyle(badges[0]).opacity,
      peakOpacity: getComputedStyle(badges[1]).opacity,
      footHidden: getComputedStyle(foot).display === "none",
      sendInsideComposer: send.left >= comp.left && send.right <= comp.right && send.top >= comp.top && send.bottom <= comp.bottom,
      labelsAligned,
      firstBarPt: { x: Math.round(b0.left + b0.width / 2), y: Math.round(b0.top + b0.height / 2) },
    };
  }`);
  assert.ok(chartAudit);
  assert.equal(chartAudit.labelsAligned, true, "三列底部文字标签必须完整露出并处在同一水平基线");
  assert.equal(chartAudit.spinePx, "0px", "新版浮层已取消旧深红竖边");
  assert.equal(chartAudit.shellRadius, "16px", "新版浮层统一 16px 磨砂外框");
  assert.ok(chartAudit.maxBarW <= 34, `shadcn 瘦圆柱宽度应封顶 <=34px，实际 ${chartAudit.maxBarW}`);
  assert.equal(chartAudit.peakShare, "58%", "峰值浮牌应自动计算百分比占比");
  assert.equal(chartAudit.nonPeakOpacity, "0", "非峰值柱默认隐藏数字不堆砌");
  assert.equal(chartAudit.peakOpacity, "1", "峰值柱默认亮出黑底数值浮牌");
  assert.equal(chartAudit.footHidden, true, "有回答正文时不再重复显示图下灰色极值行");
  assert.equal(chartAudit.sendInsideComposer, true, "发送钮必须收在浅凹槽追问框内部");

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: chartAudit.firstBarPt.x, y: chartAudit.firstBarPt.y }, work);
  await until(async () => {
    return await shadowCall<boolean>("data-sideagent-ask", `function() {
      const badges = [...this.querySelectorAll(".plot b")];
      return getComputedStyle(badges[0]).opacity === "1";
    }`) || undefined;
  }, 3_000, "悬停非峰值柱时数值浮牌平滑切到该柱");
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 12, y: 12 }, work);
  await sleep(220);
  await rp.screenshot(work, join(out, "02-scene1-table-chart.png"));

  await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, work);
  await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, work);
  await sleep(200);

  const svgDrag = await rp.evaluate(work, `(() => {
    document.querySelector("#sec-chart").scrollIntoView({ block: "center" });
    const r = document.querySelector("#trend-svg").getBoundingClientRect();
    return { x1: Math.round(r.left + 245), y1: Math.round(r.top + 14), x2: Math.round(r.left + 355), y2: Math.round(r.top + 145) };
  })()`) as { x1: number; y1: number; x2: number; y2: number };
  await sleep(150);

  await pressAltSlash();
  await sleep(100);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: svgDrag.x1, y: svgDrag.y1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: svgDrag.x1, y: svgDrag.y1, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: svgDrag.x2, y: svgDrag.y2, buttons: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: svgDrag.x2, y: svgDrag.y2, button: "left", clickCount: 1 }, work);

  await until(async () => {
    return await shadowCall<boolean>("data-sideagent-cursor-ask", `function() {
      const inp = this.querySelector(".strip input");
      if (!inp) return false;
      inp.value = "周四为什么突然涨这么高？";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      this.querySelector(".strip form").requestSubmit();
      return true;
    }`) || undefined;
  }, 5_000, "拉框提问条提交问题");

  const lassoReply = await until(async () => {
    return await shadowCall<{ lead: string; body: string; hasDotLine: boolean; sendInside: boolean; spinePx: string }>("data-sideagent-cursor-ask", `function() {
      const note = this.querySelector(".note");
      const lead = this.querySelector(".note .lead")?.textContent ?? "";
      const body = this.querySelector(".note .reply")?.textContent ?? "";
      const conn = this.querySelector(".connector");
      const hasDotLine = conn?.style.display === "block" && Boolean(conn.querySelector("circle")) && Boolean(conn.querySelector("line"));
      const cap = this.querySelector(".note .fu-capsule")?.getBoundingClientRect();
      const send = this.querySelector(".note .fu-send")?.getBoundingClientRect();
      const sendInside = Boolean(cap && send && send.right <= cap.right && send.left >= cap.left);
      return note && lead.includes("半价券") ? { lead, body, hasDotLine, sendInside, spinePx: getComputedStyle(note).borderLeftWidth } : null;
    }`) || undefined;
  }, 15_000, "拉框右侧页边看图批注卡出现");
  assert.equal(lassoReply.hasDotLine, true, "右侧空间充足时应画出圆点与实线引线连回拉框区域");
  assert.equal(lassoReply.sendInside, true, "看图批注卡的发送小方钮必须收进浅凹槽追问条内部");
  assert.equal(lassoReply.spinePx, "2px", "看图批注卡左侧应带 2px 书脊边");
  await sleep(260);
  await rp.screenshot(work, join(out, "03-scene2-lasso-answer.png"));

  await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, work);
  await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", windowsVirtualKeyCode: 27 }, work);
  await sleep(200);

  await rp.evaluate(work, `document.querySelector("#sec-booking").scrollIntoView({ block: "center" })`);
  await sleep(150);
  const bookPts = await rp.evaluate(work, `(() => {
    const m = document.querySelector("#customer-msg").getBoundingClientRect();
    const f = document.querySelector("#booking-form").getBoundingClientRect();
    return {
      mx: Math.round(m.left + m.width / 2),
      my: Math.round(m.top + m.height / 2),
      fx: Math.round(f.left + f.width / 2),
      fy: Math.round(f.top + 24),
    };
  })()`) as { mx: number; my: number; fx: number; fy: number };

  await pressAltSlash();
  await sleep(100);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bookPts.mx, y: bookPts.my }, work);
  await sleep(80);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bookPts.mx, y: bookPts.my, button: "left", clickCount: 1, modifiers: 8 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bookPts.mx, y: bookPts.my, button: "left", clickCount: 1, modifiers: 8 }, work);
  await sleep(120);

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bookPts.fx, y: bookPts.fy }, work);
  await sleep(80);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bookPts.fx, y: bookPts.fy, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bookPts.fx, y: bookPts.fy, button: "left", clickCount: 1 }, work);

  const multiReady = await until(async () => {
    return await shadowCall<{ pins: number; val: string; btn: string }>("data-sideagent-cursor-ask", `function() {
      const pins = this.querySelectorAll(".pin-badge").length;
      const inp = this.querySelector(".strip input");
      const btn = this.querySelector(".strip button[type=submit]");
      if (!inp || !btn || pins < 2) return null;
      const info = { pins, val: inp.value, btn: btn.textContent || "" };
      this.querySelector(".strip form").requestSubmit();
      return info;
    }`) || undefined;
  }, 5_000, "连指 [1][2] 预填指令并提交填表");
  assert.equal(multiReady.pins, 2);
  assert.equal(multiReady.val, "按 1 填进 2");
  assert.equal(multiReady.btn, "替我填好");

  await until(async () => {
    return await shadowCall<boolean>("data-sideagent-cursor-ask", `function() {
      return Boolean(this.querySelector('[data-point-act="undo-fill"]'));
    }`) || undefined;
  }, 15_000, "原地填表完成并显示撤回填写按钮");

  const filledVals = await rp.evaluate(work, `({
    time: document.querySelector("#f-time").value,
    count: document.querySelector("#f-count").value,
    note: document.querySelector("#f-note").value,
    submitted: Boolean(window.__formSubmitted),
  })`) as { time: string; count: string; note: string; submitted: boolean };
  assert.equal(filledVals.time, "周六 19:00");
  assert.equal(filledVals.count, "6 人");
  assert.equal(filledVals.note, "全部免辣（有老人孩子）");
  assert.equal(filledVals.submitted, false, "绝不自动点击表单提交按钮");
  await sleep(250);
  await rp.screenshot(work, join(out, "04-scene3-multi-fill.png"));

  const undoClicked = await shadowCall<boolean>("data-sideagent-cursor-ask", `function() {
    const btn = this.querySelector('[data-point-act="undo-fill"]');
    if (!btn) return false;
    btn.click();
    return true;
  }`);
  assert.equal(undoClicked, true);
  const undoneVals = await rp.evaluate(work, `({
    time: document.querySelector("#f-time").value,
    count: document.querySelector("#f-count").value,
    note: document.querySelector("#f-note").value,
  })`) as { time: string; count: string; note: string };
  assert.deepEqual(undoneVals, { time: "", count: "", note: "" }, "点撤回填写后三项输入框恢复原状");

  await rp.cdp.send("Page.navigate", { url: `${pageUrl}?theme=dark` }, work);
  await until(
    async () => await rp.evaluate(work, 'location.search === "?theme=dark" && document.readyState === "complete" && !!document.querySelector("[data-sideagent-ask]")') || undefined,
    10_000,
    "深色验证页重新加载",
  );
  await rp.evaluate(work, `document.body.style.background = "#11151e"; document.body.style.color = "#e5e9f0"; for (const s of document.querySelectorAll("section,.msg-card,.form-card")) { s.style.background = "#181e2a"; s.style.borderColor = "#2a3346"; } for (const th of document.querySelectorAll("th")) { th.style.background = "#1f2736"; th.style.color = "#9aa7bd"; }`);
  await rp.cdp.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: "dark" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  }, work);
  await sleep(180);

  const topRowPt = await rp.evaluate(work, `(() => {
    const r = document.querySelector("#row-douyin td").getBoundingClientRect();
    return { x: Math.round(r.left + 28), y: Math.round(r.top + r.height / 2) };
  })()`) as { x: number; y: number };
  await pressAltSlash();
  await sleep(80);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: topRowPt.x, y: topRowPt.y }, work);
  await until(async () => {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: topRowPt.x, y: topRowPt.y, deltaX: 0, deltaY: -120 }, work);
    await sleep(60);
    const tag = await shadowCall<string>("data-sideagent-cursor-ask", `function() { return this.querySelector(".aim-tag")?.textContent ?? ""; }`);
    return tag?.includes("整张表格") ? true : undefined;
  }, 5_000, "深色模式下滚轮扩选到整张表格");
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: topRowPt.x, y: topRowPt.y, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: topRowPt.x, y: topRowPt.y, button: "left", clickCount: 1 }, work);

  const darkChartBtn = await until(async () => {
    return await shadowCall<{ x: number; y: number }>("data-sideagent-ask", `function() {
      const ctx = this.querySelector(".bar .ctx");
      if (!ctx || ctx.hidden) return null;
      const r = ctx.getBoundingClientRect();
      return r.width > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
    }`) || undefined;
  }, 5_000, "深色与减弱动效下弹出工具条");
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: darkChartBtn.x, y: darkChartBtn.y, button: "left", clickCount: 1 }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: darkChartBtn.x, y: darkChartBtn.y, button: "left", clickCount: 1 }, work);

  const darkReduced = await until(async () => {
    return await shadowCall<{ dur: string; bg: string }>("data-sideagent-ask", `function() {
      const ans = this.querySelector(".answer")?.textContent ?? "";
      const bar = this.querySelector(".plot i");
      const s = this.querySelector(".surface.expanded");
      if (!bar || !s || !ans.includes("18,900")) return null;
      return { dur: getComputedStyle(bar).transitionDuration, bg: getComputedStyle(s).backgroundColor };
    }`) || undefined;
  }, 15_000, "深色与减弱动效下图表卡立即到位");
  assert.equal(darkReduced.dur, "0s", "prefers-reduced-motion 下柱状图应取消过渡直达终态");
  await sleep(150);
  await rp.screenshot(work, join(out, "06-dark-chart-card.png"));

  console.log("WEB_POINTING_E2E_ALL_PASSED", out);
} finally {
  await rp.close();
  await model.close();
  site.close();
}
