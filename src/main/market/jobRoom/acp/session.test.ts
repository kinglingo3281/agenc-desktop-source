import { describe, expect, it } from "vitest";
import { roomAcpSession } from "./session.js";

function prompted() {
  const session = roomAcpSession(
    "grok",
    "Write a greeting.",
    () => 20,
    () => false,
  );
  expect(session.start().send).toMatchObject({
    method: "initialize",
    params: { protocolVersion: 1, clientCapabilities: {} },
  });
  expect(session.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }).send).toMatchObject({
    method: "session/new",
    params: { cwd: "/work", mcpServers: [] },
  });
  expect(session.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "paid" } }).send).toMatchObject({
    method: "session/prompt",
    params: { sessionId: "paid" },
  });
  return session;
}

describe("host ACP client in the job room", () => {
  it("delivers only text from this session and a completed turn", () => {
    const session = prompted();
    session.receive({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "paid",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello!" } },
      },
    });
    expect(session.answer()).toBeNull();
    expect(session.receive({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })).toEqual({
      done: true,
    });
    expect(session.answer()).toBe("Hello!");
  });
  it.each(["fs/read_text_file", "terminal/create", "authenticate", "_custom"])("rejects %s", (method) => {
    expect(prompted().receive({ jsonrpc: "2.0", id: 0, method, params: {} }).send).toMatchObject({
      id: 0,
      error: { code: -32601 },
    });
  });
  it("refuses permission without a matching tool issued by the proxy", () => {
    const params = {
      sessionId: "paid",
      toolCall: { kind: "execute", toolCallId: "x", rawInput: { command: "pwd" } },
      options: [{ optionId: "once", kind: "allow_once" }],
    };
    expect(
      prompted().receive({ jsonrpc: "2.0", id: 8, method: "session/request_permission", params }).send,
    ).toMatchObject({ result: { outcome: { outcome: "cancelled" } } });
  });
  it("delivers after many steps, however much the model said on the way", () => {
    const s = roomAcpSession("grok", "Review the code.", () => 7_200, () => true);
    s.start();
    s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    s.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "paid" } });
    const say = (text: string) => s.receive({ jsonrpc: "2.0", method: "session/update",
      params: { sessionId: "paid", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    // 300 commands, and about 1 KB said before each of them.
    for (let step = 0; step < 300; step++) {
      say("Next I look at this file. ".repeat(40));
      expect(s.receive({ jsonrpc: "2.0", id: step, method: "session/request_permission", params: {
        sessionId: "paid", options: [{ kind: "allow_once", optionId: "once" }],
        toolCall: { kind: "execute", toolCallId: "call", _meta: { "x.ai/tool": { version: 1, name: "run_terminal_command" } }, rawInput: { command: "ls", variant: "Bash", is_background: false } },
      } }).send).toMatchObject({ result: { outcome: { outcome: "selected" } } });
    }
    say("The review.");
    expect(s.receive({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })).toEqual({ done: true });
    expect(s.answer()).toBe("The review.");
  });
  it("refuses an answer that is longer than a delivery", () => {
    const s = prompted(), say = () => s.receive({ jsonrpc: "2.0", method: "session/update",
      params: { sessionId: "paid", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x".repeat(200 * 1024) } } } });
    say();
    expect(say).toThrow("The room agent returned an invalid ACP message.");
  });
  it("refuses a different version and partial completion", () => {
    const s = roomAcpSession(
      "opencode",
      "A",
      () => 5,
      () => false,
    );
    s.start();
    expect(() => s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 2 } })).toThrow();
    expect(() =>
      prompted().receive({ jsonrpc: "2.0", id: 3, result: { stopReason: "max_tokens" } }),
    ).toThrow();
  });
});

it("grants one foreground command for the active session only", () => {
  let active = true;
  const s = roomAcpSession(
    "opencode",
    "/danger from buyer",
    () => 10,
    (id, command) => {
      if (!active || id !== "a" || command !== "pwd") return false;
      active = false;
      return true;
    },
  );
  s.start();
  s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
  const prompt = s.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }).send!;
  expect(JSON.stringify(prompt.params)).toContain("Complete this paid job");
  const tool = { kind: "execute", toolCallId: "a", rawInput: { command: "pwd" } };
  const opts = [
    { kind: "allow_once", optionId: "once" },
    { kind: "reject_once", optionId: "deny" },
  ];
  const ask = (sessionId: string, toolCall: object, options: object[]) =>
    s.receive({
      jsonrpc: "2.0",
      method: "session/request_permission",
      id: "p",
      params: { sessionId, toolCall, options },
    }).send;
  const denied = { result: { outcome: { outcome: "cancelled" } } };
  expect(ask("other", tool, opts)).toMatchObject(denied);
  expect(ask("s", { ...tool, kind: "read" }, opts)).toMatchObject(denied);
  expect(ask("s", { ...tool, rawInput: { command: "pwd", run_in_background: true } }, opts)).toMatchObject(
    denied,
  );
  expect(ask("s", tool, [opts[0]!, opts[0]!])).toMatchObject(denied);
  expect(ask("s", tool, [{ kind: "allow_always", optionId: "yes" }])).toMatchObject(denied);
  expect(ask("s", tool, opts)).toMatchObject({
    result: { outcome: { outcome: "selected", optionId: "once" } },
  });
  expect(ask("s", tool, opts)).toMatchObject(denied);
  expect(s.commands()).toBe(1);
});
