import { sourceRequests } from "./source-requests.js";
import { isSourceRequest } from "../shared/source-visit.js";
import { isPanelUrl } from '../shared/panel-url.js';
import { isPageInteractionMessage } from '../../../shared/protocol.js';

export function installPageInteractions(): void {
  const visits = sourceRequests((tabId, sourceJump, order) => {
    void chrome.tabs.sendMessage(tabId, { type: "PINPOINT_DOM_TARGET", action: "revoke", tabId, sourceJump, order }, { frameId: 0 }).catch(() => undefined);
  });
  const isPanel = (sender: chrome.runtime.MessageSender) => sender.id === chrome.runtime.id && isPanelUrl(sender.url);
  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    if (raw?.type === "SOURCE_VISIT_CURRENT" && sender.id === chrome.runtime.id && sender.frameId === 0 && sender.tab?.id) {
      respond({ ok: sender.tab.active && visits.owns(raw.id, sender.tab.id) });
      return;
    }
    if (isSourceRequest(raw) && isPanel(sender)) {
      respond({ ok: visits.request(raw) });
      return;
    }
    if (!isPageInteractionMessage(raw)) return;
    const message = raw;

    if (message?.type !== 'PINPOINT_DOM_TARGET' || message.action === 'revoke' || !isPanel(sender)) return;

    void (async () => {
      const tab = await chrome.tabs.get(message.tabId);

      if (message.action === 'peek') {
        if (message.source && (!tab.active || tab.url !== message.source.url)) { respond({ ok: false }); return; }
        respond(await chrome.tabs.sendMessage(message.tabId, message, { frameId: 0 }));
        return;
      }

      const expected = message.action === 'reveal' ? message.source.url : message.url;
      const checkPrevious = message.action === 'prepare' && message.previousJump && tab.url?.split('#')[0] === expected.split('#')[0];
      if (tab.url !== expected && !checkPrevious) throw new Error('来源页面已导航，未定位旧内容。');
      if ((message.action === 'prepare' || message.action === 'reveal') && (!tab.active ||
        !visits.owns(message.sourceJump, message.tabId, message.action === 'prepare' ? message.order : undefined))) { respond({ ok: false, cancelled: true }); return; }
      const target = message.action === "prepare" && message.documentId ? { documentId: message.documentId } : { frameId: 0 };
      const result = await chrome.tabs.sendMessage(message.tabId, message, target);

      respond(result);
    })().catch(() => respond({ ok: false, error: '来源页面不可用，请重新核对。' }));

    return true;
  });
}
