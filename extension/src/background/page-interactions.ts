import { isPanelUrl } from '../shared/panel-url.js';
import { isPageInteractionMessage } from '../../../shared/protocol.js';

export function installPageInteractions(): void {
  const isPanel = (sender: chrome.runtime.MessageSender) => sender.id === chrome.runtime.id && isPanelUrl(sender.url);
  chrome.runtime.onMessage.addListener((raw, sender, respond) => {
    if (!isPageInteractionMessage(raw)) return;
    const message = raw;

    if (message?.type !== 'PINPOINT_DOM_TARGET' || !isPanel(sender)) return;

    void (async () => {
      const tab = await chrome.tabs.get(message.tabId);

      if (message.action === 'peek') {
        if (message.source && (!tab.active || tab.url !== message.source.url)) { respond({ ok: false }); return; }
        respond(await chrome.tabs.sendMessage(message.tabId, message, { frameId: 0 }));
        return;
      }

      if (tab.url !== (message.action === 'reveal' ? message.source.url : message.url)) throw new Error('来源页面已导航，未定位旧内容。');
      const result = await chrome.tabs.sendMessage(message.tabId, message, { frameId: 0 });

      if (result?.ok && message.action === 'reveal') await chrome.tabs.update(message.tabId, { active: true });
      respond(result);
    })().catch(() => respond({ ok: false, error: '来源页面不可用，请重新核对。' }));

    return true;
  });
}
