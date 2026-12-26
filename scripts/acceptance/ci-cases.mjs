import { CASES } from "./promises.mjs";

// WHY: 把历史上耗时最长的几条分到两台机器，并提前启动。优先级只影响顺序，是否执行始终由承诺清单决定。
const first = ["send-confirm", "model-failover", "send-confirm-binding", "reading-card-gloss", "pay-stop", "chat-history-delete"];

export function longestFirst(cases) {
  const rank = name => first.includes(name) ? first.indexOf(name) : first.length;
  return [...cases].sort().sort((a, b) => rank(a) - rank(b));
}

export function ciCases(part) {
  if (part !== "1" && part !== "2") throw new Error(`未知的浏览器测试分组：${part}`);
  return longestFirst(CASES).filter((_, index) => index % 2 === Number(part) - 1);
}
