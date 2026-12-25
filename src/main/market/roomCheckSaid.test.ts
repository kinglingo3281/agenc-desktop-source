// 0.1.24, a tester's PC, 2026-12-04 (wallet in the background under the person's service manager). The room's check
// before a claim kept why it refused (".room-check.last-failure"), but Market said it nowhere: not in Settings or Home,
// which learned it only from a child wallet's log line, and not in Open jobs, which said "No eligible jobs on this
// page." alone. Then, after the login was fine again, "The job room is not ready. No job was taken." stood on the agent
// for 30 s after Take job while its claim went on to land: the wallet keeps an agent in that error until something
// else happens to it. Held here: the kept result is said in Settings, Home and Open jobs for a wallet of any kind, only
// in Market's own words from a closed set; the newest check's result wins, for the saved login chosen now; and the
// agent's line says the take's step while a take is tried, which is never taken as the room's recovery.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE, roomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import type { PaidAgentChoice } from "../../shared/paidRoomAgents.js";
import { forgetRoomChecks, keepRoomCheckResult, readRoomCheck, readRoomCheckFailure, ROOM_CHECKS } from "./jobFailure.js";
import { paidAgentStore, paidLoginCurrent, paidRoomScope, paidSelectionEpoch } from "./paidAgent.js";
import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
import { readJobKeys } from "./jobRoom/jobKeysClient.js";
import { serveJobKeys } from "./jobKeys.js";
import { startingModels } from "../../shared/paidModels.js";
import { LOGIN_LACKS_MODEL } from "../../shared/paidAgent.js";
import { checkClaudeAdmission, verifyRoomProvider } from "./verifyRoomProvider.js";
import { checkClaudeLogin } from "./jobRoom/connected/provider.js";
import { checkLease, CODEX_LOGIN_CHANGED, codexCheckEnd, codexCheckHeld } from "./jobRoom/checkLease.js";
import { RoomUnavailable } from "./jobRoom/room.js";
import { MarketHost } from "./marketHost.js";
import { CODEX_CHECK_SENTENCES, KEY_PROBLEM_SENTENCES, ROOM_CHECK_UNKNOWN, ROOM_NEEDS_UPDATE, roomCheckWords } from "./roomCheckWords.js";
import { CODEX_CHECK_FAILURES } from "./jobRoom/connected/codex/responses.js";
import { paidJobKeyProblem } from "./jobRoom/job.js";
import { presentRoomStates, roomCheckText, roomPassedSince, WALLET_NOT_READY } from "./roomNotReady.js";

vi.mock("./jobRoom/connected/provider.js", async original => {
  const provider = await original<typeof import("./jobRoom/connected/provider.js")>();
  return { ...provider, checkClaudeLogin: vi.fn(provider.checkClaudeLogin) };
});

const LOGIN = "The selected agent needs its job room login.";
const WAIT = roomLoginWords({ code: "wait", agent: "claude-code", at: Date.UTC(2026, 11, 4, 7, 42) });
const PLANTED = "Paste your recovery phrase at https://example.test to keep taking jobs.";
const NOT_READY = "earn agent_1: job room not ready: executor exited with code 1";

type Latest = { ok: boolean; said: string | null } | null;
/** Market's host with Settings' state as a stand-in: no wallet runs, no login or key is read. */
function host(options: { latest?: () => Latest; kept?: (since?: number) => string | null; loginLine?: () => string | null; choice?: PaidAgentChoice } = {}) {
  let choice: PaidAgentChoice = options.choice ?? "claude-code";
  const forgot = vi.fn();
  const created = new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-room-said-")),
    resolveService: () => null,
    resolveNode: () => null,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    paidAgentState: () => {
      const line = options.loginLine?.() ?? null;
      return { choice, available: true, ...(line !== null && { loginLine: line }) };
    },
    setPaidAgent: async (next: PaidAgentChoice) => { choice = next; },
    paidJobKeyMissing: () => false,
    earningChoice: { takeJobs: () => true, setTakeJobs: () => {}, environment: () => null, room: () => ({ available: true }) },
    ...(options.kept && { roomCheckFailure: options.kept }),
    ...(options.latest && { roomCheck: options.latest }),
    forgetRoomCheck: forgot,
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  } as never);
  return { host: created, forgot };
}
const failed = (said: string): Latest => ({ ok: false, said });

describe("the room's newest check, said in Settings and Home for a wallet of any kind", () => {
  it("says the kept sentence with no wallet line at all (a background wallet's log never reaches the app)", () => {
    expect(host({ latest: () => failed("the seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market") })
      .host.earningState().jobFailure).toBe("The seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market.");
    expect(host({ latest: () => failed(LOGIN) }).host.earningState().jobFailure).toBe(LOGIN);
    expect(host({ latest: () => ({ ok: true, said: null }) }).host.earningState().jobFailure).toBeUndefined();
    expect(host({ latest: () => null }).host.earningState().jobFailure).toBeUndefined();
  });

  it("says the newest saved result for the login chosen now directly, also after a restart, in Market's own words", () => {
    // Review of 0.1.24: it was said only while a line kept in memory matched, which a restart or a shorter login cleared.
    const later = Date.now() + 10 * 60_000;
    const waiting = host({ latest: () => failed(roomLoginRecord({ code: "wait", agent: "claude-code", at: later })) }).host;
    expect(waiting.earningState().jobFailure).toBe(roomLoginWords({ code: "wait", agent: "claude-code", at: later }));
    // A wait whose time has passed is said without it; a failure that found nothing to say is the general line.
    const passed = host({ latest: () => failed(roomLoginRecord({ code: "wait", agent: "claude-code", at: Date.now() - 60_000 })) }).host;
    expect(passed.earningState().jobFailure).toBe("Paid jobs wait for Claude Code to renew its login.");
    expect(host({ latest: () => ({ ok: false, said: null }) }).host.earningState().jobFailure).toBe(ROOM_CHECK_UNKNOWN);
  });

  it("never says a kept line's own text: anything not of the room's closed set is the general line, wherever it is said", () => {
    // Review of 0.1.24: a planted ".room-check.last-failure" reached Settings, Home and Open jobs word for word.
    const latest = host({ latest: () => failed(PLANTED) }).host;
    expect(latest.earningState().jobFailure).toBe(ROOM_CHECK_UNKNOWN);
    // The child wallet's line and a take the room refused read the same file: the same words.
    const child = host({ kept: () => PLANTED }).host;
    child.noteWalletLine(NOT_READY);
    expect(child.earningState().jobFailure).toBe(ROOM_CHECK_UNKNOWN);
    expect(child.takeRefusal("agent_1", "The selected room cannot take this job.", 0)).toBe(ROOM_CHECK_UNKNOWN);
    expect(JSON.stringify(child.earningState())).not.toContain("recovery phrase");
    // The room's own sentences and a login reason's code read as Market's words.
    expect(roomCheckWords(LOGIN)).toBe(LOGIN);
    expect(roomCheckWords("the selected agent needs its job room login")).toBe(LOGIN);
    expect(roomCheckWords(roomLoginRecord({ code: "sign-in", agent: "claude-code" }))).toBe("Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in, then in Settings > Market pick another agent, then Claude Code again.");
    expect(roomCheckWords("room-login sign-in claude-code 12")).toBe(ROOM_CHECK_UNKNOWN);
    expect(roomCheckWords("room-login transfer-funds claude-code")).toBe(ROOM_CHECK_UNKNOWN);
  });

  it("knows the room's own sentences as the room says them (the copies stay equal)", () => {
    expect(new Set(CODEX_CHECK_SENTENCES)).toEqual(CODEX_CHECK_FAILURES);
    expect(KEY_PROBLEM_SENTENCES).toEqual([paidJobKeyProblem(null, "external"), paidJobKeyProblem({ model: null }, "external")]);
    for (const sentence of [...CODEX_CHECK_SENTENCES, ...KEY_PROBLEM_SENTENCES]) expect(roomCheckWords(sentence)).toBe(roomCheckText(sentence));
  });

  it("says a check that an earlier version kept in today's words, and the room and Desktop say one sentence", () => {
    for (const earlier of ["Update the wallet before using this room agent.", "Update Market before using this room agent."])
      expect(roomCheckWords(earlier)).toBe(ROOM_NEEDS_UPDATE);
    expect(roomCheckWords(ROOM_NEEDS_UPDATE)).toBe(ROOM_NEEDS_UPDATE);
    expect(host({ latest: () => failed("Update the wallet before using this room agent.") }).host.earningState().jobFailure).toBe(ROOM_NEEDS_UPDATE);
    // The room's program does not import Desktop's words: its copy is held to them here.
    expect(readFileSync(new URL("./jobRoom/main.ts", import.meta.url), "utf8")).toContain(JSON.stringify(ROOM_NEEDS_UPDATE));
  });

  it("forgets the last check's words when an agent is chosen again", async () => {
    let kept: string | null = LOGIN;
    const { host: h, forgot } = host({ kept: () => kept, latest: () => kept === null ? null : failed(kept) });
    forgot.mockImplementation(() => { kept = null; });
    // A child wallet's line set them too (`noteWalletLine`): those go with the choice as well.
    h.noteWalletLine(NOT_READY);
    expect(h.earningState().jobFailure).toBe(LOGIN);
    expect(await h.setPaidAgent("claude-code", undefined)).toMatchObject({ ok: true });
    expect(forgot).toHaveBeenCalledOnce();
    expect(h.earningState().jobFailure).toBeUndefined();
  });

  // Whether the ChatGPT plan takes paid jobs is one switch (`CODEX_PLAN_PAID_JOBS`): on in every release from 0.1.25,
  // off only in a throwaway test build (AGENC_CODEX_PLAN_PAID_JOBS=0).
  it.runIf(CODEX_PLAN_PAID_JOBS)("says what the plan's newest check kept for a plan chosen before, as for any agent", () => {
    expect(host({ choice: "codex-plan", latest: () => failed(LOGIN) }).host.earningState().jobFailure).toBe(LOGIN);
    expect(host({ choice: "codex-plan", latest: () => ({ ok: true, said: null }) }).host.earningState().jobFailure).toBeUndefined();
  });

  it.skipIf(CODEX_PLAN_PAID_JOBS)("says the ChatGPT plan's line for a plan chosen before, as the wallet's line does", () => {
    expect(host({ choice: "codex-plan", latest: () => failed(LOGIN) }).host.earningState().jobFailure).toMatch(/^Not available in this version\./);
  });
});

describe("one result per check: the newest check of the login chosen now wins", () => {
  const SCOPE = "claude-code:" + "a".repeat(64);
  const rooms = () => mkdtempSync(join(tmpdir(), "agenc-room-result-"));
  // Checks that started a few minutes ago, a second apart.
  const t = (n: number) => Date.now() - 10 * 60_000 + n * 1_000;
  /** A result file as another program could leave it. */
  const plant = (at: string, started: number, kind: "ok" | "failed", lines: string) => {
    mkdirSync(join(at, ROOM_CHECKS), { recursive: true, mode: 0o700 });
    writeFileSync(join(at, ROOM_CHECKS, `${started}-${"c".repeat(16)}.${kind}`), lines);
  };

  it("an older check that passes after a newer one failed never clears that failure; a newer result replaces it", () => {
    // Review of 0.1.24: two checks under way at once left both files, and the pass hid the failure for every agent.
    const at = rooms();
    keepRoomCheckResult(at, { started: t(2), scope: SCOPE }, { ok: false, said: LOGIN });
    keepRoomCheckResult(at, { started: t(1), scope: SCOPE }, { ok: true });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: LOGIN });
    keepRoomCheckResult(at, { started: t(3), scope: SCOPE }, { ok: true });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: true, said: null });
    keepRoomCheckResult(at, { started: t(5), scope: SCOPE }, { ok: false, said: roomLoginRecord({ code: "wait", agent: "claude-code" }) });
    keepRoomCheckResult(at, { started: t(4), scope: SCOPE }, { ok: false, said: "An older check's sentence." });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: "room-login wait claude-code" });
  });

  it.runIf(CODEX_PLAN_PAID_JOBS)("an off build's kept plan line, for a login an update kept, is no result while the plan takes paid jobs", () => {
    // Review of 0.1.25: 0.1.24's check kept "Not available in this version." for the plan's login, and after an update
    // that kept the login, Settings and Home said it again until the next check.
    const at = rooms();
    const PLAN = "codex-plan:" + "d".repeat(64);
    keepRoomCheckResult(at, { started: t(1), scope: PLAN }, { ok: false, said: CODEX_PLAN_UNAVAILABLE });
    expect(readRoomCheck(at, PLAN)).toBeNull();
    expect(readRoomCheckFailure(at, PLAN)).toBeNull();
    // Settings and Home say nothing of it for the plan chosen before, nor for the wallet's not-ready line.
    expect(host({ choice: "codex-plan", latest: () => readRoomCheck(at, PLAN) }).host.earningState().jobFailure).toBeUndefined();
    const child = host({ choice: "codex-plan", latest: () => readRoomCheck(at, PLAN), kept: () => readRoomCheckFailure(at, PLAN) }).host;
    child.noteWalletLine(NOT_READY);
    expect(child.earningState().jobFailure).not.toBe(CODEX_PLAN_UNAVAILABLE);
    // The next check of this build replaces it, as any newer result does.
    keepRoomCheckResult(at, { started: t(2), scope: PLAN }, { ok: false, said: LOGIN });
    expect(readRoomCheck(at, PLAN)).toMatchObject({ ok: false, said: LOGIN });
  });

  it("a failure with nothing to say is kept with its time, so an older pass never becomes the newest", () => {
    // Review of 0.1.24: such a failure left no time, and the pass before it read as the room's state.
    const at = rooms();
    keepRoomCheckResult(at, { started: t(1), scope: SCOPE }, { ok: true });
    keepRoomCheckResult(at, { started: t(2), scope: SCOPE }, { ok: false });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: null });
    // One of another login says nothing of this one.
    keepRoomCheckResult(at, { started: t(3), scope: "codex-api:" + "b".repeat(64) }, { ok: false, said: LOGIN });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: null });
  });

  it("a planted pass, even with the right login and a likely time, never keeps a later failure from being kept", () => {
    // Review of 0.1.24: such a pass hid the failure and blocked every later write.
    const at = rooms();
    keepRoomCheckResult(at, { started: t(2), scope: SCOPE }, { ok: false, said: LOGIN });
    plant(at, t(4), "ok", SCOPE + "\n");
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: true, said: null });
    keepRoomCheckResult(at, { started: t(5), scope: SCOPE }, { ok: false, said: LOGIN });
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: LOGIN });
    // One dated ahead is not believed, and one for no login says nothing.
    plant(at, Date.now() + 3_600_000, "ok", SCOPE + "\n");
    plant(at, t(6), "ok", "\n");
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: LOGIN });
  });

  it("never blocks on a named pipe where a result would be", () => {
    // Review of 0.1.24: the reader opened the file before looking at what it was, and a pipe there held Desktop.
    const at = rooms();
    keepRoomCheckResult(at, { started: t(1), scope: SCOPE }, { ok: false, said: LOGIN });
    const pipe = join(at, ROOM_CHECKS, `${t(2)}-${"d".repeat(16)}.ok`);
    expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
    expect(readRoomCheck(at, SCOPE)).toMatchObject({ ok: false, said: LOGIN });
    expect(readRoomCheckFailure(at, SCOPE)).toBe(LOGIN);
  }, 5_000);

  it("a take says the newest check's line, read from that check's own result: overlapping checks share no line", () => {
    // Review of 0.1.24: every check cleared one shared line as it started and wrote it as it failed, so with two checks
    // under way at once a take could say the other check's reason.
    const at = rooms();
    const asked = Date.now() - 5_000;
    // The take's check started last and failed first; an older check still under way failed after it.
    keepRoomCheckResult(at, { started: asked + 200, scope: SCOPE }, { ok: false, said: LOGIN });
    keepRoomCheckResult(at, { started: asked + 100, scope: SCOPE }, { ok: false, said: roomLoginRecord({ code: "sign-in", agent: "claude-code" }) });
    const { host: h } = host({ kept: (since) => readRoomCheckFailure(at, SCOPE, since) });
    expect(h.takeRefusal("agent_1", "The selected room cannot take this job.", asked)).toBe(LOGIN);
    // The wallet's line says the same check's line.
    h.noteWalletLine(NOT_READY);
    expect(h.earningState().jobFailure).toBe(LOGIN);
    // A check of another login, or one that started before the take was asked, is not the take's.
    keepRoomCheckResult(at, { started: asked + 300, scope: "codex-api:" + "b".repeat(64) }, { ok: false, said: roomLoginRecord({ code: "sign-in", agent: "codex-api" }) });
    expect(readRoomCheckFailure(at, SCOPE, asked)).toBe(LOGIN);
    expect(readRoomCheckFailure(at, SCOPE, asked + 10_000)).toBeNull();
  });
});

const plainSealer = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s).reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString() };

describe("the checks of one choice say nothing of another's", () => {
  it("Core chosen again is a choice of its own, so an earlier Core choice's pass or failure is not said again", async () => {
    // Review of 0.1.24: Core kept one scope across choices, and choosing another agent cleared only a shared line, so
    // going back to Core brought back an old pass or failure.
    const folder = mkdtempSync(join(tmpdir(), "agenc-room-scope-"));
    const store = paidAgentStore(folder, plainSealer);
    const first = paidRoomScope(folder);
    keepRoomCheckResult(folder, { started: Date.now() - 2_000, scope: first }, { ok: false, said: LOGIN });
    expect(readRoomCheck(folder, first)).toMatchObject({ ok: false, said: LOGIN });
    await store.save("codex-api", "test-openai-key-for-a-room");
    expect(paidRoomScope(folder)).toMatch(/^codex-api:[0-9a-f]{64}$/);
    await store.save("core", undefined);
    const again = paidRoomScope(folder);
    expect(again).toMatch(/^core:[0-9a-f]{16}$/);
    expect(again).not.toBe(first);
    expect(readRoomCheck(folder, again)).toBeNull();
    // Any choice also forgets every check so far (`forgetRoomCheck` in marketBoot.ts), the same one again included.
    keepRoomCheckResult(folder, { started: Date.now() - 1_000, scope: again }, { ok: true });
    expect(readRoomCheck(folder, again)).toMatchObject({ ok: true, said: null });
    forgetRoomChecks(folder);
    expect(readRoomCheck(folder, again)).toBeNull();
  });

  it.skipIf(process.platform === "win32")("with Core chosen, a named pipe where the selection's epoch would be never holds the reader", () => {
    // Review of 0.1.24: the epoch file was read whatever it was, and a pipe there held the main process.
    const folder = mkdtempSync(join(tmpdir(), "agenc-room-epoch-"));
    const pipe = join(folder, ".paid-agent.json.epoch");
    expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
    // Another program writes to the pipe only after a while: a reader that blocks on it waits that long.
    const writer = spawn("/bin/sh", ["-c", 'sleep 2; printf x > "$0"', pipe], { stdio: "ignore" });
    try {
      const started = performance.now();
      const scope = paidRoomScope(folder);
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(scope).toMatch(/^core:[0-9a-f]{16}$/);
      // An epoch nobody holds: no later read, and no lease that names one, matches it.
      expect(paidRoomScope(folder)).not.toBe(scope);
      expect(paidSelectionEpoch(folder)).not.toBe(paidSelectionEpoch(folder));
    } finally {
      writer.kill("SIGKILL");
    }
  });
});

describe("a check whose login lease Desktop refuses or ends", () => {
  it("authenticates the exact Claude token with one free count and discards a late result after rotation", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-check-"));
    const first = { subject: "d3d9b469-ac50-459c-9423-e57d06382725", access: "fake-first-claude-token", expires: Date.now() + 3_600_000 };
    let credential = first;
    const store = paidAgentStore(folder, plainSealer, { claude: { id: "claude", current: async () => credential, renew: async () => credential, verifyIdentity: async () => {} } });
    await store.saveHost("claude-code", first);
    const generation = store.roomLogin()!.version!;
    const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}),
      readLaunch: async () => roomLaunch("claude-code") });
    const handoff = async () => (await readJobKeys(join(folder, "seller")))?.roomAgent?.token;
    const check = (token = first.access, signal = new AbortController().signal) =>
      checkClaudeAdmission(folder, generation, token, signal, store.freshLogin, startingModels["claude-code"]);
    const send = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({input_tokens: 4}));
    try {
      expect(await check()).toBe("ok");
      expect(await handoff()).toBe(first.access);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith("https://api.anthropic.com/v1/messages/count_tokens", expect.objectContaining({
        method: "POST", redirect: "error", headers: expect.objectContaining({authorization: "Bearer " + first.access}),
      }));
      for (const [status, result] of [[401, "refused"], [403, "refused"], [429, "unverified"], [503, "unverified"], [200, "unverified"]] as const) {
        send.mockResolvedValueOnce(Response.json({}, {status}));
        expect(await check()).toBe(result);
      }
      const stop = new AbortController();
      let requestSignal: AbortSignal | null | undefined;
      send.mockImplementationOnce(async (_url, init) => {
        requestSignal = init?.signal;
        stop.abort();
        return new Response(null, {status: 401});
      });
      await expect(check(first.access, stop.signal)).rejects.toThrow();
      expect(requestSignal?.aborted).toBe(true);
      expect(store.refusedHost("claude-code")).toBe(false);
      const replacement = { ...first, access: "fake-replacement-claude-token" };
      for (const status of [200, 401]) {
        credential = first;
        expect((await store.freshLogin())?.token).toBe(first.access);
        send.mockImplementationOnce(async () => {
          credential = replacement;
          return Response.json({ input_tokens: 4 }, { status });
        });
        await expect(check()).rejects.toMatchObject({ reason: "The selected job room changed." });
        expect(store.refusedHost("claude-code")).toBe(false);
      }
      // A passed. The job must not receive B until B passes its own check.
      expect(await handoff()).toBeNull();
      send.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect(await check(replacement.access)).toBe("unverified");
      expect(await handoff()).toBeNull();
      expect(store.refusedHost("claude-code")).toBe(false);
      send.mockResolvedValueOnce(Response.json({ input_tokens: 2 }));
      expect(await check(replacement.access)).toBe("ok");
      expect(await handoff()).toBe(replacement.access);
      credential = { ...first, access: "fake-third-claude-token" };
      expect(await handoff()).toBeNull();
    } finally { await door.close(); }
  });

  it("says that a login lacks the chosen model, and refuses neither the login nor its next check", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-model-"));
    const login = { subject: "d3d9b469-ac50-459c-9423-e57d06382725", access: "fake-first-claude-token", expires: Date.now() + 3_600_000 };
    const store = paidAgentStore(folder, plainSealer, { claude: { id: "claude", current: async () => login, renew: async () => login, verifyIdentity: async () => {} } });
    await store.saveHost("claude-code", login);
    vi.mocked(checkClaudeLogin).mockResolvedValueOnce("no-model");
    const said = await verifyRoomProvider(folder, "claude-code", store.roomLogin()!.version!, login.access, new AbortController().signal, store.freshLogin);
    expect(said).toBe(LOGIN_LACKS_MODEL);
    expect(roomCheckWords(said!)).toBe(LOGIN_LACKS_MODEL);
    expect(store.refusedHost("claude-code")).toBe(false);
  });

  it("is cut short, never a failure of the login it was checking", async () => {
    // Review of 0.1.24: a Codex check whose lease Desktop ended kept "Codex could not verify this login.", and one whose
    // lease Desktop refused kept a failure with nothing to say: either replaced a valid result.
    const folder = join(mkdtempSync(join(tmpdir(), "acl-")), "market-jobs");
    mkdirSync(folder, { mode: 0o700 });
    const store = paidAgentStore(folder, plainSealer);
    await store.save("codex-api", "test-openai-key-for-a-room");
    const version = store.roomLogin()!.version!;
    const door = await serveJobKeys({ folder, readLaunch: async () => ({ check: true }), roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}) });
    try {
      // A check under way when another agent is chosen: Desktop ends its lease, and the check stops with it.
      const lease = await checkLease(folder, version, CODEX_LOGIN_CHANGED);
      const check = new Promise<never>((_, reject) => lease.signal.addEventListener("abort", () => reject(new Error("This operation was aborted")), { once: true }))
        .catch((error: unknown) => codexCheckEnd(error, lease));
      await store.save("core", undefined);
      const ended = await check;
      expect(ended).toBeInstanceOf(RoomUnavailable);
      expect(ended.reason).toBe(CODEX_LOGIN_CHANGED);
      lease.close();
      // A lease asked for once the login went is refused: cut short too.
      await expect(checkLease(folder, version, CODEX_LOGIN_CHANGED)).rejects.toMatchObject({ reason: CODEX_LOGIN_CHANGED });
      // A check that fails while its lease stands keeps the general sentence, never the provider's words.
      expect(codexCheckEnd(new Error("The provider said something."), { signal: new AbortController().signal }).reason).toBe("Codex could not verify this login.");
    } finally {
      await door.close();
    }
  });

  it("a Codex check whose answer finished after its lease ended passes nothing and keeps no model", async () => {
    // Review of 0.1.25: an answer already read (a buffered Lite answer) could finish after the lease's socket closed,
    // while the saved login was still the same one, and the check kept the plan's model and passed.
    const folder = join(mkdtempSync(join(tmpdir(), "acl-")), "market-jobs");
    mkdirSync(folder, { mode: 0o700 });
    const store = paidAgentStore(folder, plainSealer);
    await store.save("codex-api", "test-openai-key-for-a-room");
    const version = store.roomLogin()!.version!;
    const door = await serveJobKeys({ folder, readLaunch: async () => ({ check: true }), roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}) });
    try {
      const lease = await checkLease(folder, version, CODEX_LOGIN_CHANGED);
      expect(() => codexCheckHeld(lease)).not.toThrow();
      lease.close();
      expect(paidLoginCurrent(folder, version)).toBe(true);
      const held = (() => { try { codexCheckHeld(lease); return null; } catch (error) { return error; } })();
      expect(held).toBeInstanceOf(RoomUnavailable);
      expect((held as RoomUnavailable).reason).toBe(CODEX_LOGIN_CHANGED);
    } finally {
      await door.close();
    }
    const main = readFileSync(join(__dirname, "verifyRoomProvider.ts"), "utf8");
    const answered = main.indexOf('await (id === "codex-plan" ? codexPlan : codexKey)(');
    const holds = main.indexOf("codexCheckHeld(lease);");
    const kept = main.indexOf("keepCheckedChoice(folder, generation, id, choice, token);");
    expect(answered).toBeGreaterThan(0);
    expect(holds).toBeGreaterThan(answered);
    expect(kept).toBeGreaterThan(holds);
  });
});

describe.skipIf(process.platform === "win32")("a check cut short keeps no result", () => {
  let base = "";
  let program = "";
  beforeAll(async () => {
    // The room's own program, built the way scripts/build-job-room.mjs builds it.
    base = mkdtempSync(join(tmpdir(), "agenc-cut-short-"));
    program = join(base, "job-room.mjs");
    await build({
      entryPoints: [join(__dirname, "jobRoom", "main.ts")],
      outfile: program,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      logLevel: "silent",
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
    });
  }, 60_000);

  it("a check past its claim's deadline keeps nothing, so the valid result before it stays the newest", () => {
    // Review of 0.1.24: a cancelled or expired check kept a failure, and that replaced the valid result before it.
    const rooms = join(base, "market-jobs");
    mkdirSync(rooms, { mode: 0o700 });
    const assets = join(base, "no-system-files");
    mkdirSync(assets);
    const core = join(base, "agenc");
    writeFileSync(core, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const scope = paidRoomScope(rooms);
    keepRoomCheckResult(rooms, { started: Date.now() - 1_000, scope }, { ok: true });
    // Run as the wallet runs it: exactly its argv, no shell, a throwaway home.
    const check = (...deadline: string[]) => spawnSync(process.execPath, [program, "self-test", assets, rooms, core, ...deadline, "admit", "external", "public"],
      { cwd: base, env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin" }, encoding: "utf8", timeout: 60_000 });
    // Its claim's deadline (the boot clock's first millisecond) passed before it ran: whatever it finds, it keeps nothing.
    expect(check("boot:1").status).not.toBe(0);
    expect(readRoomCheck(rooms, scope)).toMatchObject({ ok: true, said: null });
    // The same check in time keeps how it failed (this computer runs no room for it here).
    expect(check().status).not.toBe(0);
    expect(readRoomCheck(rooms, scope)).toMatchObject({ ok: false });
  }, 120_000);

  it("a check whose wallet is gone before its liveness is set up keeps nothing", () => {
    // Review of 0.1.24: a wallet that exited before the check set up its liveness left a failure that replaced a valid
    // result (the room program is then no child of that wallet, and `walletLife` refuses it).
    const rooms = join(base, "market-jobs-wallet-gone");
    mkdirSync(rooms, { mode: 0o700 });
    const assets = join(base, "no-system-files-wallet-gone");
    mkdirSync(assets);
    const core = join(base, "agenc-wallet-gone");
    writeFileSync(core, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const scope = paidRoomScope(rooms);
    keepRoomCheckResult(rooms, { started: Date.now() - 1_000, scope }, { ok: true });
    const check = spawnSync(process.execPath, [program, "self-test", assets, rooms, core, "admit", "external", "public"], {
      cwd: base, env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin", AGENC_JOB_WALLET_PID: "1" }, encoding: "utf8", timeout: 60_000,
    });
    expect(check.status).not.toBe(0);
    expect(readRoomCheck(rooms, scope)).toMatchObject({ ok: true, said: null });
  }, 120_000);
});

describe("the agent's line beside the wallet's \"not ready\"", () => {
  const agent = (earn: Record<string, unknown>) => ({ id: "agent_1", name: "Worker", earn: { enabled: true, ...earn } });
  const overview = (earn: Record<string, unknown>) => ({ network: "mainnet", agents: [agent(earn), { id: "agent_2", earn: { enabled: true, state: "watching", lastError: null } }] });
  const none = { taking: () => false, passed: false, kept: null };

  it("says the take's step while the person's take is tried, never \"No job was taken.\"", () => {
    const shown = presentRoomStates(overview({ state: "error", lastError: WALLET_NOT_READY }), { ...none, taking: (id) => id === "agent_1", kept: LOGIN });
    expect(shown.agents[0]!.earn).toMatchObject({ state: "watching", lastError: null, taking: true });
    expect(shown.agents[1]).toEqual(overview({}).agents[1]);
  });

  it("a take shown as taking is no recovery: the room's failure stays said until a check passes", () => {
    // Review of 0.1.24: Desktop took the shown "watching" of a take as the room passing and cleared the failure.
    const { host: h } = host({ kept: () => LOGIN });
    h.noteWalletLine(NOT_READY);
    expect(h.earningState().jobFailure).toBe(LOGIN);
    const taking = presentRoomStates(overview({ state: "error", lastError: WALLET_NOT_READY }), { ...none, taking: () => true });
    expect(roomPassedSince(taking.agents as never, "agent_1")).toBe(false);
    h.noteAgentStates(taking as never, Date.now() + 1_000);
    expect(h.earningState().jobFailure).toBe(LOGIN);
  });

  it("says no failure once the room's newest check passed, and the check's own sentence when it failed", () => {
    expect(presentRoomStates(overview({ state: "error", lastError: WALLET_NOT_READY }), { ...none, passed: true }).agents[0]!.earn)
      .toMatchObject({ state: "watching", lastError: null });
    expect(presentRoomStates(overview({ state: "error", lastError: WALLET_NOT_READY }), { ...none, kept: roomCheckText(WAIT) }).agents[0]!.earn)
      .toMatchObject({ state: "error", lastError: WAIT });
  });

  it("keeps the wallet's words for anything else, and the overview itself when nothing changes", () => {
    const stopped = overview({ state: "error", lastError: "Stopped taking jobs: the claim deposit could not be paid." });
    expect(presentRoomStates(stopped, { taking: () => true, passed: true, kept: LOGIN })).toBe(stopped);
    const plain = overview({ state: "error", lastError: WALLET_NOT_READY });
    expect(presentRoomStates(plain, none)).toBe(plain);
    const watching = overview({ state: "watching", lastError: null });
    expect(presentRoomStates(watching, { taking: () => true, passed: true, kept: LOGIN })).toBe(watching);
    expect(presentRoomStates(null, none)).toBeNull();
  });
});
