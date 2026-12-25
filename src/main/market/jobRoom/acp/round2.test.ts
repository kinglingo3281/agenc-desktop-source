import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { paidAgentStore, paidLoginCurrent, PAID_AGENT_FILE } from "../../paidAgent.js";
import { CLAIM_TOKENS } from "../modelCall.js";
import { roomAcpSession } from "./session.js";
import { verifyAcpLogin } from "./verification.js";
import { acpProxy } from "./proxy.js";
import { startingModels } from "../../../../shared/paidModels.js";
import { acpProfiles, chatPath, gatewayHost } from "./profiles.js";

const fake = "standin-R2-10000001";
it("restores a saved claim identity under a fresh selection epoch", () => {
  const dir = mkdtempSync(join(tmpdir(), "saved-profile-"));
  const seal = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (s: Buffer) => s.toString(),
  };
  try {
    const store = paidAgentStore(dir, seal);
    store.save("grok", fake);
    const version = store.roomLogin()!.version;
    const epoch = readFileSync(join(dir, PAID_AGENT_FILE + ".epoch"), "utf8");
    store.save("hermes", "standin-Hermes-20000002");
    paidAgentStore(dir, seal).save("grok", undefined);
    expect(store.roomLogin()!.version).toBe(version);
    expect(paidLoginCurrent(dir, version!, epoch)).toBe(false);
    expect(paidLoginCurrent(dir, version!)).toBe(true);
    expect(readFileSync(join(dir, PAID_AGENT_FILE + ".epoch"), "utf8")).not.toBe(epoch);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("carries the approved duration out of the permission frame", () => {
  const take = vi.fn(() => true);
  const s = roomAcpSession("grok", "Test", () => 180, take);
  s.start();
  s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
  s.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } });
  const ask = (timeout: unknown) =>
    s.receive({
      jsonrpc: "2.0",
      id: 9,
      method: "session/request_permission",
      params: {
        sessionId: "s",
        options: [{ kind: "allow_once", optionId: "once" }],
        toolCall: {
          kind: "execute",
          toolCallId: "call",
          _meta: { "x.ai/tool": { version: 1, name: "run_terminal_command" } },
          rawInput: { command: "pwd", timeout, variant: "Bash", is_background: false },
        },
      },
    });
  expect(ask("1000").send).toMatchObject({ result: { outcome: { outcome: "cancelled" } } });
  expect(take).not.toHaveBeenCalled();
  const result = ask(1000);
  expect(result.send).toMatchObject({ result: { outcome: { outcome: "selected" } } });
  expect(take).toHaveBeenCalledWith("call", "pwd", 1000);
});
it("refuses a Google generation restriction even when counting is permitted", async () => {
  const send: typeof fetch = async (url) =>
    String(url).endsWith(":countTokens")
      ? Response.json({ totalTokens: 1 })
      : Response.json({ error: { status: "PERMISSION_DENIED" } }, { status: 403 });
  expect(await verifyAcpLogin("antigravity", fake, send)).not.toBe("ok");
});
it("checks the selection lease between the invalid control and the seller's request", async () => {
  const stop = new AbortController();
  let sellerPosts = 0;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models")) {
      const id = startingModels.opencode.model.id;
      return Response.json({ opencode: { models: { [id]: { id } } } });
    }
    if (new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid") {
      stop.abort();
      return Response.json({}, { status: 401 });
    }
    sellerPosts++;
    return Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  const result = await verifyAcpLogin("opencode", fake, send, {
    signal: stop.signal,
    current: () => !stop.signal.aborted,
  });
  expect(sellerPosts).toBe(0);
  expect(result).toBe("unavailable");
});
it.each([
  ["ENOTFOUND", "getaddrinfo", 0, 0],
  // The model may have worked for it: what the call held is spent.
  ["ECONNRESET", "read", 2_192 + 65_536, 0.4],
] as const)(
  "counts nothing for a request that never left, and the whole hold for one that may have run (%s)",
  async (code, syscall, tokens, cost) => {
    const record = vi.fn(),
      usage = vi.fn();
    const send: typeof fetch = async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(), { code, syscall, hostname: "api.x.ai" }),
      });
    };
    const p = acpProxy("grok", fake, 600, new AbortController().signal, send, {
      recordUsage: usage,
      meter: { tokens: 9, calls: 1, record },
    });
    expect(
      (
        await p.request({
          method: "POST",
          host: gatewayHost,
          path: chatPath,
          authorization: "Bearer room-placeholder",
          body: { model: acpProfiles.grok.guest, messages: [{ role: "user", content: "Hi" }] },
        })
      ).status,
    ).toBe(502);
    expect(record.mock.calls).toEqual([[9, 2], [CLAIM_TOKENS, 2], [9 + tokens, 2]]);
    expect(usage.mock.calls).toEqual([[null], [expect.closeTo(cost, 2)]]);
  },
);

it("distinguishes a missing xAI entitlement from a temporary lookup failure", async () => {
  const info = {
    api_key_disabled: false,
    api_key_blocked: false,
    team_blocked: false,
    acls: ["api-key:model:*"],
  };
  expect(await verifyAcpLogin("grok", fake, async () => Response.json(info))).toBe("missing-entitlement");
  expect(await verifyAcpLogin("grok", fake, async () => Response.json({}, { status: 503 }))).toBe(
    "unavailable",
  );
});
it("goes by Google's free count, and a tenth, only where the bytes of a request do not fit into what is left", async () => {
  const text = "word ".repeat(80_000); // 400,000 bytes, about 80,000 tokens
  const run = async (cents: number, totalTokens: number, promptTokenCount = totalTokens) => {
    const bodies: Record<string, unknown>[] = [], urls: string[] = [];
    const send = vi.fn<typeof fetch>(async (url, init) => {
      urls.push(String(url).split(":").at(-1)!);
      bodies.push(JSON.parse(String(init?.body)));
      if (String(url).endsWith(":countTokens")) return Response.json({ totalTokens });
      return Response.json({ modelVersion: "gemini-3.8-flash", candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Read." }] } }],
        usageMetadata: { promptTokenCount, candidatesTokenCount: 5, totalTokenCount: promptTokenCount + 5 } });
    });
    const p = acpProxy("antigravity", fake, cents, new AbortController().signal, send);
    const { status } = await p.request({
      method: "POST",
      host: gatewayHost,
      path: "/v1beta/models/gemini-3.8-flash:generateContent",
      authorization: "room-placeholder",
      body: { contents: [{ role: "user", parts: [{ text }] }] },
    });
    return { status, urls, bodies, spent: p.costUsd(), problem: p.problem() };
  };
  const answer = "streamGenerateContent?alt=sse";
  // By bytes the request holds 0.60 dollars for its input and 0.12 for the least answer.
  expect(await run(80, 1)).toMatchObject({ status: 200, urls: [answer] });
  const counted = await run(40, 80_000);
  expect(counted).toMatchObject({ status: 200, urls: ["countTokens", answer] });
  expect(counted.bodies[0]).toMatchObject({ generateContentRequest: { model: "models/gemini-3.8-flash", contents: [{ role: "user" }] } });
  // 88,064 tokens of input leave 0.268 of the 0.40 dollars for the answer.
  expect(counted.bodies[1]).toMatchObject({ generationConfig: { maxOutputTokens: Math.floor((0.4 - 88_064 * 1.5e-6) / 7.5e-6) } });
  // Too much even by the count: nothing is asked. A count that was wrong: the call held less than it used, and the job ends.
  expect(await run(20, 80_000)).toMatchObject({ status: 502, urls: ["countTokens"], spent: 0, problem: "the next model call does not fit the job's allowance" });
  expect(await run(40, 1, 300_000)).toMatchObject({ status: 502, spent: 0, problem: "Google reported more use than the call held" });
});

it.each(["antigravity", "antigravity-business"] as const)(
  "checks %s generation permission without model input",
  async (id) => {
    const credential =
      id === "antigravity"
        ? fake
        : "vertex." +
          Buffer.from(
            JSON.stringify({ access: fake, project: "test-project", expires: Date.now() + 600000 }),
          ).toString("base64url");
    const calls: string[] = [];
    const send: typeof fetch = async (url, init) => {
      expect(String(url)).toContain("gemini-3.8-flash:generateContent");
      expect(init?.body).toBe("{}");
      const headers = new Headers(init?.headers);
      const auth = headers.get("x-goog-api-key") ?? headers.get("authorization")!;
      calls.push(auth);
      return auth.includes("room-verification-invalid")
        ? Response.json({}, { status: 403 })
        : Response.json(
            { error: { status: "INVALID_ARGUMENT", message: "contents are required" } },
            { status: 400 },
          );
    };
    expect(await verifyAcpLogin(id, credential, send)).toBe("ok");
    expect(calls).toHaveLength(2);
  },
);
