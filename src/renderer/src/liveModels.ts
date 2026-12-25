import type { LocalModelDetail } from "../../shared/types.js";
import { isModelUnavailable, modelsForProvider } from "./modelCatalog.js";
import { keepModelFacts } from "./modelFacts.js";
import { LIST_DECIDES } from "./modelPickerModels.js";
import { providerMeta } from "./providerCatalog.js";

/** The ids each provider listed when it was read last. */
const listed = new Map<string, ReadonlySet<string>>();

/** Reads a provider's list and keeps what it says about the models with tool calls that the catalog does not offer. */
export async function readLiveModels(provider: string, url: string, envVar?: string): ReturnType<typeof window.agenc.probeLocalModels> {
  const result = await window.agenc.probeLocalModels(provider, url, envVar);
  if (result.ok) listed.set(provider, new Set(result.models));
  if (result.ok && result.details !== undefined) {
    const offered = new Set(modelsForProvider(provider).map((row) => row.model));
    keepModelFacts(provider, Object.fromEntries(Object.entries(result.details).filter(([id, detail]) =>
      detail.tools === true && !offered.has(id) && (LIST_DECIDES.has(provider) || !isModelUnavailable(id, provider)))));
  }
  return result;
}

/** What nobody has said about a model yet, in a few words for its row in a list. Null when there is nothing to say. */
export function notKnownYet(provider: string | null | undefined, id: string, detail?: LocalModelDetail): string | null {
  const slug = provider?.trim().toLowerCase() ?? "";
  if (providerMeta(slug)?.kind !== "cloud") return null;
  const rows = modelsForProvider(slug), row = rows.find((entry) => entry.model === id);
  // Of Copilot Core knows the ids alone. The same words on every row would say nothing.
  if (row !== undefined && (row.listedOnly !== true || rows.every((entry) => entry.listedOnly === true))) return null;
  const missing = [
    ...(detail?.priced === true ? [] : ["price"]), ...(detail?.efforts !== undefined ? [] : ["effort"]),
    ...(detail?.contextWindow !== undefined ? [] : ["context size"]), ...(detail?.tools === true ? [] : ["tool use"]),
  ];
  if (missing.length === 0) return null;
  const words = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return `${words[0]!.toUpperCase()}${words.slice(1)} not known yet`;
}

/**
 * Core's answer when a running chat cannot move to a model it has no row for, in plain words. A new chat takes such a
 * model, so that is the way. Only for a model its provider lists: to a mistyped id Core's own words name the right one.
 */
export function unknownModelRefusal(summary: string, provider: string, model: string, label: string): string | undefined {
  return /\bunknown model '/u.test(summary) && listed.get(provider)?.has(model) === true
    ? `AgenC does not know ${label} yet, so this chat cannot move to it. A new chat can use it.` : undefined;
}
