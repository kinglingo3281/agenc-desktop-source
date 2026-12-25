/**
 * Settings > Market opened on an old failure of the job room (0.1.35). 0.1.34, a tester's PC: Settings said "The
 * selected agent needs its job room login." in the morning, from a check of the evening before that the switch's Off
 * had ended. The login was fine, nothing said how old the line was, and with Earns off no wallet checked again. Held
 * here: the old result stands with its time, the room is checked again as the wallet checks it before a claim, one
 * check at a time and none where nothing old is shown, and what it finds replaces the old line.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketEarningState } from "../../shared/market.js";
import { keepRoomCheckResult, readRoomCheck } from "./jobFailure.js";
import { MarketHost } from "./marketHost.js";
import { paidRoomScope } from "./paidAgent.js";
import { ROOM_CHECK_UNKNOWN } from "./roomCheckWords.js";
import { runRoomCheck } from "./roomRecheck.js";

const LOGIN = "The selected agent needs its job room login.";
const SCOPE = "claude-code:" + "a".repeat(64);
const MINUTE = 60_000;

/** Stands in for the room's program: it says how it was run, then goes on until it is let go. What it finds, the test keeps. */
const PROGRAM = `
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const rooms = process.argv[4];
const say = (value) => appendFileSync(join(rooms, "runs"), JSON.stringify(value) + "\\n");
process.on("SIGTERM", () => { say("stopped"); process.exit(1); });
say({ args: process.argv.slice(2), wallet: process.env.AGENC_JOB_WALLET_PID === String(process.ppid), env: Object.keys(process.env).filter(name => name.startsWith("TEST_")) });
setInterval(() => { if (existsSync(join(rooms, "end"))) process.exit(0); }, 10);
`;

const hosts: MarketHost[] = [];
const folders: string[] = [];
beforeEach(() => {
  // Only the clock is fake: the check is a program of its own.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 18, 7, 30) });
});
afterEach(async () => {
  const stopped = hosts.splice(0);
  await Promise.all(stopped.map((host) => host.stop()));
  // A check writes into its folder until its program is gone.
  await waitFor(() => stopped.every((host) => !host.checkingRoom));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.useRealTimers();
});

const waitFor = async (done: () => boolean, ms = 5_000): Promise<boolean> => {
  for (const end = performance.now() + ms; performance.now() < end; ) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return done();
};

/** Market's host with a room on this computer and no wallet: what its last checks kept is read as the app reads it. */
function market(options: { takeJobs?: boolean; room?: boolean } = {}) {
  const rooms = mkdtempSync(join(tmpdir(), "agenc-room-recheck-"));
  folders.push(rooms);
  const program = join(rooms, "check.mjs");
  writeFileSync(program, PROGRAM);
  const told: MarketEarningState[] = [];
  const lines: string[] = [];
  const room = options.room ?? true;
  const host = new MarketHost({
    userDataPath: rooms,
    resolveService: () => null,
    resolveNode: () => null,
    serviceEnv: () => ({ PATH: process.env.PATH, TEST_WALLET_ENV: "1" }),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => (room ? {
      jobRoom: true, argv: [process.execPath, program, "job"], mode: "sandboxed", envAllowlist: [], timeoutMs: 60_000,
      readiness: { argv: [process.execPath, program, "self-test", "/assets", rooms, "/core"], timeoutMs: 20_000 },
    } : null),
    realMoneyEarning: () => (options.takeJobs === false ? "off" : "open"),
    earningChoice: {
      takeJobs: () => options.takeJobs !== false, setTakeJobs: () => {}, environment: () => null,
      room: () => (room ? { available: true } : { available: false, reason: "The job room needs macOS 13 or later." }),
    },
    jobFailure: () => ["The job failed."],
    roomCheck: () => readRoomCheck(rooms, SCOPE),
    onEarning: (state: MarketEarningState) => told.push(state),
    onState: () => {},
    onEvent: () => {},
    log: (line: string) => lines.push(line),
  } as never);
  hosts.push(host);
  return {
    host, rooms, told, lines,
    /** A check that started `ago` ms ago and ended so. */
    keep: (ago: number, result: { ok: boolean; said?: string }): number => {
      const started = Date.now() - ago;
      keepRoomCheckResult(rooms, { started, scope: SCOPE }, result);
      return started;
    },
    /** What the program said so far: whole lines only, since it may be writing the next one. */
    runs: (): unknown[] => (existsSync(join(rooms, "runs")) ? readFileSync(join(rooms, "runs"), "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as unknown) : []),
    /** Let the check under way end. */
    end: async (): Promise<void> => {
      writeFileSync(join(rooms, "end"), "");
      expect(await waitFor(() => host.earningState().checkingRoom === undefined)).toBe(true);
    },
  };
}
const later = (minutes: number): void => { vi.setSystemTime(Date.now() + minutes * MINUTE); };

describe("Settings > Market opened on an old failure of the job room", () => {
  it("says it with its time while the room is checked again the wallet's way, and nothing once that passed", async () => {
    const { host, rooms, told, keep, runs, end } = market();
    const old = keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    expect(host.earningState()).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: old });
    expect(host.earningState().checkingRoom).toBeUndefined();
    expect(host.recheckRoom()).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: old, checkingRoom: true });
    expect(told.at(-1)).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: old, checkingRoom: true });
    expect(await waitFor(() => runs().length > 0)).toBe(true);
    // The wallet's own words for a stranger's public job, its environment, and this app in its place.
    expect(runs()).toEqual([{
      args: ["self-test", "/assets", rooms, "/core", "room-model-admission-v1", "admit", "external", "public"],
      wallet: true, env: ["TEST_WALLET_ENV"],
    }]);
    keep(0, { ok: true });
    await end();
    for (const state of [host.earningState(), told.at(-1)!]) {
      expect(state.jobFailure).toBeUndefined();
      expect(state.roomCheckedAt).toBeUndefined();
      expect(state.checkingRoom).toBeUndefined();
    }
  });

  it.each([
    ["passed", { ok: true }, "market: the job room passed its check"],
    ["failed with a reason", { ok: false, said: "room-login storage dsh" }, "market: the job room did not pass its check: AgenC could not read its own saved choice for paid jobs. " +
      "Quit AgenC and open it again. If this stays, choose AgenC Core in Settings > Market, then your agent again."],
    ["failed with nothing to say", { ok: false }, "market: the job room did not pass its check: it kept no reason"],
  ])("writes into the log how that check ended when it %s", async (_name, result, line) => {
    const { host, lines, runs, keep, end } = market();
    keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    host.recheckRoom();
    expect(await waitFor(() => runs().length > 0)).toBe(true);
    keep(0, result);
    await end();
    expect(lines).toEqual(["market: checking the job room again, as its last failure is old", line]);
  });

  it("runs one check at a time, and none again for what it just found", async () => {
    const { host, keep, runs, end } = market();
    keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    host.recheckRoom();
    expect(host.recheckRoom().checkingRoom).toBe(true);
    expect(await waitFor(() => runs().length > 0)).toBe(true);
    const found = keep(0, { ok: false });
    await end();
    later(2);
    expect(host.recheckRoom()).toMatchObject({ jobFailure: ROOM_CHECK_UNKNOWN, roomCheckedAt: found });
    expect(host.earningState().checkingRoom).toBeUndefined();
    expect(runs()).toHaveLength(1);
  });

  it("leaves a check of the last few minutes alone, and checks an older one again", () => {
    const { host, keep } = market();
    later(1);
    const found = keep(0, { ok: false, said: LOGIN });
    later(4);
    expect(host.recheckRoom()).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: found });
    expect(host.earningState().checkingRoom).toBeUndefined();
    later(2);
    expect(host.recheckRoom().checkingRoom).toBe(true);
  });

  it("checks a recent one again when it is from before this app or its wallet started: the stop may have cut it short", async () => {
    const before = market();
    before.keep(1 * MINUTE, { ok: false, said: LOGIN });
    expect(before.host.recheckRoom().checkingRoom).toBe(true);
    const { host, keep } = market();
    later(1);
    keep(0, { ok: false, said: LOGIN });
    later(1);
    expect(host.recheckRoom().checkingRoom).toBeUndefined();
    // The wallet is started again, as the switch's Off and On do.
    await host.ensureStarted();
    expect(host.recheckRoom().checkingRoom).toBe(true);
  });

  it("starts no virtual computer where no old failure of the room is shown", async () => {
    const passed = market();
    passed.keep(14 * 60 * MINUTE, { ok: true });
    expect(passed.host.recheckRoom()).not.toHaveProperty("roomCheckedAt");
    const never = market();
    never.host.recheckRoom();
    // With the switch off no agent takes a job. The old line still says when it is from.
    const off = market({ takeJobs: false });
    const old = off.keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    expect(off.host.recheckRoom()).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: old });
    const noRoom = market({ room: false });
    noRoom.keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    noRoom.host.recheckRoom();
    // A job's own failure is no check's: it has no time of one.
    const job = market();
    job.host.noteWalletLine("earn agent_1: task.execution-failed");
    later(60);
    expect(job.host.recheckRoom().jobFailure).toBeDefined();
    expect(job.host.earningState()).not.toHaveProperty("roomCheckedAt");
    for (const { host } of [passed, never, off, noRoom, job]) expect(host.earningState().checkingRoom).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const { runs } of [passed, never, off, noRoom, job]) expect(runs()).toEqual([]);
  });

  it("goes back to the old result and its time when the new check was cut short", async () => {
    const { host, keep, end } = market();
    const old = keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    host.recheckRoom();
    await end();
    expect(host.earningState()).toMatchObject({ jobFailure: LOGIN, roomCheckedAt: old });
    expect(host.earningState().checkingRoom).toBeUndefined();
  });

  it("says what the new check found in place of a failure the wallet told before it", async () => {
    const { host, keep, end } = market();
    const told = Date.now();
    host.noteWalletLine("earn agent_1: job room not ready: executor exited with code 1");
    expect(host.earningState()).toMatchObject({ jobFailure: ROOM_CHECK_UNKNOWN, roomCheckedAt: told });
    later(30);
    expect(host.recheckRoom().checkingRoom).toBe(true);
    keep(0, { ok: true });
    await end();
    expect(host.earningState().jobFailure).toBeUndefined();
  });

  it("stops the check when the app quits", async () => {
    const { host, keep, runs } = market();
    keep(14 * 60 * MINUTE, { ok: false, said: LOGIN });
    host.recheckRoom();
    expect(await waitFor(() => runs().length > 0)).toBe(true);
    await host.stop();
    expect(await waitFor(() => !host.checkingRoom)).toBe(true);
    expect(host.recheckRoom().checkingRoom).toBeUndefined();
    expect(runs()).toEqual([expect.objectContaining({ wallet: true }), "stopped"]);
  });
});

describe.skipIf(process.platform === "win32")("the room's own program, run by this app", () => {
  let base = "";
  let program = "";
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "agenc-room-recheck-program-"));
    program = join(base, "job-room.mjs");
    // Built the way scripts/build-job-room.mjs builds it.
    await build({
      entryPoints: [join(__dirname, "jobRoom", "main.ts")],
      outfile: program, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "silent",
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
    });
  }, 60_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("takes this app for its wallet and keeps what it finds, and nothing once it was told to stop", async () => {
    vi.useRealTimers();
    const rooms = join(base, "market-jobs"), assets = join(base, "no-system-files"), core = join(base, "agenc");
    mkdirSync(rooms, { mode: 0o700 });
    mkdirSync(assets);
    writeFileSync(core, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const readiness = { argv: [process.execPath, program, "self-test", assets, rooms, core], timeoutMs: 60_000 };
    const env = { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const scope = paidRoomScope(rooms);
    const stopped = new AbortController();
    const cut = runRoomCheck(readiness, env, stopped.signal).catch(() => undefined);
    stopped.abort();
    await cut;
    expect(readRoomCheck(rooms, scope)).toBeNull();
    // A program that is no child of the wallet it names keeps nothing (roomCheckSaid.test.ts): a result shows it was let in.
    const began = Date.now();
    await runRoomCheck(readiness, env, new AbortController().signal);
    const found = readRoomCheck(rooms, scope);
    expect(found).toMatchObject({ ok: false });
    expect(found!.started).toBeGreaterThanOrEqual(began);
  }, 60_000);
});
