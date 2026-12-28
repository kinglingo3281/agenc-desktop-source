import { afterEach, describe, expect, it, vi } from "vitest";

const settingsCache = vi.hoisted(() => ({ grokAccount: null as string | null }));

vi.mock("../src/renderer/src/settingsData.js", () => ({ settingsCache }));

import { providerOffersFastSpeed, SPEED_LEVELS, speedLevelsFor } from "../src/renderer/src/speed.js";
import { subagentOffersFast } from "../src/renderer/src/subagentLimits.js";

afterEach(() => { settingsCache.grokAccount = null; });

describe("providerOffersFastSpeed", () => {
  it("offers Fast for Grok when the settings cache has no linked account", () => {
    settingsCache.grokAccount = null;
    expect(providerOffersFastSpeed("grok")).toBe(true);
  });

  it("does not offer Fast for Grok while the settings cache has a linked account", () => {
    settingsCache.grokAccount = "synthetic-xai-account@example.test";
    expect(providerOffersFastSpeed("grok")).toBe(false);
  });

  it("keeps Fast available for other providers while Grok has a linked account", () => {
    settingsCache.grokAccount = "synthetic-xai-account@example.test";
    expect(providerOffersFastSpeed("openai")).toBe(true);
    expect(providerOffersFastSpeed("anthropic")).toBe(true);
    expect(providerOffersFastSpeed(null)).toBe(true);
    expect(providerOffersFastSpeed(undefined)).toBe(true);
  });
});

describe("Grok's Fast speed", () => {
  it("is offered for Grok 4.7 and 4.6 on an API key", () => {
    settingsCache.grokAccount = null;
    expect(speedLevelsFor("grok-4.7", "grok")).toEqual(SPEED_LEVELS);
    expect(speedLevelsFor("grok-4.6", "grok")).toEqual(SPEED_LEVELS);
    expect(subagentOffersFast("grok")).toBe(true);
  });

  it("is not offered for other Grok models", () => {
    expect(speedLevelsFor("grok-4.5", "grok")).toEqual([]);
  });

  it("is not offered while Grok is signed in with X, which Core never sends at Fast", () => {
    settingsCache.grokAccount = "synthetic-xai-account@example.test";
    expect(speedLevelsFor("grok-4.7", "grok")).toEqual([]);
    expect(subagentOffersFast("grok")).toBe(false);
    // Other providers keep their Fast.
    expect(subagentOffersFast("openai")).toBe(true);
  });
});
