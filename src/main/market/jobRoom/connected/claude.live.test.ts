/**
 * The requests that a paid job makes to Claude, made to the provider itself and by the code that the job uses. The strict
 * stand-in (tests/fixtures/room-agent/claude-provider.ts) knows only what the provider's pages say. No room and no machine
 * is needed. It uses a little of a plan or a key, so it asks only when the file with the login is named:
 *
 *   AGENC_ASK_CLAUDE_LOGIN=~/.claude/.credentials.json npx vitest run src/main/market/jobRoom/connected/claude.live.test.ts --reporter=default
 *
 * On a Mac the login comes from `security find-generic-password -s "Claude Code-credentials" -w > <file>`. Other agents, each
 * with a file that holds the key: AGENC_ASK_CLAUDE_KEY (Pi with an Anthropic key), AGENC_ASK_OPENCODE_KEY and
 * AGENC_ASK_OPENCODE_GO_KEY. AGENC_ASK_CLAUDE_CHOICE=claude-fable-5-2:high asks another Claude.
 * It prints a line for each request, never the login.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { claudeProvider } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { claudeRoom } from "../../../../../tests/fixtures/room-agent/claude-room.js";
import { leastCents, reviewedModels, type PaidEffort, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { openCodeModel } from "../../paidModelLists.js";
import { parseClaudeStore } from "../../hostLogin/claude.js";
import { roomModelProxy } from "../acp/proxy.js";
import { verifyAcpLogin } from "../acp/verification.js";
import { runAgent } from "../testAgent.js";
import type { Block } from "./messages.js";
import { checkClaudeLogin, createProviderProxy } from "./provider.js";
import { providerFetch } from "./upstream.js";

const PROMPT = "Run `echo $((17 * 23))` in your shell. Then answer with the number it printed and nothing else.";
const words = (content: readonly Block[]): string => content.map(b => String(b.text ?? "")).join("");
type Kind = "login" | "pi-anthropic" | "opencode" | "opencode-go";
const WITH: Readonly<Record<Kind, string>> = { login: "a Claude Code login", "pi-anthropic": "an Anthropic API key", opencode: "an OpenCode key", "opencode-go": "an OpenCode Go key" };

async function ask(kind: Kind, secret: string, choice: PaidModelChoice, send: typeof fetch) {
  const lines: string[] = [], reads: Promise<unknown>[] = [], stop = new AbortController();
  let what = "", last: [string, RequestInit] | undefined;
  const told: typeof fetch = async (url, init) => {
    const response = await send(url, init), at = lines.push(what) - 1, copy = response.clone(), path = String(url).replace(/^https:\/\/[^/]+\//, "");
    if (path.endsWith("/messages")) last = [String(url), init!];
    reads.push(copy.text().catch(() => "").then(text => {
      const count = (name: string): string => [...text.matchAll(new RegExp(`"${name}":\\s?(\\d+)`, "g"))].at(-1)?.[1] ?? "none";
      const said = response.ok ? `input ${count("input_tokens")}, from the cache ${count("cache_read_input_tokens")}, into it ${count("cache_creation_input_tokens")}, output ${count("output_tokens")}`
        : text.replaceAll(secret, "<login>").replace(/\s+/g, " ").slice(0, 400);
      lines[at] += `: ${path} ${response.status}. ${said}`;
    }));
    return response;
  };
  const check = (model: PaidModelChoice) => kind === "login" ? checkClaudeLogin(secret, stop.signal, told, model) : verifyAcpLogin(kind, secret, told, undefined, model);
  try {
    what = "1 the check before a claim";
    const checked = await check(choice);
    let answer: string | null = null, little: number | null = null;
    what = "2 a job's first question";
    const next = () => { what = "3 the question after its command, with the thinking before it"; return "391"; };
    if (kind === "login") {
      const room = claudeRoom(createProviderProxy(secret, 500, stop.signal, told, { choice, firstPrompt: PROMPT }), PROMPT), asked = await room.ask();
      if (asked.stop === "tool_use") {
        room.take(asked, next);
        answer = words((await room.ask()).content);
      }
    } else answer = (await runAgent(kind, roomModelProxy(kind, secret, 500, stop.signal, told, { choice }), PROMPT, next)).answer;
    if (kind.startsWith("opencode")) return { checked, answer };
    const [url, asked] = last!;
    const again = (change: object, names?: string) => {
      const { stream: _stream, ...body } = JSON.parse(String(last![1].body)) as Record<string, unknown>;
      return told(url, { ...asked, signal: stop.signal, headers: { ...asked.headers as Record<string, string>, ...(names && { "anthropic-beta": names }) }, body: JSON.stringify({ ...body, ...change }) });
    };
    if (kind === "login") {
      const long = last;
      what = "4 the first question of a job with little money";
      const prompt = "Answer with the word ready.", room = claudeRoom(createProviderProxy(secret, leastCents("claude-code", choice, prompt.length), stop.signal, told, { choice, firstPrompt: prompt }), prompt, { system: "Many instructions. ".repeat(4_000) });
      little = (await room.ask()).status;
      what = "a short question with the login's name alone, as Haiku 4.5 is asked";
      await again({ max_tokens: 64 }, "oauth-2025-04-20");
      last = long;
    }
    what = "5 question 3 again for no answer, which keeps the conversation in the cache";
    const warm = await again({ max_tokens: 0 });
    what = "the check with a model that few accounts have";
    const other = await check({ model: { ...choice.model, id: "claude-mythos-5-2" } });
    return { checked, answer, warm: warm.status, little, other };
  } finally {
    await Promise.race([Promise.all(reads), new Promise(done => setTimeout(done, 5_000))]);
    stop.abort();
    console.log(`${choice.model.name}${choice.effort ? " at " + choice.effort : ""}, with ${WITH[kind]}\n${lines.join("\n")}`);
  }
}

const [id, effort] = (process.env.AGENC_ASK_CLAUDE_CHOICE ?? "claude-opus-5-6:max").split(":") as [string, PaidEffort | undefined];
const claude: PaidModelChoice = { model: reviewedModels.anthropic.find(row => row.id === id)!, ...(effort && { effort }) };
/** A model of OpenCode's own lists, as they stood on 2026-12-23. */
const listed = (list: "zen" | "go", id: string, effort: PaidEffort): PaidModelChoice =>
  ({ model: openCodeModel((JSON.parse(readFileSync(`tests/fixtures/paid-models/${list}.json`, "utf8")) as { data: { id: string }[] }).data.find(row => row.id === id))!, effort });
const all = { checked: "ok", answer: expect.stringContaining("391"), warm: 200 };

it.each(["login", "pi-anthropic"] as const)("asks the stand-in what it would ask the provider (%s)", async kind => {
  const secret = "sk-ant-api03-" + "fake-secret-of-this-test", known = reviewedModels.anthropic.map(row => row.id as string);
  const provider = claudeProvider((_asked, call) => call === 1 ? { thinks: [300], calls: [{ command: "echo $((17 * 23))" }] } : { thinks: [100], text: call === 2 ? "391" : "ready" },
    { [kind === "login" ? "login" : "key"]: secret, models: known });
  // Pi's check reads the model's own page.
  const send: typeof fetch = async (url, init) => {
    const page = /\/v1\/models\/(.+)$/.exec(String(url))?.[1];
    return page === undefined ? provider.send(url, init) : known.includes(page) ? Response.json({ id: page }) : Response.json({}, { status: 404 });
  };
  expect(await ask(kind, secret, { model: reviewedModels.anthropic[1], effort: "max" }, send)).toEqual({ ...all, little: kind === "login" ? 200 : null, other: kind === "login" ? "no-model" : "missing-entitlement" });
  expect(provider.paid.map(p => p.thinking)).toEqual(kind === "login" ? [0, 1, 0, 0] : [0, 1]);
  expect(provider.warmed).toMatchObject([{ cache_creation_input_tokens: 0 }]);
});

const { AGENC_ASK_CLAUDE_LOGIN: login, AGENC_ASK_CLAUDE_KEY: key, AGENC_ASK_OPENCODE_KEY: open, AGENC_ASK_OPENCODE_GO_KEY: go } = process.env;
const LONG = 1_800_000;
it.skipIf(!login)("asks Claude with a Claude Code login", async () => {
  const store = parseClaudeStore(readFileSync(login!, "utf8"));
  if (!store || store === "overflow") throw new Error("This file holds no Claude Code login.");
  expect(await ask("login", store.access, claude, providerFetch)).toMatchObject({ ...all, little: 200 });
}, LONG);
it.skipIf(!key)("asks Claude with an Anthropic API key", async () => {
  expect(await ask("pi-anthropic", readFileSync(key!, "utf8").trim(), claude, providerFetch)).toMatchObject(all);
}, LONG);
it.skipIf(!open)("asks Claude through OpenCode", async () => {
  expect(await ask("opencode", readFileSync(open!, "utf8").trim(), listed("zen", "claude-opus-5-6", "low"), providerFetch)).toEqual({ checked: "ok", answer: all.answer });
}, LONG);
it.skipIf(!go).each([["qwen3.8-max", "none"], ["claude-haiku-5-5", "low"]] as const)("asks %s through OpenCode's Go plan", async (id, effort) => {
  expect(await ask("opencode-go", readFileSync(go!, "utf8").trim(), listed("go", id, effort), providerFetch)).toEqual({ checked: "ok", answer: all.answer });
}, LONG);
