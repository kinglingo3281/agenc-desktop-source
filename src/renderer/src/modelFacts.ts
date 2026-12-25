import { ownValue } from "../../shared/ownValue.js";
import type { LocalModelDetail } from "../../shared/types.js";

/**
 * What a provider's own list said about the models the catalog has no row for. Core runs such a model with what that list
 * says (agenc-core llm/registry/published-model-catalog.ts), and so does the app: the window, the pictures and the effort
 * levels come from here where the catalog has none. Kept across starts, so a chat on such a model reads right before
 * anybody opens a list again. Written by `readLiveModels` alone.
 */
type Facts = Record<string, Readonly<Record<string, LocalModelDetail>>>;
const KEY = "agenc-desktop:listed-models";
let facts: Facts | null = null;
/** The main process reads the catalog too, and has no window. */
const storage = (): { getItem(key: string): string | null; setItem(key: string, value: string): void } | undefined =>
  (globalThis as { window?: { localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void } } }).window?.localStorage;

function all(): Facts {
  if (facts !== null) return facts;
  facts = {};
  try {
    const kept: unknown = JSON.parse(storage()?.getItem(KEY) ?? "null");
    if (kept !== null && typeof kept === "object" && !Array.isArray(kept)) facts = kept as Facts;
  } catch { /* Nothing readable: nothing is known. */ }
  return facts;
}

export function modelFacts(provider: string, model: string): LocalModelDetail | undefined {
  return ownValue(ownValue(all(), provider) ?? undefined, model) ?? undefined;
}

/** Takes the place of what was known for the provider: a model its list no longer has goes. */
export function keepModelFacts(provider: string, models: Readonly<Record<string, LocalModelDetail>>): void {
  facts = { ...all(), [provider]: models };
  try { storage()?.setItem(KEY, JSON.stringify(facts)); } catch { /* Full or closed storage: known until the app ends. */ }
}
