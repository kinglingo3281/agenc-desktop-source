import type { LocalModelDetail } from "../../shared/types.js";

/**
 * A provider's last live model listing, shared by every composer, so a new
 * chat's model browser shows it at once instead of fetching it again.
 */
export interface LiveModelListing {
  readonly models: readonly string[];
  readonly details: Readonly<Record<string, LocalModelDetail>>;
  /** When the listing was read, in epoch milliseconds. */
  readonly at: number;
}

/** A listing younger than this is shown without a refresh. */
export const LIVE_MODEL_FRESH_MS = 60_000;

const listings = new Map<string, LiveModelListing>();

/** One listing per provider and endpoint, so a changed server URL reads anew. */
export function liveModelKey(providerId: string, url: string): string {
  return JSON.stringify([providerId, url]);
}

export function cachedLiveModels(key: string): LiveModelListing | undefined {
  return listings.get(key);
}

export function storeLiveModels(
  key: string,
  models: readonly string[],
  details: Readonly<Record<string, LocalModelDetail>>,
  at: number = Date.now(),
): void {
  listings.set(key, { models, details, at });
}

const staleListeners = new Set<(providerId: string) => void>();

/**
 * A setting a provider's listing depends on changed (OpenRouter marks the
 * models no zero-retention endpoint serves while that switch is on): drop
 * the listings kept for it and tell every picker holding one to read it again.
 */
export function markLiveModelsStale(providerId: string): void {
  for (const key of [...listings.keys()]) {
    const [provider] = JSON.parse(key) as [string, string];
    if (provider === providerId) listings.delete(key);
  }
  for (const listener of [...staleListeners]) listener(providerId);
}

/** Calls `listener` with each provider whose listing went stale; returns the unsubscribe. */
export function onLiveModelsStale(listener: (providerId: string) => void): () => void {
  staleListeners.add(listener);
  return () => {
    staleListeners.delete(listener);
  };
}
