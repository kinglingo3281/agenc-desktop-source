import { afterEach, describe, expect, it, vi } from "vitest";

import { readTurnMarks, validMetrics, type TurnMetrics } from "../src/renderer/src/turnMarks.js";

const validFixture = (): TurnMetrics => ({
  usage: {
    mark: "reported",
    input: 100,
    output: 25,
    cached: 10,
    reasoning: 5,
    total: 125,
    costUsd: 0.02,
    deepSeekPrice: { peakUsd: 0.03, billedEstimateUsd: 0.01 },
  },
  durationMs: 1500,
  context: {
    promptTokens: 90,
    totalTokens: 125,
    cachedInputTokens: 10,
    cacheCreationInputTokens: 4,
  },
  recovery: { kind: "paused", model: "deepseek-flash" },
});

function usageWith(change: Partial<TurnMetrics["usage"]>): TurnMetrics {
  const fixture = validFixture();
  return { ...fixture, usage: { ...fixture.usage, ...change } };
}

function deepSeekPriceWith(change: Partial<NonNullable<TurnMetrics["usage"]["deepSeekPrice"]>>): TurnMetrics {
  const fixture = validFixture();
  return {
    ...fixture,
    usage: {
      ...fixture.usage,
      deepSeekPrice: { ...fixture.usage.deepSeekPrice!, ...change },
    },
  };
}

function contextWith(change: Partial<NonNullable<TurnMetrics["context"]>>): TurnMetrics {
  const fixture = validFixture();
  return { ...fixture, context: { ...fixture.context!, ...change } };
}

const numericFields: readonly [string, (value: number) => TurnMetrics][] = [
  ["usage.input", value => usageWith({ input: value })],
  ["usage.output", value => usageWith({ output: value })],
  ["usage.cached", value => usageWith({ cached: value })],
  ["usage.reasoning", value => usageWith({ reasoning: value })],
  ["usage.total", value => usageWith({ total: value })],
  ["usage.costUsd", value => usageWith({ costUsd: value })],
  ["durationMs", value => ({ ...validFixture(), durationMs: value })],
  ["usage.deepSeekPrice.peakUsd", value => deepSeekPriceWith({ peakUsd: value })],
  ["usage.deepSeekPrice.billedEstimateUsd", value => deepSeekPriceWith({ billedEstimateUsd: value })],
  ["context.promptTokens", value => contextWith({ promptTokens: value })],
  ["context.totalTokens", value => contextWith({ totalTokens: value })],
  ["context.cachedInputTokens", value => contextWith({ cachedInputTokens: value })],
  ["context.cacheCreationInputTokens", value => contextWith({ cacheCreationInputTokens: value })],
];

describe("validMetrics", () => {
  it("accepts a complete valid stored-turn metrics fixture", () => {
    expect(validMetrics(validFixture())).toBe(true);
  });

  it("accepts metrics with the optional recovery record missing", () => {
    const fixture = validFixture();
    expect(validMetrics({
      usage: fixture.usage,
      durationMs: fixture.durationMs,
      context: fixture.context,
    })).toBe(true);
  });

  it("rejects an invalid recovery kind", () => {
    expect(validMetrics({
      ...validFixture(),
      recovery: { kind: "resumed" } as TurnMetrics["recovery"],
    })).toBe(false);
  });

  it.each(numericFields)("rejects a negative %s", (_field, metricsWithValue) => {
    expect(validMetrics(metricsWithValue(-1))).toBe(false);
  });

  it.each(numericFields)("rejects NaN in %s", (_field, metricsWithValue) => {
    expect(validMetrics(metricsWithValue(Number.NaN))).toBe(false);
  });

  it.each(numericFields)("rejects positive infinity in %s", (_field, metricsWithValue) => {
    expect(validMetrics(metricsWithValue(Number.POSITIVE_INFINITY))).toBe(false);
  });

  it.each(numericFields)("rejects negative infinity in %s", (_field, metricsWithValue) => {
    expect(validMetrics(metricsWithValue(Number.NEGATIVE_INFINITY))).toBe(false);
  });

  it("accepts a minimal usage report with every optional count missing", () => {
    expect(validMetrics({ usage: { mark: "missing" } })).toBe(true);
  });

  it.each(["refused", "paused"] as const)("accepts the %s recovery kind without a model", kind => {
    expect(validMetrics({ ...validFixture(), recovery: { kind } })).toBe(true);
  });

  it.each([
    ["null", null],
    ["a non-string model", { kind: "paused", model: 7 }],
  ])("rejects recovery that is %s", (_case, recovery) => {
    expect(validMetrics({ ...validFixture(), recovery } as TurnMetrics)).toBe(false);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
  ])("rejects usage that is %s", (_case, usage) => {
    expect(validMetrics({ ...validFixture(), usage } as TurnMetrics)).toBe(false);
  });

  it.each(["observed", "partial", ""])("rejects the unknown usage mark %j", mark => {
    expect(validMetrics({
      ...validFixture(),
      usage: { ...validFixture().usage, mark } as TurnMetrics["usage"],
    })).toBe(false);
  });

  it("rejects a billed estimate above its peak even when both prices are finite and non-negative", () => {
    expect(validMetrics(deepSeekPriceWith({ peakUsd: 0.01, billedEstimateUsd: 0.02 }))).toBe(false);
  });

  it("accepts a billed estimate equal to its peak", () => {
    expect(validMetrics(deepSeekPriceWith({ peakUsd: 0.02, billedEstimateUsd: 0.02 }))).toBe(true);
  });
});

describe("readTurnMarks stored timeline validation", () => {
  afterEach(() => vi.unstubAllGlobals());

  function storedMarks(entries: readonly unknown[]): Map<string, string> {
    const storage = new Map<string, string>([
      ["agenc-desktop:turn-marks:session-1", JSON.stringify(entries)],
    ]);
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    } });
    return storage;
  }

  it("keeps a valid stored timeline intact", () => {
    const timeline = validFixture();
    storedMarks([{ turnId: "turn-1", sequence: 4, ok: true, timeline }]);
    expect(readTurnMarks("session-1")).toEqual([{ turnId: "turn-1", sequence: 4, ok: true, timeline }]);
  });

  it.each(numericFields)("drops a stored timeline whose only invalid field is negative %s", (_field, metricsWithValue) => {
    const mark = { turnId: "turn-1", sequence: 4, ok: true, durationMs: 800, timeline: metricsWithValue(-1) };
    storedMarks([mark]);
    expect(readTurnMarks("session-1")).toEqual([{ turnId: "turn-1", sequence: 4, ok: true, durationMs: 800 }]);
  });

  it("drops a stored timeline for an invalid recovery kind without dropping sibling marks", () => {
    const valid = { turnId: "turn-2", sequence: 8, ok: true, timeline: validFixture() };
    storedMarks([
      { turnId: "turn-1", sequence: 4, ok: true, timeline: { ...validFixture(), recovery: { kind: "resumed" } } },
      valid,
    ]);
    expect(readTurnMarks("session-1")).toEqual([
      { turnId: "turn-1", sequence: 4, ok: true },
      valid,
    ]);
  });
});
