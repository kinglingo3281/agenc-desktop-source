// One job's conversation with a model that speaks Anthropic's Messages API: Claude with the seller's login or key, or a model
// that another provider serves this way. It makes every request itself, holds the money for a call before it goes out, reads
// the answer as it streams and counts what it did cost. The model's thinking stays here: a room sees text and tool calls.
//
// A thinking block is tied to all that came before it: the system text, the tools, earlier messages and earlier thinking.
// With one word changed there the provider refuses the whole request. So a conversation goes on from what was sent, never
// from the room's copy of it: the room's earlier messages only say which answer it goes on from (`mark`). A history that the
// room wrote anew (a summary of its own) is a new conversation, and the turns it kept go out without their thinking.
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { callTicks, leastAnswer, TICKS_PER_DOLLAR, usedTicks, type PaidModelChoice, type PaidUsage } from "../../../../shared/paidModels.js";
import { boundedText } from "../../boundedText.js";
import { deadlineSignal, monotonicMs } from "../claimClock.js";
import {
  CLAIM_CALLS, connectionOf, LAST_ANSWER, LAST_ROUND, laterAnswer, laterChoice, longestTalk, NEARLY_OVER, nearlyOver, NEW_CONNECTION_MS, NO_CALL, roomBeforeLast,
  servedModel, silenceMs, stepRoom, stepTicks,
} from "../modelCall.js";
import type { ReflectionLedger } from "./bearer.js";
import { quietFor } from "./upstream.js";

export type Block = Readonly<Record<string, unknown>> & { readonly type: string };
export interface Message { readonly role: "user" | "assistant" | "system"; readonly content: readonly Block[] }
/** What a room asks, without marks for the provider's cache: those are set here. */
export interface Question { readonly system?: readonly Block[]; readonly tools?: readonly object[]; readonly messages: readonly Message[] }
export interface Answer {
  /** Text and tool calls. Tool calls only in an answer that ended with them: any other is not whole. */
  readonly content: readonly Block[];
  readonly stop: "end_turn" | "stop_sequence" | "tool_use" | "max_tokens" | "model_context_window_exceeded" | "refusal";
  readonly input: number;
  readonly output: number;
}

/** What every proxy of a job's model is told about the job. */
export interface ProxyLimits {
  readonly choice?: PaidModelChoice;
  readonly deadline?: number;
  readonly now?: () => number;
  readonly current?: () => boolean;
  readonly meter?: { previousUsd?: number; reflection?: ReflectionLedger; tokens: number; calls: number; record(tokens: number, calls: number): void };
  readonly recordUsage?: (costUsd: number | null) => void;
  readonly onLoginRefused?: () => void;
  /** Asked after a 403, which can be about the job's text: whether the provider's own check refuses the login. */
  readonly refusesLogin?: () => Promise<boolean>;
  /** Without a word from the provider for this long, a call has failed. */
  readonly silenceMs?: number;
  readonly log?: (line: string) => void;
}

export interface MessagesRoute {
  readonly agent: PaidRoomAgent;
  readonly choice: PaidModelChoice;
  /** The provider in a failure's words. */
  readonly name: string;
  /** Its Messages route, as in https://api.anthropic.com/v1/messages, and what each request to it carries. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Whether this is Anthropic itself: there `<url>/count_tokens` counts a request for free, and a call can forbid tools. */
  readonly counts: boolean;
}

/** Why a call or the whole job's model ended, in words for the job's failure line (`modelRequestFailure`). Null: its time. */
export class ModelFailure extends Error {
  constructor(readonly why: string | null, readonly how: { readonly again?: boolean; readonly after?: number; readonly paid?: boolean; readonly unbound?: boolean } = {}) {
    super(why ?? "The job's time is used up.");
  }
}
const NO_MONEY = "the next model call does not fit the job's allowance";
/** More than the model reads at once. Claude Code shortens its history when it is told so in the provider's words. */
export class PromptTooLong extends Error {
  constructor(readonly tokens: number, readonly most: number) { super(`prompt is too long: ${tokens} tokens > ${most} maximum`); }
}

export const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const natural = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

const ANSWER_BYTES = 64 * 1024 * 1024;
/**
 * The provider forgets a cached conversation five minutes after the start of the request that last used it, and a long
 * answer takes longer. Asked for an answer of no length it reads the conversation once more and keeps it, for a twentieth
 * or a tenth of its price. A conversation shorter than `WARM_TOKENS` is not worth it.
 */
const WARM_MS = 4.5 * 60_000, WARM_TOKENS = 20_000;
/** An answer needs some time too: no wait for the provider ends later than this before the job does. */
const LAST_CALL_MS = 60_000;
/** What a provider adds to a request by itself and counts: its words about tools, 496 tokens at most. */
const OWN_TOKENS = 576;
const ERROR_TYPES = new Set(["invalid_request_error", "billing_error", "not_found_error", "conflict_error", "request_too_large", "rate_limit_error", "api_error", "timeout_error", "overloaded_error"]);
const STOPS = new Set(["end_turn", "stop_sequence", "tool_use", "max_tokens", "model_context_window_exceeded", "refusal"]);
const thinking = (block: Block): boolean => block.type === "thinking" || block.type === "redacted_thinking";
/** Thinking that the provider takes back. */
const signed = (block: Block): boolean => block.type === "redacted_thinking" || (block.type === "thinking" && typeof block.signature === "string" && block.signature !== "");

/** The events of a stream. One counts only once the blank line after it came. */
async function* events(body: ReadableStream<Uint8Array>, signal: AbortSignal, heard: () => void): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader(), text = new TextDecoder();
  // A read that waits ends with the reader.
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  let size = 0, left = "", data: string[] = [];
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return;
      heard();
      size += value.length;
      if (size > ANSWER_BYTES) throw new SyntaxError("The answer is too long.");
      const lines = (left + text.decode(value, { stream: true })).split(/\r\n|\n|\r(?!$)/);
      left = lines.pop()!;
      for (const line of lines) {
        if (line.startsWith("data:")) data.push(line.slice(line[5] === " " ? 6 : 5));
        if (line !== "" || data.length === 0) continue;
        const event: unknown = JSON.parse(data.join("\n"));
        data = [];
        if (!record(event)) throw new SyntaxError("An event is no object.");
        yield event;
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

interface Streamed { readonly model: unknown; readonly stop: unknown; readonly blocks: Block[]; readonly usage: Record<string, unknown> }
/** One answer, put together from its events as the provider's own libraries do it. */
async function readAnswer(name: string, body: ReadableStream<Uint8Array>, signal: AbortSignal, heard: () => void): Promise<Streamed> {
  let message: Record<string, unknown> | undefined, stop: unknown, usage: Record<string, unknown> = {};
  const blocks: Block[] = [];
  let open: Record<string, unknown> & { type: string } | undefined, json = "";
  const odd = (what: string) => new ModelFailure(`${name}'s answer ${what}`, { paid: true });
  for await (const event of events(body, signal, heard)) {
    if (event.type === "error") {
      const type = record(event.error) && ERROR_TYPES.has(String(event.error.type)) ? String(event.error.type) : "error";
      const passing = ["overloaded_error", "rate_limit_error", "api_error", "timeout_error"].includes(type);
      // Before the answer began it is the same as a refused request, which costs nothing.
      throw new ModelFailure(`${name} broke off its answer (${type})`, { again: passing, paid: message !== undefined });
    }
    if (event.type === "message_start") {
      if (message || !record(event.message)) throw odd("could not be read");
      message = event.message;
      if (record(message.usage)) usage = { ...message.usage };
      continue;
    }
    if (!["content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"].includes(String(event.type))) continue;
    if (!message) throw odd("could not be read");
    if (event.type === "content_block_start") {
      const block = event.content_block;
      if (open || event.index !== blocks.length || !record(block)) throw odd("could not be read");
      if (!["text", "tool_use", "thinking", "redacted_thinking"].includes(String(block.type))) throw odd("held something else than text, thinking or a tool call");
      open = { ...block, type: String(block.type) };
      json = "";
    } else if (event.type === "content_block_delta") {
      const delta = event.delta;
      if (!open || event.index !== blocks.length || !record(delta)) throw odd("could not be read");
      if (delta.type === "text_delta" && typeof delta.text === "string") open.text = String(open.text ?? "") + delta.text;
      else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && open.type === "thinking") open.thinking = String(open.thinking ?? "") + delta.thinking;
      else if (delta.type === "signature_delta" && typeof delta.signature === "string") open.signature = delta.signature;
      else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") json += delta.partial_json;
    } else if (event.type === "content_block_stop") {
      if (!open || event.index !== blocks.length) throw odd("could not be read");
      if (open.type === "tool_use" && json) {
        // One that the answer's end cut in the middle is no JSON. It counts only in an answer that ended with its calls.
        try { open.input = JSON.parse(json); } catch { open.input = undefined; }
      }
      blocks.push(open);
      open = undefined;
    } else if (event.type === "message_delta") {
      if (record(event.delta) && typeof event.delta.stop_reason === "string") stop = event.delta.stop_reason;
      // These counts are for the whole answer, not for what is new.
      if (record(event.usage)) usage = { ...usage, counted: true, ...Object.fromEntries(Object.entries(event.usage).filter(([, n]) => n != null)) };
    } else {
      // Text that was still open at the end is text. A tool call is not whole.
      if (open?.type === "text") blocks.push(open);
      return { model: message.model, stop, blocks, usage };
    }
  }
  throw new ModelFailure(`${name}'s answer broke off`, { again: true, paid: true });
}

/** The answer's tokens as the provider counted them, or null when a count is missing or they contradict each other. */
export function countedUsage(usage: Record<string, unknown>): PaidUsage | null {
  const { input_tokens: input, output_tokens: output, cache_creation: writes } = usage;
  const cached = usage.cache_read_input_tokens ?? 0, written = usage.cache_creation_input_tokens ?? 0;
  if (!natural(input) || !natural(output) || !natural(cached) || !natural(written)) return null;
  if (writes == null) return { input, cached, written, output };
  const short = record(writes) ? writes.ephemeral_5m_input_tokens ?? 0 : null, long = record(writes) ? writes.ephemeral_1h_input_tokens ?? 0 : null;
  if (!natural(short) || !natural(long) || short + long !== written) return null;
  // Kept for an hour, a token costs twice the input's price, and one and a quarter times for five minutes.
  return { input, cached, written: short + Math.ceil(long * 1.6), output };
}

/** Which message this is, whatever a room changed in it since: by the tool calls it makes or answers, else by its words. */
function mark(message: Message): string {
  const calls = message.content.flatMap(b => b.type === "tool_use" ? [b.id] : b.type === "tool_result" ? [b.tool_use_id] : []);
  return JSON.stringify([message.role, calls.length > 0 ? calls : message.content.map(b => b.text ?? "").join("\n").trim()]);
}
/** A block for comparing: Claude Code ends an earlier text with a line break when it adds another one after it. */
const same = (block: Block): string => JSON.stringify(typeof block.text === "string" ? { ...block, text: block.text.trimEnd() } : block);
const after = (path: string, message: Message): string => createHash("sha256").update(path + mark(message)).digest("base64");
const withoutThinking = (messages: readonly Message[]): Message[] =>
  messages.map(m => ({ ...m, content: m.content.filter(b => !thinking(b)) })).filter(m => m.content.length > 0);

/** A conversation as it went out, with the answer to it. */
interface Sent extends Question {
  /** The tokens of its answers that hold thinking, as counted: it is input now, and its bytes say nothing about its length. */
  readonly thought: number;
  /** So many tokens of it the provider has in its cache since `at`, for a request at the same effort. */
  readonly kept?: { readonly tokens: number; readonly at: number; readonly effort: PaidModelChoice["effort"] } | undefined;
  /** The tokens of its first `messages`, as the provider counted them in its bill. */
  readonly billed?: { readonly tokens: number; readonly messages: number } | undefined;
}

/** Keep the conversation up to here for five minutes, for a twentieth or a tenth of its price in the next call. */
function cached(messages: readonly Message[], earlier: number): Message[] {
  const marked = new Set<number>();
  for (const until of [messages.length, earlier]) for (let i = until - 1; i >= 0; i--) if (messages[i]!.role === "user") { marked.add(i); break; }
  return messages.map((message, i) => marked.has(i)
    ? { ...message, content: message.content.map((b, at) => at === message.content.length - 1 ? { ...b, cache_control: { type: "ephemeral" } } : b) } : message);
}

/** The same message, with each text that a command printed as `change` makes it. */
const printed = (message: Message, change: (text: string) => string): Message => ({ ...message, content: message.content.map(b => b.type !== "tool_result" ? b
  : typeof b.content === "string" ? { ...b, content: change(b.content) }
  : Array.isArray(b.content) ? { ...b, content: (b.content as Block[]).map(part => typeof part.text === "string" ? { ...part, text: change(part.text) } : part) } : b) });
/** What the commands since message `from` printed, in bytes of the request. */
function printedBytes(messages: readonly Message[], from: number): number {
  let bytes = 0;
  for (const message of messages.slice(from)) printed(message, text => { bytes += Buffer.byteLength(JSON.stringify(text)); return text; });
  return bytes;
}
/** No output is made shorter than this many characters, and so many tokens a step may always read. */
const LEAST_OUTPUT = 500, LEAST_READ = 1_000;
/** The least room of the very last answer. An agent that did not finish in time still gets one, at the least effort. */
const LAST_ROOM = 4_096;
/** What a model reads when the room that it got for its answer is over. The money that was kept back then pays for the last one. */
const GO_ON = "From AgenC: your answer was cut off here. Go on where it stopped, and repeat nothing.";
const NOT_RUN = "From AgenC: your answer was cut off in the middle of a command, so that command did not run.";
/**
 * The messages from `from` on with what their commands printed shortened to `share` of it. The short ones stay whole and the long
 * ones lose their middle: a list or a test says at its end what came of it. Null when nothing gets shorter.
 */
function shortened(messages: readonly Message[], from: number, share: number): { messages: Message[]; before: number; after: number } | null {
  const sizes: number[] = [];
  for (const message of messages.slice(from)) printed(message, text => { sizes.push(text.length); return text; });
  const before = sizes.reduce((a, b) => a + b, 0);
  let left = before * share, most = LEAST_OUTPUT, after = 0;
  for (const [i, size] of sizes.sort((a, b) => a - b).entries()) {
    most = Math.max(LEAST_OUTPUT, Math.floor(left / (sizes.length - i)));
    if (size > most) break;
    left -= size;
  }
  const change = (text: string): string => {
    // The note is longer than what it would stand for.
    if (text.length <= most + 200) { after += text.length; return text; }
    const tail = Math.floor(most / 4), out = text.length - most;
    after += most;
    // Never in the middle of a character: the provider refuses half of one.
    return `${text.slice(0, most - tail).replace(/[\uD800-\uDBFF]$/, "")}\n[AgenC left out ${out} characters here. The job's money does not pay for reading so much.]\n${text.slice(text.length - tail).replace(/^[\uDC00-\uDFFF]/, "")}`;
  };
  const changed = messages.map((message, i) => i < from ? message : printed(message, change));
  return after < before ? { messages: changed, before, after } : null;
}

export function messagesModel({ agent, choice, name, url, headers, counts }: MessagesRoute, cents: number, signal: AbortSignal, send: typeof fetch, limits: ProxyLimits) {
  const { model, effort } = choice;
  const now = limits.now ?? monotonicMs, end = limits.deadline ?? Infinity;
  // Claude sends an event at least every 30 seconds while it thinks, so there a longer silence is a lost connection.
  const silence = limits.silenceMs ?? (counts ? 5 * 60_000 : silenceMs(choice)), patience = quietFor(silence);
  const cutoff = limits.deadline === undefined ? signal : deadlineSignal(end, signal, now);
  const live = (): boolean => !cutoff.aborted && limits.current?.() !== false && now() < end;
  const budget = natural(cents) ? cents * (TICKS_PER_DOLLAR / 100) - Math.ceil((limits.meter?.previousUsd ?? 0) * TICKS_PER_DOLLAR) : 0;
  const thinks = effort === undefined ? {} : { thinking: { type: effort === "none" ? "disabled" : "adaptive" } };
  /** The effort that the job is at (`laterChoice`). */
  let at = choice;
  const works = () => at.effort === undefined || at.effort === "none" ? {} : { output_config: { effort: at.effort } };
  let spent = 0, lastCall = NO_CALL, tokens = limits.meter?.tokens ?? 0, calls = limits.meter?.calls ?? 0, refused = false;
  /** The answers so far, and their tokens. A later one needs less room than the first. */
  let answers = 0, written = 0;
  /** Whether the provider counts requests as it says, and when it last used what its cache holds. */
  let counting = counts, used = 0;
  const before = calls;
  const turns = new Map<string, Sent>();
  /** The last question, for a room that asks it again, and for one that adds to it because it saw nothing of the answer. */
  let latest: { readonly head: string; readonly last: readonly string[]; readonly sent: Sent; readonly answer: Answer; readonly cut?: Sent } | undefined;

  /** The least room of the next answer at any effort. */
  const least = (): number => answers > 0 ? LAST_ROOM : leastAnswer(at);
  /** The longest answer that the money left pays for after `input`. */
  function room(input: number): number {
    const left = budget - spent, none = callTicks(agent, model, input, 0), all = callTicks(agent, model, input, model.output);
    return all <= left ? model.output : Math.floor((left - none) / ((all - none) / model.output)) - 1;
  }

  async function refusal(response: Response): Promise<Error> {
    const { status } = response;
    if (status === 401 || (status === 403 && (await limits.refusesLogin?.() ?? true))) {
      void response.body?.cancel().catch(() => {});
      refused = true;
      limits.onLoginRefused?.();
      return new ModelFailure(`${name} refused this login`);
    }
    let error: Record<string, unknown> = {};
    try {
      const body: unknown = JSON.parse(await boundedText(response, 16 * 1024));
      if (record(body) && record(body.error)) error = body.error;
    } catch { /* The status says enough. */ }
    const said = typeof error.message === "string" ? error.message : "", type = ERROR_TYPES.has(String(error.type)) ? " " + error.type : "";
    if (status === 400) {
      // The two causes that a request can be changed for. The provider gives them no code of their own, only these words.
      if (/The block is bound to a different conversation|blocks? .{0,60}cannot be modified|Invalid `signature` in `thinking` block/.test(said)) return new ModelFailure(`${name} refused its earlier thinking (400)`, { unbound: true });
      const long = /prompt is too long: (\d{1,9}) tokens > (\d{1,9}) maximum/.exec(said);
      if (long) return new PromptTooLong(Number(long[1]), Number(long[2]));
    }
    if (status === 404) return new ModelFailure(`this login cannot use ${model.name}`);
    const capped = record(error.details) && error.details.error_code === "enforced_spend_limit_reached", should = response.headers.get("x-should-retry");
    const again = !capped && (should === "true" || (should !== "false" && (status === 408 || status === 409 || status === 429 || status >= 500)));
    const wait = response.headers.get("retry-after"), until = wait === null ? NaN : /^\d+(?:\.\d+)?$/.test(wait) ? Number(wait) * 1000 : Date.parse(wait) - Date.now();
    return new ModelFailure(status === 429 ? `${name}'s limit for this login was reached (429)` : status === 529 ? `${name} was overloaded (529)` : `${name} answered ${status}${type}`,
      { again, ...(Number.isFinite(until) && { after: Math.max(0, until) }) });
  }

  /** One request. It has failed when nothing comes for a while, however long the whole answer may take. */
  async function post<T>(path: string, body: string, read: (body: ReadableStream<Uint8Array>, signal: AbortSignal, heard: () => void) => Promise<T>, refuse: (response: Response) => Error | Promise<Error> = refusal): Promise<T> {
    const quiet = new AbortController(), stop = AbortSignal.any([cutoff, quiet.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), silence); };
    heard();
    try {
      const response = await send(url + path, { method: "POST", redirect: "error", credentials: "omit", signal: stop, headers: { "content-type": "application/json", ...headers }, body, ...patience });
      heard();
      if (!response.ok || !response.body) throw await refuse(response);
      return await read(response.body, stop, heard);
    } catch (error) {
      if (cutoff.aborted) throw new ModelFailure(null, { paid: true });
      if (quiet.signal.aborted) throw new ModelFailure(`${name} sent nothing for ${Math.ceil(silence / 60_000)} minutes`, { again: true, paid: true, after: NEW_CONNECTION_MS });
      if (error instanceof ModelFailure || error instanceof PromptTooLong) throw error;
      if (connectionOf(error) === "unsent") throw new ModelFailure(`${name} could not be reached`, { again: true });
      if (error instanceof SyntaxError) throw new ModelFailure(`${name}'s answer could not be read`, { paid: true });
      throw new ModelFailure(`the connection to ${name} broke off`, { again: true, paid: true });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * What a request costs at most as input, in tokens, and how long its answer can be for the money that is left. `read`: how much of the
   * input is what the commands since message `from` printed. `tries`: how often the provider was asked for this answer already.
   */
  async function price(sent: Sent, body: (more: object) => string, from: number, tries: number): Promise<{ input: number; most: number; read: number }> {
    if (room(0) < least()) throw new ModelFailure(NO_MONEY);
    const { billed } = sent, bytes = Buffer.byteLength(JSON.stringify([sent.system, sent.tools, withoutThinking(sent.messages)]));
    // By its bytes, or by what the provider counted the last time and the bytes of what is new.
    let input = Math.min(bytes + sent.thought + OWN_TOKENS, billed ? Math.ceil(billed.tokens * 1.1) + 64 + Buffer.byteLength(JSON.stringify(sent.messages.slice(billed.messages))) : Infinity);
    let read = printedBytes(sent.messages, from);
    const priced = () => ({ input, most: Math.min(model.output, room(input)), read });
    /** By the bytes alone the job can go on as it does. */
    const plenty = room(input) >= model.output && growth(input, 0) >= stepRoom(choice);
    if (!counting || plenty) return priced();
    try {
      const counted = await post("/count_tokens", body(thinks), async stream => {
        const reply: unknown = JSON.parse(await boundedText(new Response(stream), 16 * 1024));
        return record(reply) && natural(reply.input_tokens) ? reply.input_tokens : null;
      });
      if (counted !== null && counted > model.context) throw new PromptTooLong(counted, model.context);
      if (counted !== null) {
        input = Math.ceil(counted * 1.1) + 64;
        read *= Math.max(0, input - sent.thought * 1.1) / bytes;
      }
    } catch (error) {
      // Without the free count the bytes still bound it, if the money covers that much. They would take what is new for three times as
      // long as it is, so a count that may still come is asked for again.
      if (!live() || refused || error instanceof PromptTooLong || !(error instanceof ModelFailure) || error.how.unbound ||
          (error.how.again && (room(input) < leastAnswer(at) || tries < 3))) throw error;
      if (!error.how.again) {
        counting = false;
        limits.log?.(`${name} does not count this job's requests, so each byte of what is new stands for a token`);
      }
    }
    return priced();
  }
  /** How many tokens may still come to a conversation of `input` tokens after an answer like the earlier ones, for the job to go on. */
  const growth = (input: number, kept: number): number =>
    longestTalk(agent, choice, budget - spent - stepTicks(agent, model, input, answers && written / answers, kept), kept && input) - input;

  /** One paid call: its whole price is held before it goes out, and what it did cost stays spent. `warm` asks for no answer. */
  async function call(body: string, input: number, most: number, warm: string): Promise<Streamed> {
    if (calls >= CLAIM_CALLS) throw new ModelFailure("the job made too many model calls");
    const held = callTicks(agent, model, input, most);
    calls++;
    limits.meter?.record(tokens + input + most, calls);
    limits.recordUsage?.(null);
    const known = () => { limits.meter?.record(tokens, calls); limits.recordUsage?.(spent / TICKS_PER_DOLLAR); };
    if (!live()) { known(); throw new ModelFailure(null); }
    used = now();
    // Half of what the conversation would cost anew, at most: it may be the last answer.
    const again = callTicks(agent, model, input, 0), { rates } = model;
    let left = counts && input >= WARM_TOKENS ? Math.floor(rates.write / 2 / rates.cached) : 0, warming = Promise.resolve();
    const keep = async (): Promise<void> => {
      if (left-- < 1 || !live() || spent + held + again > budget) return;
      calls++;
      const began = now();
      try {
        const usage = await post("", warm, async stream => {
          const reply: unknown = JSON.parse(await boundedText(new Response(stream), 64 * 1024));
          return record(reply) && record(reply.usage) ? countedUsage(reply.usage) : null;
        }, response => { void response.body?.cancel().catch(() => {}); return new ModelFailure(null); });
        spent += usage ? usedTicks(agent, model, usage) : again;
        tokens += usage ? usage.input + usage.cached + usage.written : input;
        used = began;
      } catch (error) {
        // It says nothing about the login or the job, and it is not asked for again: the cache may be gone by then.
        left = 0;
        if (error instanceof ModelFailure && error.how.paid) spent += again;
      }
    };
    const warmer = setInterval(() => { warming = warming.then(keep); }, WARM_MS);
    let answer: Streamed;
    try {
      answer = await post("", body, (stream, stop, heard) => readAnswer(name, stream, stop, heard)).finally(() => { clearInterval(warmer); return warming; });
    } catch (error) {
      if (error instanceof ModelFailure && error.how.paid) { spent += held; tokens += input + most; }
      known();
      throw error;
    }
    const usage = answer.usage.counted === true ? countedUsage(answer.usage) : null;
    const cost = usage ? usedTicks(agent, model, usage) : held;
    lastCall = { input, cost };
    // A count that is missing or makes no sense, and any answer of another model: the held sum is spent.
    spent += servedModel(answer.model, model.id) ? cost : Math.max(cost, held);
    tokens += usage ? usage.input + usage.cached + usage.written + usage.output : input + most;
    known();
    if (!servedModel(answer.model, model.id)) throw new ModelFailure("the answer came from another model");
    if (!live()) throw new ModelFailure(null);
    if (spent > budget) throw new ModelFailure(NO_MONEY);
    if (!STOPS.has(String(answer.stop))) throw new ModelFailure(`${name}'s answer ended in a way AgenC does not know`);
    return answer;
  }

  return {
    costUsd: (): number => spent / TICKS_PER_DOLLAR,
    loginRefused: (): boolean => refused,
    live,
    /** Whether this job has an answer to go by. A refused one is none. */
    answered: (): boolean => calls > before && latest !== undefined && latest.answer.stop !== "refusal",
    declined: (): boolean => latest?.answer.stop === "refusal",
    /** Whether there is any money to ask with. */
    funded: (): boolean => spent < budget,

    /** The answer to a question. `lean` is a smaller first question, for a job whose money does not pay for the whole one. */
    async ask(question: Question, lean?: Question): Promise<Answer> {
      const path: string[] = [];
      for (const message of question.messages) path.push(after(path.at(-1) ?? "", message));
      const final = question.messages.at(-1);
      if (!final || final.role === "assistant") throw new ModelFailure("the job room asked nothing");
      const head = path.at(-2) ?? "", last = final.content.map(same);
      let sent: Sent | undefined, earlier = 0;
      if (latest && latest.head === head && latest.last.every((block, i) => block === last[i])) {
        // The same question again: the room did not wait for the answer, which is here and paid for.
        if (latest.last.length === last.length) return latest.answer;
        const note = final.content.slice(latest.last.length), asked = latest.sent.messages;
        earlier = asked.length;
        sent = latest.cut ? { ...latest.cut, messages: [...latest.cut.messages, { ...final, content: note }] }
          : { ...latest.sent, messages: [...asked.slice(0, -1), { ...final, content: [...asked.at(-1)!.content, ...note] }], billed: undefined };
      }
      for (let i = question.messages.length - 2; !sent && i > 0; i--) {
        const turn = turns.get(path[i]!);
        if (turn) { earlier = turn.messages.length; sent = { ...turn, messages: [...turn.messages, ...question.messages.slice(i + 1)] }; }
      }
      sent ??= { ...question, thought: 0 };
      const body = (more: object) => JSON.stringify({ model: model.id, ...more, ...(sent!.system?.length && { system: sent!.system }), ...(sent!.tools?.length && { tools: sent!.tools }), messages: cached(sent!.messages, earlier) });
      let answer: Streamed, told = "";
      /** What the model had said when the room for its answer was over, and the tokens of that. The job's room gets one answer. */
      let said = "", before = 0;
      /** The tokens of the conversation with this answer, by the provider's bill. */
      let total = 0;
      for (let tries = 0; ; ) {
        try {
          let { input, most, read } = await price(sent, body, earlier, tries);
          if (most < leastAnswer(at) && lean && answers === 0) {
            sent = { ...lean, thought: 0 };
            ({ input, most, read } = await price(sent, body, earlier, tries));
          }
          const left = budget - spent, kept: number = sent.kept && sent.kept.effort === at.effort && now() - sent.kept.at < WARM_MS ? sent.kept.tokens : 0;
          const longest = longestTalk(agent, choice, left, kept) - LAST_ROUND.length;
          // Commands that print a whole folder would end the job here. The agent gets as much of it as lets the job go on.
          const { messages } = sent;
          let less: ReturnType<typeof shortened> = null;
          for (let share = 1, times = 0; answers > 0 && input > longest && read > LEAST_READ && times < 4; times++) {
            const free = longest - (input - read);
            // While more than half of its reading is still before it, it gets half of that, and chooses the rest itself.
            share *= Math.max(LEAST_READ, free * (free > longest / 2 ? 0.5 : 0.95)) / read;
            const next: ReturnType<typeof shortened> = shortened(messages, earlier, share);
            if (!next) break;
            less = next;
            sent = { ...sent, messages: less.messages };
            ({ input, most, read } = await price(sent, body, earlier, tries));
          }
          if (less) limits.log?.(`the agent's commands printed ${less.before} characters at once, and the model read ${less.after} of them: the job's money does not pay for more`);
          /** Whether the money pays for an answer after this one, and whether this is the last one. */
          const more = input <= longest, last = answers > 0 && !more;
          const words = last ? LAST_ANSWER : answers === 0 ? "" : growth(input, kept) < stepRoom(choice) ? LAST_ROUND
            : nearlyOver(agent, choice, input, Infinity, lastCall, end - now()) ? NEARLY_OVER : "";
          if (words && words !== told) {
            // Behind the output of its commands. The room does not hear of it, and the conversation goes on from what was sent.
            told = words;
            const asked: Message = sent.messages.at(-1)!;
            sent = { ...sent, messages: [...sent.messages.slice(0, -1), { ...asked, content: [...asked.content, { type: "text", text: words.trimStart() }] }] };
            input += words.length;
            most = Math.min(most, room(input));
          }
          // Nothing comes after the last answer that could finish it. So it gets the most effort whose first answer has this much room.
          if (last) at = laterChoice(at, one => most >= leastAnswer(one) || leastAnswer(one) === leastAnswer({ model }), limits.log);
          if (most < (last ? LAST_ROOM : answers > 0 ? 1 : leastAnswer(at))) {
            limits.log?.(`the next model call reads up to ${input} tokens, and the job has ${(left / TICKS_PER_DOLLAR).toFixed(2)} dollars left`);
            throw new ModelFailure(NO_MONEY);
          }
          const whole = most;
          if (more) most = Math.min(most, roomBeforeLast(agent, choice, input, left, kept));
          const same = { ...thinks, ...works(), ...(last && counts && sent.tools?.length && { tool_choice: { type: "none" } }) };
          answer = await call(body({ max_tokens: most, stream: true, ...same }), input, most, body({ max_tokens: 0, ...same }));
          const output = natural(answer.usage.output_tokens) ? answer.usage.output_tokens : most;
          answers++;
          written += output;
          const count = countedUsage(answer.usage), inCache = [answer.usage.cache_read_input_tokens, answer.usage.cache_creation_input_tokens].filter(natural).reduce((a, b) => a + b, 0);
          sent = { ...sent, kept: { tokens: last || !counts ? 0 : inCache, at: used, effort: at.effort }, billed: undefined };
          total = count ? count.input + inCache + output : 0;
          if (answer.stop !== "max_tokens" || most === whole) break;
          // Cut off by the money that is kept for a last answer: the model goes on from there, and the room hears nothing of it.
          const part = answer.blocks.filter(b => signed(b) || (b.type === "text" && String(b.text).trim()));
          const note: Block = { type: "text", text: answer.blocks.some(b => b.type === "tool_use") ? NOT_RUN : GO_ON }, asked: Message = sent.messages.at(-1)!;
          said += part.flatMap(b => b.type === "text" ? [String(b.text)] : []).join("\n\n");
          before += output;
          earlier = sent.messages.length;
          // An answer of which nothing can go back leaves the question as it was.
          sent = part.length === 0 ? { ...sent, messages: [...sent.messages.slice(0, -1), { ...asked, content: [...asked.content, note] }] }
            : { ...sent, messages: [...sent.messages, { role: "assistant", content: part }, { role: "user", content: [note] }], thought: sent.thought + output,
              billed: total ? { tokens: total, messages: sent.messages.length + 1 } : undefined };
          told = "";
          tries = 0;
        } catch (error) {
          if (!(error instanceof ModelFailure)) throw error;
          if (error.how.unbound && sent.messages.some(m => m.content.some(thinking))) {
            // Its pages say what to do: go on without the thinking, and leave it out from then on.
            sent = { ...sent, messages: withoutThinking(sent.messages), thought: 0, kept: undefined, billed: undefined };
            continue;
          }
          // As long as the provider says. When it says nothing, or keeps saying the same, longer each time.
          const own = Math.min(60_000, 1000 * 2 ** tries) * (0.75 + Math.random() / 4), wait = tries++ < 3 && error.how.after !== undefined ? error.how.after : Math.max(own, error.how.after ?? 0);
          if (!error.how.again || !live() || now() + wait > end - LAST_CALL_MS || room(0) < least()) throw error;
          await delay(wait, undefined, { signal: cutoff }).catch(() => { throw new ModelFailure(null); });
        }
      }
      const stop = answer.stop as Answer["stop"], output = natural(answer.usage.output_tokens) ? answer.usage.output_tokens : 0;
      const kept = answer.blocks.filter(b => stop === "tool_use" ? !(b.type === "text" && b.text === "") : b.type !== "tool_use" && !(b.type === "text" && b.text === ""));
      const content = stop === "refusal" ? [] : kept.filter(b => !thinking(b)).map((b): Block =>
        b.type === "text" ? { type: "text", text: b.text } : { type: "tool_use", id: b.id, name: b.name, input: b.input });
      if (said && stop !== "refusal") content.splice(0, content[0]?.type === "text" ? 1 : 0, { type: "text", text: said + String(content[0]?.type === "text" ? content[0].text : "") });
      if ((stop === "tool_use") !== content.some(b => b.type === "tool_use") || content.some(b => b.type === "tool_use" ? typeof b.id !== "string" || typeof b.name !== "string" || !record(b.input) : typeof b.text !== "string"))
        throw new ModelFailure(`${name}'s answer could not be read`);
      const usage = countedUsage(answer.usage);
      const result: Answer = { content, stop, input: usage ? usage.input + usage.cached + usage.written : 0, output: before + output };
      // Without a block it is over with what it said before its room was.
      const turned = (blocks: readonly Block[]): Sent => blocks.length === 0 ? { ...sent, messages: sent.messages.slice(0, -1) }
        : { ...sent, messages: [...sent.messages, { role: "assistant", content: blocks }], thought: sent.thought + (blocks.some(thinking) ? output : 0),
          billed: total ? { tokens: total, messages: sent.messages.length + 1 } : undefined };
      if (content.some(b => b.type === "tool_use" || String(b.text).trim())) turns.set(after(path.at(-1)!, { role: "assistant", content }), turned(kept));
      // An answer cut off in its thinking: the room sees nothing of it, and the model goes on from what it thought.
      const thought = kept.filter(signed);
      const cut = content.length === 0 && thought.length > 0 && (stop === "max_tokens" || stop === "model_context_window_exceeded");
      latest = { head, last, sent, answer: result, ...(cut && { cut: turned(thought) }) };
      return result;
    },
  };
}
