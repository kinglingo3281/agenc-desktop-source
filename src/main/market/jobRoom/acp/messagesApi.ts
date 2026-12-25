// A model that speaks Anthropic's Messages API, behind the room side that all these agents share: Claude with an Anthropic
// key, and what OpenCode serves this way. The call itself, its money, the waiting and the model's thinking are
// `messagesModel`'s, as for Claude Code. Here the room's turns become messages, and the answer a `ModelAnswer`.
import { randomUUID } from "node:crypto";
import type { PaidModelChoice } from "../../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { messagesModel, ModelFailure, type Block, type Message, type MessagesRoute, type ProxyLimits } from "../connected/messages.js";
import { roomProfile } from "./profiles.js";
import { providerName } from "./providerApi.js";
import type { ModelAnswer, ModelHistory, RoomRequest } from "./turns.js";

/** What Claude Code says to a model whose answer nobody can see, in place of asking the same again. */
const UNSEEN = "[Your previous response had no visible output. Please continue and produce a user-visible response.]";
const words = (text: string): Block => ({ type: "text", text });

/** Where the chosen model is asked, or null for one that speaks another API. */
export function messagesRoute(id: ModelRoomAgent, choice: PaidModelChoice, key: string): MessagesRoute | null {
  const claude = id === "pi-anthropic";
  if (!claude && choice.model.api !== "messages") return null;
  return {
    // Only Anthropic itself counts a request for free.
    agent: id, choice, name: providerName(id), counts: claude,
    url: roomProfile(id).url.replace("/openai/v1/chat/completions", "/anthropic/v1/messages"),
    // As Anthropic's own library sends the key. OpenCode's pages name that library for these models.
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "user-agent": "AgenC-Desktop/1", ...(id.endsWith("opencode-go") && { "x-opencode-session": randomUUID() }) },
  };
}

export function messagesSide(route: MessagesRoute, tool: string, description: boolean, cents: number, signal: AbortSignal, send: typeof fetch, limits: ProxyLimits) {
  const { ask, costUsd, loginRefused } = messagesModel(route, cents, signal, send, limits);
  const tools = [{
    name: tool,
    description: "Run one foreground shell command inside the job room.",
    input_schema: { type: "object", properties: { command: { type: "string" }, ...(description && { description: { type: "string" } }) }, required: ["command"], additionalProperties: false },
  }];
  const turns = {
    text: (role: string, text: string): Message => ({ role: role === "assistant" ? role : role === "user" ? role : "system", content: [words(text)] }),
    call: (id: string, input: object, text: string): Message => ({ role: "assistant", content: [...(text.trim() ? [words(text)] : []), { type: "tool_use", id, name: tool, input }] }),
    result: (id: string, content: string): Message => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }),
  };
  return {
    costUsd, loginRefused,
    async ask(history: ModelHistory, { turns: asked, offered }: RoomRequest): Promise<ModelAnswer> {
      const system: Block[] = [], messages: { role: Message["role"]; content: Block[] }[] = [];
      for (const { role, content } of history.write(turns, asked) as Message[]) {
        if (role === "system") system.push(...content);
        // The results of commands that the model asked for at once belong into one message.
        else if (messages.at(-1)?.role === role) messages.at(-1)!.content.push(...content);
        else messages.push({ role, content: [...content] });
      }
      const question = { system, ...(offered && { tools }), messages };
      let answer = await ask(question);
      if (answer.stop === "end_turn" && !answer.content.some(b => b.type === "tool_use" || String(b.text).trim())) {
        messages.at(-1)!.content.push(words(UNSEEN));
        answer = await ask(question);
      }
      if (answer.stop === "refusal") throw new ModelFailure(`${route.name} declined this job`);
      if (answer.stop === "max_tokens" || answer.stop === "model_context_window_exceeded") throw new ModelFailure(`${route.name}'s answer reached its limit`);
      const { content, input, output } = answer, calls = content.filter(b => b.type === "tool_use");
      const text = content.map(b => String(b.text ?? "")).join("");
      if (calls.length ? !offered : !text.trim()) throw new ModelFailure(`${route.name}'s answer held nothing the room can use`);
      return {
        model: route.choice.model.id,
        // What it thought is counted within the answer. No more than its bytes are what the room sees of it.
        usage: { input, cached: 0, written: 0, output, thought: Math.max(0, output - Buffer.byteLength(JSON.stringify(content))) },
        text,
        calls: calls.map(b => ({ id: String(b.id), name: b.name, args: JSON.stringify(b.input) })),
        // Its thinking goes back too: `messagesModel` knows this turn by its calls or its words.
        said: handed => { let n = 0; return [{ role: "assistant", content: content.filter(b => b.type !== "tool_use" || ++n <= handed) }]; },
      };
    },
  };
}
