// A service in USDC: the question shows the claim deposit that its yes moves from the main balance, or what is missing for it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EarnFundingQuote } from "../src/vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { FundingFigures } from "../src/renderer/src/components/market/SellerQuote.js";
import { quoteDetailRows, shortOfferCard } from "../src/renderer/src/components/market/chatCardWords.js";
import { offerFigures } from "../src/main/market/answerFigures.js";
import { earnQuoteParams } from "../src/main/market/marketHost.js";
import { usdcMissingNote } from "../src/shared/market.js";

const sol = (lamports: string) => ({ lamports, usdCents: null }), zero = sol("0");
const usdc = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const quote = (rows: object) => ({
  offerPrice: usdc("1000000"), totalFromMain: sol("52010000"), networkReserve: zero, transferFee: sol("10000"), fromMain: sol("52000000"), agentBalance: zero, dailyRemaining: zero,
  sellerFunding: { price: usdc("1000000"), usdcDeposits: usdc("300000"), usdcAvailable: usdc("0"), usdcAccountRent: sol("2039280"), alreadyStaked: zero, claimDeposits: zero, lockedStake: zero,
    listingRent: sol("5742000"), registrationRent: zero, moderationRent: zero, firstClaimRecordRent: zero, setupFees: sol("5000"), feeReserve: zero, refundableClaimRent: zero, reclaimNow: zero, ...rows },
}) as unknown as EarnFundingQuote;
const panel = (figures: EarnFundingQuote) => renderToStaticMarkup(createElement(FundingFigures, { quote: figures })).replaceAll("&#x27;", "'");

describe("the USDC deposit of a service", () => {
  it("is a line of its own beside the SOL, on every card, when the yes moves it", () => {
    const moving = quote({ usdcFromMain: usdc("300000") });
    const open = panel(moving).split("<details")[0]!;
    expect(open).toContain("<dt>USDC moved to the agent for claim deposits</dt><dd>0.30 USDC</dd>");
    expect(open).toContain("<dt>From your main balance</dt><dd>0.30 USDC + 0.05201 SOL</dd>");
    expect(open).not.toMatch(/Add USDC|Add it/);
    const card = shortOfferCard({ quote: moving } as never);
    expect(card.total).toBe("Moves 0.30 USDC + 0.05201 SOL from your main balance");
    expect(card.lines).toContainEqual({ label: "USDC moved to the agent for claim deposits", amount: "0.30 USDC" });
    expect(card.lines).toHaveLength(4);
    expect(offerFigures(moving)!.words).toContain("Moves 0.30 USDC + 0.05201 SOL from your main balance");
    expect(offerFigures(moving)!.words).toContain("USDC moved to the agent for claim deposits 0.30 USDC");
    expect(quoteDetailRows(moving)).toContainEqual({ label: "USDC moved to the agent for claim deposits", value: "0.30 USDC" });
    expect(usdcMissingNote(moving)).toBeNull();
  });

  it("says before the yes what the main balance lacks, where to add it, and what a yes without it means", () => {
    const short = quote({ usdcShortfall: usdc("200000") });
    const said = "Your main balance is 0.20 USDC short for the claim deposit. Add it to your main balance and ask again. Without it the agent takes no order for this service.";
    expect(usdcMissingNote(short)).toBe(said);
    const open = panel(short).split("<details")[0]!;
    expect(open).toContain(said);
    expect(open).toContain("<dt>USDC missing in your main balance</dt><dd>0.20 USDC</dd>");
    expect(open).toContain("<dt>From your main balance</dt><dd>0.05201 SOL</dd>");
    expect(offerFigures(short)!.words).toContain(said);
    expect(shortOfferCard({ quote: short } as never).total).toBe("Moves 0.05201 SOL from your main balance");
  });

  it("reads as before from a wallet that does not bring it", () => {
    const older = quote({});
    expect(panel(older)).toContain("Add USDC to the agent before it takes jobs.");
    expect(shortOfferCard({ quote: older } as never).lines).toContainEqual({ label: "USDC with the agent", amount: "0.00 USDC" });
    expect(offerFigures(older)!.moves).toBe("0.05201 SOL");
  });

  it("asks the wallet for it by name only", () => {
    const offer = { name: "Report", summary: "One page.", price: { mint: USDC_MINT, decimals: 6, units: "1000000" } };
    expect(earnQuoteParams({ agentId: "agent_1", usdc: true, offer })).toEqual({ agentId: "agent_1", usdc: true, offer });
    expect(earnQuoteParams({ agentId: "agent_1", usdc: true, minPayCents: 10 })).toEqual({ agentId: "agent_1", usdc: true, minPayCents: 10 });
    for (const usdc of [false, 1, "true", null]) expect(earnQuoteParams({ agentId: "agent_1", usdc })).toBeNull();
  });
});
