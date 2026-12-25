import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";

import { PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  ZAI_API_BASE_URL,
  ZAI_API_KEY_ENV,
  ZAI_CHAT_MODELS,
  ZAI_CODING_PLAN_API_BASE_URL,
  ZAI_CODING_PLAN_API_KEY_ENV,
  ZAI_CODING_PLAN_CHAT_MODELS,
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_CODING_PLAN_PROVIDER_NAME,
  ZAI_DEFAULT_MODEL,
  ZAI_DEFAULT_REASONING_EFFORT,
  ZAI_MAX_OUTPUT_TOKENS,
  ZAI_MODEL_CONTEXT_WINDOW,
  ZAI_PROVIDER_ID,
  ZAI_REASONING_EFFORTS,
  isZaiChatModelId,
  parseZaiChatModelListing,
} from "../src/shared/zaiProvider.js";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogVision,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import {
  PROVIDER_CATALOG,
  providerMeta,
} from "../src/renderer/src/providerCatalog.js";
import {
  clampEffortToModel,
  effortLevelsFor,
} from "../src/renderer/src/effort.js";

const devMock = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);
const ipc = readFileSync(new URL("../src/main/ipc.ts", import.meta.url), "utf8");

describe("Z.AI GLM providers", () => {
  it("keeps Pay-As-You-Go and Coding Plan credentials isolated", () => {
    expect(providerMeta(ZAI_PROVIDER_ID)).toMatchObject({
      id: "zai",
      name: "Z.AI",
      kind: "cloud",
      featured: true,
      envVar: ZAI_API_KEY_ENV,
    });
    expect(providerMeta(ZAI_PROVIDER_ID)).not.toHaveProperty("presetBaseUrl");
    expect(providerMeta(ZAI_PROVIDER_ID)).toMatchObject({
      listModelsUrl: ZAI_API_BASE_URL,
    });
    expect(ZAI_API_KEY_ENV).toBe("ZAI_API_KEY");
    expect(ZAI_API_BASE_URL).toBe("https://api.z.ai/api/paas/v4");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(ZAI_API_KEY_ENV);

    expect(providerMeta(ZAI_CODING_PLAN_PROVIDER_ID)).toMatchObject({
      id: "zai-coding-plan",
      name: ZAI_CODING_PLAN_PROVIDER_NAME,
      kind: "cloud",
      featured: true,
      envVar: ZAI_CODING_PLAN_API_KEY_ENV,
      listModelsUrl: ZAI_CODING_PLAN_API_BASE_URL,
    });
    expect(ZAI_CODING_PLAN_PROVIDER_NAME).toBe("Z.AI Coding Plan");
    expect(ZAI_CODING_PLAN_API_KEY_ENV).toBe("ZAI_CODING_PLAN_API_KEY");
    expect(ZAI_CODING_PLAN_API_BASE_URL).toBe(
      "https://api.z.ai/api/coding/paas/v4",
    );
    expect(ZAI_CODING_PLAN_API_KEY_ENV).not.toBe(ZAI_API_KEY_ENV);
    expect(ZAI_CODING_PLAN_API_BASE_URL).not.toBe(ZAI_API_BASE_URL);
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(ZAI_CODING_PLAN_API_KEY_ENV);

    const nativeRows = PROVIDER_CATALOG.filter(
      (entry) => entry.id === ZAI_PROVIDER_ID ||
        entry.id === ZAI_CODING_PLAN_PROVIDER_ID,
    );
    expect(nativeRows).toHaveLength(2);
    expect(nativeRows.every((entry) => entry.kind === "cloud")).toBe(true);
    expect(
      PROVIDER_CATALOG.some(
        (entry) =>
          entry.kind === "preset" &&
          (entry.name.toLowerCase().includes("z.ai") ||
            entry.presetBaseUrl?.includes("api.z.ai") === true),
      ),
    ).toBe(false);
  });

  it("pins both discovery routes to their own endpoint and secret", () => {
    expect(
      resolveProviderModelDiscoveryTarget(
        ZAI_PROVIDER_ID,
        ZAI_API_BASE_URL,
        ZAI_API_KEY_ENV,
      ),
    ).toEqual({
      provider: ZAI_PROVIDER_ID,
      baseUrl: ZAI_API_BASE_URL,
      authEnvVar: ZAI_API_KEY_ENV,
    });
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        ZAI_PROVIDER_ID,
        "https://attacker.invalid/v4",
        ZAI_API_KEY_ENV,
      ),
    ).toThrow("endpoint is not allowed");
    expect(
      resolveProviderModelDiscoveryTarget(
        ZAI_CODING_PLAN_PROVIDER_ID,
        ZAI_CODING_PLAN_API_BASE_URL,
        ZAI_CODING_PLAN_API_KEY_ENV,
      ),
    ).toEqual({
      provider: ZAI_CODING_PLAN_PROVIDER_ID,
      baseUrl: ZAI_CODING_PLAN_API_BASE_URL,
      authEnvVar: ZAI_CODING_PLAN_API_KEY_ENV,
    });
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        ZAI_PROVIDER_ID,
        ZAI_API_BASE_URL,
        ZAI_CODING_PLAN_API_KEY_ENV,
      ),
    ).toThrow("credential is not allowed");
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        ZAI_CODING_PLAN_PROVIDER_ID,
        ZAI_API_BASE_URL,
        ZAI_CODING_PLAN_API_KEY_ENV,
      ),
    ).toThrow("endpoint is not allowed");
    // Each product has Core's list for it, and neither has the other's.
    expect(modelsForProvider(ZAI_PROVIDER_ID).map((entry) => entry.model).sort()).toEqual(coreModels(ZAI_PROVIDER_ID));
    expect(ZAI_CHAT_MODELS.map((entry) => entry.model).sort()).toEqual(coreModels(ZAI_PROVIDER_ID));
    expect(ZAI_DEFAULT_MODEL).toBe("glm-5.3");
    expect(modelsForProvider(ZAI_CODING_PLAN_PROVIDER_ID).map((entry) => entry.model).sort()).toEqual(coreModels(ZAI_CODING_PLAN_PROVIDER_ID));
    expect(ZAI_CODING_PLAN_CHAT_MODELS.map((entry) => entry.model).sort()).toEqual(coreModels(ZAI_CODING_PLAN_PROVIDER_ID));
    expect(coreModels(ZAI_CODING_PLAN_PROVIDER_ID)).not.toContain("glm-5.3-flashx");
  });

  it("filters live listings to GLM chat models in stable product order", () => {
    expect(
      parseZaiChatModelListing({
        data: [
          { id: "glm-4.7" },
          { id: "glm-image" },
          { id: "cogview-4-250304" },
          { id: "glm-5.3-flash" },
          { id: "glm-ocr" },
          { id: "glm-5.3" },
          { id: "glm-4.7" },
          { id: "foreign-model" },
          null,
        ],
      }),
    ).toEqual(["glm-5.3", "glm-5.3-flash", "glm-4.7"]);
    expect(isZaiChatModelId(" GLM-5.2 ")).toBe(true);
    expect(isZaiChatModelId("glm-image")).toBe(false);
    expect(isZaiChatModelId("glm-ocr")).toBe(false);
    expect(parseZaiChatModelListing(null)).toEqual([]);
    expect(
      parseZaiChatModelListing(
        {
          data: [
            { id: "glm-5.3-flash" },
            { id: "glm-5.2" },
            { id: "glm-5.3" },
          ],
        },
        ZAI_CODING_PLAN_PROVIDER_ID,
      ),
    ).toEqual(["glm-5.3", "glm-5.3-flash"]);
  });

  it("mirrors the documented context, output, reasoning, tools, and vision", () => {
    expect(ZAI_MODEL_CONTEXT_WINDOW).toBe(1_000_000);
    expect(ZAI_MAX_OUTPUT_TOKENS).toBe(131_072);
    expect(ZAI_REASONING_EFFORTS).toEqual(["low", "high", "max"]);
    expect(ZAI_DEFAULT_REASONING_EFFORT).toBe("max");
    expect(ZAI_CHAT_MODELS.filter(entry => entry.model.startsWith("glm-5.3"))).toEqual([
      {
        model: "glm-5.3",
        label: "GLM-5.3",
        contextWindow: 1_000_000,
        maxOutputTokens: 131_072,
        efforts: ["low", "high", "max"],
        defaultEffort: "max",
        vision: false,
        tools: true,
      },
      {
        model: "glm-5.3-flash",
        label: "GLM-5.3 Flash",
        contextWindow: 1_000_000,
        maxOutputTokens: 131_072,
        efforts: ["low", "high", "max"],
        defaultEffort: "max",
        vision: true,
        tools: true,
      },
      {
        model: "glm-5.3-flashx",
        label: "GLM-5.3 FlashX",
        contextWindow: 1_000_000,
        maxOutputTokens: 131_072,
        efforts: ["low", "high", "max"],
        defaultEffort: "max",
        vision: true,
        tools: true,
      },
    ]);

    for (const model of ZAI_CHAT_MODELS.filter(entry => entry.model.startsWith("glm-5.3"))) {
      expect(catalogContextWindow(model.model, ZAI_PROVIDER_ID)).toBe(
        ZAI_MODEL_CONTEXT_WINDOW,
      );
      expect(catalogEfforts(model.model, ZAI_PROVIDER_ID)?.levels).toEqual(
        ZAI_REASONING_EFFORTS,
      );
      expect(catalogDefaultEffort(model.model, ZAI_PROVIDER_ID)).toBe("max");
      expect(
        effortLevelsFor(model.model, ZAI_PROVIDER_ID).map(
          (entry) => entry.value,
        ),
      ).toEqual(["low", "high", "max"]);
      expect(clampEffortToModel(model.model, null, ZAI_PROVIDER_ID)).toBe("max");
    }
    expect(catalogVision("glm-5.3", ZAI_PROVIDER_ID)).toBe(false);
    expect(catalogVision("glm-5.3-flash", ZAI_PROVIDER_ID)).toBe(true);
    expect(catalogVision("glm-5.3", ZAI_CODING_PLAN_PROVIDER_ID)).toBe(false);
    expect(
      catalogVision("glm-5.3-flash", ZAI_CODING_PLAN_PROVIDER_ID),
    ).toBe(true);
  });

  it("wires discovery and keeps the provider available in preview", () => {
    expect(ipc).toContain("provider === ZAI_PROVIDER_ID");
    expect(ipc).toContain("provider === ZAI_CODING_PLAN_PROVIDER_ID");
    expect(devMock).toContain("provider: ZAI_PROVIDER_ID");
    expect(devMock).toContain("keyEnvVar: ZAI_API_KEY_ENV");
    expect(devMock).toContain("provider === ZAI_PROVIDER_ID");
    expect(devMock).toContain("provider: ZAI_CODING_PLAN_PROVIDER_ID");
    expect(devMock).toContain("provider === ZAI_CODING_PLAN_PROVIDER_ID");
  });
});
