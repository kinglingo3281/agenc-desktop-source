// What a paid job runs on that AgenC does itself: the model of Settings > Providers (`paidJobModel.ts`) at the effort the
// seller chose for paid jobs (`paidCoreEffort`), and what follows from both: the longest answer and the least pay.
import { effortLevelsFor } from "../../renderer/src/effort.js";
import { modelsForProvider } from "../../renderer/src/modelCatalog.js";
import type { MarketEarningState } from "../../shared/market.js";
import { leastAnswer, reviewedModels, TICKS_PER_DOLLAR, type PaidEffort, type PaidModel } from "../../shared/paidModels.js";
import type { PaidJobModel } from "./jobRoom/jobKeysClient.js";

export interface CoreJobModel extends PaidJobModel {
  /** Always one that the model has. Left out: Core decides, as for a chat. */
  readonly effort?: PaidEffort;
  /** The most tokens the model can answer with, where the app knows it. */
  readonly output?: number;
  /** The least a job has to leave for its first call at this effort, in cents, where the app knows the model's price. */
  readonly leastCents?: number;
}

/** What Core itself puts into a job's first request, with the job's instructions, in bytes: 10 KiB measured, with the tools of a bare session. */
const CORE_BYTES = 16 * 1024;
/** Core's providers whose prices are in `paidModels.ts`, where one of them has another name. */
const PRICED: Readonly<Record<string, readonly PaidModel[]>> = { ...reviewedModels, grok: reviewedModels.xai };

/** The model by its name, also where Settings > Providers names none: Core then takes its provider's first one. */
export const coreModelName = (job: PaidJobModel): string | null => job.model ?? modelsForProvider(job.provider)[0]?.model ?? null;

/** AgenC's own paid jobs as Settings shows them, with the least that the room's check tells the wallet for them. */
export function coreJobSetting(job: PaidJobModel, effort: PaidEffort | null | undefined): NonNullable<NonNullable<MarketEarningState["paidAgent"]>["core"]> {
  const { leastCents } = coreJobModel(job, effort ?? undefined);
  return { provider: job.provider, model: coreModelName(job), ...(effort !== undefined && { effort }), ...(leastCents !== undefined && { leastCents }) };
}

/**
 * The model can change after the effort was chosen. One that does not have this effort runs at its own, which is what
 * Settings shows for it then.
 *
 * `cents`: what a job in hand has left. The wallet takes a job only when its first round holds the chosen effort. A round
 * for the buyer's changes has a fifth of the pay, so it is done at the most effort up to that one that its money holds.
 */
export function coreJobModel(job: PaidJobModel, chosen: PaidEffort | undefined, cents: number | null = null): CoreJobModel {
  const model = coreModelName(job), row = modelsForProvider(job.provider).find(entry => entry.model === model);
  const output = row?.maxOutputTokensUpperLimit ?? row?.maxOutputTokens;
  const known = { ...job, ...(output !== undefined && { output }) };
  const efforts = effortLevelsFor(model, job.provider).map(level => level.value as PaidEffort);
  if (chosen === undefined || !efforts.includes(chosen)) return known;
  const priced = PRICED[job.provider]?.find(one => one.id === model);
  if (priced === undefined) return { ...known, model, effort: chosen };
  const least = (effort: PaidEffort): number =>
    Math.ceil((CORE_BYTES * Math.max(priced.rates.input, priced.rates.write) + leastAnswer({ model: priced, effort }) * priced.rates.output) / (TICKS_PER_DOLLAR / 100));
  const upTo = efforts.slice(0, efforts.indexOf(chosen) + 1);
  const effort = cents === null ? chosen : upTo.filter(one => least(one) <= cents).at(-1) ?? upTo[0]!;
  return { ...known, model, effort, leastCents: least(effort) };
}
