import { isPaidRoomAgent, paidRoomAgents, type CodexRoomAgent, type PaidAgentChoice, type PaidRoomAgent } from "./paidRoomAgents.js";
import { jobTime, leastCents, modelWords, type PaidEffort, type PaidModel, type PaidModelChoice } from "./paidModels.js";

export type CodexChoice = CodexRoomAgent;
export type ConnectedChoice = "claude-code" | CodexChoice;
export type { PaidAgentChoice } from "./paidRoomAgents.js";
export const isCodexChoice = (v: unknown): v is CodexChoice => v === "codex-api" || v === "codex-plan";
export const isConnectedChoice = (v: unknown): v is ConnectedChoice =>
  v === "claude-code" || isCodexChoice(v);
export type { PaidRoomAgent };

/**
 * Whether the ChatGPT plan (`codex-plan`, the Codex login) may take paid jobs. Off in 0.1.22 (bug J, part 2): the
 * plan's catalog marks every model it offers today `use_responses_lite` and `code_mode_only`, while the room sent the
 * standard Responses request, so every model call of a plan job failed on mainnet. Still off in 0.1.23 (the owner's
 * call, 2026-12-03): the room's image pins Codex 0.173.0, a plan's Lite model gets the Responses Lite request that
 * Codex sends one (`connected/codex/wire.ts`), a plan call is priced from the request the room sends, and the room's
 * check sends the plan one test request (`probePlan`),
 * but on mainnet that test still came back as an answer the room cannot read ("ChatGPT answered 200 with an answer of
 * no kind": the room took only an answer that said text/event-stream). 0.1.24 reads that answer as the public Codex
 * 0.173.0 does, whatever its content type (`connected/codex/wire.ts`), and says what kind of answer came back when it
 * still cannot; the plan stays off until a test build passes on mainnet. On from 0.1.25 (a product decision,
 * 2026-12-04): a test build of 0.1.24 with the plan on took a paid job on mainnet, its room delivered in about two
 * minutes, the submit landed on the first try and the job paid $0.50. The seller's model has to be in the plan's live
 * catalog (`checkCodexPlan`, `keepCheckedChoice`). While it is false, which only a throwaway test build
 * does, Settings > Market keeps the plan in its list but never saves it, Settings and Home say
 * `CODEX_PLAN_UNAVAILABLE` for a plan chosen before, the room's check before a claim and its job program refuse it,
 * and the chat's worker setup refuses it. `codex-api` (an OpenAI API key) is not affected.
 *
 * A throwaway test build switches it off with `AGENC_CODEX_PLAN_PAID_JOBS=0` in the build's environment, which every
 * bundle that reads this takes as `__AGENC_CODEX_PLAN_PAID_JOBS__` (scripts/plan-paid-jobs.mjs, used by
 * electron.vite.config.ts, scripts/build-job-room.mjs, scripts/update-market-tool-catalog.mjs and vitest.config.ts); a
 * release refuses that variable (scripts/assert-release-source.mjs). Without it, it is true, and so in a bundle that
 * was given no switch at all.
 */
declare const __AGENC_CODEX_PLAN_PAID_JOBS__: boolean | undefined;
export const CODEX_PLAN_PAID_JOBS: boolean =
  typeof __AGENC_CODEX_PLAN_PAID_JOBS__ === "boolean" ? __AGENC_CODEX_PLAN_PAID_JOBS__ : true;

/**
 * What Settings, Home, the room's check and the chat's worker setup say while the plan takes no paid jobs: only in a
 * throwaway test build with the plan off.
 */
export const CODEX_PLAN_UNAVAILABLE =
  "Not available in this version. Codex's job room needs an update for the models the ChatGPT plan offers today. Choose Claude Code or AgenC Core.";

/**
 * What a wallet says that goes by the chosen model's price and time: a capability, and a word it adds to the room's check
 * before a claim. One that does not say it counts with the prices of an earlier version, so its checks are refused.
 */
export const MODEL_ADMISSION = "room-model-admission-v1";

/** The saved model for paid jobs cannot be read, or its provider has it no more. None takes its place by itself. */
export const CHOOSE_MODEL_AGAIN = "Choose the model for paid jobs again.";
/** Settings, while a model is chosen: the account behind the agent's login does not have it. */
export const MODEL_NOT_IN_ACCOUNT = "Your account cannot use this model.";
/** The same at the check before a job, where nobody has Settings open. */
export const LOGIN_LACKS_MODEL = "This login cannot use the model chosen for paid jobs. Choose another model in Settings > Market.";
/** The provider did not say whether it has: no answer, or one of its own errors. Nothing was changed. */
export const MODEL_UNCHECKED = "This model could not be checked with your account. Try again.";

/** How long this agent's jobs may take. A Google login lasts an hour and is renewed only between jobs. */
export const paidJobMs = (agent: PaidAgentChoice, choice: PaidModelChoice | Pick<PaidModelChoice, "effort">): number =>
  agent === "antigravity-business" ? Math.min(jobTime(choice), 45 * 60_000) : jobTime(choice);

/** Of a job's money the wallet holds this back for each of two rounds of changes, in cents (agenc-worker `claimBudget`). */
const forChanges = (cents: number): number => cents < 3 ? 0 : Math.max(1, Math.floor(cents / 5));
/** Down from an amount that is enough to the least one from which on every amount is. */
function leastFrom(cents: number, enough: (cents: number) => boolean): number {
  while (cents > 1 && enough(cents - 1)) cents -= 1;
  return cents;
}

/** The same model at the least effort it has. */
export const leastEffort = ({ model }: PaidModelChoice): PaidModelChoice => ({ model, ...(model.efforts.length > 0 && { effort: model.efforts[0]! }) });

/**
 * What a job has to leave for the model in all, in cents, as the wallet counts it: the first call (`leastCents`) has to fit
 * into what is not held back for changes. For every agent but Claude Code and Codex a round of changes has to hold one too,
 * at the least effort. Every larger amount is enough as well.
 */
export function leastJobCents(agent: PaidRoomAgent, choice: PaidModelChoice): number {
  const call = leastCents(agent, choice), changes = leastCents(agent, leastEffort(choice));
  return leastFrom(5 * call, cents => {
    const held = forChanges(cents);
    return cents - 2 * held >= call && (held === 0 || isConnectedChoice(agent) || held >= changes);
  });
}

/**
 * The same for a job that AgenC does itself, whose room names `call` as the least its first call costs (`minimumModelCents`).
 * `least`: below it the wallet takes none. `enough`: with it every job. One that asks for a file has to hold two such calls,
 * and of one that a person or a chat picked the wallet keeps a quarter of the first round for corrections (`correctionAllowance`).
 */
export function coreJobCents(call: number): { readonly least: number; readonly enough: number } {
  const first = (cents: number): number => cents - 2 * forChanges(cents);
  return { least: leastFrom(2 * call, cents => first(cents) >= call),
    enough: leastFrom(5 * call, cents => first(cents) - Math.max(1, Math.floor(first(cents) / 4)) >= 2 * call) };
}

const MINUTE = 60_000;
const timeWords = (ms: number): string => ms < 60 * MINUTE ? `${ms / MINUTE} minutes` : ms === 60 * MINUTE ? "1 hour" : `${ms / (60 * MINUTE)} hours`;
/** How long a job may take. A claim that is given back in its first hour gets its deposit back, a later one does not. */
export const jobTimeLine = (ms: number): string =>
  `A job may take up to ${timeWords(ms)}.${ms >= 60 * MINUTE ? " One that fails after its first hour loses its deposit." : ""}`;

const usdc = (cents: number): string => `${(cents / 100).toFixed(2)} USDC`;
const leaveLine = (cents: number): string => `A job has to leave at least ${usdc(cents)} for the model.`;
/** The same for AgenC's own jobs, and the amount to rely on (`coreJobCents`). A round of changes is done with what it has. */
export function coreJobLine(call: number): string {
  const { least, enough } = coreJobCents(call);
  return `${leaveLine(least)} ${usdc(enough)} is always enough.`;
}
/**
 * What a job that is taken pays for when its buyer asks for changes: such a round is done at the most effort that its money
 * holds. When it does not even hold the least one, which happens to Claude Code and Codex only, the job waits for the person.
 */
function changesLine(agent: PaidRoomAgent, choice: PaidModelChoice): string {
  // From where on `forChanges` holds a call.
  const from = (call: number): number => call === 1 ? 3 : 5 * call;
  const full = from(leastCents(agent, choice)), some = from(leastCents(agent, leastEffort(choice))), taken = Math.max(3, leastJobCents(agent, choice));
  if (some > taken) return ` From ${usdc(some)} on it pays for a round of changes too${full > some ? `, below ${usdc(full)} with less effort` : ""}.`;
  return full > taken ? ` Below ${usdc(full)} a round of changes is done with less effort.` : "";
}
/** What the person has to know about a choice, in Settings and on a chat's card: what a job must leave for the model, and how long it may take. */
export const paidModelLine = (agent: PaidRoomAgent, choice: PaidModelChoice): string =>
  leaveLine(leastJobCents(agent, choice)) + changesLine(agent, choice) + ` ${jobTimeLine(paidJobMs(agent, choice))}`;

/** What the wallet says of a job whose money does not reach for the model chosen for paid jobs (agenc-wallet, `earn.ts`). */
export const PAYS_TOO_LITTLE = "This job pays too little for the model chosen for paid jobs.";
/** The same with that model's name, and what to do. */
export function paysTooLittleLine(agent: PaidAgentChoice, choice: PaidModelChoice | null | undefined): string {
  if (agent === "core") return "This job pays too little for the model in Settings > Providers. Choose a cheaper one there, or less effort in Settings > Market.";
  if (!choice) return PAYS_TOO_LITTLE;
  const { model, effort } = choice;
  return `This job pays too little for ${modelWords(choice)}. Choose a cheaper model${effort !== undefined && effort !== model.efforts[0] ? " or less effort" : ""} in Settings > Market.`;
}

/** What a person said in a chat: a model by its name or a part of it, an effort, or both. */
export interface NamedPaidModel { readonly model?: string; readonly effort?: PaidEffort }

/** The effort kept for another model: the same one when it has it, else what it does by itself. */
export const effortFor = (model: PaidModel, now: PaidEffort | undefined): PaidEffort | undefined =>
  now !== undefined && model.efforts.includes(now) ? now : model.effort ?? model.efforts[0];

/** What Settings, Home and each service say about a connected agent's paid jobs. Null: its model has to be chosen again. */
export function paidAgentLine(agent: PaidRoomAgent, choice: PaidModelChoice | null): string {
  if (choice === null) return CHOOSE_MODEL_AGAIN;
  const words = modelWords(choice), model = words.includes(", ") ? words + "," : words;
  return agent === "codex-api" ? `Paid jobs use Codex with ${model} on your OpenAI API key.`
    : agent === "codex-plan" ? `Paid jobs use Codex with ${model} on your ChatGPT plan login.`
    : `Paid jobs use ${paidRoomAgents[agent]} with ${model} in the job room.`;
}

/** True for an agent for paid jobs that takes none in this version: the ChatGPT plan while `CODEX_PLAN_PAID_JOBS` is false. */
export const paidJobsOff = (agent: unknown): boolean => agent === "codex-plan" && !CODEX_PLAN_PAID_JOBS;

/**
 * Why the job room gets no login for the agent chosen for paid jobs now: one code of a closed set, with at most a time
 * for a wait, carried between processes (Desktop's key door, the room's check, a job) and kept in files as a record
 * (`roomLoginRecord`); each place that says it formats the words itself (`roomLoginWords`), and anything else is no
 * reason. 0.1.24 (a tester's PC, 2026-12-04 08:35): the check said only "The selected agent needs its job room login."
 * while Claude Code's login had 12 minutes left and Claude Code renews it only in its last 5 (`CLAUDE_RENEWS_IN_LAST_MS`).
 * No words of a provider, a program or a file travel with it (review: a planted refusal file reached the log and Market).
 */
export const ROOM_LOGIN_CODES = ["wait", "sign-in", "refused", "not-renewed", "replace", "ends", "no-key", "storage", "unknown"] as const;
export type RoomLoginCode = (typeof ROOM_LOGIN_CODES)[number];
export interface RoomLoginReason {
  readonly code: RoomLoginCode;
  readonly agent: PaidRoomAgent;
  /** A wait only: when the agent's own program renews the login (ms since the epoch). */
  readonly at?: number;
}

/** The reason as sent, or null when it is not one of the closed set. */
export function roomLoginReason(value: unknown): RoomLoginReason | null {
  const { code, agent, at } = (value ?? {}) as { code?: unknown; agent?: unknown; at?: unknown };
  if (typeof code !== "string" || !(ROOM_LOGIN_CODES as readonly string[]).includes(code) || !isPaidRoomAgent(agent)) return null;
  if (at !== undefined && (code !== "wait" || typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0)) return null;
  return { code: code as RoomLoginCode, agent, ...(at !== undefined && { at }) };
}

/** The agent's name in a login line: the login's own program for one of the seller's own logins, else as Settings names it. */
function loginName(agent: PaidRoomAgent): string {
  return agent === "claude-code" ? "Claude Code" : agent === "codex-plan" || agent === "codex-api" ? "Codex"
    : agent === "antigravity-business" ? "Antigravity" : paidRoomAgents[agent];
}

/**
 * Desktop's own storage is why: it cannot be used now, or what it holds for the choice does not open. Until 0.1.38 the
 * room's check said "Check your DeepSeek key in dsh" then, while dsh was signed in (issue 56). It names no agent's
 * login, and fits a job program's one line (`NO_DELIVERY_LINE_CHARS`).
 */
const STORAGE_LINE =
  "AgenC could not read its own saved choice for paid jobs. Quit AgenC and open it again. If this stays, choose AgenC Core in Settings > Market, then your agent again.";

/** The words for a reason, made here from the code: never text that came with it. */
export function roomLoginWords(reason: RoomLoginReason): string {
  if (reason.code === "storage") return STORAGE_LINE;
  const name = loginName(reason.agent);
  if (reason.agent === "dsh" && (reason.code === "sign-in" || reason.code === "no-key" || reason.code === "replace"))
    return "Check your DeepSeek key in dsh. Open dsh web and go to Settings > Models.";
  switch (reason.code) {
    case "wait": return `Paid jobs wait for ${name} to renew its login${reason.at === undefined ? "" : ` at about ${roomLoginTime(reason.at)}`}.`;
    case "sign-in": {
      const choice = reason.agent === "codex-plan" ? "the ChatGPT plan" : paidRoomAgents[reason.agent];
      return `Paid jobs could not use your saved ${name} login. Open ${name} and sign in, then in Settings > Market pick another agent, then ${choice} again.`;
    }
    case "refused": return `Paid jobs cannot use the ${name} login. Settings > Market says why.`;
    case "not-renewed": return `Desktop could not renew the ${name} login. It tries again before the next job.`;
    case "replace": return `Replace the ${name} login in Settings > Market.`;
    case "ends": return `The ${name} login ends before this job can finish.`;
    case "no-key": return `${name} has no key on this computer.`;
    default: return "Desktop could not get the login for paid jobs. It tries again before the next job.";
  }
}

/** A reason as one line of a file (the room's check keeps it so): `room-login <code> <agent> [<at>]`. */
export function roomLoginRecord(reason: RoomLoginReason): string {
  return `room-login ${reason.code} ${reason.agent}${reason.at === undefined ? "" : ` ${reason.at}`}`;
}

/** A kept line read back as a reason, or null when it is not one record of the closed set. */
export function readRoomLoginRecord(line: string): RoomLoginReason | null {
  const record = /^room-login ([a-z-]{1,20}) ([a-z-]{1,40})(?: ([0-9]{1,15}))?$/.exec(line);
  return record === null ? null : roomLoginReason({ code: record[1], agent: record[2], ...(record[3] !== undefined && { at: Number(record[3]) }) });
}

/** The clock time a wait line names, as Market writes times ("8:42 AM"). */
export function roomLoginTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** The names a room login line may carry, exactly: the agents for paid jobs as Settings names them, and the logins'. */
const LOGIN_NAMES = [...new Set(["Claude Code", "Codex", "Antigravity", ...Object.values(paidRoomAgents)])]
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const WHOLE_LINES = new Set([STORAGE_LINE, ...Object.keys(paidRoomAgents).filter(isPaidRoomAgent)
  .map(agent => roomLoginWords({ code: "sign-in", agent }))]);

/**
 * True when `line` is exactly the words of one reason (`roomLoginWords`) for an agent of the closed list. Matched whole,
 * so a job's stderr line that a stranger's task shaped never passes as one.
 */
export function isRoomLoginLine(line: string): boolean {
  if (WHOLE_LINES.has(line)) return true;
  return new RegExp(`^(?:Paid jobs wait for (?:${LOGIN_NAMES}) to renew its login(?: at about [0-9]{1,2}:[0-9]{2}(?: [AP]M)?)?\\.` +
    `|Paid jobs cannot use the (?:${LOGIN_NAMES}) login\\. Settings > Market says why\\.` +
    `|Desktop could not renew the (?:${LOGIN_NAMES}) login\\. It tries again before the next job\\.` +
    `|Replace the (?:${LOGIN_NAMES}) login in Settings > Market\\.` +
    `|The (?:${LOGIN_NAMES}) login ends before this job can finish\\.` +
    `|(?:${LOGIN_NAMES}) has no key on this computer\\.` +
    `|Desktop could not get the login for paid jobs\\. It tries again before the next job\\.)$`).test(line);
}
