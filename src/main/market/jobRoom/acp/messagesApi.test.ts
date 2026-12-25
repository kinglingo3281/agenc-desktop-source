import { expect, it } from "vitest";
import { claudeProvider, type Turn } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { reviewedModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { runAgent } from "../testAgent.js";
import { roomModelProxy } from "./proxy.js";

// Whole jobs with every model, slow answers, the key and the bill are in choice.test.ts. Here is what only Claude does.
const key = "sk-ant-api03-" + "fake-pi-room-credential-from-test-only";
const opusHigh: PaidModelChoice = { model: reviewedModels.anthropic.find(row => row.id === "claude-opus-5-6")!, effort: "high" };
function piJob(turns: (call: number) => Turn, cents = 1500) {
  const provider = claudeProvider((_asked, call) => turns(call), { key });
  const proxy = roomModelProxy("pi-anthropic", key, cents, new AbortController().signal, provider.send, { choice: opusHigh });
  return { provider, proxy, run: () => runAgent("pi-anthropic", proxy, "Review this code.") };
}

it("sends Claude's thinking back whole over five tool turns, with its own commands and what each of them printed", async () => {
  const { provider, proxy, run } = piJob(n => n <= 5 ? { thinks: [6_000, 900], text: n === 2 ? "Second." : undefined, calls: n === 3 ? [{ command: "step 3" }, { command: "step 3b" }] : [{ command: "step " + n }] } : { thinks: [500], text: "The review." });
  expect(await run()).toMatchObject({ answer: "The review.", ran: ["step 1", "step 2", "step 3", "step 3b", "step 4", "step 5"] });
  expect(proxy.finished()).toBe(true);
  expect(provider.refusals).toEqual([]);
  expect(provider.paid.map(p => p.thinking)).toEqual([0, 2, 4, 6, 8, 10]);
  const { asked, usage } = provider.paid.at(-1)!;
  expect(asked).toMatchObject({ model: "claude-opus-5-6", thinking: { type: "adaptive" }, output_config: { effort: "high" }, system: [{ type: "text", text: "You work in a room." }] });
  expect(asked.tools).toEqual([{ name: "room_bash", description: "Run one foreground shell command inside the job room.", input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false } }]);
  // The two results of one answer are in one message, and nothing of the room's tickets is in any.
  expect(asked.messages.filter(m => m.role === "user").map(m => m.content.filter(b => b.type === "tool_result").length)).toEqual([0, 1, 1, 2, 1, 1]);
  expect(JSON.stringify(asked.messages)).not.toContain("/agent/tool.py");
  expect(Number(usage.cache_read_input_tokens)).toBeGreaterThan(25_000);
});

it("asks once more after an answer nobody can see, and says why another one is none", async () => {
  const empty = piJob(n => n === 1 ? { calls: [{ command: "ls" }] } : n === 2 ? { thinks: [400] } : { text: "Here it is." });
  expect((await empty.run()).answer).toBe("Here it is.");
  expect(empty.provider.calls).toBe(3);
  for (const [said, why] of [[{ stop: "refusal" }, "Anthropic declined this job"], [{ text: "Half", stop: "max_tokens" }, "Anthropic's answer reached its limit"],
    [{ status: 404, type: "not_found_error" }, "this login cannot use Claude Opus 5.6"], [{ thinks: [400] }, "Anthropic's answer held nothing the room can use"]] as const) {
    const { proxy, run } = piJob(() => said);
    expect(await run()).toMatchObject({ answer: null, statuses: [502] });
    expect(proxy.problem()).toBe(why);
    expect(proxy.finished()).toBe(false);
  }
});

it("asks nothing without the money for the least answer, and marks a refused key", async () => {
  const poor = piJob(() => ({ text: "Done." }), 30);
  expect((await poor.run()).answer).toBeNull();
  expect(poor.provider.calls).toBe(0);
  const gone = piJob(() => ({ status: 401, type: "authentication_error" }));
  expect((await gone.run()).answer).toBeNull();
  expect(gone.proxy.loginRefused()).toBe(true);
  expect(gone.proxy.costUsd()).toBe(0);
});

it("goes on from a long thought for Pi, which would take a cut answer for the end of its job", async () => {
  const provider = claudeProvider(asked => asked.tool_choice ? { thinks: [1_000], text: "The review." } : { thinks: [500_000] }, { key });
  const proxy = roomModelProxy("pi-anthropic", key, 90, new AbortController().signal, provider.send, { choice: opusHigh });
  expect(await runAgent("pi-anthropic", proxy, "Review this code.")).toMatchObject({ answer: "The review.", statuses: [200] });
  expect(proxy.finished()).toBe(true);
  expect(provider.refusals).toEqual([]);
  expect(proxy.costUsd()).toBeLessThanOrEqual(0.9);
});

it("tells a model at OpenCode in words that no command can follow, because its address may not know how to forbid one", async () => {
  const model = { id: "claude-opus-5-6", name: "Claude Opus 5.6", context: 1_000_000, output: 128_000, rates: opusHigh.model.rates, efforts: ["low", "high"], api: "messages" } as PaidModelChoice["model"];
  let heard = false;
  const provider = claudeProvider(asked => {
    heard ||= JSON.stringify(asked.messages.at(-1)).includes("the job's money pays for no more commands");
    return heard ? { thinks: [200], text: "The review." } : { thinks: [3_000], calls: [{ command: "cat src/file.ts" }] };
  }, { key, url: "https://opencode.ai/inference/anthropic/v1/messages" });
  const proxy = roomModelProxy("opencode", key, 150, new AbortController().signal, provider.send, { choice: { model, effort: "high" } });
  expect(await runAgent("opencode", proxy, "Review this code.", () => "const total = 1;\n".repeat(600))).toMatchObject({ answer: "The review." });
  expect(heard).toBe(true);
  expect(provider.refusals).toEqual([]);
  expect(provider.paid.length).toBeGreaterThan(3);
  expect(provider.paid.some(({ asked }) => "tool_choice" in asked)).toBe(false);
  expect(proxy.costUsd()).toBeLessThanOrEqual(1.5);
});
