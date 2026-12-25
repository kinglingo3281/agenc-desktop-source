import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, vi } from "vitest";
import { createDesktopToolServer, desktopToolInstructions } from "./desktopTools.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { TerminalHost } from "./terminal.js";

it("instructs user-run blocks and redacts terminal reads and runs for the model", async () => {
  const instructions = desktopToolInstructions("/bin/zsh", "darwin");
  expect(instructions).toContain("one command per fenced block, tagged zsh or bash, with no $ prompt");
  expect(instructions).toContain("printf 'Paste your key: '; read -rs NAME; echo");
  expect(instructions).toContain('not read -p or read "VAR?prompt"');
  expect(instructions).toContain("terminal_list and terminal_read");
  expect(desktopToolInstructions("/usr/bin/fish", "linux")).toContain("one command per fenced block, tagged bash, with no $ prompt");
  expect(desktopToolInstructions(undefined, "win32")).toContain("Desktop tools (browser, terminal, windows) are unavailable on Windows.");
  vi.stubEnv("SHELL", "/bin/zsh");
  const raw = "Bearer abc.def.ghi sk-ant-1234567890abcdefghijkl";
  const terminal = { readOwned: vi.fn((_owner: unknown, _id: string, options?: { maxChars?: number }) =>
    ({ id: "tab", text: options?.maxChars === 1 ? "f" : raw, state: "idle" })),
    runOwned: vi.fn(async () => ({ id: "tab", text: raw, state: "idle", commandExitCode: 0 })) };
  const server = createDesktopToolServer({} as BrowserPane, terminal as unknown as TerminalHost, {} as DesktopControl,
    { sessionId: "session-a", windowId: 1, cwd: "/work" });
  const client = new Client({ name: "run-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport); await client.connect(clientTransport);
    expect(client.getInstructions()).toContain("tagged zsh or bash");
    for (const name of ["terminal_read", "terminal_run"]) {
      const result = await client.callTool({ name, arguments: { terminalId: "tab", ...(name === "terminal_run" ? { command: "print" } : {}) } });
      const value = JSON.parse((result.content as { type: string; text: string }[])[0]!.text);
      expect(value.text).toBe("Bearer [redacted] [redacted]");
    }
    const fragment = await client.callTool({ name: "terminal_read", arguments: { terminalId: "tab", maxChars: 1 } });
    expect(JSON.parse((fragment.content as { type: string; text: string }[])[0]!.text).text).toBe("[redacted]");
    expect(terminal.readOwned.mock.results[0]!.value.text).toBe(raw);
  } finally { await client.close(); await server.close(); vi.unstubAllEnvs(); }
});

it("redacts structured, controlled and split secrets in actual MCP results", async () => {
  let raw = "";
  let retainedStart = 0;
  const terminal = {
    readOwned: vi.fn((_owner: unknown, _id: string, options?: { cursor?: number; maxChars?: number }) => ({
      id: "tab", text: raw.slice(options?.cursor ?? 0), state: "running",
      cursor: raw.length, startCursor: options?.maxChars === 200_000 ? retainedStart : options?.cursor ?? retainedStart,
      truncated: retainedStart > 0,
    })),
    runOwned: vi.fn(async () => ({ id: "tab", text: raw, state: "idle", commandExitCode: 0 })),
  };
  const server = createDesktopToolServer({} as BrowserPane, terminal as unknown as TerminalHost, {} as DesktopControl,
    { sessionId: "session-a", windowId: 1, cwd: "/work" });
  const client = new Client({ name: "redaction-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const call = async (name: "terminal_read" | "terminal_run", cursor?: number): Promise<string> => {
    const result = await client.callTool({ name, arguments: { terminalId: "tab",
      ...(cursor === undefined ? {} : { cursor }), ...(name === "terminal_run" ? { command: "print" } : {}) } });
    return JSON.parse((result.content as { type: string; text: string }[])[0]!.text).text as string;
  };
  try {
    await server.connect(serverTransport); await client.connect(clientTransport);
    const cases = [
      ['{"OPENAI_API_KEY":"plainsecret"}\n', "plainsecret"],
      ['{"service_token":"plainsecret"}\n', "plainsecret"],
      ["$env:OPENAI_API_KEY='plainsecret'\n", "plainsecret"],
      ["Set-Item env:MY_TOKEN 'plainsecret'\n", "plainsecret"],
      ["MY_SECRET=plainsecret\n", "plainsecret"],
      ["DB_PASSWORD=plainsecret\n", "plainsecret"],
      ["PASSWORD=wrong\rPASSWORD=plainsecret\n", "plainsecret"],
      ["PASSWORD=plainsecret\r\x1b[2Kok\n", "plainsecret"],
      ['{"token":"plainsecret"}\n', "plainsecret"],
      ['{"apiKey":"plainsecret"}\n', "plainsecret"],
      ...["api_key", "accessToken", "refreshToken", "clientSecret", "secret", "password", "passwd",
        "privateKey", "authorization", "bearer", "service_token", "service_key", "service_secret",
        "service_password", "APIKEY"].map(name => [`{"${name}":"plainsecret"}\n`, "plainsecret"] as const),
      ["\x1b]0;title\x07\x1b[32mPASSWORD=plainsecret\x1b[0m\n", "plainsecret"],
      ["PASSWORD=wrong\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\b\bPASSWORD=plainsecret\n", "plainsecret"],
      ["Bearer abc.def.ghi\n", "abc.def.ghi"],
      ["sk-ant-1234567890abcdefghijkl\n", "sk-ant-1234567890abcdefghijkl"],
      ["AKIA1234567890ABCDEF\n", "AKIA1234567890ABCDEF"],
      ["-----BEGIN PRIVATE KEY-----\nplainsecret\n-----END PRIVATE KEY-----\n", "plainsecret"],
    ] as const;
    for (const [sample, secret] of cases) {
      raw = sample;
      for (const name of ["terminal_read", "terminal_run"] as const) {
        const output = await call(name);
        expect(output, `${name}: ${sample}`).not.toContain(secret);
        if (sample.includes("\x1b[2K")) expect(output).toBe("ok\n");
        else expect(output).toContain("[redacted");
      }
    }
    raw = "OPENAI_API_KEY=pla";
    const first = await call("terminal_read", 0);
    expect(first).not.toContain("pla");
    const cursor = raw.length;
    raw += "insecret\n";
    const second = await call("terminal_read", cursor);
    expect(second).not.toContain("insecret");
    expect(second).toContain("[redacted]");
    raw = "SSWORD=plainsecret\n";
    retainedStart = 100;
    for (const name of ["terminal_read", "terminal_run"] as const)
      expect(await call(name)).toBe("[redacted]\n");
  } finally { await client.close(); await server.close(); }
});
