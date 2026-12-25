import { dshMarketBridge } from "./dshJob.js";
import type { AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { MAX_DELIVERY_FILE_BYTES } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { roomPermission } from "../connected/permission.js";
import { acpProfiles, object, isGoogleAgent } from "./profiles.js";

type Frame = { send?: Record<string, unknown>; done?: true };
const cancelled = { outcome: { outcome: "cancelled" } };
function invalid(): never {
  throw new Error("The room agent returned an invalid ACP message.");
}

export function roomAcpSession(
  agent: AcpRoomAgent,
  prompt: string,
  left: () => number,
  takeCommand: (id: string, command: string, timeoutMs: number) => boolean,
) {
  const jobText =
    "Complete this paid job inside the job room. Put requested files in /work/outbox.\n\n" + prompt;
  let step = 0,
    sessionId = "",
    answer = "",
    bytes = 0,
    commands = 0,
    frames = 0;
  const call = (id: number, method: string, params: object): Frame => {
    step = id;
    return { send: { jsonrpc: "2.0", id, method, params } };
  };
  function permission(p: Record<string, unknown>) {
    // The dsh bridge has no native shell permission path.
    if (agent === "dsh") return cancelled;
    const tool = p.toolCall;
    if (
      step !== 3 ||
      p.sessionId !== sessionId ||
      !object(tool) ||
      tool.kind !== "execute" ||
      typeof tool.toolCallId !== "string" ||
      !object(tool.rawInput) ||
      !Array.isArray(p.options)
    )
      return cancelled;
    if (tool.name !== undefined && tool.name !== acpProfiles[agent].tool) return cancelled;
    if (agent === "grok") {
      if (!object(tool._meta)) return cancelled;
      const info = tool._meta["x.ai/tool"];
      if (!object(info) || info.name !== "run_terminal_command" || info.version !== 1) return cancelled;
    }
    let input = tool.rawInput;
    if (isGoogleAgent(agent)) {
      if (
        tool.name !== "run_command" ||
        Object.keys(input).some(
          (k) => !["CommandLine", "IsDaemon", "WaitMsBeforeAsync", "toolSummary"].includes(k),
        ) ||
        typeof input.CommandLine !== "string" ||
        input.IsDaemon !== false ||
        input.WaitMsBeforeAsync !== 10000 ||
        input.toolSummary !== "Run the room command"
      )
        return cancelled;
      if (
        tool.args !== undefined &&
        (!object(tool.args) ||
          Object.keys(tool.args).length !== Object.keys(input).length ||
          Object.entries(tool.args).some(([k, v]) => input[k] !== v))
      )
        return cancelled;
      input = { command: input.CommandLine, timeout: 4000 };
    }
    if (
      typeof input.command !== "string" ||
      !p.options.length ||
      p.options.length > 12 ||
      !p.options.every(
        (o) =>
          object(o) &&
          ["allow_once", "allow_always", "reject_once", "reject_always"].includes(String(o.kind)) &&
          typeof o.optionId === "string" &&
          /^[\w.-]{1,80}$/.test(o.optionId),
      ) ||
      new Set(p.options.map((o) => o.optionId)).size !== p.options.length
    )
      return cancelled;
    const permits = p.options.filter((o) => o.kind === "allow_once");
    // Grok labels the Bash variant. Its background flag must be explicitly false.
    let commandInput = input;
    if (agent === "grok") {
      const { variant, is_background, ...args } = input;
      if (variant !== "Bash" || is_background !== false) return cancelled;
      commandInput = args;
    }
    if ("timeout" in commandInput && (!Number.isSafeInteger(commandInput.timeout) || Number(commandInput.timeout) <= 0))
      return cancelled;
    const vote = roomPermission("Bash", commandInput, left());
    if (vote.behavior !== "allow" || permits.length !== 1 || !takeCommand(tool.toolCallId, input.command, vote.updatedInput.timeout))
      return cancelled;
    // Deliver the final response after the command. Earlier narration is already visible to the CLI.
    answer = "";
    bytes = 0;
    commands++;
    return { outcome: { outcome: "selected", optionId: permits[0].optionId } };
  }
  return {
    start(): Frame {
      if (step !== 0) return invalid();
      return call(1, "initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "agenc-room", version: "1" },
      });
    },
    receive(value: unknown): Frame {
      if (++frames > 32768 || left() < 1 || step < 1 || step > 4 || !object(value) || value.jsonrpc !== "2.0")
        return invalid();
      if ("method" in value) {
        if (typeof value.method !== "string" || "result" in value || "error" in value) return invalid();
        if ("id" in value) {
          if (!(typeof value.id === "string" && value.id.length <= 128) && !Number.isSafeInteger(value.id))
            return invalid();
          const reply =
            value.method === "session/request_permission"
              ? { result: object(value.params) ? permission(value.params) : cancelled }
              : { error: { code: -32601, message: "This capability is unavailable in the job room." } };
          return { send: { jsonrpc: "2.0", id: value.id, ...reply } };
        }
        if (step === 3 && value.method === "session/update" && object(value.params)) {
          const { sessionId: from, update } = value.params;
          if (from !== sessionId || !object(update)) return invalid();
          if (agent === "dsh" && update.sessionUpdate === "tool_call") {
            // dsh commits a tool_call before invoking MCP. Its ordinary approval prompt
            // contains only an ID. Bind the full update to the proxy's exact ticket.
            const input = update.rawInput;
            if (update.title !== acpProfiles.dsh.tool || update.kind !== "other" || update.status !== "in_progress" ||
                typeof update.toolCallId !== "string" || !object(input) || Object.keys(input).length !== 1 ||
                typeof input.command !== "string") return invalid();
            const vote = roomPermission("Bash", input, left());
            if (vote.behavior !== "allow" || !takeCommand(update.toolCallId, input.command, vote.updatedInput.timeout))
              return invalid();
            answer = "";
            bytes = 0;
            commands++;
          }
          if (update.sessionUpdate === "agent_message_chunk") {
            const content = update.content;
            if (!object(content) || content.type !== "text" || typeof content.text !== "string")
              return invalid();
            bytes += Buffer.byteLength(content.text);
            if (bytes > MAX_DELIVERY_FILE_BYTES) return invalid();
            answer += content.text;
          }
        }
        return {};
      }
      if (value.id !== step || "error" in value || !object(value.result)) return invalid();
      if (step === 1 && value.result.protocolVersion === 1)
        return call(2, "session/new", {
          cwd: "/work",
          mcpServers: agent === "dsh" ? [dshMarketBridge] : [],
          ...(agent === "grok" && { _meta: { yoloMode: false } }),
        });
      if (
        step === 2 &&
        typeof value.result.sessionId === "string" &&
        /^[\w.:-]{1,256}$/.test(value.result.sessionId)
      ) {
        sessionId = value.result.sessionId;
        if (isGoogleAgent(agent)) {
          const models = value.result.models;
          if (
            !object(models) ||
            !Array.isArray(models.availableModels) ||
            !models.availableModels.some((m) => object(m) && m.modelId === "gemini-3.8-flash-low")
          )
            return invalid();
          return call(4, "session/set_model", { sessionId, modelId: "gemini-3.8-flash-low" });
        }
        return call(3, "session/prompt", { sessionId, prompt: [{ type: "text", text: jobText }] });
      }
      if (step === 4)
        return call(3, "session/prompt", { sessionId, prompt: [{ type: "text", text: jobText }] });
      if (step === 3 && value.result.stopReason === "end_turn" && answer.trim()) {
        step = 5;
        return { done: true };
      }
      return invalid();
    },
    canInfer: () => step === 3,
    answer: () => (step === 5 ? answer : null),
    commands: () => commands,
  };
}
