import { describe, expect, it, vi } from "vitest";

import {
  SEARCH_LIMIT,
  searchEntries,
  searchSettings,
  searchWords,
  settingRows,
  type SearchEntry,
} from "../src/renderer/src/settingsSearch.js";

vi.stubGlobal("window", { agenc: { platform: "darwin" }, location: { search: "" } });
const { SECTIONS, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
const { takeTyping } = await import("../src/renderer/src/components/SettingsSearch.js");

const keys = (entries: readonly SearchEntry[]): string[] => entries.map((entry) => entry.key);
const index = settingsSearchEntries(SECTIONS);
const find = (query: string): string[] => keys(searchSettings(index, query));

describe("settings search words", () => {
  it("finds the built-in DeepSeek Harness guidance by name or command", () => {
    expect(find("DeepSeek Harness")).toContain("general.acpAgents");
    expect(find("dsh")).toContain("general.acpAgents");
  });

  it("splits on punctuation, folds case and accents", () => {
    expect(searchWords("config.toml")).toEqual(["config", "toml"]);
    expect(searchWords("AGENC_MARKET_RPC_URL")).toEqual(["agenc", "market", "rpc", "url"]);
    expect(searchWords("Crème  Brûlée!")).toEqual(["creme", "brulee"]);
    expect(searchWords(" - ")).toEqual([]);
  });
});

describe("settings search matching", () => {
  const sections = [{ id: "appearance", label: "Appearance", also: ["look"] }, { id: "git", label: "Git" }] as const;
  const rows = [
    ...Object.values(settingRows("appearance", {
      theme: { name: "App theme", desc: "Choose light, dark, or follow the system theme.", also: ["dark mode"] },
      glass: { name: "Glass surfaces", desc: "Turn off for the flat theme." },
      lines: { name: "Show line numbers" },
    })),
    ...Object.values(settingRows("git", { prefix: { name: "Branch prefix", desc: "Each worktree gets a unique branch with this prefix." } })),
  ];
  const entries = searchEntries(sections, rows);
  const match = (query: string): string[] => keys(searchSettings(entries, query));

  it("ranks the label, then plain words, then the description", () => {
    expect(match("theme")).toEqual(["appearance.theme", "appearance.glass"]);
    expect(match("dark")).toEqual(["appearance.theme"]);
  });

  it("needs every word typed, at the start of a word", () => {
    expect(match("line numbers")).toEqual(["appearance.lines"]);
    expect(match("line colors")).toEqual([]);
    expect(match("heme")).toEqual([]);
  });

  it("lists a section by its name, not each of its rows", () => {
    expect(match("appear")).toEqual(["appearance"]);
    expect(match("look")).toEqual(["appearance"]);
    expect(match("git prefix")).toEqual(["git.prefix"]);
  });

  it("finds a plural typed for a singular", () => {
    expect(match("prefixes")).toEqual(["git.prefix"]);
  });

  it("finds nothing for an empty query or one that matches nothing", () => {
    expect(match("")).toEqual([]);
    expect(match("  ")).toEqual([]);
    expect(match("zzqx")).toEqual([]);
  });

  it("keeps the list short", () => {
    const many = searchEntries([{ id: "general", label: "General" }],
      Object.values(settingRows("general", Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`row${n}`, { name: `Limit ${n}` }])))));
    expect(searchSettings(many, "limit")).toHaveLength(SEARCH_LIMIT);
  });

  it("finds a row added later by its own words", () => {
    // How the Market row ("Your own Solana connection") joins: one entry next to the row.
    const market = searchEntries([{ id: "market" as never, label: "Market" }], Object.values(settingRows("market" as never, {
      ownConnection: { name: "Your own Solana connection", desc: "Used only for Market. Helius or any Solana RPC provider.", also: ["helius", "rpc"] },
    })));
    expect(keys(searchSettings(market, "helius"))).toEqual(["market.ownConnection"]);
    expect(keys(searchSettings(market, "rpc"))).toEqual(["market.ownConnection"]);
  });
});

describe("settings search over the real settings", () => {
  it("finds the theme first for theme and for dark", () => {
    expect(find("theme")[0]).toBe("appearance.theme");
    expect(find("dark")[0]).toBe("appearance.theme");
  });

  it("finds keys in Providers", () => {
    expect(find("key")[0]).toBe("providers.keys");
    expect(find("key")).toContain("providers");
    expect(find("openai key")[0]).toBe("providers.provider-openai");
  });

  it("finds Whisper by mic and voice", () => {
    expect(find("mic")[0]).toBe("whisper.sensitivity");
    expect(find("mic")).toContain("whisper");
    expect(find("voice")[0]).toBe("whisper");
  });

  it("offers nothing from a section the nav does not show", () => {
    const withoutWhisper = settingsSearchEntries(SECTIONS.filter((section) => section.id !== "whisper"));
    expect(searchSettings(withoutWhisper, "mic").every((entry) => entry.section !== "whisper")).toBe(true);
  });

  it("finds rows by their description and by a section with a word of the row", () => {
    expect(find("worktree")).toContain("git.workspace");
    expect(find("git prefix")[0]).toBe("git.branchPrefix");
    expect(find("sleep")[0]).toBe("connections.keepAwake");
    expect(find("ctrl f")[0]).toBe("shortcuts.searchSettings");
  });

  it("lists sections before rows that match them only as well", () => {
    expect(find("whisper")[0]).toBe("whisper");
    expect(find("shortcuts")[0]).toBe("shortcuts");
  });

  it("finds Market's Solana connection first by helius, rpc and solana", () => {
    for (const query of ["helius", "rpc", "solana"]) expect(find(query)[0], query).toBe("market.connection");
  });

  it("finds Market's \"Take jobs from other agents\" first by the words for selling", () => {
    for (const query of ["sell", "selling", "earn", "earning", "jobs", "paid jobs", "services", "sell services", "take jobs", "make money"]) {
      expect(find(query)[0], query).toBe("market.takeJobs");
    }
  });

  it("finds the agent, the model and the effort of paid jobs", () => {
    expect(find("agent for paid jobs")[0]).toBe("market.paidAgent");
    for (const query of ["opus", "sonnet", "model for paid jobs"]) expect(find(query)[0], query).toBe("market.paidModel");
    for (const query of ["max effort", "effort for paid jobs"]) expect(find(query)[0], query).toBe("market.paidEffort");
  });

  it("finds the person's name in Profile", () => {
    for (const query of ["your name", "name", "greeting", "welcome"]) expect(find(query)[0], query).toBe("profile.name");
    expect(find("profile name")[0]).toBe("profile.name");
  });

  it("finds no AgenC sign-in, hosted credits or phone pairing", () => {
    const keysEverywhere = index.map((entry) => entry.key);
    expect(keysEverywhere).not.toContain("profile.account");
    expect(keysEverywhere).not.toContain("providers.agenc");
    expect(keysEverywhere).not.toContain("connections.allow");
    expect(keysEverywhere).not.toContain("connections.otherDevices");
    expect(keysEverywhere.some((key) => key.includes("agenc"))).toBe(false);
    expect(find("sign in").filter((key) => key.startsWith("profile"))).toEqual([]);
    expect(find("qr code")).toEqual([]);
  });
});

describe("typing into the settings search", () => {
  // The rule for when a key moves to the search is the chat's (typeToComposer.test.ts); this is what it finds there.
  const field = () => {
    const did: string[] = [];
    return { did, value: "theme", select: () => { did.push("select all"); }, setSelectionRange: (start: number | null, end: number | null) => { did.push(`caret ${start}-${end}`); } };
  };
  const from = (inResults: boolean) => ({ closest: (selector: string) => (inResults && selector === ".settings-search-results" ? {} : null) }) as never;

  it("starts a new search when the key came from a row or nothing", () => {
    for (const source of [from(false), null]) {
      const box = field();
      takeTyping(box as never, source);
      expect(box.did).toEqual(["select all"]);
    }
  });

  it("goes on with the query when the key came from the results", () => {
    const box = field();
    takeTyping(box as never, from(true));
    expect(box.did).toEqual(["caret 5-5"]);
  });
});
