import { LEAD_SESSION_ID } from "../../../../shared/protocol.js";
import { withOperationOrigin } from "./operation-navigation.js";
import { ensureAttached, sendCommand } from "../debugger.js";
import { assertNavigateAllowedByActivity, getTabDiversion, withNavigationLease } from "../live-tab-activity.js";
import { resolveWorkingTab, setWorkingTab } from "../state.js";
import { openTab } from "./tabs.js";

import {ERROR_PAGE_NOTE,downloadNote,readCurrentDocument,retryTransientErrorPage,settlesContent,showsErrorPage,waitForInteractive,waitForQuietDom,type PageReadiness} from "./page-readiness.js";

export async function navigate(
  params: {
    url: string;
    tabId?: number;
    timeout?: number;
    inPlace?: boolean;
    operationOrigin?: string;
  },
  sessionId: string = LEAD_SESSION_ID,
  beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void},
  cancelled?: () => boolean,
): Promise<{ url: string; title: string; note?: string; retry?: string; workingTabId?: number } & PageReadiness> {
  const url = typeof params.url === "string" ? params.url.trim() : "";

  if (!url) throw new Error("navigate 需要 url。");

  if (!URL.canParse(url)) throw new Error(`navigate 的 url 不是完整网址：${url.slice(0, 200)}。要写成 https://… 这样的完整地址。`);
  const tab = await resolveWorkingTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  await assertNavigateAllowedByActivity(sessionId, tab.id, tab.active === true, url);

  const kept = params.inPlace === true ? null : await keepUserPage(tab, url, sessionId, beforeDispatch, cancelled);

  if (kept) return kept;
  const timeoutMs = Math.max(1, params.timeout ?? 30) * 1000;

  const before=await readCurrentDocument(tab.id);
  // WHY: another #part of the open page keeps the same document, so waiting for a new one used up the whole time limit.
  const staysHere=url.includes("#")&&!!before&&isWebPage(before.url)&&sameDocument(before.url,url);

  try{await ensureAttached(tab.id);}catch{}

  await beforeDispatch?.();
  beforeDispatch?.checkNow?.();
  const tabId = tab.id;
  const visit = async () => {
    const result = await withNavigationLease(tabId, async () => retryTransientErrorPage(tabId,url,await waitForInteractive(tabId,timeoutMs,{
      previousDocumentId:staysHere?undefined:before?.documentId, requestedUrl:url, cancelled,
      dispatch:async () => {
        await beforeDispatch?.();
        beforeDispatch?.checkNow?.();
        return chrome.tabs.update(tabId, {url});
      },
    }),timeoutMs,cancelled));
    return result;
  };
  const {ready,retry} = params.operationOrigin
    ? await withOperationOrigin(tabId,params.operationOrigin,url,async () => {
        try {
          const outcome = await visit();
          if (outcome.ready.readiness === "timeout") throw Error("站点做法打开页面超时，已停止。");
          return outcome;
        } catch(error) {
          await sendCommand(tabId,"Page.stopLoading").catch(()=>{});
          throw error;
        }
      })
    : await visit();

  if (settlesContent(ready.readiness)) { ready.quietMs = await waitForQuietDom(tabId); ready.waitMs += ready.quietMs; }

  const after = await chrome.tabs.get(tab.id);
  const data = { url: after.url ?? url, title: after.title ?? "" };

  const result: { url: string; title: string; note?: string; retry?: string } & PageReadiness = {...data,...ready,...(retry?{retry}:{})};

  if (ready.readiness==='timeout') result.note = "document readiness timeout; page may still be loading";

  if (ready.download) result.note = downloadNote(ready.download);

  if (ready.readiness==='error_page') result.note = ERROR_PAGE_NOTE;

  return result;
}

const isWebPage = (url: string | undefined): url is string => !!url && /^(https?|file):/.test(url) && URL.canParse(url);

function sameDocument(a: string, b: string): boolean {
  const x = new URL(a), y = new URL(b);

  return x.origin === y.origin && x.pathname === y.pathname && x.search === y.search;
}

async function keepUserPage(
  tab: chrome.tabs.Tab,
  url: string,
  sessionId: string,
  beforeDispatch?: (() => Promise<void>) & {checkNow?: () => void},
  cancelled?: () => boolean,
): Promise<({ url: string; title: string; note?: string; retry?: string; workingTabId?: number } & PageReadiness) | null> {
  if (!/^(https?|file):/.test(url)) return null;
  const dispatch = async () => { await beforeDispatch?.(); beforeDispatch?.checkNow?.(); };

  const part = new URL(url).hash;
  // WHY: mail and other apps keep each view behind the #part, so a tab showing another part is not the address asked for.
  const matches = (other: chrome.tabs.Tab, exact: boolean) => isWebPage(other.url) && sameDocument(other.url, url) && (new URL(other.url).hash === part || !part && !exact) && other.status !== "loading" && (!other.pendingUrl || other.pendingUrl === other.url);
  const others = matches(tab, true) ? [] : (await chrome.tabs.query({ windowId: tab.windowId })).filter(other => other.id != null && other.id !== tab.id);
  const same = others.find(other => matches(other, true));
  const found = same ?? others.find(other => matches(other, false));
  const broken = found?.id != null && await showsErrorPage(found.id);
  const open = found?.id != null && !broken ? await chrome.tabs.get(found.id).catch(() => null) : null;

  if (open?.id != null && matches(open, !!same)) {
    await dispatch();

    try {
      await setWorkingTab(open.id, sessionId);
    } catch {
      return null;
    }

    if (tab.active && !getTabDiversion(sessionId, tab.id!)) await chrome.tabs.update(open.id, { active: true });

    return { url: open.url ?? url, title: open.title ?? "", readiness: "complete", waitMs: 0, workingTabId: open.id, note: `This address is already open in tab ${open.id} of the same window, so that tab is now the working tab instead of loading a duplicate; its reading position and marks are kept.` };
  }

  if (!tab.active || !isWebPage(tab.url)) return null;

  if ((tab.url === url || tab.url === new URL(url).href) && !await showsErrorPage(tab.id!)) {
    await dispatch();

    return { url: tab.url, title: tab.title ?? "", readiness: "complete", waitMs: 0, note: "The user's page already shows this address; it was not reloaded, so their reading position and marks are kept. To reload it (for example to verify a change), navigate again with inPlace:true." };
  }

  if (new URL(tab.url).origin === new URL(url).origin) return null;

  return besideUserPage(await openTab({ url }, sessionId, beforeDispatch, cancelled, tab), tab.id!);
}

export function besideUserPage({ tabId, tabClosed, ...rest }: Awaited<ReturnType<typeof openTab>>, userTabId: number): { url: string; title: string; note?: string; retry?: string; workingTabId?: number; tabClosed?: true } & PageReadiness {
  const page = { ...rest, readiness: rest.readiness ?? "timeout" as const, waitMs: rest.waitMs ?? 0 };
  if (tabClosed) return { ...page, tabClosed };

  return {
    ...page,
    workingTabId: tabId,
    note: [rest.note, `Opened in new background tab ${tabId} beside the user's page (tab ${userTabId}), which stays as it is with its reading position and marks; tab ${tabId} is now the working tab. To act on the user's page again use tabs switch ${userTabId}. Load an address in the user's page itself only when they asked for that page to go there: navigate with inPlace:true.`].filter(Boolean).join("\n"),
  };
}
