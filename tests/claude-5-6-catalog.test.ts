import { expect, it } from "vitest";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogLabel,
  catalogSpeedTiers,
  catalogVision,
  compactComposerModelLabel,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { clampEffortToModel, resolvedEffort } from "../src/renderer/src/effort.js";
import { reviewedModels } from "../src/shared/paidModels.js";

it.each([
  ["claude-opus-5-6", "Claude Opus 5.6", "medium"],
  ["claude-sonnet-5-6", "Claude Sonnet 5.6", "medium"],
  ["claude-fable-5-2", "Claude Fable 5.2", "high"],
])("offers %s with Core's limits and efforts, and what paid jobs count with is the same", (model, label, effort) => {
  const row = modelsForProvider("anthropic").find(entry => entry.model === model);
  expect(row).toMatchObject({ label, maxOutputTokens: 64_000, maxOutputTokensUpperLimit: 128_000 });
  expect(catalogLabel(model, "anthropic")).toBe(label);
  expect(compactComposerModelLabel("anthropic", model)).toBe(label.toLowerCase());
  expect(catalogContextWindow(model, "anthropic")).toBe(1_000_000);
  expect(catalogVision(model, "anthropic")).toBe(true);
  expect(catalogEfforts(model, "anthropic")?.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(catalogDefaultEffort(model, "anthropic")).toBe(effort);
  expect(clampEffortToModel(model, null, "anthropic")).toBe(effort);
  expect(resolvedEffort(model, "max", "anthropic")).toBe("max");
  // The Claude API has no fast mode for the two of 5.6, and Core does not ask for Fable's.
  expect(catalogSpeedTiers(model, "anthropic")).toEqual([]);
  expect(reviewedModels.anthropic.find(entry => entry.id === model)).toMatchObject({
    name: label, context: row?.contextWindow, output: row?.maxOutputTokensUpperLimit, efforts: row?.efforts, effort,
  });
});

it("keeps Opus 5.5 where nobody chose a model: the first row is what the app takes then", () => {
  expect(modelsForProvider("anthropic")[0]?.model).toBe("claude-opus-5-5");
});
