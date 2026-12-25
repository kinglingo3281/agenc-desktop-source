import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));

import { JOB_ROOM_SCRIPT } from "./marketBoot.js";
import {
  forgetRoomChecks, GENERIC_JOB_FAILURE, keepJobFailure, keepRoomCheckResult, MODEL_REQUEST_FAILED, modelRequestFailure, NO_CHECKED_MODEL,
  NO_DELIVERY, noDeliveryLine, plainJobFailure, readRoomCheckFailure, ROOM_CHECKS, SELLER_SETUP_JOB_FAILURE, stoppedJobLine, takeJobFailure,
  withFailureReasons,
} from "./jobFailure.js";
import { CHOOSE_MODEL_AGAIN } from "../../shared/paidAgent.js";
import { NO_PLAN_MODEL } from "./jobRoom/connected/codex/responses.js";
import { RoomNotReadyLines } from "./roomNotReady.js";
import { providerName } from "./jobKeys.js";
import { noCreditsReason } from "./jobRoom/job.js";
import { repositoryUnread } from "./jobRoom/repository.js";
import { MarketHost } from "./marketHost.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-job-failure-"));
  made.push(dir);
  return dir;
};

describe("a failed job's own words", () => {
  it("keeps Core's last stderr lines beside the room when a job without a room fails, and hands them over once", () => {
    const base = folder();
    const core = join(base, "core");
    writeFileSync(core, `#!/bin/sh\necho "starting" >&2\nprintf 'error: no provider is configured \\033[31mfor this run\\n' >&2\nexit 3\n`);
    chmodSync(core, 0o755);
    const room = join(base, "agent_1");
    const run = spawnSync(process.execPath, ["-e", JOB_ROOM_SCRIPT, room, core, "780", "Name three cafes"], { cwd: base, encoding: "utf8" });
    expect(run.status).toBe(3);
    // Core's words still reach the job program's own stderr, as before.
    expect(run.stderr).toContain("no provider is configured");
    expect(statSync(join(base, "agent_1.last-failure")).mode & 0o777).toBe(0o600);
    const lines = takeJobFailure(base, "agent_1");
    expect(lines).toEqual(expect.arrayContaining(["starting", expect.stringMatching(/^error: no provider is configured\s+for this run$/), expect.stringMatching(/Core gave no result and exited with code 3/)]));
    expect(lines!.join("\n")).not.toContain("\u001b");
    expect(existsSync(join(base, "agent_1.last-failure"))).toBe(false);
    expect(takeJobFailure(base, "agent_1")).toBeNull();
    expect(plainJobFailure(lines!)).toBe("The job's AI provider refused its key or had none. Check Settings > Providers.");
  });

  it("forgets an earlier job's words when the next job delivers", () => {
    const base = folder();
    const core = join(base, "core");
    writeFileSync(core, `#!/bin/sh\necho '{"type":"result","exitCode":0,"finalMessage":"Three cafes."}'\n`);
    chmodSync(core, 0o755);
    const room = join(base, "agent_1");
    keepJobFailure(room, "job-room: old failure");
    const run = spawnSync(process.execPath, ["-e", JOB_ROOM_SCRIPT, room, core, "780", "Name three cafes"], { cwd: base, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("Three cafes.\n");
    expect(takeJobFailure(base, "agent_1")).toBeNull();
  });

  it("reads no link, no odd agent name and no large file", () => {
    const base = folder();
    expect(takeJobFailure(base, "../x")).toBeNull();
    writeFileSync(join(base, "agent_2.last-failure"), "x".repeat(20_000));
    expect(takeJobFailure(base, "agent_2")).toBeNull();
  });

  it("says a full disk or temporary folder plainly", () => {
    expect(plainJobFailure(["job-room: room self-test passed in 3346 ms", "job-room: no delivery: Unknown system error -122: Unknown system error -122, write"]))
      .toBe("This computer's disk or temporary folder is full, so the job could not run. Free some space and try again.");
  });

  it("never calls a room that passed its self-test not ready", () => {
    // 0.1.21, the lines practice and mainnet kept for a chosen job Core ended at once.
    const kept = ["job-room: room self-test passed in 6988 ms", "job-room: Core keeps the job in its own folder",
      "job-room: removed what Core kept of the job", "job-room: no delivery: Core ended the job without finishing it (errored)"];
    expect(plainJobFailure(kept)).toBe("AgenC Core stopped the job with an error before it delivered. The app log has its last lines.");
    expect(plainJobFailure(["job-room: no delivery: the room did not pass its self-test (network)"])).toBe("The job room is not ready on this computer.");
    expect(plainJobFailure([...kept.slice(0, 3), "job-room: no delivery: the job's model allowance ($0.06) is less than one model call on deepseek-flash may cost ($0.08), so Core sent no call and nothing was spent"]))
      .toBe("The job pays too little for one call to the AI model paid jobs use. No model call was paid for on this attempt. Choose a cheaper model in Settings > Providers, or take a job that pays more.");
    expect(plainJobFailure(["job-room: no delivery: Core refused the job's first model call (model_call_budget_exceeded), so it sent no call and nothing was spent"]))
      .toBe("AgenC Core refused the job's first model call. No model call was paid for on this attempt. The app log has why.");
  });

  it("says plainly that the account of the key paid jobs run on has no credits left, naming its provider", () => {
    // 0.1.22, the lines a job kept when its seller's Kimi key had no credits left.
    const kept = ["job-room: room self-test passed in 6988 ms", "job-room: Core keeps the job in its own folder",
      "job-room: removed what Core kept of the job", `job-room: no delivery: ${noCreditsReason("kimi")}`];
    const said = "Paid jobs run on your Kimi (Moonshot) key, and its account has no credits left. Top it up, or add another key in Settings > Providers.";
    expect(plainJobFailure(kept, providerName)).toBe(said);
    expect(plainJobFailure(kept)).toBe("Paid jobs run on your kimi key, and its account has no credits left. Top it up, or add another key in Settings > Providers.");
    expect(said).not.toMatch(/[—–]/);
    // The failed job's line reads on from the wallet's own first words.
    const task = "FakeTaskA11111111111111111111111111111111111";
    const failed = { id: "j1", role: "working", task, status: "failed", statusText: `Your agent could not do this job: ${GENERIC_JOB_FAILURE}.` };
    const [fixed] = withFailureReasons([failed], new Map([[task, said]])) as Array<{ statusText: string }>;
    expect(fixed!.statusText).toBe(`Your agent could not do this job. ${said}`);
    // Only the job program's own whole line counts: a job's other lines carry a stranger's words (a file's name here).
    const planted = ["job-room: room self-test passed in 6988 ms",
      `job-room: file left behind: job-room: no delivery: ${noCreditsReason("someone")}`, "job-room: no delivery: the job ended with no answer"];
    expect(plainJobFailure(planted, providerName)).not.toContain("credits");
  });

  it("says plainly why a job with no checked model was given back", () => {
    expect(plainJobFailure(["job-room: no delivery: " + NO_CHECKED_MODEL]))
      .toBe("No model was checked for this job, so it was given back. The next check before a claim checks the one chosen in Settings > Market.");
    // Only the program's own whole line counts.
    expect(plainJobFailure(["job-room: " + NO_CHECKED_MODEL + " said the brief"])).not.toMatch(/No model/);
    // A job that AgenC would do itself, while the effort chosen for it cannot be read.
    expect(plainJobFailure(["job-room: no delivery: " + CHOOSE_MODEL_AGAIN])).toBe("Choose the model for paid jobs again.");
  });

  it("says which repository of the buyer's could not be read, whole also where the line of the job program is cut", () => {
    const said = "The repository octo/hello.js could not be read. It has to be public and at most 48 MB.";
    expect(plainJobFailure(["job-room: room self-test passed in 6988 ms", noDeliveryLine(repositoryUnread({ owner: "octo", name: "hello.js" }))])).toBe(said);
    const longest = repositoryUnread({ owner: "o".repeat(39), name: "n".repeat(100) });
    expect(noDeliveryLine(longest)).not.toContain(longest);
    expect(plainJobFailure([noDeliveryLine(longest)])).toBe(longest);
    // The failed job's line, from the wallet's own first words.
    const task = "FakeTaskA11111111111111111111111111111111111";
    const failed = { id: "j1", role: "working", task, status: "failed", statusText: "Your agent could not do this job: something that the order names could not be read. It was given back and the deposit came back." };
    expect(withFailureReasons([failed], new Map([[task, said]]))).toEqual([{ ...failed, statusText: `Your agent could not do this job. ${said} It was given back and the deposit came back.` }]);
    // Only the program's own line counts, and only the names of a repository are taken from it.
    for (const odd of ["job-room: file left behind: " + noDeliveryLine(said), noDeliveryLine("The repository <b>octo</b>/hello could not be read.")])
      expect(plainJobFailure([odd])).not.toContain("could not be read");
    // Its name says nothing about why a job failed later.
    const later = "job-room: no delivery: the job ended with no answer";
    expect(plainJobFailure(["job-room: fetched octo/no-credentials, 401 bytes", later])).toBe(plainJobFailure([later]));
  });

  // 0.1.23's first mainnet plan job (ANTMwzF1...) failed its first model call with nothing said about why.
  it("says why a job room's model request could not be completed, in the room's own words only", () => {
    const line = "job-room: no delivery: The job room could not complete a model request within its limits. ChatGPT answered 400 invalid_request_error (param: tools).";
    expect(plainJobFailure(["job-room: room self-test passed in 15595 ms", line]))
      .toBe("The job's model request could not be completed: ChatGPT answered 400 invalid_request_error (param: tools).");
    expect(plainJobFailure(["job-room: no delivery: The job room could not complete a model request within its limits. ChatGPT's answer came from another model (gpt-6-luna-codex)."]))
      .toBe("The job's model request could not be completed: ChatGPT's answer came from another model (gpt-6-luna-codex).");
    // A line the room did not write in its own words is not taken as one.
    for (const odd of ["job-room: no delivery: The job room could not complete a model request within its limits. <b>bold</b>.",
      "job-room: no delivery: The job room could not complete a model request within its limits. " + "x".repeat(201) + "."])
      expect(plainJobFailure([odd])).not.toMatch(/^The job's model request could not be completed/);
  });

  it("keeps the job program's whole line within 200 characters, as composed", () => {
    // A why that fits is said whole; one that would carry the line past 200 is left out, never cut inside.
    const fits = "C" + "x".repeat(200 - NO_DELIVERY.length - MODEL_REQUEST_FAILED.length - 3);
    expect(noDeliveryLine(modelRequestFailure(fits))).toBe(NO_DELIVERY + MODEL_REQUEST_FAILED + " " + fits + ".");
    expect(noDeliveryLine(modelRequestFailure(fits)).length).toBe(200);
    expect(modelRequestFailure(fits + "x")).toBe(MODEL_REQUEST_FAILED);
    expect(modelRequestFailure(null)).toBe(MODEL_REQUEST_FAILED);
    // Any other reason keeps its first sentences that fit, or its first 200 characters.
    const first = "The job room could not start.";
    expect(noDeliveryLine(first + " " + "Then ".repeat(40) + "more.")).toBe(NO_DELIVERY + first);
    expect(noDeliveryLine("y".repeat(300))).toBe(NO_DELIVERY + "y".repeat(200 - NO_DELIVERY.length));
    expect(noDeliveryLine(first)).toBe(NO_DELIVERY + first);
  });

  it("puts the plain reason in place of the wallet's words on that job only", () => {
    const task = "FakeTaskA11111111111111111111111111111111111";
    const failed = { id: "j1", role: "working", task, status: "failed", statusText: `Your agent stopped after 3 tries: ${GENERIC_JOB_FAILURE}.` };
    const other = { ...failed, id: "j2", task: "FakeTaskB11111111111111111111111111111111111" };
    const reasons = new Map([[task, "The job had no AI provider key. Add a provider key in Settings > Providers."]]);
    const [fixed, kept] = withFailureReasons([failed, other], reasons) as Array<{ statusText: string }>;
    expect(fixed!.statusText).toBe("Your agent stopped after 3 tries. The job had no AI provider key. Add a provider key in Settings > Providers.");
    expect(kept!.statusText).toBe(failed.statusText);
  });

  it("logs a failed job's lines and says why in Settings, from the wallet's own log line", () => {
    const lines: string[] = [];
    const host = new MarketHost({
      userDataPath: folder(),
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      jobFailure: (agent) => (agent === "agent_1" ? ["job-room: Desktop's key door did not answer; the job runs with Core's own sign-ins only", "job-room: no delivery: no API key"] : null),
      earningChoice: { takeJobs: () => true, setTakeJobs: () => undefined, environment: () => null, room: () => ({ available: true }) },
      onState: () => undefined,
      onEvent: () => undefined,
      log: (line) => lines.push(line),
    });
    host.noteWalletLine("2026-11-25T18:15:02.000Z earn agent_1: task.execution-failed executor exited with code 1 — task execution failed, nothing submitted");
    expect(lines).toContain("market: job program (agent_1): job-room: no delivery: no API key");
    expect(host.earningState().jobFailure).toBe("The job had no AI provider key. Add a provider key in Settings > Providers.");
  });

  it("names the provider by its Settings name when its account has no credits left", () => {
    const host = new MarketHost({
      userDataPath: folder(),
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      jobFailure: (agent) => (agent === "agent_1" ? ["job-room: room self-test passed in 6988 ms", `job-room: no delivery: ${noCreditsReason("kimi")}`] : null),
      earningChoice: { takeJobs: () => true, setTakeJobs: () => undefined, environment: () => null, room: () => ({ available: true }) },
      onState: () => undefined,
      onEvent: () => undefined,
      log: () => undefined,
    });
    host.noteWalletLine("2026-12-02T20:15:02.000Z earn agent_1: task.execution-failed executor exited with code 78");
    // Settings > Market and Home show this line (`jobFailure`).
    expect(host.earningState().jobFailure).toBe("Paid jobs run on your Kimi (Moonshot) key, and its account has no credits left. Top it up, or add another key in Settings > Providers.");
  });
});

// 0.1.22 B2: a chosen job whose program exited 78 (its Kimi key had no credits) read "working / Your agent is
// working on this job." The wallet now gives it back in its first hour, or keeps it for the person later, and its
// line says why in the job program's own words.
describe("a job its program could not run on the seller's setup", () => {
  const task = "FakeAnotherA11111111111111111111111111111111";
  const noCredits = "Paid jobs run on your Kimi (Moonshot) key, and its account has no credits left. Top it up, or add another key in Settings > Providers.";

  it("reads the wallet's line for a job given up or kept for the person, by agent and task", () => {
    const why = "the seller's AI model could not run this job, so it was not tried again";
    expect(stoppedJobLine(`2026-12-02T23:58:01.000Z earn agent_1: gave up ${task} (attempts): ${why}; the claim was given back and the deposit came back`))
      .toEqual({ agent: "agent_1", task });
    expect(stoppedJobLine(`2026-12-03T00:58:01.000Z earn agent_1: kept ${task} for the owner (attempts): ${why}; it is past the claim's first hour, so it was not given back`))
      .toEqual({ agent: "agent_1", task });
    expect(stoppedJobLine(`earn agent_1: gave up ${task} (expired): the time to deliver ran out`)).toBeNull();
    expect(stoppedJobLine("earn agent_1: task.execution-failed executor exited with code 78")).toBeNull();
    expect(stoppedJobLine(`earn agent_1: kept ${task} for later (attempts)`)).toBeNull();
  });

  it("says the job program's reason in place of the wallet's words, on a row given back and on one kept for the person", () => {
    const reasons = new Map([[task, noCredits]]);
    const back = { id: "j1", role: "working", task, status: "failed",
      statusText: `Your agent could not do this job: ${SELLER_SETUP_JOB_FAILURE}. It was given back and the deposit came back.` };
    const [given] = withFailureReasons([back], reasons) as Array<{ statusText: string }>;
    expect(given!.statusText).toBe(`Your agent could not do this job. ${noCredits} It was given back and the deposit came back.`);
    const late = "It is past its first hour, so giving it back now pays the deposit to the buyer. Give it back in Market.";
    const held = { id: "j2", role: "working", task, status: "problem",
      statusText: `Your agent could not do this job: ${SELLER_SETUP_JOB_FAILURE}. ${late}`, error: `Your agent could not do this job: ${SELLER_SETUP_JOB_FAILURE}. ${late}` };
    const { jobs: [kept] } = withFailureReasons({ jobs: [held] }, reasons) as { jobs: Array<{ statusText: string; error: string }> };
    expect(kept!.statusText).toBe(`Your agent could not do this job. ${noCredits} ${late}`);
    expect(kept!.error).toBe(kept!.statusText);
    expect(kept!.statusText).not.toMatch(/[—–]|working/);
    // Without a reason from its program, the wallet's own words stand.
    expect(withFailureReasons([back], new Map())).toEqual([back]);
  });
});

// Bug E's note: the wallet logs a failed check before a claim only as "executor exited with code 1". The room's
// check keeps its own sentence for what it found wrong beside the rooms, and Market says that sentence.
describe("what the room's check before a claim found wrong", () => {
  const host = (rooms: string, lines: string[]) => new MarketHost({
    userDataPath: folder(),
    resolveService: () => null,
    resolveNode: () => process.execPath,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    roomCheckFailure: (since?: number) => readRoomCheckFailure(rooms, SCOPE, since),
    earningChoice: { takeJobs: () => true, setTakeJobs: () => undefined, environment: () => null, room: () => ({ available: true }) },
    onState: () => undefined,
    onEvent: () => undefined,
    log: (line) => lines.push(line),
  });
  const NOT_READY = "2026-12-02T22:43:10.000Z earn agent_1: job room not ready: executor exited with code 1 — task execution failed, nothing submitted";
  const SCOPE = "codex-plan:" + "a".repeat(64);
  let started = Date.now() - 60_000;
  /** A check of the saved login `SCOPE` that failed, with the sentence it kept or with none, newer than the one before. */
  const failed = (rooms: string, said?: string) => keepRoomCheckResult(rooms, { started: ++started, scope: SCOPE }, { ok: false, ...(said !== undefined && { said }) });

  it("is kept beside the rooms as one clean line, read without being taken, and a newer check's result replaces it", () => {
    const rooms = folder();
    expect(readRoomCheckFailure(rooms, SCOPE)).toBeNull();
    failed(rooms, NO_PLAN_MODEL);
    for (const name of readdirSync(join(rooms, ROOM_CHECKS))) expect(statSync(join(rooms, ROOM_CHECKS, name)).mode & 0o777).toBe(0o600);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBe(NO_PLAN_MODEL);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBe(NO_PLAN_MODEL);
    failed(rooms);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBeNull();
    failed(rooms, "first line\n\u001b[31msecond\u0007 line");
    expect(readRoomCheckFailure(rooms, SCOPE)).toMatch(/^first line\s+second\s+line$/);
    forgetRoomChecks(rooms);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBeNull();
  });

  it("reads no link and no large file, and never throws where there is no folder", () => {
    const rooms = folder();
    const elsewhere = join(rooms, "elsewhere");
    writeFileSync(elsewhere, `${SCOPE}\nA sentence planted elsewhere.\n`);
    mkdirSync(join(rooms, ROOM_CHECKS), { mode: 0o700 });
    const result = join(rooms, ROOM_CHECKS, `${Date.now()}-${"e".repeat(16)}.failed`);
    symlinkSync(elsewhere, result);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBeNull();
    rmSync(result);
    writeFileSync(result, `${SCOPE}\n${"x".repeat(2048)}`);
    expect(readRoomCheckFailure(rooms, SCOPE)).toBeNull();
    const missing = join(rooms, "missing");
    expect(() => keepRoomCheckResult(join(elsewhere, "under-a-file"), { started: Date.now(), scope: SCOPE }, { ok: false, said: NO_PLAN_MODEL })).not.toThrow();
    expect(() => forgetRoomChecks(missing)).not.toThrow();
    expect(readRoomCheckFailure(missing, SCOPE)).toBeNull();
  });

  it("is what Settings > Market and the log say, in place of a bare exit code", () => {
    const rooms = folder();
    failed(rooms, NO_PLAN_MODEL);
    const lines: string[] = [];
    const market = host(rooms, lines);
    market.noteWalletLine(NOT_READY);
    expect(market.earningState().jobFailure).toBe("The ChatGPT plan does not offer the model chosen for paid jobs. Choose another model or agent in Settings > Market.");
    expect(lines).toContain("market: agent_1's job room check: " + NO_PLAN_MODEL);
    // A check that found nothing to say (a room that failed its own test) still says what it said.
    failed(rooms);
    market.noteWalletLine(NOT_READY);
    expect(market.earningState().jobFailure).toBe("The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.");
    failed(rooms, "the selected agent needs its job room login");
    market.noteWalletLine(NOT_READY);
    expect(market.earningState().jobFailure).toBe("The selected agent needs its job room login.");
  });

  it("makes the wallet's same line a first one again when the room's sentence changes", () => {
    const lines = new RoomNotReadyLines();
    expect(lines.see(NOT_READY, null)).toBe("first");
    expect(lines.see(NOT_READY, NO_PLAN_MODEL)).toBe("first");
    expect(lines.see(NOT_READY, NO_PLAN_MODEL)).toBe("repeat");
    expect(lines.see(NOT_READY, "The selected agent needs its job room login.")).toBe("first");
    expect(lines.see(NOT_READY, "The selected agent needs its job room login.")).toBe("repeat");
  });
});
