import { listedName, positiveInteger } from "./listedModels.js";
import type { ListedModel, LocalModelDetail } from "./types.js";

/**
 * Venice AI as Core's native `venice` provider (runtime/src/llm/registry/
 * provider-info.ts at the pinned Core commit): its own key, its own endpoint
 * and Core's Venice adapter, which turns off Venice's own system prompt and
 * web features (llm/providers/venice/index.ts).
 */
export const VENICE_PROVIDER_ID = "venice";
export const VENICE_PROVIDER_NAME = "Venice AI";
export const VENICE_API_KEY_ENV = "VENICE_API_KEY";
export const VENICE_BASE_URL_ENV = "VENICE_BASE_URL";
export const VENICE_API_BASE_URL = "https://api.venice.ai/api/v1";

/**
 * Before Venice was native, Desktop's Venice preset rode the Custom endpoint:
 * it set the Custom endpoint's server to Venice's endpoint and kept the key in
 * the Custom endpoint's slot.
 */
export const CUSTOM_ENDPOINT_API_KEY_ENV = "OPENAI_COMPATIBLE_API_KEY";
export const CUSTOM_ENDPOINT_BASE_URL_SETTING = "providers.openai-compatible.base_url";

/** Exactly Venice's endpoint, as the old preset saved it: no other host, path or scheme. */
export function isVeniceEndpoint(value: unknown): boolean {
  return typeof value === "string" && value.trim().replace(/\/+$/u, "") === VENICE_API_BASE_URL;
}

/** What copying the old preset's Custom endpoint key to Venice AI did: done, or why not, in fixed words. */
export type VeniceKeyAdoption =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

/**
 * Core's VENICE_TOOL_CALLS_NOT_DELIVERED (llm/registry/venice-models.ts):
 * models Venice lists with function calling whose tool calls never arrived as
 * tool calls. Core leaves them out of its list and refuses them, so the
 * picker does too.
 */
export const VENICE_TOOL_CALLS_NOT_DELIVERED: ReadonlySet<string> = new Set([
  "venice-uncensored-role-play",
  "qwen3-6-35b-a3b",
  "aion-labs-aion-3-5-mini",
  "e2ee-qwen3-vl-30b-a3b-p",
]);

/** Core's EFFORTS (venice-models.ts): the levels it takes from Venice's list. */
const EFFORTS: ReadonlySet<unknown> = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** A model id as the picker may show and send it: printable, no spaces, bounded. */
const MODEL_ID = /^[\x21-\x7e]{1,256}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The models an AgenC session can run from Venice's `GET /models?type=text`,
 * by Core's own rule (parseVeniceModels): online text models that list
 * function calling, without the ones whose tool calls never arrive. Venice's
 * function-calling default leads, as in Core. Core refuses any other id, so a
 * successful list is the whole menu, and it runs each model with what the
 * list says about it. Null when the body is not a model list.
 */
export function parseVeniceChatModelListing(payload: unknown): readonly ListedModel[] | null {
  const data = record(payload)?.data;
  if (!Array.isArray(data)) return null;
  const models = new Map<string, { readonly first: boolean; readonly detail: LocalModelDetail }>();
  for (const value of data) {
    const row = record(value);
    const spec = record(row?.model_spec);
    const capabilities = record(spec?.capabilities);
    const id = row?.id;
    if (row?.type !== "text" || typeof id !== "string" || !MODEL_ID.test(id) || spec === null ||
      spec.offline === true || capabilities?.supportsFunctionCalling !== true ||
      VENICE_TOOL_CALLS_NOT_DELIVERED.has(id)) continue;
    const pricing = record(spec.pricing);
    const efforts = capabilities.supportsReasoning === true && capabilities.supportsReasoningEffort === true && Array.isArray(capabilities.reasoningEffortOptions)
      ? capabilities.reasoningEffortOptions.filter((level): level is string => EFFORTS.has(level)) : [];
    models.set(id, {
      first: Array.isArray(spec.traits) && spec.traits.includes("function_calling_default"),
      detail: {
        ...(listedName(spec.name) !== undefined ? { label: listedName(spec.name)! } : {}),
        ...(positiveInteger(spec.availableContextTokens) !== undefined ? { contextWindow: positiveInteger(spec.availableContextTokens)! } : {}),
        vision: capabilities.supportsVision === true,
        tools: true,
        thinking: capabilities.supportsReasoning === true,
        efforts,
        ...(efforts.some((level) => level === capabilities.defaultReasoningEffort) ? { defaultEffort: capabilities.defaultReasoningEffort as string } : {}),
        priced: usd(pricing?.input) && usd(pricing?.output),
      },
    });
  }
  return [...models.entries()].sort(([, a], [, b]) => Number(b.first) - Number(a.first)).map(([model, { detail }]) => ({ model, detail }));
}

const usd = (value: unknown): boolean => typeof record(value)?.usd === "number" && Number.isFinite(record(value)!.usd);
