import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { Money, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { keepUsdc, withLastUsdc } from "./lastUsdc.js";

const KEY = "agenc-desktop:market-usdc";
const MAIN_ADDRESS = "main-account-address";
const AGENT_ADDRESS = "agent-account-address";
const OTHER_ADDRESS = "other-account-address";
const zero: Money = { lamports: "0", usdCents: null };

function fakeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key); },
    setItem: (key: string, value: string) => { values.set(key, value); },
  } as Storage;
}

function usdc(units: string): Money {
  return { mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null };
}

function mainAccount(address: string, usdcBalance: Money | null, usdcFrozen = false): WalletOverview["main"] {
  return { address, balance: zero, usdcBalance, usdcFrozen, balanceKnown: true, spent: zero };
}

function agentAccount(address: string, usdcBalance: Money | null, usdcFrozen = false): WalletOverview["agents"][number] {
  return {
    id: address, name: address, scope: null, budgetCents: 0, address,
    balance: zero, usdcBalance, usdcFrozen, balanceKnown: true, held: zero, spent: zero, earned: zero,
    policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: false, state: "off", offers: [], offer: null, offerCost: null, wordsCost: null, setAside: zero,
      retired: false, retire: null, jobsDone: 0, minPayCents: 0, lastError: null },
    createdAt: 0,
  };
}

function overview(main: WalletOverview["main"], agents: WalletOverview["agents"], network: WalletOverview["network"] = "mainnet") {
  return { network, main, agents };
}

describe("the last USDC balance kept across wallet reads", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = fakeStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });

  afterEach(() => vi.unstubAllGlobals());

  function kept(): Record<string, Record<string, { units: string; frozen: boolean; at: number }>> {
    return JSON.parse(storage.getItem(KEY) ?? "{}");
  }

  it("keeps fresh readings for two addresses, and a newer fresh reading replaces them", () => {
    const firstReadAt = Date.UTC(2026, 11, 28, 10, 0);
    const secondReadAt = Date.UTC(2026, 11, 28, 10, 5);

    keepUsdc(overview(mainAccount(MAIN_ADDRESS, usdc("1111111")), [agentAccount(AGENT_ADDRESS, usdc("2222222"), true)]), firstReadAt);
    expect(kept()).toEqual({
      mainnet: {
        [MAIN_ADDRESS]: { units: "1111111", frozen: false, at: firstReadAt },
        [AGENT_ADDRESS]: { units: "2222222", frozen: true, at: firstReadAt },
      },
    });

    keepUsdc(overview(mainAccount(MAIN_ADDRESS, usdc("3333333"), true), [agentAccount(AGENT_ADDRESS, usdc("4444444"))]), secondReadAt);
    expect(kept()).toEqual({
      mainnet: {
        [MAIN_ADDRESS]: { units: "3333333", frozen: true, at: secondReadAt },
        [AGENT_ADDRESS]: { units: "4444444", frozen: false, at: secondReadAt },
      },
    });
  });

  it("lets a fresh wallet reading win over a different cached balance", () => {
    keepUsdc(overview(mainAccount(MAIN_ADDRESS, usdc("1111111")), [agentAccount(AGENT_ADDRESS, usdc("2222222"))]), 1000);
    const freshMain = mainAccount(MAIN_ADDRESS, usdc("5555555"), true);
    const freshAgent = agentAccount(AGENT_ADDRESS, usdc("6666666"));

    expect(withLastUsdc("mainnet", freshMain)).toBe(freshMain);
    expect(withLastUsdc("mainnet", freshAgent)).toBe(freshAgent);
    expect(freshMain.usdcBalance?.units).toBe("5555555");
    expect(freshAgent.usdcBalance?.units).toBe("6666666");
  });

  it("fills a gap only from the cached balance for the same network and address, with its timestamp", () => {
    const readAt = Date.UTC(2026, 11, 28, 11, 30);
    keepUsdc(overview(mainAccount(MAIN_ADDRESS, usdc("1111111")), [agentAccount(AGENT_ADDRESS, usdc("2222222"), true)]), readAt);

    const mainGap = mainAccount(MAIN_ADDRESS, null);
    const agentGap = agentAccount(AGENT_ADDRESS, null);
    const otherGap = agentAccount(OTHER_ADDRESS, null);
    const filledMain = withLastUsdc("mainnet", mainGap);
    const filledAgent = withLastUsdc("mainnet", agentGap);

    expect(filledMain).not.toBe(mainGap);
    expect(filledMain.usdcBalance).toMatchObject({ mint: USDC_MINT, decimals: 6, units: "1111111", lamports: "1111111" });
    expect(filledMain.usdcFrozen).toBe(false);
    expect(filledMain.usdcReadAt).toBe(readAt);
    expect(filledAgent.usdcBalance).toMatchObject({ mint: USDC_MINT, decimals: 6, units: "2222222", lamports: "2222222" });
    expect(filledAgent.usdcFrozen).toBe(true);
    expect(filledAgent.usdcReadAt).toBe(readAt);
    expect(withLastUsdc("mainnet", otherGap)).toBe(otherGap);
    expect(withLastUsdc("sandbox", mainGap)).toBe(mainGap);
  });

  it("keeps unread balances at their earlier figures without moving their read times", () => {
    const readAt = Date.UTC(2026, 11, 28, 12, 0);
    const pausedAt = Date.UTC(2026, 11, 28, 12, 20);
    keepUsdc(overview(mainAccount(MAIN_ADDRESS, usdc("1111111")), [agentAccount(AGENT_ADDRESS, usdc("2222222"))]), readAt);

    keepUsdc(overview(mainAccount(MAIN_ADDRESS, null), [agentAccount(AGENT_ADDRESS, null)]), pausedAt);

    expect(withLastUsdc("mainnet", mainAccount(MAIN_ADDRESS, null)).usdcReadAt).toBe(readAt);
    expect(withLastUsdc("mainnet", agentAccount(AGENT_ADDRESS, null)).usdcReadAt).toBe(readAt);
    expect(withLastUsdc("mainnet", mainAccount(MAIN_ADDRESS, null)).usdcBalance?.units).toBe("1111111");
    expect(withLastUsdc("mainnet", agentAccount(AGENT_ADDRESS, null)).usdcBalance?.units).toBe("2222222");
  });
});
