import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTicks, TICKS_PER_DOLLAR, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { ModelRoomAgent, PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "./acp/proxy.js";
import { createCodexProxy } from "./connected/codex/responses.js";
import { CLAIM_TOKENS, connectionOf } from "./modelCall.js";
import { runAgent, runCodex, type RoomRun } from "./testAgent.js";
import { chatProvider, geminiProvider, messagesProvider, paidModel, planProvider, responsesProvider, type Script, type StandIn } from "./testProviders.js";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

const KEY = "fake-login-only-for-tests-0123456789", CLAUDE_KEY = "sk-ant-api03-" + KEY;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const COMMANDS = ["ls /work", "echo hi > /work/outbox/note.txt"], ANSWER = "The note is in the outbox.";
const SCRIPT: Script = [...COMMANDS.map(command => [command]), ANSWER];
const MINUTE = 60_000;

/** The job's clock. It only goes on while the job waits. */
let clock = 0, waits: number[] = [], stop = new AbortController();
beforeEach(() => {
  clock = 0;
  waits = [];
  stop = new AbortController();
  vi.mocked(delay).mockImplementation((async (ms: number) => { waits.push(ms); clock += ms; }) as typeof delay);
});
afterEach(() => stop.abort());

interface Limits { readonly cents?: number; readonly minutes?: number; readonly silenceMs?: number; readonly patienceMs?: number; readonly choice?: PaidModelChoice }
interface Case {
  readonly id: PaidRoomAgent; readonly provider: () => StandIn; readonly name: string; readonly choice: PaidModelChoice;
  /** The first piece of an answer. */
  readonly first: object;
  start(send: typeof fetch, cents: number, limits: object, prompt: string): { proxy: { finished(): boolean; costUsd(): number; problem(): string | null }; run: Promise<RoomRun> };
}
const low = (id: string): PaidModelChoice => ({ model: paidModel(id), effort: "low" });
const agent = (id: ModelRoomAgent, name: string, model: string, provider: Case["provider"], first: object, key = KEY): Case => ({ id, name, provider, first, choice: low(model), start(send, cents, limits, prompt) {
  const proxy = roomModelProxy(id, key, cents, stop.signal, send, { choice: low(model), ...limits });
  return { proxy, run: runAgent(id, proxy, prompt) };
} });
const codex = (id: "codex-api" | "codex-plan", name: string, model: string, provider: Case["provider"]): Case => ({ id, name, provider, choice: low(model), first: created(model), start(send, cents, limits, prompt) {
  const proxy = createCodexProxy(id, id === "codex-plan" ? PLAN : KEY, cents, stop.signal, send, { choice: low(model), model: model as "gpt-6-luna", ...limits });
  return { proxy, run: runCodex(proxy, prompt) };
} });
const created = (model: string) => ({ type: "response.created", response: { id: "resp", object: "response", model, status: "in_progress", output: [], usage: null } });
const OPENAI = "https://api.openai.com/v1/responses";
const cases: Case[] = [
  agent("grok", "xAI", "grok-4.7", () => chatProvider("grok", paidModel("grok-4.7"), KEY, SCRIPT, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" }),
    { model: "grok-4.7", choices: [{ index: 0, delta: { role: "assistant", content: "Half" }, finish_reason: null }] }),
  agent("antigravity", "Google", "gemini-4-neon", () => geminiProvider("antigravity", paidModel("gemini-4-neon"), KEY, SCRIPT, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon"),
    { modelVersion: "gemini-4-neon", candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Half" }] } }] }),
  agent("pi-openai", "OpenAI", "gpt-6.2-sol", () => responsesProvider("pi-openai", paidModel("gpt-6.2-sol"), KEY, SCRIPT, { url: OPENAI, counts: true }), created("gpt-6.2-sol")),
  codex("codex-api", "OpenAI", "gpt-6.2-sol", () => responsesProvider("codex-api", paidModel("gpt-6.2-sol"), KEY, SCRIPT, { url: OPENAI, counts: true, parallel: true })),
  codex("codex-plan", "ChatGPT", "gpt-6-luna", () => planProvider(paidModel("gpt-6-luna"), PLAN, SCRIPT, {})),
];
const named = cases.map(row => [row.id, row] as const);

/** A job of an hour, and all that it wrote down of its money, tokens and calls. */
async function job(row: Case, send: typeof fetch, { cents = 2_000, minutes = 60, ...limits }: Limits = {}, prompt = "Write a note.") {
  const written: (readonly [usd: number | null, tokens: number, calls: number])[] = [];
  let tokens = 0, calls = 0;
  const { proxy, run } = row.start(send, cents, { ...(minutes !== Infinity && { deadline: minutes * MINUTE }), now: () => clock, ...limits,
    meter: { tokens: 0, calls: 0, record: (t: number, c: number) => { [tokens, calls] = [t, c]; } }, recordUsage: (usd: number | null) => { written.push([usd, tokens, calls]); } }, prompt);
  return { ...await run, proxy, written };
}
const failed = (cause: object) => new TypeError("fetch failed", { cause: Object.assign(new Error(), cause) });
const NO_NETWORK = [
  () => failed({ code: "EAI_AGAIN", syscall: "getaddrinfo", hostname: "api.x.ai" }),
  () => failed({ code: "ENETUNREACH", errors: [{ code: "ENETUNREACH", syscall: "connect" }, { code: "ETIMEDOUT", syscall: "connect" }] }),
  () => failed({ code: "UND_ERR_CONNECT_TIMEOUT" }),
];
/** An answer of which only the first piece comes. */
const half = (first: object, then: (stream: ReadableStreamDefaultController<Uint8Array>) => void) => new Response(new ReadableStream<Uint8Array>({
  start(stream) { stream.enqueue(Buffer.from("data: " + JSON.stringify(first) + "\n\n")); },
  pull: then,
}), { headers: { "content-type": "text/event-stream" } });
const LOST: Record<string, (first: object) => Response> = {
  "before its answer": () => { throw failed({ code: "ECONNRESET", syscall: "read" }); },
  "in the middle of it": first => half(first, stream => stream.error(new TypeError("terminated", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }))),
  "in the middle of it, as if it had ended": first => half(first, stream => stream.close()),
  "without a word": first => half(first, () => new Promise(() => {})),
};
/** The longest answer of the model: what a call holds at least where the money pays for it. */
const longest = ({ id, choice: { model } }: Case) => callTicks(id, model, 0, model.output) / TICKS_PER_DOLLAR;

describe("a job whose connection is lost", () => {
  it.each(named)("waits three minutes for a network, and the job of %s goes on for what its calls cost", async (_id, row) => {
    const stand = row.provider();
    let tried = 0;
    const send = (async (url, init) => {
      // It goes away behind the first answer.
      if (stand.asked.length === 1 && clock < 3 * MINUTE) throw NO_NETWORK[tried++ % 3]!();
      return stand.send(url, init);
    }) as typeof fetch;
    const { answer, ran, proxy, written } = await job(row, send);
    expect(proxy.problem()).toBeNull();
    expect([answer, ran]).toEqual([ANSWER, COMMANDS]);
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(stand.billed(), 9);
    expect(tried).toBeGreaterThan(6);
    expect(Math.max(...waits)).toBeLessThanOrEqual(MINUTE);
    // While it waits, the job says what it used so far: one answer, and a second call.
    const first = written[1]!, waiting = written.slice(2, 2 + 2 * tried);
    expect(first[0]).toBeGreaterThan(0);
    expect(waiting).toEqual(Array.from({ length: tried }, () => [[null, CLAIM_TOKENS, 2], [first[0], first[1], 2]]).flat());
    expect(written.at(-1)![2]).toBe(3);
  });

  it.each(cases.flatMap(row => Object.keys(LOST).map(how => [row.id, how, row] as const)))("goes on (%s) when it is lost %s, and counts all that the call held", async (_id, how, row) => {
    const stand = row.provider();
    let lost = 0;
    const send = (async (url, init) => stand.asked.length === 1 && lost++ === 0 ? LOST[how]!(row.first) : stand.send(url, init)) as typeof fetch;
    const { answer, ran, proxy, written } = await job(row, send, { silenceMs: 40 });
    expect(proxy.problem()).toBeNull();
    expect([answer, ran]).toEqual([ANSWER, COMMANDS]);
    expect(proxy.finished()).toBe(true);
    const held = proxy.costUsd() - stand.billed();
    expect(held).toBeGreaterThan(longest(row));
    expect(held).toBeLessThan(longest(row) + 0.1);
    // One call of the model more than answers, and never a moment in which the record says less than the job may have cost.
    expect(written.map(([usd, , calls]) => [usd === null, calls])).toEqual([[true, 1], [false, 1], [true, 2], [false, 2], [true, 3], [false, 3], [true, 4], [false, 4]]);
    expect(written[3]![0]! - written[1]![0]!).toBeCloseTo(held, 9);
    expect(written[3]![1]).toBeGreaterThan(written[1]![1] + row.choice.model.output);
    // Node goes on using a connection for four seconds after its last call, and this one may be dead.
    expect(waits).toEqual([5_000]);
  });

  it.each(named)("ends (%s) when the money holds no other call, and says why", async (_id, row) => {
    const send = vi.fn(async () => LOST["in the middle of it"]!(row.first));
    const cents = Math.floor(longest(row) * 50);
    const { answer, proxy, written } = await job(row, send, { cents });
    expect(answer).toBeNull();
    expect(proxy.problem()).toMatch(new RegExp(`^${row.name}'s answer (?:could not be read to its end|stopped arriving)$`));
    expect(send).toHaveBeenCalledTimes(1);
    expect(proxy.finished()).toBe(false);
    expect(written.at(-1)![0]).toBe(proxy.costUsd());
    expect(proxy.costUsd()).toBeGreaterThan(cents / 100 - 0.001);
    expect(proxy.costUsd()).toBeLessThanOrEqual(cents / 100);
  });

  it.each(named)("ends (%s) in time for the job's end when no network comes back, and nothing was spent", async (_id, row) => {
    const { answer, proxy, written } = await job(row, async () => { throw NO_NETWORK[0]!(); }, { minutes: 13 });
    expect(answer).toBeNull();
    expect(proxy.problem()).toBe(row.name + " could not be reached");
    expect(clock).toBeGreaterThan(11 * MINUTE);
    expect(clock).toBeLessThanOrEqual(12 * MINUTE);
    expect(written.at(-1)).toEqual([0, 0, 1]);
  });

  it.each(named)("ends (%s) at once at an answer that makes no sense, whose cost nobody knows", async (_id, row) => {
    const send = vi.fn(async () => Response.json({ hello: "there" }));
    const { answer, proxy, written } = await job(row, send);
    expect([answer, proxy.finished()]).toEqual([null, false]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(written.at(-1)).toEqual([null, CLAIM_TOKENS, 1]);
  });

  it.each(named.filter(([id]) => !id.startsWith("codex")))("gives the program in the room of %s something to do meanwhile", async (_id, row) => {
    vi.mocked(delay).mockImplementation((async (ms: number) => { clock += ms; await new Promise(resolve => setTimeout(resolve, 5)); }) as typeof delay);
    const stand = row.provider();
    const send = (async (url, init) => { if (clock < 3 * MINUTE) throw NO_NETWORK[0]!(); return stand.send(url, init); }) as typeof fetch;
    const { answer, ran, proxy } = await job(row, send, { patienceMs: 1 });
    expect(answer).toBe(ANSWER);
    expect(ran[0]).toBe("true");
    expect(ran.filter(command => command !== "true")).toEqual(COMMANDS);
    expect(proxy.costUsd()).toBeCloseTo(stand.billed(), 9);
  });

  it.each(named.filter(([id]) => id === "pi-openai" || id === "codex-api"))("asks OpenAI again for its free count (%s)", async (_id, row) => {
    const stand = row.provider();
    let counts = 0;
    const send = (async (url, init) => {
      if (String(url).endsWith("/input_tokens") && counts++ === 0) throw failed({ code: "ECONNRESET", syscall: "read" });
      return stand.send(url, init);
    }) as typeof fetch;
    const { answer, proxy, written } = await job(row, send, { cents: 200 }, "word ".repeat(70_000));
    expect(proxy.problem()).toBeNull();
    expect(answer).toBe(ANSWER);
    expect(counts).toBe(4);
    expect(proxy.costUsd()).toBeCloseTo(stand.billed(), 9);
    expect(written.at(-1)![2]).toBe(3);
  });
});

describe("a model that thinks for long without a word", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
  afterEach(() => { vi.useRealTimers(); });
  const claude = agent("pi-anthropic", "Anthropic", "claude-opus-5-6", () => messagesProvider("pi-anthropic", paidModel("claude-opus-5-6"), CLAUDE_KEY, SCRIPT, { url: "https://api.anthropic.com/v1/messages" }), {}, CLAUDE_KEY);
  /** The whole answer, with a pause in the middle. */
  const paused = async (response: Response, ms: number) => {
    const whole = Buffer.from(await response.arrayBuffer()), half = whole.length >> 1;
    let first = true;
    return new Response(new ReadableStream<Uint8Array>({ async pull(stream) {
      if (first) { first = false; return stream.enqueue(whole.subarray(0, half)); }
      await new Promise(resolve => setTimeout(resolve, ms));
      stream.enqueue(whole.subarray(half));
      stream.close();
    } }), { headers: response.headers });
  };

  const most = (row: Case) => row.choice.model.efforts.at(-1)!;
  // Claude's own address gives a sign every 30 seconds, whatever the effort.
  it.each([...cases.map(row => [row.id, row, [5, 7.5, most(row) === "max" ? 30 : 15]] as const), ["Claude", claude, [5, 5, 5]] as const])("is waited for (%s) a quarter of the time that a job has at its effort, five minutes at least", async (_id, row, limits) => {
    const { model } = row.choice;
    for (const [at, effort] of (["low", "high", most(row)] as const).entries()) for (const late of [-1_000, 1_000]) {
      const minutes = limits[at]!;
      const stand = row.provider(), inits: RequestInit[] = [];
      let calls = 0;
      const send = (async (url, init) => {
        inits.push(init!);
        return ++calls === 1 ? paused(await stand.send(url, init), minutes * MINUTE + late) : stand.send(url, init);
      }) as typeof fetch;
      // Without an end nothing but the silence keeps the time.
      const running = job(row, send, { choice: { model, effort }, minutes: Infinity });
      await vi.advanceTimersByTimeAsync(minutes * MINUTE + 500);
      // By then it is given up, or a second goes by until the rest of it comes.
      const { proxy, written } = await (late < 0 ? running : Promise.race([running, vi.advanceTimersByTimeAsync(1_000).then(() => running)]));
      expect([effort, late, written[1]![0]! > longest(row)]).toEqual([effort, late, late > 0]);
      if (late < 0) expect(proxy.costUsd()).toBeCloseTo(stand.billed(), 9);
      // Node's own limit of five minutes does not come before.
      for (const init of inits) expect(init.dispatcher).toBeDefined();
    }
  });
});

it("knows a request that never left from one that may have run", () => {
  const reset = { code: "ECONNRESET", message: "Client network socket disconnected before secure TLS connection was established" };
  // As Node 26 puts them.
  for (const cause of [{ code: "ENOTFOUND", syscall: "getaddrinfo" }, { code: "ECONNREFUSED", errors: [{ code: "ECONNREFUSED", syscall: "connect" }] }, { code: "UND_ERR_CONNECT_TIMEOUT" }, reset,
    // Someone else answered, as in a hotel's network.
    { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }, { code: "ERR_TLS_CERT_ALTNAME_INVALID" }, { code: "ERR_SSL_WRONG_VERSION_NUMBER" }]) expect(connectionOf(failed(cause)), cause.code).toBe("unsent");
  for (const cause of [{ code: "ECONNRESET", syscall: "read" }, { code: "ETIMEDOUT", syscall: "read" }, { code: "ENETUNREACH", syscall: "write" }, { code: "UND_ERR_SOCKET" }, { code: "UND_ERR_HEADERS_TIMEOUT" },
    { code: "UND_ERR_BODY_TIMEOUT" }, { code: "ERR_HTTP2_STREAM_ERROR" }]) expect(connectionOf(failed(cause)), cause.code).toBe("lost");
  for (const other of [failed({ message: "unexpected redirect" }), new TypeError("fetch failed"), new SyntaxError("Unexpected token"), new DOMException("", "AbortError"), null]) expect(connectionOf(other)).toBeNull();
});
