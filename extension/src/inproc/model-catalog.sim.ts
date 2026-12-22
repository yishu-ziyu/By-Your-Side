import assert from "node:assert/strict";
import { test } from "node:test";
import { customCatalogListing, fetchCustomCatalog, readCustomCatalog } from "./shared.js";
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
