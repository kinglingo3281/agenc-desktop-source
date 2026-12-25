import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
/**
 * After Desktop is updated, the wallet an earlier build left running in the
 * background (it kept earning while the app was closed) is still the earlier
 * wallet: it has none of the selling wallet's checks (agenc-protocol #358,
 * #359), and its overview names no "earn-finishing". Nothing that moves money
 * is sent to it. It is replaced by this build's by the rules for starting real
 * money again (`#jobsNow`): once no agent has a paid job, and never when it
 * cannot say, which real money from an earlier build cannot: that one is
 * replaced after the computer restarts. The wallet here is a stand-in that
 * speaks the wallet's socket protocol.
 */
import { LoginRefused } from "./hostLogin/types.js";
import { DISCOVERY_UPDATE } from "../../vendor/agenc-wallet/discovery.js";
import { runMarketTool } from "../../vendor/agenc-wallet/tools.js";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import type { MarketNetwork } from "../../shared/market.js";
import { unlockSocketPath, type BackgroundServiceManager } from "./marketBackground.js";
import {
  EARN_FINISHING,
  isSellingWallet,
  MarketHost,
  marketSocketPath,
  movesMoney,
  showsEveryJob,
  WALLET_UPDATE_LINE,
  WALLET_UPDATE_RESTART_LINE,
} from "./marketHost.js";

const node = findOnPath("node", process.env);

/** One build of the wallet in the background: its unlock socket and its wallet socket. */
interface StandIn {
  readonly calls: Array<[string, unknown]>;
  close(): Promise<void>;
}

function lines(socket: Socket, onLine: (message: Record<string, unknown>) => void): void {
  let buffered = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.length > 0) onLine(JSON.parse(line) as Record<string, unknown>);
    }
  });
}

async function listen(server: Server, path: string): Promise<void> {
  rmSync(path, { force: true });
  await new Promise<void>((done) => server.listen(path, done));
}

/**
 * A wallet build at `socketPath`. `selling` says whether its overview names
 * the selling wallet's contract; `running` whether it was already unlocked
 * (left running by an earlier start) or waits for the start-up line;
 * `earning` is what it says it was started with.
 */
async function standIn(socketPath: string, options: {
  readonly selling: boolean;
  readonly acpUpgrade?: boolean;
  readonly pendingReview?: boolean;
  readonly proposalWallet?: boolean;
  readonly running: boolean;
  readonly earning: "off" | "own-jobs" | "open";
  /** What the agents do: a job under way, or an overview that fails. */
  readonly state: () => "busy" | "idle" | "unreadable";
}): Promise<StandIn> {
  const calls: Array<[string, unknown]> = [];
  let reads = 0;
  // A wallet that stops ends its connections, as a process that exits does.
  const open = new Set<Socket>();
  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  };
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  let credential = "kept-token";
  const unlock = createServer((socket) => {
    track(socket);
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (message.type === "hello") reply(options.running ? { state: "open", nonce: "n1" } : { state: "locked" });
      if (message.type === "prove") reply({ ok: true, socket: socketPath, ownerToken: "kept-token" });
      if (message.type === "unlock") {
        credential = (message.startup as { ownerToken: string }).ownerToken;
        reply({ ok: true, socket: socketPath });
      }
    });
  });
  const wallet = createServer((socket) => {
    track(socket);
    const authenticate = walletHello();
    let hello = false;
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (!hello) {
        hello = authenticate(message, credential, reply) !== null;
        return;
      }
      const { id, method, params } = message as { id: number; method: string; params: unknown };
      calls.push([method, params]);
      if (method === "overview") {
        reads += 1;
        // The first read is the host connecting; later ones are it asking whether a job is under way.
        if (reads > 1 && options.state() === "unreadable") {
          reply({ id, ok: false, error: { code: "NETWORK", message: "No answer." } });
          return;
        }
        const state = options.state() === "busy" ? "working" : "watching";
        reply({
          id,
          ok: true,
          result: {
            agents: [{ id: "agent_1", name: "My assistant", scope: null, earn: { enabled: true, state } }],
            earning: options.earning,
            ...(options.acpUpgrade ? {capabilities:[EARN_FINISHING,"job-terms","job-spend-quotes","contests","service-discovery-v1","chosen-work","delivery-review-v4",
              ...(options.running ? [] : ["room-model-admission-v1"])]} : options.selling ? { capabilities: [EARN_FINISHING, ...(options.running ? [] : ["job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work"]),
              ...(options.running ? (options.proposalWallet ? ["delivery-review-v3"] : []) : ["delivery-review-v4"])] } : {}),
          },
        });
        return;
      }
      if (method === "market.find") {
        reply({ id, ok: true, result: { services: [], total: 0, networkFee: { lamports: "0", usdCents: 0 } } });
        return;
      }
      if (method === "jobs.list") {
        reply({ id, ok: true, result: { jobs: options.pendingReview && (params as { role?: string }).role !== "working" ? [{ id: "pending", role: "buying", status: "delivered" }] : [] } });
        return;
      }
      reply({ id, ok: true, result: { id: "agent_1", earn: { enabled: true, state: "watching" } } });
    });
  });
  await listen(unlock, unlockSocketPath(socketPath));
  await listen(wallet, socketPath);
  return {
    calls,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => unlock.close(() => done()));
      await new Promise<void>((done) => wallet.close(() => done()));
    },
  };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200 && !check(); attempt += 1) await new Promise((done) => setTimeout(done, 25));
  if (!check()) throw new Error(`never: ${what}`);
}

/**
 * A host whose background wallet is `old` (left running by an earlier build,
 * unless `left` is false: then none runs and this host starts its own) until
 * it is replaced by this build's.
 */
async function background(options: {
  readonly setPaidAgent?: (choice: unknown) => void | Promise<void>;
  readonly network: MarketNetwork;
  readonly state: () => "busy" | "idle" | "unreadable";
  readonly earning: "off" | "own-jobs" | "open";
  readonly left?: boolean;
  readonly pendingReview?: boolean;
  readonly proposalWallet?: boolean;
  /** Whether the wallet this host starts names the selling contract (a development checkout may be older). */
  readonly startsSelling?: boolean;
  readonly acpUpgrade?: boolean;
  readonly previousSelling?: boolean;
}) {
  const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-update-"));
  if (options.network === "sandbox") {
    mkdirSync(join(userDataPath, "wallet"), { recursive: true });
    writeFileSync(join(userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
  }
  writeFileSync(join(userDataPath, "this-build-service.mjs"), 'if (process.argv[2] === "update-status") console.log("idle");');
  const saved: string[] = [];
  const socketPath = marketSocketPath(userDataPath, options.network);
  const old = options.left === false
    ? null
    : await standIn(socketPath, { selling: options.previousSelling === true || !!options.pendingReview, proposalWallet: !!options.proposalWallet, pendingReview: !!options.pendingReview, running: true, acpUpgrade: options.acpUpgrade === true, earning: options.earning, state: options.state });
  let current: StandIn | null = old;
  const builds: StandIn[] = [];
  let stops = 0;
  const manager: BackgroundServiceManager = {
    kind: "process",
    running: async () => current !== null,
    async start() {
      current = await standIn(socketPath, {
        selling: options.startsSelling ?? true,
        acpUpgrade: options.acpUpgrade === true,
        pendingReview: !!options.pendingReview,
        running: false,
        earning: options.earning,
        state: () => "idle",
      });
      builds.push(current);
    },
    async stop() {
      stops += 1;
      await current?.close();
      current = null;
    },
  };
  const log: string[] = [];
  const host = new MarketHost({
    userDataPath,
    resolveService: () => ({ file: join(userDataPath, "this-build-service.mjs"), kind: "checkout" }),
    resolveNode: () => node!,
    serviceEnv: () => ({ PATH: process.env.PATH }),
    unlockSecret: () => randomBytes(32),
    // Real money here takes this wallet's own agents' jobs, as the one left running says it does.
    earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 }),
    realMoneyEarning: () => options.earning,
    background: () => manager,
    backgroundAllowed: () => true,
    walletUpdateLookMs: 50,
    setPaidAgent: options.setPaidAgent ?? (choice => {saved.push(choice);}),
    onState: () => {},
    onEvent: () => {},
    log: (line) => log.push(line),
  });
  closers.push(async () => {
    await host.stop();
    await current?.close();
    rmSync(unlockSocketPath(socketPath), { force: true });
    rmSync(socketPath, { force: true });
  });
  await host.ensureStarted();
  return { host, old, builds, saved, stops: () => stops, log };
}

const HIRE = { listing: "Listing111111111111111111111111111111111111", request: "A haiku." };

const MONEY: Array<[string, Record<string, unknown>]> = [
  ["jobs.decideContest", { jobId: "job_1", quoteId: "quote_1", approve: true }],
  ["earn.set", { agentId: "agent_1", enabled: true }],
  ["earn.offer", { agentId: "agent_1", offer: { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 } } }],
  ["jobs.confirmReview", { jobId: "pending", review: {} }],
  ["jobs.approve", { jobId: "pending" }],
  ["jobs.acceptTurnDown", { jobId: "pending", id: "waive_0123456789ab", waiveDispute: true }],
  ["earn.quote", { agentId: "agent_1" }],
  ["earn.approveFunding", { quoteId: "fund_1" }],
  ["market.hire", { agentId: "agent_1", ...HIRE, idempotencyKey: "k1" }],
  ["wallet.post", { request: "Ten names for a cafe.", reward: { usdCents: 50 }, deadlineDays: 7, idempotencyKey: "k2" }],
  ["approvals.decide", { approvalId: "ap_1", approve: true }],
];

/** Every request that moves money is refused with `line` before it reaches `old`; reads and Off still go to it. */
async function refusesMoney(host: MarketHost, old: StandIn, line: string): Promise<void> {
  for (const [method, params] of MONEY) {
    expect(await host.call(method as never, params), method).toEqual({ ok: false, error: { code: "NOT_AVAILABLE", message: line } });
  }
  expect(await host.call("jobs.list", {})).toMatchObject({ ok: true });
  expect(await host.call("earn.set", { agentId: "agent_1", enabled: false })).toMatchObject({ ok: true });
  // A chat's agent may read, and may not spend.
  const { client } = await host.agentConnection();
  await expect(client.call("market.hire", HIRE as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE", message: line });
  await expect(client.call("market.post", { request: "Names.", reward: { usdCents: 50 } } as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE", message: line });
  await expect(client.call("market.postContest", { request: "Names.", reward: { usdCents: 50 }, contestEntries: 2 } as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE", message: line });
  await expect(client.call("jobs.list", {})).resolves.toBeDefined();
  const sent = old.calls.map(([method]) => method);
  for (const method of ["earn.offer", "earn.quote", "earn.approveFunding", "market.hire", "wallet.post", "approvals.decide", "market.post", "market.postContest", "jobs.decideContest"]) {
    expect(sent, method).not.toContain(method);
  }
  expect(old.calls).not.toContainEqual(["earn.set", { agentId: "agent_1", enabled: true }]);
}

const wallets = node === null || process.platform === "win32" ? describe.skip : describe;

describe("a wallet an earlier build left running", () => {
  it("tells money-moving requests from the rest, and the selling wallet by the word the rules for stopping a wallet read", () => {
    for (const [method, params] of MONEY) expect(movesMoney(method, params), method).toBe(true);
    expect(movesMoney("wallet.usdcCredits", {})).toBe(false);
    expect(movesMoney("wallet.creditQuote", {})).toBe(true);
    expect(movesMoney("wallet.confirmTransfer", {})).toBe(true);
    expect(movesMoney("earn.set", { agentId: "agent_1", enabled: false })).toBe(false);
    expect(movesMoney("earn.offer", { agentId: "agent_1", offerId: "offer_1", offer: null })).toBe(false);
    expect(movesMoney("approvals.decide", { approvalId: "ap_1", approve: false })).toBe(false);
    expect(movesMoney("jobs.decideContest", { approve: false })).toBe(false);
    for (const read of ["jobs.quoteContest", "jobs.turnDownQuote", "overview", "jobs.list", "jobs.get", "jobs.delivery", "activity.list", "market.find", "approvals.list"]) {
      expect(movesMoney(read, {}), read).toBe(false);
    }
    const named = [{ capabilities: [EARN_FINISHING] }, { capabilities: ["other", EARN_FINISHING] }];
    const unnamed = [{}, { capabilities: [] }, { capabilities: EARN_FINISHING }, { capabilities: ["other"] }];
    for (const overview of named) expect(isSellingWallet(overview)).toBe(true);
    for (const overview of [...unnamed, null]) expect(isSellingWallet(overview)).toBe(false);
    // The same word as the rules for stopping a wallet: a selling wallet is one that can say.
    for (const overview of [...named, ...unnamed]) {
      expect(showsEveryJob({ ...overview, earning: "open" } as never)).toBe(isSellingWallet(overview));
    }
  });

  wallets("on practice money", () => {
    it("reconnects to 0.1.15 and reports the missing discovery contract in the panel and chat", async () => {
      const { host } = await background({ network: "sandbox", earning: "open", previousSelling: true, state: () => "busy" });
      const { client, agentId } = await host.agentConnection();
      for (const [params, args] of [
        [{ minPaidJobs: 1000 }, { min_paid_jobs: 1000 }],
        [{ query: "1".repeat(32) }, { query: "1".repeat(32) }],
      ] as const) {
        expect(await host.call("market.find", params)).toMatchObject({ ok: false, error: { message: DISCOVERY_UPDATE } });
        expect(await runMarketTool(client, agentId, "market_find", args)).toEqual({ ok: false, message: DISCOVERY_UPDATE });
      }
      expect(await host.call("market.find", { query: "haiku" })).toMatchObject({ ok: true });
    });
    it.each([false, true])("hands off an incompatible wallet while preserving a pending review (proposal wallet %s)", async proposalWallet => {
      const { host, old, builds } = await background({ network: "sandbox", earning: "own-jobs", state: () => "idle", pendingReview: true, proposalWallet });
      await until(() => builds.length === 1 && host.state.status === "ready", "review-capable wallet");
      expect(old!.calls.some(([method]) => method === "jobs.confirmReview")).toBe(false);
      expect(await host.call("jobs.list", { role: "buying" })).toMatchObject({ ok: true, result: { jobs: [{ id: "pending" }] } });
      expect(await host.call("jobs.reviewRecord", { jobId: "pending" })).toMatchObject({ ok: true });
      expect(builds[0]!.calls.some(([method]) => method === "jobs.reviewRecord")).toBe(true);
    }, 30000);
    it("sends it nothing that moves money, and replaces it with this build's only once no agent has a job", async () => {
      let state: "busy" | "idle" | "unreadable" = "busy";
      const { host, old, builds, stops, log } = await background({ network: "sandbox", earning: "open", state: () => state });
      expect(host.state).toMatchObject({ status: "ready", network: "sandbox" });
      await refusesMoney(host, old!, WALLET_UPDATE_LINE);
      // A job is under way, then the wallet does not answer: it keeps running, however often it is asked.
      await new Promise((done) => setTimeout(done, 300));
      state = "unreadable";
      await new Promise((done) => setTimeout(done, 300));
      expect(stops()).toBe(0);
      expect(builds).toHaveLength(0);
      // No job: that wallet is stopped and this build's started in its place, once.
      state = "idle";
      await until(() => builds.length === 1 && host.state.status === "ready", "this build's wallet");
      expect(stops()).toBe(1);
      expect(log.some((line) => /starting this build's wallet in place of an earlier one/.test(line))).toBe(true);
      // Now money goes to the wallet that has the checks.
      await until(() => builds[0]!.calls.some(([method]) => method === "overview"), "connected");
      expect(await host.call("earn.set", { agentId: "agent_1", enabled: true })).toMatchObject({ ok: true });
      expect(builds[0]!.calls).toContainEqual(["earn.set", { agentId: "agent_1", enabled: true }]);
      const fresh = await host.agentConnection();
      await expect(fresh.client.call("market.hire", HIRE as never)).resolves.toBeDefined();
    }, 30_000);
  });

  wallets("on real money", () => {
    it("never stops or starts one by itself when it cannot say whether an agent has a paid job", async () => {
      const { host, old, builds, stops, log } = await background({ network: "mainnet", earning: "own-jobs", state: () => "idle" });
      expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
      // Every agent reads idle, and still it is not taken as idle: only the computer restarting replaces it.
      await refusesMoney(host, old!, WALLET_UPDATE_RESTART_LINE);
      await new Promise((done) => setTimeout(done, 300));
      expect(log.some((line) => /starts after the computer restarts/.test(line))).toBe(true);
      // Quitting leaves it running too.
      await host.stop();
      expect(stops()).toBe(0);
      expect(builds).toHaveLength(0);
    }, 30_000);

    it("blocks chat spend on a locally started override without the quote contract", async () => {
      // A development checkout older than this app: what this app started is what it runs.
      const { host, builds } = await background({ network: "mainnet", earning: "own-jobs", state: () => "idle", left: false, startsSelling: false });
      expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
      expect(builds).toHaveLength(1);
      expect(await host.call("earn.set", { agentId: "agent_1", enabled: true })).toMatchObject({ ok: false });
      const { client, agentId } = await host.agentConnection();
      await expect(client.call("market.hire", { ...HIRE, agentId })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
      expect(builds[0]!.calls.some(([method]) => method === "market.hire")).toBe(false);
      expect(await host.call("jobs.approve", { jobId: "pending" })).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE" } });
      const scoped = await host.agentConnection();
      await expect(scoped.client.call("jobs.approve", { jobId: "pending" })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    }, 30_000);
  });
});


it.each([["grok", "fixture-only-key"], ["claude-code", undefined], ["codex-api", "fixture-only-key"]] as const)("schedules an idle update when a first choice of %s reaches a wallet that does not know the model's price", async (agent, key) => {
  let busy = true;
  const test = await background({network:"sandbox", state:()=>busy ? "busy" : "idle", earning:"off", acpUpgrade:true});
  await test.host.ensureStarted();
  expect(await test.host.setPaidAgent(agent, key)).toMatchObject({ ok: false, message: "This agent's room needs a Market update. Market updates itself when paid jobs are idle." });
  expect(test.saved).toEqual([]);
  expect(test.stops()).toBe(0);
  busy = false;
  await until(()=>test.builds.some(b=>b.calls.some(([method])=>method === "overview")), "fresh wallet handshake");
  expect(test.stops()).toBe(1);
  expect((await test.host.setPaidAgent(agent, key)).ok).toBe(true);
  expect(test.saved).toEqual([agent]);
});

it("tells Settings when a save failed because the own login was refused, and not for any other failure", async () => {
  const fail = async (error: Error) => {
    // A wallet of this version: one that does not know the chosen model's price is replaced first (below).
    const test = await background({network:"sandbox", state:()=>"idle", earning:"off", left:false, acpUpgrade:true, setPaidAgent: () => { throw error; }});
    return test.host.setPaidAgent("claude-code", undefined);
  };
  const refused = await fail(new LoginRefused("Sign in to Claude Code again."));
  expect(refused).toMatchObject({ok:false, message:"Sign in to Claude Code again.", loginRefused:{signIn:true}});
  expect(await fail(new LoginRefused("Claude Code keeps this login in a form Desktop cannot read yet.", false))).toMatchObject({loginRefused:{signIn:false}});
  const other = await fail(new Error("The room changed."));
  expect(other.ok).toBe(false);
  expect(other).not.toHaveProperty("loginRefused");
});
