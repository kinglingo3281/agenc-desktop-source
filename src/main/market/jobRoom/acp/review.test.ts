import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { paidAgentStore, markPaidAgentRefused, PAID_AGENT_FILE } from "../../paidAgent.js";
import { roomAcpSession } from "./session.js";
import { acpProxy } from "./proxy.js";
import { firstCall, startingModels } from "../../../../shared/paidModels.js";
import { acpFirstCallPrices, acpProfiles, fitsClaimTokenLimit, chatPath, geminiPath, gatewayHost } from "./profiles.js";

const key = "~J~R~S~B~L~K~V~Z~Q~X~G~H~F~";
const signal = new AbortController().signal;
const chat = {
  method: "POST",
  host: gatewayHost,
  authorization: "Bearer room-placeholder",
  path: chatPath,
  body: { model: acpProfiles.grok.guest, messages: [{ role: "user", content: "Hi" }] },
};
const google = {
  method: "POST",
  host: gatewayHost,
  authorization: "room-placeholder",
  path: geminiPath + ":generateContent",
  body: { contents: [{ role: "user", parts: [{ text: "Hey" }] }] },
};
const reply = (content: string, model = "grok-4.7") =>
  Response.json({
    model,
    choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 150000 },
  });

it.each([
  ["grok", "Write an ultra-short dashboard line"],
  ["opencode", "You are a title generator."],
  ["opencode-go", "You are a title generator."],
  ["hermes", "You name chat sessions."],
] as const)("keeps the %s display request out of the delivery budget", async (id, instruction) => {
  const send = vi.fn(async () => reply("Delivery", startingModels[id].model.id));
  const record = vi.fn();
  const proxy = acpProxy(id, key, Math.ceil(acpFirstCallPrices[id]!.baseTicks / 100_000_000), signal, send, {
    meter: { tokens: 0, calls: 0, record },
  });
  const body = { model: acpProfiles[id].guest, messages: chat.body.messages };
  const display = { ...body, messages: [{ role: "system", content: instruction }, ...body.messages] };
  expect((await proxy.request({ ...chat, body: display })).status).toBe(403);
  expect(record).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect((await proxy.request({ ...chat, body })).status).toBe(200);
  expect(send).toHaveBeenCalledOnce();
  expect(proxy.matchesAnswer("Delivery")).toBe(true);
});

it.each(["plain", "mixed"])(
  "keeps interior %s credential fragments in the claim across replies",
  async (kind) => {
    const states = new Map<string, number[][]>();
    const meter = {
      tokens: 0,
      calls: 0,
      record: vi.fn(),
      reflection: {
        read: (t: string) => states.get(t),
        save: (t: string, v: number[][]) => states.set(t, v),
      },
    };
    const pieces = [key.slice(0, 13), key.slice(13)];
    const statuses: number[] = [];
    for (const [i, part] of pieces.entries()) {
      const text = (kind === "plain" ? part : Buffer.from(part).toString(i ? "hex" : "base64")) + "!";
      const proxy = acpProxy("grok", key, 750, signal, async () => reply(text), { meter });
      statuses.push((await proxy.request(chat)).status);
    }
    // The shared filter lets a partial piece through and withholds the reply that completes the credential.
    expect(statuses.at(-1)).toBe(502);
  },
);

it("checks separately encoded words in one response before releasing the text", async () => {
  const first = Buffer.from(key.slice(0, 13)).toString("base64");
  const second = Buffer.from(key.slice(13)).toString("hex");
  const proxy = acpProxy("grok", key, 750, signal, async () =>
    reply("First " + first + "! Next " + second + "."),
  );
  expect((await proxy.request(chat)).status).toBe(502);
});

it("remembers credential spans inside decorated fields in either reply order", async () => {
  const state = new Map<string, number[][]>();
  const reflection = {
    read: (tag: string) => state.get(tag),
    save: (tag: string, value: number[][]) => state.set(tag, value),
  };
  const meter = { tokens: 0, calls: 0, record: vi.fn(), reflection };
  const statuses: number[] = [];
  for (const part of [key.slice(13), key.slice(0, 13)]) {
    const proxy = acpProxy("grok", key, 750, signal, async () => reply("field" + part + "=end"), { meter });
    statuses.push((await proxy.request(chat)).status);
  }
  // The reply that completes the credential is withheld, whichever piece comes first.
  expect(statuses.at(-1)).toBe(502);
});

it("requires a named Grok Bash tool and an explicit foreground flag before consuming its ticket", () => {
  const take = vi.fn(() => true);
  const s = roomAcpSession("grok", "Hello", () => 30, take);
  s.start();
  s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
  s.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } });
  const meta = { "x.ai/tool": { version: 1, name: "run_terminal_command" } };
  const ask = (rawInput: object, _meta?: object) =>
    s.receive({
      jsonrpc: "2.0",
      method: "session/request_permission",
      id: 7,
      params: {
        sessionId: "s",
        toolCall: { kind: "execute", toolCallId: "one", rawInput, _meta },
        options: [{ kind: "allow_once", optionId: "once" }],
      },
    }).send;
  const valid = { command: "pwd", variant: "Bash", is_background: false };
  for (const [raw, info] of [
    [valid, undefined],
    [valid, { "x.ai/tool": { version: 1 } }],
    [{ command: "pwd", is_background: false }, meta],
    [{ command: "pwd", variant: "Bash" }, meta],
  ] as const)
    expect(ask(raw, info)).toMatchObject({ result: { outcome: { outcome: "cancelled" } } });
  expect(take).not.toHaveBeenCalled();
  expect(ask(valid, meta)).toMatchObject({ result: { outcome: { outcome: "selected", optionId: "once" } } });
});

it("releases money and token holds when the boot clock passes expiry before dispatch", async () => {
  const initial = 11;
  let clock = initial;
  const money = vi.fn((v: number | null) => {
    if (v === null) clock = initial + 300000;
  });
  const count = vi.fn(),
    send = vi.fn(async () => reply("Hi"));
  const proxy = acpProxy("grok", key, 750, signal, send, {
    now: () => clock,
    deadline: initial + 30000,
    recordUsage: money,
    meter: { tokens: 14, calls: 1, record: count },
  });
  expect((await proxy.request(chat)).status).toBe(502);
  expect(send).not.toHaveBeenCalled();
  expect(money.mock.calls).toEqual([[null], [0]]);
  expect(count.mock.calls.at(-1)).toEqual([14, 2]);
});

it("rechecks a suspended clock while an inference is outstanding", async () => {
  let clock = 1000;
  const proxy = acpProxy(
    "grok",
    key,
    750,
    signal,
    async (_url, init) => {
      clock += 300000;
      return await new Promise<Response>((resolve, reject) => {
        const limit = setTimeout(() => resolve(reply("too late")), 230);
        init!.signal!.addEventListener(
          "abort",
          () => {
            clearTimeout(limit);
            reject(Error());
          },
          { once: true },
        );
      });
    },
    { now: () => clock, deadline: 31000 },
  );
  expect((await proxy.request(chat)).status).toBe(502);
  expect(proxy.matchesAnswer("too late")).toBe(false);
});

it("preserves the measured balance when the login expires while serializing inference", async () => {
  let current = true;
  const original = JSON.stringify;
  const stringify = vi.spyOn(JSON, "stringify").mockImplementation((...args: Parameters<typeof original>) => {
    const result = Reflect.apply(original, JSON, args);
    if (args[0] && typeof args[0] === "object" && "max_completion_tokens" in args[0]) current = false;
    return result;
  });
  const money = vi.fn(),
    counters = vi.fn(),
    send = vi.fn(async () => reply("Hi"));
  try {
    const p = acpProxy("grok", key, 750, signal, send, {
      current: () => current,
      recordUsage: money,
      meter: { tokens: 14, calls: 1, record: counters },
    });
    expect((await p.request(chat)).status).toBe(502);
    expect(send).not.toHaveBeenCalled();
    expect(money).not.toHaveBeenCalled();
    expect(counters.mock.calls.at(-1)).toEqual([14, 2]);
  } finally {
    stringify.mockRestore();
  }
});

it("recognizes the structured Gemini invalid-key reply without releasing its body", async () => {
  const {providerRefused} = await import("./verification.js");
  const response = Response.json({error:{details:[{reason:"API_KEY_INVALID",domain:"googleapis.com"}], message:key}}, {status:400});
  expect(await providerRefused(response, true)).toBe(true);
  expect(response.bodyUsed).toBe(true);
});

it("tells the wallet what the first call with the starting model costs at most, by the bytes of the job", () => {
  for (const id of Object.keys(acpProfiles) as (keyof typeof acpProfiles)[]) {
    const { baseTicks, inputTicksPerByte } = firstCall(id, startingModels[id]);
    expect(acpFirstCallPrices[id], id).toMatchObject({ baseTicks, inputTicksPerByte });
    expect(fitsClaimTokenLimit(id), id).toBe(true);
  }
  expect(acpFirstCallPrices["antigravity-business"].needsExpiry).toBe(true);
});

it("admits a request of 512 KiB and refuses a larger one before it leaves the host", async () => {
  const send = vi.fn(async () => Response.json({
    modelVersion: "gemini-3.8-flash",
    candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
  }));
  const proxy = acpProxy("antigravity", key, 750, signal, send, { meter: { tokens: 0, calls: 0, record: vi.fn() } });
  const of = (bytes: number) => {
    const body = { contents: [{ role: "user", parts: [{ text: "" }] }] };
    body.contents[0]!.parts[0]!.text = "a".repeat(bytes - JSON.stringify(body).length);
    return { ...google, body };
  };
  expect((await proxy.request(of(512 * 1024 + 1))).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
  expect((await proxy.request(of(512 * 1024))).status).toBe(200);
  expect(send).toHaveBeenCalledOnce();
});

const seal = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
};
const wrapped = (expires: number) =>
  "vertex." +
  Buffer.from(JSON.stringify({ project: "test-project", access: key, expires })).toString("base64url");
it("remembers a refused Google bearer across rewrapping and separates provider scopes", () => {
  const dir = mkdtempSync(join(tmpdir(), "room-refusal-"));
  try {
    const store = paidAgentStore(dir, seal),
      token = wrapped(Date.now() + 100000);
    store.save("antigravity-business", token);
    markPaidAgentRefused(dir, store.roomLogin()!.version!, token, undefined, "antigravity-business");
    store.save("antigravity-business", wrapped(Date.now() + 120000));
    expect(paidAgentStore(dir, seal).credential()).toBeNull();
    store.save("grok", key);
    expect(store.credential()).toBe(key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it.each(["missing selector", "clearing started"])(
  "finishes Core cache removal after a crash with %s",
  (stage) => {
    const dir = mkdtempSync(join(tmpdir(), "room-clear-"));
    try {
      paidAgentStore(dir, seal).save("grok", key);
      if (stage === "missing selector") rmSync(join(dir, PAID_AGENT_FILE));
      else writeFileSync(join(dir, ".paid-agent-clearing"), "");
      const after = paidAgentStore(dir, seal);
      expect(after.choice()).toBe("core");
      expect(after.hasSaved("grok")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
