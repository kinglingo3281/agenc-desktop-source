import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvent, PromptRequest } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// The effort-authority daemon fixture with a capability switch. No Electron
// process, real filesystem, daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  capabilities: {} as JsonObject,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("node:fs/promises", async original => ({ ...await original<typeof import("node:fs/promises")>(), readFile: mocks.readFile, readdir: mocks.readdir, stat: mocks.stat }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc", resolveDaemonSocketPath: () => "/fixture/agenc/socket", connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

const canonical = "conv-effort-once", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-30T12:00:00.000Z";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer fixture-desktop-token" }, localOnly: true, required: true };
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "openai", model: "gpt-6", permissionMode: "default" as const };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const SUPPORTED = { "daemon.methods": {} } as JsonObject;
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const order = () => mocks.rpc.map(call => call.method).filter(method => method === "session.applyConfig" || method === "message.send");
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0), { timeout: 4000 }); }

function applyConfig(implementation: (params: JsonObject) => unknown) {
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
    method === "session.applyConfig" ? implementation(params) : original(method, params));
}
const accepted = (params: JsonObject) => ({
  sessionId: params.sessionId, applied: true,
  ...(Object.hasOwn(params, "modelVerbosity") ? { modelVerbosity: params.modelVerbosity } : {}),
  runtimeSettingsEventId: `settings:${++sequence}`, summary: "Updated",
});
function submit(extra: Partial<PromptRequest>) {
  const id = `detail-${++sequence}`;
  const admission = bridge.prompt({ sessionId: canonical, content: "Explain the change", operationId: id, clientMessageId: id, ...extra });
  expect(admission.accepted).toBe(true);
  return id;
}
async function openWithCore(reasoningEffort: string | undefined) {
  await bridge.createSession(options);
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live],
    runtimeSettings: reasoningEffort === undefined ? {} : { reasoningEffort } } });
  await bridge.resumeSession(canonical);
  mocks.rpc = [];
}

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = []; mocks.capabilities = SUPPORTED;
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => ({ sessionId: String(params.sessionId), serverName: config.name, success: true, toolCount: 34 }));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
    if (method === "auth.whoami") return { authenticated: false };
    if (method === "session.list") return { sessions: mocks.rows };
    if (method === "agent.create") { mocks.rows = [row(resumedLive)]; return { agentId: canonical, sessionId: resumedLive }; }
    if (method === "session.mcp.addServer") return mocks.mcpAdd(params);
    if (method === "message.send") return mocks.send(params);
    throw new Error(`Unexpected RPC ${method}`);
  });
  mocks.connect.mockImplementation(async ({ clientName }: { clientName: string }) => {
    const client = `${clientName}#${mocks.connect.mock.calls.length}`;
    return { request: (method: string, params: JsonObject = {}) => {
      mocks.rpc.push({ client, method, params }); return mocks.request(method, params);
    }, close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    get serverCapabilities() { return mocks.capabilities; },
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; },
    spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  bridge.setDesktopToolConfig(vi.fn(() => config));
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => { await bridge.stop(); });

/**
 * The renderer names the chat's effort on every message. Main used to send it
 * to Core with session.applyConfig before every message.send, one extra
 * request on the shared connection per turn, even when Core already had it.
 * The TUI's /effort applies a change once; Desktop now does the same.
 */
describe("reasoning effort reaches Core only when it changes", () => {
  it("sends no applyConfig when Core already reports the chat's effort", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    const first = submit({ reasoningEffort: "high" }); await idle();
    const second = submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig")).toEqual([]);
    expect(calls("message.send")).toHaveLength(2);
    // The renderer still hears that Core has the pick, so it stops waiting for it.
    expect(events).toContainEqual({ kind: "session-effort-applied", sessionId: canonical, operationId: first });
    expect(events).toContainEqual({ kind: "session-effort-applied", sessionId: canonical, operationId: second });
  });

  it("applies a new pick once, then sends the next messages without it", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    submit({ reasoningEffort: "low" }); await idle();
    submit({ reasoningEffort: "low" }); await idle();
    submit({ reasoningEffort: "low" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "low" }]);
    expect(order()).toEqual(["session.applyConfig", "message.send", "message.send", "message.send"]);
  });

  it("applies the pick when Core has not reported an effort yet", async () => {
    await openWithCore(undefined);
    applyConfig(accepted);
    submit({ reasoningEffort: "high" }); await idle();
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "high" }]);
  });

  it("applies the pick again after Core reports a different effort", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    submit({ reasoningEffort: "high" }); await idle();
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reasoningEffort: "max" } } } });
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "high" }]);
  });

  const switchModel = (applied: boolean): Promise<unknown> => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.setModel"
      ? { sessionId: params.sessionId, applied, provider: "openai", model: applied ? params.model : "gpt-6", summary: applied ? "Switched" : "Refused" } : original(method, params));
    return bridge.setSessionModel({ sessionId: canonical, provider: "openai", model: "gpt-6-luna" });
  };

  it("applies the same pick again after a model switch, since Core may have dropped it", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig")).toEqual([]);
    expect(await switchModel(true)).toMatchObject({ applied: true });
    submit({ reasoningEffort: "high" }); await idle();
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "high" }]);
  });

  it("changes nothing when Core refused the switch", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    expect(await switchModel(false)).toMatchObject({ applied: false });
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig")).toEqual([]);
  });

  it("applies the pick again once Core reports that the chat has no level of its own", async () => {
    await openWithCore("high");
    applyConfig(accepted);
    submit({ reasoningEffort: "high" }); await idle();
    // The pinned Core's event after a switch to a model without the level (reason model_provider_changed).
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reason: "model_provider_changed", reasoningEffort: null } } } });
    submit({ reasoningEffort: "high" }); await idle();
    expect(calls("session.applyConfig").map(call => call.params)).toEqual([{ sessionId: live, reasoningEffort: "high" }]);
  });
});
