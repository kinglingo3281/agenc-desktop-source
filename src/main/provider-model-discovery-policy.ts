import { ownValue } from "../shared/ownValue.js";
import {
  ABLITERATION_API_BASE_URL,
  ABLITERATION_API_KEY_ENV,
  ABLITERATION_PROVIDER_ID,
} from "../shared/abliterationProvider.js";
import {
  CEREBRAS_API_BASE_URL,
  CEREBRAS_API_KEY_ENV,
  CEREBRAS_PROVIDER_ID,
} from "../shared/cerebrasProvider.js";
import {
  KIMI_API_BASE_URL,
  KIMI_API_KEY_ENV,
  KIMI_PROVIDER_ID,
} from "../shared/kimiProvider.js";
import {
  META_API_BASE_URL,
  META_API_KEY_ENV,
  META_PROVIDER_ID,
} from "../shared/metaProvider.js";
import {
  QWEN_API_BASE_URL,
  QWEN_API_KEY_ENV,
  QWEN_PROVIDER_ID,
  QWEN_TOKEN_PLAN_API_BASE_URL,
  QWEN_TOKEN_PLAN_API_KEY_ENV,
  QWEN_TOKEN_PLAN_PROVIDER_ID,
} from "../shared/qwenProvider.js";
import {
  VENICE_API_BASE_URL,
  VENICE_API_KEY_ENV,
  VENICE_PROVIDER_ID,
} from "../shared/veniceProvider.js";
import {
  ZAI_API_BASE_URL,
  ZAI_API_KEY_ENV,
  ZAI_CODING_PLAN_API_BASE_URL,
  ZAI_CODING_PLAN_API_KEY_ENV,
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../shared/zaiProvider.js";

interface HostedModelDiscoveryTarget {
  readonly baseUrl: string;
  readonly authEnvVar: string;
}

/**
 * Credentialed discovery is a main-process trust boundary. The renderer may
 * request a provider, but it never decides where that provider's secret is
 * sent or which environment variable is read.
 */
const HOSTED_MODEL_DISCOVERY_TARGETS: Readonly<
  Record<string, HostedModelDiscoveryTarget>
> = Object.freeze({
  [VENICE_PROVIDER_ID]: {
    baseUrl: VENICE_API_BASE_URL,
    authEnvVar: VENICE_API_KEY_ENV,
  },
  [ABLITERATION_PROVIDER_ID]: {
    baseUrl: ABLITERATION_API_BASE_URL,
    authEnvVar: ABLITERATION_API_KEY_ENV,
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    authEnvVar: "OPENAI_API_KEY",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    authEnvVar: "ANTHROPIC_API_KEY",
  },
  grok: {
    baseUrl: "https://api.x.ai/v1",
    authEnvVar: "XAI_API_KEY",
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authEnvVar: "GEMINI_API_KEY",
  },
  [META_PROVIDER_ID]: {
    baseUrl: META_API_BASE_URL,
    authEnvVar: META_API_KEY_ENV,
  },
  [KIMI_PROVIDER_ID]: {
    baseUrl: KIMI_API_BASE_URL,
    authEnvVar: KIMI_API_KEY_ENV,
  },
  [QWEN_PROVIDER_ID]: {
    baseUrl: QWEN_API_BASE_URL,
    authEnvVar: QWEN_API_KEY_ENV,
  },
  [QWEN_TOKEN_PLAN_PROVIDER_ID]: {
    baseUrl: QWEN_TOKEN_PLAN_API_BASE_URL,
    authEnvVar: QWEN_TOKEN_PLAN_API_KEY_ENV,
  },
  [CEREBRAS_PROVIDER_ID]: {
    baseUrl: CEREBRAS_API_BASE_URL,
    authEnvVar: CEREBRAS_API_KEY_ENV,
  },
  [ZAI_PROVIDER_ID]: {
    baseUrl: ZAI_API_BASE_URL,
    authEnvVar: ZAI_API_KEY_ENV,
  },
  [ZAI_CODING_PLAN_PROVIDER_ID]: {
    baseUrl: ZAI_CODING_PLAN_API_BASE_URL,
    authEnvVar: ZAI_CODING_PLAN_API_KEY_ENV,
  },
  "ollama-cloud": {
    baseUrl: "https://ollama.com/v1",
    authEnvVar: "OLLAMA_API_KEY",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    authEnvVar: "OPENROUTER_API_KEY",
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    authEnvVar: "DEEPSEEK_API_KEY",
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    authEnvVar: "GROQ_API_KEY",
  },
  mistral: {
    baseUrl: "https://api.mistral.ai/v1",
    authEnvVar: "MISTRAL_API_KEY",
  },
  minimax: {
    baseUrl: "https://api.minimax.io/v1",
    authEnvVar: "MINIMAX_API_KEY",
  },
  "nvidia-nim": {
    baseUrl: "https://integrate.api.nvidia.com/v1",
    authEnvVar: "NVIDIA_API_KEY",
  },
});

const LOCAL_MODEL_DISCOVERY_PROVIDERS = new Set([
  "ollama",
  "lmstudio",
  "openai-compatible",
]);

export interface ProviderModelDiscoveryTarget {
  readonly provider: string;
  readonly baseUrl: string;
  readonly authEnvVar: string | null;
}

function normalizedBaseUrl(url: string): string {
  const baseUrl = url.trim().replace(/\/+$/, "");
  let protocol: string;
  try {
    protocol = new URL(baseUrl).protocol;
  } catch {
    throw new Error("The URL must start with http:// or https://");
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error("The URL must start with http:// or https://");
  }
  return baseUrl;
}

export function resolveProviderModelDiscoveryTarget(
  provider: string,
  url: string,
  requestedAuthEnvVar?: string,
): ProviderModelDiscoveryTarget {
  const providerId = provider.trim();
  const baseUrl = normalizedBaseUrl(url);
  const hosted = ownValue(HOSTED_MODEL_DISCOVERY_TARGETS, providerId);
  if (hosted !== undefined) {
    if (baseUrl !== hosted.baseUrl || !hosted.baseUrl.startsWith("https://")) {
      throw new Error("Hosted model discovery endpoint is not allowed");
    }
    const requestedSecret = requestedAuthEnvVar?.trim() ?? "";
    if (
      requestedSecret.length > 0 &&
      requestedSecret !== hosted.authEnvVar
    ) {
      throw new Error("Hosted model discovery credential is not allowed");
    }
    return {
      provider: providerId,
      baseUrl: hosted.baseUrl,
      authEnvVar: hosted.authEnvVar,
    };
  }

  if (!LOCAL_MODEL_DISCOVERY_PROVIDERS.has(providerId)) {
    throw new Error("Provider does not support model discovery");
  }
  if ((requestedAuthEnvVar?.trim().length ?? 0) > 0) {
    throw new Error("Local model discovery cannot read provider credentials");
  }
  return { provider: providerId, baseUrl, authEnvVar: null };
}
