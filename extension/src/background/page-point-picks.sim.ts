import assert from "node:assert/strict";
import test from "node:test";
import { installPagePoint } from "./page-point.js";
import { PAGE_POINT_PORT } from "../../../shared/page-point.js";
import { isAttachment, type Attachment } from "../../../shared/protocol.js";

test("转交两处选文时，截图失败不能丢掉文字或改变原来的顺序", async () => {
  const url = "https://reading.example/post", title = "读后核对";
  const channel = () => {
    let receive: (event: unknown) => void = () => {};
    return { addListener: (listener: typeof receive) => { receive = listener; }, emit: (value: unknown) => receive(value) };
  };
  const onConnect = channel(), onMessage = channel();
  const saved = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    runtime: { id: "fixture", onConnect, onMessage: channel() },
    tabs: { onActivated: channel(), onRemoved: channel() },
  } });
  try {
    const sent: Attachment[][] = [];
    installPagePoint({
      send: () => true, sessionForPoint: async () => ({kind: "ready", id: "conversation"}),
      heldByUser: async () => false, openConversation: async () => null, note: async () => {}, stopTask: () => {},
      act: async (_id, _text, _context, attachments) => { sent.push(attachments); return true; },
    });
    onConnect.emit({ name: PAGE_POINT_PORT, sender: {id: "fixture", url, frameId: 0, tab: {url, title, id: 7, windowId: 3}},
      onMessage, onDisconnect: channel(), postMessage: () => {} });
    const picks = ["甲段", "乙段"].map((text, i) => ({id: String(i), text, title, url, pageTitle: title, tabId: 0}));
    for (const indices of [[2], [], [1, 2]]) {
      const requestId = "q" + sent.length;
      const ask = {question: "对照原文", title, url, picks, slots: [], history: [],
        images: indices.map(number => ({number, dataBase64: "AQ==", mimeType: "image/jpeg"}))};
      onMessage.emit({ type: "ask", requestId, ...ask });
      await new Promise<void>(resolve => setImmediate(resolve));
      onMessage.emit({ type: "agent", requestId, shown: "对照原文", ask });
      await new Promise<void>(resolve => setImmediate(resolve));
      const items = sent.at(-1)!;
      assert.deepEqual(items.map(a => "pick" in a && a.pick?.text), ["甲段", "乙段"]);
      assert.ok(items.every(a => isAttachment(a) && "pick" in a && a.pick?.tabId === 7));
      assert.deepEqual(items.flatMap((a, i) => a.type === "image" ? [i + 1] : []), indices);
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, "chrome", saved);
    else Reflect.deleteProperty(globalThis, "chrome");
  }
});
