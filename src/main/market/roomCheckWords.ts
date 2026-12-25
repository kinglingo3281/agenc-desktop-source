// What Market says for a result the room's check before a claim kept (`readRoomCheck`, `readRoomCheckFailure`): only
// words made here, from a closed set. A login reason is kept as its code and said in Market's own words
// (`roomLoginWords`); one of the room's own fixed sentences is said as it is; anything else, such as a file another
// program left or text that is no sentence of the room's, is said as the general line. Review of 0.1.24: a planted
// file of the room's check reached Settings, Home and Open jobs word for word.
// It imports nothing of the room's programs (the renderer's typecheck reaches this file through marketHost.ts): the
// sentences of Codex's checks and of `paidJobKeyProblem` are copied here, and roomCheckSaid.test.ts holds them equal.
import { CHOOSE_MODEL_AGAIN, CODEX_PLAN_UNAVAILABLE, isRoomLoginLine, LOGIN_LACKS_MODEL, readRoomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import { cleanFailureLine } from "./jobFailure.js";
import { managedSettingsLine, managedSettingsRoot } from "./jobRoom/managedSettings.js";
import { roomCheckText } from "./roomNotReady.js";

/** Codex's checks' fixed sentences (`CODEX_CHECK_FAILURES` in connected/codex/responses.ts). */
export const CODEX_CHECK_SENTENCES: readonly string[] = [
  "Codex could not verify this key.",
  "Codex could not verify access to the plan model.",
  "The ChatGPT plan does not offer the model chosen for paid jobs. Choose another model or agent in Settings > Market.",
  "The ChatGPT plan does not offer the chosen model at this effort. Choose another effort in Settings > Market.",
  // What a check of an earlier version kept, when a plan listed none of the models it could use.
  "The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.",
];
/** `paidJobKeyProblem`'s two sentences (jobRoom/job.ts). */
export const KEY_PROBLEM_SENTENCES: readonly string[] = [
  "Desktop's key door did not answer, and a paid job runs only on the seller's own API key",
  "the seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market",
];

/** The general line, for a check that kept no sentence of the room's. */
export const ROOM_CHECK_UNKNOWN = "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";

/** What a check says, and a choice in Settings, where Market is too old for the agent chosen for paid jobs. */
export const ROOM_NEEDS_UPDATE = "This agent's room needs a Market update. Market updates itself when paid jobs are idle.";
/** The same reason as earlier versions wrote it: a check they kept can still be read after an update. */
const EARLIER_SENTENCES: ReadonlyMap<string, string> = new Map([
  ["Update the wallet before using this room agent.", ROOM_NEEDS_UPDATE],
  ["Update Market before using this room agent.", ROOM_NEEDS_UPDATE],
].map(([earlier, now]) => [roomCheckText(earlier!), roomCheckText(now!)]));

/** The room check's own fixed sentences for people (`jobRoom/main.ts`), as Market says them (`roomCheckText`). */
const ROOM_SENTENCES: ReadonlySet<string> = new Set([
  "The job room could not reach Desktop.",
  CODEX_PLAN_UNAVAILABLE,
  "Install AgenC Core or choose a connected agent in Settings > Market.",
  "Install AgenC Core before taking jobs.",
  "This job needs Core's service or private file tools.",
  "The selected agent needs its job room login.",
  "Codex could not verify this login.",
  ROOM_NEEDS_UPDATE,
  "This model exceeds the claim token limit.",
  "The provider could not verify this login and model.",
  CHOOSE_MODEL_AGAIN,
  LOGIN_LACKS_MODEL,
  ...CODEX_CHECK_SENTENCES,
  ...KEY_PROBLEM_SENTENCES,
].map(roomCheckText));

/** Market's words for one kept line, from the closed set; the general line for anything else. */
export function roomCheckWords(kept: string): string {
  const login = readRoomLoginRecord(kept);
  // A wait whose renewal time has passed is said without its time: the next check gets the renewed login.
  if (login !== null) return roomLoginWords(login.at !== undefined && login.at <= Date.now() ? { code: login.code, agent: login.agent } : login);
  const text = EARLIER_SENTENCES.get(roomCheckText(kept)) ?? roomCheckText(kept);
  return ROOM_SENTENCES.has(text) || text === roomCheckText(managedSettingsLine(managedSettingsRoot())) ? text : ROOM_CHECK_UNKNOWN;
}

/** A self-test that was stopped because it took too long. */
export const SELF_TEST_UNFINISHED = "The job room self-test did not finish. Check the room and retry.";
/** One that finished, with a reason that is no sentence for people. */
export const SELF_TEST_FAILED = "The job room did not pass its self-test. The app log has why.";
/** What the test says itself about a room that took too long (probe.ts). */
const PROBE_SENTENCES: ReadonlySet<string> = new Set(["The job room did not start in time.", "The room check ran out of time."]);

/**
 * How a self-test this app ran itself ended (`self-test` in jobRoom/main.ts, before a setup): what Market says, only
 * words made here, and why for the log. The program prints its report on stdout also when it exits 1; until 0.1.38 the
 * report was dropped, every end read "did not finish" and the log had nothing (issue 56).
 */
export function selfTestFailure(error: unknown): { readonly said: string; readonly why: string } {
  const { killed, code, stdout } = (error ?? {}) as { killed?: unknown; code?: unknown; stdout?: unknown };
  if (killed === true) return { said: SELF_TEST_UNFINISHED, why: "it took too long and was stopped" };
  type Report = { readonly failure?: unknown; readonly checks?: unknown } | null;
  const report = ((): Report => {
    try { return JSON.parse(String(stdout).trim().split("\n").at(-1)!) as Report; } catch { return null; }
  })();
  const failure = typeof report?.failure === "string" ? cleanFailureLine(report.failure) : "";
  if (failure.length > 0) {
    if (isRoomLoginLine(failure) || PROBE_SENTENCES.has(failure)) return { said: failure, why: failure };
    const words = roomCheckWords(failure);
    return { said: words === ROOM_CHECK_UNKNOWN ? SELF_TEST_FAILED : words, why: failure };
  }
  const checks = Array.isArray(report?.checks) ? report.checks as readonly { readonly id?: unknown; readonly ok?: unknown }[] : [];
  const wrong = checks.filter((check) => check?.ok === false).map((check) => String(check.id));
  return { said: SELF_TEST_FAILED, why: wrong.length > 0 ? cleanFailureLine(`these checks were not as expected: ${wrong.join(", ")}`) : `it ended with ${String(code)} and no report` };
}
