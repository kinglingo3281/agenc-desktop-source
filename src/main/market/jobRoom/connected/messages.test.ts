import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callTicks, leastAnswer, leastCents, reviewedModels, startingModels, TICKS_PER_DOLLAR, usedTicks, type PaidEffort, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { claudeProvider, type Asked as Asking, type Said, type Turn } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { claudeRoom, GUEST_MODEL } from "../../../../../tests/fixtures/room-agent/claude-room.js";
import { countedUsage } from "./messages.js";
import { checkClaudeLogin, createProviderProxy, MODEL } from "./provider.js";

vi.mock("node:timers/promises", async original => {
  const timers = await original<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});
const login = "fake-host-only-claude-login";
const pick = (id: string, effort?: PaidEffort): PaidModelChoice => {
  const model = reviewedModels.anthropic.find(row => row.id === id)!;
  return { model, ...(effort && { effort }) };
};
const opusMax = pick("claude-opus-5-6", "max");
type Limits = NonNullable<Parameters<typeof createProviderProxy>[4]>;
const LAST = "the job's money pays for no more commands";
/** `told`: whether AgenC says with this request that the job is nearly over. `effort`: what it asks for. */
function job(turns: readonly Turn[] | ((call: number, told: boolean, effort: string, asked: Asking) => Turn), { cents = 1500, prompt = "Review this code.", ...limits }: Limits & { cents?: number; prompt?: string } = {}, options: Parameters<typeof claudeProvider>[1] = {}) {
  const stop = new AbortController(), costs: (number | null)[] = [], counts: [number, number][] = [];
  const provider = claudeProvider((asked, call) => typeof turns === "function" ? turns(call, ["little time or money left", LAST].some(words => JSON.stringify(asked.messages.at(-1)).includes(words)), String(asked.output_config?.effort), asked)
    : turns[call - 1] ?? { text: "No more turns." }, { login, ...options });
  const proxy = createProviderProxy(login, cents, stop.signal, provider.send, { choice: opusMax, firstPrompt: prompt, recordUsage: cost => costs.push(cost),
    meter: { tokens: 0, calls: 0, record: (tokens, calls) => counts.push([tokens, calls]) }, ...limits });
  return { provider, proxy, stop, costs, counts, room: claudeRoom(proxy, prompt, limits.large ? { model: (limits.choice ?? opusMax).model.id } : {}) };
}
const sentTexts = (asked: { messages: { content: Record<string, unknown>[] }[] }) => asked.messages.flatMap(m => m.content).map(b => String(b.text ?? ""));
/** The room's own loop: ask, run the tools, until an answer without a call. */
async function work({ room }: Pick<ReturnType<typeof job>, "room">, most = 20) {
  for (let i = 0; i < most; i++) {
    const answer = await room.ask();
    if (answer.status !== 200) return answer;
    room.take(answer);
    if (answer.stop === "end_turn" && answer.content.length > 0) return answer;
  }
  throw new Error("The job did not end.");
}
afterEach(() => { vi.useRealTimers(); vi.mocked(delay).mockReset(); });

describe("the request", () => {
  it.each(reviewedModels.anthropic.map(model => [model.id, model] as const))("asks %s as its pages say, whatever the room asks for", async (_id, model) => {
    for (const effort of model.efforts.length ? model.efforts : [undefined]) {
      const j = job([{ thinks: effort ? [900] : [], text: "Done." }], { choice: { model, ...(effort && { effort }) }, cents: 100_000 });
      expect(await work(j)).toMatchObject({ status: 200, stop: "end_turn", content: [{ type: "text", text: "Done." }] });
      expect(j.provider.refusals).toEqual([]);
      const { asked } = j.provider.paid[0]!;
      expect(asked).toMatchObject({ model: model.id, stream: true, max_tokens: model.output });
      expect(asked.thinking).toEqual(effort && { type: "adaptive" });
      expect(asked.output_config).toEqual(effort && { effort });
      expect(asked.tools).toEqual([expect.objectContaining({ name: "Bash", description: "Run one foreground shell command in the job room." })]);
      expect(JSON.stringify(asked)).not.toMatch(/metadata|budget_tokens|long words/);
      expect(j.proxy.finished()).toBe(true);
    }
  });

  it("uses the model a job starts with when nobody chose one, and names the model that answers", async () => {
    const start = job([{ text: "Done." }], { choice: undefined });
    await work(start);
    expect(start.provider.paid[0]!.asked).toMatchObject({ model: startingModels["claude-code"].model.id, max_tokens: 64_000 });
    expect(sentTexts(start.provider.paid[0]!.asked)[0]).toContain("Haiku 4.5");
    const opus = job([{ text: "Done." }], { prompt: "Compare Claude Haiku 4.5 with others." });
    await work(opus);
    const said = sentTexts(opus.provider.paid[0]!.asked);
    expect(said[0]).toBe("<system-reminder>\nYou are powered by the model named Claude Opus 5.6. The exact model ID is claude-opus-5-6.\n</system-reminder>");
    expect(said[1]).toContain("Co-Authored-By: Claude Opus 5.6 <");
    // The job's own words stay as they are.
    expect(said[2]).toBe("Compare Claude Haiku 4.5 with others.");
  });

  it("names itself to the provider as the pinned Claude Code does with a login, for each model", async () => {
    const stop = new AbortController();
    for (const model of reviewedModels.anthropic) {
      const choice = { model, ...(model.efforts[0] && { effort: model.efforts[0] }) }, names: (string | null)[] = [], provider = claudeProvider(() => ({ text: "Done." }), { login });
      const send: typeof fetch = (url, init) => { names.push(new Headers(init?.headers).get("anthropic-beta")); return provider.send(url, init); };
      expect(await checkClaudeLogin(login, stop.signal, send, choice)).toBe("ok");
      expect(await work({ room: claudeRoom(createProviderProxy(login, 1500, stop.signal, send, { choice }), "Review this code.") })).toMatchObject({ status: 200 });
      // Haiku 4.5 is asked as it always was.
      expect([model.id, new Set(names)]).toEqual([model.id, new Set([model.id === MODEL ? "oauth-2025-04-20" : "claude-code-20250219,oauth-2025-04-20"])]);
    }
    stop.abort();
  });

  it("fails an answer of another model and keeps the whole held sum", async () => {
    const j = job([{ text: "Done.", model: "claude-haiku-4-5-20251001" }], { cents: 1000 });
    expect((await j.room.ask()).status).toBe(502);
    expect(j.proxy.problem()).toBe("the answer came from another model");
    expect(j.proxy.finished()).toBe(false);
    expect(j.costs.at(-1)).toBeGreaterThan(2.8);
    // Its dated form is the same model.
    expect((await job([{ text: "Done.", model: "claude-opus-5-6-20261020" }]).room.ask()).status).toBe(200);
  });
});

describe("the model's thinking", () => {
  it("goes back whole and unchanged over five tool turns, and never into the room", async () => {
    const turn = (n: number): Turn => n <= 5 ? { thinks: [4_000, 1_500], text: n === 3 ? "Half way." : undefined, calls: [{ command: "step " + n }, ...(n === 2 ? [{ command: "step 2b" }] : [])] } : { thinks: [2_000], text: "The review." };
    const j = job(turn);
    expect(await work(j)).toMatchObject({ content: [{ type: "text", text: "The review." }] });
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid.map(p => p.thinking)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(JSON.stringify(j.room.messages)).not.toMatch(/thinking|signature|redacted/);
    // From the second turn on only what is new is paid for in full.
    for (const { usage } of j.provider.paid.slice(1)) expect(Number(usage.cache_read_input_tokens)).toBeGreaterThan(Number(usage.input_tokens) + Number(usage.cache_creation_input_tokens) - 6_500);
    expect(j.provider.paid.at(-1)!.usage.input_tokens).toBe(0);
  });

  it("keeps redacted and empty blocks and everything else of an answer as it came", async () => {
    const seen: unknown[] = [];
    const provider = claudeProvider((asked, call) => { seen.push(asked.messages.at(-2)); return call === 1 ? { thinks: [600, 700], text: "I look.", calls: [{ id: "toolu_a", command: "ls" }] } : { text: "Done." }; }, { login });
    const room = claudeRoom(createProviderProxy(login, 1500, new AbortController().signal, provider.send, { choice: opusMax }), "Look.");
    room.take(await room.ask());
    room.take(await room.ask());
    expect(seen[1]).toEqual({ role: "assistant", content: [{ type: "thinking", thinking: "", signature: expect.stringMatching(/.{60}/) }, { type: "thinking", thinking: "", signature: expect.stringMatching(/.{60}/) },
      { type: "text", text: "I look." }, { type: "tool_use", id: "toolu_a", name: "Bash", input: { command: "ls" }, caller: { type: "direct" } }] });
  });

  it("holds the conversation to what was sent when the room changes its system text, its tools or an earlier message", async () => {
    const j = job(n => n <= 4 ? { thinks: [3_000], calls: [{ command: "step " + n }] } : { text: "Done." });
    for (let n = 1; n <= 4; n++) {
      j.room.take(await j.room.ask(), () => "a long result ".repeat(300));
      if (n === 2) j.room.system(blocks => [...blocks.slice(0, 2), { type: "text", text: "Another day, other instructions." }]);
      // Claude Code clears old results when a job takes long.
      if (n === 3) j.room.messages[2]!.content[0]!.content = "[Old tool result content cleared]";
    }
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: "Done." }]);
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid.at(-1)!.thinking).toBe(4);
    expect(j.provider.paid.at(-1)!.body).not.toMatch(/Another day|content cleared/);
  });

  it("starts anew without the old thinking when the room wrote its history anew, and keeps what the model thinks after that", async () => {
    const j = job(n => n === 4 ? { thinks: [500], text: "<summary>Three steps were made.</summary>" } : n <= 6 ? { thinks: [3_000], calls: [{ id: "toolu_" + n, command: "step " + n }] } : { text: "Done." });
    for (let n = 1; n <= 3; n++) j.room.take(await j.room.ask());
    const kept = j.room.messages.slice(-2);
    // Asked for a summary: the same history and one more question, so all of it is still valid.
    const history = [...j.room.messages];
    j.room.rewrite([...history.slice(0, -2), { role: "user", content: [...history.at(-3)!.content, { type: "text", text: "Write a summary. Do not call any tools." }] }].filter((m, i, all) => i !== all.length - 2) as typeof history, "5cb");
    expect((await j.room.ask()).status).toBe(200);
    expect(j.provider.paid.at(-1)!.thinking).toBe(2);
    j.room.rewrite([{ role: "user", content: [{ type: "text", text: "This session is being continued. Summary: three steps were made." }] }, ...kept]);
    for (let n = 5; n <= 6; n++) j.room.take(await j.room.ask());
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: "Done." }]);
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid.map(p => p.thinking)).toEqual([0, 1, 2, 2, 0, 1, 2]);
    expect(j.provider.paid.at(-1)!.body).toContain("cc_version=2.1.328.281");
  });

  it("leaves the thinking out for good when the provider refuses it all the same", async () => {
    const j = job(n => n <= 3 ? { thinks: [3_000], calls: [{ command: "step " + n }] } : { text: "Done." });
    j.room.take(await j.room.ask());
    // Something this side cannot see, as with a login that moved to another account's blocks.
    const { send } = j.provider;
    let refused = 0;
    const proxy = createProviderProxy(login, 1500, new AbortController().signal, async (url, init) => {
      if (String(init!.body).includes('"signature"')) { refused++; return Response.json({ type: "error", error: { type: "invalid_request_error", message: "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block." } }, { status: 400 }); }
      return send(url, init);
    }, { choice: opusMax });
    const room = claudeRoom(proxy, "Review this code.");
    expect(await work({ room })).toMatchObject({ content: [{ text: "Done." }] });
    expect(refused).toBeGreaterThan(0);
    expect(j.provider.paid.at(-1)!.thinking).toBe(0);
    expect(proxy.finished()).toBe(true);
  });

  it("lets a model that was cut off while it thought go on from there", async () => {
    const j = job([{ thinks: [128_000], stop: "max_tokens", tokens: 0 }, { thinks: [1_000], text: "The answer." }], { cents: 10_000 });
    const cut = await j.room.ask();
    expect(cut).toMatchObject({ status: 200, stop: "max_tokens", content: [] });
    j.room.take(cut);
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: "The answer." }]);
    expect(j.provider.paid[1]!.thinking).toBe(1);
    expect(j.provider.paid[1]!.asked.messages.map(m => m.role)).toEqual(["user", "assistant", "user"]);
    expect(j.provider.refusals).toEqual([]);
  });
});

describe("the job's money", () => {
  it("counts by the provider's numbers and lets no call go out that could cost more than is left", async () => {
    const j = job(n => n <= 3 ? { thinks: [5_000], calls: [{ command: "step " + n }] } : { text: "Done." }, { cents: 1500 });
    await work(j);
    let ticks = 0;
    for (const { usage, asked } of j.provider.paid) {
      const input = Number(usage.input_tokens) + Number(usage.cache_read_input_tokens) + Number(usage.cache_creation_input_tokens);
      expect(callTicks("claude-code", opusMax.model, input, asked.max_tokens!)).toBeLessThanOrEqual(15 * TICKS_PER_DOLLAR - ticks);
      ticks += usedTicks("claude-code", opusMax.model, countedUsage(usage)!);
    }
    expect(j.proxy.costUsd()).toBeCloseTo(ticks / TICKS_PER_DOLLAR, 9);
    expect(j.costs.at(-1)).toBeCloseTo(ticks / TICKS_PER_DOLLAR, 9);
    // Before each call the whole reservation is held, and the count is put right after it.
    expect(j.costs.filter(cost => cost === null)).toHaveLength(4);
    expect(j.counts.at(-1)![1]).toBe(4);
  });

  it("gives an answer the room the money pays for, never less than the effort needs", async () => {
    const answers = [];
    for (const cents of [160, 200, 280, 400]) {
      const j = job([{ text: "Done." }], { cents });
      await work(j);
      answers.push(j.provider.paid[0]!.asked.max_tokens!);
    }
    expect(answers).toEqual([...answers].sort((a, b) => a - b));
    // The money for it all is there, and what a last answer needs after it is kept back.
    expect(answers[0]).toBeGreaterThan(45_000);
    expect(callTicks("claude-code", opusMax.model, 1_000, answers[0]!) + callTicks("claude-code", opusMax.model, 1_000 + answers[0]!, 8_192)).toBeLessThanOrEqual(1.6 * TICKS_PER_DOLLAR);
    expect(answers.at(-1)).toBe(128_000);
    const poor = job([{ text: "Done." }], { cents: 140 });
    expect((await poor.room.ask()).status).toBe(502);
    expect(poor.provider.calls).toBe(0);
    expect(poor.proxy.problem()).toBe("the next model call does not fit the job's allowance");
    expect(poor.costs).toEqual([]);
  });

  it("ends a job whose model thinks all its money away, with what it did cost", async () => {
    const j = job(n => ({ thinks: [30_000], calls: [{ command: "step " + n }] }), { cents: 500 });
    const end = await work(j);
    expect(end.status).toBe(502);
    expect(j.provider.calls).toBeGreaterThan(2);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(5);
    expect(j.costs.at(-1)).toBe(j.proxy.costUsd());
    expect(j.proxy.problem()).toBe("the next model call does not fit the job's allowance");
    expect(j.proxy.finished()).toBe(false);
  });

  it("keeps the chosen effort to its last answer, and hears in time that it has to give one", async () => {
    // The first paid job at max effort (2026-12-24): 1.71 dollars, and commands that print 30 KB each. The first answer has to have
    // room for 1.44 of them. When every one had to, the fourth call was refused with 1.58 dollars left.
    const lines: string[] = [];
    const j = job((n, told) => told || n > 40 ? { thinks: [20_000], text: "The three faults." } : { thinks: [400], calls: [{ command: "read file " + n }] }, { cents: 171, log: line => lines.push(line) });
    let answer = await j.room.ask();
    for (; answer.status === 200 && answer.stop !== "end_turn"; answer = await j.room.ask()) j.room.take(answer, () => "0123456789".repeat(3_000));
    expect(answer).toMatchObject({ status: 200, content: [{ text: "The three faults." }] });
    expect(j.proxy.finished()).toBe(true);
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid.length).toBeGreaterThan(7);
    for (const { asked } of j.provider.paid) expect(asked.output_config!.effort).toBe("max");
    expect(j.provider.paid[0]!.asked.max_tokens).toBeGreaterThanOrEqual(50_000);
    expect(j.provider.paid.at(-1)!.asked.max_tokens).toBeGreaterThanOrEqual(16_384);
    expect(lines).toEqual([]);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(1.71);
  });

  it("gets an answer of an agent that does not finish, and begins no job without the money for its effort", async () => {
    // It hears that these are its last commands, and goes on as if nobody had said so.
    const lines: string[] = [];
    const j = job(n => ({ thinks: [300], calls: [{ command: "step " + n }] }), { cents: 171, log: line => lines.push(line) });
    let answer = await j.room.ask();
    for (; answer.status === 200 && answer.stop !== "end_turn"; answer = await j.room.ask()) j.room.take(answer, () => "0123456789".repeat(1_000));
    expect(answer).toMatchObject({ status: 200, content: [{ text: "I can run no more commands." }] });
    expect(j.proxy.finished()).toBe(true);
    expect(j.provider.refusals).toEqual([]);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(1.71);
    // Its effort stays until the last answer. That one cannot call a tool, and it hears of it.
    const asked = j.provider.paid.map(one => one.asked), last = asked.pop()!;
    for (const one of asked) expect(one).toMatchObject({ output_config: { effort: "max" } });
    expect(asked.some(one => one.tool_choice)).toBe(false);
    expect(last.tool_choice).toEqual({ type: "none" });
    expect(JSON.stringify(last.messages.at(-1))).toContain(LAST);
    expect(JSON.stringify(asked.at(-1)!.messages.at(-1))).toContain("little time or money left");
    expect(lines.filter(line => line.includes("goes on at"))).toHaveLength(last.output_config!.effort === "max" ? 0 : 1);
    const begins = job([{ text: "Done." }], { cents: 100 });
    expect((await begins.room.ask()).status).toBe(502);
    expect(begins.provider.calls).toBe(0);
  });

  /** Commands of one answer that print a whole folder: `files` outputs of `size` characters each. */
  const folder = (files: number, size: number) => (command: string): string =>
    command.startsWith("cat") ? `${command}\n` + `const line = ${files};\n`.repeat(Math.ceil(size / 18)) + `end of ${command}` : "done";
  const cats = (files: number) => Array.from({ length: files }, (_, i) => ({ command: "cat part" + i }));
  async function play(j: ReturnType<typeof job>, print: (command: string) => string) {
    let answer = await j.room.ask();
    for (let i = 0; i < 40 && answer.status === 200 && !(answer.stop === "end_turn" && answer.content.length > 0); i++, answer = await j.room.ask()) j.room.take(answer, print);
    return answer;
  }

  it("goes on when the agent reads a whole folder at once, with as much of it as the money pays for", async () => {
    // The paid job of 2026-12-25: 1.71 dollars at max effort, three calls, then 685 KB of code in one answer's commands.
    const lines: string[] = [];
    const j = job((n, told, _at, asked) => told ? { thinks: [asked.tool_choice ? 2_000 : 18_000], text: "The three faults." }
      : n < 3 ? { thinks: [1_500], calls: [{ command: "ls " + n }] } : n === 3 ? { thinks: [1_500], calls: cats(6) }
      : { thinks: [2_000], calls: [{ command: "cat part2 | head -200" }] }, { cents: 171, large: true, log: line => lines.push(line) });
    expect(await play(j, folder(6, 110_000))).toMatchObject({ status: 200, content: [{ text: "The three faults." }] });
    expect(j.proxy.finished()).toBe(true);
    expect(j.provider.refusals).toEqual([]);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(1.71);
    const read = j.provider.paid[3]!.asked.messages.at(-1)!.content.map(b => String(b.content ?? ""));
    expect(read).toHaveLength(6);
    // Each of them, from its first line to its last, and the model reads what is missing.
    for (const [i, text] of read.entries()) {
      expect(text).toMatch(new RegExp(`^cat part${i}\n`));
      expect(text).toMatch(/\n\[AgenC left out \d+ characters here\. The job's money does not pay for reading so much\.\]\n/);
      expect(text).toMatch(new RegExp(`end of cat part${i}$`));
      expect(text.length).toBeGreaterThan(10_000);
    }
    expect(lines[0]).toMatch(/^the agent's commands printed 58\d{4} characters at once, and the model read 1\d{5} of them: the job's money does not pay for more$/);
    // It asks for another 100 KB, gets most of them and hears that they are the last. The end of its answer is all that is not at max.
    expect(j.provider.paid.map(({ asked }) => asked.output_config!.effort)).toEqual(["max", "max", "max", "max", "max", "low"]);
    expect(j.provider.paid.at(-1)!.thinking).toBe(5);
  });

  it("leaves short outputs whole beside a long one, and an output of more than one part", async () => {
    const j = job((n, told) => told || n > 2 ? { text: "Done." } : { calls: [{ command: "wc" }, { command: "cat all" }, { command: "tail" }] }, { cents: 171, large: true });
    let answer = await j.room.ask();
    j.room.take(answer, command => command === "cat all" ? "\u{1F600}".repeat(400_000) : command + " says 12");
    const last = j.room.messages.at(-1)!;
    last.content[1]!.content = [{ type: "text", text: last.content[1]!.content }];
    answer = await j.room.ask();
    expect(answer.status).toBe(200);
    const read = j.provider.paid[1]!.asked.messages.at(-1)!.content;
    expect(read[0]!.content).toBe("wc says 12");
    expect(read[2]!.content).toBe("tail says 12");
    const long = String((read[1]!.content as { text: string }[])[0]!.text);
    expect(long).toContain("[AgenC left out ");
    // No half of a character goes out: the provider would refuse the request.
    expect(long).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it("does so without the provider's count too, by the bytes alone", async () => {
    const j = job((n, told) => told || n > 4 ? { thinks: [5_000], text: "Done." } : { thinks: [500], calls: cats(3) }, { cents: 400, large: true }, { counts: false });
    expect(await play(j, folder(3, 120_000))).toMatchObject({ status: 200, content: [{ text: "Done." }] });
    expect(j.provider.refusals.filter(line => !line.startsWith("404"))).toEqual([]);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(4);
  });

  it("reads everything when the money pays for it", async () => {
    const j = job((n, told) => told || n > 1 ? { thinks: [20_000], text: "Done." } : { calls: cats(6) }, { cents: 900, large: true });
    expect(await play(j, folder(6, 110_000))).toMatchObject({ status: 200, content: [{ text: "Done." }] });
    expect(j.provider.paid[1]!.body).not.toContain("AgenC left out");
  });

  it("ends each job with an answer, whatever the agent reads and however long it thinks", async () => {
    let seed = 20_261_225;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647, up = (most: number) => Math.floor(random() ** 2 * most);
    // What its effort has room for, when nothing comes after it.
    const last: Partial<Record<string, number>> = { max: 60_000, xhigh: 28_000, high: 14_000, medium: 14_000 };
    const failed: string[] = [];
    for (let n = 0; n < 300; n++) {
      const model = reviewedModels.anthropic[Math.floor(random() * reviewedModels.anthropic.length)]!, effort = model.efforts[Math.floor(random() * model.efforts.length)];
      const choice: PaidModelChoice = { model, ...(effort && { effort }) }, large = model.context >= 1_000_000;
      const cents = Math.ceil(leastCents("claude-code", choice, 2_000) * (1.35 + random() ** 2 * 6)), outputs = large ? 128_000 : 8_000;
      const j = job((call, told, at, asked) => {
        if (asked.tool_choice) return { thinks: effort ? [up(last[at] ?? 3_000)] : [], text: "What I found." };
        // It answers when it hears that the money is nearly over, or runs more commands all the same.
        if (random() < (told ? 0.5 : 0.04) && call > 2) return { thinks: effort ? [up(20_000)] : [], text: "What I found." };
        return { thinks: effort ? [up(60_000)] : [], calls: Array.from({ length: 1 + Math.floor(random() * 8) }, (_, i) => ({ command: "cat " + i })) };
      }, { cents, choice, large });
      const answer = await play(j, () => "const line = 12;\n".repeat(Math.ceil(up(outputs) / 17)));
      const how = `${model.id} ${effort ?? ""} ${cents} cents: ${j.provider.paid.length} calls, ${j.proxy.costUsd().toFixed(2)} dollars, ${answer.status} ${answer.stop} ${j.proxy.problem()}`;
      if (answer.status !== 200 || answer.stop !== "end_turn") failed.push(how);
      expect(j.proxy.costUsd(), how).toBeLessThanOrEqual(cents / 100);
      expect(j.provider.refusals, how).toEqual([]);
    }
    expect(failed).toEqual([]);
  }, 60_000);

  it("lets a model that thinks without an end go on from its thoughts, and the room hears nothing of it", async () => {
    for (const [cents, effort] of [[171, "max"], [300, "max"], [120, "high"], [171, "medium"]] as const) {
      // It never stops by itself, until it hears that this answer is the last one.
      const j = job((n, told, _at, asked) => asked.tool_choice ? { thinks: [2_000], text: "What I found." } : n < 3 ? { thinks: [800], calls: [{ command: "ls " + n }] } : { thinks: [500_000] },
        { cents, large: true, choice: pick("claude-opus-5-6", effort) });
      const answer = await play(j, () => "0123456789".repeat(2_000));
      expect(answer, `${cents} ${effort}`).toMatchObject({ status: 200, stop: "end_turn", content: [{ text: "What I found." }] });
      expect(j.proxy.finished()).toBe(true);
      expect(j.provider.refusals).toEqual([]);
      expect(j.proxy.costUsd()).toBeLessThanOrEqual(cents / 100);
      const [cut, ...rest] = j.provider.paid.slice(2);
      // One long thought at the chosen effort, and the next call has it.
      expect(cut!.asked.max_tokens).toBeGreaterThanOrEqual(8_192);
      expect(cut!.asked.output_config!.effort).toBe(effort);
      expect(rest.at(-1)!.thinking).toBeGreaterThan(cut!.thinking);
      expect(sentTexts(rest[0]!.asked)).toContain("From AgenC: your answer was cut off here. Go on where it stopped, and repeat nothing.");
      expect(JSON.stringify(j.room.messages)).not.toContain("From AgenC");
    }
  });

  it("hands on one text when the reserve cut it in two, and the conversation goes on after it", async () => {
    const words = Array.from({ length: 12_000 }, (_, i) => "word" + i).join(" "), short = "The rest, whole.";
    const j = job((_n, _told, _at, asked) => {
      const last = JSON.stringify(asked.messages.at(-1));
      return last.includes("your answer was cut off here") ? { thinks: [100], text: short } : last.includes("One more") ? { text: "And this." } : { thinks: [500], text: words };
    }, { cents: 60, choice: pick("claude-opus-5-6", "medium") });
    const answer = await j.room.ask();
    expect(answer).toMatchObject({ status: 200, stop: "end_turn" });
    expect(answer.content).toHaveLength(1);
    const text = String(answer.content[0]!.text), [first] = j.provider.paid;
    expect(text.endsWith(short)).toBe(true);
    expect(words.startsWith(text.slice(0, -short.length))).toBe(true);
    expect(text.length).toBeGreaterThan(20_000);
    expect(first!.usage.output_tokens).toBe(first!.asked.max_tokens);
    expect(j.provider.refusals).toEqual([]);
    // The room knows one answer. What the provider has is both parts, with the thinking of each.
    j.room.take(answer);
    j.room.say("One more thing.");
    expect(await j.room.ask()).toMatchObject({ status: 200, content: [{ text: "And this." }] });
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid.at(-1)!.thinking).toBe(2);
  });

  it("runs no half of a command that the reserve cut in two, and still gets an answer", async () => {
    // One long file in one command, for a job that does not pay for it. A model without thinking has nothing else in that answer.
    const file = "cat > /work/outbox/report.md <<'END'\n" + "A line of the report.\n".repeat(6_000) + "END";
    for (const thinks of [[], [400]]) {
      const ran: string[] = [];
      const j = job((_n, _told, _at, asked) => asked.tool_choice ? { thinks, text: "The report: a line." } : { thinks, calls: [{ command: file }] }, { cents: 90, choice: pick("claude-opus-5-6", "medium") });
      expect(await play(j, command => { ran.push(command); return "done"; })).toMatchObject({ status: 200, content: [{ text: "The report: a line." }] });
      expect(ran).toEqual([]);
      const [cut, last] = j.provider.paid;
      expect(cut!.usage.output_tokens).toBe(cut!.asked.max_tokens);
      expect(last!.asked.messages).toHaveLength(thinks.length ? 3 : 1);
      expect(sentTexts(last!.asked).slice(-2)).toEqual(["From AgenC: your answer was cut off in the middle of a command, so that command did not run.", expect.stringContaining(LAST)]);
      expect(j.provider.refusals).toEqual([]);
      expect(j.proxy.costUsd()).toBeLessThanOrEqual(0.9);
    }
  });

  it("asks again for a count that did not come before it leaves anything out", async () => {
    // By its bytes alone this conversation would be three times as long as it is.
    let counts = 0;
    const lines: string[] = [];
    const j = job((n, told) => told || n > 3 ? { text: "Done." } : { thinks: [500], calls: [{ command: "cat " + n }] }, { cents: 171, large: true, log: line => lines.push(line) });
    const { send } = j.provider;
    const proxy = createProviderProxy(login, 171, new AbortController().signal, async (url, init) => String(url).endsWith("/count_tokens") && ++counts % 2 === 0
      ? Response.json({ type: "error", error: { type: "overloaded_error", message: "Busy." } }, { status: 529, headers: { "retry-after": "0" } }) : send(url, init),
    { choice: opusMax, large: true, firstPrompt: "Review this code.", log: line => lines.push(line) });
    const room = claudeRoom(proxy, "Review this code.", { model: "claude-opus-5-6" });
    expect(await play({ ...j, room }, () => "0123456789".repeat(5_000))).toMatchObject({ status: 200, content: [{ text: "Done." }] });
    expect(j.provider.paid.length).toBeGreaterThan(3);
    expect(j.provider.paid.at(-1)!.body).not.toContain("AgenC left out");
    expect(lines).toEqual([]);
  });

  it("goes by the provider's bill when it counts no request, and says so once", async () => {
    const lines: string[] = [];
    const j = job((n, told) => told ? { text: "Done." } : { thinks: [500], calls: [{ command: "cat " + n }] }, { cents: 400, large: true, log: line => lines.push(line) }, { counts: false });
    expect(await play(j, () => "0123456789".repeat(3_000))).toMatchObject({ status: 200, content: [{ text: "Done." }] });
    expect(lines).toEqual([expect.stringContaining("does not count this job's requests")]);
    expect(j.provider.refusals).toHaveLength(1);
    // Only what is new counts by its bytes. By the bytes of all of it six of these steps would be the end.
    expect(j.provider.paid.length).toBeGreaterThan(14);
    expect(j.proxy.costUsd()).toBeLessThanOrEqual(4);
  });

  it("asks for the free count only when the bytes alone do not fit", async () => {
    const rich = job([{ text: "Done." }], { cents: 5000 });
    await work(rich);
    expect(rich.provider.counted).toHaveLength(0);
    // 300,000 bytes could be 300,000 tokens, 1.65 dollars. The count says 91,000.
    const prompt = "0123456789".repeat(30_000);
    const poor = job([{ text: "Done." }], { cents: 250, prompt });
    await work(poor);
    expect(poor.provider.counted).toHaveLength(1);
    expect(poor.provider.counted[0]).not.toHaveProperty("max_tokens");
    expect(poor.provider.paid).toHaveLength(1);
    // Without a count the bytes bound it, and this job cannot pay for that much.
    const blind = job([{ text: "Done." }], { cents: 250, prompt }, { counts: false });
    expect((await blind.room.ask()).status).toBe(502);
    expect(blind.provider.calls).toBe(0);
  });

  it("holds the long price of a model that has one", async () => {
    const haiku = pick("claude-haiku-5-5", "medium"), prompt = "0123456789".repeat(40_000);
    const j = job([{ text: "Done." }], { choice: haiku, cents: 100, prompt });
    await work(j);
    const { usage } = j.provider.paid[0]!;
    expect(Number(usage.cache_creation_input_tokens)).toBeGreaterThan(100_000);
    expect(j.proxy.costUsd()).toBeCloseTo((Number(usage.cache_creation_input_tokens) * 0.625 + Number(usage.output_tokens) * 2.5) * 1.1 / 1e6, 7);
  });

  it("spends the held sum when the counts are missing or make no sense, and uses the answer", async () => {
    for (const usage of [() => null, (u: Record<string, unknown>) => ({ ...u, output_tokens: "many" }), (u: Record<string, unknown>) => ({ ...u, cache_creation: { ephemeral_5m_input_tokens: 3 }, cache_creation_input_tokens: 5 })]) {
      const j = job([{ text: "Done.", usage }], { cents: 1000 });
      expect(await work(j)).toMatchObject({ status: 200 });
      expect(j.proxy.costUsd()).toBeGreaterThan(2.8);
      expect(j.proxy.costUsd()).toBeLessThanOrEqual(10);
    }
  });

  it.each(reviewedModels.anthropic.map(model => [model.id, model] as const))("does the first call of a job that pays the wallet's least price for %s, also without a free count", async (_id, model) => {
    for (const effort of model.efforts.length ? model.efforts : [undefined]) {
      const choice = { model, ...(effort && { effort }) }, prompt = "Review this code. ".repeat(100);
      const j = job([{ text: "Done." }], { choice, prompt, cents: leastCents("claude-code", choice, Buffer.byteLength(prompt)) }, { counts: false });
      // Claude Code's own words were 17,449 bytes beside the job's text on 2026-12-23, with Haiku 4.5. For the newer models they are fewer.
      j.room.system(blocks => [...blocks.slice(0, 2), { type: "text", text: "w".repeat(16_500) }]);
      expect(await work(j)).toMatchObject({ status: 200 });
      const { body, asked } = j.provider.paid[0]!;
      expect(asked.system).toHaveLength(3);
      expect(Buffer.byteLength(body) - Buffer.byteLength(prompt)).toBeGreaterThan(17_449);
    }
  });

  it("starts with the job's text alone when its money does not pay for Claude Code's own words too", async () => {
    const j = job([{ text: "Done." }], { cents: 150, prompt: "The trusted request." });
    j.room.system(blocks => [...blocks.slice(0, 2), { type: "text", text: "Many instructions. ".repeat(4_000) }]);
    await work(j);
    const { asked } = j.provider.paid[0]!;
    expect(asked.messages).toEqual([{ role: "user", content: [{ type: "text", text: "The trusted request.", cache_control: { type: "ephemeral" } }] }]);
    expect(asked.system!.map(b => b.text)).toEqual([expect.stringContaining("x-anthropic-billing-header"), expect.stringContaining("You are Claude Code"), "Use Bash inside the job room. Put delivery files in /work/outbox."]);
    expect(asked.tools).toHaveLength(1);
  });
});

describe("an answer that takes longer than the provider's cache lasts", () => {
  const long = (minutes: number, { cents = 3000, tokens = 100_000 } = {}, options: Parameters<typeof claudeProvider>[1] = {}) => {
    vi.useFakeTimers();
    const j = job([{ thinks: [40_000], calls: [{ command: "ls" }], lasts: minutes * 60_000 }, { text: "Done." }], { cents, prompt: "0123456789".repeat(Math.floor(tokens / 3)) }, { now: () => Date.now(), ...options });
    return { j, done: (async () => { const first = await j.room.ask(); j.room.take(first); expect(await j.room.ask()).toMatchObject({ status: 200 }); return j; })() };
  };
  it("keeps the conversation in the cache with requests for no answer, and counts them", async () => {
    const { j, done } = long(23);
    await vi.advanceTimersByTimeAsync(24 * 60_000);
    await done;
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.warmed).toHaveLength(5);
    expect(j.provider.warmed.every(usage => Number(usage.cache_read_input_tokens) > 100_000 && Number(usage.input_tokens) + Number(usage.cache_creation_input_tokens) < 10)).toBe(true);
    // The next question reads it all and pays in full only for the answer's thinking and the result.
    const [first, second] = j.provider.paid;
    expect(Number(second!.usage.cache_read_input_tokens)).toBe(Number(first!.usage.cache_creation_input_tokens));
    expect(Number(second!.usage.cache_creation_input_tokens)).toBeLessThan(41_000);
    const cost = [first!.usage, second!.usage, ...j.provider.warmed.map(usage => ({ ...usage, output_tokens: 0 }))].reduce((sum, usage) => sum + usedTicks("claude-code", opusMax.model, countedUsage(usage)!), 0);
    expect(j.proxy.costUsd()).toBeCloseTo(cost / TICKS_PER_DOLLAR, 6);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([["a short answer", 4, {}], ["a short conversation", 23, { tokens: 3_000 }]] as const)("asks for none with %s", async (_what, minutes, more) => {
    const { j, done } = long(minutes, more);
    await vi.advanceTimersByTimeAsync(24 * 60_000);
    await done;
    expect(j.provider.warmed).toEqual([]);
  });
  it("asks for none during the last answer, which has all the money", async () => {
    vi.useFakeTimers();
    const j = job([{ thinks: [40_000], calls: [{ command: "ls" }] }, { text: "Done.", lasts: 23 * 60_000 }], { cents: 300, prompt: "0123456789".repeat(33_333), now: () => Date.now() });
    const done = work(j);
    await vi.advanceTimersByTimeAsync(24 * 60_000);
    expect(await done).toMatchObject({ status: 200 });
    expect(j.provider.paid[1]!.asked.tool_choice).toEqual({ type: "none" });
    expect(j.provider.warmed).toEqual([]);
  });
  it.each([400, 401, 403, 429])("asks once and goes on when the provider refuses such a request (%i)", async status => {
    const { j, done } = long(23, {}, { warm: { status } });
    await vi.advanceTimersByTimeAsync(24 * 60_000);
    await done;
    expect(j.provider.refusals).toHaveLength(1);
    expect(j.proxy.loginRefused()).toBe(false);
    expect(j.proxy.finished()).toBe(true);
    // It cost nothing.
    const cost = j.provider.paid.reduce((sum, { usage }) => sum + usedTicks("claude-code", opusMax.model, countedUsage(usage)!), 0);
    expect(j.proxy.costUsd()).toBeCloseTo(cost / TICKS_PER_DOLLAR, 6);
  });
});

describe("answers that end otherwise", () => {
  it("passes on a cut-off answer, drops its unfinished tool call and goes on", async () => {
    const half: Said = { thinks: [2_000], text: "Part one", blocks: [{ type: "tool_use", id: "toolu_half", name: "Bash", input: '{"command": "rm -r' as never }], stop: "max_tokens" };
    const j = job([half, { text: " and part two." }]);
    const first = await j.room.ask();
    expect(first).toMatchObject({ stop: "max_tokens", content: [{ type: "text", text: "Part one" }] });
    j.room.take(first);
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: " and part two." }]);
    expect(j.provider.refusals).toEqual([]);
    expect(j.provider.paid[1]!.thinking).toBe(1);
  });

  it("asks once more after an empty answer and after a refusal, and says when Claude declined for good", async () => {
    const empty = job([{ calls: [{ command: "ls" }] }, { thinks: [700] }, { text: "Here it is." }]);
    expect(await work(empty)).toMatchObject({ content: [{ text: "Here it is." }] });
    expect(empty.provider.refusals).toEqual([]);
    const once = job([{ text: "I could", stop: "refusal" }, { text: "A safe answer." }]);
    const refused = await once.room.ask();
    expect(refused).toMatchObject({ status: 200, stop: "refusal", content: [] });
    expect(once.proxy.finished()).toBe(false);
    once.room.take(refused);
    expect((await once.room.ask()).content).toEqual([{ type: "text", text: "A safe answer." }]);
    expect(once.proxy.finished()).toBe(true);
    const twice = job([{ stop: "refusal" }, { stop: "refusal" }]);
    twice.room.take(await twice.room.ask());
    await twice.room.ask();
    expect(twice.proxy.finished()).toBe(false);
    expect(twice.proxy.problem()).toBe("Claude declined this job");
    expect(twice.proxy.costUsd()).toBeGreaterThan(0);
  });

  it("reads the whole first request from the cache when Claude Code adds its note to it", async () => {
    const j = job([{ stop: "refusal" }, { text: "Done." }], { prompt: "0123456789".repeat(20_000) });
    j.room.take(await j.room.ask());
    // It ends the text before its note with a line break of its own.
    const block = j.room.messages[0]!.content.at(-2)!;
    block.text = String(block.text) + "\n";
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: "Done." }]);
    expect(Number(j.provider.paid[1]!.usage.cache_read_input_tokens)).toBeGreaterThan(60_000);
    expect(Number(j.provider.paid[1]!.usage.cache_creation_input_tokens)).toBeLessThan(200);
  });

  it.each(["pause_turn", "server_timeout", "schema_enforcement_failed", "something_new"])("fails an answer that ended with %s", async stop => {
    const j = job([{ text: "Half", stop }]);
    expect((await j.room.ask()).status).toBe(502);
    expect(j.proxy.finished()).toBe(false);
    expect(j.costs.at(-1)).toBeGreaterThan(0);
  });

  it("tells Claude Code in the provider's words that its history is too long, and goes on with the shorter one", async () => {
    const j = job([{ text: "Done." }], { choice: pick("claude-haiku-4-5-20251001"), cents: 5000, prompt: "word ".repeat(95_000) });
    const { send } = j.provider;
    const long = await createProviderProxy(login, 5000, new AbortController().signal, async (url, init) => String(url).endsWith("count_tokens") ? send(url, init)
      : Response.json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 215000 tokens > 200000 maximum" } }, { status: 400 }), { choice: startingModels["claude-code"] })
      .request({ method: "POST", host: "127.0.0.1:18321", path: "/v1/messages", authorization: "Bearer room-placeholder", body: { model: MODEL, max_tokens: 1, messages: [{ role: "user", content: "Hello." }] } });
    expect(long).toMatchObject({ status: 400, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 215000 tokens > 200000 maximum" } }) });
    j.room.rewrite([{ role: "user", content: [{ type: "text", text: "Summary of it." }] }]);
    expect((await j.room.ask()).status).toBe(200);
  });
});

describe("a provider that does not answer", () => {
  it("waits as long as it says and pays nothing for a refused request", async () => {
    const started = Date.now();
    const j = job([{ status: 429, type: "rate_limit_error", headers: { "retry-after": "0.2" } }, { status: 529, type: "overloaded_error", headers: { "retry-after": "0.1" } }, { status: 500, type: "api_error", headers: { "retry-after": "0" } }, { text: "Done." }]);
    expect(await work(j)).toMatchObject({ status: 200 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(j.provider.calls).toBe(4);
    expect(j.provider.paid).toHaveLength(1);
    expect(j.costs.filter(cost => cost === 0)).toHaveLength(3);
  });

  it("waits longer each time when the provider only ever says to come back at once", async () => {
    const waits: number[] = [];
    vi.mocked(delay).mockImplementation(async ms => { waits.push(ms!); });
    const j = job(n => n <= 12 ? { status: 429, type: "rate_limit_error", headers: { "retry-after": "0" } } : { text: "Done." });
    expect(await work(j)).toMatchObject({ status: 200 });
    expect(waits.slice(0, 3)).toEqual([0, 0, 0]);
    for (const [i, most] of [8_000, 16_000, 32_000, 60_000, 60_000].entries()) {
      expect(waits[i + 3]).toBeGreaterThanOrEqual(most * 0.75);
      expect(waits[i + 3]).toBeLessThanOrEqual(most);
    }
  });

  it.each([
    ["a wait past the job's end", { status: 429, type: "rate_limit_error", headers: { "retry-after": "7200" } }, "Claude's limit for this login was reached (429)"],
    ["a spending limit", { status: 429, type: "rate_limit_error", code: "enforced_spend_limit_reached" }, "Claude's limit for this login was reached (429)"],
    ["a provider that says not to", { status: 500, type: "api_error", headers: { "x-should-retry": "false" } }, "Claude answered 500 api_error"],
    ["a wrong request", { status: 400, type: "invalid_request_error", message: "fake-host-only-claude-login" }, "Claude answered 400 invalid_request_error"],
    ["a model this login does not have", { status: 404, type: "not_found_error" }, "this login cannot use Claude Opus 5.6"],
    ["a request over the provider's size", { status: 413, type: "request_too_large" }, "Claude answered 413 request_too_large"],
  ] as const)("ends the job at %s, and nothing was spent", async (_what, refused, why) => {
    const clock = { now: 0 };
    const j = job([refused], { deadline: 13 * 60_000, now: () => clock.now });
    const reply = await j.room.ask();
    expect(reply.status).toBe(502);
    expect(reply.error).not.toContain(login);
    expect(j.provider.calls).toBe(1);
    expect(j.proxy.problem()).toBe(why);
    expect(j.proxy.costUsd()).toBe(0);
    expect(j.costs.at(-1)).toBe(0);
    expect((await j.room.ask()).status).toBe(403);
  });

  it("keeps the held sum of an answer that broke off, and asks again only with the money that is left", async () => {
    for (const how of ["cut", "api_error"] as const) {
      const j = job([{ thinks: [9_000], text: "Half of", breaks: { after: 5, how } }, { text: "Done." }], { cents: 1500 });
      expect(await work(j)).toMatchObject({ status: 200, content: [{ text: "Done." }] });
      // 128,000 tokens of an answer at 22 dollars a million, and the whole input.
      expect(j.proxy.costUsd()).toBeGreaterThan(2.816);
      expect(j.proxy.costUsd()).toBeLessThan(3.1);
    }
    const poor = job([{ thinks: [9_000], text: "Half of", breaks: { after: 5, how: "cut" } }, { text: "Done." }], { cents: 300 });
    expect((await poor.room.ask()).status).toBe(502);
    expect(poor.provider.calls).toBe(1);
    expect(poor.proxy.problem()).toBe("Claude's answer broke off");
    // Overloaded before the answer began is a refused request, whatever its status said.
    const early = job([{ breaks: { after: 0, how: "overloaded_error" } }, { text: "Done." }], { cents: 160 });
    expect(await work(early)).toMatchObject({ status: 200 });
    expect(early.proxy.costUsd()).toBeLessThan(0.1);
  });

  it("gives up on a call that falls silent, not on one that takes long", async () => {
    const waits: number[] = [];
    vi.mocked(delay).mockImplementation(async ms => { waits.push(ms!); });
    const j = job([{ thinks: [9_000], breaks: { after: 3, how: "silence" } }, { text: "Done." }], { silenceMs: 60 });
    expect(await work(j)).toMatchObject({ status: 200, content: [{ text: "Done." }] });
    expect(j.provider.calls).toBe(2);
    // Node goes on using a connection for four seconds after its last call, and this one may be dead.
    expect(waits).toEqual([5_000]);
    const slow = claudeProvider(() => ({ text: "Slow and whole." }), { login });
    const proxy = createProviderProxy(login, 1500, new AbortController().signal, async (url, init) => {
      const whole = Buffer.from(await (await slow.send(url, init)).arrayBuffer());
      let at = 0;
      return new Response(new ReadableStream({ async pull(controller) {
        await new Promise(r => setTimeout(r, 25));
        if (at >= whole.length) controller.close(); else controller.enqueue(whole.subarray(at, at += 150));
      } }));
    }, { choice: opusMax, silenceMs: 60 });
    expect((await claudeRoom(proxy, "Go.").ask()).content).toEqual([{ type: "text", text: "Slow and whole." }]);
  });

  it("answers the same question again without another call, for a room that did not wait", async () => {
    const j = job([{ thinks: [90_000], calls: [{ command: "ls" }] }, { text: "Done." }]);
    const first = await j.room.ask();
    expect(await j.room.ask()).toEqual(first);
    expect((await j.room.ask(false)).content).toEqual(first.content);
    expect(j.provider.calls).toBe(1);
    j.room.take(first);
    expect((await j.room.ask()).content).toEqual([{ type: "text", text: "Done." }]);
  });

  it("stops with the job and with its deadline, and leaves nothing running", async () => {
    vi.useFakeTimers();
    const j = job([{ thinks: [900], breaks: { after: 3, how: "silence" } }], { deadline: Date.now() + 5_000_000, now: () => Date.now() });
    const asked = j.room.ask();
    await vi.advanceTimersByTimeAsync(10);
    j.stop.abort();
    expect((await asked).status).toBe(502);
    expect(vi.getTimerCount()).toBe(0);
    expect((await j.room.ask()).status).toBe(403);
    expect(j.provider.calls).toBe(1);
  });
});

describe("reading an answer", () => {
  const ask = async (frames: string) => {
    const proxy = createProviderProxy(login, 1500, new AbortController().signal, async () => new Response(frames), { choice: opusMax, deadline: 30_000, now: () => 0 });
    const reply = await claudeRoom(proxy, "Go.").ask();
    return { reply, proxy };
  };
  const event = (data: object) => `data: ${JSON.stringify(data)}\n\n`;
  const start = event({ type: "message_start", message: { model: "claude-opus-5-6", usage: { input_tokens: 9, output_tokens: 1 } } });
  const text = event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "Hel" } }) + event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }) + event({ type: "content_block_stop", index: 0 });
  const end = event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }) + event({ type: "message_stop" });

  it("takes events of kinds it does not know, any line ends and comments", async () => {
    const odd = start + ": a comment\r\n\r\n" + event({ type: "a_new_kind", index: 7 }).replaceAll("\n", "\r\n") + text + event({ type: "ping" }) + end + "data: this is never read\n\n";
    expect((await ask(odd)).reply.content).toEqual([{ type: "text", text: "Hello" }]);
  });
  it.each([
    ["no start", text + end], ["two starts", start + start + text + end], ["a block out of order", start + text.replaceAll('"index":0', '"index":1') + end],
    ["a tool of the provider's", start + event({ type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "a", name: "web_search" } }) + end],
    ["no JSON", start + "data: {nope\n\n" + end], ["no object", start + "data: 7\n\n" + end], ["another tool", start + event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "a", name: "WebFetch", input: {} } }) + event({ type: "content_block_stop", index: 0 }) + end.replace("end_turn", "tool_use")],
    ["a call without a tool", start + text + end.replace("end_turn", "tool_use")],
  ])("refuses %s and asks no second time", async (_what, frames) => {
    const { reply, proxy } = await ask(frames);
    expect(reply.status).toBe(502);
    expect(proxy.problem()).toMatch(/^Claude('s answer| called a tool)/);
    expect(proxy.costUsd()).toBeGreaterThan(0);
  });
});

it("passes the longest answer a model gives, and withholds a login anywhere in it", async () => {
  const line = '    const total = rows.reduce((sum, row) => sum + row.amount * row.rate, 0); // 4.2 \u00fcn\u00efcode "quoted"\n';
  const code = line.repeat(Math.ceil(480_000 / Buffer.byteLength(line)));
  const started = Date.now();
  const j = job([{ thinks: [900], text: code, tokens: 120_000 }]);
  expect((await j.room.ask()).content).toEqual([{ type: "text", text: code }]);
  expect(Date.now() - started).toBeLessThan(8_000);
  const leaky = job([{ tokens: 120_000, text: code + Buffer.from(login).toString("base64") + code.slice(0, 1000) }]);
  expect((await leaky.room.ask()).status).toBe(502);
  const huge = job([{ tokens: 120_000, text: code + code + code }]);
  expect((await huge.room.ask()).status).toBe(502);
}, 30_000);

describe("the check before a claim", () => {
  const check = (answers: Record<string, number>, choice?: PaidModelChoice) => {
    const asked: string[] = [];
    const send: typeof fetch = async (url, init) => {
      expect(String(url)).toBe("https://api.anthropic.com/v1/messages/count_tokens");
      const { model, ...rest } = JSON.parse(String(init!.body)) as { model: string };
      expect(rest).toEqual({ messages: [{ role: "user", content: "Ready." }] });
      asked.push(model);
      const status = answers[model] ?? 500;
      return Response.json(status === 200 ? { input_tokens: 9 } : {}, { status });
    };
    return checkClaudeLogin(login, new AbortController().signal, send, choice).then(outcome => ({ outcome, asked }));
  };
  it("counts a word with the chosen model", async () => {
    expect(await check({ "claude-opus-5-6": 200 }, opusMax)).toEqual({ outcome: "ok", asked: ["claude-opus-5-6"] });
    expect(await check({ [GUEST_MODEL]: 200 })).toEqual({ outcome: "ok", asked: [GUEST_MODEL] });
  });
  it.each([400, 403, 404])("tells a model that a login does not have (%i) from a login that no longer works", async status => {
    expect(await check({ "claude-opus-5-6": status, [GUEST_MODEL]: 200 }, opusMax)).toEqual({ outcome: "no-model", asked: ["claude-opus-5-6", GUEST_MODEL] });
    expect((await check({ "claude-opus-5-6": status, [GUEST_MODEL]: 403 }, opusMax)).outcome).toBe(status === 403 ? "refused" : "unverified");
  });
  it("never calls a refused login a missing model", async () => {
    expect(await check({ "claude-opus-5-6": 401 }, opusMax)).toEqual({ outcome: "refused", asked: ["claude-opus-5-6"] });
    expect((await check({ "claude-opus-5-6": 529 }, opusMax)).outcome).toBe("unverified");
  });
});
