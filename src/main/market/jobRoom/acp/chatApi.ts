// A provider that speaks Chat Completions: xAI, DeepSeek, Nous Portal, and OpenCode for most of its models.
import type { PaidModelChoice } from "../../../../shared/paidModels.js";
import { eventData } from "../connected/eventStream.js";
import { readReply } from "../connected/provider.js";
import { LostConnection } from "../modelCall.js";
import { count, object } from "./profiles.js";
import type { ModelAnswer, ProviderApi } from "./turns.js";

export type ChatProvider = "xai" | "deepseek" | "opencode" | "nous";
/** More than any answer weighs with its reasoning. */
const ANSWER_BYTES = 32 * 1024 * 1024;

function bad(): never {
  throw new Error("Unsupported provider answer.");
}

/** How much the model is to think, as each provider wants it said. */
function thinking(provider: ChatProvider, { effort }: PaidModelChoice): object {
  // DeepSeek thinks unless it is told not to. The others go by the effort alone, and "none" is one of theirs.
  if (provider === "deepseek") return effort === "none" ? { thinking: { type: "disabled" } } : { thinking: { type: "enabled" }, reasoning_effort: effort };
  return effort === undefined ? {} : { reasoning_effort: effort };
}

export function chatApi(provider: ChatProvider, url: string, tool: string, description: boolean, choice: PaidModelChoice): ProviderApi {
  return {
    url,
    text: (role, text) => ({ role, content: text }),
    call: (id, args, text) => ({ role: "assistant", content: text, tool_calls: [{ id, type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] }),
    result: (id, text) => ({ role: "tool", tool_call_id: id, content: text }),
    request: (messages, offered) => ({
      model: choice.model.id,
      messages,
      ...(offered && { tools: [{ type: "function", function: {
        name: tool,
        description: "Run one foreground shell command inside the job room.",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, ...(description && { description: { type: "string" } }) },
          required: ["command"],
          additionalProperties: false,
        },
      } }] }),
      stream: true,
      stream_options: { include_usage: true },
      ...thinking(provider, choice),
    }),
    limited: (request, output) => ({ ...request, ...(provider === "xai" ? { max_completion_tokens: output } : { max_tokens: output }) }),
    read: async (response, silenceMs) => chatAnswer(provider, choice, /^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")
      ? await joined(response, silenceMs) : await readReply(response, ANSWER_BYTES)),
  };
}

/** The pieces of a streamed answer as the one object that an answer asked for whole is. */
async function joined(response: Response, silenceMs?: number): Promise<Record<string, unknown>> {
  if (!response.ok) { await response.body?.cancel(); return bad(); }
  const message: Record<string, unknown> = { role: "assistant", content: "" };
  const calls: { id?: unknown; type: string; function: { name?: unknown; arguments: string } }[] = [];
  let model: unknown, finish_reason: unknown = null, usage: unknown, size = 0, done = false;
  for await (const data of eventData(response, silenceMs)) {
    if (data.trim() === "[DONE]") { done = true; break; }
    const chunk: unknown = JSON.parse(data);
    if (!object(chunk) || chunk.error != null) return bad();
    // A piece from another model would be another model's answer.
    if (chunk.model != null && chunk.model !== "") {
      if (model !== undefined && model !== chunk.model) return bad();
      model = chunk.model;
    }
    if (object(chunk.usage)) usage = chunk.usage;
    if (chunk.choices == null) continue;
    if (!Array.isArray(chunk.choices) || chunk.choices.length > 1) return bad();
    const [choice] = chunk.choices;
    if (choice === undefined) continue;
    if (!object(choice) || (choice.index ?? 0) !== 0) return bad();
    if (choice.finish_reason != null) finish_reason = choice.finish_reason;
    const delta = choice.delta;
    if (!object(delta)) continue;
    for (const field of ["content", "reasoning_content"] as const) {
      const piece = delta[field];
      if (typeof piece !== "string") continue;
      message[field] = ((message[field] as string | undefined) ?? "") + piece;
      size += piece.length;
    }
    if (Array.isArray(delta.tool_calls)) for (const [position, piece] of delta.tool_calls.entries()) {
      const index = object(piece) ? piece.index ?? position : -1;
      if (!object(piece) || !count(index) || index > calls.length || index > 63) return bad();
      const call = (calls[index] ??= { type: "function", function: { arguments: "" } });
      const f = object(piece.function) ? piece.function : {};
      if (piece.id) call.id = piece.id;
      if (f.name) call.function.name = f.name;
      if (typeof f.arguments === "string") { call.function.arguments += f.arguments; size += f.arguments.length; }
    }
    if (size > ANSWER_BYTES) return bad();
  }
  // Not every provider says that it is done. But the end of the answer and its use have to be there.
  if (!done && (finish_reason === null || usage === undefined)) throw new LostConnection("The answer ended in the middle.");
  return { model, usage, choices: [{ message: { ...message, ...(calls.length > 0 && { tool_calls: calls }) }, finish_reason }] };
}

function chatAnswer(provider: ChatProvider, { model }: PaidModelChoice, r: Record<string, unknown>): ModelAnswer {
  const u = r.usage;
  if (!object(u)) return bad();
  const input = u.prompt_tokens ?? (provider === "xai" ? u.input_tokens : undefined);
  const completion = u.completion_tokens ?? (provider === "xai" ? u.output_tokens : undefined);
  if (!count(input) || !count(completion) || !count(u.total_tokens)) return bad();
  if ((u.input_tokens !== undefined && u.input_tokens !== input) || (u.output_tokens !== undefined && u.output_tokens !== completion))
    return bad();
  const thought = object(u.completion_tokens_details) ? (u.completion_tokens_details.reasoning_tokens ?? 0) : 0;
  if (!count(thought)) return bad();
  // Some count the thinking beside the answer. Only a total that the provider's own numbers explain is taken.
  if (u.total_tokens !== input + completion && u.total_tokens !== input + completion + thought) return bad();
  const output = u.total_tokens - input;
  if (thought > output) return bad();
  const detail = object(u.prompt_tokens_details) ? u.prompt_tokens_details : {};
  const cached = detail.cached_tokens ?? (provider === "deepseek" ? u.prompt_cache_hit_tokens : undefined) ?? 0;
  if (!count(cached) || cached > input) return bad();
  if (provider === "deepseek" && ((u.prompt_cache_hit_tokens !== undefined && u.prompt_cache_hit_tokens !== cached) ||
      (u.prompt_cache_miss_tokens !== undefined && u.prompt_cache_miss_tokens !== input - cached))) return bad();
  // Where writing into the cache costs more and nobody says how much was written, it was all of it.
  const written = detail.cache_write_tokens ?? (model.rates.write > model.rates.input ? input - cached : 0);
  if (!count(written) || cached + written > input) return bad();
  const ticks = provider === "xai" ? u.cost_in_usd_ticks : undefined;
  if (ticks !== undefined && !count(ticks)) return bad();
  const c = Array.isArray(r.choices) && r.choices.length === 1 ? r.choices[0] : null;
  const m = object(c) && object(c.message) && c.message.role === "assistant" ? c.message : null;
  const calls = (Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((t, i) => {
    const f = object(t) && object(t.function) && (t.type ?? "function") === "function" ? t.function : {};
    return { id: object(t) && typeof t.id === "string" && t.id !== "" && t.id.length <= 256 ? t.id : "call_" + i, name: f.name, args: f.arguments };
  });
  const whole = object(c) && m !== null && (calls.length ? c.finish_reason === "tool_calls" : c.finish_reason === "stop") &&
    (m.content == null || typeof m.content === "string");
  const text = whole ? ((m.content as string | null | undefined) ?? "") : null;
  // DeepSeek refuses the next request without it, and OpenCode's lists name this field for its models. xAI has none here.
  const reasoning = (provider === "deepseek" || provider === "opencode") && typeof m?.reasoning_content === "string" ? { reasoning_content: m.reasoning_content } : {};
  return {
    model: r.model,
    usage: { input: input - cached - written, cached, written, output, thought },
    ...(ticks !== undefined && { ticks }),
    text,
    calls,
    said: handed => [{ role: "assistant", content: text ?? "", ...reasoning,
      ...(handed > 0 && { tool_calls: calls.slice(0, handed).map(({ id, name, args }) => ({ id, type: "function", function: { name, arguments: args } })) }) }],
  };
}
