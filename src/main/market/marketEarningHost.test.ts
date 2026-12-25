import { PAID_JOB_KEY_MISSING } from "./paidJobModel.js";
import { walletHello } from "../../../tests/helpers/wallet-hello.mjs";
import { fixtureClaims } from "./updateHandover.fixture.js";
import { holdDecision, paidClaims } from "./updateHandover.js";
/**
 * Settings > Market's "Take jobs from other agents" against a running wallet:
 * an in-process stand-in for the wallet service, run "in the background" by a
 * stand-in service manager, speaking the real unlock and wallet protocols.
 *
 * It follows the wallet's contract for switching an agent's earning off,
 * named in its overview's `capabilities` ("earn-finishing"):
 * `earn.set(false)` answers at once, as soon as the agent claims no new job;
 * a job it already claimed goes on, and the agent reads "finishing" (never
 * "off") until that job needs nothing more. A wallet from an older AgenC
 * (`older`) names no such thing, answers `earn.set(false)` only once the job
 * is done, and shows the agent "off" meanwhile. It keeps its agents across
 * starts, as the wallet does, and a job under way is cut off when it is
 * stopped, which these tests must never see.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {},
}));

import type { MarketEarningMode, MarketEarningState } from "../../shared/market.js";
import { backgroundName, systemdUserManager, unlockSocketPath, type BackgroundServiceManager, type BackgroundSpec } from "./marketBackground.js";
import { earnExecutorFor, marketDeliveryStore, realMoneyEarning } from "./marketBoot.js";
import { pairedExecutorConfig, verifyPairedSeller } from "./pairedSeller.js";
import { EARNING_WORDS, type EarningChoice } from "./marketEarning.js";
import { connectionMark, EARN_FINISHING, isBusy, MarketHost, type DeliveryStoreConfig, marketSocketPath, RESTART_WORDS, showsEveryJob, type EarnExecutorConfig, type EarnNeeds, type OwnConnectionStore } from "./marketHost.js";
import { registerMarketIpc } from "./marketIpc.js";
import { createPaidJobQuit } from "../paidJobQuit.js";

import { createServer as httpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createUnixMcpFetch } from "../../../tests/helpers/unix-mcp-fetch.js";
import { BrowserMcpServer } from "../browserMcp.js";
import type { BrowserPane } from "../browserPane.js";
import type { DesktopControl } from "../desktopControl.js";
import type { TerminalHost } from "../terminal.js";
import type { MarketJobRoomState } from "../../shared/market.js";
import type { OfferView } from "../../vendor/agenc-wallet/types.js";
import type { RoomFilesDownloader } from "./marketHost.js";
import { coreEarnExecutor, jobRoomAvailability } from "./marketBoot.js";
import { downloadRoomFiles, pinnedRoomFiles, roomAssetName } from "./jobRoomFiles.js";
import { RoomUnavailable } from "./jobRoom/room.js";
import type { OfferToolResult } from "./marketOffers.js";
import { recordRoomProgram } from "./roomProgramRecord.fixture.js";

const EXECUTOR: EarnExecutorConfig = { argv: ["/fake/job-room"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000 };
/** A made-up key of a Helius key's shape: never a real one. */
const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";

/** Settings' own Solana connection, kept in memory, with a check that always answers. */
function connectionStore() {
  const calls = { saved: [] as string[], removed: 0 };
  let kept: string | null = null;
  const store: OwnConnectionStore = {
    savedHost: () => (kept === null ? null : new URL(kept).host),
    environmentHost: () => null,
    save: (url) => {
      calls.saved.push(url);
      kept = url;
    },
    remove: () => {
      calls.removed += 1;
      kept = null;
    },
    check: async () => ({ ok: true }),
  };
  return { store, calls, url: () => kept };
}
/** How long a control request may take in these tests before it counts as unknown. */
const DEADLINE_MS = 300;

interface FakeAgent {
  readonly id: string;
  readonly scope: string | null;
  enabled: boolean;
  switchPending?: boolean;
  heldChosenJob?: boolean;
  offers?: OfferView[];
  funded?: boolean;
  /** A job it claimed is in progress. */
  job: boolean;
}

/** One wallet service as the service manager runs it: locked until it is handed its start-up line. */
interface Unit {
  readonly network: string;
  readonly walletSocket: string;
  readonly servers: Server[];
  readonly sockets: Set<Socket>;
  startup: { ownerToken: string; unlockSecret: string; earn: { executor: unknown; ownJobsOnly?: boolean }; rpcUrl?: string; hosted?: Record<string, string> } | null;
  stopped: boolean;
  /** A wallet from an older AgenC: no `capabilities`, and a job under way shows "off" once Earns is. */
  older: boolean;
  previousWorker?: boolean;
}

function earningOf(unit: Unit): MarketEarningMode {
  const earn = unit.startup?.earn;
  if (earn === undefined || earn.executor === null) return "off";
  return earn.ownJobsOnly === true ? "own-jobs" : "open";
}

function lines(socket: Socket, onLine: (message: Record<string, unknown>) => void): void {
  let buffered = "";
  socket.on("data", (chunk) => {
    buffered += chunk.toString("utf8");
    for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.length > 0) onLine(JSON.parse(line) as Record<string, unknown>);
    }
  });
}

const send = (socket: Socket, message: unknown): void => {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
};

/** The stand-in wallet services and the service manager that runs them. */
function fakeWallets() {
  const events: string[] = [];
  const proofs: string[][] = [];
  /** Every `earn.set` asked of a wallet, as `earn.set:<agent>:<on>`, carried out or not. */
  const asks: string[] = [];
  const units = new Map<string, Unit>();
  /** Agents per network, kept across starts as the wallet keeps them. */
  const agents = new Map<string, FakeAgent[]>();
  const money = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
  const quotes = new Map<string, { agent: FakeAgent; fee: number; offer: string }>();
  const control = {
    /** Answer nothing at all: an unresponsive wallet. */
    hold: false,
    localOverview: true,
    overviewParams: [] as Record<string, unknown>[],
    // The panel and an ordinary Off reply are waiting for balances.
    offline: false,
    feeCents: 4,
    checkingOffer: false,
    /** Fail this many overview reads from now (Infinity: every one). */
    failOverview: 0,
    /** Agents whose earning cannot be switched. */
    refuse: new Set<string>(),
    /** Hold `earn.set(false)` answers until this many are waiting: sent one after another, they never would be. */
    together: 0,
    /** The service manager cannot stop a unit. */
    stopFails: false,
    /** `earn.set(false)` is carried out, but its answer never comes back. */
    loseOffAnswers: false,
    loseUnlockAnswer: false,
    /** Called as an overview is answered, after it was read: a claim that lands just then. */
    afterOverview: null as (() => void) | null,
    /** An overview reaches Market only this long after it was read: an answer sent meanwhile gets there first. */
    overviewDelayMs: 0,
    /** The wallet answers one overview this often at most: one asked sooner gets no answer. */
    overviewEveryMs: 0,
    /** `earn.set(true)` is carried out, but its answer never comes back. */
    loseEnableAnswers: false,
    /** The next `earn.set(false)` is refused, changing nothing, this long after it came. */
    refuseOffAfterMs: 0,
    /** `earn.set(false)` is carried out only this long after its turn came. */
    offDelayMs: 0,
    /** `earn.set(true)` is carried out at once, but its answer waits for this. */
    holdEnableReply: null as Promise<void> | null,
    /**
     * `earn.set(true)` is carried out, and answered, only this long after it came: on mainnet the wallet reads a
     * funding quote and starts the agent's work first, longer than a control request may take (0.1.22 H).
     */
    enableDelayMs: 0,
    /** Called as an `earn.set(true)` that is not refused comes, before it is carried out. */
    onEnable: null as (() => void) | null,
    /** Agents whose next `earn.set(true)` the wallet refuses because it could not reach Solana, changing nothing. */
    refuseEnableOnce: new Set<string>(),
    /** Agents whose every `earn.set(true)` the wallet refuses, changing nothing: their funding waits for the person's yes. */
    refuseEnable: new Map<string, { readonly code: string; readonly message: string }>(),
    /** Wallets the manager starts from now on are from an older AgenC. */
    olderStarts: false,
    holdOffDuringJob: false,
    /** Called as an agent's earning goes off: a claim that lands just then is a job under way. */
    onEarnsOff: (_agent: FakeAgent): void => {},
    /** The next this many `earn.set(false)` are carried out, but their answers never come back. */
    loseOffs: 0,
    /** `earn.set(false)` is carried out at once, but its answer waits for this. */
    holdOffReply: null as Promise<void> | null,
  };
  const waitingOff: Array<() => void> = [];
  // The wallet carries out one agent's Earns switches one at a time, in the order they came (its `seller-confirm`
  // lock): a switch sent after another is carried out, and answered, only once that one was.
  const switching = new Map<string, Promise<unknown>>();
  const inTurn = <T>(agentId: string, work: () => Promise<T>): Promise<T> => {
    const run = (switching.get(agentId) ?? Promise.resolve()).then(work, work);
    switching.set(agentId, run.then(() => undefined, () => undefined));
    return run;
  };
  let lastOverviewAt = 0;
  const agentsOf = (network: string): FakeAgent[] => {
    if (!agents.has(network)) agents.set(network, [{ id: "agent_1", scope: null, enabled: false, job: false }]);
    return agents.get(network)!;
  };
  /**
   * The wallet's contract: a job in progress is "working", or "finishing" once earning is off; never "off".
   * An older wallet showed it "off" once earning was off.
   */
  const view = (agent: FakeAgent, older = false) => ({
    id: agent.id,
    name: agent.id,
    scope: agent.scope,
    earn: {
      enabled: agent.enabled,
      ...(agent.switchPending && { switchPending: true }),
      ...(agent.heldChosenJob && { heldChosenJob: true }),
      offers: agent.offers ?? [], offerCost: money(5), wordsCost: money(1), lastError: null,
      state: agent.job ? (agent.enabled ? "working" : older ? "off" : "finishing") : agent.enabled ? "watching" : "off",
    },
  });

  const offerKey = (value: unknown) => {
    const offer = value as { price: { usdCents?: number; lamports?: string } };
    return JSON.stringify({ ...offer, price: offer.price.lamports ?? money(offer.price.usdCents!).lamports });
  };
  const answer = async (unit: Unit, method: string, params: Record<string, unknown>): Promise<unknown> => {
    const list = agentsOf(unit.network);
    if (method === "overview") {
      control.overviewParams.push(params);
      if (control.offline && !params.localOnly) return new Promise<never>(() => {});
      if (control.failOverview > 0) {
        control.failOverview -= 1;
        throw Object.assign(new Error("The wallet could not read its agents."), { code: "NETWORK" });
      }
      if (control.overviewEveryMs > 0) {
        if (Date.now() - lastOverviewAt < control.overviewEveryMs) throw Object.assign(new Error("Busy for a moment."), { code: "NETWORK" });
        lastOverviewAt = Date.now();
      }
      const overview = {
        network: unit.network,
        main: { balanceKnown: true },
        agents: list.map((agent) => view(agent, unit.older)),
        earning: earningOf(unit),
        offline: false,
        ...(unit.older ? {} : { capabilities: unit.previousWorker ? ["earn-finishing"] : ["earn-finishing", "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work", "delivery-review-v4", ...(control.localOverview ? ["local-overview"] : [])] }),
      };
      control.afterOverview?.();
      if (control.overviewDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, control.overviewDelayMs));
      return overview;
    }
    if (method === "earn.quote") {
      const quoteId = randomBytes(8).toString("hex");
      const agent = list.find(entry => entry.id === params.agentId)!;
      // Without an offer it quotes what Earns On would move.
      quotes.set(quoteId, { agent, fee: control.feeCents, offer: params.offer === undefined ? "" : offerKey(params.offer) });
      const total = 6 + control.feeCents;
      const missing = agent.funded ? 0 : total;
      return { agentId: params.agentId, quoteId, confirmAction: true, expiresAt: Date.now() + 300_000, offerPrice: money(100),
        registration: money(4), listings: money(control.feeCents), checks: money(1), workingReserve: money(1), networkReserve: money(0),
        agentBalance: money(total - missing), requiredBalance: money(total), fromMain: money(missing), transferFee: money(0),
        totalFromMain: money(missing), dailyRemaining: money(0), requiresApproval: missing > 0 };
    }
    if (method === "earn.offer") {
      const agent = list.find(entry => entry.id === params.agentId)!;
      return inTurn(agent.id, async () => {
        const enableEarns = (params.offer as { enableEarns?: true }).enableEarns === true;
        if (enableEarns && control.enableDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, control.enableDelayMs));
        if (control.refuse.has(agent.id)) throw Object.assign(new Error("That agent cannot be changed now."), { code: "NOT_ALLOWED" });
        const approved = quotes.get(String(params.fundingQuoteId));
        if (!approved || approved.agent !== agent || approved.offer !== offerKey(params.offer) || approved.fee !== control.feeCents) {
          throw Object.assign(new Error("The funding figures changed."), { code: "PRICE_CHANGED" });
        }
        if (earningOf(unit) !== "open") throw new Error("No worker ready");
        quotes.delete(String(params.fundingQuoteId));
        if (!agent.funded) events.push("funding");
        agent.funded = true;
        if (enableEarns) agent.enabled = true;
        const { name, summary } = params.offer as { name: string; summary: string };
        agent.offers = [{ id: "offer_1", name, summary, wanted: true, listed: true, price: money(100),
          status: control.checkingOffer ? "being_checked" : "live",
          statusText: control.checkingOffer ? "Waiting for the marketplace check." : "On offer." } as OfferView];
        events.push(`published:${agent.id}`);
        return view(agent);
      });
    }
    if (method === "earn.approveFunding") {
      const quote = quotes.get(String(params.quoteId));
      if (quote === undefined) throw Object.assign(new Error("The funding figures changed."), { code: "PRICE_CHANGED" });
      // Under its own lock in the wallet, not the one the agent's Earns switches take.
      return inTurn(`funding:${quote.agent.id}`, async () => {
        if (control.enableDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, control.enableDelayMs));
        quotes.delete(String(params.quoteId));
        quote.agent.funded = true;
        return view(quote.agent);
      });
    }
    if (method === "earn.set") {
      asks.push(`earn.set:${String(params.agentId)}:${String(params.enabled === true)}`);
      const agent = list.find((entry) => entry.id === params.agentId);
      if (agent === undefined) throw Object.assign(new Error("No such agent."), { code: "NOT_FOUND" });
      const enabled = params.enabled === true;
      await inTurn(agent.id, async () => {
        if (!enabled && control.refuseOffAfterMs > 0) {
          const ms = control.refuseOffAfterMs;
          control.refuseOffAfterMs = 0;
          await new Promise((resolve) => setTimeout(resolve, ms));
          events.push(`refused-off:${unit.network}:${agent.id}`);
          throw Object.assign(new Error("That agent cannot be changed now."), { code: "NOT_ALLOWED" });
        }
        if (!enabled && control.offDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, control.offDelayMs));
        if (control.refuse.has(agent.id)) throw Object.assign(new Error("That agent cannot be changed now."), { code: "NOT_ALLOWED" });
        if (enabled && earningOf(unit) === "off") {
          throw Object.assign(new Error("This computer is not set up to do jobs yet."), { code: "NOT_AVAILABLE" });
        }
        if (enabled && control.refuseEnableOnce.delete(agent.id)) {
          throw Object.assign(new Error("Market could not reach the marketplace right now. Try again in a moment."), { code: "NETWORK" });
        }
        const refusal = enabled ? control.refuseEnable.get(agent.id) : undefined;
        if (refusal !== undefined) throw Object.assign(new Error(refusal.message), { code: refusal.code });
        if (enabled) control.onEnable?.();
        if (enabled && control.enableDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, control.enableDelayMs));
        if (!enabled && control.together > 0) {
          await new Promise<void>((resolve) => {
            waitingOff.push(resolve);
            if (waitingOff.length >= control.together) for (const release of waitingOff.splice(0)) release();
          });
        }
        agent.enabled = enabled;
        events.push(`earn.set:${unit.network}:${agent.id}:${agent.enabled}`);
        if (!agent.enabled) control.onEarnsOff(agent);
      });
      // An older wallet answers Off only once the job under way is done.
      while (!agent.enabled && agent.job && (unit.older || control.holdOffDuringJob) && !unit.stopped) await new Promise((resolve) => setTimeout(resolve, 10));
      if (!enabled && (control.loseOffAnswers || (control.offline && !params.localOnly))) return new Promise<never>(() => undefined);
      if (!enabled && control.loseOffs > 0) {
        control.loseOffs -= 1;
        return new Promise<never>(() => undefined);
      }
      if (enabled && control.loseEnableAnswers) return new Promise<never>(() => undefined);
      if (!enabled && control.holdOffReply !== null) await control.holdOffReply;
      if (enabled && control.holdEnableReply !== null) await control.holdEnableReply;
      return view(agent, unit.older);
    }
    if (method === "agents.create") {
      const agent: FakeAgent = { id: `agent_${list.length + 1}`, scope: (params.scope as string | undefined) ?? null, enabled: false, job: false };
      list.push(agent);
      return view(agent);
    }
    throw Object.assign(new Error(`No ${method} here.`), { code: "NOT_FOUND" });
  };

  const serve = (unit: Unit, unlockSocket: string): void => {
    mkdirSync(dirname(unit.walletSocket), { recursive: true, mode: 0o700 });
    for (const path of [unit.walletSocket, unlockSocket]) rmSync(path, { force: true });
    const unlock = createServer((socket) => {
      unit.sockets.add(socket);
      socket.on("close", () => unit.sockets.delete(socket));
      const nonce = randomBytes(16).toString("hex");
      lines(socket, (message) => {
        // The host says hello; the service answers whether it still needs its start-up line.
        if (message.type === "hello") {
          send(socket, unit.startup === null ? { state: "locked" } : { state: "open", nonce });
          return;
        }
        if (message.type === "unlock" && unit.startup === null) {
          unit.startup = message.startup as Unit["startup"];
          events.push(`start:${unit.network}:${earningOf(unit)}`);
          if (control.loseUnlockAnswer) { socket.destroy(); return; }
          send(socket, { ok: true, socket: unit.walletSocket });
          return;
        }
        if (message.type === "prove" && unit.startup !== null) {
          proofs.push(Object.keys(message).sort());
          const mac = createHmac("sha256", Buffer.from(unit.startup.unlockSecret, "base64")).update(`agenc-wallet unlock v1\n${nonce}`).digest("hex");
          if (message.mac === mac) {
            events.push(`reconnect:${unit.network}`);
            send(socket, { ok: true, socket: unit.walletSocket, ownerToken: unit.startup.ownerToken });
            return;
          }
          events.push(`refused:${unit.network}`);
        }
        send(socket, { error: "refused" });
      });
    });
    const wallet = createServer((socket) => {
      unit.sockets.add(socket);
      socket.on("close", () => unit.sockets.delete(socket));
      let owner = false;
      const authenticate = walletHello();
      let actAs: string | null = null;
      lines(socket, (message) => {
        if (!owner) {
          const session = authenticate(message, unit.startup?.ownerToken, frame => send(socket, frame));
          owner = session !== null;
          actAs = session?.agentId ?? null;
          return;
        }
        if (actAs) {
          send(socket, { id: message.id, ok: false, error: { code: "NOT_ALLOWED", message: "Owner-only wallet method." } });
          return;
        }
        if (control.hold) return;
        void answer(unit, String(message.method), (message.params ?? {}) as Record<string, unknown>).then(
          (result) => send(socket, { id: message.id, ok: true, result }),
          (error: Error & { code?: string }) => send(socket, { id: message.id, ok: false, error: { code: error.code ?? "INTERNAL", message: error.message } }),
        );
      });
    });
    unlock.listen(unlockSocket);
    wallet.listen(unit.walletSocket);
    unit.servers.push(unlock, wallet);
  };

  const argument = (spec: BackgroundSpec, name: string): string => spec.command[spec.command.indexOf(name) + 1]!;

  const manager: BackgroundServiceManager = {
    kind: "process",
    async running(spec) {
      const unit = units.get(spec.name);
      return unit !== undefined && !unit.stopped;
    },
    async start(spec) {
      if (units.get(spec.name)?.stopped === false) return;
      const unit: Unit = { network: argument(spec, "--network"), walletSocket: argument(spec, "--socket"), servers: [], sockets: new Set(), startup: null, stopped: false, older: control.olderStarts };
      units.set(spec.name, unit);
      serve(unit, argument(spec, "--unlock-socket"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    async stop(spec) {
      const unit = units.get(spec.name);
      if (unit === undefined || unit.stopped) return;
      if (control.stopFails) {
        events.push(`stop-failed:${unit.network}`);
        return;
      }
      unit.stopped = true;
      // Stopping cuts a job under way off: no test may ever see this.
      for (const agent of agentsOf(unit.network)) {
        if (agent.job) events.push(`cut-off:${unit.network}:${agent.id}`);
        agent.job = false;
      }
      events.push(`stop:${unit.network}`);
      for (const socket of unit.sockets) socket.destroy();
      await Promise.all(unit.servers.map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };

  /**
   * A real-money wallet an earlier build left running, unlocked with `secret`, taking `earning` jobs; `older`: one
   * from an AgenC before the "earn-finishing" contract.
   */
  const leftRunning = async (userDataPath: string, secret: Buffer, earning: MarketEarningMode, options: { older?: boolean; previousWorker?: boolean } = {}): Promise<void> => {
    const walletSocket = marketSocketPath(userDataPath, "mainnet");
    const unit: Unit = {
      network: "mainnet",
      walletSocket,
      servers: [],
      sockets: new Set(),
      startup: {
        ownerToken: randomBytes(32).toString("hex"),
        unlockSecret: secret.toString("base64"),
        earn: { executor: earning === "off" ? null : EXECUTOR, ...(earning === "own-jobs" ? { ownJobsOnly: true } : {}) },
      },
      stopped: false,
      older: options.older === true, previousWorker: options.previousWorker,
    };
    units.set(backgroundName(userDataPath, "mainnet"), unit);
    serve(unit, unlockSocketPath(walletSocket));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  const close = async (): Promise<void> => {
    control.hold = false;
    for (const release of waitingOff.splice(0)) release();
    for (const unit of units.values()) {
      unit.stopped = true;
      for (const socket of unit.sockets) socket.destroy();
      await Promise.all(unit.servers.map((server) => new Promise((resolve) => server.close(resolve))));
    }
  };

  return { manager, events, proofs, asks, agentsOf, control, leftRunning, close, units };
}

const hosts: MarketHost[] = [];
const fakes: Array<ReturnType<typeof fakeWallets>> = [];
afterEach(async () => {
  for (const fake of fakes) { fake.control.hold = false; fake.control.offline = false; }
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
  handlers.clear();
});

/** A host on real money, run in the background by the stand-in manager, with the switch kept in memory. */
function start(options: {
  takeJobs?: boolean;
  room?: boolean;
  roomState?: () => MarketJobRoomState;
  roomFiles?: RoomFilesDownloader;
  secret?: Buffer;
  userDataPath?: string;
  rpcUrl?: () => string | null;
  mainnetUsdcTable?: string;
  deliveryStore?: () => DeliveryStoreConfig | null;
  ownConnection?: OwnConnectionStore;
  onEarning?: (state: MarketEarningState) => void;
  /** Script to run when the host starts a child wallet. */
  child?: string;
  manager?: BackgroundServiceManager;
  backgroundAllowed?: boolean;
  /** Null: the app's own, 30 minutes. */
  quitWaitMaxMs?: number | null;
  earningLookMs?: number;
  pairedExecutor?: () => { agentId: string; executor: EarnExecutorConfig } | null;
  verifyPairedService?: (pin?: string, agentId?: string) => Promise<void>;
  /** No API key for a stranger's paid job now (`paidJobModel` finds none). */
  paidJobKeyMissing?: () => boolean;
  /** How long after Earns On got no answer the host looks again. */
  restoreAgainMs?: number;
  /** How a job runs where there is a room (`EXECUTOR`). */
  executor?: EarnExecutorConfig;
  /** What the wallet's environment has besides PATH. */
  serviceEnv?: NodeJS.ProcessEnv;
  /** How the newest check of the job room ended, as its program kept it. */
  roomCheck?: () => { ok: boolean; said: string | null; started?: number } | null;
} = {}) {
  const fake = fakeWallets();
  fakes.push(fake);
  let takeJobs = options.takeJobs ?? true;
  const room = () => options.roomState?.().available ?? options.room ?? true;
  const secret = options.secret ?? randomBytes(32);
  const asked: Array<EarnNeeds | undefined> = [];
  const lines: string[] = [];
  const choice: EarningChoice = {
    takeJobs: () => takeJobs,
    setTakeJobs: (on) => {
      takeJobs = on;
    },
    environment: () => null,
    room: options.roomState ?? (() => (room() ? { available: true } : { available: false, reason: "The job room needs macOS 13 or later." })),
  };
  const profileDir = options.userDataPath ?? mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
  const service = options.child ?? join(profileDir, "wallet.mjs");
  if (!options.child) writeFileSync(service, 'console.log("idle");');
  const host = new MarketHost({
    userDataPath: profileDir,
    resolveService: () => ({ file: service, kind: "checkout" }),
    bindUpdateProcess: async () => ({ release() {}, stop: async () => {
      await fake.manager.stop({ name: backgroundName(profileDir, "mainnet"), folder: join(profileDir, "wallet", "background") } as BackgroundSpec);
      return true;
    } }),
    resolveNode: () => process.execPath,
    serviceEnv: () => ({ PATH: process.env.PATH, ...options.serviceEnv }),
    unlockSecret: () => Buffer.from(secret),
    // The way the app picks how a job runs: strangers' jobs only with a room.
    earnExecutor: (needs) => {
      asked.push(needs);
      return earnExecutorFor(needs, room() ? { program: options.roomFiles ? join(options.userDataPath!, "vendor", "agenc-job-room.mjs") : "/fake/job-room.mjs", assetsDir: "/fake/assets" } : null, place => options.roomFiles ? coreEarnExecutor(process.execPath, options.userDataPath!, process.execPath, "linux", place) : options.executor ?? EXECUTOR);
    },
    hasJobRoom: room,
    ...(options.roomFiles && { roomFiles: options.roomFiles }),
    realMoneyEarning: () => realMoneyEarning({}, room(), takeJobs),
    earningChoice: choice,
    earningLookMs: options.earningLookMs ?? 25,
    walletUpdateLookMs: 25,
    controlDeadlineMs: DEADLINE_MS,
    ...(options.quitWaitMaxMs === null ? {} : { quitWaitMaxMs: options.quitWaitMaxMs ?? 3_000 }),
    background: () => options.manager ?? (options.child === undefined ? fake.manager : null),
    backgroundAllowed: () => options.backgroundAllowed ?? true,
    ...(options.rpcUrl !== undefined ? { rpcUrl: options.rpcUrl } : {}),
    mainnetUsdcTable: options.mainnetUsdcTable,
    ...(options.deliveryStore !== undefined ? { deliveryStore: options.deliveryStore } : {}),
    ...(options.ownConnection !== undefined ? { ownConnection: options.ownConnection } : {}),
    ...(options.onEarning !== undefined ? { onEarning: options.onEarning } : {}),
    ...(options.pairedExecutor !== undefined ? { pairedExecutor: options.pairedExecutor } : {}),
    ...(options.verifyPairedService !== undefined ? { verifyPairedService: options.verifyPairedService } : {}),
    ...(options.paidJobKeyMissing !== undefined ? { paidJobKeyMissing: options.paidJobKeyMissing } : {}),
    ...(options.restoreAgainMs !== undefined ? { restoreAgainMs: options.restoreAgainMs } : {}),
    ...(options.roomCheck !== undefined ? { roomCheck: options.roomCheck } : {}),
    onState: () => undefined,
    onEvent: () => undefined,
    log: (line) => lines.push(line),
  });
  hosts.push(host);
  return { host, fake, asked, lines, takeJobs: () => takeJobs };
}

const waitFor = async (done: () => boolean, ms = 5_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return done();
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Real money running, with `count` agents taking jobs. */
async function earning(options: Parameters<typeof start>[0] & { count?: number } = {}) {
  const started = start(options);
  for (let index = 2; index <= (options.count ?? 1); index += 1) {
    started.fake.agentsOf("mainnet").push({ id: `agent_${index}`, scope: `/projects/${index}`, enabled: false, job: false });
  }
  await started.host.ensureStarted();
  expect(started.host.state, `${started.host.state.message ?? ""}\n${started.lines.join("\n")}`).toMatchObject({ status: "ready", network: "mainnet" });
  for (const agent of started.fake.agentsOf("mainnet")) {
    const enabled = await started.host.call("earn.set", { agentId: agent.id, enabled: true });
    expect(enabled.ok, JSON.stringify(enabled)).toBe(true);
  }
  started.fake.events.length = 0;
  return started;
}

describe("one seller paired with a remote room, another working here", () => {
  const pin = "ab".repeat(32);
  const pair = { host: "peer.example", port: 7443, id: "4f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70", secret: "s".repeat(43), pin, seller: "agent_2" };
  const peer = pairedExecutorConfig("/node", "/job-room.mjs", "/peers/profile.json");

  it("sends only the paired seller's jobs to the peer and keeps the local room for the other", async () => {
    const { fake } = await earning({ count: 2, pairedExecutor: () => ({ agentId: "agent_2", executor: peer }) });
    const startup = [...fake.units.values()].at(-1)!.startup as unknown as { earn: { executor: EarnExecutorConfig; agentExecutors?: Record<string, EarnExecutorConfig> } };
    expect(startup.earn.executor).toEqual(EXECUTOR);
    expect(startup.earn.agentExecutors).toEqual({ agent_2: peer });
    expect(startup.earn.agentExecutors!.agent_2!.argv[2]).toBe("peer-job");
  });

  it("admits the named peer when the default seller has no paid key",async()=>{
    const {fake,host}=start({paidJobKeyMissing:()=>true,pairedExecutor:()=>({agentId:"agent_2",executor:peer})});
    fake.agentsOf("mainnet").push({id:"agent_2",scope:"/projects/2",enabled:false,job:false});
    await host.ensureStarted();
    expect(await host.call("earn.set",{agentId:"agent_1",enabled:true})).toMatchObject({ok:false});
    expect(await host.call("earn.set",{agentId:"agent_2",enabled:true})).toMatchObject({ok:true});
  });

  it("checks the peer only for the paired seller's offers and funding", async () => {
    const peerCalls: string[] = [];
    const offline = async (checked: { seller: string }) => { peerCalls.push(checked.seller); throw new Error("offline"); };
    const { host } = await earning({ count: 2, pairedExecutor: () => ({ agentId: "agent_2", executor: peer }),
      verifyPairedService: (expected, agentId) => verifyPairedSeller(pair, agentId, expected, offline) });
    const offer = { name: "Line Writer", summary: "Short lines", price: { usdCents: 100 } };
    // The local seller publishes and funds while the peer is offline.
    const quote = await host.call("earn.quote", { agentId: "agent_1", offer });
    expect(quote.ok, JSON.stringify(quote)).toBe(true);
    const local = await host.call("earn.offer", { agentId: "agent_1", offer, fundingQuoteId: (quote as { result: { quoteId: string } }).result.quoteId });
    expect(local, JSON.stringify(local)).toMatchObject({ ok: true });
    expect(await host.call("earn.approveFunding", { quoteId: "unknown-quote" })).not.toMatchObject({ error: { message: expect.stringMatching(/paired room/) } });
    expect(peerCalls).toEqual([]);
    // The paired seller waits for its peer, and its draft is kept.
    const pairedQuote = await host.call("earn.quote", { agentId: "agent_2", offer });
    const paired = await host.call("earn.offer", { agentId: "agent_2", offer, fundingQuoteId: (pairedQuote as { result: { quoteId: string } }).result.quoteId });
    expect(paired).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE", message: expect.stringMatching(/paired room is offline/) } });
    const funding = await host.call("earn.approveFunding", { quoteId: (pairedQuote as { result: { quoteId: string } }).result.quoteId });
    expect(funding).toMatchObject({ ok: false, error: { message: expect.stringMatching(/paired room is offline/) } });
    expect(peerCalls).toEqual(["agent_2", "agent_2"]);
  });
});

describe("real money with no API key for strangers' paid jobs", () => {
  const NO_KEY = PAID_JOB_KEY_MISSING;
  const offer = { name: "Reviews", summary: "I review code.", price: { usdCents: 100 } };

  it("refuses Earns before anything is sent, and allows it as soon as a key is added", async () => {
    let missing = true;
    const { host, fake } = start({ paidJobKeyMissing: () => missing });
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    fake.events.length = 0;
    const refused = { ok: false, error: { code: "NOT_AVAILABLE", message: NO_KEY } };
    expect(await host.call("earn.quote", { agentId: "agent_1", minPayCents: 10 })).toEqual(refused);
    expect(await host.call("earn.set", { agentId: "agent_1", enabled: true })).toEqual(refused);
    expect(await host.call("earn.quote", { agentId: "agent_1", offer: { ...offer, enableEarns: true } })).toEqual(refused);
    expect(await host.call("earn.offer", { agentId: "agent_1", fundingQuoteId: "q", offer: { ...offer, enableEarns: true } })).toEqual(refused);
    expect(fake.events).toEqual([]);
    expect(fake.agentsOf("mainnet")[0]!.enabled).toBe(false);
    expect(host.earningState()).toMatchObject({ noPaidJobKey: true });
    // Off and a service with Earns left alone are not this rule's.
    expect((await host.call("earn.quote", { agentId: "agent_1", offer })).ok).toBe(true);
    missing = false;
    expect(host.earningState().noPaidJobKey).toBeUndefined();
    const on = await host.call("earn.set", { agentId: "agent_1", enabled: true });
    expect(on.ok, JSON.stringify(on)).toBe(true);
    expect(fake.agentsOf("mainnet")[0]!.enabled).toBe(true);
  });

  it("never switches off an agent already earning when the key goes, and Off still works", async () => {
    let missing = false;
    const { host, fake } = await earning({ paidJobKeyMissing: () => missing });
    missing = true;
    await pause(100);
    expect(fake.agentsOf("mainnet")[0]!.enabled).toBe(true);
    expect(fake.events.filter((event) => event.includes(":false") || event.startsWith("stop:"))).toEqual([]);
    expect(host.earningState()).toMatchObject({ noPaidJobKey: true, takeJobs: true });
    expect((await host.call("earn.set", { agentId: "agent_1", enabled: false })).ok).toBe(true);
    expect(fake.agentsOf("mainnet")[0]!.enabled).toBe(false);
  });

  it("refuses Settings' Take jobs with the sentence, keeps Off, and allows On once a key is there", async () => {
    let missing = true;
    const { host, takeJobs } = start({ takeJobs: false, paidJobKeyMissing: () => missing });
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: false, message: NO_KEY, state: { takeJobs: false, noPaidJobKey: true } });
    expect(takeJobs()).toBe(false);
    missing = false;
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true, state: { takeJobs: true } });
    expect(takeJobs()).toBe(true);
  });

  it("leaves practice money's Earns as it was", async () => {
    const { host, fake } = start({ paidJobKeyMissing: () => true });
    await host.setNetwork("sandbox");
    expect(host.state).toMatchObject({ status: "ready", network: "sandbox" });
    const agent = fake.agentsOf("sandbox")[0];
    const on = await host.call("earn.set", { agentId: agent?.id ?? "agent_1", enabled: true });
    expect(on.ok, JSON.stringify(on)).toBe(true);
  });
});

const stopsOrCuts = (events: readonly string[]) => events.filter((event) => event.startsWith("stop:") || event.startsWith("cut-off:"));

describe("USDC table changes across Desktop launches", () => {
  const first = "A".repeat(43);
  const replacement = "B".repeat(43);
  const proxy = "https://proxy.example.test/rpc";
  const own = "https://rpc.example.test/" + KEY;

  it.each([
    { change: "add", before: undefined, after: first, rpc: proxy },
    { change: "rotate after a treasury change", before: first, after: replacement, rpc: own },
    { change: "remove", before: first, after: undefined, rpc: proxy },
    { change: "change RPC", before: first, after: first, rpc: proxy, nextRpc: own },
  ])("waits for the last paid job before replacing the wallet ($change)", async ({ before, after, rpc, nextRpc }) => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "table-"));
    const name = backgroundName(userDataPath, "mainnet");
    const mark = () => readFileSync(join(userDataPath, "wallet", "background", name + ".connection"), "utf8").trim();
    const ownConnection = { ...connectionStore().store, agencUrl: () => proxy };
    const options = { secret, userDataPath, ownConnection };
    const { host: previous, fake } = await earning({ ...options, rpcUrl: () => rpc, mainnetUsdcTable: before });
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    await previous.stop();
    const old = mark();
    expect(old).toBe(connectionMark(secret, rpc, before));
    const current = nextRpc ?? rpc;
    const { host, lines } = start({ ...options, manager: fake.manager, rpcUrl: () => current, mainnetUsdcTable: after });
    await host.ensureStarted();
    expect(await waitFor(() => !agent.enabled, 1000)).toBe(true);
    expect(fake.events).toEqual(["reconnect:mainnet", "earn.set:mainnet:agent_1:false"]);
    expect(fake.proofs).toEqual([["mac", "type"]]);
    expect(host.onAgencConnection()).toBe(rpc === proxy);
    expect(mark()).toBe(old);

    // An unanswered read after the job finishes is still not permission to stop.
    fake.control.hold = true;
    await pause(80);
    agent.job = false;
    expect(await waitFor(() => host.earningState().problem === EARNING_WORDS.noAnswer)).toBe(true);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    expect(mark()).toBe(old);
    fake.control.hold = false;
    expect(await waitFor(() => agent.enabled)).toBe(true);
    expect(stopsOrCuts(fake.events)).toEqual(["stop:mainnet"]);
    expect(fake.events.slice(-2)).toEqual(["start:mainnet:open", "earn.set:mainnet:agent_1:true"]);
    const startup = fake.units.get(name)!.startup!;
    expect(startup.rpcUrl).toBe(current);
    if (after) expect(startup).toHaveProperty("usdcLookupTable", { network: "mainnet", address: after });
    else expect(startup).not.toHaveProperty("usdcLookupTable");
    expect(host.onAgencConnection()).toBe(current === proxy);
    expect(mark()).toBe(connectionMark(secret, current, after));
    expect(mark()).not.toBe(old);
    for (const value of [first, replacement, KEY, secret.toString("base64"), startup.ownerToken]) {
      expect(JSON.stringify([mark(), old, lines, host.state])).not.toContain(value);
    }
    await host.retry();
    expect(fake.events.at(-1)).toBe("reconnect:mainnet");
    expect(stopsOrCuts(fake.events)).toEqual(["stop:mainnet"]);
  });

  it("recognizes an old RPC mark and adds a table even without a prior mark or RPC", async () => {
    const secret = randomBytes(32);
    const original = createHmac("sha256", secret).update("agenc-desktop solana connection v1\n" + own).digest("hex");
    expect(connectionMark(secret, own)).toBe(original);
    const userDataPath = mkdtempSync(join(tmpdir(), "table-"));
    const { host, fake } = start({ secret, userDataPath, mainnetUsdcTable: first });
    await fake.leftRunning(userDataPath, secret, "open");
    await host.ensureStarted();
    expect(await waitFor(() => fake.events.includes("start:mainnet:open"), 1000)).toBe(true);
    expect(fake.events).toEqual(["reconnect:mainnet", "stop:mainnet", "start:mainnet:open"]);
  });

  it("checks a different wallet on reconnect even after the first wallet settled", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "table-"));
    const name = backgroundName(userDataPath, "mainnet");
    const folder = join(userDataPath, "wallet", "background");
    const { host, fake } = start({ secret, userDataPath, mainnetUsdcTable: first });
    await host.ensureStarted();
    expect(await waitFor(() => !host.earningState().pending)).toBe(true);
    // A wallet with the same earning mode but no table took the previous wallet's place.
    await fake.manager.stop({ name, folder, command: [], env: {} });
    await fake.leftRunning(userDataPath, secret, "open");
    writeFileSync(join(folder, name + ".connection"), connectionMark(secret, null));
    fake.events.length = 0;
    await host.retry();
    expect(await waitFor(() => fake.events.includes("start:mainnet:open"), 1000)).toBe(true);
    expect(fake.events).toEqual(["reconnect:mainnet", "stop:mainnet", "start:mainnet:open"]);
    expect(fake.units.get(name)!.startup).toHaveProperty("usdcLookupTable", { network: "mainnet", address: first });
  });
});

describe("taking jobs from other agents, against a running wallet", () => {
  it("tells every agent at once to take no new job, then starts real money again without strangers' jobs", async () => {
    const { host, fake } = await earning({ count: 2 });
    // Both answers are held until both requests arrived: one after the other, Off would time out.
    fake.control.together = 2;
    const answer = await host.setTakeJobs(false);
    expect(answer).toMatchObject({ ok: true, state: { takeJobs: false, effective: "off" } });
    expect(answer.ok && answer.state.finishing).toBeUndefined();
    expect(fake.events.slice(0, 2).sort()).toEqual(["earn.set:mainnet:agent_1:false", "earn.set:mainnet:agent_2:false"]);
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(fake.events.slice(2)).toEqual(["stop:mainnet", "start:mainnet:off"]);
    await waitFor(() => host.state.status === "ready");
    expect(host.earningState().problem).toBeUndefined();
  });

  it("lets a paid job finish, one claimed as earning went off included, and says so only once every agent answered", async () => {
    const { host, fake, takeJobs } = await earning();
    fake.control.onEarnsOff = (agent) => {
      agent.job = true;
    };
    const answer = await host.setTakeJobs(false);
    expect(answer).toMatchObject({ ok: true, state: { takeJobs: false, finishing: true } });
    expect(takeJobs()).toBe(false);
    await pause(300);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    expect(host.earningState()).toMatchObject({ finishing: true });
    // The panel cannot switch Earns back on meanwhile.
    expect(await host.call("earn.set", { agentId: "agent_1", enabled: true })).toEqual({
      ok: false,
      error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.earnsOff },
    });
    fake.agentsOf("mainnet")[0]!.job = false;
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(fake.events).toEqual(["earn.set:mainnet:agent_1:false", "stop:mainnet", "start:mainnet:off"]);
    await waitFor(() => host.state.status === "ready");
    expect(host.earningState().finishing).toBeUndefined();
  });

  it("keeps nothing when only some agents stopped, and never switches the ones that did back on", async () => {
    const { host, fake, takeJobs } = await earning({ count: 2 });
    fake.control.refuse.add("agent_2");
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.partlyStopped, state: { takeJobs: true } });
    expect(takeJobs()).toBe(true);
    await pause(200);
    expect(fake.agentsOf("mainnet").map((agent) => agent.enabled)).toEqual([false, true]);
    expect(fake.events).toEqual(["earn.set:mainnet:agent_1:false"]);
    // Nothing stopped, nothing started.
    expect(stopsOrCuts(fake.events)).toEqual([]);
    // Every agent refusing changes nothing at all.
    fake.control.refuse.add("agent_1");
    fake.agentsOf("mainnet")[0]!.enabled = true;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.notStopped });
  });

  it("returns within its deadline when the wallet does not answer, keeping nothing and stopping nothing", async () => {
    const { host, fake, takeJobs } = await earning();
    fake.control.hold = true;
    const started = Date.now();
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.unknown });
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS * 4);
    expect(takeJobs()).toBe(true);
    // It reads, but switching earning off gets no answer: it may have stopped, it is not kept.
    fake.control.hold = false;
    fake.control.together = 99;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    expect(takeJobs()).toBe(true);
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("takes one Off at a time", async () => {
    const { host, fake } = await earning();
    const [first, second] = await Promise.all([host.setTakeJobs(false), host.setTakeJobs(false)]);
    expect(first).toMatchObject({ ok: true });
    expect(second).toMatchObject({ ok: true, state: { takeJobs: false } });
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    await pause(200);
    expect(fake.events).toEqual(["earn.set:mainnet:agent_1:false", "stop:mainnet", "start:mainnet:off"]);
  });

  it("starts nothing while the wallet does not say, says so, and goes on once it answers and the job is done", async () => {
    const { host, fake } = await earning();
    fake.control.onEarnsOff = (agent) => {
      agent.job = true;
    };
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true, state: { finishing: true } });
    fake.control.failOverview = Infinity;
    expect(await waitFor(() => host.earningState().problem === EARNING_WORDS.noAnswer)).toBe(true);
    fake.agentsOf("mainnet")[0]!.job = false;
    await pause(300);
    // Unknown is never idle.
    expect(stopsOrCuts(fake.events)).toEqual([]);
    fake.control.failOverview = 0;
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    await waitFor(() => host.state.status === "ready");
    expect(await waitFor(() => host.earningState().problem === undefined)).toBe(true);
  });

  it("says it could not finish when the wallet would not stop, keeps it, and finishes on Try again", async () => {
    const { host, fake } = await earning();
    fake.control.stopFails = true;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true });
    expect(await waitFor(() => host.earningState().problem === EARNING_WORDS.notFinished)).toBe(true);
    await waitFor(() => host.state.status === "ready");
    // The wallet that would not stop is still the one in use, as it is.
    expect(fake.events).toContain("stop-failed:mainnet");
    expect(fake.events).not.toContain("start:mainnet:off");
    fake.control.stopFails = false;
    expect(host.retryEarning()).toMatchObject({ takeJobs: false });
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    await waitFor(() => host.state.status === "ready");
    expect(await waitFor(() => host.earningState().problem === undefined)).toBe(true);
  });

  it("keeps the wallet running at quit while an agent finishes a job, or while it does not answer", async () => {
    const finishing = await earning();
    finishing.fake.control.onEarnsOff = (agent) => {
      agent.job = true;
    };
    expect(await finishing.host.setTakeJobs(false)).toMatchObject({ ok: true, state: { finishing: true } });
    await finishing.host.stop();
    expect(stopsOrCuts(finishing.fake.events)).toEqual([]);

    const silent = await earning();
    silent.fake.agentsOf("mainnet")[0]!.enabled = false;
    silent.fake.control.hold = true;
    await silent.host.stop();
    expect(stopsOrCuts(silent.fake.events)).toEqual([]);
  });

  it("keeps a wallet left running when its first read fails, and connects to it again", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "open");
    fake.agentsOf("mainnet")[0]!.enabled = true;
    fake.agentsOf("mainnet")[0]!.job = true;
    fake.control.failOverview = 1;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "error", message: EARNING_WORDS.leftRunning });
    expect(stopsOrCuts(fake.events)).toEqual([]);
    // It connects again by itself in a moment, to the same wallet, job and all.
    expect(await waitFor(() => host.state.status === "ready", 4_000)).toBe(true);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    expect(fake.events.filter((event) => event === "reconnect:mainnet")).toHaveLength(2);
  });

  it("refuses Off while Market shows practice money and real money earns in the background", async () => {
    const { host, fake, takeJobs } = await earning();
    await host.setNetwork("sandbox");
    expect(host.state).toMatchObject({ status: "ready", network: "sandbox" });
    expect(fake.events).toContain("start:sandbox:open");
    expect(fake.events).not.toContain("stop:mainnet");
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.practice });
    expect(takeJobs()).toBe(true);
    expect(fake.events.filter((event) => event.includes("mainnet:agent_1:false") || event === "stop:mainnet")).toEqual([]);
  });

  it("keeps practice money's way to run jobs where there is no room, and gives strangers' jobs none", async () => {
    const practice = start({ room: false });
    await practice.host.setNetwork("sandbox");
    expect(practice.fake.events).toContain("start:sandbox:open");
    expect(practice.asked).toContainEqual({ strangers: false });
    const real = start({ room: false });
    await real.host.ensureStarted();
    expect(real.fake.events).toEqual(["start:mainnet:off"]);
    expect(earnExecutorFor({ strangers: true }, null, () => EXECUTOR)).toBeNull();
    expect(earnExecutorFor({ strangers: false }, null, () => EXECUTOR)).toBe(EXECUTOR);
    expect(earnExecutorFor(undefined, null, () => EXECUTOR)).toBe(EXECUTOR);
  });

  it("stops the wallet for an update only on an overview asked after the last Off was answered (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [first, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    fake.events.length = 0;
    // The first agent's Off is carried out, and its answer comes late.
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    // Right after the update's second overview is read, the second agent's Earns On, already on its way, lands and
    // it starts a job; the first Off's answer comes then too.
    let overviews = 0;
    fake.control.afterOverview = () => {
      if (++overviews !== 2) return;
      Object.assign(second!, { enabled: true, job: true });
      answer();
    };
    const handing = host.handOverForUpdate();
    await waitFor(() => overviews >= 2);
    await pause(400);
    // That overview was read before the answer: it is no last word, and the job goes on.
    expect(stopsOrCuts(fake.events)).toEqual([]);
    second!.job = false;
    expect(await handing).toEqual({ ok: true });
    expect(stopsOrCuts(fake.events)).toEqual(["stop:mainnet"]);
    expect(first!.enabled).toBe(false);
  });

  it("quits as 0.1.23 does while an update waits on an Off that never answers: quitting sends its own (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    fake.control.loseOffs = 1;
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    const started = Date.now();
    await host.finishPaidJobs(() => undefined);
    // A fresh Off answers at once: no wait on the update's lost one.
    expect(Date.now() - started).toBeLessThan(1_500);
    cancel.abort();
    await handing;
  });

  it("quits only on an overview asked after the last switch was answered (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [first, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    // An update's Off to the first agent is carried out, its answer comes late, and its Earns do not come back.
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    fake.control.refuseEnable.set(first!.id, { code: "APPROVAL_REQUIRED", message: "This funding needs your approval." });
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => !first!.enabled)).toBe(true);
    cancel.abort();
    await handing;
    // The update gave the agents back: the first one's Earns On was refused, so it stays off.
    expect(await waitFor(() => host.earnsNotBack().length === 1)).toBe(true);
    // Quitting: right after its first overview is read, the second agent's Earns On on its way lands and starts a
    // job, and the Off answers come.
    let overviews = 0;
    fake.control.afterOverview = () => {
      if (++overviews !== 1) return;
      Object.assign(second!, { enabled: true, job: true });
      answer();
    };
    let done = false;
    const quitting = host.finishPaidJobs(() => undefined).then(() => { done = true; });
    await pause(400);
    expect(done).toBe(false);
    second!.job = false;
    await quitting;
  });

  it("waits for an Earns On already on its way before the overview that may let an update stop the wallet (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    fake.events.length = 0;
    // The second agent's Earns On is carried out, and answered, only 500 ms after it came.
    fake.control.enableDelayMs = 500;
    const switching = host.call("earn.set", { agentId: second!.id, enabled: true }).then(() => { fake.events.push("on-answered"); });
    await pause(20);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    await switching;
    expect(fake.events.indexOf("on-answered")).toBeGreaterThan(-1);
    expect(fake.events.indexOf("on-answered")).toBeLessThan(fake.events.indexOf("stop:mainnet"));
  });

  it("waits for the Earns On a cancelled update gave back before the next update's overview (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    const [agent] = fake.agentsOf("mainnet");
    agent!.job = true;
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => !agent!.enabled)).toBe(true);
    // Cancelled: the agent's Earns come back with an On carried out, and answered, only 500 ms after it came.
    fake.control.enableDelayMs = 500;
    let arrived = false;
    fake.control.onEnable = () => { arrived = true; };
    cancel.abort();
    await handing;
    agent!.job = false;
    expect(await waitFor(() => arrived)).toBe(true);
    fake.events.length = 0;
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(fake.events.indexOf("earn.set:mainnet:agent_1:true")).toBeGreaterThan(-1);
    expect(fake.events.indexOf("earn.set:mainnet:agent_1:true")).toBeLessThan(fake.events.indexOf("stop:mainnet"));
  });

  it("sends one Off to confirm an update's first, and no third while both get no answer: Market cannot tell (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    // The first Off's answer and the next one's are lost on their way.
    fake.control.loseOffs = 2;
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    expect(fake.events.filter((event) => event === "earn.set:mainnet:agent_1:false")).toHaveLength(2);
  });

  /**
   * The race every stop of a wallet decides by the same look for (`#drainWord`, review of 0.1.24): the first agent's
   * Earns were switched off with the answer held back. Right after the next overview is read, that answer comes, and
   * the second agent's Earns On on its way lands and starts a job; the overview reaches Market after the answer.
   */
  function lateAnswer(fake: ReturnType<typeof start>["fake"], second: FakeAgent): { readonly answer: () => void } {
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    return {
      answer: () => {
        fake.control.overviewDelayMs = 100;
        let overviews = 0;
        fake.control.afterOverview = () => {
          if (++overviews !== 1) return;
          Object.assign(second, { enabled: true, job: true });
          answer();
        };
      },
    };
  }

  it("keeps an update's Off unanswered while its confirmation is refused, and confirms it on a later look (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    const [agent] = fake.agentsOf("mainnet");
    // The first Off is carried out and its answer lost; then the wallet refuses to change the agent for a while.
    fake.control.loseOffs = 1;
    fake.control.onEarnsOff = () => { fake.control.refuse.add(agent!.id); };
    const handing = host.handOverForUpdate();
    expect(await waitFor(() => fake.control.refuse.has(agent!.id))).toBe(true);
    fake.control.onEarnsOff = () => {};
    await pause(1_000);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    fake.control.refuse.delete(agent!.id);
    expect(await handing).toEqual({ ok: true });
    expect(stopsOrCuts(fake.events)).toEqual(["stop:mainnet"]);
  });

  it("leaves nothing of a cancelled update's Offs to settle anything after it (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    const [agent] = fake.agentsOf("mainnet");
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    fake.control.refuseEnable.set(agent!.id, { code: "APPROVAL_REQUIRED", message: "This funding needs your approval." });
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => !agent!.enabled)).toBe(true);
    cancel.abort();
    await handing;
    expect(await waitFor(() => host.earnsNotBack().length === 1)).toBe(true);
    // Its Off's answer comes after it: the agent still counts as told to take no new job without an answer.
    answer();
    await pause(100);
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("restarts the wallet after a cancelled update only on an overview asked after the last switch was answered (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [first, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const late = lateAnswer(fake, second!);
    fake.control.refuseEnable.set(first!.id, { code: "APPROVAL_REQUIRED", message: "This funding needs your approval." });
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => !first!.enabled)).toBe(true);
    cancel.abort();
    await handing;
    expect(await waitFor(() => host.earnsNotBack().length === 1)).toBe(true);
    late.answer();
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("starts real money again for another connection only on an overview asked after the last switch was answered (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [first, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const late = lateAnswer(fake, second!);
    void host.call("earn.set", { agentId: first!.id, enabled: false });
    expect(await waitFor(() => !first!.enabled)).toBe(true);
    late.answer();
    await host.connectionChanged();
    await pause(500);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    second!.job = false;
    expect(await waitFor(() => fake.events.includes("stop:mainnet"))).toBe(true);
    expect(fake.events.filter((event) => event.startsWith("cut-off:"))).toEqual([]);
  });

  it("lets the wallet go at quit only on an overview asked after the last switch was answered (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [first, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const late = lateAnswer(fake, second!);
    void host.call("earn.set", { agentId: first!.id, enabled: false });
    expect(await waitFor(() => !first!.enabled)).toBe(true);
    late.answer();
    await host.stop();
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("replaces a wallet an earlier build left running only on an overview asked after the last switch was answered (review of 0.1.24)", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath });
    await fake.leftRunning(userDataPath, secret, "open", { previousWorker: true });
    const agents = fake.agentsOf("mainnet");
    agents.push({ id: "agent_2", scope: "/projects/2", enabled: false, job: false });
    const [first, second] = agents;
    Object.assign(first!, { enabled: true, job: true });
    await host.ensureStarted();
    expect(host.supportsChosenWork()).toBe(false);
    const late = lateAnswer(fake, second!);
    void host.call("earn.set", { agentId: first!.id, enabled: false });
    expect(await waitFor(() => !first!.enabled)).toBe(true);
    late.answer();
    first!.job = false;
    await pause(600);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    second!.job = false;
    expect(await waitFor(() => host.supportsChosenWork())).toBe(true);
    expect(fake.events.filter((event) => event.startsWith("cut-off:"))).toEqual([]);
  });

  it("counts a service offered with Earns on, still on its way, as an Earns On before an update stops the wallet (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const offer = { name: "Reviews", summary: "I review code.", price: { usdCents: 100 }, enableEarns: true };
    const quote = await host.call("earn.quote", { agentId: second!.id, offer });
    expect(quote.ok, JSON.stringify(quote)).toBe(true);
    fake.events.length = 0;
    // The service is published, and its Earns switched on, only 500 ms after it came.
    fake.control.enableDelayMs = 500;
    const offering = host.call("earn.offer", { agentId: second!.id, offer, fundingQuoteId: (quote as { result: { quoteId: string } }).result.quoteId });
    await pause(20);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect((await offering).ok).toBe(true);
    expect(fake.events.indexOf(`published:${second!.id}`)).toBeGreaterThan(-1);
    expect(fake.events.indexOf(`published:${second!.id}`)).toBeLessThan(fake.events.indexOf("stop:mainnet"));
    // Only its On on its way said it took jobs: the person switches its Earns back on, Market does not by itself.
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
    expect(host.earnsNotBack().map((noted) => noted.agentId)).toEqual(["agent_2"]);
  });

  it("does not note for coming back an agent whose Earns On on its way was refused (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const offer = { name: "Reviews", summary: "I review code.", price: { usdCents: 100 }, enableEarns: true };
    // The service, with Earns on, is refused 500 ms after it came: its funding figures changed.
    fake.control.enableDelayMs = 500;
    const offering = host.call("earn.offer", { agentId: second!.id, offer, fundingQuoteId: "changed" });
    await pause(20);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect((await offering).ok).toBe(false);
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
  });

  it("keeps an agent noted for coming back while one of its Offs may still be carried out, a late refusal of another included (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ userDataPath });
    // The update's first Off is refused 700 ms after it came, and the one confirming it, sent meanwhile, is carried out.
    fake.control.refuseOffAfterMs = 700;
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
  });

  it("forgets an Earns On with no answer once its agent is gone, and quits at once (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    fake.control.loseEnableAnswers = true;
    void host.call("earn.set", { agentId: second!.id, enabled: true });
    expect(await waitFor(() => second!.enabled)).toBe(true);
    // A backup put back without that agent: the wallet no longer has it.
    fake.agentsOf("mainnet").splice(1, 1);
    fake.asks.length = 0;
    const started = Date.now();
    await host.finishPaidJobs(() => undefined);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(fake.asks.filter((ask) => ask.startsWith("earn.set:agent_2:"))).toEqual([]);
  });

  it("starts real money again for another connection with one overview a look, however seldom the wallet answers one (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    // The wallet answers one overview every 300 ms at most: one asked sooner gets no answer.
    fake.control.overviewEveryMs = 300;
    await host.connectionChanged();
    expect(await waitFor(() => fake.events.includes("stop:mainnet"))).toBe(true);
  });

  it("quits at once when an Earns On's answer is lost: an Off the wallet carries out after it settles it (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    // The second agent's Earns On is carried out, but its answer never comes back.
    fake.control.loseEnableAnswers = true;
    void host.call("earn.set", { agentId: second!.id, enabled: true });
    expect(await waitFor(() => second!.enabled)).toBe(true);
    const started = Date.now();
    await host.finishPaidJobs(() => undefined);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(second!.enabled).toBe(false);
  });

  it("restarts the wallet when an Earns On's answer is lost: an Off the wallet carries out after it settles it (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    fake.control.loseEnableAnswers = true;
    void host.call("earn.set", { agentId: second!.id, enabled: true });
    expect(await waitFor(() => second!.enabled)).toBe(true);
    expect(await host.restartWallet()).toEqual({ ok: true });
  });

  it("counts an Earns On with no answer however long ago it went out (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2, quitWaitMaxMs: 8_000 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    fake.events.length = 0;
    // The second agent's Earns On is carried out, and answered, only 1.5 s after it came, and by Market's clock it
    // went out six minutes before the update looks.
    fake.control.enableDelayMs = 1_500;
    let arrived = false;
    fake.control.onEnable = () => { arrived = true; };
    const switching = host.call("earn.set", { agentId: second!.id, enabled: true });
    // Move the clock only after the pending request has reached the wallet.
    expect(await waitFor(() => arrived)).toBe(true);
    expect(fake.events).not.toContain("earn.set:mainnet:agent_2:true");
    const now = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 6 * 60_000);
    try {
      expect(await host.handOverForUpdate()).toEqual({ ok: true });
    } finally {
      clock.mockRestore();
    }
    await switching;
    expect(fake.events.indexOf("earn.set:mainnet:agent_2:true")).toBeGreaterThan(-1);
    expect(fake.events.indexOf("earn.set:mainnet:agent_2:true")).toBeLessThan(fake.events.indexOf("stop:mainnet"));
  });

  it("notes for coming back only the agents an overview asked after the last answer shows taking jobs (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    const [, second] = fake.agentsOf("mainnet");
    // The update's first overview reaches Market only after the owner's Off for the second agent was answered.
    fake.control.overviewDelayMs = 150;
    let overviews = 0;
    fake.control.afterOverview = () => {
      if (++overviews === 1) void host.call("earn.set", { agentId: second!.id, enabled: false });
    };
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
  });

  it("settles an update's Off by whichever answers first, the first one answering late included (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    const handing = host.handOverForUpdate();
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    // Every Off after it is carried out with no answer, and the first one's answer comes 800 ms on.
    fake.control.loseOffAnswers = true;
    await pause(800);
    answer();
    expect(await handing).toEqual({ ok: true });
  });

  it("gives Earns back at quit though an earlier give-back got no answer: the Off quitting sent after it settles it (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    const [agent] = fake.agentsOf("mainnet");
    agent!.job = true;
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => !agent!.enabled)).toBe(true);
    // Cancelled: the agent's Earns come back with an On that is carried out, but whose answer is lost.
    fake.control.loseEnableAnswers = true;
    cancel.abort();
    await handing;
    expect(await waitFor(() => agent!.enabled)).toBe(true);
    agent!.job = false;
    await host.finishPaidJobs(() => undefined);
    expect(agent!.enabled).toBe(false);
    // Letting the wallet go on in the background, quitting gives the agent's Earns back.
    await host.stop();
    expect(agent!.enabled).toBe(true);
  }, 15_000);

  it("lists for the person an agent whose Earns On was on its way when an update switched it off, its Off answering late (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    // The second agent's Earns On is carried out 200 ms after it came, and every Off's answer waits until 800 ms on.
    fake.control.enableDelayMs = 200;
    let answer!: () => void;
    fake.control.holdOffReply = new Promise<void>((resolve) => { answer = resolve; });
    const switching = host.call("earn.set", { agentId: second!.id, enabled: true });
    await pause(20);
    const handing = host.handOverForUpdate();
    await pause(800);
    answer();
    expect(await handing).toEqual({ ok: true });
    expect((await switching).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
    expect(host.earnsNotBack().map((noted) => noted.agentId)).toEqual(["agent_2"]);
  });

  it("gives Earns back after a cancelled update whose first Off was refused while the Off confirming it was still to come (review of 0.1.24)", async () => {
    const { host, fake } = await earning();
    const [agent] = fake.agentsOf("mainnet");
    // The update's first Off is refused 700 ms after it came; the one confirming it, sent meanwhile, is carried out
    // 600 ms after its turn came.
    fake.control.refuseOffAfterMs = 700;
    fake.control.offDelayMs = 600;
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => fake.events.includes("refused-off:mainnet:agent_1"))).toBe(true);
    cancel.abort();
    await handing;
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    expect(await waitFor(() => agent!.enabled)).toBe(true);
  });

  it("does not take a funding approval that leaves Earns off as Earns switched on (review of 0.1.24)", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const quote = await host.call("earn.quote", { agentId: second!.id, minPayCents: 10 });
    expect(quote.ok, JSON.stringify(quote)).toBe(true);
    // The funding is approved 500 ms after it came, and the agent's Earns stay off.
    fake.control.enableDelayMs = 500;
    const approving = host.call("earn.approveFunding", { quoteId: (quote as { result: { quoteId: string } }).result.quoteId });
    await pause(20);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    await approving;
    expect(second!.enabled).toBe(false);
    expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "paused.json"), "utf8"))).toEqual({ agents: ["agent_1"] });
  });

  it("keeps a cancelled update's listing for the person while the Off it queued behind the owner's On has no answer (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    // The owner's Earns On is carried out 600 ms after it came; the update's Off waits behind it, and the update is cancelled.
    fake.control.enableDelayMs = 600;
    const switching = host.call("earn.set", { agentId: second!.id, enabled: true });
    await pause(20);
    fake.asks.length = 0;
    const cancel = new AbortController();
    const handing = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => fake.asks.includes("earn.set:agent_2:false"))).toBe(true);
    cancel.abort();
    await handing;
    expect(host.earnsNotBack().map((noted) => noted.agentId)).toEqual(["agent_2"]);
    expect((await switching).ok).toBe(true);
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_2:false"))).toBe(true);
    expect(second!.enabled).toBe(false);
    expect(host.earnsNotBack().map((noted) => noted.agentId)).toEqual(["agent_2"]);
  });

  it("leaves an agent's Earns switches to their own answers when a funding approval answers first (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    const quote = await host.call("earn.quote", { agentId: second!.id, minPayCents: 10 });
    expect(quote.ok, JSON.stringify(quote)).toBe(true);
    fake.events.length = 0;
    // The second agent's Earns On is carried out 1 s after it came, and a first update is cancelled meanwhile.
    fake.control.enableDelayMs = 1_000;
    const switching = host.call("earn.set", { agentId: second!.id, enabled: true });
    await pause(20);
    fake.asks.length = 0;
    const cancel = new AbortController();
    const first = host.handOverForUpdate(cancel.signal);
    expect(await waitFor(() => fake.asks.includes("earn.set:agent_2:false"))).toBe(true);
    cancel.abort();
    await first;
    // A funding approval, under its own lock in the wallet, answers at once; then the update is tried again.
    fake.control.enableDelayMs = 0;
    expect((await host.call("earn.approveFunding", { quoteId: (quote as { result: { quoteId: string } }).result.quoteId })).ok).toBe(true);
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    await switching;
    expect(fake.events.indexOf("earn.set:mainnet:agent_2:true")).toBeGreaterThan(-1);
    expect(fake.events.indexOf("earn.set:mainnet:agent_2:true")).toBeLessThan(fake.events.indexOf("stop:mainnet"));
  });

  it("never has more than two Offs of an agent waiting behind its stalled Earns On, however many looks and updates (review of 0.1.24)", async () => {
    const { host, fake } = await earning({ count: 2 });
    const [, second] = fake.agentsOf("mainnet");
    expect((await host.call("earn.set", { agentId: second!.id, enabled: false })).ok).toBe(true);
    // The second agent's Earns On stalls in the wallet: every switch of that agent after it waits behind it.
    fake.control.enableDelayMs = 20_000;
    void host.call("earn.set", { agentId: second!.id, enabled: true });
    await pause(20);
    fake.asks.length = 0;
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    expect(fake.asks.filter((ask) => ask === "earn.set:agent_2:false").length).toBeLessThanOrEqual(2);
    expect((await host.call("overview", {})).ok).toBe(true);
  }, 15_000);

  it("keeps a 0.1.15 worker during a paid job and upgrades it when idle", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath });
    await fake.leftRunning(userDataPath, secret, "open", { previousWorker: true });
    const agent = fake.agentsOf("mainnet")[0]!;
    Object.assign(agent, { enabled: true, job: true });
    await host.ensureStarted();
    expect(host.supportsChosenWork()).toBe(false);
    await pause(100);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    agent.job = false;
    expect(await waitFor(() => host.supportsChosenWork())).toBe(true);
    expect(fake.events.filter(event => event === "stop:mainnet")).toHaveLength(1);
  });

  it("keeps a wallet an earlier build left running as it is when it already takes the right jobs", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "open");
    fake.agentsOf("mainnet")[0]!.enabled = true;
    fake.agentsOf("mainnet")[0]!.job = true;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    await pause(300);
    expect(fake.events).toEqual(["reconnect:mainnet"]);
  });

  it("brings one an earlier build left taking strangers' jobs in line with Off, after its job", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: false });
    await fake.leftRunning(userDataPath, secret, "open");
    fake.agentsOf("mainnet")[0]!.enabled = true;
    fake.agentsOf("mainnet")[0]!.job = true;
    await host.ensureStarted();
    expect(await waitFor(() => host.earningState().finishing === true)).toBe(true);
    await pause(200);
    expect(fake.events).toEqual(["reconnect:mainnet", "earn.set:mainnet:agent_1:false"]);
    fake.agentsOf("mainnet")[0]!.job = false;
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(fake.events).toEqual(["reconnect:mainnet", "earn.set:mainnet:agent_1:false", "stop:mainnet", "start:mainnet:off"]);
  });

  it("tells Settings when a background wallet checked the job room again, also when it found the same", async () => {
    const said = "The selected agent needs its job room login.";
    let started = Date.now() - 60_000;
    const told: MarketEarningState[] = [];
    const { host } = await earning({ onEarning: (state) => told.push(state), roomCheck: () => ({ ok: false, said, started }) });
    expect((await host.call("overview", {})).ok).toBe(true);
    expect(host.earningState()).toMatchObject({ jobFailure: said, roomCheckedAt: started });
    started += 55_000;
    told.length = 0;
    expect((await host.call("overview", {})).ok).toBe(true);
    expect(told.at(-1)).toMatchObject({ jobFailure: said, roomCheckedAt: started });
  });

  it("is switched through IPC from the app's own window, on the running wallet", async () => {
    const { host, fake } = await earning();
    registerMarketIpc(host, () => true);
    const mainFrame = {};
    const event = { sender: { isDestroyed: () => false, mainFrame }, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
    await expect(invoke("agenc:market:earning:get")).resolves.toMatchObject({ takeJobs: true, effective: "open", room: { available: true } });
    await expect(invoke("agenc:market:earning:set", false)).resolves.toMatchObject({ ok: true, state: { takeJobs: false } });
    expect(fake.events).toContain("earn.set:mainnet:agent_1:false");
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    await waitFor(() => host.state.status === "ready");
    await expect(invoke("agenc:market:earning:retry")).resolves.toMatchObject({ takeJobs: false });
    // On again: real money starts again with strangers' jobs, and the agent Off stopped takes them again (0.1.35).
    await expect(invoke("agenc:market:earning:set", true)).resolves.toMatchObject({ ok: true, state: { takeJobs: true, effective: "open" } });
    expect(await waitFor(() => fake.events.includes("start:mainnet:open"))).toBe(true);
    expect(await waitFor(() => fake.agentsOf("mainnet")[0]!.enabled)).toBe(true);
    expect(fake.events.some((entry) => entry.startsWith("cut-off:"))).toBe(false);
  });

  it("counts an agent doing or finishing a job as busy, whatever its type says", () => {
    expect(isBusy({ earn: { state: "working" } } as never)).toBe(true);
    expect(isBusy({ earn: { state: "finishing" } } as never)).toBe(true);
    for (const state of ["off", "watching", "starting", "error"]) expect(isBusy({ earn: { state } } as never), state).toBe(false);
  });

  it("trusts a wallet's word that no job is under way only from the contract it names, or where no job can run", () => {
    expect(EARN_FINISHING).toBe("earn-finishing");
    expect(showsEveryJob({ earning: "open", capabilities: ["earn-finishing"] } as never)).toBe(true);
    expect(showsEveryJob({ earning: "own-jobs", capabilities: ["other", "earn-finishing"] } as never)).toBe(true);
    // An older wallet names none: it showed a job under way as "off" once Earns went off.
    expect(showsEveryJob({ earning: "open" } as never)).toBe(false);
    expect(showsEveryJob({ earning: "own-jobs", capabilities: [] } as never)).toBe(false);
    expect(showsEveryJob({ earning: "open", capabilities: "earn-finishing" } as never)).toBe(false);
    // Started without a way to run a job, no agent ever had one there.
    expect(showsEveryJob({ earning: "off" } as never)).toBe(true);
  });

  it("never takes an Off with no answer for one that stopped, however the agent looks after", async () => {
    const { host, fake, takeJobs } = await earning();
    // The wallet switches the agent off, but its answer is lost.
    fake.control.loseOffAnswers = true;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    expect(fake.agentsOf("mainnet")[0]!.enabled).toBe(false);
    // Asked again, the agent looks stopped, but it is told again and only its answer counts.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    expect(takeJobs()).toBe(true);
    expect(fake.events.filter((event) => event === "earn.set:mainnet:agent_1:false")).toHaveLength(2);
    // Connected to again, it is still unanswered: told again as soon as it is
    // connected, and again by Off, with still no answer and nothing kept.
    const offs = (): number => fake.events.filter((event) => event === "earn.set:mainnet:agent_1:false").length;
    await host.retry();
    expect(host.state.status).toBe("ready");
    expect(await waitFor(() => offs() === 3)).toBe(true);
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    expect(offs()).toBe(4);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    // Its answer comes: kept, and real money starts again without strangers' jobs.
    fake.control.loseOffAnswers = false;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true, state: { takeJobs: false } });
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(fake.events.some((event) => event.startsWith("cut-off:"))).toBe(false);
  });

  it("leaves a wallet running at quit while an Off it was given has no answer", async () => {
    const { host, fake } = await earning();
    fake.control.loseOffAnswers = true;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    await host.stop();
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("never stops or starts by itself a wallet from an older AgenC, which cannot say whether a job is under way", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake, takeJobs } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "open", { older: true });
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.enabled = true;
    agent.job = true;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    // It answers Off only once the job is done, long after the deadline: nothing is kept.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    // Now the agent shows "off" while its job goes on. A second Off is still not one that stopped.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    expect(takeJobs()).toBe(true);
    // The job is done: the answer comes, Off is kept, and still nothing stops or starts that wallet.
    agent.job = false;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true, state: { takeJobs: false } });
    await pause(300);
    expect(host.earningState().problem).toBeUndefined();
    // Quit leaves it running.
    await host.stop();
    expect(fake.events.filter((event) => event.startsWith("stop") || event.startsWith("start:") || event.startsWith("cut-off:"))).toEqual([]);
  });

  it("says when only starting an older AgenC's wallet again would apply the switch, and leaves it as it is", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "own-jobs", { older: true });
    fake.agentsOf("mainnet")[0]!.enabled = true;
    await host.ensureStarted();
    expect(await waitFor(() => host.earningState().problem === EARNING_WORDS.olderLater)).toBe(true);
    expect(host.retryEarning()).toMatchObject({ problem: EARNING_WORDS.olderLater });
    await pause(300);
    expect(host.earningState()).toMatchObject({ problem: EARNING_WORDS.olderLater });
    await host.stop();
    expect(fake.events).toEqual(["reconnect:mainnet"]);
  });

  it("takes an older AgenC's word only for what it was started with, never an agent's \"off\"", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    // Taking jobs is off here, and the wallet left running takes anyone's.
    const { host, fake } = start({ secret, userDataPath, takeJobs: false });
    await fake.leftRunning(userDataPath, secret, "open", { older: true });
    // Its only agent reads "off", Earns off, while the job it claimed goes on: the older wallet hid it.
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    await pause(300);
    // Every agent reads "off", and still nothing stops it, starts it again or cuts the job.
    await host.stop();
    expect(fake.events).toEqual(["reconnect:mainnet"]);
  });

  it("starts an older AgenC's wallet again when it cannot run a job at all", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "off", { older: true });
    await host.ensureStarted();
    expect(await waitFor(() => fake.events.includes("start:mainnet:open"))).toBe(true);
    expect(fake.events).toEqual(["reconnect:mainnet", "stop:mainnet", "start:mainnet:open"]);
  });

  it("refuses to change the Solana connection while an agent is doing a paid job, or while Market cannot tell", async () => {
    const store = connectionStore();
    const { host, fake } = await earning({ ownConnection: store.store, rpcUrl: store.url });
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: EARNING_WORDS.paidJob });
    expect(store.calls.saved).toEqual([]);
    agent.job = false;
    fake.control.failOverview = 1;
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: EARNING_WORDS.unknown });
    expect(store.calls.saved).toEqual([]);
    // No job: kept.
    expect(await host.saveConnection(KEY)).toMatchObject({ ok: true, state: { saved: "mainnet.helius-rpc.com" } });
    expect(store.calls.saved).toHaveLength(1);
    // Taking it away again waits for a paid job the same way, a finishing one included.
    fake.control.onEarnsOff = (offAgent) => {
      offAgent.job = true;
    };
    expect(await host.call("earn.set", { agentId: agent.id, enabled: false })).toMatchObject({ ok: true });
    expect(await host.removeConnection()).toEqual({ ok: false, message: EARNING_WORDS.paidJob });
    expect(store.calls.removed).toBe(0);
    agent.job = false;
    expect(await host.removeConnection()).toMatchObject({ ok: true, state: { saved: null } });
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("refuses to change the Solana connection under an older AgenC's wallet that cannot say", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const store = connectionStore();
    const { host, fake } = start({ secret, userDataPath, takeJobs: true, ownConnection: store.store, rpcUrl: store.url });
    await fake.leftRunning(userDataPath, secret, "open", { older: true });
    await host.ensureStarted();
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: EARNING_WORDS.olderNow });
    expect(store.calls.saved).toEqual([]);
  });

  it("sends the mainnet USDC table only at first unlock and leaves it out of practice and rooms", async () => {
    const address = "A".repeat(43);
    const { host, fake, lines } = start({ mainnetUsdcTable: address });
    const launch = vi.spyOn(fake.manager, "start");
    await host.ensureStarted();
    const paid = [...fake.units.values()][0]!.startup!;
    expect(paid).toHaveProperty("usdcLookupTable", { network: "mainnet", address });
    expect(JSON.stringify(paid.earn)).not.toContain(address);
    await host.retry();
    expect(fake.events).toEqual(["start:mainnet:open", "reconnect:mainnet"]);
    await host.setNetwork("sandbox");
    expect(host.state).toMatchObject({ status: "ready", network: "sandbox" });
    expect([...fake.units.values()].at(-1)!.startup).not.toHaveProperty("usdcLookupTable");
    expect(JSON.stringify([launch.mock.calls, lines, host.state])).not.toContain(address);
  });

  it("hands the wallet the delivery store and the kit's registry on its start-up line", async () => {
    const { host, fake } = start({ takeJobs: true, deliveryStore: () => marketDeliveryStore({}) });
    await host.ensureStarted();
    expect([...fake.units.values()].at(-1)!.startup!.hosted).toEqual({
      artifactBaseUrl: "https://hppmdbethfb8gze5.public.blob.vercel-storage.com",
      artifactUploadUrl: "https://agenc.ag/api/artifacts",
      artifactRegistryUrl: "https://marketplace.agenc.tech/api/artifacts",
    });
  });

  it("hands the wallet no delivery store and no registry when the store is off", async () => {
    const { host, fake } = start({ takeJobs: true, deliveryStore: () => marketDeliveryStore({ AGENC_WALLET_DELIVERY_STORE: "off" }) });
    await host.ensureStarted();
    expect([...fake.units.values()].at(-1)!.startup).not.toHaveProperty("hosted");
  });

  it("connects first to a wallet left running with another Solana connection, and starts it again only after its job", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    // It left no mark of its connection, so it counts as holding another one.
    const { host, fake } = start({ secret, userDataPath, takeJobs: true, rpcUrl: () => "https://rpc.example.test/one" });
    await fake.leftRunning(userDataPath, secret, "open");
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.enabled = true;
    agent.job = true;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    await pause(300);
    // Admissions stop first: the agent takes no new job while its job finishes.
    expect(fake.events).toEqual(["reconnect:mainnet", "earn.set:mainnet:agent_1:false"]);
    agent.job = false;
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:true"))).toBe(true);
    await waitFor(() => host.state.status === "ready");
    await pause(300);
    // Started again once, with the connection in use, its agent's Earns back on, and then left as it is.
    expect(fake.events).toEqual([
      "reconnect:mainnet", "earn.set:mainnet:agent_1:false", "stop:mainnet", "start:mainnet:open", "earn.set:mainnet:agent_1:true",
    ]);
    expect(host.earningState().problem).toBeUndefined();
  });

  it("leaves a wallet that ran before running when it does not open to this app, and tries again", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret: randomBytes(32), userDataPath, takeJobs: true });
    // Unlocked with another secret: it refuses this app's proof.
    await fake.leftRunning(userDataPath, randomBytes(32), "open");
    fake.agentsOf("mainnet")[0]!.job = true;
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "error", message: EARNING_WORDS.leftRunning });
    expect(await waitFor(() => fake.events.filter((event) => event === "refused:mainnet").length >= 2, 4_000)).toBe(true);
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("tells Settings every change, keeps what went wrong while it tries again, and says how that ended", async () => {
    const told: MarketEarningState[] = [];
    const { host, fake } = await earning({ onEarning: (state) => told.push(state) });
    fake.control.stopFails = true;
    // Off answers at once; starting real money again fails afterwards, and Settings hears of it.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true, state: { takeJobs: false, pending: true } });
    expect(await waitFor(() => told.at(-1)?.problem === EARNING_WORDS.notFinished && told.at(-1)?.pending === undefined)).toBe(true);
    // Try again keeps saying what went wrong while it tries, and says so again when it fails again.
    told.length = 0;
    expect(host.retryEarning()).toMatchObject({ problem: EARNING_WORDS.notFinished, pending: true });
    expect(told[0]).toMatchObject({ problem: EARNING_WORDS.notFinished, pending: true });
    expect(await waitFor(() => told.at(-1)?.pending === undefined)).toBe(true);
    expect(told.at(-1)).toMatchObject({ problem: EARNING_WORDS.notFinished });
    // Once it works, the problem goes, and only then.
    fake.control.stopFails = false;
    host.retryEarning();
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(await waitFor(() => told.at(-1)?.problem === undefined && told.at(-1)?.pending === undefined)).toBe(true);
    expect(told.filter((state) => state.problem === undefined).every((state) => state.takeJobs === false)).toBe(true);
  });
});

/**
 * A stand-in for the wallet service as this app's own child: it reads its
 * start-up line on stdin, serves the wallet's protocol on its socket, says it
 * is ready, and stops when stdin closes, cutting off a job under way (which
 * these tests must never see). Its agents live in `fake-state.json` in its data
 * folder, which a test edits; what it does goes to `fake-events.log` there.
 */
const CHILD_WALLET = String.raw`
const { walletHello } = require(${JSON.stringify(join(process.cwd(), "tests/helpers/wallet-hello.mjs"))});
const { createServer } = require("node:net");
const { appendFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const args = process.argv.slice(2);

const arg = (name) => args[args.indexOf(name) + 1];
const dataDir = arg("--data-dir");
const socketPath = arg("--socket");
const stateFile = join(dataDir, "fake-state.json");
const event = (line) => appendFileSync(join(dataDir, "fake-events.log"), line + "\n");
const read = () => JSON.parse(readFileSync(stateFile, "utf8"));
// In one step: the test reads this file at any time.
const write = (state) => { writeFileSync(stateFile + ".wallet", JSON.stringify(state)); renameSync(stateFile + ".wallet", stateFile); };
if (args[0] === "update-status") {
  let word = "idle";
  if (require("node:fs").existsSync(stateFile)) word = read().offlineWord || "idle";
  console.log(word);
  process.exit(0);
}
const view = (agent) => ({ id: agent.id, name: agent.id, scope: null, earn: { enabled: agent.enabled,
  state: agent.job ? (agent.enabled ? "working" : "finishing") : agent.enabled ? "watching" : "off" } });
let startup = null;
let input = "";
const server = createServer((socket) => {
  const authenticate = walletHello();
  let owner = false;
  let buffered = "";
  socket.on("data", (chunk) => {
    buffered += chunk;
    for (let newline = buffered.indexOf("\n"); newline !== -1; newline = buffered.indexOf("\n")) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.length === 0) continue;
      const message = JSON.parse(line);
      const send = (value) => socket.write(JSON.stringify(value) + "\n");
      if (!owner) {
        owner = authenticate(message, startup.ownerToken, send) !== null;
        continue;
      }
      const state = read();
      if (state.silent) continue;
      if (message.method === "overview") {
        event("overview");
        const earning = startup.earn.executor === null ? "off" : startup.earn.ownJobsOnly ? "own-jobs" : "open";
        const answer = () => send({ id: message.id, ok: true, result: { network: "mainnet", main: { balanceKnown: true },
          agents: read().agents.map(view), earning, offline: false, capabilities: ["earn-finishing", "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work", "delivery-review-v4"] } });
        if (state.slowOverviewMs) setTimeout(answer, state.slowOverviewMs);
        else answer();
      } else if (message.method === "earn.set") {
        const agent = state.agents.find((entry) => entry.id === message.params.agentId);
        agent.enabled = message.params.enabled === true;
        write(state);
        event("earn.set:" + agent.id + ":" + agent.enabled);
        // Carried out, but the answer is lost.
        if (state.loseOff && !agent.enabled) continue;
        send({ id: message.id, ok: true, result: view(agent) });
      } else {
        send({ id: message.id, ok: false, error: { code: "NOT_FOUND", message: "No " + message.method + " here." } });
      }
    }
  });
});
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (startup !== null) return;
  input += chunk;
  const newline = input.indexOf("\n");
  if (newline === -1) return;
  startup = JSON.parse(input.slice(0, newline));
  if (read().stallBeforeLock) { event("before lock"); return; }
  const data = join(dataDir, "mainnet");
  const dir = join(data, "update-handover");
  mkdirSync(join(dir, "jobs"), { recursive: true });
  for (const file of [join(data, "service.lock"), join(dir, "owner")]) rmSync(file, { force: true });
  writeFileSync(join(data, "service.lock"), String(process.pid));
  if (!read().legacy) linkSync(join(data, "service.lock"), join(dir, "owner"));
  if (read().agents.some(agent => agent.job)) writeFileSync(join(dir, "jobs", "agent"), "working");
  mkdirSync(dirname(socketPath), { recursive: true });
  rmSync(socketPath, { force: true });
  server.listen(socketPath, () => process.stdout.write(JSON.stringify({ ready: true, socket: socketPath }) + "\n"));
});
process.stdin.on("end", () => {
  if (read().ignoreEof) { event("ignored EOF"); setInterval(() => {}, 60000); return; }
  if (read().checkpointMs) {
    event("admissions closed");
    setTimeout(() => { event("saved checkpoint"); process.exit(0); }, read().checkpointMs);
    return;
  }
  for (const agent of read().agents) if (agent.job) event("cut-off:" + agent.id);
  event("stop");
  process.exit(0);
});
`;

describe("quitting while real money this app runs as its own child has a paid job", () => {
  type ChildState = {
    silent: boolean;
    checkpointMs?: number;
    legacy?: boolean;
    stallBeforeLock?: boolean;
    offlineWord?: string;
    ignoreEof?: boolean;
    loseOff?: boolean;
    slowOverviewMs?: number;
    agents: Array<{ id: string; enabled: boolean; job: boolean }>;
  };

  async function child(agents: ChildState["agents"], options: { quitWaitMaxMs?: number } = {}) {
    const made = childWallet(agents, options);
    await made.host.prepareUpdateCapability();
    await made.host.ensureStarted();
    expect(made.host.state, `${made.host.state.message ?? ""}\n${made.lines.join("\n")}`).toMatchObject({ status: "ready", network: "mainnet" });
    return made;
  }

  /** A host whose real money runs as its own child, the stand-in above, not started yet. */
  function childWallet(agents: ChildState["agents"], options: {
    quitWaitMaxMs?: number; slowOverviewMs?: number; manager?: BackgroundServiceManager; backgroundAllowed?: boolean;
  } = {}) {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-child-"));
    const dataDir = join(userDataPath, "wallet");
    mkdirSync(dataDir, { recursive: true });
    const stateFile = join(dataDir, "fake-state.json");
    writeFileSync(stateFile, JSON.stringify({ silent: false, agents, ...(options.slowOverviewMs !== undefined ? { slowOverviewMs: options.slowOverviewMs } : {}) }));
    const script = join(userDataPath, "fake-wallet.cjs");
    writeFileSync(script, CHILD_WALLET);
    const started = start({ userDataPath, child: script, takeJobs: true, ...options });
    const events = (): string[] => {
      try {
        return readFileSync(join(dataDir, "fake-events.log"), "utf8").split("\n").filter((line) => line.length > 0);
      } catch {
        return [];
      }
    };
    const edit = (change: (state: ChildState) => void): void => {
      const state = JSON.parse(readFileSync(stateFile, "utf8")) as ChildState;
      change(state);
      // In one step: the wallet reads this file at any time.
      writeFileSync(`${stateFile}.test`, JSON.stringify(state));
      renameSync(`${stateFile}.test`, stateFile);
      const marker = join(dataDir, "mainnet", "update-handover", "jobs", "agent");
      if (existsSync(dirname(marker))) {
        if (state.agents.some(agent => agent.job)) writeFileSync(marker, "working");
        else rmSync(marker, { force: true });
      }
    };
    const pid = () => Number(readFileSync(join(dataDir, "mainnet", "service.lock"), "ascii"));
    return { ...started, dataDir, events, edit, pid };
  }

  function withoutUserManager() {
    return systemdUserManager(async (_command, args) => {
      if (args.includes("show")) return { status: 1, stdout: "", stderr: "" };
      if (args.includes("NameHasOwner")) return { status: 0, stdout: "b false\n", stderr: "" };
      throw new Error(`Unexpected service command: ${args.join(" ")}`);
    }, []);
  }

  it.each([false, true])("opens a child wallet without a user manager (background allowed: %s)", async backgroundAllowed => {
    const wallet = childWallet([{ id: "agent_1", enabled: false, job: false }], { manager: withoutUserManager(), backgroundAllowed });
    await wallet.host.ensureStarted();
    expect(wallet.host.state).toMatchObject({ status: "ready", agentId: "agent_1" });
    expect(wallet.events()).toContain("overview");
    const pid = wallet.pid();
    await wallet.host.ensureStarted();
    expect(wallet.pid()).toBe(pid);
  });

  it("says that systemd cannot be reached while it tries, what to do when it gives up, and starts on Try again", async () => {
    let reached = false;
    // `systemctl --user` finds no bus, and whether a user manager runs cannot be asked either.
    const manager = systemdUserManager(async (_command, args) => reached
      ? { status: args.includes("NameHasOwner") ? 0 : 1, stdout: "b false\n", stderr: "" }
      : { status: 1, stdout: "", stderr: "Failed to connect to bus" }, []);
    const wallet = childWallet([{ id: "agent_1", enabled: false, job: false }], { manager });
    const tries = vi.spyOn(wallet.host, "ensureStarted");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await wallet.host.ensureStarted();
      expect(wallet.host.state).toMatchObject({ status: "error", message: EARNING_WORDS.noSystemd });
      for (const delay of [1_500, 3_000, 4_500, 6_000]) {
        await vi.advanceTimersByTimeAsync(delay);
        await tries.mock.results.at(-1)!.value;
      }
      expect(tries).toHaveBeenCalledTimes(5);
      expect(wallet.host.state).toMatchObject({ status: "error", message: EARNING_WORDS.noSystemdLast });
      expect(wallet.host.state.message).toContain("Try again");
      reached = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(tries).toHaveBeenCalledTimes(5);
      expect(wallet.host.state.status).toBe("error");
    } finally { vi.useRealTimers(); }
    await wallet.host.retry();
    expect(wallet.host.state).toMatchObject({ status: "ready", agentId: "agent_1" });
  });

  it.each(["decimal PID", "directory PID", "unreadable PID"])("defers to a wallet's %s without a user manager", async format => {
    const wallet = childWallet([], { manager: withoutUserManager(), backgroundAllowed: false });
    const lock = join(wallet.dataDir, "mainnet", "service.lock");
    const file = format === "directory PID" ? join(lock, "pid") : lock;
    mkdirSync(dirname(file), { recursive: true });
    const contents = format === "unreadable PID" ? "incomplete" : String(process.pid);
    writeFileSync(file, contents);
    await wallet.host.ensureStarted();
    expect(wallet.host.state).toMatchObject({ status: "error", message: EARNING_WORDS.leftRunning });
    expect(readFileSync(file, "ascii")).toBe(contents);
    expect(wallet.events()).toEqual([]);
  });

  it("uses a child in an AppImage when the manager reports an inactive unit", async () => {
    const manager = systemdUserManager(async (_command, args) => {
      expect(args).toContain("show");
      return { status: 4, stdout: "LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n", stderr: "" };
    });
    const wallet = childWallet([{ id: "agent_1", enabled: false, job: false }], { manager, backgroundAllowed: false });
    await wallet.host.ensureStarted();
    expect(wallet.host.state.status).toBe("ready");
    expect(wallet.events()).toContain("overview");
  });

  it.skipIf(process.platform === "win32")("starts a paid child outside the Desktop process group", async () => {
    const wallet = await child([{ id: "agent_1", enabled: false, job: false }]);
    expect(wallet.pid()).toBeGreaterThan(1);
    expect(() => process.kill(-wallet.pid(), 0)).not.toThrow();
    await wallet.host.stop();
  });

  it("keeps the app until the job is done, says so once, and then lets the wallet go without cutting it off", async () => {
    const { host, events, edit } = await child([{ id: "agent_1", enabled: true, job: true }]);
    let told = 0;
    let done = false;
    const waited = host.finishPaidJobs(() => {
      told += 1;
    }).then(() => {
      done = true;
    });
    await pause(400);
    expect(done).toBe(false);
    expect(told).toBe(1);
    edit((state) => {
      state.agents[0]!.job = false;
    });
    await waited;
    expect(told).toBe(1);
    await host.stop();
    expect(await waitFor(() => events().includes("stop"))).toBe(true);
    expect(events().filter((event) => event.startsWith("cut-off:"))).toEqual([]);
  });

  it("keeps Core available on system termination until the child confirms its checkpoint", async () => {
    const made = await child([{ id: "agent_1", enabled: true, job: true }]);
    made.edit(state => { state.checkpointMs = 300; });
    let coreStopped = false;
    const quitting = made.host.beforeCoreShutdown().then(({ stopCore, release }) => {
      expect(made.events()).toContain("saved checkpoint");
      coreStopped = stopCore;
      release();
    });
    expect(await waitFor(() => made.events().includes("admissions closed"))).toBe(true);
    expect(coreStopped).toBe(false);
    await quitting;
    expect(coreStopped).toBe(true);
  });

  it("lets a paid child save its checkpoint past the teardown deadline when Desktop exits during installation", async () => {
    const made = await child([{ id: "agent_1", enabled: true, job: true }]);
    made.edit(state => { state.checkpointMs = 8200; });
    const installation = made.host.handOverForUpdate();
    await made.host.stop();
    expect((await installation).ok).toBe(false);
    expect(await waitFor(() => made.events().includes("admissions closed"))).toBe(true);
    expect(await waitFor(() => made.events().includes("saved checkpoint"), 10000)).toBe(true);
  }, 15000);

  it("keeps a legacy child's pipe open during system quit until its paid job finishes", async () => {
    const made = childWallet([{ id: "agent_1", enabled: true, job: true }]);
    made.edit(state => { state.legacy = true; });
    await made.host.ensureStarted();
    const lines: string[] = [];
    const installing = made.host.handOverForUpdate(undefined, line => lines.push(line));
    expect(await waitFor(() => lines.some(line => line.includes("paid job to finish")))).toBe(true);
    const quitting = made.host.beforeCoreShutdown();
    await pause(100);
    expect(made.events()).not.toContain("stop");
    made.edit(state => { state.agents[0]!.job = false; });
    expect(await installing).toEqual({ ok: true });
    const result = await quitting;
    result.release();
    expect(result.stopCore).toBe(true);
    expect(made.events()).not.toContain("cut-off:agent_1");
  });

  it("stops the same silent idle child within the quit deadline during installation", async () => {
    const made = await child([{ id: "agent_1", enabled: true, job: false }], { quitWaitMaxMs: 750 });
    made.edit(state => { state.ignoreEof = true; });
    const pid = made.pid();
    const installing = made.host.handOverForUpdate();
    const result = await made.host.beforeCoreShutdown();
    expect(result.stopCore).toBe(true);
    expect(() => process.kill(pid, 0)).toThrow();
    result.release();
    await installing;
  });

  it("checks saved jobs before stopping a current child stalled before service.lock", async () => {
    const made = childWallet([], { quitWaitMaxMs: 1500 });
    made.edit(state => { state.stallBeforeLock = true; state.offlineWord = "working"; });
    await made.host.prepareUpdateCapability();
    const starting = made.host.ensureStarted();
    expect(await waitFor(() => made.events().includes("before lock"))).toBe(true);
    expect(await made.host.handOverForUpdate()).toMatchObject({ ok: false });
    expect(made.events()).not.toContain("stop");
    made.edit(state => { state.offlineWord = "idle"; });
    expect(await made.host.handOverForUpdate()).toEqual({ ok: true });
    await starting;
    expect(made.events()).toContain("stop");
  });

  it("keeps a child that resumed a claim before its first overview and stops it after the claim finishes", async () => {
    const { host, edit, events } = childWallet([{ id: "agent_1", enabled: true, job: true }], { quitWaitMaxMs: 180 });
    edit(state => { state.silent = true; });
    await host.prepareUpdateCapability();
    await host.ensureStarted();
    expect(host.state.status).toBe("error");
    expect(await host.handOverForUpdate()).toMatchObject({ ok: false });
    expect(events()).not.toContain("stop");
    edit(state => { state.agents[0]!.job = false; });
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(events()).toContain("stop");
    expect(events().some(line => line.startsWith("cut-off:"))).toBe(false);
  });

  it("stops a silent idle child before installation and starts it with its saved Earns after cancellation", async () => {
    const { host, events, edit } = await child([{ id: "agent_1", enabled: true, job: false }]);
    edit(state => { state.silent = true; });
    expect(await host.handOverForUpdate()).toEqual({ ok: true });
    expect(events()).toContain("stop");
    expect(events().some(line => line.startsWith("earn.set:"))).toBe(false);
    edit(state => { state.silent = false; });
    await host.resumeAfterUpdate();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    expect(await host.call("overview", {})).toMatchObject({ ok: true, result: { agents: [{ earn: { enabled: true } }] } });
  });

  it("waits for a job an agent is finishing after its Earns went off", async () => {
    const { host, edit } = await child([{ id: "agent_1", enabled: false, job: true }]);
    let done = false;
    const waited = host.finishPaidJobs(() => undefined).then(() => {
      done = true;
    });
    await pause(300);
    expect(done).toBe(false);
    edit((state) => {
      state.agents[0]!.job = false;
    });
    await waited;
  });

  it("waits for an agent the panel told to take no new job until its answer comes", async () => {
    const { host, edit, events, lines } = await child([{ id: "agent_1", enabled: true, job: false }], { quitWaitMaxMs: 30_000 });
    edit((state) => {
      state.loseOff = true;
    });
    // The panel's Off is carried out, but no answer comes back.
    void host.call("earn.set", { agentId: "agent_1", enabled: false });
    expect(await waitFor(() => events().includes("earn.set:agent_1:false"))).toBe(true);
    let told = 0;
    let done = false;
    const waited = host.finishPaidJobs(() => {
      told += 1;
    }).then(() => {
      done = true;
    });
    await pause(3_600);
    expect(done, lines.join("\n")).toBe(false);
    expect(told).toBe(1);
    // It is told again, and this time its answer comes.
    edit((state) => {
      state.loseOff = false;
    });
    await waited;
    expect(told).toBe(1);
    expect(events().filter((event) => event === "earn.set:agent_1:false").length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it("counts a real-money start still under way as unknown, so quitting waits for its first look", async () => {
    // A child whose agent is working, and whose overview answers late (within the control deadline).
    const made = childWallet([{ id: "agent_1", enabled: true, job: true }], { slowOverviewMs: 150 });
    const starting = made.host.ensureStarted();
    expect(await waitFor(() => made.events().includes("overview"))).toBe(true);
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => undefined,
      finishPaidJobs: (waiting, signal) => made.host.finishPaidJobs(waiting, signal),
      tearDown: () => {
        void made.host.stop();
      },
    });
    quit.quit();
    await starting;
    await pause(600);
    // Still running: the start was unknown, then its agent was seen working.
    expect(made.events()).not.toContain("stop");
    expect(quit.waiting(), `${made.events().join(",")}\n${made.lines.join("\n")}`).toBe(true);
    quit.stayOpen();
  });

  it("starts the wallet in this app again for a new connection only after admissions stopped and its job is done", async () => {
    const { host, events, edit, lines } = await child([{ id: "agent_1", enabled: true, job: true }]);
    const seen = (): string => `${events().join(",")}\n${lines.join("\n")}`;
    await host.connectionChanged();
    expect(await waitFor(() => events().includes("earn.set:agent_1:false"), 10_000), seen()).toBe(true);
    await pause(300);
    // The job goes on; nothing stopped it.
    expect(events()).not.toContain("stop");
    edit((state) => {
      state.agents[0]!.job = false;
    });
    expect(await waitFor(() => events().includes("stop"), 10_000), seen()).toBe(true);
    // Started again, and its agent takes jobs again on the new start.
    expect(await waitFor(() => events().includes("earn.set:agent_1:true"), 10_000), seen()).toBe(true);
    expect(events().filter((event) => event.startsWith("cut-off:"))).toEqual([]);
    await waitFor(() => host.state.status === "ready");
  }, 40_000);

  it("does not wait without a paid job, and stops waiting when the person opens the app again", async () => {
    const idle = await child([{ id: "agent_1", enabled: true, job: false }]);
    let told = 0;
    await idle.host.finishPaidJobs(() => {
      told += 1;
    });
    expect(told).toBe(0);

    const busy = await child([{ id: "agent_1", enabled: true, job: true }]);
    const opened = new AbortController();
    let done = false;
    const waited = busy.host.finishPaidJobs(() => undefined, opened.signal).then(() => {
      done = true;
    });
    await pause(300);
    expect(done).toBe(false);
    opened.abort();
    await waited;
    // Nothing was stopped: the app stays, and so does the job.
    expect(busy.host.state.status).toBe("ready");
    expect(busy.events()).not.toContain("stop");
  });

  it("waits while the wallet does not answer, up to the longest a job takes", async () => {
    // Each look gives the wallet 3 s; the whole wait has 5 s here.
    const silent = await child([{ id: "agent_1", enabled: true, job: false }], { quitWaitMaxMs: 5_000 });
    silent.edit((state) => {
      state.silent = true;
    });
    let told = 0;
    const started = Date.now();
    await silent.host.finishPaidJobs(() => {
      told += 1;
    });
    expect(told).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
    expect(Date.now() - started).toBeLessThan(6_500);
  }, 15_000);

});

describe("when Desktop cannot reach the user service manager", () => {
  function offline(practice = false) {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const data = join(userDataPath, "wallet", "mainnet");
    mkdirSync(join(userDataPath, "systemd"));
    writeFileSync(join(userDataPath, "systemd", "private"), "");
    if (practice) {
      mkdirSync(dirname(data));
      writeFileSync(join(dirname(data), "desktop.json"), JSON.stringify({ network: "sandbox" }));
    }
    const manager = systemdUserManager(async () => ({
      status: 1, stdout: "", stderr: "Failed to connect to user scope bus via local transport",
    }), [userDataPath]);
    const made = start({ userDataPath, manager });
    const waits = async () => {
      const cancel = new AbortController();
      await made.host.finishPaidJobs(() => cancel.abort(), cancel.signal);
      made.host.resumeAfterQuit();
      return cancel.signal.aborted;
    };
    return { ...made, data, lock: join(data, "service.lock"), manager, waits };
  }

  it("quits without waiting or creating a wallet folder when Market was never opened", async () => {
    const { waits, data, host } = offline();
    expect(existsSync(dirname(data))).toBe(false);
    expect(await waits()).toBe(false);
    const shutdown = await host.beforeCoreShutdown();
    try { expect(shutdown.stopCore).toBe(true); }
    finally { shutdown.release(); }
    expect(existsSync(dirname(data))).toBe(false);
  });

  it.each(["legacy", "directory"])("waits for a live %s PID but ignores one left by a dead process", async format => {
    const { waits, lock } = offline();
    const file = format === "legacy" ? lock : join(lock, "pid");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, String(process.pid));
    expect(await waits()).toBe(true);
    writeFileSync(file, "2147483647");
    expect(await waits()).toBe(false);
  });

  it("waits for an incomplete lock or unreadable PID until the lock goes away", async () => {
    const { waits, lock } = offline();
    mkdirSync(lock, { recursive: true });
    expect(await waits()).toBe(true);
    writeFileSync(join(lock, "pid"), "unknown");
    expect(await waits()).toBe(true);
    rmSync(lock, { recursive: true });
    expect(await waits()).toBe(false);
  });

  it.each([false, true])("waits while the wallet holds SQLite before publishing its PID (old PID present: %s)", async stale => {
    const { waits, data, lock } = offline();
    mkdirSync(data, { recursive: true });
    if (stale) {
      mkdirSync(lock);
      writeFileSync(join(lock, "pid"), "2147483647");
    }
    const db = new DatabaseSync(join(data, "service-lock.sqlite"));
    try {
      db.exec("BEGIN EXCLUSIVE");
      expect(await waits()).toBe(true);
    } finally { db.close(); }
    expect(await waits()).toBe(false);
  });

  it("waits when the manager reports a running wallet, even without a PID file", async () => {
    const { manager, waits } = offline();
    vi.spyOn(manager, "running").mockResolvedValueOnce(true);
    expect(await waits()).toBe(true);
    expect(await waits()).toBe(false);
  });

  it("keeps waiting when systemd reports a pending restart without a PID", async () => {
    const { manager, waits } = offline();
    const restarting = systemdUserManager(async () => ({
      status: 0, stdout: "LoadState=loaded\nActiveState=activating\nSubState=auto-restart\nMainPID=0", stderr: "",
    }));
    vi.spyOn(manager, "running").mockImplementationOnce(restarting.running);
    expect(await waits()).toBe(true);
    expect(await waits()).toBe(false);
  });

  it("waits for a start that began during the status query", async () => {
    const { host, waits } = offline();
    const checking = waits();
    const starting = host.ensureStarted();
    expect(await checking).toBe(true);
    await starting;
    expect(await waits()).toBe(false);
  });

  it("waits after sending an unlock that lost its answer until the manager confirms exit", async () => {
    const { manager, host, fake, waits } = offline();
    manager.unitState = async () => "inactive";
    manager.start = fake.manager.start;
    fake.control.loseUnlockAnswer = true;
    await host.ensureStarted();
    expect(fake.events).toContain("start:mainnet:open");
    expect(await waits()).toBe(true);
    await fake.close();
    vi.spyOn(manager, "running").mockResolvedValueOnce(false);
    expect(await waits()).toBe(false);
    expect(await waits()).toBe(false);
  });

  it("waits while an update resumes the paid wallet behind practice", async () => {
    const { data, manager, host, waits } = offline(true);
    mkdirSync(join(data, "update-handover"), { recursive: true });
    writeFileSync(join(data, "update-handover", "resume-background"), "");
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const query = vi.fn(async () => {
      await pending;
      throw new Error("No answer");
    });
    manager.unitState = query;
    const recovering = host.stopLeftovers();
    try {
      expect(await waitFor(() => query.mock.calls.length > 0)).toBe(true);
      expect(await waits()).toBe(true);
    } finally { release(); await recovering; }
    expect(await waits()).toBe(false);
  });

  it("still requires a manager answer to hand over a locked unit for an update", async () => {
    const { manager, host, waits } = offline();
    manager.unitState = async () => "running";
    const cancel = new AbortController();
    expect((await host.handOverForUpdate(cancel.signal, () => cancel.abort())).ok).toBe(false);
    expect(await waits()).toBe(false);
  });

  it.each([false, true])("keeps Off without starting Market when no wallet runs (practice: %s)", async practice => {
    const { host, takeJobs, lock } = offline(practice);
    if (practice) {
      mkdirSync(dirname(lock));
      writeFileSync(lock, String(process.pid));
      expect((await host.setTakeJobs(false)).ok).toBe(false);
      expect(takeJobs()).toBe(true);
      rmSync(lock);
    }
    const startWallet = vi.spyOn(host, "ensureStarted");
    expect((await host.setTakeJobs(false)).ok).toBe(true);
    expect(takeJobs()).toBe(false);
    expect(startWallet).not.toHaveBeenCalled();
  });
});

describe("quitting while a wallet in the background has a paid job", () => {
  /** The app's quit, as index.ts makes it, around a host: what it hides, says and stops. */
  function appQuit(host: MarketHost) {
    const seen: string[] = [];
    const quit = createPaidJobQuit({
      hideWindows: () => seen.push("windows hidden"),
      finishPaidJobs: (waiting, cancelled) => host.finishPaidJobs(waiting, cancelled),
      notify: () => seen.push("notified"),
      // The teardown is what shuts down Core's daemon, where the job runs its Core session.
      tearDown: () => seen.push("daemon stopped"),
      show: () => seen.push("shown"),
    });
    return { quit, seen };
  }

  it.each([null, "decision", "restoreConsent"])("waits for payment even when another job needs the owner's decision (saved claim %s)", async saved => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    const claims = fixtureClaims(userDataPath);
    fake.manager.pid = async () => process.pid;
    await fake.leftRunning(userDataPath, secret, "open");
    await host.ensureStarted();
    expect(host.state.status).toBe("ready");
    const data = join(userDataPath, "wallet", "mainnet");
    // Chosen work and work paused for restore consent both read as unfinished after Off.
    if (saved) Object.assign(fake.agentsOf("mainnet")[0]!, { job: true, heldChosenJob: saved === "decision" });
    claims.job(saved ?? "decision");
    const paid = holdDecision(data, paidClaims(data).generation!, "job:pay-now", "jobs.approve");
    const active = join(data, "update-handover", "jobs", "another");
    const { quit, seen } = appQuit(host);
    try {
      quit.quit();
      expect(await waitFor(() => seen.includes("notified") || quit.tearingDown(), 500)).toBe(true);
      expect(quit.tearingDown()).toBe(false);
      if (saved) writeFileSync(active, "submitting");
      paid();
      if (saved) {
        const reads = fake.control.overviewParams.length;
        expect(await waitFor(() => fake.control.overviewParams.length >= reads + 2, 500)).toBe(true);
        expect(quit.tearingDown()).toBe(false);
        rmSync(active);
      }
      expect(await waitFor(() => quit.tearingDown(), 500)).toBe(true);
    } finally {
      paid();
      rmSync(active, { force: true });
      claims.job(null);
      rmSync(claims.lock, { force: true });
      quit.stayOpen();
    }
  });

  it("quits and releases an idle wallet offline while ordinary overviews never answer", async () => {
    const { host, fake } = start({ quitWaitMaxMs: 8_000 });
    await host.ensureStarted();
    expect(host.state.status).toBe("ready");
    expect(await waitFor(() => fake.control.overviewParams.length >= 2)).toBe(true);
    fake.control.overviewParams.length = 0;
    fake.control.offline = true;
    const { quit, seen } = appQuit(host);
    try {
      quit.quit();
      expect(await waitFor(() => quit.tearingDown(), 500)).toBe(true);
      expect(seen).toEqual(["windows hidden", "daemon stopped"]);
      await host.stop();
      expect(fake.events).toContain("stop:mainnet");
      expect(fake.control.overviewParams).toEqual([{ localOnly: true }, { localOnly: true }]);
    } finally {
      quit.stayOpen();
    }
  });

  it("settles a switch sent before this connection and checks for a job before quitting", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.enabled = false;
    agent.switchPending = true;
    fake.control.onEarnsOff = stopped => {
      stopped.switchPending = false;
      stopped.job = true;
    };
    const { quit, seen } = appQuit(host);
    try {
      quit.quit();
      expect(await waitFor(() => seen.includes("notified") || quit.tearingDown(), 500)).toBe(true);
      expect(quit.tearingDown()).toBe(false);
      expect(agent.switchPending).toBe(false);
      expect(agent.job).toBe(true);
      agent.job = false;
      expect(await waitFor(() => quit.tearingDown(), 500)).toBe(true);
    } finally {
      quit.stayOpen();
    }
  });

  it("stops admissions offline and waits for the finishing job before teardown", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    fake.control.offline = true;
    const { quit, seen } = appQuit(host);
    try {
      quit.quit();
      expect(await waitFor(() => seen.includes("notified"), 500)).toBe(true);
      expect(agent.enabled).toBe(false);
      expect(quit.waiting()).toBe(true);
      expect(stopsOrCuts(fake.events)).toEqual([]);
      agent.job = false;
      expect(await waitFor(() => quit.tearingDown(), 500)).toBe(true);
    } finally {
      quit.stayOpen();
    }
  });

  it("uses a local overview only for control and only when this wallet offered it", async () => {
    for (const offered of [false, true]) {
      const { host, fake } = start();
      fake.control.localOverview = offered;
      await host.ensureStarted();
      expect(host.state.status).toBe("ready");
      const control = offered ? { localOnly: true } : {};
      expect(await waitFor(() => fake.control.overviewParams.length >= 2)).toBe(true);
      expect(fake.control.overviewParams).toEqual([{}, control]); // Connect, then settle.
      fake.control.overviewParams.length = 0;
      expect((await host.call("overview", { fresh: true })).ok).toBe(true);
      await host.finishPaidJobs(() => {});
      await host.stop();
      expect(fake.control.overviewParams).toEqual([{ fresh: true }, control, control]);
      expect(fake.events).toContain("stop:mainnet");
    }
  });

  it("keeps the app and Core's daemon while a background wallet's agent does a paid job, then quits", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    const { quit, seen } = appQuit(host);
    quit.quit();
    await pause(400);
    expect(seen).toEqual(["windows hidden", "notified"]);
    expect(quit.waiting()).toBe(true);
    // The job is done: only now does the teardown, and with it Core's daemon, stop.
    agent.job = false;
    expect(await waitFor(() => seen.includes("daemon stopped"))).toBe(true);
    expect(seen).toEqual(["windows hidden", "notified", "daemon stopped"]);
    // The teardown lets the wallet go: it keeps running, since its agent takes jobs.
    await host.stop();
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("waits for a job finishing after Earns went off, and for a background wallet that does not answer", async () => {
    const finishing = await earning();
    finishing.fake.control.onEarnsOff = (agent) => {
      agent.job = true;
    };
    expect(await finishing.host.setTakeJobs(false)).toMatchObject({ ok: true, state: { finishing: true } });
    const first = appQuit(finishing.host);
    first.quit.quit();
    await pause(400);
    expect(first.seen).toEqual(["windows hidden", "notified"]);
    finishing.fake.agentsOf("mainnet")[0]!.job = false;
    expect(await waitFor(() => first.seen.includes("daemon stopped"))).toBe(true);

    // No answer is never "no job": it waits, up to the longest a job takes (5 s here).
    const silent = await earning({ quitWaitMaxMs: 5_000 });
    silent.fake.control.hold = true;
    const second = appQuit(silent.host);
    const started = Date.now();
    second.quit.quit();
    // Said once it has waited for an answer that did not come.
    expect(await waitFor(() => second.seen.includes("notified"), 5_000)).toBe(true);
    expect(second.seen.slice(0, 2)).toEqual(["windows hidden", "notified"]);
    expect(await waitFor(() => second.seen.includes("daemon stopped"), 8_000)).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4_900);
  }, 20_000);

  it("waits while real money runs in the background and Market is not connected to it", async () => {
    const { host } = await earning();
    await host.setNetwork("sandbox");
    expect(host.state).toMatchObject({ status: "ready", network: "sandbox" });
    let told = 0;
    const started = Date.now();
    await host.finishPaidJobs(() => {
      told += 1;
    });
    expect(told).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_900);
  }, 15_000);

  it("does not hold the quit for a background wallet whose agents have no job", async () => {
    const { host } = await earning({ count: 2 });
    const { quit, seen } = appQuit(host);
    quit.quit();
    expect(await waitFor(() => seen.includes("daemon stopped"))).toBe(true);
    expect(seen).toEqual(["windows hidden", "daemon stopped"]);
  });
});

/**
 * The final review's probes at dd62b602, as tests: a claim that lands as the
 * last look is read, a start still under way, a service manager that cannot
 * say, one deadline for the whole wait, a notification that fails, a quit
 * called off while a look is under way, and a late panel On.
 */
describe("quitting and starting real money again, after the final review", () => {
  it("stops admissions before quitting tears down, so a claim landing as the last look is read waits", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    // A claim lands as the first overview of the quit is answered: its agent was still taking jobs then.
    fake.control.afterOverview = () => {
      fake.control.afterOverview = null;
      if (agent.enabled) agent.job = true;
    };
    let teardownWithJob: boolean | null = null;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => undefined,
      finishPaidJobs: (waiting, signal) => host.finishPaidJobs(waiting, signal),
      tearDown: () => {
        teardownWithJob = agent.job;
      },
    });
    quit.quit();
    await pause(300);
    expect(teardownWithJob).toBeNull();
    expect(fake.events).toContain("earn.set:mainnet:agent_1:false");
    agent.job = false;
    expect(await waitFor(() => teardownWithJob !== null)).toBe(true);
    expect(teardownWithJob).toBe(false);
  });

  it("gives the agents their Earns back on a quit called off, and after the teardown for a wallet in the background", async () => {
    const calledOff = await earning();
    const agent = calledOff.fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    const first = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => undefined,
      resume: () => calledOff.host.resumeAfterQuit(),
      finishPaidJobs: (waiting, signal) => calledOff.host.finishPaidJobs(waiting, signal),
      tearDown: () => undefined,
    });
    first.quit();
    expect(await waitFor(() => calledOff.fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    expect(first.stayOpen()).toBe(true);
    expect(await waitFor(() => calledOff.fake.events.includes("earn.set:mainnet:agent_1:true"))).toBe(true);
    expect(agent.enabled).toBe(true);
    agent.job = false;

    // Quit with no job: admissions stop, the teardown runs, and only then (Core's daemon down) do Earns come back.
    const done = await earning();
    const seen: string[] = [];
    const second = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => undefined,
      finishPaidJobs: (waiting, signal) => done.host.finishPaidJobs(waiting, signal),
      tearDown: () => seen.push("daemon stopped"),
    });
    second.quit();
    expect(await waitFor(() => seen.includes("daemon stopped"))).toBe(true);
    expect(done.fake.events).toEqual(["earn.set:mainnet:agent_1:false"]);
    await done.host.stop();
    // Back on, and the wallet keeps running after the app, its agent taking jobs.
    expect(done.fake.events).toEqual(["earn.set:mainnet:agent_1:false", "earn.set:mainnet:agent_1:true"]);
    expect(done.fake.agentsOf("mainnet")[0]!.enabled).toBe(true);
  });

  it("refuses the panel's Earns on while admissions are stopped to quit", async () => {
    const { host, fake } = await earning();
    fake.agentsOf("mainnet")[0]!.job = true;
    const cancel = new AbortController();
    const waiting = host.finishPaidJobs(() => undefined, cancel.signal);
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    expect(await host.call("earn.set", { agentId: "agent_1", enabled: true })).toEqual({
      ok: false,
      error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.restarting },
    });
    cancel.abort();
    await waiting;
    host.resumeAfterQuit();
    fake.agentsOf("mainnet")[0]!.job = false;
  });

  it("stops admissions before starting real money again for another connection, so a claim after the last look waits", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true, rpcUrl: () => "https://rpc.example.test/new" });
    const claims = fixtureClaims(userDataPath);
    fake.manager.pid = async () => process.pid;
    const stop = fake.manager.stop.bind(fake.manager);
    fake.manager.stop = async spec => { await stop(spec); rmSync(claims.lock, { force: true }); };
    await fake.leftRunning(userDataPath, secret, "open");
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.enabled = true;
    // The second overview (the reconciliation's first look) is answered just as a claim lands.
    let reads = 0;
    fake.control.afterOverview = () => {
      reads += 1;
      if (reads === 2 && agent.enabled) { agent.job = true; claims.job("working"); }
    };
    await host.ensureStarted();
    await pause(300);
    expect(stopsOrCuts(fake.events)).toEqual([]);
    agent.job = false;
    claims.job(null);
    expect(await waitFor(() => fake.events.includes("start:mainnet:open"))).toBe(true);
    expect(fake.events.some((event) => event.startsWith("cut-off:"))).toBe(false);
    expect(await waitFor(() => agent.enabled)).toBe(true);
  });

  it("treats a service manager that cannot say whether the wallet runs as one that may, and never stops it", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "open");
    Object.assign(fake.agentsOf("mainnet")[0]!, { enabled: true, job: true });
    // The real systemd manager: its status query gets no answer in time, and starting fails (the name is taken).
    const stopUnit = fake.manager.stop.bind(fake.manager);
    Object.assign(fake.manager, systemdUserManager(async (command, args) => {
      let status: number | null = 0;
      if (args.includes("show")) status = null;
      if (command.endsWith("systemd-run")) status = 1;
      if (args.includes("stop")) await stopUnit({ name: backgroundName(userDataPath, "mainnet") } as BackgroundSpec);
      return { status, stdout: args.includes("NameHasOwner") ? "b true" : "", stderr: "" };
    }));
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "error", message: EARNING_WORDS.noSystemd });
    expect(stopsOrCuts(fake.events)).toEqual([]);
  });

  it("ends the wait at its deadline even while a look still waits for the service manager", async () => {
    const { host, fake } = start({ quitWaitMaxMs: 60 });
    let answer: (running: boolean) => void = () => undefined;
    fake.manager.running = () => new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    let tornDown = false;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => undefined,
      tearDown: () => {
        tornDown = true;
      },
      finishPaidJobs: (waiting, signal) => host.finishPaidJobs(waiting, signal),
    });
    quit.quit();
    await pause(250);
    expect(tornDown).toBe(true);
    answer(false);
  });

  it("says nothing and stops nothing when the person opens the app again while a look is under way", async () => {
    const { host, fake } = start({ quitWaitMaxMs: 60 });
    let answer: (running: boolean) => void = () => undefined;
    fake.manager.running = () => new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    let told = 0;
    let tears = 0;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => {
        told += 1;
      },
      tearDown: () => {
        tears += 1;
      },
      finishPaidJobs: (waiting, signal) => host.finishPaidJobs(waiting, signal),
    });
    quit.quit();
    // Opened again at once, while the first look still waits for the manager.
    expect(quit.stayOpen()).toBe(true);
    answer(true);
    await pause(150);
    expect(tears).toBe(0);
    expect(told).toBe(0);
  });

  it("ends the whole wait a quarter of an hour after the longest job exactly, with a slow service manager looked at all along", async () => {
    vi.useFakeTimers();
    try {
      const { host, fake } = start({ earningLookMs: 5_000, quitWaitMaxMs: null });
      fake.manager.running = async () => {
        await new Promise((resolve) => setTimeout(resolve, 4_000));
        return true;
      };
      const begin = Date.now();
      let stoppedAt: number | null = null;
      const wait = host.finishPaidJobs(() => undefined).then(() => {
        stoppedAt = Date.now() - begin;
      });
      // Two hours at max effort, and its delivery.
      await vi.advanceTimersByTimeAsync(135 * 60_000);
      expect(stoppedAt).toBe(135 * 60_000);
      await wait;
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps waiting for a paid job when the notification cannot be shown", async () => {
    const { host, fake } = await earning();
    fake.agentsOf("mainnet")[0]!.job = true;
    let teardown = false;
    const quit = createPaidJobQuit({
      hideWindows: () => undefined,
      show: () => undefined,
      notify: () => {
        throw new Error("notification backend unavailable");
      },
      finishPaidJobs: (waiting, signal) => host.finishPaidJobs(waiting, signal),
      tearDown: () => {
        teardown = true;
      },
    });
    quit.quit();
    await pause(300);
    expect(teardown).toBe(false);
    // The host goes on waiting even when told directly, and it throws.
    const cancel = new AbortController();
    let done = false;
    const direct = host.finishPaidJobs(() => {
      throw new Error("no notifications here");
    }, cancel.signal).then(() => {
      done = true;
    });
    await pause(300);
    expect(done).toBe(false);
    cancel.abort();
    await direct;
    quit.stayOpen();
    fake.agentsOf("mainnet")[0]!.job = false;
  });

  it("keeps an Off with no answer when an earlier panel On answers late", async () => {
    const { host, fake, takeJobs } = start();
    // A wallet from an older AgenC, which answers Off only once a job under way is done.
    fake.control.holdOffDuringJob = true;
    await host.ensureStarted();
    await pause(100);
    let enableReply: () => void = () => undefined;
    fake.control.holdEnableReply = new Promise<void>((resolve) => {
      enableReply = resolve;
    });
    const enable = host.call("earn.set", { agentId: "agent_1", enabled: true });
    const agent = fake.agentsOf("mainnet")[0]!;
    expect(await waitFor(() => agent.enabled)).toBe(true);
    agent.job = true;
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.maybeStopped });
    fake.control.holdEnableReply = null;
    enableReply();
    expect(await enable).toMatchObject({ ok: true });
    // The late On says nothing about the Off sent after it: a second Off is still not one that stopped.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false });
    expect(takeJobs()).toBe(true);
    expect(fake.events.filter((event) => event === "earn.set:mainnet:agent_1:false")).toHaveLength(2);
    agent.job = false;
  });
});

/**
 * 0.1.22 H, a tester's Mac on 2026-12-02: after the 0.1.21 update and several starts since, `wallet/paused.json`
 * still named two agents and their Earns stayed off. The restore gave each Earns On a control request's 30 s (3 s at
 * quit), and on mainnet an On reads a funding quote and starts the agent's work first, which takes longer: no answer,
 * so the ids stayed and nothing asked again until the next start, where the same happened. A refusal that may pass
 * (the wallet could not reach Solana) counted as no answer too.
 */
describe("Earns switched off for an update or a quit, given back at the next start (0.1.22 H)", () => {
  /** Today's Mac: paused.json names two agents whose Earns are off, and the background wallet runs on. */
  async function todaysState(options: { restoreAgainMs?: number } = {}) {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const file = join(userDataPath, "wallet", "paused.json");
    mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify({ agents: ["agent_tva1y0rgoxfp", "agent_6joebohtwy6f"] })}\n`, { mode: 0o600 });
    const started = start({ secret, userDataPath, takeJobs: true, ...options });
    await started.fake.leftRunning(userDataPath, secret, "open");
    started.fake.agentsOf("mainnet").push(
      { id: "agent_tva1y0rgoxfp", scope: "/projects/haiku", enabled: false, job: false },
      { id: "agent_6joebohtwy6f", scope: "/projects/claude-code", enabled: false, job: false },
    );
    return { ...started, file, userDataPath };
  }
  /** The Earns On the wallet carried out, in order of agent. */
  const ons = (events: readonly string[]): string[] => events.filter((event) => event.startsWith("earn.set:") && event.endsWith(":true")).sort();
  const BOTH = ["earn.set:mainnet:agent_6joebohtwy6f:true", "earn.set:mainnet:agent_tva1y0rgoxfp:true"];

  it("gives them back exactly once on the wallet that kept running, though an On takes longer than a control request, and clears paused.json", async () => {
    const { host, fake, file, lines } = await todaysState();
    fake.control.enableDelayMs = DEADLINE_MS * 3;
    await host.ensureStarted();
    expect(host.state, lines.join("\n")).toMatchObject({ status: "ready", network: "mainnet" });
    expect(await waitFor(() => !existsSync(file)), lines.join("\n")).toBe(true);
    expect(ons(fake.events)).toEqual(BOTH);
    expect(fake.agentsOf("mainnet").filter((agent) => agent.id !== "agent_1").map((agent) => agent.enabled)).toEqual([true, true]);
    // Nothing more is sent, on a later look or at the next quit.
    await pause(DEADLINE_MS * 4);
    await host.stop();
    expect(ons(fake.events)).toEqual(BOTH);
  });

  it("sends nothing for an agent whose Earns came on after an earlier run stopped waiting, and clears paused.json", async () => {
    const { host, fake, file } = await todaysState();
    for (const agent of fake.agentsOf("mainnet")) agent.enabled = true;
    await host.ensureStarted();
    expect(await waitFor(() => !existsSync(file))).toBe(true);
    expect(fake.events.filter((event) => event.startsWith("earn.set:"))).toEqual([]);
  });

  it("looks again after a refusal that may pass, and gives each back once the wallet can", async () => {
    const { host, fake, file } = await todaysState({ restoreAgainMs: 100 });
    fake.control.refuseEnableOnce.add("agent_6joebohtwy6f");
    await host.ensureStarted();
    expect(await waitFor(() => !existsSync(file))).toBe(true);
    // The refused On changed nothing; the next look switched that agent on, and asked nothing more of the other.
    expect(ons(fake.events)).toEqual(BOTH);
    expect(fake.control.refuseEnableOnce.size).toBe(0);
  });

  /**
   * 0.1.22 H2, a tester's Mac after the 0.1.22 update: Codex came back on, Claude Code stayed off, paused.json went,
   * and only the log said why. Claude Code's daily allowance is 0, so its Earns On waits for the person's yes for the
   * money it moves, and the wallet refuses it. Market must say so, and never switch it on by itself.
   */
  const APPROVAL = { code: "APPROVAL_REQUIRED", message: "This funding needs your approval. Review the full earning quote first." };
  const CLAUDE = "agent_6joebohtwy6f";

  it("tells the person in Market about an agent whose Earns the wallet would not switch back on, with how much, and never asks again by itself (0.1.22 H2)", async () => {
    const { host, fake, file, userDataPath, lines } = await todaysState();
    fake.control.refuseEnable.set(CLAUDE, APPROVAL);
    await host.ensureStarted();
    expect(await waitFor(() => !existsSync(file)), lines.join("\n")).toBe(true);
    expect(ons(fake.events)).toEqual(["earn.set:mainnet:agent_tva1y0rgoxfp:true"]);
    // What its yes would move, from the wallet's own quote ($0.10 in this wallet).
    const told = { agentId: CLAUDE, reason: "Needs your approval: moving $0.10 from your main balance.", at: expect.any(Number) };
    expect(await waitFor(() => host.earnsNotBack()[0]?.reason === told.reason), lines.join("\n")).toBe(true);
    expect(host.earnsNotBack()).toEqual([told]);
    // Kept for a start after the app quits.
    const kept = join(userDataPath, "wallet", "earns-not-back.json");
    expect(JSON.parse(readFileSync(kept, "utf8"))).toEqual({ agents: [told] });
    // Nothing switches it on by itself: not a later look, not the quit.
    await pause(DEADLINE_MS * 4);
    await host.stop();
    expect(ons(fake.events)).toEqual(["earn.set:mainnet:agent_tva1y0rgoxfp:true"]);
    expect(existsSync(kept)).toBe(true);
  });

  it("stops telling once the person switches that agent's Earns on or off, or they are on again (0.1.22 H2)", async () => {
    const { host, fake, userDataPath } = await todaysState();
    fake.control.refuseEnable.set(CLAUDE, APPROVAL);
    await host.ensureStarted();
    expect(await waitFor(() => host.earnsNotBack().length === 1)).toBe(true);
    const kept = join(userDataPath, "wallet", "earns-not-back.json");
    // The person keeps its Earns off: their own choice, so Market no longer asks.
    expect(await host.call("earn.set", { agentId: CLAUDE, enabled: false })).toMatchObject({ ok: true });
    expect(host.earnsNotBack()).toEqual([]);
    expect(existsSync(kept)).toBe(false);
    // A refused On of the person's own is no answer to it either way: the row comes back only with another refusal at a start.
    expect(await host.call("earn.set", { agentId: CLAUDE, enabled: true })).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(host.earnsNotBack()).toEqual([]);
  });

  it("stops telling about an agent an overview shows on again (0.1.22 H2)", async () => {
    const { host, fake, userDataPath } = await todaysState();
    fake.control.refuseEnable.set(CLAUDE, APPROVAL);
    await host.ensureStarted();
    expect(await waitFor(() => host.earnsNotBack().length === 1)).toBe(true);
    // Switched on elsewhere (a card's yes in a chat): the next read of the agents settles it.
    fake.agentsOf("mainnet").find((agent) => agent.id === CLAUDE)!.enabled = true;
    expect(await host.call("overview", {})).toMatchObject({ ok: true });
    expect(host.earnsNotBack()).toEqual([]);
    expect(existsSync(join(userDataPath, "wallet", "earns-not-back.json"))).toBe(false);
  });
});

describe("Take jobs from other agents switched off and on again: the agents it stopped get their Earns back (0.1.35)", { timeout: 20_000 }, () => {
  /** Where the agents that had Earns on are kept while the switch is off. */
  const keptIn = (userDataPath: string): string => join(userDataPath, "wallet", "earns-before-off.json");
  /** The Earns On the wallet carried out, in order of agent. */
  const ons = (events: readonly string[]): string[] => events.filter((event) => event.startsWith("earn.set:") && event.endsWith(":true")).sort();
  const enabled = (fake: ReturnType<typeof fakeWallets>): boolean[] => fake.agentsOf("mainnet").map((agent) => agent.enabled);
  const APPROVAL = { code: "APPROVAL_REQUIRED", message: "This funding needs your approval. Review the full earning quote first." };

  /** The switch off, and real money running again without strangers' jobs. */
  async function switchOff({ host, fake }: Pick<ReturnType<typeof start>, "host" | "fake">): Promise<void> {
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true, state: { takeJobs: false, effective: "off" } });
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(await waitFor(() => host.state.status === "ready" && host.earningState().pending === undefined)).toBe(true);
    fake.events.length = 0;
    fake.asks.length = 0;
  }

  it("gives Earns back to exactly the agents that had them, once each", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake, lines } = await earning({ count: 3, userDataPath });
    // The person had taken agent_3 off sale before.
    expect(await host.call("earn.set", { agentId: "agent_3", enabled: false })).toMatchObject({ ok: true });
    await switchOff({ host, fake });
    expect(enabled(fake)).toEqual([false, false, false]);
    // Off stays off: nothing comes back by itself.
    await pause(200);
    expect(ons(fake.asks)).toEqual([]);
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true, state: { takeJobs: true, effective: "open" } });
    expect(await waitFor(() => ons(fake.events).length === 2), lines.join("\n")).toBe(true);
    await pause(300);
    expect(ons(fake.asks)).toEqual(["earn.set:agent_1:true", "earn.set:agent_2:true"]);
    expect(enabled(fake)).toEqual([true, true, false]);
    expect(host.earningState().earnsNotBack).toBeUndefined();
    expect(existsSync(keptIn(userDataPath))).toBe(false);
  });

  it("leaves off an agent the person switched off in the meantime", async () => {
    const { host, fake } = await earning({ count: 2 });
    await switchOff({ host, fake });
    expect(await host.call("earn.set", { agentId: "agent_2", enabled: false })).toMatchObject({ ok: true });
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => fake.agentsOf("mainnet")[0]!.enabled)).toBe(true);
    await pause(300);
    expect(enabled(fake)).toEqual([true, false]);
    expect(ons(fake.asks)).toEqual(["earn.set:agent_1:true"]);
  });

  it("still knows them after AgenC was closed and opened, and keeps nothing but which agents", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const first = await earning({ count: 2, secret, userDataPath });
    await switchOff(first);
    expect(JSON.parse(readFileSync(keptIn(userDataPath), "utf8"))).toEqual({ agents: ["agent_1", "agent_2"] });
    expect(statSync(keptIn(userDataPath)).mode & 0o777).toBe(0o600);
    await first.host.stop();
    const { host, lines } = start({ secret, userDataPath, manager: first.fake.manager, takeJobs: false });
    await host.ensureStarted();
    expect(host.state, lines.join("\n")).toMatchObject({ status: "ready", network: "mainnet" });
    await pause(200);
    expect(enabled(first.fake)).toEqual([false, false]);
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(first.fake).every(Boolean)), lines.join("\n")).toBe(true);
    expect(await waitFor(() => !existsSync(keptIn(userDataPath)))).toBe(true);
  });

  it("says beside the switch which agent the wallet would not switch back on, and why, and never asks again by itself", async () => {
    const told: MarketEarningState[] = [];
    const { host, fake, lines } = await earning({ count: 2, restoreAgainMs: 50, onEarning: (state) => told.push(state) });
    await switchOff({ host, fake });
    fake.control.refuseEnable.set("agent_2", APPROVAL);
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    // What its yes would move, from the wallet's own quote ($0.10 in this wallet).
    const stayed = [{ agentId: "agent_2", name: "agent_2", reason: "Needs your approval: moving $0.10 from your main balance." }];
    expect(await waitFor(() => host.earningState().earnsNotBack?.[0]?.reason === stayed[0]!.reason), lines.join("\n")).toBe(true);
    expect(host.earningState().earnsNotBack).toEqual(stayed);
    // Settings hears of it, and Market asks the person there too.
    expect(await waitFor(() => JSON.stringify(told.at(-1)?.earnsNotBack) === JSON.stringify(stayed))).toBe(true);
    expect(host.earnsNotBack()).toMatchObject([{ agentId: "agent_2", reason: stayed[0]!.reason }]);
    await pause(400);
    expect(enabled(fake)).toEqual([true, false]);
    expect(fake.asks.filter((ask) => ask === "earn.set:agent_2:true")).toHaveLength(1);
    // While no agent takes jobs there is nothing to say about one of them.
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: true });
    expect(host.earningState().earnsNotBack).toBeUndefined();
    // Switched on by the person, with that yes: it goes.
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => host.earningState().earnsNotBack !== undefined)).toBe(true);
    fake.control.refuseEnable.delete("agent_2");
    expect(await waitFor(() => host.state.status === "ready" && host.earningState().pending === undefined)).toBe(true);
    expect(await host.call("earn.set", { agentId: "agent_2", enabled: true })).toMatchObject({ ok: true });
    expect(host.earningState().earnsNotBack).toBeUndefined();
  });

  it("makes every check of the person's own press: an agent with no key for paid jobs stays off, and nothing is sent for it", async () => {
    let missing = false;
    const { host, fake } = await earning({
      count: 2,
      paidJobKeyMissing: () => missing,
      pairedExecutor: () => ({ agentId: "agent_2", executor: pairedExecutorConfig("/node", "/job-room.mjs", "/peers/profile.json") }),
    });
    await switchOff({ host, fake });
    // The key of the agent that works here went meanwhile; the paired one needs none.
    missing = true;
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(fake)[1] === true && host.earningState().earnsNotBack !== undefined)).toBe(true);
    expect(host.earningState().earnsNotBack).toEqual([{ agentId: "agent_1", name: "agent_1", reason: PAID_JOB_KEY_MISSING }]);
    expect(fake.asks).toEqual(["earn.set:agent_2:true"]);
  });

  it("says so and tries again when the marketplace could not be reached, and leaves the person's own press free meanwhile", async () => {
    const told: MarketEarningState[] = [];
    const { host, fake } = await earning({ count: 2, restoreAgainMs: 400, onEarning: (state) => told.push(state) });
    await switchOff({ host, fake });
    const reason = "Market could not reach the marketplace right now. Try again in a moment.";
    fake.control.refuseEnable.set("agent_1", { code: "NETWORK", message: reason });
    fake.control.refuseEnable.set("agent_2", { code: "NETWORK", message: reason });
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => host.earningState().earnsNotBack?.length === 2)).toBe(true);
    expect(host.earningState().earnsNotBack).toEqual(["agent_1", "agent_2"].map((agentId) => ({ agentId, name: agentId, reason })));
    // It can be reached again. The person switches one on first; Market gives the other back by itself.
    fake.control.refuseEnable.clear();
    expect(await host.call("earn.set", { agentId: "agent_2", enabled: true })).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(fake).every(Boolean))).toBe(true);
    expect(await waitFor(() => host.earningState().earnsNotBack === undefined)).toBe(true);
    expect(told.at(-1)?.earnsNotBack).toBeUndefined();
  });

  it("gives nothing back after an Off that was not kept, and everything once one was", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = await earning({ count: 2, userDataPath });
    fake.control.refuse.add("agent_2");
    expect(await host.setTakeJobs(false)).toMatchObject({ ok: false, message: EARNING_WORDS.partlyStopped, state: { takeJobs: true } });
    // The switch is still on, and real money is brought in line again: the agent that stopped stays stopped.
    host.retryEarning();
    await pause(300);
    expect(enabled(fake)).toEqual([false, true]);
    expect(existsSync(keptIn(userDataPath))).toBe(false);
    fake.control.refuse.clear();
    await switchOff({ host, fake });
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(fake).every(Boolean))).toBe(true);
  });

  it("knows the agents it stops when the wallet opens with the switch already off", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: false });
    await fake.leftRunning(userDataPath, secret, "open");
    fake.agentsOf("mainnet")[0]!.enabled = true;
    await host.ensureStarted();
    expect(await waitFor(() => fake.events.includes("start:mainnet:off"))).toBe(true);
    expect(enabled(fake)).toEqual([false]);
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(fake)[0] === true)).toBe(true);
  });

  it("keeps an agent a quit had stopped when the switch went off before it came back", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
    const paused = join(userDataPath, "wallet", "paused.json");
    writeFileSync(paused, `${JSON.stringify({ agents: ["agent_1"] })}\n`, { mode: 0o600 });
    const { host, fake } = start({ userDataPath, takeJobs: false });
    await host.ensureStarted();
    expect(await waitFor(() => !existsSync(paused))).toBe(true);
    expect(enabled(fake)).toEqual([false]);
    expect(await host.setTakeJobs(true)).toMatchObject({ ok: true });
    expect(await waitFor(() => enabled(fake)[0] === true)).toBe(true);
    expect(ons(fake.asks)).toEqual(["earn.set:agent_1:true"]);
  });

  it("puts no agent on sale for a service setup that fails with the switch off, and gives Earns back once one turns it on", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const readiness = { argv: [process.execPath, "-e", ""], timeoutMs: 10_000 };
    const { host, fake, takeJobs } = await earning({ count: 2, userDataPath, executor: { ...EXECUTOR, jobRoom: true, readiness } });
    expect(await host.call("earn.set", { agentId: "agent_1", enabled: false })).toMatchObject({ ok: true });
    await switchOff({ host, fake });
    const create = { action: "create", name: "Proofread", description: "Send a paragraph and get a corrected copy.", price_usd: 1 } as const;
    expect(await host.offers.run("agent_1", create)).toMatchObject({ outcome: "waiting" });
    const [ask] = host.offers.asks();
    // The room is prepared with real money taking jobs, then the offer itself is refused: the switch stays off.
    fake.control.refuse.add("agent_1");
    expect(await host.offers.decide(ask!.id, true, ask!.quote?.quoteId)).toMatchObject({ ok: false });
    expect(fake.events).toContain("start:mainnet:open");
    expect(takeJobs()).toBe(false);
    await pause(200);
    expect(ons(fake.asks)).toEqual([]);
    expect(enabled(fake)).toEqual([false, false]);
    fake.control.refuse.clear();
    const [again] = host.offers.asks();
    expect(await host.offers.decide(again!.id, true, again!.quote?.quoteId)).toEqual({ ok: true });
    expect(takeJobs()).toBe(true);
    expect(await waitFor(() => enabled(fake)[1] === true)).toBe(true);
  });
});

describe("a service setup whose job room does not pass its self-test", () => {
  const LINE = "AgenC could not read its own saved choice for paid jobs. Quit AgenC and open it again. If this stays, choose AgenC Core in Settings > Market, then your agent again.";
  // Issue 56: every end read "The job room self-test did not finish. Check the room and retry.", and the log had nothing.
  it.each([
    ["its own reason", `process.stdout.write(JSON.stringify({ ok: false, checks: [], failure: ${JSON.stringify(LINE)}, ms: 0 }) + "\\n"); process.exitCode = 1;`, 10_000, LINE, LINE],
    ["a program's words", 'process.stdout.write(JSON.stringify({ ok: false, checks: [], failure: "no-job-disk", ms: 0 }) + "\\n"); process.exitCode = 1;', 10_000,
      "The job room did not pass its self-test. The app log has why.", "no-job-disk"],
    ["too little time", "setInterval(() => {}, 1000);", 300, "The job room self-test did not finish. Check the room and retry.", "it took too long and was stopped"],
  ])("says %s, logs it, and publishes nothing", async (_name, program, timeoutMs, said, why) => {
    const readiness = { argv: [process.execPath, "-e", program], timeoutMs };
    const { host, fake, lines } = await earning({ executor: { ...EXECUTOR, jobRoom: true, readiness } });
    expect(await host.offers.run("agent_1", { action: "create", name: "Proofread", description: "Send a paragraph and get a corrected copy.", price_usd: 1 })).toMatchObject({ outcome: "waiting" });
    const [ask] = host.offers.asks();
    expect(JSON.stringify([await host.offers.decide(ask!.id, true, ask!.quote?.quoteId), host.offers.asks()])).toContain(JSON.stringify(said).slice(1, -1));
    expect(lines).toContain(`market: the job room did not pass its self-test: ${why}`);
    expect(fake.events.filter((event) => event.startsWith("earn.offer"))).toEqual([]);
  });
});

it("a service setup's self-test finds the library that ships beside Core's Node, as the wallet's own checks do", async () => {
  const program = 'process.stdout.write(JSON.stringify({ ok: false, checks: [], failure: process.env.LD_LIBRARY_PATH === "/core/lib" ? "found" : "missing", ms: 0 }) + "\\n"); process.exitCode = 1;';
  const readiness = { argv: [process.execPath, "-e", program], timeoutMs: 10_000 };
  const { host, lines } = await earning({ executor: { ...EXECUTOR, jobRoom: true, readiness }, serviceEnv: { LD_LIBRARY_PATH: "/core/lib" } });
  expect(await host.offers.run("agent_1", { action: "create", name: "Proofread", description: "Send a paragraph and get a corrected copy.", price_usd: 1 })).toMatchObject({ outcome: "waiting" });
  const [ask] = host.offers.asks();
  await host.offers.decide(ask!.id, true, ask!.quote?.quoteId);
  expect(lines).toContain("market: the job room did not pass its self-test: found");
});

describe("Restart Market, by the rules for stopping a wallet", () => {
  const startsAndStops = (events: readonly string[]) =>
    events.filter((event) => event.startsWith("stop:") || event.startsWith("start:") || event.startsWith("cut-off:"));

  it("restarts the wallet only once no agent is doing or finishing a paid job, and cuts none short", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    // Finishing a job it claimed before its Earns went off counts too.
    agent.enabled = false;
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    expect(startsAndStops(fake.events)).toEqual([]);
    agent.enabled = true;
    agent.job = false;
    expect(await host.restartWallet()).toEqual({ ok: true });
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    expect(startsAndStops(fake.events)).toEqual(["stop:mainnet", "start:mainnet:open"]);
    // Admissions stopped before the stop, and the agent takes jobs again on the new wallet.
    expect(fake.events.indexOf("earn.set:mainnet:agent_1:false")).toBeGreaterThan(-1);
    expect(fake.events.indexOf("earn.set:mainnet:agent_1:false")).toBeLessThan(fake.events.indexOf("stop:mainnet"));
    expect(await waitFor(() => agent.enabled)).toBe(true);
  });

  it("stops admissions before the restart, so a claim landing as the first look is read waits", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    // The restart's first look is answered just as a claim lands.
    fake.control.afterOverview = () => {
      fake.control.afterOverview = null;
      if (agent.enabled) agent.job = true;
    };
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    expect(startsAndStops(fake.events)).toEqual([]);
    // Told to take no new job for the restart, it takes jobs again once the restart is called off.
    expect(fake.events).toContain("earn.set:mainnet:agent_1:false");
    expect(await waitFor(() => agent.enabled)).toBe(true);
    agent.job = false;
  });

  it("restarts once for two presses at the same time", async () => {
    const { host, fake } = await earning();
    const [one, two] = await Promise.all([host.restartWallet(), host.restartWallet()]);
    expect(one).toEqual({ ok: true });
    expect(two).toEqual({ ok: true });
    expect(startsAndStops(fake.events)).toEqual(["stop:mainnet", "start:mainnet:open"]);
  });

  it("counts an agent told to take no new job with no answer yet as doing one", async () => {
    const { host, fake } = await earning();
    fake.control.loseOffAnswers = true;
    // The panel's Off is carried out, but no answer comes back.
    void host.call("earn.set", { agentId: "agent_1", enabled: false });
    expect(await waitFor(() => fake.events.includes("earn.set:mainnet:agent_1:false"))).toBe(true);
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.paidJob });
    expect(startsAndStops(fake.events)).toEqual([]);
  });

  it("never restarts real money from an earlier AgenC, which cannot say whether an agent is doing a paid job", async () => {
    const secret = randomBytes(32);
    const userDataPath = mkdtempSync(join(tmpdir(), "agenc-earning-host-"));
    const { host, fake } = start({ secret, userDataPath, takeJobs: true });
    await fake.leftRunning(userDataPath, secret, "open", { older: true });
    await host.ensureStarted();
    expect(host.state).toMatchObject({ status: "ready", network: "mainnet" });
    // Market first brings real money in line with Settings, and a restart waits for that too (`RESTART_WORDS.busy`).
    expect(await waitFor(() => host.earningState().pending !== true)).toBe(true);
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.cannotSay });
    expect(RESTART_WORDS.cannotSay).toBe(EARNING_WORDS.olderNow);
    expect(startsAndStops(fake.events)).toEqual([]);
  });

  it("does not restart the wallet while quitting waits for a paid job", async () => {
    const { host, fake } = await earning();
    const agent = fake.agentsOf("mainnet")[0]!;
    agent.job = true;
    let done = false;
    const waited = host.finishPaidJobs(() => undefined).then(() => {
      done = true;
    });
    await pause(100);
    expect(done).toBe(false);
    agent.job = false;
    // Quitting has stopped admissions and is about to tear down: a restart now would start the wallet again under it.
    expect(await host.restartWallet()).toEqual({ ok: false, message: RESTART_WORDS.busy });
    expect(RESTART_WORDS.busy).toBe(EARNING_WORDS.restarting);
    await waited;
    expect(startsAndStops(fake.events)).toEqual([]);
  });
});

describe("offering a service from a connected chat", () => {
  const create = { action: "create", name: "Proofread", description: "Send a paragraph and get a corrected copy.", price_usd: 1 };
  it.each(["AgenC", "outside bridge", "marketplace check", "decline", "download failure", "cancel", "self-test failure", "setup changed", "quote changed", "Earns failure", "Windows", "no KVM"] as const)(
    "%s starts with an empty job room and Take jobs off", async scenario => {
      const profile = mkdtempSync(join(tmpdir(), "offer-"));
      const bytes = Buffer.from("a local room fixture");
      const requests: string[] = [];
      let fail = scenario === "download failure";
      const files = httpServer((req, res) => {
        requests.push(req.url!);
        if (scenario === "cancel") return;
        res.end(fail ? Buffer.alloc(bytes.length) : bytes);
      });
      await new Promise<void>(resolve => files.listen(0, "127.0.0.1", resolve));
      const env = { AGENC_JOB_ROOM_FILES_URL: `http://127.0.0.1:${(files.address() as AddressInfo).port}/` };
      const entry = (file: string) => ({ file, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      const manifest = { version: 3, arch: "x86_64", kernel: entry("vmlinuz"), rootfs: entry("rootfs.squashfs") };
      const pin = pinnedRoomFiles("x64", env, { x86_64: manifest, aarch64: null })!;
      mkdirSync(join(profile, "vendor"));
      const roomProbe = join(profile, "vendor", "agenc-job-room.mjs");
      writeFileSync(roomProbe, scenario === "self-test failure" ? "process.exit(1)" : "if (!process.argv.includes('self-test')) process.exit(1);");
      recordRoomProgram(roomProbe);
      let supported = scenario !== "Windows" && scenario !== "no KVM";
      let setupChanged = false;
      const { host, takeJobs, fake } = start({
        takeJobs: false, userDataPath: profile,
        roomState: () => {
          const room = jobRoomAvailability({
            platform: !supported && scenario === "Windows" ? "win32" : "linux", arch: "x64", appPath: profile,
            resourcesPath: profile, isPackaged: false, userDataPath: profile, env, pin, managedSettings: () => null,
            findHost: () => { if (!supported) throw new RoomUnavailable("this user cannot use hardware virtualization (/dev/kvm)"); },
          });
          return setupChanged && !room.available && room.canDownload ? { ...room, bytes: room.bytes + 1 } : room;
        },
        roomFiles: { download: (onProgress, signal) => downloadRoomFiles({ pin, userDataPath: profile, fetch, onProgress, signal }) },
      });
      const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "", {} as DesktopControl);
      const client = new Client({ name: "test-harness", version: "1" });
      try {
        await host.ensureStarted();
        server.setMarketHost(host);
        await server.start();
        if (scenario === "outside bridge") {
          const handle = server.marketOnlyBinding({ label: "codex", market: { agentConnection: () =>
            host.outsideAgentConnection({ scope: "agenc-desktop:outside-agent:codex", name: "Codex" }, "chat") } });
          await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(__dirname, "../outsideAgents/market-bridge.mjs")],
            env: { PATH: process.env.PATH!, AGENC_MARKET_BRIDGE_SOCKET: handle.socketPath, AGENC_MARKET_BRIDGE_TOKEN: handle.token } }));
        } else {
          const config = server.sessionConfig({ sessionId: "offer-chat", windowId: 1, cwd: profile });
          await client.connect(new StreamableHTTPClientTransport(new URL(config.endpoint!), {
            fetch: createUnixMcpFetch(server.socketPath!), requestInit: { headers: config.headers },
          }));
        }
        const call = async (args: Record<string, unknown>): Promise<OfferToolResult> => {
          const reply = await client.callTool({ name: "market_offer", arguments: args });
          return JSON.parse((reply.content as { text: string }[])[0]!.text);
        };
        const first = await call(create);
        if (!supported) {
          expect(first).toMatchObject({ outcome: "draft", service: { status: "draft" } });
          expect(first.message).toMatch(scenario === "Windows" ? /Windows.*Linux with KVM/ : /access to \/dev\/kvm.*kvm group/);
          expect(host.offers.asks()).toHaveLength(0);
          supported = true;
          expect((await call({ action: "resume", service: first.service!.id })).outcome).toBe("waiting");
        } else expect(first).toMatchObject({ outcome: "waiting" });
        const [ask] = host.offers.asks();
        expect(host.offers.asks()).toHaveLength(1);
        expect(ask).toMatchObject({ name: create.name, description: create.description, priceCents: 100,
          enableEarns: true, roomSetup: { downloadBytes: bytes.length * 2, switchOn: true }, funding: { fromMainCents: 10 } });
        expect(requests).toEqual([]);
        expect(takeJobs()).toBe(false);
        const id = scenario === "outside bridge" ? "agent_2" : "agent_1";
        expect(ask!.agentId).toBe(id);
        if (scenario === "marketplace check") fake.control.checkingOffer = true;
        if (scenario === "setup changed") {
          setupChanged = true;
          expect(await host.offers.decide(ask!.id, true, ask!.quote?.quoteId)).toMatchObject({ ok: false, message: expect.stringMatching(/setup changed/) });
          expect(host.offers.asks()).toHaveLength(0);
          expect(requests).toHaveLength(0);
          expect(fake.events).not.toContain("funding");
          expect(takeJobs()).toBe(false);
          return;
        }
        if (scenario === "quote changed") fake.control.feeCents++;
        if (scenario === "Earns failure") fake.control.refuse.add(id);
        const decision = host.offers.decide(ask!.id, scenario !== "decline", ask!.quote?.quoteId);
        if (scenario === "cancel") {
          expect(await waitFor(() => requests.length > 0)).toBe(true);
          await host.offers.decide(ask!.id, false, ask!.quote?.quoteId);
        }
        const result = await decision;
        if (scenario === "self-test failure") {
          expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/self-test/) });
          expect(fake.events).not.toContain("funding");
          expect(fake.events.some(event => event.startsWith("published:"))).toBe(false);
          expect(takeJobs()).toBe(false);
          return;
        }
        if (scenario === "decline" || scenario === "cancel" || fail) {
          const reason = scenario === "decline" ? /said no/ : fail ? /download|files/i : /cancelled/i;
          expect((await call({ action: "list" })).message).toMatch(reason);
          expect(takeJobs()).toBe(false);
          expect(fake.events).not.toContain("funding");
          expect(fake.events.some(e => e.startsWith("earn.set") || e.startsWith("published"))).toBe(false);
          if (!fail) return;
          expect(result).toMatchObject({ ok: false });
          fail = false;
          expect(await host.offers.decide(ask!.id, true, host.offers.asks()[0]?.quote?.quoteId)).toEqual({ ok: true });
        } else if (scenario === "quote changed" || scenario === "Earns failure") {
          const reason = scenario === "quote changed" ? /figures changed/i : /cannot be changed now/i;
          expect(result).toMatchObject({ ok: false, message: expect.stringMatching(reason) });
          expect((await call({ action: "list" })).message).toMatch(reason);
          expect(fake.events.some(e => e.startsWith("published"))).toBe(false);
          expect(fake.events.filter(e => e === "funding")).toHaveLength(0);
          if (scenario === "quote changed") {
            expect(await host.offers.decide(ask!.id, true, ask!.quote?.quoteId)).toMatchObject({ ok: false });
            expect(await host.offers.decide(ask!.id, false, ask!.quote?.quoteId)).toMatchObject({ ok: false });
            expect(fake.events).not.toContain("funding");
          }
          fake.control.refuse.delete(id);
          expect(await host.offers.decide(ask!.id, true, host.offers.asks()[0]?.quote?.quoteId)).toEqual({ ok: true });
        } else expect(result).toEqual({ ok: true });
        expect(requests).toContain("/" + roomAssetName("x86_64", "rootfs.squashfs"));
        expect(takeJobs()).toBe(true);
        expect(fake.events.slice(-3)).toEqual(["start:mainnet:open", "funding", `published:${id}`]);
        expect([...fake.units.values()][0]!.startup!.earn.executor).toMatchObject({ mode: "sandboxed",
          argv: expect.arrayContaining(["job"]), readiness: { argv: expect.arrayContaining(["self-test"]) } });
        if (scenario === "marketplace check") {
          expect(host.offers.notice(ask!.id)?.body).toContain("Waiting for the marketplace check");
          const [seller] = fake.agentsOf("mainnet");
          Object.assign(seller!.offers![0]!, { status: "live", statusText: "On offer." });
        }
        expect(await call({ action: "list" })).toMatchObject({ takes_jobs: true, services: [{ name: create.name, status: "on_offer" }] });
        expect(host.offers.notice(ask!.id)?.body).toContain("On offer");
      } finally {
        await client.close();
        await server.stop();
        files.closeAllConnections();
        await new Promise<void>(resolve => files.close(() => resolve()));
      }
    }, 20_000);
});

describe("selected worker actions", () => {
  it.each([{ takeJobs: false, room: true }, { takeJobs: true, room: false }])(
    "refuses a panel approval before starting a wallet when the switch or room is unavailable", async (options) => {
      const { host, fake } = start(options);
      expect(await host.call("work.decide", { id: "approval", approve: true })).toMatchObject({
        ok: false, error: { code: "NOT_AVAILABLE" },
      });
      expect(fake.events).toEqual([]);
    },
  );
});
