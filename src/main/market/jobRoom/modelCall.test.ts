import { expect, it } from "vitest";
import { callTicks, leastAnswer, leastCents, modelsFor, reviewedModels, type PaidModel, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { holdCall, laterAnswer, laterChoice, longestTalk, readingNote, roomBeforeLast, servedModel, stepRoom, stepTicks } from "./modelCall.js";

const rows = Object.values(reviewedModels).flat() as PaidModel[];
const DOLLAR = 10_000_000_000;

it("gives an answer all the room that the money and the model allow, and never holds more than is left", () => {
  for (const agent of ["codex-api", "grok", "antigravity"] as PaidRoomAgent[]) for (const model of rows) for (const effort of model.efforts.length ? model.efforts : [undefined])
    for (const bytes of [300, 90_000, 250_000, 600_000]) for (const left of [0.02, 0.4, 3, 40, 900].map(usd => usd * DOLLAR)) {
      const choice: PaidModelChoice = { model, ...(effort && { effort }) }, hold = holdCall(agent, choice, bytes, left);
      const input = Math.min(model.context, bytes + 2_048), least = leastAnswer(choice);
      if (!hold) { expect(callTicks(agent, model, input, least)).toBeGreaterThan(left); continue; }
      expect(hold.ticks).toBe(callTicks(agent, model, input, hold.output));
      expect(hold.ticks).toBeLessThanOrEqual(left);
      expect(hold.output).toBeGreaterThanOrEqual(least);
      expect(hold.output).toBeLessThanOrEqual(model.output);
      // One token more would cost too much, or the model has no room for it.
      const full = hold.output === model.output || hold.output >= Math.max(least, model.context - Math.ceil(bytes / 2) - 2_048);
      if (!full) expect(callTicks(agent, model, input, hold.output + 1)).toBeGreaterThan(left);
    }
});

it("makes the first call of a job that pays the least price", () => {
  // The first request of each room's own program without the job's words, in bytes, as it went to a stand-in for the provider.
  const measured = { opencode: 9_741, "opencode-go": 9_724, "pi-opencode": 2_250, "pi-opencode-go": 2_233, "pi-openai": 2_305, dsh: 4_935, "codex-api": 662, "codex-plan": 1_520 } as const;
  for (const [agent, own] of Object.entries(measured) as [PaidRoomAgent, number][]) for (const model of modelsFor(agent)) for (const effort of model.efforts.length ? model.efforts : [undefined])
    for (const words of [100, 4_000, 150_000, 270_000, 400_000]) {
      const choice: PaidModelChoice = { model, ...(effort && { effort }) };
      expect(holdCall(agent, choice, own + words, leastCents(agent, choice, words) * (DOLLAR / 100)), `${agent} ${model.id} ${effort} ${words}`).not.toBeNull();
    }
});

it("holds the long price for a request that may be long, and goes by the provider's own count where there is one", () => {
  const sol = rows.find(row => row.id === "gpt-6.2-sol")!, choice: PaidModelChoice = { model: sol, effort: "low" };
  // 300,000 bytes may be 300,000 tokens: 4 and 15 dollars for a million, and a tenth more. Counted as 70,000 it is 2.50 and 10.
  expect(holdCall("codex-api", choice, 300_000, 1.4 * DOLLAR)).toBeNull();
  expect(holdCall("codex-api", choice, 300_000, 1.4 * DOLLAR, 70_000)).toMatchObject({ input: 77_064, output: Math.floor((1.4 / 1.1 - 77_064 * 2.5e-6) / 1e-5) });
  // A count cannot raise the bound that the bytes are.
  expect(holdCall("codex-api", choice, 1_000, DOLLAR, 900_000)!.input).toBe(3_048);
});

it("asks a small context for no more than fits beside the request", () => {
  const small: PaidModel = { id: "small", name: "Small", context: 40_960, output: 16_384, rates: { input: 800, cached: 800, write: 800, output: 2_800 }, efforts: [] };
  expect(holdCall("hermes", { model: small }, 20_000, DOLLAR)!.output).toBe(16_384);
  expect(holdCall("hermes", { model: small }, 50_000, DOLLAR)!.output).toBe(40_960 - 25_000 - 2_048);
  expect(holdCall("hermes", { model: small }, 80_000, DOLLAR)!.output).toBe(8_192);
  expect(holdCall("hermes", { model: small }, 500_000, DOLLAR)!.input).toBe(40_960);
});

it("keeps the chosen effort while the money holds half of the first answer's room, then goes on at the most that it holds, never without any thinking", () => {
  const of = (id: string, effort: PaidModelChoice["effort"]): PaidModelChoice => ({ model: rows.find(row => row.id === id)!, ...(effort && { effort }) });
  const at = (choice: PaidModelChoice, room: number) => laterChoice(choice, one => room >= laterAnswer(one)).effort;
  const opus = of("claude-opus-5-6", "max");
  expect((["max", "xhigh", "high", "medium", "low", undefined] as const).map(effort => laterAnswer(of("claude-opus-5-6", effort)))).toEqual([32_768, 16_384, 16_384, 16_384, 8_192, 8_192]);
  expect([70_000, 32_768, 32_767, 16_384, 16_383, 8_192, 8_191].map(room => at(opus, room))).toEqual(["max", "max", "xhigh", "xhigh", "low", "low", "max"]);
  expect([16_384, 10_000].map(room => at(of("claude-opus-5-6", "high"), room))).toEqual(["high", "low"]);
  expect(at(of("claude-opus-5-6", "low"), 100)).toBe("low");
  expect([20_000, 10_000].map(room => at(of("deepseek-flash", "max"), room))).toEqual(["high", "low"]);
  // Hy4 has only "none" below "high".
  expect(at({ model: modelsFor("opencode-go").find(row => row.id === "hy4")!, effort: "high" }, 10_000)).toBe("high");
  expect(at(of("claude-haiku-4-5-20251001", undefined), 100)).toBeUndefined();
  for (const model of rows) for (const effort of model.efforts) expect(laterAnswer({ model, effort }), `${model.id} ${effort}`).toBeLessThanOrEqual(leastAnswer({ model, effort }));
});

it("knows the chosen model by its name, its maker's name in front or a date behind, and no other", () => {
  for (const [reported, chosen] of [["hy4", "hy4"], ["tencent/hy4", "hy4"], ["Qwen/Qwen4-35B-A3B", "qwen/qwen4-35b-a3b"], ["qwen/qwen4-35b-a3b-20261203", "qwen/qwen4-35b-a3b"],
    ["qwen3-32b-04-28", "qwen/qwen3-32b"], ["deepseek/deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"], ["gpt-6-luna-2026-05-18", "gpt-6-luna"], ["gemini-3.8-flash-001", "gemini-3.8-flash"]] as const)
    expect(servedModel(reported, chosen), reported).toBe(true);
  for (const [reported, chosen] of [["gpt-6-luna-pro", "gpt-6-luna"], ["glm-5.3-fast", "glm-5.3"], ["glm-5.3", "glm-5.3-fast"], ["grok-4.7", "grok-4.3"], ["claude-opus-4-1", "claude-opus-4"], ["hy4-", "hy4"],
    ["", "hy4"], [undefined, "hy4"], [null, "hy4"], [["hy4"], "hy4"]] as const)
    expect(servedModel(reported, chosen), String(reported)).toBe(false);
});

it("keeps back the money for a last answer, for every model of Claude's and also over the step of a long price", () => {
  for (const model of reviewedModels.anthropic as readonly PaidModel[]) for (const effort of model.efforts.length ? model.efforts : [undefined])
    for (const input of [1_000, 60_000, 99_000, 101_000, 180_000]) for (const kept of [0, Math.floor(input * 0.8)]) for (const left of [0.02, 0.3, 1.71, 9].map(usd => usd * DOLLAR)) {
      const choice: PaidModelChoice = { model, ...(effort && { effort }) }, output = roomBeforeLast("claude-code", choice, input, left, kept);
      const costs = (room: number) => stepTicks("claude-code", model, input, room, kept) + callTicks("claude-code", model, input + Math.ceil(room * 1.1) + 2_048, 8_192);
      if (output < 0) { expect(costs(0)).toBeGreaterThan(left); continue; }
      expect(costs(output)).toBeLessThanOrEqual(left);
      if (output < model.output) expect(costs(output + 1)).toBeGreaterThan(left);
      // A conversation up to this long has room for a step, and a longer one has not.
      expect(output >= stepRoom(choice)).toBe(input <= longestTalk("claude-code", choice, left, kept));
    }
  // The end of what a model reads at once is not the end of the money. A provider's count stands for a tenth more.
  for (const model of reviewedModels.anthropic as readonly PaidModel[]) expect(longestTalk("claude-code", { model }, 100 * DOLLAR, 0)).toBeGreaterThan(model.context * 1.1);
});

it("counts what the provider's cache holds at its price, and everything else as new", () => {
  const opus = rows.find(row => row.id === "claude-opus-5-6")!;
  expect(stepTicks("claude-code", opus, 100_000, 1_000, 0)).toBe(callTicks("claude-code", opus, 100_000, 1_000));
  // 90,000 at 0.20 dollars a million, 10,000 at 5 and the answer at 20, with a tenth more.
  expect(stepTicks("claude-code", opus, 100_000, 1_000, 90_000) / DOLLAR).toBeCloseTo((0.018 + 0.05 + 0.02) * 1.1, 9);
  expect(stepTicks("claude-code", opus, 100_000, 0, 900_000)).toBeLessThan(callTicks("claude-code", opus, 100_000, 0) / 20);
});

it("tells an agent how much its job pays for reading", () => {
  const of = (id: string, effort?: PaidModelChoice["effort"]): PaidModelChoice => ({ model: rows.find(row => row.id === id)!, ...(effort && { effort }) });
  // A job of 3.00 USDC.
  expect(readingNote("claude-code", of("claude-opus-5-6", "max"), 171)).toBe("The job's money pays for about 190 KB of reading in all. List the files with their sizes first, and read the ones that matter.");
  expect(readingNote("claude-code", of("claude-opus-5-6", "medium"), 47)).toBe("The job's money pays for very little reading, so read only what it needs.");
  const amounts = [150, 171, 300, 500].map(cents => Number(/about (\d+) KB/.exec(readingNote("claude-code", of("claude-opus-5-6", "max"), cents))![1]));
  expect(amounts).toEqual([...new Set(amounts)].sort((a, b) => a - b));
  // Nobody has to hold back when half of what the model reads at once is paid for.
  expect(readingNote("claude-code", of("claude-opus-5-6", "max"), 2_000)).toBe("");
});
