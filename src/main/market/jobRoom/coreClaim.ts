import {
  takeClaimReservation,
  type ClaimSpend,
} from "./connected/claimSpend.js";

import { CLAIM_CALLS, CLAIM_TOKENS } from "./modelCall.js";
import { modelNanodollars, remainingModelCents } from "./modelMoney.js";

export function openCoreClaim(
  claim: ClaimSpend,
  cents: number,
  resume: boolean,
) {
  const usage = takeClaimReservation(claim, cents, "core", resume);
  const { meter } = usage;
  const tokens = CLAIM_TOKENS - meter.tokens,
    calls = CLAIM_CALLS - meter.calls;
  const payCents = remainingModelCents(cents, meter.previousUsd);
  if (tokens < 1 || calls < 1 || payCents <= 0) {
    usage.close();
    throw new Error("This claim has exhausted its model allowance.");
  }
  // Core checks these limits before each call. Hold the whole session outside wallet restores.
  const runs = new Map<
    string,
    { tokens: number; calls: number; cost: number }
  >();
  // Session usage is cumulative per run. Each newly admitted step must be
  // covered by a subsequent report for its own run, including zero-cost calls.
  const turnCalls = new Map<string, { before: number; steps: Set<string>; pending: boolean }>();
  let remaining = true;
  let latest = false,
    unknown = false;
  return {
    tokens,
    calls,
    payCents,
    nextOutputTokens: Number.isSafeInteger(meter.nextOutputTokens) && meter.nextOutputTokens! > 0
      ? meter.nextOutputTokens : undefined,
    close: usage.close,
    begin() {
      if (!remaining || unknown) throw new Error("The claim has no remaining allowance for another turn.");
      remaining = false;
      meter.record(CLAIM_TOKENS, CLAIM_CALLS);
      usage(null);
      latest = false;
      turnCalls.clear();
    },
    observeCall(runId: string, stepId: string, outcome: string) {
      let run = turnCalls.get(runId);
      if (!run) {
        run = { before: runs.get(runId)?.calls ?? 0, steps: new Set(), pending: false };
        turnCalls.set(runId, run);
      }
      if (!run.steps.has(stepId) || outcome === "dispatched") run.pending = true;
      run.steps.add(stepId);
      if (outcome === "held_unknown") unknown = true;
    },
    observationGap() {
      unknown = true;
    },
    observe(raw: unknown) {
      const u = raw as {
        runId?: unknown;
        totalTokens?: unknown;
        modelCalls?: unknown;
        costUsd?: unknown;
        hasUnknownCost?: unknown;
        heldCostUsd?: unknown;
      };
      latest = false;
      if (
        !u ||
        typeof u.runId !== "string" ||
        typeof u.totalTokens !== "number" ||
        !Number.isSafeInteger(u.totalTokens) ||
        u.totalTokens < 0 ||
        typeof u.modelCalls !== "number" ||
        !Number.isSafeInteger(u.modelCalls) ||
        u.modelCalls < 1 ||
        typeof u.costUsd !== "number" ||
        !Number.isFinite(u.costUsd) ||
        u.costUsd < 0 ||
        u.hasUnknownCost !== false ||
        u.heldCostUsd !== 0
      )
        return;
      const previous = runs.get(u.runId);
      if (
        previous &&
        (u.totalTokens < previous.tokens ||
          u.modelCalls < previous.calls ||
          u.costUsd < previous.cost)
      )
        return;
      const expected = turnCalls.get(u.runId);
      if (expected && u.modelCalls < expected.before + expected.steps.size) return;
      if (expected) expected.pending = false;
      runs.set(u.runId, {
        tokens: u.totalTokens,
        calls: u.modelCalls,
        cost: u.costUsd,
      });
      latest = true;
    },
    /**
     * The turn ended. Its use is known when Core's last usage report came
     * after it, or when Core refused the turn's call before sending anything
     * (`nothingSent`): then this turn used nothing, and the round's record is
     * what it was before the turn, so a later try may continue it (0.1.21).
     */
    finish(nothingSent = false, nextOutputTokens?: number) {
      if ((!latest && !nothingSent) || [...turnCalls.values()].some(run => run.pending)) unknown = true;
      if (unknown) return;
      let usedTokens = 0,
        usedCalls = 0,
        cost = 0;
      for (const run of runs.values()) {
        usedTokens += run.tokens;
        usedCalls += run.calls;
        cost += modelNanodollars(run.cost);
      }
      const costUsd = cost / 1_000_000_000;
      const balance = remainingModelCents(payCents, costUsd);
      remaining = usedTokens < tokens && usedCalls < calls && balance > 0;
      meter.record(meter.tokens + usedTokens, meter.calls + usedCalls);
      usage(costUsd, { modelDispatchesAccounted: true, nextOutputTokens });
      if (usedTokens > tokens || usedCalls > calls || balance < 0)
        throw new Error("The claim reached its spending limit.");
    },
    serviceCost: usage,
  };
}
