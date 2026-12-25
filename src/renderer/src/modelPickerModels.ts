import { ownValue } from "../../shared/ownValue.js";
import type { LocalModelDetail } from "../../shared/types.js";
import { ABLITERATION_PROVIDER_ID } from "../../shared/abliterationProvider.js";
import { KIMI_PROVIDER_ID } from "../../shared/kimiProvider.js";
import { VENICE_PROVIDER_ID } from "../../shared/veniceProvider.js";
import { isModelUnavailable } from "./modelCatalog.js";
import {
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../../shared/zaiProvider.js";

export interface PickerModelRow {
  readonly id: string;
  readonly label: string;
  readonly contextWindow?: number | null;
  readonly live?: boolean;
  readonly detail?: LocalModelDetail;
}

/** Providers whose successful account-scoped listing is the model truth. */
export function providerHasAuthoritativeModelDiscovery(
  providerId: string | null | undefined,
): boolean {
  const normalized = providerId?.trim().toLowerCase();
  return (
    normalized === "openai" ||
    normalized === "cerebras" ||
    normalized === "ollama-cloud" ||
    normalized === KIMI_PROVIDER_ID ||
    normalized === VENICE_PROVIDER_ID ||
    normalized === ABLITERATION_PROVIDER_ID ||
    normalized === ZAI_PROVIDER_ID ||
    normalized === ZAI_CODING_PLAN_PROVIDER_ID
  );
}

/**
 * Providers whose current live listing is their whole catalog, while a typed
 * id stays allowed. OpenRouter lists every model it serves, and Core refuses
 * one its current listing does not have (`assertModelCatalogSelection`,
 * agenc-core llm/model-catalog-selection.ts); while the listing cannot be
 * read Core accepts a typed vendor/model id, so the picker keeps offering
 * one.
 */
export function providerLiveListingIsComplete(
  providerId: string | null | undefined,
): boolean {
  return providerId?.trim().toLowerCase() === "openrouter";
}

/**
 * Providers whose live list decides in Core too: a model on it is served, whatever a date in Core's bundled rows says
 * (agenc-core llm/registry/model-retirement.ts). From every other list Core refuses what its rows call ended.
 */
export const LIST_DECIDES: ReadonlySet<string> = new Set(["openrouter", "ollama-cloud", VENICE_PROVIDER_ID, ABLITERATION_PROVIDER_ID]);

/**
 * Merge a curated catalog with a provider listing. OpenAI, Cerebras, Kimi,
 * Venice, abliteration.ai and Z.AI are special: their listings are
 * credential/account scoped (Core refuses a Venice or abliteration.ai model its
 * live list leaves out), so a successful
 * response is authoritative and curated rows not present in it must stay out.
 * This also keeps private Dedicated Endpoint ids that cannot live in the
 * checked-in public catalog. OpenRouter's current listing replaces its bundled
 * rows the same way, in the listing's order, with the listing's own names for
 * the models the bundle does not carry. Other providers retain additive
 * behavior.
 */
export function modelsForPicker(options: {
  readonly providerId: string | null | undefined;
  readonly curated: readonly PickerModelRow[];
  readonly discovered: readonly string[];
  readonly discoveredDetails?: Readonly<Record<string, LocalModelDetail>>;
  readonly discoveryCurrent: boolean;
}): readonly PickerModelRow[] {
  const provider = options.providerId?.trim().toLowerCase() ?? "";
  const discovered = options.discoveryCurrent
    ? [...new Set(options.discovered.map((id) => id.trim()))].filter(
        (id) => id.length > 0 && (LIST_DECIDES.has(provider) || !isModelUnavailable(id, provider)),
      )
    : [];
  const curatedById = new Map(options.curated.map((row) => [row.id, row]));
  const discoveredIds = new Set(discovered);
  const detailFor = (id: string): LocalModelDetail | undefined =>
    discoveredIds.has(id) ? ownValue(options.discoveredDetails, id) : undefined;
  const withLiveDetail = (row: PickerModelRow): PickerModelRow => {
    const detail = detailFor(row.id);
    return detail === undefined ? row : { ...row, detail };
  };
  const liveRow = (id: string): PickerModelRow =>
    withLiveDetail({ id, label: detailFor(id)?.label ?? id, live: true });

  const authoritativeDiscovery =
    providerHasAuthoritativeModelDiscovery(options.providerId) ||
    providerLiveListingIsComplete(options.providerId);
  if (authoritativeDiscovery && options.discoveryCurrent) {
    return discovered.map((id) => {
      const curated = curatedById.get(id);
      return curated === undefined ? liveRow(id) : withLiveDetail(curated);
    });
  }

  return [
    ...options.curated.map(withLiveDetail),
    ...discovered.filter((id) => !curatedById.has(id)).map(liveRow),
  ];
}

/** Keep a valid choice, otherwise prefer a curated model the account lists. */
export function preferredAvailableModel(options: {
  readonly current: string | null | undefined;
  readonly preferred: readonly string[];
  readonly available: readonly string[];
}): string {
  const available = new Set(options.available);
  if (options.current != null && available.has(options.current)) {
    return options.current;
  }
  return (
    options.preferred.find((model) => available.has(model)) ??
    options.available[0] ??
    ""
  );
}
