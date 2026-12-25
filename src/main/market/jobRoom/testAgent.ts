// Stands for an agent in its room: it keeps its own history, runs the commands that it gets and ends with the model's words.
import type { ModelRoomAgent } from "../../../shared/paidRoomAgents.js";
import type { roomModelProxy } from "./acp/proxy.js";
import type { createCodexProxy } from "./connected/codex/responses.js";
import { chatPath, gatewayHost, geminiPath, isGoogleAgent, roomProfile } from "./acp/profiles.js";

export interface RoomRun { readonly answer: string | null; readonly ran: string[]; readonly statuses: number[]; readonly seen: string }

export async function runAgent(id: ModelRoomAgent, proxy: ReturnType<typeof roomModelProxy>, prompt: string, run: (command: string) => string = () => "ok"): Promise<RoomRun> {
  const google = isGoogleAgent(id), { guest, tool } = roomProfile(id);
  const ran: string[] = [], statuses: number[] = [];
  let seen = "";
  const messages: any[] = [{ role: "system", content: "You work in a room." }, { role: "user", content: prompt }];
  const contents: any[] = [{ role: "user", parts: [{ text: prompt }] }];
  for (let i = 0; i < 100; i++) {
    const reply = await proxy.request(google
      ? { method: "POST", host: gatewayHost, path: geminiPath + ":streamGenerateContent?alt=sse", authorization: "room-placeholder",
          body: { contents, systemInstruction: { parts: [{ text: "You work in a room." }] }, tools: [{ functionDeclarations: [{ name: tool }] }] } }
      : { method: "POST", host: gatewayHost, path: chatPath, authorization: "Bearer room-placeholder",
          body: { model: guest, messages, stream: true, tools: [{ type: "function", function: { name: tool, parameters: { type: "object" } } }, { type: "function", function: { name: "other", parameters: {} } }] } });
    statuses.push(reply.status);
    seen += reply.body;
    if (reply.status !== 200) return { answer: null, ran, statuses, seen };
    const frames = reply.body.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
    const message = google ? null : frames[0].choices[0].delta;
    const part = google ? frames[0].candidates[0].content.parts.find((p: object) => "functionCall" in p) : null;
    const text = google ? frames[0].candidates[0].content.parts.map((p: { text?: string }) => p.text ?? "").join("") : message.content;
    const call = google ? part && { id: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", command: part.functionCall.args.CommandLine as string }
      : message.tool_calls && { id: message.tool_calls[0].id as string, command: JSON.parse(message.tool_calls[0].function.arguments).command as string };
    if (!call) return { answer: text, ran, statuses, seen };
    if (!proxy.takeCommand(id === "hermes" ? "perm-check-1" : call.id, call.command, 60_000)) return { answer: null, ran, statuses, seen };
    const grant = proxy.releaseCommand()!;
    ran.push(grant.command);
    const output = run(grant.command);
    if (google) contents.push({ role: "model", parts: frames[0].candidates[0].content.parts }, { role: "model", parts: [{ functionResponse: { name: tool, response: { output } } }] });
    else messages.push({ role: "assistant", content: text, tool_calls: message.tool_calls.map(({ index: _, ...t }: { index: number }) => t) }, { role: "tool", tool_call_id: call.id, content: output });
  }
  throw new Error("The model never ended.");
}

/** The room's Codex: it takes whole items from their events, runs each call and sends every item back under the id it was given. */
export async function runCodex(proxy: ReturnType<typeof createCodexProxy>, prompt: string, run: (command: string) => string = () => "ok"): Promise<RoomRun> {
  const ran: string[] = [], statuses: number[] = [];
  let seen = "", answer: string | null = null;
  const input: any[] = [{ type: "message", role: "developer", content: [{ type: "input_text", text: "Work in the room." }] }, { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }];
  for (let i = 0; i < 100; i++) {
    const reply = await proxy.request({ method: "POST", host: gatewayHost, path: "/v1/responses", authorization: "Bearer room-placeholder",
      body: { model: "gpt-5.4-mini", stream: true, store: false, input, tools: [{ type: "function", name: "room_shell" }], reasoning: { effort: "none" }, include: ["reasoning.encrypted_content"] } });
    statuses.push(reply.status);
    seen += reply.body;
    if (reply.status !== 200) return { answer: null, ran, statuses, seen };
    const events = reply.body.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
    const items = events.filter(event => event.type === "response.output_item.done").map(event => event.item);
    for (const item of items) {
      input.push(item.type === "message" ? { type: "message", id: item.id, role: "assistant", ...(item.phase && { phase: item.phase }), content: item.content.map(({ type, text }: any) => ({ type, text })) } : item);
      if (item.type === "message") answer = item.content.map((part: { text: string }) => part.text).join("");
    }
    const calls = items.filter(item => item.type === "function_call");
    for (const call of calls) {
      const { command } = JSON.parse(call.arguments);
      ran.push(command);
      input.push({ type: "function_call_output", call_id: call.call_id, output: run(command) });
    }
    if (!calls.length && events.at(-1).response.end_turn !== false) return { answer, ran, statuses, seen };
  }
  throw new Error("The model never ended.");
}
