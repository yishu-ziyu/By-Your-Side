import { shouldActivateForKey } from "./state.js";

type UserNeeded = "hand_to_user" | "send_confirm" | "pay_stop" | "user_asked" | "guide" | { trailReplay: string };

const LAYOUT_WAIT_MS = 1_000;

function layoutSettledInPage(): Promise<true> {
  return new Promise(done => {
    const size = () => `${innerWidth}x${innerHeight}`;
    const started = performance.now();
    let last = size(), since = started;
    const tick = () => {
      const now = performance.now(), current = size();
      if (current !== last) { last = current; since = now; }
      if (now - since >= 120 || now - started >= 600) done(true);
      else schedule();
    };
    // WHY: 窗口被挡住时 requestAnimationFrame 不触发，用定时器兜底。
    const schedule = () => { let ran = false; const once = () => { if (!ran) { ran = true; tick(); } }; requestAnimationFrame(once); setTimeout(once, 50); };
    schedule();
  });
}

// WHY: 后台标签页还是旧宽度，切到前台后侧栏才把网页挤窄。等版面不再变，后面量的位置才算数。
async function waitForLayout(tabId: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: "ISOLATED", func: layoutSettledInPage, injectImmediately: true }).catch(() => {});
  await Promise.race([settled, new Promise(done => { timer = setTimeout(done, LAYOUT_WAIT_MS); })]);
  clearTimeout(timer);
}

export async function bringForwardForUser(tabId: number, reason: UserNeeded): Promise<void> {
  if (typeof reason === "object" && !shouldActivateForKey(reason.trailReplay)) return;

  try {
    const tab = await chrome.tabs.get(tabId);
    const win = await chrome.windows.get(tab.windowId);

    if (win.focused !== true) return;
    await chrome.tabs.update(tabId, { active: true });
    if (!tab.active) await waitForLayout(tabId);
  } catch {  }
}

export async function putBackUserTab(userTabId: number): Promise<void> {
  await chrome.tabs.update(userTabId, { active: true });
}
