// The room's side of a Gemini request: what Antigravity in its room may ask, and what it gets back.
import { count, geminiModel, object } from "./profiles.js";
import type { RoomUse } from "./chat.js";
import { MOST_MESSAGES, type RoomRequest, type RoomTurn } from "./turns.js";

export const geminiTool = "run_command";
function bad(): never {
  throw new Error("Unsupported Gemini request.");
}

export function roomGemini() {
  // The CLI's history names a command by its text alone. Each one ends with the id that the host gave it.
  const issued = new Map<string, string>();
  return {
    read(b: Record<string, unknown>): RoomRequest {
      if (
        Object.keys(b).some(
          (k) =>
            !["contents", "systemInstruction", "system_instruction", "generationConfig", "tools", "toolConfig"].includes(k),
        )
      )
        return bad();
      if (!Array.isArray(b.contents) || !b.contents.length || b.contents.length > MOST_MESSAGES) return bad();
      let running: string | null = null;
      const content = (m: unknown, role: unknown): RoomTurn[] => {
        if (!object(m) || !Array.isArray(m.parts)) return bad();
        return m.parts.map((p): RoomTurn => {
          if (!object(p)) return bad();
          if (typeof p.text === "string" && Object.keys(p).every((k) => k === "text"))
            return { role: role === "model" ? "assistant" : String(role), text: p.text };
          const call = p.functionCall;
          if (role === "model" && running === null && object(call) && call.name === geminiTool && object(call.args) && typeof call.args.CommandLine === "string") {
            running = issued.get(call.args.CommandLine) ?? bad();
            return { role: "assistant", text: "", call: { id: running, args: { CommandLine: call.args.CommandLine } } };
          }
          const result = p.functionResponse;
          if (role === "user" && running !== null && object(result) && result.name === geminiTool && object(result.response)) {
            const id = running;
            running = null;
            return { role: "tool", result: id, text: JSON.stringify(result.response) };
          }
          return bad();
        });
      };
      const turns = b.contents.flatMap((m) => {
        if (!object(m) || !["user", "model"].includes(String(m.role ?? "user"))) return bad();
        // The CLI labels its command output as model content. Google expects the tool result from the user.
        const result =
          running !== null &&
          Array.isArray(m.parts) &&
          m.parts.length === 1 &&
          object(m.parts[0]) &&
          "functionResponse" in m.parts[0];
        return content(m, result ? "user" : (m.role ?? "user"));
      });
      const system = b.systemInstruction ?? b.system_instruction;
      let offered = false;
      if (b.tools !== undefined) {
        if (!Array.isArray(b.tools)) return bad();
        for (const t of b.tools) {
          if (!object(t) || Object.keys(t).some((k) => k !== "functionDeclarations" && k !== "function_declarations")) return bad();
          const list = t.functionDeclarations ?? t.function_declarations;
          if (!Array.isArray(list)) return bad();
          offered ||= list.some((f) => object(f) && f.name === geminiTool);
        }
      }
      return { turns: [...(system !== undefined ? content(system, "system") : []), ...turns], offered };
    },
    /** The command as the CLI runs it. Repeated commands stay apart by the id behind them. */
    command(id: string, bound: string): string {
      const command = bound + " # " + id;
      issued.set(command, id);
      return command;
    },
    reply(text: string, call: { command: string } | null, use: RoomUse) {
      if (!count(use.input) || !count(use.output)) return bad();
      const args = call && { CommandLine: call.command, WaitMsBeforeAsync: 10000, IsDaemon: false, toolSummary: "Run the room command" };
      const parts = [...(text || !args ? [{ text }] : []), ...(args ? [{ functionCall: { name: geminiTool, args } }] : [])];
      const usageMetadata = { promptTokenCount: use.input, candidatesTokenCount: use.output, thoughtsTokenCount: 0, totalTokenCount: use.input + use.output };
      const value = { modelVersion: geminiModel, candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts } }], usageMetadata };
      return { value, stream: "data: " + JSON.stringify(value) + "\n\n", numbers: Object.values(usageMetadata) };
    },
  };
}
