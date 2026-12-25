import { REVIEWED_MODEL_METADATA } from "./reviewedModelMetadata.js";
/** Stable Desktop contract for Moonshot's native global Kimi API. */
export const KIMI_PROVIDER_ID = "kimi";
export const KIMI_PROVIDER_NAME = "Kimi (Moonshot)";
export const KIMI_API_KEY_ENV = "MOONSHOT_API_KEY";
export const KIMI_API_BASE_URL = "https://api.moonshot.ai/v1";

export const KIMI_DEFAULT_MODEL = "kimi-k3";
export const KIMI_K3_CONTEXT_WINDOW = 1_048_576;
export const KIMI_STANDARD_CONTEXT_WINDOW = 262_144;
export const KIMI_K3_MAX_OUTPUT_TOKENS = 131_072;
export const KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT = 1_048_576;
export const KIMI_REASONING_EFFORTS = ["low", "high", "max"] as const;
export const KIMI_DEFAULT_REASONING_EFFORT = "max";

export interface KimiChatModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensUpperLimit?: number;
  readonly vision: boolean;
  readonly tools: true;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly effortNote?: string;
}

/**
 * Moonshot's global chat models with Desktop's names and notes, in product order. It is deliberately
 * closed: Core rejects retired and unknown ids instead of silently routing them
 * through the old openai-compatible slot. Model windows and reasoning controls
 * mirror https://platform.kimi.ai/docs/api/models-overview.md; every row accepts
 * image input through Moonshot's uploaded-file/base64 multimodal protocol.
 */
const NAMED_KIMI_MODELS: readonly KimiChatModel[] = [
  {
    model: KIMI_DEFAULT_MODEL,
    label: "Kimi K3",
    contextWindow: KIMI_K3_CONTEXT_WINDOW,
    maxOutputTokens: KIMI_K3_MAX_OUTPUT_TOKENS,
    maxOutputTokensUpperLimit: KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT,
    vision: true,
    tools: true,
    efforts: KIMI_REASONING_EFFORTS,
    defaultEffort: KIMI_DEFAULT_REASONING_EFFORT,
  },
  // Core's K3 family contract (kimi-models.ts): the K3 window, output limits,
  // efforts and default.
  {
    model: "kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    contextWindow: KIMI_K3_CONTEXT_WINDOW,
    maxOutputTokens: KIMI_K3_MAX_OUTPUT_TOKENS,
    maxOutputTokensUpperLimit: KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT,
    vision: true,
    tools: true,
    efforts: KIMI_REASONING_EFFORTS,
    defaultEffort: KIMI_DEFAULT_REASONING_EFFORT,
  },
  {
    model: "kimi-k3.1-pro-highspeed",
    label: "Kimi K3.1 Pro Highspeed",
    contextWindow: KIMI_K3_CONTEXT_WINDOW,
    maxOutputTokens: KIMI_K3_MAX_OUTPUT_TOKENS,
    maxOutputTokensUpperLimit: KIMI_K3_MAX_OUTPUT_TOKENS_UPPER_LIMIT,
    vision: true,
    tools: true,
    efforts: KIMI_REASONING_EFFORTS,
    defaultEffort: KIMI_DEFAULT_REASONING_EFFORT,
  },
  {
    model: "kimi-k2.7-code",
    label: "Kimi K2.7 Code",
    contextWindow: KIMI_STANDARD_CONTEXT_WINDOW,
    vision: true,
    tools: true,
    efforts: [],
    effortNote: "Thinking is always on for Kimi Code models, not an effort level",
  },
  {
    model: "kimi-k2.7-code-highspeed",
    label: "Kimi K2.7 Code Highspeed",
    contextWindow: KIMI_STANDARD_CONTEXT_WINDOW,
    vision: true,
    tools: true,
    efforts: [],
    effortNote: "Thinking is always on for Kimi Code models, not an effort level",
  },
  {
    model: "kimi-k2.6",
    label: "Kimi K2.6",
    contextWindow: KIMI_STANDARD_CONTEXT_WINDOW,
    vision: true,
    tools: true,
    efforts: [],
    effortNote: "Thinking is an on/off API control, enabled by default, not effort levels",
  },
];
/** The allowlist: the models above, then what a newer Core accepts besides. */
export const KIMI_CHAT_MODELS: readonly KimiChatModel[] = Object.freeze([
  ...NAMED_KIMI_MODELS,
  ...Object.values(REVIEWED_MODEL_METADATA.kimi).filter((entry) => !NAMED_KIMI_MODELS.some((row) => row.model === entry.model))
    .map((entry) => ({ ...entry, tools: true as const })),
]);

const KIMI_CHAT_MODEL_BY_ID: ReadonlyMap<string, string> = new Map(
  KIMI_CHAT_MODELS.map((entry) => [entry.model.toLowerCase(), entry.model]),
);

/** Whether Core's native provider can construct this exact global model id. */
export function isKimiChatModelId(id: string): boolean {
  return KIMI_CHAT_MODEL_BY_ID.has(id.trim().toLowerCase());
}

/**
 * Parse Moonshot's OpenAI-shaped `/models` response. A successful listing is
 * account-authoritative, but only the same closed ids supported by Core are
 * selectable. Canonical product order keeps the default stable.
 */
export function parseKimiChatModelListing(payload: unknown): readonly string[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [];
  }
  const data = (payload as { readonly data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const listed = new Set(
    data
      .map((entry) =>
        typeof entry === "object" && entry !== null && !Array.isArray(entry)
          ? (entry as { readonly id?: unknown }).id
          : undefined,
      )
      .filter((id): id is string => typeof id === "string")
      .map((id) => id.trim().toLowerCase())
      .filter((id) => KIMI_CHAT_MODEL_BY_ID.has(id)),
  );
  return KIMI_CHAT_MODELS.map((entry) => entry.model).filter((id) =>
    listed.has(id.toLowerCase()),
  );
}
