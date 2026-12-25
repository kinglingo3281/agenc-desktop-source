/**
 * The host's side of the person's own Solana connection (Settings > Market):
 * what may be kept, that the wallet service gets it on stdin and in nothing it
 * was started with, that no log line shows it, and that real money starts
 * again with a new one at once, in the background too.
 *
 * The last two run the real wallet service on real money against Solana
 * connections on this computer that note every request and answer none, and
 * are skipped without an agenc-protocol checkout with a built wallet beside
 * this repo (or at AGENC_PROTOCOL_DIR).
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import type { MarketHostState, MarketNetwork } from "../../shared/market.js";
import * as socketClient from "../../vendor/agenc-wallet/socket-client.js";
import { WALLET_CAPABILITIES } from "../../vendor/agenc-wallet/types.js";
import * as unlock from "../../vendor/agenc-wallet/unlock.js";
import * as marketFind from "./marketFind.js";
import { DEFAULT_POLL_SECONDS } from "./clientPolicy.js";
import { SharedReadsLink } from "./sharedReadsLink.js";
import usdcRelease from "../../../packaging/market-usdc.json";
import { mainnetUsdcTable, ownRpcUrl } from "./marketBoot.js";
import { backgroundName, processManager, type BackgroundServiceManager } from "./marketBackground.js";
import { agencConnectionUrl, agencLimitReached, CONNECTION_WORDS, MarketConnectionError, type ConnectionCheck } from "./marketConnection.js";
import { connectionMark, MarketHost, marketSocketPath, movesMoney, type ClientPolicyPort, type MarketHostDeps, type OwnConnectionStore } from "./marketHost.js";
import { fixtureClaims } from "./updateHandover.fixture.js";

vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));

/** A made-up key of a Helius key's shape: never a real one. */
const KEY = "0c7f3a52-9d41-4e8b-a6f0-1b2c3d4e5f60";
const HELIUS = `https://mainnet.helius-rpc.com/?api-key=${KEY}`;

const checkout = resolve(
  process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "agenc-protocol"),
  "packages",
  "agenc-wallet",
  "dist",
  "cli.js",
);
const node = findOnPath("node", process.env);
const live = existsSync(checkout) && node !== null && process.platform !== "win32";

const hosts: MarketHost[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** Settings' store in memory, with a check that answers as told. */
function settingsStore(options: { answer?: ConnectionCheck; environment?: string | null } = {}) {
  const calls = { checked: [] as string[], saved: [] as string[], removed: 0 };
  let kept: string | null = null;
  let failure: Error | null = null;
  const store: OwnConnectionStore = {
    savedHost: () => (kept === null ? null : new URL(kept).host),
    environmentHost: () => options.environment ?? null,
    save: (url) => {
      if (failure !== null) throw failure;
      calls.saved.push(url);
      kept = url;
    },
    remove: () => {
      if (failure !== null) throw failure;
      calls.removed += 1;
      kept = null;
    },
    check: async (url) => {
      calls.checked.push(url);
      return options.answer ?? { ok: true };
    },
  };
  return { store, calls, kept: () => kept, fail: (error: Error | null) => { failure = error; } };
}

function start(options: {
  keyDoorReady?: () => Promise<boolean>;
  rpcUrl?: () => string | null;
  mainnetUsdcTable?: string;
  ownConnection?: OwnConnectionStore;
  clientPolicy?: ClientPolicyPort;
  sharedReads?: SharedReadsLink;
  entry?: { file: string; kind: "bundle" | "checkout" } | null;
  resolveNode?: () => string;
  secret?: Buffer;
  background?: BackgroundServiceManager;
  bindUpdateProcess?: MarketHostDeps["bindUpdateProcess"];
  backgroundAllowed?: (network: MarketNetwork) => boolean;
  serviceEnv?: NodeJS.ProcessEnv;
} = {}) {
  const userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-connection-host-"));
  const lines: string[] = [];
  const states: MarketHostState[] = [];
  const host = new MarketHost({
    userDataPath,
    keyDoorReady: options.keyDoorReady,
    resolveService: () => (options.entry === undefined ? { file: checkout, kind: "checkout" } : options.entry),
    resolveNode: options.resolveNode ?? (() => node!),
    serviceEnv: () => options.serviceEnv ?? { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    unlockSecret: () => (options.secret !== undefined ? Buffer.from(options.secret) : randomBytes(32)),
    earnExecutor: () => options.keyDoorReady ? {
      mode: "sandboxed", argv: ["node", "/room", "job"], envAllowlist: [], timeoutMs: 10000,
      readiness: { argv: ["node", "/room", "self-test"], timeoutMs: 5000 },
    } : null,
    ...(options.keyDoorReady && {
      realMoneyEarning: () => "open" as const,
      earningChoice: { takeJobs: () => true, setTakeJobs: () => {}, environment: () => null, room: () => ({ available: true as const }) },
      liveRoom: () => ({ setting: "/choice", keyStore: "/fixture", coreCandidates: [], baseFiles: [], agentFiles: [], generationFiles: [] }),
    }),
    ...(options.rpcUrl !== undefined ? { rpcUrl: options.rpcUrl } : {}),
    mainnetUsdcTable: options.mainnetUsdcTable,
    ...(options.ownConnection !== undefined ? { ownConnection: options.ownConnection } : {}),
    clientPolicy: options.clientPolicy, sharedReads: options.sharedReads,
    ...(options.background !== undefined ? { background: () => options.background! } : {}),
    bindUpdateProcess: options.bindUpdateProcess,
    ...(options.bindUpdateProcess && { earningLookMs: 25 }),
    ...(options.backgroundAllowed !== undefined ? { backgroundAllowed: options.backgroundAllowed } : {}),
    onState: (state) => states.push(state),
    onEvent: () => undefined,
    log: (line) => lines.push(line),
  });
  hosts.push(host);
  return { host, userDataPath, lines, states };
}

const waitFor = async (done: () => boolean, ms = 20_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return done();
};

describe("the release operator's USDC table", () => {
  const address = "A".repeat(43);

  it("accepts the bundled deployment, explicit absence and valid 32-byte addresses", () => {
    const log = vi.fn();
    expect(mainnetUsdcTable(log)).toBe(usdcRelease.address);
    for (const value of [null, address, "1" + "A".repeat(42)]) {
      expect(mainnetUsdcTable(log, { ...usdcRelease, address: value })).toBe(value);
    }
    expect(log).not.toHaveBeenCalled();
  });

  it("rejects other deployments, extra fields and malformed keys without printing the input", () => {
    const release = { ...usdcRelease, address };
    for (const change of [
      { network: "sandbox" }, { network: "devnet" }, { program: address }, { mint: address },
      { rpcUrl: "https://example.test/" }, { address: undefined }, { address: 1 }, { address: "" },
      { address: " " + address }, { address: "0".repeat(43) }, { address: "1".repeat(32) },
      { address: "A".repeat(32) }, { address: "z".repeat(44) }, { address: "1" + address },
    ]) {
      const log = vi.fn();
      expect(mainnetUsdcTable(log, { ...release, ...change })).toBeNull();
      expect(log.mock.calls).toEqual([["market: invalid USDC table configuration in this build"]]);
    }
  });
});

describe("Settings > Market's own Solana connection, in the host", () => {
  it("keeps only what answers as Solana's main network, and hands back its host", async () => {
    const settings = settingsStore();
    const { host } = start({ entry: null, ownConnection: settings.store });
    expect(host.connectionState()).toEqual({ saved: null, environment: null });

    // What is not a key or an https address is refused before anything is asked.
    expect(await host.saveConnection("mainnet.helius-rpc.com/?api-key=abc")).toEqual({ ok: false, message: CONNECTION_WORDS.notAnAddress });
    expect(await host.saveConnection("http://rpc.example.com/")).toEqual({ ok: false, message: CONNECTION_WORDS.notHttps });
    expect(settings.calls.checked).toEqual([]);

    // A bare key is Helius's address, checked before it is kept.
    expect(await host.saveConnection(` ${KEY} `)).toEqual({ ok: true, state: { saved: "mainnet.helius-rpc.com", environment: null } });
    expect(settings.calls.checked).toEqual([HELIUS]);
    expect(settings.kept()).toBe(HELIUS);
    // Nothing the renderer gets back holds the key.
    expect(JSON.stringify(host.connectionState())).not.toContain(KEY);

    expect(await host.removeConnection()).toEqual({ ok: true, state: { saved: null, environment: null } });
    expect(settings.kept()).toBeNull();
  });

  it("keeps nothing the check refused, and says why in its words", async () => {
    for (const answer of [
      { ok: false, reason: "not-mainnet", message: CONNECTION_WORDS.notMainnet },
      { ok: false, reason: "no-answer", message: CONNECTION_WORDS.noAnswer },
    ] as const) {
      const settings = settingsStore({ answer });
      const { host } = start({ entry: null, ownConnection: settings.store });
      expect(await host.saveConnection("https://api.devnet.solana.com")).toEqual({ ok: false, message: answer.message });
      expect(settings.calls.saved).toEqual([]);
      expect(host.connectionState().saved).toBeNull();
    }
  });

  it("says a storage failure in a sentence of its own, never the keychain's", async () => {
    const settings = settingsStore();
    const { host } = start({ entry: null, ownConnection: settings.store });
    settings.fail(new MarketConnectionError(CONNECTION_WORDS.noStorage));
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.noStorage });
    settings.fail(new Error("macOS Keychain could not store the provider key safely"));
    expect(await host.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.notKept });
    expect(await host.removeConnection()).toEqual({ ok: false, message: CONNECTION_WORDS.notRemoved });
    settings.fail(new MarketConnectionError(CONNECTION_WORDS.notRemoved));
    expect(await host.removeConnection()).toEqual({ ok: false, message: CONNECTION_WORDS.notRemoved });
  });

  it("says where the connection comes from, the environment's first, and nothing when it cannot tell", async () => {
    const settings = settingsStore({ environment: "rpc.example.com" });
    const { host } = start({ entry: null, ownConnection: settings.store });
    await host.saveConnection(KEY);
    expect(host.connectionState()).toEqual({ saved: "mainnet.helius-rpc.com", environment: "rpc.example.com" });
    const broken: OwnConnectionStore = {
      ...settings.store,
      savedHost: () => { throw new Error("unreadable"); },
      environmentHost: () => { throw new Error("unreadable"); },
    };
    expect(start({ entry: null, ownConnection: broken }).host.connectionState()).toEqual({ saved: null, environment: null });
    // One that did not open is not said to be in use.
    const locked: OwnConnectionStore = { ...settings.store, environmentHost: () => null, locked: () => ({ earlierKey: true }) };
    expect(start({ entry: null, ownConnection: locked }).host.connectionState())
      .toEqual({ saved: "mainnet.helius-rpc.com", environment: null, locked: { earlierKey: true } });
    // A build without the store keeps nothing and shows nothing.
    const bare = start({ entry: null }).host;
    expect(bare.connectionState()).toEqual({ saved: null, environment: null });
    expect(await bare.saveConnection(KEY)).toEqual({ ok: false, message: CONNECTION_WORDS.notKept });
  });

  it("takes AGENC_MARKET_RPC_URL first, then the person's own key, then AgenC's connection", () => {
    const lines: string[] = [];
    const log = (line: string): void => { lines.push(line); };
    const agenc = (): string => agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef");
    expect(ownRpcUrl({ AGENC_MARKET_RPC_URL: " https://rpc.example.com/0123456789abcdef " }, () => HELIUS, log, agenc)).toBe("https://rpc.example.com/0123456789abcdef");
    expect(ownRpcUrl({}, () => HELIUS, log, agenc)).toBe(HELIUS);
    // An environment value that is not https is not used, as before.
    expect(ownRpcUrl({ AGENC_MARKET_RPC_URL: "http://rpc.example.com/" }, () => HELIUS, log, agenc)).toBe(HELIUS);
    // Nothing of the person's own: AgenC's connection, the default, with this install's id.
    expect(ownRpcUrl({}, () => null, log, agenc)).toBe("https://marketplace.agenc.tech/api/rpc?client=desktop-0123456789abcdef0123456789abcdef");
    expect(lines).toEqual([]);
    // A key that cannot be read back (a locked keychain) is said in the log, and Market goes on with AgenC's connection.
    expect(ownRpcUrl({}, () => { throw new MarketConnectionError("Your own Solana connection could not be read from this computer's secure storage."); }, log, agenc))
      .toBe(agenc());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/could not be read, so AgenC's is used/);
  });

  it("uses proxy limits, pace and shared reads when a saved host is visible but its key is locked", async () => {
    const settings = settingsStore();
    settings.store.save(HELIUS);
    const proxy = agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef");
    let locked = true;
    let asks = 0;
    let resolves = 0;
    const policy: ClientPolicyPort = {
      start() {}, stop() {}, noteLimited() {}, subscribe: () => () => {},
      view: () => ({ seconds: { ...DEFAULT_POLL_SECONDS, marketPanel: 90 }, backgroundPolling: false,
        sharedReads: { enabled: true, baseUrl: null }, slower: false }),
    };
    const sharedReads = new SharedReadsLink({
      policy, switch: { enabled: () => true, set() {} }, onAgencConnection: () => host.onAgencConnection(),
    });
    const { host, states, lines } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" }, clientPolicy: policy, sharedReads,
      resolveNode: () => { throw new Error("stop after choosing the connection"); },
      ownConnection: { ...settings.store, agencLimitReached: async () => { asks++; return { until: Date.now() + 60_000 }; } },
      rpcUrl: () => ownRpcUrl({}, () => {
        resolves++;
        if (locked) throw new Error("locked");
        return settings.kept();
      }, () => {}, () => proxy),
    });
    await host.ensureStarted();
    expect(host.connectionState().saved).toBe("mainnet.helius-rpc.com");
    expect(host.state).toMatchObject({ agencLimitReached: true, backgroundPolling: false, refreshSeconds: { marketPanel: 90 } });
    expect(sharedReads.desired().enabled).toBe(true);
    expect(asks).toBe(1);
    expect(resolves).toBe(1);
    locked = false;
    await host.retry();
    expect(host.state.agencLimitReached).toBeUndefined();
    expect(host.state.refreshSeconds).toBeUndefined();
    expect(sharedReads.desired().enabled).toBe(false);
    expect(asks).toBe(1);
    expect(resolves).toBe(2);
    expect(JSON.stringify({ states, lines })).not.toContain(KEY);
    expect(JSON.stringify({ states, lines })).not.toContain(proxy);
  });

  it("distinguishes a daily price refusal from a short rate limit using the same rules as health", async () => {
    const now = Date.parse("2026-12-12T08:30:00Z");
    const check = (response: Response) => agencLimitReached("https://proxy.example.test", {
      now: () => now, fetch: async () => response,
    });
    const daily = { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED" };
    const resetAt = "2026-12-13T00:00:00Z";
    const busy = { status: 429, headers: { "retry-after": "5" } };
    expect(await check(Response.json({ error: { code: "MARKETPLACE_RPC_RATE_LIMITED" } }, busy))).toBeNull();
    expect(await check(Response.json({ error: daily }, busy))).toEqual({ until: now + 5_000 });
    expect(await check(Response.json({ error: { ...daily, resetAt } }, busy))).toEqual({ until: Date.parse(resetAt) });
    expect(await check(new Response("", { status: 429, headers: { "x-agenc-rpc-daily-remaining": "0" } })))
      .toEqual({ until: Date.parse(resetAt) });
  });

  it("uses the active connection for prices and skips the proxy while today's allowance is spent", async () => {
    const proxy = agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef");
    let selected = proxy;
    const store = settingsStore();
    const read = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const { host } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" },
      resolveNode: () => { throw new Error("stop after choosing the connection"); },
      ownConnection: { ...store.store, agencLimitReached: async () => ({ until: Date.now() + 3_600_000 }) },
      rpcUrl: () => selected,
    });
    const quote = () => host.displaySolUsd(new AbortController().signal);
    await host.ensureStarted();
    expect(host.state.agencLimitReached).toBe(true);
    expect(await quote()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    selected = HELIUS;
    await host.retry();
    selected = proxy; // A later config read must not change the active wallet's route.
    expect(await quote()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe(HELIUS);
  });

  it("never logs a connection the person pasted, kept or refused", async () => {
    const settings = settingsStore({ answer: { ok: false, reason: "no-answer", message: CONNECTION_WORDS.noAnswer } });
    // A start that fails with the address in its own error, as any failure could.
    const { host, lines } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" },
      ownConnection: settings.store,
      resolveNode: () => { throw new Error(`could not run near ${HELIUS} (key ${KEY})`); },
    });
    await host.saveConnection(KEY);
    await host.ensureStarted();
    expect(host.state.status).toBe("unavailable");
    expect(lines.some((line) => line.includes("[solana connection]"))).toBe(true);
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it.skipIf(node === null || process.platform === "win32").each([undefined, "A".repeat(43)])(
    "hands the wallet service its connection and optional USDC table only on stdin (case %#)",
    async (address) => {
      // A stand-in for the service: it notes how it was started and the start-up
      // line it read, says the address on stderr as a careless service might,
      // and answers ready. Then the host finds no wallet socket and gives up.
      const folder = mkdtempSync(join(tmpdir(), "agenc-market-fake-service-"));
      const service = join(folder, "service.mjs");
      writeFileSync(service, [
        'import { mkdirSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'const dataDir = process.argv[process.argv.indexOf("--data-dir") + 1];',
        "mkdirSync(dataDir, { recursive: true });",
        'let buffered = "";',
        'process.stdin.setEncoding("utf8");',
        'process.stdin.on("data", (chunk) => {',
        "  buffered += chunk;",
        '  const newline = buffered.indexOf("\\n");',
        "  if (newline === -1) return;",
        "  const startup = JSON.parse(buffered.slice(0, newline));",
        '  const { rpcUrl, usdcLookupTable, earn } = startup;',
        '  writeFileSync(join(dataDir, "started.json"), JSON.stringify({ argv: process.argv, env: process.env, rpcUrl, usdcLookupTable, earn }));',
        '  process.stderr.write("reading the chain at " + startup.rpcUrl + "\\n");',
        '  if (usdcLookupTable) process.stderr.write("table " + usdcLookupTable.address + "\\n");',
        '  process.stdout.write(JSON.stringify({ ready: true }) + "\\n");',
        "});",
        "process.stdin.on('end', () => process.exit(0));",
      ].join("\n"));
      const { host, userDataPath, lines, states } = start({
        entry: { file: service, kind: "bundle" },
        rpcUrl: () => HELIUS,
        mainnetUsdcTable: address,
        serviceEnv: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      });
      await host.ensureStarted();
      expect(host.state.status).toBe("error");
      const started = JSON.parse(readFileSync(join(userDataPath, "wallet", "started.json"), "utf8")) as {
        argv: string[];
        env: Record<string, string>;
        rpcUrl: string | null;
        usdcLookupTable?: unknown;
        earn: unknown;
      };
      // It came in the start-up line, whole...
      expect(started.rpcUrl).toBe(HELIUS);
      // ...and in nothing else the service was started with.
      expect(JSON.stringify(started.argv)).not.toContain(KEY);
      expect(JSON.stringify(started.env)).not.toContain(KEY);
      expect(Object.keys(started.env).some((name) => /RPC/i.test(name))).toBe(false);
      // What the service said reached the log without it.
      expect(await waitFor(() => lines.some((line) => line.includes("reading the chain at [solana connection]")), 5_000)).toBe(true);
      expect(lines.join("\n")).not.toContain(KEY);
      if (address === undefined) {
        expect(started).not.toHaveProperty("usdcLookupTable");
      } else {
        expect(started.usdcLookupTable).toEqual({ network: "mainnet", address });
        const { argv, env, earn } = started;
        expect(JSON.stringify({ argv, env, earn, states, lines })).not.toContain(address);
      }
    },
    30_000,
  );

  it("hands over AgenC's connection beside a person's own, and none beside AgenC's or one from the environment", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-market-fake-service-")), service = join(folder, "service.mjs");
    writeFileSync(service, [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'const dataDir = process.argv[process.argv.indexOf("--data-dir") + 1];',
      "mkdirSync(dataDir, { recursive: true });",
      'let buffered = "";',
      'process.stdin.on("data", (chunk) => {',
      "  buffered += chunk;",
      '  if (!buffered.includes("\\n")) return;',
      '  writeFileSync(join(dataDir, "started.json"), buffered);',
      '  process.stdout.write(JSON.stringify({ ready: true }) + "\\n");',
      "});",
      "process.stdin.on('end', () => process.exit(0));",
    ].join("\n"));
    const agenc = "https://marketplace.agenc.tech/api/rpc?client=desktop-" + "a".repeat(32);
    for (const [url, environment, standIn] of [[HELIUS, undefined, agenc], [HELIUS, "rpc.example", undefined], [agenc, undefined, undefined]] as const) {
      const { store } = settingsStore({ environment });
      store.save(HELIUS);
      const { host, userDataPath } = start({ entry: { file: service, kind: "bundle" }, rpcUrl: () => url, ownConnection: { ...store, agencUrl: () => agenc } });
      await host.ensureStarted();
      const line = JSON.parse(readFileSync(join(userDataPath, "wallet", "started.json"), "utf8")) as { rpcUrl: string; standInUrl?: string };
      expect([line.rpcUrl, line.standInUrl]).toEqual([url, standIn]);
    }
  }, 30_000);

  it("says AgenC's daily limit in its state, only while real money is on AgenC's connection, asking at most once a minute", async () => {
    let asked = 0;
    const until = Date.now() + 60 * 60_000;
    const settings = settingsStore();
    const store: OwnConnectionStore = {
      ...settings.store,
      agencLimitReached: async () => {
        asked += 1;
        return { until };
      },
    };
    // A start that gets as far as starting, then cannot run the service here.
    const { host, states } = start({
      entry: { file: "/nowhere/service.mjs", kind: "bundle" },
      ownConnection: store,
      resolveNode: () => { throw new Error("no runtime here"); },
    });
    await host.ensureStarted();
    expect(await waitFor(() => host.state.agencLimitReached === true)).toBe(true);
    expect(states.at(-1)?.agencLimitReached).toBe(true);
    expect(asked).toBe(1);
    // Starting again within the minute does not ask again.
    await host.retry();
    expect(asked).toBe(1);
    expect(host.state.agencLimitReached).toBe(true);
    // With the person's own key, the line is not about the connection in use.
    expect(await host.saveConnection(KEY)).toMatchObject({ ok: true });
    expect(host.state.agencLimitReached).toBeUndefined();
    // Back to AgenC's connection: the change forgets the old answer, and the next start asks again.
    await host.removeConnection();
    await host.connectionChanged();
    expect(host.state.agencLimitReached).toBeUndefined();
    await host.ensureStarted();
    expect(await waitFor(() => asked === 2)).toBe(true);
    expect(await waitFor(() => host.state.agencLimitReached === true)).toBe(true);
  });

  it("never asks AgenC's connection while practice money, the environment or the person's own key is in use", async () => {
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return { until: Date.now() + 60_000 };
    };
    const failing = { entry: { file: "/nowhere/service.mjs", kind: "bundle" as const }, resolveNode: () => { throw new Error("no runtime here"); } };
    const fromEnvironment = start({ ...failing, ownConnection: { ...settingsStore({ environment: "rpc.example.com" }).store, agencLimitReached: ask } });
    await fromEnvironment.host.ensureStarted();
    const own = settingsStore();
    const withKey = start({ ...failing, ownConnection: { ...own.store, agencLimitReached: ask } });
    await withKey.host.saveConnection(KEY);
    await withKey.host.ensureStarted();
    const practice = start({ ...failing, entry: { file: "/nowhere/service.mjs", kind: "checkout" }, ownConnection: { ...settingsStore().store, agencLimitReached: ask } });
    await practice.host.setNetwork("sandbox");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(0);
    for (const { host } of [fromEnvironment, withKey, practice]) expect(host.state.agencLimitReached).toBeUndefined();
  });

  it("starts nothing when no real-money wallet runs: the next start takes the new connection", async () => {
    const { host, states } = start({ entry: null });
    await host.connectionChanged();
    expect(states).toEqual([]);
    expect(host.state.status).toBe("off");
  });
});

describe("the background wallet's startup settings", () => {
  const table = "A".repeat(43);
  const proxy = agencConnectionUrl("desktop-0123456789abcdef0123456789abcdef");

  // Use the host's actual paid-job fence and registration rotation. Only the
  // service manager, unlock and owner socket are stand-ins.
  function background(resident: boolean, failHello = false, initialRpc: string | null = null, keyDoorReady?: () => Promise<boolean>) {
    const secret = randomBytes(32);
    let rpc = initialRpc;
    let token = resident ? "previous" : "";
    let timeout = failHello;
    let running = true;
    const reader = join(mkdtempSync(join(tmpdir(), "wallet-status-")), "status.mjs");
    writeFileSync(reader, 'import { writeSync } from "node:fs"; writeSync(1, "idle\\n");');
    const stop = vi.fn(async () => {
      running = false;
      token = "";
      rmSync(claims.lock);
      return true;
    });
    const manager: BackgroundServiceManager = {
      kind: "launchd",
      running: async spec => running && spec.name === unit,
      pid: async () => running ? process.pid : null,
      start: async spec => {
        unit = spec.name;
        claims = fixtureClaims(userDataPath);
        running = true;
      },
      stop: async () => { await stop(); },
    };
    const { host, userDataPath, lines } = start({
      secret, keyDoorReady, rpcUrl: () => rpc, mainnetUsdcTable: table, background: manager, entry: { file: reader, kind: "checkout" },
      bindUpdateProcess: async () => ({ release() {}, stop }),
    });
    let unit = backgroundName(userDataPath, "mainnet");
    let claims = fixtureClaims(userDataPath);
    writeFileSync(join(userDataPath, "wallet", "mainnet", "vault.json"), "fixture");
    const folder = join(userDataPath, "wallet", "background");
    mkdirSync(folder, { recursive: true });
    const mark = () => join(folder, unit + ".connection");
    const socket = marketSocketPath(userDataPath, "mainnet");
    const opening = vi.spyOn(unlock, "openBackgroundWallet").mockImplementation(async options => {
      if (token) return { socket, ownerToken: token, unlocked: false };
      const line = options.startup();
      if (keyDoorReady) expect(line.earn).toMatchObject({ waitForKeyDoor: true });
      expect(line.usdcLookupTable).toEqual({ network: "mainnet", address: table });
      expect(line.rpcUrl ?? null).toBe(rpc);
      token = line.ownerToken;
      return { socket, ownerToken: token, unlocked: true };
    });
    const call = vi.fn(async (method: string, _params: unknown) => method === "overview" ? {
      earning: keyDoorReady ? "open" : "off", capabilities: keyDoorReady ? [...WALLET_CAPABILITIES, "room-ready"] : WALLET_CAPABILITIES,
      agents: [{ id: "agent_1", scope: null, earn: { enabled: false, state: "off" } }],
    } : {});
    vi.spyOn(socketClient, "connectWallet").mockImplementation(async options => {
      if (timeout && token !== "previous") {
        timeout = false;
        throw new socketClient.WalletClientError("NETWORK", "The wallet service did not answer.");
      }
      if (options.socketPath !== socket || options.token !== token) throw new Error("Wrong wallet");
      return { role: "owner", agentId: null, close() {}, call } as socketClient.WalletClient;
    });
    const settled = () => host.state.status === "ready" && !host.earningState().pending;
    return {
      host, secret, lines, stop, opening, mark, claims, settled, call,
      changeOwner: () => { token = "another"; },
      changeRpc: () => { rpc = HELIUS; return host.connectionChanged(); },
    };
  }

  it("gives the panel and the notices other people's names in one plain line", async () => {
    const test = background(true);
    writeFileSync(test.mark(), connectionMark(test.secret, null, table));
    const unseen = String.fromCodePoint(0x202e, 0xe0041);
    const page = { services: [{ listing: "L", name: `Haiku${unseen} Writer` }], total: 1 };
    const catalog = vi.spyOn(marketFind, "createPublicCatalogClient").mockReturnValue({ close() {}, search: async () => page as never });
    try {
      await test.host.ensureStarted();
      expect(test.host.state.status, test.lines.join("\n")).toBe("ready");
      test.call.mockImplementation(async () => ({ jobs: [{ id: "job_1", title: `Rain${unseen}\nsong` }] }) as never);
      expect(await test.host.call("jobs.list", {})).toEqual({ ok: true, result: { jobs: [{ id: "job_1", title: "Rain song" }] } });
      expect(await test.host.publicSearch({})).toEqual({ ...page, services: [{ listing: "L", name: "Haiku Writer" }] });
    } finally {
      test.call.mockImplementation(async () => ({ agents: [] }) as never);
      await test.host.stop();
      catalog.mockRestore();
    }
  });

  it.each([false, true])("waits for the key door before unlock and announces it once after authentication (resident %s)", async resident => {
    let open!: (ready: boolean) => void;
    const door = new Promise<boolean>(resolve => { open = resolve; });
    const asked = vi.fn(() => door);
    const test = background(resident, false, null, asked);
    if (resident) writeFileSync(test.mark(), connectionMark(test.secret, null, table));
    const starting = test.host.ensureStarted();
    try {
      await waitFor(() => asked.mock.calls.length > 0 || test.opening.mock.calls.length > 0, 1500);
      expect(test.opening).not.toHaveBeenCalled();
      expect(asked).toHaveBeenCalled();
    } finally { open(true); }
    await starting;
    await test.host.ensureStarted();
    expect(test.host.state.status, test.lines.join("\n")).toBe("ready");
    const calls = () => test.call.mock.calls.filter(([method]) => method === "earn.checkRoom");
    expect(calls()).toEqual([["earn.checkRoom", { ready: true }]]);
    expect(test.call.mock.calls[0]?.[0]).toBe("overview");
    await test.host.call("work.list", { agentId: "agent_1" });
    await test.host.call("work.quote", { agentId: "agent_1", action: "release", checkRoom: true });
    expect(calls()).toHaveLength(1);
    await test.host.call("work.list", { agentId: "agent_1", checkRoom: true });
    expect(calls().at(-1)).toEqual(["earn.checkRoom", { agentId: "agent_1" }]);
    await test.host.call("work.quote", { agentId: "agent_1", action: "claim", checkRoom: true });
    expect(calls()).toHaveLength(3);
    await test.host.stop();
    expect(calls().at(-1)).toEqual(["earn.checkRoom", { ready: false }]);
  });

  it("applies the spending fence only to a browse that explicitly asks to check a blocked seller again", () => {
    expect(movesMoney("work.list", { agentId: "agent_1" })).toBe(false);
    expect(movesMoney("work.list", { agentId: "agent_1", checkRoom: true })).toBe(true);
    expect(movesMoney("earn.checkRoom", { ready: true })).toBe(true);
    expect(movesMoney("earn.checkRoom", { ready: false })).toBe(false);
  });

  it("keeps the wallet available but never announces a failed key door", async () => {
    const asked = vi.fn(async () => false);
    const test = background(false, false, null, asked);
    await test.host.ensureStarted();
    expect(asked).toHaveBeenCalled();
    expect(test.host.state.status).toBe("ready");
    expect(test.call.mock.calls.some(([method]) => method === "earn.checkRoom")).toBe(false);
  });

  it.each([null, proxy])("keeps the unlock mark only after the timed-out owner hello succeeds on reconnect (case %#)", async rpc => {
    const test = background(false, true, rpc);
    // A wallet that ran before this one left its log behind. It goes once the new one is authenticated.
    const earlier = test.mark().replace(/\.connection$/, "-01234567-89ab-cdef-0123-456789abcdef.log");
    writeFileSync(earlier, "x");
    utimesSync(earlier, new Date(0), new Date(0));
    await test.host.ensureStarted();
    expect(test.host.state.status).toBe("error");
    expect(existsSync(test.mark())).toBe(false);
    expect(existsSync(earlier)).toBe(true);
    await test.host.ensureStarted();
    expect(await waitFor(test.settled)).toBe(true);
    expect(test.opening).toHaveBeenCalledTimes(2);
    expect(readFileSync(test.mark(), "utf8").trim()).toBe(connectionMark(test.secret, rpc, table));
    expect(existsSync(earlier)).toBe(false);
    expect(test.host.onAgencConnection()).toBe(true);
    expect(test.lines.join("\n")).not.toContain("older Solana settings");
    expect(test.stop).not.toHaveBeenCalled();
  });

  it.each(["no mark", "bare RPC mark"])("waits for paid work then replaces a wallet with %s once", async kind => {
    const rpc = kind === "bare RPC mark" ? proxy : null;
    const test = background(true, false, rpc);
    const previous = test.mark();
    if (kind === "bare RPC mark") writeFileSync(previous, connectionMark(test.secret, rpc));
    test.claims.job("working");
    await test.host.ensureStarted();
    expect(await waitFor(test.claims.held)).toBe(true);
    expect(test.stop).not.toHaveBeenCalled();
    test.claims.job(null);
    expect(await waitFor(() => test.mark() !== previous && test.settled())).toBe(true);
    expect(readFileSync(test.mark(), "utf8").trim()).toBe(connectionMark(test.secret, rpc, table));
    await test.host.retry();
    expect(await waitFor(test.settled)).toBe(true);
    expect(test.stop).toHaveBeenCalledOnce();
  });

  it("does not restart a replacement after its first owner hello times out", async () => {
    const test = background(true, true);
    const previous = test.mark();
    await test.host.ensureStarted();
    expect(await waitFor(() => test.mark() !== previous && test.host.state.status === "error")).toBe(true);
    expect(existsSync(test.mark())).toBe(false);
    await test.host.ensureStarted();
    expect(await waitFor(test.settled)).toBe(true);
    expect(readFileSync(test.mark(), "utf8").trim()).toBe(connectionMark(test.secret, null, table));
    expect(test.stop).toHaveBeenCalledOnce();
  });

  it("still applies an RPC change after a table restart and a failed hello", async () => {
    const test = background(true, true);
    const previous = test.mark();
    await test.host.ensureStarted();
    expect(await waitFor(() => test.mark() !== previous && test.host.state.status === "error")).toBe(true);
    const replacement = test.mark();
    await test.changeRpc();
    expect(await waitFor(() => test.mark() !== replacement && test.settled())).toBe(true);
    expect(readFileSync(replacement, "utf8").trim()).toBe(connectionMark(test.secret, null, table));
    expect(readFileSync(test.mark(), "utf8").trim()).toBe(connectionMark(test.secret, HELIUS, table));
    expect(test.stop).toHaveBeenCalledTimes(2);
    expect(test.lines.join("\n")).not.toContain(KEY);
  });

  it("cannot give the pending mark to another owner or restart again under a fresh unit name", async () => {
    const test = background(true, true);
    const previous = test.mark();
    await test.host.ensureStarted();
    expect(await waitFor(() => test.mark() !== previous && test.host.state.status === "error")).toBe(true);
    test.changeOwner();
    await test.host.ensureStarted();
    expect(await waitFor(test.settled)).toBe(true);
    expect(existsSync(test.mark())).toBe(false);
    expect(test.lines.join("\n")).toContain("Leaving the wallet running");
    expect(test.stop).toHaveBeenCalledOnce();
  });
});

/**
 * A Solana connection on this computer that notes every request and answers
 * none, like one that is down. Its address carries a key, as a provider's does.
 */
async function recordingConnection(): Promise<{ url: string; hits: () => number }> {
  let hits = 0;
  const server = createServer((request) => {
    hits += 1;
    request.resume();
    request.on("end", () => request.socket.destroy());
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/?api-key=${KEY}`, hits: () => hits };
}

describe.skipIf(!live)("a new connection with the real wallet service (real money)", () => {
  it("says at once that AgenC's connection refuses this install for the day, while the wallet would still be waiting", async () => {
    // A stand-in for AgenC's proxy once this install used today's share: every call refused, as the proxy does.
    let refused = 0;
    const resetAt = new Date(Date.now() + 8 * 60 * 60_000).toISOString();
    const server = createServer((request, response) => {
      refused += 1;
      request.resume();
      request.on("end", () => {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
        response.end(JSON.stringify({ error: { code: "MARKETPLACE_RPC_DAILY_LIMIT_REACHED", message: "Daily marketplace RPC limit reached for this client.", scope: "client", resetAt } }));
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rpc?client=desktop-0123456789abcdef0123456789abcdef`;
    const { host, states } = start({
      rpcUrl: () => url,
      secret: randomBytes(32),
      ownConnection: { ...settingsStore().store, agencUrl: () => url, agencLimitReached: () => agencLimitReached(url) },
    });
    const starting = host.ensureStarted();
    // Said while Market is still opening: the wallet's own reads wait out each refusal first.
    expect(await waitFor(() => states.some((state) => state.agencLimitReached === true), 15_000)).toBe(true);
    expect(states.find((state) => state.agencLimitReached === true)?.status).toBe("starting");
    await starting;
    expect(refused).toBeGreaterThan(1);
    expect(host.state.agencLimitReached).toBe(true);
  }, 180_000);

  it("starts the wallet this app runs again with it, at once", async () => {
    const first = await recordingConnection();
    const second = await recordingConnection();
    let current = first.url;
    // The same key on every start, as this app keeps it: the wallet must open again.
    const { host, lines } = start({ rpcUrl: () => current, secret: randomBytes(32) });
    await host.ensureStarted();
    expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
    expect(await waitFor(() => first.hits() > 0)).toBe(true);

    current = second.url;
    await host.connectionChanged();
    expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
    expect(await waitFor(() => second.hits() > 0)).toBe(true);
    // The wallet that had the old one is gone: nothing asks it any more.
    const before = first.hits();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(first.hits()).toBe(before);
    expect(lines.join("\n")).not.toContain(KEY);
  }, 120_000);

  it("starts a wallet in the background again with it, and notes which one it holds without the address", async () => {
    const first = await recordingConnection();
    const second = await recordingConnection();
    let current = first.url;
    const secret = randomBytes(32);
    const manager = processManager();
    const { host, userDataPath, lines } = start({
      rpcUrl: () => current,
      secret,
      background: manager,
      backgroundAllowed: (network) => network === "mainnet",
    });
    const folder = join(userDataPath, "wallet", "background");
    const name = backgroundName(userDataPath, "mainnet");
    const pidOf = (): number => Number(readFileSync(join(folder, `${name}.pid`), "utf8"));
    const markOf = (): string => readFileSync(join(folder, `${name}.connection`), "utf8").trim();
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const pids: number[] = [];
    try {
      await host.ensureStarted();
      expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
      pids.push(pidOf());
      expect(lines.some((line) => /background \(process, unlocked\)/.test(line))).toBe(true);
      // The mark names the connection without the address in it.
      expect(markOf()).toBe(connectionMark(secret, first.url));
      expect(readFileSync(join(folder, `${name}.connection`), "utf8")).not.toContain(KEY);
      expect(await waitFor(() => first.hits() > 0)).toBe(true);

      current = second.url;
      await host.connectionChanged();
      // Connected to again as it is first, then started again with the new
      // connection once no agent has a paid job (none here).
      const restarted = (): boolean => {
        try {
          return pidOf() !== pids[0] && markOf() === connectionMark(secret, second.url);
        } catch {
          return false;
        }
      };
      expect(await waitFor(restarted)).toBe(true);
      expect(await waitFor(() => host.state.status === "ready")).toBe(true);
      expect(host.state, host.state.message ?? "").toMatchObject({ status: "ready", network: "mainnet" });
      pids.push(pidOf());
      // A new service, unlocked with the new connection; the old one is gone.
      expect(pids[1]).not.toBe(pids[0]);
      expect(alive(pids[0]!)).toBe(false);
      expect(markOf()).toBe(connectionMark(secret, second.url));
      expect(await waitFor(() => second.hits() > 0)).toBe(true);
      expect(lines.some((line) => /again with the Solana connection now in use/.test(line))).toBe(true);

      // Asked again with nothing changed, it reconnects to the same one.
      await host.retry();
      expect(host.state.status).toBe("ready");
      expect(pidOf()).toBe(pids[1]);
      expect(lines.join("\n")).not.toContain(KEY);
    } finally {
      await host.stop();
      for (const pid of pids) if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 180_000);
});
