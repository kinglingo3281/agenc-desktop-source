import { readFileSync } from "node:fs";

import { describe, expect, it, vi, onTestFinished } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";

import { PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  QWEN_API_BASE_URL,
  QWEN_API_KEY_ENV,
  QWEN_DEFAULT_MODEL,
  QWEN_38_DEFAULT_REASONING_EFFORT,
  QWEN_38_REASONING_EFFORTS,
  QWEN_PAYG_CHAT_MODELS,
  QWEN_PROVIDER_ID,
  QWEN_TOKEN_PLAN_API_BASE_URL,
  QWEN_TOKEN_PLAN_API_KEY_ENV,
  QWEN_TOKEN_PLAN_CHAT_MODEL_IDS,
  QWEN_TOKEN_PLAN_CHAT_MODELS,
  QWEN_TOKEN_PLAN_PROVIDER_ID,
  isQwenChatModelId,
  isQwenTokenPlanChatModelId,
  parseQwenChatModelListing,
} from "../src/shared/qwenProvider.js";
import {
  catalogDefaultEffort,
  catalogEfforts,
  isModelUnavailable,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { providerMeta } from "../src/renderer/src/providerCatalog.js";

const ipc = readFileSync(new URL("../src/main/ipc.ts", import.meta.url), "utf8");
const devMock = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);
describe("QwenCloud providers", () => {
  it("keeps Pay-As-You-Go and Token Plan credentials isolated", () => {
    expect(QWEN_API_KEY_ENV).toBe("DASHSCOPE_API_KEY");
    expect(QWEN_TOKEN_PLAN_API_KEY_ENV).toBe("QWEN_TOKEN_PLAN_API_KEY");
    expect(QWEN_API_KEY_ENV).not.toBe(QWEN_TOKEN_PLAN_API_KEY_ENV);
    expect(QWEN_API_BASE_URL).not.toBe(QWEN_TOKEN_PLAN_API_BASE_URL);

    expect(providerMeta(QWEN_PROVIDER_ID)).toMatchObject({
      id: "qwen",
      name: "QwenCloud",
      kind: "cloud",
      featured: true,
      envVar: QWEN_API_KEY_ENV,
      listModelsUrl: QWEN_API_BASE_URL,
    });
    expect(providerMeta(QWEN_TOKEN_PLAN_PROVIDER_ID)).toMatchObject({
      id: "qwen-token-plan",
      name: "QwenCloud Token Plan",
      kind: "cloud",
      featured: true,
      envVar: QWEN_TOKEN_PLAN_API_KEY_ENV,
      listModelsUrl: QWEN_TOKEN_PLAN_API_BASE_URL,
    });
  });

  it("pins both discovery routes to their own endpoint and secret", () => {
    expect(
      resolveProviderModelDiscoveryTarget(
        QWEN_PROVIDER_ID,
        QWEN_API_BASE_URL,
        QWEN_API_KEY_ENV,
      ),
    ).toEqual({
      provider: QWEN_PROVIDER_ID,
      baseUrl: QWEN_API_BASE_URL,
      authEnvVar: QWEN_API_KEY_ENV,
    });
    expect(
      resolveProviderModelDiscoveryTarget(
        QWEN_TOKEN_PLAN_PROVIDER_ID,
        QWEN_TOKEN_PLAN_API_BASE_URL,
        QWEN_TOKEN_PLAN_API_KEY_ENV,
      ),
    ).toEqual({
      provider: QWEN_TOKEN_PLAN_PROVIDER_ID,
      baseUrl: QWEN_TOKEN_PLAN_API_BASE_URL,
      authEnvVar: QWEN_TOKEN_PLAN_API_KEY_ENV,
    });
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        QWEN_PROVIDER_ID,
        QWEN_API_BASE_URL,
        QWEN_TOKEN_PLAN_API_KEY_ENV,
      ),
    ).toThrow("credential is not allowed");
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        QWEN_TOKEN_PLAN_PROVIDER_ID,
        QWEN_API_BASE_URL,
        QWEN_TOKEN_PLAN_API_KEY_ENV,
      ),
    ).toThrow("endpoint is not allowed");
  });

  it("offers current models with provider-scoped effort levels", () => {
    // A day before any listed model retires, so the lists compare whole; the retirement test below covers the drop.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T00:00:00.000Z") });
    onTestFinished(() => { vi.useRealTimers(); });
    const payg = modelsForProvider(QWEN_PROVIDER_ID);
    const tokenPlan = modelsForProvider(QWEN_TOKEN_PLAN_PROVIDER_ID);

    expect(payg.map((entry) => entry.model)).toEqual(
      QWEN_PAYG_CHAT_MODELS.map((entry) => entry.model),
    );
    expect(tokenPlan.map((entry) => entry.model)).toEqual(
      QWEN_TOKEN_PLAN_CHAT_MODELS.map((entry) => entry.model),
    );
    expect(QWEN_TOKEN_PLAN_CHAT_MODELS.map((entry) => entry.model)).toEqual(
      QWEN_TOKEN_PLAN_CHAT_MODEL_IDS,
    );
    expect(Object.isFrozen(QWEN_TOKEN_PLAN_CHAT_MODEL_IDS)).toBe(true);
    expect(payg[0]?.model).toBe(QWEN_DEFAULT_MODEL);
    expect(tokenPlan[0]?.model).toBe(QWEN_DEFAULT_MODEL);
    expect(QWEN_38_DEFAULT_REASONING_EFFORT).toBe("xhigh");
    for (const provider of [QWEN_PROVIDER_ID, QWEN_TOKEN_PLAN_PROVIDER_ID]) {
      // Core 0.19.38: Max and Flash also take none, which turns thinking off
      // (live on the Token Plan, 2026-10-31); the 27B and the 2.4T keep three.
      expect(catalogEfforts("qwen3.8-max", provider)?.levels).toEqual(
        ["none", ...QWEN_38_REASONING_EFFORTS],
      );
      expect(catalogEfforts("qwen3.8-flash", provider)?.levels).toEqual(
        ["none", ...QWEN_38_REASONING_EFFORTS],
      );
      expect(catalogDefaultEffort("qwen3.8-max", provider)).toBe(
        QWEN_38_DEFAULT_REASONING_EFFORT,
      );
      // Qwen4 Max, on both routes in Core 0.19.38, keeps its own dial.
      expect(catalogEfforts("qwen4-max", provider)?.levels).toEqual(["none", "low", "high", "xhigh"]);
      expect(catalogDefaultEffort("qwen4-max", provider)).toBe("high");
      expect(
        modelsForProvider(provider)
          .filter((entry) => /^qwen3(?:\.[0-7])?-/u.test(entry.model))
          .every(
            (entry) =>
              catalogEfforts(entry.model, provider)?.levels.length === 0,
          ),
      ).toBe(true);
    }
  });

  it("admits reviewed hosted chat IDs while keeping Token Plan closed", () => {
    const payload = {
      data: [
        { id: "qwen-image-3.0-pro" },
        { id: "qwen-audio-3.0-tts-plus" },
        { id: "deepseek-v4-pro" },
        { id: "glm-5.2" },
        { id: "qwen3.7-plus" },
        { id: "qwen3.7-flash" },
        { id: "qwen3.6-plus" },
        { id: "qwen3.6-flash" },
        { id: "qwen3-coder-next" },
        { id: "qwen3.8-flash" },
        { id: "qwen4-max-preview" },
        { id: "qwen3.8-max" },
        { id: "qwen3.8-max" },
        null,
      ],
    };

    expect(parseQwenChatModelListing(payload, QWEN_PROVIDER_ID)).toEqual([
      "qwen3.8-max",
      "qwen3.8-flash",
      "qwen3.7-plus",
      "qwen3.7-flash",
      "qwen3.6-plus",
      "qwen3.6-flash",
      "qwen3-coder-next",
      "glm-5.2",
      "deepseek-v4-pro",
      "qwen4-max-preview",
    ]);
    // The plan's supported-models table: its Qwen models and its GLM and
    // DeepSeek deployments; qwen3.7-flash, qwen3.6-plus and qwen3-coder-next
    // are not on it.
    expect(
      parseQwenChatModelListing(payload, QWEN_TOKEN_PLAN_PROVIDER_ID),
    ).toEqual([
      "qwen3.8-max",
      "qwen3.8-flash",
      "qwen3.7-plus",
      "qwen3.6-flash",
      "qwen4-max-preview",
      "deepseek-v4-pro",
      "glm-5.2",
    ].filter((model) => coreModels(QWEN_TOKEN_PLAN_PROVIDER_ID).includes(model)));
    expect(isQwenChatModelId("qwen3-coder-next")).toBe(true);
    expect(isQwenChatModelId("qwen3.8-max")).toBe(true);
    expect(isQwenChatModelId("qwen3.5-plus")).toBe(true);
    expect(isQwenChatModelId("qwen-image-3.0-pro")).toBe(false);
    expect(isQwenChatModelId("qwen-audio-3.0-tts-plus")).toBe(false);
    expect(isQwenChatModelId("deepseek-v4-pro")).toBe(true);
    expect(isQwenChatModelId("deepseek-unreviewed-preview")).toBe(false);
    expect(isQwenChatModelId(" ZHIPU/GLM-5.3 ")).toBe(true);
    expect(isQwenChatModelId("ZHIPU/unreviewed-model")).toBe(false);
    expect(isQwenChatModelId("kimi/kimi-k3")).toBe(false);
    expect(isQwenTokenPlanChatModelId("deepseek-v4-pro")).toBe(true);
    expect(isQwenTokenPlanChatModelId("qwen3.8-max")).toBe(true);
    expect(isQwenTokenPlanChatModelId(" QWEN3.8-FLASH ")).toBe(true);
    expect(isQwenTokenPlanChatModelId("qwen3.7-flash")).toBe(false);
    expect(isQwenTokenPlanChatModelId("qwen4-max-preview")).toBe(true);
    expect(isQwenTokenPlanChatModelId("qwen3-coder-next")).toBe(false);
    expect(parseQwenChatModelListing(null, QWEN_PROVIDER_ID)).toEqual([]);
  });

  it("takes the plan's 18 chat models from Core and drops Qwen4 Max Preview on its end date", () => {
    expect(QWEN_TOKEN_PLAN_CHAT_MODEL_IDS).toHaveLength(18);
    for (const model of ["qwen4-max-preview", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017", "deepseek-v4-pro",
      "deepseek-v4-pro-0813", "deepseek-v4-flash-0731", "glm-5.3", "glm-5.2"]) {
      expect(QWEN_TOKEN_PLAN_CHAT_MODEL_IDS).toContain(model);
    }
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-24T23:59:59.999Z") });
    try {
      expect(modelsForProvider(QWEN_TOKEN_PLAN_PROVIDER_ID).some((entry) => entry.model === "qwen4-max-preview")).toBe(true);
      expect(isModelUnavailable("qwen4-max-preview", QWEN_TOKEN_PLAN_PROVIDER_ID)).toBe(false);
      vi.setSystemTime(new Date("2026-11-25T00:00:00.000Z"));
      expect(modelsForProvider(QWEN_TOKEN_PLAN_PROVIDER_ID).some((entry) => entry.model === "qwen4-max-preview")).toBe(false);
      expect(isModelUnavailable("qwen4-max-preview", QWEN_TOKEN_PLAN_PROVIDER_ID)).toBe(true);
      expect(modelsForProvider(QWEN_TOKEN_PLAN_PROVIDER_ID)).toHaveLength(17);
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires discovery, browser preview, and daemon secret handling", () => {
    expect(ipc).toContain("parseQwenChatModelListing");
    expect(ipc).toContain("provider === QWEN_PROVIDER_ID");
    expect(ipc).toContain("provider === QWEN_TOKEN_PLAN_PROVIDER_ID");
    expect(devMock).toContain("provider: QWEN_PROVIDER_ID");
    expect(devMock).toContain("provider: QWEN_TOKEN_PLAN_PROVIDER_ID");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(QWEN_API_KEY_ENV);
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(QWEN_TOKEN_PLAN_API_KEY_ENV);
  });
});
