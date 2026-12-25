import { describe, expect, it } from "vitest";
import { reviewedModels, startingModels, type PaidModelChoice } from "../../../../../shared/paidModels.js";
import { runCodex } from "../../testAgent.js";
import { planProvider, responsesProvider, type Script } from "../../testProviders.js";
import { checkCodexPlan, createCodexProxy, MODEL } from "./responses.js";

const signal = new AbortController().signal;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const KEY = "fake-openai-key-only-for-tests-0123456789";
const API = { url: "https://api.openai.com/v1/responses", counts: true, parallel: true };
const TOGETHER: Script = [["ls /work", "cat /work/brief.md"], ["echo hi > /work/outbox/note.txt"], "The note is in the outbox."];
const ONE_BY_ONE: Script = [["ls /work"], ["cat /work/brief.md"], ["echo hi > /work/outbox/note.txt"], "The note is in the outbox."];
const choices: PaidModelChoice[] = reviewedModels.openai.flatMap((model) => model.efforts.map((effort) => ({ model, effort })));
const named = choices.map((choice) => [choice.model.id, choice.effort!, choice] as const);
const catalog = { models: reviewedModels.openai.map((model) => ({ slug: model.id, visibility: "list", supported_reasoning_levels: model.efforts.map((effort) => ({ effort })) })) };

describe("a whole Codex job with the seller's model and effort", () => {
  it.each(named)("with an OpenAI key: %s, %s", async (_id, _effort, choice) => {
    const provider = responsesProvider("codex-api", choice.model, KEY, TOGETHER, API);
    const proxy = createCodexProxy("codex-api", KEY, 2_000, signal, provider.send, { choice });
    const run = await runCodex(proxy, "Write a note.");
    expect(provider.refusals).toEqual([]);
    expect(run).toMatchObject({ answer: "The note is in the outbox.", ran: ["ls /work", "cat /work/brief.md", "echo hi > /work/outbox/note.txt"], statuses: [200, 200, 200] });
    for (const inside of [KEY, "sealed-", "rs_", ...(choice.model.id.startsWith("gpt-5.4-mini") ? [] : [choice.model.id])]) expect(run.seen).not.toContain(inside);
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
  });

  it.each(named.filter(([id]) => id !== MODEL))("with a ChatGPT plan: %s, %s", async (id, _effort, choice) => {
    const provider = planProvider(choice.model, PLAN, ONE_BY_ONE, catalog);
    const proxy = createCodexProxy("codex-plan", PLAN, 2_000, signal, provider.send, { choice, model: id });
    const run = await runCodex(proxy, "Write a note.");
    expect(provider.refusals).toEqual([]);
    expect(run).toMatchObject({ answer: "The note is in the outbox.", ran: ["ls /work", "cat /work/brief.md", "echo hi > /work/outbox/note.txt"], statuses: [200, 200, 200, 200] });
    for (const inside of [PLAN, "acct-practice", "sealed-", "rs_", id]) expect(run.seen).not.toContain(inside);
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
  });

  it("checks a plan with the very request that a job sends", async () => {
    for (const choice of [startingModels["codex-plan"], choices.find(({ model, effort }) => model.id === "gpt-6.3-astra" && effort === "max")!]) {
      const provider = planProvider(choice.model, PLAN, ["ready"], catalog);
      await expect(checkCodexPlan(PLAN, signal, () => { throw new Error("refused"); }, provider.send, choice)).resolves.toBe(choice.model.id);
      expect(provider.refusals).toEqual([]);
    }
  });

  it("tells the room's Codex the weight of its own history, not of what the model thought", async () => {
    const choice = choices.find(({ model, effort }) => model.id === "gpt-6.2-sol" && effort === "high")!;
    const provider = responsesProvider("codex-api", choice.model, KEY, TOGETHER, API);
    const { seen } = await runCodex(createCodexProxy("codex-api", KEY, 2_000, signal, provider.send, { choice }), "Write a note.");
    const uses = seen.split("\n").filter((line) => line.includes('"response.completed"')).map((line) => JSON.parse(line.slice(6)).response.usage);
    expect(uses.map((usage) => usage.output_tokens)).toEqual([20, 20, 20]);
    for (const usage of uses) expect(usage.total_tokens).toBe(usage.input_tokens + 20);
  });

  it("hands a long answer to the room once, not four times over", async () => {
    const text = "A line of a long report.\n".repeat(8_000);
    const provider = responsesProvider("codex-api", choices[0]!.model, KEY, [text], API);
    const run = await runCodex(createCodexProxy("codex-api", KEY, 5_000, signal, provider.send, { choice: choices[0]! }), "Write a report.");
    expect(run.answer).toBe(text);
    expect(run.seen.length).toBeLessThan(text.length * 1.2);
  });

  it("refuses a model that is not in our table, and starts with its own when nobody chose", async () => {
    const strange = { model: { ...choices[0]!.model, id: "gpt-7" }, effort: "low" as const };
    const provider = responsesProvider("codex-api", strange.model, KEY, ["Hi."], API);
    const proxy = createCodexProxy("codex-api", KEY, 2_000, signal, provider.send, { choice: strange });
    expect((await runCodex(proxy, "Hi.")).statuses).toEqual([403]);
    expect(proxy.problem()).toBe("AgenC does not know the model chosen for the job");
    expect(provider.asked).toEqual([]);
    const start = responsesProvider("codex-api", startingModels["codex-api"].model, KEY, ["Hi."], API);
    expect((await runCodex(createCodexProxy("codex-api", KEY, 100, signal, start.send), "Hi.")).answer).toBe("Hi.");
  });
});
