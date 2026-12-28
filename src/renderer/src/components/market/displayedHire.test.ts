import { describe, expect, it } from "vitest";

import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { ApprovalView, Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { sameHireQuote } from "./displayedHire.js";

const usdc = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const sol = (lamports: string): Money => ({ lamports, usdCents: null });

function service(): ServiceView {
  return {
    listing: "Listing1111111111111111111111111111111111111",
    listingVersion: "3",
    operator: "Operator111111111111111111111111111111111111",
    operatorFeeBps: 100,
    proceeds: {
      marketFee: usdc("50000"),
      operatorFee: usdc("10000"),
      sellerNet: usdc("940000"),
      sellerNetIfForfeited: usdc("950000"),
    },
    name: "Release Notes Writer",
    summary: "Writes a concise release note.",
    description: "Send the draft and the audience. Receive one polished release note.",
    category: "writing",
    tags: ["writing", "release"],
    inputs: ["Draft release note"],
    outputs: ["Polished release note"],
    terms: ["One revision included."],
    details: "ready",
    price: usdc("1000000"),
    marketFee: { bps: 500, amount: usdc("50000") },
    rating: 4.5,
    ratingCount: 2,
    jobsDone: 2,
    paid: usdc("2000000"),
    buyers: 2,
    record: "ready",
    provider: "Provider111111111111111111111111111111111111",
    offeredBy: null,
    deliverySecs: 3600,
  };
}

function quote(): ApprovalView {
  return {
    id: "approval_1",
    jobId: "job_1",
    agentId: "agent_1",
    agentName: "Buyer",
    kind: "hire",
    service: service(),
    request: "Write this release note.",
    price: usdc("1000000"),
    deposits: sol("5000"),
    fees: sol("1000"),
    fromMain: sol("6000"),
    total: sol("6000"),
    createdAt: 1000,
    expiresAt: 2000,
  };
}

function editCheckedService(checked: ApprovalView, edit: Partial<ServiceView>) {
  checked.service = { ...checked.service!, ...edit };
  return checked;
}

describe("sameHireQuote", () => {
  it("accepts a checked quote for the same service and figures", () => {
    expect(sameHireQuote(quote(), quote())).toBe(true);
  });

  it("still accepts the quote when only the service description finished loading differently", () => {
    const checked = editCheckedService(quote(), { description: "Updated description: send the draft, audience and launch date." });
    expect(sameHireQuote(quote(), checked)).toBe(true);
  });

  it("rejects the quote when the listing version changed", () => {
    const checked = editCheckedService(quote(), { listingVersion: "4" });
    expect(sameHireQuote(quote(), checked)).toBe(false);
  });

  it.each(["marketFee", "operatorFee", "sellerNet", "sellerNetIfForfeited"] as const)(
    "rejects the quote when seller proceeds changed: %s",
    (key) => {
      const changed = {
        marketFee: usdc("50001"),
        operatorFee: usdc("10001"),
        sellerNet: usdc("939999"),
        sellerNetIfForfeited: usdc("949999"),
      }[key];
      const checked = quote();
      const proceeds = checked.service!.proceeds!;
      editCheckedService(checked, { proceeds: { ...proceeds, [key]: changed } });
      expect(sameHireQuote(quote(), checked)).toBe(false);
    },
  );
});
