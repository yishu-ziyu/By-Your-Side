import DOMPurify from "dompurify";
import { visibleMarkdown } from "../../extension/src/sidepanel/answer-shorten.js";
import { sketchesToText } from "../../extension/src/sidepanel/answer-sketch.js";
import { bindAnswerCards, renderAnswerHtml } from "../../extension/src/sidepanel/answer-cards.js";
import { renderMarkdownHtml } from "../../extension/src/sidepanel/markdown.js";
import { revealText } from "../../extension/src/sidepanel/stream-reveal.js";
import { answerMarkdown } from "../../shared/answer-cards.js";
import type { AnswerSource } from "../../shared/answer-source.js";

const sources = new Map<string, AnswerSource>();
const root = document.getElementById("messages")!;
const render = (text: string) => DOMPurify.sanitize(renderAnswerHtml(text, renderMarkdownHtml, sources));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

bindAnswerCards(root, () => undefined);

function start(): HTMLElement {
  const el = document.createElement("div");
  el.className = "msg assistant markdown";
  root.append(el);

  return el;
}

const live = (el: HTMLElement, text: string, final: boolean) => revealText(el, text, { render, live: true, final });
const reopen = (el: HTMLElement, text: string, final: boolean) => revealText(el, text, { render, live: false, final });
const shape = (el: HTMLElement) => el.innerHTML.replace(/ (?:data-gc-sig|data-frozen|class|style)="[^"]*"/g, "").replace(/\s+/g, " ").trim();
const seen = (el: HTMLElement) => [el.innerText, ...[...el.querySelectorAll("[role=img]")].map((img) => img.getAttribute("aria-label"))].join(" ");
const UNFINISHED = /内容不完整|回答没有写完/;

async function cuts(whole: string, from: number): Promise<{ points: number; problems: string[] }> {
  const values = [...whole.matchAll(/(?:name|opens|closes|trigger|heading|body|link|note)="([^"]*)"/g)].map((m) => ({ at: m.index + m[0].indexOf('"') + 1, text: m[1]! }));
  const problems: string[] = [];

  for (let end = from; end <= whole.length; end += 1) {
    root.replaceChildren();
    const text = whole.slice(0, end);
    const streamed = start();
    for (let i = Math.max(1, end - 24); i < end; i += 6) live(streamed, whole.slice(0, i), false);
    live(streamed, text, true);
    await pause(0);
    const reopened = start();
    reopen(reopened, text, false);
    reopen(reopened, text, true);
    const copied = answerMarkdown(text, sources);
    const views = { 画面: seen(streamed), 重开: seen(reopened), 复制: copied };

    if (shape(streamed) !== shape(reopened)) problems.push(`${end} 重开后不一致`);
    if (streamed.querySelector(".gc-ph")) problems.push(`${end} 占位没有清掉`);
    if (UNFINISHED.test(views.画面) !== UNFINISHED.test(copied)) problems.push(`${end} 画面和复制的说明不一致`);
    for (const [where, shown] of Object.entries(views)) {
      if (/<sketch|sketch-at|kind=/.test(shown)) problems.push(`${end} ${where}露出代码`);
      for (const value of values) {
        const got = value.text.slice(0, Math.max(0, end - value.at)).trim();
        if (got && !shown.includes(got)) problems.push(`${end} ${where}丢了「${got}」`);
      }
    }
  }
  root.replaceChildren();

  return { points: whole.length - from + 1, problems };
}

async function resume(whole: string, at: number) {
  root.replaceChildren();
  const el = start();
  reopen(el, whole.slice(0, at), false);
  const marked = UNFINISHED.test(el.innerText);
  for (let i = at; i < whole.length; i += 7) { live(el, whole.slice(0, i), false); await pause(16); }
  live(el, whole, true);
  await pause(1200);

  return { marked, drawn: el.querySelectorAll("[data-sketch]").length, cards: el.querySelectorAll(".gen-card").length, unfinished: UNFINISHED.test(el.innerText) };
}

function overflow(): string[] {
  const box = root.getBoundingClientRect();

  return [...root.querySelectorAll<HTMLElement>(".gen-card, .gen-card *")].filter((el) => {
    const r = el.getBoundingClientRect();

    return r.width > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5 || (el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflow !== "visible" && !el.matches(".gen-card")));
  }).map((el) => el.className);
}

function contrast(selector: string): number {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`画面里没有 ${selector}`);
  const draw = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const mix = (layers: string[]) => {
    draw.clearRect(0, 0, 1, 1);
    for (const layer of layers) { draw.fillStyle = layer; draw.fillRect(0, 0, 1, 1); }

    return [...draw.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = (rgb: number[]) => {
    const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));

    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const back = ["white"];
  for (let at: Element | null = el, i = 1; at; at = at.parentElement, i += 1) back.splice(1, 0, getComputedStyle(at).backgroundColor);
  const [high, low] = [light(mix(back)), light(mix([...back, getComputedStyle(el).color]))].sort((a, b) => b - a);

  return (high! + 0.05) / (low! + 0.05);
}

function copied(text: string, markdown = false): string {
  root.replaceChildren();
  const el = start();
  reopen(el, text, true);
  sketchesToText(el);

  return markdown ? visibleMarkdown(el) : el.innerText;
}

const probe = {
  cuts, resume, copied, overflow, contrast,
  source: (source: AnswerSource) => { sources.set(source.id, source); },
  show: (text: string) => { root.replaceChildren(); reopen(start(), text, true); },
};

export type Probe = typeof probe;

Object.assign(window, { probe });
