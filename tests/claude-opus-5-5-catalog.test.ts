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

it("leads the Anthropic catalog with Claude Opus 5.5 in Core's order", () => {
  expect(modelsForProvider("anthropic").map((row) => row.model)).toEqual([
    "claude-opus-5-5",
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-fable-5-2",
    "claude-sonnet-5-5",
    "claude-fable-5-1",
    "claude-haiku-5-5",
    "claude-haiku-4-5-20251001",
    "claude-sonnet-5",
    "claude-fable-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
  ]);
  expect(catalogLabel("claude-opus-5-5", "anthropic")).toBe("Claude Opus 5.5");
  expect(compactComposerModelLabel("anthropic", "claude-opus-5-5")).toBe("claude opus 5.5");
  expect(catalogContextWindow("claude-opus-5-5", "anthropic")).toBe(1_000_000);
  expect(catalogVision("claude-opus-5-5", "anthropic")).toBe(true);
  expect(catalogEfforts("claude-opus-5-5", "anthropic")?.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(catalogSpeedTiers("claude-opus-5-5", "anthropic")).toEqual(["fast"]);
});

it("pins medium, the Opus 5.5 API default, when no effort is stored", () => {
  expect(catalogDefaultEffort("claude-opus-5-5", "anthropic")).toBe("medium");
  expect(clampEffortToModel("claude-opus-5-5", null, "anthropic")).toBe("medium");
  expect(resolvedEffort("claude-opus-5-5", null, "anthropic")).toBe("medium");
  expect(resolvedEffort("claude-opus-5-5", "xhigh", "anthropic")).toBe("xhigh");
  // Other current Opus rows preserve Anthropic's high default.
  expect(clampEffortToModel("claude-opus-5", null, "anthropic")).toBe("high");
});
