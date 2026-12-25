import { monotonicMs } from "../claimClock.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { takeClaimReservation } from "../connected/claimSpend.js";
import { expect, it, vi } from "vitest";
import { startingModels } from "../../../../shared/paidModels.js";
import { CLAIM_CALLS, CLAIM_TOKENS, holdCall } from "../modelCall.js";
import { acpProxy } from "./proxy.js";
import { acpProfiles, chatPath, gatewayHost, geminiPath } from "./profiles.js";

const key = "fake-acp-only-for-priced-requests";
const session = new AbortController().signal;
const chat = {
  method: "POST",
  host: gatewayHost,
  authorization: "Bearer room-placeholder",
  path: chatPath,
  body: { model: acpProfiles.grok.guest, messages: [{ role: "user", content: "Hello" }] },
};
const google = {
  method: "POST",
  host: gatewayHost,
  authorization: "room-placeholder",
  path: geminiPath + ":generateContent",
  body: { contents: [{ role: "user", parts: [{ text: "A greeting" }] }] },
};
const response = (usage: unknown, text = "Welcome") =>
  Response.json({
    model: "grok-4.7",
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }],
    usage,
  });
const used = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 150000 };

it.each([
  "//v1/chat/completions",
  "/v1/chat/completions/",
  "/v1/chat/completions?other",
  "https://elsewhere.example/v1/chat/completions",
])("checks the entire request target %s", async (path) => {
  const send = vi.fn();
  expect((await acpProxy("grok", key, 700, session, send).request({ ...chat, path })).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});
it("refuses model overrides and hosted tools before a request", async () => {
  const send = vi.fn();
  for (const body of [
    { ...chat.body, model: "other" },
    { ...chat.body, tools: [{ type: "web_search" }] },
    { ...chat.body, service_tier: "priority" },
  ])
    expect((await acpProxy("grok", key, 700, session, send).request({ ...chat, body })).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});
it("keeps remaining money and both counters across retries", async () => {
  const send = vi.fn(async () => response(used));
  const run = (tokens: number, calls: number, cents: number) =>
    acpProxy("grok", key, cents, session, send, { meter: { tokens, calls, record: vi.fn() } }).request(chat);
  expect((await run(0, CLAIM_CALLS, 700)).status).toBe(403);
  expect((await run(CLAIM_TOKENS, 0, 700)).status).toBe(403);
  // The least answer at high effort is 16,384 tokens, 9.8 cents, and the request itself weighs less than half a cent.
  expect((await run(0, 0, 9)).status).toBe(502);
  expect(send).not.toHaveBeenCalled();
  // More tokens and calls than the old fixed limits held, and the job goes on.
  expect((await run(5_000_000, 500, 11)).status).toBe(200);
  send.mockClear();
  const efforts: unknown[] = [];
  const dear = vi.fn<typeof fetch>(async (_url, init) => {
    efforts.push(JSON.parse(String(init!.body)).reasoning_effort);
    return response({ ...used, cost_in_usd_ticks: 200_000_000 });
  });
  const proxy = acpProxy("grok", key, 11, session, dear);
  expect((await proxy.request(chat)).status).toBe(200);
  expect(proxy.costUsd()).toBe(0.02);
  // The least answer at low effort is 8,192 tokens, 4.9 cents: enough for two more calls.
  for (const status of [200, 200, 502]) expect((await proxy.request(chat)).status).toBe(status);
  expect(proxy.problem()).toBe("the next model call does not fit the job's allowance");
  expect(efforts).toEqual(["high", "low", "low"]);
});
it("keeps unknown use reserved and blocks another call", async () => {
  const record = vi.fn(),
    money = vi.fn(),
    send = vi.fn(async () => response({}));
  const proxy = acpProxy("grok", key, 750, session, send, {
    meter: { tokens: 4, calls: 2, record },
    recordUsage: money,
  });
  expect((await proxy.request(chat)).status).toBe(502);
  expect(money.mock.calls).toEqual([[null]]);
  expect(record.mock.calls).toEqual([
    [4, 3],
    [CLAIM_TOKENS, 3],
  ]);
  expect((await proxy.request(chat)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(1);
});
it("checks claim expiry and login replacement before posting, including during reservation", async () => {
  const send = vi.fn();
  expect(
    (await acpProxy("grok", key, 750, session, send, { deadline: monotonicMs() - 1 }).request(chat)).status,
  ).toBe(403);
  let current = true;
  const reset = vi.fn((v: number | null) => {
    if (v === null) current = false;
  });
  expect(
    (
      await acpProxy("grok", key, 750, session, send, { current: () => current, recordUsage: reset }).request(
        chat,
      )
    ).status,
  ).toBe(502);
  expect(reset.mock.calls).toEqual([[null], [0]]);
  expect(send).not.toHaveBeenCalled();
});
it("cancels an active fetch and never shows a provider error body", async () => {
  const stop = new AbortController();
  let started!: () => void;
  const begun = new Promise<void>((resolve) => {
    started = resolve;
  });
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    started();
    return await new Promise<Response>((_, reject) =>
      init!.signal!.addEventListener("abort", () => reject(new Error(key)), { once: true }),
    );
  });
  const proxy = acpProxy("grok", key, 750, stop.signal, send);
  const running = proxy.request(chat);
  await begun;
  expect((await proxy.request(chat)).status).toBe(403);
  stop.abort();
  expect(await running).toMatchObject({ status: 502, body: expect.not.stringContaining(key) });
});
it("counts Gemini thinking, rebuilds the request, and refuses tool surcharges", async () => {
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith(":countTokens")
      ? Response.json({ totalTokens: 140 })
      : Response.json({
          modelVersion: "gemini-3.8-flash",
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Welcome" }] } }],
          usageMetadata: {
            promptTokenCount: 135,
            candidatesTokenCount: 8,
            thoughtsTokenCount: 15,
            totalTokenCount: 158,
          },
        }),
  );
  const proxy = acpProxy("antigravity", key, 75, session, send);
  expect(
    (await proxy.request({ ...google, body: { ...google.body, tools: [{ googleSearch: {} }] } })).status,
  ).toBe(403);
  expect((await proxy.request(google)).status).toBe(200);
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    acpProfiles.antigravity.url + "gemini-3.8-flash:streamGenerateContent?alt=sse",
  ]);
  const post = send.mock.calls[0]![1]!;
  expect(post.headers).toMatchObject({ "x-goog-api-key": key });
  const weight = Buffer.byteLength(JSON.stringify({ contents: google.body.contents, generationConfig: { candidateCount: 1, thinkingConfig: { thinkingLevel: "medium" } } }));
  expect(JSON.parse(String(post.body))).toMatchObject({
    // 75 cents pay for the model's longest answer.
    generationConfig: { candidateCount: 1, thinkingConfig: { thinkingLevel: "medium" }, maxOutputTokens: holdCall("antigravity", startingModels.antigravity, weight, 7_500_000_000)!.output },
  });
  expect(proxy.costUsd()).toBe((135 * 15000 + 23 * 75000) / 10000000000);
  expect(proxy.matchesAnswer("Welcome")).toBe(true);
  expect(proxy.matchesAnswer("made up by agent")).toBe(false);
});
it("refuses an unavailable Google grant and a provider-rejected login", async () => {
  const send = vi.fn(async () => new Response(key, { status: 401 })),
    refused = vi.fn();
  expect((await acpProxy("antigravity-business", key, 750, session, send).request(google)).status).toBe(403);
  const proxy = acpProxy("grok", key, 750, session, send, { onLoginRefused: refused });
  expect((await proxy.request(chat)).body).not.toContain(key);
  expect(refused).toHaveBeenCalledTimes(1);
  expect(proxy.loginRefused()).toBe(true);
});

it("keeps Gemini signatures on the host when the same command occurs twice", async () => {
  const signed = (id: string) => ({ thoughtSignature: "fake-private-provider-signature-" + id, functionCall: { id, name: "run_command", args: { CommandLine: "pwd" } } });
  const answers = [[signed("first")], [{ text: "Once more." }, signed("second")], [{ text: "Done." }]];
  const bodies: { contents: { role: string; parts: Record<string, unknown>[] }[] }[] = [];
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ modelVersion: "gemini-3.8-flash", candidates: [{ finishReason: "STOP", content: { role: "model", parts: answers[bodies.length - 1] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } });
  });
  const proxy = acpProxy("antigravity", key, 750, session, send);
  const contents: unknown[] = [...google.body.contents];
  const tools = [{ functionDeclarations: [{ name: "run_command" }] }];
  const commands = [];
  for (let i = 0; i < 2; i++) {
    const reply = await proxy.request({ ...google, body: { contents, tools } });
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain("private-provider");
    const content = JSON.parse(reply.body).candidates[0].content;
    const part = content.parts.at(-1);
    commands.push(part.functionCall.args.CommandLine);
    expect(proxy.takeCommand("0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", commands[i], 1000)).toBe(true);
    // The CLI's history has only the command and what it printed, both as the model's.
    contents.push({ role: "model", parts: [{ functionCall: part.functionCall }] }, { role: "model", parts: [{ functionResponse: { name: "run_command", response: { output: "/work" } } }] });
  }
  expect(commands[0]).not.toBe(commands[1]);
  expect((await proxy.request({ ...google, body: { contents, tools } })).status).toBe(200);
  expect(bodies[2]!.contents).toEqual([
    { role: "user", parts: [{ text: "A greeting" }] },
    { role: "model", parts: answers[0] },
    { role: "user", parts: [{ functionResponse: { id: "first", name: "run_command", response: { output: '{"output":"/work"}' } } }] },
    { role: "model", parts: answers[1] },
    { role: "user", parts: [{ functionResponse: { id: "second", name: "run_command", response: { output: '{"output":"/work"}' } } }] },
  ]);
  // A command that this host never gave out is no history.
  const made = { functionCall: { name: "run_command", args: { CommandLine: "pwd" } } };
  expect((await acpProxy("antigravity", key, 750, session, send).request({ ...google, body: { contents: [{ role: "model", parts: [made] }] } })).status).toBe(403);
});

it("carries unknown usage from one wallet round into the next", async () => {
  const root = mkdtempSync(join(tmpdir(), "acp-ledger-"));
  const reserve = () => {
    const claim = roomClaim(root, 750, 1500);
    writeFileSync(join(dirname(claim.receipt), "budget"), "1500");
    return takeClaimReservation(claim, 750);
  };
  try {
    const first = reserve();
    try {
      const proxy = acpProxy("grok", key, 750, session, async () => response({}), {
        meter: first.meter,
        recordUsage: first,
      });
      expect((await proxy.request(chat)).status).toBe(502);
    } finally {
      first.close();
    }
    const next = reserve(),
      send = vi.fn();
    try {
      expect(next.meter).toMatchObject({ calls: 1, tokens: CLAIM_TOKENS });
      expect(
        (
          await acpProxy("grok", key, 750, session, send, { meter: next.meter, recordUsage: next }).request(
            chat,
          )
        ).status,
      ).toBe(403);
      expect(send).not.toHaveBeenCalled();
    } finally {
      next.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("accepts xAI's usage field names and refuses conflicting token counts", async () => {
  const run = (usage: object) =>
    acpProxy("grok", key, 750, session, async () => response(usage)).request(chat);
  const usage = { input_tokens: 3, output_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 1500 };
  expect((await run(usage)).status).toBe(200);
  expect((await run({ ...usage, prompt_tokens: 4 })).status).toBe(502);
});

it("keeps a partial credential match across a correction and a host clock change", async () => {
  const root = mkdtempSync(join(tmpdir(),"acp-reflection-"));
  const clock = vi.spyOn(Date,"now").mockReturnValue(0);
  const deadline = monotonicMs() + 60000;
  try {
    const statuses: number[] = [];
    for (const part of [key.slice(0,15),key.slice(15)]) {
      const claim = roomClaim(root,750,1500);
      writeFileSync(join(dirname(claim.receipt),"budget"),"1500");
      const record = takeClaimReservation(claim,750);
      try {
        const proxy = acpProxy("grok",key,750,session,async()=>response(used,part),{
          deadline, meter:record.meter, recordUsage:record
        });
        statuses.push((await proxy.request(chat)).status);
      } finally { record.close(); }
    }
    // The partial match survives the new claim execution, so the completing piece is withheld.
    expect(statuses.at(-1)).toBe(502);
  } finally { clock.mockRestore(); rmSync(root,{recursive:true,force:true}); }
});
