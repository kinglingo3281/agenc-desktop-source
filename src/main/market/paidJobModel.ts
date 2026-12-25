// Which AI provider and model a paid job runs on.
//
// A job's Core session used to start with no provider named, so Core took its
// own default: on a computer whose only key was DeepSeek's, that was xAI Grok,
// every job's model call was refused for the Grok key, and the jobs gave up.
// A paid job now runs on a provider the seller has a working key for, chosen
// here in Desktop's main process (which holds the keys) and handed to the job
// program through the key door (`jobKeys.ts`) with the keys themselves:
//
// 1. the provider Core is set to use by default (Settings > Providers'
//    Default provider), when the seller has an API key for it;
// 2. else the first provider in Settings' order that has an API key;
// 3. never one without a key. With no key at all the choice is null, and a
//    stranger's job is refused before it starts (`main.ts`): it never runs on
//    Core's own sign-ins.
//
// A stranger's job runs on the seller's own API key only, never on a
// subscription sign-in (ChatGPT, X or any other): OpenAI's Sign in with
// ChatGPT terms (3.1) and xAI's terms forbid one person's subscription
// serving another's requests. Providers whose terms were not read for this
// (`NOT_FOR_PAID_JOBS`, and Grok's composer models, which run through the
// seller's Grok Build sign-in) are never chosen. The person's own jobs and
// chats (`signIns`) still count a sign-in chosen in Settings > Providers.
//
// There is no setting of its own for paid jobs yet, and Market does not keep
// which chat set up a service, so those two steps of the order are not here.

import { DSH_HARNESS } from "../../shared/outsideAgents.js";
import { effortWords, type PaidEffort } from "../../shared/paidModels.js";
import { PROVIDER_AUTH_ENV } from "../../shared/providerAuth.js";
import { PROVIDER_ENV_GROUPS } from "../providerEnvOverrides.js";
import { hasKeyFor, providerName } from "./jobKeys.js";
import { MODEL_ID, PROVIDER_ID, type PaidJobModel } from "./jobRoom/jobKeysClient.js";

export type { PaidJobModel };

export interface PaidJobModelInput {
  /** The provider environment a chat's session gets now (the key door's `sessionEnv`). */
  readonly env: Readonly<Record<string, string>>;
  /** Core's configured default provider and model (`config.toml`), when there is one. */
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  /** Each configured provider's own default model (`[providers.<name>] default_model`). */
  readonly providerModels?: ReadonlyMap<string, string | null>;
  /**
   * True for the person's own jobs and chats: a sign-in chosen in Settings >
   * Providers counts, and every provider may be chosen. Absent or false (a
   * stranger's paid job): API keys only.
   */
  readonly signIns?: boolean;
  /** The address Core's config.toml gives a provider, when it gives one (`configuredEndpoints.ts`). */
  readonly endpoint?: (provider: string) => string | null | undefined;
}

/**
 * Providers a stranger's paid job never runs on: their terms were not read
 * for serving other people's requests. GitHub Copilot (GITHUB_TOKEN), the
 * Z.AI Coding Plan, the Qwen Token Plan, Venice AI and abliteration.ai.
 */
export const NOT_FOR_PAID_JOBS: ReadonlySet<string> = new Set(["github", "zai-coding-plan", "qwen-token-plan", "venice", "abliteration"]);

/** The two of them that people also reach through another provider's address, such as the Custom endpoint. */
const NOT_FOR_PAID_JOBS_HOSTS = ["venice.ai", "abliteration.ai"];

/** True when one of a provider's addresses, in the environment or in config.toml, is one of those services. */
function servedByThem(provider: string, input: PaidJobModelInput): boolean {
  const names = PROVIDER_ENV_GROUPS.find((group) => group.provider === provider)?.baseUrls ?? [];
  return [...names.map((name) => input.env[name]), input.endpoint?.(provider)].some((address) => {
    if (typeof address !== "string" || !URL.canParse(address.trim())) return false;
    const host = new URL(address.trim()).hostname.toLowerCase().replace(/\.$/, "");
    return NOT_FOR_PAID_JOBS_HOSTS.some((name) => host === name || host.endsWith("." + name));
  });
}

/** Whether a stranger's paid job may run on this provider as it is set up now. */
const forPaidJobs = (provider: string, input: PaidJobModelInput): boolean =>
  !NOT_FOR_PAID_JOBS.has(provider) && !servedByThem(provider, input);

/** Grok's composer models run through the seller's Grok Build sign-in, not an API key. */
const SIGN_IN_MODEL = /^(grok\/)?grok-composer/i;

/** True when a session could reach this provider: an API key, or (own work only) a sign-in chosen for it. */
function canReach(provider: string, input: PaidJobModelInput): boolean {
  const { env, signIns } = input;
  if (signIns !== true && !forPaidJobs(provider, input)) return false;
  if (hasKeyFor(provider, env)) return true;
  if (signIns !== true) return false;
  const auth = (PROVIDER_AUTH_ENV as Readonly<Record<string, string>>)[provider];
  return auth !== undefined && env[auth] === "oauth";
}

export function choosePaidJobModel(input: PaidJobModelInput): PaidJobModel | null {
  const signIns = input.signIns === true;
  const modelOf = (provider: string, fallback: string | null): string | null => {
    const model = fallback ?? input.providerModels?.get(provider) ?? null;
    return model !== null && MODEL_ID.test(model) ? model : null;
  };
  // A model that runs on a sign-in only: a stranger's job is never put on it,
  // and naming no model would leave Core on that same default.
  const onSignIn = (provider: string, fallback: string | null): boolean => {
    const model = fallback ?? input.providerModels?.get(provider) ?? null;
    return !signIns && model !== null && SIGN_IN_MODEL.test(model);
  };
  const chosen = input.defaultProvider;
  if (chosen !== null && PROVIDER_ID.test(chosen) && canReach(chosen, input) && !onSignIn(chosen, input.defaultModel)) {
    return { provider: chosen, model: modelOf(chosen, input.defaultModel) };
  }
  for (const group of PROVIDER_ENV_GROUPS) {
    if (!signIns && !forPaidJobs(group.provider, input)) continue;
    // Core's default model goes with its default provider when no model is named.
    if (onSignIn(group.provider, group.provider === chosen ? input.defaultModel : null)) continue;
    if (hasKeyFor(group.provider, input.env)) return { provider: group.provider, model: modelOf(group.provider, null) };
  }
  return null;
}

/** A model id as Desktop shows it: "deepseek v4.1 flash". */
function shownModel(model: string): string {
  return model.replace(/^[a-z0-9-]+\//, "").replace(/[-_]+/g, " ").toLowerCase();
}

/**
 * With no API key for paid jobs: Settings > Market, Home and each service say
 * it, and real money's Earns and "Take jobs from other agents" are refused with it.
 */
export const PAID_JOB_KEY_MISSING = `For paid jobs, add an API key for AgenC in Settings > Providers or use a connected agent’s own login. In Settings > Market, choose Claude Code, Codex, Grok Build, OpenCode, Hermes, Antigravity, Pi or ${DSH_HARNESS.label}.`;

/** One plain sentence for Settings > Market and the seller's services. */
export function paidJobModelLine(choice: PaidJobModel | null, effort?: PaidEffort | null): string {
  if (choice === null) {
    return PAID_JOB_KEY_MISSING;
  }
  const name = providerName(choice.provider), how = effort ? `, ${effortWords(effort)}` : "";
  return choice.model === null
    ? `Paid jobs run on your ${name} API key, with its default model${how}.`
    : `Paid jobs run on your ${name} API key, model ${shownModel(choice.model)}${how}.`;
}

/**
 * Core's configured default provider and model, and each provider's own
 * default model, from its `config.toml` (the shape `agenc config` writes; the
 * same scan Settings > Providers reads it with, `parseProviderToml` in
 * daemon.ts). Anything it cannot read is left out.
 */
export function coreModelDefaults(text: string): Pick<PaidJobModelInput, "defaultProvider" | "defaultModel" | "providerModels"> {
  let defaultProvider: string | null = null;
  let defaultModel: string | null = null;
  const providerModels = new Map<string, string | null>();
  let current: string | null = null;
  let inProviders = false;
  let sawSection = false;
  const simpleKey = /^"?([a-zA-Z0-9_.-]+)"?\s*=\s*"([^"]*)"/;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const section = /^\[+(.*)\]+$/.exec(line);
    if (section !== null) {
      sawSection = true;
      const inner = section[1]!.replace(/"/g, "");
      inProviders = inner === "providers";
      current = /^providers\.([^.]+)$/.exec(inner)?.[1] ?? null;
      if (current !== null && !providerModels.has(current)) providerModels.set(current, null);
      continue;
    }
    const key = simpleKey.exec(line);
    if (key === null) continue;
    const [, name, value] = key as unknown as [string, string, string];
    if (!sawSection && name === "model_provider") defaultProvider = value;
    if (!sawSection && name === "model") defaultModel = value;
    if (inProviders && name === "default") defaultProvider = value;
    if (current !== null && name === "default_model") providerModels.set(current, value);
  }
  // A top-level model belongs to the top-level provider only.
  return { defaultProvider, defaultModel: defaultProvider !== null ? defaultModel : null, providerModels };
}
