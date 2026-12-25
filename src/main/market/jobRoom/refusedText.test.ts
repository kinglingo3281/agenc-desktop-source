import { describe, expect, it, vi } from "vitest";
import { startingModels, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "./acp/proxy.js";
import { monotonicMs } from "./claimClock.js";
import { createCodexProxy } from "./connected/codex/responses.js";
import { createProviderProxy } from "./connected/provider.js";
import { runAgent, runCodex } from "./testAgent.js";
import { paidModel, planProvider } from "./testProviders.js";

const KEY = "fake-login-only-for-tests-0123456789";
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PLAN = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-login-for-a-whole-job";
const ORDER = "Write a note about something that the provider does not allow.";
const signal = new AbortController().signal;
const nous = startingModels.hermes;
const choiceOf = (id: string): PaidModelChoice => id === nous.model.id ? nous : { model: paidModel(id), effort: "low" };

interface Limits { readonly onLoginRefused: () => void; readonly deadline: number; readonly now?: () => number }
interface Job { readonly proxy: { finished(): boolean; loginRefused(): boolean; problem(): string | null }; run(): Promise<unknown> }
interface Case { readonly name: string; readonly provider: string; readonly model: string; readonly job: (send: typeof fetch, limits: Limits) => Job }
const agent = (id: ModelRoomAgent, provider: string, model: string): Case => ({ name: id, provider, model, job(send, limits) {
  const proxy = roomModelProxy(id, id === "pi-anthropic" ? "sk-ant-api03-" + KEY : KEY, 2_000, signal, send, { ...limits, choice: choiceOf(model) });
  return { proxy, run: () => runAgent(id, proxy, ORDER) };
} });
const codex = (id: "codex-api" | "codex-plan", provider: string, model: string): Case => ({ name: id, provider, model, job(send, limits) {
  const proxy = createCodexProxy(id, id === "codex-plan" ? PLAN : KEY, 2_000, signal, send, { ...limits, choice: choiceOf(model), model: model as "gpt-6-luna" });
  return { proxy, run: () => runCodex(proxy, ORDER) };
} });
const cases: Case[] = [
  agent("grok", "xAI", "grok-4.7"),
  agent("hermes", "Nous Portal", nous.model.id),
  agent("antigravity", "Google", "gemini-4-neon"),
  agent("pi-openai", "OpenAI", "gpt-6.2-sol"),
  agent("pi-anthropic", "Anthropic", "claude-opus-5-6"),
  codex("codex-api", "OpenAI", "gpt-6.2-sol"),
  codex("codex-plan", "ChatGPT", "gpt-6-luna"),
  { name: "claude-code", provider: "Claude", model: "claude-opus-5-6", job(send, limits) {
    const proxy = createProviderProxy(KEY, 2_000, signal, send, { ...limits, choice: choiceOf("claude-opus-5-6") });
    return { proxy, run: () => proxy.request({ method: "POST", host: "127.0.0.1:18321", path: "/v1/messages", authorization: "Bearer room-placeholder",
      body: { model: "claude-haiku-4-5-20251001", max_tokens: 1024, messages: [{ role: "user", content: ORDER }] } }) };
  } },
];
const named = cases.map(row => [row.name, row] as const);

/** What a provider answers to the check of a good login. */
function goodLogin(model: string): typeof fetch {
  const plan = planProvider(startingModels["codex-plan"].model, PLAN, ["ready"], { models: [{ slug: model, visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] });
  return async (to, init) => {
    const url = String(to), headers = new Headers(init?.headers);
    if (url.startsWith("https://chatgpt.com/")) return plan.send(to, init);
    if (url === "https://api.x.ai/v1/api-key")
      return Response.json({ api_key_disabled: false, api_key_blocked: false, team_blocked: false, acls: ["api-key:model:*", "api-key:endpoint:*"] });
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: model }] });
    if (url.endsWith("/models/" + model)) return Response.json({ id: model });
    if (/\/(?:count|input)_tokens$/.test(url)) return Response.json({ input_tokens: 9 });
    // An empty request: the key is looked at first, then what is missing.
    expect(init?.body).toBe("{}");
    if ((headers.get("x-goog-api-key") ?? headers.get("authorization"))!.endsWith("room-verification-invalid")) return Response.json({}, { status: 403 });
    return url.includes("googleapis.com")
      ? Response.json({ error: { status: "INVALID_ARGUMENT", message: "contents are required" } }, { status: 400 })
      : Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  };
}
/** A provider that answers `status` to every request with the order's words. All others are its login check. */
function refusing(status: number, check: typeof fetch) {
  const asked = { job: 0, check: 0 };
  const send: typeof fetch = async (url, init) => {
    if (!String(init?.body).includes(ORDER)) { asked.check++; return check(url, init); }
    asked.job++;
    return Response.json({ code: "The caller does not have permission to execute the specified operation", error: "Content violates usage guidelines." }, { status });
  };
  return { send, asked };
}
const start = ({ job }: Case, send: typeof fetch, now?: () => number) => {
  const onLoginRefused = vi.fn();
  return { ...job(send, { onLoginRefused, deadline: (now ?? monotonicMs)() + 30 * 60_000, ...(now && { now }) }), onLoginRefused };
};

describe("a provider that answers 403 to a job", () => {
  it.each(named)("keeps the login of %s when its own check still takes it", async (_name, row) => {
    const { send, asked } = refusing(403, goodLogin(row.model));
    const { proxy, run, onLoginRefused } = start(row, send);
    await run();
    expect(proxy.finished()).toBe(false);
    expect(proxy.problem()).toBe(row.provider + " answered 403");
    expect(proxy.loginRefused()).toBe(false);
    expect(onLoginRefused).not.toHaveBeenCalled();
    expect(asked.check).toBeGreaterThan(0);
  });

  it.each(named)("has refused the login of %s when the check says so", async (_name, row) => {
    for (const status of [401, 403]) {
      const { send } = refusing(403, async () => Response.json({}, { status }));
      const { proxy, run, onLoginRefused } = start(row, send);
      await run();
      expect(proxy.finished()).toBe(false);
      expect(proxy.loginRefused()).toBe(true);
      expect(onLoginRefused).toHaveBeenCalledOnce();
    }
  });

  it.each(named)("keeps the login of %s when the check cannot be made", async (_name, row) => {
    for (const check of [async () => { throw new TypeError("fetch failed"); }, async () => Response.json({}, { status: 503 })]) {
      const { send } = refusing(403, check);
      const { proxy, run, onLoginRefused } = start(row, send);
      await run();
      expect(proxy.problem()).toBe(row.provider + " answered 403");
      expect(proxy.loginRefused()).toBe(false);
      expect(onLoginRefused).not.toHaveBeenCalled();
    }
  });

  it("does not wait long for the check of a ChatGPT plan", async () => {
    let clock = 0;
    const { send, asked } = refusing(403, (_url, init) => new Promise((_answer, stop) => {
      init!.signal!.addEventListener("abort", () => stop(new Error("stopped")), { once: true });
      clock += 15_000;
    }));
    const { proxy, run, onLoginRefused } = start(cases.find(row => row.name === "codex-plan")!, send, () => clock);
    await run();
    expect(asked).toEqual({ job: 1, check: 1 });
    expect(proxy.problem()).toBe("ChatGPT answered 403");
    expect(onLoginRefused).not.toHaveBeenCalled();
  });
});

it.each(named)("a 401 to a job of %s is a refused login without another question", async (_name, row) => {
  const { send, asked } = refusing(401, goodLogin(row.model));
  const { proxy, run, onLoginRefused } = start(row, send);
  await run();
  expect(asked).toEqual({ job: 1, check: 0 });
  expect(proxy.loginRefused()).toBe(true);
  expect(onLoginRefused).toHaveBeenCalledOnce();
});
