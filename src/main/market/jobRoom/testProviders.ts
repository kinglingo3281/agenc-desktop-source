// Stand-ins for the providers of paid jobs. Each one behaves as the provider's own page says and refuses what the page says
// it refuses, above all a tool loop whose reasoning did not come back unchanged. Nothing here reaches a network.
import { claudeProvider } from "../../../../tests/fixtures/room-agent/claude-provider.js";
import { reviewedModels, type PaidModel, usedTicks } from "../../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { countedUsage } from "./connected/messages.js";

/** What the stand-in's model does, turn by turn: commands, or the last words. */
export type Script = readonly (readonly string[] | string)[];
export interface Asked { readonly url: string; readonly body: Record<string, any>; readonly headers: Headers }
export interface StandIn {
  readonly send: typeof fetch;
  /** Every request for an answer that was accepted. */
  readonly asked: Asked[];
  /** What the seller is billed, in dollars. */
  billed(): number;
  readonly refusals: string[];
}

const words = (n: number) => "thinking ".repeat(n);
/** An event stream in small pieces, with a comment in between as DeepSeek sends one while it is busy. */
export function events(lines: readonly unknown[], done = true, piece = 97): Response {
  const text = ": keep-alive\r\n\r\n" + lines.map(line => "data: " + JSON.stringify(line) + "\r\n\r\n").join("") + (done ? "data: [DONE]\r\n\r\n" : "");
  const bytes = Buffer.from(text);
  let at = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + piece));
      at += piece;
    },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

type Refuse = (status: number, why: string) => Response;
interface Told { readonly input: number; readonly output: number; readonly thought: number }
/** The parts that the stand-ins share: the key, the script, the bill. */
function standIn(agent: PaidRoomAgent, model: PaidModel, key: string, script: Script,
  answer: (ask: Asked, turn: number, step: Script[number], refuse: Refuse) => { response: Response; told?: Told; cached?: number } | Response): StandIn {
  const asked: Asked[] = [], refusals: string[] = [];
  let ticks = 0, turn = 0;
  const refuse: Refuse = (status, why) => {
    refusals.push(why);
    return Response.json({ error: { type: "invalid_request_error", message: why } }, { status });
  };
  return {
    asked, refusals,
    billed: () => ticks / 1e10,
    send: async (url, init) => {
      const headers = new Headers(init?.headers);
      const ask = { url: String(url), headers, body: init?.body ? JSON.parse(String(init.body)) : {} };
      if ((headers.get("x-goog-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "")) !== key) return refuse(401, "wrong key");
      if (init?.redirect !== "error" || init.credentials !== "omit") return refuse(400, "a request that follows redirects or sends cookies");
      const step = script[turn];
      if (step === undefined) return refuse(400, "nothing left to say");
      const result = answer(ask, turn, step, refuse);
      if (result instanceof Response) return result;
      if (result.told) {
        turn++;
        asked.push(ask);
        const cached = result.cached ?? 0;
        ticks += usedTicks(agent, model, { input: result.told.input - cached, cached, written: 0, output: result.told.output });
      }
      return result.response;
    },
  };
}
const tokensOf = (body: unknown) => Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 4);

/** Chat Completions as DeepSeek, xAI, OpenCode and Nous Portal speak it. */
export function chatProvider(agent: PaidRoomAgent, model: PaidModel, key: string, script: Script, options: {
  /** The other half of the pages: which field the reasoning has, and whether the provider insists on getting it back. */
  readonly reasoning?: "reasoning_content" | null; readonly url: string; readonly limit?: "max_tokens" | "max_completion_tokens";
  readonly thinksWithout?: boolean; readonly named?: string; readonly tool: string; readonly session?: boolean;
}): StandIn {
  const said: Record<string, any>[] = [];
  return standIn(agent, model, key, script, ({ url, body, headers }, turn, step, refuse) => {
    if (url !== options.url) return refuse(404, "no such address " + url);
    if (body.model !== model.id) return refuse(404, "no such model " + body.model);
    if (options.session !== undefined && headers.has("x-opencode-session") !== options.session) return refuse(400, "session header");
    const limit = body[options.limit ?? "max_tokens"];
    if (!Number.isInteger(limit) || limit < 1 || limit > model.output) return refuse(400, "a limit of " + limit + " tokens");
    if (body.stream !== true || body.stream_options?.include_usage !== true) return refuse(400, "not asked for a stream with its use");
    if (body.reasoning_effort !== undefined && !model.efforts.includes(body.reasoning_effort)) return refuse(400, "no effort " + body.reasoning_effort);
    if (body.thinking?.type === "disabled" && body.reasoning_effort !== undefined) return refuse(400, "an effort without thinking");
    const thinks = body.thinking ? body.thinking.type === "enabled" : body.reasoning_effort ? body.reasoning_effort !== "none" : options.thinksWithout !== false;
    const earlier = body.messages.filter((m: { role: string }) => m.role === "assistant");
    if (earlier.length !== said.length) return refuse(400, `${earlier.length} turns of the model came back, not ${said.length}`);
    for (const [i, message] of earlier.entries()) {
      const { reasoning_content, ...rest } = said[i]!;
      const wanted = options.reasoning && thinks ? said[i] : rest;
      if (JSON.stringify(sorted(message)) !== JSON.stringify(sorted(wanted!))) return refuse(400, "The `reasoning_content` in the thinking mode must be passed back to the API.");
    }
    // Each call has its result right behind it.
    for (const [i, message] of body.messages.entries()) for (const [j, call] of (message.tool_calls ?? []).entries())
      if (body.messages[i + 1 + j]?.role !== "tool" || body.messages[i + 1 + j].tool_call_id !== call.id) return refuse(400, "a call without its result");
    if (body.tools?.length !== 1 || body.tools[0].function.name !== options.tool) return refuse(400, "tools");
    const commands = typeof step === "string" ? [] : step;
    const content = typeof step === "string" ? step : "Step " + (turn + 1) + ".";
    const message = { role: "assistant", content, ...(options.reasoning && thinks && { reasoning_content: words(40) + turn }),
      ...(commands.length > 0 && { tool_calls: commands.map((command, i) => ({ id: `call_00_${turn}_${i}`, type: "function", function: { name: options.tool, arguments: JSON.stringify({ command }) } })) }) };
    said.push(message);
    const input = tokensOf(body.messages), thought = thinks ? 100 : 0, output = 20 + thought, cached = Math.floor(input / 2);
    const head = { id: "x", object: "chat.completion.chunk", model: options.named ?? model.id };
    const delta = (fields: object, finish_reason: string | null = null) => ({ ...head, choices: [{ index: 0, delta: fields, finish_reason }] });
    const usage = { prompt_tokens: input, completion_tokens: output, total_tokens: input + output, prompt_tokens_details: { cached_tokens: cached }, completion_tokens_details: { reasoning_tokens: thought } };
    const half = (text: string) => [text.slice(0, text.length >> 1), text.slice(text.length >> 1)];
    return { told: { input, output, thought }, cached, response: events([
      delta({ role: "assistant", content: "", ...(message.reasoning_content && { reasoning_content: "" }) }),
      ...(message.reasoning_content ? half(message.reasoning_content).map(reasoning_content => delta({ content: null, reasoning_content })) : []),
      ...half(content).map(piece => delta({ content: piece })),
      ...(message.tool_calls ?? []).flatMap((call, index) => [
        delta({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: "" } }] }),
        ...half(call.function.arguments).map(piece => delta({ tool_calls: [{ index, function: { arguments: piece } }] })),
      ]),
      delta({}, commands.length ? "tool_calls" : "stop"),
      { ...head, choices: [], usage },
    ]) };
  });
}
/** Anthropic's Messages API, its own and OpenCode's: the strict stand-in that Claude Code's jobs are tested with. */
export function messagesProvider(agent: PaidRoomAgent, model: PaidModel, key: string, script: Script, { url, session = false }: { readonly url: string; readonly session?: boolean }): StandIn {
  const asked: Asked[] = [];
  let headers = new Headers();
  const provider = claudeProvider((body, call) => {
    const step = script[call - 1], thinks = body.thinking?.type === "adaptive" ? [100] : [];
    if (step === undefined) return { status: 400, message: "nothing left to say" };
    if (headers.has("x-opencode-session") !== session) return { status: 400, message: "session header" };
    asked.push({ url, body, headers });
    return typeof step === "string" ? { thinks, text: step } : { thinks, text: `Step ${call}.`, calls: step.map(command => ({ command })) };
  }, { key, url, ...(model.id.startsWith("claude-") ? {} : { output: model.output }) });
  return {
    asked, refusals: provider.refusals,
    billed: () => provider.paid.reduce((ticks, { usage }) => ticks + usedTicks(agent, model, countedUsage(usage)!), 0) / 1e10,
    send: (to, init) => { headers = new Headers(init?.headers); return provider.send(to, init); },
  };
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]));
}

/** Google's Gemini API: a call comes back with the signature that it was given, or the request is refused. */
export function geminiProvider(agent: PaidRoomAgent, model: PaidModel, key: string, script: Script, base: string): StandIn {
  const said: { parts: Record<string, any>[] }[] = [];
  return standIn(agent, model, key, script, ({ url, body }, turn, step, refuse) => {
    if (url === base + ":countTokens") return { response: Response.json({ totalTokens: tokensOf(body) }) };
    if (url !== base + ":streamGenerateContent?alt=sse") return refuse(404, "no such address " + url);
    const { maxOutputTokens, thinkingConfig, candidateCount } = body.generationConfig ?? {};
    if (candidateCount !== 1 || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 65_536) return refuse(400, "generationConfig");
    if (!model.efforts.includes(thinkingConfig?.thinkingLevel)) return refuse(400, "no thinking level " + thinkingConfig?.thinkingLevel);
    const earlier = body.contents.filter((c: { role: string }) => c.role === "model");
    if (JSON.stringify(sorted(earlier)) !== JSON.stringify(sorted(said))) return refuse(400, "Function call is missing a thought_signature in functionCall parts.");
    for (const [i, content] of body.contents.entries()) {
      const calls = content.parts.filter((p: object) => "functionCall" in p), results = body.contents[i + 1]?.parts.filter((p: object) => "functionResponse" in p) ?? [];
      if (content.role === "model" && calls.length !== results.length) return refuse(400, "the number of function response parts is not that of the function call parts");
      if (content.role === "model" && calls.some((c: any, j: number) => c.functionCall.id !== results[j].functionResponse.id)) return refuse(400, "a result for another call");
    }
    const commands = typeof step === "string" ? [] : step;
    const thoughts = { text: words(5), thought: true };
    const parts: Record<string, any>[] = typeof step === "string" ? [thoughts, { text: step }, { text: "", thoughtSignature: "sig-end" }]
      : [thoughts, { text: "Step." }, ...commands.map((CommandLine, i) => ({ functionCall: { id: `fc-${turn}-${i}`, name: "run_command", args: { CommandLine } }, ...(i === 0 && { thoughtSignature: "sig-" + turn }) }))];
    said.push({ role: "model", parts } as never);
    const input = tokensOf(body.contents), thought = 100, output = 20 + thought;
    const usageMetadata = { promptTokenCount: input, candidatesTokenCount: 20, thoughtsTokenCount: thought, totalTokenCount: input + output };
    return { told: { input, output, thought }, response: events(parts.map((part, i) => ({ modelVersion: model.id, usageMetadata: i === parts.length - 1 ? usageMetadata : { promptTokenCount: input, totalTokenCount: input },
      candidates: [{ index: 0, content: { role: "model", parts: [part] }, ...(i === parts.length - 1 && { finishReason: "STOP" }) }] })), false) };
  });
}

/** OpenAI's Responses API: what came before an item of reasoning must be what it was, or the reasoning is dropped. */
export function responsesProvider(agent: PaidRoomAgent, model: PaidModel, key: string, script: Script, options: { readonly url: string; readonly counts: boolean; readonly parallel?: boolean }): StandIn {
  let sentBefore: unknown[] = [];
  return standIn(agent, model, key, script, ({ url, body }, turn, step, refuse) => {
    if (options.counts && url === options.url + "/input_tokens") return { response: Response.json({ object: "response.input_tokens", input_tokens: tokensOf(body) }) };
    if (url !== options.url) return refuse(404, "no such address " + url);
    if (body.model !== model.id) return refuse(404, "no such model " + body.model);
    if (body.store !== false || body.stream !== true || (body.parallel_tool_calls ?? true) !== (options.parallel ?? false)) return refuse(400, "store, stream or parallel calls");
    if (model.efforts.length ? !model.efforts.includes(body.reasoning?.effort) : body.reasoning !== undefined) return refuse(400, "no effort " + body.reasoning?.effort);
    if (!Number.isInteger(body.max_output_tokens) || body.max_output_tokens < 16 || body.max_output_tokens > model.output) return refuse(400, "max_output_tokens");
    if (JSON.stringify(body.input.slice(0, sentBefore.length)) !== JSON.stringify(sentBefore)) return refuse(400, "prefix_mismatch");
    if (typeof step !== "string" && step.length > 1 && !options.parallel) return refuse(400, "a script with parallel calls");
    const thinks = body.reasoning && body.reasoning.effort !== "none";
    const thought0 = (n: string) => thinks ? [{ type: "reasoning", id: "rs_" + n, summary: [], encrypted_content: "sealed-" + n }] : [];
    const said = (text: string, phase?: string) => ({ type: "message", id: "msg_" + turn, role: "assistant", status: "completed", ...(phase && { phase }), content: [{ type: "output_text", text, annotations: [], logprobs: [] }] });
    // The model thinks, says what it does, thinks again and asks for its commands.
    const output = typeof step === "string" ? [...thought0(turn + "a"), said(step, options.parallel ? "final_answer" : undefined)]
      : [...thought0(turn + "a"), ...(options.parallel ? [said("Step.", "commentary"), ...thought0(turn + "b")] : []),
        ...step.map((command, i) => ({ type: "function_call", id: `fc_${turn}_${i}`, call_id: `call_${turn}_${i}`, name: body.tools[0].name, arguments: JSON.stringify({ command }), status: "completed" }))];
    sentBefore = [...body.input, ...output];
    const input = tokensOf(body.input), thought = thinks ? 100 : 0, out = 20 + thought, cached = Math.floor(input / 2);
    const response = { id: "resp_" + turn, object: "response", model: model.id, status: "completed", output,
      usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached, cache_write_tokens: 0 }, output_tokens: out, output_tokens_details: { reasoning_tokens: thought }, total_tokens: input + out } };
    return { told: { input, output: out, thought }, cached, response: events([
      { type: "response.created", response: { ...response, status: "in_progress", output: [], usage: null } },
      ...output.map((item, output_index) => ({ type: "response.output_item.done", output_index, item })),
      { type: "response.completed", response },
    ], false) };
  });
}

/** The ChatGPT plan's Lite route, as the public Codex 0.173.0 asks it (tests/fixtures/codex-room/official-lite-request.json). */
export function planProvider(model: PaidModel, key: string, script: Script, catalog: unknown): StandIn {
  const history: Record<string, any>[] = [];
  const bare = ({ internal_chat_message_metadata_passthrough: _, ...item }: Record<string, any>) => item;
  return standIn("codex-plan", model, key, script, ({ url, body, headers }, turn, step, refuse) => {
    if (url === "https://chatgpt.com/backend-api/codex/models?client_version=0.173.0") return { response: Response.json(catalog) };
    if (url !== "https://chatgpt.com/backend-api/codex/responses") return refuse(404, "no such address " + url);
    if (headers.get("x-openai-internal-codex-responses-lite") !== "true" || headers.get("x-codex-routing-hint") !== "model=" + model.id || !headers.get("chatgpt-account-id")) return refuse(400, "headers");
    if (Object.keys(body).join() !== "model,stream,input,tool_choice,parallel_tool_calls,reasoning,store,include,prompt_cache_key,text") return refuse(400, "fields " + Object.keys(body));
    if (body.model !== model.id || body.store !== false || body.stream !== true) return refuse(400, "model, store or stream");
    if (!model.efforts.includes(body.reasoning.effort) || body.reasoning.context !== "all_turns") return refuse(400, "reasoning " + JSON.stringify(body.reasoning));
    if (body.input.some((item: object) => !("internal_chat_message_metadata_passthrough" in item) && (item as { type: string }).type !== "additional_tools")) return refuse(400, "an item without its turn");
    const items = body.input.slice(1).map(bare);
    const model0 = (item: Record<string, any>) => item.type === "reasoning" || item.type === "function_call" || item.role === "assistant";
    if (JSON.stringify(items.filter(model0)) !== JSON.stringify(history)) return refuse(400, "prefix_mismatch");
    if (typeof step !== "string" && step.length > 1) return refuse(400, "a script with parallel calls");
    const thinks = body.reasoning.effort !== "none";
    const thought0 = (n: string) => thinks ? [{ type: "reasoning", id: "rs_" + n, summary: [], content: null, encrypted_content: "sealed-" + n }] : [];
    const said = (text: string, phase: string) => ({ type: "message", id: "msg_" + turn, role: "assistant", phase, content: [{ type: "output_text", text }] });
    const output = typeof step === "string" ? [...thought0(turn + "a"), said(step, "final_answer")]
      : [...thought0(turn + "a"), said("Step.", "commentary"), ...thought0(turn + "b"),
        { type: "function_call", status: "completed", id: "fc_" + turn, name: "room_shell", namespace: "functions", arguments: JSON.stringify({ command: step[0] }), call_id: "call_" + turn }];
    history.push(...output);
    const input = tokensOf(body.input), thought = thinks ? 100 : 0, out = 20 + thought, cached = Math.floor(input / 2);
    const head = { id: "resp_" + turn, model: model.id };
    return { told: { input, output: out, thought }, cached, response: events([
      { type: "response.created", response: { ...head, status: "in_progress", output: [] } },
      ...output.map((item, output_index) => ({ type: "response.output_item.done", output_index, item })),
      { type: "response.completed", response: { ...head, status: "completed", output: [], end_turn: typeof step === "string",
        usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: out, output_tokens_details: { reasoning_tokens: thought }, total_tokens: input + out } } },
    ], false) };
  });
}

export const paidModel = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find(row => row.id === id)!;
