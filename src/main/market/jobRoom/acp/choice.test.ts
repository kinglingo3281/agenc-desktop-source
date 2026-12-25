import { describe, expect, it, vi } from "vitest";
import { callTicks, leastAnswer, reviewedModels, startingModels, TICKS_PER_DOLLAR, type PaidModel, type PaidModelChoice } from "../../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { chatProvider, events, geminiProvider, messagesProvider, responsesProvider, type Script, type StandIn } from "../testProviders.js";
import { runAgent } from "../testAgent.js";
import { encodeHermesCredential } from "./hermesJob.js";
import { roomProfile } from "./profiles.js";
import { patienceMs, roomModelProxy } from "./proxy.js";

const KEY = "fake-login-only-for-tests-0123456789";
const CLAUDE_KEY = "sk-ant-api03-" + KEY;
const SCRIPT: Script = [["ls /work", "cat /work/brief.md"], ["mkdir -p /work/outbox && echo hi > /work/outbox/note.txt"], "The note is in the outbox."];
const ONE_BY_ONE: Script = [["ls /work"], ["cat /work/brief.md"], ["echo hi > /work/outbox/note.txt"], "The note is in the outbox."];
const COMMANDS = ["ls /work", "cat /work/brief.md"];
const signal = new AbortController().signal;
const usd = (rates: [number, number, number, number]) => ({ input: rates[0] * 1e4, cached: rates[1] * 1e4, write: rates[2] * 1e4, output: rates[3] * 1e4 });
const listed = (id: string, efforts: PaidModel["efforts"], more: Partial<PaidModel> = {}): PaidModel =>
  ({ id, name: id, context: 1_000_000, output: 131_072, rates: usd([1.4, 0.26, 1.4, 4.4]), efforts, api: "chat", ...more });

const vertex = "vertex." + Buffer.from(JSON.stringify({ project: "test-project", access: KEY, expires: Date.now() + 3_600_000 })).toString("base64url");
const onDeepSeek = encodeHermesCredential("deepseek", "deepseek-v4-pro", KEY)!;
/** Every agent of this proxy with every model and effort of our own table, and models as OpenCode and Nous list them. */
const cases: { id: ModelRoomAgent; choice: PaidModelChoice; credential?: string; stand: () => StandIn }[] = [];
const each = (id: ModelRoomAgent, models: readonly PaidModel[], provider: (model: PaidModel) => StandIn, credential?: string) => {
  for (const model of models) for (const effort of model.efforts.length ? model.efforts : [undefined])
    cases.push({ id, choice: { model, ...(effort && { effort }) }, stand: () => provider(model), ...(credential && { credential }) });
};
each("grok", reviewedModels.xai, model => chatProvider("grok", model, KEY, SCRIPT, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" }));
each("dsh", reviewedModels.deepseek, model => chatProvider("dsh", model, KEY, SCRIPT, { url: "https://api.deepseek.com/v1/chat/completions", reasoning: "reasoning_content", tool: roomProfile("dsh").tool }));
each("hermes", [reviewedModels.deepseek[0]], model => chatProvider("hermes", model, KEY, SCRIPT, { url: "https://api.deepseek.com/v1/chat/completions", reasoning: "reasoning_content", tool: "terminal" }), onDeepSeek);
for (const [id, go] of [["opencode", false], ["opencode-go", true], ["pi-opencode", false], ["pi-opencode-go", true]] as const) {
  const url = `https://opencode.ai/inference/${go ? "go/" : ""}openai/v1/`;
  each(id, [listed("glm-5.4", ["low", "high", "max"]), listed("hy4", ["none", "high"]), listed("mimo-v2.6-pro", [])],
    model => chatProvider(id, model, KEY, SCRIPT, { url: url + "chat/completions", reasoning: "reasoning_content", tool: roomProfile(id).tool, session: go }));
  each(id, [listed("gpt-6-luna", ["none", "low", "max"], { api: "responses" })], model => responsesProvider(id, model, KEY, ONE_BY_ONE, { url: url + "responses", counts: false }));
  each(id, [listed("qwen3.8-max", ["none"], { api: "messages" }), listed("claude-opus-5-6", ["low", "max"], { api: "messages", output: 128_000 })],
    model => messagesProvider(id, model, KEY, SCRIPT, { url: url.replace("/openai/", "/anthropic/") + "messages", session: go }));
}
each("hermes", [listed("qwen/qwen4-35b-a3b", ["none"]), listed("mistralai/codestral-2508", [])],
  model => chatProvider("hermes", model, KEY, SCRIPT, { url: "https://inference-api.nousresearch.com/v1/chat/completions", tool: "terminal", thinksWithout: false }));
each("antigravity", reviewedModels.gemini, model => geminiProvider("antigravity", model, KEY, SCRIPT, "https://generativelanguage.googleapis.com/v1beta/models/" + model.id));
each("antigravity-business", reviewedModels.gemini, model => geminiProvider("antigravity-business", model, KEY, SCRIPT,
  "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/" + model.id), vertex);
each("pi-anthropic", reviewedModels.anthropic, model => messagesProvider("pi-anthropic", model, CLAUDE_KEY, SCRIPT, { url: "https://api.anthropic.com/v1/messages" }), CLAUDE_KEY);
each("pi-openai", reviewedModels.openai, model => responsesProvider("pi-openai", model, KEY, ONE_BY_ONE, { url: "https://api.openai.com/v1/responses", counts: true }));

describe("a whole job with the seller's model and effort", () => {
  it.each(cases.map(row => [row.id, row.choice.model.id, row.choice.effort ?? "no effort", row] as const))("%s, %s, %s", async (id, _model, _effort, { choice, credential, stand }) => {
    const provider = stand(), spent: (number | null)[] = [];
    const proxy = roomModelProxy(id, credential ?? KEY, 2_000, signal, provider.send, { choice, recordUsage: v => spent.push(v) });
    const run = await runAgent(id, proxy, "Write a note.");
    expect(provider.refusals).toEqual([]);
    expect(proxy.problem()).toBeNull();
    expect(run.answer).toBe("The note is in the outbox.");
    expect(run.ran.slice(0, 2)).toEqual(COMMANDS);
    expect(run.ran).toHaveLength(3);
    // Neither the key, nor a command, nor a thought, nor the model's name went into the room.
    for (const inside of [KEY, "/work/brief.md", "thinking", "sealed-", "sig-"]) expect(run.seen).not.toContain(inside);
    if (choice.model.id !== roomProfile(id).guest) expect(run.seen).not.toContain(choice.model.id);
    expect(proxy.finished()).toBe(true);
    expect(proxy.matchesAnswer(run.answer!)).toBe(true);
    // The job's own count is what the provider bills, to the last tick.
    expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
    expect(spent.at(-1)).toBeCloseTo(provider.billed(), 9);
  });
  it("covers every agent whose model this proxy asks", () => {
    expect([...new Set(cases.map(row => row.id))].sort()).toEqual(["antigravity", "antigravity-business", "dsh", "grok", "hermes", "opencode", "opencode-go", "pi-anthropic", "pi-openai", "pi-opencode", "pi-opencode-go"]);
  });
});

/** A provider whose every answer takes until the room has run the command that passes its time `times` times. */
function slow(provider: StandIn, times: number) {
  let runs = 0, go = () => {};
  return {
    send: (async (url, init) => {
      const response = await provider.send(url, init);
      // A free count of a request is no answer.
      if (!/(?::countTokens|\/input_tokens|\/count_tokens)$/.test(String(url))) await new Promise<void>(resolve => { runs = 0; go = resolve; });
      return response;
    }) as typeof fetch,
    run: (command: string) => {
      if (command === "true" && ++runs === times) go();
      return command === "true" ? "" : "ok";
    },
  };
}
describe("a model that thinks longer than the room's agent waits for it", () => {
  // Each agent with its first model and its last, which speaks another API for some.
  const some = cases.filter(({ id }, i) => cases[i - 1]?.id !== id || cases[i + 1]?.id !== id);
  it.each(some.map(row => [row.id, row.choice.model.id, row] as const))("%s, %s, goes on, and the provider hears of nothing", async (id, _model, { choice, credential, stand }) => {
    const provider = stand();
    const { send, run } = slow(provider, 3);
    const proxy = roomModelProxy(id, credential ?? KEY, 2_000, signal, send, { choice, patienceMs: 1 });
    const { answer, ran } = await runAgent(id, proxy, "Write a note.", run);
    expect(provider.refusals).toEqual([]);
    expect(answer).toBe("The note is in the outbox.");
    // The model's own commands in their order, and each answer was waited for.
    expect(ran.filter(command => command !== "true").slice(0, 2)).toEqual(COMMANDS);
    expect(ran.filter(command => command !== "true")).toHaveLength(3);
    expect(ran.filter(command => command === "true").length).toBeGreaterThanOrEqual(3 * provider.asked.length);
    // Not a word of the waiting in what the provider got.
    expect(JSON.stringify(provider.asked.map(({ body }) => body))).not.toContain('"true');
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
  });

  it("keeps no agent waiting as long as its program would", async () => {
    const later = vi.spyOn(globalThis, "setTimeout");
    try {
      for (const { id, choice, credential } of some) {
        // OpenCode, Pi and DeepSeek Harness hang up after 300 seconds. Of the others nobody knows, so it is less than two minutes.
        expect(patienceMs(id), id).toBeLessThan(["grok", "hermes", "antigravity", "antigravity-business"].includes(id) ? 120_000 : 300_000);
        const stop = new AbortController();
        void runAgent(id, roomModelProxy(id, credential ?? KEY, 2_000, stop.signal, (() => new Promise(() => {})) as unknown as typeof fetch, { choice }), "Hi.");
        expect(later, id).toHaveBeenLastCalledWith(expect.any(Function), patienceMs(id));
        clearTimeout(later.mock.results.at(-1)!.value);
        stop.abort();
      }
    } finally { later.mockRestore(); }
  });

  it("ends the job with the reason when the call fails meanwhile", async () => {
    const { choice } = some.find(row => row.id === "opencode")!;
    let fail = () => {};
    const send = (() => new Promise((_, reject) => { fail = () => reject(new TypeError("fetch failed")); })) as unknown as typeof fetch;
    const spent = vi.fn();
    const proxy = roomModelProxy("opencode", KEY, 500, signal, send, { choice, patienceMs: 1, recordUsage: spent });
    const { ran, statuses, answer } = await runAgent("opencode", proxy, "Hi.", () => (fail(), ""));
    expect({ ran, statuses, answer }).toEqual({ ran: ["true"], statuses: [200, 502], answer: null });
    expect(proxy.problem()).toBe("OpenCode could not be reached");
    expect(proxy.finished()).toBe(false);
    // Nobody knows what that call did cost.
    expect(spent).toHaveBeenLastCalledWith(null);
  });
});

describe("the call and its answer", () => {
  const glm = listed("glm-5.4", ["low", "high", "max"]);
  const url = "https://opencode.ai/inference/openai/v1/chat/completions";
  const opencode = (script: Script, options: Partial<Parameters<typeof chatProvider>[4]> = {}) => chatProvider("opencode", glm, KEY, script, { url, reasoning: "reasoning_content", tool: "bash", ...options });
  const proxyFor = (send: typeof fetch, cents = 500, more: object = {}) => roomModelProxy("opencode", KEY, cents, signal, send, { choice: { model: glm, effort: "max" }, ...more });

  it("asks for as long an answer as the job's money pays for, and at least for what the effort needs", async () => {
    const run = async (cents: number) => {
      const provider = opencode(["Done."]);
      const { answer } = await runAgent("opencode", proxyFor(provider.send, cents), "Hi.");
      return { answer, limit: provider.asked[0]?.body.max_tokens as number | undefined };
    };
    expect((await run(5_000)).limit).toBe(glm.output);
    const some = await run(40);
    expect(some.limit).toBeGreaterThanOrEqual(leastAnswer({ model: glm, effort: "max" }));
    expect(some.limit).toBeLessThan(glm.output);
    expect(callTicks("opencode", glm, 0, some.limit!)).toBeLessThanOrEqual(0.4 * TICKS_PER_DOLLAR);
    // The least answer at max effort is 65,536 tokens, 28.8 cents. Nothing is asked for less.
    expect(await run(28)).toEqual({ answer: null, limit: undefined });
  });

  /** Each answer has 45,000 tokens, 0.20 dollars, or as many as it may have. */
  const dear = (provider: ReturnType<typeof opencode>): typeof fetch => async (input, init) => {
    const response = await provider.send(input, init), tokens = Math.min(45_000, (JSON.parse(String(init!.body)) as { max_tokens: number }).max_tokens);
    return new Response((await response.text()).replace(/"usage":\{.*?\},"id|"usage":\{[^\n]*\}\}/, `"usage":{"prompt_tokens":10,"completion_tokens":${tokens},"total_tokens":${tokens + 10}}}`), response);
  };
  it("goes on at less effort when the money no longer holds a later answer at the chosen one", async () => {
    const provider = opencode([["one"], ["two"], "Done."]), lines: string[] = [];
    // The first answer at max effort needs 0.29 dollars, a later one half of that, one at high effort 0.07.
    const proxy = proxyFor(dear(provider), 53, { log: (line: string) => lines.push(line) });
    expect(await runAgent("opencode", proxy, "Hi.")).toMatchObject({ answer: "Done.", ran: ["one", "two"], statuses: [200, 200, 200] });
    expect(provider.asked.map(({ body }) => body.reasoning_effort)).toEqual(["max", "max", "high"]);
    expect(provider.asked.at(-1)!.body.max_tokens).toBeGreaterThanOrEqual(16_384);
    expect(lines).toEqual(["the job's money no longer holds an answer at max effort, so it goes on at high effort"]);
    expect(proxy.finished()).toBe(true);
  });

  it("ends the job when the money is used up, and says so", async () => {
    const provider = opencode([["one"], ["two"], "Never."]);
    const spent: (number | null)[] = [];
    const proxy = proxyFor(dear(provider), 43, { recordUsage: (v: number | null) => spent.push(v) });
    expect(await runAgent("opencode", proxy, "Hi.")).toMatchObject({ answer: null, ran: ["one", "two"], statuses: [200, 200, 502] });
    expect(proxy.problem()).toBe("the next model call does not fit the job's allowance");
    expect(proxy.costUsd()).toBeCloseTo(2 * (45_000 * 4.4e-6 + 10 * 1.4e-6), 9);
    expect(spent).toEqual([null, proxy.costUsd() / 2, null, proxy.costUsd()]);
    expect(proxy.finished()).toBe(false);
  });

  it("takes an answer only from the chosen model", async () => {
    for (const [named, taken] of [["glm-5.4", true], ["z-ai/glm-5.4-20261201", true], ["glm-5.4-fast", false], ["", false]] as const) {
      const provider = opencode(["Done."], { named }), proxy = proxyFor(provider.send);
      expect((await runAgent("opencode", proxy, "Hi.")).answer, named).toBe(taken ? "Done." : null);
      expect(proxy.problem()).toBe(taken ? null : "OpenCode's answer came from another model");
      expect(proxy.finished()).toBe(taken);
    }
    // One piece from another model in the middle.
    const mixed = async () => events([{ model: "glm-5.4", choices: [{ index: 0, delta: { content: "Do" } }] }, { model: "other", choices: [{ index: 0, delta: { content: "ne." }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]);
    expect((await runAgent("opencode", proxyFor(mixed as typeof fetch), "Hi.")).answer).toBeNull();
  });

  it("keeps the whole reservation for a call whose use nobody knows, and says what went wrong", async () => {
    const piece = (delta: object, more: object = {}) => ({ model: "glm-5.4", choices: [{ index: 0, delta, ...more }] });
    const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
    const cases: [string, () => Response | Promise<Response>, string, unknown][] = [
      ["no use", () => events([piece({ content: "Hi." }, { finish_reason: "stop" })]), "OpenCode's answer could not be read to its end", null],
      ["use that does not add up", () => events([{ ...piece({ content: "Hi." }, { finish_reason: "stop" }), usage: { ...usage, total_tokens: 900 } }]), "OpenCode's answer could not be read to its end", null],
      ["an error in the middle", () => events([piece({ content: "Hi" }), { error: { message: KEY } }]), "OpenCode's answer could not be read to its end", null],
      // It may have been the longest answer that the call paid for.
      ["a cut in the middle", () => events([piece({ content: "Hi" })], false), "OpenCode's answer could not be read to its end", (2_526 * 1.4 + 131_072 * 4.4) / 1e6],
      ["cut short", () => events([{ ...piece({ content: "Hi" }, { finish_reason: "length" }), usage }]), "OpenCode's answer was cut short or held something the room does not take", (5 * 1.4 + 5 * 4.4) / 1e6],
      ["only thoughts", () => events([{ ...piece({ reasoning_content: "Hm." }, { finish_reason: "stop" }), usage }]), "OpenCode's answer held nothing the room can use", (5 * 1.4 + 5 * 4.4) / 1e6],
      ["a refusal", () => Response.json({ error: { type: "invalid_request_error", code: KEY, message: KEY } }, { status: 400 }), "OpenCode answered 400 invalid_request_error", null],
      ["no answer", () => Promise.reject(new TypeError("fetch failed")), "OpenCode could not be reached", null],
    ];
    for (const [name, answer, why, cost] of cases) {
      const spent = vi.fn(), tokens = vi.fn();
      const proxy = proxyFor((async () => answer()) as typeof fetch, 500, { recordUsage: spent, meter: { tokens: 0, calls: 0, record: tokens } });
      const run = await runAgent("opencode", proxy, "Hi.");
      expect(run.statuses, name).toEqual([502]);
      expect(run.seen).not.toContain(KEY);
      expect(proxy.problem(), name).toBe(why);
      if (cost === null) expect(spent, name).toHaveBeenLastCalledWith(null);
      else expect(spent.mock.lastCall![0], name).toBeCloseTo(cost as number, 12);
      expect(proxy.finished()).toBe(false);
    }
  });

  it("lets the model hear only of the commands that were run when the room goes another way", async () => {
    const bodies: any[] = [];
    const call = (id: string, command: string) => ({ index: 0, id, type: "function", function: { name: "bash", arguments: JSON.stringify({ command }) } });
    const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
    const proxy = proxyFor((async (_url, init) => {
      bodies.push(JSON.parse(String(init!.body)));
      return events([{ model: "glm-5.4", choices: [{ index: 0, delta: bodies.length > 1 ? { content: "Done." }
        : { content: null, reasoning_content: "Three at once.", tool_calls: [call("a", "one"), { ...call("b", "two"), index: 1 }, { ...call("c", "three"), index: 2 }] }, finish_reason: bodies.length > 1 ? "stop" : "tool_calls" }] }, { model: "glm-5.4", choices: [], usage }]);
    }) as typeof fetch);
    const ask = (messages: unknown[]) => proxy.request({ method: "POST", host: "127.0.0.1:18321", path: "/v1/chat/completions", authorization: "Bearer room-placeholder",
      body: { model: roomProfile("opencode").guest, messages, tools: [{ type: "function", function: { name: "bash" } }] } });
    const messages: any[] = [{ role: "user", content: "Go." }];
    const next = async (content: string) => {
      const reply = JSON.parse((await ask(messages)).body).choices[0].message;
      const [{ id, function: f }] = reply.tool_calls;
      expect(proxy.takeCommand(id, JSON.parse(f.arguments).command, 1_000)).toBe(true);
      messages.push(reply, { role: "tool", tool_call_id: id, content });
      return proxy.releaseCommand()!.command;
    };
    expect([await next("1"), await next("2")]).toEqual(["one", "two"]);
    expect(bodies).toHaveLength(1);
    messages.push({ role: "user", content: "Stop there." });
    expect((await ask(messages)).status).toBe(200);
    expect(bodies[1].messages).toEqual([
      { role: "user", content: "Go." },
      { role: "assistant", content: "", reasoning_content: "Three at once.", tool_calls: [
        { id: "a", type: "function", function: { name: "bash", arguments: '{"command":"one"}' } }, { id: "b", type: "function", function: { name: "bash", arguments: '{"command":"two"}' } }] },
      { role: "tool", tool_call_id: "a", content: "1" }, { role: "tool", tool_call_id: "b", content: "2" },
      { role: "user", content: "Stop there." },
    ]);
  });

  it("lets Pi's model read what a command printed that ended with an error", async () => {
    for (const [id, tail] of [["pi-opencode", / \|\| echo "Exit code \$\?"$/], ["opencode", /tool\.py [0-9a-f]{32}$/]] as const) {
      const provider = chatProvider(id, glm, KEY, [["npm test"], "One test fails."], { url, reasoning: "reasoning_content", tool: roomProfile(id).tool });
      const { seen, answer } = await runAgent(id, roomModelProxy(id, KEY, 500, signal, provider.send, { choice: { model: glm, effort: "max" } }), "Test it.");
      expect(answer).toBe("One test fails.");
      const [call] = JSON.parse(seen.split("\n").find(line => line.includes("tool_calls"))!.slice(6)).choices[0].delta.tool_calls;
      expect(JSON.parse(call.function.arguments).command).toMatch(tail);
    }
  });

  it("reads an answer that came whole as it reads one that came in pieces", async () => {
    const whole = async () => Response.json({ model: "glm-5.4", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Done.", reasoning_content: "Hm." } }],
      usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, completion_tokens_details: { reasoning_tokens: 3 } } });
    expect((await runAgent("opencode", proxyFor(whole as typeof fetch), "Hi.")).answer).toBe("Done.");
  });

  it("starts with the agent's own model when nobody chose", async () => {
    const { model, effort } = startingModels.opencode;
    const provider = chatProvider("opencode", model, KEY, ["Done."], { url, reasoning: "reasoning_content", tool: "bash" });
    expect((await runAgent("opencode", roomModelProxy("opencode", KEY, 500, signal, provider.send), "Hi.")).answer).toBe("Done.");
    expect(provider.asked[0]!.body).toMatchObject({ model: model.id, reasoning_effort: effort });
  });
});

describe("a command that is longer than the rooms run", () => {
  const page = "cat > /work/outbox/page.html <<'END'\n" + "<p>One more line of the page.</p>\n".repeat(1_100) + "END";
  const script: Script = [[page], ["ls /work/outbox"], "The page is in the outbox."];
  const { xai: [grok], deepseek: [deepseek], gemini: [gemini], anthropic: [, opus], openai: [, sol] } = reviewedModels;
  const rows: [ModelRoomAgent, PaidModel, string, StandIn][] = [
    ["grok", grok, KEY, chatProvider("grok", grok, KEY, script, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" })],
    ["dsh", deepseek, KEY, chatProvider("dsh", deepseek, KEY, script, { url: "https://api.deepseek.com/v1/chat/completions", reasoning: "reasoning_content", tool: roomProfile("dsh").tool })],
    ["antigravity", gemini, KEY, geminiProvider("antigravity", gemini, KEY, script, "https://generativelanguage.googleapis.com/v1beta/models/" + gemini.id)],
    ["pi-anthropic", opus, CLAUDE_KEY, messagesProvider("pi-anthropic", opus, CLAUDE_KEY, script, { url: "https://api.anthropic.com/v1/messages" })],
    ["pi-openai", sol, KEY, responsesProvider("pi-openai", sol, KEY, script, { url: "https://api.openai.com/v1/responses", counts: true })],
  ];
  it.each(rows)("is not run for %s, and the model hears why and goes on", async (id, model, credential, provider) => {
    const proxy = roomModelProxy(id, credential, 2_000, signal, provider.send, { choice: { model, effort: "high" } });
    const run = await runAgent(id, proxy, "Write a page.");
    expect(proxy.problem()).toBeNull();
    expect(run.answer).toBe("The page is in the outbox.");
    expect(run.ran).toEqual([expect.stringContaining("not run: it is longer than 32 KB"), "ls /work/outbox"]);
    // The model's own turn went back to it as it was.
    expect(provider.refusals).toEqual([]);
    expect(JSON.stringify(provider.asked[1]!.body)).toContain("One more line of the page.");
    expect(proxy.finished()).toBe(true);
  });
});
