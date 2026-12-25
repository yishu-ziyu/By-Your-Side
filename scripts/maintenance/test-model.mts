import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Api, Credential, InMemoryCredentialStore as CredentialStore, Model } from "@earendil-works/pi-ai";
import type { builtinModels as BuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { REPO } from "../acceptance/real-path/harness.mts";
import { DEFAULT_TEST_MODEL, loadModelPlan } from "../acceptance/real-path/inproc-config.mts";
import { unlistedModel } from "../../shared/model-capabilities.js";

export async function loadTestModel(modelName = DEFAULT_TEST_MODEL) {
  const PI = join(REPO, "node_modules/@earendil-works/pi-ai/dist");
  const { InMemoryCredentialStore } = await import(pathToFileURL(join(PI, "index.js")).href) as { InMemoryCredentialStore: typeof CredentialStore };
  const { builtinModels } = await import(pathToFileURL(join(PI, "providers/all.js")).href) as { builtinModels: typeof BuiltinModels };
  const plan = await loadModelPlan(modelName);
  if (plan.credential.type === "oauth") plan.credential.refresh = "";
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(plan.providerId, async () => plan.credential as unknown as Credential);
  const models = builtinModels({ credentials });
  const model: Model<Api> | undefined = models.getModel(plan.providerId, plan.modelId) ?? unlistedModel(plan.providerId, plan.modelId, models.getModels(plan.providerId));
  if (!model) throw new Error(`pi-ai 目录里没有 ${modelName}`);

  return { models, model };
}
