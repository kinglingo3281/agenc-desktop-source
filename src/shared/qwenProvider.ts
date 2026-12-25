import { REVIEWED_MODEL_METADATA } from "./reviewedModelMetadata.js";
/** Stable Desktop contracts for QwenCloud's two credential products. */
export const QWEN_PROVIDER_ID = "qwen";
export const QWEN_PROVIDER_NAME = "QwenCloud";
export const QWEN_API_KEY_ENV = "DASHSCOPE_API_KEY";
export const QWEN_API_BASE_URL =
  "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";

export const QWEN_TOKEN_PLAN_PROVIDER_ID = "qwen-token-plan";
export const QWEN_TOKEN_PLAN_PROVIDER_NAME = "QwenCloud Token Plan";
export const QWEN_TOKEN_PLAN_API_KEY_ENV = "QWEN_TOKEN_PLAN_API_KEY";
export const QWEN_TOKEN_PLAN_API_BASE_URL =
  "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";

export const QWEN_DEFAULT_MODEL = "qwen3.8-max";
export const QWEN_38_CONTEXT_WINDOW = 1_000_000;
export const QWEN_38_REASONING_EFFORTS = ["low", "medium", "xhigh"] as const;
export const QWEN_38_DEFAULT_REASONING_EFFORT = "xhigh";

export interface QwenChatModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensUpperLimit?: number;
  readonly vision: boolean;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  /** QwenCloud's announced end; Core refuses the model from that UTC day on. */
  readonly retiresOn?: string;
}

/**
 * Current international Pay-As-You-Go chat models in product order.
 * The live `/models` response may append other current Qwen chat releases.
 */
export const QWEN_PAYG_CHAT_MODELS: readonly QwenChatModel[] = Object.values(REVIEWED_MODEL_METADATA.qwen);

/**
 * Exact Token Plan chat allowlist supported by the pinned Core runtime.
 * Keep this closed: a model returned by discovery must not be selectable until
 * Core can construct the same provider/model pair.
 */
const QWEN_TOKEN_PLAN_REVIEWED: Readonly<Record<string, QwenChatModel>> = REVIEWED_MODEL_METADATA["qwen-token-plan"];
const QWEN_TOKEN_PLAN_LEADING_IDS = [
  "qwen3.8-max",
  "qwen4-max",
  "qwen3.8-flash",
  "qwen3.7-max",
  "qwen3.7-plus",
  "qwen3.6-flash",
] as const;

/**
 * Core's Token Plan rows (QwenCloud's supported-models table: the Qwen models
 * and the plan's DeepSeek and GLM deployments), Desktop's leading order first.
 */
export const QWEN_TOKEN_PLAN_CHAT_MODEL_IDS: readonly string[] = Object.freeze([
  ...QWEN_TOKEN_PLAN_LEADING_IDS.filter((model) => model in QWEN_TOKEN_PLAN_REVIEWED),
  ...Object.keys(QWEN_TOKEN_PLAN_REVIEWED).filter(
    (model) => !(QWEN_TOKEN_PLAN_LEADING_IDS as readonly string[]).includes(model),
  ),
]);

const QWEN_TOKEN_PLAN_CHAT_MODEL_ID_SET: ReadonlySet<string> = new Set(
  QWEN_TOKEN_PLAN_CHAT_MODEL_IDS,
);

/** Whether Core currently accepts this model through the Token Plan provider. */
export function isQwenTokenPlanChatModelId(id: string): boolean {
  return QWEN_TOKEN_PLAN_CHAT_MODEL_ID_SET.has(id.trim().toLowerCase());
}

/** Models currently supported through the separate Token Plan product. */
export const QWEN_TOKEN_PLAN_CHAT_MODELS: readonly QwenChatModel[] =
  Object.freeze(QWEN_TOKEN_PLAN_CHAT_MODEL_IDS.map((model) => QWEN_TOKEN_PLAN_REVIEWED[model]!));

const QWEN_MEDIA_MODEL_PART =
  /(?:^|[-_.:/])(?:asr|audio|embedding|image|moderation|ocr|rerank|speech|tts|video|voice)(?:$|[-_.:/])/i;

/** Reviewed hosted chat IDs plus current Qwen families; reject dedicated media. */
export function isQwenChatModelId(id: string): boolean {
  const normalized = id.trim();
  if (QWEN_PAYG_CHAT_MODELS.some(entry => entry.model.toLowerCase() === normalized.toLowerCase())) return true;
  if (QWEN_MEDIA_MODEL_PART.test(normalized)) return false;
  if (/^qwen3-coder(?:[-_.].*)?$/i.test(normalized)) return true;
  const version = /^qwen(\d+)(?:\.(\d+))?(?:[-_.].*)?$/i.exec(normalized);
  if (version === null) return false;
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 3 || (major === 3 && minor >= 6);
}

/**
 * Parse an OpenAI-shaped listing, admitting other vendors only when their exact
 * hosted IDs have reviewed chat/tool contracts. Dedicated media stays excluded.
 */
export function parseQwenChatModelListing(
  payload: unknown,
  provider: typeof QWEN_PROVIDER_ID | typeof QWEN_TOKEN_PLAN_PROVIDER_ID,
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
        .filter((id) => id.length > 0 && isQwenChatModelId(id)),
    ),
  ];

  if (provider === QWEN_TOKEN_PLAN_PROVIDER_ID) {
    const listedTokenPlanModels = new Set(
      listed
        .filter(isQwenTokenPlanChatModelId)
        .map((id) => id.toLowerCase()),
    );
    return QWEN_TOKEN_PLAN_CHAT_MODEL_IDS.filter((id) =>
      listedTokenPlanModels.has(id),
    );
  }

  const curated = QWEN_PAYG_CHAT_MODELS.map((entry) => entry.model);
  const curatedSet = new Set(curated);

  return [
    ...curated.filter((id) => listed.includes(id)),
    ...listed.filter((id) => !curatedSet.has(id)),
  ];
}
