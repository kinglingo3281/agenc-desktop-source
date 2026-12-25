// A paid job's model allowance against what Core sets aside for each call
// (0.1.21). Core reserves a call's input and its whole answer ceiling at the
// model's price before it sends anything, and refuses the call when that is
// over the session's cap. A chosen job's first round held less than Core's
// default ceiling asked for (6 cents against 7.79 on DeepSeek Flash, 24 against
// 25.87 on V4 Pro), so Core ended every such job at once, nothing spent, and
// the job program called its spend unknown.
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const core = vi.hoisted(() => ({
  prompt: vi.fn(), settings: [] as string[],
  spawnAgent: vi.fn(async (_params: unknown) => ({ agentId: "worker" })),
}));
vi.mock("../../../vendor/agenc-sdk/index.js", async original => ({
  ...await original<object>(),
  connect: async () => ({
    spawnAgent: async (params: { configPath: string }) => {
      core.settings.push(await readFile(params.configPath, "utf8"));
      return core.spawnAgent(params);
    },
    attachAgent: async () => ({ session: { sessionId: "turn", prompt: core.prompt } }),
    agentLogs: async () => ({}), request: async () => ({}), stopAgent: async () => {}, close: async () => {},
  }),
}));
vi.mock("./room.js", async original => ({
  ...await original<object>(),
  readyRoomHost: async () => ({ kind: "kvm" }), loadRoomAssets: async () => ({}),
  openJobRoom: async () => ({}), closeJobRoom: async () => {},
}));
vi.mock("./coreRecord.js", async original => ({
  ...await original<object>(),
  noteJob: async () => ({ file: "unused", record: {} }), noteAgent: async () => ({}),
  settleEarlierJobs: async () => [], keptInOwnFolder: () => true, settle: async () => true,
}));
vi.mock("./probe.js", () => ({ roomSelfTest: async () => ({ ok: true, ms: 1, checks: [] }) }));
vi.mock("./toolServer.js", () => ({ ROOM_SERVER_NAME: "room", ROOM_TOOL_DISPATCH_NAME: "tool",
  startRoomToolServer: async () => ({ call: async () => ({}), endpoint: "http://localhost", token: "test", close: async () => {}, idle: async () => {}, commandCount: () => 0 }) }));

import { admissionEvent, coreTurnFailureCode, jobSettings, noDeliveryExit, runJob } from "./job.js";
import { plainJobFailure } from "../jobFailure.js";
import { openCoreClaim } from "./coreClaim.js";
import { roomClaim } from "../../../../tests/fixtures/room-agent/claim.js";

/** A session event as the SDK hands it on. */
const sessionEvent = (type: string, payload: object) => ({ type: "session_event", event: { type, payload } });
/** Core's admission of the turn's model call, as Core 0.19.38 says it (measured 12-01). */
const admission = (event: string, more: object = {}) => sessionEvent("execution_admission",
  { sequence: 7, runId: "conv-1", stepId: "model:1", kind: "model_turn", event, model: "deepseek-v4-pro", provider: "deepseek", ...more });
const QUEUED = admission("queued", { sequence: 6 });
const DENIED = admission("denied", { reason: "budget_exceeded", details: { budgetDimension: "cost", allocationKey: "run:conv-1",
  usedCostNanos: 0, heldCostNanos: 0, requestedCostNanos: 258_681_720, maxCostNanos: 240_000_000 } });
const TURN_FAILED = sessionEvent("turn_failed", { turnId: "t1", code: "turn_execution_failed", message: "execution admission deny: budget_exceeded" });
const ERRORED = { finalMessage: "execution admission deny: budget_exceeded", stopReason: "errored", exitCode: 1 };

function turnEnding(result: { finalMessage: string; stopReason: string; exitCode: number }, events: unknown[] = []) {
  core.prompt.mockImplementation(() => ({
    async *[Symbol.asyncIterator]() { for (const event of events) yield event; },
    result: async () => result,
  }));
}

function claimLedger() {
  const finished: boolean[] = [];
  return { finished, claim: { tokens: 1_000_000, calls: 64, payCents: 24, close() {}, begin() {}, observe() {},
    observeCall() {}, observationGap() {}, finish(nothingSent = false) { finished.push(nothingSent); }, serviceCost() {} } };
}

async function job(more: Partial<Parameters<typeof runJob>[0]>) {
  const dir = await mkdtemp(join(tmpdir(), "job-allowance-run-"));
  core.settings.length = 0;
  try {
    return await runJob({ roomDir: dir, agencCommand: "/fake/agenc", assetsDir: dir, seconds: 60, request: "Write one line",
      outboxDir: null, filesPrefix: null, payCents: 24, env: { AGENC_HOME: dir }, log() {},
      model: { provider: "deepseek", model: "deepseek-v4-pro" }, ...more });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("a paid job's model allowance", () => {
  it("gives Core an answer ceiling that fits the allowance, for the job's provider too", async () => {
    turnEnding({ finalMessage: "Welcome to the street!", stopReason: "completed", exitCode: 0 });
    expect(await job({})).toMatchObject({ ok: true, answer: "Welcome to the street!" });
    const settings = core.settings[0]!;
    // 24 cents: half of it at $15 per million answer tokens.
    expect(settings).toContain("max_budget_usd = 0.24\nmax_output_tokens = 8000\n");
    expect(settings).toContain("[providers.deepseek]\napp_tools = false\nmax_output_tokens = 8000\n");
    expect(settings.match(/^\[providers\.deepseek\]$/gm)).toHaveLength(1);
  });

  it("uses a separate retry exit for a proven unsent call with a smaller ceiling", async () => {
    const ledger = claimLedger();
    turnEnding(ERRORED, [QUEUED, DENIED, TURN_FAILED]);
    const outcome = await job({ coreClaim: ledger.claim as never });
    expect(outcome).toEqual({ ok: false, admissionFailure: "retry",
      reason: "The job's model allowance is too small for this model call. No model call was paid for on this attempt." });
    expect(noDeliveryExit(outcome)).toBe(79);
    expect(ledger.finished).toEqual([true]);
  });

  it("keeps a refusal after a call went out apart: something may have been spent", async () => {
    const ledger = claimLedger();
    turnEnding(ERRORED, [admission("queued"), admission("allowed"), admission("dispatched"),
      sessionEvent("session_usage", { runId: "conv-1", totalTokens: 900, modelCalls: 1, costUsd: 0.002, hasUnknownCost: false, heldCostUsd: 0 }),
      admission("denied", { reason: "budget_exceeded", details: { budgetDimension: "cost", usedCostNanos: 2_000_000, heldCostNanos: 0,
        requestedCostNanos: 300_000_000, maxCostNanos: 240_000_000 } }), TURN_FAILED]);
    const outcome = await job({ coreClaim: ledger.claim as never });
    expect(outcome).toEqual({ ok: false, reason: "Core ended the job without finishing it (errored: turn_execution_failed)" });
    expect(noDeliveryExit(outcome)).toBe(1);
    expect(ledger.finished).toEqual([false]);
  });

  it("reads only Core's own admission words", () => {
    expect(admissionEvent(DENIED)).toMatchObject({ event: "denied", runId: "conv-1", stepId: "model:1", denied: {
      reason: "budget_exceeded", dimension: "cost", allocationKey: "run:conv-1",
      requested: 258_681_720, limit: 240_000_000, available: 240_000_000,
    } });
    for (const outcome of ["allowed", "dispatched", "reconciled", "held_unknown", "provider_overrun", "recovered"])
      expect(admissionEvent(admission(outcome))).toMatchObject({ event: "call", outcome });
    expect(admissionEvent(admission("fallback"))).toBeNull();
    expect(admissionEvent(admission("dispatched", { kind: "tool_call" }))).toBeNull();
    expect(admissionEvent(admission("denied", { reason: "Budget Exceeded!" }))).toBeNull();
    expect(admissionEvent({ type: "assistant_text", text: "execution_admission denied" })).toBeNull();
    expect(coreTurnFailureCode(TURN_FAILED)).toBe("turn_execution_failed");
    expect(coreTurnFailureCode(sessionEvent("turn_failed", { code: "Not A Code" }))).toBeNull();
  });
});

const finalUsage = (modelCalls = 1) => sessionEvent("session_usage", {
  runId: "conv-1", totalTokens: modelCalls * 900, modelCalls, costUsd: modelCalls * 0.002, hasUnknownCost: false, heldCostUsd: 0,
});
const turnFailed = (reason: string) => sessionEvent("turn_failed", { turnId: "t1", code: "turn_execution_failed",
  message: `execution admission deny: ${reason}` });

async function ledgerAfter(events: unknown[]) {
  const dir = await mkdtemp(join(tmpdir(), "allowance-review-"));
  const claim = roomClaim(dir, 24, 24, "core");
  const ledger = openCoreClaim(claim, 24, false);
  try {
    turnEnding(ERRORED, events);
    const outcome = await job({ coreClaim: ledger });
    return { exit: noDeliveryExit(outcome), costUsd: JSON.parse(await readFile(claim.round + ".usage", "utf8")).costUsd };
  } finally {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a job at the effort the seller chose", () => {
  const model = { provider: "anthropic", model: "claude-opus-5-6", effort: "max", output: 128_000 } as const;
  const denied = (requestedCostNanos: number, maxCostNanos: number) => admission("denied", { reason: "budget_exceeded", details: {
    budgetDimension: "cost", allocationKey: "run:conv-1", usedCostNanos: 0, heldCostNanos: 0, requestedCostNanos, maxCostNanos } });

  it("hands Core the effort, the model's longest answer and the whole pay", async () => {
    turnEnding({ finalMessage: "Reviewed.", stopReason: "completed", exitCode: 0 });
    expect(await job({ model, payCents: 1500 })).toMatchObject({ ok: true });
    expect(core.settings[0]).toContain('max_budget_usd = 15\nmax_output_tokens = 128000\nreasoning_effort = "max"\n');
    expect(core.settings[0]).toContain("[providers.anthropic]\nmax_output_tokens = 128000\n");
    const asked = core.spawnAgent.mock.lastCall?.[0] as { provider?: string; model?: string; taskTokenBudget?: number };
    expect(asked).toMatchObject({ provider: "anthropic", model: "claude-opus-5-6" });
    // Opus reads 75 million cached tokens for that money.
    expect(asked.taskTokenBudget).toBeGreaterThan(75_000_000);
  });

  it("keeps a job whose pay nobody knows to a million tokens: no money limits it", async () => {
    turnEnding({ finalMessage: "Done.", stopReason: "completed", exitCode: 0 });
    await job({ model, payCents: null });
    expect(core.settings[0]).not.toContain("max_budget_usd");
    expect(core.settings[0]).toContain('reasoning_effort = "max"');
    expect(core.spawnAgent.mock.lastCall?.[0]).toMatchObject({ taskTokenBudget: 1_000_000 });
  });

  it("is not done at all where the pay holds no answer at that effort, and is tried with a shorter one where it does", async () => {
    // Refused at $2.60 for the whole answer. One dollar holds no 65,536 tokens at $20 for a million, two dollars do.
    for (const [dollars, exit, next] of [[1, 80, undefined], [2, 79, 65_536]] as const) {
      const ledger = claimLedger(), told: unknown[] = [];
      ledger.claim.finish = (...args: unknown[]) => { told.push(args); };
      turnEnding(ERRORED, [QUEUED, denied(2_600_000_000, dollars * 1_000_000_000), TURN_FAILED]);
      expect(noDeliveryExit(await job({ model, payCents: dollars * 100, coreClaim: ledger.claim as never }))).toBe(exit);
      expect(told).toEqual([[true, next]]);
    }
  });

  it("never runs at the person's Fast, unless it is the person's own job", async () => {
    for (const [requestSource, none] of [[undefined, true], ["external", true], ["own", false]] as const) {
      turnEnding({ finalMessage: "Done.", stopReason: "completed", exitCode: 0 });
      await job({ model, ...(requestSource && { requestSource }) });
      expect(core.settings[0]!.includes('\nservice_tier = "default"\n'), requestSource).toBe(none);
    }
  });

  it("leaves a private job at the effort its room had: its buyer approved another model", async () => {
    turnEnding({ finalMessage: "Welcome!", stopReason: "completed", exitCode: 0 });
    await job({ model, processing: { provider: "deepseek", model: "deepseek-v4-pro" }, hooks: {
      privateInput: { image: new Uint8Array(), expected: { room: "room", manifest: "manifest", version: 1 }, acknowledge: async () => {} },
      conversation: { roomTurnState: async () => "ready", send: async () => {} }, delivery: async () => ({ files: [] }),
    } });
    expect(core.settings[0]).not.toContain("reasoning_effort");
  });
});

describe("review requirements on real claim receipts", () => {
  it("uses a retryable exit for a proven first-call refusal", async () => {
    expect(await ledgerAfter([QUEUED, DENIED, TURN_FAILED])).toEqual({ exit: 79, costUsd: 0 });
  });

  it.each([
    [{ reason: "unpriced_under_hard_cap" }, 1],
    [{ reason: "budget_exceeded", details: { budgetDimension: "tokens", allocationKey: "run:conv-1",
      usedTokens: 0, heldTokens: 0, requestedTokens: 10_000, maxTokens: 6_000 } }, 79],
  ] as const)("records zero usage for a first-call refusal without cost counters (%j)", async (details, exit) => {
    expect(await ledgerAfter([QUEUED, admission("denied", details), turnFailed(details.reason)])).toEqual({ exit, costUsd: 0 });
  });

  it.each([
    [[], null],
    [[finalUsage()], null],
    [[finalUsage(2)], 0.004],
    [[{ type: "gap" }, finalUsage(2)], null],
  ] as const)("requires usage covering every dispatched call (%j)", async (afterSecond, costUsd) => {
    const first = { sequence: 10, stepId: "model:1" };
    const next = { sequence: 20, stepId: "model:2" };
    expect(await ledgerAfter([
      admission("allowed", first), admission("dispatched", first), admission("reconciled", first),
      finalUsage(), admission("allowed", next), admission("dispatched", next), ...afterSecond, TURN_FAILED,
    ])).toEqual({ exit: 1, costUsd });
  });

  it.each([
    [DENIED],
    [admission("queued", { sequence: 6, runId: "other-run" }), DENIED],
    [QUEUED, { type: "gap" }, DENIED],
  ])("closes the receipt when the no-dispatch evidence is incomplete", async (...events) => {
    expect(await ledgerAfter([...events, TURN_FAILED])).toEqual({ exit: 1, costUsd: null });
  });

  it("reopens the same numbered round with a lower ceiling, then gives up only after Core also refuses the minimum", async () => {
    const dir = await mkdtemp(join(tmpdir(), "allowance-resume-"));
    const claim = roomClaim(dir, 24, 24, "core");
    const round = claim.round;
    try {
      turnEnding(ERRORED, [QUEUED, DENIED, TURN_FAILED]);
      let receipt = claim.receipt;
      const caps: number[] = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          receipt = join(receipt, "..", `0f3c2a1e-6b7d-4c5e-9f8a-1b2c3d4e5f6${attempt}.receipt`);
          await writeFile(receipt.replace(/\.receipt$/, ".reserve"), "24");
        }
        const ledger = openCoreClaim({ ...claim, receipt }, 24, attempt > 0);
        try {
          const outcome = await job({ coreClaim: ledger });
          expect(noDeliveryExit(outcome)).toBe(attempt < 2 ? 79 : 80);
          caps.push(Number(core.settings[0]?.match(/^max_output_tokens = (\d+)$/m)?.[1]));
          expect(JSON.parse(await readFile(round + ".usage", "utf8"))).toMatchObject({ reservedCents: 24, costUsd: 0 });
        } finally { ledger.close(); }
      }
      expect(caps).toEqual([8000, 3711, 128]);
      expect(await readFile(round, "utf8")).toBe("24");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("puts the ceiling over an existing capitalized private provider's ceiling and keeps its selection", async () => {
    turnEnding({ finalMessage: "Welcome!", stopReason: "completed", exitCode: 0 });
    await job({
      processing: { provider: "DeepSeek", model: "deepseek-v4-pro" },
      hooks: {
        privateInput: { image: new Uint8Array(), expected: { room: "room", manifest: "manifest", version: 1 }, acknowledge: async () => {} },
        conversation: { roomTurnState: async () => "ready", send: async () => {} },
        delivery: async () => ({ files: [] }),
      },
    });
    const text = core.settings[0]!;
    const existing = "[providers.deepseek]\nmax_output_tokens = 64000";
    const merged = [existing, text].flatMap(settings => settings.match(/\[providers\.deepseek\]\n(?:app_tools = false\n)?max_output_tokens = (\d+)/)?.[1] ?? []);
    expect(merged).toEqual(["64000", "8000"]);
    expect(core.spawnAgent).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "DeepSeek", model: "deepseek-v4-pro" }));
  });
});

it("lets six cents buy a short answer at Core's quoted price", () => {
  const settings = jobSettings({ pictures: 0, search: false }, { roomEndpoint: "http://localhost", folder: "/tmp/test-room",
    payCents: 6, provider: "deepseek" });
  const ceiling = Number(settings.match(/^max_output_tokens = (\d+)$/m)?.[1]);
  expect(0.01 + ceiling * 15 / 1_000_000).toBeLessThan(0.06);
});

it.each([
  ["day:2026-12-02", "daily"],
  ["month:2026-12", "monthly"],
])("distinguishes a Core %s cap from the job allowance and describes model spend", async (key, period) => {
  turnEnding(ERRORED, [QUEUED, admission("denied", { reason: "budget_exceeded", details: {
    budgetDimension: "cost", allocationKey: `period:agent:local:${key}`, usedCostNanos: 0, heldCostNanos: 0,
    requestedCostNanos: 120_000_000, maxCostNanos: 100_000_000,
  } }), TURN_FAILED]);
  const outcome = await job({});
  expect(outcome).toEqual({ ok: false, reason: `The AI model reached its ${period} spending limit. No model call was paid for on this attempt.` });
  expect(plainJobFailure([outcome.ok ? "" : outcome.reason])).toBe(
    `The AI model reached its ${period} spending limit. No model call was paid for on this attempt.`);
});
