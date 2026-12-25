import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
import { fixtureClaims } from "./updateHandover.fixture.js";
/**
 * 2026-12-03 on a tester's Mac: the in-app update from 0.1.22 to 0.1.23 said "Waiting for an agent's paid job to
 * finish before installing." from 21:03 to 21:21 though no agent was doing one. At 21:10 the wallet showed all three
 * agents with Earns off and "off"; the Codex and Claude Code agents were the two the update had switched off. A
 * buyer's turn-down was sent at 21:10:21, not seen by the network, sent again at 21:15:35, and landed at about
 * 21:18:26. The update installed at 21:21.
 *
 * Why: each look of the hand-over gave the wallet 3 s (`RELEASE_ASK_MS`) for its overview and for each Off, and took
 * a later answer for none. The wallet answers an Off only after two of its paced Solana reads (the balances, read
 * again, and the agent's record) and an overview after one read per agent, in one line of calls at about 1.5 a
 * second on AgenC's connection, where a transaction the network has not seen yet takes two calls every 2 s until it
 * lands. So the two Offs answered late, both agents stayed "told to take no new job, no answer yet", which counts as
 * a paid job, and every look sent the Offs and the overview again, each late in turn. Once the turn-down landed and
 * its calls stopped, one look's answers fit in 3 s and the update went ahead.
 *
 * The stand-in wallet here keeps that pace: one Solana call every 667 ms, in the order asked, and a transaction the
 * network has not seen takes two calls every 2 s. Its agents are the owner's. 0.1.24 gives each answer of the
 * hand-over a control request's 30 s, and an Off's later answer still settles its agent.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import { unlockSocketPath, type BackgroundServiceManager } from "./marketBackground.js";
import { EARN_FINISHING, MarketHost, marketSocketPath } from "./marketHost.js";

const node = findOnPath("node", process.env);
const CAPABILITIES = [EARN_FINISHING, "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work",
  "delivery-review-v4", "room-model-admission-v1"];
/** AgenC's connection: about 1.5 Solana calls a second (agenc-protocol rpc-limit.ts). */
const PACE_MS = 667;
/** A transaction the network has not seen is polled this often, two calls each time (sdk-ts transport.ts). */
const POLL_MS = 2_000;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The wallet's one line of Solana calls: each takes its turn, `paceMs` apart, in the order asked. */
class Pace {
  #next = 0;
  constructor(private readonly paceMs: number) {}
  async turn(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.#next);
    this.#next = at + this.paceMs;
    if (at > now) await pause(at - now);
  }
}

interface StandInAgent {
  readonly id: string;
  name: string;
  enabled: boolean;
  /** A service on offer, taken off offer when its Earns go off: one transaction. */
  service: string | null;
}

interface Owner {
  readonly agents: StandInAgent[];
  readonly calls: Array<[string, unknown]>;
  /** How long each Off took to answer, from its arrival, in ms. */
  readonly offAnswerMs: number[];
  /** The buyer turns a delivery down: its transaction is not seen by the network until `land`. */
  turnDown(): { land(): void };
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
 * The owner's wallet in the background. Like the 0.1.22 wallet an Off answers after the balances and the agent's
 * record are read, under the agent's lock, and starts taking its service off offer; an overview reads the balances
 * and every agent's record; a transaction not seen yet takes two calls a poll until it lands.
 */
async function ownersWallet(socketPath: string, owner: Owner, legacyHello = false): Promise<() => Promise<void>> {
  const pace = new Pace(PACE_MS);
  const locks = new Map<string, Promise<unknown>>();
  const locked = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (locks.get(key) ?? Promise.resolve()).then(work, work);
    locks.set(key, run.catch(() => undefined));
    return run;
  };
  let closed = false;
  const send = (landed: () => boolean): void => {
    void (async () => {
      while (!closed && !landed()) {
        await pace.turn(); // getSignatureStatuses
        await pace.turn(); // getEpochInfo, while the transaction is not seen
        await pause(POLL_MS);
      }
    })();
  };
  owner.turnDown = () => {
    let landed = false;
    send(() => landed);
    return { land: () => { landed = true; } };
  };
  const view = (agent: StandInAgent) => ({ id: agent.id, name: agent.name, scope: null, earn: { enabled: agent.enabled, state: agent.enabled ? "watching" : "off" } });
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
      if (message.type === "hello") reply({ state: "locked" });
      if (message.type === "unlock") {
        credential = (message.startup as { ownerToken: string }).ownerToken;
        reply({ ok: true, socket: socketPath });
      }
    });
  });
  const server = createServer((socket) => {
    track(socket);
    const authenticate = walletHello();
    let hello = false;
    lines(socket, (message) => {
      const reply = (value: unknown): void => void (socket.destroyed ? undefined : socket.write(`${JSON.stringify(value)}\n`));
      if (!hello) {
        if (legacyHello) {
          hello = message.hello === 1 && message.token === "owner";
          reply({ hello: 1, ok: hello, role: "owner", agentId: null });
        } else {
          hello = authenticate(message, credential, reply) !== null;
        }
        return;
      }
      const { id, method, params } = message as { id: number; method: string; params: Record<string, unknown> };
      owner.calls.push([method, params]);
      void (async () => {
        if (method === "overview") {
          await Promise.all([pace.turn(), ...owner.agents.map(() => pace.turn())]);
          reply({ id, ok: true, result: { agents: owner.agents.map(view), earning: "open", capabilities: CAPABILITIES } });
          return;
        }
        if (method === "earn.set") {
          const arrived = Date.now();
          const agent = owner.agents.find((entry) => entry.id === params.agentId)!;
          const result = await locked(`seller-confirm:${agent.id}`, async () => {
            agent.enabled = params.enabled === true;
            if (!agent.enabled && agent.service !== null) {
              // Off offer: one transaction, which the network sees after a few polls.
              let polls = 0;
              send(() => (polls += 1) > 3);
              agent.service = null;
            } else if (!agent.enabled) {
              // The pass that keeps its services in line reads the chain once.
              void pace.turn();
            }
            await pace.turn(); // the balances, read again
            await pace.turn(); // the agent's record
            return view(agent);
          });
          if (params.enabled !== true) owner.offAnswerMs.push(Date.now() - arrived);
          reply({ id, ok: true, result });
          return;
        }
        if (method === "jobs.list") {
          reply({ id, ok: true, result: { jobs: [] } });
          return;
        }
        reply({ id, ok: true, result: {} });
      })();
    });
  });
  await listen(unlock, unlockSocketPath(socketPath));
  await listen(server, socketPath);
  return async () => {
    closed = true;
    for (const socket of open) socket.destroy();
    await new Promise<void>((done) => unlock.close(() => done()));
    await new Promise<void>((done) => server.close(() => done()));
  };
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close().catch(() => undefined);
});

/** The owner's agents on 2026-12-03: Codex offers a service, Claude Code takes jobs, a third takes none. */
function ownersMoney(): Owner {
  return {
    agents: [
      { id: "agent_tva1y0rgoxfp", name: "Codex", enabled: true, service: "Joke Maker" },
      { id: "agent_6joebohtwy6f", name: "Claude Code", enabled: true, service: null },
      { id: "agent_3", name: "My assistant", enabled: false, service: null },
    ],
    calls: [],
    offAnswerMs: [],
    turnDown: () => ({ land: () => undefined }),
  };
}

/** A profile with the owner's wallet in the background under a stand-in service manager, and the app open on it. */
async function profile(owner: Owner, options: { readonly waitMs: number; readonly legacy?: boolean }) {
  const userDataPath = mkdtempSync(join(tmpdir(), "agenc-update-wait-"));
  const socketPath = marketSocketPath(userDataPath, "mainnet");
  let close: (() => Promise<void>) | null = null;
  let stops = 0;
  writeFileSync(join(userDataPath, "this-build-service.mjs"), 'console.log("idle");');
  const manager: BackgroundServiceManager = {
    kind: "process",
    pid: async () => process.pid,
    running: async () => close !== null,
    async start() {
      const claims = fixtureClaims(userDataPath);
      if (options.legacy) rmSync(claims.owner);
      close = await ownersWallet(socketPath, owner);
    },
    async stop() {
      stops += 1;
      await close?.();
      close = null;
      rmSync(join(userDataPath, "wallet", "mainnet", "service.lock"), { force: true });
    },
  };
  const log: string[] = [];
  const host = new MarketHost({
    userDataPath,
    resolveService: () => ({ file: join(userDataPath, "this-build-service.mjs"), kind: "checkout" }),
    bindUpdateProcess: async () => ({ release() {}, stop: async () => { await manager.stop({} as never); return true; } }),
    resolveNode: () => node!,
    serviceEnv: () => ({ PATH: process.env.PATH }),
    unlockSecret: () => randomBytes(32),
    earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 }),
    realMoneyEarning: () => "open",
    background: () => manager,
    backgroundAllowed: () => true,
    earningLookMs: 500,
    walletUpdateLookMs: 500,
    quitWaitMaxMs: options.waitMs,
    updateStopWaitMs: 3_000,
    onState: () => {},
    onEvent: () => {},
    log: (line) => log.push(line),
  });
  closers.push(async () => {
    await host.stop().catch(() => undefined);
    await close?.();
    rmSync(userDataPath, { recursive: true, force: true });
  });
  await host.prepareUpdateCapability();
  await host.ensureStarted();
  const paused = (): string[] => {
    const file = join(userDataPath, "wallet", "paused.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { agents?: string[] }).agents ?? [] : [];
  };
  return { host, stops: () => stops, log, paused };
}

/** One request on a raw owner connection, given `ms` to answer, as 0.1.22's `#ask` did: a later answer is none. */
async function rawClient(socketPath: string) {
  const socket = createConnection(socketPath);
  await new Promise<void>((done) => socket.once("connect", () => done()));
  let next = 1;
  const waiting = new Map<number, (value: { ok: boolean; result?: unknown }) => void>();
  let hello: (() => void) | null = null;
  const said = new Promise<void>((done) => { hello = done; });
  lines(socket, (message) => {
    if (hello !== null) {
      hello();
      hello = null;
      return;
    }
    const answer = message as { id: number; ok: boolean; result?: unknown };
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  });
  socket.write(`${JSON.stringify({ hello: 1, token: "owner" })}\n`);
  await said;
  return {
    ask(method: string, params: unknown, ms: number): Promise<{ ok: boolean; result?: unknown }> {
      const id = next++;
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
      return new Promise((done) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          done({ ok: false });
        }, ms);
        waiting.set(id, (value) => {
          clearTimeout(timer);
          done(value);
        });
      });
    },
    close: () => socket.destroy(),
  };
}

/**
 * The 0.1.22 hand-over's wait (01b65d70 `#quitLook` and `handOverForUpdate`), on its own connection: 3 s for the
 * overview and for each Off, a later answer taken for none, every agent told Off counted as busy until its answer,
 * told Off again on every look, and a look every 5 s. How many of its looks found nothing to wait for, until `ms`.
 */
async function oldWait(socketPath: string, ms: number): Promise<{ looks: number; drained: number }> {
  const client = await rawClient(socketPath);
  const unanswered = new Set<string>();
  type View = { id: string; earn: { enabled: boolean; state: string } };
  const off = async (agentId: string): Promise<void> => {
    unanswered.add(agentId);
    const answer = await client.ask("earn.set", { agentId, enabled: false }, 3_000);
    if (answer.ok && (answer.result as View).earn.enabled === false) unanswered.delete(agentId);
  };
  let looks = 0;
  let drained = 0;
  const end = Date.now() + ms;
  try {
    while (Date.now() < end) {
      looks += 1;
      const read = await client.ask("overview", {}, 3_000);
      if (read.ok) {
        const agents = (read.result as { agents: View[] }).agents;
        if (agents.some((agent) => agent.earn.enabled)) {
          await Promise.all(agents.filter((agent) => agent.earn.enabled).map((agent) => off(agent.id)));
          if (unanswered.size === 0) continue;
        } else {
          await Promise.all([...unanswered].map((agentId) => off(agentId)));
          if (unanswered.size === 0 && agents.every((agent) => agent.earn.state === "off")) drained += 1;
        }
      }
      await pause(5_000);
    }
  } finally {
    client.close();
  }
  return { looks, drained };
}

const wallets = node === null || process.platform === "win32" ? describe.skip : describe;

wallets("an update while a buyer's turn-down waits for the network and no agent is doing a paid job (2026-12-03)", () => {
  it("counts late Off replies from a legacy wallet and remembers both Earns settings", async () => {
    const owner = ownersMoney();
    const test = await profile(owner, { waitMs: 60_000, legacy: true });
    const install = test.host.handOverForUpdate();
    await pause(2_000);
    const turnDown = owner.turnDown();
    try {
      expect(await install).toEqual({ ok: true });
      expect(Math.max(...owner.offAnswerMs)).toBeGreaterThan(3_000);
      expect(test.stops()).toBe(1);
      expect(owner.agents.map(agent => agent.enabled)).toEqual([false, false, false]);
      expect(test.paused().sort()).toEqual(["agent_6joebohtwy6f", "agent_tva1y0rgoxfp"]);
    } finally { turnDown.land(); }
  }, 90_000);

  it("goes ahead while the turn-down is not seen, where 0.1.22's wait found nothing to go ahead on", async () => {
    // Two wallets alike: one handed over by this build, one watched by 0.1.22's wait.
    const owner = ownersMoney();
    const compared = ownersMoney();
    const test = await profile(owner, { waitMs: 60_000 });
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-update-wait-old-"));
    const oldSocket = marketSocketPath(userDataPath, "mainnet");
    const closeOld = await ownersWallet(oldSocket, compared, true);
    closers.push(async () => {
      await closeOld();
      rmSync(userDataPath, { recursive: true, force: true });
    });
    expect(test.host.state).toMatchObject({ status: "ready", network: "mainnet" });
    const startedAt = Date.now();
    const turnDown = owner.turnDown();
    const handing = test.host.handOverForUpdate();
    const waitedOld = oldWait(oldSocket, 30_000);
    // The buyer turns a delivery down after the update began, and the network does not see it.
    await pause(2_000);
    const turnDownOld = compared.turnDown();
    const result = await handing;
    const tookMs = Date.now() - startedAt;
    expect(result, test.log.join("\n")).toEqual({ ok: true });
    // This build does not use the paced Off RPC.
    expect(owner.offAnswerMs).toEqual([]);
    // It went ahead while the turn-down was still not seen by the network, with Earns still on for the two that took jobs.
    expect(tookMs).toBeLessThan(45_000);
    expect(test.stops()).toBe(1);
    expect(owner.agents.map((agent) => agent.enabled)).toEqual([true, true, false]);
    expect(test.paused()).toEqual([]);
    // 0.1.22's wait on the same wallet: its Offs answered late every time, so no look found nothing to wait for.
    const old = await waitedOld;
    turnDown.land();
    turnDownOld.land();
    expect(old.looks).toBeGreaterThan(2);
    expect(old.drained).toBe(0);
    expect(Math.max(...compared.offAnswerMs)).toBeGreaterThan(3_000);
  }, 90_000);
});
