import { monotonicMs } from "../claimClock.js";
import { describe, expect, it, vi } from "vitest";
import { CLAIM_CALLS } from "../modelCall.js";
import { createProviderProxy, MODEL, PLACEHOLDER } from "./provider.js";
import { reviewedModels, usedTicks, startingModels, TICKS_PER_DOLLAR } from "../../../../shared/paidModels.js";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { answerStream } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { takeClaimReservation } from "./claimSpend.js";

const fake = "fake-host-only-provider-secret";
let asked = 0;
/** Another question each time: the same one again gets the same answer, without another call. */
const question = () => ({
  method: "POST",
  host: "127.0.0.1:18321",
  path: "/v1/messages?beta=true",
  authorization: "Bearer " + PLACEHOLDER,
  body: { model: MODEL, max_tokens: 32, messages: [{ role: "user", content: "Summarize the notes. Part " + ++asked }] },
});
const reply = {
  id: "msg_local",
  model: MODEL,
  type: "message",
  role: "assistant",
  content: [{ type: "text", text: "Done." }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 4 },
};
/** The provider's free count, or its answer as a stream. */
type Whole = Record<string, unknown> & { content?: (Record<string, unknown> & { type: string })[]; stop_reason?: string };
const answers = (url: unknown, message: Whole | (() => Whole), input_tokens = 10) => {
  if (String(url).endsWith("count_tokens")) return Response.json({ input_tokens });
  const whole = typeof message === "function" ? message() : message;
  return new Response(answerStream({ ...whole, ...(whole.stop_reason === "end_turn" && whole.content?.some(b => b.type === "tool_use") && { stop_reason: "tool_use" }) }));
};
function setup(result: Whole = reply, cents = 10) {
  const fetcher = vi.fn<typeof fetch>(async (url) => answers(url, result));
  const abort = new AbortController();
  return { fetcher, abort, proxy: createProviderProxy(fake, cents, abort.signal, fetcher) };
}
it.each([false, true])("withholds wrapped encodings and a bearer completed in a later reply (stream=%s)", async stream => {
  for (const encoded of [fake, Buffer.from(fake).toString("base64"), Buffer.from(fake).toString("base64url"),
    Buffer.from(fake).toString("hex"), Array.from(Buffer.from(fake), b => "%" + b.toString(16)).join("")]) {
    const wrap = (value: string) => value.match(/.{1,6}/g)!.join(" \r\n");
    for (const parts of [[wrap(encoded)], [encoded.slice(0, 12), wrap(encoded.slice(12))]]) {
      let index = 0;
      const send = async (url: unknown) => answers(url, () => ({ ...reply, content: [{ type: "text", text: parts[index++] }] }), 5);
      const proxy = createProviderProxy(fake, 100, new AbortController().signal, send);
      const ask = () => proxy.request({ ...question(), body: { ...question().body, stream } });
      if (parts.length > 1) expect((await ask()).status).toBe(200);
      expect((await ask()).status).toBe(502);
    }
  }
});

it.each([false, true])("lets a large reply without the credential through, and still withholds split pieces (stream=%s)", async stream => {
  const big = "lorem ipsum dolor sit amet ".repeat(8000);
  expect(big.length).toBeGreaterThan(200_000);
  const proxy = createProviderProxy(fake, 100, new AbortController().signal, async url =>
    answers(url, { ...reply, content: [{ type: "text", text: big }] }, 2));
  expect((await proxy.request({ ...question(), body: { ...question().body, stream } })).status).toBe(200);
  // The reverse-order case still holds after a large harmless reply.
  const parts = [fake.slice(15), big, fake.slice(0, 15)];
  let turn = 0;
  const send: typeof fetch = async url => answers(url, () => ({ ...reply, content: [{ type: "text", text: parts[turn++] }] }), 2);
  const split = createProviderProxy(fake, 100, new AbortController().signal, send);
  const ask = () => split.request({ ...question(), body: { ...question().body, stream } });
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(502);
});

it.each([false, true])("withholds a credential whose pieces arrive last part first (stream=%s)", async stream => {
  const parts = [fake.slice(15), fake.slice(0, 15)];
  let turn = 0;
  const send: typeof fetch = async url => answers(url, () => ({ ...reply, content: [{ type: "text", text: parts[turn++] }] }), 2);
  const proxy = createProviderProxy(fake, 10, new AbortController().signal, send);
  const ask = () => proxy.request({ ...question(), body: { ...question().body, stream } });
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(502);
});

it.each([false, true])("checks independently decoded bytes across replies and fields (stream=%s)", async stream => {
  const parts = [Buffer.from(fake.slice(0, 7)).toString("base64"), Buffer.from(fake.slice(7, 15)).toString("hex"),
    Buffer.from(fake.slice(15)).toString("base64url")];
  let turn = 0;
  const send: typeof fetch = async url => answers(url, () => ({ ...reply, content: ++turn === 1 ? [{type:"text", text:parts[0]}] :
      [{type:"text", text:parts[1]}, {type:"tool_use",name:"Bash",id:"fixture",input:{description:parts[2]}}] }), 2);
  const proxy = createProviderProxy(fake, 10, new AbortController().signal, send);
  const ask = () => proxy.request({...question(),body:{...question().body,stream}});
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(502);
});

it("cancels an active request when the boot clock passes the cutoff during sleep", async () => {
  let boot = 1000;
  const stop = new AbortController();
  const rescue = setTimeout(() => stop.abort(), 1500);
  const send: typeof fetch = async (_url, init) => {
    boot += 120_000;
    await new Promise<void>(resolve => init!.signal!.addEventListener("abort", () => resolve(), {once:true}));
    throw new Error("stopped");
  };
  try {
    const proxy = createProviderProxy(fake, 10, stop.signal, send, {deadline:31_000,now:()=>boot});
    expect((await proxy.request(question())).status).toBe(502);
    expect(stop.signal.aborted).toBe(false);
  } finally { clearTimeout(rescue); stop.abort(); }
});

it("stops the authenticated request at its monotonic cutoff with a slow host clock", async () => {
  const wall=vi.spyOn(Date,"now").mockReturnValue(0);
  const controller=new AbortController();
  const now=()=>Number(process.hrtime.bigint()/1_000_000n);
  let calls=0, timedOut=false;
  const watchdog=setTimeout(()=>controller.abort(),250);
  try {
    const send: typeof fetch=async(_url,init)=>{
      calls++;
      const signal=init!.signal!;
      await new Promise<void>(done=>signal.addEventListener("abort",()=>done(),{once:true}));
      timedOut=!controller.signal.aborted;
      throw new Error("Stopped.");
    };
    const proxy=createProviderProxy(fake,10,controller.signal,send,{deadline:now()+40,now});
    expect((await proxy.request(question())).status).toBe(502);
    expect(calls).toBe(1);
    expect(timedOut).toBe(true);
  } finally {clearTimeout(watchdog);wall.mockRestore();}
});

it("records zero when a count-only refusal precedes all inference", async () => {
  const root = mkdtempSync(join(tmpdir(), "count-only-"));
  try {
    const claim = roomClaim(root, 5);
    const receipt = takeClaimReservation(claim, 5);
    try {
      const send = vi.fn(async () => Response.json({input_tokens: 60_000}));
      const proxy = createProviderProxy(fake, 5, new AbortController().signal, send, {recordUsage:receipt, meter:receipt.meter});
      expect((await proxy.request(question())).status).toBe(502);
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(readFileSync(claim.receipt, "utf8"))).toEqual({costUsd:0});
    } finally { receipt.close(); }
  } finally { rmSync(root, {recursive:true,force:true}); }
});

describe("one room's provider", () => {
  it("replaces the placeholder outside the VM and returns only the model reply", async () => {
    const { proxy, fetcher } = setup();
    const res = await proxy.request(question());
    expect(res.status).toBe(200);
    expect(res.body).toContain("Done.");
    expect(JSON.stringify(res)).not.toContain(fake);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://api.anthropic.com/v1/messages/count_tokens",
      "https://api.anthropic.com/v1/messages",
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + fake);
      expect(init?.redirect).toBe("error");
    }
    expect(proxy.costUsd()).toBeCloseTo(0.00003);
  });
  it("accepts only the room endpoint, message route, placeholder and fixed model", async () => {
    for (const changes of [
      { host: "elsewhere.example" },
      { method: "GET" },
      { path: "/v1/files" },
      { path: "https://other.example/v1/messages" },
      { path: "/v1/messages?extra=1" },
      { authorization: "Bearer other" },
      { body: { ...question().body, model: "other" } },
      { body: { ...question().body, tools: [{ type: "web_search_20250305", name: "web_search" }] } },
      {
        body: {
          ...question().body,
          messages: [
            {
              role: "user",
              content: [{ type: "image", source: { type: "url", url: "https://outside.example/image" } }],
            },
          ],
        },
      },
    ]) {
      const { proxy, fetcher } = setup();
      expect((await proxy.request({ ...question(), ...changes })).status).toBeGreaterThanOrEqual(400);
      expect(fetcher).not.toHaveBeenCalled();
    }
  });
  it("refuses further work after stop and drops reflected credentials", async () => {
    const { proxy, abort, fetcher } = setup({ ...reply, content: [{ type: "text", text: fake }] });
    const res = await proxy.request(question());
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res)).not.toContain(fake);
    abort.abort();
    fetcher.mockClear();
    expect((await proxy.request(question())).status).toBeGreaterThanOrEqual(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("refuses a call that will not fit the reward", async () => {
    const { proxy, fetcher } = setup(reply, 5);
    fetcher.mockImplementation(async () => Response.json({ input_tokens: 60_000 }));
    expect((await proxy.request(question())).status).toBeGreaterThanOrEqual(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("keeps upstream errors, headers and redirects outside the room", async () => {
    for (const status of [301, 401, 403, 500]) {
      const { proxy, fetcher } = setup();
      fetcher.mockResolvedValue(
        new Response(fake, { status, headers: { location: "https://elsewhere.example/" + fake, "x-should-retry": "false" } }),
      );
      const answer = await proxy.request(question());
      expect(answer.status).toBe(502);
      expect(JSON.stringify(answer)).not.toContain(fake);
      expect(proxy.loginRefused()).toBe(status === 401 || status === 403);
      // A refused login ends at the free count, after a 403 once the login's own check says so too. Any other refusal of
      // the count is asked again as the call itself.
      expect(fetcher).toHaveBeenCalledTimes(status === 401 ? 1 : 2);
      expect(fetcher.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
      expect(proxy.finished()).toBe(false);
    }
  });

  it("aborts the active request when the job stops and allows one call at a time", async () => {
    const { proxy, fetcher, abort } = setup();
    fetcher.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error(fake)), { once: true });
        }),
    );
    const first = proxy.request(question());
    expect((await proxy.request(question())).status).toBe(403);
    abort.abort();
    const stopped = await first;
    expect(stopped.status).toBe(502);
    expect(JSON.stringify(stopped)).not.toContain(fake);
    expect((await proxy.request(question())).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("sends only approved fields and as long an answer as the money pays for", async () => {
    const { proxy, fetcher } = setup(reply, 10);
    const q = question();
    const res = await proxy.request({
      ...q,
      headers: { cookie: "from-room", "x-api-key": "from-room" },
      body: {
        ...q.body,
        max_tokens: 50_000,
        metadata: { user_id: "from-room" },
        stream: true,
      },
    });
    expect(res.type).toBe("text/event-stream");
    const [, init] = fetcher.mock.calls[1]!;
    expect(new Headers(init?.headers).get("cookie")).toBeNull();
    expect(new Headers(init?.headers).get("x-api-key")).toBeNull();
    const data = JSON.parse(String(init?.body));
    // What ten cents leave for it at 5.50 dollars a million, when a last answer can still follow. Not the 50,000 the room asked for.
    expect(data.max_tokens).toBeGreaterThan(6_800);
    expect(data.max_tokens).toBeLessThan(7_800);
    expect(data.stream).toBe(true);
    expect(data.metadata).toBeUndefined();
    expect((await setup(reply, 0).proxy.request(q)).status).toBe(403);
  });

  it("goes on past 64 calls and a million tokens, and ends a loop", async () => {
    const { proxy, fetcher } = setup(reply, 1000);
    for (let i = 0; i < 70; i++) expect((await proxy.request(question())).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(70);
    const choice = { model: reviewedModels.anthropic[1], effort: "low" as const };
    const send: typeof fetch = async url => answers(url, { ...reply, model: choice.model.id, usage: { input_tokens: 400_000, output_tokens: 4 } }, 400_000);
    const big = createProviderProxy(fake, 100_000, new AbortController().signal, send, { choice });
    for (let i = 0; i < 4; i++) expect((await big.request(question())).status).toBe(200);
    expect(big.costUsd()).toBeCloseTo(4 * (400_000 * 4 + 4 * 20) * 1.1 / 1e6, 6);
    const looping = createProviderProxy(fake, 1000, new AbortController().signal, fetcher, { meter: { tokens: 0, calls: CLAIM_CALLS - 1, record: () => {} } });
    expect((await looping.request(question())).status).toBe(200);
    expect((await looping.request(question())).status).toBe(502);
    expect(looping.problem()).toBe("the job made too many model calls");
  });
});

describe("reviewed provider boundaries", () => {
  it("accepts unrelated ordinary text across a long conversation", async () => {
    const send = async (url: unknown) => answers(url, {...reply,content:[{type:"text",text:"I have attached the practice report. It contains the requested example and totals."}]}, 4);
    const p = createProviderProxy("a".repeat(16),100,new AbortController().signal,send);
    for (let i=0;i<20;i++) expect((await p.request(question())).status).toBe(200);
  });
  it("carries a partial reflection into a new execution of the same claim", async () => {
    const folder = mkdtempSync(join(tmpdir(),"claim-reflection-"));
    const parts=[fake.slice(0,12),fake.slice(12)];
    try {
      for (const [index,text] of parts.entries()) {
        const claim=roomClaim(folder,10,20);
        writeFileSync(join(dirname(claim.receipt),"budget"),"20");
        const receipt=takeClaimReservation(claim,10);
        const send=async (url:unknown)=>answers(url, {...reply,content:[{type:"text",text}]}, 5);
        const proxy=createProviderProxy(fake,10,new AbortController().signal,send,{meter:receipt.meter});
        try { expect((await proxy.request(question())).status).toBe(index===0 ? 200 : 502); } finally { receipt.close(); }
      }
    } finally { rmSync(folder,{recursive:true,force:true}); }
  });
  it("carries the claim's counts and its money through an approved revision", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claim-revision-"));
    const send = vi.fn<typeof fetch>(async url => answers(url, { ...reply, usage: { input_tokens: 150_000, output_tokens: 0 } }, 150_000));
    const open = () => {
      const claim = roomClaim(folder, 1000, 3000);
      writeFileSync(join(dirname(claim.receipt), "budget"), "3000");
      const receipt = takeClaimReservation(claim, 1000);
      return { p: createProviderProxy(fake, 1000, new AbortController().signal, send, { recordUsage: receipt, meter: receipt.meter }), receipt, claim };
    };
    try {
      const earlier = open();
      try { earlier.receipt.meter.record(900_000, 63); }
      finally { earlier.receipt.close(); }
      const first = open();
      try { expect((await first.p.request(question())).status).toBe(200); }
      finally { first.receipt.close(); }
      // Restoring the editable worker files cannot roll back the wallet's claim counters.
      rmSync(join(folder, "service-usage"), { recursive: true });
      const revision = open();
      try {
        expect(revision.receipt.meter).toMatchObject({ tokens: 1_050_000, calls: 64 });
        // They are kept for the wallet. The money of the round is what limits it.
        expect((await revision.p.request(question())).status).toBe(200);
        expect(JSON.parse(readFileSync(revision.claim.round + ".counts", "utf8"))).toEqual({ tokens: 150_000, calls: 1 });
        expect(JSON.parse(readFileSync(revision.claim.receipt, "utf8")).costUsd).toBeCloseTo(0.165, 8);
      } finally { revision.receipt.close(); }
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
  it.each([false, true])("filters all guest-visible fields and common encodings (stream=%s)", async stream => {
    const marker = "~~~fake_room-abcdef-01";
    const bytes = Buffer.from(marker);
    const encodings = [marker, bytes.toString("base64"), bytes.toString("base64url"),
      bytes.toString("hex").toUpperCase(), Array.from(bytes, byte => "%" + byte.toString(16)).join(""),
      "~~~fake%5Froom-abcdef-01",
      Buffer.from("Bearer " + marker + " in a synthetic response").toString("base64"),
      Buffer.from("id" + marker + " suffix").toString("base64url")];
    expect(bytes.toString("base64")).toContain("+");
    for (const encoded of encodings) {
      const split = 7;
      for (const content of [
        [{type:"text", text:encoded}],
        [{type:"text", text:encoded.slice(0, split)}, {type:"tool_use", name:"Bash", id:"tool_1", input:{command:encoded.slice(split)}}],
        [{type:"tool_use", name:"Bash", id:encoded.slice(0, split), input:{[encoded.slice(split, split + 3)]:encoded.slice(split+3)}}],
      ]) {
        const send = async (url: unknown) => answers(url, { ...reply, content }, 5);
        const p = createProviderProxy(marker, 10, new AbortController().signal, send);
        const res = await p.request({ ...question(), body: { ...question().body, stream } });
        expect(res.status).toBe(502);
        expect(res.body).not.toContain(encoded.slice(split));
      }
    }
  });

  it("restores the measured receipt when its next flush crosses the deadline before send", async () => {
    let now = Date.now(), writes = 0;
    const deadline = now + 60_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const costs: (number | null)[] = [];
    const send = vi.fn<typeof fetch>(async url => answers(url, { ...reply, usage: { input_tokens: 80000, output_tokens: 0 } }));
    try {
      const p = createProviderProxy(fake, 20, new AbortController().signal, send, { deadline, now: () => now,
        recordUsage: cost => { costs.push(cost); if (cost === null && ++writes === 2) now = deadline; } });
      expect((await p.request(question())).status).toBe(200);
      expect((await p.request(question())).status).toBe(502);
      expect(send.mock.calls).toHaveLength(3);
      expect(costs.at(-1)).toBeCloseTo(0.088, 8);
    } finally { clock.mockRestore(); }
  });
  it.each([[80_000, 10], [190_000, 23]])("checks the remaining balance before counting again (%i tokens)", async (input, cents) => {
    const { proxy, fetcher } = setup({ ...reply, usage: { input_tokens: input, output_tokens: 0 } }, cents);
    expect((await proxy.request(question())).status).toBe(200);
    expect((await proxy.request(question())).status).toBe(502);
    expect((await proxy.request(question())).status).toBe(403);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("withholds a bearer split between decoded blocks (stream=%s)", async stream => {
    const parts = [fake.slice(0, 12), fake.slice(12)];
    const { proxy } = setup({ ...reply, content: parts.map(text => ({ type: "text", text })) });
    const q = question();
    const answer = await proxy.request({ ...q, body: { ...q.body, stream } });
    expect(answer.status).toBe(502);
    for (const part of parts) expect(answer.body).not.toContain(part);
  });

  it.each([false, true])("refuses an unfinished pause turn (stream=%s)", async stream => {
    const { proxy } = setup({ ...reply, stop_reason: "pause_turn" });
    const q = question();
    expect((await proxy.request({ ...q, body: { ...q.body, stream } })).status).toBe(502);
    expect(proxy.finished()).toBe(false);
  });

  it("prices actual cache writes at their reported duration", async () => {
    const { proxy, fetcher } = setup();
    fetcher.mockImplementation(async url => answers(url, {
      ...reply, usage: { input_tokens: 10, output_tokens: 4, cache_creation_input_tokens: 120,
        cache_read_input_tokens: 10, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 20 } },
    }));
    expect((await proxy.request(question())).status).toBe(200);
    expect(proxy.costUsd()).toBeCloseTo((10 + 20 + 125 + 40 + 1) * 1.1 / 1e6, 9);
    expect(usedTicks("claude-code", startingModels["claude-code"].model, { input: 10, output: 4, cached: 10, written: 132 }) / TICKS_PER_DOLLAR).toBe(proxy.costUsd());
  });

  it("spends the whole held sum when the cache usage is inconsistent", async () => {
    const { proxy, fetcher } = setup();
    fetcher.mockImplementation(async url => answers(url, {
      ...reply, usage: { ...reply.usage, cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 3 } },
    }));
    expect((await proxy.request(question())).status).toBe(200);
    // By its own counts it would be a thousandth of that.
    expect(proxy.costUsd()).toBeGreaterThan(0.04);
  });

  it("takes a request of the room up to the size its gateway passes on", async () => {
    const { proxy, fetcher } = setup(reply, 1000);
    const q = question(), limit = 512 * 1024;
    q.body.messages[0]!.content += "x".repeat(limit - Buffer.byteLength(JSON.stringify(q.body)) + 1);
    expect((await proxy.request(q)).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    q.body.messages[0]!.content = q.body.messages[0]!.content.slice(0, -1);
    expect((await proxy.request(q)).status).toBe(200);
  });

  it.each([false, true])("checks the monotonic cutoff before each POST (during count=%s)", async duringCount => {
    const start = Date.now(), deadline = start + 1000;
    let now = duringCount ? start : deadline;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const fetcher = vi.fn<typeof fetch>(async url => {
        now = deadline;
        return answers(url, reply);
      });
      const proxy = createProviderProxy(fake, 100, new AbortController().signal, fetcher, { deadline, now: () => now });
      expect((await proxy.request(question())).status).toBeGreaterThanOrEqual(400);
      expect(fetcher).toHaveBeenCalledTimes(duringCount ? 1 : 0);
    } finally { clock.mockRestore(); }
  });
});

it("aborts an active authenticated request at the claim deadline", async () => {
  let aborted = false;
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener("abort", () => { aborted = true; reject(new Error()); }, { once: true });
  }));
  const stop = new AbortController();
  const proxy = createProviderProxy(fake, 10, stop.signal, fetcher, { deadline: monotonicMs() + 25 });
  const fallback = setTimeout(() => stop.abort(), 500);
  try {
    expect((await proxy.request(question())).status).toBe(502);
    expect(aborted && !stop.signal.aborted).toBe(true);
  } finally { clearTimeout(fallback); }
});

it("bounds extra native first-turn context by the wallet's priced envelope",async()=>{
  const sent:string[]=[];
  const send=async(url:unknown,init?:RequestInit)=>{
    sent.push(String(init?.body));return answers(url, reply, Math.ceil(String(init?.body).length / 1.5));
  };
  const prompt="The trusted practice request.";
  const q=question();
  q.body.messages[0]!.content="optional context ".repeat(2000)+prompt;
  const p=createProviderProxy(fake,5,new AbortController().signal,send,{firstPrompt:prompt});
  expect((await p.request(q)).status).toBe(200);
  expect(JSON.parse(sent.at(-1)!)).toMatchObject({messages:[{role:"user",content:[{type:"text",text:prompt}]}],tools:[{name:"Bash"}]});
  expect(Buffer.byteLength(sent.at(-1)!)).toBeLessThan(18*1024+Buffer.byteLength(JSON.stringify(prompt)));
});

it("includes SSE event fields in the same bearer check as tool inputs",async()=>{
  const prefix="fake-prefix-for-";
  const send=async(url:unknown)=>answers(url, {...reply,content:[{type:"text",text:prefix}]}, 1);
  const p=createProviderProxy(prefix+"content_block_stop",5,new AbortController().signal,send);
  const q=question();
  expect((await p.request({...q,body:{...q.body,stream:true}})).status).toBe(502);
});

it.each([false, true])("withholds separately padded runs in one response field (stream=%s)", async stream => {
  const pieces = [fake.slice(0, 7), fake.slice(7)].map(value => Buffer.from(value).toString("base64"));
  for (const text of [pieces.join("\r\n"), pieces.join(" "), pieces.join(""), "Example: " + pieces.join("\n") + "."]) {
    const { proxy } = setup({...reply, content:[{type:"text", text}]});
    expect((await proxy.request({...question(),body:{...question().body,stream}})).status).toBe(502);
  }
});

it.each([false, true])("holds a partial encoded byte after a plain prefix across replies (stream=%s)", async stream => {
  const tail = Buffer.from(fake.slice(9)).toString("hex");
  const fields = [fake.slice(0, 9), tail.slice(0, 5), tail.slice(5)];
  const send: typeof fetch = async url => answers(url, () => ({...reply,content:[{type:"text",text:fields.shift()}]}), 1);
  const proxy = createProviderProxy(fake, 10, new AbortController().signal, send);
  const ask = () => proxy.request({...question(),body:{...question().body,stream}});
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(200);
  expect((await ask()).status).toBe(502);
});

it.each([false,true])("carries a split percent byte after a decoded field (stream=%s)",async stream=>{
  const tail = "%" + Buffer.from(fake.slice(9,10)).toString("hex") + fake.slice(10);
  const fields=[Buffer.from(fake.slice(0,9)).toString("base64"),tail.slice(0,2),tail.slice(2)];
  const send:typeof fetch=async url=>answers(url, () => ({...reply,content:[{type:"text",text:fields.shift()}]}), 1);
  const proxy=createProviderProxy(fake,10,new AbortController().signal,send);
  for(const status of [200,200,502]) expect((await proxy.request({...question(),body:{...question().body,stream}})).status).toBe(status);
});
