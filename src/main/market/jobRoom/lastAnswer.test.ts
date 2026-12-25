import { describe, expect, it } from "vitest";
import { claudeProvider } from "../../../../tests/fixtures/room-agent/claude-provider.js";
import { claudeRoom } from "../../../../tests/fixtures/room-agent/claude-room.js";
import { leastCents, usedTicks, type PaidEffort, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { ModelRoomAgent, PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "./acp/proxy.js";
import { createCodexProxy } from "./connected/codex/responses.js";
import { countedUsage } from "./connected/messages.js";
import { createProviderProxy } from "./connected/provider.js";
import { runAgent, runCodex, type RoomRun } from "./testAgent.js";
import { chatProvider, geminiProvider, messagesProvider, paidModel, planProvider, responsesProvider, type Script, type StandIn } from "./testProviders.js";

const KEY = "fake-login-only-for-tests-0123456789", CLAUDE_KEY = "sk-ant-api03-" + KEY;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const signal = new AbortController().signal, MINUTE = 60_000;
/** The model at this effort, or at the most that it has. */
const at = (id: string, effort: PaidEffort | "most" = "low"): PaidModelChoice => ({ model: paidModel(id), effort: effort === "most" ? paidModel(id).efforts.at(-1)! : effort });
const NEARLY_OVER = "this job has little time or money left";
/** 6 KB of source code. */
const OUTPUT = "const total = items.reduce((sum, item) => sum + item.price, 0);\n".repeat(94);

interface Proxy { finished(): boolean; problem(): string | null; costUsd(): number }
interface Limits { readonly cents: number; readonly effort?: "most"; readonly deadline?: number; readonly now?: () => number; readonly log?: (line: string) => void }
type Case = readonly [name: string, stand: (script: Script) => StandIn, run: (send: typeof fetch, limits: Limits, ran: () => string) => { proxy: Proxy; job: Promise<Pick<RoomRun, "answer" | "seen">> }];
const agent = (id: ModelRoomAgent, model: string, key: string, stand: (script: Script) => StandIn): Case => [id, stand, (send, { cents, effort, ...limits }, ran) => {
  const proxy = roomModelProxy(id, key, cents, signal, send, { choice: at(model, effort), ...limits });
  return { proxy, job: runAgent(id, proxy, "Review this repository.", ran) };
}];
const codex = (id: "codex-api" | "codex-plan", model: string, stand: (script: Script) => StandIn): Case => [id, stand, (send, { cents, effort, ...limits }, ran) => {
  const proxy = createCodexProxy(id, id === "codex-plan" ? PLAN : KEY, cents, signal, send, { choice: at(model, effort), model: model as "gpt-6-luna", ...limits });
  return { proxy, job: runCodex(proxy, "Review this repository.", ran) };
}];
const claude: Case = ["claude-code", script => {
  const provider = claudeProvider((_body, call) => { const step = script[call - 1]!; return typeof step === "string" ? { thinks: [100], text: step } : { thinks: [100], calls: step.map(command => ({ command })) }; }, { login: KEY });
  return { asked: [], refusals: provider.refusals, send: provider.send,
    billed: () => provider.paid.reduce((ticks, { usage }) => ticks + usedTicks("claude-code", paidModel("claude-opus-5-6"), countedUsage(usage)!), 0) / 1e10 };
}, (send, { cents, effort, ...limits }, ran) => {
  const proxy = createProviderProxy(KEY, cents, signal, send, { choice: at("claude-opus-5-6", effort), ...limits });
  const room = claudeRoom(proxy, "Review this repository.");
  return { proxy, job: (async () => {
    let seen = "";
    for (let i = 0; i < 100; i++) {
      const answer = await room.ask();
      if (answer.status !== 200) return { answer: null, seen };
      seen += JSON.stringify(answer.content);
      room.take(answer, ran);
      if (answer.stop === "end_turn") return { answer: answer.content.map(b => String(b.text)).join(""), seen };
    }
    throw new Error("The model never ended.");
  })() };
}];
const OPENAI = "https://api.openai.com/v1/responses";
const cases: Case[] = [
  claude,
  agent("pi-anthropic", "claude-opus-5-6", CLAUDE_KEY, script => messagesProvider("pi-anthropic", paidModel("claude-opus-5-6"), CLAUDE_KEY, script, { url: "https://api.anthropic.com/v1/messages" })),
  agent("grok", "grok-4.7", KEY, script => chatProvider("grok", paidModel("grok-4.7"), KEY, script, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" })),
  agent("antigravity", "gemini-4-carbon", KEY, script => geminiProvider("antigravity", paidModel("gemini-4-carbon"), KEY, script, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon")),
  agent("pi-openai", "gpt-6.2-sol", KEY, script => responsesProvider("pi-openai", paidModel("gpt-6.2-sol"), KEY, script, { url: OPENAI, counts: true })),
  codex("codex-api", "gpt-6.2-sol", script => responsesProvider("codex-api", paidModel("gpt-6.2-sol"), KEY, script, { url: OPENAI, counts: true, parallel: true })),
  codex("codex-plan", "gpt-6-luna", script => planProvider(paidModel("gpt-6-luna"), PLAN, script, {})),
];

/** A model that reads one file after another until it is told to come to an end. `each` runs with every command. */
async function review([, stand, start]: Case, limits: Limits, each = () => {}) {
  let told = false, commands = 0;
  const script = new Proxy([], { get: (_, turn) => told ? "The review of what I read." : [`cat src/file-${String(turn)}.ts`] }) as unknown as Script;
  const provider = stand(script);
  const { proxy, job } = start((url, init) => { told ||= String(init?.body).includes(NEARLY_OVER); return provider.send(url, init); }, limits, () => { commands++; each(); return OUTPUT; });
  const { answer, seen } = await job;
  expect(provider.refusals).toEqual([]);
  expect(proxy.problem()).toBeNull();
  expect(answer).toBe("The review of what I read.");
  expect(proxy.finished()).toBe(true);
  // What it costs is what the provider bills, and within the job's money. The room hears nothing of the words.
  expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
  expect(proxy.costUsd()).toBeLessThanOrEqual(limits.cents / 100);
  expect(seen).not.toContain(NEARLY_OVER);
  return commands;
}

describe("a job that comes to the end of its limits", () => {
  it.each(cases.map(row => [row[0], row] as const))("%s: the model hears of its time while it can still answer", async (_name, row) => {
    let clock = 0;
    // 13 minutes at low effort, and every command takes one.
    const commands = await review(row, { cents: 10_000, deadline: 13 * MINUTE, now: () => clock }, () => { clock += MINUTE; });
    expect(commands).toBe(11);
  });

  it.each(cases.map(row => [row[0], row] as const))("%s: the model hears of its money while it can still answer", async (name, row) => {
    // A dear model's first call needs about 30 cents here, the cheapest one's about 2.
    const cents = name === "codex-plan" ? 2 : name === "grok" ? 22 : name === "claude-code" || name === "pi-anthropic" ? 60 : name === "antigravity" ? 60 : 24;
    expect(await review(row, { cents })).toBeGreaterThan(2);
  });

  // The first paid job at max effort had little more than its first call needs, and ended after three (2026-12-24).
  const MODEL: Record<string, string> = { "claude-code": "claude-opus-5-6", "pi-anthropic": "claude-opus-5-6", grok: "grok-4.7", antigravity: "gemini-4-carbon", "pi-openai": "gpt-6.2-sol", "codex-api": "gpt-6.2-sol", "codex-plan": "gpt-6-luna" };
  it.each(cases.map(row => [row[0], row] as const))("%s: works and answers at the most effort of its model, with a fifth more than its first call needs", async (name, row) => {
    const lines: string[] = [], cents = Math.ceil(leastCents(name as PaidRoomAgent, at(MODEL[name]!, "most")) * 1.2);
    expect(await review(row, { cents, effort: "most", log: line => lines.push(line) })).toBeGreaterThan(2);
    expect(lines).toEqual([]);
  });
});
