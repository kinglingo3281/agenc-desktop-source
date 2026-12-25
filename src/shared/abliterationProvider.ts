import { listedName, positiveInteger } from "./listedModels.js";
import { REVIEWED_MODEL_METADATA } from "./reviewedModelMetadata.js";
import type { ListedModel, LocalModelDetail } from "./types.js";

/**
 * abliteration.ai as Core's native `abliteration` provider
 * (runtime/src/llm/registry/abliteration-models.ts at the pinned Core commit).
 * Core reads two key names, in this order: `ABLIT_KEY` is the one the
 * provider documents and the one Core reports, so it is the one Settings saves.
 */
export const ABLITERATION_PROVIDER_ID = "abliteration";
export const ABLITERATION_PROVIDER_NAME = "abliteration.ai";
export const ABLITERATION_API_KEY_ENV_VARS = ["ABLIT_KEY", "ABLITERATION_API_KEY"] as const;
export const ABLITERATION_API_KEY_ENV = ABLITERATION_API_KEY_ENV_VARS[0];
export const ABLITERATION_BASE_URL_ENV = "ABLITERATION_BASE_URL";
export const ABLITERATION_API_BASE_URL = "https://api.abliteration.ai/v1";

/** Core's bundled rows, in Core's order: the default model leads. */
const BUNDLED_ORDER: readonly string[] = Object.keys(REVIEWED_MODEL_METADATA.abliteration);

/** A model id as the picker may show and send it: printable, no spaces, bounded. */
const MODEL_ID = /^[\x21-\x7e]{1,256}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

/**
 * The models an AgenC session can run from abliteration.ai's `GET /v1/models`,
 * by Core's own rule (parseAbliterationModels): available to the key's
 * project, not locked, ready, text out, and listing `tools` among their
 * features. Core refuses any other id, so a successful list is the whole menu,
 * and it runs each model with what the list says about it. The list names no
 * effort levels: Core has them for its own rows only, so `efforts` stays out.
 * Core's bundled order leads. Null when the body is not a model list.
 */
export function parseAbliterationChatModelListing(payload: unknown): readonly ListedModel[] | null {
  const data = record(payload)?.data;
  if (!Array.isArray(data)) return null;
  const models = new Map<string, LocalModelDetail>();
  for (const value of data) {
    const row = record(value);
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    const access = record(row?.access);
    if (row === null || !MODEL_ID.test(id) || access?.available !== true || access.locked === true ||
      row.is_ready !== true) continue;
    const output = strings(row.output_modalities);
    if (output !== undefined && !output.includes("text")) continue;
    const features = strings(row.supported_features);
    if (features !== undefined && !features.includes("tools")) continue;
    const label = listedName(row.display_name) ?? listedName(row.name), window = positiveInteger(row.context_length), pricing = record(row.pricing);
    models.set(id, {
      ...(label !== undefined ? { label } : {}),
      ...(window !== undefined ? { contextWindow: window } : {}),
      vision: strings(row.input_modalities)?.includes("image") === true,
      tools: true,
      thinking: features?.includes("reasoning") === true,
      // A model that does not reason has no levels to miss.
      ...(features !== undefined && !features.includes("reasoning") ? { efforts: [] } : {}),
      priced: usdPerToken(pricing?.prompt) && usdPerToken(pricing?.completion),
    });
  }
  const rank = (id: string): number => {
    const index = BUNDLED_ORDER.indexOf(id);
    return index < 0 ? BUNDLED_ORDER.length : index;
  };
  return [...models].map(([model, detail]) => ({ model, detail })).sort((a, b) => rank(a.model) - rank(b.model));
}

const usdPerToken = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0 && Number(value) >= 0;
