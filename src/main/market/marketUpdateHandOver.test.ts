import { hasShippedSource, shippedMarketHost } from "../../../tests/fixtures/shipped-025/marketHost.js";
import app from "../../../package.json";
import walletPin from "../../../packaging/wallet-service.json";
import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { runMarketTool } from "../../vendor/agenc-wallet/tools.js";
import type { WalletProcessTarget } from "./walletProcess.js";
import { unlockServerProof } from "../../vendor/agenc-wallet/unlock.js";
import * as unlock from "../../vendor/agenc-wallet/unlock.js";
import { fixtureClaims } from "./updateHandover.fixture.js";
import { clearPreviousHolds, HANDOVER_WORDS, holdNewClaims, inactiveClaims, liveService, paidClaims, registration, serviceGeneration, retireWallet, retiringRegistration } from "./updateHandover.js";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import { backgroundName, launchdManager, systemdUserManager, unlockSocketPath, type BackgroundSpec, type BackgroundServiceManager } from "./marketBackground.js";
import { connectionMark, EARN_FINISHING, UPDATE_WAITS_FOR_PAID_JOB, WALLET_UPDATE_LINE, MarketHost, marketSocketPath, type MarketServiceEntry } from "./marketHost.js";

const node = findOnPath("node", process.env);
/** Everything this build's wallet names: it is this build's, so the host sends it everything. */
const CAPABILITIES = [EARN_FINISHING, "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work",
  "delivery-review-v4", "room-model-admission-v1"];
const MAIN = "A".repeat(43);

type Job = "busy" | "idle" | "unreadable" | "silent";

const PIN_031 = "05084d786762f042edbafb260b2b5e546393b7d1de18a752d0e5ed0df81f8c1e";
const PIN_025 = "9bc296b9314117c3d9d35359fbe36bd7f6db1eab6d8d6ad123966ffa5fcfd361";
/** The wallet programs released since, newest first (marketHost.ts). */
const PIN_043 = "a64b11311247ffc185d859b14c7f05f0ebe1c1427ee1b361061b4fe05af55fba";
const PIN_042 = "6e8b867ca26de740f1b45d7e5e40574a874a995149b0eb5cef700c2d68198372";
const PIN_041 = "22131a7397519aeaccac8521e1033e629abc0c60db27fb524213bb1d9462a679";
const PIN_039 = "c5e158073cda32669301d03234c4dd529016a3c40df5845b1d3b700337568161";
const PIN_038 = "96067575640ec5859473ed1d1c30364fd2221e34ee06704bb02142552511be99";
const PIN_037 = "6a44d0052f24d07446c6d51504b6f6eb5bfa305f2c9a04a4e8283915d8bb904a";
const PIN_036 = "b3012ae6dd9ec304ca298df7dba6dc6003d180a7cec8a42bb2b0aaa18e2b8526";
const PIN_035 = "f47af632e5d6b4e73677577e21f35ba458bcfa6c4839b84ed3e7c01d5353a7fb";
const PIN_034 = "c94358e7503c9ecf1d08ed4eaf61b049495e87d74bfc11878d2d904b9029dce0";
const PIN_033 = "b608bcd894587bc13842fcdab99595ebe755f0e27f881641f5800e0223b365fa";
const PIN_032 = "8e6a4f0cf7f9b82059828dd37f4dcbd0ae642568e4e3161ac90983a50648cfcb";
const RELEASED = [PIN_043, PIN_042, PIN_041, PIN_039, PIN_038, PIN_037, PIN_036, PIN_035, PIN_034, PIN_033, PIN_032, PIN_031];
const ROTATED = "-12345678-1234-1234-1234-123456789abc";
type Fault = "locked" | "bad hello" | "bad proof" | "wrong socket" | "wrong owner";

interface Wallet {
  readonly calls: Array<[string, unknown]>;
  readonly frames: string[];
  readonly usdcLookupTable: unknown;
  close(): Promise<void>;
}

interface Replies {
  capabilities?: string[];
  answer?(method: string, params: Record<string, unknown>, agent: string | null, send: (result: unknown) => void, drop: () => void, refuse: () => void): boolean;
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
 * This build's wallet in the background, with one agent that takes jobs. `job` says what that agent is doing.
 * Whether its Earns are on is kept in the profile (`earns`), as the wallet keeps it in its store across starts.
 */
async function wallet(socketPath: string, job: () => Job, earns: { enabled: boolean }, options: Replies & {
  enableDelayMs?: number;
  unlockPath?: string;
  stallHandshake?: boolean;
  unlockError?: string;
  shipped?: boolean;
  auth?: { key: Buffer; secret: Buffer; open: boolean; fault?: Fault };
} = {}): Promise<Wallet> {
  const { enableDelayMs = 0, unlockPath = unlockSocketPath(socketPath), stallHandshake, unlockError, shipped, auth } = options;
  const calls: Array<[string, unknown]> = [];
  const frames: string[] = [];
  let reads = 0;
  let sellerQueue = Promise.resolve();
  const open = new Set<Socket>();
  const track = (socket: Socket): void => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  };
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  let credential = auth ? randomBytes(32).toString("hex") : "kept-token";
  let unlocked = auth?.open;
  let usdcLookupTable: unknown;
  const listener = createServer((socket) => {
    track(socket);
    let clientNonce = "";
    let nonce = "";
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      frames.push(String(message.type));
      if (message.type === "hello") {
        clientNonce = String(message.nonce);
        if (unlocked && auth) {
          nonce = randomBytes(32).toString("hex");
          const proof = unlockServerProof(auth.key, "open", clientNonce, nonce);
          return reply({ state: "open", nonce, proof: auth.fault === "bad hello" ? "" : proof });
        }
        return reply({ state: "locked", ...(auth && { proof: unlockServerProof(auth.key, "locked", clientNonce, null) }) });
      }
      if (message.type === "prove" && auth && nonce) {
        if (Object.keys(message).sort().join() !== "mac,type" || message.mac !== unlock.unlockProof(auth.secret, nonce)) {
          return reply({ ok: false });
        }
        const socket = auth.fault === "wrong socket" ? socketPath + ".wrong" : socketPath;
        const ownerToken = auth.fault === "wrong owner" ? "wrong" : credential;
        const proof = unlock.unlockOpenProof(auth.secret, clientNonce, nonce, socket, ownerToken);
        nonce = "";
        return reply({ ok: true, socket, ownerToken, proof: auth.fault === "bad proof" ? "" : proof });
      }
      if (message.type === "unlock") {
        usdcLookupTable = (message.startup as Record<string, unknown>).usdcLookupTable;
        if (unlockError) return reply({ ok: false, error: unlockError });
        if (auth && (unlocked || (message.startup as Record<string, unknown>).unlockSecret !== auth.secret.toString("base64"))) return reply({ ok: false });
        unlocked = true;
        credential = (message.startup as { ownerToken: string }).ownerToken;
        reply({ ok: true, socket: socketPath });
      }
    });
  });
  const agent = () => ({ id: "agent_1", name: "My assistant", scope: null, earn: { enabled: earns.enabled, state: job() === "busy" ? "working" : earns.enabled ? "watching" : "off" } });
  const server = createServer((socket) => {
    track(socket);
    const authenticate = walletHello();
    let hello = false;
    let actAs: string | null = null;
    lines(socket, (message) => {
      const reply = (value: unknown): void => void socket.write(`${JSON.stringify(value)}\n`);
      if (!hello) {
        if (typeof message.actAs === "string") actAs = message.actAs;
        if (stallHandshake) { calls.push(["handshake", {}]); return; }
        if (shipped) {
          hello = true;
          reply({ hello: 1, ok: true, role: message.actAs ? "agent" : "owner", agentId: message.actAs ?? null });
        } else hello = authenticate(message, credential, reply) !== null;
        return;
      }
      const { id, method, params } = message as { id: number; method: string; params: Record<string, unknown> };
      calls.push([method, params]);
      if (method === "overview") {
        reads += 1;
        if (job() === "silent" || (reads > 1 && job() === "unreadable")) {
          // The socket stays open and never answers.
          return;
        }
        reply({ id, ok: true, result: { agents: [agent()], earning: shipped ? "own-jobs" : "open",
          network: "mainnet", main: { address: MAIN }, capabilities: options.capabilities ?? CAPABILITIES } });
        return;
      }
      if (options.answer?.(method, params, actAs, result => reply({ id, ok: true, result }), () => socket.destroy(),
        () => reply({ id, ok: false, error: { code: "NETWORK", message: "Prices unavailable. Review the quote later." } }))) return;
      if (method === "earn.set") {
        // An On is carried out, and answered, only once its funding quote and the agent's start are done.
        const on = params.enabled === true;
        const apply = (): void => {
          earns.enabled = on;
          if (!socket.destroyed) reply({ id, ok: true, result: agent() });
        };
        if (on && enableDelayMs > 0) sellerQueue = sellerQueue.then(() => new Promise(resolve => setTimeout(() => { apply(); resolve(); }, enableDelayMs)));
        else apply();
        return;
      }
      if (method === "work.pending") {
        reply({ id, ok: true, result: ["claim", "submit", "release"].map(action => ({ id: action, action, agentId: "agent_1" })) });
        return;
      }
      if (method === "jobs.get") {
        reply({ id, ok: true, result: { job: { id: params.jobId, acceptance: [] } } });
        return;
      }
      if (method === "jobs.contestQuote") {
        reply({ id, ok: true, result: { quote: { id: params.quoteId, action: "winner" } } });
        return;
      }
      if (method === "jobs.list") {
        reply({ id, ok: true, result: { jobs: [] } });
        return;
      }
      reply({ id, ok: true, result: {} });
    });
  });
  await listen(listener, unlockPath);
  await listen(server, socketPath);
  return {
    calls, frames,
    get usdcLookupTable() { return usdcLookupTable; },
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((done) => listener.close(() => done()));
      await new Promise<void>((done) => server.close(() => done()));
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
 * A profile with real money in the background under a stand-in service manager, and a way to open the app on
 * it (`open`): the app before the update, then the relaunched one. `stops` says whether the manager's stop works.
 */
async function profile(job: () => Job, options: Replies & {
  readonly mainnetUsdcTable?: string;
  readonly service?: string;
  readonly suffix?: string;
  readonly resident?: boolean | { digest: string; suffix?: string; fault?: Fault };
  readonly lockedPredecessor?: boolean;
  readonly emptyRegistration?: boolean;
  readonly shared?: { userDataPath: string; earns: { enabled: boolean } };
  readonly unlockError?: string;
  readonly managerKind?: "launchd" | "systemd";
  readonly stopRegistration?: (spec: BackgroundSpec) => Promise<void>;
  readonly legacy?: boolean;
  readonly stallHandshake?: boolean;
  readonly collecting?: () => Promise<void>;
  readonly retainedOnly?: boolean;
  readonly obsolete?: "loaded" | "locked";
  readonly unsupported?: boolean;
  readonly probeFailure?: boolean;
  readonly probeTimeoutMs?: number;
  readonly verifyPairedService?: () => Promise<void>;
  readonly pid?: () => Promise<number | null>;
  readonly stop?: () => Promise<void | false>;
  readonly waitMs?: number;
  readonly lookFailsAfterStop?: boolean;
  /** The wallet exits only this long after its stop, as one with Solana calls in flight does. */
  readonly exitsAfterMs?: number;
  /** How long the update waits for it to exit. */
  readonly stopWaitMs?: number;
  /** An Earns On is carried out and answered only this long after it came, as on mainnet. */
  readonly enableDelayMs?: number;
  /** How long a control request to the wallet may take. */
  readonly controlDeadlineMs?: number;
} = {}) {
  const userDataPath = options.shared?.userDataPath ?? mkdtempSync(join(tmpdir(), "agenc-update-handover-"));
  const socketPath = marketSocketPath(userDataPath, "mainnet");
  const claims = fixtureClaims(userDataPath);
  const suffix = options.suffix ?? "";
  if (suffix) writeFileSync(join(dirname(claims.owner), "registration.json"), JSON.stringify({ suffix }));
  const secret = randomBytes(32);
  const key = randomBytes(32);
  const resident = typeof options.resident === "object" ? options.resident : undefined;
  const mark = (name: string) => join(userDataPath, "wallet", "background", backgroundName(userDataPath, "mainnet") + name + ".connection");
  if (resident) {
    mkdirSync(dirname(mark(suffix)), { recursive: true });
    writeFileSync(mark(suffix), connectionMark(secret, null));
  }
  if (options.resident || options.obsolete || options.emptyRegistration) writeFileSync(join(dirname(claims.lock), "vault.json"), "existing fixture");
  if (job() === "busy") claims.job("working");
  let current: Wallet | null = null;
  const builds: Wallet[] = [];
  const earns = options.shared?.earns ?? { enabled: true };
  let stops = 0;
  if (options.legacy) rmSync(claims.owner);
  const unlockPaths: string[] = [];
  const steps: string[] = [];
  const statusPath = join(userDataPath, "saved-status");
  const saved = (word: string) => writeFileSync(statusPath, word);
  saved("idle");
  const reader = options.service ?? join(userDataPath, "this-build-service.mjs");
  if (!options.service) writeFileSync(reader, options.unsupported ? 'console.error("unknown command: update-status"); process.exitCode = 2;' :
    options.probeFailure ? 'process.exitCode = 1;' :
    `import { readFileSync } from "node:fs";
     if (process.argv[2] === "update-status") console.log(process.argv.at(-1) === ${JSON.stringify(join(userDataPath, "wallet"))}
       ? readFileSync(${JSON.stringify(statusPath)}, "utf8") : "idle");`);
  // Exercise the same size and digest checks as a release, using a local status reader.
  const bundle = (name: string) => {
    const file = join(userDataPath, name + ".mjs");
    const bytes = Buffer.alloc(walletPin.bundle.bytes, " ");
    bytes.write("// " + name + "\n" + readFileSync(reader, "utf8"));
    writeFileSync(file, bytes);
    return { file, kind: "bundle" as const, sha256: createHash("sha256").update(bytes).digest("hex") };
  };

  let empty = options.emptyRegistration === true;
  // The fake manager publishes a live PID in start(). Only a resident or a
  // predecessor about to retire can own the lock before then.
  if ((!options.resident && !options.obsolete) || empty || options.lockedPredecessor || resident?.fault === "locked") rmSync(claims.lock);
  const manager: BackgroundServiceManager = {
    kind: options.managerKind ?? (options.emptyRegistration || options.obsolete || options.collecting ? "launchd" : "process"),
    pid: options.pid ?? (async () => empty ? null : !current && options.obsolete ? options.obsolete === "loaded" ? null : process.pid + 1 : process.pid),
    running: async spec => empty || current !== null || (!!options.obsolete && !spec.name.match(/-[a-f0-9-]{36}$/)),
    async start(spec) {
      steps.push("start");
      unlockPaths.push(spec.command.at(-1)!);
      fixtureClaims(userDataPath);
      writeFileSync(unlock.unlockServerKeyFile(join(userDataPath, "wallet")), key);
      current = await wallet(socketPath, job, earns, {
        unlockPath: spec.command.at(-1), enableDelayMs: options.enableDelayMs, stallHandshake: options.stallHandshake,
        unlockError: options.unlockError, auth: { key, secret, open: false },
        answer: options.answer,
      });
      builds.push(current);
    },
    async stop(spec) {
      steps.push("stop by name");
      if (options.stopRegistration) return options.stopRegistration(spec);
      if (empty) { empty = false; stops++; return; }
      if (options.legacy) { stops++; await current?.close(); current = null; rmSync(claims.lock, { force: true }); return; }
      if (options.obsolete && !current) return; throw new Error("An update must use the process handle."); },
  };
  const collecting = options.collecting;
  if (collecting) {
    manager.unitState = async spec => {
      if (await manager.running(spec)) return "running";
      if (spec.name === backgroundName(userDataPath, "mainnet")) await collecting();
      return "inactive";
    };
  }
  if (options.obsolete) {
    manager.unitState = async spec => {
      if (!await manager.running(spec)) return "inactive";
      return await manager.pid!(spec) === null ? "idle" : "running";
    };
  }
  const startResident = async (activeSuffix: string) => {
    const digest = resident?.digest ?? (options.lockedPredecessor ? PIN_025 : "");
    const auth = resident || options.lockedPredecessor
      ? { key, secret, open: !!resident && resident.fault !== "locked", fault: resident?.fault } : undefined;
    if (auth) writeFileSync(unlock.unlockServerKeyFile(join(userDataPath, "wallet")), key);
    current = await wallet(socketPath, job, earns, {
      enableDelayMs: options.enableDelayMs, unlockPath: unlockSocketPath(socketPath, digest + (resident?.suffix ?? activeSuffix)), auth,
      capabilities: options.capabilities, answer: options.answer,
    });
    builds.push(current);
  };
  if (options.resident) await startResident(suffix);
  const restartResident = async () => {
    await current?.close();
    fixtureClaims(userDataPath);
    await startResident(registration(dirname(claims.lock)).suffix);
  };
  const log: string[] = [];
  const hosts: MarketHost[] = [];
  const open = async (awaitStartup: boolean | "closed" = true, entry?: MarketServiceEntry, desktopVersion?: string): Promise<MarketHost> => {
    const bind = async (target: WalletProcessTarget) => {
      expect(target.pid).toBe(process.pid);
      expect(target.socket).toBe(socketPath);
      expect(target.generation).toBe(serviceGeneration(dirname(claims.lock))?.generation);
      steps.push("bind");
      const captured = current;
      expect(options.legacy).not.toBe(true);
      return {
        release() {},
        async stop() {
          const live = paidClaims(dirname(claims.lock));
          steps.push(claims.held() && live.status === "idle" && live.retiring && live.generation === target.generation
            ? "stop idle generation" : "unsafe stop");
          stops++;
          if (await options.stop?.() === false) return false;
          if (options.exitsAfterMs) await new Promise(resolve => setTimeout(resolve, options.exitsAfterMs));
          await captured?.close();
          if (current === captured) { current = null; rmSync(claims.lock, { force: true }); }
          return true;
        },
      };
    };
    const host = new MarketHost({
      userDataPath,
      desktopVersion,
      resolveService: () => entry ?? { file: reader, kind: "checkout" },
      bindUpdateProcess: options.retainedOnly ? async () => { throw new Error("backlog full"); } : bind,
      pinUpdateProcess: options.retainedOnly ? async () => ({ closed: false, close: async () => {}, bind }) : undefined,
      resolveNode: () => node!,
      serviceEnv: () => ({ PATH: process.env.PATH }),
      mainnetUsdcTable: options.mainnetUsdcTable,
      unlockSecret: () => Buffer.from(secret),
      earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 }),
      realMoneyEarning: () => "open",
      earningChoice: { takeJobs: () => true, setTakeJobs: () => {}, environment: () => null, room: () => ({ available: true }) },
      verifyPairedService: options.verifyPairedService,
      background: () => manager,
      backgroundAllowed: () => true,
      earningLookMs: 50,
      walletUpdateLookMs: 50,
      quitWaitMaxMs: options.waitMs ?? 20_000,
      updateStopWaitMs: options.stopWaitMs ?? 3_000,
      updateProbeTimeoutMs: options.probeTimeoutMs,
      controlDeadlineMs: options.controlDeadlineMs ?? 250,
      onState: () => {},
      onEvent: () => {},
      log: (line) => log.push(line),
    });
    hosts.push(host);
    await host.prepareUpdateCapability();
    if (awaitStartup !== "closed") {
      const ready = host.ensureStarted();
      if (awaitStartup) await ready;
    }
    return host;
  };
  closers.push(async () => {
    for (const host of hosts) await host.stop().catch(() => undefined);
    await current?.close();
    key.fill(0);
    secret.fill(0);
    rmSync(userDataPath, { recursive: true, force: true });
  });
  const paused = (): string[] => {
    const file = join(userDataPath, "wallet", "paused.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { agents?: string[] }).agents ?? [] : [];
  };
  const markMatches = (name: string, table?: string) => readFileSync(mark(name), "utf8").trim() === connectionMark(secret, null, table);
  return {
    open, bundle, restartResident, mark, markMatches, steps, saved, manager, userDataPath, socketPath, unlockPaths,
    builds, claims, earns, stops: () => stops, running: () => current !== null, log, paused,
  };
}

const wallets = node === null || process.platform === "win32" ? describe.skip : describe;

const CREDIT = { task: "B".repeat(43), recipient: MAIN, units: "1000000" };
const SOL = { lamports: "0" };
const COLLECTION = {
  ...CREDIT, kind: "collect", asset: "USDC", network: "mainnet", id: "collect_1", payer: MAIN,
  credit: { mint: USDC_MINT, decimals: 6, units: CREDIT.units, lamports: CREDIT.units },
  rentRefund: SOL, retainedSol: SOL, fee: { lamports: "5000" }, rent: SOL, maximumDebit: { lamports: "5000" },
  createRecipientAccount: false,
};

async function previous(options: Replies & { stop?: () => Promise<void | false> } = {}) {
  const test = await profile(() => "busy", { resident: { digest: PIN_036 }, ...options });
  test.claims.job("decision");
  const entry = test.bundle("successor");
  const host = await test.open(true, entry);
  await until(() => test.claims.held() && host.state.message === HANDOVER_WORDS.decision, "chosen job");
  return { ...test, entry, host, old: test.builds[0]! };
}

wallets("decisions while the previous wallet finishes work", () => {
  it("holds unnamed file payouts on both connections, even for an old quote, and keeps rejection", async () => {
    const jobId = "buyer", quoteId = "q", entryId = "entry";
    let action = "release";
    const { host, old } = await previous({ answer(method, params, _actor, send) {
      if (method === "jobs.get") send({ job: { id: jobId, acceptance: ["Agreed outputs v1: at least one file; no required files"] } });
      else if (method === "jobs.reviewRecord") send({ quote: { id: quoteId, canPay: true, actions: ["reject", "change"] } });
      else if (method === "jobs.contestQuote") send({ quote: { id: params.quoteId, action } });
      else return false;
      return true;
    } });
    const { client } = await host.agentConnection();
    const held = { ok: false, error: { message: expect.stringMatching(/file.*opens again when the update is finished/i) } };
    expect.soft(await host.call("jobs.reviewRecord", { jobId })).toMatchObject({ ok: true,
      result: { quote: { canPay: false, actions: ["reject", "change"] } } });
    expect.soft(await host.call("jobs.approve", { jobId, quoteId })).toMatchObject(held);
    await expect.soft(client.call("jobs.approve", { jobId, quoteId })).rejects.toThrow(/file/i);
    for (const choice of ["release", "winner"] as const) {
      action = choice;
      expect.soft(await host.call("jobs.quoteContest", { jobId, entryId, action: choice })).toMatchObject(held);
      expect.soft(await host.call("jobs.decideContest", { jobId, quoteId, approve: true })).toMatchObject(held);
    }
    expect.soft(old.calls.filter(([m]) => ["jobs.approve", "jobs.quoteContest", "jobs.decideContest"].includes(m))).toHaveLength(0);
    action = "reject";
    expect((await host.call("jobs.quoteContest", { jobId, entryId, action, reason: "Missing." })).ok).toBe(true);
    expect((await host.call("jobs.decideContest", { jobId, quoteId, approve: true })).ok).toBe(true);
    expect((await host.call("jobs.refund", { jobId })).ok).toBe(true);
  });

  it("keeps reviews, cancellations, contests and disputes on the authenticated wallet", async () => {
    const { host, old } = await previous();
    expect(host.supportsOwnDelivery()).toBe(false);
    const jobId = "buyer";
    const quoteId = "a".repeat(64);
    for (const [method, params] of [
      ["jobs.reviewRecord", { jobId, termsOnly: true }], ["jobs.approve", { jobId, quoteId }],
      ["jobs.askChanges", { jobId, note: "Check the total." }], ["jobs.refund", { jobId }],
      ["jobs.dispute", { jobId }], ["jobs.quoteContest", { jobId, action: "winner", entryId: "entry" }],
      ["jobs.decideContest", { jobId, quoteId, approve: true }],
      ...["change", "reject", "dispute"].map(action =>
        ["jobs.confirmReview", { jobId, review: { action, quoteId, note: "Check the total.", attachments: [] } }] as const),
    ] as const) {
      expect(await host.call(method, params), method).toMatchObject({ ok: true });
      expect(old.calls).toContainEqual([method, params]);
    }
    for (const [method, params] of [
      ["market.post", {}], ["wallet.quotePost", {}], ["market.hire", {}], ["market.postContest", {}],
      ["approvals.decide", { approve: true }], ["work.quote", { action: "claim" }], ["work.decide", { id: "claim", approve: true }],
      ["earn.offer", { offer: {} }], ["agents.fund", {}], ["wallet.transferQuote", {}], ["agents.setBudget", {}],
    ] as const) {
      expect(await host.call(method, params), method).toMatchObject({ ok: false, error: { message: expect.stringMatching(/update.*Jobs/i) } });
      expect(old.calls.map(([name]) => name)).not.toContain(method);
    }
  });

  it("runs market_review as the agent and keeps owner confirmations out of chat", async () => {
    const actors: (string | null)[] = [];
    const { host, old } = await previous({ answer(method, params, agent, send) {
      if (!method.startsWith("jobs.") || method === "jobs.get") return false;
      actors.push(agent);
      send({ job: { id: params.jobId, status: "paid", price: SOL } });
      return true;
    } });
    const { client, agentId } = await host.agentConnection();
    for (const action of ["approve", "refund", "ask_changes", "draft_rejection", "draft_dispute", "winner"]) {
      expect(await runMarketTool(client, agentId, "market_review", {
        job_id: "buyer", action, quote_id: "a".repeat(64), note: "Check it.", entry_id: "entry",
      }), action).toMatchObject({ ok: true });
    }
    expect(actors).toEqual(Array(6).fill(agentId));
    await expect(client.call("jobs.confirmReview", {} as never)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(client.call("market.post", {} as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(old.calls.map(([method]) => method)).not.toContain("market.post");
  });

  it("only lets the owner confirm a verified USDC collection from this wallet", async () => {
    let bad = true;
    const { host, old } = await previous({
      capabilities: [...CAPABILITIES, "money-operations", "usdc-credits"],
      answer(method, _params, _agent, send) {
        if (method !== "wallet.creditQuote") return false;
        send({ ...COLLECTION, expiresAt: Date.now() + 120_000, ...(bad && { recipient: "C".repeat(43) }) });
        return true;
      },
    });
    const { id } = COLLECTION;
    expect((await host.call("wallet.creditQuote", CREDIT)).ok).toBe(false);
    expect((await host.call("wallet.confirmTransfer", { id })).ok).toBe(false);
    bad = false;
    expect(await host.call("wallet.creditQuote", CREDIT)).toMatchObject({ ok: true, result: { id } });
    expect((await host.call("wallet.confirmTransfer", { id: "withdraw", kind: "collect" })).ok).toBe(false);
    const { client } = await host.agentConnection();
    await expect(client.call("wallet.confirmTransfer", { id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect((await host.call("wallet.confirmTransfer", { id })).ok).toBe(true);
    expect(old.calls.filter(([name]) => name === "wallet.confirmTransfer")).toEqual([["wallet.confirmTransfer", { id }]]);
  });

  it("explains missing capabilities to both callers without sending a decision", async () => {
    const { host, old } = await previous({ capabilities: [EARN_FINISHING, "chosen-work"] });
    const { client } = await host.agentConnection();
    const message = expect.stringMatching(/previous version of Market.*(after|once).*update/i);
    for (const method of ["jobs.reviewRecord", "jobs.confirmReview", "jobs.quoteContest", "jobs.decideContest", "wallet.creditQuote"] as const) {
      expect(await host.call(method, { jobId: "buyer", approve: true })).toMatchObject({ ok: false, error: { message } });
    }
    await expect(client.call("jobs.draftReview", {} as never)).rejects.toMatchObject({ message });
    expect(old.calls.map(([name]) => name)).toEqual(["overview", "polls.set"]);
  });

  it("waits for the panel and an interrupted chat, even after the worker finishes", async () => {
    const replies = new Map<string, () => void>();
    const test = await previous({ answer(method, _params, _agent, send) {
      if (!["jobs.approve", "jobs.refund"].includes(method)) return false;
      replies.set(method, () => send({}));
      return true;
    } });
    const { host, claims } = test;
    const { client } = await host.agentConnection();
    const abort = new AbortController();
    const pay = host.call("jobs.approve", { jobId: "one", quoteId: "quote" });
    const refund = client.call("jobs.refund", { jobId: "two" }, { signal: abort.signal }).catch(() => undefined);
    await Promise.race([until(() => replies.size === 2, "both decisions reached the previous wallet"), pay, refund]);
    expect(replies.size).toBe(2);
    abort.abort();
    claims.job(null);
    await until(() => host.state.message === HANDOVER_WORDS.deciding, "decisions still in progress");
    replies.get("jobs.approve")!();
    expect((await pay).ok).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(test.stops()).toBe(0);
    replies.get("jobs.refund")!();
    await refund;
    await until(() => test.builds.length === 2 && host.state.status === "ready", "wallet replacement");
    expect(test.steps).toEqual(["bind", "stop idle generation", "start"]);
    expect(test.builds[1]!.calls.map(([name]) => name)).not.toContain("jobs.refund");
  });

  it("finishes a terms read with the previous wallet after the worker finishes", async () => {
    let finish: (() => void) | undefined;
    const test = await previous({ answer(method, _params, _agent, send) {
      if (method !== "jobs.reviewRecord") return false;
      finish = () => send({ termsAvailable: true });
      return true;
    } });
    const terms = test.host.call("jobs.reviewRecord", { jobId: "buyer", termsOnly: true });
    await until(() => !!finish, "terms requested");
    test.claims.job(null);
    await until(() => test.host.state.message !== HANDOVER_WORDS.decision, "worker finished");
    expect(test.stops()).toBe(0);
    finish!();
    expect(await terms).toMatchObject({ ok: true, result: { termsAvailable: true } });
    await until(() => test.stops() === 1, "read finished");
  });

  it("waits for a decision already on its way at install and pauses new spending in an open chat", async () => {
    let finish: (() => void) | undefined;
    const test = await profile(() => "idle", { answer(method, _params, _agent, send) {
      if (method !== "jobs.refund") return false;
      finish = () => send({});
      return true;
    } });
    const host = await test.open();
    const { client } = await host.agentConnection();
    const refund = host.call("jobs.refund", { jobId: "buyer" });
    await until(() => !!finish, "refund received");
    const installing = host.handOverForUpdate();
    await until(() => test.claims.held() || test.stops() > 0, "install started");
    await expect(client.call("market.post", {} as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(test.stops()).toBe(0);
    finish!();
    expect((await refund).ok).toBe(true);
    expect(await installing).toEqual({ ok: true });
    expect(test.steps).toEqual(["start", "bind", "stop idle generation"]);
  });

  it("distinguishes a wallet refusal from a lost socket", async () => {
    const test = await previous({ answer(method, _params, _agent, _send, _drop, refuse) {
      if (method !== "jobs.quoteContest") return false;
      refuse();
      return true;
    } });
    const jobId = "buyer";
    const reply = await test.host.call("jobs.quoteContest", { jobId, action: "winner", entryId: "entry" });
    expect(reply).toMatchObject({ ok: false, error: { message: expect.stringContaining("Review the quote") } });
    expect((await test.host.call("jobs.refund", { jobId })).ok).toBe(true);
    test.claims.job(null);
    await until(() => test.stops() === 1, "wallet released");
  });

  it("leaves a payment with the old wallet when the app closes before its answer", async () => {
    const test = await previous({ answer: method => method === "jobs.approve" });
    const job = { jobId: "buyer", quoteId: "terms" };
    const pay = test.host.call("jobs.approve", job);
    const sends = () => test.old.calls.filter(([name]) => name === "jobs.approve");
    await Promise.race([pay, until(() => sends().length > 0, "wallet has the payment")]);
    expect(sends()).toHaveLength(1);
    await test.host.stop();
    expect(await pay).toMatchObject({ ok: false, error: { code: "NETWORK" } });
    clearPreviousHolds(dirname(test.claims.lock));
    const again = await test.open(true, test.entry);
    expect((await again.call("jobs.approve", job)).ok).toBe(false);
    expect((await again.call("jobs.refund", { jobId: "other" })).ok).toBe(true);
    test.claims.job(null);
    await until(() => again.state.message === HANDOVER_WORDS.deciding, "payment still outstanding");
    expect(sends()).toHaveLength(1);
    expect(test.stops()).toBe(0);
  });

  it("keeps an unanswered decision fenced after Desktop closes and reopens", async () => {
    const test = await previous({ answer(method, _params, _agent, _send, drop) {
      if (method !== "jobs.refund") return false;
      drop();
      return true;
    } });
    const { client } = await test.host.agentConnection();
    await expect(client.call("jobs.refund", { jobId: "buyer" })).rejects.toMatchObject({ code: "NETWORK", message: expect.stringContaining("Jobs") });
    await test.host.stop();
    clearPreviousHolds(dirname(test.claims.lock));
    test.claims.job(null);
    const again = await test.open(true, test.entry);
    await until(() => again.state.message === HANDOVER_WORDS.deciding, "lost reply");
    expect((await again.call("jobs.refund", { jobId: "buyer" })).ok).toBe(false);
    expect(test.old.calls.filter(([name]) => name === "jobs.refund")).toHaveLength(1);
    expect(test.stops()).toBe(0);
    await test.restartResident();
    await again.retry();
    await until(() => test.stops() === 1, "the next generation can retire");
  });

  it("refuses a decision at the stop boundary, including through an already open chat", async () => {
    let finish!: () => void;
    const test = await previous({ stop: () => new Promise<void>(resolve => { finish = resolve; }) });
    const { host, old } = test;
    const { client } = await host.agentConnection();
    test.claims.job(null);
    await until(() => test.stops() === 1, "stop dispatched");
    const error = { code: "NOT_AVAILABLE", message: expect.stringMatching(/nothing was sent.*try again/i) };
    const request = { jobId: "buyer" };
    expect(await host.call("jobs.refund", request)).toMatchObject({ ok: false, error });
    await expect(client.call("jobs.refund", request)).rejects.toMatchObject(error);
    await expect(host.agentConnection()).rejects.toMatchObject(error);
    finish();
    await until(() => test.builds.length === 2 && host.state.status === "ready", "wallet replacement");
    await expect(client.call("jobs.refund", request)).rejects.toMatchObject(error);
    expect((await host.call("jobs.refund", request)).ok).toBe(true);
    expect(old.calls.map(([name]) => name)).not.toContain("jobs.refund");
    expect(test.builds[1]!.calls.filter(([name]) => name === "jobs.refund")).toHaveLength(1);
  });
});

it("knows its own wallet by this version, and the released wallet of every version before it", () => {
  const rows = [...readFileSync(new URL("./marketHost.ts", import.meta.url), "utf8").matchAll(/^ {2}\["(\d+\.\d+\.\d+)", (.+)\],$/gm)];
  expect(rows.map(([, , pin]) => pin)).toEqual(["walletPin.bundle.sha256", ...RELEASED.map(pin => JSON.stringify(pin))]);
  expect(rows[0]![1]).toBe(app.version);
});

wallets("opening an older app over a newer wallet", () => {
  async function tryOlder(test: Awaited<ReturnType<typeof profile>>, entry: MarketServiceEntry) {
    const host = await test.open("closed", entry, "0.1.36");
    const opening = vi.spyOn(unlock, "openBackgroundWallet");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = host.ensureStarted();
      await until(() => opening.mock.calls.length > 1 || host.state.status === "unavailable", "looking for the newer wallet");
      vi.setSystemTime(Date.now() + 31_000);
      await start;
    } finally { vi.useRealTimers(); opening.mockRestore(); }
    expect(await host.roomWalletPid()).toBeNull();
    expect(test.stops()).toBe(0);
    expect(test.running()).toBe(true);
    expect(test.claims.held()).toBe(false);
    return host.state;
  }

  it.each(["", ROTATED])("identifies 0.1.41 from its proven socket on registration '%s' without using it", async suffix => {
    const test = await profile(() => "busy", { resident: { digest: PIN_041 }, suffix });
    const state = await tryOlder(test, { ...test.bundle("previous"), sha256: PIN_039 });
    expect(state).toMatchObject({ status: "unavailable", message: "Market from AgenC 0.1.41 is running. Open AgenC 0.1.41 or newer to use it." });
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.steps).toEqual([]);
  });

  it.each(["", ROTATED])("identifies 0.1.39 from its proven socket on registration '%s' without using it", async suffix => {
    const test = await profile(() => "busy", { resident: { digest: PIN_039 }, suffix });
    const state = await tryOlder(test, { ...test.bundle("previous"), sha256: PIN_038 });
    expect(state).toMatchObject({ status: "unavailable", message: "Market from AgenC 0.1.39 is running. Open AgenC 0.1.39 or newer to use it." });
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.steps).toEqual([]);
  });

  it.each(["", ROTATED])("identifies 0.1.38 from its proven socket on registration '%s' without using it", async suffix => {
    const test = await profile(() => "busy", { resident: { digest: PIN_038 }, suffix });
    const state = await tryOlder(test, { ...test.bundle("previous"), sha256: PIN_037 });
    expect(state).toMatchObject({ status: "unavailable", message: "Market from AgenC 0.1.38 is running. Open AgenC 0.1.38 or newer to use it." });
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.steps).toEqual([]);
  });

  it.each(["", ROTATED])("identifies 0.1.37 from its proven socket on registration '%s' without using it", async suffix => {
    const test = await profile(() => "busy", { resident: { digest: PIN_037 }, suffix });
    const state = await tryOlder(test, { ...test.bundle("previous"), sha256: PIN_036 });
    expect(state).toMatchObject({ status: "unavailable", message: "Market from AgenC 0.1.37 is running. Open AgenC 0.1.37 or newer to use it." });
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.steps).toEqual([]);
  });

  it("does not name a newer release on a bad proof", async () => {
    const test = await profile(() => "busy", { resident: { digest: PIN_037, fault: "bad proof" } });
    const state = await tryOlder(test, { ...test.bundle("previous"), sha256: PIN_036 });
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(state.status).toBe("error");
    expect(state.message).not.toContain("0.1.37");
    expect(test.steps).toEqual([]);
  });

  it("names a later release without probing its unknown socket and forgets it on process replacement", async () => {
    const test = await profile(() => "busy", { suffix: ROTATED });
    const newer = await test.open(true, test.bundle("future"), "0.1.45");
    expect(newer.state.status).toBe("ready");
    await newer.stop();
    const before = [...test.builds[0]!.frames];
    const previous = test.bundle("previous");
    const state = await tryOlder(test, previous);
    expect(state).toMatchObject({ status: "unavailable", message: "Market from AgenC 0.1.45 is running. Open AgenC 0.1.45 or newer to use it." });
    expect(test.builds[0]!.frames).toEqual(before);
    await test.restartResident();
    const other = await tryOlder(test, previous);
    expect(other.message).not.toContain("0.1.45");
    expect(test.builds[1]!.frames).toEqual([]);
  });
});

wallets("a change of wallet pin", () => {
  it("drains before installation and starts only the selected digest on relaunch", async () => {
    let job: Job = "idle";
    const test = await profile(() => job);
    const before = test.bundle("before");
    const after = test.bundle("after");
    expect(before.sha256).not.toBe(after.sha256);
    const host = await test.open(true, before);
    expect(host.state.status).toBe("ready");
    expect(test.unlockPaths).toEqual([unlockSocketPath(test.socketPath, before.sha256)]);
    job = "busy";
    test.claims.job("working");
    const lines: string[] = [];
    const install = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.includes(HANDOVER_WORDS.working), "paid work");
    expect(test.claims.held()).toBe(true);
    expect(test.steps).toEqual(["start"]);
    job = "idle";
    test.claims.job(null);
    expect(await install).toEqual({ ok: true });
    expect(test.steps).toEqual(["start", "bind", "stop idle generation"]);
    expect(test.running()).toBe(false);
    await host.stop();
    const data = dirname(test.claims.lock);
    clearPreviousHolds(data);
    const suffix = registration(data).suffix;
    expect(suffix).not.toBe("");
    const next = await test.open(true, after);
    expect(next.state.status).toBe("ready");
    expect(test.unlockPaths.at(-1)).toBe(unlockSocketPath(test.socketPath, after.sha256 + suffix));
    expect(test.builds[1]!.frames).toEqual(["hello", "unlock"]);
    expect(test.earns.enabled).toBe(true);
  });

  it.each([
    { release: "0.1.31", digest: PIN_031, name: "original", suffix: "", table: undefined },
    { release: "0.1.31", digest: PIN_031, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.32", digest: PIN_032, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.33", digest: PIN_033, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.34", digest: PIN_034, name: "original", suffix: "", table: "A".repeat(43) },
    { release: "0.1.34", digest: PIN_034, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.35", digest: PIN_035, name: "original", suffix: "", table: "A".repeat(43) },
    { release: "0.1.35", digest: PIN_035, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.36", digest: PIN_036, name: "original", suffix: "", table: "A".repeat(43) },
    { release: "0.1.36", digest: PIN_036, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
    { release: "0.1.37", digest: PIN_037, name: "original", suffix: "", table: "A".repeat(43) },
    { release: "0.1.37", digest: PIN_037, name: "rotated", suffix: ROTATED, table: "A".repeat(43) },
  ])("drains an open $release wallet on its $name registration", async ({ digest, suffix, table }) => {
    let job: Job = "busy";
    const test = await profile(() => job, { resident: { digest }, suffix, mainnetUsdcTable: table });
    const old = test.builds[0]!;
    const data = dirname(test.claims.lock);
    const prior = paidClaims(data);
    const written = () => statSync(test.mark(suffix), { bigint: true }).mtimeNs;
    const before = written();
    const entry = test.bundle("successor");
    const host = await test.open(false, entry);
    await expect.poll(() => old.frames, { timeout: 2500 }).toEqual(["hello", "prove"]);
    await host.ensureStarted();
    await until(() => test.claims.held() && host.state.message === HANDOVER_WORDS.working, "paid hold");
    expect(host.state.status).toBe("ready");
    expect(await host.roomWalletPid()).toBe(process.pid);
    expect(test.markMatches(suffix)).toBe(true);
    expect(written()).toBe(before);
    expect(old.usdcLookupTable).toBeUndefined();
    expect(await host.call("wallet.post", {})).toMatchObject({ ok: false, error: { message: WALLET_UPDATE_LINE } });
    const { client } = await host.agentConnection();
    await expect(client.call("market.hire", {} as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    test.claims.job("unreadable");
    await until(() => host.state.message === HANDOVER_WORDS.unknown, "unknown work");
    expect(test.steps).toEqual([]);
    expect(test.running()).toBe(true);
    expect(test.claims.held()).toBe(true);
    job = "idle";
    test.claims.job(null);
    await until(() => test.builds.length === 2 && host.state.status === "ready", "verified replacement");
    expect(test.steps).toEqual(["bind", "stop idle generation", "start"]);
    expect(old.calls.map(([method]) => method)).toEqual(["overview", "polls.set"]);
    expect(old.frames).toEqual(["hello", "prove"]);
    expect(written()).toBe(before);
    const next = registration(data).suffix;
    expect(next).not.toBe(suffix);
    expect(paidClaims(data).generation).not.toBe(prior.generation);
    expect(test.unlockPaths).toEqual([unlockSocketPath(test.socketPath, entry.sha256 + next)]);
    expect(test.claims.held()).toBe(false);
    expect(test.markMatches(next, table)).toBe(true);
    const current = test.builds[1]!;
    expect(current.usdcLookupTable).toEqual(table && { network: "mainnet", address: table });
    const saved = statSync(test.mark(next), { bigint: true }).mtimeNs;
    await host.retry();
    expect(host.state.status).toBe("ready");
    expect(current.frames).toEqual(["hello", "unlock", "hello", "prove"]);
    expect(statSync(test.mark(next), { bigint: true }).mtimeNs).toBe(saved);
    expect(test.stops()).toBe(1);
  }, 15_000);

  it.each([["0.1.31", PIN_031], ["0.1.37", PIN_037]])("drains another %s generation after an earlier handover in this host", async (_, digest) => {
    const test = await profile(() => "idle", { resident: { digest } });
    const host = await test.open(false, test.bundle("successor"));
    await expect.poll(() => test.builds[0]!.frames, { timeout: 2500 }).toEqual(["hello", "prove"]);
    await until(() => test.builds.length === 2 && host.state.status === "ready", "first replacement");
    await test.restartResident();
    test.claims.job("working");
    await host.retry();
    expect(test.builds[2]!.frames).toEqual(["hello", "prove"]);
    await expect.poll(test.claims.held, { timeout: 2000 }).toBe(true);
    expect(test.stops()).toBe(1);
    test.claims.job(null);
    await until(() => test.builds.length === 4 && host.state.status === "ready", "second replacement");
    expect(test.stops()).toBe(2);
  }, 15_000);

  it("never tries the predecessor when the selected socket refuses", async () => {
    const test = await profile(() => "idle", { resident: { digest: PIN_031 } });
    const entry = test.bundle("successor");
    const selected = createServer(socket => lines(socket, () => socket.end('{"ok":false}\n')));
    await listen(selected, unlockSocketPath(test.socketPath, entry.sha256));
    try {
      const host = await test.open(true, entry);
      expect(host.state.status).toBe("error");
      expect(test.builds[0]!.frames).toEqual([]);
      expect(test.steps).toEqual([]);
    } finally { await new Promise<void>(resolve => selected.close(() => resolve())); }
  });

  it("refuses a predecessor without a matching claim owner", async () => {
    const test = await profile(() => "idle", { resident: { digest: PIN_031 } });
    rmSync(test.claims.owner);
    const host = await test.open(true, test.bundle("successor"));
    expect(host.state.status).toBe("error");
    expect(await host.roomWalletPid()).toBeNull();
    expect(test.steps).toEqual([]);
    expect(test.running()).toBe(true);
  });

  it.each(["locked", "bad hello", "bad proof", "wrong socket", "wrong owner"] as const)(
    "leaves a 0.1.31 service alone after %s", async fault => {
      const test = await profile(() => "idle", { resident: { digest: PIN_031, fault }, mainnetUsdcTable: "A".repeat(43) });
      const host = await test.open(true, test.bundle("successor"));
      expect(host.state.status).toBe("error");
      expect(await host.roomWalletPid()).toBeNull();
      expect(test.builds[0]!.frames).toEqual(fault === "locked" || fault === "bad hello" ? ["hello"] : ["hello", "prove"]);
      expect(test.builds[0]!.calls).toEqual([]);
      expect(test.markMatches("")).toBe(true);
      expect(test.steps).toEqual([]);
      expect(test.running()).toBe(true);
    });

  it.each([{ name: "0.1.25", digest: PIN_025 }, { name: "unversioned", digest: "" }])(
    "still proves ownership on the $name socket", async ({ digest }) => {
      const test = await profile(() => "busy", { resident: { digest } });
      const host = await test.open(true, test.bundle("successor"));
      await until(test.claims.held, "paid hold");
      expect(await host.roomWalletPid()).toBe(process.pid);
      expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
      expect(test.steps).toEqual([]);
    });

  it.each([
    { name: "an unknown digest", digest: "a".repeat(64), suffix: "" },
    { name: "an abandoned registration", digest: PIN_031, suffix: ROTATED },
    { name: "a paid wallet from practice", digest: PIN_031, suffix: ROTATED, practice: true },
  ])("does not probe $name", async ({ digest, suffix, practice }) => {
    const test = await profile(() => "busy", { resident: { digest, suffix: practice ? suffix : "" }, suffix });
    const base = join(test.userDataPath, "wallet");
    const flag = join(base, "mainnet", "update-handover", "resume-background");
    if (practice) {
      writeFileSync(join(base, "desktop.json"), JSON.stringify({ network: "sandbox" }));
      writeFileSync(flag, "");
    }
    const entry = test.bundle("successor");
    const host = await test.open("closed", entry);
    const opening = vi.spyOn(unlock, "openBackgroundWallet");
    const path = (pin: string) => unlockSocketPath(test.socketPath, pin);
    const selected = path(entry.sha256 + suffix);
    const previous = practice ? [] : [...RELEASED.map(pin => path(pin + suffix)), ...(suffix ? [] : [path(PIN_025), path("")])];
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = practice ? host.stopLeftovers() : host.ensureStarted();
      await until(() => opening.mock.calls.length > previous.length, "first socket attempts");
      vi.setSystemTime(Date.now() + 31_000);
      await start;
    } finally { vi.useRealTimers(); }
    expect(opening.mock.calls.map(([o]) => o.socketPath)).toEqual([selected, ...previous, selected]);
    expect(test.builds[0]!.frames).toEqual([]);
    expect(test.steps).toEqual([]);
    expect(await host.roomWalletPid()).toBeNull();
    if (practice) {
      expect(host.state).toMatchObject({ network: "sandbox", message: "Switch Market to real money to resume earning after the update." });
      expect(existsSync(flag)).toBe(true);
      await host.setNetwork("mainnet");
      await until(test.claims.held, "paid hold on mainnet");
      expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
      expect(existsSync(flag)).toBe(false);
    }
  });

  it.each(["generation", "registration"])("keeps the wallet running if its %s changes during the drain", async change => {
    let job: Job = "busy";
    const test = await profile(() => job, { resident: { digest: PIN_031 } });
    const host = await test.open(true, test.bundle("successor"));
    await until(() => host.state.message === HANDOVER_WORDS.working, "paid hold");
    if (change === "generation") {
      linkSync(test.claims.lock, test.claims.lock + ".prior");
      fixtureClaims(test.userDataPath);
    } else writeFileSync(join(dirname(test.claims.owner), "registration.json"), JSON.stringify({ suffix: ROTATED }));
    job = "idle";
    test.claims.job(null);
    await until(() => test.steps.length > 0 || host.state.message === HANDOVER_WORDS.unknown, "identity check");
    expect(test.steps).toEqual([]);
    expect(test.running()).toBe(true);
    expect(await host.roomWalletPid()).toBeNull();
  });

  it("keeps new work and spending off 0.1.31 while an existing job can finish", async () => {
    const test = await profile(() => "busy", { resident: { digest: PIN_031 } });
    const host = await test.open(true, test.bundle("successor"));
    await until(test.claims.held, "paid hold");
    for (const [method, params] of [
      ["work.startManual", {}], ["work.quoteManual", {}], ["work.choose", { manual: true }], ["work.quote", { action: "claim" }],
      ["work.decide", { id: "claim", approve: true }], ["business.resume", {}], ["child.request", {}], ["child.decide", { approve: true }],
      ["wallet.transferQuote", {}], ["wallet.creditQuote", {}], ["wallet.confirmTransfer", {}], ["wallet.withdraw", {}], ["wallet.quotePost", {}], ["wallet.quoteHire", {}],
      ["agents.setBudget", {}], ["agents.setPolicy", {}], ["agents.fund", {}], ["agents.reclaim", {}], ["agents.retire", {}],
      ["jobs.rate", {}], ["jobs.retireRegistration", {}],
    ] as const) {
      expect.soft((await host.call(method, params)).ok, method).toBe(false);
    }
    const { client } = await host.agentConnection();
    await expect.soft(client.call("work.quote", { agentId: "agent_1", task: "task", action: "claim" })).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    for (const action of ["submit", "release"]) {
      expect((await host.call("work.quote", { action })).ok).toBe(true);
      expect((await host.call("work.decide", { id: action, approve: true })).ok).toBe(true);
    }
    expect(test.builds[0]!.calls.map(([method]) => method)).toEqual([
      "overview", "polls.set", "work.pending", "work.quote", "work.decide", "work.quote", "work.decide",
    ]);
    expect(test.steps).toEqual([]);
  });
});

wallets("the background wallet at an update (0.1.20 D5)", () => {
  it("quitting for an update without the hand-over left the wallet running, as on 2026-11-30", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    // The updater's quit: Market's stop keeps a wallet whose agent takes jobs.
    await host.stop();
    expect(test.stops()).toBe(0);
    expect(test.running()).toBe(true);
  }, 30_000);

  it("installs with a silent owner socket and leaves both Earns settings as chosen", async () => {
    for (const enabled of [false, true]) {
      const test = await profile(() => "unreadable");
      test.earns.enabled = enabled;
      const host = await test.open();
      const lines: string[] = [];
      expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: true });
      expect(lines).toEqual([HANDOVER_WORDS.checking, HANDOVER_WORDS.stopping]);
      expect(test.earns.enabled).toBe(enabled);
      expect(test.paused()).toEqual([]);
      expect(test.builds[0]!.calls.map(([method]) => method)).not.toContain("earn.set");
      await host.ensureStarted();
      expect(test.builds).toHaveLength(1);
      await host.resumeAfterUpdate();
      expect(test.builds).toHaveLength(2);
      expect(new Set(test.unlockPaths).size).toBe(2);
      expect(test.earns.enabled).toBe(enabled);
    }
  });

  it("holds admissions in the click turn after checking the selected wallet", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    const install = host.handOverForUpdate();
    expect(test.claims.held()).toBe(true);
    expect(await install).toEqual({ ok: true });
  });

  it("pins the connected peer before the first wallet handshake replies", async () => {
    const test = await profile(() => "idle", { retainedOnly: true, stallHandshake: true, waitMs: 1500 });
    const host = await test.open(false);
    await until(() => test.builds[0]?.calls.some(([method]) => method === "handshake") === true, "stalled hello");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
  });

  it("uses the retained peer even while the first owner overview is unanswered", async () => {
    const test = await profile(() => "silent", { retainedOnly: true, waitMs: 1_000, controlDeadlineMs: 10_000 });
    const host = await test.open(false);
    await until(() => test.builds[0]?.calls.some(([method]) => method === "overview") === true, "unanswered overview");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.running()).toBe(false);
  });

  it("withholds handover while ownership is uncertain or the offline journal has work", async () => {
    const test = await profile(() => "idle");
    const host = await test.open("closed");
    const data = dirname(test.claims.lock);
    mkdirSync(test.claims.lock);
    test.claims.job("working");
    test.saved("working");
    expect(inactiveClaims(data)).toBe("unknown");
    expect((await host.handOverForUpdate()).ok).toBe(false);
    test.claims.job(null);
    test.saved("idle");
    expect((await host.handOverForUpdate()).ok).toBe(false);

    rmSync(test.claims.lock, { recursive: true });
    test.saved("working");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.offlineJob });
    test.saved("idle");
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(0);
  });

  it("rechecks wallet ownership after reading an idle offline journal", async () => {
    const test = await profile(() => "idle");
    const host = await test.open("closed");
    writeFileSync(join(test.userDataPath, "this-build-service.mjs"),
      `import { mkdirSync } from "node:fs"; mkdirSync(${JSON.stringify(test.claims.lock)}); console.log("idle");`);
    expect((await host.handOverForUpdate()).ok).toBe(false);
    expect(existsSync(test.claims.lock)).toBe(true);
    expect(test.stops()).toBe(0);
  });

  it("checks a stopped or restored profile with the offline reader and starts no wallet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "handover-offline-reader-"));
    const service = join(dir, "wallet.mjs");
    try {
      writeFileSync(service, 'if (process.argv[2] === "update-status") console.log(process.argv.at(-1).includes("agenc-probe-") ? "idle" : "decision");');
      const test = await profile(() => "idle", { service });
      const host = await test.open("closed");
      mkdirSync(join(test.userDataPath, "wallet", "mainnet", "earn", "agent_first"), { recursive: true });
      expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.decision });
      writeFileSync(service, 'if (process.argv[2] === "update-status") console.log("idle");');
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      expect(test.builds).toHaveLength(0);
      expect(test.stops()).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("waits for exit after the manager acknowledges a stop, including a failed status read", async () => {
    for (const options of [{ exitsAfterMs: 100 }, { lookFailsAfterStop: true }]) {
      const test = await profile(() => "idle", options);
      const host = await test.open();
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      expect(test.running()).toBe(false);
      expect(test.stops()).toBe(1);
    }
  });

  it("keeps a held result actionable through Submit or Give Back and its confirmation", async () => {
    const test = await profile(() => "busy");
    const host = await test.open();
    const lines: string[] = [];
    const result = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.includes(HANDOVER_WORDS.working), "worker");
    test.claims.job("decision");
    await until(() => lines.includes(HANDOVER_WORDS.decision), "decision");
    expect(test.stops()).toBe(0);
    expect(test.earns.enabled).toBe(true);
    test.claims.job("sending");
    await until(() => lines.includes(HANDOVER_WORDS.sending), "confirmation");
    expect(test.stops()).toBe(0);
    test.claims.job(null);
    expect(await result).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
  });

  it.each(["submit", "release"])("lets the owner approve %s while an update waits for a decision", async action => {
    const test = await profile(() => "busy");
    const host = await test.open();
    test.claims.job("decision");
    const result = host.handOverForUpdate();
    await until(test.claims.held, "hold");
    expect(await host.call("work.decide", { id: action, approve: true })).toMatchObject({ ok: true });
    expect(test.stops()).toBe(0);
    test.claims.job(null);
    expect(await result).toEqual({ ok: true });
  });

  it.each(["work.decide", "earn.offer", "earn.approveFunding"] as const)(
    "rechecks the wallet after delayed paired approval of %s", async method => {
      let release!: () => void;
      let checking = false;
      const test = await profile(() => "idle", { verifyPairedService: () => {
        checking = true;
        return new Promise<void>(resolve => { release = resolve; });
      } });
      const host = await test.open();
      const request = host.call(method, method === "work.decide" ? { id: "claim", approve: true }
        : method === "earn.offer" ? { agentId: "agent_1", offer: { enableEarns: true } } : { quoteId: "funding" });
      await until(() => checking, "paired check");
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
      release();
      expect(await request).toMatchObject({ ok: false });
      expect(test.builds[0]!.calls.some(([name]) => name === method)).toBe(false);
      expect(await host.call("work.startManual", { agentId: "agent_1" })).toMatchObject({ ok: false });
    }
  );

  it("keeps an unreadable job status private and leaves the wallet running", async () => {
    const test = await profile(() => "idle", { waitMs: 120 });
    const host = await test.open();
    const label = "private-job-title-with-an-identifier";
    test.claims.job(label);
    const lines: string[] = [];
    expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(lines).toEqual([HANDOVER_WORDS.checking, HANDOVER_WORDS.unknown]);
    expect(test.log.join(" ")).not.toContain(label);
    expect(test.stops()).toBe(0);
  });

  it("releases the hold after timeout, cancellation, or an already cancelled retry", async () => {
    const test = await profile(() => "busy", { waitMs: 180 });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.working });
    const abort = new AbortController();
    const attempt = host.handOverForUpdate(abort.signal, line => {
      if (line === HANDOVER_WORDS.working) abort.abort();
    });
    expect(await attempt).toMatchObject({ ok: false });
    expect(await host.handOverForUpdate(abort.signal)).toMatchObject({ ok: false });
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    test.claims.job(null);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
  });

  it("uses the shipped drain for a resident without update-status", async () => {
    let busy = true;
    const test = await profile(() => busy ? "busy" : "idle", { resident: true, legacy: true, unsupported: true });
    const host = await test.open();
    const lines: string[] = [];
    const installing = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.includes(UPDATE_WAITS_FOR_PAID_JOB), "legacy paid job");
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(false);
    expect(test.stops()).toBe(0);
    busy = false;
    expect(await installing).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.paused()).toEqual(["agent_1"]);
  });

  it("replaces a legacy resident on the current socket after its paid job finishes", async () => {
    let busy = true;
    const test = await profile(() => busy ? "busy" : "idle", { legacy: true, resident: true });
    await test.open();
    await until(() => test.builds[0]!.calls.filter(([method]) => method === "overview").length >= 3, "legacy drain");
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    busy = false;
    await until(() => test.builds.length === 2, "replacement");
    expect(test.stops()).toBe(1);
  });

  it("waits for the previous wallet to answer even when the bundled reader works", async () => {
    const test = await profile(() => "unreadable", { legacy: true, resident: true, waitMs: 200, controlDeadlineMs: 50 });
    const host = await test.open();
    const lines: string[] = [];
    expect((await host.handOverForUpdate(undefined, line => lines.push(line))).ok).toBe(false);
    expect(lines).toContain("Waiting for the previous version to confirm whether a paid job is open.");
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
  });

  it("uses the current wallet's claim records when it finishes starting during a legacy wait", async () => {
    const test = await profile(() => "idle", { legacy: true, resident: true, waitMs: 2000 });
    const host = await test.open("closed");
    const lines: string[] = [];
    const install = host.handOverForUpdate(undefined, line => lines.push(line));
    await until(() => lines.some(line => line.includes("previous version")), "wallet still starting");
    test.claims.job("restoreConsent");
    linkSync(test.claims.lock, test.claims.owner);
    expect(await install).toEqual({ ok: false, message: HANDOVER_WORDS.restoreConsent });
    expect(test.stops()).toBe(0);
  });

  it("requires a capable bundled reader on an empty profile", async () => {
    const test = await profile(() => "idle", { unsupported: true });
    const host = await test.open("closed");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.unsupported });
    expect(test.claims.held()).toBe(false);
  });

  it("closes offline with 0.1.37 only after its last delivery, without another ordinary overview", async () => {
    const test = await profile(() => "unreadable", { resident: { digest: PIN_037 } });
    test.claims.job("submitting");
    const host = await test.open(true, test.bundle("successor"));
    await until(() => test.claims.held() && host.state.message === HANDOVER_WORDS.submitting, "last delivery");
    const cancel = new AbortController();
    let done = false;
    let waiting = false;
    const quit = host.finishPaidJobs(() => { waiting = true; }, cancel.signal).then(() => { done = true; });
    try {
      await expect.poll(() => waiting, { timeout: 1000 }).toBe(true);
      expect(done).toBe(false);
      test.claims.job(null);
      await expect.poll(() => done, { timeout: 1000 }).toBe(true);
      expect(test.steps).toEqual([]);
      expect(test.claims.held()).toBe(true);
      expect(test.builds[0]!.calls.filter(([method]) => method === "overview")).toHaveLength(1);
    } finally {
      cancel.abort();
      await quit;
      host.resumeAfterQuit();
    }
    expect(test.claims.held()).toBe(false);
  });

  it("reports restored work as an install blocker and lets Core exit for consent", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    test.claims.job("restoreConsent");
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.restoreConsent });
    const quit = await host.beforeCoreShutdown();
    expect(quit.stopCore).toBe(true);
    quit.release();
    expect(test.stops()).toBe(0);
  });

  it("retries a failed capability probe in the background and allows more startup time", async () => {
    const test = await profile(() => "idle", { probeFailure: true, probeTimeoutMs: 120 });
    const host = await test.open("closed");
    expect(test.claims.held()).toBe(false);
    const succeeded = join(test.userDataPath, "probe-succeeded");
    writeFileSync(join(test.userDataPath, "this-build-service.mjs"), `
      import { writeFileSync } from "node:fs";
      if (process.argv.at(-1).includes("agenc-probe-")) {
        setTimeout(() => { writeFileSync(${JSON.stringify(succeeded)}, ""); console.log("idle"); }, 180);
      } else console.log("idle");
    `);
    const lines: string[] = [];
    expect(await host.handOverForUpdate(undefined, line => lines.push(line))).toEqual({ ok: true });
    expect(existsSync(succeeded)).toBe(true);
    expect(lines).toContain(HANDOVER_WORDS.checking);
    expect(test.stops()).toBe(0);
  });

  it("keeps Core available while another agent still works beside a saved owner decision", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    test.claims.job("decision");
    const active = join(dirname(test.claims.owner), "jobs", "second");
    writeFileSync(active, "working");
    let ready = false;
    const shutdown = host.beforeCoreShutdown().then(result => { ready = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(ready).toBe(false);
    expect(test.claims.held()).toBe(true);
    rmSync(active);
    const result = await shutdown;
    expect(result.stopCore).toBe(true);
    result.release();
    expect(test.claims.held()).toBe(false);
  });

  it("blocks a queued claim at dispatch while leaving Submit and Give Back open", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let started = false;
    const test = await profile(() => "busy", { verifyPairedService: () => { started = true; return pending; } });
    const host = await test.open();
    const claim = host.call("work.decide", { id: "claim", approve: true });
    await until(() => started, "paired check");
    test.claims.job("decision");
    const installing = host.handOverForUpdate();
    release();
    expect(await claim).toMatchObject({ ok: false });
    expect(await host.call("work.decide", { id: "submit", approve: true })).toMatchObject({ ok: true });
    expect(await host.call("work.decide", { id: "release", approve: true })).toMatchObject({ ok: true });
    test.claims.job(null);
    expect(await installing).toEqual({ ok: true });
  });

  it("refreshes a missed startup PID lookup and repeats the idle check", async () => {
    let reads = 0;
    const test = await profile(() => "idle", { pid: async () => ++reads === 1 ? null : process.pid });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(reads).toBeGreaterThanOrEqual(4);
  });

  it.each([null, process.pid + 1])("requires the same known process at stop (%s)", async pid => {
    let calls = 0;
    const test = await profile(() => "idle", { pid: async () => ++calls === 1 ? process.pid : pid });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(test.stops()).toBe(0);
  });

  it("withdraws a stop if the service changes while Desktop reports progress", async () => {
    const test = await profile(() => "idle");
    const host = await test.open();
    const result = await host.handOverForUpdate(undefined, line => {
      if (line !== HANDOVER_WORDS.stopping) return;
      linkSync(test.claims.lock, test.claims.lock + ".prior");
      fixtureClaims(test.userDataPath);
    });
    expect(result).toEqual({ ok: false, message: HANDOVER_WORDS.unknown });
    expect(test.stops()).toBe(0);
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(true);
  });

  it.skipIf(!hasShippedSource())("drains the shipped 0.1.25 wallet and resumes its agent on the same profile", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "shipped-host-"));
    const userDataPath = mkdtempSync(join(tmpdir(), "mixed-profile-"));
    const earns = { enabled: true };
    let job: Job = "busy";
    let resident: Wallet | null = null;
    const OldHost = shippedMarketHost(scratch);
    const socket = marketSocketPath(userDataPath, "mainnet");
    const manager: BackgroundServiceManager = {
      kind: "process", running: async () => resident !== null,
      start: async () => { resident = await wallet(socket, () => job, earns, { shipped: true }); },
      stop: async () => { await resident?.close(); resident = null; },
    };
    const host = new OldHost({ userDataPath, resolveService: () => ({ file: join(scratch, "service.mjs"), kind: "checkout" }),
      resolveNode: () => node!, serviceEnv: () => ({}), unlockSecret: () => randomBytes(32),
      background: () => manager, backgroundAllowed: () => true, realMoneyEarning: () => "own-jobs",
      earnExecutor: () => ({ argv: [node!, "-e", "0"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60000 }),
      earningLookMs: 50, onEvent: () => {}, onState: () => {}, log: () => {} });
    closers.push(async () => {
      await host.stop();
      await resident?.close();
      rmSync(scratch, { recursive: true, force: true });
      rmSync(userDataPath, { recursive: true, force: true });
    });
    await host.ensureStarted();
    expect(host.state.status).toBe("ready");
    const drain = host.handOverForUpdate();
    await expect.poll(() => earns.enabled).toBe(false);
    expect(resident).not.toBeNull();
    job = "idle";
    expect(await drain).toEqual({ ok: true });
    await host.stop();
    expect(resident).toBeNull();
    const next = await profile(() => job, { shared: { userDataPath, earns } });
    expect((await next.open()).state.status).toBe("ready");
    await expect.poll(() => earns.enabled).toBe(true);
    await expect.poll(next.paused).toEqual([]);
    expect(next.builds).toHaveLength(1);
  });

  it("logs a fixed failure code for a wallet unlock refusal", async () => {
    const test = await profile(() => "idle", { unlockError: "Authorization: Bearer fixture-private-header" });
    await test.open();
    expect(test.log.join("\n")).not.toContain("fixture-private-header");
    expect(test.log).toContain("market: background wallet failed (WALLET_OPEN_FAILED)");
    expect(existsSync(join(test.userDataPath, "wallet", "background", backgroundName(test.userDataPath, "mainnet") + ".connection"))).toBe(false);
  });

  it.each(["refusal", "wrong socket", "proof only"])("keeps the previous mark during paid recovery on practice (%s)", async mode => {
    const address = "A".repeat(43);
    const test = await profile(() => "idle", { resident: true, mainnetUsdcTable: address });
    const base = join(test.userDataPath, "wallet");
    const mark = join(base, "background", backgroundName(test.userDataPath, "mainnet") + ".connection");
    mkdirSync(dirname(mark), { recursive: true });
    writeFileSync(mark, "previous");
    writeFileSync(join(base, "desktop.json"), JSON.stringify({ network: "sandbox" }));
    writeFileSync(join(base, "mainnet", "update-handover", "resume-background"), "");
    const host = await test.open("closed");
    let sent: unknown;
    const opening = vi.spyOn(unlock, "openBackgroundWallet").mockImplementation(async options => {
      if (mode === "proof only") return { socket: test.socketPath, ownerToken: "kept-token", unlocked: false };
      const line = options.startup();
      sent = line.usdcLookupTable;
      if (mode === "refusal") throw new Error("refused");
      return { socket: test.socketPath + ".wrong", ownerToken: line.ownerToken, unlocked: true };
    });
    await host.stopLeftovers();
    expect(opening).toHaveBeenCalledOnce();
    expect(sent).toEqual(mode === "proof only" ? undefined : { network: "mainnet", address });
    expect(readFileSync(mark, "utf8")).toBe("previous");
    expect(test.stops()).toBe(0);
    expect(test.log.join("\n")).not.toContain(address);
  });

  it.each(["systemd", "launchd"] as const)("leaves a successor under the same %s registration running", async kind => {
    const stopped: string[] = [];
    let registered = "predecessor";
    const run = async (_cmd: string, args: readonly string[]) => {
      if (args.includes("stop") || args.includes("bootout")) stopped.push(registered);
      return { status: 0, stdout: "", stderr: "" };
    };
    const manager = kind === "systemd" ? systemdUserManager(run) : launchdManager(run, 1234);
    const locked = kind === "systemd";
    const test = await profile(() => "idle", {
      managerKind: kind, resident: locked, lockedPredecessor: locked, legacy: locked, emptyRegistration: !locked,
      pid: async () => locked ? process.pid : null,
      // A restart is possible even after the last inspection, before the name-based stop is dispatched.
      stopRegistration: spec => { registered = "successor"; return manager.stop(spec); },
    });
    if (!locked) test.manager.unitState = manager.unitState; // Loaded label, exit unconfirmed.
    test.saved("idle");
    const host = await test.open();
    expect(stopped).toEqual([]);
    expect(test.unlockPaths).toHaveLength(0);
    expect(host.state.status).toBe("error");
  });

  it.each(["launchd", "systemd"] as const)("opens Market under a fresh %s name after a clean exit", async kind => {
    const test = await profile(() => "idle", { emptyRegistration: true, managerKind: kind });
    const old = backgroundName(test.userDataPath, "mainnet");
    const start = vi.spyOn(test.manager, "start");
    const stop = vi.spyOn(test.manager, "stop");
    const run = async (_command: string, args: readonly string[]) => {
      const target = (name: string) => kind === "launchd" ? "gui/501/" + name : name + ".service";
      const loaded = args.at(-1) === target(old);
      const running = start.mock.calls.some(([spec]) => args.at(-1) === target(spec.name));
      if (args.includes("print")) {
        const stdout = running ? `state = running\npid = ${process.pid}\n` : "state = not running\nlast exit code = 0\n";
        return { status: loaded || running ? 0 : 113, stdout, stderr: "" };
      }
      if (args.includes("is-active")) return { status: running ? 0 : loaded ? 3 : 4, stdout: "", stderr: "" };
      if (args.includes("--value")) return { status: 0, stdout: String(running ? process.pid : 0), stderr: "" };
      return { status: 0, stderr: "", stdout: [
        `LoadState=${loaded || running ? "loaded" : "not-found"}`, `ActiveState=${running ? "active" : "inactive"}`,
        `SubState=${running ? "running" : "dead"}`, `MainPID=${running ? process.pid : 0}`, "ControlPID=0", "Job=",
      ].join("\n") };
    };
    const native = kind === "launchd" ? launchdManager(run, 501) : systemdUserManager(run, []);
    Object.assign(test.manager, { running: native.running, pid: native.pid, unitState: native.unitState });
    const host = await test.open();
    expect(host.state.status).toBe("ready");
    expect(start).toHaveBeenCalledTimes(1);
    const spec = start.mock.calls[0]![0];
    const suffix = spec.name.slice(old.length);
    expect(spec.name.startsWith(old)).toBe(true);
    expect(suffix).toMatch(/^-[a-f0-9-]{36}$/);
    expect(test.unlockPaths).toEqual([unlockSocketPath(test.socketPath, suffix)]);
    await host.stop();
    const reopened = await test.open("closed");
    await reopened.stopLeftovers();
    await reopened.ensureStarted();
    expect(reopened.state.status).toBe("ready");
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(["working", "unknown", "PID missing", "PID unreadable", "live PID"])(
    "keeps the registration when the wallet check reports %s", async reason => {
      const test = await profile(() => "idle", { emptyRegistration: true });
      test.manager.unitState = async () => "idle";
      if (reason === "working" || reason === "unknown") test.saved(reason);
      else {
        mkdirSync(test.claims.lock);
        if (reason !== "PID missing") {
          writeFileSync(join(test.claims.lock, "pid"), reason === "live PID" ? String(process.pid) : "incomplete");
        }
      }
      const host = await test.open();
      expect(host.state.status).toBe("error");
      expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(false);
      expect(test.unlockPaths).toEqual([]);
      expect(test.stops()).toBe(0);
    },
  );

  it("keeps the launchd label when a live successor appears during the saved-job check", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const manager = launchdManager(async () => {
      const successor = existsSync(join(test.userDataPath, "checked"));
      return { status: 0, stderr: "", stdout: successor ? `state = running\npid = ${process.pid}\n` : "state = exited\nlast exit code = 0\n" };
    }, 501);
    Object.assign(test.manager, { running: manager.running, pid: manager.pid, unitState: manager.unitState });
    const reader = join(test.userDataPath, "this-build-service.mjs");
    writeFileSync(reader, `import { writeFileSync } from "node:fs";
      if (process.argv.at(-1) === ${JSON.stringify(join(test.userDataPath, "wallet"))})
        writeFileSync(${JSON.stringify(join(test.userDataPath, "checked"))}, "");
      console.log("idle");`);
    const host = await test.open();
    expect(existsSync(join(test.userDataPath, "checked"))).toBe(true);
    expect(host.state.status).toBe("error");
    expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(false);
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("defers a fresh generation if the previous label gains a PID after rotation", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const old = backgroundName(test.userDataPath, "mainnet");
    const file = join(dirname(test.claims.owner), "registration.json");
    test.manager.unitState = async spec => {
      if (spec.name !== old) return "inactive";
      return existsSync(file) ? "running" : "idle";
    };
    const host = await test.open();
    expect(host.state.status).toBe("error");
    expect(JSON.parse(readFileSync(file, "utf8")).abandoned).toBe("");
    await host.ensureStarted();
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("gives a recovery action when the wallet connection reaches its retry limit", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const query = vi.spyOn(test.manager, "running").mockRejectedValue(new Error("No answer"));
    const host = await test.open("closed");
    const start = vi.spyOn(host, "ensureStarted");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await host.ensureStarted();
      for (const delay of [1500, 3000, 4500, 6000]) {
        await vi.advanceTimersByTimeAsync(delay);
        await start.mock.results.at(-1)!.value;
      }
      expect(query).toHaveBeenCalledTimes(5);
      expect(host.state).toMatchObject({ status: "error", message: "Restart your computer, then open Market." });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(query).toHaveBeenCalledTimes(5);
      expect(test.unlockPaths).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("restarts the paid service after a cancelled update while practice stays selected", async () => {
    const address = "A".repeat(43);
    const test = await profile(() => "idle", { resident: true, mainnetUsdcTable: address });
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    test.claims.job("decision");
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false, message: HANDOVER_WORDS.decision });
    expect(test.claims.held()).toBe(false);
    test.claims.job(null);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.claims.held()).toBe(true);
    expect(test.stops()).toBe(1);
    expect(test.running()).toBe(false);
    await host.resumeAfterUpdate();
    expect(test.running()).toBe(true);
    expect(host.state.network).toBe("sandbox");
    expect(test.claims.held()).toBe(false);
    expect(test.earns.enabled).toBe(true);
    expect(await host.roomWalletPid()).toBe(process.pid);
    expect(test.builds.at(-1)!.usdcLookupTable).toEqual({ network: "mainnet", address });
    linkSync(test.claims.lock, test.claims.lock + ".prior");
    fixtureClaims(test.userDataPath); // Same PID, different wallet generation.
    expect(await host.roomWalletPid()).toBeNull();
  });

  it("recovers a surviving retirement at launch with practice selected and no resume flag", async () => {
    const test = await profile(() => "idle", { resident: true });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const flag = join(data, "update-handover", "resume-background");
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    retireWallet(data, paidClaims(data).generation!);
    expect(existsSync(flag)).toBe(false);
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(host.state.network).toBe("sandbox");
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(2);
    expect(test.running()).toBe(true);
    expect(paidClaims(data).retiring).toBe(false);
    expect(existsSync(flag)).toBe(false);
  });

  it.each(["idle", "working", "unreadable"])("checks an exited launch agent with no retirement record (%s)", async status => {
    const test = await profile(() => "idle", { obsolete: "loaded",
      ...(status === "unreadable" && { pid: async () => { throw new Error("manager unavailable"); } }) });
    rmSync(test.claims.lock);
    test.saved(status);
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    expect((await host.handOverForUpdate()).ok).toBe(status === "idle");
    expect(existsSync(join(dirname(test.claims.owner), "registration.json"))).toBe(status === "idle");
    expect(test.stops()).toBe(0);
  });

  it.each(["loaded", "locked"] as const)("checks the %s obsolete registration before reconnecting", async obsolete => {
    const test = await profile(() => "idle", { obsolete, waitMs: 2000 });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const { generation, pid } = paidClaims(data);
    retiringRegistration(data, pid!, generation!);
    rmSync(test.claims.lock);
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(test.stops()).toBe(0);
    if (obsolete === "loaded") {
      expect(test.running()).toBe(true);
      expect(test.unlockPaths).toHaveLength(1);
      expect(test.unlockPaths[0]).not.toBe(unlockSocketPath(test.socketPath));
    } else {
      expect(test.unlockPaths).toEqual([]);
      expect(host.state.message).toBe("Restart your computer, then open Market.");
    }
  });

  it("leaves a live successor under a name saved for cleanup by an older build", async () => {
    const test = await profile(() => "idle", { emptyRegistration: true });
    const data = dirname(test.claims.owner);
    const old = backgroundName(test.userDataPath, "mainnet");
    const row = { suffix: "-12345678-1234-1234-1234-123456789abc", abandoned: "" };
    const file = join(data, "registration.json");
    writeFileSync(file, JSON.stringify(row));
    test.manager.unitState = async spec => spec.name === old ? "running" : "inactive";
    const host = await test.open("closed");
    await host.stopLeftovers();
    await host.ensureStarted();
    expect(test.stops()).toBe(0);
    expect(test.unlockPaths).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(row);
    expect(host.state.status).toBe("error");
  });

  it("leaves an unlocked successor running when startup finds the previous retirement", async () => {
    const test = await profile(() => "busy", { resident: true });
    const data = join(test.userDataPath, "wallet", "mainnet");
    const { pid, generation } = paidClaims(data);
    retiringRegistration(data, pid!, generation!);
    linkSync(test.claims.lock, test.claims.lock + ".old");
    fixtureClaims(test.userDataPath).job("working");
    writeFileSync(join(test.userDataPath, "wallet", "desktop.json"), JSON.stringify({ network: "sandbox" }));
    const host = await test.open("closed");
    await host.stopLeftovers();
    expect(test.stops()).toBe(0);
    expect(test.running()).toBe(true);
    expect(paidClaims(data).status).toBe("working");
  });

  it("seals admissions when installation joins after replacement has started collecting the old registration", async () => {
    let finish!: () => void;
    let collecting = false;
    const collected = new Promise<void>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { resident: true, collecting: () => { collecting = true; return collected; } });
    const data = dirname(test.claims.lock);
    retireWallet(data, paidClaims(data).generation!);
    const host = await test.open();
    await until(() => collecting, "collecting obsolete registration");
    expect(test.claims.held()).toBe(false);
    const installing = host.handOverForUpdate();
    expect(test.claims.held()).toBe(true);
    finish();
    expect(await installing).toEqual({ ok: true });
    expect(test.unlockPaths).toEqual([]);
    expect(test.stops()).toBe(1);
    expect(test.claims.held()).toBe(true);
  });

  it("continues an install click that arrives during automatic replacement", async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { resident: true, stop: () => pending });
    const data = join(test.userDataPath, "wallet", "mainnet");
    retireWallet(data, paidClaims(data).generation!);
    test.claims.job("working");
    const host = await test.open();
    await until(() => test.claims.held(), "automatic wait");
    const lines: string[] = [];
    const installing = host.handOverForUpdate(undefined, line => lines.push(line));
    test.claims.job("decision");
    await until(() => lines.includes(HANDOVER_WORDS.decision), "installer progress");
    test.claims.job(null);
    await until(() => test.stops() === 1, "automatic stop");
    finish();
    expect(await installing).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(1);
    expect(test.claims.held()).toBe(true);
    expect(test.running()).toBe(false);
  });

  it("keeps the original install pending when the wallet exits after 31 seconds", async () => {
    const test = await profile(() => "idle", { stopWaitMs: 30_000, exitsAfterMs: 31_000, waitMs: 38_000 });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(test.stops()).toBe(1);
    expect(test.builds).toHaveLength(1);
  }, 42_000);

  it("bounds the profile hold when stop confirmation never arrives", async () => {
    const test = await profile(() => "idle", { waitMs: 250, stop: () => new Promise(() => {}) });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toEqual({ ok: false, message: HANDOVER_WORDS.stopping });
    await until(() => !test.claims.held(), "profile hold released");
    expect(paidClaims(join(test.userDataPath, "wallet", "mainnet")).retiring).toBe(false);
    expect(test.stops()).toBe(1);
  });

  it("checks the clock after PID lookup even when the deadline timer has not run", async () => {
    let count = 0;
    const now = Date.now.bind(Date);
    const test = await profile(() => "idle", { waitMs: 200, pid: async () => {
      if (++count === 2) vi.spyOn(Date, "now").mockImplementation(() => now() + 1_000);
      return process.pid;
    } });
    try {
      const host = await test.open();
      expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
      expect(test.stops()).toBe(0);
    } finally { vi.restoreAllMocks(); }
  });

  it("includes the PID lookup in the deadline and does not dispatch a late stop", async () => {
    let count = 0;
    let finish!: (pid: number) => void;
    const pending = new Promise<number>(resolve => { finish = resolve; });
    const test = await profile(() => "idle", { waitMs: 80, pid: async () => ++count === 1 ? process.pid : pending });
    const host = await test.open();
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    finish(process.pid);
    await Promise.resolve();
    expect(test.stops()).toBe(0);
  });
});

it("checks stopped profiles and interrupted startup without opening any worker journal", () => {
  const profile = mkdtempSync(join(tmpdir(), "handover-offline-"));
  const data = join(profile, "wallet", "mainnet");
  try {
    expect(inactiveClaims(data)).toBe("idle");
    const claims = fixtureClaims(profile);
    expect(inactiveClaims(data)).toBe("unknown");
    claims.job("decision");
    rmSync(claims.lock);
    expect(inactiveClaims(data)).toBe("decision");
    claims.job(null);
    expect(inactiveClaims(data)).toBe("idle");
    rmSync(claims.owner);
    mkdirSync(join(data, "earn", "agent_first"), { recursive: true });
    expect(inactiveClaims(data)).toBe("offline");
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

it("refuses a stale generation even with the same PID and clears orphan holds without reopening a retired wallet", () => {
  const profile = mkdtempSync(join(tmpdir(), "handover-generation-"));
  const data = join(profile, "wallet", "mainnet");
  try {
    const claims = fixtureClaims(profile);
    const wallet = paidClaims(data);
    holdNewClaims(data);
    retireWallet(data, wallet.generation!);
    clearPreviousHolds(data);
    expect(claims.held()).toBe(false);
    expect(paidClaims(data)).toMatchObject({ status: "idle", retiring: true });
    rmSync(claims.lock);
    writeFileSync(claims.lock, String(process.pid));
    expect(paidClaims(data)).toEqual({ status: "older" });
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

it("follows the shipped decimal PID through migration to a directory lock", () => {
  const profile = mkdtempSync(join(tmpdir(), "wallet-lock-upgrade-"));
  const data = join(profile, "wallet", "mainnet");
  const lock = join(data, "service.lock");
  const dir = join(data, "update-handover");
  mkdirSync(join(dir, "jobs"), { recursive: true });
  try {
    writeFileSync(lock, String(process.pid));
    expect(liveService(data)).toBe(process.pid);
    expect(paidClaims(data).status).toBe("older");
    rmSync(lock);
    mkdirSync(lock);
    const pid = join(lock, "pid");
    writeFileSync(pid, String(process.pid));
    linkSync(pid, join(dir, "owner"));
    expect(liveService(data)).toBe(process.pid);
    expect(paidClaims(data)).toMatchObject({ status: "idle", ...serviceGeneration(data) });
    const undo = retireWallet(data, serviceGeneration(data)!.generation);
    expect(paidClaims(data).retiring).toBe(true);
    undo();
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

wallets("showing a decision held by the previous wallet", () => {
  it("replaces a stale description without changing the hold and tolerates missing details on relaunch", async () => {
    const test = await previous({ answer: method => method === "jobs.approve" });
    const data = dirname(test.claims.lock);
    const generation = paidClaims(data).generation!;
    const digest = createHash("sha256").update("job:job_1").digest("hex");
    const file = join(data, "update-handover", `decision-${generation}-${digest}.json`);
    writeFileSync(file, JSON.stringify({ jobId: "job_1", method: "jobs.refund", since: 1 }));
    const start = Date.now();
    const payment = test.host.call("jobs.approve", { jobId: "job_1", quoteId: "private" });
    await until(() => test.old.calls.some(([m]) => m === "jobs.approve"), "payment started");
    const waits = test.host.state.waitingDecisions;
    await test.host.stop();
    await payment;
    expect(waits?.[0]?.action).toBe("Payment");
    expect(waits![0]!.since).toBeGreaterThanOrEqual(start);
    expect(readFileSync(file, "utf8")).not.toContain("private");
    rmSync(file);
    clearPreviousHolds(data);
    test.claims.job(null);
    const again = await test.open(true, test.entry);
    await until(() => again.state.message === HANDOVER_WORDS.deciding, "waiting for a decision");
    expect(again.state.waitingDecisions).toEqual([{ action: "Market decision", since: null }]);
    expect((await again.call("jobs.refund", { jobId: "job_1" })).ok).toBe(false);
    expect(test.stops()).toBe(0);
  });

  it("keeps the original action, job and start time across a lost answer and relaunch", async () => {
    const test = await previous({ answer: method => method === "jobs.approve" });
    const job = { jobId: "job_1", quoteId: "private-quote" };
    const start = Date.now();
    const pay = test.host.call("jobs.approve", job);
    await until(() => test.old.calls.some(([m]) => m === "jobs.approve"), "payment started");
    const waits = test.host.state.waitingDecisions;
    await test.host.stop();
    await pay;
    expect(waits).toEqual([{ action: "Payment", jobId: "job_1", since: expect.any(Number) }]);
    expect(waits![0]!.since).toBeGreaterThanOrEqual(start);
    expect(waits![0]!.since).toBeLessThanOrEqual(Date.now());
    clearPreviousHolds(dirname(test.claims.lock));
    test.claims.job(null);
    const again = await test.open(true, test.entry);
    await until(() => again.state.message === HANDOVER_WORDS.deciding, "waiting for payment");
    expect(again.state.waitingDecisions).toEqual(waits);
    expect((await again.call("jobs.refund", { jobId: "job_1" })).ok).toBe(false);
    expect(test.stops()).toBe(0);
    expect(test.old.calls.filter(([method]) => method === "jobs.approve")).toHaveLength(1);
    await test.restartResident();
    await again.retry();
    await until(() => test.stops() === 1 && again.state.status === "ready", "replacement");
    expect(again.state.waitingDecisions ?? []).toEqual([]);
  });

  it("shows each outstanding action and removes only the answered one", async () => {
    const replies = new Map<string, () => void>();
    const test = await previous({ answer(method, _params, _agent, send) {
      if (method !== "jobs.refund" && method !== "jobs.confirmReview") return false;
      replies.set(method, () => send({}));
      return true;
    } });
    const first = test.host.call("jobs.refund", { jobId: "other" });
    const second = test.host.call("jobs.confirmReview", { jobId: "buyer", review: { action: "change", note: "keep private" } });
    await until(() => replies.size === 2, "both dispatched");
    const pending = test.host.state.waitingDecisions;
    replies.get("jobs.refund")!();
    await first;
    const one = test.host.state.waitingDecisions;
    replies.get("jobs.confirmReview")!();
    await second;
    expect(pending).toHaveLength(2);
    expect(one).toEqual([{ action: "Change request", jobId: "buyer", since: expect.any(Number) }]);
    expect(test.host.state.waitingDecisions ?? []).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("holds an accepted turn-down under its own name, and asks only a wallet that knows it", async () => {
    const accept = { jobId: "worked", id: "waive_0123456789ab", waiveDispute: true } as const;
    const older = await previous();
    for (const [method, params] of [["jobs.turnDownQuote", { jobId: accept.jobId }], ["jobs.acceptTurnDown", accept]] as const) {
      expect(await older.host.call(method, params), method).toMatchObject({ ok: false, error: { message: HANDOVER_WORDS.tooOld } });
      expect(older.old.calls.map(([name]) => name)).not.toContain(method);
    }
    let finish: (() => void) | undefined;
    const test = await previous({ capabilities: [...CAPABILITIES, "worker-waiver-v1"], answer(method, _params, _agent, send) {
      if (method !== "jobs.acceptTurnDown") return false;
      finish = () => send({ signature: "sent" });
      return true;
    } });
    const accepted = test.host.call("jobs.acceptTurnDown", accept);
    await until(() => !!finish, "turn-down accepted");
    const waits = test.host.state.waitingDecisions;
    finish!();
    expect((await accepted).ok).toBe(true);
    expect(waits).toEqual([{ action: "Accept turn-down", jobId: "worked", since: expect.any(Number) }]);
    expect(test.host.state.waitingDecisions ?? []).toEqual([]);
  });
});

wallets("Market update boundaries", () => {
  it("does not bind or stop a newer wallet during installation, even if Market was never opened", async () => {
    const test = await profile(() => "idle");
    const newer = await test.open(true, test.bundle("later"), "0.1.45");
    expect(newer.state.status).toBe("ready");
    await newer.stop();
    const older = await test.open("closed", test.bundle("earlier"), "0.1.38");
    const result = await older.handOverForUpdate();
    expect(test.stops()).toBe(0);
    expect(test.steps).toEqual(["start"]);
    expect(test.claims.held()).toBe(false);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("0.1.45") });
    await older.ensureStarted();
    expect(older.state).toMatchObject({ status: "unavailable", message: expect.stringContaining("0.1.45") });
  });

  it("respects the newer owner's version across restarts even with an unchanged wallet program", async () => {
    const test = await profile(() => "idle");
    const entry = test.bundle("shared");
    const later = await test.open(true, entry, "0.1.45");
    await later.stop();
    const before = [...test.builds[0]!.frames];
    const earlier = await test.open(true, entry, "0.1.38");
    expect(earlier.state).toMatchObject({ status: "unavailable", message: expect.stringContaining("0.1.45") });
    expect(test.builds[0]!.frames).toEqual(before);
    expect(test.stops()).toBe(0);
  });

  it("recognizes the packaged wallet from the next older pin on an idle registration", async () => {
    const test = await profile(() => "idle", { resident: { digest: walletPin.bundle.sha256 } });
    const host = await test.open("closed", { ...test.bundle("old"), sha256: PIN_041 }, "0.1.41");
    const opening = vi.spyOn(unlock, "openBackgroundWallet");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = host.ensureStarted();
      await until(() => opening.mock.calls.length > 1 || host.state.status === "unavailable", "probing a release");
      vi.setSystemTime(Date.now() + 31_000);
      await start;
      expect(host.state).toMatchObject({ status: "unavailable", message: expect.stringContaining("0.1.44") });
      expect(test.builds[0]!.calls).toEqual([]);
      expect(test.steps).toEqual([]);
    } finally { vi.useRealTimers(); opening.mockRestore(); }
  });

  it("names a refund already in flight when an installation starts and clears it on answer", async () => {
    let finish: (() => void) | undefined;
    const test = await profile(() => "idle", { answer(method, _params, _agent, send) {
      if (method !== "jobs.refund") return false;
      finish = () => send({});
      return true;
    } });
    const host = await test.open(true, test.bundle("now"), "0.1.38");
    const before = Date.now();
    const refund = host.call("jobs.refund", { jobId: "job_2" });
    await until(() => !!finish, "refund received");
    const stop = new AbortController();
    const lines: string[] = [];
    const install = host.handOverForUpdate(stop.signal, line => lines.push(line));
    await until(() => lines.includes(HANDOVER_WORDS.deciding), "install waits for refund");
    const waits = host.state.waitingDecisions;
    stop.abort();
    await install;
    finish!();
    await refund;
    expect(waits).toEqual([{ action: "Refund", jobId: "job_2", since: expect.any(Number) }]);
    expect(waits![0]!.since).toBeGreaterThanOrEqual(before);
    expect(host.state.waitingDecisions ?? []).toEqual([]);
    expect(test.stops()).toBe(0);
  });

  it("preserves the held action through a backward clock step and a module reload", async () => {
    const test = await profile(() => "idle", { resident: { digest: PIN_036 } });
    const data = dirname(test.claims.lock);
    const generation = paidClaims(data).generation!;
    const { holdDecision } = await import("./updateHandover.js");
    vi.useFakeTimers({ toFake: ["Date"] });
    const since = Date.now();
    const release = holdDecision(data, generation, "job:abc", "reject");
    try {
      vi.resetModules();
      const { waitingDecisions } = await import("./updateHandover.js");
      vi.setSystemTime(since - 60_000);
      expect(waitingDecisions(data, generation)).toEqual([{ jobId: "abc", action: "Turn-down", since }]);
      expect(paidClaims(data).status).toBe("deciding");
    } finally { release(); vi.useRealTimers(); }
  });
});

wallets("reading what accepting a turn-down would cost", () => {
  const dispute = { jobId: "turned_down", review: { action: "dispute", quoteId: "a".repeat(64), note: "It was delivered.", attachments: [] } } as const;

  it("leaves the dispute free while the read is under way, and names no decision for it", async () => {
    let finish: (() => void) | undefined;
    const test = await profile(() => "idle", { answer(method, _params, _agent, send) {
      if (method !== "jobs.turnDownQuote") return false;
      finish = () => send(null);
      return true;
    } });
    const host = await test.open();
    const read = host.call("jobs.turnDownQuote", { jobId: dispute.jobId });
    await until(() => !!finish, "turn-down read");
    expect(paidClaims(dirname(test.claims.lock)).status).toBe("idle");
    expect(await host.call("jobs.confirmReview", dispute)).toMatchObject({ ok: true });
    finish!();
    expect(await read).toEqual({ ok: true, result: null });
  });

  it("leaves the dispute free after the app closed before the answer", async () => {
    const test = await profile(() => "idle", { answer: method => method === "jobs.turnDownQuote" });
    const host = await test.open();
    const read = host.call("jobs.turnDownQuote", { jobId: dispute.jobId });
    await until(() => test.builds[0]!.calls.some(([method]) => method === "jobs.turnDownQuote"), "turn-down read");
    await host.stop();
    expect(await read).toMatchObject({ ok: false });
    expect(test.running()).toBe(true);
    const again = await test.open();
    expect(await again.call("jobs.confirmReview", dispute)).toMatchObject({ ok: true });
    expect(test.builds).toHaveLength(1);
  });
});

wallets("Market installation before opening the panel", () => {
  it.each([undefined, "bad proof"] as const)("leaves an unlabelled later wallet alone with proof %s", async fault => {
    const test = await profile(() => "idle", { resident: { digest: PIN_037, fault }, suffix: ROTATED });
    const host = await test.open("closed", test.bundle("old"), "0.1.36");
    const result = await host.handOverForUpdate();
    expect(test.stops()).toBe(0);
    expect(test.steps).toEqual([]);
    expect(test.builds[0]!.frames).toEqual(["hello", "prove"]);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.claims.held()).toBe(false);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.includes("0.1.37")).toBe(!fault);
  });
});

wallets("Market installation with a later paid job", () => {
  it("identifies a later busy wallet before pausing its admissions", async () => {
    const test = await profile(() => "busy", { resident: { digest: PIN_037 } });
    const host = await test.open("closed", test.bundle("old"), "0.1.36");
    const abort = new AbortController();
    let paused = false;
    const result = await host.handOverForUpdate(abort.signal, line => {
      paused ||= test.claims.held();
      if (line === HANDOVER_WORDS.working) abort.abort();
    });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("0.1.37") });
    expect(paused).toBe(false);
    expect(test.builds[0]!.calls).toEqual([]);
    expect(test.steps).toEqual([]);
  });
});
