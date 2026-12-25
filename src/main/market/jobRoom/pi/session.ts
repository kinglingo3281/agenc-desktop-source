import { MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { object } from "../acp/profiles.js";
import { roomPermission } from "../connected/permission.js";

type Frame = { send?: Record<string, unknown>; done?: true; stop?: true };

export function roomPiSession(
  prompt: string,
  left: () => number,
  takeCommand: (id: string, command: string, timeoutMs: number) => boolean,
) {
  let phase: "new" | "state" | "turn" | "done" | "failed" = "new";
  let accepted = false,
    ended = false,
    frames = 0,
    commands = 0;
  let answer: string | null = null;
  let running: { id: string; command: string; allowed: boolean } | null = null;

  function abort(): Frame {
    phase = "failed";
    answer = null;
    return { send: { id: "stop", type: "abort" }, stop: true };
  }

  function confirm(msg: Record<string, unknown>): Frame {
    if (msg.method !== "confirm" || typeof msg.id !== "string" || msg.id.length > 128) return abort();
    let allowed = false;
    if (
      msg.title === "Run this job room command" &&
      typeof msg.message === "string" &&
      running &&
      !running.allowed
    ) {
      try {
        const input: unknown = JSON.parse(msg.message);
        const vote = roomPermission("Bash", { command: running.command }, left());
        allowed =
          object(input) &&
          Object.keys(input).length === 2 &&
          input.toolCallId === running.id &&
          input.command === running.command &&
          vote.behavior === "allow" &&
          takeCommand(running.id, running.command, vote.updatedInput.timeout);
      } catch {
        /* A malformed permission request gets a negative answer. */
      }
    }
    if (allowed && running) {
      running.allowed = true;
      commands++;
    }
    return { send: { type: "extension_ui_response", id: msg.id, confirmed: allowed } };
  }

  return {
    start(): Frame {
      if (phase !== "new" || left() < 1) return abort();
      phase = "state";
      return { send: { id: "state", type: "get_state" } };
    },
    receive(msg: unknown): Frame {
      if (++frames > 32768 || left() < 1 || !object(msg)) return abort();
      if (phase === "state") {
        if (
          msg.type !== "response" ||
          msg.id !== "state" ||
          msg.command !== "get_state" ||
          msg.success !== true ||
          !object(msg.data) ||
          !object(msg.data.model) ||
          msg.data.model.provider !== "room" ||
          msg.data.model.id !== "paid" ||
          msg.data.isStreaming !== false ||
          msg.data.messageCount !== 0 ||
          msg.data.pendingMessageCount !== 0 ||
          msg.data.sessionFile
        )
          return abort();
        phase = "turn";
        return {
          send: {
            id: "job",
            type: "prompt",
            message:
              "Complete this paid job in the job room. Put requested files in /work/outbox.\n\n" + prompt,
          },
        };
      }
      if (phase !== "turn") return abort();
      switch (msg.type) {
        case "response":
          if (
            accepted ||
            msg.id !== "job" ||
            msg.command !== "prompt" ||
            msg.success !== true ||
            !object(msg.data) ||
            msg.data.disposition !== "started"
          )
            return abort();
          accepted = true;
          break;
        case "turn_start":
          if (running) return abort();
          answer = null;
          ended = false;
          break;
        case "message_end": {
          const m = msg.message;
          if (!object(m)) return abort();
          if (m.role !== "assistant") break;
          answer = null;
          if (m.stopReason === "toolUse") break;
          if (
            m.stopReason !== "stop" ||
            !Array.isArray(m.content) ||
            !m.content.length ||
            !m.content.every((c) => object(c) && c.type === "text" && typeof c.text === "string")
          )
            return abort();
          const text = m.content.map((c) => c.text).join("");
          if (!text.trim() || Buffer.byteLength(text) > MAX_DELIVERY_FILE_BYTES) return abort();
          answer = text;
          break;
        }
        case "tool_execution_start":
          if (
            running ||
            msg.toolName !== "room_bash" ||
            typeof msg.toolCallId !== "string" ||
            !/^call_[a-f0-9]{32}$/.test(msg.toolCallId) ||
            !object(msg.args) ||
            Object.keys(msg.args).length !== 1 ||
            typeof msg.args.command !== "string"
          )
            return abort();
          running = { id: msg.toolCallId, command: msg.args.command, allowed: false };
          answer = null;
          break;
        case "extension_ui_request":
          return confirm(msg);
        case "tool_execution_end":
          if (
            !running?.allowed ||
            msg.toolCallId !== running.id ||
            msg.toolName !== "room_bash" ||
            typeof msg.isError !== "boolean"
          )
            return abort();
          // A command that ends with an error, such as a search that finds nothing, is the model's to deal with.
          running = null;
          break;
        case "agent_end":
          ended = msg.willRetry === false && !running && answer !== null;
          break;
        case "agent_settled":
          if (!accepted || !ended || running || !answer || msg.aborted !== false) return abort();
          phase = "done";
          return { done: true };
        case "extension_error":
        case "auto_retry_start":
        case "auto_compaction_start":
          return abort();
      }
      // Partial text, usage and tool output are notifications. Delivery uses the complete message.
      return {};
    },
    canInfer: () => phase === "turn" && !ended && !running && left() > 0,
    answer: () => (phase === "done" ? answer : null),
    commands: () => commands,
  };
}
