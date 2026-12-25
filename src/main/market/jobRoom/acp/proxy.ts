import { randomUUID } from "node:crypto";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { TICKS_PER_DOLLAR, usedTicks, type PaidModelChoice } from "../../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { piReflectionFilter } from "../pi/reflection.js";
import { piApiKey } from "../pi/profiles.js";
import { jobBearerFilter, type ReflectionLedger } from "../connected/bearer.js";
import { deadlineSignal, monotonicMs } from "../claimClock.js";
import type { RoomReply } from "../connected/provider.js";
import { providerFetch } from "../connected/upstream.js";
import { roomPermission } from "../connected/permission.js";
import { upstreamReason } from "../connected/codex/responses.js";
import { CLAIM_CALLS, CLAIM_TOKENS, connectionOf, holdCall, laterAnswer, laterChoice, NEARLY_OVER, nearlyOver, NEW_CONNECTION_MS, NO_CALL, patiently, servedModel, silenceMs, waited } from "../modelCall.js";
import { insteadOf, NEARLY_FULL, nearlyFull, ROOM_REQUEST as LIMIT } from "../roomFull.js";
import { allowsDescription, chatReply, commandArgs, roomChat } from "./chat.js";
import { roomGemini } from "./gemini.js";
import { providerApi, providerName } from "./providerApi.js";
import { messagesRoute, messagesSide } from "./messagesApi.js";
import { ModelFailure } from "../connected/messages.js";
import { readBusinessGrant } from "./businessGrant.js";
import { AGY_BUSINESS_ROUTES, injectToken } from "../../hostLogin/routes.js";
import { decodeHermesCredential, NOTHING_LEARNED, reviewsItself } from "./hermesJob.js";
import { providerRefused, verifyAcpLogin } from "./verification.js";
import { isGoogleAgent, jobChoice, roomProfile, chatPath, gatewayHost, geminiPath, object, count } from "./profiles.js";
import { fingerprint, ModelHistory, MOST_MESSAGES, type ModelAnswer, type RoomRequest } from "./turns.js";

/** What goes to the provider also carries what the model thought in this job. */
const REQUEST_LIMIT = 16 * 1024 * 1024;
/**
 * The programs in the rooms wait only so long for an answer, and they see nothing of it before it is whole. With much effort
 * a model takes longer. So after this time the room gets a command that does nothing, and its agent asks again. OpenCode, Pi
 * and DeepSeek Harness hang up after five minutes. How long the others wait nobody has measured, and some clients of that
 * kind give up after two.
 */
export const patienceMs = (id: ModelRoomAgent): number =>
  id === "grok" || id === "hermes" || isGoogleAgent(id) ? 110_000 : 4 * 60_000;
const deny = (status: number): RoomReply => ({
  status,
  type: "application/json",
  body: '{"error":"The room refused this model request."}',
});
/** Why a request could not be completed, in this file's own words and the provider's fixed ones. */
class Problem extends Error {}
/** The connection was lost with the request under way. */
class Lost extends Problem {}

interface Limits {
  /** The seller's model and effort. Without one the agent goes by what it starts with. */
  choice?: PaidModelChoice | undefined;
  patienceMs?: number;
  /** How long the provider may say nothing. Else it goes by the effort (`silenceMs`). */
  silenceMs?: number;
  deadline?: number;
  now?: () => number;
  current?: () => boolean;
  onLoginRefused?: () => void;
  recordUsage?: (cost: number | null) => void;
  log?: (line: string) => void;
  meter?: {
    previousUsd?: number;
    reflection?: ReflectionLedger;
    tokens: number;
    calls: number;
    record(tokens: number, calls: number): void;
  };
}
export function roomModelProxy(
  id: ModelRoomAgent,
  credential: string,
  cents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: Limits = {},
) {
  if (isPiRoomAgent(id) && !piApiKey(id, credential)) throw new Error("Enter a provider API key.");
  // Hermes: the credential names the provider and model the person's Hermes uses (hermesJob.ts) and holds the key.
  const hermes = id === "hermes" ? decodeHermesCredential(credential) : null;
  if (id === "hermes" && !hermes) throw new Error("Enter the agent credential.");
  const { guest, tool } = roomProfile(id),
    google = isGoogleAgent(id);
  const business = id === "antigravity-business";
  const grant = business ? readBusinessGrant(credential) : null;
  const key = grant?.access ?? hermes?.key ?? credential;
  const choice = jobChoice(id, limits.choice, hermes?.profile);
  const apiAt = (one: PaidModelChoice) => providerApi(id, one, { hermes: hermes?.profile ?? null, ...(grant && { project: grant.project }) });
  /** The effort that the job is at (`laterChoice`), and how the model is asked at it. */
  let at = choice, api = apiAt(at);
  const route = messagesRoute(id, choice, key);
  // Such a model keeps the job's money and its own thinking itself.
  const messages = route && messagesSide(route, tool, allowsDescription(id), cents, signal, send, { ...limits, refusesLogin });
  const provider = providerName(id, hermes?.profile);
  const reflects = (isPiRoomAgent(id) ? piReflectionFilter : jobBearerFilter)(key, limits.meter?.reflection);
  const now = limits.now ?? monotonicMs;
  const grantEnd = grant ? now() + Math.max(0, grant.expires - Date.now()) : Infinity;
  const end = Math.min(limits.deadline ?? Infinity, grantEnd);
  const cutoff = end === Infinity ? signal : deadlineSignal(end, signal, now);
  const live = () =>
    !cutoff.aborted && now() < end && (!business || grant !== null) && limits.current?.() !== false;
  const silence = limits.silenceMs ?? silenceMs(choice), sendCall = patiently(send, end, now, live, silence);
  const session = randomUUID();
  const gemini = roomGemini();
  const history = new ModelHistory();
  let calls = limits.meter?.calls ?? 0,
    tokens = limits.meter?.tokens ?? 0,
    ticks = 0,
    last = NO_CALL;
  let busy = false,
    failed = false,
    refused = false,
    completed = false;
  let problem: string | null = null;
  const answers = new Set<string>();
  let lastAnswer: string | null = null;
  let ticket: { id: string; command: string } | null = null;
  /** The provider's answer to a request of the room that is still on its way. */
  let pending: Promise<ModelAnswer> | null = null;
  type ToolGrant = { ticket: string; command: string; timeoutMs: number };
  let pendingGrant: ToolGrant | undefined, approvedGrant: ToolGrant | undefined;
  const spent = () => messages ? Math.round(messages.costUsd() * TICKS_PER_DOLLAR) : ticks;
  const left = () => cents * (TICKS_PER_DOLLAR / 100) - Math.ceil((limits.meter?.previousUsd ?? 0) * TICKS_PER_DOLLAR) - spent();

  /** Whether the provider refuses the login itself, by its own check, which sends nothing of the job. */
  async function refusesLogin(): Promise<boolean> {
    return await verifyAcpLogin(id, credential, send, { signal: cutoff, current: live }, choice) === "refused";
  }

  /** Writes down what the job used so far. While a call is under way (`known` is false) it may have cost anything. */
  function record(known: boolean) {
    limits.meter?.record(known ? tokens : CLAIM_TOKENS, calls);
    limits.recordUsage?.(known ? ticks / TICKS_PER_DOLLAR : null);
  }

  async function post(url: string, body: string, underWay?: (yes: boolean) => void) {
    if (Buffer.byteLength(body) > REQUEST_LIMIT) throw new Error();
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "AgenC-Desktop/1",
    };
    if (google && !business) headers["x-goog-api-key"] = key;
    else if (business) headers.authorization = injectToken(AGY_BUSINESS_ROUTES, url, "POST", () => key).authorization;
    else headers.authorization = "Bearer " + key;
    if (id === "opencode-go" || id === "pi-opencode-go") headers["x-opencode-session"] = session;
    if (!live()) throw new Error();
    let res: Response;
    try {
      res = await sendCall(url, { method: "POST", headers, body, redirect: "error", credentials: "omit", signal: cutoff }, underWay);
    } catch (error) {
      throw !live() ? error : new (connectionOf(error) === "lost" ? Lost : Problem)(provider + " could not be reached");
    }
    if (await providerRefused(res, google, refusesLogin)) {
      refused = true;
      limits.onLoginRefused?.();
      throw new Error();
    }
    if (!res.ok) throw new Problem(await upstreamReason(res, provider));
    return res;
  }

  /** The model's answer. A call that lost its connection goes out again while the job has the time and the money for another one. */
  async function ask(asked: RoomRequest): Promise<ModelAnswer> {
    let lost: Lost | undefined;
    for (let tries = 0; ; tries++) {
      try {
        return await call(asked, lost);
      } catch (error) {
        if (!(error instanceof Lost) || error === lost || !await waited({ end, now, live, signal: cutoff }, tries, NEW_CONNECTION_MS)) throw error;
        lost = error;
      }
    }
  }

  /** One call to the provider, held, sent and counted. `lost`: what became of the one before it. */
  async function call({ turns, offered }: RoomRequest, lost?: Lost): Promise<ModelAnswer> {
    if (!api) throw new Error();
    let request = api.request(history.write(api, turns), offered);
    let bytes = Buffer.byteLength(JSON.stringify(request));
    const ran = turns.at(-1)?.result;
    if (ran !== undefined && nearlyOver(id, choice, bytes, left(), last, end - now())) {
      history.tell(ran, NEARLY_OVER);
      request = api.request(history.write(api, turns), offered);
      bytes = Buffer.byteLength(JSON.stringify(request));
    }
    calls++;
    limits.meter?.record(tokens, calls);
    let count: number | undefined;
    const held = (one: PaidModelChoice, tokens = count) => holdCall(id, one, bytes, left(), tokens, last === NO_CALL ? undefined : laterAnswer(one));
    let hold = held(at);
    // The bytes are a bound on the safe side. Where the provider counts for free, its count can show that the call still fits.
    // When the one before took all the money, the job does not wait for a connection to hear that.
    if (!hold && api.count && (!lost || held(at, 0))) hold = held(at, count = await api.count(request, post));
    if (!hold && last !== NO_CALL) {
      at = laterChoice(at, one => held(one) !== null, limits.log);
      hold = held(at);
      api = apiAt(at)!;
      request = api.request(history.write(api, turns), offered);
    }
    if (!hold) throw lost ?? new Problem("the next model call does not fit the job's allowance");
    const body = JSON.stringify(api.limited(request, hold.output));
    let answer: ModelAnswer;
    try {
      const response = await post(api.url, body, underWay => record(!underWay));
      answer = await api.read(response, silence).catch(error => {
        throw cutoff.aborted ? error : new (connectionOf(error) === "lost" ? Lost : Problem)(provider + "'s answer could not be read to its end");
      });
    } catch (error) {
      if (error instanceof Lost) {
        // The model may have worked for it to its end: all that the call held is spent.
        ticks += hold.ticks;
        tokens += hold.input + hold.output;
        record(true);
      }
      throw error;
    }
    if (!servedModel(answer.model, choice.model.id)) throw new Problem(provider + "'s answer came from another model");
    const { usage } = answer, used = answer.ticks ?? usedTicks(id, choice.model, usage);
    if (used > hold.ticks) throw new Problem(provider + " reported more use than the call held");
    ticks += used;
    last = { input: bytes, cost: used };
    tokens += usage.input + usage.cached + usage.written + usage.output;
    record(true);
    if (answer.text === null) throw new Problem(provider + "'s answer was cut short or held something the room does not take");
    if (answer.calls.length ? !offered : !answer.text.trim()) throw new Problem(provider + "'s answer held nothing the room can use");
    return answer;
  }

  /** The command goes to the supervisor. The room's agent only gets a ticket that starts it once. */
  function propose(command: string): { grant: ToolGrant; bound: string } {
    const secs = Math.floor(((limits.deadline ?? now() + 120000) - now()) / 1000);
    const vote = roomPermission("Bash", { command }, secs);
    if (vote.behavior !== "allow") throw new Problem("the model asked for a command the room does not run");
    const nonce = randomUUID().replaceAll("-", "");
    return {
      grant: { ticket: nonce, command, timeoutMs: Math.min(google ? 4000 : 600000, vote.updatedInput.timeout) },
      // Hermes asks for a one-time ACP decision on an inline interpreter invocation.
      // Both forms invoke only the pinned ticket reader. The command stays with the supervisor.
      bound: id === "hermes"
        ? `/usr/bin/python3 -I -c '__import__("runpy").run_path("/agent/tool.py",run_name="__main__")' ${nonce}`
        : "/usr/bin/python3 -I /agent/tool.py " + nonce +
          // Pi's room tool drops what a command printed once it ends with an error. So its shell says the error as text.
          (isPiRoomAgent(id) ? ' || echo "Exit code $?"' : ""),
    };
  }

  /** The answer, or null when it takes longer than the room's agent waits. The call to the provider goes on. */
  async function inTime(answer: Promise<ModelAnswer>): Promise<ModelAnswer | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), limits.patienceMs ?? patienceMs(id)); });
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
  }

  /** The kept answer's next command, or its text, as the room's agent reads it. */
  function answerRoom(text: string, commands: boolean, use: { input: number; output: number }, weight: number) {
    if (!commands) return { ...(google ? gemini.reply(text, null, use) : chatReply(guest, tool, text, null, use)), asked: {}, ticket: null, grant: undefined };
    const callId = newCall(), { name, args } = history.hand(callId);
    if (name !== tool) throw new Problem("the model asked for a tool the room does not have");
    let asked: { command: string; description?: string };
    try {
      asked = google ? googleCommand(args) : commandArgs(args, allowsDescription(id));
    } catch {
      throw new Problem("the model asked for a command in a form the room does not take");
    }
    const instead = insteadOf(asked.command, weight);
    return handOut(callId, text, instead === null ? asked : { command: instead }, use);
  }
  const newCall = () => "call_" + randomUUID().replaceAll("-", "");
  function handOut(callId: string, text: string, asked: { command: string; description?: string }, use: { input: number; output: number }) {
    const { grant, bound } = propose(asked.command);
    const command = google ? gemini.command(callId, bound) : bound;
    const reply = google ? gemini.reply(text, { command }, use) : chatReply(guest, tool, text,
      { id: callId, args: { ...asked, command, ...(id === "grok" && !asked.description && { description: "Run the job command." }) } }, use);
    return { ...reply, asked, ticket: { id: callId, command }, grant };
  }

  return {
    takeCommand(callId: string, command: string, timeoutMs: number) {
      // Hermes and Antigravity assign a separate id to the approval.
      // Only the sole outstanding, byte-identical command can use that approval.
      const nativeId =
        id === "hermes"
          ? /^perm-check-[1-9][0-9]{0,8}$/.test(callId)
          : google && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(callId);
      if (!ticket || (ticket.id !== callId && !nativeId) || ticket.command !== command || !pendingGrant || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || !live())
        return false;
      ticket = null;
      approvedGrant = { ...pendingGrant, timeoutMs: Math.min(pendingGrant.timeoutMs, timeoutMs) };
      pendingGrant = undefined;
      return true;
    },
    releaseCommand() {
      const command = approvedGrant;
      approvedGrant = undefined;
      return command;
    },
    matchesAnswer: (text: string) => isPiRoomAgent(id) ? lastAnswer === fingerprint(text) : answers.has(fingerprint(text)),
    finished: () => completed && !busy && !failed && live(),
    loginRefused: () => messages?.loginRefused() ?? refused,
    costUsd: () => spent() / TICKS_PER_DOLLAR,
    /** Why a model request could not be completed, for the job's failure line. */
    problem: () => problem,
    async request(v: unknown): Promise<RoomReply> {
      // An answer that is on its way needs no more money.
      const spentOut = !pending && (left() <= 0 || tokens >= CLAIM_TOKENS || calls >= CLAIM_CALLS);
      if (!count(cents) || !Number.isSafeInteger(left()) || spentOut || !live() || busy || ticket || failed)
        return deny(403);
      const streamPath = geminiPath + ":streamGenerateContent?alt=sse";
      if (
        !object(v) ||
        v.method !== "POST" ||
        v.host !== gatewayHost ||
        !object(v.body) ||
        v.authorization !== (google ? "room-placeholder" : "Bearer room-placeholder") ||
        (google
          ? v.path !== geminiPath + ":generateContent" && v.path !== streamPath
          : v.path !== chatPath)
      )
        return deny(403);
      const weight = Buffer.byteLength(JSON.stringify(v.body));
      if (weight > LIMIT) return deny(403);
      let asked: RoomRequest;
      try {
        asked = google ? gemini.read(v.body) : roomChat(id, v.body, guest, tool);
      } catch {
        return deny(403);
      }
      // The answer is out. What Hermes asks for now is not part of the job, and nobody pays for it.
      if (id === "hermes" && completed && reviewsItself(asked.turns)) {
        const { value, stream } = chatReply(guest, tool, NOTHING_LEARNED, null, { input: Math.ceil(weight / 4), output: 4 });
        return v.body.stream === true ? { status: 200, type: "text/event-stream", body: stream }
          : { status: 200, type: "application/json", body: JSON.stringify(value) };
      }
      const ran = asked.turns.at(-1)?.result, turns = asked.turns.length;
      if (ran !== undefined && (nearlyFull(weight) || turns > MOST_MESSAGES - 64)) history.tell(ran, NEARLY_FULL);
      busy = true;
      try {
        // A model can ask for several commands at once. The room runs one after another, and the model hears of all of them.
        let answer: ModelAnswer | null = null;
        if (pending || !history.more(asked.turns)) {
          if (!pending) {
            pending = messages ? messages.ask(history, asked) : ask(asked);
            // It can fail while the room runs the command that passes its time. The room's next request hears of it.
            pending.catch(() => {});
          }
          answer = asked.offered ? await inTime(pending) : await pending;
          if (answer) {
            pending = null;
            history.keep(answer);
          }
        }
        const text = answer?.text ?? "";
        // The room's agent keeps its own history short by these numbers, so they are of that history: not of what the model
        // thought, which stays here.
        const use = {
          input: Math.min(Math.ceil(weight / 4), answer ? answer.usage.input + answer.usage.cached + answer.usage.written : Infinity),
          output: answer ? answer.usage.output - answer.usage.thought : 0,
        };
        const reply = pending ? handOut(history.wait(newCall()), "", { command: "true" }, use) : answerRoom(text, !answer || answer.calls.length > 0, use, turns > MOST_MESSAGES - 32 ? Infinity : weight);
        const stream = google ? v.path === streamPath : v.body.stream === true;
        const body = stream ? reply.stream : JSON.stringify(reply.value);
        if (
          !live() ||
          Buffer.byteLength(body) > LIMIT ||
          body.includes(key) ||
          reflects({
            reply: { value: reply.value, argumentsToCheck: reply.asked },
            ...(reply.grant && { command: reply.grant.command }),
            ...(stream && {
              frames: body
                .split("\n")
                .filter((line) => line.startsWith("data: {"))
                .map((line) => JSON.parse(line.slice(6))),
            }),
          }, [text, ...reply.numbers, ...Object.values(reply.asked), ...(reply.grant ? [reply.grant.command] : [])])
        )
          throw new Problem(provider + "'s answer could not be passed to the room");
        if (reply.ticket) {
          ticket = reply.ticket;
          pendingGrant = reply.grant;
        }
        completed = !reply.ticket;
        lastAnswer = completed ? fingerprint(text) : null;
        if (lastAnswer) answers.add(lastAnswer);
        return { status: 200, type: stream ? "text/event-stream" : "application/json", body };
      } catch (error) {
        failed = true;
        if (error instanceof Problem) problem = error.message;
        if (error instanceof ModelFailure) problem = error.why;
        return deny(502);
      } finally {
        busy = false;
      }
    },
  };
}

/** Google's only argument is the command line. */
function googleCommand(args: unknown): { command: string } {
  if (!object(args) || Object.keys(args).length !== 1 || typeof args.CommandLine !== "string") throw new Error();
  return { command: args.CommandLine };
}

export { roomModelProxy as acpProxy };
