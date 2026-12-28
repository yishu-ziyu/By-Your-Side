import { readingSurface } from "../shared/reading-scope.js";
import { THOUGHT_READ, THOUGHT_REVEAL, type SourcePage } from "../shared/thought.js";
import { isPanelUrl } from "../shared/panel-url.js";
import { redactCredentialText } from "../../../shared/untrusted.js";
import { hasSecretText, evaluateCursorPrivacy } from "../../../shared/cursor-ask.js";

const ignore =
  "nav,footer,form,script,style,noscript,svg,canvas,iframe,select,input,textarea,[contenteditable]:not([contenteditable=false]),[role=navigation],[role=textbox],[inert],[hidden],[aria-hidden=true],[data-sideagent-overlay],[data-sideagent-ask]";
const choose =
  "p,li,pre,blockquote,dd,dt,h1,h2,h3,h4,h5,figcaption,tr,caption,[role=heading],[role=listitem],td,th,summary,article,section,main,div";
const tidy = (s: string) => redactCredentialText(s.replace(/\s+/g, " ").trim());
interface Passage {
  node: HTMLElement;
  text: string;
  distance: number;
  index: number;
}

function read() {
  const surface = readingSurface();
  const root = surface.primary();
  if (!root) throw Error();
  const privacy = evaluateCursorPrivacy({
    url: location.href,
    hasPasswordInput: !!Array.from(root.querySelectorAll<HTMLInputElement>("input[type=password]")).find(surface.contains),
    visibleTextSample: "",
  });
  if (privacy.blocked) return { error: "sensitive" } as const;
  const all: Passage[] = [],
    seen = new Set<string>();
  const current = getSelection();
  const chunks = new Map<HTMLElement, string[]>();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let limit = 0;
  for (let node = walk.nextNode(); node && limit++ < 9000; node = walk.nextNode()) {
    const parent = node.parentElement;
    const value = node.textContent?.trim();
    if (!value || !parent || parent.closest(ignore) || !surface.contains(parent)) continue;
    const row = parent.closest("tr");
    const group = row && row.cells.length > 1 && !row.querySelector("table") ? row : (parent.closest<HTMLElement>(choose) ?? parent);
    if (!chunks.has(group)) chunks.set(group, []);
    chunks.get(group)!.push(value.slice(0, 10800));
  }
  for (const [node, parts] of chunks) {
    const raw = parts.join(node.tagName === "TR" ? " | " : " ").slice(0, 12000);
    const b = node.getBoundingClientRect();
    if (!b.width || !b.height || b.right < 0 || b.left > innerWidth) continue;
    const distance = node.matches("h1,h2,caption,thead tr") ? -1 : Math.max(0, -b.bottom, b.top - innerHeight);
    for (let pos = 0; pos < raw.length;) {
      const chunk = raw.slice(pos, pos + 1000);
      const cut =
        pos + 1000 < raw.length
          ? Math.max(chunk.lastIndexOf("。"), chunk.lastIndexOf(". "), chunk.lastIndexOf("！"), chunk.lastIndexOf("？"))
          : -1;
      const len = cut > 380 ? cut + 1 : chunk.length;
      const text = tidy(chunk.slice(0, len));
      pos += len;
      if (!text || seen.has(text) || hasSecretText(text)) continue;
      all.push({ node, text, distance, index: all.length });
      seen.add(text);
    }
  }
  const prioritized = all.sort((a, b) => a.distance - b.distance || a.index - b.index);
  let room = 9400;
  const fragments: Passage[] = [];
  for (const entry of prioritized) {
    if (room <= 0 || fragments.length >= 48) break;
    if (entry.distance < 0 && fragments.length > 10 && entry.node.getBoundingClientRect().top > innerHeight) continue;
    const text = entry.text.slice(0, room);
    fragments.push({ ...entry, text });
    room -= text.length;
  }
  fragments.sort((a, b) => a.index - b.index);
  const blocks = fragments.map(({ text }, index) => ({ id: index + 1, text }));
  const result: SourcePage = { title: tidy(document.title).slice(0, 220), blocks };
  if (current?.rangeCount && !current.isCollapsed && current.anchorNode && root.contains(current.anchorNode)) {
    const pick = tidy(current.toString()).slice(0, 1600);
    if (pick && !hasSecretText(pick) && all.some((b) => b.text.includes(pick.slice(0, 40)))) result.selected = pick;
  }
  return { result, fragments };
}
function install() {
  const world = globalThis as typeof globalThis & { bysThoughtReader?: boolean };
  if (world.bysThoughtReader || window.top !== window) return;
  world.bysThoughtReader = true;
  const history = new Map<string, Passage[]>();
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !isPanelUrl(sender.url) || msg?.url !== location.href) return;
    if (msg.type === THOUGHT_READ) {
      try {
        const snapshot = read();
        if (!snapshot.result) {
          respond({ error: snapshot.error });
          return;
        }
        history.set(msg.stamp, snapshot.fragments);
        if (history.size > 3) history.delete(history.keys().next().value!);
        respond({ page: snapshot.result });
      } catch {
        respond({ error: "unavailable" });
      }
    } else if (msg.type === THOUGHT_REVEAL) {
      const block = history.get(msg.stamp)?.[Number(msg.id) - 1];
      const live = block?.node;
      const ok = !!(
        block &&
        live?.isConnected &&
        tidy(live.innerText).replace(/[\s|]/g, "").includes(block.text.replace(/[\s|]/g, ""))
      );
      if (ok && live) {
        live.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        live.animate(
          [
            { backgroundColor: "rgba(255,196,34,.48)", outline: "2px solid #bd810c" },
            { backgroundColor: "transparent", outline: "2px solid transparent" },
          ],
          { duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 350 : 1750 },
        );
      }
      respond({ ok });
    }
  });
}
install();
