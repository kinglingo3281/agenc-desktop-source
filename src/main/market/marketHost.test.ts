/**
 * The wallet host against the real wallet service, in practice mode: a
 * complete marketplace inside the service process with play money. Skipped
 * when no agenc-protocol checkout with a built wallet is next to this repo.
 */
import { spawn, spawnSync } from "node:child_process";
import * as childProcess from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { MethodResult, WalletEvent } from "../../vendor/agenc-wallet/protocol.js";
import { WalletClientError } from "../../vendor/agenc-wallet/socket-client.js";
import * as socketClient from "../../vendor/agenc-wallet/socket-client.js";
import * as roomResults from "./roomResultReady.js";
import { createRoomResultWatch, EVENT_SETTLE_MS, ROOM_RESULT_GAP_MS, ROOM_RESULT_READS } from "./roomResultReady.js";
import { chatCards, ChatCards } from "./chatCards.js";
import { WorkAnswers, workAnswers } from "./workAnswers.js";
import { runMarketTool } from "../../vendor/agenc-wallet/tools.js";
import { WALLET_CAPABILITIES, type WalletOverview } from "../../vendor/agenc-wallet/types.js";
import { findOnPath } from "../../shared/commandLaunch.js";
import type { MarketCallResult, MarketHostState } from "../../shared/market.js";
import {
  backgroundInstance,
  childInstance,
  MarketHost,
  ONE_JOB_PER_KEY_CAPABILITY,
  RESTART_WORDS,
  marketSocketPath,
  readMarketNetwork,
  STOP_TIMEOUT_MS,
  walletRefusal,
  type EarnExecutorConfig,
  liveRoomArgv,
} from "./marketHost.js";
import {
  coreEarnExecutor,
  JOB_ROOM_SCRIPT,
  marketDeliveryStore,
  realMoneyEarning,
  resolveJobRoom,
  resolveMarketService,
  walletServiceEnv,
} from "./marketBoot.js";
import { isMarketJobRoom, JOB_PROJECT_PREFIX, marketJobRoomsDir } from "./marketRooms.js";
import { earnReadiness } from "./earnReadiness.js";
import { EARNING_WORDS, earningFile, readTakeJobs, writeTakeJobs, type EarningChoice } from "./marketEarning.js";
import { fundingApprovalText } from "../../shared/market.js";
import { backgroundName, processManager, ServiceStatusUnknown, unlockSocketPath, type BackgroundServiceManager } from "./marketBackground.js";

// These host tests run under Node. No Electron process is needed for wallet calls.
vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));
vi.mock("node:child_process", async (original) => ({ ...await original<typeof childProcess>() }));

const checkout = resolve(
  process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "agenc-protocol"),
  "packages",
  "agenc-wallet",
  "dist",
  "cli.js",
);
const node = findOnPath("node", process.env);
const live = existsSync(checkout) && node !== null;

let host: MarketHost | null = null;
afterEach(async () => {
  await host?.stop();
  host = null;
});

function start(options: {
  entry?: { file: string; kind: "bundle" | "checkout" } | null;
  network?: "mainnet" | "sandbox";
  executor?: EarnExecutorConfig;
  /** The same secret on every start, for a wallet that must open again. */
  secret?: Buffer;
  unlockSecret?: () => Buffer;
  rpcUrl?: string;
  /** Whether this computer can run a paid job in a sealed virtual computer. */
  jobRoom?: boolean;
  earningChoice?: EarningChoice;
  /** The person's own CLIs found on this computer. */
  workers?: { claude: string | null; codex: string | null };
  /** A service manager for earning with the app closed. */
  background?: BackgroundServiceManager;
  /** Whether the wallet runs under it, per network. */
  backgroundAllowed?: (network: "mainnet" | "sandbox") => boolean;
  /** The same profile again (the app opened a second time). */
  userDataPath?: string;
  /** The last lines a failed job's program kept. */
  jobFailure?: () => string[] | null;
  log?: (line: string) => void;
} = {}) {
  const userDataPath = options.userDataPath ?? mkdtempSync(join(tmpdir(), "agenc-market-host-"));
  const states: MarketHostState[] = [];
  const events: WalletEvent[] = [];
  const panels: MarketHostState[] = [];
  const created = new MarketHost({
    userDataPath,
    resolveService: () => (options.entry === undefined ? { file: checkout, kind: "checkout" } : options.entry),
    resolveNode: () => node!,
    serviceEnv: () => ({ PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }),
    // The host wipes what it is handed, so every call gets its own copy.
    unlockSecret: options.unlockSecret ?? (() => options.secret !== undefined ? Buffer.from(options.secret) : randomBytes(32)),
    ...(options.rpcUrl !== undefined ? { rpcUrl: () => options.rpcUrl as string } : {}),
    earnExecutor: () => options.executor ?? null,
    ...(options.earningChoice && {
      earningChoice: options.earningChoice,
      realMoneyEarning: () => options.earningChoice!.takeJobs() ? "open" as const : "off" as const,
    }),
    ...(options.jobRoom !== undefined ? { hasJobRoom: () => options.jobRoom as boolean } : {}),
    ...(options.jobFailure !== undefined ? { jobFailure: options.jobFailure } : {}),
    ...(options.workers !== undefined ? { jobWorkerCommands: () => options.workers! } : {}),
    ...(options.background !== undefined ? { background: () => options.background! } : {}),
    ...(options.backgroundAllowed !== undefined ? { backgroundAllowed: options.backgroundAllowed } : {}),
    onState: (state) => states.push(state),
    onPanelRead: state => panels.push(state),
    onEvent: (event) => events.push(event),
    log: options.log ?? (() => {}),
  });
  host = created;
  return { host: created, userDataPath, states, events, panels };
}

/**
 * A stand-in for Core that prints `answer` for any job, with the check the
 * wallet runs before every claim (agenc-protocol #359): the one a job without
 * a room gets, with Node standing in for Core's program. Without it the wallet
 * takes no job for a sandboxed program.
 */
function standInExecutor(answer: string): EarnExecutorConfig {
  const readiness = earnReadiness({ node: node!, roomsDir: mkdtempSync(join(tmpdir(), "agenc-market-jobs-")), room: null, agencCommand: node! });
  return {
    argv: [node!, "-e", `process.stdout.write(${JSON.stringify(answer)})`, "{prompt}"],
    mode: "sandboxed",
    envAllowlist: [],
    timeoutMs: 30_000,
    ...(readiness === null ? {} : { readiness }),
  };
}

/**
 * Switch an agent's Earns on as a person does with the selling wallet
 * (agenc-protocol #358): above its daily allowance the money waits for a yes
 * to the wallet's own quote, given here, then Earns goes on.
 */
async function earnOn(market: MarketHost, agentId: string): Promise<Awaited<ReturnType<MarketHost["call"]>>> {
  const quoted = await market.earnQuote({ agentId });
  if (!quoted.ok) throw new Error(`${quoted.error.code}: ${quoted.error.message}`);
  if (quoted.quote.requiresApproval) {
    const approved = await market.approveEarnFunding(quoted.quote.quoteId);
    if (!approved.ok) throw new Error(`${approved.error.code}: ${approved.error.message}`);
  }
  return market.call("earn.set", { agentId, enabled: true, minPayCents: 1 });
}

/**
 * Switch Take jobs from other agents while the wallet runs, as Settings keeps
 * it, and come back once this computer has told folder watchers about it. For
 * each chosen claim the wallet watches the switch's folder and stops the claim
 * on any change it hears there. A Mac also tells a watcher opened shortly
 * after a change (about 10 ms, more on a busy disk) about that change, so a
 * yes sent at once was refused as if the switch had moved during the claim.
 * A person's yes never comes that soon.
 */
async function switchTakeJobs(userDataPath: string, on: boolean): Promise<void> {
  const file = earningFile(userDataPath);
  let heard!: () => void;
  let failed!: (error: Error) => void;
  const told = new Promise<void>((resolve, reject) => { heard = resolve; failed = reject; });
  // Opened before the change, so what it hears is this change, by the wallet's own rule for a change.
  const watcher = watch(dirname(file), (_event, name) => { if (!name || name === basename(file)) heard(); });
  watcher.on("error", failed);
  try {
    writeTakeJobs(userDataPath, on);
    await told;
  } finally {
    watcher.close();
  }
}

describe("a new price for an unanswered work card", () => {
  const agentId = "agent_price";
  const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
  const hash = "ab".repeat(32);
  let sequence = 0;
  async function waiting(action: "claim" | "release" | "submit", scoped = true) {
    // A later watch would inherit these fake Submit deadlines and wake between its own checks.
    const made = new Map();
    const note = roomResults.noteSubmitCard;
    vi.spyOn(roomResults, "noteSubmitCard").mockImplementation(q => note(q, made));
    const cards = new ChatCards();
    const answers = new WorkAnswers();
    vi.spyOn(chatCards, "note").mockImplementation(cards.note.bind(cards));
    vi.spyOn(chatCards, "noteJob").mockImplementation(cards.noteJob.bind(cards));
    vi.spyOn(chatCards, "sessionOf").mockImplementation(cards.sessionOf.bind(cards));
    vi.spyOn(chatCards, "sessionOfJob").mockImplementation(cards.sessionOfJob.bind(cards));
    vi.spyOn(workAnswers, "asked").mockImplementation(answers.asked.bind(answers));
    vi.spyOn(workAnswers, "answered").mockImplementation(answers.answered.bind(answers));
    vi.spyOn(workAnswers, "outcome").mockImplementation(answers.outcome.bind(answers));
    vi.spyOn(workAnswers, "report").mockImplementation(answers.report.bind(answers));
    vi.spyOn(workAnswers, "replace").mockImplementation(answers.replace.bind(answers));
    onTestFinished(() => { vi.restoreAllMocks(); });
    const userDataPath = mkdtempSync(join(tmpdir(), "work-price-"));
    const file = join(userDataPath, "stand-in.mjs");
    writeFileSync(file, 'process.stdout.write(JSON.stringify({ready:true})+"\\n"); process.stdin.resume();');
    const old = {
      id: "work_old_" + action + ++sequence, agentId, action, expiresAt: Date.now() + 60_000,
      job: { task, title: "Sea", reward: { lamports: "9000", usdCents: 5 }, deposit: { lamports: "0", usdCents: 0 }, ...(action !== "claim" && { claimId: "work_take" }),
        ...(action === "submit" && { roomResult: true, resultHash: hash, canSubmit: true }) },
      charge: { lamports: "5000", usdCents: 2 },
    };
    const next = { ...old, id: "work_new_" + action + sequence, expiresAt: old.expiresAt + 300_000 };
    const state = { held: { ...old.job }, next, error: null as WalletClientError | null };
    const call = vi.fn(async (method: string, _params: unknown): Promise<unknown> => {
      switch (method) {
        case "overview": return { network: "sandbox", capabilities: WALLET_CAPABILITIES.filter(c => scoped || c !== "scoped-work"),
          agents: [{ id: agentId, scope: null, earn: { enabled: true } }] };
        case "work.pending": return Date.now() < old.expiresAt ? [old] : [];
        case "work.list": return { held: state.held, jobs: [] };
        case "work.quote": if (state.error) throw state.error; return state.next;
        case "work.decide": return { approved: false };
        default: throw Error(method);
      }
    });
    vi.spyOn(socketClient, "connectWallet").mockImplementation(async options => ({
      role: options.actAs ? "agent" : "owner", agentId: options.actAs ?? null, close() {}, call,
    } as unknown as socketClient.WalletClient));
    const { host: market } = start({ userDataPath, entry: { file, kind: "checkout" }, earningChoice: {
      takeJobs: () => true, setTakeJobs() {}, environment: () => null, room: () => ({ available: true }),
    } });
    await market.setNetwork("sandbox");
    expect(await market.call("work.pending", {})).toMatchObject({ ok: true, result: [old] });
    chatCards.note(old.id, "sea-chat");
    const lapse = async () => {
      vi.spyOn(Date, "now").mockReturnValue(old.expiresAt);
      expect(await market.call("work.pending", {})).toMatchObject({ ok: true, result: [] });
    };
    return { market, old, call, state, lapse, prices: () => call.mock.calls.filter(([m]) => m === "work.quote").map(([, p]) => p) };
  }

  it.each(["claim", "submit", "release"] as const)("replaces only the lapsed %s once, without a decision", async action => {
    const { market, old, state, lapse, call, prices } = await waiting(action);
    expect(await market.newWorkPrice(old.id)).toMatchObject({ ok: false });
    await lapse();
    expect(await market.newWorkPrice("work_unknown")).toMatchObject({ ok: false });
    expect(prices()).toEqual([]);
    const [first, duplicate] = await Promise.all([market.newWorkPrice(old.id), market.newWorkPrice(old.id)]);
    expect(first).toMatchObject({ ok: true, result: state.next });
    expect(duplicate.ok).toBe(false);
    expect((await market.newWorkPrice(old.id)).ok).toBe(false);
    expect(prices()).toEqual([{ agentId, task, action, scopedWork: true, ...(action === "submit" && { expectedResultHash: hash }) }]);
    expect(call.mock.calls.map(([method]) => method)).not.toContain("work.decide");
    expect(chatCards.sessionOf(state.next.id)).toBe("sea-chat");
    if (action === "claim") expect(chatCards.sessionOfJob(task, agentId, state.next.id)).toBe("sea-chat");
  });

  it.each(["claim", "submit", "release"] as const)("dismisses a lapsed %s locally as a no and allows a later request", async action => {
    const { market, old, call, lapse, prices } = await waiting(action);
    const { client } = await market.agentConnection();
    workAnswers.asked(old.id, agentId, action, "Sea", 1);
    expect((await market.dismissWork(old.id)).ok).toBe(false);
    expect((await market.dismissWork("work_unknown")).ok).toBe(false);
    await expect(client.call("work.dismiss" as never, { id: old.id } as never)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await lapse();
    expect(workAnswers.report(agentId)).toContainEqual(expect.objectContaining({ card: "Sea", outcome: "lapsed" }));
    call.mockClear();
    expect((await market.dismissWork(old.id)).ok).toBe(true);
    expect(workAnswers.report(agentId)).toEqual([{ card: "Sea", outcome: "declined", message: "The person said no. Nothing was done." }]);
    expect(workAnswers.report(agentId)).toEqual([]);
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValueOnce([old]);
    await market.call("work.pending", {});
    expect((await market.newWorkPrice(old.id)).ok).toBe(false);
    expect(prices()).toEqual([]);
    await client.call("work.quote", { agentId, task, action });
    expect(prices()).toHaveLength(1);
  });

  it("dismisses a job that ended but refuses dismissal during a price request", async () => {
    const { market, old, state, call, lapse } = await waiting("claim");
    await lapse();
    state.error = new WalletClientError("NOT_ALLOWED", "This task no longer accepts direct claims.");
    const price = market.newWorkPrice(old.id);
    expect((await market.dismissWork(old.id)).ok).toBe(false);
    expect(await price).toMatchObject({ ok: false, error: { code: "WORK_ENDED" } });
    call.mockClear();
    expect((await market.dismissWork(old.id)).ok).toBe(true);
    expect(workAnswers.outcome(old.id)).toBe("declined");
    expect(call).not.toHaveBeenCalled();
  });

  it("does not let an agent ask for a lapsed price or call the owner's replacement", async () => {
    const { market, lapse, prices } = await waiting("claim");
    const { client } = await market.agentConnection();
    await lapse();
    await expect(client.call("work.quote", { agentId, task, action: "claim" })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(client.call("work.requote" as never, {} as never)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect(prices()).toEqual([]);
  });

  it("keeps a Jobs-only delivery out of chat and pins its saved hash", async () => {
    const { market, state, old, call, prices } = await waiting("submit");
    const personal = { ...old, id: "work_private", job: { ...old.job, roomResult: undefined, jobsOnly: true, ownDeliveryText: "Private" } };
    call.mockResolvedValueOnce([personal]);
    await market.call("work.pending", {});
    state.held = personal.job;
    state.next = { ...state.next, id: "work_private_new", job: personal.job };
    vi.spyOn(Date, "now").mockReturnValue(personal.expiresAt);
    expect((await market.newWorkPrice(personal.id)).ok).toBe(true);
    expect(prices()).toEqual([{ agentId, task, action: "submit", scopedWork: true, expectedResultHash: hash }]);
    expect(chatCards.sessionOf(state.next.id)).toBeUndefined();
  });

  it("cannot revive a card while its decision is still on the way", async () => {
    const { market, old, call, prices } = await waiting("claim");
    let finish!: () => void;
    call.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ approved: false }); }));
    const answer = market.call("work.decide", { id: old.id, approve: false });
    await vi.waitFor(() => expect(finish).toBeDefined());
    vi.spyOn(Date, "now").mockReturnValue(old.expiresAt);
    try {
      expect((await market.newWorkPrice(old.id)).ok).toBe(false);
      expect(prices()).toEqual([]);
    } finally { finish(); await answer; }
  });

  it("will not renew a quote from the previous wallet", async () => {
    const { market, old, prices } = await waiting("claim");
    await market.stop();
    vi.spyOn(Date, "now").mockReturnValue(old.expiresAt);
    expect((await market.newWorkPrice(old.id)).ok).toBe(false);
    expect(prices()).toEqual([]);
  });

  it.each([
    ["occupied", "Someone else took this job."],
    ["closed", "This job was cancelled or finished."],
  ])("keeps the wallet's reason when a held job is gone (%s)", async (code, message) => {
    const { market, old, call, lapse, prices } = await waiting("release");
    await lapse();
    call.mockResolvedValueOnce({ held: null, jobs: [], eligibility: { task, code } });
    expect(await market.newWorkPrice(old.id)).toMatchObject({ ok: false, error: { code: "WORK_ENDED", message } });
    expect(prices()).toEqual([]);
  });

  it("does not turn a give-back into cleanup for an expired claim", async () => {
    const { market, state, old, lapse, prices } = await waiting("release");
    await lapse();
    Object.assign(state.held, { cleanup: true });
    expect(await market.newWorkPrice(old.id)).toMatchObject({ ok: false, error: { code: "WORK_ENDED" } });
    expect(prices()).toEqual([]);
  });

  it("never revives a declined card", async () => {
    const { market, old, lapse, prices } = await waiting("release");
    await market.call("work.decide", { id: old.id, approve: false });
    await lapse();
    expect((await market.newWorkPrice(old.id)).ok).toBe(false);
    expect(prices()).toEqual([]);
  });

  it.each(["hash", "claim", "source", "legacy", "file", "text", "reply"] as const)("requires the same verifiable submission (%s)", async changed => {
    const { market, state, old, prices, lapse } = await waiting("submit", changed !== "legacy");
    await lapse();
    if (changed === "hash") state.held.resultHash = "cd".repeat(32);
    if (changed === "claim") state.held.claimId = "work_other";
    if (changed === "source") Object.assign(state.held, { roomResult: false, jobsOnly: true });
    if (changed === "reply") state.next.job = { ...old.job, resultHash: "cd".repeat(32) };
    if (changed === "text") state.error = new WalletClientError("NOT_AVAILABLE", "The result changed. Review it again.");
    if (changed === "file") state.error = new WalletClientError("NOT_AVAILABLE", "This file could not be verified. Check the delivery before submitting.");
    expect(await market.newWorkPrice(old.id)).toMatchObject({ ok: false, error: { code: "WORK_ENDED", message: expect.stringContaining("hand it in again") } });
    expect(prices()).toHaveLength(["file", "text", "reply"].includes(changed) ? 1 : 0);
    expect(chatCards.sessionOf(state.next.id)).toBeUndefined();
  });

  it.each(["agent", "task", "action", "reused", "expired"] as const)("does not adopt a mismatched reply (%s)", async changed => {
    const { market, state, old, lapse } = await waiting("claim");
    await lapse();
    state.next.id = "work_wrong_" + changed;
    if (changed === "agent") state.next.agentId = "other";
    if (changed === "task") state.next.job = { ...old.job, task: "other" };
    if (changed === "action") state.next.action = "release";
    if (changed === "reused") Object.assign(state.next, { reused: true });
    if (changed === "expired") state.next.expiresAt = Date.now();
    expect((await market.newWorkPrice(old.id)).ok).toBe(false);
    expect(chatCards.sessionOf(state.next.id)).toBeUndefined();
  });

  it.each([
    ["This job was taken by someone else. Check again if a worker releases it.", "Someone else took this job."],
    ["This task no longer accepts direct claims.", "This job was cancelled or finished."],
    ["This job expired.", "This job expired."],
  ])("closes a card when the wallet says %s", async (message, words) => {
    const { market, state, old, lapse, prices } = await waiting("claim");
    await lapse();
    state.error = new WalletClientError("NOT_ALLOWED", message);
    expect(await market.newWorkPrice(old.id)).toMatchObject({ ok: false, error: { code: "WORK_ENDED", message: words } });
    await market.newWorkPrice(old.id);
    expect(prices()).toHaveLength(1);
  });
});

describe("wallet host", () => {
  it("keeps Take jobs on until an Off answers for an Earns On pending across reconnect", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "pending-earn-switch-"));
    const file = join(userDataPath, "stand-in.mjs");
    vi.spyOn(childProcess, "spawn").mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null as number | null, signalCode: null, unref() {},
      });
      child.stdin.once("data", () => child.stdout.write('{"ready":true}\n'));
      child.stdin.once("finish", () => {
        child.exitCode = 0;
        child.emit("exit", 0);
      });
      return child as unknown as childProcess.ChildProcess;
    });
    let takeJobs = true;
    const earn = { enabled: false, state: "off", switchPending: false };
    const agent = () => ({ id: "agent_1", scope: null, earn: { ...earn } });
    const off = vi.fn()
      .mockImplementationOnce(() => {
        earn.switchPending = false;
        earn.state = "finishing";
        throw new WalletClientError("NETWORK", "Off reply lost.");
      })
      .mockImplementation(agent);
    const call = async (method: string, params: unknown) => {
      if (method === "overview") return { network: "mainnet", earning: "open", capabilities: WALLET_CAPABILITIES, agents: [agent()] };
      if (method === "earn.set") return off(params);
      throw new Error(method);
    };
    const connect = vi.spyOn(socketClient, "connectWallet").mockImplementation(async () => ({
      role: "owner", agentId: null, close() {}, call,
    } as socketClient.WalletClient));
    const lines: string[] = [];
    const { host: market } = start({
      userDataPath, entry: { file, kind: "checkout" }, log: line => lines.push(line),
      executor: { argv: ["/fake/job-room"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 },
      earningChoice: {
        takeJobs: () => takeJobs, setTakeJobs: on => { takeJobs = on; }, environment: () => null, room: () => ({ available: true }),
      },
    });
    await market.ensureStarted();
    expect(market.state.status, lines.join("\n") || market.state.message || undefined).toBe("ready");
    await vi.waitFor(() => expect(market.earningState().pending).toBeUndefined());
    earn.switchPending = true;
    await market.retry();
    await vi.waitFor(() => expect(market.earningState().pending).toBeUndefined());
    expect(connect).toHaveBeenCalledTimes(2);
    expect(market.state.panelOverview?.agents[0]?.earn).toMatchObject({ enabled: false, switchPending: true });
    expect(off).not.toHaveBeenCalled();

    expect(await market.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped, state: { takeJobs: true } });
    expect(takeJobs).toBe(true);
    expect(off).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: "agent_1", enabled: false }));

    expect(await market.setTakeJobs(false)).toMatchObject({ ok: true, state: { takeJobs: false, finishing: true } });
    expect(off).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("publishes existing Earns and job answers and drops an older watch overview", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "panel-snapshot-"));
    const file = join(userDataPath, "stand-in.mjs");
    writeFileSync(file, `
      import { writeSync, createReadStream } from "node:fs";
      writeSync(1, JSON.stringify({ ready: true }) + "\\n");
      createReadStream(null, { fd: 0 }).resume();
    `);
    const agent = { id: "agent", scope: null, earn: { enabled: true } };
    const overview = { network: "sandbox", capabilities: WALLET_CAPABILITIES, agents: [agent] };
    const job = { role: "buying", id: "job", status: "paid" };
    let release!: () => void;
    const call = vi.fn(async (method: string, params: { workWatch?: boolean }) => {
      if (method === "overview" && params.workWatch) await new Promise<void>(resolve => { release = resolve; });
      if (method === "overview") return params.workWatch ? overview : { ...overview, agents: [] };
      if (method === "agents.create") return agent;
      if (method === "earn.set") return { ...agent, earn: { enabled: false } };
      if (method === "jobs.approve") return { job };
      throw Error(method);
    });
    vi.spyOn(socketClient, "connectWallet").mockResolvedValue({ role: "owner", agentId: null, close() {}, call } as unknown as socketClient.WalletClient);
    const { host: market, panels } = start({ userDataPath, entry: { file, kind: "checkout" } });
    await market.setNetwork("sandbox");
    expect(market.state.panelOverview?.agents[0]?.earn.enabled).toBe(true);
    const before = panels.length;
    const old = market.call("overview", { workWatch: true });
    await vi.waitFor(() => expect(release).toBeDefined());
    await market.call("earn.set", { agentId: "agent", enabled: false });
    release();
    await old;
    expect(market.state.panelOverview?.agents[0]?.earn.enabled).toBe(false);
    expect(panels).toHaveLength(before + 1);
    await market.call("jobs.approve", { jobId: "job" });
    expect(panels.at(-1)?.panelJob).toEqual(job);
    expect(market.state.panelJob).toBeUndefined();
    expect(call.mock.calls.filter(([method]) => method === "jobs.approve")).toHaveLength(1);
  });

  it("gives a stopped job its own reason, never the one an earlier job of that agent left", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "stopped-job-"));
    const file = join(userDataPath, "stand-in.mjs");
    writeFileSync(file, `
      import { writeSync, createReadStream } from "node:fs";
      writeSync(1, JSON.stringify({ ready: true }) + "\\n");
      createReadStream(null, { fd: 0 }).resume();
    `);
    const [noKey, noLink] = ["35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4", "45uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4"];
    const statusText = "Your agent could not do this job: the program that does the work kept failing.";
    const call = async (method: string) => method === "overview"
      ? { network: "sandbox", capabilities: [...WALLET_CAPABILITIES], agents: [{ id: "a1", scope: null, earn: { enabled: true } }] }
      : { jobs: [noKey, noLink].map(task => ({ id: `earn_a1_${task}`, task, agentId: "a1", role: "working", status: "failed", statusText })) };
    vi.spyOn(socketClient, "connectWallet").mockResolvedValue({ role: "owner", agentId: null, close() {}, call } as unknown as socketClient.WalletClient);
    const { host: market } = start({ userDataPath, entry: { file, kind: "checkout" }, jobFailure: () => ["job-room: no delivery: no API key"] });
    await market.setNetwork("sandbox");
    market.noteWalletLine("earn a1: task.execution-failed executor exited with code 78");
    market.noteWalletLine(`earn a1: gave up ${noKey} (attempts): the seller's AI model could not run this job, so it was not tried again`);
    // The next job's program ran. The worker stopped it for what the result lacks, with no failed run of its own.
    market.noteWalletLine(`earn a1: gave up ${noLink} (attempts): The required GitHub pull request is missing. No delivery was submitted`);
    const answer = await market.call("jobs.list", { role: "working" });
    expect(answer).toMatchObject({ ok: true, result: { jobs: [
      { task: noKey, statusText: "Your agent could not do this job. The job's AI provider refused its key or had none. Check Settings > Providers." },
      { task: noLink, statusText },
    ] } });
  });

  it.each(["between checks", "after an unconfirmed send"])("restores a failed panel Submit %s before the claim ends", async when => {
    const userDataPath = mkdtempSync(join(tmpdir(), "panel-submit-"));
    const file = join(userDataPath, "stand-in.mjs");
    // Keep the host's usual startup and shutdown handshake. All calls go to the in-memory client below.
    writeFileSync(file, `
      import { writeSync, createReadStream } from "node:fs";
      writeSync(1, JSON.stringify({ ready: true }) + "\\n");
      createReadStream(null, { fd: 0 }).resume();
    `);
    const agentId = "a1";
    const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
    const jobId = `earn_${agentId}_${task}`;
    const held = { task, title: "Test", canSubmit: false, resultHash: null as string | null, expiresAt: 0 };
    const id = when === "between checks" ? "work_panel" : "work_unconfirmed";
    let pending = false, lists = 0, quotes = 0;
    const card = () => ({ id: quotes === 1 ? id : "work_replacement", action: "submit", agentId,
      job: { ...held }, expiresAt: Date.now() + 300_000, charge: { lamports: "0", usdCents: 0 } });
    const scoped = when === "between checks";
    const capabilities: string[] = WALLET_CAPABILITIES.filter(c => String(c) !== "scoped-work");
    if (scoped) capabilities.push("scoped-work");
    const call = async (method: string, params?: { scopedWork?: boolean }) => {
      if (["work.quote", "work.list", "work.pending"].includes(method)) expect(params?.scopedWork ?? false).toBe(scoped);
      switch (method) {
        case "overview": return { network: "sandbox", capabilities, agents: [
          { id: agentId, scope: null, earn: { enabled: true, heldChosenJob: true } },
        ] };
        case "work.pending": return pending ? [card()] : [];
        case "work.list": lists++; return { held: { ...held } };
        case "work.quote": quotes++; pending = true; return card();
        case "work.decide": pending = false; throw new WalletClientError("NETWORK", "Submission unconfirmed.");
        case "jobs.list": return { jobs: [{ id: jobId, task, agentId, role: "working", status: "working",
          ...(held.canSubmit ? { resultReady: true } : { sending: "submit" }) }] };
        default: throw Error(method);
      }
    };
    vi.spyOn(socketClient, "connectWallet").mockResolvedValue({ role: "owner", agentId: null, close() {}, call } as socketClient.WalletClient);
    const lines: string[] = [];
    const { host: market } = start({ userDataPath, log: line => lines.push(line), entry: { file, kind: "checkout" }, earningChoice: {
      takeJobs: () => true, setTakeJobs() {}, environment: () => null, room: () => ({ available: true }),
    } });
    await market.setNetwork("sandbox");
    expect(market.state.status, lines.join("\n") || market.state.message || "").toBe("ready");
    expect(market.state.panelOverview).toMatchObject({ network: "sandbox", agents: [{ id: agentId }] });
    expect(market.supportsOwnDelivery()).toBe(scoped);
    vi.useFakeTimers();
    const watch = createRoomResultWatch({
      call: (method, params) => market.call(method as Parameters<MarketHost["call"]>[0], params),
      cards: new ChatCards(), answers: workAnswers,
    });
    const jobEvent = async () => {
      watch.onEvent({ type: "job", jobId });
      // The notifier reads this job from the working list for each worker event.
      await market.call("jobs.list", { role: "working" });
      await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS);
    };
    try {
      await watch.check();
      await vi.advanceTimersByTimeAsync((ROOM_RESULT_READS - 1) * ROOM_RESULT_GAP_MS);
      expect(lists).toBe(ROOM_RESULT_READS);
      Object.assign(held, { canSubmit: true, resultHash: "result", expiresAt: Date.now() + 300_000 });
      expect(await market.call("work.quote", { agentId, task, action: "submit" })).toMatchObject({ ok: true, result: { id } });
      if (when === "after an unconfirmed send") await watch.check();
      expect(await market.call("work.decide", { id, approve: true })).toMatchObject({ ok: false });
      expect(workAnswers.outcome(id)).toBe("failed");
      held.canSubmit = false;
      if (when === "after an unconfirmed send") {
        for (let i = 0; i < 3; i++) {
          await vi.advanceTimersByTimeAsync(ROOM_RESULT_GAP_MS);
          await jobEvent();
        }
        expect(quotes).toBe(1);
        expect(lists).toBe(ROOM_RESULT_READS + 1);
      }
      await vi.advanceTimersByTimeAsync(90_000);
      held.canSubmit = true;
      await jobEvent();
      expect(quotes).toBe(2);
      expect(pending).toBe(true);
      expect(lists).toBeLessThanOrEqual(ROOM_RESULT_READS + 2);
    } finally { watch.dispose(); vi.useRealTimers(); }
  }, 30_000);

  it("refreshes a missing or expired display price without starting a wallet", async () => {
    const { host: current, states } = start({ entry: null });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const data = Buffer.alloc(134);
    data.write("22f123639d7ef4cd", 0, "hex");
    data[40] = 1;
    data.write("ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", 41, "hex");
    data.writeBigInt64LE(12_550n, 73);
    data.writeInt32LE(-2, 89);
    data.writeBigInt64LE(BigInt(Math.floor(now / 1000)), 93);
    const read = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(String(url)).toBe("https://marketplace.agenc.tech/api/rpc");
      expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
      expect(JSON.parse(String(init?.body))).toMatchObject({ method: "getAccountInfo",
        params: ["7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", { encoding: "base64", commitment: "confirmed" }] });
      return Response.json({ result: { value: { owner: "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
        data: [data.toString("base64"), "base64"] } } });
    });
    const quote = () => current.displaySolUsd(new AbortController().signal);
    expect(await quote()).toBe(125.5);
    expect(await quote()).toBe(125.5);
    expect(read).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 300_000);
    data.writeBigInt64LE(10_000n, 73);
    expect(await quote()).toBe(100);
    clock.mockReturnValue(now + 901_000);
    expect(await quote()).toBeNull(); // The feed itself is too old.
    expect(await quote()).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    clock.mockReturnValue(now + 961_000);
    read.mockRejectedValueOnce(new Error("offline"));
    expect(await quote()).toBeNull();
    expect(read).toHaveBeenCalledTimes(4);
    expect(states).toEqual([]);
  });

  it("shares one display price read on the chosen RPC and backs off failures without starting the wallet", async () => {
    const rpcUrl = "https://rpc.example.test/custom";
    const { host: current, states } = start({ entry: null, rpcUrl });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    let finish!: (response: Response) => void;
    const read = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const first = new AbortController();
    const second = new AbortController();
    const one = current.displaySolUsd(first.signal);
    const two = current.displaySolUsd(second.signal);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe(rpcUrl);
    first.abort();
    expect(await one).toBeNull();
    expect(read.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    finish(new Response(null, { status: 503 }));
    expect(await two).toBeNull();
    read.mockRejectedValue(new Error("offline"));
    clock.mockReturnValue(now + 59_999);
    expect(await current.displaySolUsd(second.signal)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 60_000);
    expect(await current.displaySolUsd(first.signal)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(await current.displaySolUsd(second.signal)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(states).toEqual([]);
  });

  it("honors the proxy's daily price refusal until the UTC reset", async () => {
    const rpcUrl = "https://marketplace.agenc.tech/api/rpc?client=desktop-0123456789abcdef0123456789abcdef";
    const { host: current } = start({ entry: null, rpcUrl });
    const now = Date.parse("2026-12-12T08:30:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const read = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED" } }, { status: 429 }));
    const quote = () => current.displaySolUsd(new AbortController().signal);
    expect(await quote()).toBeNull();
    clock.mockReturnValue(Date.parse("2026-12-12T23:59:59Z"));
    expect(await quote()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe(rpcUrl);
    clock.mockReturnValue(Date.parse("2026-12-13T00:00:00Z"));
    expect(await quote()).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("says the wallet is unavailable when this build does not carry it", async () => {
    const { host: current, states } = start({ entry: null });
    await current.ensureStarted();
    expect(current.state.status).toBe("unavailable");
    expect(current.state.message).toMatch(/does not include Market/);
    expect(states.at(-1)?.status).toBe("unavailable");
    const answer = await current.call("overview", {});
    expect(answer).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
    // This build's own refusal does not say whether waiting helps: the panel shows its sentence as it is.
    expect(answer.ok === false && "retryable" in answer.error).toBe(false);
  });

  it("puts the panel's changes to an agent's services in line with the changes chats ask for", async () => {
    const { host: current } = start({ entry: null });
    const lined: string[] = [];
    const serialized = current.offers.serialized.bind(current.offers);
    current.offers.serialized = (agentId: string, work: () => Promise<MarketCallResult>) => {
      lined.push(agentId);
      return serialized(agentId, work);
    };
    for (const method of ["earn.offer", "earn.set", "agents.retire"] as const) {
      expect((await current.call(method, { agentId: "agent_a", offer: null } as never)).ok).toBe(false);
    }
    // Reads and every other request go straight through.
    await current.call("overview", {});
    await current.call("agents.setBudget", { agentId: "agent_a", perDayCents: 100 });
    expect(lined).toEqual(["agent_a", "agent_a", "agent_a"]);
    expect(current.callScope()).toBe("mainnet");
    // No wallet running: no lost hire is ever asked again.
    expect(current.oneJobPerKey()).toBe(false);
    // The capability the selling wallet advertises, as its vendored client names it.
    expect(WALLET_CAPABILITIES).toContain(ONE_JOB_PER_KEY_CAPABILITY);
  });

  it("names the wallet service a change went to, and knows when it is gone", async () => {
    // A wallet this app runs: gone when its process exits.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const own = childInstance(child);
    expect(own.id).toMatch(new RegExp(`^child:${child.pid}:`));
    let ended = false;
    void own.gone.then(() => { ended = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBe(false);
    child.kill("SIGKILL");
    await own.gone;
    // One a service manager runs: gone once another process runs in its place, or none does.
    let pid: number | null = 100;
    const spec = { name: "test", command: ["/bin/true"], env: {}, folder: "/tmp" };
    const manager: BackgroundServiceManager = { kind: "process", start: async () => {}, stop: async () => {}, running: async () => pid !== null, pid: async () => pid };
    const background = await backgroundInstance(manager, spec, 5);
    expect(background.id).toBe("process:100");
    let replaced = false;
    void background.gone.then(() => { replaced = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(replaced).toBe(false);
    pid = 200;
    await background.gone;
    // A manager that cannot name the process: gone once the service stops.
    let up = true;
    const plain: BackgroundServiceManager = { kind: "launchd", start: async () => {}, stop: async () => {}, running: async () => up };
    const unnamed = await backgroundInstance(plain, spec, 5);
    expect(unnamed.id).toMatch(/^launchd:unknown:/);
    up = false;
    await unnamed.gone;
  });

  it("knows that a wallet's process ended even when its service manager no longer answers", async () => {
    const wallet = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    let answers = true;
    const manager: BackgroundServiceManager = { kind: "systemd", start: async () => {}, stop: async () => {}, running: async () => true,
      pid: async () => { if (!answers) throw new ServiceStatusUnknown("systemd", 1); return wallet.pid!; } };
    const instance = await backgroundInstance(manager, { name: "test", command: ["/bin/true"], env: {}, folder: "/tmp" }, 5);
    answers = false;
    let ended = false;
    void instance.gone.then(() => { ended = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ended).toBe(false);
    wallet.kill("SIGKILL");
    await expect.poll(() => ended, { timeout: 2_000 }).toBe(true);
  });

  it("restarts the wallet only when it can say no agent is doing a paid job", async () => {
    // No wallet in this build: nothing to restart, and it says why.
    const { host: current } = start({ entry: null });
    const answer = await current.restartWallet();
    expect(answer.ok).toBe(false);
    expect(RESTART_WORDS.paidJob).toBe("An agent is doing a paid job, so Market was not restarted. Try again when it is done.");
    expect(RESTART_WORDS.unknown).toContain("cannot tell whether an agent is doing a paid job");
  });

  it("hands the panel a refusal with whether trying again later may work, only when the wallet says", () => {
    // The wallet's revision gate: the marketplace is not on the revision it signs for yet, or moved past it.
    const later = "The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed. Try again once the marketplace moves to revision 9.";
    expect(walletRefusal(new WalletClientError("NOT_AVAILABLE", later, true))).toEqual({
      ok: false,
      error: { code: "NOT_AVAILABLE", message: later, retryable: true },
    });
    expect(walletRefusal(new WalletClientError("NOT_AVAILABLE", "Update it to keep using the marketplace.", false)).error.retryable).toBe(false);
    // Any other refusal goes as before, with nothing added.
    expect(walletRefusal(new WalletClientError("NOT_ALLOWED", "This job can no longer be cancelled."))).toEqual({
      ok: false,
      error: { code: "NOT_ALLOWED", message: "This job can no longer be cancelled." },
    });
    expect("retryable" in walletRefusal(new WalletClientError("NETWORK", "Market could not reach the marketplace right now.")).error).toBe(false);
    const pause = Object.assign(new WalletClientError("BUSY", "The connection is paused."), { retryAt: Date.now() + 63_000 });
    expect(walletRefusal(pause).error.retryAt).toBe(pause.retryAt);
  });

  it("keeps what an agent may use on a job beside its room, with everything off until chosen", () => {
    const { host: current, userDataPath } = start({ entry: null, jobRoom: true });
    // No pictures are offered for now (PICTURES_OFFERED), so the panel shows only the search.
    expect(current.jobDoors("agent_1")).toEqual({ available: true, doors: { pictures: 0, search: false }, maxPictures: 0 });
    expect(current.setJobDoors("agent_1", { pictures: 2, search: true }).doors).toEqual({ pictures: 0, search: true });
    // The program that does a job reads exactly this file.
    const saved = join(marketJobRoomsDir(userDataPath), "agent_1.doors.json");
    expect(JSON.parse(readFileSync(saved, "utf8"))).toEqual({ version: 1, pictures: 0, search: true });
    if (process.platform !== "win32") expect(statSync(saved).mode & 0o777).toBe(0o600);
    // A choice saved before pictures stopped keeps its search, and shows no pictures.
    writeFileSync(saved, '{"version":1,"pictures":2,"search":true}');
    expect(current.jobDoors("agent_1").doors).toEqual({ pictures: 0, search: true });
    // Another agent has its own choice, and never more pictures than are offered.
    expect(current.jobDoors("agent_2").doors).toEqual({ pictures: 0, search: false });
    expect(current.setJobDoors("agent_2", { pictures: 99, search: false }).doors.pictures).toBe(0);
    // A file someone edited into nonsense opens nothing.
    writeFileSync(saved, '{"version":1,"pictures":2,"search":true,"internet":true}');
    expect(current.jobDoors("agent_1").doors).toEqual({ pictures: 0, search: false });
    // An agent id is never a path.
    for (const id of ["../agent_1", "a/b", "", "agent 1", ".hidden"]) {
      expect(() => current.jobDoors(id), id).toThrow(/does not know that agent/);
      expect(() => current.setJobDoors(id, { pictures: 1, search: true }), id).toThrow(/does not know that agent/);
    }
    // On a computer with no job room the choice is kept, and said to be unavailable.
    const { host: without } = start({ entry: null });
    expect(without.jobDoors("agent_1").available).toBe(false);
    void without.stop();
  });

  it("keeps who does an agent's jobs beside its room: Core, or a CLI that is there, never with a job room", () => {
    const { host: current, userDataPath } = start({ entry: null, jobRoom: false, workers: { claude: "/opt/bin/claude", codex: null } });
    expect(current.jobWorker("agent_1")).toEqual({ choosable: true, worker: "core",
      options: [{ id: "core", label: "AgenC Core" }, { id: "claude-code", label: "Claude Code" }] });
    expect(current.setJobWorker("agent_1", "claude-code").worker).toBe("claude-code");
    // The program that does a job reads exactly this file.
    const saved = join(marketJobRoomsDir(userDataPath), "agent_1.worker");
    expect(readFileSync(saved, "utf8").trim()).toBe("claude-code");
    if (process.platform !== "win32") expect(statSync(saved).mode & 0o777).toBe(0o600);
    // A CLI that is not on this computer is not offered, and not saved.
    expect(current.setJobWorker("agent_2", "codex").worker).toBe("core");
    expect(existsSync(join(marketJobRoomsDir(userDataPath), "agent_2.worker"))).toBe(false);
    // An agent id is never a path.
    expect(() => current.setJobWorker("../agent_1", "core")).toThrow(/does not know that agent/);
    // With a job room every job is Core's: nothing to choose, and a saved choice is not read.
    const { host: sealed } = start({ entry: null, jobRoom: true, workers: { claude: "/opt/bin/claude", codex: "/opt/bin/codex" } });
    expect(sealed.jobWorker("agent_1")).toMatchObject({ choosable: false, worker: "core" });
    expect(sealed.setJobWorker("agent_1", "codex").worker).toBe("core");
    void sealed.stop();
  });

  it("keeps the socket path short enough for every system", () => {
    const deep = join(tmpdir(), "a".repeat(180));
    const path = marketSocketPath(deep, "mainnet");
    if (process.platform !== "win32") expect(Buffer.byteLength(path)).toBeLessThanOrEqual(100);
    expect(marketSocketPath(deep, "sandbox")).not.toBe(path);
    // The background wallet's unlock socket fits wherever the wallet's does.
    expect(Buffer.byteLength(unlockSocketPath(path))).toBeLessThanOrEqual(Buffer.byteLength(path));
  });

  it.each(["sandbox", "mainnet"] as const)("switches away from %s during the service lookup before provisioning", async initial => {
    const next = initial === "sandbox" ? "mainnet" : "sandbox";
    const dir = mkdtempSync(join(tmpdir(), "network-switch-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const data = join(dir, "wallet");
    mkdirSync(join(data, "practice"), { recursive: true });
    writeFileSync(join(data, "practice", "kept"), "sentinel");
    writeFileSync(join(data, "desktop.json"), JSON.stringify({ network: initial }));
    const script = join(dir, "fixture.mjs");
    const log = join(dir, "provisioned");
    const secret = randomBytes(32);
    writeFileSync(script, String.raw`
      import fs from "node:fs";
      import { createHash } from "node:crypto";
      const network = process.argv.at(-1);
      const input = JSON.parse(fs.readFileSync(0, "utf8"));
      const digest = createHash("sha256").update(Buffer.from(input.unlockSecret, "base64")).digest("hex");
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({network,digest}) + "\n");
    `);
    let entered!: () => void;
    let resume!: () => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const answer = new Promise<void>(resolve => { resume = resolve; });
    const starts: string[] = [];
    const current = start({ userDataPath: dir, entry: { file: script, kind: "checkout" }, secret,
      backgroundAllowed: () => true, background: {
        kind: "process",
        running: async spec => {
          if (spec.name === backgroundName(dir, initial)) { entered(); await answer; }
          return starts.includes(spec.name);
        },
        start: async spec => { starts.push(spec.name); throw new Error("End of startup fixture."); },
        stop: async () => {},
      },
    }).host;
    const first = current.ensureStarted();
    await checking;
    const change = current.setNetwork(next);
    resume();
    await Promise.all([first, change]);
    expect(starts).toEqual([backgroundName(dir, next)]);
    const records = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(records).toHaveLength(1);
    expect(records[0].network).toBe(next);
    const expectedSecret = next === "mainnet" ? secret : createHmac("sha256", secret).update("agenc-desktop practice money v1").digest();
    expect(records[0].digest).toBe(createHash("sha256").update(expectedSecret).digest("hex"));
    expect(existsSync(join(data, "practice", "kept"))).toBe(next === "mainnet");
  });

  it.skipIf(process.platform === "win32" || node === null)(
    "hands the owner credential only to this profile's own wallet socket, whatever the unlock socket answers",
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
      const expected = marketSocketPath(userDataPath, "mainnet");
      const vault = join(userDataPath, "wallet", "mainnet", "vault.json");
      const service = join(userDataPath, "provision-test.mjs");
      const secret = randomBytes(32);
      writeFileSync(service, `
        import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
        import { dirname } from "node:path";
        const args = process.argv.slice(2);
        if (JSON.stringify(args) !== JSON.stringify(["provision", "--data-dir", ${JSON.stringify(join(userDataPath, "wallet"))}, "--network", "mainnet"])) process.exit(2);
        const { unlockSecret } = JSON.parse(readFileSync(0, "utf8"));
        if (Object.values(process.env).includes(unlockSecret)) process.exit(3);
        const { createHash } = await import("node:crypto");
        mkdirSync(dirname(${JSON.stringify(vault)}), { recursive: true });
        writeFileSync(${JSON.stringify(vault)}, createHash("sha256").update(Buffer.from(unlockSecret, "base64")).digest("hex"), { flag: "wx" });
      `);
      // A socket elsewhere that records whoever reaches it.
      const elsewhere = join(mkdtempSync(join(tmpdir(), "agenc-market-elsewhere-")), "w.sock");
      const reached: string[] = [];
      const decoy = createServer((socket) => {
        reached.push("connected");
        socket.destroy();
      });
      await new Promise<void>((done) => decoy.listen(elsewhere, done));
      // A service that unlocks, then names that other socket as its own.
      let unlock: Server | null = null;
      let stops = 0;
      const manager: BackgroundServiceManager = {
        kind: "process",
        running: async () => unlock !== null,
        async start() {
          expect(readFileSync(vault, "utf8")).toBe(createHash("sha256").update(secret).digest("hex"));
          mkdirSync(dirname(expected), { recursive: true, mode: 0o700 });
          unlock = createServer((socket) => {
            socket.setEncoding("utf8");
            socket.on("data", (chunk: string) => {
              for (const line of chunk.split("\n").filter((part) => part.length > 0)) {
                const message = JSON.parse(line) as { type?: string };
                if (message.type === "hello") socket.write(`${JSON.stringify({ state: "locked" })}\n`);
                if (message.type === "unlock") socket.write(`${JSON.stringify({ ok: true, socket: elsewhere })}\n`);
              }
            });
          });
          await new Promise<void>((done) => unlock!.listen(unlockSocketPath(expected), done));
        },
        async stop() {
          stops += 1;
          await new Promise<void>((done) => (unlock === null ? done() : unlock.close(() => done())));
          unlock = null;
        },
      };
      try {
        const lines: string[] = [];
        const current = start({
          userDataPath,
          entry: { file: service, kind: "checkout" },
          secret,
          background: manager,
          log: (line) => lines.push(line),
        });
        await current.host.ensureStarted();
        expect(reached).toEqual([]);
        expect(lines).toContain("market: background wallet failed (WALLET_OPEN_FAILED)");
        // Its identity is unproved. It may have resumed a paid job.
        expect(stops).toBe(0);
        expect(current.host.state.status).toBe("error");
        await current.host.stop();
      } finally {
        await new Promise<void>((done) => decoy.close(() => done()));
        if (unlock !== null) await manager.stop({} as never);
        rmSync(unlockSocketPath(expected), { force: true });
      }
    },
    30_000,
  );

  it.skipIf(process.platform === "win32" || node === null)(
    "keeps a mainnet wallet reachable when this build normally starts a child",
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
      const real = backgroundName(userDataPath, "mainnet");
      const calls: string[] = [];
      const running = new Set([real]);
      const manager: BackgroundServiceManager = {
        kind: "process",
        running: async (spec) => {
          calls.push(`running ${spec.name === real ? "real" : "practice"}`);
          return running.has(spec.name);
        },
        start: async () => {
          calls.push("start");
        },
        stop: async (spec) => {
          calls.push(`stop ${spec.name === real ? "real" : "practice"}`);
          running.delete(spec.name);
        },
      };
      const lines: string[] = [];
      const current = start({
        userDataPath,
        entry: { file: join(userDataPath, "no-service.mjs"), kind: "checkout" },
        background: manager,
        backgroundAllowed: () => false,
        log: (line) => lines.push(line),
      });
      await current.host.stopLeftovers();
      expect(calls).toEqual(["running practice"]);
      expect(running.has(real)).toBe(true);
      expect(lines).toEqual([]);
    },
    30_000,
  );

  it("stops a practice wallet left in the background at launch, without starting the wallet", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
    const practice = backgroundName(userDataPath, "sandbox");
    const real = backgroundName(userDataPath, "mainnet");
    const running = new Set([practice, real]);
    const calls: string[] = [];
    const manager: BackgroundServiceManager = {
      kind: "process",
      running: async (spec) => running.has(spec.name),
      start: async (spec) => {
        calls.push(`start ${spec.name}`);
      },
      stop: async (spec) => {
        calls.push(`stop ${spec.name}`);
        running.delete(spec.name);
      },
    };
    const current = start({ userDataPath, background: manager });
    await current.host.stopLeftovers();
    // The practice one is stopped; real money that earns in the background is left to earn.
    expect(calls).toEqual([`stop ${practice}`]);
    expect(running.has(real)).toBe(true);
    expect(current.host.state.status).toBe("off");
  });

  it.skipIf(process.platform === "win32" || node === null)(
    "starts the wallet only once a wallet being stopped at launch is gone",
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
      const practice = backgroundName(userDataPath, "sandbox");
      const events: string[] = [];
      let state: "active" | "stopping" | "gone" = "active";
      const manager: BackgroundServiceManager = {
        kind: "process",
        // A unit that is still stopping is not "active" to its service manager.
        running: async (spec) => spec.name === practice && state === "active",
        start: async () => {
          throw new Error("no service manager in this test");
        },
        stop: async (spec) => {
          if (spec.name !== practice) return;
          events.push("stopping");
          state = "stopping";
          await new Promise((resolve) => setTimeout(resolve, 300));
          state = "gone";
          events.push("gone");
        },
      };
      const current = start({
        userDataPath,
        entry: { file: join(userDataPath, "no-service.mjs"), kind: "checkout" },
        background: manager,
        log: (line) => {
          if (/start failed/.test(line)) events.push("wallet started here");
        },
      });
      const launch = current.host.stopLeftovers();
      // Market is opened on practice money while that is under way.
      await current.host.setNetwork("sandbox");
      await launch;
      expect(events).toEqual(["stopping", "gone", "wallet started here"]);
    },
    30_000,
  );

  it.skipIf(process.platform === "win32" || node === null)(
    "stops a practice wallet left in the background by an earlier start, whichever money is opened",
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
      const practice = backgroundName(userDataPath, "sandbox");
      const running = new Set([practice]);
      const stopped: string[] = [];
      const manager: BackgroundServiceManager = {
        kind: "process",
        running: async (spec) => running.has(spec.name),
        start: async () => {
          throw new Error("no service manager in this test");
        },
        stop: async (spec) => {
          stopped.push(spec.name);
          running.delete(spec.name);
        },
      };
      // Real money is opened, and practice may not run in the background (the default).
      const current = start({
        userDataPath,
        entry: { file: join(userDataPath, "no-service.mjs"), kind: "checkout" },
        background: manager,
      });
      await current.host.ensureStarted();
      expect(current.host.state.network).toBe("mainnet");
      expect(stopped).toContain(practice);
      expect(running.has(practice)).toBe(false);
    },
    30_000,
  );

  it.skipIf(process.platform === "win32" || node === null)(
    "keeps a mainnet wallet that refused the connection and avoids starting a second one",
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-host-"));
      const data = join(userDataPath, "wallet", "mainnet");
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, "vault.json"), "existing fixture");
      const expected = marketSocketPath(userDataPath, "mainnet");
      let unlock: Server | null = null;
      const calls: string[] = [];
      const manager: BackgroundServiceManager = {
        kind: "process",
        running: async () => unlock !== null,
        async start() {
          calls.push("start");
          mkdirSync(dirname(expected), { recursive: true, mode: 0o700 });
          unlock = createServer((socket) => {
            socket.setEncoding("utf8");
            socket.on("data", (chunk: string) => {
              for (const line of chunk.split("\n").filter((part) => part.length > 0)) {
                const message = JSON.parse(line) as { type?: string };
                if (message.type === "hello") socket.write(`${JSON.stringify({ state: "locked" })}\n`);
                if (message.type === "unlock") socket.end(`${JSON.stringify({ ok: false, error: "That does not open this wallet." })}\n`);
              }
            });
          });
          await new Promise<void>((done) => unlock!.listen(unlockSocketPath(expected), done));
        },
        async stop() {
          calls.push("stop");
          await new Promise<void>((done) => (unlock === null ? done() : unlock.close(() => done())));
          unlock = null;
        },
      };
      const lines: string[] = [];
      try {
        const current = start({
          userDataPath,
          // A fallback child would fail to start.
          entry: { file: join(userDataPath, "no-service.mjs"), kind: "checkout" },
          background: manager,
          log: (line) => lines.push(line),
        });
        await current.host.ensureStarted();
        expect(calls).toEqual(["start"]);
        expect(lines).toContain("market: background wallet failed (WALLET_OPEN_FAILED)");
        expect(lines.join("\n")).not.toContain("That does not open this wallet");
        expect(lines.some((line) => /start failed/.test(line))).toBe(false);
        expect(current.host.state.status).toBe("error");
        await current.host.stop();
      } finally {
        if (unlock !== null) await manager.stop({} as never);
        rmSync(unlockSocketPath(expected), { force: true });
      }
    },
    60_000,
  );

  it("gives a closing wallet time to end a job and take its services off offer before it is killed", () => {
    // A job program's grace in the worker (2 s), then the wallet's own time for its services (4 s).
    expect(STOP_TIMEOUT_MS).toBeGreaterThanOrEqual(2_000 + 4_000 + 1_000);
    // Under the app's 15 s for quitting.
    expect(STOP_TIMEOUT_MS).toBeLessThan(15_000);
  });

  it("defaults to real money until practice is chosen", () => {
    expect(readMarketNetwork(mkdtempSync(join(tmpdir(), "agenc-market-net-")))).toBe("mainnet");
  });

  it("finds the service from an explicit path, a packaged resource or a checkout", () => {
    const base = { isPackaged: false, resourcesPath: "/nonexistent", appPath: "/nonexistent" };
    expect(resolveMarketService({ ...base, env: {} })).toBeNull();
    expect(resolveMarketService({ ...base, env: { AGENC_WALLET_SERVICE: "relative.mjs" } })).toBeNull();
    if (live) {
      expect(resolveMarketService({ ...base, env: { AGENC_WALLET_SERVICE: checkout } })).toEqual({
        file: checkout,
        kind: "checkout",
      });
    }
  });

  it("runs a vendored service bundle only when the wallet pin names its digest", () => {
    const app = mkdtempSync(join(tmpdir(), "agenc-vendored-service-"));
    mkdirSync(join(app, "vendor"), { recursive: true });
    mkdirSync(join(app, "packaging"), { recursive: true });
    const bundle = join(app, "vendor", "agenc-wallet-service.mjs");
    writeFileSync(bundle, "");
    writeFileSync(join(app, "packaging", "wallet-service.json"), JSON.stringify({ bundle: { sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } }));
    const where = { isPackaged: false, resourcesPath: "/nonexistent", appPath: app, env: {} };
    expect(resolveMarketService(where)).toEqual({ file: bundle, kind: "bundle" });
    writeFileSync(bundle, "changed");
    expect(resolveMarketService(where)).toBeNull();
  });

  it("gives the wallet service its search path on Windows too, and nothing outside its list", () => {
    const copy = {
      Path: "C:\\Windows\\System32;C:\\Program Files\\nodejs",
      SYSTEMROOT: "C:\\Windows",
      windir: "C:\\Windows",
      USERPROFILE: "C:\\Users\\me",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      LocalAppData: "C:\\Users\\me\\AppData\\Local",
      TEMP: "C:\\Users\\me\\AppData\\Local\\Temp",
      OPENAI_API_KEY: "sk-not-for-the-wallet",
      AGENC_HOME: "C:\\elsewhere",
    };
    expect(walletServiceEnv(copy, "C:\\Users\\me\\.agenc", "win32")).toEqual({
      AGENC_HOME: "C:\\Users\\me\\.agenc",
      PATH: "C:\\Windows\\System32;C:\\Program Files\\nodejs",
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      USERPROFILE: "C:\\Users\\me",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      TEMP: "C:\\Users\\me\\AppData\\Local\\Temp",
    });
    // Elsewhere names are exact: a `Path` is not the search path.
    expect(walletServiceEnv({ PATH: "/usr/bin", Path: "/not/this", HOME: "/home/me", ANTHROPIC_API_KEY: "x" }, "/home/me/.agenc", "linux")).toEqual({
      AGENC_HOME: "/home/me/.agenc",
      PATH: "/usr/bin",
      HOME: "/home/me",
    });
  });

  it("publishes and reads deliveries on the real marketplace unless told not to", () => {
    const store = marketDeliveryStore({});
    expect(store?.artifactBaseUrl).toMatch(/^https:\/\//);
    expect(store?.artifactUploadUrl).toBe("https://agenc.ag/api/artifacts");
    expect(store?.artifactRegistryUrl).toBe("https://marketplace.agenc.tech/api/artifacts");
    expect(marketDeliveryStore({ AGENC_WALLET_DELIVERY_STORE: "off" })).toBeNull();
  });

  it("only offers earning where Core can sandbox a job", () => {
    const rooms = join(tmpdir(), "agenc-market-rooms");
    expect(coreEarnExecutor("/nonexistent/agenc", rooms, node ?? "/nonexistent/node")).toBeNull();
    if (node !== null) {
      expect(coreEarnExecutor(node, rooms, node, "win32")).toBeNull();
      expect(coreEarnExecutor(node, "relative/rooms", node, "linux")).toBeNull();
      expect(coreEarnExecutor(node, rooms, "/nonexistent/node", "linux")).toBeNull();
      const executor = coreEarnExecutor(node, rooms, node, "linux");
      expect(executor?.mode).toBe("sandboxed");
      // A room of its own per agent, Core's program, the time it may take, the request.
      expect(executor?.argv).toEqual([node, "-e", JOB_ROOM_SCRIPT, join(rooms, "{agent}"), node, "780", "{prompt}"]);
      // Core is run headless, denied anything that needs a person, with the
      // user's own additions left out, on its smallest allowance.
      for (const flag of ['"-p"', '"--bare"', '"dontAsk"', '"--budget", "eco"', '"--output-format", "json"']) {
        expect(JOB_ROOM_SCRIPT).toContain(flag);
      }
      // With a job room, the job goes to the room's program instead: the
      // room, Core's program, the time, the room's system files, the request.
      const room = { program: "/opt/agenc/job-room.mjs", assetsDir: "/opt/agenc/job-room" };
      const sealed = coreEarnExecutor(node, rooms, node, "linux", room);
      expect(sealed?.argv).toEqual([
        node, room.program, "job", join(rooms, "{agent}"), node, "780", room.assetsDir,
        // Filled in by the wallet: where to leave files, what a file's address starts with, the least the job pays.
        "{outbox}", "{files}", "{pay}", "{jobDeadline}", "{requestSource}",
        "{prompt}",
      ]);
      // A wallet that reads the room itself also fills in Core's program as it is then, and the seconds of the job's own model.
      expect(liveRoomArgv(sealed!.argv)).toEqual([
        node, room.program, "job", join(rooms, "{agent}"), "{roomCore}", "{jobSeconds}", room.assetsDir,
        "{outbox}", "{files}", "{pay}", "{jobDeadline}", "{requestSource}", "{prompt}",
      ]);
      expect(sealed?.envAllowlist).toEqual(["AGENC_HOME", "LD_LIBRARY_PATH"]);
      expect(coreEarnExecutor(node, rooms, node, "win32", room)).toBeNull();
      // Without a job room the person's home, name and own CLIs ride along for an agent whose jobs they
      // handed to one of them ("" for a CLI that is not there); with a room, never.
      const own = { home: "/Users/me", user: "me", claude: "/opt/bin/claude", codex: null };
      expect(coreEarnExecutor(node, rooms, node, "linux", null, own)?.argv).toEqual(
        [node, "-e", JOB_ROOM_SCRIPT, join(rooms, "{agent}"), node, "780", "/Users/me", "me", "/opt/bin/claude", "", "{prompt}"]);
      expect(coreEarnExecutor(node, rooms, node, "linux", room, own)?.argv).toEqual(sealed?.argv);
    }
  });

  it("finds a job room only where its program and its system files both are", () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-job-room-"));
    const app = join(base, "app");
    const profile = join(base, "profile");
    const find = (env: NodeJS.ProcessEnv = {}, platform: NodeJS.Platform = "linux") =>
      resolveJobRoom({ env, isPackaged: false, resourcesPath: join(base, "resources"), appPath: app, userDataPath: profile, platform });
    expect(find()).toBeNull();
    mkdirSync(join(app, "vendor"), { recursive: true });
    writeFileSync(join(app, "vendor", "agenc-job-room.mjs"), "");
    writeFileSync(join(app, "vendor", "agenc-job-room.json"), JSON.stringify({ program: { sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } }));
    // The program alone is not a room.
    expect(find()).toBeNull();
    mkdirSync(join(profile, "market-job-room"), { recursive: true });
    writeFileSync(join(profile, "market-job-room", "manifest.json"), "{}");
    expect(find()).toEqual({ program: join(app, "vendor", "agenc-job-room.mjs"), assetsDir: join(profile, "market-job-room") });
    // A Mac finds its room the same way (its vfkit sits beside the program); Windows has none yet.
    expect(find({}, "darwin")).toEqual({ program: join(app, "vendor", "agenc-job-room.mjs"), assetsDir: join(profile, "market-job-room") });
    expect(find({}, "win32")).toBeNull();
    // A named folder is the only one looked in, and it has to hold the list.
    expect(find({ AGENC_JOB_ROOM_ASSETS: join(base, "elsewhere") })).toBeNull();
    expect(find({ AGENC_JOB_ROOM_ASSETS: "relative/place" })).toBeNull();
    expect(find({ AGENC_JOB_ROOM_PROGRAM: join(base, "missing.mjs") })).toBeNull();
    // An installed app carries both beside the wallet service.
    mkdirSync(join(base, "resources", "agenc-wallet"), { recursive: true });
    mkdirSync(join(base, "resources", "agenc-job-room"), { recursive: true });
    writeFileSync(join(base, "resources", "agenc-wallet", "job-room.mjs"), "");
    writeFileSync(join(base, "resources", "agenc-job-room", "manifest.json"), "{}");
    expect(
      resolveJobRoom({ env: {}, isPackaged: true, resourcesPath: join(base, "resources"), appPath: app, userDataPath: profile, platform: "linux" }),
    ).toEqual({ program: join(base, "resources", "agenc-wallet", "job-room.mjs"), assetsDir: join(base, "resources", "agenc-job-room") });
  });

  it("keeps a paid job's runs apart from the person's chats", () => {
    const profile = join(tmpdir(), "agenc-profile");
    expect(marketJobRoomsDir(profile)).toBe(join(profile, "market-jobs"));
    expect(isMarketJobRoom(join(profile, "market-jobs", "agent_1"), profile)).toBe(true);
    expect(isMarketJobRoom(join(profile, "market-jobs"), profile)).toBe(true);
    expect(isMarketJobRoom(join(profile, "market-jobs-of-mine"), profile)).toBe(false);
    expect(isMarketJobRoom(join(profile, "projects", "market-jobs"), profile)).toBe(false);
    expect(isMarketJobRoom("/home/me/code", profile)).toBe(false);
    // The throwaway folder a job's agent is told it works in.
    expect(isMarketJobRoom(`${JOB_PROJECT_PREFIX}a1B2c3`, profile)).toBe(true);
    expect(isMarketJobRoom(`/private${JOB_PROJECT_PREFIX}a1B2c3`, profile)).toBe(true);
    expect(isMarketJobRoom("/tmp/agenc-market", profile)).toBe(false);
    // It must not give away who the person is.
    expect(JOB_PROJECT_PREFIX.startsWith("/tmp/")).toBe(true);
  });

  describe.skipIf(process.platform === "win32" || node === null)("a job's room", () => {
    /** A stand-in for Core: it records how it was run and prints what it is told to. */
    function standIn(prints: string, exits = 0) {
      const base = mkdtempSync(join(tmpdir(), "agenc-market-room-"));
      const core = join(base, "core");
      writeFileSync(
        core,
        [
          "#!/bin/sh",
          `seen="${base}/seen"`,
          'mkdir -p "$seen"',
          'pwd > "$seen/cwd"',
          'ls -A > "$seen/found"',
          'for last; do :; done',
          'printf "%s" "$last" > "$seen/request"',
          'printf "%s\\n" "$#" > "$seen/count"',
          'printf "%s " "$@" > "$seen/all"',
          "echo x > made-by-job.txt",
          'echo "what Core says while it works" >&2',
          `cat "${base}/prints"`,
          `exit ${exits}`,
        ].join("\n"),
        { mode: 0o755 },
      );
      writeFileSync(join(base, "prints"), prints);
      const room = join(base, "agent_1");
      const run = (request: string, at: string = room, reviewInputs = false) =>
        spawnSync(node!, ["-e", JOB_ROOM_SCRIPT, at, core, "780", request], { encoding: "utf8", cwd: base,
          env: { ...process.env, AGENC_JOB_REVIEW_INPUTS: reviewInputs ? "1" : "0" } });
      const seen = (name: string): string => readFileSync(join(base, "seen", name), "utf8");
      return { base, room, run, seen };
    }
    const done = (finalMessage: string, extra: Record<string, unknown> = {}): string =>
      `${JSON.stringify({ type: "result", sessionId: "s", exitCode: 0, finalMessage, ...extra })}\n`;

    it("refuses revision files before invoking fallback Core", () => {
      const { room, run, seen } = standIn(done("Finished."));
      expect(run("@private.txt", room, true).status).toBe(70);
      expect(() => seen("all")).toThrow();
    });

    it("preserves addresses and mentions in ordinary practice and own requests", () => {
      const { run, seen } = standIn(done("Finished."));
      const request = "Send the draft for @editor to contact@example.org.";
      expect(run(request).status).toBe(0);
      expect(seen("request")).toBe(request);
    });

    it("is emptied before and after, and the request reaches Core untouched", () => {
      const { base, room, run, seen } = standIn(done("The finished work."));
      // Something the last job left behind, hidden files included.
      mkdirSync(join(room, ".git", "objects"), { recursive: true });
      writeFileSync(join(room, ".git", "objects", "old"), "left over");
      writeFileSync(join(room, "notes.txt"), "left over");
      const request = "a 'quoted' request\nwith $(echo no) `expansion` and \"more\"\n--output-format text";

      const result = run(request);

      expect(result.status).toBe(0);
      // macOS gives /var as /private/var: compare the real folders.
      expect(realpathSync(seen("cwd").trim())).toBe(realpathSync(room));
      // Nothing of the last job was there to read...
      expect(seen("found")).toBe("");
      // ...the request is one argument, the last one, exactly as written...
      expect(seen("request")).toBe(request);
      expect(seen("count").trim()).toBe("12");
      expect(seen("all")).toContain("-p --bare --permission-mode dontAsk --budget eco --deadline +780 --output-format json -- ");
      // ...and nothing of this job is left for the next one.
      expect(readdirSync(room)).toEqual([]);
      expect(readdirSync(base).sort()).toEqual(["agent_1", "core", "prints", "seen"]);
    });

    it("hands back only the finished work", () => {
      // Core's chatter, its events and its report all come before the answer.
      const noisy =
        "I'll summarize the text and check the workspace.\n" +
        `${JSON.stringify({ type: "event", text: "- [x] Two plain sentences." })}\n` +
        done("  Two plain sentences.\nNothing else.  ", { usableFinalAnswer: true });
      const { run } = standIn(noisy);

      const result = run("Summarise this.");

      expect(result.status).toBe(0);
      expect(result.stdout).toBe("Two plain sentences.\nNothing else.\n");
    });

    it("reads a result printed as one whole document too", () => {
      const pretty = JSON.stringify(
        { type: "result", exitCode: 0, finalMessage: "Done.", events: [{ type: "event" }] },
        null,
        2,
      );
      expect(standIn(pretty).run("x").stdout).toBe("Done.\n");
    });

    it("delivers nothing when the run did not end with a usable answer", () => {
      for (const [prints, exits, status] of [
        // Core stopped early (out of time or allowance).
        [done("Partial work.", { exitCode: 5 }), 5, 5],
        // It finished, but says its last words are not an answer.
        [done("I could not do this.", { usableFinalAnswer: false }), 0, 1],
        // No words at all, no result at all, or something that is not a result.
        [done("   "), 0, 1],
        ["Core crashed before it could say anything\n", 0, 1],
        ["", 3, 3],
        [`${JSON.stringify({ type: "event", finalMessage: "not a result" })}\n`, 0, 1],
      ] as const) {
        const result = standIn(prints, exits).run("x");
        expect(result.stdout, prints).toBe("");
        expect(result.status, prints).toBe(status);
      }
    });

    it("hands the job to the person's own CLI they chose for this agent, with their home and its own sign-in", () => {
      const { base, room } = standIn(done("Core's work."));
      const home = mkdtempSync(join(tmpdir(), "agenc-market-home-"));
      const claude = join(base, "claude");
      writeFileSync(claude, ["#!/bin/sh", "for last; do :; done",
        `printf '{"type":"result","is_error":false,"result":"claude %s %s %s"}' "$HOME" "\${CLAUDE_CODE_SIMPLE:-none}" "$last"`].join("\n"), { mode: 0o755 });
      const codex = join(base, "codex");
      writeFileSync(codex, ["#!/bin/sh", 'out=""',
        'while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; last="$1"; shift; done',
        'printf "codex %s %s" "$HOME" "$last" > "$out"'].join("\n"), { mode: 0o755 });
      const run = (worker: string | null, codexAt = codex) => {
        if (worker === null) rmSync(`${room}.worker`, { force: true });
        else writeFileSync(`${room}.worker`, worker);
        return spawnSync(node!, ["-e", JOB_ROOM_SCRIPT, room, join(base, "core"), "780", home, "me", claude, codexAt, "Name three cafes"],
          { encoding: "utf8", cwd: base, env: { ...process.env, CLAUDE_CODE_SIMPLE: "1" } });
      };
      const byClaude = run("claude-code");
      expect(byClaude.status).toBe(0);
      // The person's home, and Claude Code's simple mode (which hides its sign-in) left out.
      expect(byClaude.stdout).toBe(`claude ${home} none Name three cafes\n`);
      const byCodex = run("codex");
      expect(byCodex.status).toBe(0);
      expect(byCodex.stdout).toBe(`codex ${home} Name three cafes\n`);
      // No choice, an odd one, or a CLI that is not there: Core, as before.
      expect(run(null).stdout).toBe("Core's work.\n");
      expect(run("bash").stdout).toBe("Core's work.\n");
      expect(run("codex", "").stdout).toBe("Core's work.\n");
      // The room is emptied after the CLI's run as well.
      expect(readdirSync(room)).toEqual([]);
      // Anything else between Core's time and the request is refused.
      expect(spawnSync(node!, ["-e", JOB_ROOM_SCRIPT, room, join(base, "core"), "780", home, "x"], { cwd: base }).status).toBe(70);
    });

    it("never empties a folder it was not given properly", () => {
      const { base, run } = standIn(done("x"));
      writeFileSync(join(base, "keep.txt"), "mine");
      // No room, a relative room, a time that is not a number.
      expect(run("x", "").status).toBe(70);
      expect(run("x", "agent_1").status).toBe(70);
      expect(
        spawnSync(node!, ["-e", JOB_ROOM_SCRIPT, join(base, "agent_1"), join(base, "core"), "soon", "x"], { cwd: base }).status,
      ).toBe(70);
      expect(readdirSync(base).sort()).toEqual(["core", "keep.txt", "prints"]);
    });
  });

  it("takes no stranger's job with real money unless asked to, and never without a job room", () => {
    expect(realMoneyEarning({})).toBe("off");
    expect(realMoneyEarning({}, true)).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "yes" }, true)).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "own-jobs" })).toBe("own-jobs");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "own-jobs" }, true)).toBe("own-jobs");
    // Asking for anyone's jobs on a computer with no job room changes nothing.
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: " OPEN " })).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: " OPEN " }, false)).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: " OPEN " }, true)).toBe("open");
  });
});

// These two fixtures buy plain text in the local practice market. Exercise
// the same full-delivery requirement as the Jobs screen before paying.
async function reviewedPracticeText(host: MarketHost, jobId: string, expected: string) {
  expect(host.state.network).toBe("sandbox");
  const terms = await host.call("jobs.reviewRecord", { jobId, termsOnly: true });
  if (!terms.ok) throw new Error(terms.error.message);
  const { quote } = terms.result as MethodResult<"jobs.reviewRecord">;
  if (!quote?.claim || !quote.claimGeneration || !quote.submissionCount) throw new Error("Missing claim terms");
  const delivery = await host.call("jobs.delivery", { jobId });
  if (!delivery.ok) throw new Error(delivery.error.message);
  const { result } = delivery.result as MethodResult<"jobs.delivery">;
  expect(result.text).toContain(expected);
  expect(result.verified).toBe(true);
  expect(result.textTruncated).not.toBe(true);
  expect(result.files).toEqual([]);
  const hash = createHash("sha256").update(result.text!).digest("hex");
  expect(result.hash).toBe(hash);
  const displayHash = createHash("sha256").update(JSON.stringify([result.text, []])).digest("hex");
  return { jobId, quoteId: quote.id, shown: {
    jobId, claim: quote.claim, generation: quote.claimGeneration, round: quote.submissionCount, hash, displayHash,
  } };
}

describe.skipIf(!live)("wallet host with the real service (practice money)", () => {
  it("lets an agent request one verified practice job and only the panel approve it with the room switch on", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-chosen-room-"));
    writeTakeJobs(userDataPath, true);
    const { host: market } = start({
      userDataPath,
      executor: { ...standInExecutor("Room delivery"), jobRoom: true },
      earningChoice: {
        takeJobs: () => readTakeJobs(userDataPath), setTakeJobs: on => writeTakeJobs(userDataPath, on),
        room: () => ({ available: true }), environment: () => null,
      },
    });
    await market.setNetwork("sandbox");
    const { agentId, client } = await market.agentConnection();
    expect(await market.call("work.choose", { agentId, manual: true })).toMatchObject({ ok: true });
    expect(await market.call("agents.fund", { agentId, amount: { usdCents: 2000 } })).toMatchObject({ ok: true });
    expect(await market.call("agents.setBudget", { agentId, perDayCents: 500 })).toMatchObject({ ok: true });
    expect(await earnOn(market, agentId)).toMatchObject({ ok: true });
    let task: string | undefined;
    for (let attempt = 0; attempt < 80 && !task; attempt++) {
      task = (await client.call("work.list", { agentId }).catch(() => null))?.jobs.find(job => job.title === "Write one friendly line")?.task;
      if (!task) await new Promise(resolve => setTimeout(resolve, 200));
    }
    expect(task).toBeDefined();
    const quote = await client.call("work.quote", { agentId, task: task!, action: "claim" });
    expect(quote.job.deposit.lamports).toBe("5000000");
    await expect(client.call("work.decide", { id: quote.id, approve: true })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await switchTakeJobs(userDataPath, false);
    await expect(client.call("work.quote", { agentId, task: task!, action: "claim" })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(await market.call("work.decide", { id: quote.id, approve: true })).toMatchObject({ ok: false });
    await switchTakeJobs(userDataPath, true);
    expect(await market.call("work.decide", { id: quote.id, approve: true })).toMatchObject({ ok: true });
    await switchTakeJobs(userDataPath, false);
    const release = await client.call("work.quote", { agentId, task: task!, action: "release" });
    expect(release.job.depositReturns).toBe(true);
    expect(release.job.releaseWindow?.notice).toContain(`A fresh late release pays the buyer (${release.job.buyer})`);
    expect(release.afterWindow).toBeUndefined();
    expect(await market.call("work.decide", { id: release.id, approve: true })).toMatchObject({ ok: true });
  }, 90_000);

  it("starts the wallet, hires through the agent tools and pays after one approval", async () => {
    const { host: current, userDataPath, events } = start();
    await current.setNetwork("sandbox");
    expect(current.state).toMatchObject({ status: "ready", network: "sandbox", practiceAvailable: true });
    expect(readMarketNetwork(userDataPath)).toBe("sandbox");
    const agentId = current.state.agentId!;

    const overview = await current.call("overview", {});
    expect(overview).toMatchObject({
      ok: true,
      result: { network: "sandbox", main: { balance: { usdCents: 5000 } } },
    });
    expect(await current.displaySolUsd(new AbortController().signal)).toBeNull(); // Practice money never supplies a mainnet quote.
    // A lost hire is asked again only of a wallet that says it keeps one job per key.
    const capabilities = (overview as { result?: { capabilities?: unknown } }).result?.capabilities;
    expect(current.oneJobPerKey()).toBe(Array.isArray(capabilities) && capabilities.includes("earn-finishing"));

    // The chat tools use a connection that is bound to the agent.
    const { client } = await current.agentConnection();
    expect(client.role).toBe("agent");
    await expect(client.call("overview", {})).rejects.toMatchObject({ code: "NOT_ALLOWED" });

    const found = await runMarketTool(client, agentId, "market_find", { query: "haiku" });
    expect(found.services?.[0]?.name).toBe("Haiku Writer");

    const hiring = runMarketTool(client, agentId, "market_hire", {
      service: found.services![0]!.id,
      request: "A haiku about the sea.",
    });
    let approvalId: string | undefined;
    for (let attempt = 0; attempt < 100 && approvalId === undefined; attempt += 1) {
      const list = await current.call("approvals.list", {});
      if (list.ok) approvalId = (list.result as { approvals: { id: string }[] }).approvals[0]?.id;
      if (approvalId === undefined) await new Promise((done) => setTimeout(done, 50));
    }
    expect(approvalId).toBeDefined();
    expect(events.some((event) => event.type === "approval")).toBe(true);
    expect(await current.call("approvals.decide", { approvalId, approve: true })).toMatchObject({ ok: true });
    const hired = await hiring;
    expect(hired.ok).toBe(true);

    const delivered = await runMarketTool(
      client,
      agentId,
      "market_status",
      { job_id: hired.job!.job_id, wait: true },
      { statusWaitMs: 40_000 },
    );
    expect(delivered.job?.status).toBe("delivered");
    expect(delivered.job?.delivery?.untrusted_content).toContain("A haiku about the sea.");

    const paid = await runMarketTool(client, agentId, "market_review", {
      job_id: hired.job!.job_id,
      action: "approve",
    });
    expect(paid.ok).toBe(false);
    const jobId = hired.job!.job_id;
    const payment = await reviewedPracticeText(current, jobId, "A haiku about the sea.");
    expect(await current.call("jobs.approve", payment)).toMatchObject({ ok: true, result: { job: { status: "paid" } } });

    await current.stop();
    expect(current.state.agentId).toBeNull();
  }, 90_000);

  it("holds a turned-down delivery for the provider's dispute, with the buyer's first record and the kept fee the service names", async () => {
    const { host: current } = start();
    await current.setNetwork("sandbox");
    const agentId = current.state.agentId!;
    const ok = <T>(answer: Awaited<ReturnType<MarketHost["call"]>>): T => {
      if (!answer.ok) throw new Error(`${answer.error.code}: ${answer.error.message}`);
      return answer.result as T;
    };
    type Job = {
      id: string;
      status: string;
      statusText: string;
      firstRecordCost: { lamports: string } | null;
      turnDown: { disputable: boolean; disputed: boolean; disputeEndsAt: number | null; ifNobodyActs: string; bond: { lamports: string } | null; providerSuspended: boolean } | null;
    };
    // Revision 9 keeps only the marker left where a tidied job's record was, and the fees: at the practice rent that is
    // (128 + 56) x 6,960 lamports and 30,000 of fees, where revision 8 kept the whole record and the safety check's deposit.
    const found = ok<{ services: { listing: string; name: string }[]; networkFee: { lamports: string } }>(
      await current.call("market.find", { query: "haiku" }),
    );
    expect(found.networkFee.lamports).toBe(String((128 + 56) * 6_960 + 30_000));
    ok(await current.call("agents.fund", { agentId, amount: { usdCents: 300 } }));
    ok(await current.call("agents.setBudget", { agentId, perDayCents: 500 }));
    const placed = ok<{ job: Job; approval: { id: string } | null }>(
      await current.call("wallet.quoteHire", { agentId, listing: found.services[0]!.listing, request: "A haiku about the tide.", idempotencyKey: "turn-down-1" }),
    );
    if (placed.approval !== null) ok(await current.call("approvals.decide", { approvalId: placed.approval.id, approve: true }));
    let job = placed.job;
    for (let attempt = 0; attempt < 240 && job.status !== "delivered"; attempt += 1) {
      await new Promise((done) => setTimeout(done, 250));
      job = ok<{ job: Job }>(await current.call("jobs.get", { jobId: placed.job.id })).job;
    }
    expect(job.status).toBe("delivered");
    // This agent's money has never cancelled or turned down a job: the first one starts its record, and says what it costs.
    expect(BigInt(job.firstRecordCost?.lamports ?? "0")).toBeGreaterThan(0n);

    // The wallet reads the freeze back before it answers: the answer already has
    // the revision 9 rule and its clock (justTurnedDown is only for a read that lags).
    expect(await current.call("jobs.refund", { jobId: job.id })).toMatchObject({ ok: false });
    const { quote } = ok<{ quote: { id: string } }>(await current.call("jobs.reviewRecord", { jobId: job.id, termsOnly: true }));
    const draft = { quoteId: quote.id, action: "reject", note: "The last line is missing.", attachments: [] };
    const answered = ok<{ job: Job & { reviewEndsAt: number | null } }>(await current.call("jobs.confirmReview", { jobId: job.id, review: draft })).job;
    expect(answered.status).toBe("in_review");
    expect(answered.turnDown).toMatchObject({ disputable: true, disputed: false, ifNobodyActs: "buyer_refunded", providerSuspended: false });
    expect(answered.reviewEndsAt).toBe(answered.turnDown?.disputeEndsAt);
    const held: Job = ok<{ job: Job }>(await current.call("jobs.get", { jobId: job.id })).job;
    expect(held.status).toBe("in_review");
    expect(held.turnDown).toMatchObject({ disputable: true, disputed: false, ifNobodyActs: "buyer_refunded", providerSuspended: false });
    // A tenth of $0.20 is under the floor: the bond is 0.01 SOL.
    expect(held.turnDown?.bond?.lamports).toBe("10000000");
    expect(held.turnDown?.disputeEndsAt ?? 0).toBeGreaterThan(Date.now() + 60 * 3_600_000);
    expect(held.statusText).toMatch(/^You turned this down\. The time to dispute it ends in 3 days\. If nobody disputes it, the price comes back then\.$/);
    expect(held.firstRecordCost).toBeNull();

    // Only the provider's person disputes, and never through an agent's connection.
    expect(await current.call("jobs.dispute", { jobId: job.id })).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    const { client } = await current.agentConnection();
    await expect(client.call("jobs.dispute", { jobId: job.id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
  }, 120_000);

  it("keeps a paid job's history once it is tidied and its record on the marketplace is compacted", async () => {
    const { host: current } = start();
    await current.setNetwork("sandbox");
    const agentId = current.state.agentId!;
    const ok = <T>(answer: Awaited<ReturnType<MarketHost["call"]>>): T => {
      if (!answer.ok) throw new Error(`${answer.error.code}: ${answer.error.message}`);
      return answer.result as T;
    };
    type Job = { id: string; status: string; rating: number | null; canRefund: boolean; canApprove: boolean; result: { text: string | null } | null };
    const found = ok<{ services: { listing: string }[] }>(await current.call("market.find", { query: "haiku" }));
    ok(await current.call("agents.fund", { agentId, amount: { usdCents: 300 } }));
    ok(await current.call("agents.setBudget", { agentId, perDayCents: 500 }));
    const placed = ok<{ job: Job; approval: { id: string } | null }>(
      await current.call("wallet.quoteHire", { agentId, listing: found.services[0]!.listing, request: "A haiku about the harbour.", idempotencyKey: "compacted-1" }),
    );
    if (placed.approval !== null) ok(await current.call("approvals.decide", { approvalId: placed.approval.id, approve: true }));
    const jobOf = async (): Promise<Job> => ok<{ job: Job }>(await current.call("jobs.get", { jobId: placed.job.id })).job;
    let job = placed.job;
    for (let attempt = 0; attempt < 240 && job.status !== "delivered"; attempt += 1) {
      await new Promise((done) => setTimeout(done, 250));
      job = await jobOf();
    }
    expect(job.status).toBe("delivered");
    const payment = await reviewedPracticeText(current, job.id, "A haiku about the harbour.");
    ok(await current.call("jobs.approve", payment));
    // Stars are paid from the payer's own money: rate with the quote for this exact score.
    const stars = ok<{ id: string }>(await current.call("jobs.ratingQuote", { jobId: job.id, score: 5 }));
    ok(await current.call("jobs.rate", { jobId: job.id, score: 5, ratingQuoteId: stars.id }));
    // Rated, the job is tidied on the wallet's next look: on revision 9 that compacts its record into a marker.
    // The wallet looks once a minute while a job is under way (agenc-protocol #359).
    type Entry = { kind: string; jobId: string | null };
    let tidied = false;
    for (let attempt = 0; attempt < 400 && !tidied; attempt += 1) {
      await new Promise((done) => setTimeout(done, 250));
      tidied = ok<{ activity: Entry[] }>(await current.call("activity.list", { limit: 30 })).activity.some(
        (entry) => entry.kind === "tidied" && entry.jobId === job.id,
      );
    }
    expect(tidied).toBe(true);
    // It still reads as the finished job it was, from the wallet's own records.
    const after = await jobOf();
    expect(after).toMatchObject({ status: "paid", rating: 5, canRefund: false, canApprove: false });
    expect(after.result?.text).toContain("A haiku about the harbour.");
    const listed = ok<{ jobs: Job[] }>(await current.call("jobs.list", { role: "buying", limit: 50 })).jobs;
    expect(listed.find((entry) => entry.id === job.id)?.status).toBe("paid");
  }, 180_000);

  it("carries an offer of a service to the wallet, which answers for itself", async () => {
    // No program to do jobs on this host: the wallet says so, in its own words.
    const idle = start();
    await idle.host.setNetwork("sandbox");
    const offer = { name: "Line Writer", summary: "One friendly line about anything you name.", price: { usdCents: 30 } };
    expect(await idle.host.call("earn.offer", { agentId: idle.host.state.agentId, offer })).toMatchObject({
      ok: false,
      error: { code: "NOT_AVAILABLE" },
    });
    await idle.host.stop();

    // With one, the offer is kept and waits for taking jobs to be switched on.
    const able = start({
      executor: {
        argv: [node!, "-e", "process.stdout.write('Done as asked.')", "{prompt}"],
        mode: "sandboxed",
        envAllowlist: [],
        timeoutMs: 30_000,
      },
    });
    await able.host.setNetwork("sandbox");
    const kept = await able.host.call("earn.offer", { agentId: able.host.state.agentId, offer });
    expect(kept).toMatchObject({
      ok: true,
      result: {
        earn: {
          offer: {
            name: "Line Writer",
            price: { usdCents: 30 },
            status: "paused",
            statusText: "Switch on taking jobs to put this on offer.",
            listed: false,
            wanted: true,
          },
        },
      },
    });
    // The one-time cost is shown before the service exists.
    const cost = (kept as { result: { earn: { offerCost: { usdCents: number } | null } } }).result.earn.offerCost;
    expect(cost?.usdCents).toBeGreaterThan(0);
  }, 90_000);

  it("enables Earns and offers the service on the outside agent's own wallet account", async () => {
    const { host } = start({ executor: standInExecutor("Proofread copy.") });
    await host.setNetwork("sandbox");
    const { agentId } = await host.outsideAgentConnection({ scope: "agenc-desktop:outside-agent:codex", name: "Codex" });
    const list = () => host.offers.run(agentId, { action: "list" });
    const terms = { action: "create", name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };
    expect(await host.offers.run(agentId, terms)).toMatchObject({ outcome: "waiting" });
    const [ask] = host.offers.asks();
    expect(ask).toMatchObject({ agentId, enableEarns: true, funding: { needsApproval: true } });
    // The service waits as a private draft until the person says yes.
    expect(await list()).toMatchObject({ takes_jobs: false, services: [{ name: terms.name, status: "draft" }] });
    // Approve the funding quote the card shows now: the wallet may have refreshed it since the ask.
    const [current] = host.offers.asks();
    expect(current?.id).toBe(ask!.id);
    expect(current!.quote?.quoteId).toBeTruthy();
    expect(await host.offers.decide(current!.id, true, current!.quote!.quoteId)).toEqual({ ok: true });
    expect(await list()).toMatchObject({ takes_jobs: true, services: [{ name: terms.name }] });
    expect(await host.offers.run(host.state.agentId!, { action: "list" })).toMatchObject({ takes_jobs: false, services: [] });
  }, 90_000);

  it("keeps an earning agent working with the app closed, and opens it again without sending the secret", async () => {
    const secret = randomBytes(32);
    const manager = processManager();
    const executor = standInExecutor("Welcome to the street, neighbour.");
    const lines: string[] = [];
    // Practice money runs in the background only when asked to (for trying it out).
    const backgroundAllowed = () => true;
    const first = start({ secret, executor, background: manager, backgroundAllowed, log: (line) => lines.push(line) });
    const pidFile = join(first.userDataPath, "wallet", "background", `${backgroundName(first.userDataPath, "sandbox")}.pid`);
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let pid = 0;
    try {
      // With a service manager the wallet runs under it, not as this app's child.
      await first.host.setNetwork("sandbox");
      expect(first.host.state).toMatchObject({ status: "ready", network: "sandbox" });
      pid = Number(readFileSync(pidFile, "utf8"));
      expect(alive(pid)).toBe(true);
      expect(lines.some((line) => /background \(process, unlocked\)/.test(line))).toBe(true);
      // The secret is in nothing that process was started with.
      if (process.platform === "linux") {
        const started = readFileSync(`/proc/${pid}/cmdline`, "utf8") + readFileSync(`/proc/${pid}/environ`, "utf8");
        expect(started).not.toContain(secret.toString("base64"));
        expect(started).toContain("--unlock-socket");
      }
      const agentId = first.host.state.agentId!;
      expect(await earnOn(first.host, agentId)).toMatchObject({ ok: true });

      // The app closes while the agent takes jobs: the wallet keeps running.
      await first.host.stop();
      expect(alive(pid)).toBe(true);
      // ...and the agent is paid for a job while nobody is looking. Since agenc-protocol #359 the worker
      // looks for jobs once a minute, and sees the payment on a later look: measured, about three minutes.
      const ledger = join(first.userDataPath, "wallet", "practice", "earn", agentId, "state.json");
      let paidTask: string | null = null;
      for (let attempt = 0; attempt < 720 && paidTask === null; attempt += 1) {
        try {
          const state = JSON.parse(readFileSync(ledger, "utf8")) as { submissions: { task: string; outcome?: string }[] };
          paidTask = state.submissions.find((record) => record.outcome === "accepted")?.task ?? null;
        } catch {
          paidTask = null;
        }
        if (paidTask === null) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(paidTask).not.toBeNull();

      // The app opens again: it reconnects to that wallet, it does not unlock it a second time.
      const second = start({ secret, executor, background: manager, backgroundAllowed, userDataPath: first.userDataPath, log: (line) => lines.push(line) });
      await second.host.ensureStarted();
      expect(second.host.state).toMatchObject({ status: "ready", network: "sandbox", agentId });
      expect(lines.some((line) => /background \(process, reconnected\)/.test(line))).toBe(true);
      expect(Number(readFileSync(pidFile, "utf8"))).toBe(pid);
      // What happened meanwhile reaches the person: the paid job is handed on, to be announced once.
      const jobId = `earn_${agentId}_${paidTask}`;
      for (let attempt = 0; attempt < 40 && !second.events.some((event) => event.type === "job" && event.jobId === jobId); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(second.events).toContainEqual({ type: "job", jobId });
      // The practice town's public job is taken, done and paid by the agent that kept working.
      let done = 0;
      for (let attempt = 0; attempt < 240 && done === 0; attempt += 1) {
        const overview = await second.host.call("overview", {});
        if (overview.ok) done = (overview.result as { agents: { earn: { jobsDone: number } }[] }).agents[0]!.earn.jobsDone;
        if (done === 0) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(done).toBeGreaterThan(0);

      // With nobody taking jobs, closing the app stops the wallet, as it always did.
      expect(await second.host.call("earn.set", { agentId, enabled: false })).toMatchObject({ ok: true });
      // Off may acknowledge while the next practice job is finishing.
      await vi.waitFor(async () => {
        const view = await second.host.call("overview", {});
        expect(view.ok && (view.result as WalletOverview).agents.find(a => a.id === agentId)?.earn.state).toBe("off");
      }, { timeout: 60_000, interval: 100 });
      await second.host.stop();
      expect(alive(pid)).toBe(false);
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 600_000);

  it("keeps an earning agent's wallet running at quit even when it is too busy to say so", async () => {
    const manager = processManager();
    const executor = standInExecutor("Done as asked.");
    const lines: string[] = [];
    const current = start({ executor, background: manager, backgroundAllowed: () => true, log: (line) => lines.push(line) });
    const pidFile = join(current.userDataPath, "wallet", "background", `${backgroundName(current.userDataPath, "sandbox")}.pid`);
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let pid = 0;
    try {
      await current.host.setNetwork("sandbox");
      pid = Number(readFileSync(pidFile, "utf8"));
      const agentId = current.host.state.agentId!;
      expect(await earnOn(current.host, agentId)).toMatchObject({ ok: true });
      // The wallet stops answering, as one waiting on a slow Solana connection would.
      process.kill(pid, "SIGSTOP");
      await current.host.stop();
      process.kill(pid, "SIGCONT");
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(alive(pid)).toBe(true);
      expect(lines.some((line) => /no answer at quit; the wallet keeps running in case an agent is doing a job/.test(line))).toBe(true);
    } finally {
      if (pid > 0 && alive(pid)) {
        process.kill(pid, "SIGCONT");
        process.kill(pid, "SIGKILL");
      }
    }
  }, 90_000);

  it("lets go of a background wallet on a switch without taking its stopping for a crash", async () => {
    const manager = processManager();
    let starts = 0;
    const counting: BackgroundServiceManager = {
      ...manager,
      start: async (spec) => {
        starts += 1;
        await manager.start(spec);
      },
    };
    // Practice in the background; real money in this app, on a Solana connection that answers nothing.
    const current = start({ background: counting, backgroundAllowed: (network) => network === "sandbox", rpcUrl: "http://127.0.0.1:9" });
    const pidFile = join(current.userDataPath, "wallet", "background", `${backgroundName(current.userDataPath, "sandbox")}.pid`);
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let pid = 0;
    try {
      await current.host.setNetwork("sandbox");
      expect(current.host.state).toMatchObject({ status: "ready", network: "sandbox" });
      pid = Number(readFileSync(pidFile, "utf8"));
      const before = current.states.length;
      await current.host.setNetwork("mainnet");
      expect(current.states.slice(before).filter((state) => state.status === "error")).toEqual([]);
      expect(current.host.state).toMatchObject({ status: "ready", network: "mainnet" });
      // Nothing comes back to start the practice wallet that was let go.
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(starts).toBe(1);
      expect(alive(pid)).toBe(false);
      expect(current.host.state).toMatchObject({ status: "ready", network: "mainnet" });
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 120_000);

  it("keeps practice money in this app unless asked otherwise, so a play agent stops earning when it closes", async () => {
    const manager = processManager();
    let started = 0;
    const counting: BackgroundServiceManager = {
      ...manager,
      start: async (spec) => {
        started += 1;
        await manager.start(spec);
      },
    };
    const executor = standInExecutor("Done as asked.");
    const current = start({ executor, background: counting });
    const pidFile = join(current.userDataPath, "wallet", "background", `${backgroundName(current.userDataPath, "sandbox")}.pid`);
    try {
      await current.host.setNetwork("sandbox");
      expect(current.host.state).toMatchObject({ status: "ready", network: "sandbox" });
      const agentId = current.host.state.agentId!;
      expect(await earnOn(current.host, agentId)).toMatchObject({ ok: true });
      await current.host.stop();
      expect(started).toBe(0);
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, 90_000);

  it("moves money for earning above the agent's daily allowance only on the person's yes to the wallet's quote", async () => {
    const { host: current } = start({ executor: standInExecutor("Done as asked.") });
    await current.setNetwork("sandbox");
    const agentId = current.state.agentId!;
    const mainCents = async (): Promise<number> => {
      const overview = await current.call("overview", {});
      if (!overview.ok) throw new Error(overview.error.message);
      return (overview.result as { main: { balance: { usdCents: number } } }).main.balance.usdCents;
    };
    const before = await mainCents();
    // The agent asks every time: switching Earns on moves nothing and is refused, never as a crash.
    const refused = await current.call("earn.set", { agentId, enabled: true, minPayCents: 1 });
    expect(refused).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(await mainCents()).toBe(before);
    // The quote says how much, in the panel's one sentence, and moves nothing either.
    const quoted = await current.earnQuote({ agentId });
    if (!quoted.ok) throw new Error(quoted.error.message);
    expect(quoted.quote).toMatchObject({ agentId, requiresApproval: true });
    expect(fundingApprovalText(quoted.quote.totalFromMain)).toMatch(/^Needs your approval: moving \$\d+\.\d\d from your main balance\.$/);
    expect(await mainCents()).toBe(before);
    // The yes moves at most that, once.
    expect(await current.approveEarnFunding(quoted.quote.quoteId)).toMatchObject({ ok: true });
    expect(await current.approveEarnFunding(quoted.quote.quoteId)).toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    const moved = before - (await mainCents());
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual((quoted.quote.totalFromMain.usdCents ?? 0) + 0.01);
    // Then Earns goes on without asking for more.
    expect(await current.call("earn.set", { agentId, enabled: true, minPayCents: 1 })).toMatchObject({ ok: true, result: { earn: { enabled: true } } });
  }, 90_000);

  it("gives a project's chats the agent made for that project, and every other chat the first one", async () => {
    const { host: current } = start();
    await current.setNetwork("sandbox");
    const first = current.state.agentId!;
    const project = join(tmpdir(), "agenc-market-project");

    // Before the project has an agent, its chats use the first one.
    expect((await current.agentConnection(project)).agentId).toBe(first);

    // One request makes the project its own agent, with one number for its budget.
    const made = await current.call("agents.create", { name: "research", scope: project });
    expect(made).toMatchObject({ ok: true, result: { name: "research", scope: project, budgetCents: 0 } });
    const own = (made as { result: { id: string } }).result.id;
    expect(own).not.toBe(first);
    // Its first day's money comes at once: the allowance, less the fee of moving it, which counts within it (#358).
    const budgeted = await current.call("agents.setBudget", { agentId: own, perDayCents: 300 });
    expect(budgeted).toMatchObject({ ok: true, result: { budgetCents: 300 } });
    const topped = (budgeted as { result: { balance: { usdCents: number } } }).result.balance.usdCents;
    expect(topped).toBeGreaterThan(299);
    expect(topped).toBeLessThanOrEqual(300);

    // From now on that project's chats are that agent, however the folder is written...
    const inProject = await current.agentConnection(`${project}/`);
    expect(inProject.agentId).toBe(own);
    expect(inProject.client.agentId).toBe(own);
    // ...and every other chat is still the first one. Each connection is its agent only.
    const elsewhere = await current.agentConnection(join(tmpdir(), "somewhere-else"));
    expect(elsewhere.agentId).toBe(first);
    expect((await current.agentConnection()).agentId).toBe(first);
    expect(elsewhere.client).not.toBe(inProject.client);

    // A hire from the project's chat is the project agent's: paid from its own
    // budget, with nothing to approve, and not visible to the other agent.
    const found = await runMarketTool(inProject.client, own, "market_find", { query: "haiku" });
    const hired = await runMarketTool(inProject.client, own, "market_hire", {
      service: found.services![0]!.id,
      request: "A haiku about the sea.",
      // Named, because the wallet asks the owner about a hire without a price.
      max_price_usd: 1,
    });
    expect(hired.ok).toBe(true);
    const jobs = await current.call("jobs.list", { role: "buying" });
    expect((jobs as { result: { jobs: { agentId: string }[] } }).result.jobs.map((job) => job.agentId)).toEqual([own]);
    const theirs = await runMarketTool(elsewhere.client, first, "market_status", {});
    expect(JSON.stringify(theirs)).not.toContain("A haiku about the sea.");
    // (Practice money starts over with every restart, so that an agent is
    // still its project's after one is checked in the wallet's own tests.)
  }, 120_000);

  it("saves a backup of real money, says when it goes out of date, and puts it back", async () => {
    // Real money, with a Solana connection that answers nothing: a backup is
    // made and restored from what is on this computer, never from the network.
    const { host: current, userDataPath, states } = start({ secret: randomBytes(32), rpcUrl: "http://127.0.0.1:9" });
    await current.ensureStarted();
    expect(current.state.status, current.state.message ?? "").toBe("ready");
    expect(current.state.network).toBe("mainnet");
    type Overview = { main: { address: string }; agents: { id: string; name: string }[]; backup: { at: number | null; upToDate: boolean } };
    const overview = async (): Promise<Overview> => {
      const answer = await current.call("overview", {});
      if (!answer.ok) throw new Error(answer.error.message);
      return answer.result as Overview;
    };
    const before = await overview();
    expect(before.backup).toEqual({ at: null, upToDate: false });
    expect(before.agents).toHaveLength(1);

    // A password that is too short is refused before anything is written.
    const folder = mkdtempSync(join(tmpdir(), "agenc-market-backup-"));
    const file = join(folder, "backup.agencbackup");
    const short = await current.exportBackup("short", file);
    expect(short.ok).toBe(false);
    expect(existsSync(file)).toBe(false);

    const saved = await current.exportBackup("correct horse battery", file);
    expect(saved).toMatchObject({ ok: true, info: { main: before.main.address, agents: 1 } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // Nothing a stranger could use is readable in the file.
    const text = readFileSync(file, "utf8");
    expect(text).toContain(before.main.address);
    expect((await overview()).backup.upToDate).toBe(true);

    // An agent made afterwards is not in that file, and the wallet says so.
    const made = await current.call("agents.create", { name: "Later" });
    expect(made.ok).toBe(true);
    const stale = await overview();
    expect(stale.agents.map((agent) => agent.name)).toEqual(["My assistant", "Later"]);
    expect(stale.backup.upToDate).toBe(false);

    // The wrong password is caught while everything is still running:
    // nothing is stopped, nothing is moved.
    const seen = states.length;
    const wrong = await current.restoreBackup(file, "not the password");
    expect(wrong).toEqual({ ok: false, message: "That password does not open this backup." });
    expect(states.length).toBe(seen);
    expect(current.state.status).toBe("ready");
    expect((await overview()).agents).toHaveLength(2);
    expect(readdirSync(join(userDataPath, "wallet", "mainnet")).some((name) => name.startsWith("replaced-"))).toBe(false);

    // The right one brings back exactly what was saved. What was here is kept aside.
    const restored = await current.restoreBackup(file, "correct horse battery");
    expect(restored).toMatchObject({ ok: true, info: { main: before.main.address, agents: 1 } });
    expect(current.state.status).toBe("ready");
    const after = await overview();
    expect(after.main.address).toBe(before.main.address);
    expect(after.agents.map((agent) => agent.name)).toEqual(["My assistant"]);
    expect(after.agents[0]!.id).toBe(before.agents[0]!.id);
    expect(after.backup.upToDate).toBe(true);
    expect(readdirSync(join(userDataPath, "wallet", "mainnet")).some((name) => name.startsWith("replaced-"))).toBe(true);
    // The panel was told the wallet went away and came back.
    expect(states.map((state) => state.status).filter((status, index, all) => status !== all[index - 1]).slice(-2)).toEqual(["starting", "ready"]);

    // A file that is not a backup is refused in a sentence.
    const junk = join(folder, "notes.txt");
    writeFileSync(junk, "hello");
    const refused = await current.restoreBackup(junk, "correct horse battery");
    expect(refused).toEqual({ ok: false, message: "That file is not an AgenC backup." });
    expect((await overview()).main.address).toBe(before.main.address);
  }, 180_000);

  it("has nothing to back up with practice money", async () => {
    const { host: current } = start();
    await current.setNetwork("sandbox");
    const answer = await current.exportBackup("correct horse battery", join(tmpdir(), "never-written.agencbackup"));
    expect(answer).toEqual({ ok: false, message: "Practice money is not real, so there is nothing to back up." });
  }, 60_000);

  it("refuses a request the panel is not allowed to make", async () => {
    const { host: current } = start();
    await current.setNetwork("sandbox");
    const answer = await current.call("not.a.method" as never, {});
    expect(answer.ok).toBe(false);
  }, 60_000);
});

it("refuses an unpinned packaged wallet from resources and an explicit override", async () => {
  const root = mkdtempSync(join(tmpdir(), "market-pin-"));
  try {
    mkdirSync(join(root,"agenc-wallet"));
    const file = join(root,"agenc-wallet","service.mjs");
    writeFileSync(file,"export default 'another wallet';");
    const packaged = {isPackaged:true, resourcesPath:root, appPath:root};
    expect(resolveMarketService({...packaged,env:{}})).toBeNull();
    const selected = resolveMarketService({...packaged,env:{AGENC_WALLET_SERVICE:file}});
    expect(selected).toBeNull();
    const unlockSecret = vi.fn(() => { throw new Error("Unexpected unlock request"); });
    const current = start({entry:selected, unlockSecret, userDataPath:root});
    await current.host.ensureStarted();
    expect(current.host.state.status).toBe("unavailable");
    expect(unlockSecret).not.toHaveBeenCalled();
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it("registers the seller's future room before the first download", async () => {
  const {registeredJobRoom,earnExecutorFor} = await import("./marketBoot.js");
  const root = mkdtempSync(join(tmpdir(), "room-install-"));
  try {
    const program = join(root,"room.mjs");
    const assetsDir = join(root,"new-assets");
    writeFileSync(program,"");
    const options = {isPackaged:false, appPath:root, userDataPath:root, resourcesPath:root,
      platform:"linux" as const, env:{AGENC_JOB_ROOM_PROGRAM:program, AGENC_JOB_ROOM_ASSETS:assetsDir}};
    expect(resolveJobRoom(options)).toBeNull();
    const missingHost={...options,findHost:()=>{throw new Error("KVM unavailable");}};
    const future = registeredJobRoom(missingHost);
    expect(future).toBeNull();
    const build = (place:ReturnType<typeof registeredJobRoom>) => coreEarnExecutor(process.execPath, root, process.execPath, "linux", place);
    expect(earnExecutorFor({strangers:false}, null, build, future)).toEqual(build(null));
    expect(build(null)?.argv).toContain(process.execPath);
    expect(earnExecutorFor({strangers:true}, null, build, future)).toBeNull();
    expect(registeredJobRoom({...options,findHost:()=>({})})).toEqual({program,assetsDir});
    mkdirSync(assetsDir);
    writeFileSync(join(assetsDir,"manifest.json"),"{}");
    expect(resolveJobRoom(options)).toEqual({program,assetsDir});
  } finally { rmSync(root,{recursive:true,force:true}); }
});
