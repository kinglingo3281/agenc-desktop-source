// A stand-in for Anthropic's Messages API that refuses what its pages say it refuses (saved 2026-12-23): changed thinking
// blocks, a changed text before one, settings a model does not take. It counts tokens, keeps a cache for five minutes and
// streams its answers. It has no network: a test hands `send` to the code in place of fetch.
import { createHash } from "node:crypto";

type Json = Record<string, unknown>;
type Content = Json & { type: string };
export interface Asked extends Json { model: string; max_tokens?: number; system?: Content[]; tools?: Json[]; messages: { role: string; content: Content[] }[]; thinking?: Json; output_config?: Json }

/** What the model says to one paid request. */
export interface Said {
  /** Tokens it thinks before it answers, in blocks of their own. */
  readonly thinks?: readonly number[];
  readonly text?: string;
  readonly calls?: readonly { readonly id?: string; readonly command: string; readonly name?: string }[];
  /** Blocks as they are, in place of the ones above. */
  readonly blocks?: readonly Content[];
  readonly stop?: string;
  /** Tokens of the answer beside its thinking. */
  readonly tokens?: number;
  readonly model?: string;
  readonly usage?: (usage: Json) => Json | null;
  /** How long the model thinks, in ms. The provider lets hear from it all the while, at least every 30 seconds. */
  readonly lasts?: number;
  /** The answer ends after so many events: with an error of that type, without a word, or with silence. */
  readonly breaks?: { readonly after: number; readonly how: "cut" | "silence" | "overloaded_error" | "api_error" };
}
/** A request that the provider refuses: no answer, no cost. */
export interface Refused { readonly status: number; readonly type?: string; readonly message?: string; readonly headers?: Record<string, string>; readonly code?: string }
export type Turn = Said | Refused | Error;

const THINKS_ALWAYS = /^claude-(?:fable-5|opus-5-[56]|sonnet-5-[56])/, THINKS = /^claude-(?:fable|opus|sonnet|haiku)-5/;
const bytes = (v: unknown): number => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v) ?? "");
/** The newer tokenizers make about a third more tokens of the same text: 3.3 bytes each. */
export const tokensOf = (v: unknown): number => Math.ceil(bytes(v) / 3.3);
const plain = (v: unknown): unknown => Array.isArray(v) ? v.map(plain) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "cache_control").sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, plain(x)])) : v;
const hash = (v: unknown): string => createHash("sha256").update(JSON.stringify(plain(v))).digest("hex");
const isThinking = (b: Content): boolean => b.type === "thinking" || b.type === "redacted_thinking";
export const BOUND = "Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \"drop_block\".";

/** One whole message as the provider streams it, for a test that writes its answers itself. */
export function answerStream(message: Json): string {
  const { content, usage, stop_reason, ...start } = message as Json & { content: Content[] };
  const events: Json[] = [{ type: "message_start", message: { ...start, content: [], stop_reason: null, usage } }];
  for (const [index, b] of content.entries()) {
    events.push({ type: "content_block_start", index, content_block: { ...b, ...(b.type === "text" ? { text: "" } : { input: {} }) } },
      { type: "content_block_delta", index, delta: b.type === "text" ? { type: "text_delta", text: b.text } : { type: "input_json_delta", partial_json: JSON.stringify(b.input) } },
      { type: "content_block_stop", index });
  }
  events.push({ type: "message_delta", delta: { stop_reason }, usage }, { type: "message_stop" });
  return events.map(e => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

export function claudeProvider(answer: (asked: Asked, call: number) => Turn | Promise<Turn>, options: { readonly login?: string; readonly key?: string; readonly models?: readonly string[]; readonly counts?: boolean; readonly now?: () => number; readonly url?: string; /** The longest answer of a model that is not Claude. */ readonly output?: number; /** What a request for no answer gets. */ readonly warm?: Refused } = {}) {
  const now = options.now ?? (() => Date.now()), url = options.url ?? "https://api.anthropic.com/v1/messages";
  /** Prefixes in the cache, with when they were last used. */
  const cache = new Map<string, number>();
  /** The thinking it gave out: what came before it, the thinking before it, and its length. */
  const given = new Map<string, { before: string; previous: string; tokens: number; text: string; type: string }>();
  const paid: { asked: Asked; usage: Json; thinking: number; body: string }[] = [], counted: Asked[] = [], refusals: string[] = [], warmed: Json[] = [];
  let calls = 0, ids = 0;

  const refuse = ({ status, type, message, headers, code }: Refused): Response => {
    refusals.push(`${status} ${message ?? type ?? ""}`);
    return Response.json({ type: "error", error: { type: type ?? "invalid_request_error", message: message ?? "Refused.", ...(code && { details: { error_code: code } }) }, request_id: "req_local" },
      { status, ...(headers && { headers }) });
  };
  const bad = (message: string): Refused => ({ status: 400, message });

  /** What is wrong with a request, as the API says it, and the tokens of its input block by block. */
  function check(asked: Asked, count: boolean): Refused | { sizes: number[]; keys: string[]; marks: number[]; last: string } {
    if (options.models && !options.models.includes(asked.model)) return { status: 404, type: "not_found_error", message: `model: ${asked.model}` };
    const known = ["model", "messages", "system", "tools", "tool_choice", "thinking", ...(count ? [] : ["max_tokens", "stream", "output_config", "metadata"])];
    for (const field of Object.keys(asked)) if (!known.includes(field)) return bad(`${field}: Extra inputs are not permitted`);
    if (!count && (!Number.isInteger(asked.max_tokens) || asked.max_tokens! < (asked.stream ? 1 : 0) || asked.max_tokens! > (options.output ?? (THINKS.test(asked.model) ? 128_000 : 64_000)))) return bad("max_tokens: out of range");
    const kind = asked.thinking?.type;
    if (kind === "adaptive" && !THINKS.test(asked.model)) return bad("adaptive thinking is not supported on this model");
    if (kind === "enabled" && THINKS.test(asked.model)) return bad("\"thinking.type.enabled\" is not supported for this model.");
    if (kind === "disabled" && THINKS_ALWAYS.test(asked.model)) return bad("\"thinking.type.disabled\" is not supported for this model.");
    if (asked.thinking && "block_binding" in asked.thinking) return bad("block_binding: Extra inputs are not permitted");
    if (asked.output_config?.effort !== undefined && !THINKS.test(asked.model)) return bad("This model does not support the effort parameter.");
    if (asked.output_config?.effort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(String(asked.output_config.effort))) return bad("output_config.effort: not supported");
    if (["any", "tool"].includes(String((asked.tool_choice as Json | undefined)?.type))) return bad("tool_choice: type \"tool\" and \"any\" are not supported for this model.");
    if (asked.tool_choice && !asked.tools?.length) return bad("tool_choice: may only be specified while providing tools");
    if (asked.messages.length === 0) return bad("messages: at least one message is required");
    if (asked.messages.at(-1)!.role === "assistant") return bad("This model does not support assistant message prefill. The conversation must end with a user message.");
    const sizes: number[] = [], keys: string[] = [], marks: number[] = [];
    let chain = "", previous = "", open: string[] = [];
    const add = (what: unknown, size: number, marked: unknown): void => {
      chain = hash([chain, what]);
      keys.push(chain);
      sizes.push(size);
      if (marked) marks.push(keys.length - 1);
    };
    if (asked.tools?.length) add(asked.tools, tokensOf(asked.tools) + 285, asked.tools.some(t => t.cache_control));
    for (const b of asked.system ?? []) {
      if (b.type !== "text" || b.text === "") return bad("system: text content blocks must be non-empty");
      add(["system", b], tokensOf(b.text), b.cache_control);
    }
    // The effort is part of the prompt: with another one the messages are not in the cache.
    chain = hash([chain, "effort", asked.output_config?.effort ?? null, asked.tool_choice ?? null]);
    // What a thinking block is tied to: everything but thinking, in order.
    let before = hash([asked.system ?? null, asked.tools ?? null]);
    for (const [i, m] of asked.messages.entries()) {
      if (!["user", "assistant", "system"].includes(m.role) || !Array.isArray(m.content) || m.content.length === 0) return bad(`messages.${i}: content must be non-empty`);
      const results = m.content.filter(b => b.type === "tool_result").map(b => String(b.tool_use_id));
      if (m.role === "user" && open.some(id => !results.includes(id))) return bad(`messages.${i}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${open.join(", ")}`);
      if (results.some(id => !open.includes(id))) return bad(`messages.${i}: unexpected \`tool_use_id\` found in \`tool_result\` blocks`);
      if (m.role !== "system") open = [];
      for (const [j, b] of m.content.entries()) {
        if (b.type === "text" && b.text === "") return bad(`messages.${i}: text content blocks must be non-empty`);
        if (!["text", "tool_use", "tool_result", "thinking", "redacted_thinking"].includes(b.type)) return bad(`messages.${i}.content.${j}: unknown type`);
        if (isThinking(b)) {
          if (m.role !== "assistant" || b.cache_control) return bad(`messages.${i}.content.${j}: not allowed here`);
          const sign = String(b.signature ?? b.data), was = given.get(sign);
          if (!was || was.type !== b.type || was.text !== String(b.thinking ?? "")) return bad(`messages.${i}.content.${j}: Invalid \`signature\` in \`thinking\` block`);
          if (was.before !== before || (previous !== "" && was.previous !== previous)) return bad(`messages.${i}.content.${j}: ${BOUND}`);
          previous = sign;
          add(["thinking", sign], was.tokens, false);
          continue;
        }
        if (b.type === "tool_use") open.push(String(b.id));
        before = hash([before, m.role, b]);
        add([m.role, b], tokensOf(plain(b)), b.cache_control);
      }
    }
    if (marks.length > 4) return bad("A maximum of 4 blocks with cache_control may be provided.");
    const total = sizes.reduce((a, b) => a + b, 0), most = THINKS.test(asked.model) || options.output ? 1_000_000 : 200_000;
    if (total > most) return bad(`prompt is too long: ${total} tokens > ${most} maximum`);
    return { sizes, keys, marks, last: previous };
  }

  const before = (asked: Asked): string => {
    let at = hash([asked.system ?? null, asked.tools ?? null]);
    for (const m of asked.messages) for (const b of m.content) if (!isThinking(b)) at = hash([at, m.role, b]);
    return at;
  };

  async function send(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    const to = String(input), headers = new Headers(init?.headers), signal = init?.signal;
    signal?.throwIfAborted();
    if (to !== url && to !== url + "/count_tokens") throw new Error("Unexpected provider route " + to);
    if (init?.method !== "POST" || init.redirect !== "error" || !headers.get("anthropic-version")) throw new Error("Unexpected request.");
    if (options.login !== undefined ? headers.get("authorization") !== "Bearer " + options.login || !headers.get("anthropic-beta")?.includes("oauth-2025-04-20")
      : options.key !== undefined ? headers.get("x-api-key") !== options.key || headers.has("authorization") : false) return refuse({ status: 401, type: "authentication_error", message: "invalid x-api-key" });
    const text = String(init.body), asked = JSON.parse(text) as Asked;
    for (const m of asked.messages) if (typeof m.content === "string") m.content = [{ type: "text", text: m.content }];
    if (to !== url) {
      if (options.counts === false) return refuse({ status: 404, type: "not_found_error" });
      const seen = check(asked, true);
      if ("status" in seen) return refuse(seen);
      counted.push(asked);
      return Response.json({ input_tokens: seen.sizes.reduce((a, b) => a + b, 0) });
    }
    const seen = check(asked, false), began = now();
    if ("status" in seen) return refuse(seen);
    // Asked for no answer at all, it only reads the conversation and keeps it in the cache.
    const only = asked.max_tokens === 0, said = only ? options.warm ?? {} : await answer(asked, ++calls);
    if (said instanceof Error) throw said;
    if ("status" in said) return refuse(said);
    // The cache: the longest prefix that an earlier request wrote, looked for up to 20 blocks back from each mark.
    const total = seen.sizes.reduce((a, b) => a + b, 0), upTo = (i: number): number => seen.sizes.slice(0, i + 1).reduce((a, b) => a + b, 0);
    let read = 0, write = 0;
    for (const at of seen.marks) for (let i = at; i > at - 20 && i >= 0; i--) if (began - (cache.get(seen.keys[i]!) ?? -Infinity) < 5 * 60_000) { read = Math.max(read, upTo(i)); cache.set(seen.keys[i]!, began); break; }
    const end = seen.marks.length ? upTo(seen.marks.at(-1)!) : 0;
    if (end >= 512) { write = Math.max(0, end - read); for (const at of seen.marks) cache.set(seen.keys[at]!, began); } else read = 0;
    const blocks: Content[] = [];
    let previous = seen.last, thought = 0;
    // No answer is longer than it was asked for: one that would be ends in the middle of its thinking.
    const full = (said.thinks ?? []).reduce((a, b) => a + b, 0) >= asked.max_tokens!;
    for (const wants of said.thinks ?? []) {
      const tokens = Math.min(wants, asked.max_tokens! - thought);
      if (tokens < 1) break;
      const signature = Buffer.from(`thinking ${++ids} `.padEnd(Math.min(600, tokens * 5), "~")).toString("base64");
      given.set(signature, { before: before(asked), previous, tokens, text: "", type: "thinking" });
      previous = signature;
      thought += tokens;
      blocks.push({ type: "thinking", thinking: "", signature });
    }
    // Nor is its text or its command: they end in the middle of a word.
    const barred = (asked.tool_choice as Json | undefined)?.type === "none", spoken = said.text ?? (barred && said.calls ? "I can run no more commands." : undefined);
    const space = asked.max_tokens! - thought, long = spoken !== undefined && !said.blocks && (said.tokens ?? tokensOf(spoken)) > space;
    if (spoken !== undefined && !full) blocks.push({ type: "text", text: long ? spoken.slice(0, Math.floor(spoken.length * space / tokensOf(spoken)) - 1) : spoken });
    const orders = full || long || barred ? [] : said.calls ?? [], torn = said.blocks || said.tokens !== undefined ? -1
      : orders.findIndex((_, i) => tokensOf(orders.slice(0, i + 1)) > space - (spoken === undefined ? 0 : tokensOf(spoken)));
    for (const call of torn < 0 ? orders : orders.slice(0, torn)) blocks.push({ type: "tool_use", id: call.id ?? `toolu_${String(++ids).padStart(6, "0")}`, name: call.name ?? asked.tools?.[0]?.name ?? "Bash", input: { command: call.command }, caller: { type: "direct" } });
    if (torn >= 0) blocks.push({ type: "tool_use", id: `toolu_${String(++ids).padStart(6, "0")}`, name: "Bash", input: JSON.stringify({ command: orders[torn]!.command }).slice(0, 200) as never });
    blocks.push(...(said.blocks ?? []));
    const output = long || torn >= 0 ? asked.max_tokens! : thought + (said.tokens ?? tokensOf(blocks.filter(b => !isThinking(b))));
    const counts: Json = { input_tokens: total - read - write, cache_creation_input_tokens: write, cache_read_input_tokens: read, cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 }, output_tokens: output };
    const usage = said.usage ? said.usage(counts) : counts;
    if (only) { warmed.push(counts); return Response.json({ id: "msg_warm", type: "message", role: "assistant", model: asked.model, content: [], stop_reason: "max_tokens", usage: { ...counts, output_tokens: 0 } }); }
    paid.push({ asked, usage: counts, thinking: asked.messages.flatMap(m => m.content).filter(isThinking).length, body: text });
    const stop = said.stop ?? (full || long || torn >= 0 ? "max_tokens" : said.calls?.length && !barred ? "tool_use" : "end_turn");
    const list: Json[] = [{ type: "message_start", message: { id: "msg_" + calls, type: "message", role: "assistant", model: said.model ?? asked.model, content: [], stop_reason: null, usage: { ...counts, output_tokens: 1 } } }, { type: "ping" }];
    const pieces = (s: string): string[] => s.match(/[^]{1,2000}/g) ?? [""];
    for (const [index, b] of blocks.entries()) {
      const { text: written, input: args, signature, ...start } = b;
      const delta = (d: Json) => list.push({ type: "content_block_delta", index, delta: d });
      list.push({ type: "content_block_start", index, content_block: { ...start, ...(b.type === "text" && { text: "" }), ...(b.type === "tool_use" && { input: {} }), ...(b.type === "thinking" && { signature: "" }) } });
      if (b.type === "thinking") { delta({ type: "thinking_delta", thinking: "" }); delta({ type: "signature_delta", signature }); }
      if (b.type === "text") for (const piece of pieces(String(written))) delta({ type: "text_delta", text: piece });
      if (b.type === "tool_use") for (const piece of pieces(typeof args === "string" ? args : JSON.stringify(args))) delta({ type: "input_json_delta", partial_json: piece });
      list.push({ type: "content_block_stop", index });
    }
    list.push({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, ...(usage && { usage }) }, { type: "message_stop" });
    const cut = said.breaks, wire = cut ? list.slice(0, cut.after) : list;
    if (cut?.how.endsWith("_error")) wire.push({ type: "error", error: { type: cut.how, message: "Overloaded" } });
    const frame = (e: Json) => Buffer.from(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
    const [first, ...rest] = wire;
    let words: ReturnType<typeof setInterval> | undefined;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        if (first) controller.enqueue(frame(first));
        const end = () => { if (rest.length) controller.enqueue(Buffer.concat(rest.map(frame))); if (cut?.how !== "silence") controller.close(); };
        if (!said.lasts) return end();
        const until = Date.now() + said.lasts;
        words = setInterval(() => { if (Date.now() >= until) { clearInterval(words); end(); } else controller.enqueue(frame({ type: "ping" })); }, 20_000);
      },
      cancel() { clearInterval(words); },
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }
  return { send: send as typeof fetch, paid, counted, warmed, refusals, get calls() { return calls; } };
}
