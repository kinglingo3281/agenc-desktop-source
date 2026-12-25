// The model and the effort of the paid jobs that AgenC does itself: only an effort that the model has, with the longest
// answer and the least pay that go with it, and the same in the job as in Settings.
import { describe, expect, it } from "vitest";
import type { PaidEffort } from "../../shared/paidModels.js";
import { coreJobModel, coreJobSetting, coreModelName } from "./coreJobEffort.js";
import { paidJobModelLine } from "./paidJobModel.js";

const opus = { provider: "anthropic", model: "claude-opus-5-6" };

describe("AgenC's own paid jobs", () => {
  it("run at the chosen effort, with the model's longest answer and the least a job has to pay for it", () => {
    // 16 KiB in at $5 and 65,536 tokens out at $20 for a million.
    expect(coreJobModel(opus, "max")).toEqual({ ...opus, effort: "max", output: 128_000, leastCents: 140 });
    expect(coreJobModel(opus, "low")).toMatchObject({ effort: "low", leastCents: 25 });
    expect(coreJobModel({ provider: "grok", model: "grok-4.7" }, "xhigh")).toMatchObject({ effort: "xhigh", leastCents: 23 });
    expect(coreJobModel({ provider: "deepseek", model: "deepseek-flash" }, "max")).toMatchObject({ effort: "max", leastCents: 9 });
    // A model whose price stands nowhere in the app: Core says at the first call what it costs.
    expect(coreJobModel({ provider: "anthropic", model: "claude-opus-5-5" }, "max")).toEqual({ provider: "anthropic", model: "claude-opus-5-5", effort: "max", output: 128_000 });
  });

  it("run at the model's own effort where none is chosen, or none that the model has", () => {
    expect(coreJobModel(opus, undefined)).toEqual({ ...opus, output: 128_000 });
    for (const [provider, model, chosen] of [["grok", "grok-4.7", "max"], ["deepseek", "deepseek-flash", "medium"], ["groq", "llama-3.1-8b-instant", "high"]] as const)
      expect(coreJobModel({ provider, model }, chosen), model).toEqual(coreJobModel({ provider, model }, undefined));
    expect(coreJobModel({ provider: "openrouter", model: "somebody/unknown" }, "high")).toEqual({ provider: "openrouter", model: "somebody/unknown" });
  });

  it("run a round for the buyer's changes at the most effort that its money holds", () => {
    // A job of $3 at max effort: $1.80 for the first round, 60 cents for each of two rounds of changes.
    expect([180, 140, 139, 60, 30, 25, 3].map(cents => coreJobModel(opus, "max", cents).effort)).toEqual(["max", "max", "xhigh", "high", "low", "low", "low"]);
    // Never more than what was chosen, and a model whose price nobody knows keeps it.
    expect(coreJobModel(opus, "low", 1_500).effort).toBe("low");
    expect(coreJobModel({ provider: "anthropic", model: "claude-opus-5-5" }, "max", 3).effort).toBe("max");
  });

  it("have a name for the model where Settings names none, so that an effort can be chosen for it", () => {
    const unnamed = { provider: "anthropic", model: null };
    expect(coreModelName(unnamed)).toBe("claude-opus-5-5");
    expect(coreModelName(opus)).toBe("claude-opus-5-6");
    expect(coreModelName({ provider: "somebody", model: null })).toBeNull();
    expect(coreJobModel(unnamed, "high")).toMatchObject({ model: "claude-opus-5-5", effort: "high" });
    expect(coreJobModel(unnamed, undefined)).toEqual({ ...unnamed, output: 128_000 });
  });

  it("are shown in Settings with the least that the room's check tells the wallet, where it tells one", () => {
    expect(coreJobSetting(opus, "max")).toEqual({ ...opus, effort: "max", leastCents: 140 });
    expect(coreJobSetting(opus, undefined)).toEqual(opus);
    expect(coreJobSetting(opus, null)).toEqual({ ...opus, effort: null });
    // No effort of this model, no known price, no model named.
    expect(coreJobSetting({ provider: "grok", model: "grok-4.7" }, "max")).toEqual({ provider: "grok", model: "grok-4.7", effort: "max" });
    expect(coreJobSetting({ provider: "anthropic", model: null }, "max")).toEqual({ provider: "anthropic", model: "claude-opus-5-5", effort: "max" });
  });

  it("say in Settings the effort that they run at", () => {
    const line = (job: { provider: string; model: string | null }, chosen?: PaidEffort) => paidJobModelLine(job, coreJobModel(job, chosen).effort);
    expect(line(opus, "max")).toBe("Paid jobs run on your Anthropic API key, model claude opus 5 6, max effort.");
    expect(line({ provider: "anthropic", model: null }, "max")).toBe("Paid jobs run on your Anthropic API key, with its default model, max effort.");
    expect(line({ provider: "grok", model: "grok-4.7" }, "max")).toBe("Paid jobs run on your xAI Grok API key, model grok 4.7.");
  });
});
