import { roundChoice, type RoundNeeds } from "../modelCall.js";
import { remainingModelCents } from "../modelMoney.js";
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, readdirSync, statSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { PAID_EFFORTS, startingModels, type PaidEffort, type PaidModelChoice } from "../../../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { paidModelEntry, readOwnFile, storedChoice } from "../../paidModelChoice.js";

export interface ClaimSpend {
  readonly task: string;
  readonly receipt: string;
  readonly round: string;
}

const receiptName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.receipt$/;

function cents(path: string): number {
  const text = readFileSync(path, "utf8");
  if (!/^[1-9]\d{0,8}$/.test(text)) throw new Error("Invalid wallet reservation.");
  return Number(text);
}

const ROUND = /^(?:-1|[0-2])$/;
const isLedger = (path: string): boolean => isAbsolute(path) && basename(dirname(path)) === "model-spend" &&
  /^[1-9A-HJ-NP-Za-km-z]{32,44}-[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(basename(path));
/** The claim's own folder in the wallet's spend record. All rounds of one job are in it. */
function claimLedger({ round }: Pick<ClaimSpend, "round">): string {
  const ledger = dirname(round);
  if (!isLedger(ledger) || !ROUND.test(basename(round)) || !statSync(round).isFile()) throw new Error("Missing wallet claim round.");
  return ledger;
}

function syncDir(folder: string) {
  const fd = openSync(folder, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/**
 * The model and effort of this round of a job. The first one has what the job was taken for. A later one has the same
 * model, whatever the seller chose since, at the most effort up to that one that its own money holds (`roundChoice`).
 */
export function claimChoice(claim: ClaimSpend, agent: PaidRoomAgent, checked: PaidModelChoice | null, needs: RoundNeeds): PaidModelChoice | null {
  const taken = takenFor(claim, agent, checked);
  return taken === null || basename(claim.round) === "0" ? taken : roundChoice(agent, taken, needs);
}

/**
 * What a job was taken for. It stands in the claim's own record: written by the wallet when it took the job, or by the
 * first round here, with what the check before the claim proved (`checked`). A claim that already ran a round without such
 * a record is from a version with one model for each agent, the one it starts with now. Null: nobody can say, so the job
 * must not run.
 */
function takenFor(claim: ClaimSpend, agent: PaidRoomAgent, checked: PaidModelChoice | null): PaidModelChoice | null {
  const ledger = claimLedger(claim), file = join(ledger, "model"), kept = recorded(ledger, agent);
  if (kept !== undefined) return kept;
  const earlier = readdirSync(ledger).some(name => ROUND.test(name) && name !== basename(claim.round));
  const choice = earlier ? startingModels[agent] : checked;
  if (choice === null) return null;
  writeFileSync(file, JSON.stringify({ agent, ...paidModelEntry(agent, choice) }), { flag: "wx", mode: 0o600, flush: true });
  syncDir(ledger);
  return choice;
}

/** What stands in the claim's record. Undefined: it has none. Null: nobody can read it. */
function recorded(ledger: string, agent: PaidRoomAgent): PaidModelChoice | null | undefined {
  const text = readOwnFile(join(ledger, "model"));
  if (text === undefined) return undefined;
  try {
    const kept = JSON.parse(text ?? "null") as { agent?: unknown } | null;
    return kept?.agent === agent ? storedChoice(agent, kept) : null;
  } catch { return null; }
}

/**
 * What the next round of a job in hand runs on, for the check before it (`takenFor`), by the claim's folder in the wallet's
 * spend record. Undefined: what the seller chose now, because no round ran yet and nothing was written down.
 */
export function heldChoice(ledger: string, agent: PaidRoomAgent): PaidModelChoice | null | undefined {
  if (!isLedger(ledger)) throw new Error("Missing wallet claim.");
  const kept = recorded(ledger, agent);
  return kept === undefined && readdirSync(ledger).some(name => ROUND.test(name)) ? startingModels[agent] : kept;
}

/**
 * The effort of a job that AgenC does itself, the same in all of its rounds, whatever the seller chose since. The wallet
 * wrote it down when it took the job, with the time it gives the job for it. A claim without a record was taken while none
 * was chosen: undefined, and the model decides. Null: nobody can say, so the job must not run.
 */
export const claimCoreEffort = (claim: Pick<ClaimSpend, "round">): PaidEffort | null | undefined => heldCoreEffort(claimLedger(claim));
/** The same by the claim's folder, for the check before its next round. */
export function heldCoreEffort(ledger: string): PaidEffort | null | undefined {
  if (!isLedger(ledger)) throw new Error("Missing wallet claim.");
  const text = readOwnFile(join(ledger, "model"));
  if (text === undefined) return undefined;
  try {
    const kept = JSON.parse(text ?? "null") as { agent?: unknown; effort?: unknown } | null;
    return kept?.agent === "core" ? PAID_EFFORTS.find(effort => effort === kept.effort) ?? null : null;
  } catch { return null; }
}

// The wallet reserves each claim round before starting this program. An absent
// or unknown receipt charges its whole reservation against the claim.
export function takeClaimReservation(claim: ClaimSpend, pay: number, executor = "claude-code", resume = false) {
  const { task, receipt } = claim;
  const dir = dirname(receipt);
  if (!isAbsolute(receipt) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task) ||
      basename(dir) !== task || basename(dirname(dir)) !== "service-usage" || !receiptName.test(basename(receipt)) ||
      cents(receipt.replace(/\.receipt$/, ".reserve")) !== pay) throw new Error("Missing wallet reservation.");
  const ledger = claimLedger(claim);
  const own = basename(claim.round);
  const admission = JSON.parse(readFileSync(join(ledger,"admission"),"utf8"));
  if (admission.executor !== executor || !Number.isSafeInteger(admission.budget) || admission.budget <= 0 ||
      cents(claim.round) !== pay) throw new Error("Invalid claim admission.");
  const durableHeld = readdirSync(ledger).filter(name => ROUND.test(name))
    .reduce((sum,name) => sum + cents(join(ledger,name)),0);
  if (durableHeld > admission.budget) throw new Error("The claim has no further allowance.");
  function replace(file: string, data: object) {
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, file);
      syncDir(dirname(file));
    } finally { rmSync(temp, { force: true }); }
  }
  // Two rounds cannot both spend the same balance. A killed owner leaves the claim closed.
  const lock = join(ledger, ".agent-active");
  writeFileSync(lock, "", { flag: "wx", mode: 0o600, flush: true });
  const close = () => { rmSync(lock); syncDir(ledger); };
  try {
    const prior = { tokens: 0, calls: 0 };
    for (const name of readdirSync(ledger).filter(name => ROUND.test(name) && name !== own)) {
      // Missing legacy counters mean unknown use. Do not replenish the claim.
      const used = JSON.parse(readFileSync(join(ledger, name + ".counts"), "utf8"));
      if (![used.tokens, used.calls].every(n => Number.isSafeInteger(n) && n >= 0))
        throw new Error("Unknown model usage.");
      prior.tokens += used.tokens;
      prior.calls += used.calls;
    }
    const usage = claim.round + ".usage";
    const counts = claim.round + ".counts";
    let previous: { tokens: number; calls: number; costUsd: number; nextOutputTokens?: number } = {tokens:0,calls:0,costUsd:0};
    if (resume) {
      const old = JSON.parse(readFileSync(usage,"utf8"));
      previous = {...JSON.parse(readFileSync(counts,"utf8")),costUsd:old.costUsd,nextOutputTokens:old.nextOutputTokens};
      if ((executor === "core" && (old.modelDispatchesAccounted !== true || old.reservedCents !== pay)) ||
          ![previous.tokens,previous.calls].every(n=>Number.isSafeInteger(n) && n>=0) ||
          !Number.isFinite(previous.costUsd) || previous.costUsd < 0 || remainingModelCents(pay, previous.costUsd) <= 0)
        throw new Error("The previous room cost is unknown or exhausted.");
    } else {
      try { writeFileSync(usage, JSON.stringify({reservedCents:pay,costUsd:0}), {flag:"wx",mode:0o600,flush:true}); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const initial = JSON.parse(readFileSync(usage,"utf8"));
        if (initial.reservedCents !== pay || initial.costUsd !== 0) throw new Error("The round already ran.");
      }
      syncDir(ledger);
      writeFileSync(receipt, JSON.stringify({ costUsd: 0 }), { flag: "wx", mode: 0o600, flush: true });
      syncDir(dir);
      writeFileSync(counts, JSON.stringify({tokens: 0, calls: 0}), {flag: "wx", mode: 0o600, flush: true});
      syncDir(ledger);
    }
    // Only prefix lengths survive a revision. No provider text or token enters the ledger.
    const reflection = {
      read(tag: string) {
        try { return JSON.parse(readFileSync(join(ledger,".reflection-" + tag),"utf8")) as number[][]; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return undefined; }
      },
      save(tag: string, offsets: number[][]) { replace(join(ledger,".reflection-" + tag),offsets); },
    };
    const meter = {tokens:prior.tokens+previous.tokens,calls:prior.calls+previous.calls,previousUsd:previous.costUsd,nextOutputTokens:previous.nextOutputTokens,reflection, record(tokens: number, calls: number) {
      replace(counts, { tokens: tokens - prior.tokens, calls: calls - prior.calls });
    } };
    return Object.assign((costUsd: number | null, accounting?: { modelDispatchesAccounted: true; nextOutputTokens?: number | undefined }) => {
      const totalUsd = costUsd === null ? null : previous.costUsd + costUsd;
      replace(usage, { reservedCents: pay, costUsd: totalUsd, ...(totalUsd !== null && accounting) });
      replace(receipt,{costUsd:totalUsd});
    }, {meter,close});
  } catch (error) { close(); throw error; }
}
