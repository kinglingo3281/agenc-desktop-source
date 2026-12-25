import { describe, expect, it, vi } from "vitest";
import { callTicks, leastAnswer, startingModels } from "../../../../../shared/paidModels.js";
import { CLAIM_CALLS, CLAIM_TOKENS } from "../../modelCall.js";
import { checkCodexPlan, checkCodexKey, createCodexProxy, MODEL, NO_PLAN_MODEL } from "./responses.js";
import { monotonicMs } from "../../claimClock.js";
import { streamReply } from "../../../../../../tests/fixtures/codex-room/provider.js";

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
// A stand-in Codex login token: it carries the account claim the host sends as chatgpt-account-id.
const token = b64({alg:"none",kid:"practice-only"}) + "." +
  b64({exp:4102444800,"https://api.openai.com/auth":{chatgpt_account_id:"acct-practice"}}) + ".practice-only-host-credential-42";
const input = {
  method: "POST",
  host: "127.0.0.1:18321",
  path: "/v1/responses",
  authorization: "Bearer room-placeholder",
  body: {
    model: "gpt-5.4-mini",
    stream: true,
    store: false,
    input: [{ role: "user", content: [{ type: "input_text", text: "Hello" }] }],
  },
};
const message = (text: string) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text }],
});
it("checks a key with the chosen model and effort, for free", async () => {
  const send = vi.fn<typeof fetch>(async () => Response.json({ input_tokens: 5 }));
  const choice = { model: { ...startingModels["codex-api"].model, id: "gpt-6.2-sol" }, effort: "xhigh" as const };
  await expect(checkCodexKey(token, new AbortController().signal, vi.fn(), send, choice)).resolves.toBeUndefined();
  expect(send).toHaveBeenCalledOnce();
  expect(String(send.mock.calls[0]![0])).toBe("https://api.openai.com/v1/responses/input_tokens");
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({ model: "gpt-6.2-sol", input: "Ready.", reasoning: { effort: "xhigh" } });
  // A key that may not use the model.
  const refused = vi.fn();
  await expect(checkCodexKey(token, new AbortController().signal, refused, async () => Response.json({ error: { code: "model_not_found" } }, { status: 404 }), choice)).rejects.toThrow(/could not verify this key/);
  expect(refused).not.toHaveBeenCalled();
});
it("keeps a provider's readiness diagnostic out of the wallet report", async () => {
  const send = async (): Promise<Response> => { throw new Error(token); };
  await expect(checkCodexKey(token, new AbortController().signal, vi.fn(), send))
    .rejects.toThrow(/^Codex could not verify this key\.$/);
});

const SNAPSHOT = startingModels["codex-api"];
/** GPT-5.4 mini: 0.75, 0.075 and 4.50 dollars for a million tokens, and a tenth more for a region. */
const COST = Math.ceil((100 * 7_500 + 20 * 750 + 12 * 45_000) * 1.1) / 1e10;
// A plan job here runs on the API's snapshot, which a plan may still list (the plan's own models: planModel.test.ts).
function setup(mode: "codex-api" | "codex-plan", cents = 100, output = [message("Welcome")], limits = {}) {
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/input_tokens") ? Response.json({ input_tokens: 30 }) : streamReply(output),
  );
  const proxy = createCodexProxy(mode, token, cents, new AbortController().signal, send, { ...(mode === "codex-plan" && { model: MODEL, choice: SNAPSHOT }), ...limits });
  return { proxy, send };
}
describe("the paid Codex provider", () => {
  it("builds fixed API requests, caps output and accounts for cached input", async () => {
    const { proxy, send } = setup("codex-api", 12);
    const reply = await proxy.request(input);
    expect(reply.status).toBe(200);
    expect(reply.body).toContain("Welcome");
    expect(send.mock.calls.map((call) => String(call[0]))).toEqual(["https://api.openai.com/v1/responses"]);
    const opts = send.mock.calls[0]![1]!;
    expect(opts.redirect).toBe("error");
    expect(opts.headers).toMatchObject({ authorization: "Bearer " + token });
    expect(JSON.parse(String(opts.body))).toMatchObject({
      model: MODEL,
      store: false,
      stream: true,
      reasoning: { effort: "none" },
      include: ["reasoning.encrypted_content"],
    });
    // As much answer as 12 cents pay for, beside the bytes of the request.
    const { max_output_tokens } = JSON.parse(String(opts.body));
    expect(max_output_tokens).toBeGreaterThan(20_000);
    expect(callTicks("codex-api", SNAPSHOT.model, 0, max_output_tokens)).toBeLessThanOrEqual(12 * 100_000_000);
    expect(proxy.finished()).toBe(true);
    expect(proxy.costUsd()).toBeCloseTo(COST, 12);
  });
  it("asks OpenAI for its free count only where the bytes of a request do not fit into what is left", async () => {
    const large = { ...input, body: { ...input.body, input: [{ role: "user", content: "word ".repeat(60_000) }] } };
    // 300 KB may be 300,000 tokens, 24.8 cents. OpenAI counts 60,000.
    const { proxy, send } = setup("codex-api", 12);
    send.mockResolvedValueOnce(Response.json({ input_tokens: 60_000 }));
    expect((await proxy.request(large)).status).toBe(200);
    expect(send.mock.calls.map((call) => String(call[0]).split("/").at(-1))).toEqual(["input_tokens", "responses"]);
    expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toMatchObject({ model: MODEL, reasoning: { effort: "none" } });
    const { max_output_tokens } = JSON.parse(String(send.mock.calls[1]![1]!.body));
    expect(callTicks("codex-api", SNAPSHOT.model, 66_064, max_output_tokens)).toBeLessThanOrEqual(12 * 100_000_000);
    expect(callTicks("codex-api", SNAPSHOT.model, 66_064, max_output_tokens + 1)).toBeGreaterThan(12 * 100_000_000);
    // Too much by the count as well: nothing is asked.
    const poor = setup("codex-api", 8);
    poor.send.mockResolvedValueOnce(Response.json({ input_tokens: 60_000 }));
    expect((await poor.proxy.request(large)).status).toBe(502);
    expect(poor.send).toHaveBeenCalledOnce();
    expect(poor.proxy.problem()).toBe("the next model call does not fit the job's allowance");
  });
  it("prices a plan call from the request it sends, and sends none its job cannot pay for", async () => {
    const probe = setup("codex-plan", 100);
    expect((await probe.proxy.request(input)).status).toBe(200);
    // The bytes of the request without how it is sent, the route's margin and the least answer of the effort.
    const sent = JSON.parse(String(probe.send.mock.calls[0]![1]!.body));
    for (const field of ["store", "stream", "include"]) delete sent[field];
    const cents = Math.ceil(callTicks("codex-plan", SNAPSHOT.model, Buffer.byteLength(JSON.stringify(sent)) + 2_048, leastAnswer(SNAPSHOT)) / 100_000_000);
    expect(cents).toBeLessThanOrEqual(5);
    const short = setup("codex-plan", cents - 1);
    expect((await short.proxy.request(input)).status).not.toBe(200);
    expect(short.send).not.toHaveBeenCalled();
    const enough = setup("codex-plan", cents);
    expect((await enough.proxy.request(input)).status).toBe(200);
  });
  it("uses SSE and omits unsupported fields on the plan route", async () => {
    const { proxy, send } = setup("codex-plan", 78);
    expect((await proxy.request(input)).status).toBe(200);
    const body = JSON.parse(String(send.mock.calls[0]![1]!.body));
    expect(body.max_output_tokens).toBeUndefined();
    expect(body.stream).toBe(true);
    expect(body.store).toBe(false);
    expect(body.tools[0].type).toBe("namespace");
    // The plan goes to the official ChatGPT Codex route, with the account id Codex itself sends.
    expect(String(send.mock.calls[0]![0])).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(send.mock.calls[0]![1]!.headers).toMatchObject({authorization:"Bearer " + token, "chatgpt-account-id":"acct-practice"});
  });
  it.each([
    ["/oauth/token", "auth.openai.com"], ["/api/accounts/oauth/token", "127.0.0.1:18321"], ["/backend-api/codex/responses", "127.0.0.1:18321"],
    ["/v1/refresh", "127.0.0.1:18321"], ["/v1/responses", "auth.openai.com"], ["/v1/models", "127.0.0.1:18321"],
  ])("never lets the room's own refresh or any other route reach the network (%s on %s)", async (path, host) => {
    const { proxy, send } = setup("codex-plan", 100);
    for (const authorization of ["Bearer room-placeholder", "Bearer " + token, "refresh-placeholder"])
      expect((await proxy.request({ ...input, path, host, authorization, body: { grant_type: "refresh_token", refresh_token: "room-placeholder" } })).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
  it("answers the room only with the model reply, never the real token or account", async () => {
    const { proxy } = setup("codex-plan", 78);
    const reply = await proxy.request(input);
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain(token);
    expect(reply.body).not.toContain("acct-practice");
  });
  it("refuses a plan token with no account claim before any request", async () => {
    const send = vi.fn<typeof fetch>(async () => streamReply([message("Welcome")]));
    const proxy = createCodexProxy("codex-plan", "practice-only-host-credential-42", 100, new AbortController().signal, send, { model: MODEL, choice: SNAPSHOT });
    expect((await proxy.request(input)).status).not.toBe(200);
    expect(send).not.toHaveBeenCalled();
  });
  it("preserves assistant phases and requires a final answer before delivery", async () => {
    const { proxy, send } = setup("codex-plan", 200);
    send.mockResolvedValueOnce(streamReply([{ ...message("Working"), phase: "commentary" }]));
    expect((await proxy.request(input)).body).toContain('"phase":"commentary"');
    expect(proxy.finished()).toBe(false);
    send.mockResolvedValueOnce(streamReply([{ ...message("Done"), phase: "final_answer" }]));
    const reply = await proxy.request({ ...input, body: { ...input.body, input: [
      ...input.body.input, { ...message("Working"), phase: "commentary" },
    ] } });
    expect(JSON.parse(String(send.mock.calls[1]![1]!.body)).input.at(-1).phase).toBe("commentary");
    expect(reply.body).toContain('"phase":"final_answer"');
    expect(proxy.finished()).toBe(true);
  });
  it("keeps incomplete output and reflected command arguments in the host", async () => {
    const command = token.replace("p", "\\u0070");
    for (const output of [
      [{ ...message("Unfinished"), status: "incomplete" }],
      [{ type: "function_call", name: "room_shell", call_id: "call_room", arguments: '{"command":"' + command + '"}' }],
    ]) {
      const { proxy, send } = setup("codex-api");
      send.mockResolvedValueOnce(streamReply(output));
      expect((await proxy.request(input)).status).toBe(502);
      expect(proxy.costUsd()).toBeGreaterThan(0);
      expect(proxy.finished()).toBe(false);
    }
  });
  it.each(["//v1/responses", "/v1/responses/", "/v1/responses?x=y", "https://api.openai.com/v1/responses"])(
    "refuses target %s",
    async (path) => {
      const { proxy, send } = setup("codex-api");
      expect((await proxy.request({ ...input, path })).status).toBe(403);
      expect(send).not.toHaveBeenCalled();
    },
  );
  it.each([token, Buffer.from(token).toString("base64url"), Buffer.from(token).toString("hex")])(
    "withholds a credential across output fields",
    async (encoded) => {
      const { proxy } = setup("codex-plan", 100, [message(encoded.slice(0, 8)), message(encoded.slice(8))]);
      const reply = await proxy.request(input);
      expect(reply.status).not.toBe(200);
      expect(reply.body).not.toContain(encoded.slice(0, 8));
    },
  );
});

describe("Codex claim limits", () => {
  it.each(["plain","separately encoded"])("blocks %s fixture token fragments across corrections", async (form) => {
    const field = (part:string) => form === "plain" ? part : Buffer.from(part).toString("base64");
    const states = new Map<string, number[][]>();
    const reflection = {
      read: (tag: string) => states.get(tag),
      save: (tag: string, offsets: number[][]) => { states.set(tag, offsets); },
    };
    const meter = { tokens: 0, calls: 0, record: vi.fn(), reflection };
    const first = setup("codex-plan", 100, [message(field(token.slice(0, 8)))], { meter });
    expect((await first.proxy.request(input)).status).toBe(200);
    const revision = setup("codex-plan", 100, [message(field(token.slice(8)))], { meter });
    expect((await revision.proxy.request(input)).status).toBe(502);
    expect(JSON.stringify([...states])).not.toContain(token.slice(0, 8));
  });
  it("keeps counted attempts and previous tokens across revisions", async () => {
    for (const [tokens, calls] of [
      [0, CLAIM_CALLS],
      [CLAIM_TOKENS, 1],
    ]) {
      const meter = { tokens: tokens!, calls: calls!, record: vi.fn() };
      const { proxy, send } = setup("codex-plan", 200, [message("Owed")], { meter });
      expect((await proxy.request(input)).status).not.toBe(200);
      expect(send).not.toHaveBeenCalled();
    }
    // Past the old fixed limits of a claim the job's money still decides alone.
    const meter = { tokens: 5_000_000, calls: 200, record: vi.fn() };
    const { proxy } = setup("codex-plan", 200, [message("Paid")], { meter });
    expect((await proxy.request(input)).status).toBe(200);
    expect(meter.record).toHaveBeenLastCalledWith(5_000_132, 201);
  });
  it("refuses additional spending after an incomplete stream and counts all that its call held", async () => {
    const recordUsage = vi.fn(),
      meter = { tokens: 4, calls: 3, record: vi.fn() };
    const { proxy, send } = setup("codex-plan", 100, [message("ok")], { recordUsage, meter });
    send.mockResolvedValueOnce(
      new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n', {
        headers: { "content-type": "text/event-stream" },
      }),
    );
    expect((await proxy.request(input)).body).not.toContain("partial");
    expect(recordUsage.mock.calls).toEqual([[null], [proxy.costUsd()]]);
    expect(proxy.costUsd()).toBeCloseTo(0.6357, 4);
    expect(meter.record.mock.calls).toEqual([[4, 4], [CLAIM_TOKENS, 4], [expect.any(Number), 4]]);
    await proxy.request(input);
    expect(send).toHaveBeenCalledTimes(1);
    expect(proxy.finished()).toBe(false);
  });
  it("keeps measured cost if a durable reservation crosses the expiry", async () => {
    let current = true;
    const recordUsage = vi.fn();
    const { proxy, send } = setup("codex-api", 100, [message("ok")], { recordUsage, current: () => current });
    await proxy.request(input);
    const cost = proxy.costUsd();
    recordUsage.mockImplementation((value) => {
      if (value === null) current = false;
    });
    expect((await proxy.request(input)).status).not.toBe(200);
    expect(recordUsage).toHaveBeenLastCalledWith(cost);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("stops between the API count and inference on a switch and sends zero on an expired claim", async () => {
    let current = true;
    const { proxy, send } = setup("codex-api", 5, [message("ok")], { current: () => current });
    send.mockImplementationOnce(async () => {
      current = false;
      return Response.json({ input_tokens: 11 });
    });
    expect((await proxy.request({ ...input, body: { ...input.body, input: [{ role: "user", content: "a".repeat(100_000) }] } })).status).not.toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
    const expired = setup("codex-plan", 100, [message("ok")], { deadline: monotonicMs() - 1 });
    await expired.proxy.request(input);
    expect(expired.send).not.toHaveBeenCalled();
  });
  it("aborts an active read and sends no concurrent call", async () => {
    const stop = new AbortController();
    let begin!: () => void;
    const started = new Promise<void>((yes) => {
      begin = yes;
    });
    const send = vi.fn<typeof fetch>(async (_, init) => {
      begin();
      return new Promise((_, no) => init?.signal?.addEventListener("abort", () => no(new Error("stopped"))));
    });
    const proxy = createCodexProxy("codex-plan", token, 100, stop.signal, send, { model: MODEL, choice: SNAPSHOT });
    const pending = proxy.request(input);
    await started;
    expect((await proxy.request(input)).status).toBe(403);
    stop.abort();
    expect((await pending).status).not.toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("rebuilds tool schemas and strips guest routing and billing options", async () => {
    const { proxy, send } = setup("codex-api");
    await proxy.request({
      ...input,
      body: {
        ...input.body,
        tools: [{ type: "web_search" }],
        service_tier: "priority",
        metadata: { source: "unused-foreign-origin" },
        max_output_tokens: 900000,
      },
    });
    const sent = send.mock.calls.map((call) => String(call[1]?.body)).join(" ");
    expect(sent).not.toMatch(/web_search|priority|foreign-origin|900000/);
    expect(sent).toContain("room_shell");
  });
  it.each([
    { type: "input_image", image_url: "https://example.invalid/image" },
    { type: "input_file", file_id: "fake" },
  ])("refuses remote input before counting", async (part) => {
    const { proxy, send } = setup("codex-api");
    expect(
      (await proxy.request({ ...input, body: { ...input.body, input: [{ role: "user", content: [part] }] } }))
        .status,
    ).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
  it("marks a denied credential and hides upstream diagnostics", async () => {
    const onLoginRefused = vi.fn();
    const { proxy, send } = setup("codex-api", 100, [message("ok")], { onLoginRefused });
    // The key's own check is refused as well.
    send.mockResolvedValueOnce(new Response(token, { status: 403 })).mockResolvedValueOnce(new Response(token, { status: 403 }));
    expect((await proxy.request(input)).body).not.toContain(token);
    expect(onLoginRefused).toHaveBeenCalledOnce();
    expect(proxy.loginRefused()).toBe(true);
  });
});

it.each([401, 403])("records refusal %i before an unreadable response body", async status => {
  const onLoginRefused = vi.fn();
  const {proxy, send} = setup("codex-api", 100, undefined, {onLoginRefused});
  const body = new ReadableStream({cancel() { throw new Error("Broken connection"); }});
  send.mockResolvedValueOnce(new Response(body, {status})).mockResolvedValueOnce(new Response(null, {status}));
  expect((await proxy.request(input)).status).toBe(502);
  expect(onLoginRefused).toHaveBeenCalledOnce();
  expect(proxy.loginRefused()).toBe(true);
});

it("records exact usage from a terminal incomplete turn without delivering output", async () => {
  const recordUsage = vi.fn(), record = vi.fn();
  const {proxy,send} = setup("codex-plan",100,undefined,{recordUsage,meter:{tokens:7,calls:1,record}});
  const response = await streamReply([message("partial")]).text();
  send.mockResolvedValueOnce(new Response(response.replaceAll("completed","incomplete"),{headers:{"content-type":"text/event-stream"}}));
  expect((await proxy.request(input)).status).toBe(502);
  expect(proxy.finished()).toBe(false);
  expect(recordUsage).toHaveBeenLastCalledWith(expect.closeTo(COST,10));
  expect(record).toHaveBeenLastCalledWith(139,2);
});

it("checks the boot clock again before dispatch after a suspended count", async () => {
  let clock = monotonicMs();
  const {proxy, send} = setup("codex-api",5,undefined,{deadline:clock+30_000,now:()=>clock});
  send.mockImplementationOnce(async()=>{clock+=120_000; return Response.json({input_tokens:10});});
  expect((await proxy.request({...input,body:{...input.body,input:[{role:"user",content:"a".repeat(100_000)}]}})).status).not.toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
});

it("keeps the reservation when an answer reports more use than its call held", async () => {
  const recordUsage = vi.fn(), record = vi.fn();
  const {proxy,send} = setup("codex-plan",20,undefined,{recordUsage,meter:{tokens:0,calls:0,record}});
  const response = {model:MODEL,status:"incomplete",usage:{
    input_tokens:300000,output_tokens:1,total_tokens:300001,input_tokens_details:{cached_tokens:0}}};
  send.mockResolvedValueOnce(new Response("data: "+JSON.stringify({type:"response.incomplete",response})+"\n\n",
    {headers:{"content-type":"text/event-stream"}}));
  expect((await proxy.request(input)).status).toBe(502);
  expect(recordUsage).toHaveBeenLastCalledWith(null);
  expect(record).toHaveBeenLastCalledWith(CLAIM_TOKENS,1);
});

it.each([[401, 401], [403, 403], [403, 200]])("restores measured use and keeps the attempt after inference refuses with %s and the key's check answers %s", async (status, check) => {
  const record = vi.fn(), recordUsage = vi.fn(), refusal = vi.fn();
  const {proxy,send} = setup("codex-api", 200, [message("ok")], {meter:{tokens:123,calls:4,record},recordUsage,onLoginRefused:refusal});
  send.mockResolvedValueOnce(new Response(null,{status})).mockResolvedValueOnce(Response.json({input_tokens:9},{status:check}));
  expect((await proxy.request(input)).status).toBe(502);
  expect(refusal).toHaveBeenCalledTimes(check === 200 ? 0 : 1);
  expect(record).toHaveBeenLastCalledWith(123,5);
  expect(recordUsage).toHaveBeenLastCalledWith(0);
});

it("authenticates a cached plan grant using the provider catalog before inference", async () => {
  const refused=vi.fn(), signal=new AbortController().signal;
  const send=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null,{status:401}));
  await expect(checkCodexPlan(token,signal,refused,send)).rejects.toThrow(/verify/);
  expect(refused).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]).toEqual([expect.stringMatching(/^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?client_version=/),expect.objectContaining({method:"GET",redirect:"error",headers:expect.objectContaining({authorization:"Bearer "+token,"chatgpt-account-id":"acct-practice"})})]);
  // A plan that lists the API key's snapshot: the check's test request to it gets the standard request and answer.
  send.mockResolvedValueOnce(Response.json({models:[{slug:MODEL,visibility:"list"}]}))
    .mockResolvedValueOnce(streamReply([message("ready")], MODEL, MODEL));
  await expect(checkCodexPlan(token,signal,refused,send,SNAPSHOT)).resolves.toBe(MODEL);
  expect(JSON.parse(String(send.mock.calls[2]![1]!.body))).toMatchObject({model:MODEL, tools:[{type:"namespace", name:"room"}]});
  // A plan that answers with its catalog and lists none of the allowed models says so, not that the login failed.
  send.mockResolvedValueOnce(Response.json({models:[{slug:"another-model",visibility:"list"},{slug:MODEL,visibility:"hide"}]}));
  await expect(checkCodexPlan(token,signal,refused,send,SNAPSHOT)).rejects.toThrow(NO_PLAN_MODEL);
  expect(refused).toHaveBeenCalledOnce();
});

