import { describe, expect, it } from "vitest";
import { PROVIDER_CATALOG } from "../src/renderer/src/providerCatalog.js";
import { initialProviderBalance, parseProviderBalanceId, providerBalanceCapability } from "../src/shared/providerBalance.js";

describe("provider balance capability contract", () => {
  it.each(PROVIDER_CATALOG.map(provider => provider.id))("has an honest initial state for %s", id => {
    expect(parseProviderBalanceId(id)).toBe(id);
    const state = initialProviderBalance(id);
    expect(state.providerId).toBe(id);
    expect(state).toMatchObject({ status: "unavailable", balances: [], checkedAt: null });
    expect(state.note.length).toBeGreaterThan(10);
    for (const value of [state.billingUrl, state.docsUrl]) {
      if (value === null) continue;
      const url = new URL(value);
      expect(url.protocol).toBe("https:"); expect(url.username).toBe(""); expect(url.password).toBe(""); expect(url.search).toBe(""); expect(url.hash).toBe("");
    }
  });

  it("only advertises documented inference-key endpoints with an isolated key slot", () => {
    expect(PROVIDER_CATALOG.filter(provider => providerBalanceCapability(provider.id).refreshSupported).map(provider => provider.id).sort())
      .toEqual(["abliteration", "deepseek", "kimi", "openrouter", "venice"]);
    // Venice's check reads VENICE_API_KEY now, never the Custom endpoint's shared slot.
    expect(providerBalanceCapability("venice")).toMatchObject({ kind: "account_balance", docsUrl: "https://docs.venice.ai/api-reference/endpoint/api_keys/rate_limits" });
  });

  it("never treats local connections as prepaid cloud accounts", () => {
    for (const id of ["ollama", "lmstudio"]) expect(providerBalanceCapability(id)).toMatchObject({ kind: "not_applicable", refreshSupported: false, billingUrl: null });
    expect(providerBalanceCapability("openai-compatible").refreshSupported).toBe(false);
  });

  it("has no balance entry for the AgenC account's provider, which Desktop no longer offers", () => {
    expect(providerBalanceCapability("agenc")).toMatchObject({ providerId: "unknown", kind: "unavailable", refreshSupported: false });
    expect(() => parseProviderBalanceId("agenc")).toThrow("Unsupported balance provider.");
    expect(initialProviderBalance("agenc")).toMatchObject({ balances: [], checkedAt: null });
  });
});
