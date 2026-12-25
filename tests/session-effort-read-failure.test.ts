import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { IpcEvent } from "../src/shared/types.js";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { resolveHandOff } from "../src/renderer/src/queuedPromptStore.js";
import { isTurnInterruption, materializeTranscript } from "../src/renderer/src/sessionProjection.js";
import { createRendererState, rendererReducer } from "../src/renderer/src/store.js";

// The existing Git workflow daemon fixture, with distinct control/turn clients.
// No Electron process, real filesystem, daemon or model is involved.
const mocks = vi.hoisted(() => ({
  request: vi.fn(), spawn: vi.fn(), resume: vi.fn(), attach: vi.fn(), connect: vi.fn(), mcpAdd: vi.fn(), send: vi.fn(), replay: vi.fn(),
  readFile: vi.fn(), readdir: vi.fn(), stat: vi.fn(),
  notify: undefined as ((message: JsonObject) => void) | undefined,
  rows: [] as Record<string, unknown>[],
  rpc: [] as { client: string; method: string; params: Record<string, unknown> }[],
  mediaDataDir: "",
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => mocks.mediaDataDir }, shell: {} }));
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

const canonical = "conv-desktop-tools", live = "session_original", resumedLive = "session_resumed";
const cwd = "/fixture/project", time = "2026-09-09T12:00:00.000Z";
const secret = "private-desktop-token-never-user-visible";
const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: `Bearer ${secret}` }, localOnly: true, required: true };
const row = (sessionId = live) => ({ sessionId, agentId: canonical, cwd, status: "idle", createdAt: time });
const options = { cwd, provider: "xai", model: "grok-4.6", permissionMode: "plan" as const };
const rolloutPath = `/fixture/agenc/projects/project/sessions/${canonical}/rollout-001.jsonl`;
const rollout = Buffer.from('{"fixture":"canonical history"}\n');
const calls = (method: string) => mocks.rpc.filter(call => call.method === method);
const acknowledged = (sessionId: string) => ({ sessionId, serverName: config.name, success: true, toolCount: 34 });
let bridge: DaemonBridge;
let events: IpcEvent[];
let sequence: number;
let provider: ReturnType<typeof vi.fn>;
async function idle() { await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toHaveLength(0)); }

beforeEach(async () => {
  vi.resetAllMocks(); events = []; sequence = 0; mocks.rows = []; mocks.rpc = [];
  mocks.mediaDataDir = await mkdtemp(join(tmpdir(), "agenc-bridge-media-"));
  mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
    : path === `/fixture/agenc/projects/project/sessions/${canonical}` ? ["rollout-001.jsonl"] : []);
  mocks.readFile.mockImplementation(async (path: string) => { if (path.endsWith("generated-media.json")) return readFileSync(path); if (path !== rolloutPath) throw new Error("Unexpected fixture read"); return rollout; });
  mocks.stat.mockImplementation(async (path: string) => { if (![cwd, rolloutPath].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
  mocks.spawn.mockImplementation(async () => { mocks.rows = [row()]; return { agentId: canonical, sessionId: live, createdAt: time, objective: "Interactive session" }; });
  mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
  mocks.resume.mockImplementation(async (sessionId: string) => ({ sessionId }));
  mocks.mcpAdd.mockImplementation(async (params: JsonObject) => acknowledged(String(params.sessionId)));
  mocks.send.mockResolvedValue({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  mocks.replay.mockResolvedValue({ runId: "run-1", afterSequence: 3, limit: 200, events: [], hasMore: false,
    nextAfterSequence: 3, gap: null, source: { kind: "run_journal", available: true, sequenceScope: "run" } });
  mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
    if (method === "health.ready") return { uptimeMs: 1 };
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
    onSessionNotification: (_id: string, listener: (message: JsonObject) => void) => { mocks.notify = listener; return () => {}; }, spawnAgent: mocks.spawn, resumeSession: mocks.resume, attachAgent: mocks.attach,
    replayRun: mocks.replay };
  });
  bridge = new DaemonBridge(); bridge.setPush(event => events.push(event));
  provider = vi.fn(() => config); bridge.setDesktopToolConfig(provider);
  await bridge.start(); mocks.rpc = [];
});
afterEach(async () => {
  try { await bridge.stop(); }
  finally { await rm(mocks.mediaDataDir, { recursive: true, force: true }); }
});

it("settles a daemon-started turn when its connection closes before Core's terminal event", async () => {
  await bridge.createSession(options);
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? { schemaVersion: 2, sessionId: canonical, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 1,
      activeTurn: { turnId: "turn-resumed" }, messages: [], events: [] }
    : request(method, params));
  await bridge.transcript(canonical);
  expect(bridge.snapshot.activeTurns).toEqual(expect.arrayContaining([
    expect.objectContaining({ operationId: "daemon-turn:turn-resumed" }),
  ]));
  await bridge.stop();
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "turn-error", operationId: "daemon-turn:turn-resumed",
      message: "The daemon stopped during this turn." }),
  ]));
});

it("sets up a Core turn beside its checkpoint and sends it only once the checkpoint is taken", async () => {
  await bridge.createSession(options);
  let checkpointTaken!: () => void;
  const recorded = new Promise<void>(resolve => { checkpointTaken = resolve; });
  expect(bridge.prompt({ sessionId: canonical, content: "Work", operationId: "op-gated", clientMessageId: "cm-gated" },
    "Work", recorded).accepted).toBe(true);
  // The Desktop tools attach while the checkpoint is still being taken; nothing reaches the agent yet.
  await vi.waitFor(() => expect(calls("session.mcp.addServer")).toHaveLength(1));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(calls("message.send")).toHaveLength(0);
  checkpointTaken();
  await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
  await idle();
});

it("fails a prompt Core never took when the daemon stops, so it offers Retry and no Continue", async () => {
  await bridge.createSession(options);
  // Core never answers the send, so it never names a turn for the prompt.
  mocks.send.mockReturnValue(new Promise(() => {}));
  expect(bridge.prompt({ sessionId: canonical, content: "Queued work", operationId: "op-unsent",
    clientMessageId: "cm-unsent" }).accepted).toBe(true);
  await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
  await bridge.stop();
  const error = events.find(event => event.kind === "turn-error" && event.operationId === "op-unsent");
  expect(error).toMatchObject({ code: "DAEMON_DISCONNECTED", message: "The daemon stopped before the message was sent." });
  expect(error).not.toHaveProperty("turnId");

  // What the window shows: the prompt failed to send, with Retry, and the
  // queue holds a handed-off prompt as "Paused. The first message was not sent."
  let state = rendererReducer(createRendererState(), { type: "promptSubmitted", sessionId: canonical,
    operationId: "op-unsent", clientMessageId: "cm-unsent", itemId: "user-cm-unsent", content: "Queued work", submittedAt: 1 });
  state = rendererReducer(state, { type: "ipc", event: error!, receivedAt: 2 });
  const projection = state.sessions[canonical]!;
  const items = materializeTranscript(projection);
  expect(items.filter(isTurnInterruption)).toEqual([]);
  expect(items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "user", delivery: "failed" })]));
  const markup = renderToStaticMarkup(createElement(Transcript, { items, streaming: false, sessionKey: canonical, cwd,
    onContinue: () => true, onRetry: () => true }));
  expect(markup).not.toContain(">Continue</button>");
  expect(markup).toContain(">Retry</button>");
  expect(resolveHandOff(projection, { id: "q-1", text: "Queued work", clientMessageId: "cm-unsent",
    operationId: "op-unsent" })).toBe("failed");
});

it("keeps the interruption notice for a prompt Core took when the daemon stops", async () => {
  await bridge.createSession(options);
  // Core took the prompt as turn-7 and has not finished it.
  mocks.send.mockResolvedValue({ messageId: "message-7", disposition: "accepted", turnId: "turn-7" });
  expect(bridge.prompt({ sessionId: canonical, content: "Long work", operationId: "op-taken",
    clientMessageId: "cm-taken" }).accepted).toBe(true);
  await vi.waitFor(() => expect(bridge.snapshot.activeTurns).toEqual(expect.arrayContaining([
    expect.objectContaining({ operationId: "op-taken", turnId: "turn-7" }),
  ])));
  await bridge.stop();
  expect(events.find(event => event.kind === "turn-error" && event.operationId === "op-taken"))
    .toMatchObject({ code: "DAEMON_DISCONNECTED", turnId: "turn-7", message: "The daemon stopped during this turn." });
});

it.each(["pending send", "acknowledged send", "completed turn"] as const)(
  "uses the observed turn outcome when its socket closes before control (%s)", async phase => {
    vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
    try {
      await bridge.createSession(options);
      let rejectSend: (error: Error) => void = () => {};
      mocks.send.mockImplementation(() => phase === "acknowledged send"
        ? Promise.resolve({ messageId: "cm-closed", turnId: "turn-closed" })
        : new Promise((_resolve, reject) => { rejectSend = reject; }));
      expect(bridge.prompt({ sessionId: canonical, content: "Wait for approval", operationId: "op-closed",
        clientMessageId: "cm-closed" }).accepted).toBe(true);
      await vi.waitFor(() => expect(calls("message.send")).toHaveLength(1));
      mocks.notify!({ method: "event.session_event", params: {
        event: { type: "user_message", payload: { messageId: "cm-closed" } },
      } });
      mocks.notify!({ method: "event.session_event", params: { turnId: "turn-closed", clientMessageId: "cm-closed",
        event: { type: "turn_started", payload: { turnId: "turn-closed", clientMessageId: "cm-closed" } } } });
      if (phase === "completed turn") {
        mocks.notify!({ method: "event.session_event", params: { turnId: "turn-closed",
          event: { type: "turn_complete", payload: { turnId: "turn-closed" } } } });
      }
      // The SDK rejects the outstanding request and invokes onDisconnect in the same socket callback.
      const [client] = mocks.connect.mock.calls.find(([value]) => value.clientName === "agenc-desktop-turn")!;
      rejectSend(new Error("AgenC daemon connection closed"));
      client.onDisconnect(null);
      await idle();
      await bridge.stop(); // The later control disconnect must leave one outcome.
      const ends = events.filter(event => (event.kind === "turn-error" || event.kind === "turn-result") &&
        event.operationId === "op-closed");
      expect(ends).toMatchObject([phase === "completed turn"
        ? { kind: "turn-result", turnId: "turn-closed", result: { stopReason: "completed", exitCode: 0 } }
        : { kind: "turn-error", turnId: "turn-closed", code: "DAEMON_DISCONNECTED", retryable: true,
          message: "The daemon stopped during this turn." }]);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it.each(["daemon_shutdown", "process_killed"] as const)("explains a review-blocked Continue after %s without waiting for the busy retry deadline", async (reason) => {
  await bridge.createSession(options);
  mocks.send.mockRejectedValue(Object.assign(new Error(`session ${canonical} already has an active or queued turn`),
    { data: { code: "TURN_IN_PROGRESS" } }));
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? { schemaVersion: 2, sessionId: canonical, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 3,
      messages: [{ messageId: "user-1", commitEventId: "user-event-1", committedSequence: 1,
        turnId: "turn-1", role: "user", text: "Work" }], events: [{ type: "turn_aborted", eventId: "abort-1", committedSequence: 3,
        payload: { turnId: "turn-1", reason } }] }
    : request(method, params));
  mocks.replay.mockResolvedValue({ runId: "run-1", afterSequence: 3, limit: 200, hasMore: false,
    nextAfterSequence: 4, gap: null, source: { kind: "run_journal", available: true, sequenceScope: "run" },
    events: [{ sequence: 4, eventId: "effect-1", runId: "run-1", category: "run", kind: "effect_unknown_outcome",
      event: "effect_unknown_outcome", payload: { callId: "call-7", requiresReview: true } }] });
  expect(bridge.prompt({ sessionId: canonical, content: "Continue", operationId: "continue-1", clientMessageId: "continue-1" }).accepted).toBe(true);
  await vi.waitFor(() => expect(events.some(event => event.kind === "turn-error" && event.code === "RUN_EFFECT_REVIEW_REQUIRED")).toBe(true));
  expect(calls("message.send")).toHaveLength(1);
  expect(events.find(event => event.kind === "turn-error" && event.code === "RUN_EFFECT_REVIEW_REQUIRED"))
    .toMatchObject({ message: expect.stringContaining("/resolve <call-id>") });
  expect(events.find(event => event.kind === "turn-error" && event.code === "RUN_EFFECT_REVIEW_REQUIRED"))
    .toMatchObject({ message: expect.stringContaining("call-7") });
});

it("resends while a slow review lookup is still reading the journal", async () => {
  await bridge.createSession(options);
  mocks.send
    .mockRejectedValueOnce(Object.assign(new Error(`session ${canonical} already has an active or queued turn`),
      { data: { code: "TURN_IN_PROGRESS" } }))
    .mockResolvedValue({ messageId: "message-two", disposition: "accepted", terminal: { code: 0, message: "done" } });
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? { schemaVersion: 2, sessionId: canonical, runId: "run-1", historyEpoch: "epoch-1", asOfSequence: 3,
      messages: [{ messageId: "user-1", commitEventId: "user-event-1", committedSequence: 1,
        turnId: "turn-1", role: "user", text: "Work" }], events: [{ type: "turn_aborted", eventId: "abort-1", committedSequence: 3,
        payload: { turnId: "turn-1", reason: "process_killed" } }] }
    : request(method, params));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  mocks.replay.mockImplementation(async ({ afterSequence, limit }: { afterSequence: number; limit: number }) => {
    await gate; // a long journal
    return { runId: "run-1", afterSequence, limit, events: [], hasMore: false, nextAfterSequence: 3, gap: null,
      source: { kind: "run_journal", available: true, sequenceScope: "run" } };
  });
  expect(bridge.prompt({ sessionId: canonical, content: "Next", operationId: "op-next", clientMessageId: "cm-next" }).accepted).toBe(true);
  await vi.waitFor(() => expect(mocks.replay).toHaveBeenCalled());
  // Core is free on the second attempt; the lookup has not finished.
  await vi.waitFor(() => expect(calls("message.send")).toHaveLength(2), { timeout: 6_000 });
  await vi.waitFor(() => expect(events.some(event => event.kind === "turn-result" && event.operationId === "op-next")).toBe(true));
  expect(events.some(event => event.kind === "turn-error" && event.operationId === "op-next")).toBe(false);
  release();
}, 15_000);

it("keeps display attachments in DaemonBridge transcript reads after reopening", async () => {
  await bridge.createSession(options);
  const attachment = { id: "a".repeat(64), digest: "a".repeat(64), kind: "table", title: "Revenue", mimeType: "application/vnd.agenc.table+json", size: 100, data: { version: 1, title: "Revenue", columns: [{ key: "v", label: "Value" }], rows: [{ v: 1 }] } };
  const prior = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? { schemaVersion: 2, sessionId: params.sessionId, runId: "r", historyEpoch: "e", asOfSequence: 3, planModeSequence: 0, messages: [], events: [{ type: "tool_call_completed", eventId: "done", committedSequence: 2, payload: { callId: "c", toolName: "report", displayAttachments: [attachment] } }] }
    : prior(method, params));
  expect((await bridge.transcript(canonical)).displayCalls).toMatchObject([{ callId: "c", displayAttachments: [attachment] }]);
  expect((await bridge.transcript(canonical)).displayCalls).toMatchObject([{ callId: "c", displayAttachments: [attachment] }]);
  expect(calls("session.transcript.v2")).toHaveLength(2);
});

it.each([
  { toolName: "ImagineImage", filename: "image.jpg" },
  { toolName: "ImagineVideo", filename: "video.mp4" },
])("scans $toolName while another session is viewed and returns $filename on reopen", async ({ toolName, filename }) => {
  // On macOS the temp folder is a symlink, and the workspace check resolves it.
  const project = await realpath(await mkdtemp(join(mocks.mediaDataDir, "garden-")));
  const imagineDir = join(project, ".agenc", "imagine");
  await mkdir(imagineDir, { recursive: true });
  const media = join(imagineDir, filename);
  await writeFile(media, "generated-media");
  await bridge.createSession(options);
  mocks.rows = [{ ...row(), cwd: project }, { ...row("session-B"), agentId: "agent-B", cwd: project }];
  mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: agentId === "agent-B" ? ["session-B"] : [live] } }));
  await bridge.refresh();
  const readdir = mocks.readdir.getMockImplementation()!;
  mocks.readdir.mockImplementation(async (path: string) => path === imagineDir ? [filename] : readdir(path));
  const stat = mocks.stat.getMockImplementation()!;
  mocks.stat.mockImplementation(async (path: string) => path === media
    ? { size: 15, mtimeMs: Date.now() - 1_000, isFile: () => true }
    : stat(path));
  const request = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? params.sessionId === "session-B" ? { schemaVersion: 2, sessionId: "session-B", runId: "run-B", historyEpoch: "epoch-B", asOfSequence: 0, planModeSequence: 0, messages: [] }
    : { schemaVersion: 2, sessionId: canonical, runId: "run", historyEpoch: "epoch", asOfSequence: 3, planModeSequence: 1,
      messages: [{ messageId: "answer", commitEventId: "event-2", committedSequence: 2, role: "assistant", turnId: "media-turn", text: "Here it is" }] }
    : request(method, params));
  let finishSend!: (result: unknown) => void;
  mocks.send.mockImplementation(() => new Promise(resolve => { finishSend = resolve; }));
  expect(bridge.prompt({ sessionId: canonical, content: "Generate an image", operationId: "media-op", clientMessageId: "media-client" }).accepted).toBe(true);
  await vi.waitFor(() => expect(finishSend).toBeDefined());
  mocks.notify!({ method: "event.session_event", params: { event: { type: "user_message", payload: { messageId: "media-client" } } } });
  mocks.notify!({ method: "event.session_event", params: { clientMessageId: "media-client", turnId: "media-turn", event: { type: "turn_started", payload: { turnId: "media-turn", clientMessageId: "media-client" } } } });
  const notifyA = mocks.notify!;
  expect((await bridge.transcript("session-B")).generatedMedia).toEqual([]);
  notifyA({ method: "event.tool_request", params: { sessionId: canonical, clientMessageId: "media-client", turnId: "media-turn", requestId: "media-call", toolName, input: {} } });
  await vi.waitFor(() => expect(events.some(event => event.kind === "turn-event" && event.event.type === "media")).toBe(true));
  finishSend({ messageId: "message-one", disposition: "accepted", terminal: { code: 0, message: "done" } });
  await idle();
  expect((await bridge.transcript(canonical)).generatedMedia).toEqual([{ turnId: "media-turn", paths: [media] }]);
  expect((await bridge.transcript(canonical)).generatedMedia).toEqual([{ turnId: "media-turn", paths: [media] }]);
});

describe("canonical effort attachment failures", () => {
  function chooseEffort(implementation: (params: JsonObject) => unknown) {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.applyConfig" ? implementation(params) : original(method, params));
  }
  function submit(reasoningEffort: import("../src/shared/types.js").ReasoningEffort) {
    const id = `effort-${++sequence}`;
    expect(bridge.prompt({ sessionId: canonical, content: "Use a tool", operationId: id,
      clientMessageId: id, reasoningEffort }).accepted).toBe(true);
    return id;
  }
  it("cold resume reads the revived session authority before its send", async () => {
    await bridge.createSession(options);
    mocks.resume.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [resumedLive], runtimeSettings: { reasoningEffort: "max" } } });
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.snapshot"
      ? { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 }, metadata: { reasoningEffort: "low" } }
      : original(method, params));
    await bridge.resumeSession(canonical);
    expect((await bridge.usage(canonical))?.reasoningEffort).toBe("max");
    chooseEffort(params => ({ applied: true, sessionId: params.sessionId }));
    // The revived session already reports max, so the send needs no applyConfig.
    submit("max"); await idle();
    expect(calls("message.send")).toHaveLength(1);
    expect(calls("session.applyConfig")).toEqual([]);
    // A different pick goes to the revived session before its send.
    submit("low"); await idle();
    expect(calls("message.send")).toHaveLength(2);
    expect(calls("session.applyConfig").at(-1)?.params).toEqual({ sessionId: resumedLive, reasoningEffort: "low" });
  });
  it.each(["modern", "legacy"])("a failed canonical effort read must reject hydration (%s)", async mode => {
    await bridge.createSession(options);
    mocks.attach.mockRejectedValue(new Error("canonical authority timed out"));
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.transcript.v2" ? (mode === "legacy" ? Promise.reject(new Error("Method not found")) : { schemaVersion: 2, sessionId: canonical, runId: "fixture-run", historyEpoch: "fixture-epoch", asOfSequence: 0, messages: [], planModeSequence: 0 })
      : method === "session.transcript" ? { messages: [] }
      : method === "session.snapshot" ? { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 } }
      : original(method, params));
    let failure: unknown;
    try { await bridge.transcript(canonical); } catch (e) { failure = e; }

    expect(failure).toEqual(expect.objectContaining({ message: "canonical authority timed out" }));
    await expect(bridge.transcript(canonical)).rejects.toThrow("canonical authority timed out");
    expect(mocks.attach).toHaveBeenCalledTimes(2);
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live] } });
    await expect(bridge.transcript(canonical)).resolves.toBeDefined();
    expect(mocks.attach).toHaveBeenCalledTimes(3);
  });
  it("a newer current observer event supersedes a failed attachment", async () => {
    await bridge.createSession(options);
    let reject!: (reason: Error) => void;
    mocks.attach.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const resume = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(reject).toBeDefined());
    mocks.notify!({ params: { event: { type: "run_runtime_settings_changed", payload: { reasoningEffort: "max" } } } });
    reject(new Error("canonical authority timed out"));
    await expect(resume).resolves.toBeUndefined();
    expect(bridge.snapshot.sessions[0]?.reasoningEffort).toBe("max");
  });

});

it.each([undefined, { reasoningEffort: "max" }])("missing required attachment agent identity must not establish authority (%j)", async runtimeSettings => {
  await bridge.createSession(options);
  mocks.attach.mockResolvedValue({ attach: { sessionIds: [live], runtimeSettings } });
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
    ? { schemaVersion: 2, sessionId: canonical, runId: "review3-run", historyEpoch: "review3-epoch", asOfSequence: 0, messages: [], planModeSequence: 0 }
    : original(method, params));
  await expect(bridge.transcript(canonical)).rejects.toThrow("Session effort attachment identity mismatch");
  expect(bridge.snapshot.sessions[0]?.reasoningEffort).toBeUndefined();
});

/*
 * After a daemon restart Core restores a session's records but, for a
 * provider keyed by this app, not its runtime: session.attach succeeds while
 * agent.attach (the effort read) finds no live runtime. The session must still
 * open and take a prompt, by resuming the runtime once.
 */
describe("a session a restarted daemon restored without its runtime", () => {
  // Core 8ef6fa22 (pinned by this app) refuses the attachment like this ...
  const pinnedCoreRefusal = () => Object.assign(
    new Error(`daemon agent ${canonical} has no live runtime-settings authority`),
    { code: -32602, data: { code: "INVALID_ARGUMENT" }, method: "agent.attach" });
  // ... and a Core that reports it like every other live-runtime request.
  const recoveredRefusal = () => Object.assign(
    new Error(`AgenC daemon agent recovered without a live runtime: ${canonical}`),
    { code: -32602, data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" }, method: "agent.attach" });
  const revived = { attach: { agentId: canonical, sessionIds: [resumedLive], runtimeSettings: { reasoningEffort: "high" } } };
  async function listedByRestartedDaemon() {
    mocks.rows = [row()]; await bridge.refresh();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => method === "session.transcript.v2"
      ? { schemaVersion: 2, sessionId: String(params.sessionId), runId: "restart-run", historyEpoch: "restart-epoch", asOfSequence: 0, messages: [], planModeSequence: 0 }
      : original(method, params));
  }
  const effort = () => bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.reasoningEffort;

  it.each([["pinned", pinnedCoreRefusal], ["recovered", recoveredRefusal]] as const)(
    "opens its transcript by resuming the runtime once, then reads effort from it (%s refusal)", async (_kind, refusal) => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(refusal()).mockResolvedValue(revived);
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical, runId: "restart-run" });
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("agent.create")[0]!.params).toMatchObject({ cwd, resumeSessionId: canonical, resumeRolloutPath: rolloutPath });
    expect(mocks.attach).toHaveBeenCalledTimes(2);
    expect(effort()).toBe("high");
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });

  it("takes a prompt without a turn error, sending to the resumed runtime", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(revived);
    const id = "after-daemon-restart";
    expect(bridge.prompt({ sessionId: canonical, content: "Continue after the daemon restart", operationId: id, clientMessageId: id }).accepted).toBe(true);
    await idle();
    expect(events.filter(event => event.kind === "turn-error")).toEqual([]);
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("session.mcp.addServer").map(call => call.params.sessionId)).toEqual([resumedLive]);
    expect(calls("message.send").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });

  it("counts the setup resume as the prompt's one cold resume", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(revived);
    mocks.send.mockRejectedValueOnce(Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } }));
    const id = "runtime-lost-again";
    expect(bridge.prompt({ sessionId: canonical, content: "Continue", operationId: id, clientMessageId: id }).accepted).toBe(true);
    await idle();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(events.some(event => event.kind === "turn-error")).toBe(true);
  });

  it("resumes at most once and leaves effort unverified when the runtime stays missing", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValue(pinnedCoreRefusal());
    await expect(bridge.transcript(canonical)).rejects.toThrow("no live runtime-settings authority");
    expect(calls("agent.create")).toHaveLength(1);
    expect(mocks.attach).toHaveBeenCalledTimes(2);
    expect(effort()).toBeUndefined();
  });

  it("does not resume on an attach refusal that is not about a missing runtime", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValue(Object.assign(new Error(`daemon session ${live} has no valid runtime-options authority`),
      { code: -32602, data: { code: "INVALID_ARGUMENT" }, method: "agent.attach" }));
    await expect(bridge.transcript(canonical)).rejects.toThrow("runtime-options authority");
    expect(calls("agent.create")).toEqual([]);
    expect(effort()).toBeUndefined();
  });

  // One prompt, one cold resume: whoever ran it, the prompt's budget is spent.
  const missingAgent = () => Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } });
  function promptOnce(id: string) {
    expect(bridge.prompt({ sessionId: canonical, content: "Continue", operationId: id, clientMessageId: id }).accepted).toBe(true);
  }
  const turnErrors = () => events.filter(event => event.kind === "turn-error");

  it("does not resume again when reattaching fails after the tools recovery resumed", async () => {
    await listedByRestartedDaemon();
    await bridge.resumeSession(canonical);
    mocks.attach.mockResolvedValue(revived);
    mocks.mcpAdd.mockRejectedValueOnce(missingAgent());
    mocks.resume.mockRejectedValueOnce(missingAgent());
    promptOnce("tools-then-reattach"); await idle();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toEqual([]);
    expect(turnErrors()).toHaveLength(1);
  });

  it("does not resume again when reattaching fails after the send recovery resumed", async () => {
    await listedByRestartedDaemon();
    await bridge.resumeSession(canonical);
    mocks.attach.mockResolvedValue(revived);
    mocks.send.mockRejectedValueOnce(missingAgent());
    mocks.resume.mockRejectedValueOnce(missingAgent());
    promptOnce("send-then-reattach"); await idle();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(turnErrors()).toHaveLength(1);
  });

  it("counts a resume the prompt joined, started by a transcript open, as the prompt's one resume", async () => {
    await listedByRestartedDaemon();
    let refuse!: (error: Error) => void;
    mocks.attach.mockImplementationOnce(() => new Promise((_, fail) => { refuse = fail; }));
    const opening = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(refuse).toBeDefined());
    promptOnce("joins-before-resume");
    await new Promise(resolve => setTimeout(resolve, 10));
    mocks.attach.mockResolvedValue(revived);
    mocks.send.mockRejectedValueOnce(missingAgent());
    refuse(pinnedCoreRefusal());
    await opening; await idle();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(turnErrors()).toHaveLength(1);
  });

  it("revives on the new connection after a daemon restart cut a revival short", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(revived);
    // The first create never answers: the daemon it went to is gone.
    let firstCreate = true;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
      if (method === "agent.create" && firstCreate) { firstCreate = false; return new Promise<never>(() => {}); }
      return original(method, params);
    });
    const cutShort = bridge.resumeSession(canonical);
    cutShort.catch(() => {});
    await vi.waitFor(() => expect(calls("agent.create")).toHaveLength(1));
    await bridge.reconnect();
    // The open the reconnect cut short settles instead of waiting for an answer that will not come.
    const old = await Promise.race([
      cutShort.then(() => "resolved", (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`),
      new Promise(resolve => setTimeout(() => resolve("still waiting"), 2_000)),
    ]);
    expect(old).toBe("rejected: Session resume superseded by a daemon reconnect");
    // The new connection must not wait for the revival its predecessor lost.
    const opened = bridge.transcript(canonical);
    const outcome = await Promise.race([
      opened.then(() => "opened"),
      new Promise(resolve => setTimeout(() => resolve("still waiting on the lost revival"), 2_000)),
    ]);
    expect(outcome).toBe("opened");
    await expect(opened).resolves.toMatchObject({ sessionId: canonical });
    expect(calls("agent.create")).toHaveLength(2);
    expect(effort()).toBe("high");
  });

  it("keeps the new connection's session when a create sent before a daemon restart answers late", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(revived);
    let answerLate!: (value: JsonObject) => void;
    let firstCreate = true;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
      if (method === "agent.create" && firstCreate) {
        firstCreate = false;
        return new Promise<JsonObject>(resolve => { answerLate = resolve; });
      }
      return original(method, params);
    });
    const cutShort = bridge.resumeSession(canonical);
    cutShort.catch(() => {});
    await vi.waitFor(() => expect(calls("agent.create")).toHaveLength(1));
    await bridge.reconnect();
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    // The old daemon's answer arrives after the new connection revived the session.
    answerLate({ agentId: canonical, sessionId: "session_from_the_old_daemon" });
    await new Promise(resolve => setTimeout(resolve, 20));
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive, resumedLive]);
    expect(calls("agent.create")).toHaveLength(2);
  });

  it("counts an already-active refusal as the revival once the runtime answers", async () => {
    await listedByRestartedDaemon();
    // Another client resumed the session a moment before this app's create.
    const liveElsewhere = { attach: { agentId: canonical, sessionIds: [live, "session_other_client"], runtimeSettings: { reasoningEffort: "high" } } };
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(liveElsewhere);
    let runtimeLive = false;
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
      if (method === "agent.create") {
        runtimeLive = true;
        throw Object.assign(new Error(`canonical session ${canonical} already has a live daemon agent`),
          { code: -32602, data: { code: "CANONICAL_SESSION_ALREADY_ACTIVE" } });
      }
      if (method === "permission.list") {
        if (!runtimeLive) throw recoveredRefusal();
        return { permissions: [] };
      }
      return original(method, params);
    });
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(calls("agent.create")).toHaveLength(1);
    expect(effort()).toBe("high");
  });

  it("counts a resume already under way when the prompt joined as the prompt's one resume", async () => {
    await listedByRestartedDaemon();
    mocks.attach.mockRejectedValueOnce(pinnedCoreRefusal()).mockResolvedValue(revived);
    let release!: () => void;
    let gate: Promise<void> | undefined = new Promise<void>(resolve => { release = resolve; });
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method: string, params: JsonObject = {}) => {
      if (method === "agent.create" && gate !== undefined) { const held = gate; gate = undefined; await held; }
      return original(method, params);
    });
    const opening = bridge.resumeSession(canonical);
    await vi.waitFor(() => expect(calls("agent.create")).toHaveLength(1));
    promptOnce("joins-during-resume");
    await new Promise(resolve => setTimeout(resolve, 10));
    mocks.send.mockRejectedValueOnce(missingAgent());
    release();
    await opening; await idle();
    expect(calls("agent.create")).toHaveLength(1);
    expect(calls("message.send")).toHaveLength(1);
    expect(turnErrors()).toHaveLength(1);
  });
});

describe("cold resume agent identity", () => {
  const missingAgent = () => Object.assign(new Error("Missing agent"), { data: { code: "AGENT_NOT_FOUND" } });
  const transcript = (sessionId: string) => ({
    schemaVersion: 2, sessionId, runId: "cold-resume-run", historyEpoch: "cold-resume-epoch",
    asOfSequence: 0, messages: [], planModeSequence: 0,
  });
  function serveTranscript() {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) =>
      method === "session.transcript.v2" ? transcript(String(params.sessionId)) : original(method, params));
  }
  function attachOnlyRevivedAgent() {
    mocks.attach.mockImplementation(async (agentId: string) => {
      if (agentId !== canonical) throw missingAgent();
      return { attach: { agentId, sessionIds: [resumedLive], runtimeSettings: { reasoningEffort: "high" } } };
    });
  }

  it("uses the agent returned by cold resume for effort, transcript and a prompt", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    attachOnlyRevivedAgent();
    serveTranscript();

    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(mocks.attach.mock.calls.map(call => call[0])).toEqual([canonical]);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.agentId).toBe(canonical);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.reasoningEffort).toBe("high");
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
    mocks.rows = [{ ...row(resumedLive), agentId: "agent_default" }];
    await bridge.refresh();
    expect(bridge.snapshot.sessions.filter(session => session.sessionId === canonical)).toHaveLength(1);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.agentId).toBe(canonical);

    expect(bridge.prompt({ sessionId: canonical, content: "Continue", operationId: "cold-prompt",
      clientMessageId: "cold-prompt" }).accepted).toBe(true);
    await idle();
    expect(calls("message.send").map(call => call.params.sessionId)).toEqual([resumedLive]);
    expect(events.filter(event => event.kind === "turn-error")).toEqual([]);
  });

  it("gets the agent from a fresh list when create revived the runtime but did not answer", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    attachOnlyRevivedAgent();
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [row(resumedLive)]; throw new Error("create reply lost"); }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    const createdAt = mocks.rpc.findIndex(call => call.method === "agent.create");
    const listedAt = mocks.rpc.findIndex((call, index) => index > createdAt && call.method === "session.list");
    expect(listedAt).toBeGreaterThan(createdAt);
    expect(mocks.attach.mock.calls.map(call => call[0])).toEqual([canonical, canonical]);
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });

  it("verifies a fresh-list agent is attached to the selected live session before adopting it", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    let agentIdAtVerification: string | undefined;
    mocks.attach.mockImplementation(async (agentId: string) => {
      if (mocks.attach.mock.calls.length === 1) {
        agentIdAtVerification = bridge.snapshot.sessions.find(row => row.sessionId === canonical)?.agentId;
      }
      return { attach: { agentId, sessionIds: [resumedLive] } };
    });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [row(resumedLive)]; throw new Error("create reply lost"); }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(agentIdAtVerification).toBe("agent_default");
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });

  it("refuses a parent as the fresh-list identity of a child session", async () => {
    const child = "session_child", parent = "conv-parent", parentLive = "session_parent";
    const parentRollout = `/fixture/agenc/projects/project/sessions/${parent}/rollout-001.jsonl`;
    mocks.rows = [{ ...row(child), agentId: parent }];
    await bridge.refresh();
    mocks.readdir.mockImplementation(async (path: string) => path === "/fixture/agenc/projects" ? ["project"]
      : path === `/fixture/agenc/projects/project/sessions/${parent}` ? ["rollout-001.jsonl"] : []);
    mocks.readFile.mockImplementation(async (path: string) => { if (path !== parentRollout) throw new Error("Unexpected fixture read"); return rollout; });
    mocks.stat.mockImplementation(async (path: string) => { if (![cwd, parentRollout].includes(path)) throw new Error("Unexpected stat"); return { dev: 1, ino: path === cwd ? 2 : 3, size: rollout.length }; });
    mocks.resume.mockRejectedValueOnce(missingAgent());
    mocks.attach.mockResolvedValue({ attach: { agentId: parent, sessionIds: [parentLive] } });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [{ ...row(parentLive), agentId: parent }]; throw new Error("create reply lost"); }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(child)).rejects.toThrow("Retry opening the conversation");
    expect(mocks.attach).not.toHaveBeenCalled();
    expect(calls("session.transcript.v2")).toHaveLength(0);
  });

  it("refuses a child row as the fresh-list identity of its parent", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: ["session_child"] } });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") {
        mocks.rows = [{ ...row("session_child"), metadata: { parentThreadId: canonical } }];
        throw new Error("create reply lost");
      }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
    expect(mocks.attach).not.toHaveBeenCalled();
    expect(calls("session.transcript.v2")).toHaveLength(0);
  });

  it("refuses a fresh-list identity from another workspace", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    attachOnlyRevivedAgent();
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [{ ...row(resumedLive), cwd: "/fixture/other-project" }]; throw new Error("create reply lost"); }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
    expect(mocks.attach).not.toHaveBeenCalled();
    expect(calls("session.transcript.v2")).toHaveLength(0);
  });

  it("refuses a listed agent whose attachment omits the selected live session", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: ["session_other"] } });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [row(resumedLive)]; throw new Error("create reply lost"); }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
    expect(mocks.attach).toHaveBeenCalledTimes(1);
    expect(calls("session.transcript.v2")).toHaveLength(0);
  });

  it("refuses two listed agents for the same live session and logs the ambiguity once", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    mocks.resume.mockRejectedValueOnce(missingAgent());
    mocks.attach.mockImplementation(async (agentId: string) => ({ attach: { agentId, sessionIds: [resumedLive] } }));
    serveTranscript();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") {
        mocks.rows = [row(resumedLive), { ...row(resumedLive), agentId: "conv-other-agent" }];
        throw new Error("create reply lost");
      }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    try {
      await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
      await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
      expect(log.mock.calls.filter(call => String(call[0]).includes("ambiguous"))).toHaveLength(1);
      expect(mocks.attach).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it("offers a working retry when a lost create reply has no verifiable agent yet", async () => {
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.refresh();
    let creates = 0;
    mocks.resume.mockImplementation(async (sessionId: string) => {
      if (creates < 2) throw missingAgent();
      return { sessionId };
    });
    attachOnlyRevivedAgent();
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create" && ++creates === 1) throw new Error("create reply lost");
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
    expect(mocks.attach).not.toHaveBeenCalled();
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(creates).toBe(2);
    expect(mocks.attach.mock.calls.map(call => call[0])).toEqual([canonical]);
  });

  it("retries a successful create whose reply was lost without creating a second agent", async () => {
    const stale = { ...row(canonical), agentId: "agent_default" };
    mocks.rows = [stale];
    await bridge.refresh();
    let creates = 0, listsAfterCreate = 0;
    mocks.resume.mockImplementation(async (sessionId: string) => {
      if (listsAfterCreate < 2) throw missingAgent();
      return { sessionId };
    });
    attachOnlyRevivedAgent();
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { creates += 1; throw new Error("create reply lost after runtime revived"); }
      if (method === "session.list" && creates > 0) {
        listsAfterCreate += 1;
        return { sessions: listsAfterCreate === 1 ? [stale] : [row(resumedLive)] };
      }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).rejects.toThrow("Retry opening the conversation");
    expect(creates).toBe(1);
    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(creates).toBe(1);
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });

  it("clears a stale live alias when resume returns the durable id itself", async () => {
    await bridge.createSession(options);
    mocks.resume.mockRejectedValueOnce(missingAgent());
    mocks.attach.mockResolvedValue({ attach: { agentId: canonical, sessionIds: [live, canonical] } });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { mocks.rows = [row(canonical)]; return { agentId: canonical, sessionId: canonical }; }
      if (method === "permission.list") return { permissions: [] };
      return original(method, params);
    });

    await bridge.transcript(canonical);
    expect(bridge.prompt({ sessionId: canonical, content: "Retry", operationId: "alias-retry",
      clientMessageId: "alias-retry" }).accepted).toBe(true);
    await idle();
    expect(calls("message.send").map(call => call.params.sessionId)).toEqual([canonical]);
  });

  it("drops live aliases from a previous daemon instance, so a lost-reply retry and a close reach the revived session", async () => {
    // First daemon instance: the conversation is live as session_original.
    const connectOriginal = mocks.connect.getMockImplementation()!;
    let instance = "instance-before";
    mocks.connect.mockImplementation(async (...args: unknown[]) =>
      ({ ...(await connectOriginal(...(args as [never]))), daemonIdentity: { instanceId: instance, pid: 1 },
        stopAgent: async () => ({}) }));
    await bridge.reconnect();
    await bridge.createSession(options);
    // The daemon restarts: a new instance, where session_original is gone.
    // Core revives the conversation under its durable id, and the create
    // reply is lost.
    instance = "instance-after";
    // The new daemon lists the durable conversation, not live, under Core's
    // placeholder agent.
    mocks.rows = [{ ...row(canonical), agentId: "agent_default" }];
    await bridge.reconnect();
    let creates = 0;
    mocks.resume.mockImplementation(async (sessionId: string) => {
      if (creates === 0) throw missingAgent();
      return { sessionId };
    });
    mocks.attach.mockImplementation(async (agentId: string) => {
      if (agentId !== canonical) throw missingAgent();
      return { attach: { agentId, sessionIds: [canonical], runtimeSettings: { reasoningEffort: "high" } } };
    });
    serveTranscript();
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((method: string, params: JsonObject = {}) => {
      if (method === "agent.create") { creates += 1; mocks.rows = [row(canonical)]; throw new Error("create reply lost after runtime revived"); }
      if (method === "permission.list") {
        if (params.sessionId === live) throw new Error("session not found");
        return { permissions: [] };
      }
      if (method === "session.terminate") return { terminated: true };
      return original(method, params);
    });

    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(creates).toBe(1);
    expect(calls("permission.list").map(call => call.params.sessionId)).not.toContain(live);
    await bridge.terminateSession(canonical);
    expect(calls("session.terminate").map(call => call.params.sessionId)).toEqual([canonical]);
  });

  it("replaces a pre-restart agent id during a daemon restart in the same app lifetime", async () => {
    await bridge.createSession(options);
    mocks.rows = [{ ...row(canonical), agentId: "conv-obsolete" }];
    await bridge.refresh();
    mocks.attach.mockRejectedValueOnce(missingAgent());
    attachOnlyRevivedAgent();
    serveTranscript();

    await expect(bridge.transcript(canonical)).resolves.toMatchObject({ sessionId: canonical });
    expect(mocks.attach.mock.calls.map(call => call[0])).toEqual(["conv-obsolete", canonical]);
    expect(bridge.snapshot.sessions.find(session => session.sessionId === canonical)?.agentId).toBe(canonical);
    expect(calls("session.transcript.v2").map(call => call.params.sessionId)).toEqual([resumedLive]);
  });
});
