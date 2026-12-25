import { describe, expect, it } from "vitest";
import { catalogContextWindow, catalogDefaultEffort, catalogLabel, catalogVision, modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { clampEffortToModel, effortLevelsFor } from "../src/renderer/src/effort.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import { coreModels } from "./helpers/core-model-list.js";

describe("GPT-6.1 Sol reviewed routes", () => {
  it.each(["openai", "openrouter"])("exposes the verified %s contract and preserves picker order", provider => {
    const model = provider === "openai" ? "gpt-6.1-sol" : "openai/gpt-6.1-sol";
    const old = provider === "openai" ? "gpt-6-sol" : "openai/gpt-6-sol";
    const rows = modelsForProvider(provider);
    expect(rows.filter(row => row.model === model)).toHaveLength(1);
    expect(rows.findIndex(row => row.model === model)).toBeLessThan(rows.findIndex(row => row.model === old));
    expect(rows[0]?.model).toBe(provider === "openai" ? "gpt-6.2-astra" : "x-ai/grok-4.5");
    expect(catalogLabel(model, provider)).toBe(provider === "openai" ? "GPT-6.1 Sol" : "OpenAI: GPT-6.1 Sol");
    expect(catalogContextWindow(model, provider)).toBe(1_050_000);
    expect(catalogVision(model, provider)).toBe(true);
    expect(rows.find(row => row.model === model)?.maxOutputTokens).toBe(128_000);
    expect(effortLevelsFor(model, provider).map(level => level.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(catalogDefaultEffort(model, provider)).toBe("medium");
    expect(clampEffortToModel(model, null, provider)).toBe("medium");
    expect(clampEffortToModel(model, "none", provider)).toBe("low");
    expect(clampEffortToModel(model, "minimal", provider)).toBe("low");
    expect(effortLevelsFor(model, "unknown")).toEqual([]);
    expect(effortLevelsFor(`${model}-unverified`, provider)).toEqual([]);
  });

  it("draws the OpenRouter row from the reviewed Core metadata, now that the pin includes it", () => {
    expect(modelsForProvider("openrouter").find(row => row.model === "openai/gpt-6.1-sol"))
      .toEqual(REVIEWED_MODEL_METADATA.openrouter["openai/gpt-6.1-sol"]);
    expect(modelsForProvider("openai").find(row => row.model === "gpt-6.1-sol"))
      .toMatchObject(REVIEWED_MODEL_METADATA.openai["gpt-6.1-sol"]);
  });

  it("offers the verified subscription route without inventing Copilot availability", () => {
    expect(modelsForProvider("openai", { chatgptOnly: true }).some(row => row.model === "gpt-6.1-sol")).toBe(true);
    expect(modelsForProvider("github").some(row => row.model === "gpt-6.1-sol")).toBe(coreModels("github").includes("gpt-6.1-sol"));
    expect(modelsForProvider("openai").find(row => row.model === "gpt-6.1-sol")?.speedTiers).toEqual(["fast"]);
    expect(modelsForProvider("openrouter").find(row => row.model === "openai/gpt-6.1-sol")?.speedTiers).toBeUndefined();
  });

  it("keeps account discovery authoritative and preserves the new model label", () => {
    const curated = modelsForProvider("openai").map(row => ({ id: row.model, label: row.label }));
    expect(modelsForPicker({ providerId: "openai", curated, discovered: ["gpt-6.1-sol"], discoveryCurrent: true }))
      .toEqual([{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }]);
    expect(modelsForPicker({ providerId: "openai", curated, discovered: ["gpt-6-sol"], discoveryCurrent: true })
      .some(row => row.id === "gpt-6.1-sol")).toBe(false);
  });
});
