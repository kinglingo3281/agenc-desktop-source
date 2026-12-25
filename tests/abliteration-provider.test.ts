import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ABLITERATION_MODEL_LISTING, discoverKeyedModels } from "../src/main/keyed-model-discovery.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  goalProviderEnvOverrides,
  PROVIDER_ENDPOINT_ENV_NAMES,
  PROVIDER_SECRET_ENV_NAMES,
  providerEnvOverrides,
  publicEndpointHold,
  scrubProviderSecrets,
  withheldProviderKeys,
} from "../src/main/providerEnvOverrides.js";
import {
  ABLITERATION_API_BASE_URL,
  ABLITERATION_API_KEY_ENV,
  ABLITERATION_API_KEY_ENV_VARS,
  ABLITERATION_BASE_URL_ENV,
  ABLITERATION_PROVIDER_ID,
  ABLITERATION_PROVIDER_NAME,
  parseAbliterationChatModelListing,
} from "../src/shared/abliterationProvider.js";
import { providerBalanceCapability } from "../src/shared/providerBalance.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import { describeCoreRefusal } from "../src/renderer/src/coreRefusal.js";
import { CROSS_PROVIDER_SLUGS, crossProviderChoices } from "../src/renderer/src/crossProviderSettings.js";
import { clampEffortToModel, effortLevelsFor } from "../src/renderer/src/effort.js";
import { catalogVision, formatModelName, modelsForProvider, type CatalogModel } from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker, providerHasAuthoritativeModelDiscovery } from "../src/renderer/src/modelPickerModels.js";
import { PROVIDER_CATALOG, providerDataRetention, providerMeta } from "../src/renderer/src/providerCatalog.js";
import { ProvidersPane, type ProvidersPaneApi } from "../src/renderer/src/components/ProvidersPane.js";

const KEY = "synthetic-ablit-key-not-real";
/** Core's bundled rows lead in a list, in Core's order. */
const [first, second] = Object.keys(REVIEWED_MODEL_METADATA.abliteration) as [string, string];
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, access: { available: true, locked: false }, is_ready: true,
  output_modalities: ["text"], supported_features: ["tools", "reasoning"], ...extra,
});

describe("native abliteration.ai provider", () => {
  it("has a card of its own on Core's key and endpoint, in place of the generic one", () => {
    expect([ABLITERATION_PROVIDER_ID, ABLITERATION_PROVIDER_NAME, ABLITERATION_API_KEY_ENV, ABLITERATION_BASE_URL_ENV, ABLITERATION_API_BASE_URL])
      .toEqual(["abliteration", "abliteration.ai", "ABLIT_KEY", "ABLITERATION_BASE_URL", "https://api.abliteration.ai/v1"]);
    // Core's ABLITERATION_API_KEY_ENV_VARS, in Core's order. Core reports the first.
    expect(ABLITERATION_API_KEY_ENV_VARS).toEqual(["ABLIT_KEY", "ABLITERATION_API_KEY"]);
    expect(providerMeta(ABLITERATION_PROVIDER_ID)).toEqual({
      id: "abliteration", name: "abliteration.ai", blurb: "Unrestricted models with your abliteration.ai API key.",
      kind: "cloud", featured: true, listModelsUrl: ABLITERATION_API_BASE_URL, envVar: ABLITERATION_API_KEY_ENV,
    });
    expect(PROVIDER_CATALOG.filter((entry) => entry.id === ABLITERATION_PROVIDER_ID)).toHaveLength(1);
    expect(resolveProviderModelDiscoveryTarget(ABLITERATION_PROVIDER_ID, ABLITERATION_API_BASE_URL, ABLITERATION_API_KEY_ENV))
      .toEqual({ provider: "abliteration", baseUrl: ABLITERATION_API_BASE_URL, authEnvVar: ABLITERATION_API_KEY_ENV });
    expect(() => resolveProviderModelDiscoveryTarget(ABLITERATION_PROVIDER_ID, "https://attacker.invalid/v1", ABLITERATION_API_KEY_ENV))
      .toThrow("endpoint is not allowed");
    expect(() => resolveProviderModelDiscoveryTarget(ABLITERATION_PROVIDER_ID, ABLITERATION_API_BASE_URL, "ABLITERATION_API_KEY"))
      .toThrow("credential is not allowed");
    // Core's refusal names the provider the way Settings does, with Add key.
    expect(describeCoreRefusal(new Error("abliteration provider requires credentials. Set ABLIT_KEY."), "fallback"))
      .toEqual({ text: "abliteration.ai needs a key", provider: { id: "abliteration", takesKey: true } });
  });

  it("sends both of Core's key names to sessions, in Core's order, each with its endpoint", () => {
    for (const name of ABLITERATION_API_KEY_ENV_VARS) expect(PROVIDER_SECRET_ENV_NAMES).toContain(name);
    expect(PROVIDER_ENDPOINT_ENV_NAMES).toContain(ABLITERATION_BASE_URL_ENV);
    expect(providerEnvOverrides({}, { ABLIT_KEY: "saved" })).toEqual({ ABLIT_KEY: "saved" });
    // Core takes the first set name, ABLIT_KEY, whichever source it came from.
    expect(providerEnvOverrides({ ABLITERATION_API_KEY: "launch" }, { ABLIT_KEY: "saved" }))
      .toEqual({ ABLIT_KEY: "saved", ABLITERATION_API_KEY: "launch" });
    expect(providerEnvOverrides({ ABLITERATION_API_KEY: "launch" })).toEqual({ ABLITERATION_API_KEY: "launch" });
    const proxy = { ABLITERATION_BASE_URL: "http://127.0.0.1:8898/v1" };
    expect(providerEnvOverrides({ ...proxy, ABLITERATION_API_KEY: "launch" })).toEqual({ ...proxy, ABLITERATION_API_KEY: "launch" });
    // A key saved in the app carries no endpoint, so it is not sent to one from the environment.
    expect(providerEnvOverrides(proxy, { ABLIT_KEY: "saved" })).toEqual({});
    expect(withheldProviderKeys(proxy, ["ABLIT_KEY"]))
      .toEqual([{ key: "ABLIT_KEY", providers: ["abliteration"], reason: "saved", variable: ABLITERATION_BASE_URL_ENV }]);
    expect(publicEndpointHold("ABLIT_KEY", proxy, ["ABLIT_KEY"])).toMatchObject({ variable: ABLITERATION_BASE_URL_ENV });
    expect(goalProviderEnvOverrides("abliteration", { ABLIT_KEY: "launch", VENICE_API_KEY: "other" }, {}, []))
      .toEqual({ ABLIT_KEY: "launch" });
    expect(scrubProviderSecrets({ PATH: "/usr/bin", ABLIT_KEY: "a", ABLITERATION_API_KEY: "b" })).toEqual({ PATH: "/usr/bin" });
  });

  it("offers Core's abliteration.ai rows, generated from the pinned Core checkout, with their own facts", () => {
    const reviewed = Object.values(REVIEWED_MODEL_METADATA.abliteration) as readonly CatalogModel[];
    expect(reviewed.length).toBeGreaterThan(0);
    // Where Core's name for a model is its id, the app writes it as a name.
    expect(modelsForProvider(ABLITERATION_PROVIDER_ID)).toEqual(reviewed.map((row) => ({ ...row, label: formatModelName(row.label) })));
    for (const entry of reviewed) {
      expect(catalogVision(entry.model, ABLITERATION_PROVIDER_ID)).toBe(entry.vision);
      expect(effortLevelsFor(entry.model, ABLITERATION_PROVIDER_ID).map((level) => level.value)).toEqual(entry.efforts);
      // Without a default of its own the model reasons at its native depth, so no level is chosen for it.
      expect(clampEffortToModel(entry.model, null, ABLITERATION_PROVIDER_ID)).toBe(entry.defaultEffort ?? null);
      expect(catalogVision(entry.model, "openai-compatible")).toBeNull();
    }
  });

  it("parses abliteration.ai's list by Core's own rule, the default first", () => {
    expect(parseAbliterationChatModelListing({ data: [
      row("future-model"), row(second), row(` ${first} `),
      row("locked", { access: { available: true, locked: true } }), row("not-for-key", { access: { available: false } }),
      row("cold", { is_ready: false }), row("pictures", { output_modalities: ["image"] }), row("chat-only", { supported_features: ["reasoning"] }),
      // Fields the list leaves out do not exclude a model, as in Core.
      { id: "sparse", access: { available: true }, is_ready: true },
      row("bad id"), { ...row("x"), id: 9 }, null, row(second),
    ] })?.map((entry) => entry.model)).toEqual([first, second, "future-model", "sparse"]);
    for (const invalid of [null, [], { data: "x" }, { models: [] }]) expect(parseAbliterationChatModelListing(invalid)).toBeNull();
  });

  it("keeps what the list says about a model, and that it names no effort levels", () => {
    expect(parseAbliterationChatModelListing({ data: [row("arlen-1", { display_name: "Arlen 1", context_length: 1_048_576, input_modalities: ["text", "image"],
      pricing: { prompt: "0.000003", completion: "0.00001" } })] }))
      .toEqual([{ model: "arlen-1", detail: { label: "Arlen 1", contextWindow: 1_048_576, vision: true, tools: true, thinking: true, priced: true } }]);
    // One that does not reason has no levels, which is known.
    expect(parseAbliterationChatModelListing({ data: [row("plain", { supported_features: ["tools"], pricing: { prompt: "" } })] }))
      .toEqual([{ model: "plain", detail: { vision: false, tools: true, thinking: false, efforts: [], priced: false } }]);
  });

  it("lists models with ABLIT_KEY only on the fixed host and takes the list as the whole menu", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ data: [row(second), row(first)] }));
    expect(await discoverKeyedModels(ABLITERATION_MODEL_LISTING, KEY, fetchImpl)).toMatchObject({ ok: true, models: [first, second] });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith("https://api.abliteration.ai/v1/models", expect.objectContaining({
      headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json" }, redirect: "error", credentials: "omit",
    }));
    // A list with nothing a session can use keeps Core's rows, as Core does.
    const locked = vi.fn<typeof fetch>(async () => Response.json({ data: [row(first, { access: { available: true, locked: true } })] }));
    expect(await discoverKeyedModels(ABLITERATION_MODEL_LISTING, KEY, locked))
      .toEqual({ ok: false, models: [], error: "abliteration.ai listed no models AgenC can use." });
    expect(providerHasAuthoritativeModelDiscovery(ABLITERATION_PROVIDER_ID)).toBe(true);
    const curated = modelsForProvider(ABLITERATION_PROVIDER_ID).map((entry) => ({ id: entry.model, label: entry.label }));
    expect(modelsForPicker({ providerId: ABLITERATION_PROVIDER_ID, curated, discovered: [second], discoveryCurrent: true })).toEqual([curated[1]]);
  });

  it("states Core's retention facts, joins the sub-agent providers and checks its credits", () => {
    expect(providerDataRetention(ABLITERATION_PROVIDER_ID)?.kind).toBe("always");
    expect(CROSS_PROVIDER_SLUGS.has(ABLITERATION_PROVIDER_ID)).toBe(true);
    expect(crossProviderChoices([{ provider: "abliteration", usable: true }], [], PROVIDER_CATALOG.map((meta) => meta.id)))
      .toEqual(["abliteration"]);
    expect(providerBalanceCapability(ABLITERATION_PROVIDER_ID)).toMatchObject({ kind: "account_balance", refreshSupported: true });
  });

  it("draws one native card where Core's report used to get a generic one", () => {
    const api: ProvidersPaneApi = {
      entries: [{ provider: "abliteration", status: "usable", usable: true, keyEnvVar: "ABLIT_KEY" }],
      error: null, storedKeys: ["ABLIT_KEY"], onSetKey: () => {}, onDeleteKey: () => {},
      grokAccount: null, grokBusy: false, grokError: null, grokProgress: null, onGrokSignIn: () => {}, onGrokSignOut: () => {},
      openaiAccount: null, openaiBusy: false, openaiError: null, openaiAuthMode: null, openaiAuthModeKnown: true,
      credentialGeneration: 0, openaiCredentialGeneration: 0, onOpenaiSignIn: null, onOpenaiSignOut: () => {},
      onProbeCloud: async () => ({ ok: true, models: [] }), onProbeLocal: async () => ({ ok: true, models: [] }),
      onSaveLocalUrl: async () => {}, compatBaseUrl: null, defaultProvider: "abliteration", defaultModel: first,
      onUseProvider: () => {},
    };
    const markup = renderToStaticMarkup(createElement(ProvidersPane, { api }));
    expect(markup.match(/data-provider="abliteration"/gu)).toHaveLength(1);
    expect(markup).toContain(">abliteration.ai</span>");
    expect(markup).not.toContain("Reported by the daemon.");
    expect(markup).toMatch(/data-provider="abliteration"[^>]*>[\s\S]*?prov-default-chip/u);
  });
});
