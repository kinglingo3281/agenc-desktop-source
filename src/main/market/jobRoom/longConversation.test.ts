import { describe, expect, it } from "vitest";
import type { PaidModelChoice } from "../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "./acp/proxy.js";
import { chatPath, gatewayHost } from "./acp/profiles.js";
import { createCodexProxy } from "./connected/codex/responses.js";
import { insteadOf } from "./roomFull.js";
import { runAgent, runCodex, type RoomRun } from "./testAgent.js";
import { chatProvider, geminiProvider, messagesProvider, paidModel, planProvider, responsesProvider, type Script, type StandIn } from "./testProviders.js";

const KEY = "fake-login-only-for-tests-0123456789", CLAUDE_KEY = "sk-ant-api03-" + KEY;
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const signal = new AbortController().signal;
const low = (id: string): PaidModelChoice => ({ model: paidModel(id), effort: "low" });
const NEARLY_FULL = "nearly as long as the job room can hold";
/** The output of one command: 24 KB of source code. What the host puts in a command's place is an echo. */
const output = (command = "") => command.startsWith("echo") ? command : "const total = items.reduce((sum, item) => sum + item.price, 0);\n".repeat(375);

interface Proxy { finished(): boolean; problem(): string | null; costUsd(): number }
type Case = readonly [name: string, stand: (script: Script) => StandIn, run: (send: typeof fetch) => { proxy: Proxy; job: Promise<RoomRun> }];
const agent = (id: ModelRoomAgent, model: string, key: string, stand: (script: Script) => StandIn): Case => [id, stand, send => {
  const proxy = roomModelProxy(id, key, 20_000, signal, send, { choice: low(model) });
  return { proxy, job: runAgent(id, proxy, "Review this repository.", output) };
}];
const codex = (id: "codex-api" | "codex-plan", model: string, stand: (script: Script) => StandIn): Case => [id, stand, send => {
  const proxy = createCodexProxy(id, id === "codex-plan" ? PLAN : KEY, 20_000, signal, send, { choice: low(model), model: model as "gpt-6-luna" });
  // The room's Codex asks the host before each command, which answers with the one that runs (connected/run.ts).
  return { proxy, job: runCodex(proxy, "Review this repository.", command => output(insteadOf(command, ...proxy.beforeCommand()) ?? command)) };
}];
const OPENAI = "https://api.openai.com/v1/responses", GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon";
const cases: Case[] = [
  agent("grok", "grok-4.7", KEY, script => chatProvider("grok", paidModel("grok-4.7"), KEY, script, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" })),
  agent("antigravity", "gemini-4-carbon", KEY, script => geminiProvider("antigravity", paidModel("gemini-4-carbon"), KEY, script, GEMINI)),
  agent("pi-anthropic", "claude-opus-5-6", CLAUDE_KEY, script => messagesProvider("pi-anthropic", paidModel("claude-opus-5-6"), CLAUDE_KEY, script, { url: "https://api.anthropic.com/v1/messages" })),
  agent("pi-openai", "gpt-6.2-sol", KEY, script => responsesProvider("pi-openai", paidModel("gpt-6.2-sol"), KEY, script, { url: OPENAI, counts: true })),
  codex("codex-api", "gpt-6.2-sol", script => responsesProvider("codex-api", paidModel("gpt-6.2-sol"), KEY, script, { url: OPENAI, counts: true, parallel: true })),
  codex("codex-plan", "gpt-6-luna", script => planProvider(paidModel("gpt-6-luna"), PLAN, script, {})),
];

describe("a job whose conversation grows as long as the room can hold", () => {
  it.each(cases)("%s hears of it in time and delivers what it has", async (_name, stand, start) => {
    // The model reads one file after another until it is told to come to an end.
    let told = false;
    const script = new Proxy([], { get: (_, turn) => told ? "The review of what I read." : [`cat src/file-${String(turn)}.ts`] }) as unknown as Script;
    const provider = stand(script);
    const { proxy, job } = start((url, init) => {
      told ||= String(init?.body).includes(NEARLY_FULL);
      return provider.send(url, init);
    });
    const { answer, ran, seen } = await job;
    expect(proxy.problem()).toBeNull();
    expect(answer).toBe("The review of what I read.");
    expect(provider.refusals).toEqual([]);
    expect(proxy.finished()).toBe(true);
    // Not before the room is nearly full, and the room itself hears nothing of it.
    expect(ran.length).toBeGreaterThan(12);
    expect(seen).not.toContain(NEARLY_FULL);
    expect(proxy.costUsd()).toBeCloseTo(provider.billed(), 9);
  });

  it.each(cases)("%s delivers too when its model reads on after that", async (_name, stand, start) => {
    // The model only stops when nothing runs any more.
    let over = false;
    const script = new Proxy([], { get: (_, turn) => over ? "The review of what I read." : [`cat src/file-${String(turn)}.ts`] }) as unknown as Script;
    const provider = stand(script);
    const { proxy, job } = start((url, init) => {
      over ||= String(init?.body).includes("This command was not run: this conversation");
      return provider.send(url, init);
    });
    const { answer, ran, statuses } = await job;
    expect(proxy.problem()).toBeNull();
    expect(answer).toBe("The review of what I read.");
    expect(provider.refusals).toEqual([]);
    expect(proxy.finished()).toBe(true);
    expect(statuses.every(status => status === 200)).toBe(true);
    // 416 KB of conversation, then one command that did not run.
    expect(ran.length).toBeGreaterThan(16);
    expect(ran.length).toBeLessThan(20);
  });

  it.each(cases.slice(0, 3))("%s hears of it too when it asked for many commands at once", async (_name, stand, start) => {
    // Thirty files in one answer are 720 KB, and the room asks nobody between them.
    let told = false;
    const script = new Proxy([], { get: () => told ? "The review of what I read." : Array.from({ length: 30 }, (_, i) => `cat src/file-${i}.ts`) }) as unknown as Script;
    const provider = stand(script);
    const { proxy, job } = start((url, init) => {
      told ||= String(init?.body).includes(NEARLY_FULL);
      return provider.send(url, init);
    });
    const { answer, ran } = await job;
    expect(proxy.problem()).toBeNull();
    expect(answer).toBe("The review of what I read.");
    // Its own answer went back whole, with a result for each of the thirty.
    expect(provider.refusals).toEqual([]);
    expect(ran).toHaveLength(30);
    expect(ran.filter(command => command.startsWith("cat")).length).toBeGreaterThan(12);
    expect(ran.at(-1)).toContain("was not run");
    expect(proxy.finished()).toBe(true);
  });

  it("Codex counts the commands of one answer, of which its room asks the host one by one", async () => {
    // Its room hands on 8 KB of each output. This model asks for forty files, and for forty more, until nothing runs any more.
    let over = false, commands = 0;
    const said = new Set<string>();
    const script = new Proxy([], { get: () => over ? "The review of what I read." : Array.from({ length: 40 }, (_, i) => `cat src/file-${i}.ts`) }) as unknown as Script;
    const provider = responsesProvider("codex-api", paidModel("gpt-6.2-sol"), KEY, script, { url: OPENAI, counts: true, parallel: true });
    const proxy = createCodexProxy("codex-api", KEY, 20_000, signal, (url, init) => {
      over ||= String(init?.body).includes("This command was not run: this conversation");
      return provider.send(url, init);
    }, { choice: low("gpt-6.2-sol") });
    const { answer, statuses } = await runCodex(proxy, "Review this repository.", command => {
      const instead = insteadOf(command, ...proxy.beforeCommand());
      if (instead === null) commands++;
      else said.add(instead);
      return output(instead ?? command).slice(0, 8192);
    });
    expect(proxy.problem()).toBeNull();
    expect(answer).toBe("The review of what I read.");
    expect(provider.refusals).toEqual([]);
    expect(statuses.every(status => status === 200)).toBe(true);
    // The rest of the first forty it could ask for again, and it had more than 300 KB of files in the end.
    expect([...said]).toEqual([expect.stringContaining("Ask for it again if you still need it."), expect.stringContaining("Give your final answer now")]);
    expect(commands).toBeGreaterThan(38);
    expect(commands).toBeLessThan(52);
    expect(proxy.finished()).toBe(true);
  });

  it("counts the messages too", async () => {
    const heard: string[] = [];
    for (const commands of [400, 500]) {
      const proxy = roomModelProxy("grok", KEY, 2_000, signal, async (_url, init) => {
        heard.push(JSON.parse(String(init?.body)).messages.at(-1).content);
        return Response.json({ model: "grok-4.7", choices: [{ index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 } });
      }, { choice: low("grok-4.7") });
      const id = (i: number) => "call_" + i.toString(16).padStart(32, "0");
      const messages = [{ role: "system", content: "You work in a room." }, { role: "user", content: "Review it." }, ...Array.from({ length: commands }, (_, i) => [
        { role: "assistant", content: "", tool_calls: [{ id: id(i), type: "function", function: { name: "run_terminal_command", arguments: '{"command":"ls"}' } }] },
        { role: "tool", tool_call_id: id(i), content: "ok" }]).flat()];
      expect((await proxy.request({ method: "POST", host: gatewayHost, path: chatPath, authorization: "Bearer room-placeholder",
        body: { model: "grok-4.7", messages, tools: [{ type: "function", function: { name: "run_terminal_command", parameters: {} } }] } })).status).toBe(200);
    }
    expect(heard).toEqual(["ok", expect.stringMatching(new RegExp("^ok\\n\\n.*" + NEARLY_FULL))]);
  });
});
