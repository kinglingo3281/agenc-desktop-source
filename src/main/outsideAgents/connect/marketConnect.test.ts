/**
 * "Connect your agent": the command builders, the connection store, and the
 * bridge in external mode end to end at node level (Desktop's tool server, a
 * stub wallet, the bridge started the way the agent's own app starts it, and an
 * MCP client over stdio).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserMcpServer, type MarketOnlyBindingHandle } from "../../browserMcp.js";
import type { WalletClient } from "../../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../../browserPane.js";
import type { DesktopControl } from "../../desktopControl.js";
import type { TerminalHost } from "../../terminal.js";
import { CONNECT_AGENT_IDS, CONNECT_AGENTS, type ConnectAgentDetection, type ConnectAgentId } from "./agentRegistry.js";
import { isRetiredAgent } from "../../../shared/outsideAgents.js";
import {
  cliCommandEnv, commandFailure, connectCommand, connectSentence, disconnectCommand, disconnectSentence, externalBridgeCommand,
} from "./connectCommands.js";
import { MarketConnections, NOT_CONNECTED_MESSAGE, RECONNECT_MESSAGE, RECONNECT_REASON, type RunCommand } from "./marketConnections.js";

const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const NODE_BRIDGE = { command: "/opt/AgenC/agenc", args: ["/opt/AgenC/resources/outside-agents/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB_SERVICE = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Lighthouse Poems", summary: "A stub service.",
  description: "A stub service.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One poem"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};

describe("connect and disconnect commands", () => {
  it("adds the bridge with each CLI's own documented command, for the user", () => {
    const bridge = externalBridgeCommand(NODE_BRIDGE, "claude-code", "/home/p/.config/AgenC");
    expect(bridge.args).toEqual([NODE_BRIDGE.args[0], "--agent", "claude-code", "--desktop-data", "/home/p/.config/AgenC"]);
    expect(connectCommand("claude-code", "/usr/bin/claude", bridge)).toEqual({ file: "/usr/bin/claude", args: [
      "mcp", "add", "--scope", "user", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--",
      "/opt/AgenC/agenc", NODE_BRIDGE.args[0], "--agent", "claude-code", "--desktop-data", "/home/p/.config/AgenC"] });
    const codex = externalBridgeCommand(NODE_BRIDGE, "codex", "/home/p/.config/AgenC");
    expect(connectCommand("codex", "/usr/bin/codex", codex)).toEqual({ file: "/usr/bin/codex", args: [
      "mcp", "add", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--",
      "/opt/AgenC/agenc", NODE_BRIDGE.args[0], "--agent", "codex", "--desktop-data", "/home/p/.config/AgenC"] });
  });

  it("removes it with their own mcp remove", () => {
    expect(disconnectCommand("claude-code", "/usr/bin/claude")!.args).toEqual(["mcp", "remove", "--scope", "user", "agenc_market"]);
    expect(disconnectCommand("codex", "/usr/bin/codex")!.args).toEqual(["mcp", "remove", "agenc_market"]);
  });

  it("says in one plain sentence what changes", () => {
    expect(connectSentence("claude-code")).toBe("Adds AgenC Market to Claude Code's tools for your user.");
    expect(connectSentence("codex")).toBe("Adds AgenC Market to Codex's tools for your user.");
    expect(disconnectSentence("codex")).toBe("Removes AgenC Market from Codex's tools and closes its access.");
    for (const text of [connectSentence("codex"), disconnectSentence("claude-code")]) expect(text).not.toMatch(/—|escrow|lamport|transaction/i);
  });

  it("refuses an environment value that could smuggle a line", () => {
    expect(() => connectCommand("codex", "/usr/bin/codex", { ...NODE_BRIDGE, env: { A: "x\ny" } })).toThrow();
    expect(() => connectCommand("codex", "/usr/bin/codex", { ...NODE_BRIDGE, env: { "a b": "x" } })).toThrow();
  });

  it("runs the CLI without AgenC's and Electron's own variables, keeping its config home", () => {
    const env = cliCommandEnv({ PATH: "/bin", HOME: "/h", CODEX_HOME: "/t/codex", CLAUDE_CONFIG_DIR: "/t/claude",
      AGENC_MARKET_RPC_URL: "https://x?api-key=1", ELECTRON_RUN_AS_NODE: "1", VITE_X: "1" });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", CODEX_HOME: "/t/codex", CLAUDE_CONFIG_DIR: "/t/claude" });
  });

  it("shows the CLI's own last words on failure, without its warnings", () => {
    expect(commandFailure("Codex", "Error: server exists\nWARNING: aliases\n")).toBe("Codex said: Error: server exists");
    expect(commandFailure("Codex", "\n")).toBe("Codex did not take the change.");
  });
});

// ---------------------------------------------------------------- store + bridge

import { MarketCallBook } from "../../market/marketCalls.js";
import { PortableOffers } from "../../market/portableOffer.js";
import type { MarketOffersApi } from "../../market/marketOffers.js";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const detectAll = async (id: ConnectAgentId): Promise<ConnectAgentDetection> =>
  ({ id, installed: true, path: `/usr/bin/${CONNECT_AGENTS[id].binaries[0]}`, version: "9.9.9" });

async function desktop(options: { pair?: ConstructorParameters<typeof MarketConnections>[0]["pair"]; userData?: string; installed?: boolean; run?: RunCommand } = {}) {
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), "agenc-connect-"));
  if (options.userData === undefined) cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  const walletCalls: Array<[string, string, unknown]> = [];
  /** Each wallet connection asked for, with the place it is noted as used from (none: only making the agent's line). */
  const places: Array<[ConnectAgentId, string | null]> = [];
  const agentConnection = (agent: ConnectAgentId, place?: "app") => async () => {
    places.push([agent, place ?? null]);
    const agentId = `agent_${agent}`;
    const client = { role: "agent", agentId, close: () => {},
      call: async (method: string, params: unknown) => {
        walletCalls.push([agentId, method, params]);
        return { services: [STUB_SERVICE], total: 1, networkFee: usd(1) };
      } } as unknown as WalletClient;
    return { client, agentId };
  };
  const commands: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  const handles: MarketOnlyBindingHandle[] = [];
  const connections = new MarketConnections({
    userDataPath: userData,
    ...(options.pair && { pair: options.pair, revokePaired: vi.fn() }),
    detect: async id => options.installed === false ? { ...(await detectAll(id)), installed: false, path: null } : detectAll(id),
    bridge: () => NODE_BRIDGE,
    baseEnv: () => ({ PATH: "/bin", AGENC_SECRET_THING: "no" }),
    marketOnlyBinding: opts => { const handle = server.marketOnlyBinding(opts); handles.push(handle); return handle; },
    agentConnection,
    run: options.run ?? (async (command, env) => { commands.push({ ...command, env }); return { ok: true, output: "" }; }),
  });
  server.setMarketConnect(connections);
  server.onSocket(path => { if (path === null) connections.unpublishSocket(); else connections.publishSocket(path); });
  await server.start();
  cleanup.push(() => server.stop());
  return { server, connections, userData, walletCalls, commands, handles, places };
}

async function bridgeClient(agent: string, userData: string) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [BRIDGE, "--agent", agent, "--desktop-data", userData,
      "--credential", existsSync(join(userData,"market-connect","agents.json")) ?
        join(userData,"market-installations",(JSON.parse(readFileSync(join(userData,"market-connect","agents.json"),"utf8")).agents[agent]?.installation ?? "missing") + ".json") : "missing"],
    env: { PATH: process.env.PATH ?? "" }, stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const client = new Client({ name: "agents-own-app", version: "1.0.0" });
  await client.connect(transport);
  cleanup.push(() => client.close().catch(() => {}));
  return { client, transport, stderr: () => stderr };
}

const textOf = (result: unknown): string =>
  ((result as { content?: Array<{ text?: string }> }).content ?? []).map(entry => entry.text ?? "").join("");

describe("connection store", () => {
  it("registers an installed client read-only and keeps its one-use code out of the CLI", async () => {
    const { pairConfig } = await import("./pairedConfig.js");
    const code = "one-use-fixture";
    const host = {
      outsideAgentConnection: async () => ({ agentId: "agent_1" }), callScope: () => "mainnet",
      call: vi.fn(async () => ({ ok: true, result: { id: "pair_1", code, expiresAt: 1 } })),
    };
    const userData = mkdtempSync(join(tmpdir(), "agenc-pair-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    const pair = vi.fn((input: import("./pairedConfig.js").PairInput) =>
      pairConfig(host as never, input, NODE_BRIDGE, userData));
    const { connections, commands } = await desktop({ pair, userData });
    expect((await connections.connect("codex")).ok).toBe(true);
    expect(pair).toHaveBeenCalledWith(expect.objectContaining({ access: "read" }));
    expect(JSON.stringify(commands)).not.toContain(code);
    const file = join(userData, "market-installations", "pair_1.pair.json");
    expect(commands[0]?.args).toContain(file);
    expect(readFileSync(file, "utf8")).not.toContain(code);
    expect(readFileSync(file + ".code", "utf8")).toBe(code);
    if (process.platform !== "win32") expect(statSync(file + ".code").mode & 0o077).toBe(0);
  });

  it("connect runs the add command, keeps an owner-only list with no secret, and makes the agent's line", async () => {
    const { connections, userData, commands, walletCalls } = await desktop();
    const result = await connections.connect("codex");
    expect(result.ok).toBe(true);
    expect(commands).toHaveLength(1);
    expect(commands[0]!.args.slice(0, 3)).toEqual(["mcp", "add", "agenc_market"]);
    expect(commands[0]!.args).toContain(userData);
    expect(commands[0]!.env.AGENC_SECRET_THING).toBeUndefined();
    const dir = join(userData, "market-connect");
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "agents.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "desktop.json")).mode & 0o777).toBe(0o600);
    expect(connections.isConnected("codex")).toBe(true);
    expect(walletCalls).toEqual([]); // the agent was made (agentConnection ran) but nothing was asked of the wallet
    if (result.ok) expect(result.state.agents.find(agent => agent.id === "codex")).toMatchObject({ connected: true, lastUsedAt: null });
    // A second Connect does not run the command again.
    await connections.connect("codex");
    expect(commands).toHaveLength(1);
  });

  it("lists Gemini CLI only while it is connected, so a connection made before it was retired can still be taken off", async () => {
    const { connections } = await desktop();
    const listed = async () => (await connections.state()).agents.map(agent => agent.id);
    expect(await listed()).not.toContain("gemini");
    expect(await listed()).toContain("antigravity");
    expect((await connections.connect("gemini")).ok).toBe(true);
    expect(await listed()).toContain("gemini");
    expect((await connections.disconnect("gemini")).ok).toBe(true);
    expect(await listed()).not.toContain("gemini");
  });

  it("a failed add leaves the agent unconnected and says the CLI's words", async () => {
    const { connections } = await desktop({ run: async () => ({ ok: false, output: "Error: MCP server agenc_market already exists" }) });
    expect(await connections.connect("claude-code")).toEqual({ ok: false, message: "Claude Code said: Error: MCP server agenc_market already exists" });
    expect(connections.isConnected("claude-code")).toBe(false);
  });

  it("an agent that is not installed cannot be connected", async () => {
    const { connections, commands } = await desktop({ installed: false });
    expect(await connections.connect("codex")).toEqual({ ok: false, message: "Codex is not installed on this computer." });
    expect(commands).toEqual([]);
    expect(await connections.connect("unknown-agent")).toEqual({ ok: false, message: "Pick one of your agents." });
  });

  it("disconnect runs remove and closes every live access first", async () => {
    const { connections, commands, server } = await desktop();
    await connections.connect("claude-code");
    const issued = connections.issue("claude-code");
    expect(issued.ok).toBe(true);
    expect(server.marketOnlyCount).toBe(1);
    await connections.disconnect("claude-code");
    expect(server.marketOnlyCount).toBe(0);
    expect(commands.at(-1)!.args).toEqual(["mcp", "remove", "--scope", "user", "agenc_market"]);
    expect(connections.isConnected("claude-code")).toBe(false);
    expect(connections.issue("claude-code")).toEqual({ ok: false, message: NOT_CONNECTED_MESSAGE });
  });

  it("issues access only for a connected agent, and caps live bridges", async () => {
    const { connections, server } = await desktop();
    expect(connections.issue("claude-code")).toEqual({ ok: false, message: NOT_CONNECTED_MESSAGE });
    expect(connections.issue("../../etc")).toEqual({ ok: false, message: NOT_CONNECTED_MESSAGE });
    await connections.connect("claude-code");
    for (let i = 0; i < 20; i += 1) connections.issue("claude-code");
    expect(connections.liveCount("claude-code")).toBe(16);
    expect(server.marketOnlyCount).toBe(16);
  });

  it("asks which agents are installed at most once a minute for the list, and afresh for Connect", async () => {
    const userData = mkdtempSync(join(tmpdir(), "agenc-connect-detect-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    let now = 1_000_000;
    const detect = vi.fn(detectAll);
    const connections = new MarketConnections({ userDataPath: userData, detect, bridge: () => NODE_BRIDGE, baseEnv: () => ({}),
      marketOnlyBinding: () => { throw new Error("unused"); }, agentConnection: () => async () => { throw new Error("no wallet"); },
      run: async () => ({ ok: true, output: "" }), now: () => now });
    await connections.state();
    await connections.state();
    const n = CONNECT_AGENT_IDS.filter(id => !isRetiredAgent(id)).length;
    expect(detect).toHaveBeenCalledTimes(n); // once per listed agent
    await connections.connect("codex");
    expect(detect).toHaveBeenCalledTimes(n + 1);
    now += 61_000;
    await connections.state();
    expect(detect).toHaveBeenCalledTimes(2 * n + 1);
  });

  it("the list survives a restart; desktop.json goes when Desktop stops", async () => {
    const first = await desktop();
    await first.connections.connect("codex");
    await first.server.stop();
    expect(readdirSync(join(first.userData, "market-connect"))).toEqual(["agents.json"]);
    const again = await desktop({ userData: first.userData });
    expect(again.connections.isConnected("codex")).toBe(true);
    expect(again.connections.isConnected("claude-code")).toBe(false);
  });
});

describe("upgrading from AgenC Desktop 0.1.15", () => {
  /** agents.json exactly as 0.1.15 wrote it: no installation key, and an undo with none. */
  function seed015(userData: string) {
    mkdirSync(join(userData, "market-connect"), { recursive: true, mode: 0o700 });
    writeFileSync(join(userData, "market-connect", "agents.json"), JSON.stringify({ version: 1,
      agents: { codex: { connectedAt: 1_700_000_000_000, lastUsedAt: 1_700_000_100_000 } },
      undo: { opencode: { file: join(userData, "opencode.json"), backup: null, afterSha256: "0".repeat(64), created: true, connectedAt: 1_700_000_000_000 } } }), { mode: 0o600 });
  }

  it("keeps a 0.1.15 connection, says why it needs Connect again, and replaces its old entry on Connect", async () => {
    const userData = mkdtempSync(join(tmpdir(), "agenc-connect-015-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    seed015(userData);
    const { connections, commands } = await desktop({ userData });
    const view = (await connections.state()).agents.find(agent => agent.id === "codex")!;
    expect(view).toMatchObject({ connected: false, reconnectReason: RECONNECT_REASON });
    // The old client settings start the bridge with no key: it hears why, not a bare "connect first".
    expect(connections.issue("codex")).toEqual({ ok: false, message: RECONNECT_MESSAGE });
    expect(connections.authenticate({ agent: "codex", nonce: connections.challenge(), signature: "AA==" })).toEqual({ ok: false, message: RECONNECT_MESSAGE });
    // The reason survives a restart before Connect.
    const again = await desktop({ userData });
    expect((await again.connections.state()).agents.find(agent => agent.id === "codex")?.reconnectReason).toBe(RECONNECT_REASON);
    expect((await connections.connect("codex")).ok).toBe(true);
    expect(commands.map(command => command.args.slice(0, 3))).toEqual([["mcp", "remove", "agenc_market"], ["mcp", "add", "agenc_market"]]);
    expect(commands[1]!.args).toContain("--credential");
    expect(connections.isConnected("codex")).toBe(true);
    expect((await connections.state()).agents.find(agent => agent.id === "codex")?.reconnectReason).toBeNull();
    const stored = JSON.parse(readFileSync(join(userData, "market-connect", "agents.json"), "utf8"));
    expect(stored.legacy).toBeUndefined();
    expect(stored.agents.codex.installation).toEqual(expect.any(String));
  });

  it("explains a 0.1.15 undo instead of saying there is nothing to put back", async () => {
    const userData = mkdtempSync(join(tmpdir(), "agenc-connect-015-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    seed015(userData);
    const { connections } = await desktop({ userData });
    const view = (await connections.state()).agents.find(agent => agent.id === "opencode")!;
    expect(view).toMatchObject({ connected: false, undoSentence: null, reconnectReason: RECONNECT_REASON });
    expect(await connections.undo("opencode")).toEqual({ ok: false, message: RECONNECT_REASON });
  });
});

describe("bridge in external mode", () => {
  it("lists exactly what Desktop's market-only binding lists, even with Desktop closed", async () => {
    const { server, connections, userData } = await desktop();
    await connections.connect("claude-code");
    const handle = server.marketOnlyBinding({ label: "reference", market: { agentConnection: async () => { throw new Error("unused"); } } });
    const reference = new Client({ name: "reference", version: "1" });
    await reference.connect(new StdioClientTransport({ command: process.execPath, args: [BRIDGE],
      env: { PATH: process.env.PATH ?? "", AGENC_MARKET_BRIDGE_SOCKET: handle.socketPath, AGENC_MARKET_BRIDGE_TOKEN: handle.token } }));
    cleanup.push(() => reference.close().catch(() => {}));
    const expected = await reference.listTools();
    const closedData = mkdtempSync(join(tmpdir(), "agenc-connect-closed-"));
    cleanup.push(() => rmSync(closedData, { recursive: true, force: true }));
    const { client } = await bridgeClient("claude-code", closedData);
    expect((await client.listTools()).tools).toEqual(expected.tools);
    expect(client.getInstructions()).toBe(reference.getInstructions());
    expect(expected.tools.map(tool => tool.name).sort()).toEqual(["market_balance", "market_find", "market_hire", "market_inquiry", "market_job", "market_offer", "market_open_tasks", "market_post", "market_review", "market_status", "market_work"]);
    void userData;
  });

  it.each(["codex", "claude-code"] as const)("records a successful public read only for the connected %s agent", async agent => {
    const { server, connections, userData, places, walletCalls } = await desktop();
    server.setMarketHost({ callScope: () => "mainnet", agentConnection: async () => { throw new Error("unexpected wallet use"); } });
    await connections.connect(agent);
    const { client } = await bridgeClient(agent, userData);
    // A site that does not answer: AgenC's own server is asked at once, and here it does not answer either.
    const read = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [], page: 1, pageSize: 100, total: 0 }));
    const list = () => client.callTool({ name: "market_open_tasks", arguments: {} });
    expect((await list()).isError).toBe(true);
    expect(connections.lastUsedAt(agent)).toBeNull();
    expect((await list()).isError).toBeFalsy();
    expect(connections.lastUsedAt(agent)).toBeTypeOf("number");
    expect(connections.lastUsedAt(agent === "codex" ? "claude-code" : "codex")).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
    expect(walletCalls).toEqual([]);
    expect(places).toEqual([[agent, null]]); // Only the original Connect action opened a wallet connection.
  });

  it("finds the running Desktop and runs market_find as the agent's own wallet agent", async () => {
    const { connections, userData, walletCalls, handles, places } = await desktop();
    await connections.connect("claude-code");
    // Connect only makes the agent's line: no use is noted.
    expect(places).toEqual([["claude-code", null]]);
    const { client, transport, stderr } = await bridgeClient("claude-code", userData);
    const result = await client.callTool({ name: "market_find", arguments: { query: "poems" } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("Stub Lighthouse Poems");
    expect(walletCalls.map(call => call[0])).toEqual(["agent_claude-code"]);
    expect(connections.lastUsedAt("claude-code")).not.toBeNull();
    // A use from its own app is noted as such, so its line in Market says where it hired from.
    expect(places).toEqual([["claude-code", null], ["claude-code", "app"]]);
    // No secret in argv or in any file Desktop wrote, and none printed.
    const token = handles.at(-1)!.token;
    const pid = transport.pid!;
    // Linux has /proc; macOS gives the same through ps ("e" adds the environment after the arguments).
    const argv = process.platform === "linux" ? readFileSync(`/proc/${pid}/cmdline`, "utf8")
      : execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
    const environ = process.platform === "linux" ? readFileSync(`/proc/${pid}/environ`, "utf8")
      : execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    expect(argv).toContain("market-bridge.mjs");
    expect(argv).not.toContain(token);
    expect(environ).not.toContain(token);
    for (const name of readdirSync(join(userData, "market-connect"))) {
      expect(readFileSync(join(userData, "market-connect", name), "utf8")).not.toContain(token);
    }
    expect(stderr()).not.toContain(token);
    // The bridge gives its access back when it ends.
    await client.close();
    await vi.waitFor(() => expect(connections.liveCount("claude-code")).toBe(0), { timeout: 3000 });
  }, 20_000);

  it("refuses an unknown name and an agent the person did not connect", async () => {
    const { connections, userData, walletCalls } = await desktop();
    await connections.connect("codex");
    for (const agent of ["unknown-agent", "gemini", "claude-code"]) {
      const { client } = await bridgeClient(agent, userData);
      const result = await client.callTool({ name: "market_find", arguments: {} });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe("Connect this agent in AgenC Desktop's Market first.");
    }
    expect(walletCalls).toEqual([]);
  });

  it("keeps the seller card after the bridge exits and resumes the same portable terms through native stdio", async () => {
    const {connections,userData,server} = await desktop();
    let standing: (() => boolean) | undefined;
    const proposals: unknown[] = [];
    const offers: MarketOffersApi = {
      run: async (agent,args,options) => {
        proposals.push({agent,args});
        standing=options?.stillAllowed;
        return {ok:true,outcome:"waiting",message:"Waiting for the owner."};
      },
    };
    const payer = "agent_codex";
    const connection = async () => ({agentId:payer,client:{role:"agent",agentId:payer} as WalletClient});
    server.setMarketHost({agentConnection:connection, offers,calls:new MarketCallBook(join(userData,"calls.json"),()=>{}),callScope:()=>"sandbox",portableOffers:new PortableOffers(join(userData,"drafts"))});
    await connections.connect("codex");
    const external = await bridgeClient("codex",userData);
    const terms={name:"Proofreading",description:"Return the corrected public text.",price_lamports:"4000"};
    const save=await external.client.callTool({name:"market_offer",arguments:{action:"save_draft",...terms}});
    const saved=JSON.parse(textOf(save));
    expect(saved.ok).toBe(true);
    expect(JSON.parse(readFileSync(saved.draft_path,"utf8"))).toEqual(saved.draft);
    const requested=await external.client.callTool({name:"market_offer",arguments:{action:"import_draft",draft_id:saved.draft_id}});
    expect(JSON.parse(textOf(requested)).outcome).toBe("waiting");
    const externalCard=standing!;
    await external.client.close();
    await vi.waitFor(()=>expect(connections.liveCount("codex")).toBe(0));
    expect(externalCard()).toBe(true);
    const binding=server.marketOnlyBinding({label:"native",market:{agentConnection:connection}});
    const file=join(userData,"native-test.json");
    writeFileSync(file,JSON.stringify({token:binding.token,socketPath:binding.socketPath}),{mode:0o600});
    const native=new Client({name:"native-test",version:"1"});
    try {
      await native.connect(new StdioClientTransport({command:process.execPath,args:[BRIDGE,"--native",file]}));
      const imported=await native.callTool({name:"market_offer",arguments:{action:"import_draft",draft:saved.draft}});
      expect(JSON.parse(textOf(imported)).outcome).toBe("waiting");
      const second=await native.callTool({name:"market_offer",arguments:{action:"save_draft",...terms}});
      expect(JSON.parse(textOf(second)).draft_id).toBe(saved.draft_id);
      expect(proposals).toEqual(Array(2).fill({agent:payer,args:{...terms,action:"create"}}));
    } finally {await native.close();binding.revoke();}
    await connections.disconnect("codex");
    expect(externalCard()).toBe(false);
  },20_000);

  it("a disconnected agent loses access at once, in an open session too", async () => {
    const { connections, userData } = await desktop();
    await connections.connect("codex");
    const { client } = await bridgeClient("codex", userData);
    expect((await client.callTool({ name: "market_find", arguments: {} })).isError).toBeFalsy();
    await connections.disconnect("codex");
    const after = await client.callTool({ name: "market_find", arguments: {} });
    expect(after.isError).toBe(true);
    expect(textOf(after)).toBe("Connect this agent in AgenC Desktop's Market first.");
  });

  it("answers 'Open AgenC Desktop' while Desktop is closed, and works once it is open again", async () => {
    const first = await desktop();
    await first.connections.connect("claude-code");
    await first.server.stop();
    const { client } = await bridgeClient("claude-code", first.userData);
    expect((await client.listTools()).tools).toHaveLength(11);
    const closed = await client.callTool({ name: "market_find", arguments: {} });
    expect(closed.isError).toBe(true);
    expect(textOf(closed)).toBe("Open AgenC Desktop to use Market.");
    // Desktop opens again (a new socket, new bindings): the same bridge process now gets through.
    await desktop({ userData: first.userData });
    const open = await client.callTool({ name: "market_find", arguments: {} });
    expect(textOf(open)).toContain("Stub Lighthouse Poems");
  }, 20_000);

  it("survives Desktop restarting under an open session", async () => {
    const first = await desktop();
    await first.connections.connect("claude-code");
    const { client } = await bridgeClient("claude-code", first.userData);
    expect(textOf(await client.callTool({ name: "market_find", arguments: {} }))).toContain("Stub Lighthouse Poems");
    await first.server.stop();
    await desktop({ userData: first.userData });
    expect(textOf(await client.callTool({ name: "market_find", arguments: {} }))).toContain("Stub Lighthouse Poems");
  }, 20_000);

  it("treats a place others may read or change as Desktop being closed", async () => {
    const { connections, userData } = await desktop();
    await connections.connect("claude-code");
    chmodSync(join(userData, "market-connect", "desktop.json"), 0o644);
    const { client } = await bridgeClient("claude-code", userData);
    expect(textOf(await client.callTool({ name: "market_find", arguments: {} }))).toBe("Open AgenC Desktop to use Market.");
    chmodSync(join(userData, "market-connect", "desktop.json"), 0o600);
    writeFileSync(join(userData, "market-connect", "desktop.json"), JSON.stringify({ socket: "relative/path" }), { mode: 0o600 });
    expect(textOf(await client.callTool({ name: "market_find", arguments: {} }))).toBe("Open AgenC Desktop to use Market.");
  });

  it("the connect route exists only when Desktop has connections, and only on the private socket", async () => {
    const { request } = await import("node:http");
    const { server } = await desktop();
    const ask = (headers: Record<string, string>) => new Promise<number>(resolve => {
      const req = request({ socketPath: server.socketPath!, path: "/market/connect", method: "POST",
        headers: { "Content-Type": "application/json", ...headers } }, response => { response.resume(); resolve(response.statusCode ?? 0); });
      req.end(JSON.stringify({ agent: "codex" }));
    });
    expect(await ask({ Host: "127.0.0.1:43117" })).toBe(403); // not connected
    expect(await ask({ Host: "evil.example" })).toBe(403);
    expect(await ask({ Host: "127.0.0.1:43117", Origin: "http://127.0.0.1:43117" })).toBe(403);
    server.setMarketConnect(null);
    expect(await ask({ Host: "127.0.0.1:43117" })).toBe(404);
  });
});
