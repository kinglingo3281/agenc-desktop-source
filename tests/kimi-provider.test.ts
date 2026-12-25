import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";

import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  PROVIDER_SECRET_ENV_NAMES,
  providerEnvOverrides,
  scrubProviderSecrets,
} from "../src/main/providerEnvOverrides.js";
import {
  KIMI_API_BASE_URL,
  KIMI_API_KEY_ENV,
  KIMI_CHAT_MODELS,
  KIMI_DEFAULT_MODEL,
  KIMI_DEFAULT_REASONING_EFFORT,
  KIMI_K3_CONTEXT_WINDOW,
  KIMI_K3_MAX_OUTPUT_TOKENS,
  KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT,
  KIMI_PROVIDER_ID,
  KIMI_PROVIDER_NAME,
  KIMI_REASONING_EFFORTS,
  KIMI_STANDARD_CONTEXT_WINDOW,
  isKimiChatModelId,
  parseKimiChatModelListing,
} from "../src/shared/kimiProvider.js";
import {
  catalogContextWindow,
  catalogDefaultEffort,
  catalogEfforts,
  catalogVision,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import {
  modelsForPicker,
  providerHasAuthoritativeModelDiscovery,
} from "../src/renderer/src/modelPickerModels.js";
import {
  PROVIDER_CATALOG,
  providerMeta,
} from "../src/renderer/src/providerCatalog.js";
import {
  clampEffortToModel,
  effortLevelsFor,
} from "../src/renderer/src/effort.js";
import { restoredSessionModelIdentity } from "../src/renderer/src/sessionMeta.js";
import {
  MAX_NATIVE_IMAGE_SOURCE_BYTES,
  nativeImageDelivery,
  nativeImagesForModel,
  providerAcceptsNativeImageSourceBytes,
} from "../src/shared/promptAttachments.js";

const ipc = readFileSync(new URL("../src/main/ipc.ts", import.meta.url), "utf8");
const devMock = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);

describe("native Kimi (Moonshot) provider", () => {
  it("replaces the legacy preset with one native cloud row and its own key", () => {
    expect(KIMI_PROVIDER_ID).toBe("kimi");
    expect(KIMI_PROVIDER_NAME).toBe("Kimi (Moonshot)");
    expect(KIMI_API_KEY_ENV).toBe("MOONSHOT_API_KEY");
    expect(KIMI_API_BASE_URL).toBe("https://api.moonshot.ai/v1");

    expect(providerMeta(KIMI_PROVIDER_ID)).toMatchObject({
      id: KIMI_PROVIDER_ID,
      name: KIMI_PROVIDER_NAME,
      kind: "cloud",
      featured: true,
      envVar: KIMI_API_KEY_ENV,
      listModelsUrl: KIMI_API_BASE_URL,
    });
    expect(providerMeta(KIMI_PROVIDER_ID)).not.toHaveProperty("presetBaseUrl");
    expect(
      PROVIDER_CATALOG.filter((entry) => entry.id === KIMI_PROVIDER_ID),
    ).toHaveLength(1);
    expect(
      PROVIDER_CATALOG.some(
        (entry) =>
          entry.kind === "preset" &&
          entry.presetBaseUrl?.includes("api.moonshot.ai") === true,
      ),
    ).toBe(false);
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(KIMI_API_KEY_ENV);
    expect(providerMeta("openai-compatible")).toMatchObject({
      id: "openai-compatible",
      kind: "local",
    });
    expect(PROVIDER_SECRET_ENV_NAMES).toContain("OPENAI_COMPATIBLE_API_KEY");
  });

  it("pins discovery to Moonshot's global endpoint and credential", () => {
    expect(
      resolveProviderModelDiscoveryTarget(
        KIMI_PROVIDER_ID,
        KIMI_API_BASE_URL,
        KIMI_API_KEY_ENV,
      ),
    ).toEqual({
      provider: KIMI_PROVIDER_ID,
      baseUrl: KIMI_API_BASE_URL,
      authEnvVar: KIMI_API_KEY_ENV,
    });
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        KIMI_PROVIDER_ID,
        "https://attacker.invalid/v1",
        KIMI_API_KEY_ENV,
      ),
    ).toThrow("endpoint is not allowed");
    expect(() =>
      resolveProviderModelDiscoveryTarget(
        KIMI_PROVIDER_ID,
        KIMI_API_BASE_URL,
        "OPENAI_COMPATIBLE_API_KEY",
      ),
    ).toThrow("credential is not allowed");

    expect(
      providerEnvOverrides({
        MOONSHOT_API_KEY: "moonshot-launch-key",
        OPENAI_COMPATIBLE_API_KEY: "legacy-compatible-key",
      }),
    ).toEqual({
      OPENAI_COMPATIBLE_API_KEY: "legacy-compatible-key",
      MOONSHOT_API_KEY: "moonshot-launch-key",
    });
    expect(
      providerEnvOverrides(
        { MOONSHOT_API_KEY: "older-launch-key" },
        { MOONSHOT_API_KEY: "current-stored-key" },
      ),
    ).toEqual({ MOONSHOT_API_KEY: "current-stored-key" });
    expect(
      providerEnvOverrides(
        { MOONSHOT_API_KEY: "must-not-fall-back" },
        {},
        [KIMI_API_KEY_ENV],
      ),
    ).toEqual({});
    expect(
      scrubProviderSecrets({
        PATH: "/usr/bin",
        MOONSHOT_API_KEY: "must-not-reach-management-commands",
      }),
    ).toEqual({ PATH: "/usr/bin" });
  });

  it("mirrors the exact current global model catalog and capabilities", () => {
    expect(KIMI_DEFAULT_MODEL).toBe("kimi-k3");
    expect(KIMI_K3_CONTEXT_WINDOW).toBe(1_048_576);
    expect(KIMI_STANDARD_CONTEXT_WINDOW).toBe(262_144);
    expect(KIMI_K3_MAX_OUTPUT_TOKENS).toBe(131_072);
    expect(KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT).toBe(1_048_576);
    expect(KIMI_REASONING_EFFORTS).toEqual(["low", "high", "max"]);
    expect(KIMI_DEFAULT_REASONING_EFFORT).toBe("max");
    // Desktop's named rows lead, and whatever a newer Core has follows.
    const named = KIMI_CHAT_MODELS.slice(0, 6);
    expect(KIMI_CHAT_MODELS.map((entry) => entry.model).sort()).toEqual(coreModels(KIMI_PROVIDER_ID));
    expect(named.map((entry) => entry.model)).toEqual([
      "kimi-k3",
      "kimi-k3.1-pro",
      "kimi-k3.1-pro-highspeed",
      "kimi-k2.7-code",
      "kimi-k2.7-code-highspeed",
      "kimi-k2.6",
    ]);
    expect(KIMI_CHAT_MODELS.every((entry) => entry.tools)).toBe(true);
    expect(named.every((entry) => entry.vision)).toBe(true);
    expect(modelsForProvider(KIMI_PROVIDER_ID).map((entry) => entry.model)).toEqual(
      KIMI_CHAT_MODELS.map((entry) => entry.model),
    );

    expect(catalogContextWindow("kimi-k3", KIMI_PROVIDER_ID)).toBe(
      KIMI_K3_CONTEXT_WINDOW,
    );
    expect(catalogEfforts("kimi-k3", KIMI_PROVIDER_ID)?.levels).toEqual(
      KIMI_REASONING_EFFORTS,
    );
    expect(catalogDefaultEffort("kimi-k3", KIMI_PROVIDER_ID)).toBe("max");
    expect(
      effortLevelsFor("kimi-k3", KIMI_PROVIDER_ID).map((entry) => entry.value),
    ).toEqual(["low", "high", "max"]);
    expect(clampEffortToModel("kimi-k3", null, KIMI_PROVIDER_ID)).toBe("max");
    expect(clampEffortToModel("kimi-k3", "medium", KIMI_PROVIDER_ID)).toBe(
      "low",
    );

    for (const model of KIMI_CHAT_MODELS) {
      expect(catalogVision(model.model, KIMI_PROVIDER_ID)).toBe(true);
    }
    // Moonshot's models overview lists K3.1 Pro and its Highspeed version;
    // Core gives them the K3 contract.
    for (const model of ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed"]) {
      expect(catalogContextWindow(model, KIMI_PROVIDER_ID)).toBe(KIMI_K3_CONTEXT_WINDOW);
      expect(catalogEfforts(model, KIMI_PROVIDER_ID)?.levels).toEqual(KIMI_REASONING_EFFORTS);
      expect(catalogDefaultEffort(model, KIMI_PROVIDER_ID)).toBe("max");
    }
    expect(parseKimiChatModelListing({ data: [{ id: "kimi-k3.1-pro" }, { id: "kimi-k3.1-pro-highspeed" }] }))
      .toEqual(["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed"]);
    for (const model of [
      "kimi-k2.7-code",
      "kimi-k2.7-code-highspeed",
      "kimi-k2.6",
    ]) {
      expect(catalogEfforts(model, KIMI_PROVIDER_ID)?.levels).toEqual([]);
      expect(effortLevelsFor(model, KIMI_PROVIDER_ID)).toEqual([]);
      expect(clampEffortToModel(model, "max", KIMI_PROVIDER_ID)).toBeNull();
    }
    expect(
      catalogEfforts("kimi-k2.7-code", KIMI_PROVIDER_ID)?.note,
    ).toContain("always on");
    expect(catalogEfforts("kimi-k2.6", KIMI_PROVIDER_ID)?.note).toContain(
      "on/off API control",
    );
    expect(catalogVision("kimi-k3", "nvidia-nim")).toBeNull();
    expect(catalogEfforts("kimi-k3", "nvidia-nim")).toBeNull();
    expect(catalogVision("moonshotai/kimi-k3", KIMI_PROVIDER_ID)).toBeNull();
    expect(catalogEfforts("moonshotai/kimi-k3", KIMI_PROVIDER_ID)).toBeNull();
    // NVIDIA retired its hosted Kimi K3 on 2026-10-15 and Core 0.19.38 keeps
    // that row for old sessions only, so no reviewed contract claims image
    // input for it. Native Kimi's identity still must not leak to NIM above.
    expect(
      modelsForProvider("nvidia-nim").find(
        (entry) => entry.model === "moonshotai/kimi-k3",
      )?.vision,
    ).not.toBe(true);
  });

  it("keeps successful model discovery closed, exact, and authoritative", () => {
    const payload = {
      data: [
        { id: "kimi-k2.6" },
        { id: "moonshot-v1-128k" },
        { id: "kimi-k2.7-code-highspeed" },
        { id: "kimi-image" },
        { id: "kimi-k3" },
        { id: "kimi-k2.7-code" },
        { id: "kimi-k3" },
        { id: "unrelated-chat-model" },
        null,
      ],
    };
    expect(parseKimiChatModelListing(payload)).toEqual([
      "kimi-k3",
      "kimi-k2.7-code",
      "kimi-k2.7-code-highspeed",
      "kimi-k2.6",
    ]);
    expect(
      parseKimiChatModelListing({ data: [{ id: "kimi-k2.7-code" }] }),
    ).toEqual(["kimi-k2.7-code"]);
    expect(parseKimiChatModelListing({ data: "invalid" })).toEqual([]);
    expect(parseKimiChatModelListing(null)).toEqual([]);
    expect(isKimiChatModelId(" KIMI-K3 ")).toBe(true);
    expect(isKimiChatModelId("moonshot-v1-128k")).toBe(false);
    expect(isKimiChatModelId("kimi-image")).toBe(false);
    expect(providerHasAuthoritativeModelDiscovery(KIMI_PROVIDER_ID)).toBe(true);
    expect(
      modelsForPicker({
        providerId: KIMI_PROVIDER_ID,
        curated: KIMI_CHAT_MODELS.map((entry) => ({
          id: entry.model,
          label: entry.label,
        })),
        discovered: parseKimiChatModelListing({
          data: [{ id: "kimi-k3" }, { id: "kimi-k2.6" }],
        }),
        discoveryCurrent: true,
      }).map((entry) => entry.id),
    ).toEqual(["kimi-k3", "kimi-k2.6"]);
    expect(
      modelsForPicker({
        providerId: KIMI_PROVIDER_ID,
        curated: KIMI_CHAT_MODELS.map((entry) => ({
          id: entry.model,
          label: entry.label,
        })),
        discovered: [],
        discoveryCurrent: false,
      }).map((entry) => entry.id),
    ).toEqual(KIMI_CHAT_MODELS.map((entry) => entry.model));
  });

  it("restores native session identity and uses generic safe image transport", () => {
    expect(
      restoredSessionModelIdentity(
        { provider: KIMI_PROVIDER_ID, model: KIMI_DEFAULT_MODEL },
        "openai-compatible",
      ),
    ).toEqual({ provider: KIMI_PROVIDER_ID, model: KIMI_DEFAULT_MODEL });
    expect(
      nativeImagesForModel(
        ["/tmp/reference.png", "/tmp/reference.webp"],
        catalogVision(KIMI_DEFAULT_MODEL, KIMI_PROVIDER_ID),
        KIMI_PROVIDER_ID,
      ),
    ).toEqual(["/tmp/reference.png", "/tmp/reference.webp"]);
    expect(
      providerAcceptsNativeImageSourceBytes(
        MAX_NATIVE_IMAGE_SOURCE_BYTES,
        KIMI_PROVIDER_ID,
      ),
    ).toBe(true);

    const webp = "/tmp/reference.webp";
    const visible = `Describe this\n\n![attachment](${webp})`;
    expect(
      nativeImageDelivery(visible, [webp], true, KIMI_PROVIDER_ID),
    ).toEqual({ content: visible, imageAttachments: [webp] });
    expect(
      nativeImageDelivery(visible, [webp], false, KIMI_PROVIDER_ID),
    ).toEqual({
      content: `Describe this\n\nAttached file: ${webp}`,
      imageAttachments: [],
    });
  });

  it("keeps native discovery out of the Desktop parser and exposes it in the mock", () => {
    expect(ipc).not.toContain("parseKimiChatModelListing");
    expect(devMock).toContain("provider: KIMI_PROVIDER_ID");
    expect(devMock).toContain("keyEnvVar: KIMI_API_KEY_ENV");
    expect(devMock).toContain("KIMI_CHAT_MODELS.map");
  });
});
