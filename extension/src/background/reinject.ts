export function installReinject(): void {
  chrome.runtime.onInstalled.addListener(() => { void reinjectOpenTabs(); });
}

export async function injectPageScripts(tabId: number, injectImmediately = false): Promise<void> {
  const files = chrome.runtime.getManifest().content_scripts?.flatMap(script => script.js ?? []) ?? [];

  if (files.length) await chrome.scripting.executeScript({ target: { tabId }, files, injectImmediately });
}

async function reinjectOpenTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });

  await Promise.all(tabs.map(tab => tab.id == null || tab.discarded ? undefined : injectPageScripts(tab.id).catch(() => {})));
}
