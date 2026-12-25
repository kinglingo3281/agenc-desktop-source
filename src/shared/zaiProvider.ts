import { REVIEWED_MODEL_METADATA } from "./reviewedModelMetadata.js";
/** Stable Desktop contracts for Z.AI's separately billed GLM products. */
export const ZAI_PROVIDER_ID = "zai";
export const ZAI_PROVIDER_NAME = "Z.AI";
export const ZAI_API_KEY_ENV = "ZAI_API_KEY";
export const ZAI_API_BASE_URL = "https://api.z.ai/api/paas/v4";

export const ZAI_CODING_PLAN_PROVIDER_ID = "zai-coding-plan";
export const ZAI_CODING_PLAN_PROVIDER_NAME = "Z.AI Coding Plan";
export const ZAI_CODING_PLAN_API_KEY_ENV = "ZAI_CODING_PLAN_API_KEY";
export const ZAI_CODING_PLAN_API_BASE_URL =
  "https://api.z.ai/api/coding/paas/v4";

export const ZAI_DEFAULT_MODEL = "glm-5.3";

export const ZAI_MODEL_CONTEXT_WINDOW = 1_000_000;
export const ZAI_MAX_OUTPUT_TOKENS = 131_072;
export const ZAI_REASONING_EFFORTS = ["low", "high", "max"] as const;
export const ZAI_DEFAULT_REASONING_EFFORT = "max";

export interface ZaiChatModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens?: number;
  readonly vision: boolean;
  readonly tools: true;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
}

/** Reviewed standard API chat models; billing-plan membership remains separate. */
export const ZAI_CHAT_MODELS: readonly ZaiChatModel[] = Object.values(REVIEWED_MODEL_METADATA.zai)
  .map(entry => ({ ...entry, tools: true as const }));

/**
 * The models of the Coding Plan as Core has them. Keep the catalog closed to
 * those even if discovery returns unrelated account models.
 */
export const ZAI_CODING_PLAN_CHAT_MODELS: readonly ZaiChatModel[] =
  Object.freeze(Object.values(REVIEWED_MODEL_METADATA["zai-coding-plan"]).map(entry => ({ ...entry, tools: true as const })));

/** Dedicated media endpoints must never be admitted as chat sessions. */
export function isZaiChatModelId(id: string): boolean {
  return /^glm-[0-9]/i.test(id.trim());
}

/**
 * Parse the OpenAI-shaped listing observed on the standard API. The checked-in
 * catalog remains the metadata authority, while this lets an account expose
 * older/current GLM chat releases without admitting image, OCR, or ASR models.
 */
export function parseZaiChatModelListing(
  payload: unknown,
  provider:
    | typeof ZAI_PROVIDER_ID
    | typeof ZAI_CODING_PLAN_PROVIDER_ID = ZAI_PROVIDER_ID,
): readonly string[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [];
  }
  const data = (payload as { readonly data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const listed = [
    ...new Set(
      data
        .map((entry) =>
          typeof entry === "object" && entry !== null && !Array.isArray(entry)
            ? (entry as { readonly id?: unknown }).id
            : undefined,
        )
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && isZaiChatModelId(id)),
    ),
  ];
  const curated = ZAI_CHAT_MODELS.map((entry) => entry.model);
  if (provider === ZAI_CODING_PLAN_PROVIDER_ID) {
    const listedIds = new Set(listed.map((id) => id.toLowerCase()));
    return ZAI_CODING_PLAN_CHAT_MODELS.map((entry) => entry.model).filter(
      (id) => listedIds.has(id),
    );
  }
  const curatedSet = new Set(curated);
  return [
    ...curated.filter((id) => listed.includes(id)),
    ...listed.filter((id) => !curatedSet.has(id)),
  ];
}
