import { startingModels, type PaidModel, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { monotonicMs, deadlineSignal } from "../claimClock.js";
import { jobBearerFilter } from "./bearer.js";
import { LARGE_SLOT, MODEL_SLOT } from "./channel.js";
import { messagesModel, ModelFailure, PromptTooLong, type Block, type Message, type MessagesRoute, type ProxyLimits, type Question } from "./messages.js";
import { providerFetch } from "./upstream.js";

/** The name that the Claude Code in the room's image asks for. The host takes it and sends the model that the seller chose. */
export const MODEL = "claude-haiku-4-5-20251001";
export const PLACEHOLDER = "room-placeholder";
const API = "https://api.anthropic.com/v1/messages";
/** The longest request that the gateway of a room passes on: up to image version 5, and from version 6 on, where the host names it. */
const LIMIT = 512 * 1024;
export const LARGE_REQUEST = 6 * 1024 * 1024;
/** What one more turn can add to a request: an answer and the output of a few commands, 30,000 characters each. */
const NEXT_TURN = 128 * 1024;
/** The longest text of a job that a room up to version 5 can work on. */
export const SMALL_ROOM_TEXT = LIMIT - NEXT_TURN - 32 * 1024;
const ROOM_WORDS = "Use Bash inside the job room. Put delivery files in /work/outbox.";
const bashTool = {
  name: "Bash",
  description: "Run one foreground shell command in the job room.",
  input_schema: {
    type: "object",
    properties: {
      command: { type: "string" },
      description: { type: "string" },
      timeout: { type: "number" },
    },
    required: ["command"],
    additionalProperties: false,
  },
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const keys = (v: Record<string, unknown>, names: string[]) => Object.keys(v).every((k) => names.includes(k));

function block(v: unknown, history = false): boolean {
  if (!record(v)) return false;
  if (
    v.cache_control !== undefined &&
    !(
      record(v.cache_control) &&
      v.cache_control.type === "ephemeral" &&
      keys(v.cache_control, ["type", "ttl"]) &&
      [undefined, "5m", "1h"].includes(v.cache_control.ttl as string)
    )
  )
    return false;
  if (v.type === "text") return typeof v.text === "string" && keys(v, ["type", "text", "cache_control"]);
  if (!history) return false;
  if (v.type === "tool_use")
    return (
      v.name === "Bash" &&
      typeof v.id === "string" &&
      record(v.input) &&
      keys(v, ["type", "name", "id", "input", "cache_control"])
    );
  return (
    v.type === "tool_result" &&
    typeof v.tool_use_id === "string" &&
    keys(v, ["type", "tool_use_id", "content", "is_error", "cache_control"]) &&
    (typeof v.content === "string" || (Array.isArray(v.content) && v.content.every((b) => block(b))))
  );
}
function messageBody(v: unknown, named: readonly string[]): v is Record<string, unknown> & { messages: { role: Message["role"]; content: unknown }[] } {
  if (
    !record(v) ||
    !named.includes(v.model as string) ||
    !integer(v.max_tokens) ||
    !v.max_tokens ||
    !keys(v, [
      "model",
      "messages",
      "max_tokens",
      "system",
      "tools",
      "stream",
      "temperature",
      "metadata",
      "tool_choice",
      "thinking",
      "context_management",
      "output_config",
    ])
  )
    return false;
  if (
    !Array.isArray(v.messages) ||
    !v.messages.length ||
    !v.messages.every(
      (m) =>
        record(m) &&
        keys(m, ["role", "content"]) &&
        // For a newer model Claude Code puts its own reminders into system messages between the others.
        ["assistant", "user", "system"].includes(m.role as string) &&
        (typeof m.content === "string" ||
          (Array.isArray(m.content) && m.content.every((b) => block(b, m.role !== "system")))),
    )
  )
    return false;
  if (
    v.system !== undefined &&
    typeof v.system !== "string" &&
    !(Array.isArray(v.system) && v.system.every((b) => block(b)))
  )
    return false;
  return (
    v.tools === undefined ||
    (Array.isArray(v.tools) &&
      v.tools.every(
        (t) =>
          record(t) &&
          t.name === "Bash" &&
          !t.type &&
          record(t.input_schema) &&
          keys(t, ["name", "description", "input_schema", "cache_control", "strict"]),
      ))
  );
}

export interface RoomReply {
  status: number;
  body: string;
  type: string;
}
const refused = (status: number): RoomReply => ({
  status,
  body: '{"error":"The job room refused this request."}',
  type: "application/json",
});

export async function readReply(r: Response, maxBytes = LIMIT): Promise<Record<string, unknown>> {
  if (!r.ok || !r.body) {
    await r.body?.cancel();
    throw new Error();
  }
  const reader = r.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > maxBytes) throw new Error();
      chunks.push(Buffer.from(next.value));
    }
    const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!record(v)) throw new Error();
    return v;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function streamMessage(message: Record<string, unknown>, blocks: readonly Block[], reflects: (fields:object, providerFields?:object)=>boolean): string {
  const frames: string[] = [];
  const visible: object[] = [];
  const add = (type: string, data: Record<string, unknown>) => {
    const event = {type,...data};
    visible.push({event:type,data:event});
    frames.push("event: " + type + "\ndata: " + JSON.stringify(event) + "\n\n");
  };
  add("message_start", {
    message: {
      ...message,
      content: [],
      stop_reason: null,
      usage: { ...(message.usage as object), output_tokens: 0 },
    },
  });
  for (const [index, b] of blocks.entries()) {
    const tool = b.type === "tool_use";
    add("content_block_start", {
      index,
      content_block: tool ? { ...b, input: {} } : { type: "text", text: "" },
    });
    add("content_block_delta", {
      index,
      delta: tool
        ? { type: "input_json_delta", partial_json: JSON.stringify(b.input) }
        : { type: "text_delta", text: b.text },
    });
    add("content_block_stop", { index });
  }
  add("message_delta", {
    delta: { stop_reason: message.stop_reason, stop_sequence: null },
    usage: message.usage,
  });
  add("message_stop", {});
  if (reflects(visible, [])) throw new Error();
  return frames.join("");
}

/**
 * Claude's own Messages route with the seller's Claude Code login. Claude Code 2.1.328 puts its own name into every request
 * with a login, token counts too, for each model but the Haikus. Haiku 4.5 is asked as it always was here.
 */
const claudeRoute = (token: string, choice: PaidModelChoice): MessagesRoute => ({
  agent: "claude-code", choice, name: "Claude", url: API, counts: true,
  headers: { authorization: "Bearer " + token, "anthropic-version": "2023-06-01",
    "anthropic-beta": (choice.model.id === MODEL ? "" : "claude-code-20250219,") + "oauth-2025-04-20" },
});

/**
 * Check the job's bearer and the chosen model with one free token count. Never send the job or request a completion.
 * `no-model`: the login works, and this model is not for it.
 */
export async function checkClaudeLogin(token: string, signal: AbortSignal, send = providerFetch, choice: PaidModelChoice = startingModels["claude-code"]): Promise<"ok" | "refused" | "unverified" | "no-model"> {
  const cutoff = deadlineSignal(monotonicMs() + 5000, signal);
  const count = async (model: string): Promise<number> => {
    cutoff.throwIfAborted();
    const response = await send(API + "/count_tokens", { method: "POST", redirect: "error", signal: cutoff, credentials: "omit",
      headers: { "content-type": "application/json", ...claudeRoute(token, choice).headers }, body: JSON.stringify({ model, messages: [{ role: "user", content: "Ready." }] }) });
    if (!response.ok) await response.body?.cancel();
    else if (!integer((await readReply(response, 8192)).input_tokens)) return 0;
    cutoff.throwIfAborted();
    return response.status;
  };
  try {
    const status = await count(choice.model.id);
    if (status === 200) return "ok";
    // The provider answers 404, 403 or 400 for a model that an account does not have. The model every login has tells it from a login that no longer works.
    if ([400, 403, 404].includes(status) && choice.model.id !== MODEL && await count(MODEL) === 200) return "no-model";
    return status === 401 || status === 403 ? "refused" : "unverified";
  } catch { /* Only the outcome leaves this check. */ }
  return "unverified";
}

/** In the provider's words, because Claude Code shortens its history when it reads them. */
const tooLong = (error: PromptTooLong): RoomReply =>
  ({ status: 400, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: error.message } }), type: "application/json" });

/** The blocks of a message without the room's marks for the cache, and without empty text, which the provider refuses. */
const blocks = (content: unknown): Block[] => (typeof content === "string" ? [{ type: "text", text: content }] : content as Block[])
  .map(({ cache_control: _mark, ...b }): Block => ({ ...b, type: b.type, ...(Array.isArray(b.content) && { content: blocks(b.content) }) }))
  .filter(b => b.type !== "text" || b.text !== "");

/** Claude Code tells the model its name as the image knows it. The model that answers is told its own. */
function named(messages: readonly Message[], model: PaidModel, prompt: string | undefined): readonly Message[] {
  if (model.id === MODEL) return messages;
  const text = (words: string): string => words
    .replace(/named Haiku 4\.5\. The exact model ID is claude-haiku-4-5-20251001\.(?: Assistant knowledge cutoff is [^.<]{1,40}\.)?/, `named ${model.name}. The exact model ID is ${model.id}.`)
    .replaceAll("Claude Haiku 4.5", model.name);
  return messages.map(m => m.role !== "user" ? m : { ...m, content: m.content.map(b =>
    typeof b.text === "string" && b.text.startsWith("<system-reminder>") && b.text !== prompt ? { ...b, text: text(b.text) } : b) });
}

export function createProviderProxy(
  token: string,
  payCents: number,
  signal: AbortSignal,
  send = providerFetch,
  limits: ProxyLimits & { readonly firstPrompt?: string; /** The room's image takes long requests and answers, and names the chosen model. */ readonly large?: boolean; readonly log?: (line: string) => void } = {},
) {
  const choice = limits.choice ?? startingModels["claude-code"];
  const longest = limits.large ? LARGE_REQUEST : LIMIT, slot = limits.large ? LARGE_SLOT : MODEL_SLOT;
  const claude = messagesModel(claudeRoute(token, choice), payCents, signal, send,
    { ...limits, refusesLogin: async () => await checkClaudeLogin(token, signal, send, choice) === "refused" });
  // A streamed answer is looked at twice: as a message, and as its events.
  const reflectsBearer = jobBearerFilter(token, limits.meter?.reflection, 128);
  let busy = false,
    failed = false,
    shortened = false,
    answers = 0;
  let problem: string | null = null;
  return {
    loginRefused: claude.loginRefused,
    costUsd: claude.costUsd,
    finished: () => claude.answered() && !failed && !busy && claude.live(),
    /** Why no answer came, for the job's failure line. */
    problem: () => problem ?? (claude.declined() ? "Claude declined this job" : null),
    async request(v: unknown): Promise<RoomReply> {
      if (failed || busy || !claude.live() || !claude.funded()) return refused(403);
      if (
        !record(v) ||
        v.method !== "POST" ||
        v.host !== "127.0.0.1:18321" ||
        (v.path !== "/v1/messages" && v.path !== "/v1/messages?beta=true") ||
        v.authorization !== "Bearer " + PLACEHOLDER ||
        !messageBody(v.body, limits.large ? [choice.model.id] : [MODEL])
      )
        return refused(403);
      const body = v.body, bytes = Buffer.byteLength(JSON.stringify(body));
      if (bytes > longest) return refused(403);
      if (!limits.large) {
        // The gateway of this room stops a longer request before it comes here, and the job with it. Told in time that it
        // is too long, Claude Code asks for a summary, with nearly all of its history once more, and goes on from that.
        const near = bytes > LIMIT - NEXT_TURN && body.messages.length > 1;
        if (near && !shortened) {
          shortened = true;
          limits.log?.("Claude Code's history was shortened: the room on this computer carries 512 KB at once");
          return tooLong(new PromptTooLong(Math.ceil(bytes / 3), Math.floor((LIMIT - NEXT_TURN) / 3)));
        }
        if (!near) shortened = false;
      }
      busy = true;
      try {
        const question: Question = {
          ...(body.system !== undefined && { system: blocks(body.system) }),
          ...(Array.isArray(body.tools) && body.tools.length > 0 && { tools: [bashTool] }),
          messages: named(body.messages.map(m => ({ role: m.role, content: blocks(m.content) })), choice.model, limits.firstPrompt),
        };
        // The wallet priced the first call with `roomBytes`. If a job pays for no more and Claude Code's own words are longer,
        // the job's text and the room's tool go out with the lines that name the program.
        const lean: Question | undefined = limits.firstPrompt === undefined ? undefined : {
          system: [...(question.system ?? []).filter(b => String(b.text).length <= 256), { type: "text", text: ROOM_WORDS }],
          tools: [bashTool],
          messages: [{ role: "user", content: [{ type: "text", text: limits.firstPrompt }] }],
        };
        const answer = await claude.ask(question, lean);
        // Only the fields the agent consumes cross the room boundary.
        const bashFields = new Set(["command","description","timeout","run_in_background","dangerouslyDisableSandbox"]);
        if (answer.content.some(b => b.type === "tool_use" && (b.name !== "Bash" || Object.keys(b.input as object).some(k => !bashFields.has(k)))))
          throw new ModelFailure("Claude called a tool that the job room does not have");
        const message = {
          id: "msg_room_" + ++answers,
          type: "message",
          role: "assistant",
          model: body.model,
          content: answer.content,
          stop_reason: answer.stop,
          stop_sequence: null,
          usage: { input_tokens: answer.input, output_tokens: answer.output },
        };
        const json = JSON.stringify(message);
        if (json.includes(token) || reflectsBearer(message, [answer.input, answer.output, ...answer.content.map(b => b.type === "text" ? b.text : [b.id, ...Object.values(b.input ?? {})])])) throw new Error();
        const reply: RoomReply = body.stream === true
          ? { status: 200, body: streamMessage(message, answer.content, reflectsBearer), type: "text/event-stream" }
          : { status: 200, body: json, type: "application/json" };
        if (Buffer.byteLength(JSON.stringify(reply)) > slot) throw new ModelFailure("the answer is longer than the job room takes at once");
        return reply;
      } catch (error) {
        if (error instanceof PromptTooLong) return tooLong(error);
        failed = true;
        if (error instanceof ModelFailure) problem = error.why;
        return refused(502);
      } finally {
        busy = false;
      }
    },
  };
}
