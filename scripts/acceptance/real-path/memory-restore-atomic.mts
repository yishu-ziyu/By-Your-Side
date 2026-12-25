import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, until } from "./harness.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `memory-restore-atomic-${randomUUID()}`);
await mkdir(out, { recursive: true });
const before = { memories: JSON.stringify({ entries: [{ id: "old-memory", status: "active", text: "原记忆" }] }), tasks: JSON.stringify({ tasks: [{ id: "old-task", title: "原任务" }] }), "site-notes": JSON.stringify({ sites: { old: "原站点" } }) };
const incoming = { memories: JSON.stringify({ entries: [{ id: "new-memory", status: "active", text: "新记忆" }] }), tasks: JSON.stringify({ tasks: [{ id: "new-task", title: "新任务" }] }), "site-notes": JSON.stringify({ sites: { fresh: "新站点" } }) };

type Interruption = "写记忆出错" | "写设置出错" | "扩展中途重启";

async function restoreInterruptedBy(how: Interruption): Promise<Record<string, unknown>> {
  const storageFailure = how === "写设置出错", restartDuringRestore = how === "扩展中途重启";
  const backup = { format: "by-your-side-memory-backup", version: 1, savedAt: Date.now(), extensionVersion: "fixture", documents: incoming, storage: storageFailure || restartDuringRestore ? { sideagent_browse_habits: true } : {} };
  const file = join(out, `${how}.json`); await writeFile(file, JSON.stringify(backup));
  let rp: Awaited<ReturnType<typeof launchRealPath>> | undefined;
  try {
    rp = await launchRealPath();
    const target = (await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html#data` })).targetId as string;
    let settings = await rp.attach(target);
    await until(() => rp!.evaluate(settings, '!!document.querySelector("#memory-backup-file") && !document.querySelector(\'[data-settings-panel="data"]\').hidden').catch(() => false), 30_000, "设置的备份页面就绪");
    await rp.evaluate(settings, `new Promise((resolve,reject)=>{const q=indexedDB.open('sideagent-memory',1);q.onerror=()=>reject(q.error);q.onsuccess=()=>{const db=q.result,tx=db.transaction('kv','readwrite'),s=tx.objectStore('kv');for(const [k,v] of Object.entries(${JSON.stringify(before)}))s.put(v,k);tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=()=>reject(tx.error)}})`);
    if (storageFailure || restartDuringRestore) await rp.evaluate(settings, `chrome.storage.local.set({sideagent_browse_habits:false}).then(()=>true)`);
    await rp.cdp.send("DOM.enable", {}, settings);
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: 0 }, settings) as { root: { nodeId: number } };
    const { nodeId } = await rp.cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#memory-backup-file" }, settings) as { nodeId: number };
    await rp.cdp.send("DOM.setFileInputFiles", { nodeId, files: [file] }, settings);
    await until(() => rp!.evaluate(settings, 'document.querySelector("#memory-backup-confirm")?.hidden===false'), 10_000, "覆盖确认出现");
    if (restartDuringRestore) await rp.evaluate(settings, `(()=>{const original=chrome.storage.local.set.bind(chrome.storage.local);window.__restoreBlocked=false;chrome.storage.local.set=function(value){if(Object.hasOwn(value,'sideagent_browse_habits')){window.__restoreBlocked=true;return new Promise(()=>{})}return original(value)};return true})()`);
    else if (storageFailure) await rp.evaluate(settings, `(()=>{const original=chrome.storage.local.set.bind(chrome.storage.local);let fail=true;chrome.storage.local.set=function(value){if(fail && Object.hasOwn(value,'sideagent_browse_habits')){fail=false;window.__writeRefused=true;return Promise.reject(new Error('fixture-storage-failure'))}return original(value)};return true})()`);
    else await rp.evaluate(settings, `(()=>{const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){if(this.name==='kv' && key==='tasks'){window.__writeRefused=true;throw new Error('fixture-write-failure')};return original.call(this,value,key)};return true})()`);
    await rp.click(settings, "#memory-backup-confirm");
    if (restartDuringRestore) {
      await until(() => rp!.evaluate(settings, 'window.__restoreBlocked===true'), 15_000, "恢复卡在浏览设置写入");
      const worker = await rp.serviceWorker();
      if (!worker) throw new Error("扩展后台不可用");
      await rp.evaluate(settings, 'setTimeout(()=>chrome.runtime.reload(),0), true');
      await until(async () => { const next = await rp!.serviceWorker(); return next && next.targetId !== worker.targetId ? next : false; }, 30_000, "扩展后台重新启动");
      const next = (await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html#data` })).targetId as string;
      settings = await rp.attach(next);
      await until(() => rp!.evaluate(settings, '!!document.querySelector("#memory-backup-status")').catch(() => false), 30_000, "设置重新打开");
      await until(() => rp!.evaluate(settings, `new Promise(resolve=>{const q=indexedDB.open('sideagent-memory',1);q.onerror=()=>resolve(false);q.onsuccess=()=>{const db=q.result,tx=db.transaction('kv'),r=tx.objectStore('kv').get('memory-restore-journal-v1');r.onsuccess=()=>resolve(r.result===undefined);tx.oncomplete=()=>db.close()}})`), 30_000, "恢复记录已回滚");
    } else await until(() => rp!.evaluate(settings, 'document.querySelector("#memory-backup-status")?.textContent.includes("恢复失败")'), 15_000, "恢复失败提示").then(async () => { if (await rp!.evaluate(settings, "window.__writeRefused") !== true) throw new Error("恢复在写入之前就失败了，没有测到"); });
    const actual = await rp.evaluate(settings, `new Promise((resolve,reject)=>{const q=indexedDB.open('sideagent-memory',1);q.onerror=()=>reject(q.error);q.onsuccess=()=>{const db=q.result,tx=db.transaction('kv'),s=tx.objectStore('kv'),keys=['memories','tasks','site-notes'],values={};for(const k of keys){const r=s.get(k);r.onsuccess=()=>values[k]=r.result}tx.oncomplete=()=>{db.close();resolve(values)};tx.onerror=()=>reject(tx.error)}})`) as Record<string, string>;
    const browse = storageFailure || restartDuringRestore ? await rp.evaluate(settings, 'chrome.storage.local.get("sideagent_browse_habits").then(s=>s.sideagent_browse_habits)') : false;
    const retained = Object.keys(before).every(k => actual[k] === before[k as keyof typeof before]) && browse === false;
    return { how, actual, browse, pass: retained };
  } catch (error) { return { how, error: String(error), pass: false }; }
  finally { if (rp) { await rp.close(); await rp.remove(); } }
}

const results: Array<Record<string, unknown>> = [];
for (const how of ["写记忆出错", "写设置出错", "扩展中途重启"] as const) results.push(await restoreInterruptedBy(how));
await writeFile(join(out, "result.json"), JSON.stringify({ before, results }, null, 2));
for (const { how, pass, error } of results) console.log(`${pass ? "PASS" : "FAIL"} 恢复备份时${how}：原来的记忆一条不少 ${error ?? ""}`);
console.log(out);
if (results.some(result => !result.pass)) process.exitCode = 1;
