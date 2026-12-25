import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import type { PiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { answerStream } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { roomModelProxy } from "../acp/proxy.js";
import { monotonicMs } from "../claimClock.js";
import { takeClaimReservation } from "../connected/claimSpend.js";
import { startingModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { CLAIM_CALLS, CLAIM_TOKENS, holdCall } from "../modelCall.js";
import { piProfiles } from "./profiles.js";

const key = "fake-pi-room-credential-from-test-only";
const signal = new AbortController().signal;
const ask = {
  method: "POST",
  host: "127.0.0.1:18321",
  path: "/v1/chat/completions",
  authorization: "Bearer room-placeholder",
  body: { model: "paid", stream: true, messages: [{ role: "user", content: "Write a greeting." }] },
};
const chat = (id: PiRoomAgent, answer = "Welcome.") => ({
  model: startingModels[id].model.id,
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }],
  usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 },
});
/** Claude's answer comes as a stream of its own events. */
const claude = (answer: string) => new Response(answerStream({ type: "message", role: "assistant", model: startingModels["pi-anthropic"].model.id,
  content: [{ type: "text", text: answer }], stop_reason: "end_turn", usage: { input_tokens: 60, output_tokens: 20 } }));
const openai = (answer: string) => ({
  model: startingModels["pi-openai"].model.id,
  status: "completed",
  output: [
    {
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: answer }],
    },
  ],
  usage: { input_tokens: 60, output_tokens: 20, total_tokens: 80 },
});

it.each(Object.keys(piProfiles) as PiRoomAgent[])(
  "requires money for the least answer and rebuilds %s on its official route",
  async (id) => {
    const url = piProfiles[id].url;
    const credential = id === "pi-anthropic" ? "sk-ant-api03-" + key : key;
    const choice: PaidModelChoice = { model: { ...startingModels[id].model, rates: { input: 100_000, cached: 100_000, write: 100_000, output: 100_000 } }, ...(startingModels[id].effort && { effort: startingModels[id].effort }) };
    // A model that costs 10 dollars for a million tokens either way: what the request and the least answer cost, in cents.
    let cents = 1;
    while (!holdCall(id, choice, 400, cents * 100_000_000)) cents++;
    const send = vi.fn<typeof fetch>(async (input) =>
      /\/(?:input|count)_tokens$/.test(String(input))
        ? Response.json({ object: "response.input_tokens", input_tokens: 60 })
        : id === "pi-anthropic" ? claude("Welcome.") : Response.json(id === "pi-openai" ? openai("Welcome.") : chat(id)),
    );
    const proxy = (pay: number) => roomModelProxy(id, credential, pay, signal, send, { choice });
    expect((await proxy(Math.floor(cents / 2)).request(ask)).status).not.toBe(200);
    // OpenAI is asked for its free count before the job gives up.
    expect(send.mock.calls.map(([address]) => address)).toEqual(id === "pi-openai" ? [url + "/input_tokens"] : []);
    send.mockClear();
    const room = proxy(cents + 1);
    const answer = await room.request({
      ...ask,
      headers: { authorization: "junk" },
      url: "https://unused.invalid",
    });
    expect(answer.status).toBe(200);
    expect(answer.body).not.toContain(credential);
    expect(room.matchesAnswer("Welcome.")).toBe(true);
    expect(room.finished()).toBe(true);
    // Claude is asked for its free count when the money does not pay for its longest answer.
    expect(send.mock.calls.map(([address]) => address)).toEqual(id === "pi-anthropic" ? [url + "/count_tokens", url] : [url]);
    for (const [, init] of send.mock.calls) {
      const headers = new Headers(init!.headers);
      expect([headers.get("authorization"), headers.get("x-api-key")]).toEqual(id === "pi-anthropic" ? [null, credential] : ["Bearer " + credential, null]);
      expect(headers.has("x-opencode-session")).toBe(id === "pi-opencode-go");
      expect(init?.redirect).toBe("error");
      expect(init?.credentials).toBe("omit");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(startingModels[id].model.id);
      expect(JSON.stringify(body)).not.toMatch(/room-placeholder|unused.invalid|junk/);
    }
  },
);

it("refuses routing, hosted tools, outside media, model changes and subscription tokens before transport", async () => {
  const send = vi.fn<typeof fetch>();
  const proxy = roomModelProxy("pi-opencode", key, 150, signal, send);
  for (const change of [
    { method: "GET" },
    { path: "//v1/chat/completions" },
    { host: "other.invalid" },
    { authorization: "Bearer seller" },
    { body: { ...ask.body, model: "other" } },
    { body: { ...ask.body, service_tier: "priority" } },
    { body: { ...ask.body, tools: [{ type: "web_search" }] } },
    {
      body: {
        ...ask.body,
        messages: [{ role: "user", content: [{ type: "image_url", image_url: "https://other.invalid" }] }],
      },
    },
  ])
    expect((await proxy.request({ ...ask, ...change })).status).toBe(403);
  for (const id of Object.keys(piProfiles) as PiRoomAgent[])
    expect(() => roomModelProxy(id, "sk-ant-oat01-fake-token", 150, signal, send)).toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("holds the full token allowance and money on an unmeasured call across a new execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-hold-"));
  const id = "pi-opencode";
  const send = vi.fn(async () => Response.json({ ...chat(id), usage: { prompt_tokens: 1 } }));
  try {
    for (const expected of [502, 403]) {
      const claim = roomClaim(root, 150, 450);
      writeFileSync(join(dirname(claim.receipt), "budget"), "300");
      const record = takeClaimReservation(claim, 150);
      try {
        const room = roomModelProxy(id, key, 150, signal, send, { recordUsage: record, meter: record.meter });
        expect((await room.request(ask)).status).toBe(expected);
        if (expected === 502) {
          expect(JSON.parse(readFileSync(claim.receipt, "utf8"))).toEqual({ costUsd: null });
          expect(JSON.parse(readFileSync(claim.round + ".counts", "utf8"))).toEqual({
            tokens: CLAIM_TOKENS,
            calls: 1,
          });
          expect(() => takeClaimReservation(claim, 150)).toThrow();
        }
      } finally {
        record.close();
      }
    }
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps a limit against a loop, on calls and on tokens, across revisions", async () => {
  const id = "pi-opencode-go";
  const send = vi.fn(async () => Response.json(chat(id)));
  const root = mkdtempSync(join(tmpdir(), "pi-calls-"));
  try {
    const previous = roomClaim(root, 150, 450);
    const paid = takeClaimReservation(previous, 150);
    paid.meter.record(6000, CLAIM_CALLS - 1);
    paid(0.05);
    paid.close();
    const claim = roomClaim(root, 150, 450);
    writeFileSync(join(dirname(claim.receipt), "budget"), "300");
    const record = takeClaimReservation(claim, 150);
    try {
      const proxy = roomModelProxy(id, key, 150, signal, send, { meter: record.meter, recordUsage: record });
      expect((await proxy.request(ask)).status).toBe(200);
      expect((await proxy.request(ask)).status).toBe(403);
      expect(JSON.parse(readFileSync(claim.round + ".counts", "utf8"))).toEqual({ tokens: 80, calls: 1 });
    } finally {
      record.close();
    }
    const meter = { tokens: CLAIM_TOKENS, calls: 3, record: vi.fn() };
    expect((await roomModelProxy(id, key, 150, signal, send, { meter }).request(ask)).status).not.toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("checks the selection and the chain cutoff again after counting and holding funds", async () => {
  const id = "pi-openai";
  // By its bytes the request does not fit into one cent. By OpenAI's count it does.
  const large = { ...ask, body: { ...ask.body, messages: [{ role: "user", content: "a".repeat(60_000) }] } };
  for (const revoke of ["count", "hold", "expired"]) {
    let live = true;
    const receipt = vi.fn((cost: number | null) => {
      if (cost === null && revoke === "hold") live = false;
    });
    const send = vi.fn<typeof fetch>(async () => {
      if (revoke === "count") live = false;
      return Response.json({ object: "response.input_tokens", input_tokens: 60 });
    });
    const deadline = monotonicMs() + (revoke === "expired" ? -1 : 20000);
    const proxy = roomModelProxy(id, key, 1, signal, send, {
      current: () => live,
      deadline,
      recordUsage: receipt,
    });
    expect((await proxy.request(large)).status).not.toBe(200);
    expect(send).toHaveBeenCalledTimes(revoke === "expired" ? 0 : 1);
    if (revoke === "hold") expect(receipt).toHaveBeenLastCalledWith(0);
  }
});

const bytes = Buffer.from(key);
const encodings = [
  [key, ""],
  [bytes.toString("hex").toUpperCase(), ""],
  [bytes.toString("base64url").replace(/.{5}/g, "$& \r\n"), ""],
  [Array.from(bytes, (b) => "%" + b.toString(16)).join(""), ""],
  [Buffer.from(key.slice(0, 13)).toString("base64"), Buffer.from(key.slice(13)).toString("hex")],
  [
    "First field: " + Buffer.from(key.slice(0, 13)).toString("hex"),
    "Second field: " + Buffer.from(key.slice(13)).toString("base64url") + ".",
  ],
  [key.slice(0, 11), Array.from(key.slice(11), (s) => "\\u00" + s.charCodeAt(0).toString(16)).join("")],
];

it.each(encodings)("checks reflected fields across claim corrections, encoding %#", async (a, b) => {
  const id = "pi-opencode";
  const root = mkdtempSync(join(tmpdir(), "pi-reflection-"));
  try {
    for (const [pos, fragment] of (b ? [a, b] : [a]).entries()) {
      const claim = roomClaim(root, 150, 450);
      writeFileSync(join(dirname(claim.receipt), "budget"), "300");
      const record = takeClaimReservation(claim, 150);
      try {
        const room = roomModelProxy(id, key, 150, signal, async () => Response.json(chat(id, fragment)), {
          recordUsage: record,
          meter: record.meter,
        });
        const reply = await room.request(ask);
        expect(reply.status).toBe(b && pos === 0 ? 200 : 502);
        if (reply.status !== 200) expect(reply.body).not.toContain(fragment);
      } finally {
        record.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rechecks the remaining dollars before the next provider call", async () => {
  const id = "pi-opencode-go";
  const usage = { prompt_tokens: 3000, completion_tokens: 8000, total_tokens: 11000 };
  const send = vi.fn(async () => Response.json({ ...chat(id), usage }));
  // 0.834 and 2.501 dollars for a million tokens: the least answer holds 2.1 cents, and 0.7 of 3 cents are left then.
  const proxy = roomModelProxy(id, key, 3, signal, send);
  expect((await proxy.request(ask)).status).toBe(200);
  expect(proxy.costUsd()).toBeCloseTo(0.02251, 9);
  expect((await proxy.request(ask)).status).not.toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
});

it("keeps the reservation when the provider reports a different model", async () => {
  const id = "pi-opencode";
  const record = vi.fn();
  const send = vi.fn(async () => Response.json({ ...chat(id), model: "other" }));
  const room = roomModelProxy(id, key, 105, signal, send, { recordUsage: record });
  expect((await room.request(ask)).status).toBe(502);
  expect(record).toHaveBeenCalledExactlyOnceWith(null);
  expect(room.finished()).toBe(false);
});

it("aborts an in-flight inference at the chain cutoff and releases no reply", async () => {
  const id = "pi-opencode";
  const record = vi.fn();
  const send = vi.fn<typeof fetch>(
    async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new Error("Expired.")), { once: true });
      }),
  );
  const room = roomModelProxy(id, key, 105, signal, send, {
    deadline: monotonicMs() + 100,
    recordUsage: record,
  });
  expect((await room.request(ask)).status).toBe(502);
  expect(send).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledExactlyOnceWith(null);
  expect(room.matchesAnswer("Welcome.")).toBe(false);
});

it("passes on an answer as long as a book chapter, and still holds back one with the key in two parts of it", async () => {
  const id = "pi-openai", chapter = Array.from({ length: 15_000 }, (_, i) => `word${i}`).join(" ");
  const run = (text: string) => roomModelProxy(id, key, 500, signal, vi.fn(async () => Response.json(openai(text)))).request(ask);
  const passed = await run(chapter);
  expect(passed.status).toBe(200);
  expect(passed.body).toContain("word14999");
  expect((await run(chapter + " " + key.slice(0, 20) + "\n" + key.slice(20))).status).toBe(502);
});
