/**
 * The curated face of the daemon's provider list: display names, grouping,
 * and which way in each one offers. The CLI's `providers --json` stays the
 * source of truth for availability and key env vars; this file only says
 * how to PRESENT each provider and what the primary action should be —
 * sign in with an account, paste a key, or point at a local server.
 */

import { ownValue } from "../../shared/ownValue.js";

import {
  ABLITERATION_API_BASE_URL,
  ABLITERATION_API_KEY_ENV,
  ABLITERATION_PROVIDER_ID,
  ABLITERATION_PROVIDER_NAME,
} from "../../shared/abliterationProvider.js";
import {
  CEREBRAS_API_BASE_URL,
  CEREBRAS_API_KEY_ENV,
  CEREBRAS_PROVIDER_ID,
  CEREBRAS_PROVIDER_NAME,
} from "../../shared/cerebrasProvider.js";
import {
  KIMI_API_BASE_URL,
  KIMI_API_KEY_ENV,
  KIMI_PROVIDER_ID,
  KIMI_PROVIDER_NAME,
} from "../../shared/kimiProvider.js";
import {
  META_API_BASE_URL,
  META_API_KEY_ENV,
  META_PROVIDER_ID,
  META_PROVIDER_NAME,
} from "../../shared/metaProvider.js";
import {
  QWEN_API_BASE_URL,
  QWEN_API_KEY_ENV,
  QWEN_PROVIDER_ID,
  QWEN_PROVIDER_NAME,
  QWEN_TOKEN_PLAN_API_BASE_URL,
  QWEN_TOKEN_PLAN_API_KEY_ENV,
  QWEN_TOKEN_PLAN_PROVIDER_ID,
  QWEN_TOKEN_PLAN_PROVIDER_NAME,
} from "../../shared/qwenProvider.js";
import {
  VENICE_API_BASE_URL,
  VENICE_API_KEY_ENV,
  VENICE_PROVIDER_ID,
  VENICE_PROVIDER_NAME,
} from "../../shared/veniceProvider.js";
import {
  ZAI_API_BASE_URL,
  ZAI_API_KEY_ENV,
  ZAI_CODING_PLAN_API_BASE_URL,
  ZAI_CODING_PLAN_API_KEY_ENV,
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_CODING_PLAN_PROVIDER_NAME,
  ZAI_PROVIDER_ID,
  ZAI_PROVIDER_NAME,
} from "../../shared/zaiProvider.js";

export type ProviderKind = "cloud" | "local";

export interface ProviderMeta {
  /** The daemon's provider id, as `providers --json` reports it. */
  readonly id: string;
  readonly name: string;
  /** One line under the name: what connecting gets you. */
  readonly blurb: string;
  readonly kind: ProviderKind;
  /** Account sign-in (OAuth in the browser) the daemon supports. */
  readonly oauth?: {
    readonly label: string;
    /** Which bridge flow runs it. */
    readonly flow: "grok" | "openai";
  };
  /** Default base URL for local servers, shown pre-filled. */
  readonly localUrl?: string;
  /** Rows pinned first in the list, the ones most people want. */
  readonly featured?: boolean;
  /** OpenAI-compatible /v1/models endpoint for live listing with the key. */
  readonly listModelsUrl?: string;
  /** The provider's primary api-key env var (core's naming). */
  readonly envVar?: string;
  /** A plain line on the card's API key row, when the key is the only way in. */
  readonly keyOnlyNote?: string;
}

/**
 * What a provider's API offers for zero data retention, checked against each
 * provider's documentation on 2026-09-12 (see docs/reference/providers.md in
 * agenc-core, "Zero data retention"). Only `toggle` is a control AgenC can
 * set from the API key path: the OpenRouter `provider.zdr` request field,
 * written as `providers.openrouter.zero_data_retention` in config. Every
 * other kind is stated on the card so nobody assumes a switch exists.
 */
export type DataRetentionKind =
  /** A per-request control AgenC can switch on and off. */
  | "toggle"
  /** The provider never retains prompts or responses; nothing to set. */
  | "always"
  /** Granted per account, project or team on the provider's own console. */
  | "account"
  /** No zero-data-retention option is offered. */
  | "none"
  /** It depends on the model: some keep nothing, others run on hosts that may keep data. */
  | "model"
  /** Runs on this machine or a server the user picked; nothing leaves by itself. */
  | "local";

export interface DataRetentionMeta {
  readonly kind: DataRetentionKind;
  /** One line under the row title, in plain words. */
  readonly note: string;
  /** The provider's own page on the subject. */
  readonly url?: string;
}

const PROVIDER_DATA_RETENTION: Readonly<Record<string, DataRetentionMeta>> = {
  openai: {
    kind: "account",
    note: "OpenAI keeps API requests 30 days for abuse monitoring. Zero data retention is granted per organization or project on request. AgenC sends store=false so no response state is kept.",
    url: "https://developers.openai.com/api/docs/guides/your-data",
  },
  anthropic: {
    kind: "account",
    note: "Zero data retention is an organization-level agreement with Anthropic; the API has no per-request switch.",
    url: "https://platform.claude.com/docs/en/manage-claude/api-and-data-retention",
  },
  grok: {
    kind: "account",
    note: "xAI keeps requests 30 days, encrypted, without training on them. Zero data retention is enabled per team in the xAI Console and disables the stateful, files and batch APIs.",
    url: "https://docs.x.ai/developers/faq/security",
  },
  gemini: {
    kind: "account",
    note: "Google logs prompts for abuse monitoring. Zero data retention is approved per project on request.",
    url: "https://ai.google.dev/gemini-api/docs/zdr",
  },
  "ollama-cloud": {
    kind: "always",
    note: "Ollama never logs or trains on prompt and response data and requires zero data retention from its partners.",
    url: "https://ollama.com/cloud",
  },
  openrouter: {
    kind: "toggle",
    note: "Route only to endpoints with a zero-data-retention policy. A model without one is refused instead of served elsewhere.",
    url: "https://openrouter.ai/docs/features/provider-routing",
  },
  deepseek: {
    kind: "none",
    note: "DeepSeek retains API data on servers in China for as long as the account exists and offers no zero data retention.",
    url: "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html",
  },
  groq: {
    kind: "account",
    note: "Groq keeps no inputs or outputs by default. Zero data retention is a self-serve setting under Data Controls in the Groq Console.",
    url: "https://console.groq.com/docs/your-data",
  },
  mistral: {
    kind: "account",
    note: "Mistral keeps a 30-day abuse-monitoring window. Zero data retention is an organization setting on paid plans, after approval.",
    url: "https://docs.mistral.ai/admin/monitor-comply/zero-data-retention",
  },
  github: {
    kind: "none",
    note: "GitHub Copilot publishes no zero-data-retention control for its API.",
  },
  minimax: {
    kind: "none",
    note: "MiniMax retains data as long as its purposes or the law require and documents no zero data retention.",
    url: "https://platform.minimax.io/protocol/privacy-policy",
  },
  "nvidia-nim": {
    kind: "none",
    note: "NVIDIA publishes no zero-data-retention control for the hosted NIM API.",
  },
  cerebras: {
    kind: "always",
    note: "Cerebras does not retain prompt content, API requests or responses.",
    url: "https://support.cerebras.net/articles/1811589793-does-cerebras-retain-my-data",
  },
  kimi: { kind: "none", note: "Moonshot publishes no zero-data-retention control for the Kimi API." },
  qwen: { kind: "none", note: "Alibaba Cloud publishes no zero-data-retention control for the DashScope API." },
  "qwen-token-plan": { kind: "none", note: "Alibaba Cloud publishes no zero-data-retention control for the DashScope API." },
  zai: { kind: "none", note: "Z.AI publishes no zero-data-retention control for its API." },
  "zai-coding-plan": { kind: "none", note: "Z.AI publishes no zero-data-retention control for its API." },
  meta: { kind: "none", note: "AgenC does not configure zero data retention for Meta Model API." },
  // Core's retention table (llm/registry/provider-retention.ts): per-model
  // for Venice, no retention for abliteration.ai.
  [VENICE_PROVIDER_ID]: {
    kind: "model",
    note: "Venice keeps nothing for its private models. Anonymized models run on third-party hosts.",
    url: "https://docs.venice.ai/overview/privacy",
  },
  [ABLITERATION_PROVIDER_ID]: {
    kind: "always",
    note: "abliteration.ai processes prompts in memory and never stores them.",
    url: "https://abliteration.ai/data-handling",
  },
  ollama: { kind: "local", note: "Runs on this machine. Nothing leaves it unless the server you point at is remote." },
  lmstudio: { kind: "local", note: "Runs on this machine. Nothing leaves it unless the server you point at is remote." },
  "openai-compatible": { kind: "local", note: "Retention is whatever the endpoint you configured does." },
};

/** The zero-data-retention facts for a provider card; unknown ids get nothing. */
export function providerDataRetention(id: string): DataRetentionMeta | undefined {
  return ownValue(PROVIDER_DATA_RETENTION, id);
}

/** The config key the OpenRouter switch writes; other providers have none. */
export function zeroDataRetentionConfigKey(id: string): string | null {
  return ownValue(PROVIDER_DATA_RETENTION, id)?.kind === "toggle"
    ? `providers.${id}.zero_data_retention`
    : null;
}

export const PROVIDER_CATALOG: readonly ProviderMeta[] = [
  {
    id: "openai",
    listModelsUrl: "https://api.openai.com/v1",
    envVar: "OPENAI_API_KEY",
    name: "OpenAI",
    blurb: "GPT models with your API key.",
    kind: "cloud",
    featured: true,
    // No "Sign in with ChatGPT": Core's sign-in borrows the Codex CLI's
    // identity, so OpenAI runs on its API key for now (main/providerAuth.ts).
    keyOnlyNote: "OpenAI needs an API key in AgenC Desktop for now.",
  },
  {
    id: "anthropic",
    listModelsUrl: "https://api.anthropic.com/v1",
    envVar: "ANTHROPIC_API_KEY",
    name: "Anthropic",
    blurb: "Claude models with your API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: "grok",
    listModelsUrl: "https://api.x.ai/v1",
    envVar: "XAI_API_KEY",
    name: "xAI Grok",
    blurb: "Grok models. Sign in with your X account or use an API key.",
    kind: "cloud",
    oauth: { label: "Sign in with X", flow: "grok" },
    featured: true,
  },
  {
    id: "gemini",
    listModelsUrl: "https://generativelanguage.googleapis.com/v1beta",
    envVar: "GEMINI_API_KEY",
    name: "Google Gemini",
    blurb: "Gemini models with your API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: META_PROVIDER_ID,
    listModelsUrl: META_API_BASE_URL,
    envVar: META_API_KEY_ENV,
    name: META_PROVIDER_NAME,
    blurb: "Muse Spark models through Meta's Model API.",
    kind: "cloud",
    featured: true,
  },
  {
    id: QWEN_PROVIDER_ID,
    listModelsUrl: QWEN_API_BASE_URL,
    envVar: QWEN_API_KEY_ENV,
    name: QWEN_PROVIDER_NAME,
    blurb: "Qwen models with a Pay-As-You-Go API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: QWEN_TOKEN_PLAN_PROVIDER_ID,
    listModelsUrl: QWEN_TOKEN_PLAN_API_BASE_URL,
    envVar: QWEN_TOKEN_PLAN_API_KEY_ENV,
    name: QWEN_TOKEN_PLAN_PROVIDER_NAME,
    blurb: "Qwen models with a separate Token Plan API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: CEREBRAS_PROVIDER_ID,
    listModelsUrl: CEREBRAS_API_BASE_URL,
    envVar: CEREBRAS_API_KEY_ENV,
    name: CEREBRAS_PROVIDER_NAME,
    blurb: "Fast open models with a Cerebras API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: "ollama-cloud",
    name: "Ollama Cloud",
    blurb: "Hosted open models with your Ollama API key.",
    kind: "cloud",
    featured: true,
    envVar: "OLLAMA_API_KEY",
    listModelsUrl: "https://ollama.com/v1",
  },
  {
    id: "openrouter",
    envVar: "OPENROUTER_API_KEY",
    listModelsUrl: "https://openrouter.ai/api/v1",
    name: "OpenRouter",
    blurb: "Hundreds of models with your OpenRouter API key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: "deepseek",
    envVar: "DEEPSEEK_API_KEY",
    listModelsUrl: "https://api.deepseek.com/v1",
    name: "DeepSeek",
    blurb: "V4.1 Flash-1214 with image input and V4 Pro for text.",
    kind: "cloud",
  },
  {
    id: "groq",
    envVar: "GROQ_API_KEY",
    listModelsUrl: "https://api.groq.com/openai/v1",
    name: "Groq",
    blurb: "Open models served fast on LPUs.",
    kind: "cloud",
  },
  {
    id: "mistral",
    envVar: "MISTRAL_API_KEY",
    listModelsUrl: "https://api.mistral.ai/v1",
    name: "Mistral",
    blurb: "Mistral and Codestral models.",
    kind: "cloud",
  },
  {
    id: "github",
    envVar: "GITHUB_TOKEN",
    name: "GitHub Copilot",
    blurb: "Copilot models available to your GitHub account.",
    kind: "cloud",
  },
  {
    id: "minimax",
    listModelsUrl: "https://api.minimax.io/v1",
    envVar: "MINIMAX_API_KEY",
    name: "MiniMax",
    blurb: "MiniMax models with your API key.",
    kind: "cloud",
  },
  {
    id: "nvidia-nim",
    envVar: "NVIDIA_API_KEY",
    listModelsUrl: "https://integrate.api.nvidia.com/v1",
    name: "NVIDIA NIM",
    blurb: "NVIDIA-hosted open models.",
    kind: "cloud",
  },
  {
    id: ZAI_PROVIDER_ID,
    listModelsUrl: ZAI_API_BASE_URL,
    envVar: ZAI_API_KEY_ENV,
    name: ZAI_PROVIDER_NAME,
    blurb: "GLM models through Z.AI's standard API.",
    kind: "cloud",
    featured: true,
  },
  {
    id: ZAI_CODING_PLAN_PROVIDER_ID,
    listModelsUrl: ZAI_CODING_PLAN_API_BASE_URL,
    envVar: ZAI_CODING_PLAN_API_KEY_ENV,
    name: ZAI_CODING_PLAN_PROVIDER_NAME,
    blurb: "GLM 5.3 models with a separately billed Z.AI Coding Plan key.",
    kind: "cloud",
    featured: true,
  },
  {
    id: KIMI_PROVIDER_ID,
    name: KIMI_PROVIDER_NAME,
    blurb: "Kimi models through Moonshot's native global API.",
    kind: "cloud",
    featured: true,
    listModelsUrl: KIMI_API_BASE_URL,
    envVar: KIMI_API_KEY_ENV,
  },
  {
    id: VENICE_PROVIDER_ID,
    name: VENICE_PROVIDER_NAME,
    blurb: "Private models with your Venice API key.",
    kind: "cloud",
    featured: true,
    listModelsUrl: VENICE_API_BASE_URL,
    envVar: VENICE_API_KEY_ENV,
  },
  {
    id: ABLITERATION_PROVIDER_ID,
    name: ABLITERATION_PROVIDER_NAME,
    blurb: "Unrestricted models with your abliteration.ai API key.",
    kind: "cloud",
    featured: true,
    listModelsUrl: ABLITERATION_API_BASE_URL,
    envVar: ABLITERATION_API_KEY_ENV,
  },
  {
    id: "ollama",
    name: "Ollama",
    blurb: "Any model you have pulled locally. No account, no key.",
    kind: "local",
    localUrl: "http://127.0.0.1:11434",
    featured: true,
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    blurb: "Models served by the LM Studio local server.",
    kind: "local",
    localUrl: "http://127.0.0.1:1234/v1",
  },
  {
    id: "openai-compatible",
    name: "Custom endpoint",
    blurb:
      "Any OpenAI-compatible server: llama.cpp, vLLM, LiteLLM proxy, a lab box.",
    kind: "local",
    localUrl: "http://127.0.0.1:8000/v1",
  },
];

export function providerMeta(id: string): ProviderMeta | undefined {
  return PROVIDER_CATALOG.find((meta) => meta.id === id);
}
