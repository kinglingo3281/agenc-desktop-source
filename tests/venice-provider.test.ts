import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { discoverKeyedModels, VENICE_MODEL_LISTING } from "../src/main/keyed-model-discovery.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import {
  goalProviderEnvOverrides,
  PROVIDER_ENDPOINT_ENV_NAMES,
  PROVIDER_SECRET_ENV_NAMES,
  providerEnvOverrides,
  scrubProviderSecrets,
  withheldProviderKeys,
} from "../src/main/providerEnvOverrides.js";
import { adoptVeniceCustomEndpointKey, type VeniceKeyAdoptionDependencies } from "../src/main/veniceKeyAdoption.js";
import { providerBalanceCapability } from "../src/shared/providerBalance.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import {
  CUSTOM_ENDPOINT_API_KEY_ENV,
  CUSTOM_ENDPOINT_BASE_URL_SETTING,
  isVeniceEndpoint,
  parseVeniceChatModelListing,
  VENICE_API_BASE_URL,
  VENICE_API_KEY_ENV,
  VENICE_BASE_URL_ENV,
  VENICE_PROVIDER_ID,
  VENICE_PROVIDER_NAME,
  VENICE_TOOL_CALLS_NOT_DELIVERED,
} from "../src/shared/veniceProvider.js";
import { CROSS_PROVIDER_SLUGS, crossProviderChoices } from "../src/renderer/src/crossProviderSettings.js";
import { clampEffortToModel, effortLevelsFor } from "../src/renderer/src/effort.js";
import {
  catalogContextWindow,
  catalogVision,
  compactComposerModelLabel,
  modelsForProvider,
  type CatalogModel,
} from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker, providerHasAuthoritativeModelDiscovery } from "../src/renderer/src/modelPickerModels.js";
import { PROVIDER_CATALOG, providerDataRetention, providerMeta } from "../src/renderer/src/providerCatalog.js";
import { ProvidersPane, type ProvidersPaneApi } from "../src/renderer/src/components/ProvidersPane.js";
import { veniceKeyOffer } from "../src/renderer/src/veniceKeyOffer.js";

const KEY = "synthetic-venice-key-not-real";
const veniceRow = (id: string, spec: Record<string, unknown> = {}, capabilities: Record<string, unknown> = { supportsFunctionCalling: true }) =>
  ({ id, type: "text", model_spec: { capabilities, offline: false, ...spec } });

describe("native Venice AI provider", () => {
  it("is one featured cloud card on Core's own Venice key and endpoint", () => {
    expect([VENICE_PROVIDER_ID, VENICE_PROVIDER_NAME, VENICE_API_KEY_ENV, VENICE_BASE_URL_ENV, VENICE_API_BASE_URL])
      .toEqual(["venice", "Venice AI", "VENICE_API_KEY", "VENICE_BASE_URL", "https://api.venice.ai/api/v1"]);
    expect(providerMeta(VENICE_PROVIDER_ID)).toEqual({
      id: "venice", name: "Venice AI", blurb: "Private models with your Venice API key.", kind: "cloud", featured: true,
      listModelsUrl: VENICE_API_BASE_URL, envVar: VENICE_API_KEY_ENV,
    });
    expect(PROVIDER_CATALOG.filter((entry) => entry.id === VENICE_PROVIDER_ID)).toHaveLength(1);
    // Venice was the last preset over the Custom endpoint; there is none left.
    expect(PROVIDER_CATALOG.every((entry) => (entry.kind as string) !== "preset" && !("presetBaseUrl" in entry))).toBe(true);
    expect(providerMeta("openai-compatible")).toMatchObject({ kind: "local", name: "Custom endpoint" });
    expect(resolveProviderModelDiscoveryTarget(VENICE_PROVIDER_ID, `${VENICE_API_BASE_URL}/`, VENICE_API_KEY_ENV))
      .toEqual({ provider: "venice", baseUrl: VENICE_API_BASE_URL, authEnvVar: VENICE_API_KEY_ENV });
    expect(() => resolveProviderModelDiscoveryTarget(VENICE_PROVIDER_ID, "https://api.venice.ai.evil.invalid/api/v1", VENICE_API_KEY_ENV))
      .toThrow("endpoint is not allowed");
    expect(() => resolveProviderModelDiscoveryTarget(VENICE_PROVIDER_ID, VENICE_API_BASE_URL, CUSTOM_ENDPOINT_API_KEY_ENV))
      .toThrow("credential is not allowed");
  });

  it("sends a saved or launched Venice key to sessions, paired with its endpoint as Core pairs them", () => {
    expect(PROVIDER_SECRET_ENV_NAMES).toContain(VENICE_API_KEY_ENV);
    expect(PROVIDER_ENDPOINT_ENV_NAMES).toContain(VENICE_BASE_URL_ENV);
    // Core clears an allowlisted name the client leaves out, so this is what makes a saved key work at all.
    expect(providerEnvOverrides({}, { VENICE_API_KEY: "saved" })).toEqual({ VENICE_API_KEY: "saved" });
    expect(providerEnvOverrides({ VENICE_API_KEY: "launch" }, { VENICE_API_KEY: "saved" })).toEqual({ VENICE_API_KEY: "saved" });
    expect(providerEnvOverrides({ VENICE_API_KEY: "launch" })).toEqual({ VENICE_API_KEY: "launch" });
    // A saved key that cannot be read never falls back to the launch key.
    expect(providerEnvOverrides({ VENICE_API_KEY: "launch" }, {}, [VENICE_API_KEY_ENV])).toEqual({});
    // A launch base URL travels only with the launch key; a saved key never goes there.
    const proxy = { VENICE_BASE_URL: "http://127.0.0.1:8899/api/v1" };
    expect(providerEnvOverrides({ ...proxy, VENICE_API_KEY: "launch" })).toEqual({ ...proxy, VENICE_API_KEY: "launch" });
    expect(providerEnvOverrides(proxy, { VENICE_API_KEY: "saved" })).toEqual({});
    expect(withheldProviderKeys(proxy, [VENICE_API_KEY_ENV]))
      .toEqual([{ key: VENICE_API_KEY_ENV, providers: ["venice"], reason: "saved", variable: VENICE_BASE_URL_ENV }]);
    expect(goalProviderEnvOverrides("venice", { VENICE_API_KEY: "launch", XAI_API_KEY: "other" }, {}, []))
      .toEqual({ VENICE_API_KEY: "launch" });
    expect(scrubProviderSecrets({ PATH: "/usr/bin", VENICE_API_KEY: "secret" })).toEqual({ PATH: "/usr/bin" });
    // The Custom endpoint's key stays the Custom endpoint's: it is never sent as Venice's.
    expect(providerEnvOverrides({}, { OPENAI_COMPATIBLE_API_KEY: "custom" })).toEqual({ OPENAI_COMPATIBLE_API_KEY: "custom" });
  });

  it("offers Core's Venice rows, generated from the pinned Core checkout, with their own facts", () => {
    const reviewed = Object.values(REVIEWED_MODEL_METADATA.venice) as readonly CatalogModel[];
    expect(reviewed.length).toBeGreaterThan(0);
    expect(modelsForProvider(VENICE_PROVIDER_ID)).toEqual(reviewed);
    for (const row of reviewed) {
      expect(catalogVision(row.model, VENICE_PROVIDER_ID)).toBe(row.vision);
      expect(catalogContextWindow(row.model, VENICE_PROVIDER_ID)).toBe(row.contextWindow);
      expect(effortLevelsFor(row.model, VENICE_PROVIDER_ID).map((level) => level.value)).toEqual(row.efforts);
      expect(clampEffortToModel(row.model, null, VENICE_PROVIDER_ID)).toBe(row.defaultEffort ?? null);
      expect(compactComposerModelLabel(VENICE_PROVIDER_ID, row.model)).toBe(row.label.toLowerCase());
      // Venice's rows belong to Venice only: the Custom endpoint does not inherit them.
      expect(catalogVision(row.model, "openai-compatible")).toBeNull();
    }
  });

  it("parses Venice's list by Core's own rule", () => {
    expect(VENICE_TOOL_CALLS_NOT_DELIVERED).toEqual(new Set([
      "venice-uncensored-role-play", "qwen3-6-35b-a3b", "aion-labs-aion-3-5-mini", "e2ee-qwen3-vl-30b-a3b-p",
    ]));
    expect(parseVeniceChatModelListing({ data: [
      veniceRow("qwen3-5-35b-a3b"),
      veniceRow("zai-org-glm-5-2", { traits: ["default", "function_calling_default"] }),
      veniceRow("no-tools", {}, { supportsFunctionCalling: false }),
      veniceRow("unknown-tools", {}, {}),
      veniceRow("offline", { offline: true }),
      veniceRow("venice-uncensored-role-play"),
      { id: "no-spec", type: "text" },
      { id: "flux-2", type: "image", model_spec: { capabilities: { supportsFunctionCalling: true } } },
      veniceRow(" padded "), veniceRow("bad\nid"), veniceRow(""), { ...veniceRow("x"), id: 7 }, null, "row",
      veniceRow("qwen3-5-35b-a3b"),
    ] })?.map((entry) => entry.model)).toEqual(["zai-org-glm-5-2", "qwen3-5-35b-a3b"]);
    expect(parseVeniceChatModelListing({ data: [] })).toEqual([]);
    for (const invalid of [null, [], "list", { data: {} }, { models: [] }]) expect(parseVeniceChatModelListing(invalid)).toBeNull();
  });

  it("keeps what the list says about a model, as Core runs it", () => {
    const [entry] = parseVeniceChatModelListing({ data: [veniceRow("a-new-model", { name: "A New Model", availableContextTokens: 256_000,
      pricing: { input: { usd: 0.5 }, output: { usd: 2 } } }, { supportsFunctionCalling: true, supportsVision: true, supportsReasoning: true,
      supportsReasoningEffort: true, reasoningEffortOptions: ["low", "high", "odd"], defaultReasoningEffort: "high" })] })!;
    expect(entry).toEqual({ model: "a-new-model", detail: { label: "A New Model", contextWindow: 256_000, vision: true, tools: true, thinking: true,
      efforts: ["low", "high"], defaultEffort: "high", priced: true } });
    // Nothing is claimed that the list does not say, and an unsafe name is left out.
    expect(parseVeniceChatModelListing({ data: [veniceRow("bare", { name: "x\u202ey", availableContextTokens: "many" })] }))
      .toEqual([{ model: "bare", detail: { vision: false, tools: true, thinking: false, efforts: [], priced: false } }]);
  });

  it("takes a successful Venice list as the whole menu, since Core refuses the rest", () => {
    expect(providerHasAuthoritativeModelDiscovery(VENICE_PROVIDER_ID)).toBe(true);
    const curated = modelsForProvider(VENICE_PROVIDER_ID).map((row) => ({ id: row.model, label: row.label }));
    expect(modelsForPicker({ providerId: VENICE_PROVIDER_ID, curated, discovered: [curated[0]!.id, "a-new-model"], discoveryCurrent: true }))
      .toEqual([curated[0], { id: "a-new-model", label: "a-new-model", live: true }]);
    // Before a list is read, Core's own rows are the menu.
    expect(modelsForPicker({ providerId: VENICE_PROVIDER_ID, curated, discovered: [], discoveryCurrent: false })).toEqual(curated);
  });

  it("states Core's retention facts, joins the sub-agent providers and checks its balance", () => {
    expect(providerDataRetention(VENICE_PROVIDER_ID)?.kind).toBe("model");
    expect(CROSS_PROVIDER_SLUGS.has(VENICE_PROVIDER_ID)).toBe(true);
    expect(crossProviderChoices([{ provider: "venice", usable: true }], [], PROVIDER_CATALOG.map((meta) => meta.id))).toEqual(["venice"]);
    expect(providerBalanceCapability(VENICE_PROVIDER_ID)).toMatchObject({ kind: "account_balance", refreshSupported: true });
  });
});

describe("listing Venice models with the Venice key", () => {
  const fetchOf = (response: Response | (() => Promise<never>)) =>
    vi.fn<typeof fetch>(async () => typeof response === "function" ? response() : response);

  it("sends the key only to the fixed list URL, without redirects, cookies or a referrer", async () => {
    const fetchImpl = fetchOf(Response.json({ data: [veniceRow("zai-org-glm-5-2")] }));
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchImpl)).toMatchObject({ ok: true, models: ["zai-org-glm-5-2"] });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith("https://api.venice.ai/api/v1/models?type=text", expect.objectContaining({
      method: "GET", headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json" },
      redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: expect.any(AbortSignal),
    }));
  });

  it.each([null, "", "  ", "two words", "line\nbreak", "x".repeat(8_193)])("sends no request for a missing or malformed key: %j", async key => {
    const fetchImpl = fetchOf(Response.json({ data: [] }));
    const result = await discoverKeyedModels(VENICE_MODEL_LISTING, key, fetchImpl);
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a response that came from another URL or asked to move", async () => {
    const moved = Response.json({ data: [veniceRow("zai-org-glm-5-2")] });
    Object.defineProperties(moved, { redirected: { value: true }, url: { value: "https://attacker.invalid/models" } });
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(moved))).toEqual({
      ok: false, models: [], error: "Venice AI redirected the model listing and the request was refused.",
    });
    const status = new Response(null, { status: 307, headers: { Location: "https://attacker.invalid/" } });
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(status))).toMatchObject({ ok: false, models: [] });
  });

  it("bounds the body, declared or streamed, and reads only JSON", async () => {
    const unreadable = { ok: false, models: [], error: "Venice AI returned a model list AgenC cannot read." };
    const declared = Response.json({ data: [] }, { headers: { "content-length": String(VENICE_MODEL_LISTING.maxBytes + 1) } });
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(declared))).toEqual(unreadable);
    const streamed = new Response(new ReadableStream({ start(controller) {
      const chunk = new Uint8Array(1024 * 1024).fill(0x20);
      for (let index = 0; index < 5; index += 1) controller.enqueue(chunk);
      controller.close();
    } }));
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(streamed))).toEqual(unreadable);
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(new Response("{broken")))).toEqual(unreadable);
    expect(await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(new Response(new Uint8Array([0xff]))))).toEqual(unreadable);
  });

  it("never reflects the server's text or the key", async () => {
    for (const response of [new Response(`${KEY} <b>denied</b>`, { status: 401 }), () => Promise.reject(new Error(`network ${KEY}`))]) {
      const result = await discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchOf(response));
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(JSON.stringify(result)).not.toContain("denied");
    }
  });

  it("stops a list that does not answer in time", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const fetchImpl = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }));
      const pending = discoverKeyedModels(VENICE_MODEL_LISTING, KEY, fetchImpl);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual({ ok: false, models: [], error: "Venice AI did not answer within 10 seconds." });
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** The old preset kept Venice's key in the Custom endpoint's slot. */
function adoption(overrides: Partial<VeniceKeyAdoptionDependencies> & { saved?: Record<string, string> } = {}) {
  const saved: Record<string, string> = { ...(overrides.saved ?? { [CUSTOM_ENDPOINT_API_KEY_ENV]: KEY }) };
  const readKey = vi.fn((name: string) => saved[name]);
  const writeKey = vi.fn((name: string, value: string) => { saved[name] = value; });
  const customBaseUrl = vi.fn(async (): Promise<unknown> => "https://api.venice.ai/api/v1/");
  const dependencies: VeniceKeyAdoptionDependencies = {
    environment: {}, savedKeyNames: () => Object.keys(saved), readKey, writeKey, customBaseUrl, ...overrides,
  };
  return { saved, readKey, writeKey, customBaseUrl, run: () => adoptVeniceCustomEndpointKey(dependencies) };
}

describe("moving from the Venice preset", () => {
  it("copies the Custom endpoint's key to Venice AI, and keeps the Custom endpoint as it was", async () => {
    const { saved, writeKey, readKey, customBaseUrl, run } = adoption();
    expect(await run()).toEqual({ ok: true });
    expect(writeKey).toHaveBeenCalledExactlyOnceWith(VENICE_API_KEY_ENV, KEY);
    expect(readKey).toHaveBeenCalledExactlyOnceWith(CUSTOM_ENDPOINT_API_KEY_ENV);
    expect(customBaseUrl).toHaveBeenCalledTimes(1);
    expect(saved).toEqual({ [CUSTOM_ENDPOINT_API_KEY_ENV]: KEY, [VENICE_API_KEY_ENV]: KEY });
    expect(CUSTOM_ENDPOINT_BASE_URL_SETTING).toBe("providers.openai-compatible.base_url");
  });

  it.each([
    ["a Custom endpoint on another server", { customBaseUrl: async () => "https://my-proxy.example/v1" },
      "The Custom endpoint does not point to Venice, so its key is not copied."],
    ["another Venice path", { customBaseUrl: async () => "https://api.venice.ai/v2" },
      "The Custom endpoint does not point to Venice, so its key is not copied."],
    ["plain HTTP", { customBaseUrl: async () => "http://api.venice.ai/api/v1" },
      "The Custom endpoint does not point to Venice, so its key is not copied."],
    ["an unread setting", { customBaseUrl: async () => { throw new Error("private CLI diagnostics"); } },
      "Could not read the Custom endpoint setting."],
    ["a setting that is not text", { customBaseUrl: async () => null }, "Could not read the Custom endpoint setting."],
    ["no saved Custom endpoint key", { saved: {} }, "The Custom endpoint has no saved key."],
    ["a Venice key already saved", { saved: { [CUSTOM_ENDPOINT_API_KEY_ENV]: KEY, [VENICE_API_KEY_ENV]: "own" } }, "Venice AI already has a key."],
    ["a Venice key in the environment", { environment: { VENICE_API_KEY: "launch" } }, "Venice AI already has a key."],
    ["a Custom endpoint moved by the environment", { environment: { OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:8000/v1" } },
      "The Custom endpoint's key is not used while another server is set for it in the environment."],
    ["a Custom endpoint moved by OPENAI_BASE_URL", { environment: { OPENAI_BASE_URL: "http://127.0.0.1:8000/v1" } },
      "The Custom endpoint's key is not used while another server is set for it in the environment."],
    ["Venice moved by the environment", { environment: { VENICE_BASE_URL: "http://127.0.0.1:8899/api/v1" } },
      "Venice AI is set to another server in the environment, so the key is not copied."],
  ] as const)("copies nothing for %s", async (_name, overrides, error) => {
    const { writeKey, run } = adoption(overrides as Partial<VeniceKeyAdoptionDependencies> & { saved?: Record<string, string> });
    expect(await run()).toEqual({ ok: false, error });
    expect(writeKey).not.toHaveBeenCalled();
  });

  it("reads no key before every other check passed, and reports a locked one in fixed words", async () => {
    const moved = adoption({ customBaseUrl: async () => "https://my-proxy.example/v1" });
    await moved.run();
    expect(moved.readKey).not.toHaveBeenCalled();
    const locked = adoption({ readKey: () => { throw new Error(`keychain ${KEY}`); } });
    const result = await locked.run();
    expect(result).toEqual({ ok: false, error: "The saved Custom endpoint key could not be read from secure storage." });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(locked.writeKey).not.toHaveBeenCalled();
  });

  it("never replaces a Venice key saved while it read the setting", async () => {
    const state = adoption();
    const later = adoption({
      customBaseUrl: async () => { state.saved[VENICE_API_KEY_ENV] = "saved-meanwhile"; return VENICE_API_BASE_URL; },
      savedKeyNames: () => Object.keys(state.saved), readKey: state.readKey, writeKey: state.writeKey,
    });
    expect(await later.run()).toEqual({ ok: false, error: "Venice AI already has a key." });
    expect(state.writeKey).not.toHaveBeenCalled();
    expect(state.saved[VENICE_API_KEY_ENV]).toBe("saved-meanwhile");
  });

  it("says a failed save in fixed words", async () => {
    const { run } = adoption({ writeKey: () => { throw new Error(`storage ${KEY}`); } });
    expect(await run()).toEqual({ ok: false, error: "The key could not be saved for Venice AI. Try again." });
  });

  it("offers the copy on the Venice card only where it would succeed", () => {
    const base = {
      providerId: VENICE_PROVIDER_ID, entry: { provider: "venice", status: "unusable", usable: false, keyEnvVar: VENICE_API_KEY_ENV },
      storedKeys: [CUSTOM_ENDPOINT_API_KEY_ENV], withheldKeys: [], compatBaseUrl: "https://api.venice.ai/api/v1/",
    } as const;
    expect(veniceKeyOffer(base)).toBe(true);
    expect(veniceKeyOffer({ ...base, entry: undefined })).toBe(true);
    expect(veniceKeyOffer({ ...base, providerId: "openai-compatible" })).toBe(false);
    expect(veniceKeyOffer({ ...base, storedKeys: [CUSTOM_ENDPOINT_API_KEY_ENV, VENICE_API_KEY_ENV] })).toBe(false);
    expect(veniceKeyOffer({ ...base, storedKeys: [] })).toBe(false);
    expect(veniceKeyOffer({ ...base, entry: { ...base.entry, usable: true } })).toBe(false);
    expect(veniceKeyOffer({ ...base, compatBaseUrl: "https://my-proxy.example/v1" })).toBe(false);
    expect(veniceKeyOffer({ ...base, compatBaseUrl: null })).toBe(false);
    expect(veniceKeyOffer({ ...base, withheldKeys: [{ key: CUSTOM_ENDPOINT_API_KEY_ENV, providers: ["openai-compatible"],
      reason: "saved", variable: "OPENAI_COMPATIBLE_BASE_URL" }] })).toBe(false);
    expect(isVeniceEndpoint(" https://api.venice.ai/api/v1// ")).toBe(true);
    expect(isVeniceEndpoint("https://api.venice.ai/api/v1/models")).toBe(false);
  });
});

describe("the Venice card in the providers list", () => {
  const api = (overrides: Partial<ProvidersPaneApi> = {}): ProvidersPaneApi => ({
    entries: [
      { provider: "venice", status: "usable", usable: true, keyEnvVar: VENICE_API_KEY_ENV },
      { provider: "openai-compatible", status: "usable", usable: true, keyEnvVar: CUSTOM_ENDPOINT_API_KEY_ENV },
    ],
    error: null, storedKeys: [VENICE_API_KEY_ENV], onSetKey: () => {}, onDeleteKey: () => {},
    grokAccount: null, grokBusy: false, grokError: null, grokProgress: null, onGrokSignIn: () => {}, onGrokSignOut: () => {},
    openaiAccount: null, openaiBusy: false, openaiError: null, openaiAuthMode: null, openaiAuthModeKnown: true,
    credentialGeneration: 0, openaiCredentialGeneration: 0, onOpenaiSignIn: null, onOpenaiSignOut: () => {},
    onProbeCloud: async () => ({ ok: true, models: [] }), onProbeLocal: async () => ({ ok: true, models: [] }),
    onSaveLocalUrl: async () => {}, compatBaseUrl: VENICE_API_BASE_URL,
    defaultProvider: "openai-compatible", defaultModel: "zai-org-glm-5-2", onUseProvider: () => {},
    ...overrides,
  });

  it("leads the list while it offers the old preset's key, and stands with the others when it does not", () => {
    const first = (overrides: Partial<ProvidersPaneApi>): string | undefined => /data-provider="([^"]+)"/u.exec(renderToStaticMarkup(createElement(ProvidersPane, { api: api(overrides) })))?.[1];
    const offered = { entries: [], storedKeys: [CUSTOM_ENDPOINT_API_KEY_ENV], onAdoptVeniceKey: async () => ({ ok: true as const }) };
    expect(first(offered)).toBe("venice");
    expect(first({ ...offered, compatBaseUrl: "https://my-proxy.example/v1" })).toBe("openai");
    expect(first({ ...offered, storedKeys: [] })).toBe("openai");
  });

  it("is a key-only cloud card of its own, connected by Venice's entry, while the old default stays on the Custom endpoint", () => {
    const markup = renderToStaticMarkup(createElement(ProvidersPane, { api: api() }));
    const card = /<div class="prov-row-wrap prov-card([^"]*)" data-provider="venice"[^>]*>([\s\S]*?)<\/button>/u.exec(markup);
    expect(card?.[1]).toBe(" prov-card-api-only");
    expect(card?.[2]).toContain("Venice AI");
    expect(card?.[2]).toContain("connected");
    // A person on the old preset keeps the Custom endpoint as their default.
    expect(card?.[2]).not.toContain("prov-default-chip");
    expect(markup.match(/data-provider="venice"/gu)).toHaveLength(1);
    expect(markup).not.toContain("Use this endpoint");
  });
});
