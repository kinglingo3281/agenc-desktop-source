import { initialProviderBalance, SAVED_KEY_CLOSED, type ProviderBalanceAmount, type ProviderBalanceError, type ProviderBalanceSnapshot } from "../shared/providerBalance.js";

export const PROVIDER_BALANCE_TIMEOUT_MS = 8_000;
export const PROVIDER_BALANCE_MAX_BYTES = 64 * 1024;

interface BalanceEndpoint {
  readonly url: string;
  readonly keyName: string;
  /** Where the documented body is larger than the default bound. */
  readonly maxBytes?: number;
  readonly parse: (payload: unknown) => readonly ProviderBalanceAmount[];
}

const errors: Readonly<Record<ProviderBalanceError, string>> = {
  authentication: "The provider did not accept this key for balance access. Check the key and its permissions.",
  rate_limited: "The provider is rate limiting balance checks. Try again later.",
  timeout: "The balance check timed out. Try again later.",
  network: "The provider balance service could not be reached. Try again later.",
  invalid_response: "The provider returned an unsupported balance response. Check its billing page.",
  secure_storage: SAVED_KEY_CLOSED,
  custom_endpoint: "This provider points to another server, so its key is not sent for a balance check.",
  config_unreadable: "config.toml cannot be read, so AgenC does not know which server this key is for. It is not sent for a balance check.",
};

class BalanceFailure extends Error {
  constructor(readonly code: ProviderBalanceError) { super(code); }
}
function invalid(): never { throw new BalanceFailure("invalid_response"); }
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function amount(value: unknown, decimalString = false): number {
  const candidate = decimalString && typeof value === "string" && /^-?\d{1,13}(?:\.\d{1,12})?$/.test(value) ? Number(value) : value;
  if (typeof candidate !== "number" || !Number.isFinite(candidate) || Math.abs(candidate) > 1e12) return invalid();
  return Object.is(candidate, -0) ? 0 : candidate;
}

// URLs and credential bindings belong to the main process, never an IPC argument.
// Each endpoint is an explicitly documented, read-only operation; no inference calls.
const endpoints: Readonly<Record<string, BalanceEndpoint>> = {
  deepseek: {
    url: "https://api.deepseek.com/user/balance", keyName: "DEEPSEEK_API_KEY",
    parse(payload) {
      const data = object(payload);
      if (typeof data.is_available !== "boolean" || !Array.isArray(data.balance_infos) || data.balance_infos.length < 1 || data.balance_infos.length > 2) return invalid();
      const currencies = new Set<string>();
      return data.balance_infos.map(value => {
        const balance = object(value), currency = balance.currency;
        if ((currency !== "USD" && currency !== "CNY") || currencies.has(currency)) return invalid();
        currencies.add(currency);
        return { currency, available: amount(balance.total_balance, true), granted: amount(balance.granted_balance, true), cash: amount(balance.topped_up_balance, true) };
      });
    },
  },
  kimi: {
    url: "https://api.moonshot.ai/v1/users/me/balance", keyName: "MOONSHOT_API_KEY",
    parse(payload) {
      const response = object(payload);
      if (response.code !== 0 || response.status !== true) return invalid();
      const data = object(response.data);
      // available_balance is authoritative: negative cash debt is not necessarily
      // subtracted from vouchers. Never recompute it from cash + vouchers.
      return [{ currency: "USD", available: amount(data.available_balance), granted: amount(data.voucher_balance), cash: amount(data.cash_balance) }];
    },
  },
  // The endpoint Core's /usage reads for Venice (llm/provider-usage-client.ts):
  // the key's own balances, beside a rate-limit row for every model, which
  // makes the body grow with Venice's catalog.
  venice: {
    url: "https://api.venice.ai/api/v1/api_keys/rate_limits", keyName: "VENICE_API_KEY", maxBytes: 1024 * 1024,
    parse(payload) {
      const balances = object(object(object(payload).data).balances);
      const value = (name: string): number | undefined =>
        balances[name] === undefined || balances[name] === null ? undefined : amount(balances[name]);
      const usd = value("USD"), diem = value("DIEM"), bundled = value("BUNDLED_CREDITS");
      if (usd === undefined && diem === undefined && bundled === undefined) return invalid();
      const amounts: ProviderBalanceAmount[] = [];
      if (usd !== undefined) amounts.push({ currency: "USD", available: usd });
      // As on Core's /usage line, DIEM and bundled credits show when there is
      // some (Venice reports 0 for a plan without bundled credits), or when
      // they are all Venice reported.
      if (diem !== undefined && (diem !== 0 || amounts.length === 0)) amounts.push({ currency: "DIEM", available: diem });
      if (bundled !== undefined && (bundled !== 0 || amounts.length === 0)) {
        amounts.push({ currency: "USD", available: bundled, pool: "bundled" });
      }
      return amounts;
    },
  },
  // Core's /usage reads the same pair as the credits left of the total.
  abliteration: {
    url: "https://api.abliteration.ai/v1/credits", keyName: "ABLIT_KEY",
    parse(payload) {
      const data = object(object(payload).data);
      const total = amount(data.total_credits), used = amount(data.total_usage);
      if (total < 0 || used < 0) return invalid();
      return [{ currency: "USD", available: total - used }];
    },
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/key", keyName: "OPENROUTER_API_KEY",
    parse(payload) {
      const data = object(object(payload).data);
      // /credits requires a management key. /key's remaining limit is only a
      // per-key allowance, and null means uncapped, not a zero-dollar balance.
      if (data.limit === null && data.limit_remaining === null) return [];
      const limit = amount(data.limit), available = amount(data.limit_remaining);
      if (limit < 0 || available > limit) return invalid();
      return [{ currency: "USD", available, limit }];
    },
  },
};

async function readBoundedJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return invalid();
  const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mime !== "application/json" || response.body === null) return invalid();
  const reader = response.body.getReader();
  const cancel = (): void => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new BalanceFailure("timeout");
      const part = await reader.read();
      if (signal.aborted) throw new BalanceFailure("timeout");
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) return invalid();
      parts.push(part.value);
    }
    const combined = new Uint8Array(bytes);
    let offset = 0;
    for (const part of parts) { combined.set(part, offset); offset += part.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(combined)); }
    catch { return invalid(); }
  } finally {
    signal.removeEventListener("abort", cancel);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface ProviderBalanceDependencies {
  /** Resolve only this saved, encrypted-key entry. Do not return a key to the renderer. */
  readonly readKey: (keyName: string) => string | undefined | Promise<string | undefined>;
  /** Why this key does not go to `url`: a launch variable or Core's config.toml names another server, or that file cannot be read. */
  readonly endpointOverride?: (keyName: string, providerId: string, url: string) => "custom_endpoint" | "config_unreadable" | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
}

/** Explicit refresh only; no timers poll providers and no balances are persisted. */
export function createProviderBalanceService(dependencies: ProviderBalanceDependencies): {
  refresh(providerId: string): Promise<ProviderBalanceSnapshot>;
} {
  const fetch = dependencies.fetch ?? globalThis.fetch;
  const now = dependencies.now ?? Date.now;

  async function check(providerId: string): Promise<ProviderBalanceSnapshot> {
    const initial = initialProviderBalance(providerId);
    const endpoint = Object.hasOwn(endpoints, initial.providerId) ? endpoints[initial.providerId] : undefined;
    if (!initial.refreshSupported || endpoint === undefined) return initial;
    // Such a key belongs to that server, not to this public endpoint, or nobody knows where.
    const kept = dependencies.endpointOverride?.(endpoint.keyName, initial.providerId, endpoint.url);
    if (kept !== undefined) return { ...initial, status: "error", checkedAt: now(), errorCode: kept, message: errors[kept] };
    const controller = new AbortController();
    let response: Response | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const failure = (code: ProviderBalanceError): ProviderBalanceSnapshot => ({ ...initial, status: "error", checkedAt: now(), errorCode: code, message: errors[code] });
    const deadline = new Promise<ProviderBalanceSnapshot>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(failure("timeout")); }, PROVIDER_BALANCE_TIMEOUT_MS);
    });
    const request = (async (): Promise<ProviderBalanceSnapshot> => {
      try {
        let key: string | undefined;
        try { key = await dependencies.readKey(endpoint.keyName); }
        catch { throw new BalanceFailure("secure_storage"); }
        if (controller.signal.aborted) return failure("timeout");
        if (!key) return { ...initial, status: "missing_key", message: "Save this provider's API key to check its balance or allowance. OAuth and managed credentials are not used for this request." };
        if (key.length > 8_192 || !/^[\x21-\x7e]+$/.test(key)) throw new BalanceFailure("authentication");
        response = await fetch(endpoint.url, { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "Cache-Control": "no-store" }, redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal });
        if (controller.signal.aborted) return failure("timeout");
        if (response.redirected || (response.url && response.url !== endpoint.url) || (response.status >= 300 && response.status < 400)) throw new BalanceFailure("invalid_response");
        if (response.status === 401 || response.status === 403) throw new BalanceFailure("authentication");
        if (response.status === 429) throw new BalanceFailure("rate_limited");
        if (response.status === 408 || response.status === 504) throw new BalanceFailure("timeout");
        if (!response.ok) throw new BalanceFailure("network");
        const balances = endpoint.parse(await readBoundedJson(response, controller.signal, endpoint.maxBytes ?? PROVIDER_BALANCE_MAX_BYTES));
        return { ...initial, status: balances.length ? "available" : "unavailable", balances, checkedAt: now(), message: balances.length ? initial.note : "This OpenRouter API key has no spending limit. Its account credit balance is not exposed by this endpoint." };
      } catch (error) {
        return failure(controller.signal.aborted ? "timeout" : error instanceof BalanceFailure ? error.code : "network");
      } finally { void response?.body?.cancel().catch(() => {}); }
    })();
    try { return await Promise.race([request, deadline]); }
    finally { clearTimeout(timer); controller.abort(); void response?.body?.cancel().catch(() => {}); }
  }

  return {
    refresh(providerId) {
      const id = typeof providerId === "string" ? providerId : "unknown";
      // Each explicit refresh reads the current credential. Coalescing only
      // by provider can return a previous key's funds after key replacement
      // or deletion. The renderer already guards duplicate button clicks.
      return check(id);
    },
  };
}
