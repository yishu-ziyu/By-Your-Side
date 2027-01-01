import assert from "node:assert/strict";
import { test } from "node:test";
import type { NudgeContext } from "./nudge.js";
import { checkNudgeGate, isExcludedNudgeUrl } from "./nudge-gate.js";

const ctx = (url: string, text: string, extra: Partial<NudgeContext["page"]> = {}, recent: NudgeContext["recent"] = []): NudgeContext => ({
  page: { title: "Demo", url, text, ...extra },
  recent,
});

test("checkNudgeGate blocks search, auth, checkout, home and short pages without blocking WeChat /s articles", () => {
  assert.equal(isExcludedNudgeUrl("https://shop.example/checkout"), true);
  assert.equal(isExcludedNudgeUrl("https://shop.example/gp/cart"), true);
  assert.equal(isExcludedNudgeUrl("https://x.com/i/flow/login"), true);
  assert.equal(isExcludedNudgeUrl("https://site.example/en/login"), true);
  assert.equal(isExcludedNudgeUrl("https://www.google.com/search?q=heuristic"), true);
  assert.equal(isExcludedNudgeUrl("https://www.baidu.com/s?wd=heuristic"), true);
  assert.equal(isExcludedNudgeUrl("https://site.example/?q=abc"), true);
  assert.equal(isExcludedNudgeUrl("https://mp.weixin.qq.com/s?__biz=MzA1&mid=1001"), false);

  assert.equal(checkNudgeGate(ctx("https://site.example/login", "登录你的账号 ".repeat(80))).allow, false);
  assert.equal(checkNudgeGate(ctx("https://site.example/settings/profile", "常规设置 ".repeat(80))).allow, false);
  assert.equal(checkNudgeGate(ctx("https://site.example/", "欢迎来到首页 ".repeat(80))).allow, false);
  assert.equal(checkNudgeGate(ctx("https://site.example/", "售价 ¥1999 ".repeat(40), { selection: "价格" })).allow, false);
  assert.equal(checkNudgeGate(ctx("https://site.example/post/1", "一段很短的说明文字。")).allow, false);
  assert.equal(checkNudgeGate(ctx("https://site.example/post/2", "这是一篇普通的中文短记，记录今天散步看到的风景和天气，没有商品价格，也没有特别突出的观点数据，只有两百多字的日常流水账。".repeat(2))).allow, false);

  const unrelatedGlobalMethod = checkNudgeGate(
    ctx("https://bilibili.com/", "首页推荐视频 ".repeat(40), { links: [{ title: "首页", url: "https://bilibili.com/" }] }),
    { memories: [{ id: "m1", version: 1, text: "研究 GitHub 项目先看 README" }], hasSiteMethod: false },
  );
  assert.deepEqual(unrelatedGlobalMethod, { allow: false, reason: "home_page" });
});

test("checkNudgeGate admits concrete opportunity signals including non-Latin foreign text and WeChat articles", () => {
  const foreign = checkNudgeGate(ctx("https://blog.example/post/hl", "Heuristic learning replaces neural weights with compact verified code. ".repeat(16)), { canTranslate: true });
  assert.deepEqual(foreign, { allow: true, signal: "foreign_long_page" });

  const russian = checkNudgeGate(ctx("https://blog.example/post/ru", "Эвристическое обучение заменяет веса нейронной сети компактным проверенным кодом. ".repeat(10)), { canTranslate: true });
  assert.deepEqual(russian, { allow: true, signal: "foreign_long_page" });

  const japanese = checkNudgeGate(ctx("https://blog.example/post/ja", "ヒューリスティック学習では自動評価を使って小さなコードを反復的に改善します。".repeat(20)), { canTranslate: true });
  assert.deepEqual(japanese, { allow: true, signal: "foreign_long_page" });

  const korean = checkNudgeGate(ctx("https://blog.example/post/ko", "휴리스틱 학습은 자동 평가 환경에서 작은 코드를 반복적으로 개선하는 방식입니다. ".repeat(18)), { canTranslate: true });
  assert.deepEqual(korean, { allow: true, signal: "foreign_long_page" });

  const noTranslate = checkNudgeGate(ctx("https://blog.example/post/hl", "Heuristic learning replaces neural weights with compact verified code. ".repeat(10)), { canTranslate: false });
  assert.equal(noTranslate.allow, false);

  const overlapWithRecent = checkNudgeGate(
    ctx(
      "https://blog.example/rag-2",
      "今天我们来看混合检索与重排在 RAG 系统里的工程折中。".repeat(6),
      { title: "RAG 混合检索实战" },
      [{ title: "RAG 检索架构对比", url: "https://other.example/rag-1", excerpt: "对比向量检索与混合检索在长文档场景下的延迟差异。" }],
    ),
    { canTranslate: false },
  );
  assert.deepEqual(overlapWithRecent, { allow: true, signal: "recent_topic_overlap" });

  const wechatClaim = checkNudgeGate(
    ctx("https://mp.weixin.qq.com/s?__biz=MzA1&mid=1001", "这篇文章复盘了去年推理成本下降 10 倍的架构变化，对比了不同缓存策略与小规则路径对延迟的影响。".repeat(6)),
  );
  assert.deepEqual(wechatClaim, { allow: true, signal: "substantial_article" });

  const product = checkNudgeGate(ctx("https://shop.example/item/1", "旗舰降噪耳机支持多设备连接，续航三十小时，当前活动到手价 ¥1999，支持 24 期免息分期购买。".repeat(5)));
  assert.deepEqual(product, { allow: true, signal: "price_or_product" });

  const preparedSite = checkNudgeGate(
    ctx("https://github.com/acme/repo", "short", { links: [{ title: "Docs", url: "https://docs.example/" }] }),
    { memories: [{ id: "m1", version: 1, text: "打开源码和文档" }], hasSiteMethod: true },
  );
  assert.deepEqual(preparedSite, { allow: true, signal: "confirmed_method" });

  const preparedGlobalMatch = checkNudgeGate(
    ctx("https://github.com/acme/repo", "short", { title: "acme/repo", links: [{ title: "Docs", url: "https://github.com/acme/repo/tree/main/docs" }] }),
    { memories: [{ id: "m1", version: 1, text: "研究 GitHub 项目先看 Docs" }], hasSiteMethod: false },
  );
  assert.deepEqual(preparedGlobalMatch, { allow: true, signal: "confirmed_method" });

  const selected = checkNudgeGate(ctx("https://site.example/", "short", { selection: "推理成本一年降 10 倍" }));
  assert.deepEqual(selected, { allow: true, signal: "selection" });
});
