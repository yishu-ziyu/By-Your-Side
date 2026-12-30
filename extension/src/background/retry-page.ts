import type { PageContext } from "../../../shared/protocol.js";

const samePage = (a: string, b: string): boolean => a.split("#")[0] === b.split("#")[0];

// WHY: 重试带着当时的网页地址，但那个标签可能已经去了别处。助手读不到原文时要告诉用户，不能让人以为它看过了。
export async function retryPageNotice(context: PageContext | undefined, tabOf: (tabId: number) => Promise<{ url?: string }>): Promise<string | null> {
  if (!context?.url) return null;
  const tab = await tabOf(context.tabId).catch(() => null);
  if (tab && (!tab.url || samePage(tab.url, context.url))) return null;
  const name = context.title.trim().slice(0, 24) || "原来的网页";

  return context.selection?.text
    ? `「${name}」已经离开，这次重试只带上了当时选中的文字，没有整页内容。`
    : `「${name}」已经离开，这次重试没有带上它的内容。需要的话，请打开那一页重新提问。`;
}
