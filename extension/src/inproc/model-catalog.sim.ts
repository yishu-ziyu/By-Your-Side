import assert from "node:assert/strict";
import { test } from "node:test";
import { customCatalogListing, fetchCustomCatalog, OPENDESIGN_BASE_URL, OPENDESIGN_EFFORT, readCustomCatalog, resolveOpenDesignListings } from "./shared.js";
import { displayName, providerLabel } from "../sidepanel/models.js";

test("readCustomCatalog preserves friendly name and reasoning flag while supporting legacy entries", () => {
  const parsed = readCustomCatalog({
    baseUrl: "http://127.0.0.1:3425/v1",
    models: [
      { id: "qoder-cn/jmodel", name: "Step-5 · Qoder CN", contextWindow: 1_000_000, images: true, reasoning: true, thinking: ["low", "high"] },
      { id: "legacy-model", images: true },
    ],
  });

  assert.ok(parsed);
  assert.equal(parsed.models.length, 2);
  assert.equal(parsed.models[0]?.name, "Step-5 · Qoder CN");
  assert.equal(parsed.models[0]?.reasoning, true);
  assert.equal(parsed.models[1]?.id, "legacy-model");
  assert.equal(parsed.models[1]?.images, true);
  assert.equal(parsed.models[1]?.name, undefined);
});

test("fetchCustomCatalog normalizes trailing slash and parses magpie_label and reasoning flag", async () => {
  const originalFetch = globalThis.fetch;
  let seenUrl = "";
  globalThis.fetch = (async (input: string | URL | Request) => {
    seenUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(JSON.stringify({
      data: [
        {
          id: "qoder-cn/jmodel",
          display_name: "Step-5",
          magpie_label: "Step-5 · Qoder CN",
          context_length: 1_000_000,
          modalities: { input: ["text", "image"] },
          reasoning: true,
          reasoning_levels: ["low", "medium", "high"],
        },
        {
          id: "trae-cn/mimo-v2.6-pro-max",
          display_name: "MiMo-V2.6-Pro (Max)",
          magpie_label: "MiMo-V2.6-Pro (Max) · Trae CN",
          context_window: 981_504,
          modalities: { input: ["text", "image"] },
          reasoning: true,
          reasoning_levels: [],
        },
        {
          id: "plain/model",
          display_name: "plain/model",
        },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    const catalog = await fetchCustomCatalog("http://127.0.0.1:3425/v1/", "");
    assert.equal(seenUrl, "http://127.0.0.1:3425/v1/models");
    assert.equal(catalog.baseUrl, "http://127.0.0.1:3425/v1/");
    assert.equal(catalog.models.length, 3);
    assert.equal(catalog.models[0]?.name, "Step-5 · Qoder CN");
    assert.equal(catalog.models[0]?.images, true);
    assert.equal(catalog.models[1]?.name, "MiMo-V2.6-Pro (Max) · Trae CN");
    assert.equal(catalog.models[1]?.reasoning, true);
    assert.equal(catalog.models[2]?.name, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("customCatalogListing ignores blank names and prefers magpie_label over display_name", () => {
  const item = customCatalogListing({
    id: "opendesign/deepseek-v4.1-flash-1214",
    display_name: "DeepSeek V4.1 Flash 1214",
    magpie_label: "DeepSeek V4.1 Flash 1214 · OpenDesign",
  });
  assert.equal(item?.name, "DeepSeek V4.1 Flash 1214 · OpenDesign");

  const fallback = customCatalogListing({
    id: "custom-1",
    magpie_label: "   ",
    display_name: "Friendly Custom",
  });
  assert.equal(fallback?.name, "Friendly Custom");
});

test("sidepanel providerLabel maps stepfun to 阶跃星辰 and displayName keeps custom friendly label", () => {
  assert.equal(providerLabel("stepfun"), "阶跃星辰");
  assert.equal(displayName({ id: "custom/qoder-cn/jmodel", provider: "custom", modelId: "qoder-cn/jmodel", name: "Step-5 · Qoder CN" }), "Step-5 · Qoder CN");
});

test("customCatalogListing parses supports_reasoning, supported_parameters and architecture.input_modalities", () => {
  const kimi = customCatalogListing({
    id: "kimi-k3.2-flash",
    context_length: 1_048_000,
    supports_reasoning: true,
    supported_parameters: ["reasoning", "include_reasoning"],
    architecture: { input_modalities: ["text", "image", "video"], output_modalities: ["text"] },
    metadata: { reasoning_effort: "high" },
  });
  assert.deepEqual(kimi, {
    id: "kimi-k3.2-flash",
    contextWindow: 1_048_000,
    images: true,
    reasoning: true,
  });

  const viaParams = customCatalogListing({
    id: "deepseek-v4.1-flash-eco",
    context_length: 1_048_000,
    supported_parameters: ["reasoning"],
    architecture: { input_modalities: ["text"] },
  });
  assert.equal(viaParams?.reasoning, true);
  assert.equal(viaParams?.images, undefined);
});

test("resolveOpenDesignListings attaches verified effort levels and heals legacy stale cache", () => {
  const fallback = [
    { id: "deepseek-v4.1-flash-eco", contextWindow: 1_048_000, thinking: [...OPENDESIGN_EFFORT] },
    { id: "gpt-6-luna", contextWindow: 1_050_000, images: true, thinking: [...OPENDESIGN_EFFORT] },
  ];
  const fresh = resolveOpenDesignListings({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [
      { id: "kimi-k3.2-flash", contextWindow: 1_048_000, images: true, reasoning: true },
      { id: "claude-haiku-5.5", contextWindow: 1_000_000, images: true },
    ],
  }, fallback);
  assert.deepEqual(fresh[0]?.thinking, ["low", "high", "max"]);
  assert.equal(fresh[0]?.images, true);
  assert.equal(fresh[1]?.thinking, undefined);

  const stale = resolveOpenDesignListings({
    baseUrl: OPENDESIGN_BASE_URL,
    models: [
      { id: "deepseek-v4.1-flash-eco", contextWindow: 1_048_000 },
      { id: "gpt-6-luna", contextWindow: 1_050_000 },
    ],
  }, fallback);
  assert.deepEqual(stale[0]?.thinking, ["low", "high", "max"]);
  assert.equal(stale[1]?.images, true);
});
