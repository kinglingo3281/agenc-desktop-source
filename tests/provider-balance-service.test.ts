import { afterEach, describe, expect, it, vi } from "vitest";
import { createProviderBalanceService, PROVIDER_BALANCE_MAX_BYTES, PROVIDER_BALANCE_TIMEOUT_MS } from "../src/main/providerBalance.js";

const KEY = "fixture-balance-key-not-a-real-credential";
const NOW = 1_788_609_600_000;
const deepseek = { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" }] };
const kimi = { code: 0, status: true, data: { available_balance: 8, voucher_balance: 8, cash_balance: -2 } };
const openrouter = { data: { limit: 100, limit_remaining: 74.5, usage: 25.5, label: KEY, creator_user_id: "do-not-expose-account-id" } };
// docs.venice.ai/api-reference/endpoint/api_keys/rate_limits, the endpoint Core's /usage reads.
const venice = { data: { accessPermitted: true, apiTier: { id: "paid", isCharged: true }, balances: { USD: 50.23, DIEM: 100.023, BUNDLED_CREDITS: 25 },
  keyExpiration: null, nextEpochBegins: "2026-11-23T00:00:00.000Z", rateLimits: [{ apiModelId: "do-not-expose-account-id", rateLimits: [{ amount: 100, type: "RPM" }] }] } };
// docs.abliteration.ai/api-reference/credits/get-the-credit-balance-for-the-api-keys-organization
const abliteration = { data: { total_credits: 20, total_usage: 7.5 } };

function setup(response: Response | (() => Promise<Response>) = Response.json(deepseek)) {
  const readKey = vi.fn((): string | undefined | Promise<string | undefined> => KEY);
  const fetch = vi.fn<typeof globalThis.fetch>(async () => typeof response === "function" ? response() : response);
  const service = createProviderBalanceService({ readKey, fetch, now: () => NOW });
  return { service, readKey, fetch };
}

afterEach(() => { vi.useRealTimers(); });

describe("explicit provider balance checks", () => {
  it.each([
    ["deepseek", deepseek, "https://api.deepseek.com/user/balance", "DEEPSEEK_API_KEY"],
    ["kimi", kimi, "https://api.moonshot.ai/v1/users/me/balance", "MOONSHOT_API_KEY"],
    ["openrouter", openrouter, "https://openrouter.ai/api/v1/key", "OPENROUTER_API_KEY"],
    ["venice", venice, "https://api.venice.ai/api/v1/api_keys/rate_limits", "VENICE_API_KEY"],
    ["abliteration", abliteration, "https://api.abliteration.ai/v1/credits", "ABLIT_KEY"],
  ] as const)("uses only the documented %s endpoint and its server-owned key", async (id, payload, url, keyName) => {
    const { service, fetch, readKey } = setup(Response.json(payload));
    expect(fetch).not.toHaveBeenCalled(); expect(readKey).not.toHaveBeenCalled();
    const result = await service.refresh(id);
    expect(result).toMatchObject({ providerId: id, status: "available", checkedAt: NOW, refreshSupported: true });
    expect(readKey).toHaveBeenCalledExactlyOnceWith(keyName);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: "GET", headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json", "Cache-Control": "no-store" }, redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: expect.any(AbortSignal) }));
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(JSON.stringify(result)).not.toContain("do-not-expose-account-id");
  });

  it("keeps DeepSeek currencies distinct and never invents a USD exchange rate", async () => {
    const payload = { ...deepseek, balance_infos: [...deepseek.balance_infos, { currency: "USD", total_balance: "1.25", granted_balance: "0.25", topped_up_balance: "1.00" }] };
    const result = await setup(Response.json(payload)).service.refresh("deepseek");
    expect(result.balances).toEqual([{ currency: "CNY", available: 110, granted: 10, cash: 100 }, { currency: "USD", available: 1.25, granted: .25, cash: 1 }]);
  });

  it("preserves Kimi's authoritative available amount when cash is negative", async () => {
    const result = await setup(Response.json(kimi)).service.refresh("kimi");
    expect(result.balances).toEqual([{ currency: "USD", available: 8, granted: 8, cash: -2 }]);
    expect(result.kind).toBe("account_balance");
  });

  it("labels OpenRouter's key allowance separately from account credits", async () => {
    const result = await setup(Response.json(openrouter)).service.refresh("openrouter");
    expect(result.kind).toBe("key_allowance");
    expect(result.balances).toEqual([{ currency: "USD", available: 74.5, limit: 100 }]);
    expect(result.note).toContain("not your OpenRouter account balance");
  });

  it("does not convert an unlimited OpenRouter key into a zero account balance", async () => {
    const result = await setup(Response.json({ data: { limit: null, limit_remaining: null, usage: 22 } })).service.refresh("openrouter");
    expect(result).toMatchObject({ status: "unavailable", kind: "key_allowance", balances: [], checkedAt: NOW });
    expect(result.message).toContain("no spending limit");
  });

  it("reads Venice's USD, DIEM and bundled credits apart, and never sums them", async () => {
    const result = await setup(Response.json(venice)).service.refresh("venice");
    expect(result).toMatchObject({ kind: "account_balance", status: "available" });
    expect(result.balances).toEqual([
      { currency: "USD", available: 50.23 }, { currency: "DIEM", available: 100.023 },
      { currency: "USD", available: 25, pool: "bundled" },
    ]);
  });

  it.each([
    [{ USD: 12, DIEM: 0, BUNDLED_CREDITS: 0 }, [{ currency: "USD", available: 12 }]],
    [{ USD: 0, DIEM: 0, BUNDLED_CREDITS: 0 }, [{ currency: "USD", available: 0 }]],
    [{ DIEM: 3.5 }, [{ currency: "DIEM", available: 3.5 }]],
    [{ DIEM: 0, BUNDLED_CREDITS: 0 }, [{ currency: "DIEM", available: 0 }]],
    [{ USD: null, BUNDLED_CREDITS: 10 }, [{ currency: "USD", available: 10, pool: "bundled" }]],
  ] as const)("shows Venice's zero DIEM and bundled credits only when nothing else was reported: %j", async (balances, expected) => {
    const result = await setup(Response.json({ data: { balances } })).service.refresh("venice");
    expect(result.balances).toEqual(expected);
  });

  it("reads abliteration.ai's credits left, which can be below zero", async () => {
    expect((await setup(Response.json(abliteration)).service.refresh("abliteration")).balances)
      .toEqual([{ currency: "USD", available: 12.5 }]);
    expect((await setup(Response.json({ data: { total_credits: 5, total_usage: 6.25 } })).service.refresh("abliteration")).balances)
      .toEqual([{ currency: "USD", available: -1.25 }]);
  });

  it("takes a Venice body up to its own larger bound only", async () => {
    const padded = (payload: object, bytes: number) => new Response(JSON.stringify(payload).replace("{", `{"pad":"${" ".repeat(bytes)}",`),
      { headers: { "content-type": "application/json" } });
    expect(await setup(padded(venice, PROVIDER_BALANCE_MAX_BYTES * 2)).service.refresh("venice")).toMatchObject({ status: "available" });
    expect(await setup(padded(venice, 1024 * 1024)).service.refresh("venice")).toMatchObject({ errorCode: "invalid_response", balances: [] });
    // The other providers keep the default bound.
    expect(await setup(padded(deepseek, 16)).service.refresh("deepseek")).toMatchObject({ status: "available" });
    expect(await setup(padded(deepseek, PROVIDER_BALANCE_MAX_BYTES * 2)).service.refresh("deepseek")).toMatchObject({ errorCode: "invalid_response" });
  });

  it("retains an actual zero balance", async () => {
    const result = await setup(Response.json({ data: { limit: 0, limit_remaining: 0 } })).service.refresh("openrouter");
    expect(result).toMatchObject({ status: "available", balances: [{ currency: "USD", available: 0, limit: 0 }] });
  });

  it.each(["openai", "anthropic", "grok", "gemini", "meta", "qwen", "qwen-token-plan", "cerebras", "zai", "zai-coding-plan", "groq", "mistral", "github", "minimax", "nvidia-nim", "ollama", "lmstudio", "openai-compatible", "__proto__", "constructor", "https://attacker.invalid/", KEY])("never reads or sends keys for unsupported %s", async (id) => {
    const { service, readKey, fetch } = setup();
    const result = await service.refresh(id);
    expect(result).toMatchObject({ status: "unavailable", refreshSupported: false, balances: [], checkedAt: null });
    expect(readKey).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("does not fall back to environment, OAuth or another provider's key", async () => {
    const { service, readKey, fetch } = setup(); readKey.mockReturnValue(undefined);
    expect(await service.refresh("kimi")).toMatchObject({ status: "missing_key", checkedAt: null, balances: [] });
    expect(fetch).not.toHaveBeenCalled(); expect(readKey).toHaveBeenCalledTimes(1);
  });

  it("keeps a key off the public balance endpoint while its provider is pointed at another server", async () => {
    const readKey = vi.fn((): string | undefined => KEY);
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(deepseek));
    const endpointOverride = vi.fn((keyName: string) => keyName === "DEEPSEEK_API_KEY" ? "custom_endpoint" as const : undefined);
    const service = createProviderBalanceService({ readKey, fetch, now: () => NOW, endpointOverride });
    const result = await service.refresh("deepseek");
    expect(result).toMatchObject({ providerId: "deepseek", status: "error", errorCode: "custom_endpoint", checkedAt: NOW, balances: [] });
    expect(result.message).not.toContain(KEY);
    expect(endpointOverride).toHaveBeenCalledExactlyOnceWith("DEEPSEEK_API_KEY", "deepseek", "https://api.deepseek.com/user/balance");
    expect(readKey).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    // Kimi's endpoint is fixed, so its check is unaffected.
    fetch.mockResolvedValueOnce(Response.json(kimi));
    expect(await service.refresh("kimi")).toMatchObject({ status: "available" });
    expect(readKey).toHaveBeenCalledExactlyOnceWith("MOONSHOT_API_KEY");
  });

  it("does not expose secure-storage failure details", async () => {
    const { service, readKey, fetch } = setup(); readKey.mockImplementation(() => { throw Error(KEY); });
    const result = await service.refresh("deepseek");
    expect(result).toMatchObject({ status: "error", errorCode: "secure_storage", balances: [] });
    expect(JSON.stringify(result)).not.toContain(KEY); expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["bad\nAuthorization: leak", "bad key", "x".repeat(8193)])("rejects malformed credential headers", async key => {
    const { service, readKey, fetch } = setup(); readKey.mockReturnValue(key);
    expect(await service.refresh("kimi")).toMatchObject({ status: "error", errorCode: "authentication" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("isolates concurrent refreshes across a credential replacement", async () => {
    const replacements: Array<(response: Response) => void> = [];
    const { service, fetch, readKey } = setup(() => new Promise(resolve => { replacements.push(resolve); }));
    readKey.mockReturnValueOnce(KEY).mockReturnValueOnce("fixture-replacement-key-not-real");
    const one = service.refresh("deepseek"); await Promise.resolve();
    const two = service.refresh("deepseek"); await Promise.resolve();
    // Complete the newer credential first. A provider-only promise cache
    // must not cause either caller to receive the other credential's funds.
    replacements[1]?.(Response.json({ is_available: true, balance_infos: [
      { currency: "USD", total_balance: "27", granted_balance: "0", topped_up_balance: "27" },
    ] }));
    replacements[0]?.(Response.json(deepseek));
    const [oldBalance, newBalance] = await Promise.all([one, two]);
    expect(oldBalance.balances).toEqual([{ currency: "CNY", available: 110, granted: 10, cash: 100 }]);
    expect(newBalance.balances).toEqual([{ currency: "USD", available: 27, granted: 0, cash: 27 }]);
    expect(readKey).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("Authorization")))
      .toEqual([`Bearer ${KEY}`, "Bearer fixture-replacement-key-not-real"]);
    expect(JSON.stringify([oldBalance, newBalance])).not.toContain("fixture-");
  });

  it("reports a removed key instead of reusing its pending balance", async () => {
    let release!: (value: Response) => void;
    const { service, fetch, readKey } = setup(() => new Promise(resolve => { release = resolve; }));
    const old = service.refresh("deepseek"); await Promise.resolve();
    readKey.mockReturnValue(undefined);
    const afterRemoval = service.refresh("deepseek");
    release(Response.json(deepseek));
    expect(await afterRemoval).toMatchObject({ status: "missing_key", balances: [] });
    expect(await old).toMatchObject({ status: "available" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("untrusted balance response boundaries", () => {
  it.each([[401, "authentication"], [403, "authentication"], [429, "rate_limited"], [408, "timeout"], [504, "timeout"], [500, "network"], [302, "invalid_response"]] as const)("redacts HTTP %s response bodies", async (status, errorCode) => {
    const response = new Response(`<script>${KEY}</script>`, { status, headers: { Location: "https://attacker.invalid/" } });
    const result = await setup(response).service.refresh("deepseek");
    expect(result).toMatchObject({ status: "error", errorCode, balances: [] });
    expect(JSON.stringify(result)).not.toContain(KEY); expect(JSON.stringify(result)).not.toContain("attacker");
  });

  it("rejects a fetch implementation that already followed a redirect", async () => {
    const response = Response.json(deepseek);
    Object.defineProperties(response, { redirected: { value: true }, url: { value: "https://attacker.invalid/" } });
    expect(await setup(response).service.refresh("deepseek")).toMatchObject({ errorCode: "invalid_response" });
  });

  it("redacts network exception strings", async () => {
    const { service } = setup(async () => { throw Error(KEY); });
    const result = await service.refresh("kimi");
    expect(result.errorCode).toBe("network"); expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it.each([
    Response.json(deepseek, { headers: { "content-length": String(PROVIDER_BALANCE_MAX_BYTES + 1) } }),
    new Response(" ".repeat(PROVIDER_BALANCE_MAX_BYTES + 1), { headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify(deepseek), { headers: { "content-type": "text/html" } }),
    new Response("{broken", { headers: { "content-type": "application/json" } }),
    new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } }),
  ])("rejects oversized, non-JSON or malformed bodies", async response => {
    expect(await setup(response).service.refresh("deepseek")).toMatchObject({ status: "error", errorCode: "invalid_response", balances: [] });
  });

  it.each([null, {}, { balance_infos: [] }, { ...deepseek, balance_infos: [{ currency: "JPY", total_balance: "5" }] }, { ...deepseek, balance_infos: [...deepseek.balance_infos, ...deepseek.balance_infos] }, { ...deepseek, balance_infos: [{ ...deepseek.balance_infos[0], total_balance: "NaN" }] }, { ...deepseek, balance_infos: [{ ...deepseek.balance_infos[0], total_balance: "1e309" }] }, { ...deepseek, balance_infos: [{ ...deepseek.balance_infos[0], total_balance: "" }] }])("rejects malformed DeepSeek schemas without guessing values", async payload => {
    expect(await setup(Response.json(payload)).service.refresh("deepseek")).toMatchObject({ status: "error", errorCode: "invalid_response", balances: [] });
  });

  it.each([{ ...kimi, status: false }, { ...kimi, code: 123 }, { ...kimi, data: { available_balance: "8", voucher_balance: 8, cash_balance: -2 } }, { ...kimi, data: { available_balance: null, voucher_balance: 8, cash_balance: -2 } }])("rejects Kimi failures or nonnumeric balances", async payload => {
    expect(await setup(Response.json(payload)).service.refresh("kimi")).toMatchObject({ errorCode: "invalid_response", balances: [] });
  });

  it.each([null, {}, { data: {} }, { data: { balances: {} } }, { data: { balances: { USD: "50" } } }, { data: { balances: { USD: 1e13 } } },
    { data: { balances: { DIEM: Number.NaN } } }, { data: { balances: [] } }])("rejects Venice bodies without a readable balance: %j", async payload => {
    expect(await setup(Response.json(payload)).service.refresh("venice")).toMatchObject({ errorCode: "invalid_response", balances: [] });
  });

  it.each([null, { data: {} }, { data: { total_credits: 5 } }, { data: { total_credits: "5", total_usage: 1 } }, { data: { total_credits: -1, total_usage: 0 } },
    { data: { total_credits: 5, total_usage: -1 } }])("rejects abliteration.ai bodies without both totals: %j", async payload => {
    expect(await setup(Response.json(payload)).service.refresh("abliteration")).toMatchObject({ errorCode: "invalid_response", balances: [] });
  });

  it.each([{ data: {} }, { data: { limit: null, limit_remaining: 20 } }, { data: { limit: 10, limit_remaining: 20 } }, { data: { limit: 1e13, limit_remaining: 1 } }, { data: { limit: -10, limit_remaining: -20 } }])("does not derive OpenRouter balances from incomplete or contradictory fields", async payload => {
    expect(await setup(Response.json(payload)).service.refresh("openrouter")).toMatchObject({ errorCode: "invalid_response", balances: [] });
  });

  it("bounds a stalled HTTP request and aborts it", async () => {
    vi.useFakeTimers();
    const { service, fetch } = setup(() => new Promise(() => {}));
    const result = service.refresh("deepseek");
    await vi.advanceTimersByTimeAsync(PROVIDER_BALANCE_TIMEOUT_MS);
    expect(await result).toMatchObject({ errorCode: "timeout", balances: [] });
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("bounds and cancels a stalled response stream", async () => {
    vi.useFakeTimers(); const cancel = vi.fn();
    const response = new Response(new ReadableStream({ pull: () => new Promise(() => {}), cancel }), { headers: { "content-type": "application/json" } });
    const result = setup(response).service.refresh("deepseek");
    await vi.advanceTimersByTimeAsync(PROVIDER_BALANCE_TIMEOUT_MS);
    expect(await result).toMatchObject({ errorCode: "timeout" }); expect(cancel).toHaveBeenCalled();
  });

  it("never sends a key that becomes available after the deadline", async () => {
    vi.useFakeTimers(); let release!: (key: string) => void;
    const { service, readKey, fetch } = setup(); readKey.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const result = service.refresh("kimi"); await vi.advanceTimersByTimeAsync(PROVIDER_BALANCE_TIMEOUT_MS);
    expect(await result).toMatchObject({ errorCode: "timeout" }); release(KEY); await Promise.resolve(); await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
  });
});
