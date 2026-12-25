/** GitHub Copilot's rows are Core's list of the ids it accepts. Core says nothing else about them, so the rows claim nothing. */
import { describe, expect, it } from "vitest";
import { catalogContextWindow, catalogModel, formatModelName, modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { coreDefault, coreModels } from "./helpers/core-model-list.js";

describe("GitHub Copilot rows", () => {
  it("offers every model Core accepts, Core's default first", () => {
    const offered = modelsForProvider("github").map((row) => row.model);
    expect([...offered].sort()).toEqual(coreModels("github"));
    expect(offered[0]).toBe(coreDefault("github"));
  });

  it("claims no window, price or effort that Core does not know", () => {
    for (const { model } of modelsForProvider("github")) {
      expect(catalogContextWindow(model, "github"), model).toBeNull();
      expect(catalogModel(model, "github"), model).toMatchObject({ listedOnly: true, efforts: [] });
    }
  });

  it("names a model by the catalog's rule, never by its id", () => {
    expect(["gpt-5.4-mini", "gpt-5.3-codex", "claude-opus-5.5", "gemini-3.7-flash", "mai-code-1.1-flash", "kimi-k3", "openai/gpt-5.9"].map(formatModelName))
      .toEqual(["GPT-5.4 Mini", "GPT-5.3 Codex", "Claude Opus 5.5", "Gemini 3.7 Flash", "MAI Code 1.1 Flash", "Kimi K3", "OpenAI GPT-5.9"]);
    for (const row of modelsForProvider("github")) expect(row.label, row.model).not.toBe(row.model);
  });
});
