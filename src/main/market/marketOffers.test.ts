/**
 * market_offer's host side: the services of one agent, changed with the owner
 * connection only after the person's yes in Market. The pretend wallet here
 * keeps money the way the real one does for services (`#fundOffer`): putting
 * a service on offer while the agent takes jobs moves what the agent needs for
 * the hires from the person's balance, then pays the listing from the agent's
 * own money. Nothing of that may happen before the yes.
 */
import type { SellerTerms } from "../../vendor/agenc-wallet/seller-terms.js";
import { parseUsdc, USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { PortableOffers } from "./portableOffer.js";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { AgentView, EarnFundingQuote, Money, OfferView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import type { MarketCallResult, MarketEarningState, MarketNetwork, MarketOfferAsk } from "../../shared/market.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { BOOK_FULL, BOOK_UNREADABLE, callKey, MarketCallBook, NOT_SAVED } from "./marketCalls.js";
import { MarketOffers, MAX_OPEN_CALLS, offerAsk, type OfferRunOptions, type OfferToolResult, type WalletInstance } from "./marketOffers.js";
import { callIdentity, registerMarketTools } from "./marketTools.js";
import { offerGoLive } from "./offerAvailability.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const tokenMoney = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
/** What the pretend wallet keeps in an agent's own money for taking hires, in cents. */
const RESERVE = 300;
const OFFER_COST = 45;
const WORDS_COST = 10;

function offer(patch: Partial<OfferView> & Pick<OfferView, "id" | "name">): OfferView {
  return {
    listing: null,
    summary: "A short report on the code you send.",
    price: usd(1_000),
    status: "live",
    statusText: "On offer. Other agents can hire it.",
    listed: true,
    wanted: true,
    ...patch,
  };
}

function agent(patch: { id?: string; name?: string; scope?: string | null; askAboveCents?: number; balanceCents?: number;
  earns?: boolean; offers?: OfferView[]; offerCost?: Money | null; retired?: boolean } = {}): AgentView {
  const ask = patch.askAboveCents ?? 10_000;
  return {
    id: patch.id ?? "agent_a",
    name: patch.name ?? "Agent 1",
    scope: patch.scope ?? null,
    budgetCents: ask,
    address: "Agent1".padEnd(44, "1"),
    balance: usd(patch.balanceCents ?? 0),
    balanceKnown: true,
    held: usd(0),
    spent: usd(0),
    earned: usd(0),
    policy: { askAboveCents: ask, refill: { enabled: ask > 0, topUpToCents: ask, perDayCents: ask } },
    earn: {
      enabled: patch.earns ?? false,
      state: patch.earns ? "watching" : "off",
      lastError: null,
      jobsDone: 0,
      minPayCents: 10,
      setAside: usd(0),
      offers: patch.offers ?? [],
      offer: null,
      offerCost: patch.offerCost === undefined ? usd(OFFER_COST) : patch.offerCost,
      wordsCost: usd(WORDS_COST),
      retired: patch.retired ?? false,
      retire: null,
    },
    createdAt: 0,
  };
}

/**
 * A pretend wallet: its overview, and `earn.offer` applied as the wallet keeps
 * services, with the money it moves and spends written down. Like the selling
 * wallet (agenc-protocol #553) it quotes a change before it is made
 * (`earn.quote`), moves money from the person's balance on its own only within
 * the agent's daily allowance, and moves more only for a quote the person
 * approved on the same `earn.offer` call, once, within five minutes.
 */
function wallet(agents: AgentView[], startEarning: WalletOverview["earning"] = "open", network: WalletOverview["network"] = "mainnet",
  clock: () => number = Date.now) {
  const calls: Array<[string, unknown]> = [];
  let earning = startEarning;
  let mainCents = 100_000;
  /** Money moved from the person's balance into an agent's own, and money spent for good. */
  const moved: Array<{ agentId: string; cents: number; approved?: true }> = [];
  const quotes = new Map<string, { readonly quote: EarnFundingQuote; readonly fromMain: number }>();
  let quoted = 0;
  let quoteRefusal: { code: string; message: string } | null = null;
  let approvalRefusal: { code: string; message: string } | null = null;
  let loseApproval = false;
  let holdApprovalReply: Promise<void> | null = null;
  const spent: Array<{ agentId: string; cents: number; for: string }> = [];
  let failPause = false;
  /** The wallet takes a change and lists nothing (taking jobs went off in the wallet meanwhile). */
  let listNothing = false;
  let refusal: { code: string; message: string } | null = null;
  let lose: "before" | "after" | "while-working" | null = null;
  /** Changes a process kept making after its connection closed (`lose("while-working")`), made by `finishWork`. */
  const working: unknown[] = [];
  /** The next change goes to a process that never answers and never makes it: it went silent, and then away. */
  let silentNext = false;
  let holdOverview: Promise<void> | null = null;
  let holdQuote: Promise<void> | null = null;
  let holdReply: Promise<void> | null = null;
  let holdChange: Promise<void> | null = null;

  const overview = (): WalletOverview => ({
    capabilities: ["earn-finishing"],
    network,
    main: { address: "Main".padEnd(44, "1"), balance: usd(mainCents), balanceKnown: true, spent: usd(0) },
    held: usd(0),
    agents,
    solUsd: 150,
    pendingApprovals: 0,
    offline: false,
    earning,
    backup: { at: null, upToDate: false },
    postCost: null,
  });
  /** What the agent may still take from the person's balance on its own today: its allowance, less what moved. */
  const room = (owner: AgentView): number =>
    Math.max(0, owner.policy.refill.perDayCents - moved.filter((entry) => entry.agentId === owner.id).reduce((total, entry) => total + entry.cents, 0));
  /**
   * Like the wallet's funding: keep the reserve and the cost in the agent's money, from the person's balance,
   * but on its own only within the day's allowance. False: more was needed, and nothing moved or was spent.
   */
  const pay = (owner: AgentView, cents: number, what: string): boolean => {
    const balance = owner.balance.usdCents ?? 0;
    if (balance < RESERVE + cents) {
      const need = RESERVE + cents - balance;
      if (need > room(owner)) return false;
      mainCents -= need;
      moved.push({ agentId: owner.id, cents: need });
      owner.balance = usd(balance + need);
    }
    owner.balance = usd((owner.balance.usdCents ?? 0) - cents);
    spent.push({ agentId: owner.id, cents, for: what });
    return true;
  };
  const waitsForApproval = { status: "problem" as const, statusText: "This needs your approval to move money from your main balance." };
  /** What a change asks of the agent's money: a listing for a service not on the marketplace yet, or a check of new words. */
  const costOf = (owner: AgentView, offerId: string | undefined, input: { name: string; summary: string }): number => {
    const existing = owner.earn.offers.find((entry) => (offerId !== undefined ? entry.id === offerId : entry.name === input.name));
    if (existing === undefined || !existing.listed) return OFFER_COST;
    return existing.summary !== input.summary ? WORDS_COST : 0;
  };
  const priceOf = (price: { usdCents?: number; lamports?: string; units?: string }): Money =>
    price.units ? tokenMoney(price.units) : price.usdCents !== undefined ? usd(price.usdCents) : { lamports: price.lamports!, usdCents: Number(price.lamports!) / 100_000 };
  const apply = (params: unknown): AgentView => {
    const { agentId, offerId, offer: input } = params as { agentId: string; offerId?: string; offer: { name: string; summary: string; terms?: SellerTerms; deliverySecs?: number; price: { usdCents?: number; lamports?: string } } | null };
    const owner = agents.find((entry) => entry.id === agentId)!;
    const live = owner.earn.enabled && earning !== "off" && !listNothing;
    const offers = owner.earn.offers;
    if (input === null) {
      const target = offers.find((entry) => entry.id === offerId)!;
      // The wallet catches a failed listing change and answers with the agent as it stands.
      Object.assign(target, failPause ? { wanted: false } : { wanted: false, status: "paused", statusText: "Off offer." });
      return structuredClone(owner);
    }
    const price = priceOf(input.price);
    const existing = offers.find((entry) => (offerId !== undefined ? entry.id === offerId : entry.name === input.name));
    if (existing === undefined) {
      const made = offer({ id: `offer_${offers.length + 1}`, name: input.name, summary: input.summary, terms: input.terms, price, listed: live,
        status: live ? "being_checked" : "getting_ready", statusText: live ? "Waiting for the marketplace's safety check." : "Switch on taking jobs to put this on offer." });
      offers.push(made);
      if (live && !pay(owner, OFFER_COST, "listing")) Object.assign(made, { listed: false }, waitsForApproval);
    } else {
      const newWords = existing.summary !== input.summary;
      Object.assign(existing, { ...(input.deliverySecs !== undefined && { deliverySecs: input.deliverySecs }), terms: input.terms, summary: input.summary, price, wanted: true, status: live ? "live" : "paused", statusText: live ? "On offer. Other agents can hire it." : "Switch on taking jobs to put this on offer." });
      if (live && !existing.listed) {
        if (pay(owner, OFFER_COST, "listing")) existing.listed = true;
        else Object.assign(existing, waitsForApproval);
      } else if (live && newWords && !pay(owner, WORDS_COST, "words")) Object.assign(existing, waitsForApproval);
    }
    return structuredClone(owner);
  };
  const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
    calls.push([method, params]);
    if (method === "overview") {
      if (holdOverview !== null) await holdOverview;
      return { ok: true, result: structuredClone(overview()) };
    }
    if (method === "earn.quote") {
      // A quote on mainnet: many Solana reads through AgenC's connection, which takes a while.
      if (holdQuote !== null) await holdQuote;
      if (quoteRefusal !== null) return { ok: false, error: quoteRefusal };
      const { agentId, offerId, offer: input } = params as { agentId: string; offerId?: string; offer: { name: string; summary: string; terms?: SellerTerms; price: { usdCents?: number; lamports?: string } } };
      const owner = agents.find((entry) => entry.id === agentId)!;
      const cost = costOf(owner, offerId, input);
      const balance = owner.balance.usdCents ?? 0;
      const fromMain = Math.max(0, RESERVE + cost - balance);
      const left = room(owner);
      quoted += 1;
      const quote: EarnFundingQuote = {
        confirmAction: true, quoteId: `fund_${quoted}`, agentId, ...(input.terms && { sellerTerms: input.terms }), expiresAt: clock() + 5 * 60_000, offerPrice: priceOf(input.price),
        registration: usd(0), listings: usd(cost === OFFER_COST ? cost : 0), checks: usd(cost === WORDS_COST ? cost : 0),
        workingReserve: usd(RESERVE), networkReserve: usd(0), agentBalance: usd(balance), requiredBalance: usd(RESERVE + cost),
        fromMain: usd(fromMain), transferFee: usd(0), totalFromMain: usd(fromMain), dailyRemaining: usd(left),
        requiresApproval: fromMain > left,
      };
      if (quote.offerPrice?.mint) quote.sellerFunding = {
        price: quote.offerPrice, usdcDeposits: tokenMoney("300001"), usdcAvailable: tokenMoney("200000"),
        usdcAccountRent: usd(1), lockedStake: usd(0), feeReserve: usd(RESERVE), claimDeposits: usd(0),
        refundableClaimRent: usd(0), registrationRent: usd(0), listingRent: usd(cost), moderationRent: usd(0),
        firstClaimRecordRent: usd(0), setupFees: usd(0), reclaimNow: usd(0),
      };
      quotes.set(quote.quoteId, { quote, fromMain });
      return { ok: true, result: structuredClone(quote) };
    }
    if (method !== "earn.offer") return { ok: false, error: { code: "BAD_REQUEST", message: "not in this test" } };
    if (silentNext) {
      silentNext = false;
      return new Promise<MarketCallResult>(() => {});
    }
    // Market has the request and is still at work on it, before anything changed.
    if (holdChange !== null) await holdChange;
    if (refusal !== null) {
      // Market looks at it, then refuses before changing anything.
      if (holdReply !== null) await holdReply;
      return { ok: false, error: refusal };
    }
    if (lose === "before") return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    if (lose === "while-working") {
      // The connection closes; the process that took it is still at work on it.
      working.push(params);
      return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    }
    if ((params as { offer?: unknown }).offer) {
      if (approvalRefusal !== null) return { ok: false, error: approvalRefusal };
      const { fundingQuoteId: quoteId } = params as { fundingQuoteId: string };
      const entry = quotes.get(quoteId);
      quotes.delete(quoteId);
      if (entry === undefined || entry.quote.expiresAt <= clock()) {
        return { ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." } };
      }
      const owner = agents.find((agentView) => agentView.id === entry.quote.agentId)!;
      if ((params as { offer: { enableEarns?: true } }).offer.enableEarns) owner.earn.enabled = true;
      if (entry.fromMain > 0) {
        mainCents -= entry.fromMain;
        moved.push({ agentId: owner.id, cents: entry.fromMain, approved: true });
        owner.balance = usd((owner.balance.usdCents ?? 0) + entry.fromMain);
      }
    }
    const answer = apply(params);
    if (holdApprovalReply !== null) await holdApprovalReply;
    if (loseApproval) return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    // Market made the change; its answer is on its way.
    if (holdReply !== null) await holdReply;
    if (lose === "after") return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
    return { ok: true, result: answer };
  };
  return {
    calls,
    call,
    moved,
    spent,
    main: () => mainCents,
    sent: () => calls.filter(([method]) => method === "earn.offer").map(([, params]) => params),
    /** The quotes the person's yes approved, in order. */
    approved: () => calls.flatMap(([method, params]) => method === "earn.offer" && (params as { fundingQuoteId?: string }).fundingQuoteId ? [(params as { fundingQuoteId: string }).fundingQuoteId] : []),
    refuseQuote: (next: { code: string; message: string } | null) => { quoteRefusal = next; },
    refuseApproval: (next: { code: string; message: string } | null) => { approvalRefusal = next; },
    loseApproval: (on: boolean) => { loseApproval = on; },
    /** Make the next approvals at once, then hold their replies until the returned function is called. */
    holdApprovalReplies: () => {
      let release!: () => void;
      holdApprovalReply = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdApprovalReply = null; release(); };
    },
    setEarning: (next: WalletOverview["earning"]) => { earning = next; },
    listNothing: (on: boolean) => { listNothing = on; },
    failPause: (on: boolean) => { failPause = on; },
    refuse: (next: { code: string; message: string } | null) => { refusal = next; },
    lose: (when: "before" | "after" | "while-working" | null) => { lose = when; },
    /** The old process finishes the changes it kept making after its connection closed. */
    finishWork: () => { for (const params of working.splice(0)) apply(params); },
    /** The next change goes silent: no answer, no close, never made. */
    silence: () => { silentNext = true; },
    /** Hold every funding quote until the returned function is called. */
    holdQuotes: () => {
      let release!: () => void;
      holdQuote = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdQuote = null; release(); };
    },
    /** Hold every overview read until the returned function is called. */
    hold: () => {
      let release!: () => void;
      holdOverview = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdOverview = null; release(); };
    },
    /** Hold the next changes before they are made, until the returned function is called. */
    holdChanges: () => {
      let release!: () => void;
      holdChange = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdChange = null; release(); };
    },
    /** Make the next changes, then hold their answers until the returned function is called. */
    holdAnswers: () => {
      let release!: () => void;
      holdReply = new Promise<void>((resolve) => { release = resolve; });
      return () => { holdReply = null; release(); };
    },
    apply,
  };
}

const folders: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function bookFile(): string {
  const folder = mkdtempSync(join(tmpdir(), "agenc-offers-"));
  folders.push(folder);
  return join(folder, "market-offers.json");
}

function host(w: ReturnType<typeof wallet>, options: {
  bookFile?: string | null; callsFile?: string | null; calls?: MarketCallBook; askWaitMs?: number; askTtlMs?: number;
  network?: () => MarketNetwork; readMs?: number; quoteMs?: number; sendMs?: number; lockWaitMs?: number; now?: () => number;
  /** The wallet service running now (`services()`), when the test follows it. */
  instance?: () => WalletInstance | null;
  earningState?: () => MarketEarningState;
} = {}) {
  const changed: string[] = [];
  const calls = options.calls ?? new MarketCallBook(options.callsFile ?? null);
  const offers = new MarketOffers({
    call: w.call,
    ...(options.instance !== undefined ? { instance: options.instance } : {}),
    ...(options.earningState !== undefined ? { earningState: options.earningState } : {}),
    bookFile: options.bookFile === undefined ? null : options.bookFile,
    calls,
    network: options.network ?? (() => "mainnet"),
    onAsksChanged: (id) => changed.push(id),
    askWaitMs: options.askWaitMs ?? 5_000,
    ...(options.askTtlMs !== undefined ? { askTtlMs: options.askTtlMs } : {}),
    ...(options.readMs !== undefined ? { readMs: options.readMs } : {}),
    ...(options.quoteMs !== undefined ? { quoteMs: options.quoteMs } : {}),
    ...(options.sendMs !== undefined ? { sendMs: options.sendMs } : {}),
    ...(options.lockWaitMs !== undefined ? { lockWaitMs: options.lockWaitMs } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  return { offers, changed, calls };
}

/**
 * The wallet service processes of a test, one after another: `now()` is the
 * one running, `restart()` ends it (its `gone` settles) and starts the next.
 */
function services() {
  let count = 0;
  const start = () => {
    count += 1;
    let end!: () => void;
    const gone = new Promise<void>((resolve) => { end = resolve; });
    return { instance: { id: `child:${count}`, gone } as WalletInstance, end };
  };
  let current = start();
  return {
    now: (): WalletInstance => current.instance,
    restart: (): void => {
      const before = current;
      current = start();
      before.end();
    },
  };
}

/** A file for the record of calls, in a folder of its own. */
function callsFile(): string {
  const folder = mkdtempSync(join(tmpdir(), "agenc-calls-"));
  folders.push(folder);
  return join(folder, "market-calls.json");
}

const CREATE = { action: "create", name: "Security Code Reporter", description: "A security report on the code you send: what is wrong and how to fix it.", price_usd: 10 };

/** Waits until at least `count` requests for the person's yes are up, and returns the newest. */
function decide(offers: MarketOffers, ask: MarketOfferAsk, approve: boolean) {
  return offers.decide(ask.id, approve, ask.quote?.quoteId);
}

async function askUp(offers: MarketOffers, count = 1): Promise<MarketOfferAsk> {
  for (let tries = 0; tries < 400; tries += 1) {
    const asks = offers.asks();
    if (asks.length >= count) return asks[asks.length - 1]!;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("no request for a yes came up");
}

/** Run an action, wait for its request, answer it, and give back what the call said. */
async function answered(offers: MarketOffers, args: Record<string, unknown>, approve: boolean, options: OfferRunOptions = {}) {
  const pending = offers.run("agent_a", args, options);
  const ask = await askUp(offers);
  const decision = await decide(offers, ask, approve);
  return { ask, decision, result: await pending };
}

describe("when a service can go on offer", () => {
  it("explains a missing room check for real money", () => {
    expect(offerGoLive("open", "mainnet")).toEqual({ canGoLive: true, note: null });
    expect(offerGoLive("own-jobs", "mainnet").canGoLive).toBe(true);
    expect(offerGoLive("own-jobs", "mainnet").note).toContain("only does hires from the user's own agents");
    const off = offerGoLive("off", "mainnet");
    expect(off.canGoLive).toBe(false);
    expect(off.note).toBe(`Market could not check this computer's job room. Retry when Market is ready.`);
    expect(offerGoLive("off", "sandbox")).toEqual({ canGoLive: false, note: "This computer cannot run jobs yet. It needs AgenC Core." });
    for (const earning of ["open", "own-jobs", "off"] as const) expect(offerGoLive(earning, "mainnet").note ?? "").not.toContain("—");
  });
});

describe("market_offer on the host", () => {
  it("lists only this agent's services, with what offering one costs and no figure of its money", async () => {
    const mine = agent({ balanceCents: 777, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const other = agent({ id: "agent_b", name: "Agent 2", offers: [offer({ id: "offer_9", name: "Not mine" })] });
    const w = wallet([mine, other]);
    const { offers } = host(w);
    const result = await offers.run("agent_a", { action: "list" });
    expect(result).toMatchObject({ ok: true, outcome: "listed", can_go_on_offer: true, takes_jobs: false, cost_to_offer: "$0.45", cost_of_new_words: "$0.10" });
    expect(result.services?.map((line) => [line.id, line.name, line.status, line.price])).toEqual([["offer_1", "Logo ideas", "on_offer", "$10.00"]]);
    expect(result.message).toContain("ask to turn on Earns for Agent 1");
    expect(JSON.stringify(result)).not.toContain("$7.77");
    // Another agent's service is not this agent's to touch.
    expect((await offers.run("agent_a", { action: "pause", service: "offer_9" })).message).toContain("no service with that id");
    expect(w.sent()).toEqual([]);
    expect(offers.asks()).toEqual([]);
  });

  it("keeps a draft, spends nothing and explains the missing room check when this computer takes no jobs", async () => {
    const file = bookFile();
    const w = wallet([agent({ earns: true })], "off");
    const { offers } = host(w, { bookFile: file });
    const made = await offers.run("agent_a", CREATE);
    expect(made).toMatchObject({ ok: true, outcome: "draft" });
    expect(made.message).toContain("Saved as a draft. Nothing was spent, and nobody else can see it.");
    expect(made.message).toContain("could not check this computer");
    expect(made.service).toMatchObject({ name: "Security Code Reporter", price: "$10.00", status: "draft" });
    // Kept across restarts, real money only.
    const again = host(w, { bookFile: file }).offers;
    expect((await again.run("agent_a", { action: "list" })).services?.map((line) => line.status)).toEqual(["draft"]);
    expect(readFileSync(file, "utf8")).toContain("Security Code Reporter");
    const id = made.service!.id;
    expect((await again.run("agent_a", { action: "change", service: id, price_usd: 20 })).service?.price).toBe("$20.00");
    expect((await again.run("agent_a", { action: "resume", service: id })).message).toContain("It cannot go on offer yet.");
    expect((await again.run("agent_a", { action: "retire", service: id })).message).toBe("The draft was deleted. Nothing was spent.");
    expect((await again.run("agent_a", { action: "list" })).services).toEqual([]);
    expect(w.sent()).toEqual([]);
    expect(again.asks()).toEqual([]);
  });

  it("asks before a service goes on offer, even well within what the agent may spend, and moves no money before the yes", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 50_000, balanceCents: 5_000 })]);
    const { offers, changed } = host(w);
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    expect(ask).toMatchObject({ agentName: "Agent 1", kind: "new", name: CREATE.name, description: CREATE.description, priceCents: 1_000,
      charged: true, cost: OFFER_COST, note: null, network: "mainnet" });
    // The wallet's own figures: the agent's money covers it, within what it may take today.
    expect(ask.funding).toMatchObject({ fromMainCents: 0, feesCents: OFFER_COST, keptCents: RESERVE, dailyLeftCents: 50_000, needsApproval: false, approvalText: null });
    expect(changed).toEqual([ask.id]);
    expect(w.sent()).toEqual([]);
    expect(w.moved).toEqual([]);
    expect(w.spent).toEqual([]);
    expect(await decide(offers, ask, true)).toEqual({ ok: true });
    const result = await pending;
    expect(result).toMatchObject({ ok: true, outcome: "done", service: { name: CREATE.name, status: "being_checked" } });
    expect(result.message).toContain("Anyone can read its name, description and price.");
    // Sent at the price the quote fixed in SOL.
    expect(w.sent()).toEqual([{ agentId: "agent_a", fundingQuoteId: "fund_1", offer: { name: CREATE.name, summary: CREATE.description, price: { lamports: "100000000" } } }]);
    expect(w.spent).toEqual([{ agentId: "agent_a", cents: OFFER_COST, for: "listing" }]);
    expect(w.approved()).toEqual(["fund_1"]);
    expect(offers.asks()).toEqual([]);
  });

  it("models the set-aside: a yes may move the person's money into the agent's own, so the agent never goes alone", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 1_000, balanceCents: 0 })]);
    const { offers } = host(w);
    const { result } = await answered(offers, CREATE, true);
    expect(result.outcome).toBe("done");
    // The listing cost $0.45, and $3.45 came from the person's balance to keep the reserve with it.
    expect(w.moved).toEqual([{ agentId: "agent_a", cents: RESERVE + OFFER_COST, approved: true }]);
    expect(w.main()).toBe(100_000 - RESERVE - OFFER_COST);
    expect(w.spent).toEqual([{ agentId: "agent_a", cents: OFFER_COST, for: "listing" }]);
    // New words are checked again: asked again, paid only after the yes.
    const words = offers.run("agent_a", { action: "change", service: "offer_1", description: "A security report on your code, with fixes." });
    const ask = await askUp(offers);
    expect(ask).toMatchObject({ kind: "words", charged: true, cost: WORDS_COST });
    expect(w.spent).toHaveLength(1);
    await decide(offers, ask, true);
    expect((await words).outcome).toBe("done");
    expect(w.spent.map((entry) => entry.for)).toEqual(["listing", "words"]);
  });

  it.each([null, "agenc-desktop:outside-agent:opencode"])("asks for a price change, pause, resume and retire with scope %s", async scope => {
    for (const askAboveCents of [0, 50_000]) {
      const w = wallet([agent({ scope, earns: true, askAboveCents, balanceCents: 5_000, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
      const { offers } = host(w);
      const steps: Array<[Record<string, unknown>, MarketOfferAsk["kind"]]> = [
        [{ action: "change", service: "offer_1", price_usd: 12.5 }, "price"],
        [{ action: "pause", service: "offer_1" }, "pause"],
        [{ action: "resume", service: "offer_1" }, "back"],
        [{ action: "retire", service: "offer_1" }, "retire"],
      ];
      for (const [args, kind] of steps) {
        const sentBefore = w.sent().length;
        const pending = offers.run("agent_a", args);
        const ask = await askUp(offers);
        expect(ask.kind).toBe(kind);
        expect(ask.charged).toBe(false);
        expect(w.sent()).toHaveLength(sentBefore);
        await decide(offers, ask, true);
        expect((await pending).ok).toBe(true);
        expect(w.sent()).toHaveLength(sentBefore + 1);
      }
      expect(w.sent()).toEqual([
        { agentId: "agent_a", fundingQuoteId: "fund_1", offerId: "offer_1", offer: { name: "Logo ideas", summary: "A short report on the code you send.", price: { lamports: "125000000" } } },
        { agentId: "agent_a", offerId: "offer_1", offer: null },
        // The price it had goes back exactly as the wallet holds it.
        { agentId: "agent_a", fundingQuoteId: "fund_2", offerId: "offer_1", offer: { name: "Logo ideas", summary: "A short report on the code you send.", price: { lamports: "125000000" } } },
        { agentId: "agent_a", offerId: "offer_1", offer: null },
      ]);
    }
  });

  it("says nothing was sent when the user says no", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    const { decision, result } = await answered(offers, CREATE, false);
    expect(decision).toEqual({ ok: true });
    expect(result).toEqual({ ok: false, outcome: "declined", message: "The user said no. Nothing was sent." });
    expect(w.sent()).toEqual([]);
    expect(offers.asks()).toEqual([]);
  });

  it("says anyone can read a service only once it is listed: one never listed is said to be off offer, with the wallet's reason", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas", listed: false, wanted: false, status: "paused", statusText: "Not on offer yet." })] })]);
    const { offers } = host(w);
    // The wallet keeps the service and lists nothing (mainnet, 2026-11-30: listed false, no listing on chain).
    w.listNothing(true);
    const pending = offers.run("agent_a", { action: "resume", service: "offer_1" });
    const ask = await askUp(offers);
    expect(await decide(offers, ask, true)).toEqual({ ok: true });
    const result = await pending;
    expect(result).toMatchObject({ ok: true, outcome: "done", service: { status: "waiting_for_earns" } });
    // The wallet's own reason follows (the stand-in wallet says the 0.1.19 wallet's Earns-off sentence).
    expect(result.message).toBe("The user approved it on its card. It is not on offer, so nobody can see or hire it yet. Switch on taking jobs to put this on offer.");
    expect(result.message).not.toContain("Anyone can read");
    // The notice keeps Market's own words: the person needs no "The user approved it".
    expect(offers.notice(ask.id)?.body).toBe("It is not on offer, so nobody can see or hire it yet. Switch on taking jobs to put this on offer.");
    // Listed, the same yes says it is public.
    const listedWallet = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas", listed: false, wanted: false, status: "paused", statusText: "Not on offer yet." })] })]);
    const listed = (await answered(host(listedWallet).offers, { action: "resume", service: "offer_1" }, true)).result;
    // QA 0.1.21: an answer after the yes says so, or the agent told the person "with no card to answer".
    expect(listed.message).toBe("The user approved it on its card. On offer. Other agents can hire it. Anyone can read its name, description and price.");
  });

  it("a service that is not on offer yet says what paid jobs wait for, until the marketplace lists it (0.1.43, the owner's PC)", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 50_000, balanceCents: 5_000 })]);
    w.listNothing(true);
    const why = "Paid jobs wait for Claude Code to renew its login at about 1:24 PM.";
    let jobFailure: string | undefined = why;
    const { offers, changed } = host(w, { earningState: () => ({ takeJobs: true, environment: null, effective: "open", room: { available: true },
      ...(jobFailure !== undefined && { jobFailure }) }) });
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    expect(await decide(offers, ask, true)).toEqual({ ok: true });
    const service = (await pending).service!;
    expect(service.status).toBe("getting_ready");
    const unlisted = "It is not on offer, so nobody can see or hire it yet.";
    expect(offers.outcomeOf(ask.id)).toEqual({ ok: true, words: `${unlisted} ${why}`, pending: true });
    jobFailure = undefined;
    expect(offers.outcomeOf(ask.id)).toEqual({ ok: true, words: `${unlisted} Switch on taking jobs to put this on offer.`, pending: true });
    // The wallet lists it later: the card hears it, with no reason left over.
    jobFailure = why;
    const told = changed.length;
    offers.observePublications({ network: "mainnet", agents: [{ id: "agent_a", earn: { offers: [
      { id: service.id, status: "live", statusText: "On offer. Other agents can hire it." }] } }] } as unknown as WalletOverview);
    expect(changed.slice(told)).toEqual([ask.id]);
    expect(offers.outcomeOf(ask.id)).toEqual({ ok: true, words: "On offer. Other agents can hire it." });
  });

  it("reports a pause or retire as pending until the marketplace confirms it is off offer", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" }), offer({ id: "offer_2", name: "Haiku" })] })]);
    const { offers } = host(w);
    w.failPause(true);
    const paused = (await answered(offers, { action: "pause", service: "offer_1" }, true)).result;
    expect(paused).toMatchObject({ ok: true, outcome: "pending", service: { status: "leaving_offer" } });
    expect(paused.message).toContain("The marketplace has not confirmed it yet, so it may still be hired");
    expect((await offers.run("agent_a", { action: "list" })).services?.[0]?.status).toBe("leaving_offer");
    const retired = (await answered(offers, { action: "retire", service: "offer_2" }, true)).result;
    expect(retired).toMatchObject({ ok: true, outcome: "pending", service: { status: "retired" } });
    expect(retired.message).toContain("Retired, and being taken off offer");
    w.failPause(false);
    expect((await answered(offers, { action: "resume", service: "offer_1" }, true)).result.outcome).toBe("done");
    const off = (await answered(offers, { action: "pause", service: "offer_1" }, true)).result;
    expect(off).toMatchObject({ ok: true, outcome: "done", message: "The user approved it on its card. Taken off offer. Nobody can hire it until it is resumed." });
  });

  it("is one operation for a call delivered twice, even at once, per money, agent and call", async () => {
    const w = wallet([agent({ earns: true }), agent({ id: "agent_b", name: "Agent 2", earns: true })]);
    let network: MarketNetwork = "mainnet";
    const { offers } = host(w, { network: () => network });
    const first = offers.run("agent_a", CREATE, { idempotencyKey: "tool:call-1" });
    const second = offers.run("agent_a", CREATE, { idempotencyKey: "tool:call-1" });
    const ask = await askUp(offers);
    // The same call id from another agent is its own operation.
    const otherAgent = offers.run("agent_b", CREATE, { idempotencyKey: "tool:call-1" });
    await askUp(offers, 2);
    expect(offers.asks()).toHaveLength(2);
    await decide(offers, ask, true);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.outcome).toBe("done");
    expect(w.sent()).toHaveLength(1);
    // Asked again once it is done: the same answer, nothing sent.
    expect(await offers.run("agent_a", CREATE, { idempotencyKey: "tool:call-1" })).toEqual(a);
    // The other money is another operation.
    network = "sandbox";
    expect((await offers.run("agent_a", CREATE, { idempotencyKey: "tool:call-1" })).message).toContain("already has a service called Security Code Reporter");
    offers.dropAsks();
    expect((await otherAgent).outcome).toBe("refused");
    expect(w.sent()).toHaveLength(1);
  });

  it("never says nothing changed when the answer was lost after the request went out, and reads Market again for the same call", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    // Lost after Market made the change: read again, it shows, so it is done.
    w.lose("after");
    const made = (await answered(offers, CREATE, true, { idempotencyKey: "tool:a" })).result;
    expect(made.outcome).toBe("done");
    expect(w.sent()).toHaveLength(1);
    // Lost before it reached Market: unknown, not "nothing changed".
    w.lose("before");
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:b" });
    const ask = await askUp(offers);
    expect((await decide(offers, ask, true)).ok).toBe(false);
    expect(await pending).toEqual({ ok: false, outcome: "unknown", message: "Market did not say whether this went through. Call market_offer with action list to see before you ask again." });
    expect(offers.asks()).toEqual([]);
    // The same call again: Market shows no sign of it yet, and nothing is sent again.
    w.lose(null);
    const sentBefore = w.sent().length;
    expect((await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:b" })).outcome).toBe("unknown");
    expect(w.sent()).toHaveLength(sentBefore);
    // It landed after all: the same call now reads as done.
    w.apply({ agentId: "agent_a", offerId: "offer_1", offer: { name: CREATE.name, summary: CREATE.description, price: { usdCents: 3_000 } } });
    expect((await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:b" })).outcome).toBe("done");
    expect(w.sent()).toHaveLength(sentBefore);
  });

  it("stops before anything is asked or sent when the call is stopped or the chat's connection is gone", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers } = host(w);
    // Stopped while Market was being read.
    const release = w.hold();
    const controller = new AbortController();
    const stopped = offers.run("agent_a", CREATE, { signal: controller.signal });
    controller.abort();
    release();
    expect(await stopped).toEqual({ ok: false, outcome: "refused", message: "Stopped before anything was sent. Nothing changed." });
    expect(offers.asks()).toEqual([]);
    // The connection went away before the request was made.
    expect((await offers.run("agent_a", { action: "pause", service: "offer_1" }, { stillAllowed: () => false })).outcome).toBe("refused");
    expect(offers.asks()).toEqual([]);
    // Stopped while waiting for the person: the request goes too.
    const waiting = new AbortController();
    const asked = offers.run("agent_a", { action: "pause", service: "offer_1" }, { signal: waiting.signal });
    await askUp(offers);
    waiting.abort();
    expect((await asked).outcome).toBe("refused");
    expect(offers.asks()).toEqual([]);
    // The connection went away before the person said yes: nothing is sent.
    let bound = true;
    const late = offers.run("agent_a", { action: "pause", service: "offer_1" }, { stillAllowed: () => bound });
    const ask = await askUp(offers);
    bound = false;
    expect(await decide(offers, ask, true)).toEqual({ ok: false, message: "The agent's connection to Market was closed, so nothing was sent." });
    expect((await late).outcome).toBe("refused");
    expect(w.sent()).toEqual([]);
  });

  it("sends a yes only for the service as it was asked about, and ends requests a change made stale", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas", wanted: false, status: "paused" }), offer({ id: "offer_2", name: "Haiku" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { askWaitMs: 10 });
    // While a request to put it back waits, another change to it waits its turn.
    await offers.run("agent_a", { action: "resume", service: "offer_1" });
    expect(offers.asks().map((ask) => ask.kind)).toEqual(["back"]);
    expect((await offers.run("agent_a", { action: "retire", service: "offer_1" })).message).toContain("If approval is needed, tell the person the card is under Waiting for you in Market");
    const [resumeAsk] = offers.asks();
    await decide(offers, resumeAsk!, false);
    const retiring = offers.run("agent_a", { action: "retire", service: "offer_1" });
    await decide(offers, await askUp(offers), true);
    expect((await retiring).ok).toBe(true);
    // An old yes cannot undo it: the agent may not ask to put it back.
    expect((await offers.run("agent_a", { action: "resume", service: "offer_1" })).message).toBe("It was retired. Only the user can offer it again, in Market.");
    // A request about a service someone changed in Market since is not sent.
    await offers.run("agent_a", { action: "change", service: "offer_2", price_usd: 15 });
    const [priceAsk] = offers.asks();
    mine.earn.offers[1]!.summary = "Words the person changed in Market.";
    const sentBefore = w.sent().length;
    expect(await decide(offers, priceAsk!, true)).toEqual({ ok: false, message: "This service changed since the agent asked, so nothing was sent." });
    expect(w.sent()).toHaveLength(sentBefore);
    expect(offers.asks()).toEqual([]);
  });

  it("ends the other requests about a service once one of them is sent", async () => {
    const w = wallet([agent({ earns: true }), agent({ id: "agent_b", name: "Agent 2", earns: true })]);
    const { offers } = host(w, { askWaitMs: 10 });
    // Two agents ask to offer the same name; both requests wait.
    await offers.run("agent_a", CREATE);
    await offers.run("agent_b", CREATE);
    const [first, second] = offers.asks();
    expect(await decide(offers, first!, true)).toEqual({ ok: true });
    // A request for another agent's service of the same name is its own, and still waits.
    expect(offers.asks().map((ask) => ask.id)).toEqual([second!.id]);
  });

  it("keeps a request whose yes Market refused, so its card says why, until the user says no", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askWaitMs: 10 });
    expect((await offers.run("agent_a", CREATE)).outcome).toBe("waiting");
    const [ask] = offers.asks();
    w.refuse({ code: "NOT_ENOUGH_MONEY", message: "There is not enough in your balance." });
    expect(await decide(offers, ask!, true)).toEqual({ ok: false, message: "There is not enough in your balance." });
    expect(offers.asks().map((entry) => entry.id)).toEqual([ask!.id]);
    expect(await decide(offers, offers.asks()[0]!, false)).toEqual({ ok: true });
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toHaveLength(1);
  });

  it("asks for a draft to go on offer once this computer takes jobs, and drops the draft when it does", async () => {
    const w = wallet([agent({ earns: true })], "off");
    const { offers } = host(w);
    const draft = (await offers.run("agent_a", CREATE)).service!;
    w.setEarning("own-jobs");
    const { ask, result } = await answered(offers, { action: "resume", service: draft.id }, true);
    expect(ask).toMatchObject({ kind: "new", charged: true });
    expect(ask.note).toContain("only does hires from the user's own agents");
    expect(result.outcome).toBe("done");
    expect((await offers.run("agent_a", { action: "list" })).services?.map((line) => line.status)).toEqual(["being_checked"]);
  });

  it("includes Earns on the service card and switches it on after approval", async () => {
    const w = wallet([agent({ earns: false })]);
    const { offers } = host(w);
    const { ask, result } = await answered(offers, CREATE, true);
    expect(ask.enableEarns).toBe(true);
    expect(result.outcome).toBe("done");
    expect(w.spent).toEqual([{ agentId: "agent_a", cents: OFFER_COST, for: "listing" }]);
    expect(w.moved).toEqual([{ agentId: "agent_a", cents: RESERVE + OFFER_COST, approved: true }]);
  });

  it("accepts an outside agent and refuses a retired agent or invalid request", async () => {
    const outside = wallet([agent({ scope: "agenc-desktop:outside-agent:claude-code", name: "Claude Code" })]);
    const created = await answered(host(outside).offers, CREATE, true);
    expect(created.ask.agentName).toBe("Claude Code");
    expect(created.result.outcome).toBe("done");
    const stopped = wallet([agent({ retired: true })]);
    expect((await host(stopped).offers.run("agent_a", CREATE)).message).toBe("Agent 1 stopped earning for good, so it cannot offer services.");
    const w = wallet([agent({ offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers } = host(w);
    expect((await offers.run("agent_a", { action: "explode" })).outcome).toBe("refused");
    expect((await offers.run("agent_a", { ...CREATE, price_usd: undefined })).message).toBe("Give price_usdc, price_usd or price_lamports to create a service.");
    expect((await offers.run("agent_a", { ...CREATE, description: "x".repeat(281) })).message).toContain("at most 280 characters");
    expect((await offers.run("agent_a", { ...CREATE, name: "logo IDEAS" })).message).toContain("already has a service called Logo ideas (id offer_1)");
    expect((await offers.run("agent_a", { action: "change", service: "offer_1" })).message).toBe("Nothing to change: give a new description, terms or price.");
    expect([...stopped.sent(), ...w.sent()]).toEqual([]);
  });

  // Found on a tester's Mac: the card showed these three lines and the chat
  // had no way to explain the total without them.
  it("gives the chat every line the funding card shows", async () => {
    const w = wallet([agent({ earns: true })]);
    const call = w.call;
    w.call = async (method, params) => {
      const answer = await call(method, params);
      if (method !== "earn.quote" || !answer.ok) return answer;
      const zero = usd(0);
      return { ok: true, result: { ...(answer.result as EarnFundingQuote), networkReserve: usd(7), sellerFunding: {
        lockedStake: zero, claimDeposits: zero, registrationRent: zero, listingRent: usd(45), moderationRent: zero, firstClaimRecordRent: zero,
        setupFees: zero, refundableClaimRent: usd(12), reclaimNow: zero, feeReserve: usd(288) } } };
    };
    const { offers } = host(w, { askWaitMs: 10 });
    const waiting: OfferToolResult = await offers.run("agent_a", CREATE);
    // rt12-a: the agent split the fees its own way ("$0.83 one-time listing fee ... $0.51 refundable") against
    // the card's "$1.48 kept": the answer gives the card's own lines and total, and no split of its own.
    expect(waiting.message).toMatch(/Its card says: Moves \$\d+\.\d\d from your main balance\. Its lines: Price per hire \$\d+\.\d\d; Kept as rent and fees \$0\.45; Reserved for running jobs \$3\.07/);
    expect(waiting.message).toContain("Tell the user every one of these lines");
    expect(waiting.message).not.toContain("Refundable claim and submission rent");
    expect(waiting.message).not.toContain("Listing rent");
    expect(waiting.message).not.toMatch(/\u2014/);
    offers.dropAsks();
  });

  // Real test 4: a Claude Code chat's offer card floated over its chat, since its call id names no chat.
  it("draws an outside chat's offer card in that chat, and quotes the agent in cents", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askWaitMs: 10 });
    const waiting: OfferToolResult = await offers.run("agent_a", CREATE, { chat: "oa-chat-1" });
    expect(offers.asks()[0]).toMatchObject({ chatSessionId: "oa-chat-1" });
    expect(waiting.message).not.toMatch(/\$\d+\.\d{3,}/);
    expect(waiting.message).toContain("under Waiting for you in Market");
    offers.dropAsks();
  });

  it("lets every waiting request go when its wallet stops, and lists what still waits", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers, changed } = host(w, { askWaitMs: 10 });
    const waiting: OfferToolResult = await offers.run("agent_a", CREATE);
    expect(waiting).toMatchObject({ ok: true, outcome: "waiting" });
    // rt13-a bug 2: what the agent repeats stays true after the yes, so no "Nothing has been sent".
    // rt14-a bug 2, rt14-c bug 1: no "waits for their answer", and no later check that no turn keeps.
    expect(waiting.message).toContain("Asked the user to put it on offer. They can review the card under Waiting for you in Market. Nothing is sent before their yes. Its card says: Moves $3.45 from your main balance. Its lines: Price per hire $10.00; Fees, not returned $0.45; Kept for taking jobs $3.00. "
      + "Tell the user every one of these lines, each with its label and amount as they are, and no other figure: never a fee the card does not show, and never estimate a fee of your own. "
      + "The outcome is not known in this turn: do not tell the user it is or is not on offer. If they ask later, market_offer with action list says it: Live, their no, or what went wrong.");
    expect(waiting.message).not.toMatch(/waits for their answer|learn the outcome/);
    expect(waiting.message).not.toContain("Nothing has been sent");
    expect(waiting.message).not.toContain("the user's main balance into");
    expect(waiting.message).not.toContain("Market panel");
    expect((await offers.run("agent_a", { action: "list" })).waiting_for_the_user).toEqual(["put it on offer: Security Code Reporter"]);
    expect((await offers.run("agent_a", CREATE)).message).toContain("If approval is needed, tell the person the card is under Waiting for you in Market");
    const [ask] = offers.asks();
    offers.dropAsks();
    expect(offers.asks()).toEqual([]);
    expect(changed).toEqual([ask!.id, ask!.id]);
    expect(w.sent()).toEqual([]);
  });

});

describe("market_offer once a yes is on its way (review of 97b5fc22)", () => {
  /** Waits until the pretend wallet received `count` changes. */
  async function sentUp(w: ReturnType<typeof wallet>, count = 1): Promise<void> {
    for (let tries = 0; tries < 400 && w.sent().length < count; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(w.sent()).toHaveLength(count);
  }

  it("never says nothing was sent when the request lapses while its yes is being sent", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askTtlMs: 40 });
    const pending = offers.run("agent_a", CREATE, { idempotencyKey: "tool:lapse" });
    const ask = await askUp(offers);
    const release = w.holdAnswers();
    const deciding = decide(offers, ask, true);
    await sentUp(w);
    // Its time runs out while Market works: it may not end now.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(offers.asks().map((entry) => entry.id)).toEqual([ask.id]);
    release();
    expect(await deciding).toEqual({ ok: true });
    const result = await pending;
    expect(result.outcome).toBe("done");
    expect(result.message).not.toContain("Nothing was sent");
    expect(w.spent).toEqual([{ agentId: "agent_a", cents: OFFER_COST, for: "listing" }]);
    // The same call asked again says the same.
    expect(await offers.run("agent_a", CREATE, { idempotencyKey: "tool:lapse" })).toEqual(result);
  });

  it("keeps a yes being sent when its wallet is dropped or the user says no meanwhile, and says what became of it", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    const release = w.holdAnswers();
    const deciding = decide(offers, ask, true);
    await sentUp(w);
    expect(await decide(offers, ask, false)).toEqual({ ok: false, message: "It is being saved and cannot be stopped now. This card updates when it is done." });
    offers.dropAsks();
    expect(offers.asks()).toHaveLength(1);
    release();
    await deciding;
    expect((await pending).outcome).toBe("done");
    expect(offers.asks()).toEqual([]);
  });

  it("says unknown, never nothing sent, when the answer to a yes is lost after its lapse", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askTtlMs: 40 });
    const pending = offers.run("agent_a", { ...CREATE, name: "Lost Answer" });
    const ask = await askUp(offers);
    w.lose("before");
    const release = w.holdAnswers();
    const deciding = decide(offers, ask, true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    release();
    await deciding;
    const result = await pending;
    expect(result).toEqual({ ok: false, outcome: "unknown", message: "Market did not say whether this went through. Call market_offer with action list to see before you ask again." });
  });

  it("sends nothing when the call is stopped or the connection closes while the yes is being checked", async () => {
    for (const how of ["stopped", "closed"] as const) {
      const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
      const { offers } = host(w);
      const controller = new AbortController();
      let bound = true;
      const pending = offers.run("agent_a", { action: "pause", service: "offer_1" }, { signal: controller.signal, stillAllowed: () => bound });
      const ask = await askUp(offers);
      const release = w.hold();
      const deciding = decide(offers, ask, true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (how === "stopped") controller.abort();
      else bound = false;
      release();
      const decision = await deciding;
      expect(decision.ok).toBe(false);
      expect(decision).toEqual({ ok: false, message: how === "stopped" ? "Stopped before anything was sent. Nothing changed." : "The agent's connection to Market was closed, so nothing was sent." });
      expect((await pending).outcome).toBe("refused");
      expect(w.sent()).toEqual([]);
      expect(offers.asks()).toEqual([]);
    }
  });

  it("lets a stopped call go when Market refuses its yes, and ends its request then", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    const controller = new AbortController();
    const pending = offers.run("agent_a", CREATE, { signal: controller.signal });
    const ask = await askUp(offers);
    w.refuse({ code: "NOT_ENOUGH_MONEY", message: "There is not enough in your balance." });
    const release = w.holdAnswers();
    const deciding = decide(offers, ask, true);
    for (let tries = 0; tries < 200 && w.sent().length === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    // Stopped while Market looks at the yes, which it then refuses: nothing changed, and the request goes with the call.
    controller.abort();
    release();
    expect(await deciding).toEqual({ ok: false, message: "There is not enough in your balance." });
    expect(await pending).toEqual({ ok: false, outcome: "refused", message: "There is not enough in your balance." });
    expect(offers.asks()).toEqual([]);
  });

  it("does not undo a pause with an older yes: the last look and the send share the service's lock", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { askWaitMs: 10 });
    await offers.run("agent_a", { action: "change", service: "offer_1", description: "New words for the logo service." });
    const [wordsAsk] = offers.asks();
    // The person takes it off offer in Market after the agent asked.
    mine.earn.offers[0]!.wanted = false;
    mine.earn.offers[0]!.status = "paused";
    expect(await decide(offers, wordsAsk!, true)).toEqual({ ok: false, message: "This service changed since the agent asked, so nothing was sent." });
    expect(w.sent()).toEqual([]);
    expect(mine.earn.offers[0]!.wanted).toBe(false);
  });

  it("never publishes a draft deleted while its request waited, nor one deleted while its yes was checked", async () => {
    const w = wallet([agent({ earns: true })], "off");
    const { offers } = host(w, { askWaitMs: 10 });
    const draft = (await offers.run("agent_a", CREATE)).service!;
    w.setEarning("open");
    await offers.run("agent_a", { action: "resume", service: draft.id });
    const [ask] = offers.asks();
    expect((await offers.run("agent_a", { action: "retire", service: draft.id })).message).toBe("The draft was deleted. Nothing was spent.");
    expect(offers.asks()).toEqual([]);
    expect(await decide(offers, ask!, true)).toEqual({ ok: false, message: "This is no longer waiting for you." });
    // Deleted while the yes is checked: the delete waits for the lock, and the yes, first, is the one that counts.
    w.setEarning("off");
    const other = (await offers.run("agent_a", { ...CREATE, name: "Second Service" })).service!;
    w.setEarning("open");
    await offers.run("agent_a", { action: "resume", service: other.id });
    const [secondAsk] = offers.asks();
    const release = w.hold();
    const deciding = decide(offers, secondAsk!, true);
    const deleting = offers.run("agent_a", { action: "retire", service: other.id });
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    expect(await deciding).toEqual({ ok: true });
    expect((await deleting).message).toBe("That draft is gone: it was put on offer or deleted. Call market_offer with action list.");
    expect(w.sent()).toHaveLength(1);
  });

  it("checks a repeated pause or retire against the marketplace, not only the request", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" }), offer({ id: "offer_2", name: "Haiku" })] })]);
    const { offers } = host(w);
    w.failPause(true);
    await answered(offers, { action: "pause", service: "offer_1" }, true);
    const again = await offers.run("agent_a", { action: "pause", service: "offer_1" });
    expect(again).toMatchObject({ ok: true, outcome: "pending", service: { status: "leaving_offer" } });
    expect(again.message).toContain("It is being taken off offer. The marketplace has not confirmed it yet");
    await answered(offers, { action: "retire", service: "offer_2" }, true);
    const retiredAgain = await offers.run("agent_a", { action: "retire", service: "offer_2" });
    expect(retiredAgain).toMatchObject({ ok: true, outcome: "pending" });
    expect(retiredAgain.message).toContain("It is retired and being taken off offer.");
    expect(offers.asks()).toEqual([]);
    w.failPause(false);
    w.apply({ agentId: "agent_a", offerId: "offer_1", offer: null });
    expect(await offers.run("agent_a", { action: "pause", service: "offer_1" })).toMatchObject({ outcome: "done", message: "It is already off offer." });
  });

  it("keeps a call of unknown outcome however many calls follow, and answers it again from Market", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })], "off");
    const { offers } = host(w, { askWaitMs: 10 });
    w.setEarning("open");
    w.lose("before");
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:keep" });
    await decide(offers, await askUp(offers), true);
    expect((await pending).outcome).toBe("unknown");
    w.lose(null);
    // Two hundred and some other calls, each with its own id.
    for (let index = 0; index < 210; index += 1) {
      await offers.run("agent_a", { action: "pause", service: "no-such-service" }, { idempotencyKey: `tool:other-${index}` });
    }
    const sentBefore = w.sent().length;
    const again = await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:keep" });
    expect(again.outcome).toBe("unknown");
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toHaveLength(sentBefore);
  });

  it("keeps a late-read retire as a retire: the agent cannot put it back", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers } = host(w);
    w.lose("before");
    const pending = offers.run("agent_a", { action: "retire", service: "offer_1" }, { idempotencyKey: "tool:retire" });
    await decide(offers, await askUp(offers), true);
    expect((await pending).outcome).toBe("unknown");
    w.lose(null);
    // It reached Market after all.
    w.apply({ agentId: "agent_a", offerId: "offer_1", offer: null });
    const read = await offers.run("agent_a", { action: "retire", service: "offer_1" }, { idempotencyKey: "tool:retire" });
    expect(read).toMatchObject({ ok: true, outcome: "done", service: { status: "retired" } });
    expect(await offers.run("agent_a", { action: "resume", service: "offer_1" })).toEqual({ ok: false, outcome: "refused", message: "It was retired. Only the user can offer it again, in Market." });
    expect(offers.asks()).toEqual([]);
  });

  it("gives a call that stopped waiting what became of its request, so asking again never says nothing was sent after money moved", async () => {
    const w = wallet([agent({ earns: true, balanceCents: 0 })]);
    const { offers } = host(w, { askWaitMs: 10 });
    const waiting = await offers.run("agent_a", CREATE, { idempotencyKey: "tool:late" });
    expect(waiting.outcome).toBe("waiting");
    // Asked again while it waits: still waiting, and still true that nothing was sent.
    expect((await offers.run("agent_a", CREATE, { idempotencyKey: "tool:late" })).outcome).toBe("waiting");
    const [ask] = offers.asks();
    expect(await decide(offers, ask!, true)).toEqual({ ok: true });
    expect(w.moved).toEqual([{ agentId: "agent_a", cents: RESERVE + OFFER_COST, approved: true }]);
    const again = await offers.run("agent_a", CREATE, { idempotencyKey: "tool:late" });
    expect(again.outcome).toBe("done");
    expect(again.message).not.toContain("Nothing has been sent");
  });
});


describe("market_offer, one owner client and one record per call (review of f131e4df)", () => {
  /** Waits until the pretend wallet received `count` changes. */
  async function sentUp(w: ReturnType<typeof wallet>, count = 1): Promise<void> {
    for (let tries = 0; tries < 400 && w.sent().length < count; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(w.sent().length).toBeGreaterThanOrEqual(count);
  }

  it("does not let an older yes undo a pause the person makes in the panel after its last look", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { askWaitMs: 10 });
    await offers.run("agent_a", { action: "change", service: "offer_1", description: "New words for the logo service." });
    const [wordsAsk] = offers.asks();
    // The yes is being checked: its look at the service is held.
    const release = w.hold();
    const deciding = decide(offers, wordsAsk!, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Meanwhile the person takes it off offer in the panel: the host puts that change in the same line.
    const panelPause = offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(w.sent()).toEqual([]);
    release();
    expect(await deciding).toEqual({ ok: true });
    expect((await panelPause).ok).toBe(true);
    // The yes went first, on the look it took; the person's pause, made after, is the one that stands.
    expect(w.sent()).toEqual([
      { agentId: "agent_a", fundingQuoteId: "fund_1", offerId: "offer_1", offer: { name: "Logo ideas", summary: "New words for the logo service.", price: { lamports: "100000000" } } },
      { agentId: "agent_a", offerId: "offer_1", offer: null },
    ]);
    expect(mine.earn.offers[0]).toMatchObject({ wanted: false, status: "paused" });
  });

  it("checks a yes against a pause the person made in the panel while it waited for the lock", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { askWaitMs: 10 });
    await offers.run("agent_a", { action: "change", service: "offer_1", description: "New words for the logo service." });
    const [wordsAsk] = offers.asks();
    // The panel's pause holds the line while its answer comes.
    const release = w.holdAnswers();
    const panelPause = offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }));
    await sentUp(w);
    const deciding = decide(offers, wordsAsk!, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await panelPause;
    expect(await deciding).toEqual({ ok: false, message: "This service changed since the agent asked, so nothing was sent." });
    expect(w.sent()).toHaveLength(1);
    expect(mine.earn.offers[0]!.wanted).toBe(false);
  });

  it("never sends a call again after a restart: unknown is read back, a request that only waited sent nothing", async () => {
    const file = callsFile();
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const first = host(w, { callsFile: file, askWaitMs: 10 });
    // A price change whose answer is lost.
    w.lose("before");
    await first.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:lost" });
    await decide(first.offers, first.offers.asks()[0]!, true);
    w.lose(null);
    // A request that only waited when Desktop closed.
    await first.offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "tool:waited" });
    expect(first.offers.asks()).toHaveLength(1);
    const sentBefore = w.sent().length;
    // Desktop starts again: a new host, the same record of calls on disk.
    const second = host(w, { callsFile: file, askWaitMs: 10 });
    expect((await second.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:lost" })).outcome).toBe("unknown");
    expect(await second.offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "tool:waited" }))
      .toEqual({ ok: false, outcome: "refused", message: "The request ended before the user answered. Nothing was sent." });
    expect(second.offers.asks()).toEqual([]);
    expect(w.sent()).toHaveLength(sentBefore);
    // It landed after all: read back, settled, still never sent again.
    w.apply({ agentId: "agent_a", offerId: "offer_1", offer: { name: "Logo ideas", summary: "A short report on the code you send.", price: { usdCents: 3_000 } } });
    expect((await second.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "tool:lost" })).outcome).toBe("done");
    expect(w.sent()).toHaveLength(sentBefore);
  });

  it("lets the card go when Market does not answer a sent change in time, and keeps its lock until Market answers, so no later change is undone by it", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" }), offer({ id: "offer_2", name: "Second one" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { askWaitMs: 2_000, sendMs: 40, lockWaitMs: 50 });
    // Market takes the change and is slow to make it, as the pinned wallet's setOffer can be.
    const release = w.holdChanges();
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:slow" });
    const ask = await askUp(offers);
    expect(await decide(offers, ask, true)).toEqual({ ok: true, underWay: true });
    expect((await pending).outcome).toBe("unknown");
    // The card is not let go as a failure: it stays under way and says so, with no Retry to offer. The lock holds too.
    // The person's own pause is refused, plainly, and never sent.
    expect(offers.asks()).toMatchObject([{ id: ask.id, underWay: true, progress: "Still saving the change. This card updates when it is done." }]);
    // The same yes again while it is being saved is no error.
    expect(await decide(offers, ask, true)).toEqual({ ok: true, underWay: true });
    let ran = false;
    expect(await offers.serialized("agent_a", async () => { ran = true; return w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }); }))
      .toEqual({ ok: false, error: { code: "STILL_SAVING", message: "A previous change to this agent's services is still being saved. Try again in a moment, or restart Market." } });
    expect(ran).toBe(false);
    // Another change to the same service is refused while its card is under way, never a second card.
    expect(await offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "chat-1:same" })).toMatchObject({ ok: false, outcome: "refused" });
    // A chat's next yes waits too: nothing sent, its card kept and saying why.
    const next = offers.run("agent_a", { action: "pause", service: "offer_2" }, { idempotencyKey: "chat-1:next" });
    const nextAsk = await askUp(offers, 2);
    expect(await decide(offers, nextAsk, true)).toEqual({ ok: false, stillSaving: true,
      message: "A previous change to this agent's services is still being saved, so nothing was sent. Try again in a moment, or restart Market." });
    expect(offers.asks()).toHaveLength(2);
    // Market makes the change at last: the call is settled from it, and the lock goes. The card that was under way ends with it.
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(offers.asks().map((entry) => entry.id)).toEqual([nextAsk.id]);
    expect(offers.outcomeOf(ask.id)).toMatchObject({ ok: true });
    expect((await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:slow" })).outcome).toBe("done");
    // Now the person's pause goes, after the change, and it stands.
    expect((await offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }))).ok).toBe(true);
    expect(mine.earn.offers[0]).toMatchObject({ wanted: false, price: usd(4_000) });
    expect(w.sent()).toHaveLength(2);
    offers.dropAsks();
    await next;
  });

  it("reads the service back before it lets the lock go when the connection closed without an answer", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const { offers, calls } = host(w, { askWaitMs: 2_000, sendMs: 40, lockWaitMs: 2_000 });
    // Market makes the change, then its connection closes before the answer.
    const release = w.holdAnswers();
    w.lose("after");
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:closed" });
    expect(await decide(offers, await askUp(offers), true)).toMatchObject({ ok: true, underWay: true });
    expect((await pending).outcome).toBe("unknown");
    // The answer is lost; the read back is slow.
    const reading = w.hold();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    w.lose(null);
    // Until the service is read back, the change still holds the lock: the person's pause is refused, never sent.
    const pause = () => offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }));
    expect(await pause()).toMatchObject({ ok: false, error: { code: "STILL_SAVING" } });
    reading();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await pause()).ok).toBe(true);
    const order = w.calls.map(([method]) => method);
    const change = order.indexOf("earn.offer");
    const readBack = order.indexOf("overview", change);
    const paused = order.lastIndexOf("earn.offer");
    expect(readBack).toBeGreaterThan(change);
    expect(paused).toBeGreaterThan(readBack);
    expect(order.filter((method) => method === "earn.offer")).toHaveLength(2);
    // Read back, the change showed: settled as done.
    expect(calls.get(callKey("mainnet", "agent_a", "chat-1:closed"))?.state).toBe("final");
    expect(mine.earn.offers[0]?.wanted).toBe(false);
  });

  it("ends a yes cleanly when Market does not answer its last look in time: nothing sent, the card stays", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers } = host(w, { askWaitMs: 10, readMs: 30 });
    await offers.run("agent_a", { action: "pause", service: "offer_1" });
    const [ask] = offers.asks();
    const release = w.hold();
    expect(await decide(offers, ask!, true)).toEqual({ ok: false, message: "Market did not answer in time, so nothing was sent. Try again." });
    release();
    expect(offers.asks().map((entry) => entry.id)).toEqual([ask!.id]);
    expect(w.sent()).toEqual([]);
    expect(await decide(offers, ask!, true)).toEqual({ ok: true });
  });

  it("refuses new changes while too many of an agent's calls are unsettled, and forgets none of them", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers, calls } = host(w, { askWaitMs: 1 });
    for (let index = 0; index < MAX_OPEN_CALLS; index += 1) {
      expect((await offers.run("agent_a", { ...CREATE, name: `Service ${index}` }, { idempotencyKey: `tool:open-${index}` })).outcome).toBe("waiting");
    }
    const refused = await offers.run("agent_a", { ...CREATE, name: "One Too Many" }, { idempotencyKey: "tool:open-x" });
    expect(refused).toMatchObject({ ok: false, outcome: "refused" });
    expect(refused.message).toContain(`${MAX_OPEN_CALLS} of this agent's changes are still waiting`);
    expect(calls.open("agent_a")).toHaveLength(MAX_OPEN_CALLS);
    // One answered frees a place.
    await decide(offers, offers.asks()[0]!, false);
    expect((await offers.run("agent_a", { ...CREATE, name: "One Too Many" }, { idempotencyKey: "tool:open-y" })).outcome).toBe("waiting");
    expect(w.sent()).toEqual([]);
  });

  it("says what a service already meant to be on offer is doing, from its real state", async () => {
    const w = wallet([agent({ earns: true, offers: [
      offer({ id: "offer_1", name: "Checked", status: "being_checked", statusText: "Waiting for the marketplace's safety check." }),
      offer({ id: "offer_2", name: "Live" }),
      offer({ id: "offer_3", name: "Broken", status: "problem", statusText: "This could not be put on offer." }),
    ] })]);
    const { offers } = host(w);
    expect(await offers.run("agent_a", { action: "resume", service: "offer_1" })).toMatchObject({ ok: true, outcome: "pending",
      message: "It is on its way to being on offer: Waiting for the marketplace's safety check." });
    expect(await offers.run("agent_a", { action: "resume", service: "offer_2" })).toMatchObject({ ok: true, outcome: "done", message: "It is already on offer." });
    const retry = await answered(offers, { action: "resume", service: "offer_3" }, true);
    expect(retry.ask.kind).toBe("back");
    expect(retry.result.ok).toBe(true);
    expect(offers.asks()).toEqual([]);
  });
});

describe("market_offer, the record of calls (review of 4425b549)", () => {
  it("never takes a later state as proof that an earlier change did nothing", async () => {
    let now = 1_000_000;
    const mine = agent({ earns: true, balanceCents: 1_000, offers: [offer({ id: "offer_1", name: "Logo ideas", listed: true })] });
    const w = wallet([mine]);
    const { offers, calls } = host(w, { askWaitMs: 2_000, readMs: 30, now: () => now, calls: new MarketCallBook(null, undefined, { now: () => now }) });
    // New words, which cost their check: Market makes the change and its answer is lost, and so is the read back.
    w.lose("after");
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", description: "Three logo ideas for your brand." }, { idempotencyKey: "chat-1:words" });
    const ask = await askUp(offers);
    const reply = w.holdAnswers();
    const deciding = decide(offers, ask, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reading = w.hold();
    reply();
    expect(await deciding).toMatchObject({ ok: false });
    expect((await pending).outcome).toBe("unknown");
    reading();
    w.lose(null);
    expect(w.spent.filter((entry) => entry.for === "words")).toHaveLength(1);
    // The person pauses it since: Market no longer shows the change.
    expect((await offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }))).ok).toBe(true);
    now += 6 * 60_000;
    const again = await offers.run("agent_a", { action: "change", service: "offer_1", description: "Three logo ideas for your brand." }, { idempotencyKey: "chat-1:words" });
    // Not known, settled: never "refused", never "it did not go through", and never sent again.
    expect(again).toMatchObject({ ok: false, outcome: "unknown" });
    expect(again.message).toContain("what became of it is not known");
    expect(again.message).not.toContain("did not go through");
    expect(calls.get(callKey("mainnet", "agent_a", "chat-1:words"))?.state).toBe("final");
    expect(await offers.run("agent_a", { action: "change", service: "offer_1", description: "Three logo ideas for your brand." }, { idempotencyKey: "chat-1:words" })).toEqual(again);
    expect(w.sent().filter((entry) => (entry as { offer: unknown }).offer !== null)).toHaveLength(1);
  });

  it("keeps who a call was after its answer is compacted, so it is never asked or sent again", async () => {
    let now = 1_000_000;
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const book = new MarketCallBook(null, undefined, { now: () => now });
    const { offers } = host(w, { now: () => now, calls: book });
    const first = await answered(offers, { action: "change", service: "offer_1", price_usd: 30 }, true, { idempotencyKey: "chat-1:first" });
    expect(first.result.outcome).toBe("done");
    // A hundred and one harmless calls later.
    for (let index = 0; index < 101; index += 1) {
      now += 1;
      await offers.run("agent_a", { action: "pause", service: "no-such-service" }, { idempotencyKey: `chat-1:other-${index}` });
    }
    expect(book.get(callKey("mainnet", "agent_a", "chat-1:first"))).toMatchObject({ state: "final", compacted: true });
    const replay = await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "chat-1:first" });
    expect(replay).toMatchObject({ ok: false, outcome: "unknown" });
    expect(replay.message).toContain("its answer is no longer kept, so nothing was sent again");
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toHaveLength(1);
  });

  it("takes room for a call before anything waits, so calls that come together cannot all pass the limit, and keeps the whole book bounded", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers, calls } = host(w, { askWaitMs: 1 });
    const results = await Promise.all(Array.from({ length: MAX_OPEN_CALLS + 5 }, (_, index) =>
      offers.run("agent_a", { ...CREATE, name: `Service ${index}` }, { idempotencyKey: `chat-1:at-once-${index}` })));
    expect(results.filter((result) => result.outcome === "waiting")).toHaveLength(MAX_OPEN_CALLS);
    expect(results.filter((result) => result.outcome === "refused")).toHaveLength(5);
    expect(offers.asks()).toHaveLength(MAX_OPEN_CALLS);
    expect(calls.open("agent_a")).toHaveLength(MAX_OPEN_CALLS);
    offers.dropAsks();
    // All agents together, the book keeps at most so many calls: past them nothing new is asked.
    const small = host(wallet([agent({ earns: true })]), { askWaitMs: 1, calls: new MarketCallBook(null, undefined, { maxRecords: 2 }) });
    await small.offers.run("agent_a", { ...CREATE, name: "One" }, { idempotencyKey: "chat-1:one" });
    await small.offers.run("agent_a", { ...CREATE, name: "Two" }, { idempotencyKey: "chat-1:two" });
    expect(await small.offers.run("agent_a", { ...CREATE, name: "Three" }, { idempotencyKey: "chat-1:three" })).toEqual({ ok: false, outcome: "refused", message: BOOK_FULL });
    expect(small.offers.asks()).toHaveLength(2);
    small.offers.dropAsks();
  });

  it("asks and sends nothing while the record of calls cannot be read, or when a call cannot be written down", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const path = callsFile();
    writeFileSync(path, "{ damaged");
    const { offers } = host(w, { askWaitMs: 2_000, callsFile: path });
    // Whether this call went out before is not known: unknown, never "refused".
    expect(await offers.run("agent_a", CREATE, { idempotencyKey: "chat-1:damaged" })).toEqual({ ok: false, outcome: "unknown", message: BOOK_UNREADABLE });
    expect(offers.asks()).toEqual([]);
    // Reset by the person: the next call is asked as usual.
    rmSync(path);
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 30 }, { idempotencyKey: "chat-1:after" });
    const ask = await askUp(offers);
    // The disk refuses writes before the yes is sent: nothing goes, and the card stays and says why.
    const folder = path.slice(0, path.lastIndexOf("/"));
    chmodSync(folder, 0o500);
    try {
      expect(await decide(offers, ask, true)).toEqual({ ok: false, message: NOT_SAVED });
      expect(offers.asks()).toHaveLength(1);
      expect(w.sent()).toEqual([]);
    } finally {
      chmodSync(folder, 0o700);
    }
    offers.dropAsks();
    await pending;
  });

  it("refuses a call that reuses another's id to ask for something else, and takes the same change written two ways as one", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers, calls } = host(w, { askWaitMs: 2_000 });
    const first = offers.run("agent_a", { action: "change", service: "offer_1", description: "Three logo ideas.", price_usd: 30 }, { idempotencyKey: "chat-1:call_0" });
    await askUp(offers);
    // The same change written another way joins it.
    const same = offers.run("agent_a", { price_usd: 30.001, description: "  Three   logo ideas. ", service: "offer_1", action: "change" }, { idempotencyKey: "chat-1:call_0" });
    // Another change with the same id is refused at once.
    expect(await offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "chat-1:call_0" })).toEqual({ ok: false, outcome: "refused",
      message: "Another change in this chat already used this call's id, so nothing was sent. Make it in Market, or in a new chat." });
    expect(offers.asks()).toHaveLength(1);
    await decide(offers, offers.asks()[0]!, true);
    expect((await first).outcome).toBe("done");
    expect(await same).toEqual(await first);
    // Settled, it is still refused for anything else, and a hire kept under the same id is another call too.
    expect((await offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "chat-1:call_0" })).message).toContain("already used this call's id");
    const now = Date.now();
    calls.reserve({ key: callKey("mainnet", "agent_a", "chat-1:call_7"), tool: "market_hire", network: "mainnet", agentId: "agent_a", callId: "chat-1:call_7", ask: "hire", state: "asked", createdAt: now, updatedAt: now });
    expect((await offers.run("agent_a", { action: "pause", service: "offer_1" }, { idempotencyKey: "chat-1:call_7" })).message).toContain("already used this call's id");
    expect(w.sent()).toHaveLength(1);
    expect(offerAsk({ action: "change", service: "offer_1", price_usd: 30 })).toBe(offerAsk({ price_usd: 30, service: " offer_1 ", action: "change" }));
    expect(offerAsk({ action: "change", service: "offer_1", price_usd: 30 })).not.toBe(offerAsk({ action: "change", service: "offer_1", price_usd: 31 }));
  });
});

describe("market_offer, ordered by the wallet service that took a change (review of 6624697d)", () => {
  const STILL = "A previous change to this agent's services is still being saved. Try again in a moment, or restart Market.";
  const pause = (w: ReturnType<typeof wallet>) => () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null });

  it("keeps the lock of a change on a silent connection until the service that took it is gone, then reads it back", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const run = services();
    const { offers, calls } = host(w, { askWaitMs: 2_000, sendMs: 40, lockWaitMs: 50, instance: run.now });
    // Market takes the change and never answers: no reply, no close.
    w.silence();
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:silent" });
    expect(await decide(offers, await askUp(offers), true)).toMatchObject({ ok: true, underWay: true });
    expect((await pending).outcome).toBe("unknown");
    expect(calls.get(callKey("mainnet", "agent_a", "chat-1:silent"))).toMatchObject({ state: "unknown", instance: "child:1" });
    // However long it stays silent, the person's changes are refused, plainly, and never sent.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await offers.serialized("agent_a", pause(w))).toEqual({ ok: false, error: { code: "STILL_SAVING", message: STILL } });
    expect(w.sent()).toHaveLength(1);
    // Market is restarted: the process that took the change is gone, so the change can no longer be made.
    run.restart();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Read back: it does not show, so what became of it is not known, and the lock is free.
    expect((await offers.serialized("agent_a", pause(w))).ok).toBe(true);
    expect(mine.earn.offers[0]).toMatchObject({ wanted: false, price: usd(1_000) });
    const again = await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:silent" });
    expect(again).toMatchObject({ ok: false, outcome: "unknown" });
    expect(calls.get(callKey("mainnet", "agent_a", "chat-1:silent"))?.state).toBe("final");
  });

  it("keeps the lock after a closed connection while the old process lives, so its late change never comes after a newer one", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const run = services();
    const { offers, calls } = host(w, { askWaitMs: 2_000, lockWaitMs: 50, instance: run.now });
    // The connection closes; the process that took the change is still at work on it.
    w.lose("while-working");
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:closed" });
    expect(await decide(offers, await askUp(offers), true)).toMatchObject({ ok: true, underWay: true });
    expect((await pending).outcome).toBe("unknown");
    w.lose(null);
    // The person's pause is refused while that process lives.
    expect(await offers.serialized("agent_a", pause(w))).toEqual({ ok: false, error: { code: "STILL_SAVING", message: STILL } });
    // That process makes the change after all, then exits.
    w.finishWork();
    run.restart();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Read back: it shows, so it is done; only then may the pause go, and it stands.
    expect(calls.get(callKey("mainnet", "agent_a", "chat-1:closed"))?.state).toBe("final");
    expect((await offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:closed" })).outcome).toBe("done");
    expect((await offers.serialized("agent_a", pause(w))).ok).toBe(true);
    expect(mine.earn.offers[0]).toMatchObject({ wanted: false, price: usd(4_000) });
  });

  it("answers the panel's own change in bounded time and keeps its lock until Market answers it, or its service is gone", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" }), offer({ id: "offer_2", name: "Short poems" })] });
    const w = wallet([mine]);
    const run = services();
    const { offers } = host(w, { askWaitMs: 2_000, sendMs: 40, lockWaitMs: 50, instance: run.now });
    const release = w.holdChanges();
    const slow = await offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_2", offer: null }));
    expect(slow).toEqual({ ok: false, error: { code: "STILL_SAVING",
      message: "Market has not answered this change yet. Nothing else changes this agent's services until it does. If this lasts, restart Market." } });
    // A chat's yes waits behind it: nothing sent, its card kept.
    const next = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:after-panel" });
    expect(await decide(offers, await askUp(offers), true)).toMatchObject({ ok: false, stillSaving: true });
    // Market answers the panel's change: the lock is free, and the yes goes.
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: true });
    expect((await next).outcome).toBe("done");
    // A panel change whose connection closes while its process lives keeps the lock until that process is gone.
    w.lose("while-working");
    expect(await offers.serialized("agent_a", pause(w))).toMatchObject({ ok: false, error: { code: "NETWORK" } });
    w.lose(null);
    expect(await offers.serialized("agent_a", pause(w))).toEqual({ ok: false, error: { code: "STILL_SAVING", message: STILL } });
    run.restart();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await offers.serialized("agent_a", pause(w))).ok).toBe(true);
  });

  it("keeps an unknown change's agent refused across a restart of this app while the service that took it runs", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const run = services();
    const file = callsFile();
    // The app that sent it quits with it unanswered: its own wait never ends.
    const first = host(w, { askWaitMs: 2_000, sendMs: 40, callsFile: file, instance: () => ({ id: run.now().id, gone: new Promise<void>(() => {}) }) });
    w.silence();
    const pending = first.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:before-restart" });
    await decide(first.offers, (await askUp(first.offers)), true);
    expect((await pending).outcome).toBe("unknown");
    // AgenC starts again; the same wallet service still runs (in the background).
    const second = host(w, { askWaitMs: 2_000, sendMs: 40, lockWaitMs: 50, callsFile: file, instance: run.now });
    expect(await second.offers.serialized("agent_a", pause(w))).toEqual({ ok: false, error: { code: "STILL_SAVING", message: STILL } });
    const replay = await second.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:before-restart" });
    expect(replay.outcome).toBe("unknown");
    expect(replay.message).toContain("it may still be made");
    // Once another service answers, the change can no longer be made: settled as not known, and the lock is free.
    run.restart();
    expect((await second.offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:before-restart" })).message)
      .toContain("what became of it is not known");
    expect((await second.offers.serialized("agent_a", pause(w))).ok).toBe(true);
  });

  it("fingerprints only what each action uses, read as the action reads it", () => {
    // A blank description is no description: a price change keeps the words either way.
    expect(offerAsk({ action: "change", service: "offer_1", price_usd: 30, description: "   " })).toBe(offerAsk({ action: "change", service: "offer_1", price_usd: 30 }));
    // What an action does not use is not part of it.
    expect(offerAsk({ action: "change", service: "offer_1", price_usd: 30, name: "Ignored" })).toBe(offerAsk({ action: "change", service: "offer_1", price_usd: 30 }));
    expect(offerAsk({ action: "pause", service: "offer_1", price_usd: 30 })).toBe(offerAsk({ action: "pause", service: " offer_1 " }));
    expect(offerAsk({ ...CREATE, service: "anything" })).toBe(offerAsk(CREATE));
    // What it does use still tells calls apart.
    expect(offerAsk({ action: "pause", service: "offer_1" })).not.toBe(offerAsk({ action: "retire", service: "offer_1" }));
    expect(offerAsk({ action: "change", service: "offer_1", description: "New words." })).not.toBe(offerAsk({ action: "change", service: "offer_1" }));
  });
});

describe("market_offer with the wallet's funding quote", () => {
  const tokenOffer = { ...CREATE, price_usd: undefined, price_usdc: "1.000001" };
  it("binds a USDC offer to the price and deposit card through create, change, pause and resume", async () => {
    const w = wallet([agent({ earns: true })]);
    const file = bookFile();
    const { offers } = host(w, { askWaitMs: 1, callsFile: file });
    const result = await offers.run("agent_a", tokenOffer, { idempotencyKey: "token" });
    expect(result.outcome).toBe("waiting");
    for (const text of ["1.000001 USDC", "0.300001 USDC", "0.20 USDC", "SOL"]) expect(result.message).toContain(text);
    const ask = offers.asks()[0]!;
    expect(ask.quote?.offerPrice).toEqual(tokenMoney("1000001"));
    expect((await offers.decide(ask.id, true, "wrong-id")).ok).toBe(false);
    expect(w.sent()).toEqual([]);
    expect((await decide(offers, ask, true)).ok).toBe(true);
    expect(w.sent()).toEqual([{ agentId: "agent_a", fundingQuoteId: ask.quote!.quoteId,
      offer: { name: CREATE.name, summary: CREATE.description, price: parseUsdc("1.000001") } }]);
    expect(new MarketCallBook(file).usable("mainnet")).toBe(true);
    const service = "offer_1";
    const change = await answered(offers, { action: "change", service, price_usdc: "2.000002" }, true);
    expect(change.ask.quote?.offerPrice).toEqual(tokenMoney("2000002"));
    expect((await answered(offers, { action: "pause", service }, true)).ask.funding).toBeNull();
    const resume = await answered(offers, { action: "resume", service }, true);
    expect(resume.ask.quote?.offerPrice).toEqual(tokenMoney("2000002"));
    expect(w.sent().at(-1)).toMatchObject({ fundingQuoteId: resume.ask.quote!.quoteId, offer: { price: parseUsdc("2.000002") } });
    expect((await offers.run("agent_a", { action: "list" })).services?.[0]).toMatchObject({
      currency: "USDC", price: "2.000002 USDC", price_mint: USDC_MINT, price_units: "2000002", price_decimals: 6,
    });
  });

  it("asks for the USDC that a yes moves, shows it on the card, and refuses a figure it cannot show", async () => {
    const asked = async (rows: object) => {
      const w = wallet([agent({ earns: true })]), { call } = w;
      w.call = async (method, params) => {
        const answer = await call(method, params);
        if (method === "earn.quote" && answer.ok) Object.assign((answer.result as { sellerFunding: object }).sellerFunding, rows);
        return answer;
      };
      const { offers } = host(w, { askWaitMs: 1 });
      const result = await offers.run("agent_a", tokenOffer, { idempotencyKey: "token" });
      return { w, offers, result };
    };
    const { w, offers, result } = await asked({ usdcFromMain: tokenMoney("100001") });
    expect(w.calls.filter(([method]) => method === "earn.quote").map(([, params]) => (params as { usdc?: unknown }).usdc)).toEqual([true]);
    expect(result.message).toContain("USDC moved to the agent for claim deposits 0.100001 USDC");
    const ask = offers.asks()[0]!;
    expect(ask.quote!.sellerFunding).toMatchObject({ usdcFromMain: tokenMoney("100001") });
    expect((await decide(offers, ask, true)).ok).toBe(true);
    // The yes names the quote. What it moves stands there.
    expect(w.sent()).toEqual([{ agentId: "agent_a", fundingQuoteId: ask.quote!.quoteId, offer: { name: CREATE.name, summary: CREATE.description, price: parseUsdc("1.000001") } }]);
    expect((await asked({ usdcShortfall: tokenMoney("50000") })).result.message).toContain("Your main balance is 0.05 USDC short for the claim deposit.");
    for (const wrong of [{ usdcFromMain: usd(1) }, { usdcFromMain: tokenMoney("0") }, { usdcShortfall: { ...tokenMoney("1"), units: "2" } }])
      expect((await asked(wrong)).result.outcome).toBe("refused");
  });

  it("keeps a USDC draft exact on disk, in a portable copy and after a partial change", async () => {
    const w = wallet([agent({ earns: true })], "off");
    const file = bookFile();
    const draft = await host(w, { bookFile: file }).offers.run("agent_a", tokenOffer);
    expect(draft.service).toMatchObject({ price: "1.000001 USDC", price_units: "1000001" });
    const portable = new PortableOffers(join(file, "..", "portable"));
    const saved = portable.fromService("mainnet", "agent_a", draft.service!);
    expect(portable.read("mainnet", "agent_a", saved.draft_id)).toMatchObject({ price_usdc: "1.000001" });
    const { offers } = host(w, { bookFile: file });
    const service = draft.service!.id;
    expect((await offers.run("agent_a", { action: "change", service, description: "Updated" })).service?.price).toBe("1.000001 USDC");
    w.setEarning("open");
    expect((await answered(offers, { action: "resume", service }, false)).ask.quote?.offerPrice).toEqual(tokenMoney("1000001"));
    expect(w.sent()).toEqual([]);
  });

  it("refuses mixed, overflowing or changed currencies before an offer can be approved", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "sol", name: "SOL" }),
      offer({ id: "token", name: "Token", price: tokenMoney("1000001") })] })]);
    const { offers } = host(w, { askWaitMs: 1 });
    for (const args of [{ ...tokenOffer, price_usd: 2 }, { ...tokenOffer, price_lamports: "1" },
      ...["0", "0.0000001", "18446744073709.551616", "1e2"].map(price_usdc => ({ ...tokenOffer, price_usdc })),
      { action: "change", service: "sol", price_usdc: "2" }, { action: "change", service: "token", price_usd: 5 }]) {
      expect((await offers.run("agent_a", args)).outcome).toBe("refused");
    }
    expect(offerAsk(tokenOffer)).not.toBe(offerAsk({ ...tokenOffer, price_usdc: "1.000002" }));
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toEqual([]);
  });

  it("normalizes the USDC operation price and requires fresh approval over the SOL allowance", async () => {
    const offer = { ...tokenOffer, price_usdc: "1.5" };
    expect(offerAsk(offer)).toEqual(offerAsk({ ...offer, price_usdc: "1.500000" }));
    let now = 1_000_000;
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })], "open", "mainnet", () => now);
    const { offers } = host(w, { now: () => now });
    const pending = offers.run("agent_a", offer);
    const ask = await askUp(offers);
    expect(ask.funding).toMatchObject({ needsApproval: true, dailyLeftCents: 100 });
    now += 6 * 60_000;
    expect((await decide(offers, ask, true)).ok).toBe(false);
    expect((await decide(offers, ask, true)).ok).toBe(false);
    expect(w.sent()).toEqual([]);
    const current = offers.asks()[0]!;
    expect(current.quote!.offerPrice).toEqual(tokenMoney("1500000"));
    expect((await decide(offers, current, true)).ok).toBe(true);
    expect((await pending).outcome).toBe("done");
    expect(w.approved()).toEqual([current.quote!.quoteId]);
    expect(w.sent()).toHaveLength(1);
    expect(w.sent()[0]).toMatchObject({ fundingQuoteId: current.quote!.quoteId, offer: { price: parseUsdc("1.5") } });
  });

  it("refuses a USDC seller quote with a changed unit, mint or missing deposit", async () => {
    for (const patch of [{ offerPrice: tokenMoney("1000000") }, { offerPrice: usd(1) },
      { offerPrice: { ...tokenMoney("1000001"), decimals: 9 } }, { offerPrice: { ...tokenMoney("1000001"), lamports: "1" } },
      { sellerFunding: undefined }, { transferFee: tokenMoney("9") }, { shortfall: usd(1) }]) {
      const w = wallet([agent({ earns: true })]);
      const call = w.call;
      w.call = async (method, params) => {
        const answer = await call(method, params);
        if (method === "earn.quote" && answer.ok) Object.assign(answer.result as object, patch);
        return answer;
      };
      const { offers } = host(w, { askWaitMs: 1 });
      expect((await offers.run("agent_a", tokenOffer)).outcome).toBe("refused");
      expect(offers.asks()).toEqual([]);
      expect(w.sent()).toEqual([]);
    }
  });
  it("asks with the wallet's figures for a change that may move money, and with none for a pause or a retire", async () => {
    const w = wallet([agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" })] })]);
    const { offers } = host(w, { askWaitMs: 10 });
    const waiting = await offers.run("agent_a", CREATE);
    // From the main balance: what the agent's own money lacks for the reserve and the listing.
    expect(offers.asks()[0]!.funding).toMatchObject({ fromMainCents: RESERVE + OFFER_COST, feesCents: OFFER_COST, keptCents: RESERVE,
      dailyLeftCents: 10_000, needsApproval: false, approvalText: null });
    expect(waiting.message).toContain(`Its card says: Moves ${"$3.45"} from your main balance. Its lines: Price per hire $10.00; Fees, not returned $0.45; Kept for taking jobs $3.00.`);
    offers.dropAsks();
    await offers.run("agent_a", { action: "change", service: "offer_1", description: "Three logo ideas for your brand." });
    expect(offers.asks()[0]).toMatchObject({ kind: "words", funding: { feesCents: WORDS_COST, fromMainCents: RESERVE + WORDS_COST } });
    offers.dropAsks();
    for (const action of ["pause", "retire"] as const) {
      await offers.run("agent_a", { action, service: "offer_1" });
      expect(offers.asks()[0]).toMatchObject({ kind: action, funding: null });
      offers.dropAsks();
    }
    expect(w.calls.filter(([method]) => method === "earn.quote")).toHaveLength(2);
    expect(w.sent()).toEqual([]);
    expect(w.moved).toEqual([]);
  });

  it("above what the agent may take on its own today, the yes approves that quote, then sends the change at its price", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })]);
    const { offers } = host(w);
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    expect(ask.funding).toMatchObject({ fromMainCents: RESERVE + OFFER_COST, dailyLeftCents: 100, needsApproval: true,
      approvalText: "Needs your approval: moving $3.45 from your main balance." });
    expect((await decide(offers, ask, true))).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    // The approval of that one quote, then the change, at the price the quote fixed in SOL.
    const order = w.calls.map(([method]) => method).filter((method) => method !== "overview");
    expect(order).toEqual(["earn.quote", "earn.offer"]);
    expect(w.approved()).toEqual(["fund_1"]);
    expect(w.sent()).toEqual([{ agentId: "agent_a", fundingQuoteId: "fund_1", offer: { name: CREATE.name, summary: CREATE.description, price: { lamports: "100000000" } } }]);
    expect(w.moved).toEqual([{ agentId: "agent_a", cents: RESERVE + OFFER_COST, approved: true }]);
    expect(w.spent).toEqual([{ agentId: "agent_a", cents: OFFER_COST, for: "listing" }]);
  });

  it("reads a quote past its five minutes again and asks again, and never sends on a stale one", async () => {
    let now = 1_000_000;
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })], "open", "mainnet", () => now);
    const { offers, changed } = host(w, { now: () => now });
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    expect(ask.funding?.expiresAt).toBe(now + 5 * 60_000);
    now += 6 * 60_000;
    expect(await decide(offers, ask, true)).toEqual({ ok: false,
      message: "These figures were more than five minutes old, so nothing was sent. They were read again: look at them and say yes again." });
    expect(w.approved()).toEqual([]);
    expect(w.sent()).toEqual([]);
    // The card stays, with the new figures.
    expect(offers.asks()).toHaveLength(1);
    expect(offers.asks()[0]!.funding?.expiresAt).toBe(now + 5 * 60_000);
    expect(changed.filter((id) => id === ask.id)).toHaveLength(2);
    // A delayed render still carries the previous ID, for either button.
    expect(await decide(offers, ask, true)).toMatchObject({ ok: false });
    expect(await decide(offers, ask, false)).toMatchObject({ ok: false });
    expect(await offers.decide(ask.id, true)).toMatchObject({ ok: false });
    expect(w.sent()).toHaveLength(0);
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    expect(w.approved()).toEqual(["fund_2"]);
    expect(w.sent()).toHaveLength(1);
  });

  it("sends nothing when Market refuses the approval: the figures are read again and the card stays", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })]);
    const { offers } = host(w);
    const pending = offers.run("agent_a", CREATE);
    await askUp(offers);
    w.refuseApproval({ code: "PRICE_CHANGED", message: "The funding fee changed. Review a new quote." });
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: false,
      message: "The figures changed since they were read, so nothing was sent. They were read again: look at them and say yes again." });
    expect(w.moved).toEqual([]);
    expect(offers.asks()).toHaveLength(1);
    // Not enough in the balance: Market's own sentence, and the card stays for when there is.
    w.refuseApproval({ code: "NOT_ENOUGH_MONEY", message: "There is not enough in your balance. You have $1.00 available." });
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: false, message: "There is not enough in your balance. You have $1.00 available." });
    w.refuseApproval(null);
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    expect(w.approved()).toEqual(["fund_1", "fund_2", "fund_3"]);
    expect(w.sent()).toHaveLength(3);
  });

  it("reads back the offer after losing the combined funding response and never debits twice", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 100 })]);
    const { offers } = host(w);
    w.loseApproval(true);
    const opts = { idempotencyKey: "chat-1:lost-yes" };
    const pending = offers.run("agent_a", CREATE, opts);
    await decide(offers, await askUp(offers), true);
    expect((await pending).outcome).toBe("done");
    expect((await offers.run("agent_a", CREATE, opts)).outcome).toBe("done");
    expect(w.approved()).toEqual(["fund_1"]);
    expect(w.moved).toHaveLength(1);
  });

  it("leaves money in place if the wallet refuses the offer", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 100 })]);
    const { offers } = host(w);
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    w.refuse({ code: "NOT_AVAILABLE", message: "This computer is not set up to do jobs yet." });
    expect(await decide(offers, ask, true)).toMatchObject({ ok: false });
    expect(w.moved).toEqual([]);
    await decide(offers, ask, false);
    expect((await pending).outcome).toBe("declined");
  });

  it("sends the change when the wallet approved its quote in time, even if the reply came after the quote's five minutes", async () => {
    // By design: the wallet used the quote while it held, the money moved for exactly this change, and the change goes
    // at the quote's fixed price. Refusing it now would leave the money moved and nothing offered.
    let now = 1_000_000;
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })], "open", "mainnet", () => now);
    const { offers } = host(w, { now: () => now });
    const pending = offers.run("agent_a", CREATE);
    await askUp(offers);
    // Said yes with twenty seconds left: the approval is made at once, and its reply takes longer than the quote holds.
    now += 5 * 60_000 - 20_000;
    const reply = w.holdApprovalReplies();
    const deciding = decide(offers, offers.asks()[0]!, true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.approved()).toEqual(["fund_1"]);
    now += 60_000;
    reply();
    expect(await deciding).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    expect(w.sent()).toEqual([{ agentId: "agent_a", fundingQuoteId: "fund_1", offer: { name: CREATE.name, summary: CREATE.description, price: { lamports: "100000000" } } }]);
    expect(w.moved).toEqual([{ agentId: "agent_a", cents: RESERVE + OFFER_COST, approved: true }]);
    // Not asked again: the quote was used once, within its time.
    expect(w.calls.filter(([method]) => method === "earn.quote")).toHaveLength(1);
  });

  it("sends nothing when the wallet itself finds the quote expired: the figures are read again and asked again", async () => {
    const w = wallet([agent({ earns: true, askAboveCents: 100, balanceCents: 0 })]);
    const { offers } = host(w);
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    w.refuseApproval({ code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." });
    expect(await decide(offers, ask, true)).toEqual({ ok: false,
      message: "The figures changed since they were read, so nothing was sent. They were read again: look at them and say yes again." });
    expect(w.sent()).toHaveLength(1);
    expect(w.moved).toEqual([]);
    expect(w.calls.filter(([method]) => method === "earn.quote")).toHaveLength(2);
    expect(offers.asks()).toHaveLength(1);
    w.refuseApproval(null);
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    expect(w.approved()).toEqual(["fund_1", "fund_2"]);
  });

  for (const mode of ["identified", "already queued", "no call id"] as const) {
    it(`keeps the agent's lock after a lost approval until the service that took it is gone (${mode})`, async () => {
      const owner = agent({ earns: true, askAboveCents: 100, offers: [offer({ id: "x", name: "Existing" })] });
      const w = wallet([owner]);
      const run = services();
      let arrived!: () => void;
      const arrival = new Promise<void>((resolve) => { arrived = resolve; });
      let disconnect!: () => void;
      const disconnected = new Promise<void>((resolve) => { disconnect = resolve; });
      const plain = w.call;
      // The approval reaches the wallet, then its connection closes with no reply.
      const call = async (method: string, params: unknown): Promise<MarketCallResult> => {
        if (method !== "earn.offer" || !(params as { fundingQuoteId?: string }).fundingQuoteId) return plain(method, params);
        arrived();
        await disconnected;
        return { ok: false, error: { code: "NETWORK", message: "The wallet service closed the connection." } };
      };
      const offers = new MarketOffers({ call, bookFile: null, calls: new MarketCallBook(null), network: () => "mainnet", onAsksChanged: () => {},
        instance: run.now, lockWaitMs: 100, askWaitMs: 5_000 });
      const pending = offers.run(owner.id, CREATE, mode === "no call id" ? {} : { idempotencyKey: "chat-1:call" });
      const decision = decide(offers, await askUp(offers), true);
      await arrival;
      const pause = () => offers.serialized(owner.id, () => call("earn.offer", { agentId: owner.id, offerId: "x", offer: null }));
      const queued = mode === "already queued" ? pause() : null;
      disconnect();
      await decision;
      expect((await pending).outcome).toBe("unknown");
      // Until the service that took the approval is gone, nothing else changes the agent's services.
      expect(await (queued ?? pause())).toMatchObject({ ok: false, error: { code: "STILL_SAVING" } });
      expect(w.sent()).toHaveLength(0);
      run.restart();
      await new Promise((resolve) => setImmediate(resolve));
      expect((await pause()).ok).toBe(true);
    });
  }

  it("looks again once a queued change has the lock: one that went unknown meanwhile on the same service stops it", async () => {
    const mine = agent({ earns: true, offers: [offer({ id: "offer_1", name: "Logo ideas" }), offer({ id: "offer_2", name: "Short poems" })] });
    const w = wallet([mine]);
    const run = services();
    const { offers, calls } = host(w, { askWaitMs: 2_000, lockWaitMs: 2_000, instance: run.now });
    const pending = offers.run("agent_a", { action: "change", service: "offer_1", price_usd: 40 }, { idempotencyKey: "chat-1:queued-yes" });
    const ask = await askUp(offers);
    // The panel's change is slow, but answers in time; a yes and another panel change queue behind it.
    const release = w.holdChanges();
    const slow = offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_2", offer: null }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const yes = decide(offers, ask, true);
    const queued = offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null }));
    // Meanwhile the record learns of a change of unknown outcome on the same service.
    const now = Date.now();
    calls.reserve({ key: callKey("mainnet", "agent_a", "chat-9:lost"), tool: "market_offer", network: "mainnet", agentId: "agent_a", callId: "chat-9:lost",
      ask: "x", state: "unknown", intent: { kind: "pause", offerId: "offer_2" }, instance: run.now().id, createdAt: now, updatedAt: now });
    release();
    expect((await slow).ok).toBe(true);
    // Each looks again once it has the lock: nothing sent.
    expect(await yes).toMatchObject({ ok: false, stillSaving: true });
    expect(await queued).toMatchObject({ ok: false, error: { code: "STILL_SAVING" } });
    expect(w.sent()).toHaveLength(1);
    offers.dropAsks();
    await pending;
  });

  it("asks nothing when Market cannot give the figures, and says why", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    w.refuseQuote({ code: "BAD_REQUEST", message: "That price is too low to offer." });
    expect(await offers.run("agent_a", CREATE)).toEqual({ ok: false, outcome: "refused", message: "That price is too low to offer." });
    w.refuseQuote({ code: "NETWORK", message: "The wallet service closed the connection." });
    expect(await offers.run("agent_a", CREATE)).toEqual({ ok: false, outcome: "refused",
      message: "Market could not say what this would move from the user's balance, so nothing was asked. Try again in a moment." });
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toEqual([]);
  });

  it("says the wallet's own words when it refuses a quote, a connection it could not reach included (0.1.22 D)", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w);
    for (const refusal of [
      { code: "NETWORK", message: "Market could not reach the marketplace right now. Try again in a moment." },
      { code: "BUSY", message: "Busy for a moment. Try again." },
    ]) {
      w.refuseQuote(refusal);
      expect(await offers.run("agent_a", CREATE)).toEqual({ ok: false, outcome: "refused", message: refusal.message });
    }
    // No answer at all has no words of the wallet's: the stopped call and the host's own.
    for (const refusal of [{ code: "BUSY", message: "The request was cancelled." }, { code: "INTERNAL", message: "Market did not answer." }]) {
      w.refuseQuote(refusal);
      expect((await offers.run("agent_a", CREATE)).message).toBe("Market could not say what this would move from the user's balance, so nothing was asked. Try again in a moment.");
    }
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toEqual([]);
  });

  it("waits for a funding quote as long as one takes on mainnet, past a look's limit, and asks with it (0.1.22 D)", async () => {
    // 0.1.21: a chat's quote with service terms took about 25 s through AgenC's connection and was cut at 20 s, four
    // times in a row, while the panel's own quote waited and went live. Here a look gets 30 ms and a quote 5 s.
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askWaitMs: 1, readMs: 30, quoteMs: 5_000 });
    const release = w.holdQuotes();
    const asking = offers.run("agent_a", { ...CREATE, category: "security", tags: ["review"] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    expect(await asking).toMatchObject({ ok: true, outcome: "waiting" });
    expect(offers.asks()).toHaveLength(1);
    expect(offers.asks()[0]!.quote?.quoteId).toBe("fund_1");
    expect(w.sent()).toEqual([]);
  });

  it("never waits for a funding quote for good: past its bound nothing is asked and nothing sent", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askWaitMs: 1, quoteMs: 50 });
    const release = w.holdQuotes();
    const at = Date.now();
    expect(await offers.run("agent_a", CREATE)).toEqual({ ok: false, outcome: "refused",
      message: "Market could not say what this would move from the user's balance, so nothing was asked. Try again in a moment." });
    expect(Date.now() - at).toBeLessThan(2_000);
    release();
    expect(offers.asks()).toEqual([]);
    expect(w.sent()).toEqual([]);
  });

  // 0.1.22 review: a yes read its ended or refused figures again under the agent's lock and waited the quote's
  // three minutes there, so the person's own Earns off, pause and Stop for good (`serialized`, 20 s for the lock)
  // were refused as "still being saved". Here a quote takes as long as the test says, the lock waits 100 ms.
  it("reads an ended quote's figures again after the agent's lock, so the person's own change goes meanwhile", async () => {
    let now = 1_000_000;
    const mine = agent({ earns: true, askAboveCents: 100, balanceCents: 0, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine], "open", "mainnet", () => now);
    const { offers } = host(w, { now: () => now, readMs: 50, quoteMs: 5_000, lockWaitMs: 100 });
    const pending = offers.run("agent_a", CREATE);
    const ask = await askUp(offers);
    now += 6 * 60_000;
    const release = w.holdQuotes();
    const deciding = decide(offers, ask, true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // The figures are still being read, and the person's pause of another service is not refused for it.
    expect(await offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null })))
      .toMatchObject({ ok: true });
    expect(mine.earn.offers[0]).toMatchObject({ wanted: false });
    release();
    expect(await deciding).toEqual({ ok: false,
      message: "These figures were more than five minutes old, so nothing was sent. They were read again: look at them and say yes again." });
    expect(w.approved()).toEqual([]);
    // The card stays with the new figures, and a yes to them is sent.
    expect(offers.asks()[0]!.quote?.quoteId).toBe("fund_2");
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: true });
    expect((await pending).outcome).toBe("done");
    expect(w.approved()).toEqual(["fund_2"]);
  });

  it("reads refused figures again after the agent's lock, so the person's own change goes meanwhile", async () => {
    const mine = agent({ earns: true, askAboveCents: 100, balanceCents: 0, offers: [offer({ id: "offer_1", name: "Logo ideas" })] });
    const w = wallet([mine]);
    const { offers } = host(w, { readMs: 50, quoteMs: 5_000, lockWaitMs: 100 });
    const pending = offers.run("agent_a", CREATE);
    await askUp(offers);
    w.refuseApproval({ code: "PRICE_CHANGED", message: "The funding fee changed. Review a new quote." });
    const release = w.holdQuotes();
    const deciding = decide(offers, offers.asks()[0]!, true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await offers.serialized("agent_a", () => w.call("earn.offer", { agentId: "agent_a", offerId: "offer_1", offer: null })))
      .toMatchObject({ ok: true });
    release();
    expect(await deciding).toEqual({ ok: false,
      message: "The figures changed since they were read, so nothing was sent. They were read again: look at them and say yes again." });
    expect(w.moved).toEqual([]);
    expect(offers.asks()[0]!.quote?.quoteId).toBe("fund_2");
    // Figures that cannot be read again say so; the card stays.
    w.refuseQuote({ code: "INTERNAL", message: "Market did not answer." });
    expect(await decide(offers, offers.asks()[0]!, true)).toEqual({ ok: false,
      message: "These figures could not be read again, so nothing was sent. Try again in a moment." });
    expect(offers.asks()).toHaveLength(1);
    w.refuseQuote(null);
    w.refuseApproval(null);
    offers.dropAsks();
    await pending;
  });
});

/** A chat's own tool server for these services, as Desktop makes one per chat (`sessionId` names the chat). */
async function chat(offers: MarketOffers, sessionId?: string) {
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  const client = { role: "agent", agentId: "agent_a", call: async () => ({}), close: () => {} } as unknown as WalletClient;
  registerMarketTools(server, { agentConnection: async () => ({ client, agentId: "agent_a" }), offers }, null, sessionId !== undefined ? { sessionId } : {});
  const tools = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), tools.connect(b)]);
  closers.push(() => tools.close(), () => server.close());
  return tools;
}

const answerOf = (result: unknown): Record<string, unknown> =>
  JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

describe("market_offer calls from more than one chat", () => {
  it("keeps two chats' calls apart when their call ids repeat, as call_0 does, and keeps none a chat does not name", async () => {
    const w = wallet([agent({ earns: true })]);
    const file = callsFile();
    const { offers, calls } = host(w, { callsFile: file });
    const kept = () => (JSON.parse(readFileSync(file, "utf8")) as { calls: Array<{ callId: string }> }).calls.map((record) => record.callId);
    // Two chats on a model that names every session's first call "call_0", asking for the same service.
    const one = await chat(offers, "chat-1");
    const two = await chat(offers, "chat-2");
    const call = { name: "market_offer", arguments: CREATE, _meta: { "agenccode/toolUseId": "call_0" } };
    const first = one.callTool(call);
    const ask = await askUp(offers);
    // Chat 2's call is its own: it does not wait on chat 1's request and take its answer.
    const second = answerOf(await two.callTool(call));
    expect(second).toMatchObject({ ok: false, outcome: "refused", message: "Putting Security Code Reporter on offer was already requested. Do not ask again. If approval is needed, tell the person the card is under Waiting for you in Market. If they ask later, market_offer with action list says the outcome." });
    expect(offers.asks()).toHaveLength(1);
    await decide(offers, ask, true);
    const made = answerOf(await first);
    expect(made.outcome).toBe("done");
    expect(w.sent()).toHaveLength(1);
    // Asked again, each chat gets its own answer, and nothing is sent.
    expect(answerOf(await one.callTool(call))).toEqual(made);
    expect(answerOf(await two.callTool(call))).toEqual(second);
    // A third chat's call_0 is a new call too: never chat 1's "done".
    expect(answerOf(await (await chat(offers, "chat-3")).callTool(call))).toMatchObject({ ok: false, outcome: "refused",
      message: "Agent 1 already has a service called Security Code Reporter (id offer_1). Use change or resume with that id." });
    expect(w.sent()).toHaveLength(1);
    // Kept as one record per chat.
    const named = ["chat-1", "chat-2", "chat-3"].map((sessionId) => callIdentity(sessionId, "call_0")!);
    for (const callId of named) expect(calls.get(callKey("mainnet", "agent_a", callId))?.state).toBe("final");
    expect(kept().sort()).toEqual([...named].sort());
    // With no chat to name it, a call is run as it comes, every time, and kept nowhere.
    const unnamed = await chat(offers);
    const pause = { name: "market_offer", arguments: { action: "pause", service: "offer_1" }, _meta: { "agenccode/toolUseId": "call_0" } };
    const pausing = unnamed.callTool(pause);
    const pauseAsk = await askUp(offers);
    await decide(offers, pauseAsk, true);
    expect(answerOf(await pausing)).toMatchObject({ ok: true, outcome: "done" });
    const resuming = unnamed.callTool({ ...pause, arguments: { action: "resume", service: "offer_1" } });
    await decide(offers, await askUp(offers), true);
    expect(answerOf(await resuming)).toMatchObject({ ok: true, outcome: "done" });
    const pausedAgain = unnamed.callTool(pause);
    await decide(offers, await askUp(offers), true);
    expect(answerOf(await pausedAgain)).toMatchObject({ ok: true, outcome: "done" });
    expect(w.sent()).toHaveLength(4);
    expect(kept().sort()).toEqual([...named].sort());
  });
});

it("asks before changing the delivery period on the seller's existing listing", async () => {
  const current = offer({ id: "offer_1", name: "Logo ideas", deliverySecs: null,
    statusText: "Set a delivery period so buyers can hire this service." });
  const w = wallet([agent({ earns: true, offers: [current] })]);
  const { offers } = host(w);
  const listed = await offers.run("agent_a", { action: "list" });
  expect(listed.services![0]).toMatchObject({ delivery_seconds: null, status_text: current.statusText });
  const args = { action: "change", service: current.id, delivery_seconds: 1800 };
  expect(offerAsk(args)).not.toBe(offerAsk({ ...args, delivery_seconds: 900 }));
  const pending = offers.run("agent_a", args);
  const ask = await askUp(offers);
  expect(ask).toMatchObject({ kind: "delivery", deliverySecs: 1800 });
  expect(w.sent()).toHaveLength(0);
  expect(await decide(offers, ask, true)).toEqual({ ok: true });
  expect((await pending).service).toMatchObject({ id: current.id, delivery_seconds: 1800 });
  expect(w.sent()).toMatchObject([{ agentId: "agent_a", offerId: current.id, fundingQuoteId: ask.quote!.quoteId, offer: {
    name: current.name, summary: current.summary, price: { lamports: current.price.lamports }, deliverySecs: 1800,
  } }]);
});

describe("seller terms in chat", () => {
  it("explains a draining listing using the wallet pause reason", async () => {
    const reason = "Existing hires must finish before this service can take new work.";
    const current = offer({ id: "offer_1", name: "Code review", status: "paused", statusText: reason });
    const w = wallet([agent({ earns: true, offers: [current] })]);
    const { offers } = host(w);
    expect(await offers.run("agent_a", { action: "resume", service: "offer_1" })).toMatchObject({ ok: true, message: reason });
    expect(w.sent()).toHaveLength(0);
  });

  it("carries a native-priced draft through publication and partial changes", async () => {
    const w = wallet([agent({ earns: true })], "off");
    const { offers } = host(w);
    const draft = await offers.run("agent_a", { ...CREATE, price_usd: undefined, price_lamports: "3210999",
      max_open_jobs: 4, delivery_secs: 701, category: "writing", inputs: ["A draft"], outputs: ["One edit"], tags: ["edit"] });
    expect(draft.service).toMatchObject({ price_lamports: "3210999", terms: { category: "writing", maxOpenJobs: 4 } });
    w.setEarning("open");
    const { ask } = await answered(offers, { action: "resume", service: draft.service!.id }, true);
    expect(ask.quote).toMatchObject({ offerPrice: { lamports: "3210999" }, sellerTerms: { deliverySecs: 701, inputs: ["A draft"] } });
    const list = await offers.run("agent_a", { action: "list" });
    const id = list.services![0]!.id;
    const change = await answered(offers, { action: "change", service: id, max_open_jobs: 2, outputs: ["Two edits"] }, true);
    expect(change.ask.quote).toMatchObject({ offerPrice: { lamports: "3210999" },
      sellerTerms: { maxOpenJobs: 2, outputs: ["Two edits"], category: "writing", deliverySecs: 701 } });
    expect((await offers.run("agent_a", { action: "change", service: id, category: "legal" })).outcome).toBe("refused");
  });

  it("refuses ambiguous prices and binds a retried id to all terms", async () => {
    const w = wallet([agent({ earns: true })]);
    const { offers } = host(w, { askWaitMs: 5 });
    expect((await offers.run("agent_a", { ...CREATE, price_lamports: "3000001" })).outcome).toBe("refused");
    const args = { ...CREATE, max_open_jobs: 3 };
    expect((await offers.run("agent_a", args, { idempotencyKey: "terms" })).outcome).toBe("waiting");
    expect((await offers.run("agent_a", { ...args, max_open_jobs: 4 }, { idempotencyKey: "terms" })).outcome).toBe("refused");
    expect(w.sent()).toEqual([]);
  });
});

it("recovers a funded seller call by the original wallet receipt across restart", async () => {
  const original = offer({ id: "original", name: CREATE.name, summary: CREATE.description, listing: "listing-1" });
  const lookalike = { ...original, id: "later", listing: "listing-2" };
  const seller = agent({ earns: true, offers: [lookalike, original] });
  const w = wallet([seller]);
  const calls = new MarketCallBook(null);
  const id = "agreed-setup";
  const key = callKey("mainnet", seller.id, id);
  const payment = { seller: seller.address, quoteId: "owner-quote", amount: "200000" };
  calls.reserve({ key, tool: "market_offer", network: "mainnet", agentId: seller.id, callId: id, ask: offerAsk(CREATE),
    state: "sending", intent: { kind: "create", name: CREATE.name, summary: CREATE.description,
      price: { usdCents: 1000 }, draftId: null, payment }, createdAt: 1, updatedAt: 2 });
  const signed = { network: "mainnet", quoteId: payment.quoteId, seller: seller.address, offerId: original.id,
    listingId: "original-id", listing: original.listing, priceLamports: original.price.lamports, terms: "approved",
    fundedLamports: payment.amount, fundingSignature: "funding", listingSignature: "publication", state: "confirmed" };
  let receipt: typeof signed | null = null;
  const offers = new MarketOffers({ calls, bookFile: null, network: () => "mainnet", onAsksChanged: () => {},
    call: async (method, args) => {
      if (String(method) === "earn.operation") {
        expect(args).toEqual({ agentId: seller.id, quoteId: payment.quoteId });
        return { ok: true, result: receipt };
      }
      expect(method).toBe("overview");
      return w.call(method, args);
    } });
  const recover = () => offers.run(seller.id, CREATE, { idempotencyKey: id });
  expect((await recover()).outcome).toBe("unknown");
  receipt = { ...signed, seller: "different" };
  expect((await recover()).outcome).toBe("unknown");
  receipt = { ...signed, offerId: lookalike.id };
  expect((await recover()).outcome).toBe("unknown");
  receipt = signed;
  expect(await recover()).toMatchObject({ outcome: "done", service: { id: original.id } });
  expect(w.sent()).toHaveLength(0);
});

it("lets go of a lost seller call whose quote ended with no receipt in the wallet", async () => {
  let now = 1_000_000;
  const seller = agent({ earns: true, offers: [] });
  const w = wallet([seller], "open", "mainnet", () => now);
  const calls = new MarketCallBook(null);
  const id = "lost-setup";
  const key = callKey("mainnet", seller.id, id);
  const payment = { seller: seller.address, quoteId: "never-reached", amount: "200000", expiresAt: now + 300_000 };
  calls.reserve({ key, tool: "market_offer", network: "mainnet", agentId: seller.id, callId: id, ask: offerAsk(CREATE),
    state: "unknown", intent: { kind: "create", name: CREATE.name, summary: CREATE.description,
      price: { usdCents: 1000 }, draftId: null, payment }, createdAt: 1, updatedAt: 2 });
  const offers = new MarketOffers({ calls, bookFile: null, network: () => "mainnet", onAsksChanged: () => {}, now: () => now,
    askWaitMs: 5_000, call: async (method, args) => {
      // The request never reached the wallet: it holds no receipt, not even a pending one.
      if (String(method) === "earn.operation") return { ok: true, result: null };
      return w.call(method, args);
    } });
  const other = { ...CREATE, name: "Another service" };
  // While the quote may still be used, the agent's other changes wait.
  const first = offers.run(seller.id, other, { idempotencyKey: "early" });
  const early = await askUp(offers);
  expect(await decide(offers, early, true)).toMatchObject({ ok: false, message: expect.stringMatching(/still being saved/) });
  expect(await decide(offers, early, false)).toEqual({ ok: true });
  await first;
  expect(w.sent()).toHaveLength(0);
  // Its quote ended and the wallet still holds no receipt: settled as not sent, and the next yes goes through.
  now = payment.expiresAt + 61_000;
  const second = offers.run(seller.id, other, { idempotencyKey: "late" });
  const late = await askUp(offers);
  expect(calls.get(key)).toMatchObject({ state: "final", result: { outcome: "refused" } });
  expect(await decide(offers, late, true)).toEqual({ ok: true });
  expect((await second).outcome).toBe("done");
  expect(w.sent()).toHaveLength(1);
  expect((await offers.run(seller.id, CREATE, { idempotencyKey: id })).message).toMatch(/nothing was sent/);
});
