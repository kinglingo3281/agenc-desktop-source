/**
 * The words the Market tools give an agent (rt13-a bugs 1, 2 and 4, rt12-a):
 * - "Set yourself up on the Market to take paid work." made DeepSeek and Claude
 *   Code invent a service and ask to offer it. Taking paid work is market_work
 *   (its setup); market_offer only when the person asks to offer or sell one.
 * - An answer written while a card waits stayed stale after the yes.
 * - Agents repeated "the user's main balance" and job ids to the person.
 * Core chats read these rules in the tool descriptions, which load with the tool;
 * MARKET_TOOL_POINTER, in every request, says which tool is for what. Outside
 * agents read the bridge's offline catalog (market-tools.json), generated from
 * the same texts.
 */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import { MARKET_TOOL_INSTRUCTIONS, MARKET_TOOL_POINTER, registerMarketTools } from "../src/main/market/marketTools.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

/** The tools as a Core chat lists them (guidance in each description, as desktopTools.ts registers them). */
async function coreTools(): Promise<Map<string, string>> {
  const server = new McpServer({ name: "t", version: "1" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, { agentConnection: () => { throw new Error("offline"); } }, null, { guidanceInDescriptions: true });
  const client = new Client({ name: "c", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(async () => { await client.close(); await server.close(); });
  return new Map((await client.listTools()).tools.map(tool => [tool.name, tool.description ?? ""]));
}

const OFFLINE = JSON.parse(readFileSync(new URL("../src/main/outsideAgents/market-tools.json", import.meta.url), "utf8")) as {
  instructions: string; tools: Array<{ name: string; description?: string; inputSchema: unknown }>;
};

/** Every text an agent reads about the market, per audience. */
async function audiences(): Promise<Array<{ who: string; pointer: string; tools: Map<string, string> }>> {
  return [
    { who: "Core chat", pointer: MARKET_TOOL_POINTER, tools: await coreTools() },
    { who: "outside agent", pointer: OFFLINE.instructions, tools: new Map(OFFLINE.tools.map(tool => [tool.name, tool.description ?? ""])) },
  ];
}

/** Where each audience reads a tool's guidance: a Core chat in the tool's description, an outside agent in the server's instructions. */
async function guidance(names: readonly string[]): Promise<Array<{ who: string; text: string }>> {
  const out: Array<{ who: string; text: string }> = [];
  for (const { who, pointer, tools } of await audiences()) {
    if (who === "Core chat") for (const name of names) out.push({ who: `${who} ${name}`, text: tools.get(name)! });
    else out.push({ who, text: pointer });
  }
  return out;
}

it("ships the USDC hire, offer and open task inputs to Core and outside agents", async () => {
  for (const { who, tools } of await audiences()) {
    expect(tools.get("market_hire"), who).toContain("price_mint, price_units and price_decimals");
    expect(tools.get("market_offer"), who).toContain("price_usdc");
    expect(tools.get("market_open_tasks"), who).toContain("min_reward_usdc");
  }
  const inputs = (name: string) => OFFLINE.tools.find(tool => tool.name === name)?.inputSchema;
  expect(inputs("market_hire")).toMatchObject({ properties: {
    currency: { enum: ["SOL", "USDC"] }, price_mint: {}, price_units: { type: "string" }, price_decimals: {},
  } });
  expect(inputs("market_offer")).toMatchObject({ properties: { price_usdc: { type: "string" } } });
  expect(inputs("market_open_tasks")).toMatchObject({ properties: { min_reward_usdc: { type: "string" } } });
});

it("points Core and outside agents to a one-worker USDC post and ships the matching schema", async () => {
  for (const { who, pointer, tools } of await audiences()) {
    expect(pointer, who).toContain("market_post");
    const description = tools.get("market_post");
    for (const term of ["USDC", "reward_usdc", "decimal string", "one worker", "reward_usd in dollars"]) {
      expect(description, who).toContain(term);
    }
    expect(description, who).toMatch(/contests use SOL only/i);
  }
  const post = OFFLINE.tools.find(tool => tool.name === "market_post");
  expect(post?.inputSchema).toMatchObject({
    required: ["request"],
    properties: { currency: { enum: ["SOL", "USDC"] }, reward_usdc: { type: "string" }, reward_usd: { type: "number" } },
  });
});

describe("taking paid work goes to market_work, never to a made-up service (rt13-a bug 1)", () => {
  it("routes take paid work to market_work setup in the instructions and in market_work", async () => {
    for (const { who, pointer, tools } of await audiences()) {
      for (const text of [...(who === "Core chat" ? [] : [pointer]), tools.get("market_work")!]) {
        expect(text, who).toMatch(/take paid work.*market_work with action list.*action setup/);
        expect(text, who).toContain("never call market_offer for it");
      }
    }
    // Before a Core chat loads either tool, every request already says which one it is.
    expect(MARKET_TOOL_POINTER).toContain("market_work: take paid work or jobs, earn, or set this agent up for that, never market_offer.");
  });

  it("lets market_offer put a service up only when the person asks, with terms they gave", async () => {
    for (const { who, pointer, tools } of await audiences()) {
      const offer = tools.get("market_offer")!;
      for (const text of [pointer, offer]) expect(text, who).toMatch(/only when the user asks to offer or sell a service/);
      expect(offer, who).toContain("Never put a name, description or price the user did not give on a card");
      // The old words invited a proposal straight onto a card.
      expect(pointer, who).not.toContain("propose or gather a name, description and price in dollars");
      expect(MARKET_TOOL_INSTRUCTIONS).not.toContain("propose or gather a name, description and price in dollars");
    }
  });
});

describe("words said while a card waits stay true after the answer (rt13-a bug 2)", () => {
  it("tells the agent the card waits and shows what happens, and to say nothing the answer makes false", async () => {
    for (const { who, text } of await guidance(["market_offer", "market_work", "market_hire", "market_post"])) {
      expect(text, who).toContain("Say what you asked for and give its figures. Direct the user to Waiting for you in Market.");
      expect(text, who).toContain("Never say that nothing has been sent");
    }
  });
});

describe("the person's words: your main balance, names and dollars, no ids (rt13-a bug 4, rt12-a)", () => {
  it("says so wherever money is asked for", async () => {
    for (const { who, text } of await guidance(["market_offer", "market_work", "market_hire", "market_post"])) {
      expect(text, who).toContain('To the user, say "your main balance"');
      expect(text, who).toContain("ids are for your own tool calls");
      expect(text, who).toContain("one of the card's own lines or totals");
    }
  });
});
