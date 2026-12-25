import { createHash } from "node:crypto";
/**
 * The market tools as a chat session sees them: registered on the
 * private tool server, arguments checked before any request leaves, results
 * and refusals shaped the way Core expects.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortableOffers } from "./portableOffer.js";
import { chatCards } from "./chatCards.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { MARKET_TOOLS } from "../../vendor/agenc-wallet/tools.js";
import type { JobStatus, JobView, ServiceView } from "../../vendor/agenc-wallet/types.js";
import {
  MARKET_BALANCE_TOOL,
  MARKET_OFFER_TOOL,
  MARKET_ONLY_WALLET,
  MARKET_TOOL_INSTRUCTIONS,
  MARKET_TOOL_NAMES,
  MARKET_TOOL_POINTER,
  callIdentity,
  marketToolShapes,
  registerMarketTools,
  spendAsk,
  type MarketToolHost,
} from "./marketTools.js";
import { MAX_OPEN_CALLS, type MarketOffersApi, type OfferToolArgs } from "./marketOffers.js";
import { BOOK_FULL, BOOK_UNREADABLE, callKey, MarketCallBook, NOT_SAVED } from "./marketCalls.js";
import { repositoryUnread } from "./jobRoom/repository.js";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const usdc = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const SERVICE: ServiceView = {
  listing: "FakeListing111111111111111111111111111111111",
  name: "Haiku Writer",
  summary: "A three-line poem about anything you name.",
  description: "A three-line poem about anything you name.",
  category: "writing",
  tags: [],
  inputs: ["What the poem is about"],
  outputs: ["One haiku"],
  terms: ["Answers within 1 hour"],
  details: "ready",
  price: usd(20),
  marketFee: { bps: 500, amount: usd(1) },
  rating: 4,
  ratingCount: 2,
  jobsDone: 3,
  paid: usd(60),
  buyers: 2,
  record: "ready",
  provider: "FakeProviderA1111111111111111111111111111111",
  offeredBy: {
    since: Date.UTC(2026, 7, 21),
    jobsDone: 5,
    paid: usd(140),
    buyers: 4,
    turnedDown: 1,
    disputesLost: 0,
    deposit: usd(74),
    otherServices: [{ listing: "LogoSketch11111111111111111111111111111111", name: "Logo Sketch" }],
  },
  deliverySecs: 600,
};

let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function session(host: MarketToolHost, options: { readonly guidanceInDescriptions?: boolean; readonly bindingValid?: () => boolean; readonly sessionId?: string; readonly chatSession?: string } = {}) {
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, options);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close(), () => server.close());
  return client;
}

function walletWith(call: (method: string, params: unknown) => Promise<unknown>): MarketToolHost {
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  return { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }) };
}

const textOf = (result: unknown): Record<string, unknown> =>
  JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

describe("market tools on the session tool server", () => {
  it("keeps the exact service draft when the approved peer goes offline and imports it after reconnect", async () => {
    const root = mkdtempSync(join(tmpdir(), "market-offline-"));
    let online = false;
    const run = vi.fn(async () => ({ok:true as const,outcome:"waiting" as const,message:"Review the service."}));
    const pin = {digest:"a".repeat(64),runtimeDigest:"b".repeat(64),permissionDigest:"c".repeat(64),capabilities:"1" as const};
    try {
      const client = await session({...walletWith(async()=>({})), callScope:()=>"sandbox", portableOffers:new PortableOffers(root),
        pairedServicePin:async()=>pin, verifyPairedService:async()=>{if(!online) throw new Error("offline");},
        offers:{run} as unknown as MarketOffersApi});
      const result = textOf(await client.callTool({name:"market_offer",arguments:{action:"create",name:"Review",description:"Correct the supplied text.",price_usd:1}}));
      expect(result).toMatchObject({ok:true,outcome:"draft",draft:{terms:{service_pin:pin}}});
      expect(existsSync(String(result.draft_path))).toBe(true);
      expect(run).not.toHaveBeenCalled();
      online = true;
      expect(textOf(await client.callTool({name:"market_offer",arguments:{action:"import_draft",draft_id:result.draft_id}}))).toMatchObject({ok:true,outcome:"waiting"});
      expect(run.mock.calls).toHaveLength(1);
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it("registers the wallet and Desktop tools with their supported inputs", async () => {
    const client = await session(walletWith(async () => ({})));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([...MARKET_TOOL_NAMES]);
    expect([...MARKET_TOOL_NAMES].sort()).toEqual([...MARKET_TOOLS.map((tool) => tool.name), "market_balance", "market_offer", "market_open_tasks", "market_work", "market_inquiry","market_job"].sort());
    for (const spec of MARKET_TOOLS) {
      const declared = Object.keys((spec.inputSchema.properties ?? {}) as object).sort();
      // Desktop also supports the previous wallet client until its bundled copy is refreshed.
      if (spec.name === "market_hire") {
        for (const key of ["currency", "price_mint", "price_units", "price_decimals"])
          if (!declared.includes(key)) declared.push(key);
      }
      expect(Object.keys(marketToolShapes[spec.name]).sort()).toEqual(declared.sort());
      const listed = tools.find((tool) => tool.name === spec.name)!;
      expect(listed.annotations?.readOnlyHint).toBe(spec.readOnly);
    }
    // market_balance takes no arguments and changes nothing.
    const balance = tools.find((tool) => tool.name === "market_balance")!;
    expect(Object.keys(balance.inputSchema.properties ?? {})).toEqual([]);
    expect(balance.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(balance.description).toBe(MARKET_BALANCE_TOOL.description);
  });

  it.each([true, false])("advertises USDC and posts the exact amount as the bound agent (Core guidance %s)", async (guidanceInDescriptions) => {
    const calls: [string, unknown][] = [];
    const price = usdc("25000001");
    const client = await session({ ...walletWith(async (method, params) => {
      calls.push([method, params]);
      return { job: { ...job("job_1", "waiting", null), kind: "request", price }, approval: null };
    }), calls: new MarketCallBook(null) }, { guidanceInDescriptions });
    const post = (await client.listTools()).tools.find(tool => tool.name === "market_post")!;
    expect(MARKET_TOOL_POINTER).toContain("market_post: post a job");
    expect(post.description).toContain("reward_usdc");
    expect(post.inputSchema.properties).toMatchObject({
      currency: { enum: ["SOL", "USDC"] }, reward_usdc: { type: "string" }, reward_usd: { type: "number" },
    });
    const args = { request: "A poem", currency: "USDC", reward_usdc: "25.000001" };
    expect(textOf(await client.callTool({ name: "market_post", arguments: args })).ok).toBe(true);
    expect(calls).toEqual([["market.post", expect.objectContaining({
      agentId: "agent_1", request: args.request, reward: { mint: USDC_MINT, decimals: 6, units: "25000001" },
    })]]);
    for (const change of [{ contest_entries: 2 }, { reward_usdc: 25 }, { reward_usdc: "0.0000001" }, { reward_usd: 25 }]) {
      expect((await client.callTool({ name: "market_post", arguments: { ...args, ...change } })).isError).toBe(true);
    }
    expect(calls).toHaveLength(1);
  });

  it("copies the USDC listing to a main balance hire and binds the call to that price", async () => {
    const calls: [string, unknown][] = [];
    const price = usdc("1000001");
    const service = { ...SERVICE, maxOpenJobs: 1, price, marketFee: { bps: 500, amount: usdc("50000") } };
    const waiting = { ...job("order", "needs_approval", null), price, approvalInMarket: true };
    const approval = { id: "card", agentId: "agent_1", agentName: "Ada", price, service, deposits: usd(1), fromMain: usd(1) };
    const client = await session({ ...walletWith(async (method, params) => {
      calls.push([method, params]);
      if (method === "market.find") return { services: [service], total: 1, networkFee: usd(1) };
      return method === "market.hire" ? { job: waiting, approval } : { job: waiting, decided: false };
    }), calls: new MarketCallBook(null) }, { sessionId: "usdc-hire" });
    const found = textOf(await client.callTool({ name: "market_find", arguments: {} }));
    const priceFields = { currency: "USDC", price_mint: USDC_MINT, price_units: "1000001", price_decimals: 6 };
    expect(found.services).toMatchObject([{ ...priceFields, price: "1.000001 USDC" }]);
    expect(JSON.stringify(found.services)).not.toContain("price_lamports");
    const publicClient = await session({
      ...walletWith(async () => { throw new Error("No agent connection needed"); }),
      callScope: () => "mainnet",
      publicSearch: async () => ({ services: [service], total: 1, networkFee: usd(1) }),
    });
    const publicResult = textOf(await publicClient.callTool({ name: "market_find", arguments: {} }));
    expect(publicResult.services).toEqual(found.services);
    const args = { ...priceFields, service: service.listing, request: "A poem.", max_price_usd: 2 };
    const hire = (over = {}) => client.callTool({ name: "market_hire", arguments: { ...args, ...over }, _meta: { "agenccode/toolUseId": "buy" } });
    expect(textOf(await hire())).toMatchObject({ ok: true, paid_from: "main_balance",
      card_figures: { moves: "1.000001 USDC + 0.0001 SOL", from: "your main balance" } });
    expect(calls[1]).toEqual(["market.hire", expect.objectContaining({ expectedMint: USDC_MINT, expectedPriceLamports: "1000001",
      agentId: "agent_1", maxPriceCents: 200 })]);
    expect(calls[2]?.[0]).toBe("approvals.wait");
    expect((await hire({ price_units: "1000002" })).isError).toBe(true);
    expect(calls).toHaveLength(3);
    expect(spendAsk("market_hire", args)).not.toBe(spendAsk("market_hire", { ...args, price_mint: "other" }));
  });

  it("never passes an incomplete or conflicting token hire to the wallet", async () => {
    const call = vi.fn(async () => ({ job: job("order", "waiting", 20), approval: null }));
    const client = await session(walletWith(call));
    for (const fields of [{ currency: "USDC" }, { price_mint: USDC_MINT }, { price_units: "1" },
      { price_mint: USDC_MINT, price_units: "18446744073709551616" },
      { price_mint: USDC_MINT, price_units: "1", currency: "SOL" }, { price_mint: USDC_MINT, price_units: "1", price_decimals: 9 }]) {
      expect((await client.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A poem.", ...fields } })).isError).toBe(true);
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("keeps the SOL retry key and distinguishes USDC down to one base unit", () => {
    const ask = (args: Record<string, unknown>) => spendAsk("market_post", { request: "A poem", ...args });
    const sol = ask({ reward_usd: 25 });
    expect(ask({ currency: "SOL", reward_usd: 25 })).toBe(sol);
    const usdcAsk = ask({ currency: "USDC", reward_usdc: "25.00" });
    expect(ask({ currency: "USDC", reward_usdc: "25" })).toBe(usdcAsk);
    expect(usdcAsk).not.toBe(sol);
    expect(ask({ currency: "USDC", reward_usdc: "25.000001" })).not.toBe(usdcAsk);
  });

  it("names the limit, USDC reward, SOL costs and paying agent in the chat approval", async () => {
    const price = usdc("25000001");
    const waiting = { ...job("job_1", "needs_approval", null), kind: "request", price, approvalInMarket: false };
    const approval = { id: "ok_1", agentId: "agent_1", agentName: "Ada", price, service: null, deposits: usd(1), fees: usd(1), fromMain: usd(0), spendLimitExceeded: true };
    const client = await session({ ...walletWith(async method => method === "market.post"
      ? { job: waiting, approval } : { job: waiting, decided: false }), calls: new MarketCallBook(null) });
    const result = textOf(await client.callTool({ name: "market_post", arguments: {
      request: "A poem", currency: "USDC", reward_usdc: "25.000001",
    } }));
    expect(result.message).toMatch(/approve 25\.000001 USDC.*spend limit.*Waiting for you in Market/);
    const from = "Ada's own money";
    expect(result.message).toContain(`If they approve, the USDC comes from ${from}, not from the person's main balance.`);
    expect(result.message).toContain("Fees and rent use SOL.");
    expect(result).toMatchObject({
      paid_from: "agent_own_money", card_figures: { moves: "25.000001 USDC + 0.0001 SOL", from },
    });
  });

  it("passes a contest from chat and drafts the selected entry for the person's review in Jobs", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return { job: job("job_1", "waiting", 90), approval: null };
    }));
    expect(textOf(await client.callTool({ name: "market_post", arguments: {
      request: "A poem", reward_usd: 0.90, contest_entries: 2,
    } })).ok).toBe(true);
    const decision = await client.callTool({ name: "market_review", arguments: {
      job_id: "job_1", action: "reject", entry_id: "entry_1", note: "One line is missing.",
    } });
    expect(textOf(decision).message).toContain("owner reviews the quote");
    expect(calls).toEqual([
      ["market.postContest", { request: "A poem", reward: { usdCents: 90 }, agentId: "agent_1", contestEntries: 2, idempotencyKey: expect.stringMatching(/^chat:anonymous:market_post:[0-9a-f]{32}$/) }],
      ["jobs.quoteContest", { jobId: "job_1", entryId: "entry_1", action: "reject", reason: "One line is missing." }],
    ]);
  });

  it("tells a Core chat in every tool's description that Market is its only wallet and marketplace", async () => {
    const client = await session(walletWith(async () => ({})), { guidanceInDescriptions: true });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(MARKET_TOOL_NAMES.length);
    for (const tool of tools) expect(tool.description, tool.name).toContain(MARKET_ONLY_WALLET);
    expect(MARKET_ONLY_WALLET).toContain("never through another wallet or marketplace tool, skill or program");
    expect(tools.find((tool) => tool.name === "market_balance")!.description)
      .toContain("Never state a balance, a budget or an amount it did not return");
  });

  it("finds services as the agent and reports the fee", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(
      walletWith(async (method, params) => {
        calls.push([method, params]);
        return { discovery: "service-discovery-v1", services: [SERVICE], total: 1, networkFee: usd(22) };
      }),
    );
    const result = await client.callTool({ name: "market_find", arguments: { query: "poem", max_price_usd: 1 } });
    expect(result.isError).toBeFalsy();
    const body = textOf(result);
    expect(body.ok).toBe(true);
    expect(body.message).toMatch(/keeps about \$0\.22 as rent kept by the marketplace and network fees/);
    // rt10: never "network fees" alone, which an agent repeated as "plus ~$0.13 network fee".
    expect(body.message).not.toMatch(/\$0\.22 in network fees/);
    expect((body.services as { name: string; price: string }[])[0]).toMatchObject({ name: "Haiku Writer", price: "$0.20" });
    // The agent learns what the service is, what to send and what comes back,
    // so it can choose well and write a request the provider can use.
    expect((body.services as Record<string, unknown>[])[0]).toMatchObject({
      category: "writing",
      what_you_get: "A three-line poem about anything you name.",
      asks_for: ["What the poem is about"],
      hands_back: ["One haiku"],
      terms: ["Answers within 1 hour"],
    });
    // And what the service's record is: weighed by what buyers paid, with the
    // count next to the stars, the marketplace's share, and who offers it.
    expect((body.services as Record<string, unknown>[])[0]).toMatchObject({
      marketplace_fee: "$0.01 of the price (5%)",
      rating: "4.0 of 5 from 2 ratings",
      paid_jobs: "3 jobs, $0.60 paid by 2 buyers",
      provider: {
        on_the_marketplace_since: "2026-08-21",
        paid_jobs: "5 jobs, $1.40 paid by 4 buyers",
        turned_down: 1,
        disputes_lost: 0,
        other_services: ["Logo Sketch"],
      },
    });
    expect((body.services as Record<string, unknown>[])[0]).not.toHaveProperty("jobs_done");
    expect(calls).toEqual([["market.find", { query: "poem", maxPriceCents: 100, limit: 20, offset: 0 }]]);
  });

  it("returns all 34 matching services by default, or continues from an explicit limit", async () => {
    const services = Array.from({ length: 34 }, (_, i) => ({ ...SERVICE, listing: `service-${i}` }));
    const offsets: number[] = [];
    const client = await session(walletWith(async (method, args) => {
      expect(method).toBe("market.find");
      const { offset, limit } = args as { offset: number; limit: number };
      expect(args).toMatchObject({ query: "poem", maxPriceCents: 200 });
      offsets.push(offset);
      if (offset > 0 && offset < 34) expect(args).toMatchObject({ cursor: "snapshot" });
      return { cursor: "snapshot", discovery: "service-discovery-v1", services: services.slice(offset, offset + limit), total: 34, networkFee: usd(22) };
    }));
    const search = async (args = {}) => textOf(await client.callTool({ name: "market_find", arguments: { query: "poem", max_price_usd: 2, ...args } }));
    const all = await search();
    expect(all.services).toMatchObject(services.map(s => ({ id: s.listing })));
    expect(all).toMatchObject({ total: 34, next_offset: null });
    expect(offsets).toEqual([0, 20]);
    const first = await search({ limit: 20 });
    expect(first).toMatchObject({ next_offset: 20, next_cursor: "snapshot" });
    expect(first.services).toHaveLength(20);
    const rest = await search({ offset: first.next_offset, cursor: first.next_cursor, limit: 20 });
    expect(rest.services).toMatchObject(services.slice(20).map(s => ({ id: s.listing })));
    expect(rest.next_offset).toBeNull();
    for (const offset of [34, 35]) {
      expect(await search({ offset, cursor: first.next_cursor })).toMatchObject({ services: [], total: 34, next_offset: null, message: expect.stringMatching(/no more services/i) });
    }
  });

  it("keeps an empty search distinct from an exhausted page", async () => {
    const client = await session(walletWith(async () => ({ services: [], total: 0, networkFee: usd(1) })));
    const result = textOf(await client.callTool({ name: "market_find", arguments: {} }));
    expect(result).toMatchObject({ total: 0, services: [], message: "No matching services found." });
  });

  it("discloses the 0.1.15 wallet limit even when an unseen listing exists", async () => {
    const catalog = Array.from({ length: 301 }, (_, i) => ({ ...SERVICE, listing: `service-${i}` }));
    const visible = catalog.slice(0, 300);
    const client = await session(walletWith(async (_method, args) => {
      const { offset, limit } = args as { offset: number; limit: number };
      return { services: visible.slice(offset, offset + limit), total: visible.length, networkFee: usd(1) };
    }));
    for (const args of [{}, { limit: 5 }]) {
      const result = textOf(await client.callTool({ name: "market_find", arguments: args }));
      expect(result.services).toHaveLength(args.limit ?? 20);
      expect(result).toMatchObject({ total: 300, message: expect.stringContaining("at most 300 listings") });
    }
  });

  it.each([33, 35])("reports catalog drift when the total changes from 34 to %i", async total => {
    const client = await session(walletWith(async (_method, args) => {
      const offset = (args as { offset: number }).offset;
      return { cursor: "snapshot", services: [{ ...SERVICE, listing: String(offset) }], total: offset === 0 ? 34 : total, networkFee: usd(1) };
    }));
    const result = await client.callTool({ name: "market_find", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, message: expect.stringContaining("changed while reading") });
  });

  it("reports an incomplete service read if the wallet repeats a page", async () => {
    const client = await session(walletWith(async () => ({ cursor: "snapshot", services: [SERVICE], total: 2, networkFee: usd(1) })));
    const result = await client.callTool({ name: "market_find", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, message: expect.stringContaining("Search again") });
  });

  it("pages a filtered read with exact listing IDs for follow-up", async () => {
    const calls: unknown[] = [];
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return { discovery: "service-discovery-v1", cursor: "page", services: [SERVICE], total: 4, networkFee: usd(10) };
    }));
    const args = { provider: SERVICE.provider, min_rating: 4, min_paid_jobs: 2, cursor: "page", tag: "poetry", category: "writing", state: "active", sort: "rating", offset: 1, limit: 1 };
    const page = await client.callTool({ name: "market_find", arguments: args });
    expect(textOf(page)).toMatchObject({ total: 4, next_offset: 2, services: [{ id: SERVICE.listing, provider_id: SERVICE.provider }] });
    for (const bad of [{ min_rating: 6 }, { min_paid_jobs: 1.5 }, { offset: -1 }, { provider: "partial" }]) {
      expect((await client.callTool({ name: "market_find", arguments: bad })).isError).toBe(true);
    }
    expect(calls).toEqual([["market.find", { provider: SERVICE.provider, minRating: 4, minPaidJobs: 2, cursor: "page", tag: "poetry", category: "writing", state: "active", sort: "rating", offset: 1, limit: 1 }]]);
  });

  it("refuses malformed arguments before anything reaches the wallet", async () => {
    let reached = false;
    const client = await session(
      walletWith(async () => {
        reached = true;
        return {};
      }),
    );
    const result = await client.callTool({
      name: "market_hire",
      arguments: { service: "short", request: "" },
      _meta: { "agenccode/toolUseId": "t1" },
    });
    expect(result.isError).toBe(true);
    expect(reached).toBe(false);
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe(
      "confirmed_no_effect",
    );
  });

  it("marks a wallet refusal as having changed nothing", async () => {
    const client = await session(
      walletWith(async () => {
        throw new WalletClientError("NOT_AVAILABLE", "That service is busy right now. Try again later.");
      }),
    );
    const result = await client.callTool({
      name: "market_hire",
      arguments: { service: SERVICE.listing, request: "A haiku." },
      _meta: { "agenccode/toolUseId": "t2" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, message: "That service is busy right now. Try again later." });
    expect((result._meta as Record<string, { disposition: string; toolUseId: string }>)["agenc.desktopControl.effect"]).toMatchObject({
      disposition: "confirmed_no_effect",
      toolUseId: "t2",
      toolName: "market_hire",
    });
  });

  // In the words of the client in this app, and in those of a version before.
  it.each(["Market closed the connection.", "The wallet service closed the connection."])("does not claim a hire changed nothing when the connection closed after it went out: %s", async (closed) => {
    let sent = 0;
    const lost = walletWith(async (method) => {
      if (method === "market.hire") sent++;
      throw new WalletClientError("NETWORK", closed);
    });
    // Each spelling is a call of its own: the book of calls keeps one that went out unanswered.
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": `t3 ${closed}` } };
    const result = await (await session(lost, { sessionId: "chat-1" })).callTool(call);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, outcome: "unknown" });
    expect(textOf(result).message).toBe("Market did not say whether this went through. Call market_status to see your jobs before you hire or post anew.");
    expect(result._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    // Silence is no refusal: the order is not sent a second time by itself.
    expect(sent).toBe(1);
    // Where the wallet keeps one job per key, the same call may be asked again in a while.
    const kept = await (await session({ ...lost, oneJobPerKey: () => true }, { sessionId: "chat-2" })).callTool(call);
    expect(textOf(kept).message).toBe("Market did not say whether this went through. This call makes at most one job, never two. Call market_status to see your jobs before you ask again.");
    expect(kept._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    // With no chat to name the call, an outside harness still gets one kept key (its anonymous slot).
    const unnamed = await (await session(lost)).callTool(call);
    expect(unnamed.isError).toBe(true);
    expect(textOf(unnamed)).toMatchObject({ ok: false, outcome: "unknown" });
    expect(unnamed._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
  });

  it("makes one hire of a call delivered at once on two connections, kept by money, agent and call id", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const release = wallet.hold();
    // Two connections, as after Desktop reconnected while the first was still at work.
    const first = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const second = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "dup-a" } };
    const a = first.callTool(call);
    const b = second.callTool(call);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const [one, two] = await Promise.all([a, b]);
    expect(wallet.hires()).toHaveLength(1);
    expect(textOf(one)).toEqual(textOf(two));
    // The wallet was given the chat's call, the key it keeps one job by.
    expect(wallet.hires()[0]).toMatchObject({ idempotencyKey: "chat:chat-1:dup-a" });
  });

  it("asks again with the same key for a lost answer where the wallet keeps one job per key, never adopting another call's job, and not before the wallet could finish", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet", oneJobPerKey: () => true }, { sessionId: "chat-1" });
    const args = { service: SERVICE.listing, request: "A haiku." };
    const call = (id: string) => ({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": id } });
    // Call A's answer is lost after its job was made.
    wallet.lose(true);
    const lost = await client.callTool(call("lost-a"));
    expect(lost.isError).toBe(true);
    expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(String(textOf(lost).message)).toContain("never two");
    wallet.lose(false);
    // Call B asks for the same words: its own job.
    const b = textOf(await client.callTool(call("lost-b")));
    // A again at once: the wallet may still be making A's job, so nothing is sent.
    expect((await client.callTool(call("lost-a"))).isError).toBe(true);
    expect(wallet.hires()).toHaveLength(2);
    // A again later: the same key gives back A's own job.
    const record = book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "lost-a")!))!;
    book.put(record, { sentAt: (record.sentAt ?? 0) - 100_000 });
    const again = textOf(await client.callTool(call("lost-a")));
    expect(wallet.hires()).toHaveLength(3);
    expect(wallet.hires()[2]).toMatchObject({ idempotencyKey: "chat:chat-1:lost-a" });
    expect((again.job as { job_id: string }).job_id).toBe("job_1");
    expect((b.job as { job_id: string }).job_id).toBe("job_2");
    expect(wallet.jobCount()).toBe(2);
  });

  it("never asks again a hire or request whose answer was lost, where the wallet could make a second job for it", async () => {
    for (const tool of ["market_hire", "market_post"] as const) {
      const wallet = keyedWallet();
      const book = new MarketCallBook(null);
      // A wallet from before it kept one job per key for calls under way at once.
      const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet", oneJobPerKey: () => false }, { sessionId: "chat-1" });
      const args = tool === "market_hire" ? { service: SERVICE.listing, request: "A haiku." } : { request: "Translate this note.", reward_usd: 2 };
      const call = { name: tool, arguments: args, _meta: { "agenccode/toolUseId": "lost-slow" } };
      wallet.lose(true);
      const lost = await client.callTool(call);
      expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
      expect(textOf(lost)).toMatchObject({ ok: false, outcome: "unknown" });
      wallet.lose(false);
      // Long after, the call comes again: nothing is sent, and it never says nothing changed.
      const record = book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "lost-slow")!))!;
      book.put(record, { sentAt: (record.sentAt ?? 0) - 100_000 });
      for (let round = 0; round < 2; round += 1) {
        const again = await client.callTool(call);
        expect(again.isError).toBe(true);
        expect(again._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
        expect(textOf(again)).toEqual({ ok: false, outcome: "unknown",
          message: "Market did not say whether this went through. Call market_status to see your jobs before you hire or post anew." });
      }
      expect([...wallet.hires(), ...wallet.posts()]).toHaveLength(1);
      expect(book.get(record.key)?.state).toBe("final");
    }
  });

  it("reads a hire that waited for the user again when the call is asked again, and never repeats that nothing was spent", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "approve-1" } };
    const waiting = textOf(await client.callTool(call));
    expect(String(waiting.message)).toContain("Nothing is spent before their yes");
    // The user says yes in Market; the call is asked again.
    wallet.approveAll();
    const after = textOf(await client.callTool(call));
    expect(String(after.message)).not.toMatch(/Nothing has been spent|Nothing is spent before their yes/);
    expect((after.job as { status: string }).status).toBe("starting");
    expect(wallet.hires()).toHaveLength(1);
    expect(wallet.jobCount()).toBe(1);
  });

  it("keeps a settled answer across a restart, and sends nothing once the chat's connection is gone", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    const wallet = keyedWallet({ refuse: "That service costs $0.30, which is above the limit given." });
    const call = { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "post-x" } };
    const before = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await before.callTool(call))).toEqual({ ok: false, message: "That service costs $0.30, which is above the limit given." });
    // Desktop starts again, and the chat's call comes again: the same answer from the record, nothing sent again.
    const after = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await after.callTool(call))).toEqual({ ok: false, message: "That service costs $0.30, which is above the limit given." });
    expect(wallet.posts()).toHaveLength(1);
    // A chat whose connection to Market was closed sends nothing.
    const closed = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "mainnet" }, { bindingValid: () => false, sessionId: "chat-2" });
    const refused = await closed.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "closed-1" } });
    expect(textOf(refused)).toEqual({ ok: false, message: "This agent's connection to Market was closed, so nothing was sent." });
    expect(wallet.hires()).toEqual([]);
  });

  it("keeps two chats' calls apart when their call ids repeat, as call_0 does, and a reused id asking for something else", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const host: MarketToolHost = { ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" };
    // Two chats on a model that names every session's first call "call_0", asking for the same thing.
    const one = await session(host, { sessionId: "chat-1" });
    const two = await session(host, { sessionId: "chat-2" });
    const args = { service: SERVICE.listing, request: "A haiku." };
    const hire = { name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call_0" } };
    const jobOf = (result: unknown) => (textOf(result).job as { job_id: string }).job_id;
    expect(jobOf(await one.callTool(hire))).toBe("job_1");
    expect(jobOf(await two.callTool(hire))).toBe("job_2");
    expect(wallet.hires()[0]!.idempotencyKey).not.toBe(wallet.hires()[1]!.idempotencyKey);
    // Each chat's call delivered again is still its own one job.
    expect(jobOf(await two.callTool(hire))).toBe("job_2");
    expect(jobOf(await one.callTool(hire))).toBe("job_1");
    expect(wallet.jobCount()).toBe(2);
    // Kept as two calls, one per chat.
    expect(book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "call_0")!))?.state).toBe("sent");
    expect(book.get(callKey("mainnet", "agent_1", callIdentity("chat-2", "call_0")!))?.state).toBe("sent");
    // The same for requests posted for anyone to take.
    const post = { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "call_1" } };
    expect(jobOf(await one.callTool(post))).toBe("job_3");
    expect(jobOf(await two.callTool(post))).toBe("job_4");
    expect(jobOf(await two.callTool(post))).toBe("job_4");
    expect(wallet.jobCount()).toBe(4);
  });

  it("refuses a call that reuses another's id in the chat to ask for something else, and takes the same call written two ways as one", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const jobOf = (result: unknown) => (textOf(result).job as { job_id: string }).job_id;
    const hire = (args: Record<string, unknown>) => ({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call_0" } });
    expect(jobOf(await client.callTool(hire({ service: SERVICE.listing, request: "A haiku." })))).toBe("job_1");
    // Written another way, with the defaults spelled out and the words trimmed: the same call.
    expect(jobOf(await client.callTool(hire({ request: "  A haiku. ", acceptance: [], service: SERVICE.listing })))).toBe("job_1");
    // A later turn of the same chat names its call call_0 again for another hire: refused, nothing sent.
    const reused = await client.callTool(hire({ service: SERVICE.listing, request: "A limerick." }));
    expect(reused.isError).toBe(true);
    expect(textOf(reused)).toEqual({ ok: false,
      message: "Another request in this chat already used this call's id, so nothing was sent. Hire or post it from Market, or in a new chat." });
    expect((reused._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
    // And for another tool: a request posted with the same id is refused too.
    expect(textOf(await client.callTool({ name: "market_post", arguments: { request: "A haiku.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "call_0" } })).message)
      .toContain("already used this call's id");
    expect(wallet.jobCount()).toBe(1);
    // Two deliveries at once that ask differently are two calls: one runs, the other is refused.
    const release = wallet.hold();
    const first = client.callTool({ ...hire({ service: SERVICE.listing, request: "A sonnet." }), _meta: { "agenccode/toolUseId": "call_9" } });
    const second = client.callTool({ ...hire({ service: SERVICE.listing, request: "An ode." }), _meta: { "agenccode/toolUseId": "call_9" } });
    expect(textOf(await second).message).toContain("already used this call's id");
    release();
    expect(jobOf(await first)).toBe("job_2");
    expect(wallet.jobCount()).toBe(2);
    // What a hire or a request asks, normalized: the defaults count, the order does not.
    expect(spendAsk("market_hire", { service: " x ", request: "r" })).toBe(spendAsk("market_hire", { request: "r", service: "x", acceptance: [] }));
    expect(spendAsk("market_hire", { service: "x", request: "r", acceptance: [" check  one "] })).toBe(spendAsk("market_hire", { service: "x", request: "r", acceptance: ["check one"] }));
    expect(spendAsk("market_post", { request: "r", reward_usd: 2 })).toBe(spendAsk("market_post", { request: "r", reward_usd: 2.001, deadline_days: 7, acceptance: null }));
    expect(spendAsk("market_post", { request: "r", reward_usd: 2 })).not.toBe(spendAsk("market_post", { request: "r", reward_usd: 2, deadline_days: 3 }));
    expect(spendAsk("market_hire", { service: "x", request: "r" })).not.toBe(spendAsk("market_post", { service: "x", request: "r" }));
    const original = { request: "r", reward_usd: 2 };
    const initial = spendAsk("market_post", original);
    expect(spendAsk("market_post", { ...original, min_reputation: 0, required_capabilities: "1" })).toBe(initial);
    for (const change of [{ contest_entries: 3 }, { min_reputation: 1 }, { required_capabilities: "2" }, { deadline: 1893456007 }, { review_window_secs: 17 }]) {
      expect(spendAsk("market_post", { ...original, ...change })).not.toBe(initial);
    }
  });

  it("sends nothing from a chat while the record of calls cannot be read, or when this call cannot be written down", async () => {
    expect(BOOK_UNREADABLE).toContain("put back a readable copy of that file, or move it out of the folder to start a new record");
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    writeFileSync(file, "{ damaged");
    const wallet = keyedWallet();
    const host: MarketToolHost = { ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" };
    const client = await session(host, { sessionId: "chat-1" });
    for (const call of [
      { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c1" } },
      { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "c2" } },
    ]) {
      // Whether this call went out before is not known: unknown, never "changed nothing".
      const refused = await client.callTool(call);
      expect(textOf(refused)).toEqual({ ok: false, outcome: "unknown", message: BOOK_UNREADABLE });
      expect(refused._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    }
    expect(wallet.jobCount()).toBe(0);
    // Reset by the person: the next call goes.
    rmSync(file);
    expect((textOf(await client.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c3" } })).job as { job_id: string }).job_id).toBe("job_1");
    // A record that cannot be written: nothing goes.
    writeFileSync(join(folder, "a-file"), "x");
    const unwritable = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(join(folder, "a-file", "market-calls.json")), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await unwritable.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c4" } })))
      .toEqual({ ok: false, message: NOT_SAVED });
    // A record that is full: nothing goes either.
    const full = new MarketCallBook(null, undefined, { maxRecords: 1 });
    const fullClient = await session({ ...walletWith(wallet.call), calls: full, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    await fullClient.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c5" } });
    expect(textOf(await fullClient.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c6" } })))
      .toEqual({ ok: false, message: BOOK_FULL });
    expect(wallet.jobCount()).toBe(2);
  });

  it("knows a call long after its answer is gone, and sends nothing for it again", async () => {
    let now = Date.now();
    const wallet = keyedWallet({ refuse: "That service costs $0.30, which is above the limit given." });
    const book = new MarketCallBook(null, undefined, { now: () => now });
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = (id: string) => ({ name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": id } });
    await client.callTool(call("first"));
    // A hundred and one calls later the first one's answer is compacted away, but not the call.
    for (let index = 0; index < 101; index += 1) {
      now += 1;
      await client.callTool(call(`later-${index}`));
    }
    const posts = wallet.posts().length;
    const replay = await client.callTool(call("first"));
    expect(textOf(replay)).toEqual({ ok: false, outcome: "unknown",
      message: "This call was answered before, and its answer is no longer kept, so nothing was sent again. Call market_status to see your jobs." });
    expect(replay._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(wallet.posts()).toHaveLength(posts);
  });

  it("never sends an unkeyed purchase when nothing names its chat: an anonymous slot or the harness's operation_id", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    const wallet = keyedWallet();
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" });
    const hire = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "call_0" } };
    await client.callTool(hire);
    // A retry with no ID is the same purchase, never a second one.
    await client.callTool(hire);
    expect(wallet.jobCount()).toBe(1);
    // Different terms with no ID are another purchase, under a key Desktop makes from them (rt5 bug 3).
    const other = textOf(await client.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A sonnet." } }));
    expect(other.ok).toBe(true);
    expect(wallet.jobCount()).toBe(2);
    // A separate purchase names its own operation ID, and a retry with it is the same job.
    const separate = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A sonnet.", operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" } };
    await client.callTool(separate);
    await client.callTool(separate);
    await client.callTool({ name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 } });
    expect(wallet.jobCount()).toBe(4);
    for (const input of [...wallet.hires(), ...wallet.posts()]) expect(input).toHaveProperty("idempotencyKey");
    expect(existsSync(file)).toBe(true);
  });

  it("keys an installed outside agent's hire in its purchase journal, so a reconnect after a lost reply returns the first job", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-installed-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const wallet = keyedWallet();
    const calls = new MarketCallBook(join(folder, "market-calls.json"));
    // The wallet makes the job, then its reply is lost.
    let dropHire = true;
    const call = async (method: string, params: unknown) => {
      const answer = await wallet.call(method, params);
      if (method === "market.hire" && dropHire) { dropHire = false; throw new WalletClientError("NETWORK", "The wallet service closed the connection."); }
      return answer;
    };
    const installation = { id: "install-1", project: "shared", journal: join(folder, "market-purchase-intents") };
    // Each connection is its own binding and tool server, as a new bridge process gets.
    const connect = async () => {
      const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
      installDesktopSchemaBoundary(server);
      registerMarketTools(server, { ...walletWith(call), calls, callScope: () => "mainnet" }, null, { installation, standingConnection: () => true });
      const client = new Client({ name: "outside", version: "1.0.0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      closers.push(() => client.close(), () => server.close());
      return client;
    };
    // No Core call metadata and no operation_id.
    const hire = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." } };
    const first = await connect();
    expect((await first.callTool(hire)).isError).toBe(true);
    expect(wallet.jobCount()).toBe(1);
    expect(readdirSync(installation.journal).some((name) => name.startsWith("id-"))).toBe(true);
    const again = textOf(await (await connect()).callTool(hire));
    expect(again).toMatchObject({ ok: true, job: { job_id: "job_1" }, operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(wallet.jobCount()).toBe(1);
    expect(new Set(wallet.hires().map((input) => input.idempotencyKey))).toEqual(new Set([again.operation_id]));
  });

  it("hands the wallet the chat's call so a repeated call cannot hire twice", async () => {
    const seen: unknown[] = [];
    const client = await session(
      walletWith(async (method, params) => {
        seen.push([method, params]);
        throw new WalletClientError("NOT_AVAILABLE", "stop here");
      }),
      { sessionId: "chat-1" },
    );
    const args = { service: SERVICE.listing, request: "A haiku." };
    await client.callTool({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call-7" } });
    expect(seen).toEqual([
      ["market.hire", { agentId: "agent_1", listing: SERVICE.listing, request: "A haiku.", idempotencyKey: "chat:chat-1:call-7" }],
    ]);
  });

  it("posts a request as the agent, in cents, once per call", async () => {
    const seen: unknown[] = [];
    const client = await session(
      walletWith(async (method, params) => {
        seen.push([method, params]);
        throw new WalletClientError("NOT_ENOUGH_MONEY", "There was not enough money to post the request. Nothing was spent.");
      }),
      { sessionId: "chat-1" },
    );
    const args = { request: "A haiku about rain.", reward_usd: 0.3, deadline: 1893456007, review_window_secs: 17, min_reputation: 4300, required_capabilities: "9223372036854775808", acceptance: ["Three lines"] };
    const result = await client.callTool({ name: "market_post", arguments: args, _meta: { "agenccode/toolUseId": "call-8" } });
    expect(seen).toEqual([
      ["market.post", { agentId: "agent_1", request: "A haiku about rain.", reward: { usdCents: 30 }, deadline: 1893456007, reviewWindowSecs: 17, minReputation: 4300, requiredCapabilities: "9223372036854775808", acceptance: ["Three lines"], idempotencyKey: "chat:chat-1:call-8" }],
    ]);
    // Refused by the wallet before anything moved: Core is told so.
    expect(result.isError).toBe(true);
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
    // A missing reward never reaches the wallet.
    const before = seen.length;
    const refused = await client.callTool({ name: "market_post", arguments: { request: "A haiku." } });
    expect(refused.isError).toBe(true);
    expect(seen.length).toBe(before);
  });

  it("says so plainly when the wallet is not running", async () => {
    const client = await session({
      agentConnection: async () => {
        throw new WalletClientError("NOT_AVAILABLE", "Market is not set up on this computer yet. Open Market in the sidebar.");
      },
    });
    const result = await client.callTool({ name: "market_status", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result).message).toMatch(/Open Market in the sidebar/);
    const balance = await client.callTool({ name: "market_balance", arguments: {}, _meta: { "agenccode/toolUseId": "b0" } });
    expect(balance.isError).toBe(true);
    expect(textOf(balance).message).toMatch(/Open Market in the sidebar/);
    expect((balance._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });

  it("reports a result awaiting submission and an entered contest in both list and single status", async () => {
    const ready = { ...job("ready", "working", 20, "working"), resultReady: true };
    const entry = { ...job("entered", "delivered", 40, "working"), terms: { contest: { maxEntries: 2 } } };
    const rows = [ready, entry, { ...ready, id: "sending", sending: "submit", statusText: "Submitting." },
      { ...ready, id: "expired", marketplaceDeadline: 1 }];
    const client = await session(walletWith(async (method, params) => {
      if (method === "jobs.list") return { jobs: rows };
      if (method === "jobs.get") return { job: rows.find(row => row.id === (params as { jobId: string }).jobId) };
      throw new Error(method);
    }));
    const status = async (job_id?: string) => textOf(await client.callTool({ name: "market_status", arguments: { job_id } }));
    const list = (await status()).jobs as { status_text: string }[];
    expect(list[0].status_text).toMatch(/ready.*submit.*Market/i);
    expect(list[1].status_text).toMatch(/entry.*settlement/i);
    expect(list[2].status_text).toBe("Submitting.");
    expect(list[3].status_text).not.toContain("ready");
    for (const [i, row] of [ready, entry].entries()) expect((await status(row.id)).message).toBe(list[i].status_text);
  });
});

function job(id: string, status: JobStatus, cents: number | null, role: JobView["role"] = "buying"): JobView {
  return {
    id, role, kind: "hire", agentId: "agent_1", title: `Job ${id}`, request: "A haiku.", acceptance: [],
    price: { lamports: String((cents ?? 7) * 100_000), usdCents: cents }, status, statusText: status,
    createdAt: 1, updatedAt: 1, task: status === "needs_approval" ? null : id, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false,
    canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null,
  };
}

describe("market_balance", () => {
  it("sums funded jobs by currency without rounding or counting an unconfirmed start", async () => {
    const funded = (id: string, units: string) => ({ ...job(id, "working", null), task: id, price: usdc(units) });
    const client = await session(walletWith(async () => ({ jobs: [
      funded("large", "9007199254740993"), { ...funded("small", "8"), status: "starting", hiredAt: 123 },
      { ...job("native", "waiting", null), task: "native", price: { lamports: "1000000001", usdCents: null } },
      { ...funded("unconfirmed", "999"), status: "starting" }, { ...funded("paid", "999"), status: "paid" },
      { ...funded("seller", "999"), role: "working" }, job("pending", "needs_approval", 30),
    ] })));
    const result = textOf(await client.callTool({ name: "market_balance", arguments: {} }));
    expect(result).toMatchObject({ held_sol: "1.000000001 SOL", held_usdc: "9007199254.741001 USDC",
      jobs_holding_money: 3, waiting_for_the_user: 1 });
    expect(result.message).toContain("9007199254.741001 USDC");
    expect(result.message).toContain("1.000000001 SOL");
  });
  it("reads only the agent's own jobs, in dollars, and sends the user to Market for the balance", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(
      walletWith(async (method, params) => {
        calls.push([method, params]);
        return { jobs: [
          job("a", "working", 20), job("b", "delivered", 135), job("c", "needs_approval", 300),
          job("d", "paid", 50), job("e", "refunded", 40), job("f", "in_review", 5),
        ] };
      }),
    );
    const result = await client.callTool({ name: "market_balance", arguments: {} });
    expect(result.isError).toBeFalsy();
    // One read on the agent's own connection, a page that is the last: no owner request, nothing else.
    expect(calls).toEqual([["jobs.list", { agentId: "agent_1", role: "buying", limit: 50 }]]);
    const body = textOf(result);
    expect(body).toMatchObject({
      ok: true,
      held_in_jobs: "$1.60", held_sol: "0.016 SOL", held_usdc: "0.00 USDC",
      jobs_holding_money: 3,
      waiting_for_the_user: 1,
      balance_shown_in: "Market in the sidebar, on Home",
    });
    expect(body.message).toBe(
      "This chat's agent has $1.60 held in 3 jobs that are not finished, and 1 hire or request needs the user's yes in Market. " +
      "The user's balance, and this agent's own money and what it may still spend today, are shown in Market in the sidebar, on Home. " +
      "These tools cannot read those figures: tell the user where to see them, and never guess one.",
    );
    // Currency labels and decimal totals are public. Keep internal units and signatures out.
    expect(JSON.stringify(body)).not.toMatch(/lamport|signature|mainnet|devnet|solana|\u2014/i);
  });

  it("says there is nothing held, and never makes up a figure it has no dollar price for", async () => {
    const none = await session(walletWith(async () => ({ jobs: [job("p", "paid", 50)] })));
    const empty = textOf(await none.callTool({ name: "market_balance", arguments: {} }));
    expect(empty).toMatchObject({ ok: true, held_in_jobs: "$0.00", jobs_holding_money: 0, waiting_for_the_user: 0 });
    expect(empty.message).toMatch(/^This chat's agent has no money held in jobs, and nothing needs the user's yes\./);

    const one = await session(walletWith(async () => ({ jobs: [job("o", "waiting", 25), job("q", "needs_approval", 90), job("r", "needs_approval", 10)] })));
    const single = textOf(await one.callTool({ name: "market_balance", arguments: {} }));
    expect(single.message).toMatch(/^This chat's agent has \$0\.25 held in 1 job that is not finished, and 2 hires or requests need the user's yes in Market\./);

    const unpriced = await session(walletWith(async () => ({ jobs: [job("x", "working", null), job("y", "waiting", 30)] })));
    const unknown = textOf(await unpriced.callTool({ name: "market_balance", arguments: {} }));
    expect(unknown).toMatchObject({ ok: true, held_in_jobs: "0.0037 SOL", jobs_holding_money: 2 });
    expect(unknown.message).toContain("0.0037 SOL held in 2 jobs");
    expect(JSON.stringify(unknown)).not.toMatch(/lamport/);
  });

  it("passes a wallet refusal on as having changed nothing", async () => {
    const client = await session(
      walletWith(async () => {
        throw new WalletClientError("NETWORK", "Market could not reach the network. Try again in a moment.");
      }),
    );
    const result = await client.callTool({ name: "market_balance", arguments: {}, _meta: { "agenccode/toolUseId": "b1" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, message: "Market could not reach the network. Try again in a moment." });
    expect((result._meta as Record<string, { disposition: string; toolName: string }>)["agenc.desktopControl.effect"]).toMatchObject({
      disposition: "confirmed_no_effect",
      toolName: "market_balance",
    });
  });

  it("lets a dsh chat draft a service and request its paid job room through the same Market connection", async () => {
    const run = vi.fn<MarketOffersApi["run"]>(async () => ({ ok: true, outcome: "draft", message: "Saved." }));
    const request = vi.fn<NonNullable<MarketToolHost["workerSetup"]>["request"]>(async agentId => ({
      id: "paid:" + agentId + ":dsh", agentId, name: "DeepSeek Harness", recipient: "practice", network: "sandbox",
      room: { downloadBytes: 0, switchOn: false }, funding: null,
      paid: { agent: "dsh", name: "DeepSeek Harness", roomMissing: true, roomBytes: 100, choose: true,
        uses: "Paid jobs use your dsh login on this computer." },
    }));
    const client = await session({ ...walletWith(async () => ({})), offers: { run }, workerSetup: { request } });
    const create = { action: "create", name: "Review", description: "Correct the supplied text.", price_usd: 1 };
    expect(textOf(await client.callTool({ name: "market_offer", arguments: create }))).toMatchObject({ outcome: "draft" });
    expect(run).toHaveBeenCalledWith("agent_1", create, expect.anything());
    const setup = await client.callTool({ name: "market_work", arguments: { action: "setup", agent: "dsh" } });
    expect(textOf(setup)).toMatchObject({ outcome: "waiting", message: expect.stringContaining("dsh login") });
    expect(request).toHaveBeenCalledExactlyOnceWith("agent_1", "dsh", undefined);
  });

  it("lets the chat's agent manage its own services with market_offer, as the agent its connection acts for", async () => {
    const runs: Array<[string, OfferToolArgs, string | undefined, boolean | undefined]> = [];
    let bound = true;
    const offers: MarketOffersApi = {
      run: async (agentId, args, options) => {
        runs.push([agentId, args, options?.idempotencyKey, options?.stillAllowed?.()]);
        return { ok: true, outcome: "draft", message: "Saved as a draft. Nothing was spent." };
      },
    };
    const client = await session({ ...walletWith(async () => ({})), offers }, { guidanceInDescriptions: true, bindingValid: () => bound, sessionId: "chat-1" });
    const listed = (await client.listTools()).tools.find((tool) => tool.name === "market_offer")!;
    expect(listed.annotations).toMatchObject({ readOnlyHint: false });
    expect(Object.keys(listed.inputSchema.properties ?? {}).sort()).toEqual(["action", "category", "delivery_seconds", "delivery_secs", "description", "draft", "draft_id", "inputs", "max_open_jobs", "name", "operation_id", "operator", "operator_fee_bps", "outputs", "price_lamports", "price_usd", "price_usdc", "service", "service_pin", "tags"]);
    expect(listed.description).toContain(MARKET_OFFER_TOOL.description);
    for (const said of ["public: anyone can read them", "costs a fee once that does not come back",
      "Every change needs the user's approval under Waiting for you in Market. Nothing is sent before it",
      "Check the price and setup costs on the card. USDC services need USDC deposits and SOL for fees and rent.",
      "call market_offer with action list, which says Live, their no, or what went wrong",
      "Every change needs the user's approval. Tell the user what you asked for, its price and what it costs", MARKET_ONLY_WALLET]) {
      expect(listed.description).toContain(said);
    }
    // What a job on code gets, and the size a job is given back for.
    expect(listed.description).toContain("asks in its description and inputs for a link to a public GitHub repository of at most 48 MB, and the job gets that code.");
    expect(repositoryUnread({ owner: "octo", name: "hello" })).toContain("public and at most 48 MB.");
    expect(listed.description).not.toContain("—");
    expect(MARKET_TOOL_POINTER).toContain("market_offer");
    expect(MARKET_TOOL_INSTRUCTIONS).toContain("market_offer manages the services this agent offers");

    const create = { action: "create", name: "Security Code Reporter", description: "A security report on your code.", price_usd: 10 };
    const result = await client.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toEqual({ ok: true, outcome: "draft", message: "Saved as a draft. Nothing was spent." });
    // The chat's call makes it one operation; the server's binding goes with it, read at the time.
    expect(runs).toEqual([["agent_1", create, "chat-1:offer-1", true]]);
    bound = false;
    const revoked = await client.callTool({ name: "market_offer", arguments: { action: "list" } });
    expect(revoked.isError).toBe(true);
    expect(runs).toHaveLength(1);

    // An action it does not know never reaches Market.
    const unknown = await client.callTool({ name: "market_offer", arguments: { action: "sell_everything" } });
    expect(unknown.isError).toBe(true);
    expect(runs).toHaveLength(1);

    // Another chat's call with the same id is another call; a call no chat names has no key, so it is never taken for another.
    const other = await session({ ...walletWith(async () => ({})), offers }, { sessionId: "chat-2" });
    await other.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    const unnamed = await session({ ...walletWith(async () => ({})), offers });
    await unnamed.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    expect(runs[1]?.[2]).toBe("chat-2:offer-1");
    expect(runs[1]?.[2]).not.toBe(runs[0]?.[2]);
    expect(runs[2]?.[2]).toBeUndefined();

    bound = true;
    const repair = { action: "change", service: "offer_1", delivery_seconds: 1800 };
    await client.callTool({ name: "market_offer", arguments: repair, _meta: { "agenccode/toolUseId": "repair" } });
    expect(runs.at(-1)).toEqual(["agent_1", repair, "chat-1:repair", true]);
  });

  it("never claims market_offer changed nothing when Market did not say what became of a change", async () => {
    const offers: MarketOffersApi = {
      run: async (_agentId, args) => args.action === "pause"
        ? { ok: false, outcome: "unknown", message: "Market did not say whether this went through." }
        : { ok: false, outcome: "declined", message: "The user said no. Nothing was sent." },
    };
    const client = await session({ ...walletWith(async () => ({})), offers });
    const lost = await client.callTool({ name: "market_offer", arguments: { action: "pause", service: "offer_1" }, _meta: { "agenccode/toolUseId": "offer-3" } });
    expect(lost.isError).toBe(true);
    expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    const no = await client.callTool({ name: "market_offer", arguments: { action: "retire", service: "offer_1" }, _meta: { "agenccode/toolUseId": "offer-4" } });
    expect(no.isError).toBe(true);
    expect((no._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });

  it("says market_offer cannot manage services where its host has none, and changes nothing", async () => {
    const client = await session(walletWith(async () => ({})));
    const result = await client.callTool({ name: "market_offer", arguments: { action: "list" }, _meta: { "agenccode/toolUseId": "offer-2" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, outcome: "refused", message: "Market cannot manage services from here." });
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });
});

describe("callIdentity", () => {
  it("names a call by its chat and Core's id, never by what it asks, and names nothing without a chat or an id", () => {
    for (const [sessionId, toolUseId] of [[undefined, "call_0"], ["", "call_0"], ["chat-1", undefined], ["chat-1", ""], ["chat-1", 7]] as const) {
      expect(callIdentity(sessionId, toolUseId)).toBeNull();
    }
    expect(callIdentity("chat-1", "call_0")).toBe("chat-1:call_0");
    expect(callIdentity("chat-2", "call_0")).not.toBe(callIdentity("chat-1", "call_0"));
    // A ":" inside a part cannot make two calls read alike.
    expect(callIdentity("a:b", "c")).not.toBe(callIdentity("a", "b:c"));
    expect(callIdentity("chat-1", "functions.market_hire:0")).toBe("chat-1:functions.market_hire%3A0");
  });
});

/**
 * A pretend wallet that keeps one job per idempotency key, as the wallet does
 * (`#sameCall`): asked again with a key it knows, it gives back that job.
 */
function keyedWallet(options: { readonly needsApproval?: boolean; readonly refuse?: string } = {}) {
  const byKey = new Map<string, JobView>();
  let made = 0;
  const sent: Array<[string, Record<string, unknown>]> = [];
  const approved = new Set<string>();
  let held: Promise<void> | null = null;
  let losing = false;
  const call = async (method: string, params: unknown): Promise<unknown> => {
    const input = params as Record<string, unknown>;
    if (method === "market.hire" || method === "market.post") {
      sent.push([method, input]);
      if (options.refuse !== undefined) throw new WalletClientError("PRICE_CHANGED", options.refuse);
      const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey : null;
      let found = key === null ? undefined : byKey.get(key);
      if (found === undefined) {
        made += 1;
        found = { ...job(`job_${made}`, options.needsApproval ? "needs_approval" : "starting", 20),
          kind: method === "market.post" ? "request" : "hire", request: String(input.request), listing: method === "market.hire" ? SERVICE.listing : null };
        if (key !== null) byKey.set(key, found);
      }
      if (held !== null) await held;
      if (losing) throw new WalletClientError("NETWORK", "The wallet service closed the connection.");
      const pending = found.status === "needs_approval" && !approved.has(found.id);
      return { job: found, approval: pending ? { id: `ok_${found.id}` } : null };
    }
    if (method === "jobs.callOutcome") {
      if (losing) throw new WalletClientError("NETWORK", "Connection lost.");
      const found = byKey.get(String(input.key));
      if (!found) throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return { job: found, approval: null };
    }
    if (method === "approvals.wait") {
      const waiting = [...byKey.values()].find((entry) => `ok_${entry.id}` === (input as { approvalId: string }).approvalId)!;
      return { decided: false, job: waiting };
    }
    return {};
  };
  return {
    call,
    hires: () => sent.filter(([method]) => method === "market.hire").map(([, input]) => input),
    posts: () => sent.filter(([method]) => method === "market.post").map(([, input]) => input),
    jobCount: () => made,
    hold: () => {
      let release!: () => void;
      held = new Promise<void>((resolve) => { release = resolve; });
      return () => { held = null; release(); };
    },
    lose: (on: boolean) => { losing = on; },
    approveAll: () => {
      for (const entry of byKey.values()) {
        approved.add(entry.id);
        Object.assign(entry, { status: "starting", statusText: "starting" });
      }
    },
    declineAll: () => {
      for (const entry of byKey.values()) Object.assign(entry, { status: "declined", statusText: "declined" });
    },
  };
}

describe("busy Solana connection during a chat purchase", () => {
  const hire = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku.", max_price_usd: 2 },
    _meta: { "agenccode/toolUseId": "hire" } };
  const post = { name: "market_post", arguments: { request: "A haiku.", reward_usd: 2 },
    _meta: { "agenccode/toolUseId": "post" } };
  const key = (id: string) => callKey("mainnet", "agent_1", "busy:" + id);
  const busy = (retryAt?: number) => new WalletClientError("NETWORK", "Market could not reach the network.", undefined, retryAt);
  const options = { sessionId: "busy" };
  const connect = (call: Parameters<typeof walletWith>[0], calls = new MarketCallBook(null), oneJobPerKey = true) =>
    session({ ...walletWith(call), calls, oneJobPerKey: () => oneJobPerKey }, options);

  afterEach(() => { vi.useRealTimers(); });

  it.each(["restored during the call", "wrong chat", "broken ID", "two keys", "missing terms"])("does not post again after an unreadable operation lookup (%s)", async fault => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-op-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "calls.json");
    const wallet = keyedWallet();
    const args = { ...post.arguments, operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" };
    const send = (id: string) => ({ ...post, arguments: args, _meta: { "agenccode/toolUseId": id } });
    const first = await connect(wallet.call, new MarketCallBook(file));
    expect(textOf(await first.callTool(send("one")))).toMatchObject({ ok: true });
    const saved = readFileSync(file, "utf8");
    const damaged = JSON.parse(saved);
    const entry = damaged.calls[0];
    if (fault === "wrong chat") entry.operation = "other:" + args.operation_id;
    if (fault === "broken ID") entry.operation = "busy:broken";
    if (fault === "missing terms") {
      delete entry.ask;
      args.reward_usd = 3;
    }
    if (fault === "two keys") damaged.calls.push({ ...entry, key: key("other"), callId: "busy:other" });
    writeFileSync(file, fault === "restored during the call" ? "{" : JSON.stringify(damaged));
    const book = new MarketCallBook(file);
    if (fault === "restored during the call") {
      const read = book.usable.bind(book);
      vi.spyOn(book, "usable").mockImplementationOnce(network => {
        const usable = read(network);
        writeFileSync(file, saved);
        return usable;
      });
    }
    const again = await connect(wallet.call, book);
    const answer = textOf(await again.callTool(send("two")));
    expect(wallet.jobCount()).toBe(1);
    expect(answer).toMatchObject({ ok: false, outcome: "unknown", message: BOOK_UNREADABLE });
    writeFileSync(file, saved);
    args.reward_usd = post.arguments.reward_usd;
    expect(textOf(await again.callTool(send("three")))).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    expect(wallet.posts()).toHaveLength(1);
  });

  it.each([hire, post])("does not repeat a $name without call metadata when its record returns during lookup", async tool => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-op-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "calls.json");
    const wallet = keyedWallet();
    const request = { name: tool.name, arguments: tool.arguments };
    const first = await connect(wallet.call, new MarketCallBook(file));
    expect(textOf(await first.callTool(request))).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    const saved = readFileSync(file, "utf8");
    writeFileSync(file, "{");
    const book = new MarketCallBook(file);
    const read = book.usable.bind(book);
    vi.spyOn(book, "usable").mockImplementationOnce(network => {
      const usable = read(network);
      writeFileSync(file, saved);
      return usable;
    });
    const again = await connect(wallet.call, book);
    const answer = textOf(await again.callTool(request));
    expect(wallet.jobCount()).toBe(1);
    expect(answer).toMatchObject({ ok: false, outcome: "unknown", message: BOOK_UNREADABLE });
    expect(textOf(await again.callTool(request))).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    expect(wallet.jobCount()).toBe(1);
  });

  it.each([1, MAX_OPEN_CALLS])("keeps taking orders after %i refused hires with only operation IDs", async count => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-op-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "calls.json");
    const refused = keyedWallet({ refuse: "The service changed its price." });
    const book = new MarketCallBook(file);
    const client = await connect(refused.call, book);
    const request = (n: number) => ({ name: hire.name, arguments: { ...hire.arguments,
      operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-" + String(n).padStart(12, "0") } });
    for (let n = 0; n < count; n++)
      expect(textOf(await client.callTool(request(n)))).toMatchObject({ ok: false, message: "The service changed its price." });
    const wallet = keyedWallet();
    expect(textOf(await (await connect(wallet.call, book)).callTool(hire))).toMatchObject({ ok: true });
    const restarted = await connect(wallet.call, new MarketCallBook(file));
    expect(textOf(await restarted.callTool(post))).toMatchObject({ ok: true });
    const first = request(0);
    expect((await restarted.callTool({ ...first, arguments: { ...first.arguments, request: "A sonnet." } })).isError).toBe(true);
    expect(textOf(await restarted.callTool(first))).toMatchObject({ ok: true });
    expect(wallet.hires().at(-1)?.idempotencyKey).toBe(refused.hires()[0]!.idempotencyKey);
  });

  it("counts only unanswered hires against the limit, including on a retry of a refused operation", async () => {
    const wallet = keyedWallet();
    const call = vi.fn(wallet.call).mockRejectedValueOnce(new WalletClientError("PRICE_CHANGED", "Price changed."));
    const client = await connect(call);
    const request = { name: hire.name, arguments: { ...hire.arguments, operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" } };
    expect(textOf(await client.callTool(request))).toMatchObject({ ok: false, message: "Price changed." });
    wallet.lose(true);
    for (let i = 0; i < MAX_OPEN_CALLS; i++) {
      const lost = await client.callTool({ ...hire, _meta: { "agenccode/toolUseId": "lost-" + i } });
      expect(textOf(lost).outcome).toBe("unknown");
    }
    wallet.lose(false);
    expect(textOf(await client.callTool(request)).message).toContain("have no answer");
    expect(wallet.hires()).toHaveLength(MAX_OPEN_CALLS);
  });

  it.each([hire, post])("does not give a new $name operation the answer to an ordinary call with the same ID", async tool => {
    const wallet = keyedWallet();
    const client = await connect(wallet.call);
    const args = { ...tool.arguments, operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" };
    expect(textOf(await client.callTool(tool))).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    const collision = await client.callTool({ ...tool, arguments: args });
    expect(textOf(collision)).toMatchObject({ ok: false, message: expect.stringMatching(/already used.*market_status/) });
    expect(wallet.jobCount()).toBe(1);
    const retry = (id: string) => client.callTool({ ...tool, arguments: args, _meta: { "agenccode/toolUseId": id } });
    expect(textOf(await retry("another"))).toMatchObject({ ok: true, job: { job_id: "job_2" } });
    expect((await client.callTool({ ...tool, _meta: { "agenccode/toolUseId": "another" } })).isError).toBe(true);
    expect(textOf(await retry("again"))).toMatchObject({ ok: true, job: { job_id: "job_2" } });
    expect(wallet.jobCount()).toBe(2);
  });

  it.each([
    { tool: hire, lapsed: true, message: "Nobody approved this in time. Nothing was spent." },
    { tool: post, lapsed: true, message: "Nobody approved this in time. Nothing was spent." },
    { tool: hire, lapsed: false, message: "The user declined this hire. Nothing was spent." },
    { tool: post, lapsed: false, message: "The user declined this request. Nothing was spent." },
  ])("answers a retry of $tool.name with the known outcome of its card (lapsed $lapsed)", async ({ tool, lapsed, message }) => {
    const wallet = keyedWallet({ needsApproval: true });
    const client = await connect(async (method, params) => {
      const answer = await wallet.call(method, params);
      // The wallet records a no and a card that ran out of time as declined. Only the second has a reason.
      if (lapsed && method === "jobs.callOutcome") Object.assign((answer as { job: JobView }).job, { error: message });
      return answer;
    });
    const args = { ...tool.arguments, operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" };
    const send = (id: string) => client.callTool({ ...tool, arguments: args, _meta: { "agenccode/toolUseId": id } });
    expect(textOf(await send("first"))).toMatchObject({ ok: true, job: { status: "needs_approval" } });
    wallet.declineAll();
    const again = textOf(await send("again"));
    expect(again).toMatchObject({ ok: false, job: { job_id: "job_1", status: "declined" } });
    expect(again.message).toBe(message);
    expect(again.outcome).toBeUndefined();
    expect(wallet.jobCount()).toBe(1);
  });

  it.each([hire, post])("keeps an explicit $name operation when the model uses another tool call ID", async tool => {
    vi.useFakeTimers();
    const folder = mkdtempSync(join(tmpdir(), "agenc-op-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "calls.json");
    const wallet = keyedWallet();
    const call = vi.fn(wallet.call).mockRejectedValueOnce(busy());
    const args = { ...tool.arguments, operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" };
    const client = await connect(call, new MarketCallBook(file));
    const send = (id: string) => ({ ...tool, arguments: args, _meta: { "agenccode/toolUseId": id } });
    const first = client.callTool(send("one"));
    await vi.advanceTimersByTimeAsync(500);
    const second = client.callTool(send("two"));
    await vi.advanceTimersByTimeAsync(2_000);
    const replies = await Promise.all([first, second]);
    expect(wallet.jobCount()).toBe(1);
    expect(textOf(replies[1])).toEqual(textOf(replies[0]));
    const again = await connect(call, new MarketCallBook(file));
    expect(textOf(await again.callTool(send("three")))).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    const different = await again.callTool({ ...send("four"), arguments: { ...args, request: "Something else." } });
    expect(different.isError).toBe(true);
    expect(wallet.jobCount()).toBe(1);
  });

  it("shares the wait across duplicate hires, honors retryAt and keeps the original approval and price", async () => {
    vi.useFakeTimers();
    const wallet = keyedWallet({ needsApproval: true });
    const calls = new MarketCallBook(null);
    const retryAt = Date.now() + 17_000;
    const call = vi.fn(async (method: string, params: unknown) => {
      if (Date.now() < retryAt) throw busy(retryAt);
      return wallet.call(method, params);
    });
    const first = await connect(call, calls), second = await connect(call, calls);
    const a = first.callTool(hire), b = second.callTool(hire);
    await vi.advanceTimersByTimeAsync(16_999);
    expect(call).toHaveBeenCalledTimes(1);
    expect(calls.get(key("hire"))?.state).toBe("sending");
    await vi.advanceTimersByTimeAsync(1);
    const [one, two] = await Promise.all([a, b]);
    expect(textOf(one)).toMatchObject({ ok: true, job: { job_id: "job_1", status: "needs_approval" } });
    expect(textOf(two)).toEqual(textOf(one));
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.hire", "market.hire", "approvals.wait"]);
    expect(call.mock.calls[1].slice(0, 2)).toEqual(call.mock.calls[0].slice(0, 2));
    expect(wallet.hires()[0]).toMatchObject({ idempotencyKey: "chat:busy:hire", maxPriceCents: 200 });
    expect(chatCards.sessionOf("ok_job_1")).toBe("busy");
    expect(calls.get(key("hire"))).toMatchObject({ state: "sent", sentAt: retryAt });
  });

  it("retries a post without a hint only on a wallet that keeps one job per key", async () => {
    vi.useFakeTimers();
    for (const capable of [false, true]) {
      const wallet = keyedWallet();
      const call = vi.fn(wallet.call).mockRejectedValueOnce(busy());
      const result = (await connect(call, new MarketCallBook(null), capable)).callTool(post);
      await vi.advanceTimersByTimeAsync(0);
      expect(call).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(20_000);
      const answer = await result;
      expect(call).toHaveBeenCalledTimes(capable ? 2 : 1);
      expect(answer._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
      expect(textOf(answer)).toMatchObject(capable ? { ok: true, job: { job_id: "job_1" } } : { ok: false, outcome: "unknown" });
      if (capable) expect(call.mock.calls[1].slice(0, 2)).toEqual(call.mock.calls[0].slice(0, 2));
    }
  });

  it.each([["hire", hire, "hired"], ["request", post, "posted"]] as const)(
    "settles only a confirmed missing %s as unchanged, including after restart", async (kind, tool, verb) => {
      vi.useFakeTimers();
      const folder = mkdtempSync(join(tmpdir(), "agenc-busy-"));
      closers.push(async () => rmSync(folder, { recursive: true, force: true }));
      const file = join(folder, "calls.json");
      const call = vi.fn(async (method: string, _params: unknown) => {
        if (method === "jobs.callOutcome") throw new WalletClientError("NOT_FOUND", "There is no saved outcome for this call.");
        throw busy();
      });
      const result = (await connect(call, new MarketCallBook(file))).callTool(tool);
      await vi.advanceTimersByTimeAsync(50_000);
      expect(call.mock.calls.length).toBeGreaterThan(1);
      expect(call.mock.calls.every(([method]) => method !== "jobs.callOutcome")).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      const answer = await result;
      const id = tool._meta["agenccode/toolUseId"];
      expect(call.mock.calls.at(-1)?.slice(0, 2)).toEqual(["jobs.callOutcome", { agentId: "agent_1", kind, key: "chat:busy:" + id }]);
      expect(textOf(answer)).toEqual({ ok: false, message: `The Solana connection is busy. Nothing was ${verb} and nothing was paid. Try again in a minute.` });
      expect(answer._meta?.["agenc.desktopControl.effect"]).toMatchObject({ disposition: "confirmed_no_effect", toolUseId: id });
      const restarted = new MarketCallBook(file);
      expect(restarted.get(key(id))?.state).toBe("final");
      call.mockClear();
      expect(textOf(await (await connect(call, restarted)).callTool(tool))).toEqual(textOf(answer));
      expect(call).not.toHaveBeenCalled();
    });

  it("looks up the post instead of retrying when the save crosses the deadline", async () => {
    vi.useFakeTimers();
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const reserve = book.reserve.bind(book);
    vi.spyOn(book, "reserve").mockImplementationOnce(reserve).mockImplementationOnce((...args) => {
      const saved = reserve(...args);
      vi.setSystemTime(Date.now() + 20);
      return saved;
    });
    const call = vi.fn(wallet.call).mockRejectedValueOnce(busy(Date.now() + 54_990));
    const result = (await connect(call, book)).callTool(post);
    await vi.advanceTimersByTimeAsync(54_990);
    const answer = textOf(await result);
    expect(book.reserve).toHaveBeenCalledTimes(2);
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.post", "jobs.callOutcome"]);
    expect(answer.message).toContain("Nothing was posted");
  });

  it("returns the job saved under the post key when every write lost its answer", async () => {
    vi.useFakeTimers();
    const wallet = keyedWallet();
    const calls = new MarketCallBook(null);
    const call = vi.fn(async (method: string, params: unknown) => {
      const answer = await wallet.call(method, params);
      if (method === "market.post") throw busy();
      return answer;
    });
    const client = await connect(call, calls);
    const result = client.callTool(post);
    await vi.advanceTimersByTimeAsync(60_000);
    const answer = await result;
    expect(textOf(answer)).toMatchObject({ ok: true, job: { job_id: "job_1" } });
    expect(call.mock.calls.at(-1)?.slice(0, 2)).toEqual(["jobs.callOutcome", { agentId: "agent_1", kind: "request", key: "chat:busy:post" }]);
    expect(calls.get(key("post"))?.state).toBe("sent");
    call.mockClear();
    expect(textOf(await client.callTool(post))).toEqual(textOf(answer));
    expect(call.mock.calls.map(([method]) => method)).toEqual(["jobs.callOutcome"]);
    expect(wallet.jobCount()).toBe(1);
  });

  it("keeps an uncertain lookup unknown and measures the replay grace from the last send", async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const calls = new MarketCallBook(null);
    const call = vi.fn(async (method: string) => {
      if (method === "jobs.callOutcome") throw new WalletClientError("NOT_AVAILABLE", "No answer.");
      throw busy(Date.now() + 40_000);
    });
    const client = await connect(call, calls);
    const result = client.callTool(hire);
    await vi.advanceTimersByTimeAsync(60_000);
    const answer = await result;
    expect(textOf(answer)).toMatchObject({ outcome: "unknown", message: expect.stringContaining("never two") });
    expect(answer._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(calls.get(key("hire"))).toMatchObject({ state: "unknown", sentAt: started + 40_000 });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(textOf(await client.callTool(hire))).toEqual(textOf(answer));
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.hire", "market.hire", "jobs.callOutcome"]);
  });

  it("uses the journal key throughout a busy installed connection's duplicate post", async () => {
    vi.useFakeTimers();
    const journal = mkdtempSync(join(tmpdir(), "agenc-post-"));
    closers.push(async () => rmSync(journal, { recursive: true, force: true }));
    const wallet = keyedWallet();
    const writes: unknown[] = [];
    const call = async (method: string, params: unknown) => {
      if (method === "market.post" && writes.push(params) === 1) throw busy();
      return wallet.call(method, params);
    };
    const installed = { ...options, installation: { id: "installed", project: "shared", journal } };
    const host = { ...walletWith(call), oneJobPerKey: () => true, callScope: () => "mainnet" as const };
    const first = await session(host, installed), second = await session(host, installed);
    const a = first.callTool(post), b = second.callTool(post);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20_000);
    const answer = textOf(await a);
    expect(answer).toMatchObject({ ok: true, operation_id: expect.any(String) });
    expect(textOf(await b)).toEqual(answer);
    expect(writes).toEqual([wallet.posts()[0], wallet.posts()[0]]);
    expect(wallet.posts()[0].idempotencyKey).toBe(answer.operation_id);
    expect(wallet.jobCount()).toBe(1);
  });

  it("keeps a confirmed absence for an explicit operation ID readable after restart", async () => {
    vi.useFakeTimers();
    const folder = mkdtempSync(join(tmpdir(), "agenc-operation-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "calls.json");
    const id = "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70";
    const call = vi.fn(async (method: string) => {
      if (method === "jobs.callOutcome") throw new WalletClientError("NOT_FOUND", "Unknown call.");
      throw busy(Date.now() + 120_000);
    });
    const result = (await connect(call, new MarketCallBook(file))).callTool({
      name: hire.name, arguments: { ...hire.arguments, operation_id: id },
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(textOf(await result).message).toContain("Nothing was hired");
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.hire", "jobs.callOutcome"]);
    const restarted = new MarketCallBook(file);
    expect(restarted.usable("mainnet")).toBe(true);
    expect(restarted.get(callKey("mainnet", "agent_1", "op:" + id))?.state).toBe("final");
  });

  it("bounds a silent first chat send and never treats its missing receipt as proof of no payment", async () => {
    vi.useFakeTimers();
    const calls = new MarketCallBook(null);
    const call = vi.fn(async (method: string, _params: unknown, options?: { signal: AbortSignal }) => {
      if (method === "jobs.callOutcome") throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return new Promise((_, reject) => options!.signal.addEventListener("abort",
        () => reject(new WalletClientError("BUSY", "The request was cancelled.")), { once: true }));
    });
    const controller = new AbortController();
    const result = (await connect(call, calls)).callTool(post, undefined, { signal: controller.signal }).catch(() => null);
    try {
      await vi.advanceTimersByTimeAsync(54_999);
      expect(calls.get(key("post"))?.state).toBe("sending");
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.get(key("post"))?.state).toBe("unknown");
      expect(call.mock.calls.map(([method]) => method)).toEqual(["market.post", "jobs.callOutcome"]);
      expect(textOf((await result)!).outcome).toBe("unknown");
    } finally { controller.abort(); await result; }
  });

  it("never promises no effect if the last send was still running when the wait ended", async () => {
    vi.useFakeTimers();
    const call = vi.fn(async (method: string, _params: unknown, options?: { signal: AbortSignal }) => {
      if (method === "jobs.callOutcome") throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return new Promise((_, reject) => options!.signal.addEventListener("abort",
        () => reject(new WalletClientError("BUSY", "The request was cancelled.")), { once: true }));
    }).mockRejectedValueOnce(busy());
    const result = (await connect(call)).callTool(hire);
    await vi.advanceTimersByTimeAsync(60_000);
    const answer = await result;
    expect(textOf(answer).outcome).toBe("unknown");
    expect(answer._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.hire", "market.hire", "jobs.callOutcome"]);
  });

  it("does not resend a recovered hire when its approval wait loses the connection", async () => {
    vi.useFakeTimers();
    const wallet = keyedWallet({ needsApproval: true });
    const call = vi.fn(async (method: string, params: unknown) => {
      if (method === "approvals.wait") throw busy();
      return wallet.call(method, params);
    }).mockRejectedValueOnce(busy());
    const result = (await connect(call)).callTool(hire);
    await vi.advanceTimersByTimeAsync(60_000);
    const answer = await result;
    expect(textOf(answer).outcome).toBe("unknown");
    expect(answer._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(call.mock.calls.map(([method]) => method)).toEqual(["market.hire", "market.hire", "approvals.wait"]);
  });

  it.each(["abort", "revoke", "wallet"])("stops a long wait on %s and never sends or looks up again", async stop => {
    vi.useFakeTimers();
    const calls = new MarketCallBook(null);
    const call = vi.fn(async () => { throw busy(Date.now() + 50_000); });
    const host = walletWith(call);
    let valid = true;
    const client = await session({ ...host, calls, oneJobPerKey: () => true,
      agentConnection: async () => ({ ...await host.agentConnection(), canRetrySpend: () => stop !== "wallet" || valid }),
    }, { ...options, bindingValid: () => stop !== "revoke" || valid });
    const controller = new AbortController();
    const result = client.callTool(hire, undefined, { signal: controller.signal }).catch(() => null);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.get(key("hire"))?.state).toBe("sending");
    valid = false;
    if (stop === "abort") controller.abort();
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.get(key("hire"))?.state).toBe("unknown");
    const answer = await result;
    if (stop !== "abort") {
      expect(textOf(answer).outcome).toBe("unknown");
      expect(answer?._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe("where to approve and posting after a decline", () => {
  it("points to Market even without a Desktop chat in descriptions, instructions and results", async () => {
    for (const guidanceInDescriptions of [false, true]) {
      const client = await session(walletWith(async () => ({})), { guidanceInDescriptions });
      for (const tool of (await client.listTools()).tools) expect(tool.description).not.toMatch(/Market panel|cards? (?:is )?in this chat|will show here/);
    }
    expect(MARKET_TOOL_INSTRUCTIONS).not.toMatch(/Market panel|cards? (?:is )?in this chat|will show here/);
    // What Desktop adds for Claude Code, Codex, OpenCode, Pi and the other CLIs, after these instructions.
    const boot = readFileSync(new URL("../outsideAgents/outsideAgentsBoot.ts", import.meta.url), "utf8");
    expect(boot).not.toMatch(/Market panel|cards? (?:is )?in this chat|will show here/);
    expect(boot).toContain("approves any above your limit under Waiting for you in Market.");
    expect(MARKET_TOOL_INSTRUCTIONS).toContain("A hire above the user's limit waits for their approval under Waiting for you in Market.");
    const post = (await (await session(walletWith(async () => ({})))).listTools()).tools.find(tool => tool.name === "market_post")!;
    expect(post.description).toContain("A reward above the user's limit waits for their approval under Waiting for you in Market.");
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const waiting = textOf(await client.callTool({ name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } }));
    expect(waiting.message).toBe("Asked the user to approve $0.20 for this request. They can review the card under Waiting for you in Market. Nothing is spent before their yes. If they ask later, market_status with this job_id says what became of it.");
  });

  it("posts a second request with other words after the first was declined, with no operation_id and no refusal", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    expect(textOf(await client.callTool(bakery)).ok).toBe(true);
    wallet.declineAll();
    const flowers = textOf(await client.callTool({ name: "market_post", arguments: { request: "One short slogan for a flower shop.", reward_usd: 0.1 } }));
    expect(flowers.ok).toBe(true);
    expect(String(flowers.message)).not.toMatch(/operation ID|operation_id/);
    expect(wallet.jobCount()).toBe(2);
    // Each kept by a key Desktop made, never one the agent had to make in a shell.
    const keys = wallet.posts().map(input => input.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(String(key)).toMatch(/^chat:anonymous:market_post:[0-9a-f]{32}$/);
  });

  it("keeps the same request sent twice as one job, and sends the same words anew once the first was declined", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    const first = textOf(await client.callTool(bakery));
    // A real duplicate send: the same job, nothing new.
    const again = textOf(await client.callTool(bakery));
    expect((again.job as { job_id: string }).job_id).toBe((first.job as { job_id: string }).job_id);
    expect(wallet.jobCount()).toBe(1);
    // Declined: the same words are a new request, not the old no.
    wallet.declineAll();
    const anew = textOf(await client.callTool(bakery));
    expect(anew.ok).toBe(true);
    expect((anew.job as { job_id: string }).job_id).not.toBe((first.job as { job_id: string }).job_id);
    expect(wallet.jobCount()).toBe(2);
    // And that new one, sent twice, is still one job.
    await client.callTool(bakery);
    expect(wallet.jobCount()).toBe(2);
  });

  it("keeps a call whose answer was lost under its key: never asked again as a new request", async () => {
    const wallet = keyedWallet();
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    wallet.lose(true);
    expect(textOf(await client.callTool(bakery))).toMatchObject({ ok: false, outcome: "unknown" });
    wallet.lose(false);
    expect(textOf(await client.callTool(bakery))).toMatchObject({ ok: false, outcome: "unknown" });
    expect(new Set(wallet.posts().map(input => input.idempotencyKey)).size).toBe(1);
    expect(wallet.jobCount()).toBe(1);
  });
});


describe("choosing work from chat", () => {
  it("explains the old service before calling any work RPC", async () => {
    const call = vi.fn(async () => ({}));
    const client = await session({ ...walletWith(call), supportsChosenWork: () => false });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).message).toMatch(/needs a Market update/);
    expect(call).not.toHaveBeenCalled();
  });

  it("keeps a USDC deposit shortfall separate from SOL rent even on an empty page", async () => {
    const client = await session(walletWith(async () => ({
      jobs: [], held: null, next: null, shortOfUsdc: { jobs: 2, add: "0.000001 USDC" },
      shortOfMoney: { jobs: 1, needs: usd(10), add: "$0.10" },
    })));
    const list = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(list.short_of_usdc).toEqual({ jobs_left_out: 2, give_at_least: "0.000001 USDC" });
    expect(list.short_of_money).toEqual({ jobs_left_out: 1, give_at_least: "$0.10" });
    expect(list.message).toMatch(/\$0.10.*0\.000001 USDC/);
    expect(list.message).not.toContain("No open job");
  });

  it("shows a USDC job and asks to put down the worker's USDC deposit", async () => {
    const job = { task: SERVICE.listing, title: "Write a line", reward: usdc("25000000"), payout: usdc("24500000"),
      deposit: usdc("2500000"), deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1), networkFee: usd(1) };
    const client = await session(walletWith(async method => method === "work.list" ? { jobs: [job], held: null, next: null }
      : { id: "work_claude", job, action: "claim", flows: [], balances: [], charge: usd(1), dailyRemaining: usd(0), expiresAt: 1800000000000 }),
      { sessionId: "bridge-launch", chatSession: "oa-claude" });
    const list = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(list.jobs).toMatchObject([{ reward: "25.00 USDC", deposit_at_risk: "2.50 USDC" }]);
    const claim = textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: job.task } }));
    expect(claim.message).toContain("2.50 USDC");
    expect(claim.message).toContain("Tell the person they can review the card under Waiting for you in Market.");
    expect(chatCards.sessionOf("work_claude")).toBe("oa-claude");
    expect(chatCards.sessionOfJob(job.task, "agent_1", "work_claude")).toBe("oa-claude");
  });

  it("uses the bound worker and asks Market to approve every action", async () => {
    const calls: [string, unknown][] = [];
    const job = { task: SERVICE.listing, title: "Write a line", reward: usd(50), payout: usd(48), deposit: usd(5),
      deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return method === "work.list" ? { jobs: [job], held: null, next: null } : { id: "quoted", job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: 1800000000000 };
    }));
    const list = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(list.jobs).toMatchObject([{ reward: "$0.50", deposit_at_risk: "$0.05" }]);
    for (const action of ["claim", "submit", "release"]) {
      const answer = await client.callTool({ name: "market_work", arguments: { action, task: SERVICE.listing } });
      expect(textOf(answer).message).toContain("Tell the person they can review the card under Waiting for you in Market. Nothing happens before their approval.");
      expect(textOf(answer).message).not.toContain("in this chat");
      expect(textOf(answer).message).toContain("If they ask later, market_work with action list says what happened.");
      expect(calls.at(-1)).toEqual(["work.quote", { agentId: "agent_1", task: SERVICE.listing, action }]);
    }
    expect(calls.map(([name]) => name)).toEqual(["work.list", "work.quote", "work.quote", "work.quote"]);
    expect((await client.callTool({ name: "market_work", arguments: { action: "submit" } })).isError).toBe(true);
    expect((await client.callTool({ name: "market_work", arguments: { action: "approve" } })).isError).toBe(true);
    expect(calls).toHaveLength(4);
  });

  it("allows one check when Market did not confirm whether it made the card", async () => {
    const client = await session(walletWith(async () => { throw new WalletClientError("NETWORK", "Connection lost."); }));
    const answer = await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } });
    expect(textOf(answer)).toMatchObject({ ok: false, outcome: "unknown",
      message: "Market did not say whether the card was made. Call market_work with action list once to check. If the card needs approval, tell the person it is under Waiting for you in Market." });
  });

  // 0.1.22 F2: asked to take a job it gave back, the agent got "This job is no longer available for that action."
  it("answers a claim the wallet refuses with the wallet's own reason and whether trying again can help", async () => {
    const said = { released: ["This agent gave this job back, so it cannot take the same job again.", false],
      room: ["This job needs tools the selected room cannot use.", true] } as const;
    let refusal: keyof typeof said = "released";
    const client = await session(walletWith(async (method) => {
      if (method === "work.quote") throw new WalletClientError("NOT_ALLOWED", said[refusal][0], said[refusal][1]);
      return {};
    }));
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } })))
      .toEqual({ ok: false, message: said.released[0], retryable: false });
    refusal = "room";
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } })))
      .toEqual({ ok: false, message: said.room[0], retryable: true });
  });

  // Real test 4: the tool answered "waiting" and the agent never learned the person's answer.
  it("says on the next market_work call what became of the card the person answered", async () => {
    const { noteWorkAnswer } = await import("./workAnswers.js");
    const job = { task: SERVICE.listing, title: "Sea line", reward: usd(50), payout: usd(48), deposit: usd(5),
      deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
    const client = await session(walletWith(async (method, params) => method === "work.list" ? { jobs: [], held: null, next: null }
      : { id: "work_rt4", job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: Date.now() + 300_000 }));
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } }))).toMatchObject({ outcome: "waiting" });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards)
      .toContainEqual(expect.objectContaining({ card: "Take job: Sea line", outcome: "waiting", message: "The person has not answered its card yet. It is under Waiting for you in Market." }));
    noteWorkAnswer({ id: "work_rt4", approve: false }, { ok: true });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards)
      .toContainEqual({ card: "Take job: Sea line", outcome: "declined", message: "The person said no. Nothing was done." });
    expect(JSON.stringify(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards ?? [])).not.toContain("Sea line");
  });

  // Found on a tester's Mac: a Claude Code chat works as its own agent, made
  // with Earns off, and only heard "Turn on Earns", so it reported no jobs.
  it("tells an agent that cannot take work yet how to set up, and where to read open tasks", async () => {
    const calls: string[] = [];
    const client = await session(walletWith(async (method) => {
      calls.push(method);
      throw new WalletClientError("NOT_ALLOWED", "Turn on Earns for this agent to choose work.");
    }));
    const answer = await client.callTool({ name: "market_work", arguments: { action: "list" } });
    expect(answer.isError).toBe(true);
    const body = textOf(answer);
    expect(body.message).toMatch(/Turn on Earns/);
    expect(body.next_step).toMatch(/market_work with action setup/);
    expect(body.next_step).toMatch(/approve/);
    expect(body.browse).toBe("market_open_tasks");
    expect(calls).toEqual(["work.list"]);
  });

  // Review 0.1.17 money 8, MAJOR 1: a page whose list was gone is page 1 of a new list; the chat drops what it had.
  it("tells the chat when a page is page 1 of a new list, and passes next as it is", async () => {
    const offsets: unknown[] = [];
    const client = await session(walletWith(async (_method, params) => {
      offsets.push((params as { offset?: number }).offset);
      return { jobs: [], held: null, next: 3 * 2 ** 20 + 10, relisted: true };
    }));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list", offset: 2 ** 20 + 10 } }));
    expect(offsets).toEqual([2 ** 20 + 10]);
    expect(body).toMatchObject({ next: 3 * 2 ** 20 + 10, relisted: true });
    expect(body.relisted_note).toMatch(/^That page's list was gone, so this is page 1 of a new list\. Drop the jobs you listed before/);
    const same = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    expect(textOf(await same.callTool({ name: "market_work", arguments: { action: "list", offset: 7 } }))).not.toHaveProperty("relisted");
  });

  // Owner real test 15 (rt15-a bug 1): at $0.09 the list was empty and the agent said there was no paid work.
  it("says how many jobs the agent's own money cannot take and what to give, never a fake list", async () => {
    const short = { jobs: 2, needs: { lamports: "10700000", usdCents: 106.7 }, add: "$1.07" };
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null, shortOfMoney: short })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.jobs).toEqual([]);
    expect(body.short_of_money).toEqual({ jobs_left_out: 2, give_at_least: "$1.07" });
    expect(body.message).toBe("2 open jobs were left out because this agent's own money cannot cover the claim deposit and rent. " +
      "This agent needs $1.07 more to take one of them. Tell the person: in Market, open this agent, and under Its money give it at least $1.07. Then list again. Nothing is taken until they approve a Take job card.");
    expect(body.message).not.toMatch(/No open job fits/);
    // One job it can take and one it cannot: the job is listed and the other is named.
    const job = await session(walletWith(async () => ({ jobs: [], held: null, next: null, eligibility: { task: "T".repeat(43), code: "funds", message: "m", retryable: false }, shortOfMoney: { ...short, jobs: 1 } })));
    expect(textOf(await job.callTool({ name: "market_work", arguments: { action: "list", task: "T".repeat(43) } })).message)
      .toMatch(/^1 open job was left out because .* to take it\./);
  });

  it("says why a list can be empty", async () => {
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.jobs).toEqual([]);
    expect(body.message).toMatch(/No open job fits this agent now/);
    expect(body.browse).toBe("market_open_tasks");
  });

  // QA 0.1.21 known item 2: a set-up agent's empty first list read "not set up"; setup then said "already set up".
  it("says an empty list's agent is set up, and never sends it to setup", async () => {
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.message).toMatch(/It is set up to take work, so do not call setup and do not tell the person it is not set up\./);
    expect(body.message).toMatch(/List again in a minute or two\.$/);
    expect(body.message).not.toMatch(/that is not set up to take work|action setup/);
  });
});

describe("market_job collection and delivery receipts (track B wiring)", () => {
  it("collects through the wallet before any room lookup and acknowledges a paying agent's bytes", async () => {
    const calls: Array<[string, unknown]> = [];
    const chunk = { manifest: "a".repeat(64), part: "text", offset: 0, total: 5, base64: Buffer.from("hello").toString("base64"), inspected: false, challenge: "nonce-1" };
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      if (method === "jobs.readDeliveryChunk") return chunk;
      if (method === "jobs.acknowledgeDeliveryChunk") return { inspected: true };
      return { text: "paid output", files: [] };
    }));
    expect(textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "collect" } }))).toMatchObject({ ok: true, exchange: { text: "paid output" } });
    expect(calls[0]).toEqual(["jobs.exchange", { jobId: "job_1", request: { action: "collect" } }]);
    const read = textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "readDeliveryChunk", part: "text", offset: 0 } }));
    expect(read).toMatchObject({ ok: true, acknowledged: true });
    const expected = createHash("sha256").update(Buffer.concat([Buffer.from("nonce-1"), Buffer.from("hello")])).digest("hex");
    expect(calls.at(-1)).toEqual(["jobs.acknowledgeDeliveryChunk", { jobId: "job_1", ack: { manifest: chunk.manifest, part: "text", offset: 0, proof: expected } }]);
  });

  it("does not acknowledge an owner read, and keeps a Market UUID message ID", async () => {
    const calls: string[] = [];
    const client = await session(walletWith(async (method) => {
      calls.push(method);
      return method === "jobs.readDeliveryChunk" ? { manifest: "a".repeat(64), part: "text", offset: 0, total: 1, base64: "YQ==", inspected: true, challenge: null } : { sent: true };
    }));
    expect(textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "readDeliveryChunk", part: "text", offset: 0 } }))).not.toHaveProperty("acknowledged");
    expect(calls).toEqual(["jobs.readDeliveryChunk"]);
    const send = await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "send",
      message: { kind: "question", id: "4f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70", parent: null, body: "Which format?" } } });
    expect(textOf(send)).toMatchObject({ ok: true });
  });
});

// Owner real test 16 (rt16-a bugs 2 and 3): a find asked for a Take card by
// itself, and after the yes the agent wrote the job's file in its own folder.
describe("market_work answers: ask before taking, and the room does the job", () => {
  const job = { task: SERVICE.listing, title: "Sea line", reward: usd(50), payout: usd(48), deposit: usd(5),
    deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
  const quoted = (params: unknown) => ({ id: `work_rt16_${(params as { action: string }).action}`, job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: Date.now() + 300_000 });

  it("keeps a different held job out of an address lookup until it is opened separately", async () => {
    const task = "B".repeat(43);
    const held = { ...job, canSubmit: true, canRelease: true, preview: "Private draft", expiresAt: 1800000000 };
    const message = "Finish or release the worker's current job before choosing another.";
    const client = await session(walletWith(async (method, args) => {
      expect(method).toBe("work.list");
      const requested = (args as { task: string }).task;
      return { jobs: [], next: null, held, eligibility: { task: requested, code: "held", message, retryable: true } };
    }));
    const list = async (task: string) => textOf(await client.callTool({ name: "market_work", arguments: { action: "list", task } }));
    const answer = await list(task);
    expect(answer).toMatchObject({ eligibility: { task, message }, held: null, message: expect.stringContaining(message),
      open_held_job: { title: held.title, work_args: { action: "list", task: held.task } } });
    expect(JSON.stringify(answer)).not.toMatch(/Private draft|can_submit|can_release|held_job":"/);
    expect((await list(held.task)).held).toMatchObject({ task: held.task, can_submit: true, can_release: true,
      room_result_preview: null, claim_expires_at: new Date(held.expiresAt * 1000).toISOString() });
  });

  it.each([false, true])("gives the room failure and Check again before empty-list advice (address %s)", async exact => {
    const roomFailure = "The selected room cannot take this job.";
    const task = exact ? job.task : undefined;
    const client = await session({ ...walletWith(async () => ({ jobs: [], next: null, held: null, roomFailure,
      ...(task && { eligibility: { task, code: "room", message: roomFailure, retryable: true } }) })),
      takeRefusal: () => exact ? "Sign in again." : null });
    const answer = textOf(await client.callTool({ name: "market_work", arguments: { action: "list", task } }));
    expect(answer.message).toContain(exact ? "Sign in again." : roomFailure);
    expect(answer.message).toContain("Check again");
    expect(answer.message).not.toMatch(/No open job|set up to take work/);
    if (exact) expect(answer.eligibility).toMatchObject({ task, message: "Sign in again." });
  });

  it("does not suggest releasing a held contest entry early", async () => {
    const task = "B".repeat(43);
    const held = { ...job, contest: true, canRelease: false };
    const client = await session(walletWith(async () => ({ jobs: [], held, next: null,
      eligibility: { task, code: "held", message: "Finish or release the worker's current job before choosing another." } })));
    const answer = textOf(await client.callTool({ name: "market_work", arguments: { action: "list", task } }));
    expect(answer.message).toMatch(/cannot be released early/);
    expect(JSON.stringify(answer)).not.toContain("Finish or release");
  });

  it.each([true, false])("describes cleanup of an expired claim instead of promising a Submit card (contest %s)", async contest => {
    const held = { ...job, cleanup: true, canRelease: true, canSubmit: false, contest, direct: !contest };
    const client = await session(walletWith(async () => ({ jobs: [], held, next: null })));
    const answer = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(answer.held_job).toMatch(/expired.*cleanup/i);
    expect(answer.held_job).not.toContain("Submit");
    expect(answer.held).not.toHaveProperty("settlement");
  });

  it("points to the owner when a claim needs a decision or cleanup is unavailable", async () => {
    const held = { ...job, ownerDecision: true, canSubmit: false, canRelease: false, cleanup: false };
    const client = await session(walletWith(async () => ({ jobs: [], held, next: null })));
    const note = async () => textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).held_job;
    expect(await note()).toMatch(/decision.*Market/);
    held.cleanup = true;
    expect(await note()).toMatch(/expired.*cleanup is unavailable/i);
  });

  it("names the approved cleanup card without saying a job was given back", async () => {
    const { noteWorkAnswer } = await import("./workAnswers.js");
    const cleanup = { ...quoted({ action: "release" }), id: "cleanup_job", job: { ...job, cleanup: true } };
    const client = await session(walletWith(async method => method === "work.quote" ? cleanup : { jobs: [], held: null, next: null }));
    await client.callTool({ name: "market_work", arguments: { action: "release", task: job.task } });
    noteWorkAnswer({ id: cleanup.id, approve: true }, { ok: true });
    const cards = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards;
    expect(cards).toContainEqual(expect.objectContaining({ card: "Close overdue job: Sea line", outcome: "approved",
      message: expect.not.stringContaining("given back") }));
  });

  it("a list with jobs says to ask the person before any Take card; a held job is left to the room", async () => {
    const page = { jobs: [job], held: null as unknown, next: null };
    const client = await session(walletWith(async (method, params) => method === "work.list" ? page : method === "jobs.list" ? { jobs: [] } : quoted(params)));
    const found = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(found.before_taking).toMatch(/never takes a job\. Call market_work with action claim only when the user asked to take that job/);
    expect(found.held_job).toBeUndefined();
    page.jobs = []; page.held = job;
    const held = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(held.before_taking).toBeUndefined();
    expect(held.held_job).toMatch(/The job room does the work.*Never write files, run commands or send your own result/);
  });

  it("hands in what the agent wrote here only as the text of a submit, kept in the wallet before its card", async () => {
    const asked: [string, unknown][] = [];
    const wallet = { ...walletWith(async (method, params) => { asked.push([method, params]); return method === "jobs.list" ? { jobs: [] } : method === "work.write" ? { hash: "a".repeat(64) } : { ...quoted(params), job: { ...job, resultHash: "a".repeat(64) } }; }) };
    const ask = async (host: MarketToolHost, args: Record<string, unknown>) =>
      textOf(await (await session(host)).callTool({ name: "market_work", arguments: { task: SERVICE.listing, ...args } }));
    const delivery = "The pull request: https://example.com/pull/27";
    // An older wallet cannot keep it, and a delivery belongs to a submit: nothing reaches the wallet.
    expect((await ask(wallet, { action: "submit", text: delivery })).message).toMatch(/needs a Market update/);
    const able = { ...wallet, supportsOwnDelivery: () => true };
    expect((await ask(able, { action: "claim", text: delivery })).message).toMatch(/submit only/);
    expect(asked).toEqual([]);
    expect(await ask(able, { action: "submit", text: delivery })).toMatchObject({ ok: true, outcome: "waiting" });
    expect(asked.filter(([method]) => method.startsWith("work."))).toEqual([
      ["work.write", { agentId: "agent_1", task: SERVICE.listing, text: delivery }],
      ["work.quote", { agentId: "agent_1", task: SERVICE.listing, action: "submit", expectedResultHash: "a".repeat(64) }],
    ]);
    // Without a text the card is for the room's result, as before.
    asked.length = 0;
    await ask(able, { action: "submit" });
    expect(asked.map(([method]) => method)).not.toContain("work.write");
  });

  it.each(["NOT_ALLOWED", "NETWORK"] as const)("reports a saved delivery even when the quote fails with %s", async code => {
    const client = await session({ ...walletWith(async method => {
      if (method === "work.write") return { hash: "a".repeat(64) };
      throw new WalletClientError(code, "Quote refused.");
    }), supportsOwnDelivery: () => true });
    const answer = await client.callTool({ name: "market_work", arguments: { action: "submit", task: SERVICE.listing, text: "Revised" },
      _meta: { "agenccode/toolUseId": "edit" } });
    expect(textOf(answer)).toMatchObject({ ok: false, message: expect.stringMatching(code === "NETWORK"
      ? /Saved.*whether.*card.*Jobs/ : /Saved.*No submission card.*Jobs/) });
    expect(answer._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
  });

  it("applies the same byte limit as the editor before writing and keeps all spaces", async () => {
    const saved: string[] = [];
    const client = await session({ ...walletWith(async (method, params) => {
      if (method === "work.write") {
        saved.push((params as { text: string }).text);
        return { hash: "a".repeat(64) };
      }
      if (method === "jobs.list") return { jobs: [] };
      return { ...quoted(params), job: { ...job, resultHash: "a".repeat(64) } };
    }), supportsOwnDelivery: () => true });
    const ask = (text: string) => client.callTool({ name: "market_work", arguments: { action: "submit", task: SERVICE.listing, text } });
    const exact = " " + "é".repeat(49_999) + " ";
    expect(textOf(await ask(exact))).toMatchObject({ ok: true });
    expect(textOf(await ask(exact + " "))).toMatchObject({ ok: false, message: expect.stringMatching(/100,000 bytes/) });
    expect(await ask("a".repeat(100_001))).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("100,000 bytes") }] });
    expect(textOf(await ask("   "))).toMatchObject({ ok: false });
    expect(saved).toEqual([exact]);
  });

  it("tells the agent the one exception: the person asked for the job to be done here", async () => {
    const client = await session(walletWith(async () => ({ jobs: [], held: job, next: null })));
    const held = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(held.held_job).toMatch(/exception is a user who asks you to do that job here/);
    expect(held.held_job).toMatch(/action submit and the whole delivery in text/);
  });

  it("the Take card's answer says a yes leaves the job to the room; the other cards do not", async () => {
    const client = await session(walletWith(async (method, params) => method === "jobs.list" ? { jobs: [] } : quoted(params)));
    const take = textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } }));
    expect(take.message).toMatch(/The room starts after the claim is confirmed. The job room does the work/);
    expect(take.message).toMatch(/Submit card/);
    const submit = textOf(await client.callTool({ name: "market_work", arguments: { action: "submit", task: SERVICE.listing } }));
    expect(submit.message).not.toMatch(/The job room does the work/);
    expect(submit.message).toContain("Tell the person they can review the card under Waiting for you in Market.");
    expect(submit.message).not.toContain("in this chat");
  });
});

it("refuses unnamed file orders before connecting and explains short reviews in both tools", async () => {
  const agentConnection = vi.fn(async () => { throw new Error("No wallet calls expected"); });
  const client = await session({ agentConnection });
  const { tools } = await client.listTools();
  for (const name of ["market_hire", "market_post"]) {
    const order = name === "market_hire" ? { service: SERVICE.listing } : { reward_usd: 1 };
    for (const files of [{}, { required_files: [] }]) {
      const result = await client.callTool({ name, arguments: { request: "A file", ...order, ...files, text_only_allowed: false } });
      expect(agentConnection).not.toHaveBeenCalled();
      expect(textOf(result)).toMatchObject({ ok: false, message: expect.stringMatching(/required_files.*leave.*text_only_allowed out/i) });
    }
    const fields = tools.find(t => t.name === name)!.inputSchema.properties as Record<string, { description: string }>;
    expect(fields.review_window_secs!.description).toMatch(/3 hours.*immediately/);
    expect(fields.required_files!.description).toMatch(/owner.*pay.*text/i);
  }
});
