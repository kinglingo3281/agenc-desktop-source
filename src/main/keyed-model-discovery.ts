import {
  ABLITERATION_API_BASE_URL,
  ABLITERATION_PROVIDER_NAME,
  parseAbliterationChatModelListing,
} from "../shared/abliterationProvider.js";
import {
  parseVeniceChatModelListing,
  VENICE_API_BASE_URL,
  VENICE_PROVIDER_NAME,
} from "../shared/veniceProvider.js";
import type { ListedModel, LocalModelDetail } from "../shared/types.js";

/** One hosted model list read with its provider's own key, on a host fixed here. */
export interface KeyedModelListing {
  readonly name: string;
  readonly url: string;
  /** The largest body read; a longer one is refused, not cut. */
  readonly maxBytes: number;
  /** The models a session can run with what the list says about each, or null when the body is not a model list. */
  readonly parse: (payload: unknown) => readonly ListedModel[] | null;
}

/** About 170 KB for every Venice text model (Core, llm/model-metadata.ts); room to grow. */
export const VENICE_MODEL_LISTING: KeyedModelListing = Object.freeze({
  name: VENICE_PROVIDER_NAME,
  url: `${VENICE_API_BASE_URL}/models?type=text`,
  maxBytes: 4 * 1024 * 1024,
  parse: parseVeniceChatModelListing,
});

export const ABLITERATION_MODEL_LISTING: KeyedModelListing = Object.freeze({
  name: ABLITERATION_PROVIDER_NAME,
  url: `${ABLITERATION_API_BASE_URL}/models`,
  maxBytes: 1024 * 1024,
  parse: parseAbliterationChatModelListing,
});

/** Venice's full list often takes 1 to 5 seconds (Core gives it 10). */
export const KEYED_MODEL_LISTING_TIMEOUT_MS = 10_000;

class ListingFailure extends Error {}

async function boundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw new ListingFailure();
  const reader = response.body?.getReader();
  if (reader === undefined) throw new ListingFailure();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    // Chunked bodies carry no length, so the stream itself is counted.
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new ListingFailure();
      parts.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const combined = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) { combined.set(part, offset); offset += part.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(combined)); }
  catch { throw new ListingFailure(); }
}

function redirectRefused(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === "object" && cause !== null && "message" in cause &&
    cause.message === "unexpected redirect";
}

/**
 * List a provider's models with its key. The key goes only to the listing's
 * fixed HTTPS URL: no redirect is followed and no cookie or referrer is sent.
 * The body is bounded, read as JSON and kept only as what the parser
 * returns. Failures are this app's own words or a bare HTTP status, never the
 * server's text or the key. A list with no usable model is a failure, as in
 * Core, which then keeps its bundled rows; the picker keeps them too.
 */
export async function discoverKeyedModels(
  listing: KeyedModelListing,
  apiKey: string | null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = KEYED_MODEL_LISTING_TIMEOUT_MS,
): Promise<{ readonly ok: boolean; readonly models: string[]; readonly details?: Record<string, LocalModelDetail>; readonly error?: string }> {
  if (apiKey === null || apiKey.trim().length === 0) {
    return { ok: false, models: [], error: `Add your ${listing.name} API key to load models.` };
  }
  if (apiKey.length > 8_192 || !/^[\x21-\x7e]+$/.test(apiKey)) {
    return { ok: false, models: [], error: `${listing.name} cannot use this key. Save it again.` };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response | undefined;
  try {
    response = await fetchImpl(listing.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (response.redirected || (response.url !== "" && response.url !== listing.url) ||
      (response.status >= 300 && response.status < 400)) {
      return { ok: false, models: [], error: `${listing.name} redirected the model listing and the request was refused.` };
    }
    if (!response.ok) return { ok: false, models: [], error: `HTTP ${response.status}` };
    const models = listing.parse(await boundedJson(response, listing.maxBytes));
    if (models === null) throw new ListingFailure();
    if (models.length === 0) return { ok: false, models: [], error: `${listing.name} listed no models AgenC can use.` };
    return { ok: true, models: models.map((entry) => entry.model), details: Object.fromEntries(models.map((entry) => [entry.model, entry.detail])) };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, models: [], error: `${listing.name} did not answer within ${timeoutMs / 1_000} seconds.` };
    }
    if (redirectRefused(error)) {
      return { ok: false, models: [], error: `${listing.name} redirected the model listing and the request was refused.` };
    }
    return {
      ok: false,
      models: [],
      error: error instanceof ListingFailure
        ? `${listing.name} returned a model list AgenC cannot read.`
        : `${listing.name} could not be reached.`,
    };
  } finally {
    clearTimeout(timer);
    void response?.body?.cancel().catch(() => {});
  }
}
