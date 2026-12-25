// OpenAI's Responses API, with an OpenAI key or through OpenCode. No server-side tools, no earlier response and no remote
// files: what goes back to the model is what this host kept of its answers.
import type { PaidModel, PaidModelChoice } from "../../../../shared/paidModels.js";
import { eventData } from "../connected/eventStream.js";
import { readReply } from "../connected/provider.js";
import { LostConnection } from "../modelCall.js";
import { count, object } from "./profiles.js";
import type { ModelAnswer, ProviderApi } from "./turns.js";

const ANSWER_BYTES = 32 * 1024 * 1024;
function bad(): never {
  throw new Error("Unsupported provider answer.");
}

export function responsesApi(url: string, openai: boolean, tool: string, description: boolean, { model, effort }: PaidModelChoice): ProviderApi {
  return {
    url,
    text: (role, text) => ({ role, content: text }),
    call: (id, args) => ({ type: "function_call", call_id: id, name: tool, arguments: JSON.stringify(args) }),
    result: (id, text) => ({ type: "function_call_output", call_id: id, output: text }),
    request: (input, offered) => ({
      model: model.id,
      input,
      ...(offered && { tools: [{ type: "function", name: tool, description: "Run one foreground shell command inside the job room.",
        parameters: {
          type: "object",
          properties: { command: { type: "string" }, ...(description && { description: { type: "string" } }) },
          required: ["command"],
          additionalProperties: false,
        } }] }),
      ...(effort && { reasoning: { effort } }),
    }),
    limited: (request, output) => ({ ...request, store: false, stream: true, include: ["reasoning.encrypted_content"],
      ...(openai && { service_tier: "default" }), max_output_tokens: output, parallel_tool_calls: false }),
    // OpenAI counts the exact request for free. OpenCode has no such address.
    ...(openai && { count: async (request, post) => {
      const counted = await readReply(await post(url + "/input_tokens", JSON.stringify(request)));
      return counted.object === "response.input_tokens" && count(counted.input_tokens) ? counted.input_tokens : bad();
    } }),
    async read(response, silenceMs) {
      if (!/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")) return responsesAnswer(await readReply(response, ANSWER_BYTES), model);
      if (!response.ok) { await response.body?.cancel(); return bad(); }
      for await (const data of eventData(response, silenceMs)) {
        // The event that ends an answer has the whole of it.
        if (!/"type"\s*:\s*"(?:response\.(?:completed|incomplete|failed)|error)"/.test(data)) continue;
        const event: unknown = JSON.parse(data);
        if (!object(event)) return bad();
        if (event.type === "error" || event.type === "response.failed") return bad();
        if ((event.type === "response.completed" || event.type === "response.incomplete") && object(event.response)) return responsesAnswer(event.response, model);
      }
      throw new LostConnection("The answer ended in the middle.");
    },
  };
}

function responsesAnswer(r: Record<string, unknown>, { rates }: PaidModel): ModelAnswer {
  const u = r.usage;
  if (!object(u) || !count(u.input_tokens) || !count(u.output_tokens) || u.total_tokens !== u.input_tokens + u.output_tokens) return bad();
  const detail = object(u.input_tokens_details) ? u.input_tokens_details : {};
  const cached = detail.cached_tokens ?? 0;
  if (!count(cached) || cached > u.input_tokens) return bad();
  // Where writing into the cache costs more and nobody says how much was written, it was all of it.
  const written = detail.cache_write_tokens ?? (rates.write > rates.input ? u.input_tokens - cached : 0);
  const thought = (object(u.output_tokens_details) ? u.output_tokens_details.reasoning_tokens : undefined) ?? 0;
  if (!count(written) || cached + written > u.input_tokens || !count(thought) || thought > u.output_tokens) return bad();
  const output = r.output;
  let text: string | null = r.status === "completed" && Array.isArray(output) ? "" : null;
  const calls: { id: string; name: unknown; args: unknown }[] = [];
  if (text !== null) for (const item of output as unknown[]) {
    if (!object(item) || (item.status != null && item.status !== "completed")) text = null;
    else if (item.type === "function_call" && typeof item.call_id === "string") calls.push({ id: item.call_id, name: item.name, args: item.arguments });
    else if (item.type === "message" && item.role === "assistant" && Array.isArray(item.content) &&
        item.content.every(part => object(part) && part.type === "output_text" && typeof part.text === "string"))
      text += item.content.map(part => part.text).join("");
    else if (item.type !== "reasoning") text = null;
    if (text === null) break;
  }
  return {
    model: r.model,
    usage: { input: u.input_tokens - cached - written, cached, written, output: u.output_tokens, thought },
    text,
    calls,
    said: handed => {
      let calls = 0;
      return (output as object[]).filter(item => (item as Record<string, unknown>).type !== "function_call" || ++calls <= handed);
    },
  };
}
