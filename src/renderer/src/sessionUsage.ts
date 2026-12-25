/** Session snapshots are cumulative. Model-call events and transcript turns are not. */
import type { TranscriptSnapshot, UiTurnEvent, UsageInfo } from "../../shared/types.js";
import type { TurnMark } from "./turnMarks.js";

export interface ModelUsage {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly turns: number;
}

export interface SessionSpend extends UsageInfo {
  readonly turns: number;
  readonly turnsKnown: boolean;
  readonly totalsKnown: boolean;
  readonly modelUsage: readonly ModelUsage[];
  readonly unattributedTokens: number;
}

export interface LiveContextMeasurement {
  readonly estimated?: true;
  readonly promptTokens: number;
  readonly totalTokens: number;
  readonly provider?: string;
  readonly model?: string;
  readonly turnId?: string;
  readonly eventId?: string;
  readonly sequence?: number;
  readonly cachedInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
}

/** Anthropic reports cache reads/writes separately; other inputs include them. */
export function measuredContextTokens(measurement: LiveContextMeasurement): number {
  const cacheIsAdditive = measurement.provider === "anthropic";
  return measurement.totalTokens + (cacheIsAdditive
    ? (measurement.cachedInputTokens ?? 0) + (measurement.cacheCreationInputTokens ?? 0) : 0);
}

export function matchContextMeasurement(
  measurement: LiveContextMeasurement | undefined,
  provider: string,
  model: string,
): LiveContextMeasurement | undefined {
  return measurement?.provider === provider && measurement.model === model
    ? measurement
    : undefined;
}

interface AccountedTurn {
  readonly completed: boolean;
  readonly usage?: UsageInfo;
  /** Only durable event identities can be safely accumulated. */
  readonly calls: Readonly<Record<string, ModelUsage>>;
  readonly sequence?: number;
}

export interface SessionUsageAccounting {
  readonly cumulative?: UsageInfo;
  /** Earlier connection evidence is a lower bound if runtime counters restarted. */
  readonly previousCumulative?: UsageInfo;
  readonly counterScopeUncertain?: boolean;
  readonly turns: Readonly<Record<string, AccountedTurn>>;
  readonly activeOperationId?: string;
  readonly baseline?: UsageInfo;
  readonly observationsComplete?: boolean;
  readonly latestTurnId?: string;
  readonly historyKnown: boolean;
}

export function createSessionUsage(): SessionUsageAccounting {
  return { turns: {}, historyKnown: false };
}

const ZERO: UsageInfo = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };

function validNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Core discounts calls at dispatch. A turn cannot cost more than its peak budget. */
export function deepSeekTurnEstimate(
  billed: number | undefined, prior: number | undefined, peak: number,
): number | undefined {
  if (!validNumber(billed) || !validNumber(prior) || billed < prior) return undefined;
  const delta = billed - prior;
  // The ledger uses whole nanodollars. Allow for subtraction in floating point.
  return delta <= peak + 1e-9 ? Math.min(delta, peak) : undefined;
}

function validUsage(usage: UsageInfo): boolean {
  return [usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.costUsd]
    .every(validNumber);
}

function dominates(next: UsageInfo, previous: UsageInfo): boolean {
  return next.inputTokens >= previous.inputTokens &&
    next.outputTokens >= previous.outputTokens &&
    next.totalTokens >= previous.totalTokens;
}

function historyUsage(state: SessionUsageAccounting): UsageInfo {
  return Object.values(state.turns).filter((turn) => turn.completed).reduce((sum, turn) => {
    const evidence: UsageInfo = turn.usage ?? Object.values(turn.calls).reduce((callSum, call) => ({
      inputTokens: callSum.inputTokens + call.inputTokens,
      outputTokens: callSum.outputTokens + call.outputTokens,
      totalTokens: callSum.totalTokens + call.totalTokens,
      costUsd: 0,
    }), ZERO);
    return {
      inputTokens: sum.inputTokens + evidence.inputTokens,
      outputTokens: sum.outputTokens + evidence.outputTokens,
      totalTokens: sum.totalTokens + evidence.totalTokens,
      costUsd: sum.costUsd + evidence.costUsd,
      ...(sum.costEstimated === true || evidence.costEstimated === true ? { costEstimated: true } : {}),
    };
  }, ZERO);
}

/** Conflicting counter scopes prove a lower bound, never an additive total. */
function usageFloor(...sources: readonly (UsageInfo | undefined)[]): UsageInfo {
  const values = sources.filter((value): value is UsageInfo => value !== undefined);
  const inputTokens = Math.max(0, ...values.map((value) => value.inputTokens));
  const outputTokens = Math.max(0, ...values.map((value) => value.outputTokens));
  return {
    inputTokens,
    outputTokens,
    totalTokens: Math.max(inputTokens + outputTokens, ...values.map((value) => value.totalTokens)),
    costUsd: 0,
    costKnown: false,
  };
}

export interface SessionUsageOptions {
  /** With the chat look on (AGENC_DESKTOP_TIMELINE=1): a whole-session snapshot ends a reconnect's doubt. */
  readonly trustWholeSession?: boolean;
}

function sameBudget(a: UsageInfo, b: UsageInfo): boolean {
  return a.inputTokens === b.inputTokens && a.outputTokens === b.outputTokens &&
    a.totalTokens === b.totalTokens && Math.abs(a.costUsd - b.costUsd) < 1e-9;
}

/** Switching the context model can remove the ledger from an otherwise identical snapshot. */
function withNativePrice(state: SessionUsageAccounting, usage: UsageInfo): UsageInfo {
  if (!usage.costKnown || (usage.planCalls ?? 0) > 0 || usage.deepSeekBilledEstimateUsd !== undefined) return usage;
  const prior = state.cumulative;
  if (prior?.costKnown && prior.turnCount === usage.turnCount && (prior.planCalls ?? 0) === 0 && sameBudget(usage, prior)) {
    const estimate = deepSeekTurnEstimate(prior.deepSeekBilledEstimateUsd, 0, usage.costUsd);
    if (estimate !== undefined) return { ...usage, deepSeekNative: true, deepSeekBilledEstimateUsd: estimate };
  }
  // After reopening, only a complete set of matching turns can restore a session price.
  const turns = Object.values(state.turns).filter(turn => turn.completed);
  if (!turns.length || !turns.every(turn => turn.usage?.costKnown && turn.usage.deepSeekNative) ||
      !sameBudget(usage, historyUsage(state))) return usage;
  let billed = 0;
  for (const turn of turns) {
    const estimate = turn.usage?.deepSeekBilledEstimateUsd;
    if (estimate === undefined) return { ...usage, deepSeekNative: true };
    billed += estimate;
  }
  return { ...usage, deepSeekNative: true, deepSeekBilledEstimateUsd: Math.min(billed, usage.costUsd) };
}

export function acceptSessionUsage(
  state: SessionUsageAccounting,
  usage: UsageInfo,
  options: SessionUsageOptions = {},
): SessionUsageAccounting {
  // An older async hydration may arrive after a newer terminal snapshot.
  if (!validUsage(usage) || (state.cumulative !== undefined && !dominates(usage, state.cumulative))) {
    return state;
  }
  // Core says a snapshot's cost is known only when its counters cover the
  // whole session. Resumed sessions said "unknown" until agenc-core #3607;
  // since, a session resumed after a daemon restart reports its whole totals.
  // Such a snapshot ends the doubt a reconnect raised, once it also covers
  // every earlier count and every finished turn.
  const wholeSession = options.trustWholeSession === true && usage.costKnown === true && dominates(usage, historyUsage(state)) &&
    (state.previousCumulative === undefined || dominates(usage, state.previousCumulative));
  const counterScopeUncertain = !wholeSession && (state.counterScopeUncertain === true ||
    (state.activeOperationId === undefined && !dominates(usage, historyUsage(state))));
  if (!counterScopeUncertain) usage = withNativePrice(state, usage);
  if (JSON.stringify(usage) === JSON.stringify(state.cumulative) &&
    counterScopeUncertain === (state.counterScopeUncertain === true)) return state;
  const { previousCumulative: _earlier, ...rest } = state;
  return {
    ...(wholeSession ? rest : state),
    cumulative: usage,
    counterScopeUncertain,
  };
}

export function beginSessionUsageTurn(
  state: SessionUsageAccounting,
  operationId: string,
): SessionUsageAccounting {
  const { baseline: _baseline, ...rest } = state;
  return {
    ...rest,
    activeOperationId: operationId,
    observationsComplete: true,
    ...(state.cumulative !== undefined ? { baseline: state.cumulative } : {}),
  };
}

export function invalidateSessionUsageObservation(
  state: SessionUsageAccounting,
  resetCounters = false,
): SessionUsageAccounting {
  const { baseline: _baseline, ...rest } = state;
  if (resetCounters) {
    const { cumulative: _cumulative, ...withoutCounter } = rest;
    return {
      ...withoutCounter,
      previousCumulative: usageFloor(state.previousCumulative, state.cumulative, historyUsage(state)),
      counterScopeUncertain: true,
      observationsComplete: false,
    };
  }
  return { ...rest, observationsComplete: false };
}

export function observeSessionUsageCall(
  state: SessionUsageAccounting,
  turnId: string | undefined,
  event: Extract<UiTurnEvent, { type: "context_usage" }>,
): SessionUsageAccounting {
  const eventKey = event.eventId ?? (event.sequence !== undefined && event.runId !== undefined
    ? `${event.runId}:${event.sequence}` : undefined);
  const completionTokens = event.completionTokens ?? event.totalTokens - event.promptTokens;
  if (turnId === undefined || eventKey === undefined ||
    ![event.promptTokens, completionTokens, event.totalTokens].every(validNumber)) {
    return { ...state, observationsComplete: false };
  }
  const turn = state.turns[turnId] ?? { completed: false, calls: {} };
  if (turn.completed || turn.calls[eventKey] !== undefined) return state;
  return {
    ...state,
    turns: {
      ...state.turns,
      [turnId]: {
        ...turn,
        calls: {
          ...turn.calls,
          [eventKey]: {
            provider: event.provider || "unknown",
            model: event.model || "unknown",
            inputTokens: event.promptTokens,
            outputTokens: completionTokens,
            totalTokens: event.totalTokens,
            turns: 1,
          },
        },
      },
    },
  };
}

export function finishSessionUsageTurn(
  state: SessionUsageAccounting,
  turnId: string,
  operationId: string | undefined,
  cumulative: UsageInfo | undefined,
  sequence?: number,
  options: SessionUsageOptions = {},
): SessionUsageAccounting {
  const next = cumulative === undefined ? state : acceptSessionUsage(state, cumulative, options);
  const matchesActive = operationId !== undefined && operationId === state.activeOperationId;
  if (state.turns[turnId]?.completed && !matchesActive) return next;
  const baseline = operationId !== undefined && operationId === state.activeOperationId
    ? state.baseline : undefined;
  const pending = state.turns[turnId];
  const calls = { ...(operationId !== undefined ? state.turns[operationId]?.calls : {}), ...pending?.calls };
  const observed = Object.values(calls);
  const completeObservation = operationId !== undefined && operationId === state.activeOperationId &&
    state.observationsComplete === true && observed.length > 0;
  const delta = baseline !== undefined && cumulative !== undefined &&
    validUsage(cumulative) && dominates(cumulative, baseline)
    ? {
        inputTokens: cumulative.inputTokens - baseline.inputTokens,
        outputTokens: cumulative.outputTokens - baseline.outputTokens,
        totalTokens: cumulative.totalTokens - baseline.totalTokens,
        costUsd: cumulative.costKnown === true && baseline.costKnown === true && cumulative.costUsd >= baseline.costUsd
          ? cumulative.costUsd - baseline.costUsd : 0,
        ...(cumulative.costEstimated === true || baseline.costEstimated === true ? { costEstimated: true } : {}),
        costKnown: cumulative.costKnown === true && baseline.costKnown === true && cumulative.costUsd >= baseline.costUsd,
      }
    : undefined;
  const observedUsage = {
    inputTokens: observed.reduce((sum, call) => sum + call.inputTokens, 0),
    outputTokens: observed.reduce((sum, call) => sum + call.outputTokens, 0),
    totalTokens: observed.reduce((sum, call) => sum + call.totalTokens, 0),
  };
  // An idle session may have advanced elsewhere since our last snapshot.
  // Complete call observations identify this turn even when that baseline is stale.
  const observedMatchesDelta = delta !== undefined &&
    delta.inputTokens === observedUsage.inputTokens && delta.outputTokens === observedUsage.outputTokens &&
    delta.totalTokens === observedUsage.totalTokens;
  // A first turn may finish before any baseline snapshot was fetched. Its
  // trusted cumulative cost belongs to that turn only when the complete call
  // evidence covers every counter and no earlier turn or resumed scope exists.
  const wholeSessionCostKnown = baseline === undefined && completeObservation &&
    cumulative !== undefined && validUsage(cumulative) && cumulative.costKnown === true &&
    next.counterScopeUncertain !== true && state.previousCumulative === undefined &&
    cumulative.inputTokens === observedUsage.inputTokens &&
    cumulative.outputTokens === observedUsage.outputTokens &&
    cumulative.totalTokens === observedUsage.totalTokens &&
    !Object.entries(state.turns).some(([id, turn]) => turn.completed && id !== turnId && id !== operationId);
  const observedCostKnown = (observedMatchesDelta && delta.costKnown) || wholeSessionCostKnown;
  const calculatedUsage = completeObservation ? {
    ...observedUsage,
    costUsd: observedMatchesDelta && delta.costKnown ? delta.costUsd :
      wholeSessionCostKnown ? cumulative.costUsd : 0,
    costKnown: observedCostKnown,
    ...(cumulative?.costEstimated === true ? { costEstimated: true } : {}),
  } : delta;
  // Hydration may already have reconstructed this terminal turn. Preserve its
  // durable tokens while adding a cost only when the calculated delta agrees.
  const calculatedMatchesHistory = pending?.usage !== undefined && calculatedUsage !== undefined &&
    pending.usage.inputTokens === calculatedUsage.inputTokens &&
    pending.usage.outputTokens === calculatedUsage.outputTokens &&
    pending.usage.totalTokens === calculatedUsage.totalTokens;
  const usage = pending?.completed && pending.usage !== undefined ? {
    ...pending.usage,
    ...(calculatedMatchesHistory && calculatedUsage.costKnown === true
      ? { costUsd: calculatedUsage.costUsd, costKnown: true, costEstimated: calculatedUsage.costEstimated === true } : {}),
  } : calculatedUsage;
  const prior = wholeSessionCostKnown || (baseline?.totalTokens === 0 && baseline.costUsd === 0)
    ? 0 : baseline?.deepSeekBilledEstimateUsd;
  const native = observed.every(call => call.provider === "deepseek") &&
    (completeObservation || cumulative?.deepSeekNative || cumulative?.deepSeekBilledEstimateUsd !== undefined);
  const pricedNative = native && calculatedUsage?.costKnown === true && (!pending?.completed || calculatedMatchesHistory);
  const billed = pricedNative
    ? deepSeekTurnEstimate(cumulative?.deepSeekBilledEstimateUsd, prior, calculatedUsage.costUsd) : undefined;
  const turns = { ...next.turns };
  if (operationId !== undefined && operationId !== turnId) delete turns[operationId];
  turns[turnId] = {
    ...pending,
    completed: true,
    calls,
    ...(sequence !== undefined ? { sequence } : {}),
    ...(usage !== undefined ? { usage: {
      ...usage,
      ...(pricedNative ? { deepSeekNative: true } : {}),
      ...(billed !== undefined ? { deepSeekBilledEstimateUsd: billed } : {}),
    } } : {}),
  };
  if (!matchesActive) return { ...next, turns, latestTurnId: turnId };
  const { baseline: _baseline, activeOperationId: _operation, ...rest } = next;
  return { ...rest, turns, latestTurnId: turnId };
}

export function hydrateSessionUsage(
  state: SessionUsageAccounting,
  snapshot: TranscriptSnapshot,
  marks: readonly TurnMark[] = [],
): SessionUsageAccounting {
  if (snapshot.turnResults === undefined) return state;
  const saved = new Map(marks.map(mark => [mark.turnId, mark.usage]));
  const reports = new Map(snapshot.timelineTurns?.map(turn => [turn.turnId, turn.usage]));
  const turns = { ...state.turns };
  let latestTurnId = state.latestTurnId;
  let latestSequence = latestTurnId === undefined ? -1 :
    (snapshot.turnResults.find((row) => row.turnId === latestTurnId)?.committedSequence ?? turns[latestTurnId]?.sequence ?? Infinity);
  for (const row of snapshot.turnResults) {
    const previous = turns[row.turnId];
    const hasTokens = [row.inputTokens, row.outputTokens, row.totalTokens].every(validNumber);
    const local = saved.get(row.turnId);
    const report = reports.get(row.turnId);
    const candidate = previous?.usage ?? (local?.deepSeekNative && local.costKnown && validUsage(local) ? local : undefined);
    const conflicts = candidate?.deepSeekNative && report && ((report.planCalls ?? 0) > 0 ||
      (report.input !== undefined && report.input !== row.inputTokens) ||
      (report.output !== undefined && report.output !== row.outputTokens) ||
      (report.costUsd !== undefined && Math.abs(report.costUsd - candidate.costUsd) >= 1e-9));
    const previousUsage = conflicts ? undefined : candidate;
    const billed = previousUsage?.deepSeekNative ? deepSeekTurnEstimate(
      report?.billedEstimateUsd ?? previousUsage.deepSeekBilledEstimateUsd, 0, previousUsage.costUsd,
    ) : undefined;
    const matches = previousUsage !== undefined && previousUsage.inputTokens === row.inputTokens &&
      previousUsage.outputTokens === row.outputTokens && previousUsage.totalTokens === row.totalTokens;
    const usage: UsageInfo | undefined = hasTokens
      ? {
          inputTokens: row.inputTokens!,
          outputTokens: row.outputTokens!,
          totalTokens: row.totalTokens!,
          costUsd: matches ? previousUsage.costUsd : 0,
          costKnown: matches && previousUsage.costKnown === true,
          ...(matches && previousUsage.deepSeekNative ? { deepSeekNative: true } : {}),
          ...(matches && billed !== undefined ? { deepSeekBilledEstimateUsd: billed } : {}),
          ...(matches && previousUsage.costEstimated === true ? { costEstimated: true } : {}),
        }
      : previous?.usage;
    turns[row.turnId] = {
      ...previous,
      completed: true,
      calls: previous?.calls ?? {},
      sequence: row.committedSequence,
      ...(usage !== undefined ? { usage } : {}),
    };
    if (row.committedSequence > latestSequence || row.turnId === latestTurnId) {
      latestSequence = row.committedSequence;
      latestTurnId = row.turnId;
    }
  }
  const next = { ...state, turns, historyKnown: true };
  return { ...next,
    ...(next.cumulative && !next.counterScopeUncertain ? { cumulative: withNativePrice(next, next.cumulative) } : {}),
    counterScopeUncertain: state.counterScopeUncertain === true ||
      (state.activeOperationId === undefined && state.cumulative !== undefined && !dominates(state.cumulative, historyUsage(next))),
    ...(latestTurnId !== undefined ? { latestTurnId } : {}) };
}

export function lastSessionTurnUsage(state: SessionUsageAccounting): UsageInfo | undefined {
  return state.latestTurnId === undefined ? undefined : state.turns[state.latestTurnId]?.usage;
}

export function lastSessionTurnModels(state: SessionUsageAccounting): readonly ModelUsage[] {
  const latest = state.latestTurnId === undefined ? undefined : state.turns[state.latestTurnId];
  return Object.values(latest?.calls ?? {}).filter((call) => call.provider !== "unknown" && call.model !== "unknown");
}

export function sessionSpendFromUsage(state: SessionUsageAccounting): SessionSpend {
  const completed = Object.values(state.turns).filter((turn) => turn.completed);
  const historyTotals = historyUsage(state);
  const cumulativeCoversHistory = state.cumulative !== undefined && dominates(state.cumulative, historyTotals);
  const totalsKnown = cumulativeCoversHistory && state.counterScopeUncertain !== true;
  const totals = totalsKnown && state.cumulative !== undefined ? withNativePrice(state, state.cumulative) :
    usageFloor(state.cumulative, state.previousCumulative, historyTotals);
  const modelUsage = new Map<string, ModelUsage>();
  for (const turn of completed) {
    const calls = Object.values(turn.calls);
    // History's model field describes only its last call. It cannot attribute a turn.
    const rows = calls;
    const inTurn = new Set<string>();
    for (const row of rows) {
      if (row.provider === "unknown" || row.model === "unknown") continue;
      const key = JSON.stringify([row.provider, row.model]);
      const previous = modelUsage.get(key);
      modelUsage.set(key, {
        ...row,
        inputTokens: (previous?.inputTokens ?? 0) + row.inputTokens,
        outputTokens: (previous?.outputTokens ?? 0) + row.outputTokens,
        totalTokens: (previous?.totalTokens ?? 0) + row.totalTokens,
        turns: (previous?.turns ?? 0) + (inTurn.has(key) ? 0 : 1),
      });
      inTurn.add(key);
    }
  }
  let rows = [...modelUsage.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  const attributed = rows.reduce((sum, row) => sum + row.totalTokens, 0);
  // Conflicting/partial runtime history cannot justify fabricated allocation.
  if (attributed > totals.totalTokens) rows = [];
  return {
    ...totals,
    costKnown: totalsKnown && state.cumulative?.costKnown === true,
    ...(state.cumulative?.costEstimated === true ? { costEstimated: true } : {}),
    totalsKnown,
    turns: completed.length,
    turnsKnown: state.historyKnown,
    modelUsage: rows,
    unattributedTokens: totals.totalTokens - (rows.length === 0 ? 0 : attributed),
  };
}
