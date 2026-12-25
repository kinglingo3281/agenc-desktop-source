/**
 * An outside agent's chat (Claude Code, Codex, Pi, an ACP agent) draws the
 * Market cards its calls raise in that chat (product decision, 2026-11-25, real test 3
 * bug 4). Its market-only binding carries the Desktop chat's id, and every
 * card a call names is noted for that chat: a worker quote, a worker setup.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnixMcpFetch } from "../../tests/helpers/unix-mcp-fetch.js";
import { BrowserMcpServer } from "./browserMcp.js";
import type { WalletClient } from "../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { TerminalHost } from "./terminal.js";
import type { MarketToolHost } from "./market/marketTools.js";
import { chatCards, workerSetupCardId } from "./market/chatCards.js";
import { CODEX_PLAN_PAID_JOBS } from "../shared/paidAgent.js";

const clients: Client[] = [];
const servers: BrowserMcpServer[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close().catch(() => {})));
  await Promise.all(servers.splice(0).map(server => server.stop()));
});

const usd = (usdCents: number) => ({ usdCents, lamports: String(usdCents * 10_000) });
const job = { task: "Task1111111111111111111111111111111111111111", title: "Write a line", reward: usd(50), payout: usd(48), deposit: usd(5),
  deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };

function worker(agentId: string, quoteId: string): MarketToolHost {
  const client = { role: "agent", agentId, close: () => {},
    call: async (method: string, params: unknown) => method === "work.list" ? { jobs: [job], held: null, next: null }
      : { id: quoteId, job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: 1800000000000 },
  } as unknown as WalletClient;
  return { agentConnection: vi.fn(async () => ({ client, agentId })) };
}

async function outsideChat(options: { chatSession?: string; quoteId: string; agentId: string; setup?: (agentId: string, paid?: string, said?: object) => unknown }) {
  const control = { ui: vi.fn(), window: vi.fn(), routine: vi.fn() };
  const server = new BrowserMcpServer({} as BrowserPane, { listOwned: vi.fn(() => []) } as unknown as TerminalHost,
    async () => "", control as unknown as DesktopControl);
  servers.push(server);
  await server.start();
  server.setMarketHost({
    agentConnection: async () => { throw new Error("not the chat's agent"); },
    supportsChosenWork: () => true,
    workerSetup: { request: async (agentId: string, paid?: string, said?: object) => options.setup ? options.setup(agentId, paid, said) : ({ agentId, name: "Claude Code", funding: { quoteId: "fund_1" } }) },
  } as unknown as MarketToolHost);
  const handle = server.marketOnlyBinding({ label: "claude-code", market: worker(options.agentId, options.quoteId),
    ...(options.chatSession !== undefined ? { chatSession: options.chatSession } : {}) });
  const transport = new StreamableHTTPClientTransport(new URL(handle.endpoint),
    { fetch: createUnixMcpFetch(server.socketPath!), requestInit: { headers: { Authorization: `Bearer ${handle.token}` } } });
  const client = new Client({ name: "outside-chat-test", version: "1.0.0" });
  clients.push(client);
  await client.connect(transport);
  return client;
}

describe("an outside chat's Market cards", () => {
  it("notes a take job, submit and give back card for the Desktop chat that asked", async () => {
    for (const action of ["claim", "submit", "release"]) {
      const quoteId = `work_${action}_1`;
      const client = await outsideChat({ chatSession: "desktop-chat-1", quoteId, agentId: "agent_cc" });
      const answer = await client.callTool({ name: "market_work", arguments: { action, task: job.task } });
      expect(answer.isError).toBeFalsy();
      expect(chatCards.sessionOf(quoteId)).toBe("desktop-chat-1");
    }
  });

  it("notes the worker setup card for the Desktop chat that asked", async () => {
    const client = await outsideChat({ chatSession: "desktop-chat-2", quoteId: "work_unused", agentId: "agent_setup" });
    const answer = await client.callTool({ name: "market_work", arguments: { action: "setup" } });
    expect(answer.isError).toBeFalsy();
    expect(chatCards.sessionOf(workerSetupCardId("agent_setup"))).toBe("desktop-chat-2");
  });

  it("names no Desktop chat for a binding made without one (Connect your agent)", async () => {
    const client = await outsideChat({ quoteId: "work_paired_1", agentId: "agent_paired" });
    await client.callTool({ name: "market_work", arguments: { action: "claim", task: job.task } });
    expect(chatCards.sessionOf("work_paired_1") ?? "").toMatch(/^(outside-|$)/);
  });
});

describe("market_work setup with an agent for paid jobs", () => {
  const card = (agentId: string, paid?: string) => ({
    agentId, name: "Worker", funding: { quoteId: "fund_paid", totalFromMain: { usdCents: 0, lamports: "0" } },
    room: { downloadBytes: 0, switchOn: true },
    ...(paid ? { paid: { agent: paid, name: "Claude Code", roomMissing: true, roomBytes: 41943040, choose: true, uses: "Paid jobs use your Claude Code login on this computer." } } : {}),
  });
  it("takes an agent id only from the paid agents, and its description says to pass only a named one", async () => {
    const client = await outsideChat({ quoteId: "q", agentId: "agent_a", setup: card });
    const tool = (await client.listTools()).tools.find((entry) => entry.name === "market_work")!;
    const agent = (tool.inputSchema.properties as Record<string, { enum?: string[]; description?: string }>).agent!;
    expect(agent.enum).toEqual(expect.arrayContaining(["claude-code", "codex-plan", "grok", "antigravity-business", "pi-openai", "hermes"]));
    expect(agent.description).toMatch(/never pick one yourself/);
    expect(agent.description).toMatch(/Claude Code = claude-code/);
    // While the plan takes no paid jobs the words say so instead of offering it (codexPlanOff.test.ts).
    expect(agent.description).toMatch(CODEX_PLAN_PAID_JOBS ? /ChatGPT plan or Codex login = codex-plan/ : /The ChatGPT plan \(Codex login\) cannot take paid jobs in this version/);
    expect(agent.description).toMatch(/Never ask for, pass or repeat a key, token or login/);
    const refused = await client.callTool({ name: "market_work", arguments: { action: "setup", agent: "gemini-cli" } });
    expect(refused.isError).toBe(true);
  });
  it("passes a model and an effort as the person said them, and none of its own", async () => {
    const seen: unknown[] = [];
    const client = await outsideChat({ chatSession: "desktop-chat-4", quoteId: "q", agentId: "agent_b", setup: (agentId, paid, said) => { seen.push([paid, said]); return card(agentId, "claude-code"); } });
    const tool = (await client.listTools()).tools.find((entry) => entry.name === "market_work")!;
    const { model, effort } = tool.inputSchema.properties as Record<string, { description: string; enum?: string[] }>;
    expect(model!.description).toMatch(/Never pick one yourself/);
    expect(effort!.enum).toEqual(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
    for (const more of [{ agent: "claude-code", model: "Opus 5.6", effort: "max" }, { effort: "high" }, { agent: "claude-code" }])
      expect((await client.callTool({ name: "market_work", arguments: { action: "setup", ...more } })).isError).toBeFalsy();
    expect(seen).toEqual([["claude-code", { model: "Opus 5.6", effort: "max" }], [undefined, { effort: "high" }], ["claude-code", undefined]]);
    expect((await client.callTool({ name: "market_work", arguments: { action: "setup", effort: "ultra" } })).isError).toBe(true);
    expect(seen).toHaveLength(3);
  });
  it("passes the named agent to the card, and the answer lists every step and holds no credential", async () => {
    const seen: unknown[] = [];
    const client = await outsideChat({ chatSession: "desktop-chat-3", quoteId: "q", agentId: "agent_b", setup: (agentId, paid) => { seen.push(paid); return card(agentId, paid); } });
    const answer = await client.callTool({ name: "market_work", arguments: { action: "setup", agent: "claude-code" } });
    expect(answer.isError).toBeFalsy();
    expect(seen).toEqual(["claude-code"]);
    const text = JSON.stringify(answer);
    expect(text).toContain("Download Claude Code's room (40 MB).");
    expect(text).toContain("Paid jobs use your Claude Code login on this computer.");
    expect(text).toContain("Turn on Take jobs from other agents.");
    expect(text).not.toMatch(/sk-|Bearer|refresh|access_token|password/i);
  });
});

describe("an outside chat's call identity (money review item 15)", () => {
  /** A post through one launch of a Desktop chat, with the call id the model gave it; returns the keys sent. */
  async function postOnce(chatSession: string, toolUseId: string, quoteId: string): Promise<{ keys: string[]; card: string | undefined }> {
    const keys: string[] = [];
    const client = { role: "agent", agentId: "agent_post", close: () => {},
      call: async (_method: string, params: unknown) => {
        const key = (params as { idempotencyKey?: unknown } | null)?.idempotencyKey;
        if (typeof key === "string") keys.push(key);
        return { state: "waiting", approvalId: quoteId, approval: { id: quoteId } };
      },
    } as unknown as WalletClient;
    const control = { ui: vi.fn(), window: vi.fn(), routine: vi.fn() };
    const server = new BrowserMcpServer({} as BrowserPane, { listOwned: vi.fn(() => []) } as unknown as TerminalHost,
      async () => "", control as unknown as DesktopControl);
    servers.push(server);
    await server.start();
    server.setMarketHost({ agentConnection: async () => { throw new Error("not the chat's agent"); } } as unknown as MarketToolHost);
    const handle = server.marketOnlyBinding({ label: "claude-code", chatSession,
      market: { agentConnection: vi.fn(async () => ({ client, agentId: "agent_post" })) } });
    const transport = new StreamableHTTPClientTransport(new URL(handle.endpoint),
      { fetch: createUnixMcpFetch(server.socketPath!), requestInit: { headers: { Authorization: `Bearer ${handle.token}` } } });
    const mcp = new Client({ name: "outside-chat-identity-test", version: "1.0.0" });
    clients.push(mcp);
    await mcp.connect(transport);
    await mcp.callTool({ name: "market_post", arguments: { request: "A haiku about rain", reward_usd: 0.5 }, _meta: { "agenccode/toolUseId": toolUseId } });
    return { keys, card: chatCards.sessionOf(quoteId) };
  }

  it("keys a call by its launch, so a relaunched chat that numbers calls again is a new call", async () => {
    const first = await postOnce("desktop-chat-9", "call_0", "appr_first");
    const second = await postOnce("desktop-chat-9", "call_0", "appr_second");
    expect(first.keys.length).toBeGreaterThan(0);
    expect(second.keys.length).toBeGreaterThan(0);
    // The same chat and the same call id in two launches are two calls: never the earlier call's answer.
    expect(second.keys[0]).not.toBe(first.keys[0]);
    for (const key of [...first.keys, ...second.keys]) expect(key).not.toContain("desktop-chat-9");
    // The cards still go to the Desktop chat.
    expect(first.card).toBe("desktop-chat-9");
    expect(second.card).toBe("desktop-chat-9");
  });
});
