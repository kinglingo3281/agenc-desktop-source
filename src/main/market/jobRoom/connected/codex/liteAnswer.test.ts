/**
 * 0.1.23's mainnet test of the ChatGPT plan (a tester's Linux PC, Pro plan, gpt-6-luna): the room's check sent its test
 * request in the Lite format Codex 0.173.0 sends, ChatGPT answered 200, and the room refused the answer before reading
 * any of it: "ChatGPT answered 200 with an answer of no kind". The room took only an answer that said
 * text/event-stream, while the public Codex 0.173.0 never looks at the content type and reads any body as an event
 * stream (codex-rs/codex-api/src/sse/responses.rs:614). 0.1.24 reads the answer as that Codex does, from fixtures built
 * from its source (tests/fixtures/codex-room/lite-answer-*.sse), and when it still cannot, says what kind of answer
 * came back: its content type, its events' names and its items' types, never content, tokens or ids.
 */
import { describe, expect, it, vi } from "vitest";
import { eventsWire, liteAnswerText, liteStreamReply, liteWire, planRoute } from "../../../../../../tests/fixtures/codex-room/provider.js";
import { firstTurn, planProxy, planToken, roomEvents, roomRequest } from "../../../../../../tests/fixtures/codex-room/liteRoom.js";
import { MODEL_REQUEST_FAILED, modelRequestFailure, NO_DELIVERY, noDeliveryLine, plainJobFailure } from "../../../jobFailure.js";
import { CLAIM_TOKENS } from "../../modelCall.js";
import { checkCodexPlan, codexCheckFailure, createCodexProxy, PLAN_PROBE_FAILED, upstreamReason } from "./responses.js";
import { answerShape, MODEL, REASON_CHARS, streamText } from "./wire.js";

const catalog = { models: [{ slug: "gpt-6-luna", visibility: "list" }] };
const signal = new AbortController().signal;
// What a failure line may hold: the room's own words and the provider's identifiers, in one line.
const REASON = /^[A-Za-z0-9 '(),:._[\]/-]{1,200}$/;
// GPT-6 Luna: 0.10 and 0.50 dollars for a million tokens, and a tenth more for a region.
const cost = (input: number, output: number) => Math.ceil((input * 1_000 + output * 5_000) * 1.1) / 1e10;
/** What the room's Codex is told: the weight of its own history, and the answer without the model's 12 tokens of thought. */
const seen = Math.ceil(Buffer.byteLength(JSON.stringify(roomRequest(firstTurn).body)) / 4);
const ROOM_USE = { input_tokens: seen, output_tokens: 6, total_tokens: seen + 6 };
const usage = { input_tokens: 1210, input_tokens_details: { cached_tokens: 0 }, output_tokens: 18, total_tokens: 1228 };
/** The message fixture with `event` (an event's whole data) put in before its in_progress event. */
/** A job's proxy on the API key's standard route whose model requests `replies` answer in turn (its input counted as 1210). */
const apiProxy = (replies: (() => Response)[]) => createCodexProxy("codex-api", "stand-in-api-key-0123456789", 100, signal,
  vi.fn<typeof fetch>(async (url) => String(url).endsWith("/input_tokens") ? Response.json({ input_tokens: 1210 }) : replies.shift()!()));
/** The texts of the messages a room's stream gives, in its order. */
const texts = (body: string) => roomEvents(body).filter((event) => event.type === "response.output_item.done")
  .map((event) => (event.item as { content: { text: string }[] }).content[0]!.text);
const withEvent = (event: object) => liteAnswerText("message")
  .replace("event: response.in_progress", "event: " + String((event as { type: string }).type) + "\ndata: " + JSON.stringify(event) + "\n\nevent: response.in_progress");

describe("the Lite route's answer, read as the public Codex 0.173.0 reads it", () => {
  it.each([null, "", "text/event-stream", "text/event-stream; charset=utf-8", "text/event-stream, text/event-stream",
    "application/octet-stream", "application/x-lite+sse"])("reads it whatever its content type says (%s)", async (contentType) => {
    const { proxy } = planProxy([() => liteWire("message", { contentType })]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).at(-1)).toMatchObject({ type: "response.completed",
      response: { status: "completed", output: [{ type: "message", phase: "final_answer", content: [{ type: "output_text", text: "ready" }] }],
        usage: ROOM_USE, end_turn: true } });
    // The provider's ids, its reasoning and the plan's model stay on the host.
    expect(reply.body).not.toMatch(/rs_fixture|msg_fixture|fixture-reasoning|resp_fixture|gpt-6-luna/);
    expect(proxy.finished()).toBe(true);
    expect(proxy.problem()).toBeNull();
    expect(proxy.costUsd()).toBeCloseTo(cost(1210, 18), 12);
  });

  it("reads the least Codex reads: no output indexes, statuses or model field, the model named in the response's headers", async () => {
    const { proxy } = planProxy([() => liteWire("bare")]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"text":"ready"');
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(cost(1210, 18), 12);
  });

  it("reads data lines without their space, data split over lines, and the fields Codex leaves out", async () => {
    const message = { type: "message", role: "assistant", id: "msg_fixture_4", content: [{ type: "output_text", text: "ready" }] };
    const text = ": keep-alive\nretry: 1000\nid: 1\nevent: response.created\ndata:" + JSON.stringify({ type: "response.created", response: { id: "r", model: "gpt-6-luna" } }) +
      "\n\nevent: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\ndata: \"item\":" + JSON.stringify(message) + "}\n\n" +
      "data: " + JSON.stringify({ type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage } }) + "\n\n";
    const { proxy } = planProxy([() => liteWire("bare", { text })]);
    expect((await proxy.request(roomRequest(firstTurn))).status, String(proxy.problem())).toBe(200);
    expect(proxy.finished()).toBe(true);
  });

  it("takes it only from the checked model, wherever the answer names the model that ran", async () => {
    const bare = liteAnswerText("bare");
    for (const [text, served, other] of [
      [bare.replace('"OpenAI-Model":"gpt-6-luna"', '"OpenAI-Model":"gpt-6.2-sol"'), undefined, "gpt-6.2-sol"],
      [bare, "gpt-6.2-sol", "gpt-6.2-sol"],
      [bare.replace(',"headers":{"OpenAI-Model":"gpt-6-luna"}', ""), undefined, "unnamed"],
      [liteAnswerText("message").replace('"type":"response.in_progress","response":{',
        '"type":"response.in_progress","response":{"headers":{"x-openai-model":["gpt-5.6-luna"]},'), "gpt-6-luna", "gpt-5.6-luna"],
    ] as const) {
      const { proxy } = planProxy([() => liteWire("bare", { text, served })]);
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer came from another model (" + other + ")");
    }
  });

  it("hands the room the note and the call, and keeps the provider's ids, namespace and reasoning on the host for the next request", async () => {
    const { proxy, sent } = planProxy([() => liteWire("call"), () => liteWire("message")]);
    const first = await proxy.request(roomRequest(firstTurn));
    expect(first.status, String(proxy.problem())).toBe(200);
    const command = JSON.stringify({ command: "mkdir -p /work/outbox && echo welcome > /work/outbox/answer.txt" });
    const done = roomEvents(first.body).filter((event) => event.type === "response.output_item.done").map((event) => event.item);
    expect(done).toEqual([
      { id: "item_1_0", type: "message", role: "assistant", status: "completed", phase: "commentary",
        content: [{ type: "output_text", text: "I will write the file.", annotations: [] }] },
      { id: "item_1_1", type: "function_call", name: "room_shell", call_id: "call_fixture_1", arguments: command, status: "completed" },
    ]);
    expect(first.body).not.toMatch(/fixture-reasoning|rs_fixture|msg_fixture|fc_fixture|"namespace"|gpt-6-luna/);
    expect(proxy.finished()).toBe(false);
    // The room's Codex sends the note and the call back under the ids it was given, with the command's output.
    const note = { type: "message", role: "assistant", id: "item_1_0", phase: "commentary", content: [{ type: "output_text", text: "I will write the file." }] };
    const call = { type: "function_call", id: "item_1_1", name: "room_shell", arguments: command, call_id: "call_fixture_1" };
    const output = { type: "function_call_output", call_id: "call_fixture_1", output: "" };
    const second = await proxy.request(roomRequest([...firstTurn, note, call, output]));
    expect(second.status, String(proxy.problem())).toBe(200);
    const input = sent(1).input;
    expect(input.slice(3).map((item) => [item.type, item.id, item.namespace])).toEqual([
      ["reasoning", "rs_fixture_2", undefined],
      ["message", "msg_fixture_2", undefined],
      ["function_call", "fc_fixture_1", "functions"],
      ["function_call_output", undefined, undefined],
    ]);
    expect(input[3]).toMatchObject({ encrypted_content: "gAAAAA-fixture-reasoning-2" });
    expect(input[4]).toMatchObject({ phase: "commentary" });
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(cost(1690, 64) + cost(1210, 18), 12);
  });

  it("passes the route's end_turn to the room's Codex, which asks again in the same turn, and ends no job on it", async () => {
    const more = liteAnswerText("message").replace('"end_turn":true', '"end_turn":false');
    const { proxy } = planProxy([() => liteWire("message", { text: more }), () => liteWire("message")]);
    const first = await proxy.request(roomRequest(firstTurn));
    expect(first.status).toBe(200);
    expect(roomEvents(first.body).at(-1)).toMatchObject({ type: "response.completed", response: { end_turn: false } });
    expect(proxy.finished()).toBe(false);
    const answer = { type: "message", role: "assistant", id: "item_1_0", phase: "final_answer", content: [{ type: "output_text", text: "ready" }] };
    expect((await proxy.request(roomRequest([...firstTurn, answer]))).status).toBe(200);
    expect(proxy.finished()).toBe(true);
  });

  it("reads an interrupted incomplete answer as a finished one that asks again, as Codex does, and cuts any other short", async () => {
    const interrupted = liteAnswerText("message").replace("event: response.completed", "event: response.incomplete").replace(
      '"type":"response.completed","response":{"id":"resp_fixture_lite","object":"response","created_at":1764800000,"status":"completed"',
      '"type":"response.incomplete","response":{"id":"resp_fixture_lite","object":"response","created_at":1764800000,"status":"incomplete","incomplete_details":{"reason":"interrupted"}');
    const again = planProxy([() => liteWire("message", { text: interrupted })]);
    const reply = await again.proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(again.proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).at(-1)).toMatchObject({ type: "response.completed", response: { end_turn: false } });
    expect(again.proxy.finished()).toBe(false);
    const cut = planProxy([() => liteWire("message", { text: interrupted.replace("interrupted", "max_output_tokens") })]);
    expect((await cut.proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(cut.proxy.problem()).toBe("ChatGPT's answer was cut short (max_output_tokens)");
    expect(cut.proxy.costUsd()).toBeCloseTo(cost(1210, 18), 12);
  });

  it("takes a partial_answer message to the room, a phase Codex 0.173.0 knows", async () => {
    const text = liteAnswerText("message").replaceAll('"phase":"final_answer"', '"phase":"partial_answer"');
    const { proxy } = planProxy([() => liteWire("message", { text })]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"phase":"partial_answer"');
    expect(proxy.finished()).toBe(true);
  });

  it("passes over an error notice Codex does not end on, and ends at one it does", async () => {
    const notice = { type: "error", error: { type: "notice", code: "stream_notice", message: "words " + planToken } };
    const passed = planProxy([() => liteWire("message", { text: withEvent(notice) })]);
    expect((await passed.proxy.request(roomRequest(firstTurn))).status, String(passed.proxy.problem())).toBe(200);
    expect(passed.proxy.finished()).toBe(true);
    // A notice and then nothing: the line says which.
    const ended = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r" } }, notice])]);
    expect((await ended.proxy.request(roomRequest(firstTurn))).status).toBe(502);
    // A code that is not one of the fixed words is not said (`codeWord`).
    expect(ended.proxy.problem()).toBe("ChatGPT's answer reported an error");
    // One Codex ends on: the answer ends there.
    const fatal = { type: "error", error: { code: "context_length_exceeded", message: "words " + planToken } };
    const stopped = planProxy([() => liteWire("message", { text: withEvent(fatal) })]);
    expect((await stopped.proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(stopped.proxy.problem()).toBe("ChatGPT's answer reported an error: context_length_exceeded");
    expect(stopped.proxy.costUsd()).toBe(0);
  });
});

describe("a Lite answer the room still cannot read, said in its content type, event names and item types only", () => {
  const page = "<html><body>" + planToken + "</body></html>";
  const reasoningOnly = [{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
    { type: "response.output_item.done", item: { type: "reasoning", id: "rs_x", summary: [], encrypted_content: "opaque" } },
    { type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage } }];
  it.each([
    ["events and no end", () => eventsWire([{ type: "response.created", response: { id: "r" } }, { type: "response.in_progress" },
      { type: "response.output_text.delta", delta: "secret words" }]),
      "ChatGPT's answer ended before it finished (no content type, 3 events [created, and 2 more], no items)"],
    ["an item begun and never done", () => eventsWire([{ type: "response.output_item.added", item: { type: "message", role: "assistant",
      content: [{ type: "output_text", text: "secret words" }] } }], "text/event-stream"),
      "ChatGPT's answer ended before it finished (text/event-stream, 1 event [output_item.added], items [message])"],
    ["a JSON response", () => new Response(JSON.stringify({ object: "response", status: "completed", output: [{ type: "message", content: "secret words" }] }),
      { headers: { "content-type": "application/json" } }),
      "ChatGPT's answer ended before it finished (application/json, a JSON response)"],
    ["a page", () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
      "ChatGPT's answer ended before it finished (text/html, no events in " + Buffer.byteLength(page) + " bytes)"],
    ["nothing", () => liteWire("bare", { text: "" }), "ChatGPT's answer ended before it finished (no content type, an empty body)"],
    ["events with no name", () => liteWire("bare", { text: 'data: {"x":1}\n\ndata: not json\n\ndata: [DONE]\n\nevent: ping\n\n' +
      'event: message\ndata: {"type":"tok_' + "A".repeat(30) + '"}\n\n' }),
      "ChatGPT's answer ended before it finished (no content type, 5 events [untyped, and 3 more], no items)"],
    ["only reasoning", () => eventsWire(reasoningOnly),
      "ChatGPT's answer held only reasoning (no content type, 3 events [created, and 2 more], items [reasoning])"],
    ["no items", () => eventsWire([reasoningOnly[0]!, reasoningOnly[2]!]),
      "ChatGPT's answer held no items (no content type, 2 events [created, completed])"],
  ])("%s", async (_, reply, line) => {
    const { proxy } = planProxy([reply]);
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe(line);
    expect(line).toMatch(REASON);
    expect(line).not.toMatch(/secret|opaque|rs_x|tok_|practice-only/);
  });

  it("labels events with no type by what their data is", () => {
    const text = 'data: {"x":1}\n\ndata: not json\n\ndata: [DONE]\n\nevent: ping\n\nevent: message\ndata: {"type":"tok_' + "A".repeat(30) + '"}\n\n';
    expect(answerShape(text, null).events).toEqual(["untyped", "not JSON", "[DONE]", "other event"]);
  });

  it("says an item's type and nothing of it, and keeps a long list to one line", async () => {
    const odd = planProxy([() => eventsWire([{ type: "response.output_item.added", item: { type: "x" + "A".repeat(30), text: "secret words" } }])]);
    await odd.proxy.request(roomRequest(firstTurn));
    expect(odd.proxy.problem()).toBe("ChatGPT's answer ended before it finished (no content type, 1 event [output_item.added], items [other item])");
    const many = Array.from({ length: 40 }, (_, i) => ({ type: "response.custom_event_" + i }));
    const long = planProxy([() => eventsWire(many)]);
    await long.proxy.request(roomRequest(firstTurn));
    const line = long.proxy.problem()!;
    expect(line).toMatch(REASON);
    // Names it does not know are said by their class only.
    expect(line).toBe("ChatGPT's answer ended before it finished (no content type, 40 events [other event], no items)");
  });

  it("describes thousands of distinct event names in one bounded pass, so the job's deadline is not held up", async () => {
    // Labels come from fixed sets: however many names an answer holds, the description has few, and finds them quickly.
    // 60,000 of them, about 2.7 MB: under the 12 MiB the host keeps of an answer. Only the first piece of each name is kept.
    const text = Array.from({ length: 60_000 }, (_, i) => 'data: {"type":"response.custom_' + i + '.delta"}\n\n').join("");
    const { proxy } = planProxy([() => liteWire("bare", { text })]);
    const started = performance.now();
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(proxy.problem()).toBe("ChatGPT's answer ended before it finished (no content type, 60000 events [other delta event], no items)");
  });

  it("says an answer with no use in it, which Codex would take and the allowance cannot, with what kind it was", async () => {
    const { proxy, send } = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "secret words" }] } },
      { type: "response.usage", input_tokens: 9 }, { type: "response.completed", response: { id: "r", model: "gpt-6-luna" } }])], 23, "gpt-6-luna",
      { meter: { tokens: 0, calls: 0, record: vi.fn() }, recordUsage: vi.fn() });
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(send).toHaveBeenCalledOnce();
    expect(proxy.problem()).toBe("ChatGPT's answer reported no use (no content type, 4 events [created, and 3 more], items [message])");
  });

  it("names the parts and items the room does not take, in their types", async () => {
    const message = { type: "message", role: "assistant", id: "m", content: [{ type: "refusal", refusal: "secret words" }] };
    for (const [item, what] of [
      [message, "a message part of type refusal"],
      [{ ...message, content: [{ type: "output_text", text: "x" }], phase: "thinking_aloud" }, "a message with a phase the room does not know"],
      [{ ...message, role: "system" }, "a message from system"],
      [{ ...message, status: "in_progress" }, "a message that is in_progress"],
      [{ type: "web_search_call", id: "ws", status: "completed" }, "a web_search_call the room does not run"],
      [{ type: "function_call", name: "room_shell", call_id: "bad id!", arguments: "{}" }, "a room_shell call with a call id the room does not take"],
    ] as const) {
      const { proxy } = planProxy([() => eventsWire([{ type: "response.output_item.done", item },
        { type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage } }])]);
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer held " + what);
    }
  });
});

describe("the room's check before a claim, on the Lite route's answer", () => {
  it.each(["message", "bare"] as const)("passes on the %s answer sent with no content type", async (name) => {
    const send = vi.fn<typeof fetch>(planRoute(catalog, (model) => liteWire(name, { model })));
    await expect(checkCodexPlan(planToken, signal, vi.fn(), send)).resolves.toBe("gpt-6-luna");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an empty continuation", () => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.output_item.done", item: { type: "reasoning", id: "rs_c", summary: [], encrypted_content: "opaque" } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", end_turn: false,
        usage: { input_tokens: 900, output_tokens: 9, output_tokens_details: { reasoning_tokens: 9 }, total_tokens: 909 } } }]),
      "ChatGPT's answer held no final message (no content type, 3 events [created, and 2 more], items [reasoning])"],
    ["a commentary only", () => liteStreamReply([{ type: "message", role: "assistant", id: "msg_c", phase: "commentary",
      content: [{ type: "output_text", text: "Working on it." }] }]),
      "ChatGPT's answer held no final message (text/event-stream, 4 events [created, and 3 more], items [message])"],
    ["a final message with no text", () => liteStreamReply([{ type: "message", role: "assistant", id: "msg_e", content: [{ type: "output_text", text: " " }] }]),
      "ChatGPT's answer held no final message (text/event-stream, 4 events [created, and 3 more], items [message])"],
  ])("fails before any claim on %s, which shows no request is completed", async (_, answer, why) => {
    const send = vi.fn<typeof fetch>(planRoute(catalog, () => answer()));
    const error = await checkCodexPlan(planToken, signal, vi.fn(), send).catch((e: Error) => e);
    expect(String(error)).toBe("Error: " + PLAN_PROBE_FAILED + why + ".");
    expect(codexCheckFailure((error as Error).message)).toBe(true);
  });

  it("fails before any claim saying what kind of answer came back when it still cannot read it", async () => {
    const send = vi.fn<typeof fetch>(planRoute(catalog, () => eventsWire([{ type: "response.created", response: { id: "r" } }, { type: "response.in_progress" }])));
    const error = await checkCodexPlan(planToken, signal, vi.fn(), send).catch((e: Error) => e);
    expect(String(error)).toBe("Error: The ChatGPT plan did not complete AgenC's test request: ChatGPT's answer ended before it finished " +
      "(no content type, 2 events [created, in_progress], no items).");
    expect(codexCheckFailure((error as Error).message)).toBe(true);
  });
});

describe("an answer stream, read as the event-stream standard and Codex's reader take one", () => {
  const chunked = (text: string, size: number) => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(text);
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  }));

  it("ends lines at CR, LF or CRLF, whatever the chunks, and reads nothing after the event that ends it", async () => {
    const tail = 'data: {"type":"response.output_item.done"';
    for (const ends of ["\n", "\r\n", "\r"]) {
      // The fixture begins with a comment, which is no part of an event.
      const text = liteAnswerText("message").replaceAll("\n", ends) + tail;
      for (const size of [1, 2, 5, 64, 100_000]) expect(await streamText(chunked(text, size)), JSON.stringify([ends, size])).toBe(text.slice(text.indexOf("event: "), -tail.length));
    }
  });

  it("keeps of an answer's pieces only the first of each kind, and reads one of a hundred thousand tokens", async () => {
    const piece = (i: number) => 'data: {"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":"word ' + i % 10 + '","obfuscation":"abcdefghij"}\n\n';
    const words = "word ".repeat(100_000);
    const text = liteAnswerText("message").replace("event: response.completed", Array.from({ length: 100_000 }, (_, i) => piece(i)).join("") + "event: response.completed").replaceAll('"text":"ready"', '"text":' + JSON.stringify(words));
    expect(Buffer.byteLength(text)).toBeGreaterThan(12 * 1024 * 1024);
    const read = await streamText(chunked(text, 65_536));
    expect(read.split("response.output_text.delta").length - 1).toBeLessThanOrEqual(2);
    expect(read).toContain(JSON.stringify(words));
    // A piece that names a model in its headers is looked at, whatever its kind.
    const named = piece(1).replace('"item_id"', '"headers":{"openai-model":"gpt-5.2"},"item_id"');
    expect(await streamText(chunked(piece(0) + piece(1) + named + named, 50))).toBe(piece(0) + named + named);
  });

  it("gives up on a provider that says nothing, and not on one that takes its time", async () => {
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const reading = streamText(new Response(new ReadableStream<Uint8Array>({ start(controller) { more = controller; } })), undefined, "ChatGPT", 150);
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      more.enqueue(new TextEncoder().encode(": still here\n\n"));
    }
    await expect(reading).rejects.toThrow("ChatGPT's answer stopped arriving");
  });

  it("stops at an error Codex ends on, and reads on past a notice", async () => {
    const fatal = 'data: {"type":"error","error":{"code":"server_is_overloaded"}}\n\n';
    expect(await streamText(chunked(fatal + 'data: {"type":"response.created"}\n\n', 3))).toBe(fatal);
    const notice = 'data: {"type":"error","error":{"code":"stream_notice"}}\n\n';
    expect(await streamText(chunked(notice + 'data: {"type":"response.created"}\n\n', 3))).toBe(notice + 'data: {"type":"response.created"}\n\n');
  });
});

describe("which model an answer came from: every model it declares, in every value", () => {
  const message = { type: "message", role: "assistant", id: "msg_m", content: [{ type: "output_text", text: "ready" }] };
  const declaring = (created: object, completed: object) => eventsWire([
    { type: "response.created", response: { id: "r", ...created } },
    { type: "response.output_item.done", item: message },
    { type: "response.completed", response: { id: "r", usage, ...completed } },
  ]);

  it("refuses a completion that names another model, even after an event's header named the checked one", async () => {
    const { proxy } = planProxy([() => declaring({ headers: { "OpenAI-Model": "gpt-6-luna" } }, { model: "gpt-6.2-sol" })]);
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe("ChatGPT's answer came from another model (gpt-6.2-sol)");
  });

  it("checks every value of a model header, a list's and a comma-separated one's", async () => {
    for (const [headers, served, other] of [
      [{ "OpenAI-Model": ["gpt-6-luna", "gpt-6.2-sol"] }, undefined, "gpt-6.2-sol"],
      [{ "x-openai-model": "gpt-6-luna, gpt-5.6-luna" }, undefined, "gpt-5.6-luna"],
      [{ "OpenAI-Model": "gpt-6-luna" }, "gpt-6-luna, gpt-6.2-sol", "gpt-6.2-sol"],
    ] as const) {
      const { proxy } = planProxy([() => liteWire("bare", { served, text: liteAnswerText("bare").replace(
        '"headers":{"OpenAI-Model":"gpt-6-luna"}', '"headers":' + JSON.stringify(headers)) })]);
      expect((await proxy.request(roomRequest(firstTurn))).status, JSON.stringify(headers)).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer came from another model (" + other + ")");
    }
    // Every value naming the checked model passes.
    const { proxy } = planProxy([() => liteWire("bare", { served: "gpt-6-luna, gpt-6-luna", text: liteAnswerText("bare").replace(
      '"headers":{"OpenAI-Model":"gpt-6-luna"}', '"headers":{"OpenAI-Model":["gpt-6-luna","gpt-6-luna-2026-11-20"]}') })]);
    expect((await proxy.request(roomRequest(firstTurn))).status, String(proxy.problem())).toBe(200);
  });
});

describe("an answer that declares its model very many times, or deep inside lists", () => {
  // Node 24's JSON.stringify cannot traverse a 200,000-level array. Insert
  // the serialized values into the event so the parser sees the full depth.
  const nested = (name: string) => "[".repeat(200_000) + JSON.stringify(name) + "]".repeat(200_000);

  it("checks every one of them, and reads the answer", async () => {
    const wire = await eventsWire([
      { type: "response.created", response: { id: "r", headers: { "openai-model": "__models__" } } },
      { type: "response.output_item.done", item: { type: "message", role: "assistant", id: "msg_m", content: [{ type: "output_text", text: "ready" }] } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage } },
    ]).text();
    const declaring = (models: string) => liteWire("bare", { text: wire.replace('"__models__"', () => models) });
    // About 2 MB of header values, all naming the checked model: every one is checked, none at once.
    const many = Array.from({ length: 160_000 }, () => "gpt-6-luna");
    for (const models of [JSON.stringify(many), nested("gpt-6-luna")]) {
      const { proxy } = planProxy([() => declaring(models)]);
      expect((await proxy.request(roomRequest(firstTurn))).status, String(proxy.problem())).toBe(200);
    }
    for (const models of [JSON.stringify([...many, "gpt-6.2-sol"]), nested("gpt-6.2-sol")]) {
      const { proxy } = planProxy([() => declaring(models)]);
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer came from another model (gpt-6.2-sol)");
    }
  });
});

describe("what a call is charged: use that agrees with its own answer", () => {
  const withUsage = (u: object) => liteAnswerText("message").replace(
    '"usage":{"input_tokens":1210,"input_tokens_details":{"cached_tokens":0},"output_tokens":18,"output_tokens_details":{"reasoning_tokens":12},"total_tokens":1228}',
    '"usage":' + JSON.stringify(u));

  it.each([
    ["no input or output for an answer with text and reasoning", { input_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 0 }],
    ["no input", { input_tokens: 0, output_tokens: 18, total_tokens: 18 }],
    ["no output for an answer with text", { input_tokens: 1210, output_tokens: 0, total_tokens: 1210 }],
    ["more reasoning than output", { input_tokens: 1210, output_tokens: 18, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 1228 }],
    ["reasoning that is not a count", { input_tokens: 1210, output_tokens: 18, output_tokens_details: { reasoning_tokens: -1 }, total_tokens: 1228 }],
  ])("keeps the whole reservation for %s", async (_, u) => {
    const recordUsage = vi.fn(), record = vi.fn();
    const { proxy } = planProxy([() => liteWire("message", { text: withUsage(u) })], 23, "gpt-6-luna", { recordUsage, meter: { tokens: 0, calls: 0, record } });
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe("ChatGPT reported use the room cannot account for");
    expect(recordUsage).toHaveBeenLastCalledWith(null);
    expect(record).toHaveBeenLastCalledWith(CLAIM_TOKENS, 1);
    expect(proxy.costUsd()).toBe(0);
  });
});

describe("what a continuation is charged: the items its answer reported, given on or not", () => {
  it("keeps the whole reservation when an answer reports an item only in its completed response and no output", async () => {
    const recordUsage = vi.fn(), record = vi.fn();
    const call = { type: "function_call", id: "fc_c", call_id: "call_c", name: "room_shell", arguments: JSON.stringify({ command: "id" }) };
    const { proxy } = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", end_turn: false, output: [call],
        usage: { input_tokens: 1210, output_tokens: 0, total_tokens: 1210 } } }])], 23, "gpt-6-luna", { recordUsage, meter: { tokens: 0, calls: 0, record } });
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe("ChatGPT reported use the room cannot account for");
    expect(recordUsage).toHaveBeenLastCalledWith(null);
    expect(record).toHaveBeenLastCalledWith(CLAIM_TOKENS, 1);
    expect(proxy.costUsd()).toBe(0);
  });
});

describe("how an answer ends: its last blank line, and a continuation with nothing in it", () => {
  it("does not take a completion the stream ended inside, its blank line never sent", async () => {
    const whole = liteAnswerText("message");
    for (const cut of [whole.slice(0, -1), whole.slice(0, -2)]) {
      const { proxy } = planProxy([() => liteWire("message", { text: cut })]);
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer ended before it finished (no content type, 10 events, 2 item types, an unfinished event)");
    }
  });

  it("passes an end_turn false answer with only reasoning to the room as a metered continuation, and carries the reasoning on", async () => {
    const continuation = eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.output_item.done", item: { type: "reasoning", id: "rs_continued", summary: [], encrypted_content: "opaque-continued" } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", end_turn: false,
        usage: { input_tokens: 1210, output_tokens: 9, output_tokens_details: { reasoning_tokens: 9 }, total_tokens: 1219 } } }]);
    const { proxy, sent } = planProxy([() => continuation, () => liteWire("call"), () => liteWire("message")]);
    const first = await proxy.request(roomRequest(firstTurn));
    expect(first.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(first.body).map((event) => event.type)).toEqual(["response.created", "response.completed"]);
    expect(roomEvents(first.body).at(-1)).toMatchObject({ response: { output: [], end_turn: false, usage: { input_tokens: expect.any(Number), output_tokens: 0 } } });
    expect(first.body).not.toMatch(/rs_continued|opaque/);
    expect(proxy.finished()).toBe(false);
    expect(proxy.costUsd()).toBeCloseTo(cost(1210, 9), 12);
    // The room's Codex asks again with the same history: the reasoning goes at its end, as Codex keeps it.
    expect((await proxy.request(roomRequest(firstTurn))).status, String(proxy.problem())).toBe(200);
    expect(sent(1).input.at(-1)).toMatchObject({ type: "reasoning", id: "rs_continued", encrypted_content: "opaque-continued" });
    // From then on it goes before the first item the model made since, once.
    const note = { type: "message", role: "assistant", id: "item_2_0", phase: "commentary", content: [{ type: "output_text", text: "I will write the file." }] };
    const command = JSON.stringify({ command: "mkdir -p /work/outbox && echo welcome > /work/outbox/answer.txt" });
    const call = { type: "function_call", id: "item_2_1", name: "room_shell", arguments: command, call_id: "call_fixture_1" };
    expect((await proxy.request(roomRequest([...firstTurn, note, call, { type: "function_call_output", call_id: "call_fixture_1", output: "" }]))).status).toBe(200);
    expect(sent(2).input.slice(3).map((item) => item.id ?? item.type)).toEqual(["rs_continued", "rs_fixture_2", "msg_fixture_2", "fc_fixture_1", "function_call_output"]);
    expect(proxy.finished()).toBe(true);
  });

  it("passes an interrupted answer with no items on as a continuation, as Codex does", async () => {
    const { proxy } = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.incomplete", response: { id: "r", model: "gpt-6-luna", status: "incomplete", incomplete_details: { reason: "interrupted" },
        usage: { input_tokens: 1210, output_tokens: 0, total_tokens: 1210 } } }])]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).at(-1)).toMatchObject({ response: { output: [], end_turn: false } });
    expect(proxy.finished()).toBe(false);
  });

  it("passes a standard answer that asks for more with no items and no output on as a continuation", async () => {
    const proxy = apiProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: MODEL } },
      { type: "response.completed", response: { id: "r", model: MODEL, end_turn: false, usage } }], "text/event-stream")]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).at(-1)).toMatchObject({ response: { output: [], end_turn: false } });
    expect(proxy.finished()).toBe(false);
  });

  it("reads an end_turn of null as none, as Codex 0.173.0 does (Option<bool>, sse/responses.rs:119)", async () => {
    const { proxy } = planProxy([() => liteWire("message", { text: liteAnswerText("message").replace('"end_turn":true', '"end_turn":null') })]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).at(-1)!.response).not.toHaveProperty("end_turn");
    expect(proxy.finished()).toBe(true);
  });

  it("refuses an end_turn that is not true or false, and an empty answer that does not ask for more", async () => {
    const odd = planProxy([() => liteWire("message", { text: liteAnswerText("message").replace('"end_turn":true', '"end_turn":"false"') })]);
    expect((await odd.proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(odd.proxy.problem()).toMatch(/^ChatGPT's answer could not be read \(/);
    const empty = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage: { input_tokens: 1210, output_tokens: 0, total_tokens: 1210 } } }])]);
    expect((await empty.proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(empty.proxy.problem()).toBe("ChatGPT's answer held no items (no content type, 2 events [created, completed])");
  });
});

describe("a Lite answer's items: only its done events, in the order they came", () => {
  const call = { type: "function_call", id: "fc_only_in_completed", call_id: "call_c", name: "room_shell", namespace: "functions", arguments: JSON.stringify({ command: "id" }) };

  it("never hands the room an item found only in the completed response, as Codex never would", async () => {
    const { proxy } = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", output: [call], usage } }])]);
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe("ChatGPT's answer held no items (no content type, 2 events [created, completed], items [function_call])");
  });

  it("puts a standard answer's items in their output order, each with its own, as AgenC always has", async () => {
    const say = (id: string, text: string, phase: string, output_index?: number) => ({ type: "response.output_item.done", output_index,
      item: { type: "message", role: "assistant", id, phase, content: [{ type: "output_text", text }] } });
    const ends = { type: "response.completed", response: { id: "r", model: MODEL, output: [], usage } };
    const proxy = apiProxy([() => eventsWire([say("msg_b", "Done.", "final_answer", 1), say("msg_a", "Working.", "commentary", 0), ends], "text/event-stream")]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(texts(reply.body)).toEqual(["Working.", "Done."]);
    expect(proxy.finished()).toBe(true);
    // An item with no position is not a standard answer.
    const unplaced = apiProxy([() => eventsWire([say("msg_b", "Done.", "final_answer"), ends], "text/event-stream")]);
    expect((await unplaced.request(roomRequest(firstTurn))).status).toBe(502);
    expect(unplaced.problem()).toMatch(/^OpenAI's answer could not be read \(text\/event-stream, /);
  });

  it("keeps the order the items came in, whatever their output indexes say", async () => {
    const say = (id: string, text: string, output_index: number) => ({ type: "response.output_item.done", output_index,
      item: { type: "message", role: "assistant", id, phase: "commentary", content: [{ type: "output_text", text }] } });
    const { proxy } = planProxy([() => eventsWire([{ type: "response.created", response: { id: "r", model: "gpt-6-luna" } },
      say("msg_a", "first", 1), say("msg_b", "second", 0),
      { type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage } }])]);
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(roomEvents(reply.body).filter((event) => event.type === "response.output_item.done")
      .map((event) => ((event.item as { content: { text: string }[] }).content[0]!.text))).toEqual(["first", "second"]);
  });
});

describe("what a failure line may say: fixed labels, never an id, a UUID or a secret, and never past 200 characters", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000";
  const secret = "sk-proj-abc123";
  const leaks = /123e4567|426614174000|sk-proj|abc123|acct-/;
  const usage = { input_tokens: 1210, output_tokens: 18, total_tokens: 1228 };
  const done = (item: object) => ({ type: "response.output_item.done", item });
  const ends = (more: object = {}) => ({ type: "response.completed", response: { id: "r", model: "gpt-6-luna", usage, ...more } });

  it.each([
    ["an event name", () => eventsWire([{ type: "response." + uuid + ".done" }, { type: secret }, ends()]),
      "ChatGPT's answer held no items (no content type, 3 events [other done event, other event, completed])"],
    ["an item type", () => eventsWire([{ type: "response.output_item.added", item: { type: uuid } }, { type: "response.output_item.added", item: { type: secret } }]),
      "ChatGPT's answer ended before it finished (no content type, 2 events [output_item.added], items [other item])"],
    ["a content type", () => eventsWire([{ type: "response.created" }], "application/x-" + uuid + ", text/" + secret + "; charset=utf-8"),
      "ChatGPT's answer ended before it finished (another application type and another text type, 1 event, no items)"],
    ["an error code", () => eventsWire([{ type: "error", error: { code: secret, type: uuid } }]), "ChatGPT's answer reported an error"],
    ["a failed response's code", () => eventsWire([{ type: "response.failed", response: { error: { code: uuid } } }]), "ChatGPT's answer failed"],
    ["a model name", () => eventsWire([{ type: "response.created", response: { headers: { "OpenAI-Model": "gpt-6-luna-" + uuid } } }, done({ type: "message", role: "assistant", content: [] }), ends()]),
      "ChatGPT's answer came from another model"],
    ["why it was cut short", () => eventsWire([done({ type: "message", role: "assistant", content: [] }),
      { type: "response.incomplete", response: { id: "r", model: "gpt-6-luna", usage, incomplete_details: { reason: secret } } }]), "ChatGPT's answer was cut short"],
    ["a tool's name", () => eventsWire([done({ type: "function_call", name: uuid, call_id: "c", arguments: "{}" }), ends()]),
      "ChatGPT's answer held a function_call for another tool the room does not run"],
    ["a namespace", () => eventsWire([done({ type: "function_call", name: "room_shell", namespace: secret, call_id: "c", arguments: "{}" }), ends()]),
      "ChatGPT's answer held a room_shell call in another namespace"],
    ["a status, a role and a part", () => eventsWire([done({ type: "message", role: uuid, content: [] }), ends()]), "ChatGPT's answer held a message from another role"],
    ["a refusal's type, code and parameter", () => Response.json({ error: { type: "acct-" + uuid, code: secret, param: "input[0]." + uuid } }, { status: 400 }),
      "ChatGPT answered 400"],
  ])("says %s only by its class", async (_, reply, line) => {
    const { proxy } = planProxy([reply]);
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe(line);
    expect(proxy.problem()).not.toMatch(leaks);
  });

  it("never says a code, a type, a field, a reason or a model it does not know, whatever its shape", async () => {
    // Thirty-two lower case letters: the shape of a word, and of many secrets.
    const key = "qwertyuiopasdfghjklzxcvbnmqwerty";
    for (const [reply, line] of [
      [() => Response.json({ error: { type: "invalid_request_error", code: key, message: "no" } }, { status: 400 }), "ChatGPT answered 400 invalid_request_error"],
      [() => Response.json({ error: { type: key, code: "invalid_value" } }, { status: 400 }), "ChatGPT answered 400 invalid_value"],
      [() => Response.json({ error: { type: "invalid_request_error", param: key } }, { status: 400 }), "ChatGPT answered 400 invalid_request_error"],
      [() => Response.json({ error: { type: "invalid_request_error", param: "input[2]." + key } }, { status: 400 }), "ChatGPT answered 400 invalid_request_error"],
      [() => eventsWire([{ type: "error", error: { code: key } }]), "ChatGPT's answer reported an error"],
      [() => eventsWire([done({ type: "message", role: "assistant", content: [] }),
        { type: "response.incomplete", response: { id: "r", model: "gpt-6-luna", usage, incomplete_details: { reason: key } } }]), "ChatGPT's answer was cut short"],
      [() => eventsWire([{ type: "response.created", response: { headers: { "OpenAI-Model": "gpt-6-" + key.slice(0, 16) + "-" + key.slice(16) } } },
        done({ type: "message", role: "assistant", content: [] }), ends()]), "ChatGPT's answer came from another model"],
    ] as const) {
      const { proxy } = planProxy([reply]);
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe(line);
    }
    // A word it knows is said as itself.
    expect(await upstreamReason(Response.json({ error: { type: "invalid_request_error", code: "unsupported_parameter", param: "input[2].content" } }, { status: 400 }), "ChatGPT"))
      .toBe("ChatGPT answered 400 invalid_request_error unsupported_parameter (param: input[].content)");
  });

  it("says a field path and a model in their fixed forms only: no index, no date", async () => {
    expect(await upstreamReason(Response.json({ error: { type: "invalid_request_error", param: "input[987].content[654].id" } }, { status: 400 }), "ChatGPT"))
      .toBe("ChatGPT answered 400 invalid_request_error (param: input[].content[].id)");
    for (const [served, label] of [["gpt-6.2-sol-2099-12-31", "gpt-6.2-sol"], ["GPT-6.2-Sol", "gpt-6.2-sol"], [MODEL, MODEL], ["gpt-5.4-mini-2031-07-04", "gpt-5.4-mini"]]) {
      const { proxy } = planProxy([() => liteWire("message", { served })]);
      expect((await proxy.request(roomRequest(firstTurn))).status, served).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer came from another model (" + label + ")");
    }
  });

  it("keeps every line it is said in within 200 characters, the reason whole: the job program's, the room's check and Settings'", async () => {
    // As much as an answer can make a reason hold: many kinds of events and items, two content types, an unfinished event.
    const kinds = ["created", "in_progress", "output_item.added", "content_part.added", "output_text.delta", "output_text.done",
      "content_part.done", "function_call_arguments.delta", "reasoning_summary_text.delta", "metadata"];
    const items = ["message", "custom_tool_call", "web_search_call", "image_generation_call", "local_shell_call", "computer_call"];
    const text = kinds.map((kind) => 'data: {"type":"response.' + kind + '"}\n\n').join("") +
      items.map((type) => 'data: {"type":"response.output_item.added","item":{"type":"' + type + '"}}\n\n').join("") + 'data: {"type":';
    const reasons: string[] = [];
    for (const reply of [() => liteWire("bare", { text, contentType: "application/x-ndjson, text/event-stream" }),
      // The longest words a refusal may say: a known type and code, and a field path of known names.
      () => Response.json({ error: { type: "unprocessable_entity_error", code: "missing_required_parameter",
        param: "input[123].content[45].internal_chat_message_metadata_passthrough" } }, { status: 400 })]) {
      const { proxy } = planProxy([reply]);
      await proxy.request(roomRequest(firstTurn));
      reasons.push(proxy.problem()!);
    }
    expect(reasons[0]).toBe("ChatGPT's answer ended before it finished (application/x-ndjson and text/event-stream)");
    expect(reasons[1]).toBe("ChatGPT answered 400 unprocessable_entity_error missing_required_parameter");
    // The longest reason there may be.
    reasons.push("C" + "x".repeat(REASON_CHARS - 1));
    for (const reason of reasons) {
      expect(reason.length, reason).toBeLessThanOrEqual(REASON_CHARS);
      // The job program's whole line on standard error, as Desktop keeps it (jobRoom/main.ts, connected/run.ts).
      const job = noDeliveryLine(modelRequestFailure(reason));
      expect(job).toBe(NO_DELIVERY + MODEL_REQUEST_FAILED + " " + reason + ".");
      expect(job.length, job).toBeLessThanOrEqual(200);
      expect((PLAN_PROBE_FAILED + reason + ".").length).toBeLessThanOrEqual(200);
      expect(codexCheckFailure(PLAN_PROBE_FAILED + reason + ".")).toBe(true);
      const settings = plainJobFailure([job]);
      expect(settings).toBe("The job's model request could not be completed: " + reason + ".");
      expect(settings.length).toBeLessThanOrEqual(200);
    }
  });
});
