import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PROVIDER_ENDPOINT_ENV_NAMES,
  PROVIDER_SECRET_ENV_NAMES,
  providerEnvOverrides,
  publicEndpointHold,
  scrubProviderSecrets,
  withheldProviderKeys,
} from "../src/main/providerEnvOverrides.js";

/**
 * The pairing Core defines at the pinned commit, restated here so the
 * implementation's table is checked against it rather than against itself.
 * Keys and base URLs are in the order Core tries them: credentials and
 * `baseURLEnvVars` from runtime/src/llm/registry/provider-info.ts, read with
 * firstEnvironmentMatch (llm/registry/provider-ingress.ts), except that
 * ANTHROPIC_AUTH_TOKEN wins over ANTHROPIC_API_KEY (llm/provider-options.ts).
 * Companions come from docs/reference/env.md and the Core readers
 * (llm/provider-options.ts for organization and project, llm/provider-request.ts
 * for the OpenAI-compatible auth header, scheme, format and Azure version).
 * Families are the key and
 * base URL names that go together where a provider has more than one pair.
 */
const CORE_PROVIDER_ENDPOINTS: readonly {
  readonly provider: string;
  readonly keys: readonly string[];
  readonly baseUrls: readonly string[];
  readonly companions?: readonly string[];
  readonly families?: readonly (readonly string[])[];
}[] = [
  { provider: "grok", keys: ["XAI_API_KEY", "GROK_API_KEY"], baseUrls: ["XAI_BASE_URL", "GROK_BASE_URL"],
    families: [["XAI_API_KEY", "XAI_BASE_URL"], ["GROK_API_KEY", "GROK_BASE_URL"]] },
  { provider: "openai", keys: ["OPENAI_API_KEY"], baseUrls: ["OPENAI_BASE_URL", "OPENAI_API_BASE"],
    companions: ["OPENAI_ORGANIZATION", "OPENAI_PROJECT", "OPENAI_AUTH_HEADER", "OPENAI_AUTH_SCHEME", "OPENAI_API_FORMAT", "AZURE_OPENAI_API_VERSION"] },
  { provider: "openai-compatible", keys: ["OPENAI_COMPATIBLE_API_KEY", "OPENAI_API_KEY"],
    baseUrls: ["OPENAI_COMPATIBLE_BASE_URL", "OPENAI_BASE_URL", "OPENAI_API_BASE"],
    companions: ["OPENAI_AUTH_HEADER", "OPENAI_AUTH_SCHEME", "OPENAI_API_FORMAT", "AZURE_OPENAI_API_VERSION"],
    families: [["OPENAI_COMPATIBLE_API_KEY", "OPENAI_COMPATIBLE_BASE_URL"], ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"]] },
  { provider: "anthropic", keys: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"], baseUrls: ["ANTHROPIC_BASE_URL"] },
  { provider: "lmstudio", keys: ["LMSTUDIO_API_KEY"], baseUrls: ["LMSTUDIO_BASE_URL"] },
  { provider: "openrouter", keys: ["OPENROUTER_API_KEY"], baseUrls: ["OPENROUTER_BASE_URL"] },
  { provider: "venice", keys: ["VENICE_API_KEY"], baseUrls: ["VENICE_BASE_URL"] },
  // ABLITERATION_API_KEY_ENV_VARS and ABLITERATION_BASE_URL_ENV_VARS (llm/registry/abliteration-models.ts).
  { provider: "abliteration", keys: ["ABLIT_KEY", "ABLITERATION_API_KEY"], baseUrls: ["ABLITERATION_BASE_URL"] },
  { provider: "groq", keys: ["GROQ_API_KEY"], baseUrls: ["GROQ_BASE_URL"] },
  { provider: "deepseek", keys: ["DEEPSEEK_API_KEY"], baseUrls: ["DEEPSEEK_BASE_URL"] },
  { provider: "meta", keys: ["MODEL_API_KEY"], baseUrls: ["META_BASE_URL"] },
  { provider: "qwen", keys: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"], baseUrls: ["DASHSCOPE_BASE_URL", "QWEN_BASE_URL"],
    families: [["DASHSCOPE_API_KEY", "DASHSCOPE_BASE_URL"], ["QWEN_API_KEY", "QWEN_BASE_URL"]] },
  { provider: "qwen-token-plan", keys: ["QWEN_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_API_KEY"],
    baseUrls: ["QWEN_TOKEN_PLAN_BASE_URL", "DASHSCOPE_TOKEN_PLAN_BASE_URL"],
    families: [["QWEN_TOKEN_PLAN_API_KEY", "QWEN_TOKEN_PLAN_BASE_URL"], ["DASHSCOPE_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_BASE_URL"]] },
  { provider: "cerebras", keys: ["CEREBRAS_API_KEY"], baseUrls: ["CEREBRAS_BASE_URL"] },
  { provider: "zai", keys: ["ZAI_API_KEY"], baseUrls: ["ZAI_BASE_URL"] },
  { provider: "zai-coding-plan", keys: ["ZAI_CODING_PLAN_API_KEY"], baseUrls: ["ZAI_CODING_PLAN_BASE_URL"] },
  { provider: "gemini", keys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], baseUrls: ["GEMINI_BASE_URL"] },
  { provider: "mistral", keys: ["MISTRAL_API_KEY"], baseUrls: ["MISTRAL_BASE_URL"] },
  { provider: "nvidia-nim", keys: ["NVIDIA_API_KEY"], baseUrls: ["NVIDIA_BASE_URL"] },
  { provider: "minimax", keys: ["MINIMAX_API_KEY"], baseUrls: ["MINIMAX_BASE_URL"] },
  { provider: "github", keys: ["GITHUB_TOKEN", "GH_TOKEN"], baseUrls: ["GITHUB_BASE_URL"] },
];
/** Core fixes these endpoints: no environment variable moves them. */
const FIXED_ENDPOINT_KEYS = ["MOONSHOT_API_KEY", "OLLAMA_API_KEY"];
/** OpenAI-compatible also reads OPENAI_API_KEY, which is OpenAI's own key. */
const sharedPair = (provider: string, key: string, baseUrl: string) =>
  provider === "openai-compatible" && key === "OPENAI_API_KEY" && baseUrl === "OPENAI_COMPATIBLE_BASE_URL";

const launchKey = (name: string) => `launch-${name.toLowerCase()}-fixture`;
const savedKey = (name: string) => `saved-${name.toLowerCase()}-fixture`;
const endpoint = (name: string) => `http://127.0.0.1:8799/${name.toLowerCase()}`;
const keyPairs = CORE_PROVIDER_ENDPOINTS.flatMap(({ provider, keys, baseUrls }) =>
  keys.flatMap(key => baseUrls.map(baseUrl => ({ provider, key, baseUrl }))));
const companionPairs = CORE_PROVIDER_ENDPOINTS.flatMap(({ provider, keys, companions = [] }) =>
  keys.flatMap(key => companions.map(companion => ({ provider, key, companion }))));

type Environment = Readonly<Record<string, string | undefined>>;
const set = (value: string | undefined) => value !== undefined && value.trim() !== "" && value.trim().toLowerCase() !== "undefined";
/** The key and base URL Core picks for each provider from a session environment. */
function corePicks(environment: Environment) {
  return CORE_PROVIDER_ENDPOINTS.map(({ provider, keys, baseUrls }) => ({
    provider, key: keys.find(name => set(environment[name])), baseUrl: baseUrls.find(name => set(environment[name])),
  }));
}
function family(provider: string, name: string): readonly string[] {
  const table = CORE_PROVIDER_ENDPOINTS.find(entry => entry.provider === provider)!;
  return table.families?.find(names => names.includes(name)) ?? [...table.keys, ...table.baseUrls];
}
/** Every provider must get a key and base URL that go together, or no key. */
function expectCorePairsBelong(launch: Environment, saved: Environment, label: string) {
  const overrides = providerEnvOverrides(launch, saved as Record<string, string>);
  const withheld = withheldProviderKeys(launch, Object.keys(saved));
  const picks = corePicks(overrides);
  for (const { provider, key, baseUrl } of picks) {
    if (key === undefined) continue;
    const context = `${label}: ${provider} picks ${key} and ${baseUrl ?? "its public endpoint"}`;
    if (overrides[key] === saved[key]) {
      expect(baseUrl, context).toBeUndefined();
      continue;
    }
    if (baseUrl !== undefined) {
      const own = family(provider, key), target = family(provider, baseUrl);
      const fits = own.includes(baseUrl) || (!own.some(name => name.includes("BASE") && set(launch[name])) &&
        !target.some(name => !name.includes("BASE") && (set(launch[name]) || saved[name] !== undefined)));
      expect(fits, context).toBe(true);
    } else {
      expect(picks.some(other => other.key === key && other.baseUrl !== undefined), context).toBe(false);
    }
  }
  for (const name of PROVIDER_SECRET_ENV_NAMES) {
    const dropped = (set(launch[name]) && overrides[name] === undefined) || (saved[name] !== undefined && overrides[name] !== saved[name]);
    if (dropped) expect(withheld.some(entry => entry.key === name), `${label}: ${name} is dropped without a notice`).toBe(true);
  }
}

describe("providerEnvOverrides", () => {
  it("forwards only canonical provider secrets from the Desktop environment", () => {
    expect(
      providerEnvOverrides({
        CEREBRAS_API_KEY: "cerebras-launch-key",
        ZAI_API_KEY: "zai-launch-key",
        ZAI_CODING_PLAN_API_KEY: "zai-coding-plan-launch-key",
        OPENAI_API_KEY: "openai-launch-key",
        UNRELATED_API_KEY: "must-not-cross-the-session-boundary",
        GROQ_API_KEY: "",
      }),
    ).toEqual({
      CEREBRAS_API_KEY: "cerebras-launch-key",
      ZAI_API_KEY: "zai-launch-key",
      ZAI_CODING_PLAN_API_KEY: "zai-coding-plan-launch-key",
      OPENAI_API_KEY: "openai-launch-key",
    });
    expect(PROVIDER_SECRET_ENV_NAMES).toContain("CEREBRAS_API_KEY");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain("ZAI_API_KEY");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain("ZAI_CODING_PLAN_API_KEY");
    expect(PROVIDER_SECRET_ENV_NAMES).toContain("ANTHROPIC_AUTH_TOKEN");
  });

  it("lets a key saved in the app override the launch environment", () => {
    expect(
      providerEnvOverrides(
        { CEREBRAS_API_KEY: "stale-launch-key" },
        { CEREBRAS_API_KEY: "current-stored-key" },
      ),
    ).toEqual({ CEREBRAS_API_KEY: "current-stored-key" });
  });

  it("drops unsupported stored slots instead of injecting arbitrary environment", () => {
    expect(
      providerEnvOverrides(
        { OPENAI_API_KEY: "launch-key" },
        {
          OPENAI_API_KEY: "stored-key",
          OPENAI_BASE_URL: "https://credential-capture.invalid",
          HTTPS_PROXY: "https://proxy.invalid",
          NODE_OPTIONS: "--require=/tmp/untrusted.js",
          RANDOM_SECRET: "not-a-provider-slot",
        },
      ),
    ).toEqual({ OPENAI_API_KEY: "stored-key" });
  });

  it("fails closed when a saved provider slot cannot be decrypted", () => {
    expect(
      providerEnvOverrides(
        {
          OPENAI_API_KEY: "older-launch-key",
          CEREBRAS_API_KEY: "usable-launch-key",
        },
        {},
        ["OPENAI_API_KEY"],
      ),
    ).toEqual({ CEREBRAS_API_KEY: "usable-launch-key" });
  });

  it("scrubs launch-time and legacy stored secrets from management commands", () => {
    expect(
      scrubProviderSecrets(
        {
          PATH: "/usr/bin",
          CEREBRAS_API_KEY: "launch-key",
          ANTHROPIC_AUTH_TOKEN: "launch-token",
          AGENC_XAI_API_KEY: "legacy-key",
          FEATURE_FLAG: "enabled",
        },
        ["AGENC_XAI_API_KEY", "HISTORICAL_PROVIDER_KEY"],
      ),
    ).toEqual({ PATH: "/usr/bin", FEATURE_FLAG: "enabled" });
  });
});

describe("provider endpoints travel with their keys", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("sends the proxy's key and base URL together (load test F3)", () => {
    expect(providerEnvOverrides({
      OPENAI_API_KEY: launchKey("OPENAI_API_KEY"),
      OPENAI_BASE_URL: "http://127.0.0.1:8800/v1",
    })).toEqual({
      OPENAI_API_KEY: launchKey("OPENAI_API_KEY"),
      OPENAI_BASE_URL: "http://127.0.0.1:8800/v1",
    });
  });

  it.each(keyPairs.filter(({ provider, key, baseUrl }) => !sharedPair(provider, key, baseUrl)))(
    "forwards $key with $baseUrl for $provider", ({ key, baseUrl }) => {
    const overrides = providerEnvOverrides({ [key]: launchKey(key), [baseUrl]: endpoint(baseUrl) });
    expect(overrides[key]).toBe(launchKey(key));
    expect(overrides[baseUrl]).toBe(endpoint(baseUrl));
  });

  it.each(companionPairs)("forwards $companion with $key for $provider", ({ key, companion }) => {
    const overrides = providerEnvOverrides({ [key]: launchKey(key), [companion]: `${companion.toLowerCase()}-fixture` });
    expect(overrides[key]).toBe(launchKey(key));
    expect(overrides[companion]).toBe(`${companion.toLowerCase()}-fixture`);
  });

  it.each(keyPairs.flatMap(pair => [
    { ...pair, launch: true, saved: false },
    { ...pair, launch: true, saved: true },
    { ...pair, launch: false, saved: true },
    { ...pair, launch: true, saved: "unreadable" as const },
  ]))("never sends $key without $baseUrl, or with it from another source (launch $launch, saved $saved)", ({ key, baseUrl, launch, saved }) => {
    const environment = { [baseUrl]: endpoint(baseUrl), ...(launch ? { [key]: launchKey(key) } : {}) };
    const overrides = saved === "unreadable"
      ? providerEnvOverrides(environment, {}, [key])
      : providerEnvOverrides(environment, saved ? { [key]: savedKey(key) } : {});
    // A key from the launch environment goes only to that environment's endpoint.
    if (overrides[key] === launchKey(key)) expect(overrides[baseUrl]).toBe(endpoint(baseUrl));
    // A key saved in the app carries no endpoint, so it never meets one from the environment.
    if (overrides[key] === savedKey(key)) expect(overrides[baseUrl]).toBeUndefined();
    if (overrides[baseUrl] !== undefined) expect(overrides[key] ?? launchKey(key)).toBe(launchKey(key));
  });

  // abliteration.ai: two key names Core tries in order, both paired with one base URL.
  it.each(CORE_PROVIDER_ENDPOINTS.filter(({ families, provider }) => families !== undefined || provider === "openai" || provider === "abliteration"))(
    "pairs every key and base URL of $provider the way Core resolves them", ({ provider, keys, baseUrls }) => {
    const names = [...keys, ...baseUrls];
    for (let mask = 0; mask < 1 << names.length; mask += 1) {
      const launch = Object.fromEntries(names.filter((_name, index) => mask & (1 << index))
        .map(name => [name, name.includes("BASE") ? endpoint(name) : launchKey(name)]));
      for (const saved of [{}, ...keys.map(name => ({ [name]: savedKey(name) }))]) {
        expectCorePairsBelong(launch, saved, `${provider} ${Object.keys(launch).join("+") || "nothing"} saved ${Object.keys(saved).join("+") || "none"}`);
      }
    }
  });

  it.each([
    [{ XAI_API_KEY: "x", GROK_API_KEY: "g", GROK_BASE_URL: "http://127.0.0.1:8801/v1" },
      { GROK_API_KEY: "g", GROK_BASE_URL: "http://127.0.0.1:8801/v1" },
      { key: "XAI_API_KEY", providers: ["grok"], reason: "alias", variable: "GROK_BASE_URL", partnerKey: "GROK_API_KEY" }],
    [{ DASHSCOPE_API_KEY: "d", QWEN_API_KEY: "q", QWEN_BASE_URL: "http://127.0.0.1:8801/v1" },
      { QWEN_API_KEY: "q", QWEN_BASE_URL: "http://127.0.0.1:8801/v1" },
      { key: "DASHSCOPE_API_KEY", providers: ["qwen"], reason: "alias", variable: "QWEN_BASE_URL", partnerKey: "QWEN_API_KEY" }],
    [{ QWEN_TOKEN_PLAN_API_KEY: "q", DASHSCOPE_TOKEN_PLAN_API_KEY: "d", DASHSCOPE_TOKEN_PLAN_BASE_URL: "http://127.0.0.1:8801/v1" },
      { DASHSCOPE_TOKEN_PLAN_API_KEY: "d", DASHSCOPE_TOKEN_PLAN_BASE_URL: "http://127.0.0.1:8801/v1" },
      { key: "QWEN_TOKEN_PLAN_API_KEY", providers: ["qwen-token-plan"], reason: "alias", variable: "DASHSCOPE_TOKEN_PLAN_BASE_URL", partnerKey: "DASHSCOPE_TOKEN_PLAN_API_KEY" }],
    [{ OPENAI_COMPATIBLE_API_KEY: "c", OPENAI_API_KEY: "o", OPENAI_BASE_URL: "http://127.0.0.1:8801/v1" },
      { OPENAI_API_KEY: "o", OPENAI_BASE_URL: "http://127.0.0.1:8801/v1" },
      { key: "OPENAI_COMPATIBLE_API_KEY", providers: ["openai-compatible"], reason: "alias", variable: "OPENAI_BASE_URL", partnerKey: "OPENAI_API_KEY" }],
    [{ GROK_API_KEY: "g", XAI_BASE_URL: "http://127.0.0.1:8801/v1", GROK_BASE_URL: "http://127.0.0.1:8802/v1" }, {},
      { key: "GROK_API_KEY", providers: ["grok"], reason: "alias", variable: "XAI_BASE_URL", partnerKey: "XAI_API_KEY", ownUrl: "GROK_BASE_URL" }],
  ])("does not send an alias key to a base URL set for another key (Codex review P1): %j", (launch, expected, notice) => {
    expect(providerEnvOverrides(launch)).toEqual(expected);
    expect(withheldProviderKeys(launch, [])).toEqual([notice]);
  });

  it("keeps a lone key with the one base URL set, whichever alias names they use", () => {
    for (const launch of [
      { XAI_API_KEY: "x", GROK_BASE_URL: "http://127.0.0.1:8801/v1" },
      { GROK_API_KEY: "g", XAI_BASE_URL: "http://127.0.0.1:8801/v1" },
      { QWEN_API_KEY: "q", DASHSCOPE_BASE_URL: "http://127.0.0.1:8801/v1" },
      { OPENAI_COMPATIBLE_API_KEY: "c", OPENAI_BASE_URL: "http://127.0.0.1:8801/v1" },
    ]) {
      expect(providerEnvOverrides(launch)).toEqual(launch);
      expect(withheldProviderKeys(launch, [])).toEqual([]);
    }
  });

  it("never sends a shared key to a public endpoint while a base URL Core pairs it with is set (Codex review P1)", () => {
    const compatible = { OPENAI_API_KEY: "o", OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:8801/v1" };
    expect(providerEnvOverrides(compatible)).toEqual({});
    const shared = { key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"], reason: "shared",
      variable: "OPENAI_COMPATIBLE_BASE_URL", partnerKey: "OPENAI_COMPATIBLE_API_KEY" };
    expect(withheldProviderKeys(compatible, [])).toEqual([shared]);
    expect(publicEndpointHold("OPENAI_API_KEY", compatible, [])).toEqual({ variable: "OPENAI_COMPATIBLE_BASE_URL", withheld: shared });
    // With its own key the compatible endpoint never reads OPENAI_API_KEY, which stays OpenAI's.
    const separate = { ...compatible, OPENAI_COMPATIBLE_API_KEY: "c" };
    expect(providerEnvOverrides(separate)).toEqual(separate);
    expect(publicEndpointHold("OPENAI_API_KEY", separate, [])).toBeUndefined();
    // Core would pick the compatible base URL before OpenAI's own for the fallback key.
    const both = { ...compatible, OPENAI_BASE_URL: "http://127.0.0.1:8802/v1" };
    expect(providerEnvOverrides(both)).toEqual({});
    expect(withheldProviderKeys(both, [])).toEqual([{ key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"],
      reason: "alias", variable: "OPENAI_COMPATIBLE_BASE_URL", partnerKey: "OPENAI_COMPATIBLE_API_KEY", ownUrl: "OPENAI_BASE_URL" }]);
  });

  it("uses the environment's key, not the saved one, for a provider the environment points elsewhere", () => {
    const environment = { OPENAI_API_KEY: launchKey("OPENAI_API_KEY"), OPENAI_BASE_URL: endpoint("OPENAI_BASE_URL") };
    expect(providerEnvOverrides(environment, { OPENAI_API_KEY: savedKey("OPENAI_API_KEY") })).toEqual(environment);
    expect(providerEnvOverrides({ OPENAI_BASE_URL: endpoint("OPENAI_BASE_URL") }, { OPENAI_API_KEY: savedKey("OPENAI_API_KEY") })).toEqual({});
    // A Custom endpoint key saved in the app would otherwise follow OPENAI_BASE_URL,
    // which Core reads for the compatible provider before its configured URL.
    expect(providerEnvOverrides(environment, { OPENAI_COMPATIBLE_API_KEY: savedKey("OPENAI_COMPATIBLE_API_KEY") })).toEqual(environment);
  });

  it("keeps keys saved in the app working as today when no base URL is set", () => {
    const saved = Object.fromEntries(PROVIDER_SECRET_ENV_NAMES.map(name => [name, savedKey(name)]));
    expect(providerEnvOverrides({ PATH: "/usr/bin" }, saved)).toEqual(saved);
    expect(providerEnvOverrides({ OPENAI_ORGANIZATION: "org-fixture" }, { OPENAI_API_KEY: savedKey("OPENAI_API_KEY") }))
      .toEqual({ OPENAI_API_KEY: savedKey("OPENAI_API_KEY") });
    // A compatible endpoint in the environment does not govern the OpenAI key saved here.
    expect(providerEnvOverrides(
      { OPENAI_COMPATIBLE_BASE_URL: endpoint("OPENAI_COMPATIBLE_BASE_URL"), OPENAI_COMPATIBLE_API_KEY: launchKey("OPENAI_COMPATIBLE_API_KEY") },
      { OPENAI_API_KEY: savedKey("OPENAI_API_KEY") },
    )).toEqual({
      OPENAI_API_KEY: savedKey("OPENAI_API_KEY"),
      OPENAI_COMPATIBLE_API_KEY: launchKey("OPENAI_COMPATIBLE_API_KEY"),
      OPENAI_COMPATIBLE_BASE_URL: endpoint("OPENAI_COMPATIBLE_BASE_URL"),
    });
  });

  it("does not move a sign-in or a keyless provider to an endpoint no key came with", () => {
    expect(providerEnvOverrides({
      OPENAI_BASE_URL: endpoint("OPENAI_BASE_URL"), XAI_BASE_URL: endpoint("XAI_BASE_URL"),
      OPENAI_ORGANIZATION: "org-fixture", AWS_REGION: "eu-west-1", OLLAMA_BASE_URL: endpoint("OLLAMA_BASE_URL"),
    })).toEqual({});
  });

  it("treats blank and literal undefined endpoints as unset, as Core does", () => {
    for (const blank of ["", "   ", "undefined", " Undefined "]) {
      expect(providerEnvOverrides({ OPENAI_BASE_URL: blank }, { OPENAI_API_KEY: savedKey("OPENAI_API_KEY") }))
        .toEqual({ OPENAI_API_KEY: savedKey("OPENAI_API_KEY") });
      expect(publicEndpointHold("OPENAI_API_KEY", { OPENAI_BASE_URL: blank, OPENAI_API_KEY: "o" }, [])).toBeUndefined();
    }
  });

  it("names the saved keys a base URL holds back, never a value", () => {
    const environment = {
      OPENAI_BASE_URL: endpoint("OPENAI_BASE_URL"), DEEPSEEK_API_KEY: launchKey("DEEPSEEK_API_KEY"),
      GEMINI_BASE_URL: endpoint("GEMINI_BASE_URL"),
    };
    const withheld = withheldProviderKeys(environment, [
      "OPENAI_API_KEY", "OPENAI_COMPATIBLE_API_KEY", "GOOGLE_API_KEY", "DEEPSEEK_API_KEY", "MOONSHOT_API_KEY", "OPENAI_BASE_URL",
    ]);
    expect(withheld).toEqual([
      { key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"], reason: "saved", variable: "OPENAI_BASE_URL" },
      { key: "OPENAI_COMPATIBLE_API_KEY", providers: ["openai-compatible"], reason: "saved", variable: "OPENAI_BASE_URL" },
      { key: "GOOGLE_API_KEY", providers: ["gemini"], reason: "saved", variable: "GEMINI_BASE_URL" },
    ]);
    expect(withheldProviderKeys({ PATH: "/usr/bin" }, PROVIDER_SECRET_ENV_NAMES)).toEqual([]);
    expect(publicEndpointHold("OPENAI_API_KEY", { OPENAI_API_KEY: "o", OPENAI_API_BASE: endpoint("OPENAI_API_BASE") }, []))
      .toEqual({ variable: "OPENAI_API_BASE" });
    for (const name of FIXED_ENDPOINT_KEYS) {
      expect(publicEndpointHold(name, Object.fromEntries([...PROVIDER_ENDPOINT_ENV_NAMES.map(variable => [variable, endpoint(variable)]), [name, "k"]]), [])).toBeUndefined();
    }
  });

  it("covers exactly the credentials and endpoint variables Core pairs", () => {
    expect([...PROVIDER_SECRET_ENV_NAMES].sort()).toEqual(
      [...new Set([...CORE_PROVIDER_ENDPOINTS.flatMap(({ keys }) => keys), ...FIXED_ENDPOINT_KEYS])].sort());
    expect([...PROVIDER_ENDPOINT_ENV_NAMES].sort()).toEqual([...new Set(CORE_PROVIDER_ENDPOINTS.flatMap(
      ({ baseUrls, companions = [] }) => [...baseUrls, ...companions]))].sort());
    for (const name of PROVIDER_ENDPOINT_ENV_NAMES) expect(PROVIDER_SECRET_ENV_NAMES).not.toContain(name);
  });

  it("never logs or returns a key value", () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map(method => vi.spyOn(console, method).mockImplementation(() => {}));
    const environment = Object.fromEntries([
      ...PROVIDER_SECRET_ENV_NAMES.map(name => [name, launchKey(name)]),
      ...PROVIDER_ENDPOINT_ENV_NAMES.map(name => [name, endpoint(name)]),
    ]);
    const saved = Object.fromEntries(PROVIDER_SECRET_ENV_NAMES.map(name => [name, savedKey(name)]));
    providerEnvOverrides(environment, saved);
    const reported = JSON.stringify([withheldProviderKeys(environment, PROVIDER_SECRET_ENV_NAMES),
      ...PROVIDER_SECRET_ENV_NAMES.map(name => publicEndpointHold(name, environment, PROVIDER_SECRET_ENV_NAMES))]);
    for (const name of PROVIDER_SECRET_ENV_NAMES) {
      expect(reported).not.toContain(launchKey(name));
      expect(reported).not.toContain(savedKey(name));
    }
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });
});
