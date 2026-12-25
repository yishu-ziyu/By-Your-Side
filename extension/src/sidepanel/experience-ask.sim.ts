import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mountExperienceAsk } from "./experience-ask.js";

const originalDocument = globalThis.document;

class Card {
  dataset: Record<string, string> = {};
  children: unknown[] = [];
  gone = false;
  hidden = false;
  setAttribute(): void {}
  addEventListener(): void {}
  append(...nodes: unknown[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: unknown[]): void { this.children = nodes; }
  remove(): void { this.gone = true; }
}

afterEach(() => { globalThis.document = originalDocument; });

test("晚到的询问放到它自己那条回答下面，也不收掉另一条还没回答的", () => {
  globalThis.document = { createElement: () => new Card() } as unknown as Document;
  const placed: Array<[Card, string | undefined]> = [];
  const asks = mountExperienceAsk({ place: (card, answerId) => placed.push([card as unknown as Card, answerId]), send: () => true, replaying: () => false });
  const ask = (id: string, answerId: string) => ({ kind: "experience_ask" as const, id, site: "a.example.com", problem: "p", fix: "f", answerId });
  asks.render(ask("later-task", "answer-b"));
  asks.render(ask("earlier-task", "answer-a"));
  assert.deepEqual(placed.map(([card, answerId]) => [answerId, card.gone]), [["answer-b", false], ["answer-a", false]]);

  asks.render({ ...ask("earlier-task", "answer-a"), outcome: "declined" });
  assert.deepEqual(placed.map(([card]) => card.gone), [false, true]);
  asks.render({ ...ask("later-task", "answer-b"), outcome: "kept" });
  assert.deepEqual([placed[0]![0].gone, placed[0]![0].dataset.state], [false, "kept"]);
});
