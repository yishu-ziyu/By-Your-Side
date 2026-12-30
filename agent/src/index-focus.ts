import type { ReadOptions } from "../../shared/site-collections.js";
import { sitePage } from "../../shared/site-views.js";

const ordinals = ["一","二","三","四","五","六","七","八","九","十"];

// WHY: A hint only selects additional public metadata in an existing index. Ambiguous requests keep the five-row preview.
export function indexFocus(url: string, question: string): ReadOptions | undefined {
  const page = sitePage(url);
  if (page !== "notes" && page !== "biliList" && page !== "biliVideo") return;
  if (question.length > 240 || /[不勿]|(?<!分)别|无需|无须|忽略|跳过|排除\s*第|仅看|只看前|评论|弹幕|楼层|回复|字幕|正文|私信|消息|https?:|[“「『‘'"\x60]/i.test(question)) return; // WHY: hardcode-ok Excluded rows, quoted prose and discussion positions aren't requests for card metadata.
  if (page === "biliVideo") {
    if (!/(?:下一|下个|紧?接(?:着|下来)?的?那?一)\s*(?:[pP](?![a-zA-Z])|集|讲|节课)/.test(question)) return; // WHY: hardcode-ok A next step or another video does not identify the next episode.
    if (/第\s*[\d一二三四五六七八九十]+\s*[Pp集讲节]|\bP\s*\d/i.test(question)) return; // WHY: hardcode-ok A named part may differ from the playing one. Never resolve a relative reference against that ambiguity.
    return { nextPart: true };
  }
  const address = new URL(url);
  if (page === "notes" ? !/^\/search_result\/?$/.test(address.pathname) : address.hostname !== "search.bilibili.com") return; // WHY: hardcode-ok Only search results, never personalized feeds or favorites.
  if (!/(?:谁|作者|标题|时长|赞|播放量|UP主|名字|链接)/i.test(question)) return; // WHY: hardcode-ok Only card fields, not the contents of a post.
  const rows = new Set<number>();
  for (const match of question.matchAll(/第\s*(10|[1-9一二三四五六七八九十])\s*(?=[条篇]|(?:、|和|与)\s*第\s*(?:10|[1-9一二三四五六七八九十])\s*[条篇])/g)) { // WHY: hardcode-ok Only positive card ordinals with units identify rows. Do not treat counts, dates or video IDs as ranks.
    const value = Number(match[1]) || ordinals.indexOf(match[1]!) + 1;
    if (value > 5) rows.add(value);
  }
  if (rows.size && rows.size <= 2) return { cardRows: [...rows] };
}
