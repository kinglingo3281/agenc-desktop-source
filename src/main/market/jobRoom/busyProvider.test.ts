import { describe, expect, it } from "vitest";
import { startingModels, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "./acp/proxy.js";
import { monotonicMs } from "./claimClock.js";
import { createCodexProxy } from "./connected/codex/responses.js";
import { patiently } from "./modelCall.js";
import { runAgent, runCodex, type RoomRun } from "./testAgent.js";
import { chatProvider, geminiProvider, paidModel, planProvider, responsesProvider, type Script, type StandIn } from "./testProviders.js";

const KEY = "fake-login-only-for-tests-0123456789";
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const SCRIPT: Script = [["ls /work"], ["echo hi > /work/outbox/note.txt"], "The note is in the outbox."];
const signal = new AbortController().signal;
const choiceOf = (id: string): PaidModelChoice => ({ model: paidModel(id), effort: "low" });
const minutes = (n: number) => monotonicMs() + n * 60_000;

interface Job { readonly proxy: { finished(): boolean; costUsd(): number; problem(): string | null }; run(): Promise<RoomRun> }
interface Case { readonly name: string; readonly provider: () => StandIn; readonly job: (send: typeof fetch, deadline: number) => Job }
const agent = (id: ModelRoomAgent, choice: PaidModelChoice, provider: Case["provider"]): Case => ({ name: id, provider, job(send, deadline) {
  const proxy = roomModelProxy(id, KEY, 2_000, signal, send, { choice, deadline });
  return { proxy, run: () => runAgent(id, proxy, "Write a note.") };
} });
const codex = (id: "codex-api" | "codex-plan", model: string, provider: Case["provider"]): Case => ({ name: id, provider, job(send, deadline) {
  const proxy = createCodexProxy(id, id === "codex-plan" ? PLAN : KEY, 2_000, signal, send, { choice: choiceOf(model), model: model as "gpt-6-luna", deadline });
  return { proxy, run: () => runCodex(proxy, "Write a note.") };
} });
const OPENAI = "https://api.openai.com/v1/responses";
const cases: Case[] = [
  agent("grok", choiceOf("grok-4.7"), () => chatProvider("grok", paidModel("grok-4.7"), KEY, SCRIPT, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" })),
  agent("antigravity", choiceOf("gemini-4-neon"), () => geminiProvider("antigravity", paidModel("gemini-4-neon"), KEY, SCRIPT, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon")),
  agent("pi-openai", choiceOf("gpt-6.2-sol"), () => responsesProvider("pi-openai", paidModel("gpt-6.2-sol"), KEY, SCRIPT, { url: OPENAI, counts: true })),
  codex("codex-api", "gpt-6.2-sol", () => responsesProvider("codex-api", paidModel("gpt-6.2-sol"), KEY, SCRIPT, { url: OPENAI, counts: true, parallel: true })),
  codex("codex-plan", "gpt-6-luna", () => planProvider(startingModels["codex-plan"].model, PLAN, SCRIPT, {})),
];
const named = cases.map(row => [row.name, row] as const);

/** The provider, busy at first for every call: `times` refusals before each answer. */
function busy(provider: StandIn, times: number, refuse: () => Response | Promise<Response>) {
  let left = times, refused = 0;
  const send = (async (url, init) => {
    if (left-- > 0) { refused++; return refuse(); }
    left = times;
    return provider.send(url, init);
  }) as typeof fetch;
  return { send, refused: () => refused };
}
const refusal = (status: number, error: object, after = "0") => () => Response.json({ error }, { status, headers: { "retry-after": after } });

describe("a provider that is busy while a job runs", () => {
  it.each(named)("is asked again, and the job of %s goes on", async (_name, { provider, job }) => {
    for (const status of [429, 500, 503]) {
      const stand = provider(), { send, refused } = busy(stand, 2, refusal(status, { code: "rate_limit_exceeded" }));
      const { proxy, run } = job(send, minutes(30));
      const { answer, ran } = await run();
      expect(proxy.problem()).toBeNull();
      expect(answer).toBe("The note is in the outbox.");
      expect(ran).toHaveLength(2);
      expect(refused()).toBe(6);
      expect(proxy.finished()).toBe(true);
      // A refused call costs nothing.
      expect(proxy.costUsd()).toBeCloseTo(stand.billed(), 9);
    }
  });

  it.each(named)("is asked once by %s when waiting changes nothing", async (_name, { provider, job }) => {
    for (const [refuse, deadline] of [
      // The account has no money left.
      [refusal(429, { type: "insufficient_quota", code: "insufficient_quota" }), minutes(30)],
      // It says itself that the job ends before.
      [refusal(429, { code: "rate_limit_exceeded" }, "7200"), minutes(30)],
      [refusal(503, {}), monotonicMs() + 30_000],
    ] as const) {
      const { send, refused } = busy(provider(), 100, refuse);
      const { proxy, run } = job(send, deadline);
      expect((await run()).answer).toBeNull();
      expect(refused()).toBe(1);
      expect(proxy.problem()).toMatch(/ answered (?:429|503)/);
      expect(proxy.finished()).toBe(false);
    }
  });

  it("is asked again after a failure only when the model cannot have worked for it", async () => {
    const asked = async (status: number, takes: number) => {
      let clock = 0, times = 0;
      const send = (async () => { clock += takes; return new Response("", { status: ++times < 3 ? status : 200, headers: { "retry-after": "0" } }); }) as typeof fetch;
      const response = await patiently(send, 60 * 60_000, () => clock, () => true)("https://example.com/", {});
      return [response.status, times];
    };
    expect(await asked(504, 40_000)).toEqual([504, 1]);
    expect(await asked(504, 1_000)).toEqual([200, 3]);
    expect(await asked(503, 40_000)).toEqual([200, 3]);
    expect(await asked(400, 10)).toEqual([400, 1]);
  });
});
