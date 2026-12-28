import type { ModelPort } from "@sideagent/agent/browser-core";
import { thinkingProfile } from "../../../shared/model-capabilities.js";
import type { InprocModelConfig } from "./shared.js";
import type { ModelRuntime } from "./model-runtime.js";
import { isPanelUrl } from "../shared/panel-url.js";
import {
  THOUGHT_INSTRUCTION,
  THOUGHT_PORT,
  headingOf,
  parseThought,
  controlsFromHeader,
  validInput,
  type ThoughtEvent,
  type IntentInput,
} from "../shared/thought.js";

export function acceptThoughtPort(
  port: chrome.runtime.Port,
  runtime: ModelRuntime,
  selected: () => InprocModelConfig | null,
  models: () => ModelPort | null,
): boolean {
  if (port.name !== THOUGHT_PORT) return false;
  if (port.sender?.id !== chrome.runtime.id || !isPanelUrl(port.sender.url)) {
    port.disconnect();
    return true;
  }
  let job: AbortController | undefined;
  const post = (msg: ThoughtEvent) => {
    try {
      port.postMessage(msg);
    } catch {}
  };
  async function run(input: IntentInput) {
    if (job) job.abort();
    const controller = new AbortController();
    job = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35000)]);
    const modelPort = models(),
      config = selected();
    if (!modelPort || !config) {
      post({ kind: "error", reason: "unavailable" });
      return;
    }
    try {
      const model = runtime.resolveModel(config);
      const [level] = thinkingProfile(model).levels;
      post({ kind: "start", model: model.id });
      // WHY: 每一份草稿只发给本次连接的主模型，没有工具调用、对话历史或备用模型重放。
      const stream = modelPort.streamSimple(
        model,
        {
          systemPrompt: THOUGHT_INSTRUCTION,
          messages: [{ role: "user", content: JSON.stringify(input), timestamp: Date.now() }],
        },
        { signal, maxTokens: 3200, sessionId: crypto.randomUUID(), ...(level === "off" ? {} : { reasoning: level }) },
      );
      let raw = "",
        title = "";
      for await (const event of stream) {
        if (signal.aborted) break;
        if (event.type !== "text_delta") continue;
        raw += event.delta;
        if (!title && raw.includes("\n")) {
          title = headingOf(raw);
          if (title) post({ kind: "title", text: title });
        }
      }
      if (controller.signal.aborted) return;
      if (signal.aborted) {
        post({ kind: "error", reason: "timeout" });
        return;
      }
      const reply = await stream.result();
      if (controller.signal.aborted) return;
      if (reply.stopReason === "error" || reply.stopReason === "aborted") {
        post({ kind: "error", reason: "model" });
        return;
      }
      try {
        const spec = parseThought(raw, input);
        post(spec ? { kind: "ready", spec } : { kind: "empty" });
      } catch {
        const spec = controlsFromHeader(raw, input);
        post(spec ? { kind: "ready", spec } : { kind: "error", reason: "invalid" });
      }
    } catch {
      if (!controller.signal.aborted) post({ kind: "error", reason: signal.aborted ? "timeout" : "model" });
    } finally {
      if (job === controller) job = undefined;
    }
  }
  port.onMessage.addListener((request: unknown) => {
    if (!request || typeof request !== "object" || !("kind" in request)) return;
    if (request.kind === "stop") {
      job?.abort();
      return;
    }
    if (request.kind !== "generate" || !("input" in request) || !validInput(request.input)) {
      post({ kind: "error", reason: "invalid" });
      return;
    }
    void run(request.input);
  });
  port.onDisconnect.addListener(() => job?.abort());
  return true;
}
