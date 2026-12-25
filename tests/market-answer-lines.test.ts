/**
 * The figures Market hands an agent to repeat are exactly its card's open
 * lines (rt14-b bug 1: market_post's card_figures named network fees, which
 * the card keeps behind Details, folded the $0.14 first-time record into the
 * rent and left the 5% share to a trailing sentence; Codex then left out
 * "First time only: your marketplace record $0.14" and "Of the reward, up to
 * 5% to the marketplace"). And what an agent says while a card waits stays
 * true after any answer (rt14-a bug 2, rt14-b, rt14-c bug 1), in plain
 * sentences without long dashes (rt14-c).
 */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import type { WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import type { ApprovalView, EarnFundingQuote, JobView, Money, WorkerJobView, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import type { MarketOfferAsk } from "../src/shared/market.js";
import { MarketCallBook } from "../src/main/market/marketCalls.js";
import { MARKET_OFFER_TOOL, MARKET_TOOL_GUIDANCE, MARKET_TOOL_INSTRUCTIONS, MARKET_TOOL_POINTER, registerMarketTools, type MarketToolHost } from "../src/main/market/marketTools.js";
import { approvalFigures, offerFigures, setupFigures, type FigureLine } from "../src/main/market/answerFigures.js";
import { workFigures } from "../src/main/market/workFigures.js";
import { WORK_CARD_WORDS, WorkAnswers } from "../src/main/market/workAnswers.js";
import { inChatCardAnswer } from "../src/main/market/chatCardTerms.js";
import { sellerLines, shortApprovalCard, shortOfferCard, type ShortLine } from "../src/renderer/src/components/market/chatCardWords.js";
import { shortWorkCard } from "../src/renderer/src/components/market/ChatWorkCards.js";
import { whenWords } from "../src/renderer/src/components/market/plainWords.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

const usd = (cents: number): Money => ({ lamports: String(Math.round(cents * 100_000)), usdCents: Math.round(cents), quotedUsd: (cents / 100).toFixed(6) });
const none = usd(0);

/** The card's lines as the agent gets them: same label, same cents, set in where the card sets it in. */
const asCard = (lines: readonly ShortLine[]): FigureLine[] => lines.map((line) => ({ label: line.label, amount: line.amount, ...(line.part ? { part: true as const } : {}) }));
/** A chat card's open lines: its price or reward, then the lines under its total. */
function cardOpenLines(approval: ApprovalView): FigureLine[] {
  const card = shortApprovalCard(approval);
  return [{ label: card.priceLabel, amount: card.price! }, ...asCard(card.lines)];
}

/** rt14-b's first post, "one sentence about the sea", $0.10: rent $0.26 of which the first time's record $0.14. */
const FIRST_POST: ApprovalView = {
  id: "ap_1", jobId: "job_1", agentId: "agent_1", agentName: "Codex", kind: "request", service: null,
  request: "One short sentence about the sea.",
  price: usd(10), marketFee: { bps: 500, amount: usd(0.5) }, networkFees: usd(0.05), retainedRent: usd(26.3), firstRecordRent: usd(13.6),
  cancellationRent: usd(18), refundableDeposit: usd(118.65),
  deposits: usd(163), fees: usd(44.35), total: usd(173), fromMain: usd(173), createdAt: 1, expiresAt: 2,
};
/** rt14-b's second post, the bakery slogan, $0.10: "Moves $1.42", Deposit $1.19, Rent $0.13, the 5% share less than $0.01. */
const SECOND_POST: ApprovalView = {
  ...FIRST_POST, id: "ap_2", jobId: "job_2", request: "One short slogan for a bakery.",
  retainedRent: usd(12.7), firstRecordRent: none, cancellationRent: none, refundableDeposit: usd(118.65),
  deposits: usd(131.4), fees: usd(12.75), total: usd(141.4), fromMain: usd(141.4),
};
/** rt10's hire of Haiku Writer: $1.86 moved, $1.40 came back, $0.18 set aside only if needed. */
const HIRE: ApprovalView = {
  ...FIRST_POST, id: "ap_3", jobId: "job_3", kind: "hire", agentName: "My assistant",
  service: { id: LISTING, name: "Haiku Writer" } as unknown as ApprovalView["service"], request: "A haiku about a mountain.",
  price: usd(20), marketFee: { bps: 500, amount: usd(1) }, retainedRent: usd(26.3), firstRecordRent: none, refundableDeposit: usd(139.65),
  deposits: usd(184), fees: usd(44.35), total: usd(204), fromMain: usd(204),
};
/** An older wallet's hire, with no split of its fees. */
const OLD_HIRE: ApprovalView = { ...HIRE, networkFees: undefined, retainedRent: undefined, refundableDeposit: undefined, firstRecordRent: undefined } as ApprovalView;

describe("a hire's and a request's figures are the card's open lines (rt14-b bug 1)", () => {
  it("the first post: the reward, the deposit, the rent with the first time's record set in under it, the record paid only if needed", () => {
    const figures = approvalFigures(FIRST_POST)!;
    expect(figures.lines).toEqual(cardOpenLines(FIRST_POST));
    expect(figures.lines).toContainEqual({ label: "First time only: your marketplace record", amount: "$0.14", part: true });
    expect(figures.words).toContain("First time only: your marketplace record $0.14");
  });

  it("the second post: the 5% share is a line, and network fees the card keeps behind Details are not", () => {
    const figures = approvalFigures(SECOND_POST)!;
    expect(figures.lines).toEqual(cardOpenLines(SECOND_POST));
    expect(figures.moves).toBe("$1.41");
    expect(figures.lines).toContainEqual({ label: "Of the reward, up to 5% to the marketplace", amount: "less than $0.01" });
    expect(figures.lines.map((line) => line.label)).not.toContain("Network fees");
    expect(figures.words).toContain("Of the reward, up to 5% to the marketplace less than $0.01");
    expect(figures.words).not.toMatch(/network fee/i);
  });

  // QA 0.1.21: the contest card read "Moves $3.98" over Reward $1.00, Deposit $1.37 and Rent $0.13. The $1.48 left was the
  // poster's first registration, which Market's own card names (parts.tsx) and the chat card and the agent left out.
  it("a first contest: the poster's registration rent and stake are lines, and the lines add up to what moves", () => {
    const CONTEST: ApprovalView = {
      ...SECOND_POST, id: "ap_4", jobId: "job_4", request: "Name a bakery app.",
      price: usd(100), marketFee: { bps: 500, amount: usd(5) }, networkFees: usd(0.3), retainedRent: usd(12.81), firstRecordRent: none, cancellationRent: none,
      refundableDeposit: usd(136.62), deposits: usd(298.03), fees: usd(13.11), total: usd(398.03), fromMain: usd(398.03),
      terms: { deadline: 1_796_811_062, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: null, contest: { maxEntries: 2, entryDepositLamports: "10000000", releaseAt: 1_796_983_862 } },
      contestCosts: { entryRent: usd(50.95), firstWorkerRecord: usd(17.33), entryDeposit: usd(100), registrationRent: usd(48.3), registrationStake: usd(100) },
    };
    const figures = approvalFigures(CONTEST)!;
    expect(figures.lines).toEqual(cardOpenLines(CONTEST));
    expect(figures.moves).toBe("$3.98");
    expect(figures.lines).toContainEqual({ label: "Creator registration rent, kept", amount: "$0.48" });
    expect(figures.lines).toContainEqual({ label: "Creator stake, held until retirement", amount: "$1.00" });
    // The share is part of the reward, and a part line part of the one above it: neither adds to what moves.
    expect(figures.lines.map((line) => line.label)).not.toContain("Of the reward, up to 5% to the marketplace");
    const cents = figures.lines.filter((line) => !line.part).map((line) => Math.round(Number(line.amount.replace(/[^0-9.]/g, "")) * 100));
    expect(cents.reduce((a, b) => a + b, 0)).toBe(398);
    expect(shortApprovalCard(CONTEST).details.map((row) => row.label)).toEqual(expect.arrayContaining(["Creator registration rent, kept", "Creator stake, held until retirement"]));
    expect(shortApprovalCard(CONTEST).details).toContainEqual({
      label: "Contest shares can be collected from", value: whenWords(CONTEST.terms!.contest!.releaseAt * 1000),
    });
    expect(shortApprovalCard(CONTEST).details.map((row) => row.label)).not.toContain("Paid automatically if left unreviewed for");
    // Registered already: no registration lines.
    const again = { ...CONTEST, contestCosts: { ...CONTEST.contestCosts!, registrationRent: none, registrationStake: none } };
    expect(approvalFigures(again)!.lines.map((line) => line.label)).not.toContain("Creator stake, held until retirement");
  });

  // QA 0.1.21: "Due in 2 days" was only in the agent's words; the card the person approved never named the deadline.
  it("a posted request's card names its delivery deadline, and a hire's keeps its delivery time", () => {
    const deadline = Date.UTC(2026, 11, 4, 10, 8) / 1000;
    const post = shortApprovalCard({ ...SECOND_POST, terms: { deadline, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: null } });
    expect(post.delivery).toBe(`by ${new Date(deadline * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);
    expect(post.details).toContainEqual({ label: "Paid automatically if left unreviewed for", value: "24 hours" });
    expect(shortApprovalCard(SECOND_POST).delivery).toBeNull();
    const hire = shortApprovalCard({ ...HIRE, service: { ...HIRE.service!, deliverySecs: 3600 } as ApprovalView["service"], terms: { deadline, reviewWindowSecs: 86_400, eligibility: null, listingDurationSecs: 3600 } });
    expect(hire.delivery).toBe("1 hour");
  });

  it("a hire and an older wallet's hire", () => {
    for (const approval of [HIRE, OLD_HIRE, { ...HIRE, networkFees: usd(3) }]) expect(approvalFigures(approval)!.lines).toEqual(cardOpenLines(approval));
  });

  it("the answer says each line with its label and amount, and tells the agent to repeat them all", async () => {
    const ask = await chat(SECOND_POST);
    const answer = await ask("market_post", { request: "One short slogan for a bakery.", reward_usd: 0.1 });
    expect(answer.card_figures!.lines).toEqual(cardOpenLines(SECOND_POST));
    expect(answer.message).toContain("Its card says: Moves $1.41 from your main balance. Its lines: Reward $0.10; Comes back when the job is over $1.19; Kept for the marketplace's records $0.13; Of the reward, up to 5% to the marketplace less than $0.01.");
    expect(answer.message).toContain("Tell the user every one of these lines");
    expect(answer.message).not.toMatch(/network fee/i);
  });
});

const SETUP: EarnFundingQuote = {
  quoteId: "q_setup", agentId: "agent_1", expiresAt: Date.now() + 300_000, confirmAction: true, offerPrice: null,
  registration: none, listings: none, checks: none, workingReserve: none, networkReserve: usd(0.4), agentBalance: none,
  requiredBalance: usd(338), fromMain: usd(337.9), transferFee: usd(0.1), totalFromMain: usd(338), dailyRemaining: usd(500), requiresApproval: true,
  sellerFunding: {
    lockedStake: usd(100), claimDeposits: usd(50), registrationRent: usd(30.2), listingRent: none, moderationRent: none,
    firstClaimRecordRent: usd(35.5), setupFees: usd(0.2), refundableClaimRent: usd(51), reclaimNow: none, feeReserve: usd(70.6), price: usd(20),
  },
} as unknown as EarnFundingQuote;

describe("a setup's and an offer's figures are the card's open lines", () => {
  it("a seller's setup: sellerLines", () => {
    expect(setupFigures(SETUP)!.lines).toEqual(asCard(sellerLines(SETUP)));
  });

  it("a worker's setup: what moves to the agent and the transfer fee, as the chat's setup card has it", () => {
    const worker = { ...SETUP, sellerFunding: undefined, registration: usd(100), workingReserve: usd(200), listings: usd(10) } as EarnFundingQuote;
    expect(setupFigures(worker)!.lines).toEqual([{ label: "Moved to the agent", amount: "$3.38" }, { label: "Transfer fee", amount: "less than $0.01" }]);
  });

  it("an offer: the price per hire, then the funding lines, as shortOfferCard", () => {
    const ask = { kind: "new", name: "Sea haiku", agentName: "My assistant", quote: SETUP, priceCents: 20, deliverySecs: 3600, funding: null, charged: false, cost: null } as unknown as MarketOfferAsk;
    const card = shortOfferCard(ask);
    const figures = offerFigures(SETUP)!;
    expect(figures.lines).toEqual([{ label: card.priceLabel, amount: card.price! }, ...asCard(card.lines)]);
    expect(figures.words).toContain("Price per hire $0.20");
  });
});

const WORKER = "WorkerAddr1111111111111111111111111111111111";
const JOB: WorkerJobView = {
  task: "TaskAddr111111111111111111111111111111111111", title: "Write one short sentence about the sea", brief: "One sentence.", request: "One sentence about the sea.", criteria: [],
  direct: false, selectionDeadline: null, buyer: "BuyerAddr11111111111111111111111111111111111", worker: WORKER, treasury: "TreasuryAddr1111111111111111111111111111111",
  futureRent: usd(2), reward: usd(10), payout: usd(10), deposit: usd(50), deadline: 1800000000, reviewSeconds: 86400, rent: usd(23), recordRent: none,
  feeReserve: usd(1), modelBudgetCents: 10, networkFee: usd(0.1), contest: false, depositReturns: null, releaseBy: null, releaseWindow: null, expiresAt: null,
  resultHash: null, resultBytes: null, preview: null, canSubmit: false, canRelease: false,
};
/** rt14-c's take: Deposit $0.50 + what is held $0.23 = "From your agent's own money $0.73"; the network fee only in Details. */
const TAKE: WorkerQuote = {
  id: "work_1", agentId: "agent_1", action: "claim", job: JOB, expiresAt: 1800000000000, charge: usd(73), dailyRemaining: usd(500),
  flows: [
    { label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) },
    { label: "Claim deposit", from: WORKER, to: "ClaimAddr11111111111111111111111111111111111", amount: usd(50) },
    { label: "Claim rent", from: WORKER, to: "ClaimAddr11111111111111111111111111111111111", amount: usd(22.9) },
  ],
  balances: [],
};
const SUBMIT: WorkerQuote = { ...TAKE, id: "work_2", action: "submit", charge: usd(28), flows: [
  { label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) },
  { label: "Submission rent", from: WORKER, to: "SubmissionAddr111111111111111111111111111111", amount: usd(27.9) },
  { label: "Claim deposit returned or paid", from: "ClaimAddr11111111111111111111111111111111111", to: WORKER, amount: usd(50) },
] };
const GIVE_BACK: WorkerQuote = { ...TAKE, id: "work_3", action: "release", charge: usd(1), flows: [{ label: "Network fee", from: WORKER, to: "Network", amount: usd(1) }] };

describe("a take's, a submit's and a give back's figures are the card's open lines", () => {
  it("keeps a contest deposit at risk until settlement on the Take card and in chat", () => {
    const quote = { ...TAKE, job: { ...JOB, contest: true, selectionDeadline: 1800000000 } };
    const card = shortWorkCard(quote);
    const figures = workFigures(quote)!;
    expect(figures.lines).toEqual(asCard(card.lines));
    expect(figures.lines).toContainEqual({ label: "Entry deposit, returned at settlement", amount: "$0.50" });
    expect(figures.words).not.toContain("back on delivery");
    expect(card.note).toMatch(/without a delivery.*lost.*cannot be released early/i);
    expect(figures.words).toContain(card.note);
    expect(card.details).toContainEqual({ label: "Winner selection ends", value: whenWords(quote.job.selectionDeadline * 1000) });
  });

  it("each as shortWorkCard, with no network fee and no transfer the card keeps behind Details", () => {
    for (const quote of [TAKE, SUBMIT, GIVE_BACK]) {
      const figures = workFigures(quote)!;
      expect(figures.lines, quote.action).toEqual(asCard(shortWorkCard(quote).lines));
      expect(figures.words, quote.action).not.toMatch(/Network fee|Submission rent|Deposit to/);
    }
    expect(workFigures(TAKE)!.words).toBe("Its card says: Reward $0.10; Your agent gets after fees $0.10; Deposit, back on delivery $0.50; Held until the job is over $0.23; From your agent's own money $0.73. The deposit comes back on delivery, or if the job is given back within its first hour.");
  });

  it("shows each quoted transfer's exact amount and accounts behind Details", () => {
    const flows = [
      { label: "Network fee", from: WORKER, to: "Network", amount: { lamports: "5001", usdCents: 0.1 } },
      { label: "Escrow payment", from: "Escrow", to: "Seller", amount: { lamports: "1000001", usdCents: 10 } },
      { label: "Escrow payment", from: "Escrow", to: "Marketplace", amount: { lamports: "10001", usdCents: 0.1 } },
    ];
    const { details } = shortWorkCard({ ...SUBMIT, flows });
    expect(details.filter(row => /network fee|Escrow payment/i.test(row.label))).toEqual([
      { label: "Network fee", value: `less than $0.01 (0.000005001 SOL). From ${WORKER} to Network.` },
      { label: "Escrow payment", value: "$0.10 (0.001000001 SOL). From Escrow to Seller." },
      { label: "Escrow payment", value: "less than $0.01 (0.000010001 SOL). From Escrow to Marketplace." },
    ]);
  });
});

/** A chat whose hire or post waits on its card, or was answered before the call came back. */
async function chat(approval: ApprovalView, decision: "waiting" | "approved" = "waiting") {
  const job = (status: string): JobView => ({ id: approval.jobId, role: "buying", kind: approval.kind === "hire" ? "hire" : "request", agentId: "agent_1", title: "One short slogan for a bakery",
    request: approval.request, acceptance: [], price: approval.price, status, statusText: "Waiting for your approval.", createdAt: 1, updatedAt: 1, task: null, listing: null, provider: null,
    result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false, canAskChanges: false, canRefund: false,
    canRate: false, rating: null, ratingCost: null, turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null, approvalInMarket: true } as unknown as JobView);
  const call = async (method: string): Promise<unknown> => {
    if (method === "approvals.wait") return decision === "waiting" ? { decided: false, job: job("needs_approval") } : { decided: true, job: job("waiting") };
    if (method === "market.hire" || method === "market.post") return { job: job("needs_approval"), approval };
    return {};
  };
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }), calls: new MarketCallBook(null), callScope: () => "sandbox" };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { sessionId: "chat-1" });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  let n = 0;
  return async (name: string, args: Record<string, unknown>) => {
    const text = ((await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": `call_${++n}` } })) as { content: { text: string }[] }).content[0]!.text;
    return JSON.parse(text) as { ok: boolean; message: string; card_figures?: { moves: string; lines: FigureLine[] } };
  };
}

const OFFLINE = JSON.parse(readFileSync(new URL("../src/main/outsideAgents/market-tools.json", import.meta.url), "utf8")) as { instructions: string; tools: Array<{ name: string; description?: string }> };

/** Words that a yes or a no makes false, or a promise no turn keeps. */
const STALE = [
  /waits? for (?:their|your|the user's|the person's) (?:answer|yes)/i,
  /waiting for (?:their|your) (?:answer|yes)/i,
  /\bstill waits\b/i,
  /and wait[;.]/i,
  /\b(?:call|check)\b[^.]*after they answer/i,
  /learn the outcome/i,
  /call market_\w+ (?:again|with action list) (?:afterwards|to learn)/i,
];

describe("what an agent says while a card waits stays true after any answer (rt14-a bug 2, rt14-b, rt14-c bug 1)", () => {
  it("the instructions tell it what to say, and to say no waiting and promise no later check", () => {
    const texts = { pointer: MARKET_TOOL_POINTER, instructions: MARKET_TOOL_INSTRUCTIONS, offline: OFFLINE.instructions, ...MARKET_TOOL_GUIDANCE };
    for (const [who, text] of Object.entries(texts)) for (const stale of STALE) expect(text, `${who} ${stale}`).not.toMatch(stale);
    for (const text of [MARKET_TOOL_INSTRUCTIONS, OFFLINE.instructions, MARKET_TOOL_GUIDANCE.market_post, MARKET_OFFER_TOOL.description]) {
      expect(text).toContain("Say what you asked for and give its figures. Direct the user to Waiting for you in Market.");
      expect(text).toContain("Never call the card or what it asks for waiting, pending, not live or not posted yet");
      expect(text).toContain("Never promise to check, list or follow up once they answer");
    }
  });

  it("the tool descriptions an agent reads say nothing stale either", () => {
    for (const tool of OFFLINE.tools) for (const stale of STALE) expect(tool.description ?? "", `${tool.name} ${stale}`).not.toMatch(stale);
  });

  it("a hire's and a post's answers say what was asked and where the card is, not that it waits or a check after the answer", async () => {
    for (const [name, approval, args] of [["market_post", SECOND_POST, { request: "One short slogan for a bakery.", reward_usd: 0.1 }], ["market_hire", HIRE, { service: LISTING, request: "A haiku." }]] as const) {
      const answer = await (await chat(approval))(name, args);
      expect(answer.message, name).toMatch(/^Asked the user to approve \$0\.\d\d for .+\. They can review the card under Waiting for you in Market\./);
      for (const stale of STALE) expect(answer.message, `${name} ${stale}`).not.toMatch(stale);
      expect(answer.message, name).toContain("If they approve, it is paid from");
      // The job's own status words stay true after the answer too (this PC's Claude Code run: "It is waiting for your approval").
      expect((answer as unknown as { job: { status_text: string } }).job.status_text, name).toBe("The user was asked to review the card under Waiting for you in Market.");
    }
  });

  it("the wallet's own waiting sentence is said the new way", () => {
    expect(inChatCardAnswer({ message: "Waiting for the user to approve $0.20 for Haiku Writer in the Market panel. Nothing has been spent. Call market_status with this job_id after they answer." }).message)
      .toBe("Asked the user to approve $0.20 for Haiku Writer. They can review the card under Waiting for you in Market. Nothing is spent before their yes. If they ask later, market_status with this job_id says what became of it.");
  });

  it("only mentions a second copy conditionally and never promises one to outside agents", () => {
    for (const text of [MARKET_TOOL_INSTRUCTIONS, OFFLINE.instructions, MARKET_TOOL_GUIDANCE.market_work]) {
      expect(text).toContain("If the card also appears in chat, they can answer it there.");
      expect(text).not.toMatch(/card (?:is )?in this chat|will show here|never tell them to open Market/);
    }
    expect(inChatCardAnswer({ note: "The user can open these files in the Market panel." }).note)
      .toBe("The user can open these files in Market.");
  });

  it("a worker card's answer and its later list say no waiting", () => {
    for (const stale of STALE) expect(WORK_CARD_WORDS).not.toMatch(stale);
    const book = new WorkAnswers();
    book.asked("q", "agent_1", "claim", "Take job: sea", null, "x");
    const [line] = book.report("agent_1");
    for (const stale of STALE) expect(line!.message).not.toMatch(stale);
    expect(line!.message).toContain("under Waiting for you in Market");
    expect(line!.message).not.toContain("in this chat");
  });
});

describe("Market asks for plain sentences without long dashes (rt14-c)", () => {
  it("in every instruction an agent reads", () => {
    expect(MARKET_TOOL_POINTER).not.toMatch(/[—–]/);
    for (const text of [MARKET_TOOL_INSTRUCTIONS, OFFLINE.instructions, MARKET_OFFER_TOOL.description, ...Object.entries(MARKET_TOOL_GUIDANCE)
      .filter(([name, text]) => name !== "market_offer" && /card/.test(text)).map(([, text]) => text)]) {
      expect(text).toContain("short plain sentences, without long dashes");
      expect(text).not.toMatch(/[—–]/);
    }
  });
});
