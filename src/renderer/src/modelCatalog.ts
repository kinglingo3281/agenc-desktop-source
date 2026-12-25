/**
 * Per-provider model catalog, mirrored from the runtime's registry
 * (llm/registry: REGISTERED_MODEL_CATALOG + BUILT_IN_PROVIDER_MODEL_CATALOG,
 * runtime 0.16). One credential per provider unlocks every model here.
 * Regenerate when the runtime updates; unknown providers fall back to
 * their daemon-reported default model.
 */

import { CEREBRAS_DEDICATED_MODELS } from "../../shared/cerebrasProvider.js";
import { formerProvider } from "../../shared/formerProviders.js";
import { ownValue } from "../../shared/ownValue.js";
import { modelFacts } from "./modelFacts.js";

import { OLLAMA_CLOUD_MODELS, OLLAMA_CLOUD_RETIRED_MODELS } from "../../shared/ollamaCloudModels.js";
import { DEEPSEEK_MODELS, DEEPSEEK_MODEL_ALIASES } from "../../shared/deepseekModels.js";
import { KIMI_CHAT_MODELS } from "../../shared/kimiProvider.js";
import { OPENAI_REASONING_MODELS } from "../../shared/openaiReasoningModels.js";
import { REVIEWED_MODEL_METADATA, UNOFFERED_MODEL_METADATA } from "../../shared/reviewedModelMetadata.js";
import {
  META_CHAT_MODELS,
  metaDefaultReasoningEffortFor,
  metaReasoningEffortsFor,
} from "../../shared/metaProvider.js";
import {
  QWEN_PAYG_CHAT_MODELS,
  QWEN_TOKEN_PLAN_CHAT_MODELS,
} from "../../shared/qwenProvider.js";
import {
  ZAI_CHAT_MODELS,
  ZAI_CODING_PLAN_CHAT_MODELS,
} from "../../shared/zaiProvider.js";

/**
 * How a model is named on screen, everywhere. The catalog had three
 * conventions at once — "GPT-5.6 Sol" next to "gpt-5.4" next to
 * "x-ai/grok-4.5" — and which one you got depended on who last edited the
 * row. One rule now:
 *
 *   The vendor's product name, in words, title case. Never the API id.
 *   - Family and version as the vendor writes them: GPT-5.6, Grok 4.6,
 *     Claude Opus 4.8, Gemini 3.1 Pro, MiniMax M3.
 *   - Variants are words, capitalised: Mini, Nano, Flash, Lite, Pro, Fast,
 *     Instant, Versatile, Instruct, Coder, Scout, Codex, Spark.
 *   - Parameter counts uppercase the unit: 70B, 120B, 30B A3B.
 *   - Build and date stamps are dropped; they mean nothing to the reader
 *     and only survive where two rows would otherwise collide.
 *   - Where the provider routes across vendors (OpenRouter), the vendor
 *     leads: "OpenAI GPT-5", "xAI Grok 4.5".
 *
 * `label` is display only — every lookup keys off `model`.
 */
export interface CatalogModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensUpperLimit?: number;
  /**
   * Reasoning effort levels the model's API actually accepts, verified
   * against the runtime registry (openai, grok) and provider docs (the
   * rest). Empty = the model has no effort dial; the chip hides it.
   * Undefined = unverified; the chip falls back to low/medium/high.
   */
  readonly efforts?: readonly string[];
  /** Caveat shown with the effort options when the dial means something else. */
  readonly effortNote?: string;
  /**
   * Effort written through when the model is picked and the stored
   * global effort is missing or outside this model's enum. Providers
   * with per-model enums (NVIDIA NIM) run surprising defaults when the
   * field is absent — kimi-k3 defaults to max, deepseek-v4-pro to
   * none — so the pill pins an explicit level to keep what it shows
   * and what goes on the wire the same thing.
   */
  readonly defaultEffort?: string;
  /** Whether the model accepts image attachments. Undefined = unverified. */
  readonly vision?: boolean;
  /**
   * Served by the ChatGPT subscription backend. A subscription sign-in
   * reaches only these: asking it for a platform-only model answers
   * "not supported when using Codex with a ChatGPT account" and the turn
   * dies instantly, so they are hidden in that mode.
   */
  readonly chatgpt?: boolean;
  /**
   * Listed by the runtime registry but not reachable through normal
   * inference (verified by running a turn against it), so pickers hide
   * it: offering it would just produce empty replies.
   */
  readonly unavailable?: true;
  /**
   * Core gives the model no tool use (`supportsToolUse: false`), and an
   * AgenC chat sends its tools on every turn. Pickers hide it as they hide
   * an unreachable model, and a chat already on it is told why.
   */
  readonly noTools?: true;
  /**
   * Core lists the id and nothing else about it (Copilot's models and some of
   * NVIDIA's): its window, price, effort and tool use are not known here.
   */
  readonly listedOnly?: true;
  /**
   * The provider's announced end, YYYY-MM-DD (Core's `retiresOn`). From the
   * first UTC instant of that day the row counts as unavailable, as Core
   * then refuses the model.
   */
  readonly retiresOn?: string;
  /** The model its provider names to take instead of an ended one (Core's `replacedBy`). */
  readonly replacedBy?: string;
  /**
   * Speed tiers the model's API sells beyond standard, mirrored from the
   * runtime registry's `additionalSpeedTiers`: `fast` is OpenAI priority
   * processing or Anthropic fast mode. Empty or absent hides the Speed row.
   */
  readonly speedTiers?: readonly string[];
}

/** Vendors whose casing the title-caser cannot guess. */
const VENDOR_NAMES: Readonly<Record<string, string>> = {
  "x-ai": "xAI",
  "openai": "OpenAI",
  "anthropic": "Anthropic",
  "google": "Google",
  "meta-llama": "Meta",
  "meta": "Meta",
  "deepseek": "DeepSeek",
  "mistralai": "Mistral",
  "minimax": "MiniMax",
  "minimaxai": "MiniMax",
  "qwen": "Qwen",
  "z-ai": "Z.AI",
  "nvidia": "NVIDIA",
};

/** Tokens that are acronyms or units, not words to title-case. */
const UPPER_TOKENS = new Set(["gpt", "oss", "glm", "ai", "llm", "vl", "moe", "mai"]);

/** Vendor shorthand that is a word elsewhere in the app. */
const TOKEN_ALIASES: Readonly<Record<string, string>> = {
  // Google's suffix for an instruction-tuned weight; every other vendor
  // spells the same thing out.
  it: "Instruct",
};

const FAST_SPEED_TIERS: readonly string[] = ["fast"];

const CORE_ROWS: Readonly<Record<string, Readonly<Record<string, CatalogModel>>>> = REVIEWED_MODEL_METADATA;
const CORE_UNOFFERED: Readonly<Record<string, Readonly<Record<string, Omit<CatalogModel, "contextWindow">>>>> = UNOFFERED_MODEL_METADATA;

/** Desktop's own rows of these give an order and a name, and Core the facts. Every other own row is whole as it stands. */
const FACTS_FROM_CORE: ReadonlySet<string> = new Set(["openai", "gemini", "nvidia-nim"]);

/**
 * A provider's list: Desktop's own rows first. Behind them comes what Core has besides, so a model of a new Core pin is
 * there without a word here, and then what Core knows and nobody is offered, so that a saved choice of one is caught.
 */
function withCoreRows(provider: string, own: readonly CatalogModel[]): readonly CatalogModel[] {
  const core = CORE_ROWS[provider] ?? {}, unoffered = CORE_UNOFFERED[provider] ?? {};
  const seen = new Set(own.map((row) => row.model));
  const more = (rows: Readonly<Record<string, Omit<CatalogModel, "contextWindow">>>): readonly CatalogModel[] =>
    Object.values(rows).filter((row) => !seen.has(row.model)).map((row) => ({ contextWindow: null, ...row, label: formatModelName(row.label) }));
  const facts = FACTS_FROM_CORE.has(provider) ? core : {};
  return [...own.map((row) => ({ ...row, ...facts[row.model], ...unoffered[row.model], label: row.label })), ...more(core), ...more(unoffered)];
}

/**
 * NVIDIA ended these on its hosted API: a chat call answers HTTP 410, "has
 * reached its end of life" (checked without a key on 2026-11-20). Kimi K2.6
 * ended on 2026-11-15, GPT OSS 20B on 2026-11-18 and Nemotron 3 Super, which
 * Core 0.19.38 still names as the NIM default, on 2026-10-03. Their rows stay,
 * marked unavailable, so a saved choice or Core's default that names one is
 * caught (`isModelUnavailable`) and none is offered.
 */
const NVIDIA_ENDED_MODEL_IDS: ReadonlySet<string> = new Set([
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k2.6",
  "deepseek-ai/deepseek-v4-pro-0813",
  "deepseek-ai/deepseek-v4-flash-0731",
  "minimaxai/minimax-m3",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "nvidia/nemotron-3-super-120b-a12b",
]);

/**
 * Where a list here differs from Core's on purpose, and why. Everything else Core lists is offered:
 * tests/core-model-list.test.ts compares both and names what is missing. Three kinds need no word, because Core says it of
 * the model: hidden, ended by its provider, and without tool use.
 */
export const LIST_DIFFERENCES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  openai: { "gpt-5.3-codex-spark": "Only a ChatGPT plan has it, and that plan's own list shows it. Core has no row for it." },
  ollama: { "llama3.3": "Core's name for whatever is installed. The row is here too, until the server says what it has." },
  lmstudio: {
    "gpt-4o-mini": "Core's name for whatever is loaded. LM Studio serves no such model.",
    "qwen/qwen3-14b": "A model to land on until LM Studio says what it has.",
    "qwen/qwen3.5-4b": "A model to land on until LM Studio says what it has.",
  },
  "openai-compatible": { "local-model": "Core's name for whatever the server runs. Its own list is the menu." },
};

/** Desktop's own part of each list (`withCoreRows` adds Core's). A provider without one here has Core's list as it is. */
const OWN_ROWS: Readonly<Record<string, readonly CatalogModel[]>> = {
  // Verified against developers.openai.com model pages (2026-08-24):
  // each model's own page lists its effort values and window.
  "openai": [
    // Every GPT-5.6 and GPT-6 row has a fast-mode price on the pricing page.
    ...OPENAI_REASONING_MODELS.map((row) => ({ ...row, speedTiers: FAST_SPEED_TIERS })),
    { chatgpt: true, model: "gpt-5.5", label: "GPT-5.5", contextWindow: 1050000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    { chatgpt: true, model: "gpt-5.4", label: "GPT-5.4", contextWindow: 1050000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    { chatgpt: true, model: "gpt-5.4-mini", label: "GPT-5.4 Mini", contextWindow: 400000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    { model: "gpt-5.3-codex", label: "GPT-5.3 Codex", contextWindow: 400000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    { chatgpt: true, model: "gpt-5.3-codex-spark", label: "GPT-5.3 Codex Spark", contextWindow: null, efforts: ["low", "medium", "high", "xhigh"], vision: false },
    { model: "gpt-5.2", label: "GPT-5.2", contextWindow: 400000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    // gpt-5 predates the none/xhigh tiers: minimal is its floor.
    { model: "gpt-5", label: "GPT-5", contextWindow: 400000, efforts: ["minimal", "low", "medium", "high"], vision: true, speedTiers: FAST_SPEED_TIERS },
  ],
  "grok": [
    // Fast is xAI priority processing (2x every token rate), which Core sends
    // on API-key billing only; speed.ts hides it while Grok is signed in with X.
    { model: "grok-4.6", label: "Grok 4.6", contextWindow: 500000, efforts: ["low", "medium", "high", "xhigh"], vision: true, speedTiers: FAST_SPEED_TIERS },
    { model: "grok-4.7", label: "Grok 4.7", contextWindow: 500000, efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high", vision: true, speedTiers: FAST_SPEED_TIERS },
    { model: "grok-4.5", label: "Grok 4.5", contextWindow: 500000, efforts: ["low", "medium", "high"], vision: true },
    { model: "grok-composer-2.5-fast", label: "Grok Composer 2.5 Fast", contextWindow: 200000, unavailable: true },
    { model: "grok-build-0.1", label: "Grok Build 0.1", contextWindow: 1000000, efforts: [], vision: true },
    // docs.x.ai (2026-12-23): 4.3 alone takes none, and the 4.20 models have a window of 1M.
    { model: "grok-4.3", label: "Grok 4.3", contextWindow: 1000000, efforts: ["none", "low", "medium", "high"], vision: true },
    { model: "grok-4.20-0309-reasoning", label: "Grok 4.20 Reasoning", contextWindow: 1000000, efforts: [], vision: true },
    { model: "grok-4.20-0309-non-reasoning", label: "Grok 4.20 Non-Reasoning", contextWindow: 1000000, efforts: [], vision: true },
    // Core: "xAI multi-agent does NOT support client-side function calling"
    // (llm/registry/model-catalog.ts, supportsToolUse: false); its xAI
    // adapter strips AgenC's tools from every request to it.
    { model: "grok-4.20-multi-agent-0309", label: "Grok 4.20 Multi-Agent", contextWindow: 1000000, efforts: ["low", "medium", "high"], effortNote: "Sets how many agents collaborate, not thinking depth", vision: true },
  ],
  // Core order, reviewed against Anthropic's live list on 2026-09-29.
  // Opus 5.5 remains the provider default. Every row's metadata is generated
  // from Core: Sonnet has effort controls and a 1M context; Haiku 4.5 has a
  // 200K context and no output_config.effort control; Haiku 5.5 sits just
  // above Haiku 4.5.
  "anthropic": Object.values(REVIEWED_MODEL_METADATA.anthropic),
  "deepseek": DEEPSEEK_MODELS,
  // Reviewed Core thinking contracts; keep the current Desktop default first.
  // Google sends gemini-3.7-flash to 3.8 Flash and gemini-3.5-flash to 3.6
  // Flash (Core 0.19.38 keeps both ids only so saved settings resolve), so
  // the picker shows the served models once.
  "gemini": [
    { model: "gemini-3.8-flash", label: "Gemini 3.8 Flash", contextWindow: 1048576, efforts: ["low", "medium", "high"], vision: true },
    { model: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", contextWindow: 1048576, efforts: ["low", "medium", "high"], effortNote: "Gemini calls this thinking level; it cannot be turned off", vision: true },
    { model: "gemini-3.6-flash", label: "Gemini 3.6 Flash", contextWindow: 1048576, efforts: ["minimal", "low", "medium", "high"], vision: true },
    { model: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", contextWindow: 1048576, efforts: ["minimal", "low", "medium", "high"], vision: true },
    { model: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite", contextWindow: 1048576, efforts: ["minimal", "low", "medium", "high"], vision: true },
  ],
  "meta": META_CHAT_MODELS.map((entry) => ({
    ...entry,
    efforts: metaReasoningEffortsFor(entry.model),
    defaultEffort: metaDefaultReasoningEffortFor(entry.model),
    vision: true,
  })),
  "qwen": QWEN_PAYG_CHAT_MODELS.map((entry) => ({
    ...entry,
    ...(entry.efforts.length === 0 && ["qwen3.7-max", "qwen3.7-plus", "qwen3.7-flash", "qwen3.6-plus", "qwen3.6-flash"].includes(entry.model)
      ? { effortNote: "Thinking is an on/off API control, not effort levels" }
      : {}),
  })),
  "qwen-token-plan": QWEN_TOKEN_PLAN_CHAT_MODELS.map((entry) => ({
    ...entry,
    ...(entry.efforts.length === 0
      ? { effortNote: "Thinking is an on/off API control, not effort levels" }
      : {}),
  })),
  // Core's rows, without the models Ollama retired. Every retired id keeps a
  // row marked unavailable, so a saved choice that names one is caught.
  "ollama-cloud": [
    ...OLLAMA_CLOUD_MODELS,
    ...OLLAMA_CLOUD_RETIRED_MODELS.map((row) => ({ ...row, contextWindow: null, unavailable: true as const })),
  ],
  "cerebras": Object.values(REVIEWED_MODEL_METADATA.cerebras),
  "zai": ZAI_CHAT_MODELS.map((entry) => ({
    model: entry.model,
    label: entry.label,
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    efforts: entry.efforts,
    ...(entry.defaultEffort !== undefined ? { defaultEffort: entry.defaultEffort } : {}),
    vision: entry.vision,
  })),
  "zai-coding-plan": ZAI_CODING_PLAN_CHAT_MODELS.map((entry) => ({
    model: entry.model,
    label: entry.label,
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    efforts: entry.efforts,
    ...(entry.defaultEffort !== undefined ? { defaultEffort: entry.defaultEffort } : {}),
    vision: entry.vision,
  })),
  "kimi": KIMI_CHAT_MODELS.map((entry) => ({
    model: entry.model,
    label: entry.label,
    contextWindow: entry.contextWindow,
    efforts: entry.efforts,
    ...(entry.defaultEffort !== undefined
      ? { defaultEffort: entry.defaultEffort }
      : {}),
    ...(entry.effortNote !== undefined
      ? { effortNote: entry.effortNote }
      : {}),
    vision: entry.vision,
  })),
  "groq": Object.values(REVIEWED_MODEL_METADATA.groq),
  "mistral": Object.values(REVIEWED_MODEL_METADATA.mistral),
  // Reviewed MiniMax OpenAI-compatible contracts from the runtime registry.
  // M3's `thinking` control has two positions, disabled or adaptive; the
  // core wire spells them Low and High, so the dial is honest with those two
  // rungs and nothing in between. M2.x always think and cannot be turned off.
  "minimax": Object.values(REVIEWED_MODEL_METADATA.minimax).map((entry) => ({
    ...entry,
    effortNote: entry.model === "MiniMax-M3"
      ? "Low answers without thinking; High turns on MiniMax's adaptive thinking. There are no levels in between"
      : "Thinking is always on for M2 models, not an effort level",
  })),
  "openrouter": Object.values(REVIEWED_MODEL_METADATA.openrouter),
  "ollama": [
    { model: "llama3.3", label: "Llama 3.3", contextWindow: null, efforts: [], vision: false },
  ],
  // LM Studio serves whatever is loaded; the live /v1/models listing is
  // the real menu. One curated row gives a provider switch a model to
  // land on before the fetch returns.
  "lmstudio": [
    { model: "qwen/qwen3-14b", label: "Qwen3 14B", contextWindow: null, efforts: [], vision: false },
    { model: "qwen/qwen3.5-4b", label: "Qwen3.5 4B", contextWindow: null, efforts: [], vision: true },
  ],
  // NIM's real menu comes from the live listing; these curated rows are
  // models NVIDIA's hosted API still serves, so a provider switch lands on
  // something that answers before the fetch returns. A chat call without a
  // key answers 401 for a served model and 410 for an ended one (checked
  // 2026-11-20). Muse Glimmer and the other served tool models come from
  // the reviewed Core rows. Efforts stay empty until the core wire
  // truthfully forwards a reasoning control for the family; a dial that
  // gets stripped in transit is worse than no dial. Effort enums verified
  // against NIM's hosted per-model OpenAPI schemas
  // (docs.api.nvidia.com/nim/reference/<slug>-infer, 2026-08).
  "nvidia-nim": [
    // Served, but its hosted schema takes no tools (Core 1063ffa3a,
    // llm/registry/nvidia-current-models.ts: tools false, reasoning_effort
    // none|medium|high with NVIDIA's default high, the 256K hosted window).
    { model: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra", contextWindow: 262144, efforts: ["none", "medium", "high"], defaultEffort: "high", vision: false },
    // Ended by NVIDIA (above). kimi-k2.6 and minimax-m3 controlled thinking
    // through chat_template_kwargs, a toggle, not levels, so no dial.
    { model: "moonshotai/kimi-k3", label: "Kimi K3", contextWindow: null, efforts: ["low", "high", "max"], defaultEffort: "high", vision: false },
    { model: "moonshotai/kimi-k2.6", label: "Kimi K2.6", contextWindow: null, efforts: [], effortNote: "Thinking is a template toggle, not effort levels", vision: false },
    { model: "deepseek-ai/deepseek-v4-pro-0813", label: "DeepSeek V4 Pro", contextWindow: null, efforts: ["high", "max"], defaultEffort: "high", vision: false },
    { model: "deepseek-ai/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", contextWindow: null, efforts: ["high", "max"], defaultEffort: "high", vision: false },
    { model: "minimaxai/minimax-m3", label: "MiniMax M3", contextWindow: null, efforts: [], effortNote: "Thinking is adaptive (template toggle), not effort levels", vision: false },
    { model: "openai/gpt-oss-120b", label: "GPT-OSS 120B", contextWindow: null, efforts: ["low", "medium", "high"], defaultEffort: "medium", vision: false },
    // Core lists it no longer (ended 2026-11-18); the row keeps a saved choice caught.
    { model: "openai/gpt-oss-20b", label: "GPT-OSS 20B", contextWindow: null, efforts: ["low", "medium", "high"], defaultEffort: "medium", vision: false },
    { model: "nvidia/nemotron-3-super-120b-a12b", label: "Nemotron 3 Super", contextWindow: null, efforts: ["low", "high"], defaultEffort: "high", vision: false },
  ].map((row) => NVIDIA_ENDED_MODEL_IDS.has(row.model) ? { ...row, unavailable: true as const } : row),
};

export const MODEL_CATALOG: Readonly<Record<string, readonly CatalogModel[]>> = Object.fromEntries(
  [...new Set([...Object.keys(OWN_ROWS), ...Object.keys(CORE_ROWS)])].map((provider) => [provider, withCoreRows(provider, OWN_ROWS[provider] ?? [])]),
);

export function modelsForProvider(
  provider: string | null,
  options?: { readonly chatgptOnly?: boolean },
): readonly CatalogModel[] {
  if (provider === null) return [];
  const slug = provider.trim().toLowerCase();
  const models = ownValue(MODEL_CATALOG, slug) ?? [];
  const available = models.filter((entry) => !rowUnavailable(entry));
  if (options?.chatgptOnly !== true || slug !== "openai") return available;
  return available.filter((entry) => entry.chatgpt === true);
}

/**
 * Core's default model for a provider, unless the catalog marks it
 * unreachable: the pinned Core can still name a model its provider ended
 * (Core 0.19.38 lands NVIDIA NIM on Nemotron 3 Super). Without it, a provider
 * switch takes the provider's first row instead.
 */
export function usableProviderDefault(
  provider: string,
  model: string | null | undefined,
): string | undefined {
  const wanted = model?.trim();
  return wanted && !isModelUnavailable(wanted, provider) ? wanted : undefined;
}

/**
 * True when the catalog knows this model AND marks it unreachable. Stored
 * defaults outlive a catalog change, so every entry point that can put a
 * model on a session has to ask.
 */
export function isModelUnavailable(
  model: string,
  provider?: string | null,
): boolean {
  const wanted = model.trim();
  if (wanted.length === 0) return false;
  if (provider != null) {
    const slug = provider.trim().toLowerCase();
    if (formerProvider(slug) !== undefined) return true;
    const entry = listedRow(slug, wanted) ?? ownValue(MODEL_CATALOG, slug)?.find((row) => row.model === wanted);
    return entry !== undefined && rowUnavailable(entry);
  }
  for (const models of Object.values(MODEL_CATALOG)) {
    for (const entry of models) {
      if (entry.model === wanted) return rowUnavailable(entry);
    }
  }
  return false;
}

/** A model the catalog does not offer, as its provider's own list describes it (`readLiveModels`). */
function listedRow(provider: string, model: string): CatalogModel | undefined {
  const said = modelFacts(provider, model);
  return said === undefined ? undefined : {
    model, label: said.label ?? formatModelName(model), contextWindow: said.contextWindow ?? null,
    ...(said.efforts !== undefined ? { efforts: said.efforts } : {}), ...(said.defaultEffort !== undefined ? { defaultEffort: said.defaultEffort } : {}),
    ...(said.vision !== undefined ? { vision: said.vision } : {}), ...(said.retiresOn !== undefined ? { retiresOn: said.retiresOn } : {}),
  };
}

/** Marked unavailable or without tool use, or past the provider's announced end (UTC). */
function rowUnavailable(entry: CatalogModel, now: number = Date.now()): boolean {
  if (entry.unavailable === true || entry.noTools === true) return true;
  if (entry.retiresOn === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(entry.retiresOn)) return false;
  const start = Date.parse(`${entry.retiresOn}T00:00:00.000Z`);
  return !Number.isNaN(start) && start <= now;
}

/** Exact catalog context window for a model id, if known. */
export function catalogContextWindow(
  model: string,
  provider?: string | null,
): number | null {
  return catalogEntry(model, provider)?.contextWindow ?? null;
}

/** The provider-scoped catalog row for a model id, or null when the catalog does not carry it. */
export function catalogModel(
  model: string,
  provider?: string | null,
): CatalogModel | null {
  return catalogEntry(model, provider);
}

/** Verified vision support; null when the model is unknown/unverified. */
export function catalogVision(
  model: string,
  provider?: string | null,
): boolean | null {
  return catalogEntry(model, provider)?.vision ?? null;
}

/**
 * The catalog row for a model, provider-scoped when known. The same API id can
 * appear under two providers with different hosted contracts. When the
 * caller knows the provider, no other provider may supply
 * metadata for it. The global scan remains for callers that only hold a
 * model id.
 */
function catalogEntry(
  model: string,
  provider?: string | null,
): CatalogModel | null {
  if (provider != null) {
    const slug = provider.trim().toLowerCase();
    // Old names and private endpoints have facts too, and are in no list.
    const unlisted: readonly CatalogModel[] = slug === "deepseek" ? DEEPSEEK_MODEL_ALIASES : slug === "cerebras" ? CEREBRAS_DEDICATED_MODELS : [];
    return listedRow(slug, model) ?? [...(ownValue(MODEL_CATALOG, slug) ?? []), ...unlisted].find((entry) => entry.model === model) ?? null;
  }
  for (const models of Object.values(MODEL_CATALOG)) {
    for (const entry of models) {
      if (entry.model === model) return entry;
    }
  }
  return DEEPSEEK_MODEL_ALIASES.find(entry => entry.model === model) ?? null;
}

/** Verified effort levels; null when unknown (callers pick a fallback). */
export function catalogEfforts(
  model: string,
  provider?: string | null,
): { readonly levels: readonly string[]; readonly note?: string } | null {
  const entry = catalogEntry(model, provider);
  if (entry === null || entry.efforts === undefined) return null;
  return {
    levels: entry.efforts,
    ...(entry.effortNote !== undefined ? { note: entry.effortNote } : {}),
  };
}

/** Speed tiers beyond standard that the model's API sells (see `speedTiers`). */
export function catalogSpeedTiers(
  model: string,
  provider?: string | null,
): readonly string[] {
  return catalogEntry(model, provider)?.speedTiers ?? [];
}

/** Effort to pin when a model with a per-model enum is picked bare. */
export function catalogDefaultEffort(
  model: string,
  provider?: string | null,
): string | null {
  return catalogEntry(model, provider)?.defaultEffort ?? null;
}

export function catalogLabel(
  model: string,
  provider?: string | null,
): string | null {
  return catalogEntry(model, provider)?.label ?? null;
}

/**
 * Deliberately terse names for the small model control in the composer.
 * These are display aliases only: provider/model ids and the full catalog
 * labels used by the picker and settings stay untouched.
 */
const OPENAI_COMPOSER_LABELS: Readonly<Record<string, string>> = {
  "gpt-5.6-sol": "5.6 sol",
  "gpt-5.6-terra": "5.6 terra",
  "gpt-5.6-luna": "5.6 luna",
  "gpt-5.5": "5.5",
  "gpt-5.4": "5.4",
  "gpt-5.4-mini": "5.4 mini",
  "gpt-5.3-codex": "5.3 codex",
  "gpt-5.3-codex-spark": "5.3 spark",
  "gpt-5.2": "5.2",
  "gpt-5": "5",
};

function titleToken(token: string): string {
  if (token.length === 0) return token;
  const alias = ownValue(TOKEN_ALIASES, token.toLowerCase());
  if (alias !== undefined) return alias;
  if (UPPER_TOKENS.has(token.toLowerCase())) return token.toUpperCase();
  // 70b, a3b, 235b — a parameter count, where the unit is uppercase.
  if (/^[0-9]+(\.[0-9]+)?b$/i.test(token) || /^a[0-9]+b$/i.test(token)) {
    return token.toUpperCase();
  }
  // v4, m2.5 — a version marker glued to its number.
  if (/^[a-z][0-9]/i.test(token)) {
    return token[0]!.toUpperCase() + token.slice(1);
  }
  if (/^[0-9]/.test(token)) return token;
  return token[0]!.toUpperCase() + token.slice(1);
}

/**
 * The same rule applied mechanically, for models the catalog does not
 * carry: LM Studio serves whatever is loaded, and NIM and OpenRouter both
 * list far more than the curated rows. Best effort — a curated label wins
 * whenever there is one, because only it knows the vendor's own styling.
 */
export function formatModelName(id: string): string {
  const slash = id.indexOf("/");
  const vendor = slash === -1 ? "" : id.slice(0, slash);
  const rest = slash === -1 ? id : id.slice(slash + 1);
  const words = rest.split(/[-_]/).filter(Boolean).map(titleToken);
  const vendorWord = vendor
    ? (ownValue(VENDOR_NAMES, vendor.toLowerCase()) ?? titleToken(vendor))
    : "";
  // A vendor that is also the family name would read as a stutter:
  // "deepseek/deepseek-chat" is DeepSeek Chat, and "qwen/qwen3-14b" is
  // Qwen3 14B. Fold the vendor's casing into the word instead of repeating
  // it. Vendors that name a different family ("meta-llama/llama-4-scout",
  // "x-ai/grok-4.5") keep their lead word.
  const first = words[0] ?? "";
  if (vendorWord && first.toLowerCase().startsWith(vendorWord.toLowerCase())) {
    words[0] = vendorWord + first.slice(vendorWord.length);
    return words.join(" ");
  }
  // OpenAI writes its version behind a dash: GPT-5.4.
  return [...(vendorWord ? [vendorWord] : []), ...words].join(" ").replace(/\bGPT (?=\d)/u, "GPT-");
}

/**
 * Compact, lowercase label for the composer chip and its short menu.
 * OpenAI's family prefix is redundant once the provider is known; other
 * providers retain the full display name so similarly named models remain
 * distinguishable.
 */
export function compactComposerModelLabel(
  provider: string | null,
  model: string,
): string {
  const providerSlug = provider?.trim().toLowerCase() ?? "";
  const modelId = model.trim();
  const displayLabel =
    catalogEntry(modelId, providerSlug)?.label ?? formatModelName(modelId);

  if (providerSlug !== "openai") return displayLabel.toLowerCase();

  const known = ownValue(OPENAI_COMPOSER_LABELS, modelId.toLowerCase());
  if (known !== undefined) return known;

  const withoutFamily = displayLabel.replace(
    /^(?:openai\s+)?(?:chatgpt|gpt)(?:[\s_-]+)?/i,
    "",
  );
  return (withoutFamily.length > 0 ? withoutFamily : displayLabel).toLowerCase();
}
