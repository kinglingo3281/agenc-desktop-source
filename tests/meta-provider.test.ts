import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";

import { PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";

import {
  META_API_BASE_URL,
  META_API_KEY_ENV,
  META_CHAT_MODELS,
  META_DEFAULT_MODEL,
  META_DEFAULT_REASONING_EFFORT,
  META_MODEL_CONTEXT_WINDOW,
  META_PROVIDER_ID,
  META_REASONING_EFFORTS,
  META_SPARK_1_3_REASONING_EFFORTS,
  isMetaMuseSparkChatModelId,
  metaReasoningEffortsFor,
  parseMetaChatModelListing,
} from "../src/shared/metaProvider.js";
import {
  catalogDefaultEffort,
  catalogEfforts,
  modelsForProvider,
} from "../src/renderer/src/modelCatalog.js";
import { providerMeta } from "../src/renderer/src/providerCatalog.js";
import {
  clampEffortToModel,
  effortLevelsFor,
  effortShort,
} from "../src/renderer/src/effort.js";

const ipc = readFileSync(
  new URL("../src/main/ipc.ts", import.meta.url),
  "utf8",
);
const devMock = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);
describe("Meta Model API provider", () => {
  it("is a featured native cloud provider with its own key and endpoint", () => {
    expect(providerMeta(META_PROVIDER_ID)).toMatchObject({
      id: "meta",
      name: "Meta",
      kind: "cloud",
      featured: true,
      envVar: META_API_KEY_ENV,
      listModelsUrl: META_API_BASE_URL,
    });
    expect(META_API_KEY_ENV).toBe("MODEL_API_KEY");
    expect(META_API_BASE_URL).toBe("https://api.meta.ai/v1");
  });

  it("keeps the current chat catalog in Core's order with Core's default first", () => {
    const models = modelsForProvider(META_PROVIDER_ID);

    expect(META_DEFAULT_MODEL).toBe("muse-wonder-1.0");
    expect(models.map((entry) => entry.model).sort()).toEqual(coreModels(META_PROVIDER_ID));
    // Desktop's named rows lead, and whatever a newer Core has follows.
    const named = models.slice(0, META_CHAT_MODELS.length);
    expect(named.map((entry) => entry.model)).toEqual([
      "muse-wonder-1.0",
      "muse-spark-1.3",
      "muse-ember-1.0",
      "muse-spark-1.3-contributor",
      "muse-spark-1.2",
      "muse-spark-1.2-contributor",
      "muse-spark-1.1",
    ]);
    expect(models[0]?.model).toBe(META_DEFAULT_MODEL);
    expect(named.map((entry) => entry.label)).toEqual(
      META_CHAT_MODELS.map((entry) => entry.label),
    );
    expect(
      named.every(
        (entry) => entry.contextWindow === META_MODEL_CONTEXT_WINDOW,
      ),
    ).toBe(true);
    expect(
      named.every(
        (entry) =>
          JSON.stringify(
            catalogEfforts(entry.model, META_PROVIDER_ID)?.levels,
          ) === JSON.stringify(metaReasoningEffortsFor(entry.model)),
      ),
    ).toBe(true);
    // Core registers Wonder's default as high and Ember's as max.
    expect(
      named.every(
        (entry) =>
          catalogDefaultEffort(entry.model, META_PROVIDER_ID) ===
          ({ "muse-wonder-1.0": "high", "muse-ember-1.0": "max" }[entry.model] ?? META_DEFAULT_REASONING_EFFORT),
      ),
    ).toBe(true);
    for (const model of ["muse-wonder-1.0", "muse-ember-1.0"]) {
      expect(catalogEfforts(model, META_PROVIDER_ID)?.levels).toEqual(META_SPARK_1_3_REASONING_EFFORTS);
    }
    expect(named.every((entry) => entry.vision === true)).toBe(true);
  });

  it("adds max only to the explicitly verified Spark 1.3 model", () => {
    expect(META_SPARK_1_3_REASONING_EFFORTS).toEqual([
      "minimal", "low", "medium", "high", "xhigh", "max",
    ]);
    expect(metaReasoningEffortsFor("muse-spark-1.3")).toEqual(META_SPARK_1_3_REASONING_EFFORTS);
    for (const model of [
      "muse-spark-1.1", "muse-spark-1.2", "muse-spark-1.2-contributor",
      "muse-spark-1.3-contributor", "muse-spark-1.4", "muse-spark-1.30",
      "muse-spark-1.3-preview", "muse-spark-1.3-image", "unknown",
    ]) {
      expect(metaReasoningEffortsFor(model), model).toEqual(META_REASONING_EFFORTS);
      expect(metaReasoningEffortsFor(model), model).not.toContain("max");
    }
    expect(META_REASONING_EFFORTS).not.toContain("none");
    expect(META_SPARK_1_3_REASONING_EFFORTS).not.toContain("none");
  });

  it("offers max in the picker and preserves it only when the selected model accepts it", () => {
    expect(effortLevelsFor("muse-spark-1.3", META_PROVIDER_ID).map(level => level.value))
      .toEqual(META_SPARK_1_3_REASONING_EFFORTS);
    expect(effortLevelsFor("muse-spark-1.3", META_PROVIDER_ID).at(-1))
      .toEqual({ value: "max", label: "Max", short: "max" });
    expect(effortShort("max")).toBe("max");
    expect(clampEffortToModel("muse-spark-1.3", "max", META_PROVIDER_ID)).toBeNull();
    expect(clampEffortToModel("muse-spark-1.3", null, META_PROVIDER_ID)).toBe("medium");
    expect(clampEffortToModel("muse-spark-1.2", "max", META_PROVIDER_ID)).toBe("xhigh");
    expect(clampEffortToModel("muse-spark-1.1", "max", META_PROVIDER_ID)).toBe("xhigh");
    expect(effortLevelsFor("muse-spark-1.4", META_PROVIDER_ID)).toEqual([]);
    expect(effortLevelsFor("muse-spark-1.3", "unverified-provider")).toEqual([]);
  });

  it("keeps curated order, appends future chat models, and rejects media", () => {
    expect(
      parseMetaChatModelListing({
        data: [
          { id: "muse-spark-image-1.0" },
          { id: "muse-image-1.0" },
          { id: "muse-spark-1.1" },
          { id: "muse-transcription-1.0" },
          { id: "muse-voice-transcribe-1.0" },
          { id: "muse-spark-1.4" },
          { id: "muse-spark-1.4-contributor" },
          { id: "muse-spark-1.3-contributor" },
          { id: "muse-spark-1.3" },
          { id: "unrelated-chat-model" },
          { id: "muse-spark-1.4" },
          { id: "muse-spark-1.3" },
          null,
        ],
      }),
    ).toEqual([
      "muse-spark-1.3",
      "muse-spark-1.3-contributor",
      "muse-spark-1.1",
      "muse-spark-1.4",
      "muse-spark-1.4-contributor",
    ]);
    expect(isMetaMuseSparkChatModelId("muse-spark-2.0-preview")).toBe(true);
    expect(isMetaMuseSparkChatModelId("muse-spark-image-2.0")).toBe(false);
    expect(isMetaMuseSparkChatModelId("muse-spark-transcription-2.0")).toBe(false);
    expect(isMetaMuseSparkChatModelId("muse-voice-transcribe-1.0")).toBe(false);
    expect(parseMetaChatModelListing({ data: "invalid" })).toEqual([]);
    expect(parseMetaChatModelListing(null)).toEqual([]);
  });

  it("routes Meta discovery through the authenticated models endpoint", () => {
    expect(ipc).toContain('provider === META_PROVIDER_ID');
    expect(ipc).toContain('parseMetaChatModelListing(await fetchJson("/models"))');
  });

  it("keeps Meta available in the browser preview", () => {
    expect(devMock).toContain("provider: META_PROVIDER_ID");
    expect(devMock).toContain("keyEnvVar: META_API_KEY_ENV");
    expect(devMock).toContain("META_CHAT_MODELS.map");
  });

  it("declares Meta's key as a provider secret", () => {
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(META_API_KEY_ENV);
  });
});
