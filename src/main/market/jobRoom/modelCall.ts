// What a call to a provider has to do with the job's money, whichever API the provider speaks: what the call holds before
// it is sent, how much room its answer gets, and whether the answer came from the model that the seller chose.
import { setTimeout as delay } from "node:timers/promises";
import { callTicks, effortWords, jobTime, leastAnswer, roomBytes, TICKS_PER_DOLLAR, usedTicks, type PaidModel, type PaidModelChoice } from "../../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { boundedText } from "../boundedText.js";
import { quietFor } from "./connected/upstream.js";

/**
 * A claim ends with its money or its time. These two only end a loop, and stand in the claim's counts for a call whose use
 * nobody knows.
 */
export const CLAIM_CALLS = 10_000;
export const CLAIM_TOKENS = 1_000_000_000_000;

/** Tokens that a provider may count beside one for each byte of a request: its own words around the messages and the tools. */
const AROUND = 2_048;

/** What one call may cost at most, and the longest answer that this pays for. */
export interface CallHold { readonly input: number; readonly output: number; readonly ticks: number }

/**
 * What a call holds that sends `bytes` of request while the job has `left` ticks: its answer gets as much room as the money
 * and the model allow. Null when they do not even allow the least answer that is worth something at this effort. One byte
 * of text is one token at most. `counted` is the provider's own count of the request, where it counts for free. `least`: a
 * later call needs less (`laterAnswer`).
 */
export function holdCall(agent: PaidRoomAgent, choice: PaidModelChoice, bytes: number, left: number, counted?: number, least = leastAnswer(choice)): CallHold | null {
  const { model } = choice;
  // No request takes more than the model's context, whatever it weighs.
  const input = Math.min(model.context, bytes + AROUND, counted === undefined ? Infinity : Math.ceil(counted * 1.1) + 64);
  // Input and answer share the context, and a provider refuses an answer that might not fit. More than one token for two
  // bytes is rare in text.
  const beside = Math.max(least, model.context - Math.ceil(counted === undefined ? bytes / 2 : counted * 1.1) - AROUND);
  const base = callTicks(agent, model, input, 0), million = callTicks(agent, model, input, 1_000_000) - base;
  let output = Math.min(model.output, beside, Math.ceil(((left - base) / million) * 1_000_000));
  while (output >= least && callTicks(agent, model, input, output) > left) output--;
  return output >= least ? { input, output, ticks: callTicks(agent, model, input, output) } : null;
}

/** What a round of a job has: its money, the bytes of its request, and the calls it makes at least (two when it has to deliver a file). */
export interface RoundNeeds { readonly cents: number; readonly bytes: number; readonly calls: number }

/**
 * What a later round of a job runs at: the same model, and the most effort up to the chosen one whose first calls its money
 * holds (`holdCall`). The wallet takes a job only when its first round holds the chosen effort, but a round for the buyer's
 * changes has a fifth of the pay. It starts none that does not hold the least effort.
 */
export function roundChoice(agent: PaidRoomAgent, { model, effort }: PaidModelChoice, { cents, bytes, calls }: RoundNeeds): PaidModelChoice {
  if (effort === undefined) return { model };
  const left = Math.floor((cents * TICKS_PER_DOLLAR) / 100 / calls), request = roomBytes[agent] - AROUND + bytes;
  const upTo = model.efforts.slice(0, model.efforts.indexOf(effort) + 1);
  return { model, effort: upTo.filter(one => holdCall(agent, { model, effort: one }, request, left) !== null).at(-1) ?? upTo[0]! };
}

/** The chosen model, or its dated or numbered form ("qwen3-32b-04-28", "grok-4.7-1205", "-001"). A maker's name in front does not count. */
export function servedModel(reported: unknown, chosen: string): boolean {
  if (typeof reported !== "string") return false;
  const bare = (name: string) => name.toLowerCase().slice(name.lastIndexOf("/") + 1);
  const name = bare(reported), wanted = bare(chosen);
  return name === wanted || (name.startsWith(wanted + "-") && /^(?:\d{3,4}|\d{2}-\d{2}|\d{8}|\d{4}-\d{2}-\d{2})$/.test(name.slice(wanted.length + 1)));
}

/**
 * The least room of a later answer. A step seldom takes what the first call has room for at the highest efforts, 65,536 tokens
 * at max, and in a small job that is most of the money: 1.44 dollars with Claude Opus 5.6. The first paid job at max effort was
 * refused its fourth call with 1.58 of its 1.71 dollars unspent (2026-12-24).
 */
export const laterAnswer = (choice: PaidModelChoice): number => Math.min(leastAnswer(choice), Math.max(16_384, leastAnswer(choice) / 2));
/**
 * What a later call runs at: the chosen effort, as long as the money holds an answer at it (`holds`). The agent hears in time
 * that it has to finish (`nearlyOver`). For one that goes on all the same it is the most effort that the money still holds,
 * though the provider then reads the conversation anew. Without any thinking a model may not take what it thought before.
 */
export function laterChoice(choice: PaidModelChoice, holds: (choice: PaidModelChoice) => boolean, log?: (line: string) => void): PaidModelChoice {
  const { model, effort } = choice;
  if (effort === undefined || holds(choice)) return choice;
  const next = model.efforts.slice(0, model.efforts.indexOf(effort)).filter(one => one !== "none").map((one): PaidModelChoice => ({ model, effort: one })).filter(holds).at(-1);
  if (next) log?.(`the job's money no longer holds an answer at ${effortWords(effort)}, so it goes on at ${effortWords(next.effort!)}`);
  return next ?? choice;
}

/** What the model reads when the job's time or money comes to its end. Nobody else tells it: it would go on until it is cut off. */
export const NEARLY_OVER = "\n\nFrom AgenC: this job has little time or money left. Run another command only if a file of the delivery is still missing, and give your final answer now.";
/** The last call of a job: how long its request was, and what it did cost. */
export interface LastCall { readonly input: number; readonly cost: number }
export const NO_CALL: LastCall = { input: Infinity, cost: 0 };
/**
 * Whether a call of `input` tokens may be one of the last: a fifth of the job's time is left (`time`), or the money (`left`) holds
 * no other one after it when this one costs and adds as much as the last did, and half as much again.
 */
export const nearlyOver = (agent: PaidRoomAgent, choice: PaidModelChoice, input: number, left: number, last: LastCall, time: number): boolean =>
  time < jobTime(choice) / 5 || left < callTicks(agent, choice.model, Math.ceil(input + 1.5 * Math.max(0, input - last.input)), laterAnswer(choice)) + 1.5 * last.cost;

/** The largest whole number up to `most` that `fits`. What fits a number fits every smaller one. -1: not even 0 does. */
function largest(most: number, fits: (n: number) => boolean): number {
  if (!fits(0)) return -1;
  let low = 0, high = most;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle; else high = middle - 1;
  }
  return low;
}
/** What the model reads before the last commands that the job's money pays for, and before an answer that no command can follow. */
export const LAST_ROUND = "\n\nFrom AgenC: this job has little time or money left. Run commands one last time if something is still missing, above all a file of the delivery. Otherwise give your final answer now.";
export const LAST_ANSWER = "\n\nFrom AgenC: the job's money pays for no more commands. Give your final answer now, with what you have. If a file is still missing, put its text into the answer.";
/**
 * What a call is expected to cost at most, when the provider still has `kept` tokens of it in its cache, for a twentieth or a tenth of
 * their price. What the call holds before it goes out is `callTicks` all the same.
 */
export const stepTicks = (agent: PaidRoomAgent, model: PaidModel, input: number, output: number, kept: number): number =>
  kept <= 0 ? callTicks(agent, model, input, output) : usedTicks(agent, model, { input: 0, cached: Math.min(kept, input), written: Math.max(0, input - kept), output });
/** The tokens that come behind an answer without being asked for: a word of ours or of the room, and what the last commands print at least. */
const BEHIND = 2_048;
/**
 * What a call costs that is not the job's last one: after it the conversation is read once more, with its answer, for a last answer.
 * That one is counted at the full price. A command may take longer than the cache lasts, and a call without tools reads all of it anew.
 * What a provider counted stands for a tenth more.
 */
const andOneMore = (agent: PaidRoomAgent, { model }: PaidModelChoice, input: number, output: number, kept: number): number =>
  stepTicks(agent, model, input, output, kept) + callTicks(agent, model, input + Math.ceil(output * 1.1) + BEHIND, leastAnswer({ model }));
/** The longest answer to `input` tokens that leaves the money for a last one. A model at max effort thinks for as long as it may. */
export const roomBeforeLast = (agent: PaidRoomAgent, choice: PaidModelChoice, input: number, left: number, kept: number): number =>
  largest(choice.model.output, output => andOneMore(agent, choice, input, output, kept) <= left);
/** The least room of an answer that is not the last one. */
export const stepRoom = (choice: PaidModelChoice): number => laterAnswer(choice) / 2;
/**
 * The most tokens that a conversation may have for the job's money to go on after its next answer. That may be more than the model
 * reads at once: where its context ends Claude Code shortens its history, and the job goes on.
 */
export const longestTalk = (agent: PaidRoomAgent, choice: PaidModelChoice, left: number, kept: number): number =>
  largest(2 * choice.model.context, input => andOneMore(agent, choice, input, stepRoom(choice), kept) <= left);

/** Bytes of code or text that stand for one token at least, for an amount that a model is told. */
const TOKEN_BYTES = 3;
/**
 * How much a job's money lets its agent read, in words for the agent. One that knows nothing of it reads a whole folder at once:
 * the paid job of 2026-12-25 ended that way, with 1.52 of its 1.71 dollars unspent. Empty when the money is no limit.
 */
export function readingNote(agent: PaidRoomAgent, choice: PaidModelChoice, cents: number): string {
  const talk = longestTalk(agent, choice, (cents * TICKS_PER_DOLLAR) / 100, 0);
  if (talk >= choice.model.context / 2) return "";
  // A quarter is for the steps on the way there.
  const kb = Math.floor(((talk - roomBytes[agent] / TOKEN_BYTES) * TOKEN_BYTES * 0.75) / 10_240) * 10;
  return kb < 10 ? "The job's money pays for very little reading, so read only what it needs."
    : `The job's money pays for about ${kb} KB of reading in all. List the files with their sizes first, and read the ones that matter.`;
}

/** How long the provider may say nothing. With much effort a model thinks for many minutes, and not every provider gives a sign of it. */
export const silenceMs = (choice: PaidModelChoice): number => Math.max(5 * 60_000, jobTime(choice) / 4);

/** An answer that ended before it was whole, or stopped coming. */
export class LostConnection extends Error {}
interface Cause { readonly code?: unknown; readonly syscall?: unknown; readonly message?: unknown; readonly errors?: unknown }
/** What Node says when the provider's name was not found, no way led there, or whoever answered was not the provider. */
const NOT_THERE = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ENETDOWN|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT)$|CERT|^ERR_TLS|^UNABLE_TO|WRONG_VERSION/;
const neverLeft = ({ code, syscall, message }: Cause): boolean => syscall === "getaddrinfo" || syscall === "connect" ||
  (syscall === undefined && NOT_THERE.test(String(code))) || /before secure TLS connection was established/.test(String(message));
/**
 * What the failure of a request says of the connection. "unsent": the request never got to the provider and cost nothing. "lost":
 * it was under way, and the model may have worked for it. Null: something else is wrong, and the next one would fail the same way.
 */
export function connectionOf(error: unknown): "unsent" | "lost" | null {
  if (error instanceof LostConnection) return "lost";
  const cause = (error as { cause?: Cause } | null)?.cause;
  // What Node refuses by itself, as a redirect, has no code.
  if (typeof cause?.code !== "string") return null;
  // A name with several addresses fails once for each of them.
  return (Array.isArray(cause.errors) && cause.errors.length > 0 ? cause.errors as Cause[] : [cause]).every(neverLeft) ? "unsent" : "lost";
}

/** An answer needs some time too: no wait for a provider ends later than this before the job does. */
const LAST_CALL_MS = 60_000;
/**
 * The least wait after a lost connection. Node keeps one that nobody uses for four seconds, and it may be dead without a word: the
 * next call would go over it and be lost too.
 */
export const NEW_CONNECTION_MS = 5_000;
/** What a job goes by while it waits. */
export interface JobTime { readonly end: number; readonly now: () => number; readonly live: () => boolean; readonly signal?: AbortSignal | undefined }
/**
 * Waits before a call goes out again: at first `after`, else longer each time, up to a minute. False when the job has no time for an
 * answer after that.
 */
export async function waited({ end, now, live, signal }: JobTime, tries: number, after = NaN): Promise<boolean> {
  const own = Math.min(60_000, 1000 * 2 ** tries) * (0.75 + Math.random() / 4), wait = after >= 0 ? (tries < 3 ? after : Math.max(own, after)) : own;
  // Without an end nothing would stop the waiting.
  if (end === Infinity || !live() || now() + wait > end - LAST_CALL_MS) return false;
  await delay(wait, undefined, signal ? { signal } : {});
  return live();
}
/** The answers of a provider that has no room for the call. Any other failure (500, 504) that came later than this may stand for work that costs. */
const NO_ROOM = new Set([429, 503, 529]), AT_ONCE_MS = 30_000;
/** What a refusal names when no wait inside a job helps: the account's money, its plan or its day is used up. */
const USED_UP = /insufficient_quota|credit_balance_exhausted|spend_limit|usage_limit_reached|usage_not_included|budget_reached|PerDay/;

/**
 * `underWay` belongs to a call that costs: called with true as it goes out, and with false once it is known that no model worked for
 * it. One without it is free, and goes out again whatever became of it.
 */
export type JobSend = (url: string, init: RequestInit, underWay?: (yes: boolean) => void) => Promise<Response>;
/**
 * `send` for the calls of a job that lasts until `end`. A busy provider refuses a call before its model starts, and a computer
 * without a network does not even get there. Both cost nothing. So the same call goes out again: when the provider says, else
 * longer each time, for as long as the job has time for an answer. The last refusal is handed back. (`connected/messages.ts`
 * waits by itself.) `silence`: how long the provider may say nothing.
 */
export function patiently(send: typeof fetch, end: number, now: () => number, live: () => boolean, silence?: number): JobSend {
  const patience = silence === undefined ? {} : quietFor(silence);
  return async (url, init, underWay) => {
    for (let tries = 0; ; tries++) {
      underWay?.(true);
      // Its time may have ended while that was written down.
      if (!live()) { underWay?.(false); throw new DOMException("The job is over.", "AbortError"); }
      const asked = now();
      let response: Response | undefined, failure: unknown, after = NaN, said = "";
      try { response = await send(url, { ...init, ...patience }); } catch (error) {
        const connection = connectionOf(error);
        if (connection === null || (connection === "lost" && underWay)) throw error;
        if (connection === "lost") after = NEW_CONNECTION_MS;
        failure = error;
      }
      if (response) {
        if (!NO_ROOM.has(response.status) && (response.status < 500 || now() - asked > AT_ONCE_MS)) return response;
        after = Number(response.headers.get("retry-after") ?? NaN) * 1000;
      }
      underWay?.(false);
      if (response && end !== Infinity) said = await Promise.race([boundedText(response.clone(), 16 * 1024).catch(() => ""), delay(3_000, "")]);
      if (USED_UP.test(said) || !await waited({ end, now, live, signal: init.signal ?? undefined }, tries, after)) {
        if (response) return response;
        throw failure;
      }
      void response?.body?.cancel().catch(() => {});
    }
  };
}
