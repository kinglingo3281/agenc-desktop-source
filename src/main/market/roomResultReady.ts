/**
 * A room's result that is ready says so (rt14-a bug 1, rt14-c bug 2). After
 * "Job taken. The room will prepare a result for you to submit." the agent's
 * turn often ends; the room finishes minutes later, and nothing asked the
 * person for the submit until they wrote to the chat again.
 *
 * This watch looks at each agent that holds a chosen job. Once the wallet's
 * held view says the room's result can be submitted, it asks the wallet for
 * the very Submit quote the agent's `market_work` submit would ask for: the
 * same `work.quote`, the same card under Waiting for you, the same yes
 * (`work.decide`) with every check of the wallet. It is drawn in the chat that
 * took the job, and the agent's next `market_work` list says what became of it.
 *
 * Nothing here decides, sends or moves money: it only asks for a card. A card
 * the person declined or left unanswered is not asked for again. A new
 * result or a yes that did not go through can still need a new card.
 */

import { jobTitle } from "../../shared/jobTitle.js";
import type { WalletEvent } from "../../vendor/agenc-wallet/protocol.js";
import type { AgentView, JobView, WorkerQuote, WorkerJobView } from "../../vendor/agenc-wallet/types.js";
import type { ChatCards } from "./chatCards.js";
import type { WorkAnswers } from "./workAnswers.js";
import { workFigures } from "./workFigures.js";

type CallResult = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error?: unknown };

export interface RoomResultWatchDeps {
  readonly call: (method: string, params: object) => Promise<CallResult>;
  readonly cards: Pick<ChatCards, "note" | "sessionOf"> & Partial<Pick<ChatCards, "sessionOfJob">>;
  readonly answers: Pick<WorkAnswers, "asked" | "outcome">;
  readonly now?: () => number;
  /** How often to look again while a held job's room is still working. */
  readonly everyMs?: number;
  /** How long a paid job may take with the model chosen now. The reads of a long one are spread over it. */
  readonly jobMs?: () => number;
  /** Submit cards the agents' own calls made, as they were made (tests pass their own). */
  readonly madeCards?: Map<string, RaisedCard>;
}

interface WorkScope {
  readonly task: string;
  readonly resultHash?: string | null;
  readonly claimId?: string;
  readonly jobsOnly?: boolean;
  readonly proposal?: boolean;
  readonly roomResult?: boolean;
  readonly ownDeliveryText?: string;
}
const personal = (job: WorkScope) => job.jobsOnly || job.proposal || job.ownDeliveryText !== undefined;
interface RaisedCard { readonly claimId: string | undefined; readonly agentId: string; readonly task: string; readonly result: string | null; readonly expiresAt: number }

/**
 * The panel and chat can both make a Submit card and answer it between two looks.
 */
const submitCardsMade = new Map<string, RaisedCard>();
export function noteSubmitCard(quote: Pick<WorkerQuote, "id" | "agentId" | "action" | "expiresAt"> & { readonly job: WorkScope },
  made: Map<string, RaisedCard> = submitCardsMade): void {
  if (quote.action !== "submit" || typeof quote.id !== "string" || !quote.job?.task || personal(quote.job)) return;
  made.set(quote.id, { claimId: quote.job.claimId, agentId: quote.agentId, task: quote.job.task, result: quote.job.resultHash ?? null, expiresAt: quote.expiresAt });
  while (made.size > 200) made.delete(made.keys().next().value!);
}

// The notifier and panel already read the worker's row. A job event alone cannot tell
// whether an unconfirmed submission is still being sent or can be tried again.
const readyListeners = new Set<(job: JobView) => void>();
export function noteSubmitReady(job: JobView): void {
  if (job?.role !== "working" || job.status !== "working" || !job.resultReady || job.sending) return;
  for (const listener of readyListeners) listener(job);
}

/** How often a held job is looked at while its room works. */
export const ROOM_RESULT_EVERY_MS = 20_000;
/**
 * Every read of a held job asks the network about ten things (money review 2).
 * Each held job has a fixed budget of reads,
 * whatever asks for them (this watch's timer, a wallet event): at most one every
 * ROOM_RESULT_GAP_MS, and ROOM_RESULT_READS in all, about 50 minutes of looking, which covers a
 * room's run of up to 15 minutes tried three times. A job whose result never becomes ready here
 * (Earns off, no room, a self-test that keeps failing) costs at most that, never a day's worth
 * (money reviews 3 to 5: windows that restarted on the agent's state read without end). Only the
 * person switching Earns back on gives a held job a new budget. A job that may take two hours (max effort) gets the
 * second half of its reads two minutes apart: about three hours in all.
 */
export const ROOM_RESULT_GAP_MS = 20_000;
export const ROOM_RESULT_READS = 150;
/**
 * Past its budget a held job is still read once every ROOM_RESULT_SLOW_MS until its claim ends
 * (money review 6): a job spec host that does not answer can hold a room back for hours, and a
 * result ready after the budget, or the agent's next held job, must still be found. Six reads
 * an hour, about 60 network asks: a held job never ready here costs well under a tenth of a day's.
 */
export const ROOM_RESULT_SLOW_MS = 10 * 60_000;
/** How long after a wallet event the watch looks. */
export const EVENT_SETTLE_MS = 3_000;
/**
 * Events can come in a stream, and each look reads the wallet's overview, which asks the network
 * about every agent (money review 14). A stream starts a look at most once every EVENT_LOOK_GAP_MS.
 */
export const EVENT_LOOK_GAP_MS = 20_000;

/** A no is kept for one job's one result: a revised result is a new question. */
function declinedKey(agent: string, task: string, claim: string | undefined, result: string | null): string {
  return JSON.stringify([agent, task, claim, result]);
}

/** The agent whose own job a wallet job id names (`earn_<agent>_<task>`), or null for any other job. */
export function workerOfJob(jobId: string): string | null {
  return /^earn_(.+)_[1-9A-HJ-NP-Za-km-z]{32,44}$/.exec(jobId)?.[1] ?? null;
}

export function createRoomResultWatch(deps: RoomResultWatchDeps) {
  const now = deps.now ?? Date.now;
  const every = deps.everyMs ?? ROOM_RESULT_EVERY_MS;
  /** The wallet links a held claim to the exact Take card it signed. */
  const claimChats = new Map<string, { agent: string; task: string; chat: string }>();
  /** Take cards seen waiting, quote id to agent: one that leaves the list may mean a new held job. */
  const claimsSeen = new Map<string, string>();
  /** The submit cards this watch asked for: quote id to task and when it runs out. */
  const raised = new Map<string, RaisedCard>();
  const made = deps.madeCards ?? submitCardsMade;
  // A lapse waits for a press. A manual replacement can itself be answered or lapse.
  const lapsed = new Set<string>();
  /** Jobs whose Submit card the person declined: not asked again. */
  const declined = new Set<string>();
  /** Each agent's held job: which one, since when this watch reads it, and when it last did. */
  const reads = new Map<string, {
    task: string | null; claimId?: string; used: number; last: number; enabled?: boolean; endsAt?: number;
    // The failed answer and the job event may arrive in either order. Keep
    // both until the next allowed read, then consume them together.
    failedSubmit?: "failed" | "unconfirmed" | "ready"; changed?: boolean;
  }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let normalAt = Infinity;
  let retryAt = 0;
  let queue: Promise<void> = Promise.resolve();
  let again = false;
  let disposed = false;

  /** The chat that took a job: seen on its pending claim card, else noted when its claim quote was asked (rt15-a 4). */
  const chatOfJob = (agent: string, job: WorkScope): string | undefined => {
    if (!job.claimId || !job.roomResult || personal(job)) return;
    const take = claimChats.get(job.claimId);
    return take && take.agent === agent && take.task === job.task ? take.chat :
      deps.cards.sessionOfJob?.(job.task, agent, job.claimId);
  };
  const arm = (): void => {
    clearTimeout(timer);
    if (disposed) return;
    const at = Math.max(retryAt, normalAt);
    if (!Number.isFinite(at)) return;
    timer = setTimeout(() => void check(), Math.min(2 ** 31 - 1, Math.max(1_000, at - now())));
    timer.unref?.();
  };

  const result = async <T>(method: string, params: object): Promise<T | null> => {
    const answer = await deps.call(method, params);
    if (answer.ok) return answer.result as T;
    const until = (answer.error as { retryAt?: number } | undefined)?.retryAt;
    if (typeof until === "number" && Number.isFinite(until)) {
      retryAt = Math.max(retryAt, until);
      // Do not start the next read in this look during a wallet pause.
      if (retryAt > now()) throw new Error("The connection is paused.");
    }
    return null;
  };

  // A failed read must not stop the watch. Respect a wallet pause before looking again.
  const look = async (): Promise<void> => {
    if (disposed || now() < retryAt) return;
    clearTimeout(timer);
    normalAt = Infinity;
    try { await lookOnce(); } catch { normalAt = retryAt > now() ? retryAt : now() + ROOM_RESULT_SLOW_MS; }
    finally { arm(); }
  };

  const lookOnce = async (): Promise<void> => {
    if (disposed) return;
    const overview = await result<{ readonly agents?: readonly AgentView[]; capabilities?: string[] }>("overview", {});
    const listed = overview && await result<readonly WorkerQuote[]>("work.pending", {});
    if (overview === null || listed === null) { normalAt = now() + ROOM_RESULT_SLOW_MS; return; }
    const clock = now();
    const pending = listed.filter(quote => quote.action !== "submit" || quote.expiresAt > clock);
    for (const [id, card] of made) if (!raised.has(id)) raised.set(id, card);
    made.clear();
    for (const quote of pending) {
      const chat = deps.cards.sessionOf(quote.id);
      if (quote.action === "claim" && chat !== undefined) {
        claimChats.set(quote.id, { agent: quote.agentId, task: quote.job.task, chat });
        if (claimChats.size > 500) claimChats.delete(claimChats.keys().next().value!);
      }
      if (quote.action === "claim") claimsSeen.set(quote.id, quote.agentId);
    }
    // A Take card that left the list may mean a new job after an expired claim.
    // It cannot restore spent reads or shorten the minimum gap.
    for (const [id, agentId] of claimsSeen) {
      if (pending.some(quote => quote.id === id)) continue;
      claimsSeen.delete(id);
      const read = reads.get(agentId);
      if (read !== undefined && read.used < ROOM_RESULT_READS) read.endsAt = undefined;
    }
    // A no or an unanswered lapse stops automatic requests for this exact result.
    // The wallet also takes a card off the list on a yes, before the yes is sent and recorded (money
    // review 9): with no answer recorded yet the card keeps its place until it has one or runs out, so
    // no second card is raised for the same result meanwhile. A yes that failed is asked again; a result
    // sent back for a correction comes back with a new hash, and is asked about once more.
    const failedSubmits = new Set<string>();
    for (const [id, entry] of raised) {
      if (pending.some(quote => quote.id === id)) continue;
      const outcome = deps.answers.outcome(id);
      const key = declinedKey(entry.agentId, entry.task, entry.claimId, entry.result);
      if (outcome === "declined") declined.add(key);
      if (outcome === "failed") {
        lapsed.delete(key);
        failedSubmits.add(declinedKey(entry.agentId, entry.task, entry.claimId, null));
      }
      if (outcome === undefined && entry.expiresAt <= clock) lapsed.add(key);
      if (outcome !== undefined || entry.expiresAt <= clock) raised.delete(id);
    }
    /** When the soonest held job may be read again, for the watch's own timer. */
    let nextRead = Infinity, longGap: number | undefined;
    /** How long after its last read within the budget a job may be read again. */
    const readGap = (used: number): number => used < ROOM_RESULT_READS / 2 ? ROOM_RESULT_GAP_MS
      : longGap ??= Math.max(ROOM_RESULT_GAP_MS, (deps.jobMs?.() ?? 0) / 60);
    for (const agent of overview.agents ?? []) {
      if (agent.earn?.heldChosenJob !== true) { reads.delete(agent.id); continue; }
      const pendingSubmit = pending.find(quote => quote.agentId === agent.id && quote.action === "submit");
      if (pendingSubmit !== undefined) {
        const read = reads.get(agent.id);
        if (read) { read.failedSubmit = undefined; read.changed = false; }
        // A pending card already has its destination. Never adopt one from Jobs or another chat.
        for (const q of pending) if (q.agentId === agent.id && !raised.has(q.id)) noteSubmitCard(q, raised);
        continue;
      }
      let read = reads.get(agent.id);
      if (read === undefined) { read = { task: null, used: 0, last: -Infinity, enabled: agent.earn?.enabled }; reads.set(agent.id, read); }
      // The person switched Earns back on: the held job gets a new budget. Nothing else refills it.
      if (read.enabled === false && agent.earn?.enabled === true) read.used = 0;
      read.enabled = agent.earn?.enabled;
      // Its claim has ended: nothing to submit for it. The agent may hold another job since, with no
      // look that saw nothing held in between (money review 14): it is read in the slow lane only,
      // until a read shows the new job.
      const ended = read.endsAt !== undefined && clock > read.endsAt;
      const slow = ended || read.used >= ROOM_RESULT_READS;
      if (read.task !== null && failedSubmits.has(declinedKey(agent.id, read.task, read.claimId, null))) read.failedSubmit = "failed";
      const verify = (read.changed && read.failedSubmit === "failed") || read.failedSubmit === "ready";
      const gap = verify ? ROOM_RESULT_GAP_MS : slow ? ROOM_RESULT_SLOW_MS : readGap(read.used);
      if (clock - read.last < gap) { nextRead = Math.min(nextRead, read.last + gap); continue; }
      read.last = clock;
      read.changed = false;
      // An unsuccessful yes can still land. If this check finds no result, wait
      // for one positive readiness signal, never another stream of job events.
      if (verify) read.failedSubmit = read.failedSubmit === "failed" ? "unconfirmed" : undefined;
      if (!slow) read.used += 1;
      let again = clock + (slow || read.used >= ROOM_RESULT_READS ? ROOM_RESULT_SLOW_MS : readGap(read.used));
      const page = await result<{ readonly held: WorkerJobView | null }>("work.list", { agentId: agent.id, resultWatch: true });
      // A read that failed, or no held view while the overview says a job is held: read again in its turn.
      if (page === null || page.held === null) { nextRead = Math.min(nextRead, again); continue; }
      const held: WorkerJobView & WorkScope = page.held;
      // Another job held since: its own budget (also learnt in the slow lane).
      if (read.task !== held.task || read.claimId !== held.claimId) {
        if (read.task !== null) { read.used = 1; again = clock + ROOM_RESULT_GAP_MS; }
        read.task = held.task;
        read.claimId = held.claimId;
        read.endsAt = undefined;
        read.changed = false;
        read.failedSubmit = undefined;
      }
      const ends = held.expiresAt ?? held.deadline;
      if (typeof ends === "number" && ends > 0) read.endsAt = ends > 1e12 ? ends : ends * 1000;
      if (held.cleanup || personal(held)) continue;
      if (!held.canSubmit) { if (!held.ownerDecision) nextRead = Math.min(nextRead, again); continue; }
      read.failedSubmit = undefined;
      const key = declinedKey(agent.id, held.task, held.claimId, held.resultHash ?? null);
      if (declined.has(key) || lapsed.has(key)) continue;
      // A card for this result is still out, or its answer is still on its way: never a second one.
      if ([...raised.values()].some(entry => entry.agentId === agent.id && entry.task === held.task && entry.claimId === held.claimId && entry.result === (held.resultHash ?? null))) continue;
      const quote = await result<WorkerQuote>("work.quote", { agentId: agent.id, task: held.task, action: "submit",
        ...(overview.capabilities?.includes("own-delivery-v2") && held.resultHash && { expectedResultHash: held.resultHash }) });
      if (quote === null || !(quote.expiresAt > now())) { nextRead = Math.min(nextRead, again); continue; }
      const job: WorkScope = quote.job;
      if (quote.agentId !== agent.id || quote.action !== "submit" || job.task !== held.task || personal(job) ||
          job.claimId !== held.claimId || (held.claimId && job.resultHash !== held.resultHash)) continue;
      made.delete(quote.id); // The host also saw this call. The watch tracks it directly.
      raised.set(quote.id, { claimId: held.claimId, agentId: agent.id, task: held.task, result: held.resultHash ?? null, expiresAt: quote.expiresAt });
      if (held.claimId && held.roomResult && job.roomResult && !(quote as WorkerQuote & { reused?: boolean }).reused) {
        deps.cards.note(quote.id, chatOfJob(agent.id, held));
      }
      deps.answers.asked(quote.id, agent.id, "submit", `Submit result: ${jobTitle(quote.job.title)}`, quote.expiresAt, workFigures(quote)?.words);
    }
    // Look again while a room works, and when a raised card runs out unanswered.
    const soonest = [...raised.values()].reduce((least, entry) => Math.min(least, entry.expiresAt + 1_000), Infinity);
    // The next allowed read: every 20 s in the budget, every 10 min past it; never sooner than `every`.
    normalAt = now() + Math.min(Math.max(nextRead - clock, every), soonest - clock);
  };

  /** Look once; a call made while a look runs gives one more look after it. */
  const check = (): Promise<void> => {
    if (again) return queue;
    again = true;
    queue = queue.then(() => { again = false; return look(); }).catch(() => {});
    return queue;
  };

  /** Events come in bursts: one look a moment after the last, and a stream starts one every EVENT_LOOK_GAP_MS at most. */
  let soon: ReturnType<typeof setTimeout> | undefined;
  let eventLook = -Infinity;
  const onEvent = (event: WalletEvent): void => {
    if (disposed) return;
    if (event.type === "job") {
      const worker = workerOfJob(event.jobId);
      const read = worker === null ? undefined : reads.get(worker);
      if (read?.task && event.jobId === `earn_${worker}_${read.task}`) read.changed = true;
    }
    if (soon !== undefined) return;
    if (event.type !== "overview" && event.type !== "job" && !(event.type === "approval" && event.approvalId.startsWith("work_"))) return;
    const wait = Math.max(EVENT_SETTLE_MS, eventLook + EVENT_LOOK_GAP_MS - now());
    soon = setTimeout(() => { soon = undefined; eventLook = now(); void check(); }, wait);
    soon.unref?.();
  };

  const ready = (job: JobView): void => {
    const read = reads.get(job.agentId);
    if (read?.failedSubmit !== "unconfirmed" || read.task !== job.task) return;
    read.failedSubmit = "ready";
    onEvent({ type: "job", jobId: job.id });
  };
  readyListeners.add(ready);
  return {
    onEvent,
    check,
    dispose(): void { disposed = true; readyListeners.delete(ready); clearTimeout(timer); clearTimeout(soon); },
  };
}
