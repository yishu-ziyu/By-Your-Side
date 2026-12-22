import { hostOf } from "./tab-mentions.js";
import { PAGE_PICK_PORT, type PagePick, type PickFromPage, type PickToPage } from "../../../shared/page-pick.js";
import { activeTargetTab } from "./target-window.js";

export const pickDetail = (pick: PagePick): string => pick.secret ? `${hostOf(pick.url)} · 含密钥或卡号` : hostOf(pick.url);

interface PagePickerOptions {
  button: HTMLButtonElement;
  picks(): PagePick[];
  add(pick: PagePick, dataUrl: string): Promise<void>;
  remove(pickId: string): void;
  sent(): void;
  onActive(active: boolean): void;
  onError(message: string): void;
}

export class PagePicker {
  private session: { port: chrome.runtime.Port; tabId: number; windowId: number; ready: boolean } | null = null;
  private attempt = 0;

  constructor(private readonly opts: PagePickerOptions) {
    opts.button.addEventListener("click", () => { if (this.active) this.stop(); else void this.start(); });
    chrome.tabs.onActivated.addListener(info => { if (this.session?.windowId === info.windowId && this.session.tabId !== info.tabId) this.stop(); });
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || !this.active || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      this.stop();
    }, true);
  }

  get active(): boolean { return this.session !== null; }

  async start(): Promise<void> {
    const attempt = ++this.attempt;
    const tab = await activeTargetTab();

    if (attempt !== this.attempt) return;

    if (tab?.id == null || !/^https?:/i.test(tab.url ?? "")) {
      this.opts.onError("这个页面不能选取。切到普通网页再试。");

      return;
    }

    const session = { port: chrome.tabs.connect(tab.id, { name: PAGE_PICK_PORT, frameId: 0 }), tabId: tab.id, windowId: tab.windowId, ready: false };
    this.session = session;
    session.port.onMessage.addListener((message: PickFromPage) => { if (this.session === session) void this.receive(session, message); });
    session.port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (this.session !== session) return;
      this.end();
      if (!session.ready) this.opts.onError("没连上这个网页。刷新网页后再试。");
    });
    this.opts.button.setAttribute("aria-pressed", "true");
    this.opts.onActive(true);
  }

  stop(): void {
    this.attempt += 1;
    const port = this.session?.port;

    if (!port) return;
    this.end();
    port.disconnect();
  }

  sync(): void {
    const session = this.session;

    if (session?.ready) this.post(session.port, { type: "picks", ids: this.opts.picks().map(pick => pick.id) });
  }

  private end(): void {
    this.session = null;
    this.opts.button.setAttribute("aria-pressed", "false");
    this.opts.onActive(false);
  }

  private post(port: chrome.runtime.Port, message: PickToPage): void {
    try { port.postMessage(message); } catch { }
  }

  private async receive(session: NonNullable<PagePicker["session"]>, message: PickFromPage): Promise<void> {
    if (message.type === "ready") { session.ready = true; this.sync(); return; }

    if (message.type === "end") return this.stop();

    if (message.type === "sent") { this.end(); this.opts.sent(); return; }

    if (message.type === "unpick") return this.opts.remove(message.id);

    if (!message.image) { this.opts.onError("这一处没截到画面。再点一次。"); this.sync(); return; }
    await this.opts.add({ ...message.pick, tabId: session.tabId }, message.image);
  }
}
