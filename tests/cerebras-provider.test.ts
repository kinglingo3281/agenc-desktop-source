import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";

import { PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  CEREBRAS_API_BASE_URL,
  CEREBRAS_API_KEY_ENV,
  CEREBRAS_CHAT_MODELS,
  CEREBRAS_DEFAULT_MODEL,
  CEREBRAS_GEMMA_REASONING_EFFORTS,
  CEREBRAS_GPT_OSS_REASONING_EFFORTS,
  CEREBRAS_PROVIDER_ID,
  CEREBRAS_QWEN_REASONING_EFFORTS,
} from "../src/shared/cerebrasProvider.js";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogLabel,
  catalogVision,
  isModelUnavailable,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { providerMeta } from "../src/renderer/src/providerCatalog.js";
import {
  clampEffortToModel,
  effortLevelsFor,
} from "../src/renderer/src/effort.js";

const devMock = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);
describe("Cerebras provider", () => {
  it("is a featured native cloud provider with a pinned endpoint and key", () => {
    expect(providerMeta(CEREBRAS_PROVIDER_ID)).toMatchObject({
      id: "cerebras",
      name: "Cerebras",
      kind: "cloud",
      featured: true,
      envVar: CEREBRAS_API_KEY_ENV,
      listModelsUrl: CEREBRAS_API_BASE_URL,
    });
    expect(CEREBRAS_API_KEY_ENV).toBe("CEREBRAS_API_KEY");
    expect(CEREBRAS_API_BASE_URL).toBe("https://api.cerebras.ai/v1");
    expect(
      resolveProviderModelDiscoveryTarget(
        CEREBRAS_PROVIDER_ID,
        CEREBRAS_API_BASE_URL,
        CEREBRAS_API_KEY_ENV,
      ),
    ).toEqual({
      provider: CEREBRAS_PROVIDER_ID,
      baseUrl: CEREBRAS_API_BASE_URL,
      authEnvVar: CEREBRAS_API_KEY_ENV,
    });
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        CEREBRAS_PROVIDER_ID,
        "https://attacker.invalid/v1",
        CEREBRAS_API_KEY_ENV,
      ),
    ).toThrow("endpoint is not allowed");
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        CEREBRAS_PROVIDER_ID,
        CEREBRAS_API_BASE_URL,
        "OTHER_API_KEY",
      ),
    ).toThrow("credential is not allowed");
  });

  it("mirrors the public model capabilities without overstating them", () => {
    const models = modelsForProvider(CEREBRAS_PROVIDER_ID);
    expect(models.map((entry) => entry.model).sort()).toEqual(coreModels(CEREBRAS_PROVIDER_ID));
    expect(models.map((entry) => entry.model)).toEqual(
      expect.arrayContaining(CEREBRAS_CHAT_MODELS.map((entry) => entry.model)),
    );
    expect(models[0]?.model).toBe(CEREBRAS_DEFAULT_MODEL);
    expect(CEREBRAS_CHAT_MODELS).toMatchObject([
      {
        model: "gpt-oss-120b",
        contextWindow: 131_072,
        vision: false,
        tools: true,
        parallelToolCalls: false,
      },
      {
        model: "qwen-3.8-27b",
        contextWindow: 65_536,
        vision: true,
        tools: true,
        parallelToolCalls: true,
      },
    ]);
    expect(models.some(entry => entry.model === "gemma-4-31b")).toBe(false);
    expect(catalogVision("gemma-4-31b", CEREBRAS_PROVIDER_ID)).toBe(true);
    expect(catalogVision("gemma-4-31b", "openai")).toBeNull();
    // A dedicated id that collides with another provider never inherits that
    // provider's capabilities when Cerebras did not catalog it.
    expect(catalogEfforts("gpt-5.6-sol", CEREBRAS_PROVIDER_ID)).toBeNull();
    expect(catalogDefaultEffort("gpt-5.6-sol", CEREBRAS_PROVIDER_ID)).toBeNull();
    expect(catalogLabel("gpt-5.6-sol", CEREBRAS_PROVIDER_ID)).toBeNull();
    expect(catalogContextWindow("gpt-5.6-sol", CEREBRAS_PROVIDER_ID)).toBeNull();
    expect(isModelUnavailable("grok-composer-2.5-fast", CEREBRAS_PROVIDER_ID)).toBe(
      false,
    );
  });

  it("exposes the documented reasoning efforts and preserves API defaults", () => {
    expect(
      catalogEfforts("gpt-oss-120b", CEREBRAS_PROVIDER_ID)?.levels,
    ).toEqual(CEREBRAS_GPT_OSS_REASONING_EFFORTS);
    expect(catalogDefaultEffort("gpt-oss-120b", CEREBRAS_PROVIDER_ID)).toBe(
      "medium",
    );
    expect(
      catalogEfforts("gemma-4-31b", CEREBRAS_PROVIDER_ID)?.levels,
    ).toEqual(CEREBRAS_GEMMA_REASONING_EFFORTS);
    expect(catalogDefaultEffort("gemma-4-31b", CEREBRAS_PROVIDER_ID)).toBe(
      "none",
    );
    expect(
      effortLevelsFor("gemma-4-31b", CEREBRAS_PROVIDER_ID).map(
        (entry) => entry.value,
      ),
    ).toEqual(["none", "low", "medium", "high"]);
    expect(
      clampEffortToModel("gemma-4-31b", null, CEREBRAS_PROVIDER_ID),
    ).toBe("none");
    expect(
      catalogEfforts("qwen-3.8-27b", CEREBRAS_PROVIDER_ID)?.levels,
    ).toEqual(CEREBRAS_QWEN_REASONING_EFFORTS);
    expect(catalogDefaultEffort("qwen-3.8-27b", CEREBRAS_PROVIDER_ID)).toBe(
      "high",
    );
    expect(
      effortLevelsFor("qwen-3.8-27b", CEREBRAS_PROVIDER_ID).map(
        (entry) => entry.value,
      ),
    ).toEqual(["none", "low", "medium", "high"]);
    expect(
      clampEffortToModel("qwen-3.8-27b", null, CEREBRAS_PROVIDER_ID),
    ).toBe("high");
  });

  it("keeps Cerebras available in preview and scrubs its secret from auth", () => {
    expect(devMock).toContain("provider: CEREBRAS_PROVIDER_ID");
    expect(devMock).toContain("keyEnvVar: CEREBRAS_API_KEY_ENV");
    expect(devMock).toContain("CEREBRAS_CHAT_MODELS.map");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(CEREBRAS_API_KEY_ENV);
  });
});
