/**
 * Models Core gives no tool use are not offered: an AgenC chat sends its tools on every turn. Their rows stay, so a saved
 * choice that names one is caught and a chat on one is told why (`noTools` in modelCatalog.ts).
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { catalogModel, isModelUnavailable, modelsForProvider, usableProviderDefault } from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";

const providers = JSON.parse(readFileSync(new URL("fixtures/core-model-list.json", import.meta.url), "utf8")).providers as
  Record<string, { models: { noTools?: string[]; listed?: string[] } }>;
const toolless = Object.entries(providers).flatMap(([provider, { models }]) => (models.noTools ?? []).map((model) => [provider, model] as const));

it("finds some in Core", () => { expect(toolless.length).toBeGreaterThan(0); });

it.each(toolless)("does not offer %s's %s, and catches a saved choice of it", (provider, model) => {
  expect(modelsForProvider(provider).some((row) => row.model === model)).toBe(false);
  expect(isModelUnavailable(model, provider)).toBe(true);
  expect(catalogModel(model, provider)?.noTools).toBe(true);
  // Neither a provider switch nor the provider's own list brings it back.
  expect(usableProviderDefault(provider, model)).toBeUndefined();
  const curated = modelsForProvider(provider).map((row) => ({ id: row.model, label: row.label }));
  expect(modelsForPicker({ providerId: provider, curated, discovered: [model, "some/new-model"], discoveryCurrent: true }).map((row) => row.id))
    .toEqual(expect.not.arrayContaining([model]));
});

it("answers for the provider asked: OpenRouter serves NVIDIA's Nemotron 3 Ultra with tools", () => {
  const model = "nvidia/nemotron-3-ultra-550b-a55b";
  expect(isModelUnavailable(model, "nvidia-nim")).toBe(true);
  expect(isModelUnavailable(model, "openrouter")).toBe(false);
  expect(modelsForProvider("openrouter").some((row) => row.model === model)).toBe(true);
});
