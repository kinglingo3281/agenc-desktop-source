import { describe, expect, it } from "vitest";
import { effortLevelsFor, clampEffortToModel } from "../src/renderer/src/effort.js";
import {
  modelsForProvider,
  catalogContextWindow,
  catalogLabel,
  catalogVision,
} from "../src/renderer/src/modelCatalog.js";
import { OPENAI_REASONING_MODELS } from "../src/shared/openaiReasoningModels.js";

describe("OpenAI reasoning catalog", () => {
  it.each(OPENAI_REASONING_MODELS)("$model exposes only its verified tiers", ({ model, efforts }) => {
    expect(effortLevelsFor(model, "openai").map(level => level.value)).toEqual(efforts);
    expect(modelsForProvider("openai", { chatgptOnly: true }).filter(row => row.model === model)).toHaveLength(1);
    for (const effort of efforts) expect(clampEffortToModel(model, effort, "openai")).toBeNull();
    // Minimal lands on the nearest rung at or below it: None where offered.
    expect(clampEffortToModel(model, "minimal", "openai")).toBe(efforts[0] === "none" ? "none" : "low");
    expect(effortLevelsFor(model, "unverified-provider")).toEqual([]);
  });
  it("keeps Astra's name and does not invent effort for unknown variants", () => {
    // Core's OpenAI default leads, for a ChatGPT sign-in too.
    expect(modelsForProvider("openai", { chatgptOnly: true })[0]?.model).toBe("gpt-6.2-astra");
    expect(catalogLabel("gpt-6-astra", "openai")).toBe("GPT-6 Astra");
    expect(effortLevelsFor("gpt-6-astra-unverified", "openai")).toEqual([]);
    expect(effortLevelsFor("gpt-5.4", "openai").map(row => row.value)).toEqual(["none", "low", "medium", "high", "xhigh"]);
    // Astra takes no none.
    expect(effortLevelsFor("gpt-6-astra", "openai").map(row => row.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(clampEffortToModel("gpt-6-astra", "none", "openai")).toBe("low");
  });
  // developers.openai.com/api/docs/models/gpt-6-sol and /gpt-6-luna (2026-09-22).
  it("lists the reasoning rows in Core's default order with the documented window and tiers", () => {
    const openai = modelsForProvider("openai").map(row => row.model);
    expect(openai.slice(0, 11)).toEqual([
      "gpt-6.2-astra", "gpt-6.3-astra", "gpt-6-astra", "gpt-5.6-sol", "gpt-6.2-sol", "gpt-6.1-sol",
      "gpt-6.1-terra", "gpt-6-sol", "gpt-5.6-terra", "gpt-6-luna", "gpt-5.6-luna",
    ]);
    for (const [model, label] of [["gpt-6.3-astra", "GPT-6.3 Astra"], ["gpt-6.2-astra", "GPT-6.2 Astra"], ["gpt-6.2-sol", "GPT-6.2 Sol"], ["gpt-6.1-terra", "GPT-6.1 Terra"]] as const) {
      expect(catalogLabel(model, "openai")).toBe(label);
      expect(catalogContextWindow(model, "openai")).toBe(1_050_000);
      expect(catalogVision(model, "openai")).toBe(true);
    }
    expect(modelsForProvider("openai", { chatgptOnly: true }).map(row => row.model))
      .toEqual(expect.arrayContaining(["gpt-6-sol", "gpt-6-luna"]));
    for (const [model, label] of [["gpt-6-sol", "GPT-6 Sol"], ["gpt-6-luna", "GPT-6 Luna"]] as const) {
      expect(catalogLabel(model, "openai")).toBe(label);
      expect(catalogContextWindow(model, "openai")).toBe(1_050_000);
      expect(catalogVision(model, "openai")).toBe(true);
      // The API takes none as well, and Core sends it on the wire for these
      // two models, so None is a real rung on their dial.
      expect(effortLevelsFor(model, "openai").map(row => row.value)).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
      expect(clampEffortToModel(model, "none", "openai")).toBeNull();
      expect(effortLevelsFor(`${model}-unverified`, "openai")).toEqual([]);
    }
  });
});
