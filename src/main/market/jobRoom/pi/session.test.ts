import { describe, expect, it, vi } from "vitest";
import { roomPiSession } from "./session.js";

const state = {
  type: "response",
  command: "get_state",
  id: "state",
  success: true,
  data: {
    model: { provider: "room", id: "paid" },
    isStreaming: false,
    messageCount: 0,
    pendingMessageCount: 0,
  },
};
const ack = {
  type: "response",
  id: "job",
  command: "prompt",
  success: true,
  data: { disposition: "started" },
};
const text = {
  type: "message_end",
  message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Local answer." }] },
};
const end = { type: "agent_end", willRetry: false };
const settled = { type: "agent_settled", aborted: false };
const id = "call_" + "a".repeat(32);
function start(take = vi.fn(() => true), left = () => 40) {
  const s = roomPiSession("/login", left, take);
  expect(s.canInfer()).toBe(false);
  expect(s.start().send?.type).toBe("get_state");
  expect(s.receive(state).send?.message).toMatch(/^Complete this paid job[\s\S]+\/login$/);
  return s;
}
describe("Pi paid RPC", () => {
  it("delivers a settled answer after the correlated acknowledgement and final run", () => {
    const s = start();
    for (const msg of [ack, text, end]) {
      s.receive(msg);
      expect(s.answer()).toBeNull();
    }
    expect(s.receive(settled)).toEqual({ done: true });
    expect(s.answer()).toBe("Local answer.");
    expect(s.canInfer()).toBe(false);
  });
  it.each([
    [ack, settled],
    [text, end, settled],
    [ack, text, settled],
    [ack, text, end, { ...settled, aborted: true }],
    [ack, text, { ...end, willRetry: true }, settled],
    [{ ...ack, id: "wrong" }],
    [{ ...ack, success: false }],
    [{ ...ack, data: { disposition: "handled" } }],
    [ack, { type: "auto_retry_start" }],
    [ack, { type: "message_end", message: { role: "assistant", stopReason: "error" } }],
  ] as const)("aborts an incomplete or unrelated turn %#", (...messages) => {
    const s = start();
    let last;
    for (const m of messages) last = s.receive(m);
    expect(last?.stop).toBe(true);
    expect(s.answer()).toBeNull();
  });
  it("fails closed on a restored session, another model or an elapsed claim", () => {
    for (const data of [
      { ...state.data, messageCount: 1 },
      { ...state.data, sessionFile: "/work/session" },
      { ...state.data, model: { provider: "outside", id: "paid" } },
    ]) {
      const s = roomPiSession(
        "job",
        () => 1,
        () => true,
      );
      s.start();
      expect(s.receive({ ...state, data }).stop).toBe(true);
    }
    let left = 10;
    const s = start(
      vi.fn(() => true),
      () => left,
    );
    s.receive(ack);
    s.receive(text);
    s.receive(end);
    left = 0;
    expect(s.receive(settled).stop).toBe(true);
  });
  it("matches a single native confirmation to the exact authorized call", () => {
    const take = vi.fn(() => true);
    const s = start(take);
    s.receive(ack);
    const command = "printf hello";
    s.receive({ type: "tool_execution_start", toolName: "room_bash", toolCallId: id, args: { command } });
    expect(s.canInfer()).toBe(false);
    const ask = {
      type: "extension_ui_request",
      id: "question",
      method: "confirm",
      title: "Run this job room command",
      message: JSON.stringify({ toolCallId: id, command }),
    };
    for (const change of [
      { title: "Sign in" },
      { message: "{}" },
      { message: JSON.stringify({ toolCallId: id, command: "pwd" }) },
    ])
      expect(s.receive({ ...ask, ...change }).send?.confirmed).toBe(false);
    expect(s.receive(ask).send).toEqual({ type: "extension_ui_response", id: "question", confirmed: true });
    expect(s.receive(ask).send?.confirmed).toBe(false);
    expect(take).toHaveBeenCalledExactlyOnceWith(id, command, expect.any(Number));
    expect(s.commands()).toBe(1);
    s.receive({ type: "tool_execution_end", toolCallId: id, toolName: "room_bash", isError: false });
    expect(s.canInfer()).toBe(true);
  });
  it("goes on after a command that ended with an error", () => {
    const s = start(vi.fn(() => true));
    s.receive(ack);
    s.receive({ type: "tool_execution_start", toolName: "room_bash", toolCallId: id, args: { command: "grep x /work/brief.md" } });
    s.receive({ type: "extension_ui_request", id: "ask", method: "confirm", title: "Run this job room command", message: JSON.stringify({ toolCallId: id, command: "grep x /work/brief.md" }) });
    const end = { type: "tool_execution_end", toolName: "room_bash", toolCallId: id };
    expect(s.receive({ ...end, isError: true }).stop).toBeUndefined();
    expect(s.canInfer()).toBe(true);
    // An end that says nothing about it is no end that Pi sends.
    expect(s.receive(end).stop).toBe(true);
  });
  it("declines a native tool without a matching model ticket", () => {
    const s = start(vi.fn(() => false));
    s.receive(ack);
    s.receive({
      type: "tool_execution_start",
      toolName: "room_bash",
      toolCallId: id,
      args: { command: "pwd" },
    });
    expect(
      s.receive({
        type: "extension_ui_request",
        id: "ask",
        method: "confirm",
        title: "Run this job room command",
        message: JSON.stringify({ toolCallId: id, command: "pwd" }),
      }).send?.confirmed,
    ).toBe(false);
    expect(
      s.receive({ type: "tool_execution_end", toolName: "room_bash", toolCallId: id, isError: false }).stop,
    ).toBe(true);
  });
});
