import { rmSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { expect, it } from "vitest";
import { roomClaim } from "../../../../tests/fixtures/room-agent/claim.js";
import { openCoreClaim } from "./coreClaim.js";
import { CLAIM_CALLS, CLAIM_TOKENS } from "./modelCall.js";

it("gives a Core revision only the remaining claim tokens, calls and cents", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-budget-"));
  try {
    const first = roomClaim(dir, 8, 10, "core");
    const initial = openCoreClaim(first, 8, false);
    initial.begin();
    expect(JSON.parse(readFileSync(first.round + ".counts", "utf8"))).toEqual({
      tokens: CLAIM_TOKENS,
      calls: CLAIM_CALLS,
    });
    initial.observe({
      runId: "first",
      totalTokens: CLAIM_TOKENS - 200_000,
      modelCalls: CLAIM_CALLS - 3,
      costUsd: 0.071,
      heldCostUsd: 0,
      hasUnknownCost: false,
    });
    initial.finish();
    initial.close();
    const second = roomClaim(dir, 2, 10, "core");
    writeFileSync(join(dirname(second.receipt), "budget"), "999");
    const revision = openCoreClaim(second, 2, false);
    expect(revision).toMatchObject({ tokens: 200000, calls: 3, payCents: 2 });
    revision.begin();
    revision.close();
    expect(JSON.parse(readFileSync(second.round + ".usage", "utf8"))).toEqual({
      reservedCents: 2,
      costUsd: null,
    });
    expect(() => openCoreClaim(second, 2, true)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("leaves a job its time and money: neither the tokens nor the calls of a long one end it", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-long-"));
  try {
    const claim = roomClaim(dir, 1500, 1500, "core"), session = openCoreClaim(claim, 1500, false);
    // Thirteen dollars of Claude Opus 5.6 over two hundred calls, most of it read from the cache.
    session.begin();
    session.observe({ runId: "long", totalTokens: 40_000_000, modelCalls: 200, costUsd: 13, heldCostUsd: 0, hasUnknownCost: false });
    session.finish();
    expect(() => session.begin()).not.toThrow();
    session.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each([{costUsd:0.1,totalTokens:8,modelCalls:1}, {costUsd:0.01,totalTokens:CLAIM_TOKENS,modelCalls:1},
  {costUsd:0.01,totalTokens:8,modelCalls:CLAIM_CALLS}])("leaves the measured receipt intact when no repair fits", measured => {
  const dir = mkdtempSync(join(tmpdir(), "core-repair-"));
  try {
    const claim = roomClaim(dir,10,10,"core"), session = openCoreClaim(claim,10,false);
    session.begin();
    session.observe({runId:"initial",...measured,heldCostUsd:0,hasUnknownCost:false});
    session.finish();
    expect(() => session.begin()).toThrow(/allowance|limit/);
    expect(JSON.parse(readFileSync(claim.round + ".usage","utf8")).costUsd).toBe(measured.costUsd);
    session.close();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it.each([
  [29, [0.29]],
  [7, [0.07]],
  [29, [0.11, 0.18]],
] as const)("stops at exactly %i cents across measured turns", (cents, costs) => {
  const dir = mkdtempSync(join(tmpdir(), "core-cents-"));
  try {
    const claim = roomClaim(dir, cents, cents, "core");
    const session = openCoreClaim(claim, cents, false);
    for (const [i, costUsd] of costs.entries()) {
      session.begin();
      session.observe({
        runId: String(i), totalTokens: 8, modelCalls: 1, costUsd,
        heldCostUsd: 0, hasUnknownCost: false,
      });
      session.finish();
    }
    expect(() => session.begin()).toThrow(/allowance/);
    session.close();
    expect(() => openCoreClaim(claim, cents, true)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The worker's try again on the same round: a new receipt beside the first, for the same cents. */
function againReceipt(claim: ReturnType<typeof roomClaim>, cents: number) {
  const id = "0f3c2a1e-6b7d-4c5e-9f8a-1b2c3d4e5f60";
  writeFileSync(join(dirname(claim.receipt), id + ".reserve"), String(cents));
  return { ...claim, receipt: join(dirname(claim.receipt), id + ".receipt") };
}

it("keeps a round whose call Core refused before sending it known and unspent, so a try again continues it", () => {
  // 0.1.21: the first round of a chosen $0.50 job, 24 of 49 cents, refused by Core at once.
  const dir = mkdtempSync(join(tmpdir(), "core-refused-"));
  try {
    const claim = roomClaim(dir, 24, 49, "core");
    const first = openCoreClaim(claim, 24, false);
    first.begin();
    first.finish(true);
    first.close();
    expect(JSON.parse(readFileSync(claim.round + ".usage", "utf8"))).toEqual({ reservedCents: 24, costUsd: 0, modelDispatchesAccounted: true });
    expect(JSON.parse(readFileSync(claim.round + ".counts", "utf8"))).toEqual({ tokens: 0, calls: 0 });
    expect(JSON.parse(readFileSync(claim.receipt, "utf8"))).toEqual({ costUsd: 0 });
    const retry = openCoreClaim(againReceipt(claim, 24), 24, true);
    expect(retry).toMatchObject({ tokens: CLAIM_TOKENS, calls: CLAIM_CALLS, payCents: 24 });
    retry.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("leaves a round whose turn reported no use unknown, so nothing continues it", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-unknown-"));
  try {
    const claim = roomClaim(dir, 24, 49, "core");
    const first = openCoreClaim(claim, 24, false);
    first.begin();
    first.finish();
    first.close();
    expect(JSON.parse(readFileSync(claim.round + ".usage", "utf8"))).toEqual({ reservedCents: 24, costUsd: null });
    expect(JSON.parse(readFileSync(claim.round + ".counts", "utf8"))).toEqual({ tokens: CLAIM_TOKENS, calls: CLAIM_CALLS });
    expect(() => openCoreClaim(againReceipt(claim, 24), 24, true)).toThrow(/unknown or exhausted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("does not resume a numeric receipt from before dispatch accounting", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-legacy-receipt-"));
  try {
    const claim = roomClaim(dir, 24, 49, "core");
    writeFileSync(claim.round + ".usage", JSON.stringify({ reservedCents: 24, costUsd: 0.002 }));
    writeFileSync(claim.round + ".counts", JSON.stringify({ tokens: 900, calls: 1 }));
    expect(() => openCoreClaim(againReceipt(claim, 24), 24, true)).toThrow(/unknown or exhausted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
