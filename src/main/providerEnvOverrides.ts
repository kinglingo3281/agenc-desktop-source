import type { WithheldProviderKey } from "../shared/withheldProviderKey.js";

/**
 * One provider's credentials and the endpoint settings that go with them, as
 * Core pairs them: credentials and `baseURLEnvVars` from Core's provider
 * registry (runtime/src/llm/registry/provider-info.ts), companions from
 * docs/reference/env.md and the Core code that reads them. Every name here is
 * on Core's client session allowlist (AGENC_DAEMON_CLIENT_ENV_KEYS).
 *
 * Keys and base URLs are listed in the order Core tries them: Core takes the
 * first set key and the first set base URL (firstEnvironmentMatch in
 * llm/registry/provider-ingress.ts), whichever names they carry.
 */
export interface ProviderEnvironmentGroup {
  readonly provider: string;
  /** Credentials in the order Core tries them. */
  readonly keys: readonly string[];
  /** Keys in `keys` that belong to another provider; Core also reads them here. */
  readonly sharedKeys?: readonly string[];
  /** Variables that move the provider off its default endpoint, in Core's order. */
  readonly baseUrls: readonly string[];
  /** Headers, API version or region Core sends to that endpoint with the key. */
  readonly companions?: readonly string[];
  /** Key and base URL names that go together, where a provider has several pairs. */
  readonly families?: readonly (readonly string[])[];
}

const OPENAI_REQUEST_SHAPE = [
  "OPENAI_AUTH_HEADER",
  "OPENAI_AUTH_SCHEME",
  "OPENAI_API_FORMAT",
  "AZURE_OPENAI_API_VERSION",
] as const;

export const PROVIDER_ENV_GROUPS: readonly ProviderEnvironmentGroup[] = Object.freeze([
  {
    provider: "grok",
    keys: ["XAI_API_KEY", "GROK_API_KEY"],
    baseUrls: ["XAI_BASE_URL", "GROK_BASE_URL"],
    families: [["XAI_API_KEY", "XAI_BASE_URL"], ["GROK_API_KEY", "GROK_BASE_URL"]],
  },
  {
    provider: "openai",
    keys: ["OPENAI_API_KEY"],
    baseUrls: ["OPENAI_BASE_URL", "OPENAI_API_BASE"],
    companions: ["OPENAI_ORGANIZATION", "OPENAI_PROJECT", ...OPENAI_REQUEST_SHAPE],
  },
  {
    provider: "openai-compatible",
    keys: ["OPENAI_COMPATIBLE_API_KEY", "OPENAI_API_KEY"],
    sharedKeys: ["OPENAI_API_KEY"],
    baseUrls: ["OPENAI_COMPATIBLE_BASE_URL", "OPENAI_BASE_URL", "OPENAI_API_BASE"],
    companions: OPENAI_REQUEST_SHAPE,
    families: [
      ["OPENAI_COMPATIBLE_API_KEY", "OPENAI_COMPATIBLE_BASE_URL"],
      ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE"],
    ],
  },
  // An ANTHROPIC_AUTH_TOKEN in the environment wins over ANTHROPIC_API_KEY
  // (llm/provider-options.ts).
  { provider: "anthropic", keys: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"], baseUrls: ["ANTHROPIC_BASE_URL"] },
  { provider: "lmstudio", keys: ["LMSTUDIO_API_KEY"], baseUrls: ["LMSTUDIO_BASE_URL"] },
  // Ollama Cloud and Kimi have fixed endpoints in Core.
  { provider: "ollama-cloud", keys: ["OLLAMA_API_KEY"], baseUrls: [] },
  { provider: "openrouter", keys: ["OPENROUTER_API_KEY"], baseUrls: ["OPENROUTER_BASE_URL"] },
  { provider: "groq", keys: ["GROQ_API_KEY"], baseUrls: ["GROQ_BASE_URL"] },
  { provider: "deepseek", keys: ["DEEPSEEK_API_KEY"], baseUrls: ["DEEPSEEK_BASE_URL"] },
  { provider: "gemini", keys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], baseUrls: ["GEMINI_BASE_URL"] },
  { provider: "mistral", keys: ["MISTRAL_API_KEY"], baseUrls: ["MISTRAL_BASE_URL"] },
  { provider: "nvidia-nim", keys: ["NVIDIA_API_KEY"], baseUrls: ["NVIDIA_BASE_URL"] },
  { provider: "minimax", keys: ["MINIMAX_API_KEY"], baseUrls: ["MINIMAX_BASE_URL"] },
  { provider: "kimi", keys: ["MOONSHOT_API_KEY"], baseUrls: [] },
  { provider: "meta", keys: ["MODEL_API_KEY"], baseUrls: ["META_BASE_URL"] },
  {
    provider: "qwen",
    keys: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"],
    baseUrls: ["DASHSCOPE_BASE_URL", "QWEN_BASE_URL"],
    families: [["DASHSCOPE_API_KEY", "DASHSCOPE_BASE_URL"], ["QWEN_API_KEY", "QWEN_BASE_URL"]],
  },
  {
    provider: "qwen-token-plan",
    keys: ["QWEN_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_API_KEY"],
    baseUrls: ["QWEN_TOKEN_PLAN_BASE_URL", "DASHSCOPE_TOKEN_PLAN_BASE_URL"],
    families: [
      ["QWEN_TOKEN_PLAN_API_KEY", "QWEN_TOKEN_PLAN_BASE_URL"],
      ["DASHSCOPE_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_BASE_URL"],
    ],
  },
  { provider: "cerebras", keys: ["CEREBRAS_API_KEY"], baseUrls: ["CEREBRAS_BASE_URL"] },
  { provider: "zai", keys: ["ZAI_API_KEY"], baseUrls: ["ZAI_BASE_URL"] },
  { provider: "zai-coding-plan", keys: ["ZAI_CODING_PLAN_API_KEY"], baseUrls: ["ZAI_CODING_PLAN_BASE_URL"] },
  { provider: "github", keys: ["GITHUB_TOKEN", "GH_TOKEN"], baseUrls: ["GITHUB_BASE_URL"] },
  // Last: where nobody named a provider, the first one here with a key is taken (market/paidJobModel.ts, web/host.ts),
  // and a key for one of these two must not move a computer off the provider it runs on.
  { provider: "venice", keys: ["VENICE_API_KEY"], baseUrls: ["VENICE_BASE_URL"] },
  // Both key names go with the one base URL (llm/registry/abliteration-models.ts).
  { provider: "abliteration", keys: ["ABLIT_KEY", "ABLITERATION_API_KEY"], baseUrls: ["ABLITERATION_BASE_URL"] },
]);

/** Provider credentials that Core accepts as canonical per-session env. */
export const PROVIDER_SECRET_ENV_NAMES: readonly string[] = Object.freeze([
  ...new Set(
    PROVIDER_ENV_GROUPS.flatMap((group) =>
      group.keys.filter((name) => !group.sharedKeys?.includes(name)),
    ),
  ),
]);

/** The names a key is saved under in the app (keystore.ts): every credential above. Settings offers no other name. */
export const PROVIDER_KEY_SLOTS: ReadonlySet<string> = new Set(PROVIDER_SECRET_ENV_NAMES);

/**
 * Credentials of a provider AgenC no longer has: Amazon Bedrock, taken out with 0.1.44. No chat gets one and none is
 * saved, but people still have them in their environment, so they stay hidden from other programs like every key above.
 */
const FORMER_PROVIDER_SECRETS: readonly string[] = [
  "AWS_BEDROCK_ACCESS_KEY_ID", "AWS_BEDROCK_SECRET_ACCESS_KEY", "AWS_BEDROCK_SESSION_TOKEN",
  "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
];

/** Every name a provider's key can have in an environment: what other programs do not get, and what is never printed. */
export const HIDDEN_KEY_NAMES: ReadonlySet<string> = new Set([...PROVIDER_SECRET_ENV_NAMES, ...FORMER_PROVIDER_SECRETS]);

/** Endpoint settings that travel only with a key from the same environment. */
export const PROVIDER_ENDPOINT_ENV_NAMES: readonly string[] = Object.freeze([
  ...new Set(
    PROVIDER_ENV_GROUPS.flatMap((group) => [
      ...group.baseUrls,
      ...(group.companions ?? []),
    ]),
  ),
]);

const PROVIDER_SECRET_ENV_NAME_SET = new Set<string>(
  PROVIDER_SECRET_ENV_NAMES,
);

type Environment = Readonly<Record<string, string | undefined>>;
/** Saved key names; true when the saved value could be read. */
type SavedKeys = ReadonlyMap<string, boolean>;
type Hold = Omit<WithheldProviderKey, "providers">;

/** Core treats blank values and a literal "undefined" as unset. */
export function configured(value: string | undefined): value is string {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 &&
    trimmed.toLowerCase() !== "undefined";
}

/** Providers whose own key this is, not a fallback they borrow. */
function ownerGroups(name: string): readonly ProviderEnvironmentGroup[] {
  return PROVIDER_ENV_GROUPS.filter((group) =>
    group.keys.includes(name) && !group.sharedKeys?.includes(name));
}

function family(group: ProviderEnvironmentGroup, name: string): readonly string[] {
  return group.families?.find((names) => names.includes(name)) ??
    [...group.keys, ...group.baseUrls];
}

/**
 * Whether the key and base URL Core would pick for a provider go together.
 * Names from one family always do. A key and a base URL named for different
 * families do too, unless either has its own partner in the configuration:
 * a key with its own base URL set, or a base URL whose own key is present.
 */
function aliasMismatch(
  group: ProviderEnvironmentGroup,
  key: string,
  baseUrl: string,
  environment: Environment,
  saved: SavedKeys,
): Hold | undefined {
  const own = family(group, key);
  if (own.includes(baseUrl)) return undefined;
  const target = family(group, baseUrl);
  const ownUrl = own.find((name) => group.baseUrls.includes(name) && configured(environment[name]));
  const partnerPresent = target.some((name) =>
    group.keys.includes(name) && (configured(environment[name]) || saved.has(name)));
  if (ownUrl === undefined && !partnerPresent) return undefined;
  const partnerKey = target.find((name) => group.keys.includes(name));
  return {
    key,
    reason: "alias",
    variable: baseUrl,
    ...(partnerKey !== undefined ? { partnerKey } : {}),
    ...(ownUrl !== undefined ? { ownUrl } : {}),
  };
}

/** Endpoint settings of every provider that reads a key from the launch environment. */
function forwardedEndpoints(
  keys: ReadonlyMap<string, "launch" | "saved">,
  environment: Environment,
): readonly string[] {
  const names = new Set<string>();
  for (const group of PROVIDER_ENV_GROUPS) {
    if (!group.keys.some((name) => keys.get(name) === "launch")) continue;
    for (const name of [...group.baseUrls, ...(group.companions ?? [])]) {
      if (configured(environment[name])) names.add(name);
    }
  }
  return [...names];
}

interface ProviderPick {
  readonly group: ProviderEnvironmentGroup;
  readonly key: string | undefined;
  readonly baseUrl: string | undefined;
}

/**
 * Decide which keys and endpoint settings a session gets, by pairing them
 * exactly as Core will: for every provider, the first key and the first base
 * URL present. A key is held back whenever that pairing could send it to a
 * server it does not belong to, and Core's next choice is checked again.
 */
function resolveProviderEnvironment(environment: Environment, saved: SavedKeys): {
  readonly keys: ReadonlyMap<string, "launch" | "saved">;
  readonly endpoints: readonly string[];
  readonly picks: readonly ProviderPick[];
  readonly withheld: readonly WithheldProviderKey[];
} {
  const keys = new Map<string, "launch" | "saved">();
  const withheld: WithheldProviderKey[] = [];
  const hold = (entry: Hold): void => {
    withheld.push({
      ...entry,
      providers: PROVIDER_ENV_GROUPS
        .filter((group) => group.keys.includes(entry.key))
        .map((group) => group.provider),
    });
  };
  for (const name of PROVIDER_SECRET_ENV_NAMES) {
    const launched = configured(environment[name]);
    const ownUrl = ownerGroups(name)
      .flatMap((group) => group.baseUrls)
      .find((variable) => configured(environment[variable]));
    // A key saved in the app carries no endpoint. While the launch
    // environment points its provider elsewhere, only a key from that same
    // environment goes there, and the saved one is not sent at all.
    if (ownUrl !== undefined) {
      if (saved.has(name)) hold({ key: name, reason: "saved", variable: ownUrl });
      if (launched) keys.set(name, "launch");
      continue;
    }
    if (saved.has(name)) {
      // A saved-but-unreadable row must shadow a launch-time key. Falling back
      // here could silently run a session against a different account/tenant.
      if (saved.get(name) === true) keys.set(name, "saved");
      continue;
    }
    if (launched) keys.set(name, "launch");
  }
  for (;;) {
    const endpoints = forwardedEndpoints(keys, environment);
    const picks: readonly ProviderPick[] = PROVIDER_ENV_GROUPS.map((group) => ({
      group,
      key: group.keys.find((name) => keys.has(name)),
      baseUrl: group.baseUrls.find((name) => endpoints.includes(name)),
    }));
    const found = new Map<string, Hold>();
    for (const { group, key, baseUrl } of picks) {
      if (key === undefined || found.has(key)) continue;
      if (keys.get(key) === "saved") {
        if (baseUrl !== undefined) found.set(key, { key, reason: "saved", variable: baseUrl });
        continue;
      }
      if (baseUrl !== undefined) {
        const mismatch = aliasMismatch(group, key, baseUrl, environment, saved);
        if (mismatch !== undefined) found.set(key, mismatch);
        continue;
      }
      // This provider would send the key to its public endpoint while another
      // one pairs it with a base URL from the environment: it belongs there.
      const elsewhere = picks.find((pick) => pick.key === key && pick.baseUrl !== undefined);
      if (elsewhere?.baseUrl !== undefined) {
        found.set(key, { key, reason: "shared", variable: elsewhere.baseUrl, partnerKey: elsewhere.group.keys[0]! });
      }
    }
    if (found.size === 0) return { keys, endpoints, picks, withheld };
    for (const entry of found.values()) {
      keys.delete(entry.key);
      hold(entry);
    }
  }
}

function savedNamesOnly(storedKeyNames: readonly string[]): SavedKeys {
  return new Map(storedKeyNames
    .filter((name) => PROVIDER_SECRET_ENV_NAME_SET.has(name))
    .map((name) => [name, true] as const));
}

/**
 * Keys new sessions do not get, and why, for the provider settings. Names
 * only. Saved keys are taken as readable here, since only names are known.
 */
export function withheldProviderKeys(
  environment: Environment,
  storedKeyNames: readonly string[],
): readonly WithheldProviderKey[] {
  return resolveProviderEnvironment(environment, savedNamesOnly(storedKeyNames)).withheld;
}

/**
 * Why the app itself must not send this key to its provider's public
 * endpoint (a model listing or a balance check), or undefined when it may:
 * sessions do not get the key, or they send it to a base URL from the
 * environment. The app always sends some key here, and one the launch
 * environment does not have can only come from the app's key store.
 */
export function publicEndpointHold(
  key: string,
  environment: Environment,
  storedKeyNames: readonly string[],
): { readonly variable: string; readonly withheld?: WithheldProviderKey } | undefined {
  const names = storedKeyNames.includes(key) || configured(environment[key])
    ? storedKeyNames
    : [...storedKeyNames, key];
  const resolution = resolveProviderEnvironment(environment, savedNamesOnly(names));
  const withheld = resolution.withheld.find((entry) => entry.key === key);
  if (withheld !== undefined) return { variable: withheld.variable, withheld };
  const pick = resolution.picks.find((entry) => entry.key === key && entry.baseUrl !== undefined);
  return pick?.baseUrl === undefined ? undefined : { variable: pick.baseUrl };
}

/**
 * Capture only provider credentials from the trusted Desktop process, then
 * overlay keys saved in the app. Core intentionally clears canonical session
 * env values omitted by a client, so failing to forward a launch-time key
 * makes provider status say usable while the first turn says it is missing.
 *
 * The same clearing applies to base URLs, so a launch-time key must carry
 * its endpoint settings or it reaches the provider's public endpoint (load
 * test F3: a proxy's key went to api.openai.com). A key never travels
 * without the endpoint it belongs to:
 * - Endpoint settings come only from the launch environment, and only with a
 *   key from that same environment. Sign-in flows and keyless providers keep
 *   the endpoints they have today.
 * - A key saved in the app carries no endpoint. When the launch environment
 *   points its provider elsewhere, that key is not sent at all; the
 *   provider uses the launch environment's key, if it has one.
 * - Keys and base URLs pair the way Core picks them, so an alias key never
 *   reaches a base URL set for another alias, and a key two providers read
 *   never goes to a public endpoint while a base URL is set for it.
 */
export function providerEnvOverrides(
  environment: Environment,
  storedKeys: Readonly<Record<string, string>> = {},
  storedKeyNames: readonly string[] = Object.keys(storedKeys),
): Record<string, string> {
  const saved = new Map<string, boolean>();
  for (const name of storedKeyNames) {
    if (PROVIDER_SECRET_ENV_NAME_SET.has(name)) saved.set(name, false);
  }
  for (const [name, value] of Object.entries(storedKeys)) {
    if (PROVIDER_SECRET_ENV_NAME_SET.has(name) && typeof value === "string" && value.length > 0) {
      saved.set(name, true);
    }
  }
  const { keys, endpoints } = resolveProviderEnvironment(environment, saved);
  const overrides: Record<string, string> = {};
  for (const [name, source] of keys) {
    const value = source === "saved" ? storedKeys[name] : environment[name];
    if (value !== undefined) overrides[name] = value;
  }
  for (const name of endpoints) {
    const value = environment[name];
    if (value !== undefined) overrides[name] = value;
  }
  return overrides;
}

/** Remove provider credentials before launching management-only subprocesses. */
export function scrubProviderSecrets(
  environment: Readonly<Record<string, string | undefined>>,
  additionalSecretNames: readonly string[] = [],
): Record<string, string | undefined> {
  const scrubbed = { ...environment };
  for (const name of HIDDEN_KEY_NAMES) delete scrubbed[name];
  for (const name of additionalSecretNames) delete scrubbed[name];
  return scrubbed;
}

/** Credentials above that git, GitHub's CLI and Amazon's tools read as well: a push or a pull request can need them. */
const TOOL_CREDENTIALS: ReadonlySet<string> = new Set([
  "GITHUB_TOKEN", "GH_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
]);

/**
 * The environment for a program that asks no AI provider anything: git, gh, an installer, a model server, a version
 * check. It is the person's own without their AI keys. `keep` names one that the program reads itself.
 */
export function withoutAiKeys(environment: NodeJS.ProcessEnv, keep: readonly string[] = []): NodeJS.ProcessEnv {
  const env = { ...environment };
  for (const name of ["AGENC_XAI_API_KEY", ...HIDDEN_KEY_NAMES]) {
    if (!TOOL_CREDENTIALS.has(name) && !keep.includes(name)) delete env[name];
  }
  return env;
}

/** Restrict the validated Desktop snapshot to the provider selected for a Goal. */
export function goalProviderEnvOverrides(
  provider: string | undefined,
  environment: Environment,
  storedKeys: Readonly<Record<string, string>>,
  storedKeyNames: readonly string[],
): Record<string, string> {
  const snapshot = providerEnvOverrides(environment, storedKeys, storedKeyNames);
  if (provider === undefined || provider.length === 0) return snapshot;
  const group = PROVIDER_ENV_GROUPS.find((entry) => entry.provider === provider);
  const names = new Set(group === undefined ? [] : [
    ...group.keys, ...group.baseUrls, ...(group.companions ?? []),
  ]);
  return Object.fromEntries(Object.entries(snapshot).filter(([name]) => names.has(name)));
}
