// Only text and this local command can cross the provider boundary.
import { createHash, randomUUID } from "node:crypto";
import { Duplex } from "node:stream";
import zlib from "node:zlib";
import type { PaidEffort, PaidModelChoice } from "../../../../../shared/paidModels.js";
import { SILENCE_MS } from "../eventStream.js";

/**
 * The official Codex CLI pinned in the room's image (scripts/build-codex-room-image.py). The plan's route is asked
 * for its catalog and its answers as this version, the way that CLI asks.
 */
export const CODEX_ROOM_VERSION = "0.173.0";
/**
 * The name the pinned Codex in the room asks for. It is fixed in the room's image and never leaves the host:
 * the proxy takes only this name from the room and sends the job's own model upstream.
 */
export const GUEST_MODEL = "gpt-5.4-mini";
import { isPlanModel, MODEL, PLAN_MODELS } from "./models.js";
export { MODEL, PLAN_MODELS, isPlanModel, type PlanModel } from "./models.js";
/**
 * Whether the plan's route takes the Responses Lite request for a model: for every one that a plan lists today, as its
 * catalog marks them (`use_responses_lite`, codex-rs/models-manager/models.json in 0.173.0), but not for the API key's older
 * snapshot. The request names itself with the `x-openai-internal-codex-responses-lite` header, carries its tools as an
 * `additional_tools` input item and its instructions as a developer message, and asks for reasoning over all turns. The
 * catalog also marks them `code_mode_only`, which only says how Codex offers its own tools: the room's one tool is an
 * ordinary function in the default namespace, as Codex offers the tools a code-mode model calls directly.
 */
export const liteModel = (model: string): boolean => isPlanModel(model) && model !== MODEL;
/** The header that marks a Responses Lite request, as the pinned Codex sends it. */
export const LITE_HEADER = "x-openai-internal-codex-responses-lite";
export const LIMIT = 512 * 1024;
/**
 * The most of one answer's stream the host keeps: its items with their encrypted reasoning, not the pieces that only show
 * how far it is. What reaches the room is still at most LIMIT.
 */
export const STREAM_LIMIT = 12 * 1024 * 1024;
/** The most the host reads of it. A piece of an answer weighs a hundred times the word it brings. */
const READ_LIMIT = 256 * 1024 * 1024;
export const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && !!v && !Array.isArray(v);
export const natural = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * What keeps the plan from running the seller's choice, by the catalog it shows its user ("list"): that it does not have the
 * model, or not at that effort. Null when nothing does.
 */
export function planRefusal(catalog: unknown, { model, effort }: PaidModelChoice): "unreadable" | "model" | "effort" | null {
  if (!object(catalog) || !Array.isArray(catalog.models)) return "unreadable";
  const row = catalog.models.find((item) => object(item) && item.visibility === "list" && item.slug === model.id) as Record<string, unknown> | undefined;
  if (!row) return "model";
  const levels = row.supported_reasoning_levels;
  return effort !== undefined && Array.isArray(levels) && !levels.some((level) => object(level) && level.effort === effort) ? "effort" : null;
}

/** True when the provider says it ran `model`, or that model's dated snapshot. Never another model. */
export function servedBy(reported: unknown, model: string): boolean {
  if (typeof reported !== "string") return false;
  const name = reported.toLowerCase();
  return name === model || (name.startsWith(model + "-") && /^\d{4}-\d{2}-\d{2}$/.test(name.slice(model.length + 1)));
}
const tool = {
  type: "function",
  name: "room_shell",
  description: "Run a foreground Bash command inside the job room.",
  parameters: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
    additionalProperties: false,
  },
};
/** The room's one tool on a Responses Lite request: a function in Codex's default namespace, as Codex sends it. */
const liteTools = [{ type: "namespace", name: "functions", description: "", tools: [{ ...tool, strict: false }] }];

/** A name-based UUID (RFC 4122 version 5, OID namespace), as Codex derives the ids of the items it adds to a request. */
function uuid5(name: string): string {
  const oid = Buffer.from("6ba7b8129dad11d180b400c04fd430c8", "hex");
  const hash = createHash("sha1").update(oid).update(name).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
const toolsItem = (() => {
  const tools = JSON.stringify(liteTools);
  return { type: "additional_tools", id: "at_" + uuid5(tools), role: "developer", tools: liteTools };
})();

/** The room's base instructions, as the pinned Codex in the room sends them (guest/agent/codex.py). */
export const ROOM_INSTRUCTIONS =
  "Complete the paid job in the room. Use room_shell for commands. Put delivery files in /work/outbox.";

/**
 * One item of the model that the host keeps: as it came, its id and namespace, and the reasoning that came before it.
 */
export interface KeptItem {
  raw: Record<string, unknown>;
  id?: string;
  namespace?: string;
  reasoning?: Record<string, unknown>[];
}
/**
 * What the host keeps of the model's own items, by the id the room was given for each, and the job's turn: so a later
 * request names each item, and carries its reasoning, as Codex itself would. An answer goes back in the order it came, or
 * the model loses what it thought (OpenAI drops reasoning whose history changed). Never handed to the room. One per job
 * (`liteRecord`).
 */
export interface LiteRecord {
  items: Map<string, KeptItem>;
  turn: string;
  /**
   * The reasoning of answers that held no item (a continuation, `end_turn` false): the next request carries it at the
   * end of the history, where Codex has it, and the next item the model makes keeps it before itself.
   */
  pending: Record<string, unknown>[];
  /** Words of the host's for the model, behind the output of the call with this id, in every later request too. */
  words: Map<string, string>;
}
export const liteRecord = (): LiteRecord => ({ items: new Map(), turn: randomUUID(), pending: [], words: new Map() });
type Wire = "api" | "plan" | "lite";
const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
// The ids the pinned Codex makes for its own items: a kind and a UUID.
const clientId = (v: unknown): v is string =>
  typeof v === "string" && /^(?:msg|fco)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
// An assistant message's phase, as Codex 0.173.0 knows them (codex-rs/protocol/src/models.rs:1057): progress, stable
// text that more may follow, or the turn's answer.
function messagePhase(phase: unknown) {
  if (phase == null) return {};
  if (phase === "commentary" || phase === "partial_answer" || phase === "final_answer") return { phase };
  throw new Error();
}

function command(value: unknown): string {
  if (typeof value !== "string") throw new Error();
  const args: unknown = JSON.parse(value);
  if (!object(args) || Object.keys(args).length !== 1 || typeof args.command !== "string") throw new Error();
  return JSON.stringify({ command: args.command });
}

// What Codex attaches to each item of a Lite request (`internal_chat_message_metadata_passthrough`): the turn, when
// the item was made, and for a message it made, what each part is and where it came from. Only the room's own fixed
// instructions are the harness's; the job's words are the user's, and nothing a command printed is either.
const passthrough = (record: LiteRecord, made?: number, parts?: { count: number; kind: string; provenance: object }) => ({
  internal_chat_message_metadata_passthrough: {
    turn_id: record.turn,
    ...(made !== undefined && { create_time: made }),
    ...(parts && {
      content_item_kinds: Array.from({ length: parts.count }, () => parts.kind),
      content_item_metadata: Array.from({ length: parts.count }, () => ({ provenance: parts.provenance })),
    }),
  },
});
const HARNESS = { type: "harness", hook: false };

// The id a Lite request names an item by: the provider's own for an item the model made, the pinned Codex's for one
// it made itself, and none for anything else.
function liteId(raw: Record<string, unknown>, record: LiteRecord) {
  if (!validId(raw.id)) return {};
  const kept = record.items.get(raw.id);
  if (kept) return kept.id === undefined ? {} : { id: kept.id };
  return clientId(raw.id) ? { id: raw.id } : {};
}

/** The output of a command, as text or in parts, with the host's words behind it. */
const withWords = (output: unknown, words: string): unknown => typeof output === "string" ? output + words
  : Array.isArray(output) ? [...output, { type: "input_text", text: words.trimStart() }] : output;

function history(raw: unknown, wire: Wire, record: LiteRecord | undefined, made: number): Record<string, unknown>[] {
  if (!object(raw)) throw new Error();
  const lite = wire === "lite" && record !== undefined ? record : undefined;
  // The reasoning the model gave before this item goes back with it. A standard request carries both as they came.
  const kept = record && validId(raw.id) ? record.items.get(raw.id) : undefined;
  if (kept && !lite) return [...(kept.reasoning ?? []), kept.raw];
  const reasoning = (kept?.reasoning ?? []).map((item) => ({ ...item, ...passthrough(lite!) }));
  if (raw.type === "function_call" && raw.name === "room_shell" && validId(raw.call_id)) {
    // Only the model makes a call: on a Lite job it keeps the provider's id and namespace, when the host has them.
    return [...reasoning, {
      type: raw.type,
      ...(lite && { status: "completed" }),
      ...(kept?.id !== undefined && { id: kept.id }),
      name: "room_shell",
      ...(wire === "plan" && { namespace: "room" }),
      ...(kept?.namespace !== undefined && { namespace: kept.namespace }),
      arguments: command(raw.arguments),
      call_id: raw.call_id,
      ...(lite && passthrough(lite)),
    }];
  }
  if (raw.type === "function_call_output" && validId(raw.call_id)) {
    const words = record?.words.get(raw.call_id), output = words === undefined ? raw.output : withWords(raw.output, words);
    const id = lite ? liteId(raw, lite) : {};
    const meta = lite ? passthrough(lite, made) : {};
    if (typeof output === "string") return [{ type: raw.type, ...id, call_id: raw.call_id, output, ...meta }];
    if (
      !Array.isArray(output) ||
      !output.every((v) => object(v) && v.type === "input_text" && typeof v.text === "string")
    )
      throw new Error();
    return [{
      type: raw.type,
      ...id,
      call_id: raw.call_id,
      output: output.map((v) => ({ type: "input_text", text: v.text })),
      ...meta,
    }];
  }
  if (
    (raw.type !== undefined && raw.type !== "message") ||
    typeof raw.role !== "string" ||
    !["user", "developer", "assistant", "system"].includes(raw.role)
  )
    throw new Error();
  const role = raw.role === "system" ? "developer" : raw.role;
  const phase = role === "assistant" ? messagePhase(raw.phase) : {};
  let content: string | { type: string; text: string }[];
  if (typeof raw.content === "string") content = raw.content;
  else if (Array.isArray(raw.content))
    content = raw.content.map((part) => {
      if (
        !object(part) ||
        !["input_text", "output_text"].includes(String(part.type)) ||
        typeof part.text !== "string"
      )
        throw new Error();
      return { type: role === "assistant" ? "output_text" : "input_text", text: part.text };
    });
  else throw new Error();
  if (!lite) return [{ role, ...phase, content }];
  // A Lite request names every item's kind, as Codex sends it.
  const parts = typeof content === "string" ? 1 : content.length;
  const text = typeof content === "string" ? content : content.map((part) => part.text).join("");
  const meta = role === "assistant" ? passthrough(lite)
    : role === "user" ? passthrough(lite, made, { count: parts, kind: "user.text", provenance: { type: "user" } })
    : text === ROOM_INSTRUCTIONS ? passthrough(lite, made, { count: parts, kind: "model.base_instructions", provenance: HARNESS })
    : passthrough(lite, made);
  return [...reasoning, { type: "message", ...liteId(raw, lite), role, ...phase, content, ...meta }];
}

/** A provider request before the host adds how it is sent (`store`, `stream` and the API key's limits). */
export interface ProviderRequest {
  model: string;
  input: Record<string, unknown>[];
  [field: string]: unknown;
}

/**
 * The provider request for one room request: the room's history with only what Codex itself would send of it, and
 * the host's own tool. An API key's job and a plan's older snapshot get the standard Responses request; a plan's Lite
 * model gets the Responses Lite request the pinned Codex sends for it (`liteModel`), named by the job's `record`.
 */
export function inference(body: unknown, plan: boolean, model: string, record: LiteRecord, effort: PaidEffort | undefined): ProviderRequest {
  if (
    !object(body) ||
    body.model !== GUEST_MODEL ||
    body.stream !== true ||
    body.store === true ||
    !Array.isArray(body.input) ||
    !body.input.length ||
    body.previous_response_id != null ||
    (body.instructions != null && typeof body.instructions !== "string") ||
    Buffer.byteLength(JSON.stringify(body)) > LIMIT
  )
    throw new Error();
  const wire: Wire = !plan ? "api" : liteModel(model) ? "lite" : "plan";
  const made = Date.now() / 1000;
  // Discard the client's tool catalog and any routing, storage, pricing or tracing fields.
  const input = body.input
    .filter((v) => !(object(v) && (v.type === "additional_tools" || v.type === "reasoning")))
    .flatMap((v) => history(v, wire, record, made));
  if (!input.length) throw new Error();
  const instructions = typeof body.instructions === "string" && body.instructions ? body.instructions : undefined;
  if (wire === "lite") {
    // Codex's order: routing fields first, then the tools item and the instructions ahead of the history.
    const developer = instructions === undefined ? [] :
      history({ type: "message", id: "msg_" + uuid5(instructions), role: "developer",
        content: [{ type: "input_text", text: instructions }] }, wire, record, made);
    // What the model reasoned in an answer that held no item comes last, as it does in Codex's history.
    const pending = record.pending.map((item) => ({ ...item, ...passthrough(record) }));
    return {
      model,
      input: [toolsItem, ...developer, ...input, ...pending],
      tool_choice: "auto",
      parallel_tool_calls: false,
      reasoning: { effort, context: "all_turns" },
      include: ["reasoning.encrypted_content"],
      text: { verbosity: "low" },
    };
  }
  return {
    model,
    input,
    ...(instructions !== undefined && { instructions }),
    tools: plan
      ? [{ type: "namespace", name: "room", description: "Tools in the job room.", tools: [tool] }]
      : [tool],
    ...(effort !== undefined && { reasoning: { effort } }),
  };
}

/** Why a provider's answer could not be used, in this file's own words and labels only (see below). */
export class AnswerProblem extends Error {}
/** The connection was lost with the request under way, or in the middle of the answer. */
export class LostAnswer extends AnswerProblem {}

// What a failure line may say of a provider's answer. It reaches a log line and Settings, so it holds this file's own
// words only: a known name is said as the fixed label kept here for it, and an unknown one only by its class, never as
// it came. So are a provider's error codes, types and parameters, why a response was cut short, and a model's name:
// only those on a fixed list are said (`codeWord`, `fieldPath`, `modelName`), never one that merely looks like a word.

/** The Responses stream events Codex 0.173.0 reads or passes over (codex-api/src/sse/responses.rs:400), by label. */
const EVENT_LABELS: ReadonlyMap<string, string> = new Map([
  ...["created", "in_progress", "queued", "completed", "incomplete", "failed", "metadata", "output_item.added",
    "output_item.done", "content_part.added", "content_part.done", "output_text.delta", "output_text.done",
    "output_text.annotation.added", "refusal.delta", "refusal.done", "function_call_arguments.delta",
    "function_call_arguments.done", "custom_tool_call_input.delta", "custom_tool_call_input.done",
    "reasoning_summary_part.added", "reasoning_summary_part.done", "reasoning_summary_text.delta",
    "reasoning_summary_text.done", "reasoning_text.delta", "reasoning_text.done", "web_search_call.in_progress",
    "web_search_call.searching", "web_search_call.completed", "image_generation_call.in_progress",
    "image_generation_call.generating", "image_generation_call.partial_image", "image_generation_call.completed"]
    .map((name): [string, string] => ["response." + name, name]),
  ["codex.response.metadata", "codex.response.metadata"],
  ["responsesapi.websocket_timing", "websocket_timing"],
  ["error", "error"],
]);
/** A stream event's label: its own for a known one, else its class by the ending it has. */
function eventLabel(type: unknown): string {
  if (typeof type !== "string") return "untyped";
  const known = EVENT_LABELS.get(type);
  if (known !== undefined) return known;
  for (const end of ["delta", "done", "added"]) if (type.endsWith("." + end)) return "other " + end + " event";
  return "other event";
}

/** The item types Codex 0.173.0 knows (codex-rs/protocol/src/models.rs:1140) and the Responses API's others. */
const ITEM_TYPES: ReadonlySet<string> = new Set(["message", "reasoning", "function_call", "function_call_output",
  "custom_tool_call", "custom_tool_call_output", "local_shell_call", "local_shell_call_output", "tool_search_call",
  "tool_search_output", "web_search_call", "image_generation_call", "file_search_call", "computer_call",
  "computer_call_output", "code_interpreter_call", "mcp_call", "mcp_list_tools", "mcp_approval_request",
  "mcp_approval_response", "compaction", "compaction_summary", "context_compaction", "additional_tools",
  "agent_message", "item_reference", "configuration_update"]);
const itemLabel = (type: unknown): string => typeof type === "string" && ITEM_TYPES.has(type) ? type : "other item";
const itemPhrase = (type: unknown): string => typeof type === "string" && ITEM_TYPES.has(type) ? "a " + type : "an item of another type";

/** Content types said as themselves; any other is said by its top-level type. */
const CONTENT_TYPES: ReadonlySet<string> = new Set(["text/event-stream", "application/json", "text/plain", "text/html",
  "application/octet-stream", "application/x-ndjson", "application/jsonl", "application/grpc", "application/xml", "text/xml"]);
function contentLabel(header: string | null): string {
  if (header === null || !header.trim()) return "no content type";
  const parts = header.split(",");
  const labels = parts.slice(0, 2).map((part) => {
    const type = part.split(";")[0]!.trim().toLowerCase();
    if (CONTENT_TYPES.has(type)) return type;
    const top = type.split("/")[0]!;
    return ["text", "application", "image", "audio", "video", "multipart"].includes(top) ? "another " + top + " type" : "an unknown content type";
  });
  return labels.join(" and ") + (parts.length > 2 ? " and more" : "");
}

/** The tools Codex offers its models (codex-rs/core/src/tools), the room's own included. */
const TOOL_NAMES: ReadonlySet<string> = new Set(["room_shell", "exec", "wait", "exec_command", "write_stdin", "apply_patch",
  "shell", "local_shell", "view_image", "update_plan", "request_user_input", "request_user_input_async", "spawn_agent",
  "send_message", "followup_task", "interrupt_agent", "list_agents", "wait_agent", "sleep", "tool_search", "web_search",
  "run", "imagegen", "read_file", "list_dir", "grep_files", "js_repl"]);
const NAMESPACES: ReadonlySet<string> = new Set(["functions", "room", "multi_agent_v1", "collaboration", "clock", "web", "image_gen", "mcp"]);
const ROLES: ReadonlySet<string> = new Set(["user", "system", "developer", "tool"]);
const PART_TYPES: ReadonlySet<string> = new Set(["output_text", "refusal", "input_text", "output_audio", "input_image",
  "input_audio", "input_file", "reasoning_text", "summary_text"]);
const STATUSES: ReadonlySet<string> = new Set(["in_progress", "incomplete", "failed", "queued", "searching", "generating", "cancelled"]);
const known = (set: ReadonlySet<string>, v: unknown): string | null => typeof v === "string" && set.has(v) ? v : null;

/** The request fields an error's parameter may name, as the Responses Lite and standard requests carry them. */
const FIELD_NAMES: ReadonlySet<string> = new Set(["model", "input", "tools", "tool_choice", "parallel_tool_calls",
  "reasoning", "effort", "context", "summary", "store", "stream", "include", "prompt_cache_key", "text", "verbosity",
  "format", "instructions", "max_output_tokens", "service_tier", "previous_response_id", "metadata", "client_metadata",
  "id", "type", "role", "content", "phase", "name", "namespace", "description", "parameters", "strict", "arguments",
  "call_id", "output", "status", "encrypted_content", "internal_chat_message_metadata_passthrough", "turn_id",
  "create_time", "content_item_kinds", "content_item_metadata", "provenance"]);
/**
 * A request field's path made of `FIELD_NAMES` and small indexes, in its canonical form: its names, and `[]` for an
 * index whatever it was (`input[3].id` is `input[].id`); else null.
 */
export function fieldPath(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 64) return null;
  const parts = v.split(".").map((part) => /^([a-z_]+)(\[\d{1,3}\])?$/.exec(part));
  if (parts.length > 4 || !parts.every((field) => field !== null && FIELD_NAMES.has(field[1]!))) return null;
  return parts.map((field) => field![1] + (field![2] ? "[]" : "")).join(".");
}

/**
 * The models a failure line names: those AgenC runs and those a ChatGPT plan's catalog listed (a tester's Linux PC,
 * 2026-12-02), and their dated snapshots. Any other model is not named.
 */
const MODEL_NAMES: ReadonlySet<string> = new Set([...PLAN_MODELS, GUEST_MODEL, "gpt-6.2-sol", "gpt-6.2-astra",
  "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-reserve", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  "codex-auto-review"]);
/**
 * A model's label: its name when it is one of `MODEL_NAMES` (in any case), the model's own name for a dated snapshot of
 * one, whatever its date; else null.
 */
export function modelName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.toLowerCase();
  if (MODEL_NAMES.has(name)) return name;
  const base = /^(.+)-\d{4}-\d{2}-\d{2}$/.exec(name)?.[1];
  return base !== undefined && MODEL_NAMES.has(base) ? base : null;
}

// How the pinned Codex 0.173.0 reads an answer of the Responses route, Lite or not (its public source, codex-rs):
// - It asks for `text/event-stream` (codex-api/src/endpoint/responses.rs:187) and reads whatever body comes as an event
//   stream, never looking at its content type (codex-api/src/sse/responses.rs:614, eventsource-stream); the body comes
//   decompressed (reqwest with gzip and zstd, http-client/Cargo.toml:16).
// - Each event's `data` is one JSON object named by its own `type` field, never by the `event:` line; data that is not
//   such an object is skipped (sse/responses.rs:655).
// - Each `response.output_item.done` carries one whole item, taken in the order it arrives (sse/responses.rs:409): an
//   assistant `message` of `output_text` parts (with a `phase`: commentary, partial_answer or final_answer), a
//   `reasoning` item, or a `function_call` (its `name`, `namespace`, `call_id` and `arguments`, a JSON string). Deltas,
//   added items, content parts and metadata events only show progress (sse/responses.rs:563, 576).
// - `response.completed` ends the answer and nothing after it is read (sse/responses.rs:474, 695). Its `response`
//   carries `usage` and may carry `end_turn`: false asks for one more request in the same turn
//   (core/src/session/turn.rs:3825). `response.incomplete` is an error, but for an `interrupted` one, which is read as
//   finished with `end_turn` false (sse/responses.rs:487, 533); `response.failed` is an error.
// - The model that ran is named by the route's `openai-model` header or by an event's `response.headers`; the
//   response's own `model` field is not read (sse/responses.rs:41, 200).
// - An `error` event ends the answer only for the codes Codex knows (codex-api/src/error.rs:95,
//   sse/responses_error.rs:31); any other is a notice, and reading goes on.
const TERMINAL = ["completed", "incomplete", "failed"].map((status) => "response." + status);
/** The `error` codes that end an answer in Codex 0.173.0 (codex-api/src/error.rs:95, sse/responses_error.rs:31). */
const TERMINAL_ERRORS: ReadonlySet<string> = new Set([
  "insufficient_quota", "credit_balance_exhausted", "usage_not_included", "invalid_prompt", "misalignment_policy_violation",
  "api_key_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_spend_limit_exceeded",
  "inference_hook_denied", "context_length_exceeded", "invalid_access_program", "unsupported_access_program",
  "content_policy_violation", "cyber_policy", "bio_policy", "access_program_not_enabled", "budget_reached",
  "audio_too_large", "audio_too_short", "invalid_audio", "invalid_audio_data", "invalid_audio_format",
  "missing_audio_sample_rate", "flex_unavailable", "model_not_found", "policy_capacity_unavailable",
  "server_is_overloaded",
]);
/**
 * The words a provider's error may name that a failure line says as themselves: the codes Codex knows as terminal, the
 * Responses API's error codes and types, and why a response is cut short. Any other is not said at all (a value that
 * is no fixed word could be an id or a secret, whatever it looks like).
 */
const PROVIDER_WORDS: ReadonlySet<string> = new Set([...TERMINAL_ERRORS,
  "invalid_request_error", "authentication_error", "permission_error", "not_found_error", "rate_limit_error",
  "server_error", "api_error", "conflict_error", "unprocessable_entity_error", "invalid_api_key", "insufficient_quota",
  "unsupported_parameter", "unsupported_value", "invalid_value", "invalid_type", "missing_required_parameter",
  "unknown_parameter", "invalid_request", "invalid_json", "invalid_prompt", "invalid_encrypted_content",
  "invalid_function_parameters", "invalid_image", "image_parse_error", "string_above_max_length",
  "array_above_max_length", "empty_array", "integer_above_max_value", "integer_below_min_value",
  "previous_response_not_found", "rate_limit_exceeded", "usage_limit_reached", "model_deprecated", "unsupported_model",
  "account_deactivated", "organization_deactivated", "max_output_tokens", "max_tokens", "content_filter", "interrupted",
]);
/** An error's code or type, or why a response was cut short, when it is one of `PROVIDER_WORDS`; else null. */
export const codeWord = (v: unknown): string | null => typeof v === "string" && PROVIDER_WORDS.has(v) ? v : null;
/**
 * The most an upstream reason may hold, so that every line it is said in stays within 200 characters, whole: the longest
 * is the job program's (`noDeliveryLine(modelRequestFailure(reason))`, jobFailure.ts), 200 at most; the room's check
 * says it after `PLAN_PROBE_FAILED` (166 at most) and Settings after its own words (158 at most).
 */
export const REASON_CHARS = 109;

/** One event of a stream: its `event:` name, its `data:` lines joined (null for none), and where it stands in the text. */
interface StreamEvent {
  name: string;
  data: string | null;
  start: number;
  end: number;
}

/**
 * An event stream read as the standard says and Codex's reader takes it: a line ends with CRLF, LF or CR, a blank line
 * ends an event, `data:` lines are joined with a newline (one space after the colon dropped), `event:` names the
 * event, a line that starts with a colon is a comment, and any other field is left out. It is given the whole text read
 * so far each time and hands each event on once, only after its blank line: an event the stream ended inside is
 * never handed on (`unfinished` says there was one), as the standard and Codex's reader leave it. Text that is read and
 * belongs to no open event may be cut off in between (`rest`).
 */
class EventReader {
  #at = 0;
  #line = 0;
  #name = "";
  #data: string[] | null = null;
  /** Where the event that is being read began. */
  #begun = 0;
  /** True once the stream ended inside an event: a field with no blank line after it. */
  unfinished = false;

  read(text: string, ended = false): StreamEvent[] {
    const events: StreamEvent[] = [];
    let i = this.#at;
    for (; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c !== 10 && c !== 13) continue;
      // A CR read last may begin a CRLF: wait for what follows it.
      if (c === 13 && i + 1 === text.length && !ended) break;
      const line = text.slice(this.#line, i);
      if (this.#data === null && this.#name === "") this.#begun = this.#line;
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      this.#line = i + 1;
      if (line === "") this.#dispatch(i + 1, events);
      else this.#field(line);
    }
    this.#at = i;
    if (ended) {
      // An event begun: a field read, or a `data` or `event` line with no end. Other text is no event.
      const rest = text.slice(this.#line);
      this.unfinished = this.#data !== null || this.#name !== "" || /^(?:data|event)(?::|$)/.test(rest);
      this.#line = this.#at = text.length;
      this.#name = "";
      this.#data = null;
    }
    return events;
  }

  /** What of `text`, read so far, still belongs to an event. The next text to read begins with it. */
  rest(text: string): string {
    const from = this.#data === null && this.#name === "" ? this.#line : this.#begun;
    this.#at -= from;
    this.#line -= from;
    this.#begun = 0;
    return text.slice(from);
  }

  #field(line: string) {
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + (line[colon + 1] === " " ? 2 : 1));
    if (field === "data") (this.#data ??= []).push(value);
    else if (field === "event") this.#name = value;
  }

  #dispatch(end: number, events: StreamEvent[]) {
    if (this.#data !== null || this.#name) events.push({ name: this.#name, data: this.#data?.join("\n") ?? null, start: this.#begun, end });
    this.#name = "";
    this.#data = null;
  }
}

/** An event's data as Codex reads it: a JSON object, or null for anything Codex skips. */
function eventObject(event: StreamEvent): Record<string, unknown> | null {
  if (event.data === null) return null;
  try {
    const value: unknown = JSON.parse(event.data);
    return object(value) ? value : null;
  } catch {
    return null;
  }
}

// An error event's error: its `error` object, or the event itself (the public Responses API puts `code` on the event).
const errorOf = (event: Record<string, unknown>) => (object(event.error) ? event.error : event);
// Its code, else its error's type (never the event's own type, "error").
function errorCode(event: Record<string, unknown>): string | null {
  const error = errorOf(event);
  return codeWord(error.code) ?? (error === event ? null : codeWord(error.type));
}
/** True for an event after which Codex reads nothing more of the answer. */
function endsAnswer(event: Record<string, unknown> | null): boolean {
  if (!event) return false;
  if (event.type === "error") return TERMINAL_ERRORS.has(String(errorOf(event).code));
  return event.type === "response.failed" || (TERMINAL.includes(String(event.type)) && object(event.response));
}

/** True for a piece that only shows how far an answer is. What it brings comes again, whole, in the event that ends its item. */
const onlyProgress = (event: Record<string, unknown> | null): boolean =>
  !!event && typeof event.type === "string" && event.type.endsWith(".delta") && event.headers === undefined && event.response === undefined;

/** A decoder as a web stream pair: bytes in, bytes out. */
type BytePair = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
/** The formats an answer's bytes may still be in, by the magic number each begins with, and its content-coding names. */
const COMPRESSED = [
  // Node's gunzip reads every member of a body, one after another.
  { name: "gzip", codings: ["gzip", "x-gzip"], magic: [0x1f, 0x8b],
    decoder: (): BytePair | null => Duplex.toWeb(zlib.createGunzip()) as unknown as BytePair },
  { name: "zstd", codings: ["zstd"], magic: [0x28, 0xb5, 0x2f, 0xfd],
    decoder: (route: string, bytes: number): BytePair | null => typeof zlib.createZstdDecompress === "function" ? zstdFrames(route, bytes) : null },
] as const;

/**
 * The decoder for a body its `content-encoding` says is compressed and whose first bytes still are, or null for one
 * the runtime's fetch already decoded (or that is not compressed). Codex's HTTP client decodes gzip and zstd
 * (codex-rs/http-client/Cargo.toml:16, reqwest), and so does the Core's Node 26 fetch; a runtime whose fetch leaves
 * zstd as it came (Node 22's) gets it decoded here, as it comes and within the same bound as any answer. A runtime with
 * no zstd decoder at all says so.
 */
function compressedBy(contentEncoding: string | null, head: Uint8Array, route: string, bytes: number): BytePair | null {
  const codings = (contentEncoding ?? "").toLowerCase().split(",").map((coding) => coding.trim());
  for (const format of COMPRESSED) {
    if (!format.codings.some((coding) => codings.includes(coding)) || !format.magic.every((byte, i) => head[i] === byte)) continue;
    const decoder = format.decoder(route, bytes);
    if (!decoder) throw new AnswerProblem(route + "'s answer came compressed with " + format.name + ", which this computer's Node cannot read");
    return decoder;
  }
  return null;
}

/** A piece of one zstd frame's bytes, in order, and whether its frame ends with it. */
export interface ZstdPiece {
  bytes: Uint8Array;
  end: boolean;
}

/**
 * A zstd body cut where each frame ends as its bytes come, without decoding any or holding more than one header field
 * (RFC 8878 3.1: a magic number, a frame header, blocks up to the last one, a checksum when its header says so). A
 * skippable frame's bytes are left out and counted (`skipped`). Bytes that are not zstd frames throw.
 */
export class ZstdFrames {
  private step: "magic" | "size" | "descriptor" | "header" | "block" | "checksum" | "over" = "magic";
  private field: number[] = [];
  private need = 4;
  /** Bytes to pass over: a block's content, or a skippable frame's data. */
  private over = 0;
  private skipping = false;
  private checksum = 0;
  private last = false;
  /** The bytes of skippable frames so far, which decode to nothing. */
  skipped = 0;

  /** True between frames: none begun and not ended. */
  get between(): boolean {
    return this.step === "magic" && this.field.length === 0;
  }

  /** The pieces of frames `chunk` holds, in order. */
  push(chunk: Uint8Array): ZstdPiece[] {
    const pieces: ZstdPiece[] = [];
    let parts: Uint8Array[] = [];
    // Where this chunk's run of a zstd frame's bytes began, -1 while none runs (a magic number not read whole yet, or a
    // skippable frame).
    let from = this.step !== "magic" && !this.skipping ? 0 : -1;
    for (let at = 0; at < chunk.length;) {
      let ended: boolean;
      if (this.step === "over") {
        const n = Math.min(this.over, chunk.length - at);
        at += n;
        this.over -= n;
        if (this.skipping) this.skipped += n;
        ended = this.over === 0 && this.passed();
      } else {
        this.field.push(chunk[at++]!);
        if (this.field.length < this.need) continue;
        const field = this.field;
        this.field = [];
        const opening = this.step === "magic";
        ended = this.read(field);
        // A zstd frame's bytes go to its decoder from its magic number on, read whole only now.
        if (opening && !this.skipping) {
          parts.push(Uint8Array.from(field));
          from = at;
        }
      }
      if (!ended) continue;
      if (from >= 0) parts.push(chunk.subarray(from, at));
      if (!this.skipping) pieces.push({ bytes: Buffer.concat(parts), end: true });
      parts = [];
      from = -1;
      this.skipping = false;
      this.expect("magic", 4);
    }
    if (from >= 0 && from < chunk.length) parts.push(chunk.subarray(from));
    if (parts.length) pieces.push({ bytes: Buffer.concat(parts), end: false });
    return pieces;
  }

  // Takes the header field just read; true when it ends its frame.
  private read(field: number[]): boolean {
    const word = field.reduce((sum, byte, i) => sum + byte * 2 ** (8 * i), 0);
    switch (this.step) {
      case "magic":
        if (word >= 0x184d2a50 && word <= 0x184d2a5f) {
          this.skipping = true;
          return this.expect("size", 4);
        }
        if (word !== 0xfd2fb528) throw new Error("not a zstd frame");
        return this.expect("descriptor", 1);
      case "size":
        return this.pass(word);
      case "descriptor": {
        if (word & 0x08) throw new Error("a zstd frame header with its reserved bit set");
        const single = (word >> 5) & 1;
        this.checksum = word & 0x04 ? 4 : 0;
        this.last = false;
        const rest = (single ? 0 : 1) + [0, 1, 2, 4][word & 3]! + [single, 2, 4, 8][word >> 6]!;
        return rest ? this.expect("header", rest) : this.expect("block", 3);
      }
      case "header":
        return this.expect("block", 3);
      case "block": {
        const type = (word >> 1) & 3;
        if (type === 3) throw new Error("a zstd block of the reserved type");
        this.last = (word & 1) === 1;
        // A raw or compressed block's content is its size; a run-length block's is the one byte it repeats.
        return this.pass(type === 1 ? 1 : word >>> 3);
      }
      default:
        return true;
    }
  }

  private expect(step: "magic" | "size" | "descriptor" | "header" | "block" | "checksum", need: number): false {
    this.step = step;
    this.need = need;
    return false;
  }

  // Passes over `n` bytes, a block's content or a skippable frame's data; with none, what follows them comes at once.
  private pass(n: number): boolean {
    this.step = "over";
    this.over = n;
    return n === 0 && this.passed();
  }

  // What follows bytes passed over: a skippable frame's end, else the next block, the checksum or the frame's end.
  private passed(): boolean {
    if (this.skipping || (this.last && !this.checksum)) return true;
    return this.last ? this.expect("checksum", 4) : this.expect("block", 3);
  }
}

/**
 * A zstd body decoded as it comes, however many frames it has (a Node before 24.22 decodes only a body's first): each
 * frame by a decoder of its own, which gives on what it decodes as its blocks come, so the answer's reader can stop at
 * the event that ends it while the frame is still open. No more than `bytes` of it, decoded or skipped.
 */
function zstdFrames(route: string, bytes: number): BytePair {
  const frames = new ZstdFrames();
  const larger = () => new AnswerProblem(route + "'s answer was larger than the room reads");
  const unreadable = () => new AnswerProblem(route + "'s answer could not be read");
  let decoder: zlib.ZstdDecompress | null = null;
  let decoded = 0;
  let failure: AnswerProblem | null = null;
  let stopped = false;
  let controller: TransformStreamDefaultController<Uint8Array>;
  const open = () => {
    const frame = zlib.createZstdDecompress();
    frame.on("data", (out: Buffer) => {
      decoded += out.length;
      if (decoded > bytes) failure ??= larger();
      try {
        if (!failure) controller.enqueue(out);
      } catch {
        // The answer's reader has stopped.
        stopped = true;
      }
      if (failure || stopped) frame.destroy();
    });
    frame.on("error", () => {
      failure ??= unreadable();
    });
    return frame;
  };
  // Gives `piece` to its frame's decoder: settled once the decoder took it, or with the frame's last piece, once the
  // frame is decoded whole (or the decoder stopped).
  const decode = (piece: ZstdPiece) => new Promise<void>((resolve) => {
    const frame = (decoder ??= open());
    const settle = () => {
      frame.off("close", settle);
      resolve();
    };
    frame.once("close", settle);
    if (!piece.end) return void frame.write(piece.bytes, settle);
    decoder = null;
    frame.end(piece.bytes);
  });
  return new TransformStream<Uint8Array, Uint8Array>({
    start(started) {
      controller = started;
    },
    async transform(chunk) {
      let pieces: ZstdPiece[];
      try {
        pieces = frames.push(chunk);
      } catch {
        throw unreadable();
      }
      if (frames.skipped > bytes) throw larger();
      for (const piece of pieces) {
        if (stopped) return;
        await decode(piece);
        if (failure) throw failure;
      }
    },
    flush() {
      if (failure) throw failure;
      // A body that ends inside a frame is not one.
      if (!frames.between || decoder) throw unreadable();
    },
    cancel() {
      stopped = true;
      decoder?.destroy();
    },
  });
}

/**
 * A provider's answer stream, read up to and with the event that ends it (as Codex reads it: nothing after that event
 * counts), and at most `bytes` of it once decoded (`compressedBy`). Of the pieces that only show how far an answer is, one
 * of each kind is kept, so that an answer of any length fits. A provider that says nothing for `silenceMs` is given up.
 * What goes wrong is an `AnswerProblem` naming `route`, a `LostAnswer` when the answer did not come to its end.
 */
export async function streamText(response: Response, bytes = STREAM_LIMIT, route = "ChatGPT", silenceMs = SILENCE_MS): Promise<string> {
  const raw = response.body?.getReader();
  if (!raw) throw new AnswerProblem(route + "'s answer had no body");
  const read = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new LostAnswer(route + "'s answer stopped arriving")), silenceMs); });
    try {
      return await Promise.race([reader.read(), silence]);
    } catch (error) {
      if (error instanceof AnswerProblem || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))) throw error;
      // A decoder's own refusal (zlib's Z_ and ZSTD_ codes): the bytes are not what their coding says.
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string" && /^(?:Z|ZSTD)_/.test(code)) throw new AnswerProblem(route + "'s answer could not be read");
      throw new LostAnswer(route + "'s answer stopped arriving");
    } finally {
      clearTimeout(timer);
    }
  };
  let reader: ReadableStreamDefaultReader<Uint8Array> = raw;
  try {
    // The first bytes say whether the body is still compressed; they go on to whoever reads it.
    const head: Uint8Array[] = [];
    let headSize = 0, ended = false;
    while (headSize < 4) {
      const next = await read(raw);
      if (next.done) { ended = true; break; }
      head.push(next.value);
      headSize += next.value.length;
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of head) controller.enqueue(chunk);
        if (ended) controller.close();
      },
      async pull(controller) {
        const next = await raw.read();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      cancel: (reason) => raw.cancel(reason),
    });
    const pair = compressedBy(response.headers.get("content-encoding"), Buffer.concat(head), route, READ_LIMIT);
    reader = (pair ? body.pipeThrough(pair) : body).getReader();
    const text8 = new TextDecoder("utf-8", { fatal: true });
    const events = new EventReader();
    const shown = new Set<unknown>();
    // What is kept of the answer, the text of the event that is still coming, and how much went by that was neither an event
    // nor a piece of one.
    let kept = "", text = "", idle = 0, size = 0;
    while (true) {
      const { done, value } = await read(reader);
      if (done) return kept + text + decode(text8, undefined, route);
      size += value.length;
      text += decode(text8, value, route);
      let from = 0;
      for (const event of events.read(text)) {
        const data = eventObject(event);
        const progress = onlyProgress(data) && shown.size === shown.add(data!.type).size;
        if (!progress) kept += text.slice(event.start, event.end);
        idle += event.start - from;
        from = event.end;
        if (endsAnswer(data)) return kept;
      }
      const rest = events.rest(text);
      idle += text.length - rest.length - from;
      text = rest;
      if (kept.length + idle + text.length > bytes || size > READ_LIMIT) throw new AnswerProblem(route + "'s answer was larger than the room reads");
    }
  } finally {
    await reader.cancel().catch(() => {});
    if (reader !== raw) await raw.cancel().catch(() => {});
  }
}
function decode(decoder: InstanceType<typeof TextDecoder>, value: Uint8Array | undefined, route: string): string {
  try {
    return value === undefined ? decoder.decode() : decoder.decode(value, { stream: true });
  } catch {
    throw new AnswerProblem(route + "'s answer could not be read");
  }
}

// Every value of a header that names a model, in order, to `each`: a list's every element at any depth, and each part of
// a comma-separated value. Read with a list of its own, not by recursion: no answer's depth or size can overflow the stack.
function eachHeaderValue(value: unknown, each: (name: unknown) => void): void {
  const left: unknown[] = [value];
  while (left.length) {
    const next = left.pop();
    if (Array.isArray(next)) for (let i = next.length - 1; i >= 0; i--) left.push(next[i]);
    else if (typeof next === "string") for (const part of next.split(",")) each(part.trim());
    else each(next);
  }
}

// The models an event declares, to `each`: every value of `openai-model` or `x-openai-model`, any case, in its
// `response.headers` and its own `headers` (where Codex reads them, sse/responses.rs:200, 300), and its response's
// `model` field.
function eachDeclaredModel(event: Record<string, unknown>, each: (name: unknown) => void): void {
  const named = (headers: unknown) => {
    if (object(headers)) for (const [name, value] of Object.entries(headers)) if (/^(?:x-)?openai-model$/i.test(name)) eachHeaderValue(value, each);
  };
  const response = object(event.response) ? event.response : {};
  named(response.headers);
  named(event.headers);
  if (response.model != null) each(response.model);
}

/** How an answer is read: who answered, its route's own model header and content type, and whether it is a Lite answer. */
export interface AnswerRead {
  /** The route's `openai-model` header, or null when it sent none. */
  served?: string | null;
  route?: string;
  /** The answer's content type, said only when it cannot be read. */
  kind?: string | null;
  /** A Responses Lite answer: its items are only those its `response.output_item.done` events give. */
  lite?: boolean;
}

/**
 * The response that ends an answer stream, run by `model` only, with the items the stream gave. Every model the answer
 * declares must be `model` (or its dated snapshot): each value of the route's `openai-model` header (`served`), of the
 * model headers its events carry, and every response's `model` field; an answer that declares none is refused. The
 * items are the ones each `response.output_item.done` gives: a Lite answer's in the order they came, as Codex takes them,
 * and a standard answer's by their `output_index`, which each must have, as AgenC has always read them. Only on the
 * standard route, an answer with none falls back to the response's own `output`, none when it has none (a Lite answer
 * never does). `reported_items` says whether the answer reported any item at all, delivered or not. Data that is
 * not a JSON object is skipped, an `error` notice Codex does not know as terminal is passed over, an event the stream
 * ended inside does not count, and nothing after the end counts. An `interrupted` incomplete response is a finished one
 * with `end_turn` false, as in Codex; an `end_turn` of null is none, as Codex reads it (`Option<bool>`,
 * sse/responses.rs:119), and any other that is not true or false is unreadable. What is wrong is an
 * `AnswerProblem` naming `route` (who answered), with what kind of answer it was: a `LostAnswer` for a stream that ended
 * before its answer did.
 */
export function completed(sse: string, model: string, read: AnswerRead = {}): Record<string, unknown> {
  const { served = null, route = "ChatGPT", kind = null, lite = false } = read;
  let final: Record<string, unknown> | undefined;
  let status = "", interrupted = false;
  let notice: string | null | undefined;
  const done: { index: unknown; item: unknown }[] = [];
  // Every model the answer declares, checked as it is read: the first that is not `model` is kept to be named.
  const declared = { count: 0, other: undefined as unknown, mismatch: false };
  const declare = (name: unknown) => {
    declared.count++;
    if (declared.mismatch || servedBy(name, model)) return;
    declared.other = name;
    declared.mismatch = true;
  };
  if (served !== null) eachHeaderValue(served, declare);
  const unread = (what: string, shape = answerShape(sse, kind)) => new AnswerProblem(withShape(route + "'s answer " + what, shape));
  for (const raw of new EventReader().read(sse, true)) {
    const event = eventObject(raw);
    if (!event) continue;
    eachDeclaredModel(event, declare);
    if (event.type === "error") {
      const code = errorCode(event);
      if (endsAnswer(event)) throw new AnswerProblem(route + "'s answer reported an error" + (code ? ": " + code : ""));
      notice ??= code;
      continue;
    }
    if (event.type === "response.output_item.done") {
      // An event with no item gives none, as in Codex; an item the room cannot take is refused after (`guestStream`),
      // where Codex would leave it out.
      if (event.item !== undefined && event.item !== null) done.push({ index: event.output_index, item: event.item });
      continue;
    }
    if (event.type === "response.failed") {
      const error = object(event.response) && object(event.response.error) ? event.response.error : {};
      const code = codeWord(error.code) ?? codeWord(error.type);
      throw new AnswerProblem(route + "'s answer failed" + (code ? ": " + code : ""));
    }
    if (endsAnswer(event)) {
      final = event.response as Record<string, unknown>;
      const details = object(final.incomplete_details) ? final.incomplete_details : {};
      interrupted = event.type === "response.incomplete" && details.reason === "interrupted";
      status = event.type === "response.completed" || interrupted ? "completed" : "incomplete";
      break;
    }
  }
  if (!final) {
    if (notice !== undefined) throw new AnswerProblem(route + "'s answer reported an error" + (notice ? ": " + notice : ""));
    const shape = answerShape(sse, kind), { message } = unread("ended before it finished", shape);
    // Another body in place of a stream comes again the same.
    throw new (declared.mismatch || (shape.body !== null && sse.trim()) ? AnswerProblem : LostAnswer)(message);
  }
  if (!declared.count) throw new AnswerProblem(route + "'s answer came from another model (unnamed)");
  if (declared.mismatch) {
    // A model AgenC knows is named; any other is not said at all.
    const named = modelName(declared.other);
    throw new AnswerProblem(route + "'s answer came from another model" + (named ? " (" + named + ")" : ""));
  }
  // Two items at one position is not an answer Codex's route sends.
  const indexes = done.flatMap((d) => natural(d.index) ? [d.index] : []);
  if (new Set(indexes).size !== indexes.length) throw unread("could not be read");
  if (!lite && indexes.length !== done.length) throw unread("could not be read");
  const items = lite ? done : [...done].sort((a, b) => (a.index as number) - (b.index as number));
  if (final.end_turn != null && typeof final.end_turn !== "boolean") throw unread("could not be read");
  const endTurn = interrupted ? false : typeof final.end_turn === "boolean" ? final.end_turn : undefined;
  const output = done.length || lite ? items.map((d) => d.item) : final.output === undefined ? [] : final.output;
  const reported = done.length > 0 || (Array.isArray(final.output) && final.output.length > 0);
  const answer: Record<string, unknown> = { ...final, status, output, reported_items: reported };
  delete answer.end_turn;
  if (endTurn !== undefined) answer.end_turn = endTurn;
  return answer;
}

/** What kind of answer came back: its content type, its events' and its items' labels. Never content or ids. */
interface AnswerShape {
  kind: string;
  /** The labels of its events and of its items, each once, in the order first seen: from fixed sets, so few. */
  events: string[];
  count: number;
  items: string[];
  body: string | null;
  /** The stream ended inside an event. */
  unfinished: boolean;
}

/** An event's label from its data: its type's, else what its data is. */
function dataLabel(raw: StreamEvent): string {
  if (raw.data === null) return raw.name ? eventLabel(raw.name) : "unnamed";
  if (raw.data === "[DONE]") return "[DONE]";
  let value: unknown;
  try {
    value = JSON.parse(raw.data);
  } catch {
    return "not JSON";
  }
  return object(value) ? eventLabel(value.type) : "untyped";
}

/** The shape of `sse`, an answer whose content type was `kind`, for a failure line: one pass over it. */
export function answerShape(sse: string, kind: string | null): AnswerShape {
  const events = new Set<string>(), items = new Set<string>();
  const item = (v: unknown) => items.add(object(v) ? itemLabel(v.type) : "unreadable item");
  let count = 0;
  const reader = new EventReader();
  for (const raw of reader.read(sse, true)) {
    count++;
    events.add(dataLabel(raw));
    const event = eventObject(raw);
    if (!event) continue;
    if (event.type === "response.output_item.added" || event.type === "response.output_item.done") item(event.item);
    // A response's own list, as far as one label of each kind can come from it.
    if (object(event.response) && Array.isArray(event.response.output)) for (const v of event.response.output.slice(0, 64)) item(v);
  }
  return { kind: contentLabel(kind), events: [...events], count, items: [...items],
    body: count || reader.unfinished ? null : bodyKind(sse), unfinished: reader.unfinished };
}

// A body that held no events, in a few words.
function bodyKind(text: string): string {
  if (!text.trim()) return "an empty body";
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) return "a JSON array";
    if (!object(value)) return "a JSON value";
    if (value.object === "response") return "a JSON response";
    return object(value.error) ? "a JSON error" : "a JSON object";
  } catch {
    return "no events in " + Buffer.byteLength(text) + " bytes";
  }
}

/**
 * `shape` in at most `budget` characters: the most of it that fits, from every event label and item type down to their
 * counts, then the content type alone; empty when even that does not fit. `noItems` says when there are none (a line
 * about the items says it already). Its lists are short (fixed labels), so the choice is too.
 */
function describeShape(shape: AnswerShape, budget: number, noItems: boolean): string {
  const list = (names: string[], keep: number) =>
    "[" + names.slice(0, keep).join(", ") + (names.length > keep ? ", and " + (names.length - keep) + " more" : "") + "]";
  const events = (keep: number | null) => !shape.count ? shape.body :
    shape.count + (shape.count === 1 ? " event" : " events") + (keep === null ? "" : " " + list(shape.events, keep));
  const items = (named: boolean) => !shape.items.length ? (shape.count && noItems ? "no items" : null)
    : named ? "items " + list(shape.items, shape.items.length) : shape.items.length + (shape.items.length === 1 ? " item type" : " item types");
  const render = (keep: number | null, named: boolean, unfinished = shape.unfinished) =>
    [shape.kind, events(keep), items(named), unfinished ? "an unfinished event" : null].filter((part) => part !== null).join(", ");
  const candidates = [
    ...shape.events.map((_, i) => render(shape.events.length - i, true)),
    ...shape.events.map((_, i) => render(shape.events.length - i, false)),
    render(null, true), render(null, false), render(null, false, false), shape.kind,
  ];
  return candidates.find((text) => text.length <= budget) ?? "";
}

/**
 * `line` with what kind of answer came back, as much of it as fits in an upstream reason (`REASON_CHARS`). `noItems`
 * false leaves out that there were none, for a line that says what the items were.
 */
export function withShape(line: string, shape: AnswerShape, noItems = true): string {
  const said = describeShape(shape, REASON_CHARS - line.length - 3, noItems);
  return said ? line + " (" + said + ")" : line;
}

// A reasoning item the host may carry back: the provider's own, with its encrypted content, or null for one the host cannot
// check (it is then left out, as before 0.1.23). A standard request carries it as it came, a Lite one in Codex's form.
function keptReasoning(raw: Record<string, unknown>, lite: boolean): Record<string, unknown> | null {
  const summary = raw.summary ?? [];
  if (
    !validId(raw.id) ||
    typeof raw.encrypted_content !== "string" || Buffer.byteLength(raw.encrypted_content) > 8 * 1024 * 1024 ||
    !Array.isArray(summary) ||
    !summary.every((part) => object(part) && part.type === "summary_text" && typeof part.text === "string")
  )
    return null;
  if (!lite) return raw;
  return { type: "reasoning", id: raw.id, summary: summary.map((part) => ({ type: "summary_text", text: part.text })),
    content: null, encrypted_content: raw.encrypted_content };
}

/** The most characters of an answer that the room's stream also carries in pieces. */
const LONG_TEXT = 32 * 1024;

/**
 * Why an answer's items cannot reach the room: what the item is, in fixed labels only (`itemPhrase`, the known tools,
 * namespaces, roles, part types and statuses), for the job's failure line. `empty` when the answer held no item the
 * room could be given at all.
 */
export class ItemProblem extends Error {
  constructor(message: string, readonly empty = false) {
    super(message);
  }
}

// Recreate the events the pinned app-server consumes. Provider IDs and headers stay on the host: on a Lite job the host
// keeps each model item's id and namespace, and the reasoning before it, under the id the room gets (`upstream`), for
// the next request. `endTurn` (the route's `end_turn`) goes to the room's Codex, which makes one more request in the
// same turn when it is false: then an answer with no item but reasoning, or none at all, passes as that continuation,
// metered like any other, its reasoning kept for the next request (`pending`), as Codex takes it. Otherwise an answer
// with no item the room can be given, and what the room cannot be given, is an `ItemProblem`.
export function guestStream(output: unknown, call: number, usage: object, plan: boolean, endTurn?: boolean, lite = false) {
  if (!Array.isArray(output)) throw new ItemProblem("no items", true);
  const upstream: [string, KeptItem][] = [];
  // Reasoning goes back where it came: before the item that followed it.
  let reasoning: Record<string, unknown>[] = [];
  const thoughts = (raw: unknown): boolean => {
    if (!object(raw) || raw.type !== "reasoning") return false;
    const kept = keptReasoning(raw, lite);
    if (kept) reasoning.push(kept);
    return true;
  };
  const items = output
    .flatMap((raw) => {
      if (thoughts(raw)) return [];
      const before = reasoning;
      reasoning = [];
      return [{ raw, before }];
    })
    .map(({ raw, before }, i) => {
      if (!object(raw)) throw new ItemProblem("an item the room cannot read");
      if (raw.status != null && raw.status !== "completed")
        throw new ItemProblem(itemPhrase(raw.type) + " that is " + (known(STATUSES, raw.status) ?? "not completed"));
      const id = "item_" + call + "_" + i;
      const kept: KeptItem = { raw, ...(validId(raw.id) && { id: raw.id }), ...(before.length > 0 && { reasoning: before }) };
      if (raw.type === "function_call" && raw.name === "room_shell") {
        if (raw.namespace != null && !(plan && (raw.namespace === "room" || raw.namespace === "functions"))) {
          const namespace = known(NAMESPACES, raw.namespace);
          throw new ItemProblem("a room_shell call in another namespace" + (namespace ? " (" + namespace + ")" : ""));
        }
        if (!validId(raw.call_id)) throw new ItemProblem("a room_shell call with a call id the room does not take");
        let args: string;
        try {
          args = command(raw.arguments);
        } catch {
          throw new ItemProblem("a room_shell call with arguments the room does not take");
        }
        upstream.push([id, { ...kept, ...(typeof raw.namespace === "string" && { namespace: raw.namespace }) }]);
        return { id, type: "function_call" as const, name: "room_shell", call_id: raw.call_id, arguments: args, status: "completed" };
      }
      if (raw.type !== "message") {
        const name = raw.name == null ? null : known(TOOL_NAMES, raw.name) ?? "another tool";
        throw new ItemProblem(itemPhrase(raw.type) + (name ? " for " + name : "") + " the room does not run");
      }
      if (raw.role !== "assistant") throw new ItemProblem("a message from " + (known(ROLES, raw.role) ?? "another role"));
      if (!Array.isArray(raw.content)) throw new ItemProblem("a message the room cannot read");
      let phase: ReturnType<typeof messagePhase>;
      try {
        phase = messagePhase(raw.phase);
      } catch {
        throw new ItemProblem("a message with a phase the room does not know");
      }
      const content = raw.content.map((b) => {
        if (!object(b) || b.type !== "output_text" || typeof b.text !== "string")
          throw new ItemProblem("a message part of " + (object(b) && known(PART_TYPES, b.type) ? "type " + b.type : "another type"));
        return { type: "output_text", text: b.text, annotations: [] };
      });
      upstream.push([id, kept]);
      return { id, type: "message" as const, role: "assistant", status: "completed", ...phase, content };
    });
  if (!items.length && endTurn !== false) throw new ItemProblem(output.length ? "only reasoning" : "no items", true);
  const events: { type: string; sequence_number: number }[] = [];
  let sequence = 0;
  const emit = (type: string, fields: object) =>
    events.push({ type, sequence_number: sequence++, ...fields });
  const response = { id: "resp_room_" + call, object: "response", model: GUEST_MODEL };
  emit("response.created", { response: { ...response, status: "in_progress", output: [] } });
  for (const [index, item] of items.entries()) {
    const loc = { output_index: index, item_id: item.id };
    emit("response.output_item.added", {
      ...loc,
      item: { ...item, status: "in_progress", ...(item.type === "message" ? { content: [] } : { arguments: "" }) },
    });
    if (item.type === "message") {
      // The pieces only show how far an answer is, and Codex takes the whole item. A long one is not sent four times over.
      if (item.content.reduce((sum, part) => sum + part.text.length, 0) <= LONG_TEXT) for (const [j, part] of item.content.entries()) {
        emit("response.content_part.added", { ...loc, content_index: j, part: { ...part, text: "" } });
        emit("response.output_text.delta", { ...loc, content_index: j, delta: part.text });
        emit("response.output_text.done", { ...loc, content_index: j, text: part.text });
        emit("response.content_part.done", { ...loc, content_index: j, part });
      }
    } else {
      emit("response.function_call_arguments.done", { ...loc, arguments: item.arguments });
    }
    emit("response.output_item.done", { ...loc, item });
  }
  const long = items.some((item) => item.type === "message" && item.content.reduce((sum, part) => sum + part.text.length, 0) > LONG_TEXT);
  emit("response.completed", { response: { ...response, status: "completed", output: long ? [] : items, usage,
    ...(endTurn !== undefined && { end_turn: endTurn }) } });
  const body = events
    .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
    .join("");
  return { items, events, body, upstream, pending: items.length ? [] : reasoning };
}
