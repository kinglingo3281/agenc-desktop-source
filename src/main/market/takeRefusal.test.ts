/**
 * 0.1.23 (mainnet test of 0.1.22), on a tester's Linux PC, with the ChatGPT plan as the agent for
 * paid jobs (switched off in 0.1.22), Settings > Market and Home said "Not available in this version. ...". A take of
 * T10 from a chat was refused before any money moved, as it should be, but the chat's answer read the wallet's
 * "Market could not verify this task or simulate the claim. Try again.": the room's check had refused it, and kept its
 * sentence for Desktop. A take the room's check or its setup stops now says what Settings and Home say, in the chat's
 * answer, on the card's yes, and in a job looked up by its address; a refusal about the job or the agent keeps the
 * wallet's words.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import type { MarketCallResult } from "../../shared/market.js";
import { CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE } from "../../shared/paidAgent.js";
import { modelsFor, startingModels, type PaidModelChoice } from "../../shared/paidModels.js";
import type { PaidAgentChoice } from "../../shared/paidRoomAgents.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { keepRoomCheckResult, readRoomCheckFailure } from "./jobFailure.js";
import { MarketHost } from "./marketHost.js";
import { registerMarketTools, type MarketToolHost } from "./marketTools.js";
import { roomTakeRefusal, WALLET_ROOM_REFUSED, WALLET_TAKE_UNVERIFIED, withTakeWords } from "./roomNotReady.js";

const ROOM_CHECK_DID_NOT_PASS = "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";
const LOGIN = "The selected agent needs its job room login.";
const GAVE_BACK = "This agent gave this job back, so it cannot take the same job again.";

vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));

/** Market's host with Settings' state as a stand-in: no wallet runs, no login or key is read. */
function host(options: { choice?: PaidAgentChoice; model?: PaidModelChoice; kept?: { line: string; at: number } | null; paired?: string } = {}) {
  return new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-take-refusal-")),
    resolveService: () => null,
    resolveNode: () => null,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    paidAgentState: () => ({ choice: options.choice ?? "claude-code", available: true, ...(options.model && { model: options.model }) }),
    paidJobKeyMissing: () => false,
    earningChoice: { takeJobs: () => true, setTakeJobs: () => {}, environment: () => null, room: () => ({ available: true }) },
    // The room's check keeps its sentence when it refuses; a take asked later than that sees none of it.
    roomCheckFailure: (since?: number) => options.kept && (since === undefined || options.kept.at >= since) ? options.kept.line : null,
    roomCheck: () => options.kept ? { ok: false, said: options.kept.line } : null,
    ...(options.paired && { pairedExecutor: () => ({ agentId: options.paired!, executor: { argv: ["node", "/x", "peer-job"], mode: "sandboxed", envAllowlist: [], timeoutMs: 1 } }) }),
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  } as never);
}

describe("whose refusal of a take it is", () => {
  it("tells the room's refusal from a failed read and from a refusal about the job or the agent", () => {
    expect(roomTakeRefusal(WALLET_ROOM_REFUSED)).toBe("room");
    expect(roomTakeRefusal("executor exited with code 78 — task execution failed, nothing submitted")).toBe("room");
    expect(roomTakeRefusal(WALLET_TAKE_UNVERIFIED)).toBe("unverified");
    expect(roomTakeRefusal("Anything at all.", "unavailable")).toBe("unverified");
    expect(roomTakeRefusal("This job needs tools the selected room cannot use.", "room")).toBe("job-room");
    expect(roomTakeRefusal("This job needs tools the selected room cannot use.")).toBeNull();
    expect(roomTakeRefusal(GAVE_BACK, "released")).toBeNull();
    expect(roomTakeRefusal("This task no longer accepts direct claims.")).toBeNull();
  });
});

describe("the words a take the room refused gets", () => {
  const asked = 1_000_000;

  // Whether the ChatGPT plan takes paid jobs is one switch (`CODEX_PLAN_PAID_JOBS`, off in 0.1.23 and 0.1.24, on in
  // every release from 0.1.25): its line is said only while the plan takes no paid jobs (a throwaway test build with
  // AGENC_CODEX_PLAN_PAID_JOBS=0), and a plan agent's refused take is otherwise said as any agent's is. Each test runs in
  // its own state.
  it.skipIf(CODEX_PLAN_PAID_JOBS)("says the ChatGPT plan's line while the plan takes no paid jobs, for every refusal of the room's, as Settings does", () => {
    const h = host({ choice: "codex-plan", kept: { line: CODEX_PLAN_UNAVAILABLE, at: asked + 50 } });
    // T10: the 0.1.22 wallet said it could not verify the task; a 0.1.23 wallet says the room refused.
    expect(h.takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBe(CODEX_PLAN_UNAVAILABLE);
    expect(h.takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked)).toBe(CODEX_PLAN_UNAVAILABLE);
    // Refused before the room's check ran (a job paying less than the plan's first call): the same line.
    expect(h.takeRefusal("agent_1", "The first model turn exceeds this job's allowance.", asked, "room")).toBe(CODEX_PLAN_UNAVAILABLE);
    expect(host({ choice: "codex-plan" }).takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBe(CODEX_PLAN_UNAVAILABLE);
    // A refusal about the job or the agent keeps its own words.
    expect(h.takeRefusal("agent_1", GAVE_BACK, asked, "released")).toBeNull();
    expect(h.takeRefusal("agent_1", "This task no longer accepts direct claims.", asked)).toBeNull();
    // A paired seller's jobs run on its peer, not on the plan.
    expect(host({ choice: "codex-plan", paired: "agent_pair" }).takeRefusal("agent_pair", WALLET_ROOM_REFUSED, asked)).toBe(ROOM_CHECK_DID_NOT_PASS);
  });

  it.runIf(CODEX_PLAN_PAID_JOBS)("while the ChatGPT plan takes paid jobs, says what its room's check kept, as for any agent", () => {
    const h = host({ choice: "codex-plan", kept: { line: LOGIN, at: asked + 50 } });
    expect(h.takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBe(LOGIN);
    expect(h.takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked)).toBe(LOGIN);
    // A job paying less than the plan's first call is the room's own sentence about that job: the wallet's words stay.
    expect(h.takeRefusal("agent_1", "The first model turn exceeds this job's allowance.", asked, "room")).toBeNull();
    // With nothing kept: the general line for the room's refusal, the wallet's words for a failed read.
    expect(host({ choice: "codex-plan" }).takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked)).toBe(ROOM_CHECK_DID_NOT_PASS);
    expect(host({ choice: "codex-plan" }).takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBeNull();
    expect(h.takeRefusal("agent_1", GAVE_BACK, asked, "released")).toBeNull();
  });

  it("names the model that a job pays too little for, and what to do", () => {
    const opus = modelsFor("claude-code").find(({ id }) => id === "claude-opus-5-6")!, haiku = startingModels["claude-code"];
    const says = (options: Parameters<typeof host>[0], agent = "agent_1") => host(options).takeRefusal(agent, "This job pays too little for the model chosen for paid jobs.", asked, "room");
    expect(says({ model: { model: opus, effort: "max" } })).toBe("This job pays too little for Claude Opus 5.6, max effort. Choose a cheaper model or less effort in Settings > Market.");
    expect(says({ model: { model: opus, effort: "low" } })).toBe("This job pays too little for Claude Opus 5.6, low effort. Choose a cheaper model in Settings > Market.");
    expect(says({ model: haiku })).toBe("This job pays too little for Claude Haiku 4.5. Choose a cheaper model in Settings > Market.");
    expect(says({ choice: "core" })).toBe("This job pays too little for the model in Settings > Providers. Choose a cheaper one there, or less effort in Settings > Market.");
    // A paired seller's peer has a model of its own.
    expect(says({ model: haiku, paired: "agent_pair" }, "agent_pair")).toBeNull();
    // It is no failure of the room: nothing that its check kept is said in its place.
    expect(says({ model: haiku, kept: { line: LOGIN, at: asked + 10 } })).toContain("pays too little");
    // The price for a picked job and the yes to it bring the same sentence, without a code.
    const refused: MarketCallResult = { ok: false, error: { code: "NOT_ALLOWED", message: "This job pays too little for the model chosen for paid jobs.", retryable: true } };
    const seller = host({ model: haiku });
    for (const [method, params] of [["work.quote", { action: "claim" }], ["work.decide", { id: "work_1", approve: true }]] as const)
      expect(withTakeWords(method, params, refused, (said, code) => seller.takeRefusal("agent_1", said, asked, code)))
        .toMatchObject({ ok: false, error: { message: "This job pays too little for Claude Haiku 4.5. Choose a cheaper model in Settings > Market." } });
  });

  it("says the sentence the room's check kept for this take, and the general line when it kept none", () => {
    const fresh = host({ kept: { line: LOGIN, at: asked + 10 } });
    expect(fresh.takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked)).toBe(LOGIN);
    expect(fresh.takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBe(LOGIN);
    // A sentence kept before this take was asked is an earlier check's, not this one's.
    const stale = host({ kept: { line: LOGIN, at: asked - 60_000 } });
    expect(stale.takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked)).toBe(ROOM_CHECK_DID_NOT_PASS);
    // "Could not verify" with no sign of the room is a failed read: the wallet's words stay.
    expect(stale.takeRefusal("agent_1", WALLET_TAKE_UNVERIFIED, asked)).toBeNull();
    // The room's own sentence about this one job stays, and so does a sentence for people the room already gave.
    expect(fresh.takeRefusal("agent_1", "This job needs tools the selected room cannot use.", asked, "room")).toBeNull();
    // The no-key sentence the room's check keeps reads as a sentence.
    const noKey = host({ kept: { line: "the seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market", at: asked } });
    expect(noKey.takeRefusal("agent_1", WALLET_ROOM_REFUSED, asked))
      .toBe("The seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market.");
  });

  it("reads only the sentence of a check that started since the take was asked", () => {
    const scope = "claude-code:" + "a".repeat(64);
    const now = Date.now();
    const rooms = mkdtempSync(join(tmpdir(), "agenc-room-check-"));
    keepRoomCheckResult(rooms, { started: now - 1_000, scope }, { ok: false, said: LOGIN });
    expect(readRoomCheckFailure(rooms, scope, now - 5_000)).toBe(LOGIN);
    expect(readRoomCheckFailure(rooms, scope)).toBe(LOGIN);
    const earlier = mkdtempSync(join(tmpdir(), "agenc-room-check-"));
    keepRoomCheckResult(earlier, { started: now - 60_000, scope }, { ok: false, said: LOGIN });
    expect(readRoomCheckFailure(earlier, scope, now)).toBeNull();
    expect(readRoomCheckFailure(earlier, scope)).toBe(LOGIN);
  });
});

describe("where the room's words are said", () => {
  it("explains an empty browse from this check and a service still blocking it from launch", () => {
    const hostNow = host({ kept: { line: LOGIN, at: 100 } });
    const list = (message: string, asked: number) => withTakeWords("work.list", { agentId: "seller" },
      { ok: true, result: { jobs: [], next: null, held: null, roomFailure: message } },
      (said, code) => hostNow.takeRefusal("seller", said, asked, code));
    expect(list(WALLET_ROOM_REFUSED, 99)).toMatchObject({ result: { roomFailure: LOGIN } });
    expect(list(WALLET_ROOM_REFUSED, 101)).not.toMatchObject({ result: { roomFailure: LOGIN } });
    const blocked = "The service failed its job room check.";
    expect(list(blocked, 101)).toMatchObject({ result: { roomFailure: LOGIN } });
    expect(hostNow.takeRefusal("seller", blocked, 101)).toBe(LOGIN);
    expect(host({ paired: "peer", kept: { line: LOGIN, at: 100 } }).takeRefusal("peer", blocked, 101)).toBeNull();
    expect(host({ kept: { line: "private details", at: 100 } }).takeRefusal("seller", blocked, 101)).not.toBe("private details");
  });

  const line = (said: string, code?: string) => roomTakeRefusal(said, code) === null ? null : CODEX_PLAN_UNAVAILABLE;
  const refused = (message: string): MarketCallResult => ({ ok: false, error: { code: "NOT_ALLOWED", message, retryable: true } });

  it("on the owner's take: its quote, the yes to it, and a job looked up by address, never anything else", () => {
    expect(withTakeWords("work.quote", { action: "claim" }, refused(WALLET_TAKE_UNVERIFIED), line))
      .toEqual({ ok: false, error: { code: "NOT_ALLOWED", message: CODEX_PLAN_UNAVAILABLE, retryable: true } });
    expect(withTakeWords("work.decide", { id: "work_1", approve: true }, refused(WALLET_ROOM_REFUSED), line))
      .toMatchObject({ ok: false, error: { message: CODEX_PLAN_UNAVAILABLE } });
    const page = { jobs: [], next: null, held: null, eligibility: { task: "T10", code: "unavailable", message: WALLET_TAKE_UNVERIFIED, retryable: true } };
    expect(withTakeWords("work.list", { agentId: "agent_1", task: "T10" }, { ok: true, result: page }, line))
      .toEqual({ ok: true, result: { ...page, eligibility: { ...page.eligibility, message: CODEX_PLAN_UNAVAILABLE } } });
    // A give-back, a submit, a no, an answer that went through and someone else's refusal are the wallet's as they are.
    for (const [method, params, answer] of [
      ["work.quote", { action: "release" }, refused(WALLET_ROOM_REFUSED)],
      ["work.quote", { action: "submit" }, refused(WALLET_ROOM_REFUSED)],
      ["work.decide", { id: "work_1", approve: false }, refused(WALLET_ROOM_REFUSED)],
      ["work.quote", { action: "claim" }, { ok: true, result: { id: "work_1" } }],
      ["work.quote", { action: "claim" }, refused(GAVE_BACK)],
      ["earn.set", { agentId: "agent_1", enabled: true }, refused(WALLET_ROOM_REFUSED)],
    ] as const) expect(withTakeWords(method, params, answer as MarketCallResult, line)).toBe(answer);
  });

  it("in the chat's answer to market_work: T10's take reads Settings' line, a give-back the wallet's own words", async () => {
    // While the plan takes no paid jobs, its line whatever the room's check kept (T10 on 0.1.22); while it takes them,
    // the sentence the plan's room check kept after the take was asked, here its login, as Settings says it.
    const said = CODEX_PLAN_PAID_JOBS ? LOGIN : CODEX_PLAN_UNAVAILABLE;
    const h = host({ choice: "codex-plan", kept: { line: said, at: Date.now() + 60_000 } });
    // A task address of T10's shape (the tool takes only an address).
    const T10 = "FakeTaskC11111111111111111111111111111111111";
    let refusal = new WalletClientError("NOT_ALLOWED", WALLET_TAKE_UNVERIFIED, true);
    const call = async (method: string) => {
      if (method === "work.list") return { jobs: [], next: null, held: null, eligibility: { task: T10, code: "unavailable", message: WALLET_TAKE_UNVERIFIED, retryable: true } };
      throw refusal;
    };
    const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
    const tools: MarketToolHost = { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }),
      takeRefusal: (agentId, said, asked, code) => h.takeRefusal(agentId, said, asked, code) };
    const server = new McpServer({ name: "t", version: "1" });
    installDesktopSchemaBoundary(server);
    registerMarketTools(server, tools, null, { guidanceInDescriptions: true });
    const mcp = new Client({ name: "c", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), mcp.connect(b)]);
    const answer = async (args: Record<string, unknown>) =>
      JSON.parse(((await mcp.callTool({ name: "market_work", arguments: args })).content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
    try {
      expect(await answer({ action: "claim", task: T10 })).toEqual({ ok: false, message: said });
      expect(((await answer({ action: "list", task: T10 })).eligibility as { message: string }).message).toBe(said);
      // A give-back the wallet refuses is not the room's: its words and whether to try again stay.
      refusal = new WalletClientError("NOT_ALLOWED", WALLET_ROOM_REFUSED, true);
      expect(await answer({ action: "release", task: T10 })).toEqual({ ok: false, message: WALLET_ROOM_REFUSED, retryable: true });
      refusal = new WalletClientError("NOT_ALLOWED", GAVE_BACK, false);
      expect(await answer({ action: "claim", task: T10 })).toEqual({ ok: false, message: GAVE_BACK, retryable: false });
    } finally {
      await mcp.close();
      await server.close();
    }
  });
});
