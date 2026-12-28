import { describe, expect, it } from "vitest";
import type { ApprovalView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { approvalSplit } from "./approvalSplit.js";

const money = (lamports: string, usdCents: number): Money => ({ lamports, usdCents });

function approvalFixture(overrides: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: "approval-1",
    jobId: "job-1",
    agentId: "agent-1",
    agentName: "Buyer assistant",
    kind: "request",
    service: null,
    request: "Write a short launch note.",
    price: money("10000000", 100),
    deposits: money("2000000", 20),
    fees: money("500000", 5),
    fromMain: money("12000000", 120),
    createdAt: 1,
    expiresAt: 2,
    networkFees: money("5000", 1),
    retainedRent: money("250000", 3),
    refundableDeposit: money("1500000", 15),
    ...overrides,
  };
}

const labelsOf = (approval: ApprovalView) => approvalSplit(approval)?.map((line) => line.label);

describe("approvalSplit row labels", () => {
  it("leads with the network and rent labels, then the deposit label", () => {
    expect(labelsOf(approvalFixture())).toEqual([
      "Network fees",
      "Kept for the marketplace's records",
      "Comes back when the job is over",
    ]);
  });

  it("sets the first-record row in under the rent row when the wallet names one", () => {
    const lines = approvalSplit(approvalFixture({ firstRecordRent: money("100000", 1) }));

    expect(lines?.map((line) => line.label)).toEqual([
      "Network fees",
      "Kept for the marketplace's records",
      "First time only: your marketplace record",
      "Comes back when the job is over",
    ]);
  });

  it("leaves out the first-record row when it is absent, zero, or unreadable", () => {
    for (const firstRecordRent of [undefined, money("0", 0), money("not-a-number", 0)]) {
      expect(labelsOf(approvalFixture({ firstRecordRent }))).toEqual([
        "Network fees",
        "Kept for the marketplace's records",
        "Comes back when the job is over",
      ]);
    }
  });

  it("falls back to no split rows when either split field is missing", () => {
    expect(approvalSplit(approvalFixture({ networkFees: undefined }))).toBeNull();
    expect(approvalSplit(approvalFixture({ retainedRent: undefined }))).toBeNull();
    expect(approvalSplit(approvalFixture({ networkFees: undefined, retainedRent: undefined }))).toBeNull();
  });
});
