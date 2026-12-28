import { describe, expect, it } from "vitest";

import type { WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { workNeedsAnswer, type WorkCard } from "./workQuoteExpiry.js";

const fixedNow = 1_800_000_000_000;
const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });

const submitNeedingInputJob = {
  task: "write a corrected delivery",
  proposal: true,
  resultHash: null,
  roomResult: false,
  jobsOnly: false,
} as unknown as WorkerQuote["job"];

const validPendingJob = {
  ...submitNeedingInputJob,
  proposal: false,
  resultHash: "ab".repeat(32),
  claimId: "claim-1",
  roomResult: true,
};

const baseSubmit: WorkCard = {
  flows: [],
  balances: [],
  id: "work-submit-expiry",
  agentId: "agent-1",
  action: "submit",
  job: submitNeedingInputJob,
  expiresAt: fixedNow,
  charge: money("1000", 1),
  dailyRemaining: money("100000", 100),
};

function submitNeedingInput(expiresAt: number, price?: WorkCard["price"]): WorkCard {
  return { ...baseSubmit, expiresAt, ...(price === undefined ? {} : { price }) };
}

describe("workNeedsAnswer", () => {
  it("keeps a submit needing new input answerable before expiry and lapses it at expiry", () => {
    expect(workNeedsAnswer(submitNeedingInput(fixedNow + 1), fixedNow)).toBe(true);
    expect(workNeedsAnswer(submitNeedingInput(fixedNow), fixedNow)).toBe(false);
  });

  it.each(["asking", "ended"] as const)("%s cards never need an answer", (price) => {
    expect(workNeedsAnswer(submitNeedingInput(fixedNow + 1, price), fixedNow)).toBe(false);
    expect(workNeedsAnswer(submitNeedingInput(fixedNow, price), fixedNow)).toBe(false);
  });

  it("keeps a valid pending submit control answerable", () => {
    const control: WorkCard = { ...submitNeedingInput(fixedNow + 1), job: validPendingJob };
    expect(workNeedsAnswer(control, fixedNow)).toBe(true);
  });
});
