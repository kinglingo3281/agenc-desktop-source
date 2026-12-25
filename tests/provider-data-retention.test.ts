import { describe, expect, it } from "vitest";

import {
  PROVIDER_CATALOG,
  providerDataRetention,
  zeroDataRetentionConfigKey,
} from "../src/renderer/src/providerCatalog.js";
import { retentionStateText, retentionSwitchLabel } from "../src/renderer/src/components/ProviderRetentionLine.js";

describe("provider zero data retention facts", () => {
  it("states a retention policy for every provider on the cards", () => {
    for (const meta of PROVIDER_CATALOG) {
      const retention = providerDataRetention(meta.id);
      expect(retention, meta.id).toBeDefined();
      expect(retention?.note.length ?? 0, meta.id).toBeGreaterThan(20);
      expect(retention?.note, meta.id).not.toContain("\u2014");
    }
  });

  it("offers a switch only where the API takes zero data retention per request", () => {
    const toggles = PROVIDER_CATALOG.filter((meta) => providerDataRetention(meta.id)?.kind === "toggle").map((meta) => meta.id);
    expect(toggles).toEqual(["openrouter"]);
    expect(zeroDataRetentionConfigKey("openrouter")).toBe("providers.openrouter.zero_data_retention");
    for (const id of ["openai", "anthropic", "grok", "gemini", "groq", "mistral", "deepseek", "cerebras", "ollama-cloud", "ollama"]) {
      expect(zeroDataRetentionConfigKey(id)).toBeNull();
    }
  });

  it("classifies the documented policies", () => {
    expect(providerDataRetention("cerebras")?.kind).toBe("always");
    expect(providerDataRetention("ollama-cloud")?.kind).toBe("always");
    expect(providerDataRetention("agenc")).toBeUndefined();
    for (const id of ["openai", "anthropic", "grok", "gemini", "groq", "mistral"]) {
      expect(providerDataRetention(id)?.kind, id).toBe("account");
      expect(providerDataRetention(id)?.url, id).toMatch(/^https:\/\//u);
    }
    expect(providerDataRetention("deepseek")?.kind).toBe("none");
    expect(providerDataRetention("ollama")?.kind).toBe("local");
  });

  it("states Core's retention facts for Venice and abliteration.ai (llm/registry/provider-retention.ts)", () => {
    // Core: venice is per-model, abliteration keeps nothing.
    expect(providerDataRetention("venice")).toEqual({
      kind: "model",
      note: "Venice keeps nothing for its private models. Anonymized models run on third-party hosts.",
      url: "https://docs.venice.ai/overview/privacy",
    });
    expect(providerDataRetention("abliteration")).toEqual({
      kind: "always",
      note: "abliteration.ai processes prompts in memory and never stores them.",
      url: "https://abliteration.ai/data-handling",
    });
    expect(zeroDataRetentionConfigKey("venice")).toBeNull();
    expect(zeroDataRetentionConfigKey("abliteration")).toBeNull();
  });
});

describe("provider zero data retention row", () => {
  it("shows a switch only for OpenRouter and words everywhere else", () => {
    for (const meta of PROVIDER_CATALOG) {
      const retention = providerDataRetention(meta.id);
      if (retention === undefined || retention.kind === "local") continue;
      const text = retentionStateText(retention);
      if (retention.kind === "toggle") {
        expect(text, meta.id).toBe("");
      } else {
        expect(text.length, meta.id).toBeGreaterThan(0);
        expect(text, meta.id).not.toMatch(/switch|toggle/iu);
      }
    }
    expect(retentionStateText({ kind: "always" })).toBe("always on");
    expect(retentionStateText({ kind: "account" })).toBe("set on the provider's console");
    expect(retentionStateText({ kind: "none" })).toBe("not offered");
    expect(retentionStateText({ kind: "model" })).toBe("depends on the model");
    expect(retentionSwitchLabel("DeepSeek", { kind: "none" })).toContain("not offered");
    expect(retentionSwitchLabel("Venice AI", { kind: "model" })).toBe(
      "Zero data retention for Venice AI: depends on the model, the provider keeps nothing for some models only");
  });
});
