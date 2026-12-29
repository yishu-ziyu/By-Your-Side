import { join } from "node:path";

export const BUSY = `(() => { const q = (s) => document.querySelector(s); return (q("#status-pill")?.classList.contains("running") ?? false) || (q("#send-btn")?.classList.contains("stopping") ?? false) || !!q(".msg.assistant.streaming, .msg.assistant[data-revealing], .thinking.streaming") || [...document.querySelectorAll(".run-check")].some((e) => e.textContent?.includes("核对中…")); })()`;

export async function startExt(root: string, { model, tabs, cookies = [], settings }: { model: string; settings?: Record<string, unknown>; tabs: string[]; cookies?: object[] }) {
  const harness = await import(join(root, "scripts/acceptance/real-path/harness.mts"));
  const { storageItemsFor } = await import(join(root, "eval/harness/credentials.mjs"));
  const { until } = harness;
  const cfg = settings ? { items: settings } : storageItemsFor(model);
  const rp = await harness.launchRealPath({ headed: true });
  try {
    const user: string = await rp.attach((await rp.targets()).find((t: { url: string }) => t.url === "about:blank")!.targetId);
    if (cookies.length) await rp.cdp.send("Storage.setCookies", { cookies });
    await rp.cdp.send("Page.navigate", { url: tabs.at(-1) }, user);
    const sw: string = await rp.attach((await until(() => rp.serviceWorker(), 15_000, "sw")).targetId);
    const panel: string = await rp.attach(await rp.openSidePanel());
    await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(cfg.items)}).then(() => true)`);
    for (const [index, url] of tabs.slice(0, -1).entries()) await rp.evaluate(panel, `chrome.tabs.create(${JSON.stringify({ url, index, active: false })}).then(() => true)`);
    await until(async () => await rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false'), 60_000, "panel ready");
    return { rp, user, sw, panel, harness };
  } catch (e) { await rp.close(); await rp.remove(); throw e; }
}

export const traceLines = async (rp: any, panel: string) => String(await rp.evaluate(panel, `new Promise(ok => {
  const request = indexedDB.open("sideagent-diagnostics");
  request.onupgradeneeded = () => request.transaction?.abort();
  request.onerror = request.onblocked = () => ok("");
  request.onsuccess = () => {
    const db = request.result;
    try {
      if (!db.objectStoreNames.contains("trace-lines")) return ok("");
      const tx = db.transaction("trace-lines");
      tx.onabort = () => ok("");
      const rows = tx.objectStore("trace-lines").getAll();
      rows.onsuccess = () => ok(rows.result.map(row => row?.line ?? "").join(""));
      rows.onerror = () => ok("");
    } catch { ok(""); }
    finally { db.close(); }
  };
})`));

export async function send(rp: any, panel: string, prompt: string) {
  await rp.click(panel, "#input"); await rp.typeText(panel, prompt); await rp.pressEnter(panel);
}

const AGREE = ".send-confirm[data-state=open] .send-confirm-yes";

export async function waitIdle(rp: any, panel: string, t0: number, capMs: number, tick?: () => Promise<void>) {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  for (const by = Date.now() + 20_000; Date.now() < by && !(await rp.evaluate(panel, BUSY).catch(() => false));) await sleep(250);
  let quietSince = 0, quiet = false;
  while (Date.now() - t0 < capMs) {
    // WHY: these tasks tell the assistant to submit, so the person giving them would agree.
    if (await rp.evaluate(panel, `!!document.querySelector("${AGREE}[data-armed]")`)) await rp.click(panel, AGREE);
    await tick?.(); const b = await rp.evaluate(panel, BUSY); quietSince = b ? 0 : (quietSince || Date.now()); if (quietSince && Date.now() - quietSince > 4000) { quiet = true; break; } await sleep(250); }
  return { ms: (quietSince || Date.now()) - t0, capped: !quiet };
}
