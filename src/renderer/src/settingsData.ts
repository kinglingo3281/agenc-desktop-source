/**
 * Session-lifetime cache for the settings data (providers, plugins,
 * git). Prefetched once at app start so every settings section
 * renders instantly; refreshed after an explicit mutation, and for Git
 * quietly on a visit once the last read is older than GIT_STATUS_FRESH_MS.
 */

import type {
  GrokOauthProgress,
  PluginStatusInfo,
  ProviderStatusEntry,
} from "../../shared/types.js";
import type { LockedProviderKeys } from "../../shared/market.js";
import type { WithheldProviderKey } from "../../shared/withheldProviderKey.js";

export interface GitHubStatus {
  readonly installed: boolean;
  readonly account?: string;
  readonly detail?: string;
}

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

export const settingsCache: {
  providers: readonly ProviderStatusEntry[] | null;
  providersError: string | null;
  /** providers.openai-compatible.base_url from config: the Custom endpoint, and the old Venice preset's key offer. */
  compatBaseUrl: string | null;
  localBaseUrls: Readonly<Record<string, string>>;
  storedKeys: readonly string[];
  /** Provider keys new sessions do not get, and why. Names only. */
  withheldKeys: readonly WithheldProviderKey[];
  /** Saved provider keys that do not open now. Names only. */
  lockedKeys: LockedProviderKeys;
  plugins: PluginStatusInfo | null;
  pluginsError: string | null;
  git: GitIdentity | null;
  gitError: string | null;
  github: GitHubStatus | null;
  githubError: string | null;
  /** When the Git identity and the GitHub status were last read successfully (ms); null = never. */
  gitReadAt: number | null;
  githubReadAt: number | null;
  /** xAI account label after a Grok OAuth sign-in this session; null = unknown. */
  grokAccount: string | null;
  openaiAccount: string | null;
  /**
   * OAuth flow state lives here, not in component state: a browser
   * sign-in outlives any single mount of the settings view (it can run
   * for minutes), and when it was useState the user could navigate
   * away and the outcome — success or the failure reason — resolved
   * into an unmounted component and was never seen.
   */
  grokBusy: boolean;
  grokError: string | null;
  grokProgress: GrokOauthProgress | null;
  openaiBusy: boolean;
  openaiError: string | null;
} = {
  providers: null,
  providersError: null,
  compatBaseUrl: null,
  localBaseUrls: {},
  storedKeys: [],
  withheldKeys: [],
  lockedKeys: { names: [], earlierKey: false },
  plugins: null,
  pluginsError: null,
  git: null,
  gitError: null,
  github: null,
  githubError: null,
  gitReadAt: null,
  githubReadAt: null,
  grokAccount: null,
  openaiAccount: null,
  grokBusy: false,
  grokError: null,
  grokProgress: null,
  openaiBusy: false,
  openaiError: null,
};

const grokProgressListeners = new Set<() => void>();
const pluginStatusListeners = new Set<() => void>();
let stopGrokProgress: (() => void) | null = null;

export function pluginStatusSnapshot(): PluginStatusInfo | null {
  return settingsCache.plugins;
}

export function subscribePluginStatus(listener: () => void): () => void {
  pluginStatusListeners.add(listener);
  return () => { pluginStatusListeners.delete(listener); };
}

export function setPluginStatus(status: PluginStatusInfo): void {
  if (settingsCache.plugins === status) return;
  settingsCache.plugins = status;
  for (const listener of pluginStatusListeners) listener();
}

function notifyGrokProgress(): void {
  for (const listener of grokProgressListeners) listener();
}

function ensureGrokProgressSubscription(): void {
  if (stopGrokProgress !== null) return;
  stopGrokProgress = window.agenc.onGrokOauthProgress((progress) => {
    settingsCache.grokProgress = progress;
    notifyGrokProgress();
  });
}

export function subscribeGrokOauthProgress(listener: () => void): () => void {
  ensureGrokProgressSubscription();
  grokProgressListeners.add(listener);
  return () => grokProgressListeners.delete(listener);
}

export function clearGrokOauthProgress(): void {
  settingsCache.grokProgress = null;
  notifyGrokProgress();
}

/**
 * IPC rejections arrive wrapped in Electron's own framing. Users read
 * these verbatim in the providers pane, so strip it down to what the
 * runtime actually said.
 */
export function cleanIpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

let grokLoginFlight: Promise<string> | null = null;

/** One shared Grok sign-in flight for onboarding and provider settings. */
export function startGrokOauthLogin(): Promise<string> {
  if (grokLoginFlight !== null) return grokLoginFlight;
  settingsCache.grokBusy = true;
  settingsCache.grokError = null;
  clearGrokOauthProgress();
  grokLoginFlight = (async () => {
    try {
      const account = await window.agenc.grokOauthLogin();
      settingsCache.grokAccount =
        account.length > 0 ? account : "xAI account";
      await refreshProvidersData();
      return settingsCache.grokAccount;
    } catch (error) {
      settingsCache.grokError = cleanIpcError(error);
      throw error;
    } finally {
      settingsCache.grokBusy = false;
      clearGrokOauthProgress();
      grokLoginFlight = null;
    }
  })();
  return grokLoginFlight;
}

let prefetched = false;

export function prefetchSettingsData(): void {
  if (prefetched) return;
  prefetched = true;
  ensureGrokProgressSubscription();
  void refreshProvidersData().catch(() => {});
  void refreshPluginsData().catch(() => {});
  void refreshGitIdentityData().catch(() => {});
  void refreshGitHubData().catch(() => {});
  void window.agenc
    .grokOauthStatus()
    .then((signedIn) => {
      if (signedIn && settingsCache.grokAccount === null) {
        settingsCache.grokAccount = "xAI account";
      }
    })
    .catch(() => {});
  void window.agenc
    .openaiOauthStatus()
    .then((signedIn) => {
      if (signedIn && settingsCache.openaiAccount === null) {
        settingsCache.openaiAccount = "ChatGPT account";
      }
    })
    .catch(() => {});
}

/**
 * A server address read back from config, or null when the key holds none.
 * Only an http(s) URL without embedded credentials may become the Server
 * field or be probed; a CLI "not set" line or any other stray text must not.
 */
export function configuredServerUrl(value: string): string | null {
  const text = value.trim();
  if (text.length === 0) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username.length > 0 || url.password.length > 0) return null;
    return text;
  } catch {
    return null;
  }
}

export async function refreshProvidersData(): Promise<void> {
  try {
    settingsCache.providers = await window.agenc.providerStatus();
    settingsCache.providersError = null;
    try {
      const url = await window.agenc.configGet(
        "providers.openai-compatible.base_url",
      );
      settingsCache.compatBaseUrl = configuredServerUrl(url);
    } catch {
      settingsCache.compatBaseUrl = null;
    }
    const localUrls = await Promise.all(["ollama", "lmstudio"].map(async provider => {
      try {
        const url = configuredServerUrl(await window.agenc.configGet(`providers.${provider}.base_url`));
        return [provider, url ?? ""] as const;
      } catch { return [provider, ""] as const; }
    }));
    settingsCache.localBaseUrls = Object.fromEntries([
      ...localUrls.filter(([, url]) => url.length > 0),
      ...(settingsCache.compatBaseUrl ? [["openai-compatible", settingsCache.compatBaseUrl]] : []),
    ]);
  } catch (error) {
    settingsCache.providersError =
      error instanceof Error ? error.message : String(error);
  }
  try {
    settingsCache.storedKeys = await window.agenc.providerKeys();
    settingsCache.withheldKeys = await window.agenc.withheldProviderKeys();
    settingsCache.lockedKeys = await window.agenc.lockedProviderKeys();
  } catch {
    // keystore unavailable in browser preview
  }
}

export async function refreshPluginsData(): Promise<void> {
  try {
    setPluginStatus(await window.agenc.pluginStatus());
    settingsCache.pluginsError = null;
  } catch (error) {
    settingsCache.pluginsError =
      error instanceof Error ? error.message : String(error);
  }
}

let githubRefreshGeneration = 0;
let gitRefreshGeneration = 0;

/**
 * How long a successful Git read counts as current when Settings > Git is
 * opened again. Switching between settings sections then does not run
 * `gh auth status`, a network check against GitHub, and `git config` on
 * every visit, and a change made in a terminal still shows on a visit a
 * minute later. Refresh always reads at once. Profile credits reuse a read
 * for the same 60 seconds.
 */
export const GIT_STATUS_FRESH_MS = 60_000;

/**
 * What a visit to Settings > Git does with the cache. "empty": the identity
 * or the GitHub status has never been read, so the view loads with its busy
 * state. "stale": the cache shows at once and is read again quietly.
 * "fresh": the cache shows and nothing is read. A failed read is never
 * fresh, so the next visit retries it.
 */
export function gitSettingsFreshness(now = Date.now()): "empty" | "stale" | "fresh" {
  const { git, gitError, github, githubError, gitReadAt, githubReadAt } = settingsCache;
  if ((git === null && gitError === null) || (github === null && githubError === null)) return "empty";
  const current = (readAt: number | null): boolean =>
    readAt !== null && now >= readAt && now - readAt < GIT_STATUS_FRESH_MS;
  return gitError === null && githubError === null && current(gitReadAt) && current(githubReadAt)
    ? "fresh" : "stale";
}

export async function refreshGitIdentityData(): Promise<GitIdentity> {
  const generation = ++gitRefreshGeneration;
  try {
    const identity = await window.agenc.gitConfig();
    if (generation === gitRefreshGeneration) {
      settingsCache.git = identity;
      settingsCache.gitError = null;
      settingsCache.gitReadAt = Date.now();
    }
    return identity;
  } catch (error) {
    if (generation === gitRefreshGeneration) settingsCache.gitError = cleanIpcError(error);
    throw error;
  }
}

export async function refreshGitHubData(): Promise<void> {
  const generation = ++githubRefreshGeneration;
  try {
    const github = await window.agenc.githubStatus();
    if (generation === githubRefreshGeneration) {
      settingsCache.github = github;
      settingsCache.githubError = null;
      settingsCache.githubReadAt = Date.now();
    }
  } catch (error) {
    // Preserve the last known installation/account instead of inventing a
    // missing CLI. The view marks it unavailable until a successful refresh.
    if (generation === githubRefreshGeneration) settingsCache.githubError = cleanIpcError(error);
  }
}
