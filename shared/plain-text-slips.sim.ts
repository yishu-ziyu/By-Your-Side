import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCursorPrivacy } from "./cursor-ask.js";
import { htmlToCleanText } from "./site-fetchers/text-utils.js";
import { repairStreamingTail } from "./streaming-tail.js";
import { tabFileKind } from "./tab-icon.js";
import { describeTimeout } from "./timeouts.js";
import { plainToolError } from "./user-facing.js";

test("等了多久照实说：中文写的秒数读得出来，没量过的不编一个", () => {
  for (const [text, seconds] of [["工具 snapshot 超时：8 秒", 8], ["fetch 超时（90 秒没有回应），请求结果未知。", 90], ['Tool call "click" timed out after 130000ms', 130]] as const) assert.match(describeTimeout(text)!.copy, new RegExp(`(?<!\\d)${seconds} 秒`));
  assert.equal(plainToolError('Download failed for "a.zip": 网络超时. Try again.'), "网络超时");
});

test("回答逐字出现时，前面有金额也照样补上没写完的加粗；公式没写完仍先不动", () => {
  assert.equal(repairStreamingTail("价格 $5 和 **加粗").text, "价格 $5 和 **加粗**");
  assert.equal(repairStreamingTail("设 $x_1 和 **加粗").text, "设 $x_1 和 **加粗");
});

test("只有网站本身敏感才多问一次，路径里碰巧有那几个字母不算", () => {
  const ask = (url: string) => evaluateCursorPrivacy({ url, hasPasswordInput: false, visibleTextSample: "正文", scopedByUser: true }).blocked;
  for (const url of ["https://shop.example/purchase-history", "https://en.wikipedia.org/wiki/Riverbank", "https://a.example/?next=paypal.com"]) assert.equal(ask(url), false, url);
  for (const url of ["https://www.chase.com/", "https://www.jpmorganchase.com/account", "https://mybank.cmbchina.com/account", "https://citibank.com/x", "https://stripe.com/dashboard", "https://dashboard.stripe.com/x"]) assert.equal(ask(url), true, url);
});

test("名字以 .js 结尾的项目页和网站用网站图标，真的代码文件仍用文件图标", () => {
  for (const [url, title] of [["https://github.com/vercel/next.js", ""], ["https://nextjs.org/", "Next.js"], ["https://www.npmjs.com/package/vue.js", ""]] as const) assert.equal(tabFileKind(url, title), null, url);
  assert.equal(tabFileKind("https://github.com/a/b/blob/main/index.js"), "code");
  assert.equal(tabFileKind("https://example.com/app.js"), "code");
});

test("标题和表格里有加粗、上下标时，字不被拆开；换行和分段仍隔开", () => {
  assert.match(htmlToCleanText("<h2>深<b>度</b>学习</h2>"), /## 深度学习/);
  assert.match(htmlToCleanText("<table><tr><th>名</th></tr><tr><td>H<sub>2</sub>O<br>水</td></tr></table>"), /H2O 水/);
  assert.match(htmlToCleanText("<table><tr><th>价</th></tr><tr><td><del>199</del><ins>129</ins>元，销量 128<sup>1</sup></td></tr></table>"), /199 129 元，销量 128 1/);
});
