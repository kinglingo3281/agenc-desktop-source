import { formerProvider } from "../../shared/formerProviders.js";
import { ownValue } from "../../shared/ownValue.js";
import { parseStoredSwitch, type ConfigAccess } from "./zeroDataRetentionDefault.js";

/**
 * Core's built-in provider names (runtime/src/llm/registry/provider-info.ts).
 * The settings list offers only these; Core validates every write.
 */
export const CROSS_PROVIDER_SLUGS: ReadonlySet<string> = new Set([
  "grok", "openai", "anthropic", "ollama", "lmstudio", "openai-compatible", "openrouter", "venice",
  "abliteration", "groq", "deepseek", "meta", "qwen", "qwen-token-plan", "ollama-cloud", "cerebras", "zai",
  "zai-coding-plan", "gemini", "kimi", "mistral", "nvidia-nim", "minimax", "github",
]);

export const CROSS_PROVIDER_ENABLED_KEY = "agents.cross_provider_enabled";
export const CROSS_PROVIDER_ALLOWED_KEY = "agents.allowed_providers";
export const CROSS_PROVIDER_AUTO_KEY = "agents.cross_provider_auto";

/**
 * Core's default addresses for local servers. A sub-agent refuses any other
 * configured address (runtime/src/session/provider-service.ts).
 */
const CORE_DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
  ollama: "http://localhost:11434",
  lmstudio: "http://localhost:1234/v1",
};

export interface CrossProviderSettings {
  readonly enabled: boolean;
  readonly allowed: readonly string[];
  /** The agent may pick a checked provider on its own. Off means only when the user's message names one. */
  readonly auto?: boolean;
}

/**
 * `agenc config get` prints the list as JSON. Anything else was not printed
 * by Core as a list, so it is not read as one.
 */
export function parseAllowedProviders(value: string): string[] | null {
  const text = value.trim();
  if (text.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return null;
    return [...new Set(parsed.filter((entry): entry is string => typeof entry === "string"))];
  } catch {
    return null;
  }
}

/**
 * A read that fails throws, so a timeout or an invalid config never shows as
 * "off" and a later save cannot overwrite the stored list.
 */
export async function loadCrossProviderSettings(config: ConfigAccess): Promise<CrossProviderSettings> {
  const [enabledText, allowedText, autoText] = await Promise.all([
    config.configGet(CROSS_PROVIDER_ENABLED_KEY),
    config.configGet(CROSS_PROVIDER_ALLOWED_KEY),
    config.configGet(CROSS_PROVIDER_AUTO_KEY),
  ]);
  const enabled = enabledText.trim().length === 0 ? false : parseStoredSwitch(enabledText);
  const allowed = parseAllowedProviders(allowedText);
  const auto = autoText.trim().length === 0 ? false : parseStoredSwitch(autoText);
  if (enabled === null || allowed === null || auto === null) {
    throw new Error("Core returned a value this version of AgenC cannot read.");
  }
  return { enabled, allowed, auto };
}

/**
 * Writes only what changed. The list and the automatic choice go before the
 * switch, so turning the feature on never runs with older settings. Names
 * this build does not know stay in the list; a provider AgenC no longer has
 * leaves it with the next change.
 */
export async function saveCrossProviderSettings(
  config: ConfigAccess,
  previous: CrossProviderSettings,
  next: CrossProviderSettings,
): Promise<void> {
  const allowed = [...new Set(next.allowed)].filter((provider) => formerProvider(provider) === undefined);
  if (allowed.length !== previous.allowed.length || allowed.some((provider, index) => provider !== previous.allowed[index])) {
    await config.configSet(CROSS_PROVIDER_ALLOWED_KEY, JSON.stringify(allowed));
  }
  if ((next.auto === true) !== (previous.auto === true)) {
    await config.configSet(CROSS_PROVIDER_AUTO_KEY, next.auto === true ? "true" : "false");
  }
  if (next.enabled !== previous.enabled) {
    await config.configSet(CROSS_PROVIDER_ENABLED_KEY, next.enabled ? "true" : "false");
  }
}

/** Whether `next` lets sub-agents use something `previous` did not. */
export function crossProviderAllowsMore(previous: CrossProviderSettings, next: CrossProviderSettings): boolean {
  if (!next.enabled) return false;
  if (!previous.enabled) return next.allowed.length > 0;
  return next.allowed.some((provider) => !previous.allowed.includes(provider)) ||
    (next.auto === true && previous.auto !== true);
}

/**
 * Providers the settings list offers: every usable built-in provider, plus
 * every allowed one, so it can still be unchecked. Order follows `order`.
 */
export function crossProviderChoices(
  providers: readonly { readonly provider: string; readonly usable: boolean }[] | null,
  allowed: readonly string[],
  order: readonly string[],
): string[] {
  const ids = new Set([
    ...(providers ?? [])
      .filter((entry) => entry.usable && CROSS_PROVIDER_SLUGS.has(entry.provider))
      .map((entry) => entry.provider),
    ...allowed,
  ]);
  const rank = (provider: string): number => {
    const index = order.indexOf(provider);
    return index < 0 ? order.length : index;
  };
  return [...ids].sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
}

/**
 * The order rows keep while the section is open: checked providers first
 * when the list is first shown, so a collapsed list shows what is on. Later
 * clicks do not move rows; a newly connected provider joins at the end.
 */
export function stableProviderOrder(
  previous: readonly string[] | undefined,
  choices: readonly string[],
  allowed: readonly string[],
): string[] {
  if (previous === undefined) {
    return [...choices.filter((id) => allowed.includes(id)), ...choices.filter((id) => !allowed.includes(id))];
  }
  return [...previous.filter((id) => choices.includes(id)), ...choices.filter((id) => !previous.includes(id))];
}

function normalizedUrl(value: string): string {
  try {
    return new URL(value).href.replace(/\/+$/u, "");
  } catch {
    return value.trim();
  }
}

/** Why Core would refuse a sub-agent on this provider, if it would. */
export function subAgentUnavailableReason(
  provider: string,
  configuredBaseUrls: Readonly<Record<string, string>>,
): string | undefined {
  if (provider === "openai-compatible") return "Sub-agents cannot use a custom endpoint.";
  const configured = ownValue(configuredBaseUrls, provider);
  const expected = ownValue(CORE_DEFAULT_BASE_URLS, provider);
  if (configured === undefined || configured.length === 0 || expected === undefined) return undefined;
  return normalizedUrl(configured) === normalizedUrl(expected)
    ? undefined
    : `Sub-agents use ${expected}, but this server is set to ${configured}.`;
}

/** The daemon's words without the IPC wrapper around them. */
export function settingsErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/u, "").trim();
}
