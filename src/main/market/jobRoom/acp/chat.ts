// The room's side of a Chat Completions request: what its agent may ask, and what it gets back.
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { count, object } from "./profiles.js";
import { MOST_MESSAGES, type RoomRequest, type RoomTurn } from "./turns.js";

function bad(): never {
  throw new Error("Unsupported room model data.");
}
function stringContent(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v) || !v.every((b) => object(b) && b.type === "text" && typeof b.text === "string"))
    return bad();
  return v.map((b) => b.text).join("\n");
}
const CALL_ID = /^call_[a-f0-9]{32}$/;
/** Whether the agent's command also takes a description. */
export const allowsDescription = (id: ModelRoomAgent) => !isPiRoomAgent(id) && id !== "dsh";
/** The arguments of a command, from the room's history or from a provider's answer. */
export function commandArgs(s: unknown, description: boolean): { command: string; description?: string } {
  if (typeof s !== "string") return bad();
  const args: unknown = JSON.parse(s);
  if (
    !object(args) ||
    typeof args.command !== "string" ||
    !args.command.trim() ||
    Object.keys(args).some((k) => k !== "command" && !(description && k === "description")) ||
    (args.description !== undefined && typeof args.description !== "string")
  )
    return bad();
  return {
    command: args.command,
    ...(typeof args.description === "string" && { description: args.description }),
  };
}

/** The room's request as plain turns. `guest` is the model name in the room's image, which never leaves the host. */
export function roomChat(id: ModelRoomAgent, b: Record<string, unknown>, guest: string, tool: string): RoomRequest {
  const allowed = [
    "model",
    "messages",
    "tools",
    "stream",
    "stream_options",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "tool_choice",
    "reasoning_effort",
    "response_format",
  ];
  if (
    Object.keys(b).some((k) => !allowed.includes(k)) ||
    (b.tool_choice && !["auto", "none"].includes(String(b.tool_choice))) ||
    (b.response_format &&
      !(object(b.response_format) && ["text", "json_object"].includes(String(b.response_format.type))))
  )
    return bad();
  if (b.model !== guest || !Array.isArray(b.messages) || !b.messages.length || b.messages.length > MOST_MESSAGES) return bad();
  const turns = b.messages.map((m): RoomTurn => {
    if (!object(m) || !["system", "developer", "user", "assistant", "tool"].includes(String(m.role)))
      return bad();
    if (m.role === "tool") {
      if (typeof m.tool_call_id !== "string" || !CALL_ID.test(m.tool_call_id)) return bad();
      return { role: "tool", result: m.tool_call_id, text: stringContent(m.content) };
    }
    if (m.tool_calls !== undefined) {
      if (m.role !== "assistant" || !Array.isArray(m.tool_calls) || m.tool_calls.length !== 1) return bad();
      const t = m.tool_calls[0];
      if (
        !object(t) ||
        typeof t.id !== "string" ||
        !CALL_ID.test(t.id) ||
        t.type !== "function" ||
        !object(t.function) ||
        t.function.name !== tool
      )
        return bad();
      return { role: "assistant", text: m.content == null ? "" : stringContent(m.content),
        call: { id: t.id, args: commandArgs(t.function.arguments, allowsDescription(id)) } };
    }
    return { role: String(m.role), text: stringContent(m.content) };
  });
  // Local function descriptions come from the CLI. Only our own foreground command schema can leave the host.
  if (
    b.tools !== undefined &&
    (!Array.isArray(b.tools) ||
      !b.tools.every(
        (t) =>
          object(t) && t.type === "function" && object(t.function) && typeof t.function.name === "string",
      ))
  )
    return bad();
  const offered = b.tool_choice !== "none" && Array.isArray(b.tools) && b.tools.some((t) => t.function.name === tool);
  // The pinned CLIs offer the room tool on job turns. Their separate system prompts name sessions.
  if (!offered && (turns[0]!.role === "system" || turns[0]!.role === "developer")) return bad();
  return { turns, offered };
}

/** What the room's agent is told that its own history weighs. It keeps its history short by these numbers. */
export interface RoomUse { readonly input: number; readonly output: number }

/** An answer as the room's agent reads it: text, or one command. */
export function chatReply(model: string, tool: string, text: string, call: { id: string; args: object } | null, use: RoomUse) {
  if (!count(use.input) || !count(use.output)) return bad();
  const usage = { prompt_tokens: use.input, completion_tokens: use.output, total_tokens: use.input + use.output };
  const toolCalls = call && [{ id: call.id, type: "function", function: { name: tool, arguments: JSON.stringify(call.args) } }];
  const message = { role: "assistant", content: text, ...(toolCalls && { tool_calls: toolCalls }) };
  const finish_reason = toolCalls ? "tool_calls" : "stop";
  const header = { id: "chatcmpl-room", model, created: 0 };
  const value = { ...header, object: "chat.completion", choices: [{ index: 0, message, finish_reason }], usage };
  const delta = { ...message, ...(toolCalls && { tool_calls: toolCalls.map((t) => ({ ...t, index: 0 })) }) };
  const frames = [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason }] },
    { choices: [], usage },
  ];
  const stream =
    frames.map((f) => "data: " + JSON.stringify({ ...header, object: "chat.completion.chunk", ...f }) + "\n\n").join("") +
    "data: [DONE]\n\n";
  return { value, stream, numbers: Object.values(usage) };
}
