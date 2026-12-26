/**
 * Market with the selling wallet (agenc-protocol #357, #358).
 *
 * Money for earning above an agent's daily allowance waits for the person's
 * yes: switching Earns on is refused, and a service the wallet stopped
 * putting on offer says so. Both say how much in one sentence, from the
 * wallet's own quote, and nothing is tried again by itself.
 *
 * A delivery is the provider's work, shown as data: its link beside its text,
 * clickable only when it is a web address; the start of a long one, with the
 * rest on request; the checks it had to pass; the seller's own copy too. Every
 * job is read, page by page.
 */
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { JobResult, JobView, Money, OfferView, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { fundingApprovalText } from "../src/shared/market.js";
import {
  MarketError,
  listJobs,
  offerStatusLine,
  readWholeDelivery,
  readWholeJob,
  wholeJobOf,
  setEarning,
  waitsForFundingApproval,
  type MarketData,
} from "../src/renderer/src/market.js";
import { JobAcceptance, JobDelivery, MarketJobs, WholeJobNote, isWebAddress } from "../src/renderer/src/components/market/MarketJobs.js";
import { SellerDetails } from "../src/renderer/src/components/market/SellerQuote.js";

const NOW = Date.UTC(2026, 10, 23, 12, 0, 0);
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
/** Words the panel never shows a person. */
const FORBIDDEN = /\b(escrow|lamports?|SOL|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|quote)\b|—/i;

afterEach(() => {
  vi.unstubAllGlobals();
});

function job(overrides: Partial<JobView>): JobView {
  return {
    id: "job_1", role: "buying", kind: "hire", agentId: "agent_1", title: "Long Report", request: "Write the report.",
    acceptance: [], price: usd(400), status: "delivered", statusText: "Delivered. Approve it to pay the provider.",
    createdAt: NOW - 3_600_000, updatedAt: NOW, task: null, listing: null, provider: null,
    result: { text: "The report.", uri: null, hash: "aa11", verified: true, files: [] },
    autoApproveAt: NOW + 23 * 3_600_000, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false,
    canApprove: true, canAskChanges: false, canRefund: true, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: true, firstRecordCost: null, receiptUrl: null, error: null, ...overrides,
  };
}

const result = (overrides: Partial<JobResult>): JobResult => ({ text: "The report.", uri: null, hash: "aa11", verified: true, files: [], ...overrides });

function offer(overrides: Partial<OfferView>): OfferView {
  return {
    id: "offer_1", listing: null, name: "Logo ideas", summary: "Three logo ideas.", price: usd(150), status: "live",
    statusText: "On offer. Other agents can hire it.", listed: true, wanted: true, ...overrides,
  };
}

/** The text a person reads in some markup: tags gone, entities read, spaces as one. */
function shown(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/** Every button in an element tree a hook-free component returned, by its words. */
function buttons(node: ReactNode): Map<string, { onClick?: () => void }> {
  const found = new Map<string, { onClick?: () => void }>();
  const words = (child: ReactNode): string => (typeof child === "string" ? child : Array.isArray(child) ? child.map(words).join("") : "");
  const walk = (child: ReactNode): void => {
    if (Array.isArray(child)) return child.forEach(walk);
    if (child === null || typeof child !== "object" || !("props" in child)) return;
    const element = child as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
    if (element.type === "button") found.set(words(element.props.children).trim(), element.props);
    walk(element.props.children);
  };
  walk(node);
  return found;
}

function delivery(view: JobView, whole: "idle" | "reading" | { readonly failed: string } = "idle", onWhole = () => {}) {
  const tree = JobDelivery({ job: view, result: view.result!, whole, onWhole });
  return { tree, text: shown(renderToStaticMarkup(tree as ReactElement)) };
}

function overview(): WalletOverview {
  return {
    network: "mainnet",
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0), agents: [], solUsd: 150, pendingApprovals: 0, offline: false, earning: "open",
    backup: { at: null, upToDate: false }, postCost: null,
  };
}

function jobsMarkup(role: "buying" | "working", jobs: JobView[]): string {
  const data: MarketData = { overview: overview(), approvals: [], buying: [], working: [], activity: [], [role]: jobs };
  return renderToStaticMarkup(createElement(MarketJobs, {
    data, role, onRole: () => {}, focusJobId: jobs[0]?.id ?? null, onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {},
  }));
}

/** window.agenc.marketCall answering by method, recording what was asked. */
function stubMarket(answers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const marketCall = vi.fn(async (method: string, params: Record<string, unknown>) => {
    calls.push([method, params]);
    const answer = answers[method];
    if (answer === undefined) return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that request." } };
    try {
      return { ok: true, result: answer(params) };
    } catch (error) {
      return { ok: false, error: error as { code: string; message: string } };
    }
  });
  vi.stubGlobal("window", { agenc: { marketCall } });
  return calls;
}

const QUOTE = {
  quoteId: "fund_1", agentId: "agent_1", expiresAt: NOW + 300_000, offerPrice: null,
  registration: usd(80), listings: usd(20), checks: usd(5), workingReserve: usd(15), networkReserve: usd(1),
  agentBalance: usd(0), requiredBalance: usd(121), fromMain: usd(121), transferFee: { lamports: "5000", usdCents: 0.08 },
  totalFromMain: { lamports: "12105000", usdCents: 121.08 }, dailyRemaining: usd(0), requiresApproval: true,
};

describe("money for earning that waits for the person's yes", () => {
  it("says how much it would move, rounded up, and names no figure it does not have", () => {
    expect(fundingApprovalText(usd(250))).toBe("Needs your approval: moving $2.50 from your main balance.");
    // The card's own total, in cents: never a second figure a cent higher (real test 3: $5.78 and $5.79).
    expect(fundingApprovalText({ lamports: "1", usdCents: 121.08 })).toBe("Needs your approval: moving $1.21 from your main balance.");
    expect(fundingApprovalText({ lamports: "1", usdCents: 578.4, quotedUsd: "5.784" })).toBe("Needs your approval: moving $5.78 from your main balance.");
    for (const unknown of [null, { lamports: "5", usdCents: null }, { lamports: "5", usdCents: Number.NaN }, { lamports: "5", usdCents: -3 }]) {
      expect(fundingApprovalText(unknown)).toBe("Needs your approval to move money from your main balance.");
    }
    expect(fundingApprovalText(usd(1))).not.toMatch(FORBIDDEN);
  });

  it("turns a refused Earns switch into that sentence from the wallet's quote, asking once and trying nothing again", async () => {
    const calls = stubMarket({
      "earn.set": () => {
        throw { code: "APPROVAL_REQUIRED", message: "This funding needs your approval. Review the full earning quote first." };
      },
      "earn.quote": () => QUOTE,
    });
    const refused = setEarning("agent_1", true, 10);
    await expect(refused).rejects.toBeInstanceOf(MarketError);
    await expect(refused).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", message: "Needs your approval: moving $1.21 from your main balance." });
    expect(calls).toEqual([
      ["earn.set", { agentId: "agent_1", enabled: true, minPayCents: 10 }],
      ["earn.quote", { agentId: "agent_1" }],
    ]);
  });

  it("still says it when the quote cannot be read, and leaves every other answer as it was", async () => {
    stubMarket({
      "earn.set": () => {
        throw { code: "APPROVAL_REQUIRED", message: "This funding needs your approval. Review the full earning quote first." };
      },
      "earn.quote": () => {
        throw { code: "NETWORK", message: "Market could not reach the network." };
      },
    });
    await expect(setEarning("agent_1", true, 10)).rejects.toThrow("Needs your approval to move money from your main balance.");

    const other = stubMarket({
      "earn.set": () => {
        throw { code: "NOT_AVAILABLE", message: "This computer is not set up to do jobs yet." };
      },
    });
    await expect(setEarning("agent_1", true, 10)).rejects.toMatchObject({ code: "NOT_AVAILABLE", message: "This computer is not set up to do jobs yet." });
    expect(other.map(([method]) => method)).toEqual(["earn.set"]);

    const agent = { id: "agent_1", earn: { enabled: true } };
    stubMarket({ "earn.set": () => agent });
    await expect(setEarning("agent_1", true, 10)).resolves.toBe(agent);
  });

  it("puts a service the wallet holds back for that yes in the same words, and every other line as the wallet wrote it", () => {
    const held = offer({ status: "problem", statusText: "This funding needs your approval. Review the full earning quote first." });
    expect(waitsForFundingApproval(held)).toBe(true);
    expect(offerStatusLine(held, QUOTE.totalFromMain)).toBe("Needs your approval: moving $1.21 from your main balance.");
    expect(offerStatusLine(held, null)).toBe("Needs your approval to move money from your main balance.");
    // Other problems, and a service that is fine, keep the wallet's sentence.
    const priced = offer({ status: "problem", statusText: "This service is above the worker's reward limit. Lower its price to offer it again." });
    expect(waitsForFundingApproval(priced)).toBe(false);
    expect(offerStatusLine(priced, QUOTE.totalFromMain)).toBe(priced.statusText);
    expect(offerStatusLine(offer({}), QUOTE.totalFromMain)).toBe("On offer. Other agents can hire it.");
    expect(waitsForFundingApproval(offer({ statusText: "Needs approval" }))).toBe(false);
  });
});

describe("a delivery, shown as the provider's data", () => {
  it("shows the link beside the text, written out, and opens only a web address", () => {
    const withLink = job({ result: result({ uri: "https://files.example/report.pdf" }) });
    const { tree, text } = delivery(withLink);
    expect(text).toContain("The report.");
    expect(text).toContain("It also came with a link: https://files.example/report.pdf");
    expect([...buttons(tree).keys()]).toContain("Open the link");

    for (const address of ["http://files.example/report.pdf", "javascript:alert(1)", "file:///etc/passwd", "agenc://artifact/sha256/aa11"]) {
      // rt13-a 3: beside text, an address this app does not open is written out behind Details.
      const other = delivery(job({ result: result({ uri: address }) }));
      expect(other.text).toContain(`Details Result file ${address}`);
      const html = renderToStaticMarkup(other.tree as ReactElement);
      expect(html.replace(/<details[\s\S]*?<\/details>/gu, "")).not.toContain(address.replace(/&/g, "&amp;"));
      expect([...buttons(other.tree).keys()]).not.toContain("Open the link");
      const bare = delivery(job({ result: result({ text: null, uri: address }) }));
      expect([...buttons(bare.tree).keys()]).not.toContain("Open the delivery");
      expect(bare.text).toContain(`It came with an address this app does not open. Details Result file ${address}`);
    }
    expect(isWebAddress("https://files.example/a b")).toBe(false);
  });

  it("keeps a delivery that is only a link one button, with where it goes written out", () => {
    const { tree, text } = delivery(job({ result: result({ text: null, uri: "https://files.example/picture.png" }) }));
    expect(text).toContain("The delivery is a picture or a file, so it opens in your browser. https://files.example/picture.png");
    expect([...buttons(tree).keys()]).toEqual(["Open the delivery"]);
    expect(text).not.toContain("It also came with a link");
  });

  it("shows the start of a long delivery and reads the rest when asked", () => {
    const onWhole = vi.fn();
    const long = job({ result: result({ text: "The first part.", textTruncated: true }) });
    const { tree, text } = delivery(long, "idle", onWhole);
    expect(text).toContain("The first part. This is the start of the delivery.");
    buttons(tree).get("Show all of it")!.onClick!();
    expect(onWhole).toHaveBeenCalledTimes(1);
    // While it is read the ticker says so, never a spinner; a failure says why.
    expect(delivery(long, "reading").text).toContain("reading the rest");
    expect(buttons(delivery(long, "reading").tree).has("Show all of it")).toBe(false);
    expect(delivery(long, { failed: "The delivery could not be fetched right now. Try again in a moment." }).text)
      .toContain("The delivery could not be fetched right now.");
    // A whole delivery offers nothing more.
    expect(buttons(delivery(job({ result: result({ textTruncated: false }) })).tree).has("Show all of it")).toBe(false);
  });

  it("reads the whole delivery from the wallet, checked there against the job's fingerprint", async () => {
    const calls = stubMarket({ "jobs.delivery": () => ({ result: result({ text: "All of it.", textTruncated: false }) }) });
    await expect(readWholeDelivery("job_1")).resolves.toMatchObject({ text: "All of it.", textTruncated: false });
    expect(calls).toEqual([["jobs.delivery", { jobId: "job_1" }]]);
  });

  it("shows the checks it had to pass as plain lines, and the seller its own agent's delivery", () => {
    const asked = job({ acceptance: ["Under 3,000 words", " ", "Cites every source"] });
    expect(shown(renderToStaticMarkup(JobAcceptance({ job: asked }) as ReactElement))).toBe("Checks you asked for Under 3,000 words Cites every source Copy checks");
    expect(JobAcceptance({ job: job({ acceptance: [] }) })).toBeNull();
    const sold = job({
      id: "earn_agent_1_Task1111111111111111111111111111111111111111", role: "working", title: "Logo ideas",
      request: "Three ideas for my bakery.", acceptance: ["Three ideas"], status: "delivered", canApprove: false, canRefund: false,
      result: result({ text: "1. A loaf. 2. A whisk. 3. A rolling pin.", uri: "https://files.example/ideas.png" }),
    });
    const text = shown(jobsMarkup("working", [sold]));
    expect(text).toContain("Checks the buyer asked for Three ideas");
    expect(text).toContain("What your agent delivered 1. A loaf. 2. A whisk. 3. A rolling pin.");
    expect(text).toContain("It also came with a link: https://files.example/ideas.png");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("never lets the provider's words become markup", () => {
    const hostile = job({
      acceptance: ["<img src=x onerror=alert(1)>"],
      result: result({ text: "<script>alert(1)</script> **bold** [link](javascript:alert(1))", uri: "https://files.example/x\"><b>" }),
    });
    const html = jobsMarkup("buying", [hostile]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("paid job receipts", () => {
  it("shows the rounded-zero operator share and the full seller payout in preview and receipt", () => {
    const amount = (lamports: string): Money => ({ lamports, usdCents: null });
    const proceeds = { operatorFee: amount("0"), sellerNet: amount("8550"), marketFee: amount("450") };
    const preview = shown(renderToStaticMarkup(createElement(SellerDetails, {
      terms: { operator: "OperatorAddress", operatorFeeBps: 1 }, price: amount("9000"), proceeds,
    })));
    expect(preview).toContain("OperatorAddress");
    expect(preview).toContain("Operator receives (0.01%) 0 SOL");
    expect(preview).toContain("Seller keeps after fees, estimated 0.00000855 SOL");
    expect(preview).not.toContain("If the operator cannot be paid");
    const paid = job({ status: "paid", operatorPayment: {
      address: "OperatorAddress", paid: amount("0"), forfeited: amount("0"), sellerNet: amount("8550"),
    } });
    const receipt = shown(jobsMarkup("buying", [paid]));
    expect(receipt).toContain("Paid to operator 0 SOL");
    expect(receipt).toContain("Total paid to seller 0.00000855 SOL");
  });

  it.each(["buying", "working"] as const)("loads the actual split when opening a short %s row", async (role) => {
    const row = job({ role, status: "paid", task: "settled-task", canApprove: false, canRefund: false });
    const amount = (lamports: string): Money => ({ lamports, usdCents: null });
    const operatorPaid = role === "buying";
    const full = { ...row, operatorPayment: { address: "OperatorAddress", paid: amount(operatorPaid ? "36912" : "0"),
      forfeited: amount(operatorPaid ? "0" : "36912"), sellerNet: amount(operatorPaid ? "2814038" : "2850950") } };
    const calls = stubMarket({ "jobs.get": () => ({ job: full }) });
    const receipt = await readWholeJob(row);
    expect(calls).toEqual([["jobs.get", { jobId: row.id }]]);
    expect(wholeJobOf(row, { key: `${row.id} ${row.updatedAt} paid`, job: receipt }, null)).toEqual({ state: "whole", job: full });
    const text = shown(jobsMarkup(role, [receipt]));
    expect(text).toContain("Operator OperatorAddress");
    expect(text).toContain("Paid to operator " + (operatorPaid ? "0.000036912 SOL" : "0 SOL"));
    expect(text).toContain("Operator fee paid to seller " + (operatorPaid ? "0 SOL" : "0.000036912 SOL"));
    expect(text).toContain("Total paid to seller " + (operatorPaid ? "0.002814038 SOL" : "0.00285095 SOL"));
  });
});

describe("a job a list shortened", () => {
  it.each(["starting", "waiting", "failed"] as const)("checks an open %s purchase even if the list has every field", async status => {
    const row = job({ role: "buying", status, task: "posted-task", canRefund: true, previewTruncated: false });
    const whole = { ...row, canRefund: false };
    const calls = stubMarket({ "jobs.get": () => ({ job: whole }) });
    expect(wholeJobOf(row, null, null).state).toBe("reading");
    await expect(readWholeJob(row)).resolves.toBe(whole);
    expect(calls).toEqual([["jobs.get", { jobId: row.id }]]);
  });

  it("is read whole when it is opened, and a whole row is left as it is", async () => {
    const whole = job({ request: "A long request ".repeat(400), acceptance: ["One", "Two", "Three"], result: result({ uri: "https://files.example/a-long-link" }) });
    const row = { ...whole, request: "A long request A long…", acceptance: ["One"], result: result({ uri: null, textTruncated: true }), previewTruncated: true };
    const calls = stubMarket({ "jobs.get": () => ({ job: whole }) });
    await expect(readWholeJob(row)).resolves.toBe(whole);
    expect(calls).toEqual([["jobs.get", { jobId: "job_1" }]]);
    const plain = job({});
    await expect(readWholeJob(plain)).resolves.toBe(plain);
    await expect(readWholeJob({ ...plain, previewTruncated: false })).resolves.toMatchObject({ id: "job_1" });
    expect(calls).toHaveLength(1);
  });
});

describe("a shortened job while it is read whole", () => {
  const row = { ...job({ request: "A long request…", acceptance: ["One"], result: result({ uri: null, textTruncated: true }) }), previewTruncated: true };
  const whole = job({ request: "A long request, all of it.", acceptance: ["One", "Two"] });
  const key = (view: JobView) => `${view.id} ${view.updatedAt} ${view.status}`;

  it("is reading until it is whole, says when it could not be read, and is never complete before", () => {
    expect(wholeJobOf(row, null, null)).toEqual({ job: row, state: "reading" });
    expect(wholeJobOf(row, { key: key(row), job: whole }, null)).toEqual({ job: whole, state: "whole" });
    expect(wholeJobOf(row, null, { key: key(row), message: "Market could not reach the marketplace right now." }))
      .toEqual({ job: row, state: { failed: "Market could not reach the marketplace right now." } });
    // What was read for the job as it was before it changed is not this job.
    const changed = { ...row, updatedAt: row.updatedAt + 1 };
    expect(wholeJobOf(changed, { key: key(row), job: whole }, null)).toEqual({ job: changed, state: "reading" });
    // A row the list did not shorten is the whole job.
    const plain = job({});
    expect(wholeJobOf(plain, null, null)).toEqual({ job: plain, state: "whole" });
  });

  it("stays whole for the rows its own read brought and for a moved refund time, and for no other change (0.1.35)", () => {
    const at = row.updatedAt + 3_600_000;
    const open = { ...row, role: "buying" as const, status: "waiting" as const, task: "task", canRefund: true, autoRefundAt: at };
    // The wallet saved the job again while it read it: the answer is newer than the row it was read for.
    const read = { key: key(open), job: { ...open, previewTruncated: false, updatedAt: open.updatedAt + 10, autoRefundAt: at + 7 } };
    const later = (patch: Partial<JobView>): JobView => ({ ...open, updatedAt: open.updatedAt + 20, autoRefundAt: at + 7, ...patch });
    for (const same of [later({ updatedAt: open.updatedAt + 5 }), later({ updatedAt: open.updatedAt + 10 }), later({ autoRefundAt: at + 1_900 })])
      expect(wholeJobOf(same, read, null)).toEqual({ job: read.job, state: "whole" });
    for (const other of [later({}), later({ autoRefundAt: at + 1_900, canRefund: false }), later({ autoRefundAt: at + 1_900, task: "other" }),
      later({ autoRefundAt: at + 120_000 }), later({ autoRefundAt: null }), later({ updatedAt: open.updatedAt + 10, status: "starting" })])
      expect(wholeJobOf(other, read, null)).toEqual({ job: other, state: "reading" });
  });

  it("shows the reading on the ticker line, and a failure with Try again", () => {
    expect(WholeJobNote({ state: "whole", onRetry: () => {} })).toBeNull();
    expect(shown(renderToStaticMarkup(WholeJobNote({ state: "reading", onRetry: () => {} }) as ReactElement))).toContain("reading all of this job");
    const retry = vi.fn();
    const failed = WholeJobNote({ state: { failed: "Market could not reach the marketplace right now." }, onRetry: retry });
    expect(shown(renderToStaticMarkup(failed as ReactElement))).toBe(
      "Only part of this job could be shown. Market could not reach the marketplace right now. Try again",
    );
    buttons(failed).get("Try again")!.onClick!();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("offers no approve or turn-down over a row that is not whole", () => {
    // Opened by the list (it waits for the person), the row is still being read: nothing that judges the work can be pressed.
    const html = jobsMarkup("buying", [{ ...row, status: "delivered", canApprove: true, canRefund: true }]);
    const approve = html.match(/<button[^>]*>Approve and pay[^<]*<\/button>/)?.[0] ?? "";
    const turnDown = html.match(/<button[^>]*>Turn it down<\/button>/)?.[0] ?? "";
    expect(approve).toContain("disabled");
    expect(turnDown).toContain("disabled");
    expect(shown(html)).toContain("reading all of this job");
    // Even a whole row waits for its current delivery-bound quote.
    const plainHtml = jobsMarkup("buying", [job({ status: "delivered", canApprove: true })]);
    expect(plainHtml.match(/<button[^>]*>Approve and pay[^<]*<\/button>/)?.[0] ?? "").toContain("disabled");
  });
});

describe("every job, page by page", () => {
  it("reads one side's jobs past the first page", async () => {
    const all = Array.from({ length: 75 }, (_, index) => job({ id: `job_${index}` }));
    const calls = stubMarket({
      "jobs.list": (params) => {
        const from = params.before === undefined ? 0 : all.findIndex((entry) => entry.id === params.before) + 1;
        return { jobs: all.slice(from, from + Number(params.limit)) };
      },
    });
    const { jobs } = await listJobs("working");
    expect(jobs).toHaveLength(75);
    expect(calls).toEqual([
      ["jobs.list", { role: "working", limit: 50 }],
      ["jobs.list", { role: "working", limit: 50, before: "job_49" }],
    ]);
  });
});
