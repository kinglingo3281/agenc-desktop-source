// The room's side of a Claude job as the pinned Claude Code 2.1.328 plays it (measured on 2026-12-23): what it asks, and
// what it makes of each way an answer can end.
type Json = Record<string, unknown>;
type Content = Json & { type: string };
export interface RoomMessage { role: "user" | "assistant"; content: Content[] }
interface Reply { status: number; body: string }

export const GUEST_MODEL = "claude-haiku-4-5-20251001";
const reminder = (text: string): Content => ({ type: "text", text: `<system-reminder>\n${text}\n</system-reminder>` });

export function claudeRoom(proxy: { request(v: unknown): Promise<Reply> }, prompt: string, more: { readonly system?: string; /** The image from version 6 on asks with the name of the chosen model. */ readonly model?: string } = {}) {
  let messages: RoomMessage[] = [{ role: "user", content: [
    reminder("You are powered by the model named Haiku 4.5. The exact model ID is claude-haiku-4-5-20251001. Assistant knowledge cutoff is February 2025."),
    reminder("Attribution for git commits:\nCo-Authored-By: Claude Haiku 4.5 <noreply@anthropic.com>"),
    { type: "text", text: prompt }] }];
  const words = "x-anthropic-billing-header: cc_version=2.1.328.5cb; cc_entrypoint=sdk-cli;";
  let system: Content[] = [{ type: "text", text: words }, { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK." },
    { type: "text", text: more.system ?? "You are an agent working with the user toward their goals. ".repeat(20) }];
  const room = {
    get messages() { return messages; },
    /** The room writes its history anew, as after a summary of its own. */
    rewrite(next: RoomMessage[], billing = "281") { messages = next; system = [{ type: "text", text: words.replace("5cb", billing) }, ...system.slice(1)]; },
    system(change: (blocks: Content[]) => Content[]) { system = change(system); },
    say(text: string) { messages = [...messages, { role: "user", content: [{ type: "text", text }] }]; },
    async ask(stream = true): Promise<{ status: number; content: Content[]; stop: string | null; error: string }> {
      // Only the last block carries the mark for the cache, and it moves with every request.
      const marked = messages.map((m, i) => i === messages.length - 1 ? { ...m, content: m.content.map((b, j) => j === m.content.length - 1 ? { ...b, cache_control: { type: "ephemeral" } } : b) } : m);
      const reply = await proxy.request({ method: "POST", host: "127.0.0.1:18321", path: "/v1/messages?beta=true", authorization: "Bearer room-placeholder",
        body: { model: more.model ?? GUEST_MODEL, max_tokens: 32_000, stream, system, messages: marked, metadata: { user_id: "room" }, thinking: { type: "enabled", budget_tokens: 31_999 },
          tools: [{ name: "Bash", description: "Claude Code's own long words about its tool.", input_schema: { type: "object" } }] } });
      if (reply.status !== 200) return { status: reply.status, content: [], stop: null, error: reply.body };
      const answer = stream ? streamed(reply.body) : JSON.parse(reply.body) as { content: Content[]; stop_reason: string };
      return { status: 200, content: answer.content, stop: answer.stop_reason, error: "" };
    },
    /** Take an answer into the history, with the results of its tool calls or the note that Claude Code adds. */
    take(answer: { content: Content[]; stop: string | null }, result: (command: string) => string = () => "done"): void {
      const { content } = answer, calls = content.filter(b => b.type === "tool_use");
      if (content.length > 0) messages = [...messages, { role: "assistant", content }];
      if (calls.length > 0) { messages = [...messages, { role: "user", content: calls.map(b => ({ type: "tool_result", tool_use_id: b.id, content: result(String((b.input as Json).command)), is_error: false })) }]; return; }
      if (answer.stop === "end_turn" && content.length > 0) return;
      const note = { type: "text", text: answer.stop === "end_turn" ? "[Your previous response had no visible output. Please continue and produce a user-visible response.]"
        : answer.stop === "refusal" ? "Your response above was stopped by a safety classifier. Do not produce that content." : "Output token limit hit. Resume directly." };
      // With nothing of the answer in the history, the note lands in the message that was already there.
      const last = messages.at(-1)!;
      messages = last.role === "user" ? [...messages.slice(0, -1), { ...last, content: [...last.content, note] }] : [...messages, { role: "user", content: [note] }];
    },
  };
  return room;
}

/** A message put together from the events a room is given, as Claude Code reads them. */
export function streamed(text: string): { content: Content[]; stop_reason: string } {
  const content: Content[] = [];
  let stop = "";
  for (const frame of text.split("\n\n").filter(Boolean)) {
    const event = JSON.parse(frame.split("\ndata: ")[1]!) as Json & { index: number; content_block: Content; delta: Json };
    if (event.type === "content_block_start") content.push({ ...event.content_block });
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") content[event.index]!.text = String(content[event.index]!.text) + String(event.delta.text);
    if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") content[event.index]!.input = JSON.parse(String(event.delta.partial_json));
    if (event.type === "message_delta") stop = String(event.delta.stop_reason);
  }
  return { content, stop_reason: stop };
}
