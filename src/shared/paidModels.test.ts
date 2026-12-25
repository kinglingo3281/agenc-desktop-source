import { describe, expect, it } from "vitest";
import { callTicks, firstCall, isPaidModel, isPaidModelChoice, jobTime, leastCents, modelsFor, modelWords, PAID_EFFORTS, reviewedModels, startingModels, TICKS_PER_DOLLAR, usedTicks, type PaidModel, type PaidModelChoice } from "./paidModels.js";
import { paidRoomAgents, type PaidRoomAgent } from "./paidRoomAgents.js";

const agents = Object.keys(paidRoomAgents) as PaidRoomAgent[];
const dollars = (ticks: number) => ticks / TICKS_PER_DOLLAR;
const model = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find(row => row.id === id)!;

describe("the models of paid jobs", () => {
  it("are complete and can be read back from a file", () => {
    for (const row of Object.values(reviewedModels).flat()) expect(isPaidModel(JSON.parse(JSON.stringify(row))), row.id).toBe(true);
    for (const agent of agents) {
      expect(isPaidModelChoice(JSON.parse(JSON.stringify(startingModels[agent]))), agent).toBe(true);
      expect(modelsFor(agent), agent).toContain(startingModels[agent].model);
      expect(new Set(modelsFor(agent).map(row => row.id)).size).toBe(modelsFor(agent).length);
    }
  });

  it("cost what the provider writes", () => {
    const opus = model("claude-opus-5-6"), haiku = model("claude-haiku-5-5"), sol = model("gpt-6.2-sol"), grok = model("grok-4.7");
    // 850,000 tokens in and 128,000 out: 3.40 + 2.56 dollars, and a tenth more for a region.
    expect(dollars(usedTicks("claude-code", opus, { input: 850_000, cached: 0, written: 0, output: 128_000 }))).toBeCloseTo(5.96 * 1.1, 6);
    expect(dollars(usedTicks("opencode", opus, { input: 850_000, cached: 0, written: 0, output: 128_000 }))).toBeCloseTo(5.96, 6);
    // At most: all of it written into the cache.
    expect(dollars(callTicks("claude-code", opus, 850_000, 128_000))).toBeCloseTo((4.25 + 2.56) * 1.1, 6);
    // The step to the long price is one token wide, and then it is the price of the whole request.
    expect(dollars(usedTicks("opencode", haiku, { input: 100_000, cached: 0, written: 0, output: 0 }))).toBeCloseTo(0.01, 9);
    expect(dollars(usedTicks("opencode", haiku, { input: 100_001, cached: 0, written: 0, output: 0 }))).toBeCloseTo(0.0500005, 9);
    expect(dollars(usedTicks("opencode", sol, { input: 2_000, cached: 271_000, written: 0, output: 1_000 }))).toBeCloseTo(0.008 + 0.0542 + 0.015, 9);
    expect(dollars(usedTicks("grok", grok, { input: 200_000, cached: 0, written: 0, output: 0 }))).toBeCloseTo(0.8, 9);
    expect(dollars(usedTicks("grok", grok, { input: 199_999, cached: 0, written: 0, output: 0 }))).toBeCloseTo(0.399998, 9);
  });

  it("never cost more than the bound that is held before a call", () => {
    for (const agent of agents) for (const row of modelsFor(agent)) for (const input of [0, 1, 99_999, 100_000, 100_001, 200_000, 272_000, 272_001, row.context])
      for (const part of [0, 0.5, 1]) {
        const cached = Math.floor(input * part / 2), written = Math.floor(input * part) - cached;
        expect(usedTicks(agent, row, { input: input - cached - written, cached, written, output: 500 })).toBeLessThanOrEqual(callTicks(agent, row, input, 500));
      }
  });

  it("say what a job has to pay at least", () => {
    for (const agent of agents) for (const row of modelsFor(agent)) for (const effort of row.efforts.length ? row.efforts : [undefined]) {
      const choice: PaidModelChoice = { model: row, ...(effort && { effort }) };
      const first = firstCall(agent, choice);
      expect(Number.isSafeInteger(first.baseTicks) && first.baseTicks > 0 && Number.isSafeInteger(first.inputTicksPerByte) && first.inputTicksPerByte > 0).toBe(true);
      expect(leastCents(agent, choice, 100_000)).toBeGreaterThanOrEqual(leastCents(agent, choice));
      expect(leastCents(agent, choice, 900_000)).toBeGreaterThanOrEqual(leastCents(agent, choice, 100_000));
    }
    // The cheapest way today stays as cheap: a job for 50 cents.
    expect(leastCents("claude-code", startingModels["claude-code"], 4_000)).toBeLessThan(10);
    // The strongest one with a whole answer of thinking.
    expect(leastCents("claude-code", { model: model("claude-opus-5-6"), effort: "max" })).toBe(155);
    // Pi puts 2.3 KB into its first request, not 64: with the strongest model of OpenAI it was 1.09 dollars.
    expect(leastCents("pi-openai", { model: model("gpt-6.3-astra"), effort: "low" })).toBe(46);
  });

  it("take longer with more effort, and are named in words", () => {
    const opus = model("claude-opus-5-6");
    const times = PAID_EFFORTS.map(effort => jobTime({ model: opus, effort }));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(modelWords({ model: opus, effort: "max" })).toBe("Claude Opus 5.6, max effort");
    expect(modelWords(startingModels["claude-code"])).toBe("Claude Haiku 4.5");
  });

  it("start with a model that the login may use as it is, and say it when a model is not to think", () => {
    // A Go workspace has to allow the region Global before DeepSeek answers. Hy4 needs nothing.
    for (const agent of ["opencode-go", "pi-opencode-go"] as const) expect(startingModels[agent]).toMatchObject({ model: { id: "hy4", rates: { input: 8_340, cached: 420, output: 25_010 } }, effort: "none" });
    expect(startingModels.hermes).toMatchObject({ model: { context: 500_000 }, effort: "none" });
    expect(modelWords(startingModels.hermes)).toBe("Qwen4 35B A3B, no thinking");
  });

  it("refuse what is no model", () => {
    const good = JSON.parse(JSON.stringify(model("claude-opus-5-6")));
    for (const bad of [{ ...good, rates: { ...good.rates, input: 0 } }, { ...good, rates: { ...good.rates, output: 1.5 } }, { ...good, rates: { ...good.rates, extra: 1 } }, { ...good, output: good.context + 1 },
      { ...good, efforts: ["max", "low"] }, { ...good, efforts: ["low", "low"] }, { ...good, effort: "none" }, { ...good, id: "../x y" }, { ...good, name: "A\nB" }, { ...good, more: 1 }, null, [], "claude-opus-5-6"])
      expect(isPaidModel(bad)).toBe(false);
    expect(isPaidModelChoice({ model: good })).toBe(false);
    expect(isPaidModelChoice({ model: good, effort: "none" })).toBe(false);
    expect(isPaidModelChoice({ model: good, effort: "max" })).toBe(true);
  });
});
