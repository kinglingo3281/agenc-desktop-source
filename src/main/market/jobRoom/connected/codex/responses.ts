import { randomUUID } from "node:crypto";
import { machine, release, type as osType } from "node:os";
import { startingModels, TICKS_PER_DOLLAR, usedTicks, type PaidModelChoice, type PaidUsage } from "../../../../../shared/paidModels.js";
import { CLAIM_CALLS, CLAIM_TOKENS, connectionOf, holdCall, laterAnswer, laterChoice, NEARLY_OVER, nearlyOver, NEW_CONNECTION_MS, NO_CALL, patiently, silenceMs, waited, type JobSend } from "../../modelCall.js";
import { NEARLY_FULL, nearlyFull } from "../../roomFull.js";
import { jobBearerFilter, type ReflectionLedger } from "../bearer.js";
import { deadlineSignal, monotonicMs } from "../../claimClock.js";
import { providerFetch } from "../upstream.js";
import { CODEX_MODELS, CODEX_RESPONSES, CODEX_ROUTES, injectToken } from "../../../hostLogin/routes.js";
import { chatgptAccountId } from "../../../hostLogin/codex.js";
import type { RoomReply } from "../provider.js";
import { boundedText } from "../../../boundedText.js";
import { AnswerProblem, answerShape, codeWord, CODEX_ROOM_VERSION, completed, fieldPath, GUEST_MODEL, guestStream, inference, isPlanModel, ItemProblem, LIMIT, LITE_HEADER, liteModel, liteRecord, LostAnswer, MODEL, natural, object, planRefusal, REASON_CHARS, ROOM_INSTRUCTIONS, STREAM_LIMIT, streamText, withShape, type PlanModel, type ProviderRequest } from "./wire.js";
export { isPlanModel, MODEL, PLAN_MODELS, type PlanModel } from "./wire.js";

const API = "https://api.openai.com/v1/responses";
/** What goes to the provider also carries what the model thought in this job. */
const REQUEST_LIMIT = 16 * 1024 * 1024;
// A call is priced by the seller's model and effort (paidModels.ts), and by the bytes of the request that this proxy sends:
// one byte of text is one token at most. OpenAI counts a request for free, which is asked where the bytes do not fit into
// what is left. The plan's route counts nothing and takes no limit for an answer. A plan call therefore holds what the job
// can still pay for, and an answer that used more ends the job.
/** The least a plan job's first round can hold: one call of the smallest first request (5 cents). */
// The least a plan call can cost (shared/codexPlanMinimum.ts, which Settings > Market says too).
export { PLAN_MIN_CENTS } from "../../../../../shared/codexPlanMinimum.js";
/** The check before a claim, when the plan's catalog does not list the chosen model, or not at the chosen effort: what is wrong, then what to do. */
export const NO_PLAN_MODEL = "The ChatGPT plan does not offer the model chosen for paid jobs. Choose another model or agent in Settings > Market.";
export const NO_PLAN_EFFORT = "The ChatGPT plan does not offer the chosen model at this effort. Choose another effort in Settings > Market.";
/** What an earlier version said when a plan listed none of the models it could use. A check that kept it may still be shown. */
const NO_PLAN_MODEL_BEFORE = "The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.";
const KEY_UNVERIFIED = "Codex could not verify this key.";
const PLAN_UNVERIFIED = "Codex could not verify access to the plan model.";
/** Every fixed sentence the two checks below end with, since a provider's diagnostics can hold the credential. */
export const CODEX_CHECK_FAILURES: ReadonlySet<string> = new Set([KEY_UNVERIFIED, PLAN_UNVERIFIED, NO_PLAN_MODEL, NO_PLAN_EFFORT, NO_PLAN_MODEL_BEFORE]);
/** The check's sentence for a test request the plan's route did not complete, before why (`upstream reason`). */
export const PLAN_PROBE_FAILED = "The ChatGPT plan did not complete AgenC's test request: ";
/**
 * The shape of every upstream reason this file writes: its own words and figures, the provider's words only in a shape
 * no id or token has (`codeWord`, `fieldPath`, `modelName`), and for an answer it cannot read, its content type and the
 * fixed labels of its events and items (`withShape`). A reason fits in every line it is said in (`REASON_CHARS`).
 */
const UPSTREAM_REASON = new RegExp("^[A-Za-z0-9 '(),:._[\\]/-]{1," + REASON_CHARS + "}$");
/** True for a sentence the room's check may keep for Desktop: a fixed one, or the test request's with a reason of this file's own. */
export function codexCheckFailure(message: string): boolean {
  if (CODEX_CHECK_FAILURES.has(message)) return true;
  return message.startsWith(PLAN_PROBE_FAILED) && message.endsWith(".") &&
    UPSTREAM_REASON.test(message.slice(PLAN_PROBE_FAILED.length, -1));
}
// The catalog carries each model's instructions: the public Codex copy of it (codex-rs/models-manager/models.json,
// 14 models) is 668 KB, so the earlier 256 KiB bound refused every real catalog. Its read gets 15 s, not 5.
const CATALOG_LIMIT = 4 * 1024 * 1024;
const CATALOG_MS = 15_000;
// The check's test request: one tiny plan call through the job's own request, answered within 30 s.
const PROBE_MS = 30_000;
const PROBE_PROMPT = "Reply with the single word: ready";
/** How long a job waits for either check after a 403. */
const REFUSAL_MS = 10_000;
const refuse = (status: number): RoomReply => ({
  status,
  type: "application/json",
  body: '{"error":"The job room refused this request."}',
});

interface Limits {
  /** The seller's model and effort. Without one the agent goes by what it starts with. */
  choice?: PaidModelChoice | undefined;
  /** The plan's model, as the check before the claim found it in the plan's catalog. A plan's job runs only on that one. */
  model?: PlanModel;
  now?: () => number;
  deadline?: number;
  /** How long the provider may say nothing. Else it goes by the effort (`silenceMs`). */
  silenceMs?: number;
  current?: () => boolean;
  log?: (line: string) => void;
  meter?: { reflection?: ReflectionLedger; tokens: number; calls: number; record(tokens: number, calls: number): void };
  recordUsage?: (cost: number | null) => void;
  onLoginRefused?: () => void;
}

/** How one request reaches its provider: the plan's route with its model and session, or the API key's. */
interface Target {
  plan: boolean;
  /** Who answers, in a failure's words. */
  route: string;
  model: string;
  lite: boolean;
  /** One per job (and one per check): Codex's session, thread and request id. */
  session: string;
}
const planTarget = (model: string): Target =>
  ({ plan: true, route: "ChatGPT", model, lite: liteModel(model), session: randomUUID() });
const apiTarget = (model: string): Target => ({ plan: false, route: "OpenAI", model, lite: false, session: randomUUID() });
// The pinned Codex names itself as the room's app (its originator) at Codex's own version, as the app-server does for a
// client: `<originator>/<codex version> (<system>; <machine>) <terminal> (<client>; <client version>)`.
const USER_AGENT = `agenc_desktop/${CODEX_ROOM_VERSION} (${osType()} ${release()}; ${machine()}) unknown (agenc_desktop; 0.1.17)`;

// The room's placeholder becomes the real token only on the harness's official provider routes. A plan's request
// carries what the pinned Codex sends with every request to that route: its version, the model for the route's
// routing, its session ids, and for a Lite model the Lite header. The API key's request is as before.
function upstream(target: Target, path: "" | "/input_tokens", token: string) {
  const url = target.plan ? CODEX_RESPONSES : API + path;
  if (target.plan) {
    const account = chatgptAccountId(token);
    if (path !== "" || !account) throw new Error("The ChatGPT login is not usable.");
    const session = target.session;
    return {url, headers: {...injectToken(CODEX_ROUTES, url, "POST", () => token, {"chatgpt-account-id": account}),
      accept: "text/event-stream", version: CODEX_ROOM_VERSION, "x-codex-routing-hint": "model=" + target.model,
      "session-id": session, "thread-id": session, "x-client-request-id": session, "x-codex-window-id": session + ":0",
      ...(target.lite && {[LITE_HEADER]: "true"}), "user-agent": USER_AGENT}};
  }
  return {url, headers: {authorization:"Bearer " + token, "user-agent": "agenc_desktop/0.1.17"}};
}

/**
 * Why a provider refused a request, for the job's failure line and the room's check: the HTTP status, and the error's
 * type, code and parameter when it names them in a shape no id or token has (`codeWord`, `fieldPath`), as many of them
 * as fit (`REASON_CHARS`). Never its message, the body, the token or any id.
 */
export async function upstreamReason(response: Response, route: string): Promise<string> {
  let type: string | null = null, code: string | null = null, param: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // At most 16 KiB, for at most 3 s: a refusal that keeps its body coming names nothing.
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error()), 3000); });
    const body: unknown = JSON.parse(await Promise.race([boundedText(response, 16 * 1024), late]));
    const error = object(body) && object(body.error) ? body.error : object(body) && object(body.detail) ? body.detail : null;
    if (error) [type, code, param] = [codeWord(error.type), codeWord(error.code), fieldPath(error.param)];
  } catch {
    // An answer that is not JSON, too long or too slow names nothing.
  } finally {
    clearTimeout(timer);
    // A body still being read is let go without waiting on it.
    void response.body?.cancel().catch(() => {});
  }
  const said = (parts: (string | null)[]) => route + " answered " + response.status + (parts[0] ? " " + parts[0] : "") +
    (parts[1] && parts[1] !== parts[0] ? " " + parts[1] : "") + (parts[2] ? " (param: " + parts[2] + ")" : "");
  // The parameter goes first, then the code, then the type, until the line fits.
  for (const parts of [[type, code, param], [type, code, null], [type, null, null]]) if (said(parts).length <= REASON_CHARS) return said(parts);
  return said([null, null, null]);
}

async function postResponses(
  path: "" | "/input_tokens", body: string, token: string, signal: AbortSignal,
  send: JobSend, onRefusal: (status: number) => void | Promise<void>, target: Target, underWay?: (yes: boolean) => void,
) {
  signal.throwIfAborted();
  const { url, headers } = upstream(target, path, token);
  let result: Response;
  try {
    result = await send(url, {
      method: "POST", credentials: "omit", redirect: "error", signal,
      headers: {...headers, "content-type":"application/json", originator:"agenc_desktop"},
      body,
    }, underWay);
  } catch (error) {
    // A request the job stopped is the job's; any other is the network's.
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    throw new (connectionOf(error) === "lost" ? LostAnswer : AnswerProblem)(target.route + " could not be reached");
  }
  if (!result.ok) {
    if (result.status === 401 || result.status === 403) await onRefusal(result.status);
    throw new AnswerProblem(await upstreamReason(result, target.route));
  }
  return result;
}

/** An answer as it came: the text of its stream up to the event that ends it, and its content type. */
interface Answer {
  text: string;
  kind: string | null;
}

// Like the pinned Codex, an answer is read as an event stream whatever its content type says (0.1.23 refused every
// answer that did not say `text/event-stream`, and on mainnet the plan's Lite route said something else: "ChatGPT
// answered 200 with an answer of no kind"). The content type is kept only to say what came when it cannot be read.
async function eventStream(response: Response, target: Target, silence?: number): Promise<Answer> {
  return { text: await streamText(response, STREAM_LIMIT, target.route, silence), kind: response.headers.get("content-type") };
}

/**
 * The room's stream for a completed answer (`guestStream`), or why its items cannot reach the room: what the item is,
 * and when the answer held no item the room could be given, what kind of answer came back (`withShape`).
 */
function roomStream(final: Record<string, unknown>, answer: Answer, target: Target, call: number, usage: object, plan: boolean) {
  try {
    return guestStream(final.output, call, usage, plan, typeof final.end_turn === "boolean" ? final.end_turn : undefined, target.lite);
  } catch (error) {
    if (!(error instanceof ItemProblem)) throw new AnswerProblem(target.route + "'s answer held an answer the room cannot take");
    const line = target.route + "'s answer held " + error.message;
    throw new AnswerProblem(error.empty ? withShape(line, answerShape(answer.text, answer.kind), false) : line);
  }
}

/**
 * What an answer reports it used, in tokens, once it has been checked against the answer itself. The cached part of the
 * input is none when the answer leaves it out, the dearer reading, as Codex reads it.
 */
interface Usage extends PaidUsage {
  readonly thought: number;
}

/**
 * The use an answer reports, checked before it replaces the call's reservation (a refusal keeps the reservation): whole
 * counts that add up, some input (every request sends some), some output for an answer that reported any item (even one
 * it does not pass on: `reported_items`), a cached part
 * within the input and a reasoning part within the output. Codex takes an answer with no `usage`
 * (codex-api/src/sse/responses.rs:113); the room needs it for the allowance, so an answer with none says what kind of
 * answer it was (`withShape`).
 */
function meteredUsage(final: Record<string, unknown>, answer: Answer, target: Target, dearWrites = false): Usage {
  const u = final.usage;
  if (!object(u)) throw new AnswerProblem(withShape(target.route + "'s answer reported no use", answerShape(answer.text, answer.kind)));
  const cached = u.input_tokens_details == null ? { cached_tokens: 0 } : u.input_tokens_details;
  const output = u.output_tokens_details == null ? {} : u.output_tokens_details;
  const items = final.reported_items === true || (Array.isArray(final.output) && final.output.length > 0);
  if (
    !natural(u.input_tokens) || !natural(u.output_tokens) || u.total_tokens !== u.input_tokens + u.output_tokens ||
    u.input_tokens === 0 || (items && u.output_tokens === 0) ||
    !object(cached) || !natural(cached.cached_tokens) || !natural(cached.cache_write_tokens ?? 0) ||
    cached.cached_tokens + ((cached.cache_write_tokens ?? 0) as number) > u.input_tokens ||
    !object(output) || (output.reasoning_tokens != null && (!natural(output.reasoning_tokens) || output.reasoning_tokens > u.output_tokens))
  )
    throw new AnswerProblem(target.route + " reported use the room cannot account for");
  // With a key, where writing into the cache costs more and nobody says how much was written, it was all of it.
  const written = (cached.cache_write_tokens ?? (dearWrites ? u.input_tokens - cached.cached_tokens : 0)) as number;
  return { input: u.input_tokens - cached.cached_tokens - written, cached: cached.cached_tokens, written, output: u.output_tokens,
    thought: (output.reasoning_tokens ?? 0) as number };
}

/** The body the plan's route takes for `data`: a Lite request in the pinned Codex's own field order. */
function planBody(data: ProviderRequest, target: Target): string {
  if (!target.lite) return JSON.stringify({ ...data, store: false, stream: true, include: ["reasoning.encrypted_content"] });
  const { model, input, tool_choice, parallel_tool_calls, reasoning, include, text } = data;
  return JSON.stringify({ model, stream: true, input, tool_choice, parallel_tool_calls, reasoning, store: false, include,
    prompt_cache_key: target.session, text });
}

// A fixed, non-inference count authenticates the selected key, and shows that it may use the chosen model, before the
// wallet signs.
export async function checkCodexKey(token: string, signal: AbortSignal, onRefusal: () => void, send = providerFetch,
  { model, effort }: PaidModelChoice = startingModels["codex-api"]) {
  const cutoff = deadlineSignal(monotonicMs() + 5000, signal);
  try {
    const body = JSON.stringify({ model: model.id, input: "Ready.", ...(effort && { reasoning: { effort } }) });
    const response = await postResponses("/input_tokens", body, token, cutoff, send, onRefusal, apiTarget(model.id));
    const count: unknown = JSON.parse(await boundedText(response, 8192));
    cutoff.throwIfAborted();
    if (object(count) && natural(count.input_tokens) && count.input_tokens <= 1024) return;
  } catch {
    // Provider and parser errors can include the credential.
  }
  throw new Error(KEY_UNVERIFIED);
}

/**
 * The check's test request: one tiny call to the plan's model, built and read exactly as a job's first call (the same
 * request, headers and checks), so a request the route refuses fails the check before any claim. It runs on the
 * seller's own plan, before every claim: about 1.5 KB in and a one-word answer out, a few hundred tokens. So it asks for
 * the model's least effort (the catalog says whether the plan has the chosen one). None of it is any job's money.
 */
async function probePlan(token: string, { model: { id: model, efforts } }: PaidModelChoice, signal: AbortSignal, onRefusal: () => void, send: typeof providerFetch) {
  const target = planTarget(model);
  const data = inference({ model: GUEST_MODEL, stream: true, input: [
    { type: "message", role: "developer", content: [{ type: "input_text", text: ROOM_INSTRUCTIONS }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: PROBE_PROMPT }] },
  ] }, true, model, liteRecord(), efforts.includes("low") ? "low" : efforts[0]);
  const response = await postResponses("", planBody(data, target), token, signal, send, onRefusal, target);
  const answer = await eventStream(response, target);
  const final = completed(answer.text, model, { served: response.headers.get("openai-model"), route: target.route, kind: answer.kind, lite: target.lite });
  if (final.status !== "completed") throw new AnswerProblem(cutShort(final, target));
  meteredUsage(final, answer, target);
  const { items } = roomStream(final, answer, target, 1, {}, true);
  // The test request asks for one word: only an answer that ends the turn with a final message holding some text shows
  // that the route completes a job's request (an empty continuation, a call or a commentary does not).
  const last = items.at(-1);
  if (final.end_turn === false || last?.type !== "message" || last.phase === "commentary" || !last.content.some((part) => part.text.trim()))
    throw new AnswerProblem(withShape(target.route + "'s answer held no final message", answerShape(answer.text, answer.kind), false));
}

function cutShort(final: Record<string, unknown>, target: Target): string {
  const details = object(final.incomplete_details) ? final.incomplete_details : {};
  const reason = codeWord(details.reason);
  return target.route + "'s answer was cut short" + (reason ? " (" + reason + ")" : "");
}

// The registered plan catalog authenticates this bearer without starting inference, and says whether the plan has the
// seller's model at the seller's effort. A test request to that model then proves the route takes the job's request.
export async function checkCodexPlan(token: string, signal: AbortSignal, onRefusal: () => void, send = providerFetch,
  choice: PaidModelChoice = startingModels["codex-plan"]): Promise<PlanModel> {
  const cutoff = deadlineSignal(monotonicMs() + CATALOG_MS, signal);
  let refusal: ReturnType<typeof planRefusal> = "unreadable";
  try {
    cutoff.throwIfAborted();
    const account = chatgptAccountId(token);
    if (!account) throw new Error();
    const response = await send(CODEX_MODELS + "?client_version=" + CODEX_ROOM_VERSION, {method:"GET", redirect:"error", credentials:"omit",
      headers:{...injectToken(CODEX_ROUTES, CODEX_MODELS, "GET", () => token, {"chatgpt-account-id": account}), accept:"application/json"}, signal:cutoff});
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) onRefusal();
      await response.body?.cancel().catch(() => {});
    } else {
      const catalog: unknown = JSON.parse(await boundedText(response, CATALOG_LIMIT));
      cutoff.throwIfAborted();
      if (isPlanModel(choice.model.id)) refusal = planRefusal(catalog, choice);
    }
  } catch { /* The wallet cannot display provider diagnostics. */ }
  if (refusal) throw new Error(refusal === "model" ? NO_PLAN_MODEL : refusal === "effort" ? NO_PLAN_EFFORT : PLAN_UNVERIFIED);
  try {
    await probePlan(token, choice, deadlineSignal(monotonicMs() + PROBE_MS, signal), onRefusal, send);
  } catch (error) {
    // Only this file's own words go on: the status and the provider's identifiers, never its message or body.
    if (error instanceof AnswerProblem && UPSTREAM_REASON.test(error.message)) throw new Error(PLAN_PROBE_FAILED + error.message + ".");
    throw new Error(PLAN_UNVERIFIED);
  }
  return choice.model.id;
}

export function createCodexProxy(
  mode: "codex-api" | "codex-plan",
  token: string,
  payCents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: Limits = {},
) {
  const plan = mode === "codex-plan";
  const choice = limits.choice ?? startingModels[mode];
  // A plan runs the seller's model once its check found it there, or nothing.
  const model: string | null = isPlanModel(choice.model.id) && (!plan || limits.model === choice.model.id) ? choice.model.id : null;
  const target = plan ? planTarget(model ?? "") : apiTarget(model ?? "");
  const lite = target.lite;
  // The model's own items in this job, by the id the room got for each, and the job's turn (`LiteRecord`).
  const record = liteRecord();
  const reflectsBearer = jobBearerFilter(token, limits.meter?.reflection);
  const now = limits.now ?? monotonicMs;
  const cutoff = limits.deadline === undefined ? signal : deadlineSignal(limits.deadline, signal, now);
  const expired = () => cutoff.aborted || limits.current?.() === false || now() >= (limits.deadline ?? Infinity);
  const silence = limits.silenceMs ?? silenceMs(choice);
  const sendCall = patiently(send, limits.deadline ?? Infinity, now, () => !expired(), silence);
  const budget = payCents * (TICKS_PER_DOLLAR / 100);
  /** The effort that the job is at (`laterChoice`). */
  let at = choice;
  let spent = 0,
    lastCall = NO_CALL,
    calls = limits.meter?.calls ?? 0,
    tokens = limits.meter?.tokens ?? 0;
  let refused = false,
    weight = 0,
    handed = 0,
    failed = false,
    busy = false,
    delivered = false;
  // Why the job's model request could not be completed, in this file's words only (`upstreamReason`).
  let problem: string | null = null;
  const note = (reason: string) => { problem ??= reason; };

  /** Whether the provider refuses the login itself, by its own check, which sends nothing of the job. */
  async function refusesLogin(): Promise<boolean> {
    let refuses = false;
    try {
      await (plan ? checkCodexPlan : checkCodexKey)(token, deadlineSignal(now() + REFUSAL_MS, cutoff, now), () => { refuses = true; }, send, choice);
    } catch { /* A check that could not be made says nothing about the login. */ }
    return refuses;
  }

  /** Writes down what the job used so far. While a call is under way (`known` is false) it may have cost anything. */
  function account(known: boolean) {
    limits.meter?.record(known ? tokens : CLAIM_TOKENS, calls);
    limits.recordUsage?.(known ? spent / TICKS_PER_DOLLAR : null);
  }
  async function post(path: "" | "/input_tokens", body: string) {
    if (expired() || Buffer.byteLength(body) > REQUEST_LIMIT) throw new Error();
    return postResponses(path, body, token, cutoff, sendCall, async status => {
      // A refused request never started inference. Keep the attempted call.
      if (path === "") account(true);
      // A 403 can also be about the job's text.
      if (status === 403 && !(await refusesLogin())) return;
      refused = true;
      limits.onLoginRefused?.();
    }, target, path === "" ? underWay => account(!underWay) : undefined);
  }
  /** OpenAI's own count of a request, for free. */
  async function counted(body: string): Promise<number> {
    const count: unknown = JSON.parse(await boundedText(await post("/input_tokens", body), 8192));
    if (!object(count) || !natural(count.input_tokens)) throw new Error();
    return count.input_tokens;
  }
  /** One call to the provider, held, sent and read to its end. `lost`: what became of the one before it. */
  async function call(data: ProviderRequest, lost?: LostAnswer) {
    const asked = JSON.stringify(data), bytes = Buffer.byteLength(asked), left = budget - spent;
    calls++;
    limits.meter?.record(tokens, calls);
    let count: number | undefined;
    const held = (one: PaidModelChoice, tokens = count) => holdCall(mode, one, bytes, left, tokens, lastCall === NO_CALL ? undefined : laterAnswer(one));
    let hold = held(at);
    // When the call before took all the money, the job does not wait for a connection to hear that.
    if (!hold && !plan && (!lost || held(at, 0))) hold = held(at, count = await counted(asked));
    if (!hold && lastCall !== NO_CALL) {
      at = laterChoice(at, one => held(one) !== null, limits.log);
      hold = held(at);
      data = { ...data, reasoning: { ...data.reasoning as object, effort: at.effort } };
    }
    if (!hold) throw lost ?? new AnswerProblem("the next model call does not fit the job's allowance");
    try {
      const response = await post("", plan ? planBody(data, target)
        : JSON.stringify({ ...data, store: false, stream: true, include: ["reasoning.encrypted_content"], max_output_tokens: hold.output, service_tier: "default" }));
      // The ChatGPT route names the model it ran in its own header, which Codex itself reads; the API's answer does.
      const answer = await eventStream(response, target, silence);
      const final = completed(answer.text, data.model,
        { served: plan ? response.headers.get("openai-model") : null, route: target.route, kind: answer.kind, lite });
      return { answer, final, hold, bytes };
    } catch (error) {
      if (error instanceof LostAnswer) {
        // The model may have worked for it to its end: all that the call held is spent.
        spent += hold.ticks;
        tokens += hold.input + hold.output;
        account(true);
      }
      throw error;
    }
  }
  /** The model's answer. A call that lost its connection goes out again while the job has the time and the money for another one. */
  async function ask(data: ProviderRequest, again: () => ProviderRequest) {
    let lost: LostAnswer | undefined;
    for (let tries = 0; ; tries++) {
      try {
        return await call(lost ? again() : data, lost);
      } catch (error) {
        const time = { end: limits.deadline ?? Infinity, now, live: () => !expired(), signal: cutoff };
        if (!(error instanceof LostAnswer) || error === lost || !await waited(time, tries, NEW_CONNECTION_MS)) throw error;
        lost = error;
      }
    }
  }
  return {
    loginRefused: () => refused,
    /**
     * Before each command: what the room's last request weighs, in bytes, and what the commands of the same answer before this one
     * may have added since. The room hands on 8 KB of each output (guest/agent/codex.py), which is more as JSON.
     */
    beforeCommand: () => [weight, 16 * 1024 * handed++] as const,
    costUsd: () => spent / TICKS_PER_DOLLAR,
    finished: () => delivered && !failed && !busy && !expired(),
    /** Why a model request could not be completed, for the job's failure line: fixed words and the provider's identifiers. */
    problem: () => problem,
    async request(v: unknown): Promise<RoomReply> {
      if (!failed && !busy && !expired()) {
        if (calls >= CLAIM_CALLS) note("the job used all the model calls a claim holds");
        else if (tokens >= CLAIM_TOKENS) note("the job used all the tokens a claim holds");
        else if (model === null) note(plan ? "no ChatGPT plan model was checked for the job" : "AgenC does not know the model chosen for the job");
        else if (natural(payCents) && spent >= budget) note("the job used its model allowance");
      }
      if (
        failed ||
        busy ||
        expired() ||
        calls >= CLAIM_CALLS ||
        tokens >= CLAIM_TOKENS ||
        model === null ||
        !natural(payCents) ||
        !Number.isSafeInteger(budget) ||
        spent >= budget ||
        !object(v) ||
        v.method !== "POST" ||
        v.path !== "/v1/responses" ||
        v.host !== "127.0.0.1:18321" ||
        v.authorization !== "Bearer room-placeholder"
      )
        return refuse(403);
      const last = object(v.body) && Array.isArray(v.body.input) ? v.body.input.at(-1) : undefined;
      const ran = object(last) && last.type === "function_call_output" && typeof last.call_id === "string" ? last.call_id : undefined;
      weight = Buffer.byteLength(JSON.stringify(v.body) ?? "");
      handed = 0;
      if (ran !== undefined && nearlyFull(weight)) record.words.set(ran, NEARLY_FULL);
      const write = (): ProviderRequest => {
        const data = inference(v.body, plan, model, record, at.effort);
        if (ran === undefined || !nearlyOver(mode, choice, Buffer.byteLength(JSON.stringify(data)), budget - spent, lastCall, (limits.deadline ?? Infinity) - now())) return data;
        record.words.set(ran, NEARLY_OVER);
        return inference(v.body, plan, model, record, at.effort);
      };
      let data: ProviderRequest;
      try {
        data = write();
      } catch {
        return refuse(403);
      }
      busy = true;
      try {
        const { answer, final, hold, bytes } = await ask(data, write);
        const u = meteredUsage(final, answer, target, !plan && choice.model.rates.write > choice.model.rates.input), used = usedTicks(mode, choice.model, u);
        if (used > hold.ticks) throw new AnswerProblem(target.route + " reported more use than the call held");
        spent += used;
        lastCall = { input: bytes, cost: used };
        const input = u.input + u.cached + u.written;
        tokens += input + u.output;
        account(true);
        if (expired()) throw new Error();
        if (final.status !== "completed") throw new AnswerProblem(cutShort(final, target));
        // The room's Codex keeps its own history short by these numbers, so they are of that history: not of what the model
        // thought, which stays here.
        const seen = Math.min(input, Math.ceil(weight / 4)), said = u.output - u.thought;
        const stream = roomStream(final, answer, target, calls, { input_tokens: seen, output_tokens: said, total_tokens: seen + said }, plan);
        // Tool arguments are JSON strings. Check both the decoded keys and values and the wire form.
        const visible = stream.items.map((item) =>
          item.type === "function_call" ? { ...item, arguments: JSON.parse(item.arguments) } : item,
        );
        if (
          Buffer.byteLength(JSON.stringify(stream.body)) > LIMIT ||
          reflectsBearer([visible, stream.events]) ||
          stream.body.includes(token)
        )
          throw new AnswerProblem(target.route + "'s answer could not be passed to the room");
        if (!stream.items.length) record.pending = record.pending.concat(stream.pending);
        else {
          // The reasoning of earlier answers that held no item goes before the first item the model made since.
          const [first] = stream.upstream;
          if (first && record.pending.length) first[1] = { ...first[1], reasoning: [...record.pending, ...(first[1].reasoning ?? [])] };
          record.pending = [];
          for (const [id, kept] of stream.upstream) record.items.set(id, kept);
        }
        const last = stream.items.at(-1);
        // An answer whose route asks for one more request in the turn (`end_turn` false) is not the job's last.
        delivered = final.end_turn !== false && last?.type === "message" && last.phase !== "commentary" &&
          stream.items.every((item) => item.type === "message");
        return { status: 200, type: "text/event-stream", body: stream.body };
      } catch (error) {
        failed = true;
        if (error instanceof AnswerProblem && UPSTREAM_REASON.test(error.message)) note(error.message);
        return refuse(502);
      } finally {
        busy = false;
      }
    },
  };
}
