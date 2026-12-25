/**
 * OpenRouter's live model list for the model pickers, read the way Core reads
 * it: every model the listing returns, with the facts the pickers tag a row
 * by (renderer/src/openRouterRows.ts). Core's rules, by file:
 *
 * - The listing and its rows: agenc-core runtime/src/llm/registry/
 *   openrouter-live-catalog.ts (`parseModels`) and openrouter-models.ts
 *   (`openRouterRowFromListing`, `openRouterCatalogEntry`). A row is usable
 *   when its id is a non-empty string without spaces or control characters.
 *   One malformed row or a repeated id makes the whole answer unusable, so a
 *   partial answer never replaces a good list.
 * - Free: openrouter-live-pricing.ts (`openRouterModelIsFree`).
 * - Zero data retention: openrouter-zdr-endpoints.ts (the public endpoint
 *   list, router ids it cannot answer for, sorting variants) and
 *   llm/zero-data-retention.ts (on unless the config says false).
 *
 * Desktop adds two rules of its own. A model whose declared output
 * modalities have no text (an image or a sound generator) is left out: a
 * chat needs a text answer. Core keeps it. And a model whose listing names
 * no chat endpoint (OpenRouter's `:batch` variants, served only through its
 * batch API) is marked: Core's OpenRouter route calls chat completions.
 *
 * Fetch safety, as for Ollama Cloud: fixed https URLs, no redirects, no
 * cookies, a byte limit on the body, a deadline, and fixed sentences for
 * every failure, never the server's text. The key goes only with the model
 * listing, as Core sends it; the zero-retention list is public and read
 * without it, as Core reads it.
 *
 * The last good listing for a key is kept for the app's life: when a later
 * read fails, the pickers keep that live list instead of the bundled one.
 */
import { createHash } from "node:crypto";

import { listedName } from "../shared/listedModels.js";
import type { ListedModel, LocalModelDetail } from "../shared/types.js";

/** Core: OPENROUTER_MODELS_URL (llm/registry/openrouter-live-catalog.ts). */
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
/** Core: OPENROUTER_ZDR_ENDPOINTS_URL (llm/registry/openrouter-zdr-endpoints.ts). */
export const OPENROUTER_ZDR_ENDPOINTS_URL = "https://openrouter.ai/api/v1/endpoints/zdr";
/** Both answers were about 1 MB on 2026-11-22. */
export const OPENROUTER_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
export const OPENROUTER_TIMEOUT_MS = 10_000;
/** Core reads the zero-retention list again after this long (commands/live-model-catalog.ts, REUSE_MS). */
export const OPENROUTER_ZDR_REUSE_MS = 10 * 60_000;

const CHAT_ENDPOINT = "/api/v1/chat/completions";
const EFFORTS: ReadonlySet<string> = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
/** Core: `supportsThinking` (openrouter-models.ts). */
const THINKING_PARAMETERS: ReadonlySet<string> = new Set(["reasoning", "include_reasoning", "reasoning_effort"]);
/**
 * Core: SORTING_VARIANTS (openrouter-zdr-endpoints.ts). They only change how
 * OpenRouter sorts the base model's endpoints, so the base model answers.
 */
const SORTING_VARIANTS: ReadonlySet<string> = new Set(["nitro", "floor", "exacto"]);
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;
export interface OpenRouterDiscoveryResult {
  readonly ok: boolean;
  readonly models: string[];
  readonly details?: Record<string, LocalModelDetail>;
  readonly error?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

/** Core: `rate` (openrouter-live-pricing.ts). */
function rate(value: string | undefined): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

/** Core: `openRouterModelIsFree` (openrouter-live-pricing.ts). */
function isFree(model: string, pricing: Readonly<Record<string, string>>): boolean {
  return model.endsWith(":free") || (rate(pricing.prompt) === 0 && rate(pricing.completion) === 0 &&
    Object.values(pricing).every((value) => rate(value) === 0));
}

/** A real YYYY-MM-DD date; anything else is not shown as one. */
function calendarDate(value: string): string | undefined {
  if (!CALENDAR_DATE.test(value)) return undefined;
  const start = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(start) && new Date(start).toISOString().slice(0, 10) === value ? value : undefined;
}

/** One listing row, or undefined when it is malformed (Core: `openRouterRowFromListing`). */
function listedModel(value: unknown): ListedModel | null | undefined {
  const row = record(value);
  const id = row?.id;
  if (typeof id !== "string" || id.trim().length === 0 || /[\s\x00-\x1f\x7f]/u.test(id)) return undefined;
  const architecture = record(row?.architecture);
  // Desktop's rule: a chat needs a text answer. Declared outputs without text
  // name a generator, not a chat model. Nothing declared is no reason to hide.
  const outputs = strings(architecture?.output_modalities);
  if (outputs !== undefined && outputs.length > 0 && !outputs.includes("text")) return null;
  const parameters = strings(row?.supported_parameters) ?? [];
  const inputs = strings(architecture?.input_modalities) ?? [];
  const reasoning = record(row?.reasoning);
  const efforts = (strings(reasoning?.supported_efforts) ?? []).filter((effort) => EFFORTS.has(effort));
  const pricing = Object.fromEntries(Object.entries(record(row?.pricing) ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const context = typeof row?.context_length === "number" && Number.isFinite(row.context_length) && row.context_length > 0
    ? row.context_length : undefined;
  const retiresOn = typeof row?.expiration_date === "string" ? calendarDate(row.expiration_date.slice(0, 10)) : undefined;
  const endpoints = strings(row?.endpoints);
  const label = listedName(row?.name);
  return {
    model: id,
    detail: {
      ...(label !== undefined ? { label } : {}),
      ...(context !== undefined ? { contextWindow: context } : {}),
      // Core: `inputModalities.includes("image")` is the vision tag.
      vision: inputs.includes("image"),
      // Core: `supportsToolUse: parameters.includes("tools")`.
      tools: parameters.includes("tools"),
      thinking: parameters.some((parameter) => THINKING_PARAMETERS.has(parameter)) || efforts.length > 0,
      efforts,
      ...(efforts.some((effort) => effort === reasoning?.default_effort) ? { defaultEffort: reasoning!.default_effort as string } : {}),
      priced: rate(pricing.prompt) !== undefined && rate(pricing.completion) !== undefined,
      free: isFree(id, pricing),
      ...(retiresOn !== undefined ? { retiresOn } : {}),
      // Desktop's rule: Core's OpenRouter route calls chat completions.
      ...(endpoints !== undefined && endpoints.length > 0 && !endpoints.includes(CHAT_ENDPOINT) ? { chat: false } : {}),
    },
  };
}

/**
 * The listing's chat models in its own order, or undefined when the answer
 * is not a usable listing (Core: `parseModels`).
 */
export function parseOpenRouterListing(body: unknown): readonly ListedModel[] | undefined {
  const data = record(body)?.data;
  if (!Array.isArray(data) || data.length === 0) return undefined;
  const seen = new Set<string>();
  const models: ListedModel[] = [];
  for (const value of data) {
    const model = listedModel(value);
    if (model === undefined) return undefined;
    const id = model === null ? record(value)?.id as string : model.model;
    if (seen.has(id)) return undefined;
    seen.add(id);
    if (model !== null) models.push(model);
  }
  return models;
}

/** The model ids of OpenRouter's zero-retention endpoints (Core: `recordOpenRouterZdrEndpoints`). */
export function parseOpenRouterZdrEndpoints(body: unknown): ReadonlySet<string> | undefined {
  const data = record(body)?.data;
  if (!Array.isArray(data)) return undefined;
  const models = new Set<string>();
  for (const entry of data) {
    const id = record(entry)?.model_id;
    if (typeof id === "string" && id.trim().length > 0) models.add(id.trim());
  }
  return models.size === 0 ? undefined : models;
}

/**
 * Whether a zero-retention endpoint serves the model; undefined for a router
 * or alias id, which picks its model per request (Core:
 * `openRouterModelHasZdrEndpoint`, `isOpenRouterRouterModel`).
 */
export function openRouterModelHasZdrEndpoint(endpoints: ReadonlySet<string>, model: string): boolean | undefined {
  const id = model.trim();
  const lower = id.toLowerCase();
  if (lower.startsWith("~") || lower.startsWith("openrouter/")) return undefined;
  if (endpoints.has(id)) return true;
  const colon = id.lastIndexOf(":");
  if (colon > 0 && SORTING_VARIANTS.has(id.slice(colon + 1).toLowerCase())) {
    return endpoints.has(id.slice(0, colon));
  }
  return false;
}

class ListingFailure extends Error {}

const FAILED = "Could not load OpenRouter's model list. Try again.";

function failureFor(status: number): string {
  if (status === 401 || status === 403) return "OpenRouter rejected this key. Check your API key.";
  if (status === 429) return "OpenRouter is rate limiting requests. Try again shortly.";
  return `OpenRouter's model list failed (HTTP ${status}).`;
}

export class OpenRouterModelDiscovery {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  /** The last good listing per key (a hash of it, never the key). */
  readonly #listings = new Map<string, readonly ListedModel[]>();
  readonly #listingFlights = new Map<string, Promise<readonly ListedModel[]>>();
  #zeroRetention: { readonly at: number; readonly endpoints: ReadonlySet<string> } | undefined;
  #zeroRetentionFlight: Promise<void> | undefined;

  constructor(options: { readonly fetchImpl?: typeof fetch; readonly now?: () => number } = {}) {
    this.#fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
  }

  /**
   * Every chat model OpenRouter lists, with its facts. `zeroDataRetention`
   * is the person's setting, which may still be read while the listing
   * downloads: while it is on, a model no zero-retention endpoint serves is
   * marked `zeroRetention: false`.
   */
  async discover(options: {
    readonly apiKey: string | null;
    readonly zeroDataRetention: boolean | Promise<boolean>;
  }): Promise<OpenRouterDiscoveryResult> {
    const apiKey = options.apiKey?.trim() || null;
    const partition = createHash("sha256").update(apiKey ?? "public").digest("hex");
    const [listing, zeroDataRetention] = await Promise.all([
      this.#listing(partition, apiKey).then(
        (models) => ({ models }),
        (error: unknown) => ({ error: error instanceof ListingFailure ? error.message : FAILED }),
      ),
      // A setting that cannot be read counts as Core's default, on.
      Promise.resolve(options.zeroDataRetention).catch(() => true).then(async (on) => {
        if (on) await this.#refreshZeroRetention();
        return on;
      }),
    ]);
    const models = "models" in listing ? listing.models : this.#listings.get(partition);
    if (models === undefined) return { ok: false, models: [], error: "error" in listing ? listing.error : FAILED };
    const endpoints = zeroDataRetention ? this.#zeroRetention?.endpoints : undefined;
    const details: Record<string, LocalModelDetail> = Object.create(null);
    for (const entry of models) {
      const zeroRetention = endpoints === undefined ? undefined : openRouterModelHasZdrEndpoint(endpoints, entry.model);
      details[entry.model] = zeroRetention === false ? { ...entry.detail, zeroRetention } : entry.detail;
    }
    return { ok: true, models: models.map((entry) => entry.model), details };
  }

  #listing(partition: string, apiKey: string | null): Promise<readonly ListedModel[]> {
    const pending = this.#listingFlights.get(partition);
    if (pending !== undefined) return pending;
    const flight = this.#readJson(OPENROUTER_MODELS_URL, apiKey).then((body) => {
      const models = parseOpenRouterListing(body);
      if (models === undefined) throw new ListingFailure(FAILED);
      this.#listings.delete(partition);
      this.#listings.set(partition, models);
      // A handful of keys at most; the oldest goes first.
      if (this.#listings.size > 4) this.#listings.delete(this.#listings.keys().next().value!);
      return models;
    }).finally(() => {
      this.#listingFlights.delete(partition);
    });
    this.#listingFlights.set(partition, flight);
    return flight;
  }

  /** Reads the public zero-retention list unless it is fresh. A failed read keeps the last list. */
  #refreshZeroRetention(): Promise<void> {
    const known = this.#zeroRetention;
    if (known !== undefined && this.#now() - known.at < OPENROUTER_ZDR_REUSE_MS) return Promise.resolve();
    this.#zeroRetentionFlight ??= this.#readJson(OPENROUTER_ZDR_ENDPOINTS_URL, null).then((body) => {
      const endpoints = parseOpenRouterZdrEndpoints(body);
      if (endpoints !== undefined) this.#zeroRetention = { at: this.#now(), endpoints };
    }, () => {
      // Core: an unreadable list leaves the models unchecked, never broken.
    }).finally(() => {
      this.#zeroRetentionFlight = undefined;
    });
    return this.#zeroRetentionFlight;
  }

  async #readJson(url: string, apiKey: string | null): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OPENROUTER_TIMEOUT_MS);
    try {
      const response = await this.#fetch(url, {
        ...(apiKey !== null ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
        redirect: "error", credentials: "omit", signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new ListingFailure(failureFor(response.status));
      }
      // Bound the stream, including chunked answers without Content-Length.
      const reader = response.body?.getReader();
      if (!reader) throw new ListingFailure(FAILED);
      let length = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > OPENROUTER_BODY_LIMIT_BYTES) throw new ListingFailure(FAILED);
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      try {
        return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      } catch {
        throw new ListingFailure(FAILED);
      }
    } catch (error) {
      if (controller.signal.aborted) throw new ListingFailure("OpenRouter did not respond in time. Try again.");
      throw error instanceof ListingFailure ? error : new ListingFailure(FAILED);
    } finally {
      clearTimeout(timer);
    }
  }
}

const discovery = new OpenRouterModelDiscovery();

/** The app's one reader, so every picker shares its last good listing. */
export function discoverOpenRouterModels(options: {
  readonly apiKey: string | null;
  readonly zeroDataRetention: boolean | Promise<boolean>;
}): Promise<OpenRouterDiscoveryResult> {
  return discovery.discover(options);
}

/**
 * Core sends `provider.zdr = true` on every OpenRouter request unless
 * `providers.openrouter.zero_data_retention` is false
 * (`openRouterZeroDataRetentionEnabled`, llm/zero-data-retention.ts). A value
 * that cannot be read counts as Core's default, on.
 */
export async function openRouterZeroDataRetentionSetting(
  configGet: (key: string) => Promise<string>,
): Promise<boolean> {
  try {
    const value = await configGet("providers.openrouter.zero_data_retention");
    return typeof value !== "string" || value.trim().toLowerCase() !== "false";
  } catch {
    return true;
  }
}
