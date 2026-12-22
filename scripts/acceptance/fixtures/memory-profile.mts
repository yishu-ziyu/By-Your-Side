import { sleep, until, type launchRealPath } from "../real-path/harness.mts";

type BrowserSession = Awaited<ReturnType<typeof launchRealPath>>;

export const idbOpen = `async () => {
  const exists = (await indexedDB.databases()).some((d) => d.name === "sideagent-memory");
  return await new Promise((res, rej) => {
    const r = exists ? indexedDB.open("sideagent-memory") : indexedDB.open("sideagent-memory", 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}`;

export async function putDoc(rp: BrowserSession, ext: string, key: "memories" | "tasks", value: string) {
  await rp.evaluate(ext, `(async () => { const db = await (${idbOpen})(); const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").put(${JSON.stringify(value)}, ${JSON.stringify(key)});
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); db.close(); return true; })()`);
}

export async function newConversation(rp: BrowserSession, panel: string) {
  await rp.click(panel, "#conversation-new");
  await until(async () => (await rp.evaluate(panel, `document.querySelectorAll(".msg.user").length === 0 && !document.querySelector("#conversation-new").disabled`)) || undefined, 15_000, "新会话");
  await sleep(800);
}

export async function openLatestReferences(rp: BrowserSession, panel: string) {
  const shown = `(() => { const line = [...document.querySelectorAll("#messages .memory-used-line")].at(-1); return !!line && line.getClientRects().length > 0; })()`;

  if (await rp.evaluate(panel, shown)) return;
  await clickMarked(rp, panel, `[...document.querySelectorAll("#messages .memory-used-line")].at(-1)?.closest(".msg.assistant")?.querySelector(".answer-command-btn")`, "带参考的回答的「…」");
  await until(async () => (await rp.evaluate(panel, `[...document.querySelectorAll("#answer-command-menu:not([hidden]) .answer-command-item")].some((row) => row.textContent.includes("本轮参考"))`)) || undefined, 5_000, "「…」里的「本轮参考」");
  await clickMarked(rp, panel, `[...document.querySelectorAll("#answer-command-menu .answer-command-item")].find((row) => row.textContent.includes("本轮参考"))`, "「本轮参考」");
  await until(async () => (await rp.evaluate(panel, shown)) || undefined, 5_000, "本轮参考展开");
  await sleep(600);
}

async function clickMarked(rp: BrowserSession, panel: string, find: string, what: string) {
  const found = await rp.evaluate(panel, `(() => { const node = ${find}; if (!node) return false; node.setAttribute("data-acceptance-click", "1"); node.scrollIntoView({ block: "center" }); return true; })()`);

  if (!found) throw new Error(`找不到${what}`);
  await sleep(200);
  await rp.click(panel, "[data-acceptance-click]");
  await rp.evaluate(panel, `document.querySelector("[data-acceptance-click]")?.removeAttribute("data-acceptance-click"); true`);
}

export async function openMemoryDrawer(rp: BrowserSession, panel: string) {
  for (let i = 0; i < 3 && !(await rp.evaluate(panel, `document.querySelector("#header-menu").matches(":popover-open")`)); i += 1) {
    await rp.click(panel, "#header-more");
    await sleep(400);
  }

  await rp.click(panel, "#memory-open");
  await sleep(600);
}
