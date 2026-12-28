import { describe, expect, it } from "vitest";
import { earlierRowsFrom } from "./earlierRows.js";

const validRows = [
  {
    kind: "user",
    id: "user-1",
    text: "Compare the synthetic before and after rows.",
    imageAttachments: ["/tmp/agenc-test/before.png"],
    textAttachments: ["/tmp/agenc-test/notes.txt"],
    delivery: "committed",
    operationId: "operation-1",
  },
  {
    kind: "assistant",
    id: "assistant-1",
    text: "The synthetic comparison is ready.",
    messageId: "message-1",
    turnId: "turn-1",
    goalApply: { runId: "run-1", cwd: "/tmp/agenc-test/project", commit: "abc123" },
  },
  {
    kind: "tool",
    id: "tool-1",
    turnId: "turn-1",
    operationId: "operation-1",
    requestId: "request-1",
    toolName: "read",
    input: { path: "notes.txt" },
    state: "done",
    settled: true,
    acceptedAnswer: true,
    exitCode: 0,
    output: "synthetic notes",
    pictures: ["/tmp/agenc-test/chart.png"],
    displayAttachments: [{
      id: "attachment-1",
      digest: "sha256:synthetic",
      kind: "chart",
      title: "Synthetic chart",
      mimeType: "image/png",
      size: 128,
    }],
    completionEventId: "event-1",
    isError: false,
    actionName: "Read notes",
    agent: {
      threadId: "agent-thread-1",
      status: "done",
      toolUses: 2,
      tokens: 640,
      nickname: "scout",
      roleName: "Reviewer",
      prompt: "Inspect synthetic output",
      provider: "synthetic",
      model: "test-model",
      terminalReason: "completed",
      result: "done",
      startedAt: 10,
      finishedAt: 20,
    },
  },
  {
    kind: "tool",
    id: "tool-2",
    requestId: "request-2",
    toolName: "write",
    state: "done",
    approvalDenied: true,
    approvalDeniedStage: "before_execution",
    actionName: "Write notes",
  },
  { kind: "media", id: "media-1", origin: "made", paths: ["/tmp/agenc-test/result.png"] },
  { kind: "status", id: "status-1", text: "Synthetic compaction finished" },
  {
    kind: "error",
    id: "error-1",
    turnId: "turn-0",
    operationId: "operation-0",
    text: "The synthetic daemon shut down.",
    abortReason: "daemon_shutdown",
    continued: true,
    failureCode: "transport",
  },
  {
    kind: "error",
    id: "error-2",
    text: "The synthetic transport ended.",
    transportInterrupted: true,
  },
  {
    kind: "turn-result",
    id: "turn-result-1",
    turnId: "turn-1",
    operationId: "operation-1",
    ok: true,
    text: "Completed",
    failureDetailShown: false,
    stopReason: "completed",
    usage: {
      inputTokens: 12,
      outputTokens: 8,
      totalTokens: 20,
      costUsd: 0.01,
      costKnown: true,
      costEstimated: false,
      planCalls: 0,
    },
    durationMs: 1_200,
    timeline: {
      usage: { mark: "reported", input: 12, output: 8, cached: 0, reasoning: 0, total: 20, costUsd: 0.01 },
      durationMs: 1_200,
      context: { promptTokens: 12, totalTokens: 20, cachedInputTokens: 0, cacheCreationInputTokens: 0 },
    },
  },
] as const;

describe("earlierRowsFrom", () => {
  it("restores every row of a known valid fixture", () => {
    const restored = earlierRowsFrom(validRows);

    expect(restored).toHaveLength(validRows.length);
    expect(restored).toEqual(validRows);
  });

  it("restores an empty array as empty rather than damaged", () => {
    expect(earlierRowsFrom([])).toEqual([]);
  });

  it("rejects non-array input", () => {
    const inputs: readonly unknown[] = [
      undefined,
      null,
      {},
      "synthetic rows",
      7,
      { 0: validRows[0], length: 1 },
    ];

    for (const input of inputs) expect(earlierRowsFrom(input)).toBeNull();
  });

  it("returns null rather than a partial restore when one row among valid rows is damaged", () => {
    const rows = [
      validRows[0],
      { ...validRows[1], text: 42 },
      validRows[2],
    ];

    expect(earlierRowsFrom(rows)).toBeNull();
  });
});
