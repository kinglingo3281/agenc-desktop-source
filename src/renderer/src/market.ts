/**
 * The renderer's view of the wallet: one hook for the Market panel (everything
 * on screen) and one for the app shell (just the requests waiting for a yes).
 *
 * Nothing here holds a key or builds a transaction. Every call goes to the
 * main process, which asks the wallet service as the wallet's owner.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { MARKET_EARNING_SETTINGS_EVENT, type MarketHostState, type MarketNetwork, type MarketOfferAsk, type MarketOfferOutcome } from "../../shared/market.js";
import { timelineEnabled } from "./timeline.js";
import { formatUsd } from "../../vendor/agenc-wallet/format.js";
import type { MethodParams, MethodResult, WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import type {
  ActivityView,
  AgentView,
  ApprovalView,
  JobResult,
  JobView,
  Money,
  OfferView,
  WalletOverview,
  WorkerQuote,
} from "../../vendor/agenc-wallet/types.js";
import { approvalFromMain, APPROVAL_REQUIRED, fundingApprovalText, STILL_SAVING, receiptAmount, usdcUnits, type MarketEarnsNotBack } from "../../shared/market.js";
import { listAllJobs } from "../../shared/marketJobs.js";
import { approvalResult, chatsForLiveCards, noteChatCardOutcome, noteMarketAnswer, replaceWorkRecord } from "./components/market/chatCardRecords.js";
import { BACKOFF_MAX_MS, READ_GAP_MS, rereadMs } from "./components/market/readPace.js";
import { verifyFileBytes } from "./components/market/readDeliveryPart.js";
import { dismissedWork, keepWorkCards, withWorkOutcomes, workNeedsAnswer, workSlot, type WorkCard } from "./components/market/workQuoteExpiry.js";
import { keepUsdc } from "./components/market/lastUsdc.js";
import { keptMarketPlace } from "./components/market/openJobsMemory.js";
import { isWindowVisible, onWindowShown, onWindowVisibility } from "./windowVisibility.js";
import { watchMarketScreen } from "./marketPresence.js";
import { createReadGate, decisionWatched, PERSON_READ_GAP_MS, shownReadDue } from "./readGate.js";

/** How often the open panel reads its figures again while reads succeed. */
export const PANEL_READ_MS = 20_000;
/** A long panel interval still checks the visible job lists once a minute while reads succeed. */
const JOBS_READ_MS = 60_000;
type JobLists = JobView["role"] | "both";

/** The panel's read pace in ms: the server's ask (kept to its safe range by the main process), else 20 s. */
export function panelReadMs(host: Pick<MarketHostState, "refreshSeconds">): number {
  const asked = host.refreshSeconds?.marketPanel;
  return typeof asked === "number" && Number.isFinite(asked) && asked >= PANEL_READ_MS / 1000 ? asked * 1000 : PANEL_READ_MS;
}

export class MarketError extends Error {
  readonly code: string;
  /**
   * True when the wallet's own sentence named an amount in SOL and that part
   * was left out (`marketMessage`): what is shown then says less than the
   * wallet did, and a screen that knows the amount in dollars says it instead.
   */
  readonly cut: boolean;
  /** Whether the wallet said the same request may work later; undefined when it did not say. */
  readonly retryable: boolean | undefined;
  /** The wallet's own sentence when the panel shows a plainer one in its place: for Details. */
  readonly detail: string | null;
  constructor(code: string, message: string, cut = false, more: { retryable?: boolean; detail?: string | null } = {}) {
    super(message);
    this.name = "MarketError";
    this.code = code;
    this.cut = cut;
    this.retryable = more.retryable;
    this.detail = more.detail ?? null;
  }
}

/** The wallet will not sign until the marketplace is on the revision it signs for, and that is coming. */
export const MARKET_UPDATING = "The marketplace is updating. Try again soon.";
/** The marketplace moved past the revision this build's wallet signs for: only an update helps. */
export const MARKET_NEEDS_UPDATE = "This version of AgenC no longer works with the marketplace. Update AgenC to keep using it.";
/** The wallet could not read which revision the marketplace is on, so it sent nothing. */
export const MARKET_UNREACHABLE = "Market could not reach the marketplace right now. Try again in a moment.";

/**
 * What the panel says for the wallet's revision gate, or null for any other
 * failure. Before it signs anything for the marketplace, the wallet reads the
 * revision the marketplace is on and refuses unless it is the one it signs
 * for: NOT_AVAILABLE, saying whether waiting helps (`retryable`), or a
 * retryable NETWORK when it could not read it. Its own sentences name program
 * revisions and signing, which stay behind Details.
 */
export function revisionGateText(error: { readonly code: string; readonly retryable?: boolean }): string | null {
  if (typeof error.retryable !== "boolean") return null;
  if (error.code === "NOT_AVAILABLE") return error.retryable ? MARKET_UPDATING : MARKET_NEEDS_UPDATE;
  if (error.code === "NETWORK" && error.retryable) return MARKET_UNREACHABLE;
  return null;
}

/** One request to the wallet, as its owner. Rejects with a sentence to show. */
export async function marketCall<M extends WalletMethod>(
  method: M,
  params: MethodParams<M>,
): Promise<MethodResult<M>> {
  if (method === "work.decide") feed?.answerWork((params as MethodParams<"work.decide">).id);
  const answer = await window.agenc.marketCall(method, params);
  if (!answer.ok) {
    const { code, retryable } = answer.error;
    // Delivery verification also returns a retryable NOT_AVAILABLE. Keep its recovery advice.
    const verifying = code === "NOT_AVAILABLE" && retryable &&
      /^The (?:entry or its files|current delivery) could not be verified\./.test(answer.error.message);
    const gate = verifying ? null : revisionGateText(answer.error);
    if (gate !== null) throw new MarketError(code, gate, false, { retryable, detail: answer.error.message });
    // Keep an exact shortfall when a worker's balance changes after the quote.
    const message = method === "jobs.confirmReview" && code === "NOT_ENOUGH_MONEY" && "review" in params && params.review.action === "dispute"
      ? answer.error.message : marketMessage(answer.error.message, "Market could not complete this request.");
    throw new MarketError(code, message, message !== answer.error.message, retryable === undefined ? {} : { retryable });
  }
  if (method === "overview") keepUsdc(answer.result as WalletOverview);
  return answer.result as MethodResult<M>;
}

const OFF: MarketHostState = {
  status: "off",
  network: "mainnet",
  message: null,
  practiceAvailable: false,
  agentId: null,
};

/** Older wallets report only offline. Keep the same safety checks for both cases. */
export function balancesBusy(overview: WalletOverview): boolean {
  return overview.offline && "rpcBusy" in overview && overview.rpcBusy === true;
}

export interface MarketData {
  readonly inbox?: readonly import("../../vendor/agenc-wallet/business.js").JobAction[];
  readonly recovery?: import("../../vendor/agenc-wallet/business.js").RecoveryView | null;
  readonly workerSetup?: readonly import("../../shared/market.js").WorkerSetupCard[];
  readonly overview: WalletOverview;
  /** Show the overview a transfer already read, without requesting another panel refresh. */
  readonly applyOverview?: (overview: WalletOverview) => void;
  readonly approvals: readonly ApprovalView[];
  /** This wallet's live and lapsed work cards. */
  readonly workAsks?: readonly WorkCard[];
  /** Changes to services that chats' agents asked for, waiting for a yes (`market_offer`). */
  readonly offerAsks?: readonly MarketOfferAsk[];
  /** Agents whose Earns could not come back on after Market started again, waiting for the person (0.1.22 H2). */
  readonly earnsNotBack?: readonly EarnsNotBackRow[];
  readonly buying: readonly JobView[];
  readonly working: readonly JobView[];
  /** All cards wait for a usable pair of lists on mount, wake or read failure. */
  readonly jobsStale?: boolean;
  /** Wallet job ids changed since the last successful read of both lists began. */
  readonly staleJobIds?: ReadonlySet<string>;
  /** An open row disagrees with its details. The panel can recheck just this list. */
  readonly recheckJobs?: (role: JobView["role"]) => void;
  readonly activity: readonly ActivityView[];
}

/** One agent whose Earns did not come back on (`MarketEarnsNotBack`), with what its row and its Off need. */
export interface EarnsNotBackRow extends MarketEarnsNotBack {
  readonly name: string;
  readonly minPayCents: number;
}

/**
 * The agents whose Earns the wallet would not switch back on after a stop, as
 * the main process keeps them, for the agents the wallet shows now: one that
 * is on again, retired or gone asks nothing. Never throws.
 */
export async function readEarnsNotBack(agents: readonly AgentView[]): Promise<readonly EarnsNotBackRow[]> {
  if (typeof window.agenc.marketEarnsNotBack !== "function") return [];
  let kept: readonly MarketEarnsNotBack[];
  try {
    kept = await window.agenc.marketEarnsNotBack();
  } catch {
    return [];
  }
  if (!Array.isArray(kept)) return [];
  return kept.flatMap((entry) => {
    const agent = agents.find((candidate) => candidate.id === entry.agentId);
    return agent === undefined || agent.earn.enabled || agent.earn.retired === true ? []
      : [{ ...entry, name: agent.name, minPayCents: agent.earn.minPayCents }];
  });
}

export interface MarketPanelState {
  readonly host: MarketHostState;
  /** Null until the first owner overview is available. */
  readonly data: MarketData | null;
  /** Why the last read failed, when it did. */
  readonly loadError: string | null;
  readonly refresh: () => void;
  readonly setNetwork: (network: MarketNetwork) => Promise<void>;
  readonly retry: () => Promise<void>;
}

/**
 * Changes to services that chats' agents asked for and that wait for the
 * person's yes. They are kept by the main process, not the wallet.
 */
export async function readOfferAsks(): Promise<readonly MarketOfferAsk[]> {
  if (typeof window.agenc.marketOfferAsks !== "function") return [];
  try {
    return await window.agenc.marketOfferAsks();
  } catch {
    return [];
  }
}

/**
 * The person's answer to a service change an agent asked for. A yes makes the change; a refusal is said on the card.
 * "under-way": Market is still working on the change (a listing's check takes minutes); the card keeps saying so and
 * learns how it ended (`readOfferOutcome`).
 */
export async function decideOfferAsk(askId: string, approve: boolean, quoteId?: string): Promise<void | "under-way"> {
  const answer = await window.agenc.marketDecideOfferAsk(askId, approve, quoteId);
  if (!answer.ok) {
    throw new MarketError(answer.stillSaving === true ? STILL_SAVING : "REFUSED", marketMessage(answer.message, "Market could not complete this request."));
  }
  return answer.underWay === true ? "under-way" : undefined;
}

/** What became of a request that left the queue, in its own words, or null when nothing is kept. */
export async function readOfferOutcome(askId: string): Promise<MarketOfferOutcome | null> {
  try {
    return (await window.agenc.marketOfferOutcome?.(askId)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Restart Market's service, to end the wait on a change it never answered
 * (`STILL_SAVING`). The main process refuses while an agent is doing a paid
 * job, or when Market cannot say whether one is, with a sentence to show.
 */
export async function restartWallet(): Promise<void> {
  const answer = await window.agenc.marketRestartWallet();
  if (!answer.ok) throw new MarketError("NOT_RESTARTED", answer.message);
}

export async function readApprovalQueue(): Promise<{ approvals: ApprovalView[] }> {
  const approvals: ApprovalView[] = [];
  let after: string | undefined;
  do {
    const page = await marketCall("approvals.page", after ? { after } : {}).catch(error => {
      // Older services still support read-only Market while spending is gated.
      if (!after && error instanceof MarketError && error.code === "BAD_REQUEST") return null;
      throw error;
    });
    if (!page) return marketCall("approvals.list", {});
    for (let start = 0; start < page.entries.length; start += 4) {
      const quotes = await Promise.all(page.entries.slice(start, start + 4).map(({ id }) =>
        marketCall("approvals.get", { approvalId: id })));
      approvals.push(...quotes.filter(reply => reply.status === "pending").map(reply => reply.approval));
    }
    after = page.next ?? undefined;
  } while (after);
  return { approvals };
}

type MarketApproval = ApprovalView & { readonly keepsServiceMoney?: true };

function approvalsWithServiceMoney(approvals: readonly ApprovalView[], agents: readonly AgentView[]): MarketApproval[] {
  const reserving = new Set(agents.filter(agent => agent.earn?.enabled && agent.earn.offers?.some(offer =>
    offer.listed && offer.status === "live")).map(agent => agent.id));
  return approvals.map(approval => reserving.has(approval.agentId) && approvalFromMain(approval)
    ? { ...approval, keepsServiceMoney: true } : approval);
}

export function servicePaymentNote(approval: MarketApproval): string | null {
  return approval.keepsServiceMoney
    ? `Paid from your main balance. ${approval.agentName}'s service needs money set aside for its next job.` : null;
}

function legacyBusiness(error: unknown): undefined {
  if (error instanceof MarketError && ["BAD_REQUEST","NOT_ALLOWED","UNSUPPORTED"].includes(error.code)) return undefined;
  throw error;
}

/** Standalone warm-up only. The running shell already has a shared reader. */
async function readAll(): Promise<MarketData> {
  const [overview, approvals, buying, working, activity] = await Promise.all([
    marketCall("overview", {}),
    readApprovalQueue(),
    listJobs("buying"),
    listJobs("working"),
    marketCall("activity.list", { limit: 30 }),
  ]);
  const [inbox, recovery, workerSetup] = overview.businessVersion === 1 ? await Promise.all([
    businessCall("jobs.inbox", {}).catch(legacyBusiness),
    businessCall("business.status", {}).catch(legacyBusiness),
    businessCall("work.setupPending", {}).catch(legacyBusiness),
  ]) : [];
  // Read last, once the wallet answered: never older than the figures around them (0.1.19 D2).
  const offerAsks = await readOfferAsks();
  const earnsNotBack = await readEarnsNotBack(overview.agents ?? []);
  return {
    ...(inbox && {inbox: inbox.actions}), ...(recovery !== undefined && {recovery}), ...(workerSetup && {workerSetup}),
    overview,
    approvals: approvals.approvals,
    offerAsks,
    earnsNotBack,
    buying: buying.jobs,
    working: working.jobs,
    activity: activity.activity,
  };
}

/**
 * What the panel showed last, kept while the app runs: opening Market again
 * shows it at once and reads it again behind it, instead of starting from
 * nothing every time (product decision, 2026-11-18: "every time I click Market I see
 * loading"). Figures are kept with the network they belong to.
 */
let shownHost: MarketHostState | null = null;
const unread: Pick<MarketPanelState, "data" | "loadError"> = { data: null, loadError: null };
let shownRead = unread;

export function resting(): boolean {
  return !isWindowVisible() || (shownHost?.backgroundPolling === false && !document.hasFocus());
}

/** A new row can arrive under cover. Park its detail requests until it can be seen. */
export function whenMarketShown(read: () => void): () => void {
  if (!resting()) {
    read();
    return () => {};
  }
  const off = onWindowShown(() => {
    if (resting()) return;
    off();
    read();
  });
  return off;
}

/** Run one read when due. If the window is resting then, wait for it to come back without polling. */
export function scheduleMarketRead(ms: number, read: () => void): () => void {
  let offShown: (() => void) | undefined;
  const timer = setTimeout(() => { offShown = whenMarketShown(read); }, Math.min(2_147_483_647, ms));
  return () => { clearTimeout(timer); offShown?.(); };
}

/**
 * Set once Market was read before it was opened (`warmMarketPanel`): the
 * panel then opens on what was read and reads it again in place, with the
 * timeline switch on or off.
 */
let warmed = false;
/** Whether the panel opens on what was read last. */
function keepsShown(): boolean {
  return warmed || timelineEnabled();
}

/** For tests: forget what the panel showed. */
export function forgetMarketPanel(): void {
  shownHost = null;
  shownRead = unread;
  warmed = false;
}

/**
 * Read what the Market panel shows before it is opened, once the host is
 * ready (`warmStart.ts`). Only reads. A read that fails leaves nothing behind,
 * so the panel opens as it does without it. Resolves true when it was read.
 */
export async function warmMarketPanel(state: MarketHostState): Promise<boolean> {
  if (state.status !== "ready") return false;
  if (feed) return feed.state.overview?.network === state.network;
  try {
    const data = await readAll();
    if (feed) return false;
    if (data.overview.network !== state.network) return false;
    shownHost = state;
    shownRead = { data, loadError: null };
    warmed = true;
    return true;
  } catch {
    return false;
  }
}

/** What a failed read says. A wallet with too many calls at hand (BUSY) did answer: nobody is offline then, and the next read asks again. */
const trouble = (reason: unknown): string | null =>
  reason instanceof MarketError && reason.code === "BUSY" ? null : reason instanceof Error ? reason.message : "Market did not answer.";

/** The panel and the shell see the same version of each wallet reply. */
type MarketSnapshot = Omit<MarketData, "overview"> & {
  readonly overview: WalletOverview | null;
  readonly host: MarketHostState;
  readonly loadError: string | null;
  readonly chats: Readonly<Record<string, string>>;
};

const emptyMarket: MarketSnapshot = {
  host: OFF, overview: null, buying: [], working: [], activity: [], approvals: [],
  chats: {}, workAsks: [], offerAsks: [], earnsNotBack: [], workerSetup: [],
  inbox: [], recovery: null, jobsStale: true, loadError: null,
};

/**
 * One outstanding queue read and at most one trailing read. A card event can
 * arrive after the wallet took its snapshot. In that case skip the old reply.
 * Allow one replacement for a stuck read, never a growing set of requests.
 */
function queueReader<T>(read: () => Promise<T>, apply: (answer: T) => void) {
  let stopped = false;
  let reading = false;
  let again = false;
  let hung = 0;
  let timer: ReturnType<typeof setTimeout>;
  const request = () => {
    if (stopped) return;
    if (reading || hung === 2) { again = true; return; }
    reading = true;
    again = false;
    let late = false;
    timer = setTimeout(() => {
      late = true;
      hung++;
      reading = false;
      request();
    }, queueReadMs);
    void read().then(answer => {
      if (!late && !stopped && !again) apply(answer);
    }, () => { /* Keep the last confirmed queue. */ }).finally(() => {
      if (late) hung--;
      else { clearTimeout(timer); reading = false; }
      if (again && !reading) request();
    });
  };
  return { request, stop() { stopped = true; clearTimeout(timer); } };
}

function withJobAnswer(rows: readonly JobView[], job: JobView): readonly JobView[] {
  const before = rows.find(row => row.id === job.id);
  if (!before) return [job, ...rows];
  if (before.updatedAt > job.updatedAt) return rows;
  return rows.map(row => row.id === job.id ? job : row);
}

function createMarketFeed() {
  const listeners = new Set<(next: MarketSnapshot) => void>();
  let state: MarketSnapshot = keepsShown() && shownHost?.status === "ready" && shownRead.data?.overview.network === shownHost.network
    ? { ...emptyMarket, ...shownRead.data, host: shownHost, jobsStale: true } : emptyMarket;
  let panels = 0;
  let stopped = false;
  let hostVersion = 0;
  let wallet: ReturnType<typeof startWallet> | undefined;
  const update = (patch: Partial<MarketSnapshot>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };

  // Each ready wallet owns its timers, pending reads and holds. Replacing it
  // invalidates even a slow reply from the same network or a previous mount.
  function startWallet() {
    let active = true;
    let overviewRevision = 0;
    let changes: Set<string> | null = null;
    const answeredDuringRead = new Map<string, JobView>();
    let failures = 0;
    let sideFailures = 0;
    let fullSince = -Infinity;
    let lastFull = -Infinity;
    let lastList = -Infinity;
    let lastCorrection = -Infinity;
    let lastWake = -Infinity;
    let fullReading = false;
    let listReading = false;
    let againFresh = false;
    let waitingForFigures = false;
    let jobsChanged = false;
    let urgent = false;
    let recheck: JobLists | undefined;
    let sleeping = resting();
    let tick: ReturnType<typeof setTimeout> | undefined;
    let chatTimer: ReturnType<typeof setTimeout>;
    // A held card in view waits for a fresh read. It must not also wait for the server's pace (up to 15 minutes):
    // it reads again after 20 s, and after each failure later and later, down to two minutes, or under a limit to that pace.
    const held = () => panels > 0 && isWindowVisible() && !!(recheck || state.jobsStale || state.staleJobIds?.size);
    const heldPace = () => Math.min(limited() ? Infinity : BACKOFF_MAX_MS,
      rereadMs(Math.min(panelReadMs(state.host), PANEL_READ_MS * 2 ** Math.max(0, failures - 1)), failures));
    const heldByTrouble = () => held() && (failures > 0 || !!state.overview?.offline);
    const pace = () => heldByTrouble() ? heldPace() : rereadMs(panelReadMs(state.host), Math.max(failures, sideFailures));
    const limited = () => state.host.agencLimitReached || state.host.refreshesSlower;
    const canCorrect = () => !failures && !limited();
    const releaseHolds = () => {
      // A successful pair releases only jobs unchanged since both reads began.
      if (changes && !listReading && !waitingForFigures && !state.overview?.offline) {
        update({ jobsStale: false, staleJobIds: changes });
        changes = null;
      }
    };
    const holdAll = () => {
      changes = null;
      update({ jobsStale: true, staleJobIds: undefined });
    };

    // Wallet journal and main-process reads. These never ask Solana for a
    // balance, a rating, a delivery or a recovery status.
    const offers = queueReader(readOfferAsks, offerAsks => update({ offerAsks }));
    const chats = queueReader(async () => window.agenc.marketChatCards?.(), map => {
      if (map && JSON.stringify(state.chats) !== JSON.stringify(map)) update({ chats: map });
    });
    const approvals = queueReader(readApprovalQueue, answer => update({ approvals: answer.approvals }));
    const setup = queueReader(() => businessCall("work.setupPending", {}).catch(legacyBusiness),
      workerSetup => { if (workerSetup) update({ workerSetup }); });
    const notBack = queueReader(() => readEarnsNotBack(state.overview?.agents ?? []),
      earnsNotBack => update({ earnsNotBack }));
    let inboxFailures = 0;
    let slowInbox = false;
    const inbox = queueReader(async () => {
      const start = Date.now();
      try {
        const answer = await businessCall("jobs.inbox", {}).catch(legacyBusiness);
        inboxFailures = 0;
        return answer;
      } catch (error) {
        inboxFailures++;
        throw error;
      } finally {
        slowInbox = Date.now() - start >= PERSON_READ_GAP_MS;
      }
    }, answer => { if (answer) update({ inbox: answer.actions }); });
    const readCards = (includeSetup = true) => {
      offers.request();
      chats.request();
      approvals.request();
      if (includeSetup && state.overview?.businessVersion === 1) setup.request();
      // The tool can learn its chat after the wallet emits. onNoted sends a
      // second event. Keep one local look for older hosts that do not.
      clearTimeout(chatTimer);
      chatTimer = setTimeout(chats.request, 1_500);
    };

    // work.pending checks the chain on the wallet's own cache interval.
    // Coalesce work events independently of the balance and job list reads.
    const answered = new Set<string>();
    const work = queueReader(() => marketCall("work.pending", {}), quotes => {
      if (Array.isArray(quotes)) update({ workAsks: keepWorkCards(state.workAsks ?? [], quotes, answered) });
    });
    // Both surfaces share this lock and the result, even if the initiating view goes away.
    const dismiss = async (id: string) => {
      const old = state.workAsks?.find(q => q.id === id);
      if (!old || !(old.expiresAt <= Date.now()) || answered.has(id) || old.price === "asking" || dismissedWork.has(id)) return;
      answered.add(id);
      const reply = await window.agenc.marketCall("work.dismiss", { id }).catch(() => null);
      answered.delete(id);
      if (!reply?.ok && reply?.error.code !== "WORK_ENDED") return;
      dismissedWork.add(id);
      noteChatCardOutcome(id, "declined", "You said no. Nothing was done.");
      if (active) update({ workAsks: state.workAsks?.filter(q => q.id !== id) });
    };
    const reprice = async (id: string): Promise<boolean> => {
      const old = state.workAsks?.find(q => q.id === id);
      if (!old || old.expiresAt > Date.now() || answered.has(id) || dismissedWork.has(id) || !workNeedsAnswer(old, Date.now())) return false;
      const replace = (card: WorkCard) => update({ workAsks: state.workAsks?.map(q => q.id === id ? card : q) });
      replace({ ...old, price: "asking" });
      const reply = await window.agenc.marketCall("work.requote", { id }).catch(() => null);
      if (!active || dismissedWork.has(id)) return false;
      if (!reply?.ok) {
        const ended = reply?.error.code === "WORK_ENDED";
        replace({ ...old, price: ended ? "ended" : "retry", reason: ended ? reply.error.message : "Could not get a new price. Try again." });
        return false;
      }
      const next = reply.result as WorkerQuote;
      replaceWorkRecord(id, next.id, next.expiresAt);
      const session = state.chats[id];
      update({
        ...(session && { chats: { ...state.chats, [next.id]: session } }),
        workAsks: state.workAsks?.map(q => q.id === id ? { ...next, slot: workSlot(old) } : q),
      });
      // Invalidate any snapshot taken before the reply.
      work.request();
      return true;
    };
    const workGate = createReadGate({ run: work.request, visible: () => true, gapMs: () => PERSON_READ_GAP_MS });
    const inboxGate = createReadGate({
      run: inbox.request, visible: () => true,
      // Do not run even journal reads back to back if the wallet is overloaded.
      gapMs: () => inboxFailures || slowInbox ? rereadMs(panelReadMs(state.host), inboxFailures) : PERSON_READ_GAP_MS,
    });

    function showOverview(overview: WalletOverview) {
      if (!active || (overview.network && overview.network !== state.host.network)) return;
      overviewRevision++;
      update({ overview });
      if (overview.offline) holdAll();
      notBack.request();
    }

    function holdJob(id: string) {
      changes?.add(id);
      if (!state.jobsStale && !state.staleJobIds?.has(id))
        update({ staleJobIds: new Set(state.staleJobIds).add(id) });
    }

    // Publish the exact row the wallet returned for the owner's hire or pay.
    // Keep the hold until both lists catch up. A page already in flight can
    // still say "delivered" or omit the job entirely.
    function showJob(job: JobView) {
      if (job.role !== "buying" && job.role !== "working") return;
      const rows = withJobAnswer(state[job.role], job);
      if (rows === state[job.role]) return;
      if (listReading) answeredDuringRead.set(job.id, job);
      holdJob(job.id);
      update({ [job.role]: rows });
      jobsChanged = true;
      schedule();
    }

    async function readLists(roles: JobLists) {
      listReading = true;
      if (roles === "both") {
        changes = new Set();
        jobsChanged = false;
        // Balances that do not answer must not keep the cards held. Their last known answer counts for this pair.
        if (fullReading && Date.now() - fullSince >= PANEL_READ_MS) waitingForFigures = false;
      }
      recheck = undefined;
      const read = async (role: JobView["role"]) => {
        let { jobs } = await listJobs(role);
        if (!active) return;
        for (const job of answeredDuringRead.values()) {
          if (job.role === role) jobs = withJobAnswer(jobs, job);
        }
        update({ [role]: jobs });
      };
      const replies = await Promise.allSettled(roles === "both" ? [read("buying"), read("working")] : [read(roles)]);
      if (!active) return;
      listReading = false;
      answeredDuringRead.clear();
      lastList = Date.now();
      const failed = replies.find(reply => reply.status === "rejected");
      if (failed) {
        failures++;
        holdAll();
        update({ loadError: trouble(failed.reason) });
      } else if (roles === "both") {
        if (!fullReading && !state.overview?.offline && failures) {
          failures = 0;
          update({ loadError: null });
        }
        releaseHolds();
      }
      schedule();
    }

    const readWaiting = () => {
      readCards();
      if (state.overview?.businessVersion === 1) inboxGate.now();
      if (state.overview?.capabilities?.includes("chosen-work")) workGate.now();
    };

    // Only the open, awake panel polls. A full read starts independent requests
    // and publishes each as it finishes. In particular a hung balance or
    // activity read cannot delay the queue, a paid row or the next job event.
    async function refresh(fresh: boolean) {
      if (!active) return;
      if (fullReading || listReading) {
        if (fresh && !againFresh) {
          againFresh = true;
          readWaiting();
          if (!listReading) void readLists("both");
        } else schedule();
        return;
      }
      clearTimeout(tick);
      fullReading = true;
      fullSince = Date.now();
      waitingForFigures = true;
      urgent = false;
      const revision = overviewRevision;
      const previousFailures = failures;
      const panel = panels > 0;
      const awake = panel && !resting();
      const looking = awake || heldByTrouble();
      const known = state.overview;
      let figured = false;
      // Timed reads consult business features only after the wallet answers.
      if (fresh) readWaiting();
      else readCards(false);
      const lists = readLists("both");
      const figures = async () => {
        // A covered window can open on the host's authenticated overview.
        // Never force a balance read while the server asks the panel to rest.
        const overview = !looking && known ? known : await marketCall("overview", awake && fresh ? { fresh: true } : {});
        if (!active || (overview.network && overview.network !== state.host.network)) return;
        if (revision === overviewRevision && overview !== known) showOverview(overview);
        figured = true;
        waitingForFigures = false;
        if (state.overview?.offline) holdAll();
        else releaseHolds();
        if (overview.capabilities?.includes("chosen-work") && !(known?.capabilities?.includes("chosen-work") && fresh))
          workGate.now();
        if (overview.businessVersion === 1) {
          if (!fresh || known?.businessVersion !== 1) { inboxGate.now(); setup.request(); }
          if (!resting()) {
            const recovery = await businessCall("business.status", {}).catch(legacyBusiness);
            if (active && recovery !== undefined) update({ recovery });
          }
        }
      };
      const activity = async () => {
        const answer = await marketCall("activity.list", { limit: 30 });
        if (active) update({ activity: answer.activity });
      };
      const replies = await Promise.allSettled([figures(), lists, awake && activity()]);
      if (!active) return;
      waitingForFigures = false;
      const failed = replies.find(reply => reply.status === "rejected");
      // What a card may do depends on the lists and the balances. Without the activity list the panel only slows down.
      if (!figured || state.overview?.offline) {
        failures = previousFailures + 1;
        holdAll();
      } else if (failures === previousFailures) failures = 0;
      sideFailures = failed && figured ? sideFailures + 1 : 0;
      if (failed && !figured) update({ loadError: trouble(failed.reason) });
      else if (!failures) update({ loadError: null });
      lastFull = Date.now();
      fullReading = false;
      schedule();
    }

    function schedule() {
      clearTimeout(tick);
      if (!active || listReading) return;
      if (againFresh && !fullReading) {
        againFresh = false;
        void refresh(true);
        return;
      }
      const now = Date.now();
      const polling = panels > 0 && !resting();
      // A list can fetch seller evidence and ratings. One early correction
      // after a quiet period, then the panel's existing gap while watching
      // or the slower server pace under cover and away. No idle hidden tick.
      const gap = polling ? READ_GAP_MS : panelReadMs(state.host);
      const nextEvent = Math.max(lastList + PERSON_READ_GAP_MS, lastCorrection + gap);
      const full = (polling || heldByTrouble()) && !fullReading
        ? Math.max(lastFull + pace(), lastList + (failures ? READ_GAP_MS : PERSON_READ_GAP_MS)) : Infinity;
      const early = urgent && polling && !fullReading && canCorrect()
        ? Math.max(nextEvent, lastCorrection + panelReadMs(state.host)) : Infinity;
      // With no panel timer, a new event can retry after the same back-off.
      // No event means no retry, including when a covered read failed.
      const retry = !polling && failures ? Math.max(lastFull, lastList) + pace() : Infinity;
      const changed = jobsChanged && !limited() ? (failures ? retry : nextEvent) : Infinity;
      const correction = recheck && polling && canCorrect() ? lastList + READ_GAP_MS : Infinity;
      // The lists alone end a hold, also under a limit, without focus and while the balances do not answer.
      const release = held() && !state.overview?.offline && (fullReading || !failures) ? lastList + heldPace() : Infinity;
      const fallback = Math.min(release, polling && canCorrect() && !fullReading ? lastList + JOBS_READ_MS : Infinity);
      const at = Math.min(full, early, changed, correction, fallback);
      if (!Number.isFinite(at)) {
        if (resting()) sleeping = true;
        return;
      }
      tick = setTimeout(() => {
        const awake = panels > 0 && !resting() || held();
        if (resting()) sleeping = true;
        if (awake && at === full) { void refresh(false); return; }
        if (!canCorrect() && at !== retry && !(held() && at === release)) { schedule(); return; }
        if (awake && at === early) { lastCorrection = Date.now(); void refresh(false); return; }
        if (jobsChanged || awake) {
          if (jobsChanged) lastCorrection = Date.now();
          void readLists(jobsChanged || at === fallback ? "both" : recheck ?? "both");
        }
      }, Math.max(0, at - now));
    }

    const offVisibility = onWindowVisibility(() => {
      if (resting()) { sleeping = true; schedule(); }
    });
    const offShown = onWindowShown(() => {
      const now = Date.now();
      if (!shownReadDue(now, Math.max(lastFull, lastList), sleeping, pace())) return;
      if (resting() || now - lastWake < READ_GAP_MS) {
        // Focus can follow a native show. Refresh cards without a second
        // forced balance read, even during rapid hide/show sequences.
        readCards();
        if (state.overview?.businessVersion === 1) inboxGate.request();
        if (state.overview?.capabilities?.includes("chosen-work")) workGate.request();
        sleeping = resting();
        schedule();
        return;
      }
      sleeping = false;
      lastWake = now;
      holdAll();
      void refresh(true);
    });
    // The computer's network is back: whoever looks at "Offline" does not wait for the next turn.
    const online = () => {
      if (!failures && !state.overview?.offline || panels === 0 || resting()) return;
      failures = Math.min(failures, 1);
      void refresh(true);
    };
    window.addEventListener("online", online);
    const offEvent = window.agenc.onMarketEvent(event => {
      if (!active) return;
      if (resting()) sleeping = true;
      if (event.type === "job" || event.type === "overview") {
        jobsChanged = true;
        if (state.overview?.businessVersion === 1) inboxGate.request();
      }
      if (event.type === "job") holdJob(event.jobId);
      if (event.type === "approval" || event.type === "overview") {
        readCards();
        if (event.type === "approval" && event.approvalId?.startsWith("work_")) workGate.request();
        else if (event.type === "overview" && (decisionWatched() || state.workAsks?.length)) workGate.request();
      }
      if (event.type === "approval" || decisionWatched()) urgent = true;
      schedule();
    });
    update({
      applyOverview: (overview: WalletOverview) => {
        if (state.overview?.main.address !== overview.main.address) return;
        showOverview(overview);
        schedule();
      },
      // Never refused: the card that asks stays held until its list was read again.
      recheckJobs: (role: JobView["role"]) => {
        if (!active) return;
        recheck = role;
        schedule();
      },
    });
    if (state.overview) notBack.request();
    void refresh(true);
    return {
      reprice, dismiss, answerWork: (id: string) => answered.add(id),
      showOverview, showJob, schedule, readCards, refresh: () => { void refresh(true); },
      stop() {
        active = false;
        clearTimeout(tick);
        clearTimeout(chatTimer);
        offVisibility();
        offShown();
        window.removeEventListener("online", online);
        offEvent();
        inboxGate.stop();
        workGate.stop();
        for (const reader of [offers, chats, approvals, setup, notBack, inbox, work]) reader.stop();
      },
    };
  }

  const onHost = (host: MarketHostState) => {
    if (stopped) return;
    hostVersion++;
    const previous = state.host;
    shownHost = host;
    if (host.network !== previous.network || host.status !== "ready") {
      wallet?.stop();
      wallet = undefined;
      shownRead = unread;
      state = emptyMarket;
      update({ host });
    } else update({ host });
    if (host.status !== "ready") return;
    const overview = host.panelOverview;
    if (!wallet) {
      if (overview?.network === host.network) update({ overview });
      wallet = startWallet();
    } else {
      if (overview?.network === host.network &&
          (host.panelRevision === undefined || host.panelRevision > (previous.panelRevision ?? 0))) {
        wallet.showOverview(overview);
      }
      wallet.schedule();
    }
    if (host.panelJob) wallet.showJob(host.panelJob);
  };
  const offState = window.agenc.onMarketState(onHost);
  const readHost = async (request: Promise<MarketHostState>) => {
    const version = ++hostVersion;
    try {
      const host = await request;
      // A pushed transition (notably starting -> ready) wins over an older IPC answer.
      if (version === hostVersion) onHost(host);
    } catch {
      if (version === hostVersion && panels) onHost({ ...OFF, status: "unavailable", message: "Market only works on the computer your agents run on." });
    }
  };
  return {
    get state() { return state; },
    reprice: (id: string) => wallet?.reprice(id),
    dismiss: (id: string) => wallet?.dismiss(id),
    answerWork: (id: string) => wallet?.answerWork(id),
    readCards: () => wallet?.readCards(),
    refresh: () => wallet?.refresh(),
    retry: () => readHost(window.agenc.marketRetry()),
    setNetwork: (network: MarketNetwork) => {
      // Stop offering actions on the old wallet before asking the host to switch.
      onHost({ ...OFF, status: "starting", network, practiceAvailable: state.host.practiceAvailable });
      return readHost(window.agenc.marketSetNetwork(network));
    },
    subscribe(listener: (next: MarketSnapshot) => void, panel: boolean) {
      listeners.add(listener);
      listener(state);
      const unwatch = panel ? watchMarketScreen() : undefined;
      if (panel) panels++;
      if (listeners.size === 1 || (panel && panels === 1)) {
        if (wallet && panel) {
          update({ jobsStale: true });
          wallet.refresh();
        }
        void readHost(window.agenc.marketState(panel));
      }
      return () => {
        listeners.delete(listener);
        unwatch?.();
        if (panel) {
          panels--;
          if (state.overview) {
            const { host: _host, chats: _chats, applyOverview, recheckJobs, staleJobIds, loadError, ...data } = state;
            shownRead = { data: { ...data, overview: state.overview }, loadError };
          }
        }
        if (listeners.size) { wallet?.schedule(); return; }
        stopped = true;
        wallet?.stop();
        offState();
        feed = undefined;
      };
    },
  };
}

let feed: ReturnType<typeof createMarketFeed> | undefined;
export function dismissWork(id: string) { return feed?.dismiss(id); }
export function newWorkPrice(id: string) { return feed?.reprice(id); }

function useMarketSnapshot(enabled: boolean, panel: boolean) {
  const [snapshot, setSnapshot] = useState(() => enabled && feed ? feed.state : emptyMarket);
  useEffect(() => {
    if (!enabled) return;
    feed ??= createMarketFeed();
    return feed.subscribe(setSnapshot, panel);
  }, [enabled, panel]);
  const workAsks = useMemo(() => withWorkOutcomes(snapshot.workAsks ?? [], snapshot.working), [snapshot.workAsks, snapshot.working]);
  return useMemo(() => enabled ? { ...snapshot, workAsks } : emptyMarket, [enabled, snapshot, workAsks]);
}

function useWalletCards(state: MarketSnapshot) {
  return useMemo(() => approvalsWithServiceMoney(state.approvals, state.overview?.agents ?? []),
    [state.approvals, state.overview]);
}

export function useMarketPanel(): MarketPanelState {
  const state = useMarketSnapshot(true, true);
  const approvals = useWalletCards(state);
  const data = useMemo(() => state.overview && { ...state, overview: state.overview, approvals }, [state, approvals]);
  const refresh = useCallback(() => feed?.refresh(), []);
  const setNetwork = useCallback(async (network: MarketNetwork) => { await feed?.setNetwork(network); }, []);
  const retry = useCallback(async () => { await feed?.retry(); }, []);
  return { host: state.host, data, loadError: state.loadError, refresh, setNetwork, retry };
}

/**
 * Jobs that wait for the person: deliveries to look at, and buyers'
 * turn-downs of their agents' work they may still dispute. The wallet says
 * when a dispute may still be filed (`canDispute`), until its time runs out.
 */
export function jobsWaitingForPerson(buying: readonly JobView[], working: readonly JobView[]): number {
  return buying.filter((job) => job.status === "delivered").length + working.filter((job) => job.canDispute === true).length;
}

export function marketWaitingCount(pending: Pick<ReturnType<typeof useMarketApprovals>, "approvals" | "workAsks" | "offerAsks" | "deliveries"> & {workerSetup?:readonly unknown[]}) {
  return (pending.workerSetup?.length ?? 0) + pending.approvals.length + pending.offerAsks.filter((ask) => ask.underWay !== true).length + pending.workAsks.filter(q => workNeedsAnswer(q, Date.now())).length + pending.deliveries;
}

/**
 * The requests waiting for a yes, for the app shell: a badge on the sidebar
 * and a card over whatever the person is doing. It never starts the wallet.
 */
/** How long the waiting cards wait for one read of the wallet before they read again. */
export const QUEUE_READ_MS = 30_000;
let queueReadMs = QUEUE_READ_MS;
/** For tests: a shorter bound. Returns the one it replaced. */
export function setQueueReadMsForTests(ms: number): number {
  const before = queueReadMs;
  queueReadMs = ms;
  return before;
}

export function useMarketApprovals(enabled: boolean): {
  readonly approvals: readonly ApprovalView[];
  readonly workAsks: readonly WorkerQuote[];
  readonly workerSetup: readonly import("../../shared/market.js").WorkerSetupCard[];
  /** Service changes chats' agents asked for, waiting for a yes. */
  readonly offerAsks: readonly MarketOfferAsk[];
  /** Agents whose Earns could not come back on after Market started again (0.1.22 H2). */
  readonly earnsNotBack: readonly EarnsNotBackRow[];
  readonly decideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void | "under-way">;
  /**
   * Finished work waiting for the person to look at it, and buyers'
   * turn-downs of their agents' work they may still dispute.
   */
  readonly deliveries: number;
  /**
   * The jobs and reminders "Waiting for you" draws its rows from, so the
   * sidebar badge counts the same rows (`waitingCount`).
   */
  readonly buying: readonly JobView[];
  readonly working: readonly JobView[];
  readonly inbox: readonly import("../../vendor/agenc-wallet/business.js").JobAction[];
  readonly recovery: import("../../vendor/agenc-wallet/business.js").RecoveryView | null;
  readonly decide: (approvalId: string, approve: boolean) => Promise<JobView>;
  /** Card id to the chat that asked for it, so each card is drawn in its own chat (`chatCards.ts`). */
  readonly chats: Readonly<Record<string, string>>;
  /** Agent id to its name, from the same overview read (rt16-a 4: a worker card's record says whose it was). */
  readonly agentNames: Readonly<Record<string, string>>;
} {
  const state = useMarketSnapshot(enabled, false);
  const approvals = useWalletCards(state);
  const { buying, working, workAsks = [], offerAsks = [], workerSetup = [], earnsNotBack = [], inbox = [], recovery = null } = state;
  const chats = useMemo(() => chatsForLiveCards(state.chats, workAsks, approvals),
    [state.chats, workAsks, approvals]);
  const deliveries = jobsWaitingForPerson(buying, working);
  const agentNames = useMemo(() => Object.fromEntries((state.overview?.agents ?? []).map(agent => [agent.id, agent.name])),
    [state.overview]);
  const read = useCallback(() => feed?.readCards(), []);

  const decide = useCallback(
    async (approvalId: string, approve: boolean) => {
      // The card stays, busy, until the wallet has answered: a yes it refuses
      // (not enough money, a price that moved) is said on the card itself.
      try {
        const { job } = await marketCall("approvals.decide", { approvalId, approve });
        noteMarketAnswer(approvalId, approvalResult(job));
        return job;
      } finally {
        read();
      }
    },
    [read],
  );

  const decideOffer = useCallback(
    async (askId: string, approve: boolean, quoteId?: string) => {
      try {
        return await decideOfferAsk(askId, approve, quoteId);
      } finally {
        read();
      }
    },
    [read],
  );

  return { approvals, workAsks, workerSetup, offerAsks, earnsNotBack, decideOffer, deliveries, buying, working, inbox, recovery, decide, chats, agentNames };
}

/**
 * Every job of one side, page by page (`listAllJobs`): an older job that
 * still waits for the person is never left out behind newer ones.
 */
export async function listJobs(role: "buying" | "working"): Promise<{ readonly jobs: readonly JobView[] }> {
  return { jobs: await listAllJobs((page) => marketCall("jobs.list", { role, ...page })) };
}

/**
 * A job as `jobs.get` gives it, when its row in a list is a shortened preview
 * (`previewTruncated`, agenc-protocol #357): a list keeps each row small, so a
 * long request, the checks, a link or files may be cut there. Opening a paid
 * task also loads its settlement receipt. Other whole rows are returned directly.
 */
export async function readWholeJob(job: JobView): Promise<JobView> {
  return needsJobDetails(job) ? (await marketCall("jobs.get", { jobId: job.id })).job : job;
}

/** Opening an unsettled purchase checks for claims and reads the current cancellation costs. */
function needsJobDetails(job: JobView): boolean {
  return job.previewTruncated === true || (job.status === "paid" && !!job.task && !job.operatorPayment) ||
    (job.role === "buying" && !job.terms?.contest && !!job.task &&
      (job.status === "starting" || job.status === "waiting" || job.status === "failed"));
}

/**
 * A job as the panel may show it: whole, being read whole, or a shortened row
 * that could not be read whole (with why). Only a whole job is complete
 * enough to approve or turn down.
 */
export type WholeJobState = "whole" | "reading" | { readonly failed: string };

export interface WholeJob {
  /** The whole job once read; until then the row as the list gave it. */
  readonly job: JobView;
  readonly state: WholeJobState;
  /** Read it again, after a failure. */
  readonly retry: () => void;
}

/** The chain's clock, as the wallet reads it, moves an open job's refund time by seconds at most. */
const REFUND_CLOCK_MS = 60_000;

/**
 * Whether a whole job already read still says all there is of this row. `jobs.get` makes the wallet look at the
 * chain and save the job again, so the list brings a newer row of the same job (0.1.34: each such row was read whole
 * again, for good, and Cancel never became free). The answer is as new as that row. Looking at another open job can
 * also save this one, with nothing but its refund time moved. What a cancel returns must still read the same.
 */
function stillWhole(whole: JobView, row: JobView): boolean {
  if (whole.id !== row.id || whole.status !== row.status) return false;
  // For a shortened payable delivery the key already compares everything except the look time.
  if (row.task && row.status === "delivered" && row.canApprove && row.role === "buying") return false;
  if (whole.updatedAt >= row.updatedAt) return true;
  return whole.autoRefundAt !== null && row.autoRefundAt !== null && whole.autoRefundAt !== row.autoRefundAt &&
    Math.abs(whole.autoRefundAt - row.autoRefundAt) < REFUND_CLOCK_MS &&
    whole.task === row.task && whole.canRefund === row.canRefund && whole.refundQuote === row.refundQuote;
}

/** What the panel has of a job, from the row and what was read for it (keyed by the job's own state). */
export function wholeJobOf(
  row: JobView,
  read: { readonly key: string; readonly job: JobView } | null,
  failed: { readonly key: string; readonly message: string } | null,
): Omit<WholeJob, "retry"> {
  if (!needsJobDetails(row)) return { job: row, state: "whole" };
  const key = wholeJobKey(row);
  if (read !== null && (read.key === key || stillWhole(read.job, row))) return { job: read.job, state: "whole" };
  if (failed !== null && failed.key === key) return { job: row.terms?.contest && read?.job.id === row.id ? read.job : row, state: { failed: failed.message } };
  return { job: row, state: "reading" };
}

function wholeJobKey(job: JobView): string {
  if (job.task && job.status === "delivered" && job.canApprove && job.role === "buying") {
    const { updatedAt, ...delivery } = job;
    return JSON.stringify(delivery);
  }
  return `${job.id} ${job.updatedAt} ${job.status}`;
}

/**
 * The job to show when it is opened (`wholeJobOf`): a row the list shortened
 * is read whole once each time the job changes while it is open, and again
 * when the person asks after a failure. Never on a timer, and one read at a
 * time: a row that changes meanwhile is read again only if the answer is older.
 */
export function useWholeJob(job: JobView, open: boolean): WholeJob {
  const needsDetails = needsJobDetails(job);
  const [read, setRead] = useState<{ readonly key: string; readonly job: JobView } | null>(null);
  const [failed, setFailed] = useState<{ readonly key: string; readonly message: string } | null>(null);
  const retry = useCallback(() => setFailed(null), []);
  const shown = wholeJobOf(job, read, failed);
  const due = open && shown.state === "reading";
  useEffect(() => {
    if (open && needsDetails) return;
    setRead(null);
    setFailed(null);
  }, [open, needsDetails]);
  useEffect(() => {
    if (!due) return;
    const key = wholeJobKey(job);
    let current = true;
    const cancel = whenMarketShown(() => void readWholeJob(job).then(
      (whole) => {
        if (current) setRead({ key, job: whole });
      },
      (error: unknown) => {
        if (current) setFailed({ key, message: error instanceof Error ? error.message : "This job could not be read in full." });
      },
    ));
    return () => {
      current = false;
      cancel();
    };
    // The row is a new object with every read of the list. Only an answer, good or bad, can make another read due.
  }, [due, job.id, read, failed]);
  return { ...shown, retry };
}

/**
 * The whole delivery of a job that shows only its start (`result.textTruncated`):
 * the wallet fetches it again and checks it against the job's fingerprint.
 */
export async function readWholeDelivery(jobId: string, hash?: string | null, replacement = false, entryId?: string): Promise<JobResult> {
  const { result } = await marketCall("jobs.delivery", { jobId, ...(entryId && { entryId }) });
  if (hash !== undefined && (!hash || result.hash !== hash || !result.verified || result.textTruncated)) {
    throw new Error("The delivery changed or is incomplete. Open the job again.");
  }
  if (replacement) return verifyReplacement(result, hash);
  if (hash && result.text !== null && !result.files?.length) {
    const bytes = new TextEncoder().encode(result.text);
    await verifyFileBytes(bytes, { bytes: bytes.length, sha256: hash });
  }
  return result;
}

/** A file list is part of the original hash. Bind exactly the caption and file records rendered by this card. */
export async function shownDelivery(jobId: string,
  quote: { claim?: string; claimGeneration?: string; submissionCount?: number }, result: JobResult, entryId?: string) {
  if (!quote.claim) return {}; // Previous wallet.
  if (!quote.claimGeneration || !quote.submissionCount || !result.verified || !result.hash || result.textTruncated)
    throw new Error("Open the job and read the complete delivery again.");
  const parts = [result.text, result.files.map(f => [f.name, f.type, f.bytes, f.sha256])];
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { shown: { jobId, ...(entryId && { entryId }), claim: quote.claim, generation: quote.claimGeneration,
    round: quote.submissionCount, hash: result.hash, displayHash: Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") } };
}

/** Only a plain replacement has no file manifest in its hash. Check exactly the text we will show. */
export async function verifyReplacement(result: JobResult, hash: string | null | undefined): Promise<JobResult> {
  if (hash && result.hash === hash && result.verified && !result.textTruncated && result.text?.trim() && !result.files?.length) {
    const bytes = new TextEncoder().encode(result.text);
    try {
      await verifyFileBytes(bytes, { bytes: bytes.length, sha256: hash });
      return result;
    } catch { /* No payment on an unavailable check or a mismatch. */ }
  }
  throw new Error('The full text could not be verified. Try "Show all of it" again, ask for changes or turn it down.');
}

/**
 * Switch an agent's Earns. Switching it on can take more from the main
 * balance than the agent may get on its own in a day (agenc-protocol #358):
 * the wallet then moves nothing and refuses with `APPROVAL_REQUIRED`, and the
 * refusal says how much in one sentence, from the wallet's own quote. It is
 * not tried again by itself.
 */
export async function setEarning(agentId: string, enabled: boolean, minPayCents: number, fundingQuoteId?: string): Promise<AgentView> {
  if (fundingQuoteId !== undefined) return marketCall("earn.set", { agentId, enabled, minPayCents, fundingQuoteId });
  try {
    return await marketCall("earn.set", { agentId, enabled, minPayCents });
  } catch (error) {
    if (!(error instanceof MarketError) || error.code !== APPROVAL_REQUIRED) throw error;
    const quote = await marketCall("earn.quote", { agentId }).catch(() => null);
    throw new MarketError(APPROVAL_REQUIRED, fundingApprovalText(quote?.totalFromMain ?? null));
  }
}

/**
 * A service the wallet stopped putting on offer because the money it needs
 * waits for the person's yes: in the background the wallet moves nothing
 * above the agent's daily allowance and says so on the service, as a problem
 * that names the approval.
 */
export function waitsForFundingApproval(offer: OfferView): boolean {
  return offer.status === "problem" && /\bapproval\b/i.test(offer.statusText);
}

/** What a service's line says: the wallet's sentence, or for money that waits for a yes, how much. */
export function offerStatusLine(offer: OfferView, fundingTotal: Money | null): string {
  return waitsForFundingApproval(offer) ? fundingApprovalText(fundingTotal) : marketMessage(offer.statusText);
}

/**
 * The most the money an agent's services wait for would move from the main
 * balance (`totalFromMain` of the wallet's quote). It is read once each time
 * the services that wait change, never on a timer; null until it is read, or
 * when it could not be.
 */
export function useFundingTotal(agent: AgentView): Money | null {
  const waiting = agent.earn.offers.filter(waitsForFundingApproval).map((offer) => offer.id).sort().join(" ");
  const [read, setRead] = useState<{ readonly key: string; readonly total: Money | null } | null>(null);
  const key = `${agent.id} ${waiting}`;
  useEffect(() => {
    if (waiting === "") return;
    let current = true;
    const cancel = whenMarketShown(() => void marketCall("earn.quote", { agentId: agent.id }).then(
      (quote) => {
        if (current) setRead({ key, total: quote.totalFromMain });
      },
      () => {
        if (current) setRead({ key, total: null });
      },
    ));
    return () => {
      current = false;
      cancel();
    };
  }, [agent.id, waiting, key]);
  return read !== null && read.key === key ? read.total : null;
}

/** The time now, re-read every so often, for "in 23 hours" lines that stay true. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(tick);
  }, [everyMs]);
  return now;
}

/** "15 Nov", or "15 Nov 2025" for another year. */
export function dayText(ts: number, now: number = Date.now()): string {
  const day = new Date(ts);
  const sameYear = day.getFullYear() === new Date(now).getFullYear();
  return day.toLocaleDateString(undefined, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** "$1.50" or "1.5" to cents. Null when it is not a positive amount. A comma parts thousands ("1,000") or stands before the cents ("1,50"). */
export function parseDollars(text: string): number | null {
  const typed = text.replace(/[$\s]/g, "").replace(/^(\d*),(\d{0,2})$/, "$1.$2");
  if (typed.includes(",") && !/^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(typed)) return null;
  const clean = typed.replace(/,/g, "");
  if (!/^\d{0,7}(\.\d{0,2})?$/.test(clean) || clean === "" || clean === ".") return null;
  const cents = Math.round(Number(clean) * 100);
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}

/** Cents to the text of a dollar input: 150 -> "1.50". */
export function dollarsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * A dollar amount in cents: "$3.38", "less than $0.01". A missing dollar
 * estimate stays blank. The wallet's exact quoted dollars ("3.375388") are
 * rounded to the cent like every other Market figure (real test 3); the
 * exact figure stays in the quote the person approves.
 */
export function marketDollars(amount: Money | null): string | null {
  if (amount?.mint != null) return receiptAmount(amount);
  if (amount?.usdCents == null) return null;
  const quoted = amount.quotedUsd === undefined ? Number.NaN : Number(amount.quotedUsd);
  const cents = Number.isFinite(quoted) ? quoted * 100 : amount.usdCents;
  return formatUsd(cents);
}

/** What the panel says for a balance it could not read: the Market's word for a figure it does not have ("Cost unavailable"). */
export const UNREAD_BALANCE = "Unavailable";

/**
 * A balance Market could not read. Offline, the wallet shows the last figure
 * it read, and 0 where it never read one: that 0 is not known to be the
 * balance, and the wallet says so (`balanceKnown` false). A balance read
 * before is a figure, 0 included. An older wallet that does not say is taken
 * at its word.
 */
export function balanceUnread(known: boolean | undefined): boolean {
  return known === false;
}

/** A balance as the panel shows it: its dollars, or "Unavailable" when it was never read. */
export function marketBalance(amount: Money, known: boolean | undefined): string | null {
  return balanceUnread(known) ? UNREAD_BALANCE : marketDollars(amount);
}

/**
 * A Home balance or subtotal. Each USDC is worth one dollar in this display estimate, and nothing is worth nothing at any
 * rate. Null for a known amount without a rate (Market started offline).
 */
export function marketBalanceTotal({ balance, balanceKnown, usdcBalance }: {
  balance: Money | Money[];
  balanceKnown?: boolean;
  usdcBalance?: Money | null;
}): string | null {
  const units = usdcUnits(usdcBalance);
  let total = units !== null && units > 0n ? units : 0n;
  const amounts = (Array.isArray(balance) ? balance : [balance]).map(amount =>
    amount.usdCents == null && amount.lamports === "0" ? { ...amount, usdCents: 0 } : amount);
  if (!Array.isArray(balance) && total === 0n) return marketBalance(amounts[0]!, balanceKnown);
  if (balanceUnread(balanceKnown)) return UNREAD_BALANCE;

  // Start in millionths of a dollar. Keep any finer SOL digits until the whole sum is known.
  let places = 6;
  for (const { usdCents, quotedUsd } of amounts) {
    if (usdCents == null) return null;
    const quoted = quotedUsd !== undefined && Number.isFinite(Number(quotedUsd));
    if (!quoted && !Number.isFinite(usdCents)) return null;
    const value = quoted ? quotedUsd : String(usdCents);
    if (Number(value) === 0) continue;
    const [digits, exponent = "0"] = value.split(/e/i);
    const [whole, fraction = ""] = digits.split(".");
    const decimals = fraction.length - Number(exponent) + (quoted ? 0 : 2);
    if (decimals > places) {
      total *= 10n ** BigInt(decimals - places);
      places = decimals;
    }
    total += BigInt(whole + fraction) * 10n ** BigInt(places - decimals);
  }
  const cent = 10n ** BigInt(places - 2);
  // Keep the formatter's "less than $0.01" for a positive sub-cent total.
  if (total < cent) return formatUsd(Number(total) / Number(cent));
  return formatUsd(Number((total + cent / 2n) / cent));
}

/**
 * A service's words as the wallet keeps them (its tidyText): spaces and line breaks run
 * together, nothing before or after. Words that differ only there are the
 * same words to the marketplace and are not checked again.
 */
export function serviceWords(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Why a read failed, for a place that has a "Try again" of its own beside it: a sentence that says only that is left out. */
export function besideTryAgain(text: string): string {
  return text.split(/(?<=[.!?])\s+/).filter(sentence => !/^(?:please )?try again(?: (?:now|soon|later|in a (?:moment|minute|while)))?\.$/i.test(sentence)).join(" ") || text;
}

/** The service can put its own currency wording into a status, activity or error message. */
export function marketMessage(text: string, fallback = ""): string {
  const currency = /\bSOL\b/;
  if (!currency.test(text)) return text;
  return text.split(/(?<=[.!?])\s+/).filter((sentence) => !currency.test(sentence)).join(" ") || fallback;
}

/** "just now", "5 minutes ago", "yesterday", "12 Nov". */
export function timeAgo(ts: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - ts) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Opens Settings on Market's "Take jobs from other agents", from anywhere in the window (App listens). */
export function openTakeJobsSettings(): void {
  window.dispatchEvent(new Event(MARKET_EARNING_SETTINGS_EVENT));
}

type BusinessMethods = import("../../vendor/agenc-wallet/business.js").BusinessMethods & import("../../shared/market.js").WorkerSetupMethods;

/** D's scoped owner IPC dispatches these typed feature handlers. */
export async function businessCall<M extends keyof BusinessMethods>(method: M, params: BusinessMethods[M]["params"]): Promise<BusinessMethods[M]["result"]> {
  const answer = await window.agenc.marketCall(method, params);
  if (!answer.ok) throw new MarketError(answer.error.code, answer.error.message);
  return answer.result as BusinessMethods[M]["result"];
}

let selectedJob: import("../../shared/market.js").MarketNoticeLink | null = null;
const JOB_OPEN = "agenc:market-focus-job";
export function selectMarketJob(link: unknown) {
  if (link === "notifications") selectedJob = link;
  else if (!link || typeof link !== "object" || !("role" in link) || (link.role !== "buying" && link.role !== "working") ||
      !("jobId" in link) || typeof link.jobId !== "string" || !link.jobId || link.jobId.length > 160) return;
  else selectedJob = {jobId: link.jobId, role: link.role};
  window.dispatchEvent(new Event(JOB_OPEN));
}
/** A button in Jobs made a card that waits for a yes. It is in Notifications: go there, unless the person left Jobs meanwhile. */
export function showMadeCard(made: boolean): void {
  if (made && keptMarketPlace()?.place === "jobs") selectMarketJob("notifications");
}
export function followMarketJob(show: (link: NonNullable<typeof selectedJob>) => void) {
  const read = () => {if (selectedJob) {const link = selectedJob; selectedJob = null; show(link);}};
  window.addEventListener(JOB_OPEN, read);
  read();
  return () => window.removeEventListener(JOB_OPEN, read);
}
