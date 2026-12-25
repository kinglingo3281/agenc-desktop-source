import { HERMES_PROVIDERS } from "../../../outsideAgents/hermesProviders.js";
import type { RoomTurn } from "./turns.js";
import { firstCall, leastAnswer, reviewedModels, roomBytes, startingModels, type PaidModel, type PaidModelChoice } from "../../../../shared/paidModels.js";

/**
 * The provider and model a paid Hermes job runs on. On Nous Portal it is the seller's choice from the portal's own list. A
 * person whose own Hermes runs on DeepSeek has paid jobs run on the model that their Hermes is set to, with the key it keeps.
 *
 * Measured (2026-11-29): the guest's `start.py` (inside the pinned room image) always tells Hermes the placeholder
 * provider `custom` and model `HERMES_GUEST_MODEL` at the room's own address. The host proxy accepts only that name from
 * the guest and sends the job's own model upstream itself, so the provider and model are the host's per job and no
 * guest file or image changes.
 */
export const HERMES_GUEST_MODEL = "qwen/qwen3-32b";
/**
 * After a turn with ten commands or more, the pinned Hermes sends the whole conversation once more and asks what it should
 * learn from it. Its room is gone a moment later. So the host answers that itself, in the words that Hermes asks for.
 */
export const reviewsItself = (turns: readonly RoomTurn[]): boolean =>
  turns.at(-1)?.role === "user" && turns.at(-1)!.text.startsWith("Review the conversation above and ");
export const NOTHING_LEARNED = "Nothing to save.";
export const DEEPSEEK_CHAT = "https://api.deepseek.com/v1/chat/completions";
export const DEEPSEEK_LIST = "https://api.deepseek.com/v1/models";

export interface HermesJobProvider {
  readonly label: string;
  /** Settings > Market's words for the key: "your DeepSeek API key". */
  readonly keyLabel: string;
  /** The provider's official chat endpoint, and its model list. Nothing else is ever sent a key. */
  readonly url: string;
  readonly modelsUrl: string;
  /** Whether the provider answers an empty chat request the way `checksInferenceAccess` expects (measured for Nous only). */
  readonly inferenceCheck: boolean;
  /** The models Desktop can price, by the names that Hermes may have for them. Any name does for Nous Portal: the seller chooses there. */
  readonly models: Readonly<Record<string, PaidModel>>;
}

const [deepseekPro, deepseekFlash] = reviewedModels.deepseek;

export const HERMES_JOB_PROVIDERS: Readonly<Record<string, HermesJobProvider>> = {
  nous: {
    label: "Nous Portal", keyLabel: "your Nous Portal inference API key",
    url: "https://inference-api.nousresearch.com/v1/chat/completions", modelsUrl: "https://inference-api.nousresearch.com/v1/models",
    inferenceCheck: true, models: {},
  },
  deepseek: {
    label: "DeepSeek", keyLabel: "your DeepSeek API key",
    url: DEEPSEEK_CHAT, modelsUrl: DEEPSEEK_LIST, inferenceCheck: false,
    models: { "deepseek-flash": deepseekFlash, "deepseek-v4-flash": deepseekFlash, "deepseek-v4-flash-vision-exp": deepseekFlash,
      "deepseek-v4-pro": deepseekPro },
  },
};

/** What the proxy, the budget and the login check need for one job. */
export interface HermesJobProfile {
  readonly provider: string;
  readonly label: string;
  /** As Hermes names it. The saved credential holds this name. */
  readonly model: string;
  /** What that is at the provider, with its prices. For Nous Portal it is what jobs start with. */
  readonly paid: PaidModel;
  readonly url: string;
  readonly modelsUrl: string;
  readonly inferenceCheck: boolean;
}

/** The profile for a Hermes provider (its own name for it) and model, or null when Desktop cannot price it. */
export function hermesJobProfile(provider: string, model: string | null): HermesJobProfile | null {
  if (!Object.hasOwn(HERMES_JOB_PROVIDERS, provider)) return null;
  const { label, url, modelsUrl, inferenceCheck, models } = HERMES_JOB_PROVIDERS[provider]!;
  const paid = provider === "nous" ? startingModels.hermes.model : model !== null && Object.hasOwn(models, model) ? models[model]! : null;
  return paid && { provider, label, model: provider === "nous" ? paid.id : model!, paid, url, modelsUrl, inferenceCheck };
}

/** The plain line when a provider or model is not offered for paid jobs. */
export function hermesJobRefusal(provider: string, model: string | null): string {
  const label = HERMES_PROVIDERS[provider]?.label ?? provider;
  if (!Object.hasOwn(HERMES_JOB_PROVIDERS, provider)) return `Paid jobs cannot use Hermes Agent with ${label} yet: Desktop has no price for it.`;
  return `Paid jobs cannot use Hermes Agent with ${label}${model ? ` (${model})` : ""} yet: Desktop has no price for that model.`;
}

/** The first call's price for the wallet, by the same rule as every room agent's. */
export function hermesFirstCallPrice(profile: HermesJobProfile) {
  const choice: PaidModelChoice = profile.provider === "nous" ? startingModels.hermes : { model: profile.paid, effort: "none" };
  const { baseTicks, inputTicksPerByte } = firstCall("hermes", choice);
  return { baseTicks, inputTicksPerByte, tokenHold: roomBytes.hermes + leastAnswer(choice) };
}

/**
 * The saved credential of the Hermes room agent. A plain token is a Nous Portal key (every login saved before this).
 * Any other is `hermes.<base64url JSON {provider, model, key}>`, so the key stays with the provider and model it was
 * read or pasted for, and a change of either is a new login.
 */
const PREFIX = "hermes.";
const KEY = /^[A-Za-z0-9._~-]{16,4096}$/;

export function encodeHermesCredential(provider: string, model: string | null, key: string): string | null {
  const profile = hermesJobProfile(provider, model);
  if (profile === null || !KEY.test(key)) return null;
  if (provider === "nous") return key;
  return PREFIX + Buffer.from(JSON.stringify({ provider, model: profile.model, key }), "utf8").toString("base64url");
}

export function decodeHermesCredential(value: string): { profile: HermesJobProfile; key: string } | null {
  if (!value.startsWith(PREFIX)) {
    const profile = hermesJobProfile("nous", null);
    return profile && KEY.test(value) ? { profile, key: value } : null;
  }
  if (value.length > 8192) return null;
  try {
    const g = JSON.parse(Buffer.from(value.slice(PREFIX.length), "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof g.provider !== "string" || typeof g.model !== "string" || typeof g.key !== "string" || !KEY.test(g.key)) return null;
    const profile = hermesJobProfile(g.provider, g.model);
    return profile && profile.model === g.model ? { profile, key: g.key } : null;
  } catch { return null; }
}
