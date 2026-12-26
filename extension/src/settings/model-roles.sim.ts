import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import { withMeasuredCapability } from "../../../shared/model-capabilities.js";
import type { InprocModelConfig } from "../inproc/shared.js";
import { backupOptionMeta, classifyFastModel, describeBackupRole, describeFastRole, describeMainRole, fastOptionMeta } from "./model-roles.js";

function makeModel(provider: string, id: string, extra: Partial<Model<Api>> = {}): Model<Api> {
  return withMeasuredCapability({
    id,
    name: id,
    api: "openai-completions",
    provider,
    baseUrl: "https://example.invalid/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 16_384,
    ...extra,
  });
}

const MODELS = new Map<string, Model<Api>>([
  ["inception/mercury-3", makeModel("inception", "mercury-3")],
  ["stepfun/step-3.7-flash", makeModel("stepfun", "step-3.7-flash")],
  ["stepfun/step-5", makeModel("stepfun", "step-5")],
  ["openai-codex/gpt-6-luna", makeModel("openai-codex", "gpt-6-luna")],
  ["kimi-coding/k3.2-flash", makeModel("kimi-coding", "k3.2-flash")],
  ["kimi-coding/k3.1-pro", makeModel("kimi-coding", "k3.1-pro", { reasoning: true, input: ["text", "image"] })],
  ["opendesign/deepseek-v4.1-flash-1214", makeModel("opendesign", "deepseek-v4.1-flash-1214", {
    reasoning: true,
    input: ["text", "image"],
    thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" },
  })],
  ["deepseek/deepseek-flash", makeModel("deepseek", "deepseek-flash", { reasoning: false, input: ["text"] })],
]);

function resolve(config: InprocModelConfig): Model<Api> | null {
  return MODELS.get(`${config.provider}/${config.modelId}`) ?? null;
}

describe("settings model roles", () => {
  it("distinguishes genuinely fast models from forced-thinking models", () => {
    assert.equal(classifyFastModel(resolve({ provider: "inception", modelId: "mercury-3" })!), "fast");
    assert.equal(classifyFastModel(resolve({ provider: "stepfun", modelId: "step-3.7-flash" })!), "fast");
    assert.equal(classifyFastModel(resolve({ provider: "openai-codex", modelId: "gpt-6-luna" })!), "fast");
    assert.equal(classifyFastModel(resolve({ provider: "deepseek", modelId: "deepseek-flash" })!), "fast");
    assert.equal(classifyFastModel(resolve({ provider: "kimi-coding", modelId: "k3.2-flash" })!), "slow");
    assert.equal(classifyFastModel(resolve({ provider: "stepfun", modelId: "step-5" })!), "slow");
    assert.equal(classifyFastModel(resolve({ provider: "opendesign", modelId: "deepseek-v4.1-flash-1214" })!), "slow");
  });

  it("warns on single-concurrency clash and explains image fallback when pairing Kimi with Mercury 3", () => {
    const kimi: InprocModelConfig = { provider: "kimi-coding", modelId: "k3.2-flash" };
    const mercury: InprocModelConfig = { provider: "inception", modelId: "mercury-3" };

    const clashHint = describeFastRole(kimi, null, resolve);
    assert.equal(clashHint.tone, "warn");
    assert.match(clashHint.text, /单通道/);

    const fastHint = describeFastRole(kimi, mercury, resolve);
    assert.equal(fastHint.tone, undefined);
    assert.match(fastHint.text, /看图会自动切回主模型/);
  });

  it("warns when a forced-thinking model is explicitly assigned to the fast role", () => {
    const luna: InprocModelConfig = { provider: "openai-codex", modelId: "gpt-6-luna" };
    const slowPick: InprocModelConfig = { provider: "opendesign", modelId: "deepseek-v4.1-flash-1214" };

    const hint = describeFastRole(luna, slowPick, resolve);
    assert.equal(hint.tone, "warn");
    assert.match(hint.text, /先思考/);
  });

  it("ranks fast cross-provider models ahead of slow or single-concurrency options", () => {
    const kimi: InprocModelConfig = { provider: "kimi-coding", modelId: "k3.2-flash" };
    const mercury: InprocModelConfig = { provider: "inception", modelId: "mercury-3" };
    const step5: InprocModelConfig = { provider: "stepfun", modelId: "step-5" };

    const fastMeta = fastOptionMeta(resolve(mercury), mercury, kimi);
    const slowMeta = fastOptionMeta(resolve(step5), step5, kimi);
    const clashMeta = fastOptionMeta(resolve(kimi), kimi, kimi);

    assert.equal(fastMeta.priority, 0);
    assert.equal(fastMeta.badge?.text, "快");
    assert.equal(slowMeta.priority, 2);
    assert.equal(slowMeta.badge?.text, "需思考");
    assert.equal(clashMeta.priority, 3);
    assert.equal(clashMeta.badge?.text, "单并发");
  });

  it("warns when backup shares the same provider or cannot read images", () => {
    const kimi: InprocModelConfig = { provider: "kimi-coding", modelId: "k3.2-flash" };
    const kimiAlt: InprocModelConfig = { provider: "kimi-coding", modelId: "k3.1-pro" };
    const deepseek: InprocModelConfig = { provider: "opendesign", modelId: "deepseek-v4.1-flash-1214" };
    const mercury: InprocModelConfig = { provider: "inception", modelId: "mercury-3" };

    const sameProvider = describeBackupRole(kimi, kimiAlt, resolve);
    assert.equal(sameProvider.tone, "warn");
    assert.match(sameProvider.text, /同一家服务商/);

    const noVision = describeBackupRole(kimi, mercury, resolve);
    assert.equal(noVision.tone, "warn");
    assert.match(noVision.text, /不能看图/);

    const solidBackup = describeBackupRole(kimi, deepseek, resolve);
    assert.equal(solidBackup.tone, undefined);
    assert.equal(backupOptionMeta(deepseek, resolve(deepseek), kimi, resolve(kimi)).priority, 0);
    assert.equal(backupOptionMeta(kimiAlt, resolve(kimiAlt), kimi, resolve(kimi)).priority, 2);
  });

  it("warns when main model cannot read images and stays plain when it can", () => {
    const mercury: InprocModelConfig = { provider: "inception", modelId: "mercury-3" };
    const kimi: InprocModelConfig = { provider: "kimi-coding", modelId: "k3.2-flash" };

    assert.equal(describeMainRole(mercury, true, resolve(mercury)).tone, "warn");
    assert.equal(describeMainRole(kimi, true, resolve(kimi)).tone, undefined);
    assert.equal(describeMainRole(null, false, null).tone, undefined);
  });
});
