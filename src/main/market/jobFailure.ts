// Why a paid job's program failed, kept for Desktop.
//
// The worker drains a job program's standard error and keeps none of it (it
// is task-influenced). So the program that does a job (the job room program,
// or `JOB_ROOM_SCRIPT` without a room) keeps its own last lines beside the
// agent's room (`<market-jobs>/<agent>.last-failure`, 0600) when it fails, and
// Desktop reads them once when the wallet says the job failed: the lines go to
// the app log, cleaned, and Market gets one plain reason (`plainJobFailure`).

import { lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, closeSync, fstatSync, constants } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { repositoryUnread } from "./jobRoom/repository.js";
import { CHOOSE_MODEL_AGAIN, CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE, isRoomLoginLine, paidJobsOff, roomLoginWords, type PaidRoomAgent } from "../../shared/paidAgent.js";

/** Beside the agent's room: `<market-jobs>/<agent>` + this. */
export const JOB_FAILURE_SUFFIX = ".last-failure";
/** The most lines kept, and the most characters of one. */
export const JOB_FAILURE_LINES = 20;
export const JOB_FAILURE_LINE_CHARS = 300;

/** How the job program begins its line for a job it did not deliver (jobRoom/main.ts), which Desktop reads. */
export const NO_DELIVERY = "job-room: no delivery: ";
/** The most that line holds, whole: one line of the log, and Settings' words come from it. */
export const NO_DELIVERY_LINE_CHARS = 200;

/**
 * The job program's line for a job it did not deliver, within `NO_DELIVERY_LINE_CHARS` once composed: a reason too long
 * keeps only its first sentences that fit (the room's own words come first, any provider's after).
 */
export function noDeliveryLine(reason: string): string {
  let said = reason;
  while (NO_DELIVERY.length + said.length > NO_DELIVERY_LINE_CHARS) {
    const cut = said.lastIndexOf(". ", said.length - 2);
    if (cut < 0) return NO_DELIVERY + said.slice(0, NO_DELIVERY_LINE_CHARS - NO_DELIVERY.length);
    said = said.slice(0, cut + 1);
  }
  return NO_DELIVERY + said;
}

/** The job program's reason for a model request its room could not complete (connected/run.ts), before why. */
export const MODEL_REQUEST_FAILED = "The job room could not complete a model request within its limits.";

/**
 * That reason with why from the room's proxy as a sentence of its own, left out when the job program's whole line would
 * not fit (an upstream reason is made to fit: `REASON_CHARS`).
 */
export function modelRequestFailure(why: string | null): string {
  const said = why ? MODEL_REQUEST_FAILED + " " + why[0]!.toUpperCase() + why.slice(1) + "." : MODEL_REQUEST_FAILED;
  return NO_DELIVERY.length + said.length <= NO_DELIVERY_LINE_CHARS ? said : MODEL_REQUEST_FAILED;
}

/** The job program's reason for a room whose connection to it ended on an error of its own (connected/channel.ts), before why. */
export const ROOM_CHANNEL_ENDED = "The job room lost its connection to AgenC.";

/** That reason with why (`channelProblem`) as a sentence of its own. */
export function roomChannelFailure(why: string): string {
  return `${ROOM_CHANNEL_ENDED} ${why[0]!.toUpperCase()}${why.slice(1)}.`;
}

/** The job program's reason for a job whose text the Claude Code room here cannot carry (connected/run.ts). Market says it as it is. */
export const ROOM_TOO_SMALL = "This job is too long for the Claude Code room on this computer. Download the new room in Settings > Market.";

const MAX_FILE_BYTES = 16 * 1024;

/** The job program's reason for a job whose claim's check kept no model for its login (jobRoom/main.ts). */
export const NO_CHECKED_MODEL = "the room's check kept no model for this login";

/** The words the wallet uses when it knows no more; Market replaces them with a reason. */
export const GENERIC_JOB_FAILURE = "the program that does the work kept failing";

/**
 * The wallet's words for a job its program could not run on the seller's setup (it exited 78: no key, a refused
 * key or login, no credits left, no model it may use), tried once and not again. Market replaces them too.
 */
export const SELLER_SETUP_JOB_FAILURE = "the AI model for paid jobs could not run it";
/** The wallet's words for a job whose program could not get what the order names (it exited 66). Market replaces them too. */
export const ORDER_INPUT_JOB_FAILURE = "something that the order names could not be read";

/**
 * The wallet's log line for a job its agent stopped on after its tries, by agent and task: given up, or a chosen
 * job kept for its owner to give back (0.1.22 B2). Null for any other line.
 */
export function stoppedJobLine(line: string): { readonly agent: string; readonly task: string } | null {
  const said = /^(?:\S+ )?earn ([A-Za-z0-9_-]{1,80}): (?:gave up ([1-9A-HJ-NP-Za-km-z]{32,44})|kept ([1-9A-HJ-NP-Za-km-z]{32,44}) for the owner) \(attempts\)/.exec(line);
  return said === null ? null : { agent: said[1]!, task: (said[2] ?? said[3])! };
}

/** One line as it may reach a log: no control characters or escapes, bounded. */
export function cleanFailureLine(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim().slice(0, JOB_FAILURE_LINE_CHARS);
}

/** The last lines of `text` worth keeping, cleaned. */
export function failureTail(text: string): string[] {
  return text.split(/\r?\n/).map(cleanFailureLine).filter((line) => line.length > 0).slice(-JOB_FAILURE_LINES);
}

/** Where the lines of the agent whose room is `roomDir` are kept. */
export function jobFailureFile(roomDir: string): string {
  return join(dirname(roomDir), basename(roomDir) + JOB_FAILURE_SUFFIX);
}

/** Keep `text`'s last lines for Desktop. Never throws: a job's failure is told by its exit either way. */
export function keepJobFailure(roomDir: string, text: string): void {
  try {
    const lines = failureTail(text);
    if (lines.length === 0) return;
    const file = jobFailureFile(roomDir);
    const partial = `${file}.${process.pid}.partial`;
    writeFileSync(partial, lines.join("\n") + "\n", { mode: 0o600 });
    renameSync(partial, file);
  } catch {
    // nothing kept
  }
}

/** Forget what an earlier job kept, as a new one starts. Never throws. */
export function clearJobFailure(roomDir: string): void {
  try {
    rmSync(jobFailureFile(roomDir), { force: true });
  } catch {
    // nothing to forget
  }
}

/**
 * The lines the agent `agentId`'s last failed job kept, read once and then
 * removed, or null. Only a small regular file of this user's, never a link.
 */
export function takeJobFailure(roomsDir: string, agentId: string): string[] | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(agentId)) return null;
  const file = join(roomsDir, agentId + JOB_FAILURE_SUFFIX);
  try {
    const seen = lstatSync(file);
    if (!seen.isFile()) return null;
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(fd);
      const uid = process.getuid?.();
      if (stat.size > MAX_FILE_BYTES || (uid !== undefined && stat.uid !== uid)) return null;
      return failureTail(readFileSync(fd, "utf8"));
    } finally {
      closeSync(fd);
      rmSync(file, { force: true });
    }
  } catch {
    return null;
  }
}

/**
 * A small file of this user's, read without following a link and without blocking: its type is checked before it is
 * opened (a named pipe there would hold the reader), and again once open. Null for anything else.
 */
function readSmallFile(file: string): { lines: string[] } | null {
  try {
    const before = lstatSync(file);
    const uid = process.getuid?.();
    if (!before.isFile() || before.size > 1024 || (uid !== undefined && before.uid !== uid)) return null;
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024 || stat.ino !== before.ino) return null;
      return { lines: readFileSync(fd, "utf8").split(/\r?\n/).map(cleanFailureLine).filter((line) => line.length > 0) };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Where each check before a claim (`self-test ... admit` in jobRoom/main.ts) keeps how it ended for Desktop, beside the
 * agents' rooms, one file per check (`keepRoomCheckResult`): its name says when the check started and how it ended,
 * its first line the saved login it was about (`paidRoomScope`), and a failure's second line what it found, if
 * anything: only a reason the room program wrote for people (a `RoomUnavailable`), never a provider's words. The wallet
 * logs only the check's exit code. Each is written whole under its own name, so checks never race to compare and write,
 * a pass never keeps a later failure from being written, and a failure with nothing to say is kept too, so an older
 * pass never becomes the newest (review of 0.1.24). The wallet leaves an agent in its "job room not ready" error until
 * something else happens to that agent, so Desktop reads the newest one to tell an earlier failure from a current one
 * (`readRoomCheck`).
 */
export const ROOM_CHECKS = ".room-checks";
const RESULT_NAME = /^([0-9]{1,15})-([0-9a-f]{16})\.(ok|failed)$/;

/** Which check a result is from: when it started (ms) and the saved login it checked (`paidRoomScope`). */
export interface RoomCheckAttempt { readonly started: number; readonly scope: string }

/** Keep how one check before a claim ended, a pass or a failure with what it found (`said`) or with nothing. Never throws. */
export function keepRoomCheckResult(roomsDir: string, attempt: RoomCheckAttempt, result: { readonly ok: boolean; readonly said?: string }): void {
  try {
    const dir = join(roomsDir, ROOM_CHECKS);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const said = result.ok ? "" : cleanFailureLine(result.said ?? "");
    const name = `${attempt.started}-${randomBytes(8).toString("hex")}.${result.ok ? "ok" : "failed"}`;
    const partial = join(dir, `.${name}.partial`);
    writeFileSync(partial, cleanFailureLine(attempt.scope) + "\n" + (said.length > 0 ? said + "\n" : ""), { mode: 0o600, flag: "wx" });
    renameSync(partial, join(dir, name));
    // Results of this login's checks that started before this one no longer say how its room is now; any result an
    // hour older than this one goes too.
    for (const other of readdirSync(dir)) {
      const kept = RESULT_NAME.exec(other);
      if (kept === null || Number(kept[1]) >= attempt.started) continue;
      if (Number(kept[1]) < attempt.started - 3_600_000 || readSmallFile(join(dir, other))?.lines[0] === attempt.scope) rmSync(join(dir, other), { force: true });
    }
  } catch {
    // nothing kept
  }
}

/**
 * How the newest check before a claim about the saved login `scope` ended: passed, or failed with the line it kept
 * (raw, or null when it found nothing to say: Market says it in its own words, `roomCheckWords`), or null when no check
 * of that login kept a result. A failure wins over a pass of the same time, and a check that names a time more than a
 * minute ahead is not believed. While the ChatGPT plan takes paid jobs, a newest result that says the plan takes none
 * (`CODEX_PLAN_UNAVAILABLE`) is a check of a build with the plan off, 0.1.24 or older, kept for a login an update kept:
 * it says nothing about this build's room, so it is no result until the next check replaces it (review of 0.1.25).
 * `started`: when that check started, as Settings says it beside a failure.
 */
export function readRoomCheck(roomsDir: string, scope: string, now = Date.now()): { readonly ok: boolean; readonly said: string | null; readonly started: number } | null {
  try {
    const dir = join(roomsDir, ROOM_CHECKS);
    const info = lstatSync(dir);
    const uid = process.getuid?.();
    if (!info.isDirectory() || (uid !== undefined && info.uid !== uid)) return null;
    const results = readdirSync(dir).flatMap((name) => {
      const kept = RESULT_NAME.exec(name);
      return kept === null || Number(kept[1]) > now + 60_000 ? [] : [{ name, started: Number(kept[1]), ok: kept[3] === "ok" }];
    }).sort((a, b) => b.started - a.started || Number(a.ok) - Number(b.ok));
    for (const result of results.slice(0, 64)) {
      const kept = readSmallFile(join(dir, result.name));
      if (kept === null || kept.lines[0] !== scope) continue;
      const said = result.ok ? null : kept.lines[1] ?? null;
      if (said === CODEX_PLAN_UNAVAILABLE && CODEX_PLAN_PAID_JOBS) return null;
      return { ok: result.ok, said, started: result.started };
    }
    return null;
  } catch {
    return null;
  }
}

/** A check that started this long before the moment asked about still counts as started since then (clock steps). */
export const ROOM_CHECK_CLOCK_SLACK_MS = 2_000;

/**
 * What the newest check of the saved login `scope` found wrong, as it wrote it (`readRoomCheck`), or null when that
 * check passed or found nothing to say. With `since` (a time in ms), only from a check that started since then: the
 * check a take asked at `since` ran (`MarketHost.takeRefusal`). Read from that check's own result, never from a line
 * every check shares: overlapping checks wrote and cleared that one in turn, so a take could say another check's
 * reason (review of 0.1.24). Market says it only in its own words (`roomCheckWords`).
 */
export function readRoomCheckFailure(roomsDir: string, scope: string, since?: number): string | null {
  const latest = readRoomCheck(roomsDir, scope);
  if (latest === null || latest.ok || (since !== undefined && latest.started < since - ROOM_CHECK_CLOCK_SLACK_MS)) return null;
  return latest.said;
}

/** Forget how every check so far ended (another agent, or the same one again, was chosen): they were about that one. Never throws. */
export function forgetRoomChecks(roomsDir: string): void {
  try {
    rmSync(join(roomsDir, ROOM_CHECKS), { recursive: true, force: true });
  } catch {
    // nothing to forget
  }
}

/**
 * What Market says for a ChatGPT plan job that a version with the plan off refused (0.1.24 or older), read after an
 * update to one where the plan takes paid jobs: what happened then, never "Not available in this version" about this
 * one (review of 0.1.25).
 */
export const CODEX_PLAN_WAS_OFF = "The version of AgenC that ran this job did not let the ChatGPT plan take paid jobs. This version does.";

// Older job rooms recorded sign-in instructions as text. Recognize their exact sentences at read time.
const previousSignInAgents = new Map<string, PaidRoomAgent>([
  ["Sign in to Codex again in Settings > Market.", "codex-plan"],
  ["Sign in to Claude Code again in Settings > Market.", "claude-code"],
  ["Sign in to Antigravity again in Settings > Market.", "antigravity-business"],
  ["Open Codex and sign in, then click Check again in Settings > Market.", "codex-plan"],
  ["Open Claude Code and sign in, then click Check again in Settings > Market.", "claude-code"],
  ["Open Antigravity and sign in.", "antigravity-business"],
  ["Open Codex and sign in, then pick the ChatGPT plan again in Settings > Market.", "codex-plan"],
  ["Open Claude Code and sign in, then pick Claude Code again in Settings > Market.", "claude-code"],
  ["Open Antigravity and sign in, then pick Google business (Antigravity login) again in Settings > Market.", "antigravity-business"],
]);

/** The reason a job could not run, in one plain sentence, from its program's last lines. */
export function plainJobFailure(lines: readonly string[], name: (provider: string) => string = (provider) => provider): string {
  // Without the line that names the repository of a job that went on (jobRoom/main.ts): its name is the buyer's to choose.
  const text = lines.filter((line) => !line.startsWith("job-room: fetched ")).join("\n");
  const has = (pattern: RegExp) => pattern.test(text);
  // The job program's own last line for a key whose account cannot pay (job.ts `noCreditsReason`), matched
  // whole: a job's other lines can carry a stranger's words, so only a provider's id is taken from this one.
  for (const line of lines) {
    const unpaid = /^job-room: no delivery: the seller's AI model key has no credits left: top up the ([a-z][a-z0-9-]{0,39}) account or add another key in Settings, then paid jobs can run$/.exec(line);
    if (unpaid !== null) return `Paid jobs run on your ${name(unpaid[1]!)} key, and its account has no credits left. Top it up, or add another key in Settings > Providers.`;
  }
  // The job program's own line for a ChatGPT plan job in a version where the plan takes no paid jobs, matched whole:
  // said as it is only while this version keeps the plan off too.
  if (lines.includes(`job-room: no delivery: ${CODEX_PLAN_UNAVAILABLE}`)) return paidJobsOff("codex-plan") ? CODEX_PLAN_UNAVAILABLE : CODEX_PLAN_WAS_OFF;
  if (lines.includes(NO_DELIVERY + ROOM_TOO_SMALL)) return ROOM_TOO_SMALL;
  if (lines.includes(NO_DELIVERY + CHOOSE_MODEL_AGAIN)) return CHOOSE_MODEL_AGAIN;
  // The code that the buyer's order names could not be had (jobRoom/repository.ts). With a long name the line has the first sentence alone.
  for (const line of lines) {
    const [, owner, name] = /^job-room: no delivery: The repository ([A-Za-z0-9-]{1,39})\/([\w.-]{1,100}) could not be read\./.exec(line) ?? [];
    if (owner && name) return repositoryUnread({ owner, name });
  }
  // Desktop's own words for why the job got no login (`ROOM_LOGIN_WORDS`), as its program said them, matched whole.
  for (const line of lines) {
    const login = /^job-room: no delivery: (.{1,300})$/.exec(line)?.[1];
    if (login === undefined) continue;
    if (isRoomLoginLine(login)) return login;
    const agent = previousSignInAgents.get(login);
    if (agent !== undefined) return roomLoginWords({ code: "sign-in", agent });
  }
  // A job room's model request that could not be completed, with why from the room's own proxy (fixed words and the
  // provider's identifiers only: `upstreamReason`), matched whole.
  for (const line of lines) {
    const request = /^job-room: no delivery: The job room could not complete a model request within its limits\. ([A-Za-z0-9 '(),:._[\]/-]{1,200})\.$/.exec(line);
    if (request !== null) return `The job's model request could not be completed: ${request[1]}.`;
  }
  // A room that lost its connection to the job program, with why in that program's own words (`channelProblem`), matched
  // whole. A full disk is said below, with what to do.
  for (const line of lines) {
    const ended = /^job-room: no delivery: (The job room lost its connection to AgenC\. [A-Za-z0-9 '()]{1,150}\.)$/.exec(line)?.[1];
    if (ended !== undefined && !/\((?:ENOSPC|EDQUOT)\)/.test(ended)) return ended;
  }
  // The job program's own line for a job with no model kept by the check before its claim, matched whole.
  if (lines.includes(`job-room: no delivery: ${NO_CHECKED_MODEL}`)) {
    return "No model was checked for this job, so it was given back. The next check before a claim checks the one chosen in Settings > Market.";
  }
  if (has(/key door did not answer/i) && has(/no provider|api key|not signed in|no credentials|unauthorized|401/i)) {
    return "The job had no AI provider key. Add a provider key in Settings > Providers.";
  }
  if (has(/no provider|api key|not signed in|no credentials|unauthorized|\b401\b/i)) return "The job's AI provider refused its key or had none. Check Settings > Providers.";
  if (has(/EDQUOT|ENOSPC|error -122|error -28|quota|no space left/i)) return "This computer's disk or temporary folder is full, so the job could not run. Free some space and try again.";
  if (has(/hardware virtualization|\/dev\/kvm/i)) return "The job room could not start: this computer has no access to virtualization.";
  if (has(/apparmor/i)) return "The job room could not start: AgenC's AppArmor profile is missing.";
  if (has(/vfkit|virtualization framework/i)) return "The job room's virtual computer could not start.";
  // Check Core's model allowance before the room self-test, which may have passed.
  if (has(/model allowance (?:is too small|\(\$[0-9.]+\) is less than one model call)/i)) {
    return "The job pays too little for one call to the AI model paid jobs use. No model call was paid for on this attempt. Choose a cheaper model in Settings > Providers, or take a job that pays more.";
  }
  if (has(/the AI model reached its daily spending limit/i)) return "The AI model reached its daily spending limit. No model call was paid for on this attempt.";
  if (has(/the AI model reached its monthly spending limit/i)) return "The AI model reached its monthly spending limit. No model call was paid for on this attempt.";
  if (has(/the AI model reached its token limit for this call/i)) return "The AI model reached its token limit for this call. No model call was paid for on this attempt.";
  if (has(/Core refused the job's first model call/i)) return "AgenC Core refused the job's first model call. No model call was paid for on this attempt. The app log has why.";
  // Only a room that failed its self-test: a job's lines also say when it passed (0.1.21, "room self-test passed in 6988 ms").
  if (has(/did not pass its self-test|room is not ready|RoomUnavailable|manifest|system files/i)) return "The job room is not ready on this computer.";
  if (has(/ENOENT|not found|no such file/i)) return "A program the job needs was not found on this computer.";
  if (has(/Core ended the job without finishing it/i)) return "AgenC Core stopped the job with an error before it delivered. The app log has its last lines.";
  if (has(/budget|spend/i)) return "The job ran out of its model budget.";
  if (has(/timed out|deadline/i)) return "The job took longer than a job may take.";
  return "The program that does the work stopped with an error. The app log has its last lines.";
}

/**
 * Jobs as the wallet answered (`jobs.list`, `jobs.get`), with a working job's
 * "kept failing" (or "could not run it") replaced by the reason this app knows for its task.
 */
export function withFailureReasons(result: unknown, reasons: ReadonlyMap<string, string>): unknown {
  const fix = (job: unknown): unknown => {
    const view = job as { role?: unknown; task?: unknown } | null;
    if (view === null || typeof view !== "object" || view.role !== "working" || typeof view.task !== "string") return job;
    const reason = reasons.get(view.task);
    if (reason === undefined) return job;
    const swap = (text: unknown) => {
      if (typeof text !== "string") return text;
      const said = [GENERIC_JOB_FAILURE, SELLER_SETUP_JOB_FAILURE, ORDER_INPUT_JOB_FAILURE].find((words) => text.includes(words));
      return said === undefined ? text : text.replace(`: ${said}.`, `. ${reason}`).replace(said, reason.replace(/\.$/, ""));
    };
    const out: Record<string, unknown> = { ...(view as Record<string, unknown>) };
    for (const key of ["statusText", "error"]) if (key in out) out[key] = swap(out[key]);
    return out;
  };
  if (Array.isArray(result)) return result.map(fix);
  if (result !== null && typeof result === "object" && Array.isArray((result as { jobs?: unknown }).jobs)) {
    return { ...(result as object), jobs: (result as { jobs: unknown[] }).jobs.map(fix) };
  }
  return fix(result);
}
