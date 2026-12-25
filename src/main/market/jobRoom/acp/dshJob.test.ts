import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { load } from "js-yaml";
import { testedAgentVersions } from "../../../../shared/agentVersions.js";
import { paidRoomAgents } from "../../../../shared/paidRoomAgents.js";
import { HARNESSES, chatArgs } from "../../../outsideAgents/harnesses.js";
import { dshPermissionPatch } from "../../../outsideAgents/agentPermissions.js";
import { paidAgentStore, markPaidAgentRefused, paidLoginCurrent } from "../../paidAgent.js";
import { roomLoginWords, isRoomLoginLine } from "../../../../shared/paidAgent.js";
import { dshJob, dshMarketBridge } from "./dshJob.js";
import { roomBytes } from "../../../../shared/paidModels.js";
import { acpFirstCallPrices, gatewayHost, chatPath } from "./profiles.js";
import { acpProxy } from "./proxy.js";
import { roomAcpSession } from "./session.js";
import { verifyAcpLogin } from "./verification.js";

const key = "test-dsh-only-0192873645";
const signal = new AbortController().signal;

it("uses the tested chat harness with only the room gateway and the Ask preset", () => {
  const pkg = JSON.parse(readFileSync(join("packaging", "job-room-dsh", "package.json"), "utf8"));
  const chat = HARNESSES.dsh;
  expect(pkg.dependencies["@deepseek-ai/" + chat.binary]).toBe(testedAgentVersions.dsh[1]);
  expect(chat).toMatchObject({ id: "dsh", label: paidRoomAgents.dsh, route: "acp" });
  expect(chatArgs("dsh")).toEqual(["acp"]);
  const patch = load(readFileSync(join(import.meta.dirname, "../guest/dsh/room.yml"), "utf8"));
  const ask = JSON.parse(dshPermissionPatch("default"))[0].config;
  expect(chatPath).toBe("/v1/chat/completions");
  expect(patch).toEqual([
    { id: "llm-pi-ai", config: { providers: { room: {
      api: "openai-completions", apiKeyEnv: "ROOM_API_KEY",
      baseURL: "http://" + gatewayHost + "/v1",
      models: [{ id: dshJob.model, contextWindow: dshJob.context, maxTokens: 8192 }],
      compat: expect.objectContaining({ maxTokensField: "max_tokens" }),
      retryPolicy: { mode: "normal", maxRetries: 0 },
    } } } },
    { id: chat.route, config: { provider: "room", model: dshJob.model } },
    { id: "permission", config: { defaultPreset: ask.defaultPreset, presets: { "read-only": ask.presets["read-only"] } } },
  ]);
  expect(dshMarketBridge).toEqual({ name: "agenc_market", command: "/usr/bin/python3", args: ["-I", "/agent/market.py"], env: [] });
  expect(dshJob.tool).toBe("mcp__agenc_market__room_bash");
});

it("locks the room's libraries at the releases package.json names, none below these", () => {
  const read = (file: string) => JSON.parse(readFileSync(join("packaging", "job-room-dsh", file), "utf8"));
  const least: Record<string, string> = {
    "@modelcontextprotocol/client": "2.3.0", "@modelcontextprotocol/core": "2.3.0", "@modelcontextprotocol/server": "2.3.0",
    fflate: "0.8.3", tar: "8.0.2",
  };
  const locked = Object.entries(read("package-lock.json").packages as Record<string, { version: string }>)
    .map(([path, entry]) => ({ name: path.split("node_modules/").at(-1)!, version: entry.version }))
    .filter(({ name }) => name in least);
  expect(locked.filter(({ name, version }) => version.localeCompare(least[name]!, "en", { numeric: true }) < 0)).toEqual([]);
  // The harness itself names older ones. package.json overrides them, and the image holds what the lock says.
  const lines = (rows: [string, unknown][]) => [...new Set(rows.map((row) => row.join("@")))].sort();
  expect(lines(locked.map(({ name, version }) => [name, version]))).toEqual(lines(Object.entries(read("package.json").overrides)));
});

it("persists only a marker, rejects pasted keys and follows rotations without reusing an old admission", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dsh-selection-"));
  const sealed: string[] = [];
  const seal = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => { sealed.push(s); return Buffer.from(s); },
    decryptString: (v: Buffer) => v.toString(),
  };
  let current: string | null = key;
  const open = () => paidAgentStore(dir, seal, {}, { dsh: async () => current });
  try {
    const store = open();
    expect(() => store.save("dsh", key)).toThrow();
    await store.saveOwn("dsh", key);
    expect(store.hasSaved("dsh")).toBe(false);
    expect(store.credential()).toBeNull();
    expect(await store.doorLogin(0, true)).toMatchObject({ id: "dsh", token: null, ready: true });
    const restart = open();
    const login = await restart.doorLogin();
    expect(login?.token).toBe(key);
    expect(paidLoginCurrent(dir, login!.version!)).toBe(true);
    markPaidAgentRefused(dir, login!.version!, key, undefined, "dsh");
    expect(await restart.doorLogin()).toMatchObject({ token: null, reason: { code: "sign-in" } });
    expect(isRoomLoginLine(roomLoginWords({ code: "sign-in", agent: "dsh" }))).toBe(true);
    current = key + "-changed";
    expect((await restart.doorLogin())?.token).toBeNull();
    expect(paidLoginCurrent(dir, login!.version!)).toBe(false);
    expect((await restart.doorLogin())?.token).toBe(current);
    current = null;
    expect(await restart.doorLogin()).toMatchObject({ token: null, reason: { code: "no-key" } });
    expect(existsSync(join(dir, ".paid-room-logins"))).toBe(false);
    expect(sealed.map(s => JSON.parse(s))).toEqual(Array(2).fill({ kind: "own-key", agent: "dsh" }));
    for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name)).includes(key)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("checks only the priced DeepSeek model at the pinned catalog", async () => {
  const send = vi.fn(async () => Response.json({ data: [{ id: "deepseek-flash" }] }));
  expect(await verifyAcpLogin("dsh", key, send)).toBe("ok");
  expect(send).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/v1/models", expect.objectContaining({
    method: "GET", credentials: "omit", redirect: "error",
  }));
  expect(await verifyAcpLogin("dsh", key, async () => Response.json({ data: [] }))).toBe("unavailable");
  expect(await verifyAcpLogin("dsh", key, async () => Response.json({}, { status: 401 }))).toBe("refused");
  // The least answer at high effort and what the harness itself sends, at DeepSeek's peak prices.
  expect(acpFirstCallPrices.dsh).toMatchObject({ baseTicks: roomBytes.dsh * 3000 + 16384 * 12000, inputTicksPerByte: 3000 });
});

const request = {
  method: "POST", path: chatPath, host: gatewayHost, authorization: "Bearer room-placeholder",
  body: { model: dshJob.model, messages: [{ role: "user", content: "Write note.txt" }],
    tools: [{ type: "function", function: { name: dshJob.tool } }] },
};
const usage = { prompt_tokens: 40, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens: 5, total_tokens: 45 };
function session(take: ReturnType<typeof acpProxy>["takeCommand"]) {
  const client = roomAcpSession("dsh", "Write note.txt", () => 55, take);
  expect(client.start().send?.method).toBe("initialize");
  expect(client.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }).send).toMatchObject({
    method: "session/new", params: { mcpServers: [dshMarketBridge] },
  });
  expect(client.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "room" } }).send?.method).toBe("session/prompt");
  return client;
}

it("binds the MCP update to one exact ticket and keeps the command and key out of the model reply", async () => {
  const command = "echo hello > /work/outbox/note.txt";
  const send = vi.fn(async () => Response.json({
    model: dshJob.model, usage,
    choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [
      { type: "function", function: { name: dshJob.tool, arguments: JSON.stringify({ command }) } },
    ] } }],
  }));
  const proxy = acpProxy("dsh", key, 100, signal, send);
  const client = session(proxy.takeCommand);
  const result = await proxy.request(request);
  expect(send).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/v1/chat/completions",
    expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer " + key }), redirect: "error" }));
  expect(result.status).toBe(200);
  expect(result.body).not.toContain(key);
  expect(result.body).not.toContain(command);
  expect(proxy.costUsd()).toBe((30 * 3000 + 10 * 60 + 5 * 12000) / 1e10);
  const call = JSON.parse(result.body).choices[0].message.tool_calls[0];
  const rawInput = JSON.parse(call.function.arguments);
  const update = { sessionUpdate: "tool_call", kind: "other", title: dshJob.tool, status: "in_progress", toolCallId: call.id, rawInput };
  const emit = (changes = {}) => client.receive({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "room", update: { ...update, ...changes } } });
  for (const bad of [{ toolCallId: "other" }, { title: "bash" }, { rawInput: { command } }, { rawInput: { ...rawInput, extra: true } }])
    expect(() => emit(bad)).toThrow();
  expect(proxy.releaseCommand()).toBeUndefined();
  emit();
  expect(proxy.releaseCommand()).toMatchObject({ command, timeoutMs: 55000 });
  expect(() => emit()).toThrow();
  expect(proxy.releaseCommand()).toBeUndefined();
});

it("refuses other routes, models, budget overruns and reflected keys", async () => {
  const send = vi.fn(async () => Response.json({ model: dshJob.model, usage, choices: [{ finish_reason: "stop", message: { role: "assistant", content: key } }] }));
  for (const bad of [{ host: "other" }, { authorization: key }, { body: { ...request.body, model: "other" } }])
    expect((await acpProxy("dsh", key, 100, signal, send).request({ ...request, ...bad })).status).toBe(403);
  expect((await acpProxy("dsh", key, 1, signal, send).request(request)).status).toBe(502);
  expect(send).not.toHaveBeenCalled();
  expect((await acpProxy("dsh", key, 100, signal, send).request(request)).status).toBe(502);
});

it("prices DeepSeek cache hits and sends only the pinned room tool for a streamed dsh request", async () => {
  const guest = { ...request, body: {
    ...request.body, stream: true, stream_options: { include_usage: true }, max_tokens: 8192,
    messages: [{ role: "system", content: "Job room" }, { role: "user", content: [{ type: "text", text: "Hello" }] }],
    tools: [...request.body.tools, { type: "function", function: { name: "bash" } }],
  } };
  const make = (misses: number) => acpProxy("dsh", key, 100, signal, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([dshJob.tool]);
    expect(body).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
    return Response.json({
      model: dshJob.model,
      usage: { prompt_tokens: 40, prompt_cache_hit_tokens: 10, prompt_cache_miss_tokens: misses,
        completion_tokens: 5, total_tokens: 45 },
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hi" } }],
    });
  });
  const proxy = make(30);
  const response = await proxy.request(guest);
  expect(response).toMatchObject({ status: 200, type: "text/event-stream" });
  expect(response.body).toContain("data: [DONE]");
  expect(proxy.costUsd()).toBe((30 * 3000 + 10 * 60 + 5 * 12000) / 1e10);
  expect((await make(29).request(guest)).status).toBe(502);
});
