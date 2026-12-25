/**
 * Market cards inside the chat that asked for them (product decision, 2026-11-25: "Why
 * doesn't the card appear in the same chat, like Claude Code does?"). A chat's
 * agent asks to offer a service, hire, post or claim: the card is drawn in that
 * chat's column, under the agent's turn, like a permission ask. It is the same
 * yes with the same quote id and checks as the card in Market; only where it is
 * drawn and how short it reads change. After the yes it says each step as it
 * happens, on the chat's ticker line, and ends with "Live" or what went wrong
 * with a Retry. Never a grey button and one static line.
 */

import { plainName } from "../../../../shared/strangersWords.js";
import { askedChecks } from "./askedChecks.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { MarketBoundary } from "./MarketBoundary.js";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ApprovalView, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { setupCardId, usdcMissingNote, type MarketOfferAsk, type MarketOfferOutcome, type WorkerSetupCard } from "../../../../shared/market.js";
import { STILL_SAVING } from "../../../../shared/market.js";
import { MarketError, readOfferOutcome, selectMarketJob, servicePaymentNote, useNow } from "../../market.js";
import { approvalButton, CardReadyNote, hireMovesNow, RestartMarket, useCardGuard } from "./parts.js";
import { MarketTicker } from "./MarketTicker.js";
import {
  briefReviewNote, chatOfCard, doneWords, elapsedWords, plannedSteps, POST_LIMIT_WORDS, requiredFileSettlementNote, shortApprovalCard, shortOfferCard, SLOW_STEP_MS, unpricedNote, type ShortCard,
} from "./chatCardWords.js";
import { approvalCardKey, liveApproval } from "./chatCardLive.js";
import { offerUnpriced } from "./offerUnpriced.js";
import { ChatSetupCard, ChatWorkCard } from "./ChatWorkCards.js";
import { approvalResult, chatCardRecords, chatCardRecordWords, marketAnswer, marketAnswerWords, noteChatCard, noteChatCardAway, noteChatCardOutcome, noteWorkJobs } from "./chatCardRecords.js";
import { dismissedWork, workSlot } from "./workQuoteExpiry.js";
import { readableText } from "../../../../shared/exactText.js";
import { ApprovalText } from "../approvalText.js";
import { workJobId, workLaterWords } from "./workLaterWords.js";
import { buyerLaterWords } from "./buyerLaterWords.js";
import { noteBuyerCardJob, noteBuyerJobs } from "./chatCardRecords.js";
import "./chat-cards.css";

/** What a chat needs to draw its own cards: the queue, which chat asked for each, and the answers. */
export interface MarketChatCards {
  readonly approvals: readonly ApprovalView[];
  readonly offerAsks: readonly MarketOfferAsk[];
  readonly workAsks: readonly WorkerQuote[];
  /** Worker setups waiting for a yes: each is drawn in the chat whose agent asked (`setup:<agent id>`). */
  readonly workerSetup?: readonly WorkerSetupCard[];
  /** Card id to the chat that asked for it (`agenc:market:chatCards`). */
  readonly chats: Readonly<Record<string, string>>;
  /** The agents' jobs (Working on): a worker card says what became of its job (rt15-c 4). */
  readonly working?: readonly JobView[];
  /** Agent id to its name, so a worker card's record says whose it was ("My assistant asked to take ...", rt16-a 4). */
  readonly agentNames?: Readonly<Record<string, string>>;
  /** The person's and agents' bought jobs (Paying for): a hire or post card says what became of its job (rt16-b bug 4). */
  readonly buying?: readonly JobView[];
  readonly decide: (approvalId: string, approve: boolean) => Promise<JobView | void>;
  readonly decideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void | "under-way">;
  readonly openMarket: () => void;
}

export const MarketChatCardsContext = createContext<MarketChatCards | null>(null);

/** A worker setup card's id in the chat map (`workerSetupCardId` in `chatCards.ts`). */
export function workerSetupChatId(agentId: string): string {
  return `setup:${agentId}`;
}

/** The card the notice over another screen asked to show: scrolled into view once its chat draws it. */
let focusWanted: string | null = null;
export function focusChatCard(id: string, tries = 30): void {
  focusWanted = id;
  setTimeout(() => {
    if (focusWanted !== id) return;
    const card = document.querySelector<HTMLElement>(`[data-chat-market-card="${CSS.escape(id)}"]`);
    if (card === null) {
      if (tries > 0) focusChatCard(id, tries - 1);
      return;
    }
    focusWanted = null;
    card.scrollIntoView({ block: "center" });
    card.focus({ preventScroll: true });
  }, 100);
}

/** How each card's yes ended, kept across the chat being closed and opened again. */
const finished = new Map<string, MarketOfferOutcome>();

/** A stale chat map can outlive the host. A Jobs draft never belongs in it. */
function chatWork(quote: WorkerQuote): boolean {
  if (dismissedWork.has(quote.id)) return false;
  const job = quote.job as WorkerQuote["job"] & { jobsOnly?: boolean; proposal?: boolean; ownDeliveryText?: string };
  return quote.action !== "submit" || (!job.jobsOnly && (job.ownDeliveryText === undefined || job.proposal === true));
}

/** A card's ids, in the order the chat shows them. */
export function chatCardIds(cards: MarketChatCards, sessionId: string): {
  readonly approvals: readonly ApprovalView[];
  readonly offers: readonly MarketOfferAsk[];
  readonly work: readonly WorkerQuote[];
  readonly setup: readonly WorkerSetupCard[];
} {
  return {
    setup: (cards.workerSetup ?? []).filter((card) => chatOfCard(workerSetupChatId(card.agentId), cards.chats) === sessionId),
    approvals: cards.approvals.filter((approval) => chatOfCard(approval.id, cards.chats) === sessionId),
    offers: cards.offerAsks.filter((ask) => chatOfCard(ask.id, cards.chats, ask) === sessionId),
    work: cards.workAsks.filter((quote) => chatWork(quote) && chatOfCard(quote.id, cards.chats) === sessionId),
  };
}

type KeptCards = { readonly session: string; readonly offers: readonly MarketOfferAsk[]; readonly approvals: readonly ApprovalView[]; readonly work?: readonly WorkerQuote[]; readonly setup?: readonly WorkerSetupCard[] };
/** What each chat kept on screen, so a turn's block drawn again (a new turn moved it) still has its cards. */
const keptCards = new Map<string, KeptCards>();

/**
 * Keeps every hire and request card a chat's agent asked for, whether or not that chat is on screen (rt14-c bug 4:
 * a Claude Code chat's hire card came and was approved in Market's Waiting for you while Home was open, and the
 * chat then had no card and no "Approved in Market" line). Called with each new set of queued cards.
 */
export function keepChatCards(cards: MarketChatCards): void {
  // rt16-a 4: a worker card is recorded for its chat even when that chat is not on screen while it waits, with
  // the job's title and the agent's name, so its record says what it was about and whose it was.
  for (const quote of cards.workAsks) {
    if (!chatWork(quote)) continue;
    const session = chatOfCard(quote.id, cards.chats);
    if (session === undefined) continue;
    // Market can replace and answer a card while its chat is away. Do not keep the old id beside its record.
    const kept = keptCards.get(session);
    if (kept?.work && workSlot(quote) !== quote.id) {
      keptCards.set(session, { ...kept, work: kept.work.filter(old => old.id === quote.id || workSlot(old) !== workSlot(quote)) });
    }
    noteChatCardAway(session, { id: quote.id, title: recordTitle({ kind: "work", quote, agentName: cards.agentNames?.[quote.agentId] }),
      expiresAt: quote.expiresAt, job: workJobId(quote.agentId, quote.job.task), action: quote.action });
  }
  for (const setup of cards.workerSetup ?? []) {
    const session = chatOfCard(workerSetupChatId(setup.agentId), cards.chats);
    if (session !== undefined) noteChatCardAway(session, { id: workerSetupChatId(setup.agentId), title: recordTitle({ kind: "setup", setup }) });
  }
  // A worker card's record says what became of its job, whether or not its chat is on screen (rt15-c 4).
  const working = cards.working ?? [];
  noteWorkJobs(working, (action, jobId) => workLaterWords(action, working.find((job) => job.id === jobId)));
  // A hire or post card's record says what became of its job too (rt16-b bug 4).
  const buying = cards.buying ?? [];
  noteBuyerJobs(buying, (jobId) => buyerLaterWords(buying.find((job) => job.id === jobId)));
  for (const approval of cards.approvals) {
    if (approval.jobId) noteBuyerCardJob(approval.id, approval.jobId);
    const session = chatOfCard(approval.id, cards.chats);
    if (session === undefined) continue;
    noteChatCardAway(session, { id: approval.id, title: recordTitle({ kind: "approval", approval }), expiresAt: approval.expiresAt });
    const before = keptCards.get(session) ?? { session, offers: [], approvals: [] };
    if (before.approvals.some((one) => one.id === approval.id)) continue;
    keptCards.set(session, { ...before, approvals: [...before.approvals, approval].sort((a, b) => a.createdAt - b.createdAt) });
  }
}

/** Test seam: forget the cards every chat kept this run. */
export function resetKeptChatCardsForTest(): void {
  keptCards.clear();
}

/** A request ends after 30 minutes with no answer (`marketOffers.ts`). */
const OFFER_ASK_MS = 30 * 60_000;

/** Words of a request in a card's one-line record. */
const RECORD_REQUEST_WORDS = 12;

/** The request's own words, short and without its end mark: "One short sentence about the sea". */
export function recordRequestWords(request: string | null | undefined): string | null {
  const text = plainName(request ?? "");
  if (text === "") return null;
  const words = text.split(" ");
  const cut = words.length > RECORD_REQUEST_WORDS ? `${words.slice(0, RECORD_REQUEST_WORDS).join(" ").replace(/[.,;:!?]+$/u, "")}...` : text.replace(/[.!?]+$/u, "");
  return cut === "" ? null : cut;
}

/** The short words a card is remembered by: who asked, what, and its price. */
function recordTitle(card: { readonly kind: "approval"; readonly approval: ApprovalView } | { readonly kind: "offer"; readonly ask: MarketOfferAsk }
  | { readonly kind: "work"; readonly quote: WorkerQuote; readonly agentName?: string | undefined } | { readonly kind: "setup"; readonly setup: WorkerSetupCard }): string {
  if (card.kind === "approval") {
    const { approval } = card;
    const price = shortApprovalCard(approval).price;
    const what = approval.service === null ? `post a ${approval.contestCosts ? "contest" : "request"}` : `hire ${approval.service.name}`;
    // What was asked, so two posts of the same price read apart after a relaunch (rt14-b).
    const asked = recordRequestWords(approval.request);
    return `${approval.agentName} asked to ${what}${price !== null ? ` for ${price}` : ""}${asked !== null ? `: ${asked}` : ""}`;
  }
  if (card.kind === "offer") {
    const { ask } = card;
    const price = shortOfferCard(ask).price;
    return `${ask.agentName} ${OFFER_ASKS[ask.kind](ask.name).replace(/^wants to /, "asked to ")}${price !== null ? ` at ${price}` : ""}`;
  }
  if (card.kind === "work") {
    const verb = card.quote.action === "claim" ? "take a paid job" : card.quote.action === "submit" ? "hand in a paid job" : "give a paid job back";
    // rt16-a 4: whose it was and what it was about, the same before and after a relaunch.
    const who = card.agentName?.trim() || "Your agent";
    const what = recordRequestWords(jobTitle(card.quote.job.title));
    return `${who} asked to ${verb}${what !== null ? `: ${what}` : ""}`;
  }
  // Named as the other records are (real test 7: "Your agent asked to set up" beside "My assistant asked to ...").
  return `${card.setup.name} asked to set up for paid jobs`;
}

/**
 * Every Market card this chat's agent asked for. With `at`, only the cards of that turn (the turn that began with
 * that user message, null for before the first), and with `last` also every card whose turn is not on screen: each
 * card stays after the turn that asked for it. Without `at`, every card, as before.
 */
/** A chat message's id without the prefix of the layer that drew it (`user-`, `message-`). */
export function messageKey(id: string): string {
  return id.replace(/^(?:user|message)-/, "");
}

export function ChatMarketCards(props: ChatMarketCardsProps): ReactNode {
  return <MarketBoundary what="A card of Market" of={useContext(MarketChatCardsContext)}><CardsOfChat {...props} /></MarketBoundary>;
}

interface ChatMarketCardsProps {
  readonly sessionId: string;
  readonly at?: string | null;
  readonly last?: boolean;
  /** The chat's user messages on screen, in order. */
  readonly userIds?: readonly string[];
  /** The newest user message: a card seen first now belongs to its turn. */
  readonly latestUserId?: string | null;
}

function CardsOfChat({ sessionId, at, last = false, userIds, latestUserId }: ChatMarketCardsProps): ReactNode {
  const cards = useContext(MarketChatCardsContext);
  // A card stays where it was after its request leaves the queue, so its end ("Live", or what went wrong) is read here.
  const [kept, setKeptState] = useState<KeptCards>(() => keptCards.get(sessionId) ?? { session: sessionId, offers: [], approvals: [] });
  const setKept = (next: (before: KeptCards) => KeptCards): void => setKeptState((before) => {
    const value = next(keptCards.get(sessionId) ?? before);
    keptCards.set(value.session, value);
    return value;
  });
  const mine = cards === null ? null : chatCardIds(cards, sessionId);
  const offerKey = mine?.offers.map((ask) => `${ask.id}:${ask.progress ?? ""}:${ask.quote?.quoteId ?? ""}`).join("|") ?? "";
  const approvalKey = mine === null ? "" : approvalCardKey(mine.approvals);
  const workKey = mine === null ? "" : [...mine.work.map((quote) => quote.id), ...mine.setup.map((card) => `${setupCardId(card)}:${card.preparing === true}:${card.problem ?? ""}:${card.paid?.signIn === true}`)].join("|");
  useEffect(() => {
    if (mine === null) return;
    setKept((before) => {
      const base = before.session === sessionId ? before : { session: sessionId, offers: [], approvals: [] };
      const offers = [...base.offers.filter((ask) => !mine.offers.some((now) => now.id === ask.id)), ...mine.offers].sort((a, b) => a.createdAt - b.createdAt);
      const approvals = [...base.approvals.filter((one) => !mine.approvals.some((now) => now.id === one.id)), ...mine.approvals].sort((a, b) => a.createdAt - b.createdAt);
      // A worker card stays too after its yes, so its end is read where it was asked (real test 4).
      const work = [...(base.work ?? []).filter((quote) => !dismissedWork.has(quote.id) && !mine.work.some((now) => workSlot(now) === workSlot(quote))), ...mine.work];
      const setup = [...(base.setup ?? []).filter((card) => !mine.setup.some((now) => now.agentId === card.agentId)), ...mine.setup];
      return { session: sessionId, offers, approvals, work, setup };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, offerKey, approvalKey, workKey]);
  if (cards === null || mine === null) return null;
  // What this chat kept, with what waits now in its place, from the first draw on (before the effect keeps it).
  const base = kept.session === sessionId ? kept : keptCards.get(sessionId);
  const offers = [...(base?.offers ?? []).filter((ask) => !mine.offers.some((now) => now.id === ask.id)), ...mine.offers].sort((a, b) => a.createdAt - b.createdAt);
  const approvals = [...(base?.approvals ?? []).filter((one) => !mine.approvals.some((now) => now.id === one.id)), ...mine.approvals].sort((a, b) => a.createdAt - b.createdAt);
  const work = [...(base?.work ?? []).filter((quote) => !dismissedWork.has(quote.id) && !mine.work.some((now) => workSlot(now) === workSlot(quote))), ...mine.work];
  const setup = [...(base?.setup ?? []).filter((card) => !mine.setup.some((now) => now.agentId === card.agentId)), ...mine.setup];
  // Where each card goes: the turn it was first seen in, kept across relaunches (`chatCardRecords.ts`).
  const latest = latestUserId === undefined ? (userIds?.at(-1) ?? null) : latestUserId;
  // A message keeps its place under its own id: Desktop's copy of a sent message is `user-<id>`, the same
  // message read back from Core after a relaunch `message-<id>` (real test 6 B 1: every record fell to the last turn).
  const keys = (userIds ?? []).map(messageKey);
  const atKey = at === undefined || at === null ? at : messageKey(at);
  const turnOf = (anchor: string | null): string | null | undefined =>
    anchor !== null && keys.includes(messageKey(anchor)) ? messageKey(anchor) : anchor === null && keys.length > 0 ? null : undefined;
  const placed = (id: string, title: string, expiresAt?: number, ask?: string): boolean => {
    const anchor = noteChatCard(sessionId, { id, title, expiresAt, ...(ask !== undefined && { ask }) }, latest);
    if (at === undefined) return true;
    const shown = turnOf(anchor);
    return shown === undefined ? last : shown === atKey;
  };
  const shownApprovals = approvals.filter((approval) => {
    const shown = placed(approval.id, recordTitle({ kind: "approval", approval }), approval.expiresAt);
    if (approval.jobId) noteBuyerCardJob(approval.id, approval.jobId);
    return shown;
  });
  const shownOffers = offers.filter((ask) => placed(ask.id, recordTitle({ kind: "offer", ask }), ask.createdAt + OFFER_ASK_MS));
  // A card with a quote gets another id when its quote is renewed. One without is another card then.
  const shownSetup = setup.filter((card) => placed(workerSetupChatId(card.agentId), recordTitle({ kind: "setup", setup: card }), undefined, card.funding === null ? setupCardId(card) : undefined));
  const placedWork = (quote: WorkerQuote): boolean => {
    const anchor = noteChatCard(sessionId, { id: quote.id, title: recordTitle({ kind: "work", quote, agentName: cards.agentNames?.[quote.agentId] }), expiresAt: quote.expiresAt,
      job: workJobId(quote.agentId, quote.job.task), action: quote.action }, latest);
    if (at === undefined) return true;
    const shown = turnOf(anchor);
    return shown === undefined ? last : shown === atKey;
  };
  const shownWork = work.filter(placedWork);
  // Stored records outside the live queue can only supply history, never a button.
  const onScreen = new Set([...approvals.map((one) => one.id), ...offers.map((one) => one.id), ...setup.map((one) => workerSetupChatId(one.agentId)), ...work.map((one) => one.id)]);
  // A record kept while this chat was away and no longer waiting takes its place now, as a card seen first now would.
  for (const record of chatCardRecords(sessionId)) {
    if (record.unplaced === true && !onScreen.has(record.id)) {
      noteChatCard(sessionId, { id: record.id, title: record.title, ...(record.job !== undefined ? { job: record.job } : {}),
        ...(record.action !== undefined ? { action: record.action } : {}) }, latest);
    }
  }
  const past = chatCardRecords(sessionId).filter((record) => {
    if (onScreen.has(record.id)) return false;
    if (at === undefined) return true;
    const shown = turnOf(record.anchor);
    return shown === undefined ? last : shown === atKey;
  });
  if (shownOffers.length === 0 && shownApprovals.length === 0 && shownWork.length === 0 && shownSetup.length === 0 && past.length === 0) return null;
  // rt17-b 4: records and live cards keep the order their cards came in (the order of this chat's records, which is
  // also the order after a relaunch), so a hand-in record noted while the chat was away never sits above its Take card.
  const order = new Map(chatCardRecords(sessionId).map((record, index) => [record.id, index]));
  const drawn: { readonly id: string; readonly node: ReactNode }[] = [
    ...past.map((record) => ({ id: record.id, node: (
      <p key={record.id} className="chat-market-ended market-muted" data-chat-market-card={record.id} data-chat-market-record="">{chatCardRecordWords(record)}</p>
    ) })),
    ...shownApprovals.map((approval) => {
      const waiting = mine.approvals.some((now) => now.id === approval.id);
      return { id: approval.id, node: <ChatApprovalCard key={approval.id} approval={liveApproval(approval, mine.approvals)} waiting={waiting}
        job={cards.buying?.find((one) => one.id === approval.jobId)}
        onDecide={(approve) => cards.decide(approval.id, approve)} onOpenMarket={cards.openMarket} /> };
    }),
    ...shownOffers.map((ask) => {
      const current = mine.offers.find((now) => now.id === ask.id);
      return { id: ask.id, node: <ChatOfferCard key={ask.id} ask={current ?? ask} waiting={current !== undefined}
        onDecide={(approve) => cards.decideOffer(ask.id, approve, (current ?? ask).quote?.quoteId)} onOpenMarket={cards.openMarket} /> };
    }),
    ...shownSetup.map((card) => {
      const current = mine.setup.find((now) => now.agentId === card.agentId);
      return { id: workerSetupChatId(card.agentId), node: <ChatSetupCard key={`${card.agentId}:${setupCardId(current ?? card)}`} card={current ?? card} waiting={current !== undefined}
        chatId={workerSetupChatId(card.agentId)} onOpenMarket={cards.openMarket} /> };
    }),
    ...shownWork.map((quote) => ({ id: quote.id, node: (
      <ChatWorkCard key={quote.id} quote={quote} name={cards.agentNames?.[quote.agentId]} waiting={mine.work.some((now) => now.id === quote.id)} onOpenMarket={cards.openMarket}
        job={cards.working?.find((one) => one.id === workJobId(quote.agentId, quote.job.task))} />
    ) })),
  ];
  const place = (id: string): number => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return (
    <div className="chat-market-cards" data-timeline="market-cards">
      {[...drawn].sort((a, b) => place(a.id) - place(b.id)).map((entry) => entry.node)}
    </div>
  );
}

/** The short lines every chat card leads with. */
function ShortFigures({ card }: { readonly card: ShortCard }): ReactNode {
  return (
    <>
      <dl className="chat-market-lead">
        {card.price !== null && <div><dt>{card.priceLabel}</dt><dd>{card.price}</dd></div>}
        {card.delivery !== null && <div><dt>Delivery</dt><dd>{card.delivery}</dd></div>}
      </dl>
      {card.total !== null && <p className="chat-market-total">{card.total}</p>}
      {card.lines.length > 0 && (
        <dl className="market-costs chat-market-lines">
          {card.lines.map((entry) => <div key={entry.label} className={entry.part ? "part" : undefined}><dt>{entry.label}</dt><dd>{entry.amount}</dd></div>)}
        </dl>
      )}
    </>
  );
}

function Details({ card, children }: { readonly card: ShortCard; readonly children?: ReactNode }): ReactNode {
  if (card.details.length === 0 && children === undefined) return null;
  return (
    <details className="market-details chat-market-details">
      <summary>Details</summary>
      {children}
      <dl className="market-costs">
        {card.details.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
      </dl>
    </details>
  );
}

type Phase =
  | { readonly kind: "asking" }
  | { readonly kind: "working"; readonly since: number }
  | { readonly kind: "done"; readonly words: string; readonly pending?: true }
  | { readonly kind: "failed"; readonly message: string; readonly code: string | null; readonly reached: number };

/** Where the steps are: which step the main process's latest word names. */
function stepIndex(steps: readonly string[], progress: string | undefined): number {
  if (progress === undefined) return 0;
  const word = progress.toLowerCase();
  const at = (pick: (step: string) => boolean): number => steps.findIndex((step) => pick(step.toLowerCase()));
  if (word.includes("publishing") || word.includes("saving the change")) return Math.max(0, steps.length - 1);
  if (word.includes("download")) return Math.max(0, at((step) => step.includes("download")));
  if (word.includes("job room") || word.includes("room")) return Math.max(0, at((step) => step.includes("room")));
  if (word.includes("take jobs")) return Math.max(0, at((step) => step.includes("take jobs")));
  return 0;
}

/** The steps after a yes: done ones, the one under way on the ticker line, and the ones still to come. */
function Steps({ steps, current, since, note, failedAt }: {
  readonly steps: readonly string[];
  readonly current: number;
  readonly since: number;
  readonly note?: string | undefined;
  readonly failedAt?: number;
}): ReactNode {
  const now = useNow(1000);
  const [stepSince, setStepSince] = useState({ step: current, at: since });
  useEffect(() => {
    setStepSince((before) => before.step === current ? before : { step: current, at: Date.now() });
  }, [current]);
  const running = now - stepSince.at;
  return (
    <ol className="chat-market-steps" aria-label="Steps">
      {steps.map((step, index) => {
        const state = failedAt !== undefined ? (index < failedAt ? "done" : index === failedAt ? "failed" : "not-done")
          : index < current ? "done" : index === current ? "now" : "next";
        return (
          <li key={step} className={`chat-market-step ${state}`} data-step={state}>
            {state === "now" ? (
              <span role="status">
                <MarketTicker text={step.toLowerCase()} />
                <span className="market-muted"> {elapsedWords(running)}</span>
                {running >= SLOW_STEP_MS && <span className="chat-market-slow"> This is taking longer than usual. It keeps going; you can leave this chat and come back.</span>}
                {note !== undefined && note.toLowerCase().replace(/\.$/, "") !== step.toLowerCase() && <span className="market-muted"> {note}</span>}
              </span>
            ) : (
              <span>{state === "done" ? "Done: " : state === "failed" ? "Stopped at: " : state === "not-done" ? "Not done: " : "Next: "}{step}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** How long an under-way change is waited for before the card offers to restart Market. */
const UNDER_WAY_RESTART_MS = 5 * 60_000;

const OFFER_ASKS: Record<MarketOfferAsk["kind"], (name: string) => string> = {
  new: (name) => `wants to offer ${name}`,
  terms: (name) => `wants to change the terms of ${name}`,
  words: (name) => `wants new words for ${name}`,
  delivery: (name) => `wants a new delivery time for ${name}`,
  price: (name) => `wants a new price for ${name}`,
  back: (name) => `wants to put ${name} back on offer`,
  pause: (name) => `wants to take ${name} off offer`,
  retire: (name) => `wants to retire ${name}`,
};
const OFFER_YES: Record<MarketOfferAsk["kind"], string> = {
  new: "Offer it", terms: "Save the new terms", words: "Save the new words", delivery: "Save the delivery time",
  price: "Save the new price", back: "Offer it again", pause: "Take it off offer", retire: "Retire it",
};

/** A change to one of the chat's agent's services, in the chat. */
export function ChatOfferCard({ ask, waiting, onDecide, onOpenMarket }: {
  readonly ask: MarketOfferAsk;
  /** False once the request left the queue: the card keeps its end. */
  readonly waiting: boolean;
  readonly onDecide: (approve: boolean) => Promise<void | "under-way">;
  readonly onOpenMarket: () => void;
}): ReactNode {
  const guard = useCardGuard();
  const ended = finished.get(ask.id);
  // A card drawn again (another chat and back, a reload) while its yes is under way picks up there: no buttons, the note,
  // and the outcome when the request ends.
  const [phase, setPhase] = useState<Phase>(ended ? (ended.ok ? { kind: "done", words: ended.words, pending: ended.pending } : { kind: "failed", message: ended.words, code: null, reached: 0 })
    : ask.underWay === true ? { kind: "working", since: ask.underWaySince ?? Date.now() } : { kind: "asking" });
  const [declined, setDeclined] = useState(false);
  const steps = plannedSteps(ask);
  const reached = useRef(0);
  const current = phase.kind === "working" ? Math.max(reached.current, stepIndex(steps, ask.progress)) : reached.current;
  if (phase.kind === "working") reached.current = current;
  const card = shortOfferCard(ask);
  const now = useNow(15_000);
  const stale = ask.funding !== null && now >= ask.funding.expiresAt;
  const unpriced = offerUnpriced(ask);
  // A yes Market is still working on (a listing's check takes minutes): the card stays under way, never "Stopped at" with a Retry,
  // and ends with what the change comes to. `viewUnderWay` is what the request itself said; `underWayAnswer` what the yes was told.
  const viewUnderWay = useRef(false);
  const underWayAnswer = useRef(false);
  if (ask.underWay === true) viewUnderWay.current = true;
  /** The change went through. A service that is not on offer yet is never called live, and its past card keeps no reason that ends. */
  const done = (outcome: MarketOfferOutcome): void => {
    const live = (ask.kind === "new" || ask.kind === "back") && outcome.pending !== true;
    finished.set(ask.id, outcome);
    noteChatCardOutcome(ask.id, live ? "live" : "answered", outcome.pending === true ? undefined : outcome.words);
    setPhase({ kind: "done", words: outcome.words, pending: outcome.pending });
  };
  const yes = async (): Promise<void> => {
    if (!guard.take()) return;
    reached.current = 0;
    viewUnderWay.current = false;
    underWayAnswer.current = false;
    setPhase({ kind: "working", since: Date.now() });
    try {
      if (await onDecide(true) === "under-way") {
        underWayAnswer.current = true;
        return;
      }
      const told = ask.kind === "new" || ask.kind === "back" ? await readOfferOutcome(ask.id) : null;
      done(told?.ok === true && told.pending === true ? told : { ok: true, words: doneWords(ask) });
    } catch (failure) {
      setPhase({
        kind: "failed",
        message: failure instanceof Error ? failure.message : "That did not work. Try again.",
        code: failure instanceof MarketError ? failure.code : null,
        reached: reached.current,
      });
    } finally {
      guard.answered();
    }
  };
  const no = async (): Promise<void> => {
    if (!guard.take()) return;
    try {
      await onDecide(false);
      setDeclined(true);
      finished.set(ask.id, { ok: false, words: ask.preparingRoom ? "Setup cancelled." : "You said no. Nothing was sent." });
      noteChatCardOutcome(ask.id, "declined", ask.preparingRoom ? "Setup cancelled." : undefined);
    } catch (failure) {
      setPhase({ kind: "failed", message: failure instanceof Error ? failure.message : "That did not work. Try again.", code: null, reached: reached.current });
    } finally {
      guard.answered();
    }
  };
  // The request left the queue while its yes was under way: what the change came to is told by the main process.
  useEffect(() => {
    if (phase.kind !== "working" || waiting || !(underWayAnswer.current || viewUnderWay.current)) return undefined;
    let live = true;
    void readOfferOutcome(ask.id).then((outcome) => {
      if (!live) return;
      const last = Math.max(0, steps.length - 1);
      if (outcome === null) {
        setPhase({ kind: "failed", message: "This request ended. Check the service in Market.", code: null, reached: last });
      } else if (outcome.ok) {
        done(outcome);
      } else {
        finished.set(ask.id, { ok: false, words: outcome.words });
        setPhase({ kind: "failed", message: outcome.words, code: null, reached: last });
      }
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind, waiting, ask.id]);
  // Not on offer yet: read again until it is, or until Market says why it stopped.
  const waits = phase.kind === "done" && phase.pending === true ? phase.words : null;
  useEffect(() => {
    if (waits === null) return undefined;
    let live = true;
    void readOfferOutcome(ask.id).then((outcome) => {
      if (live && outcome?.ok === true && (outcome.pending !== true || outcome.words !== waits)) done(outcome);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waits, now, ask.id]);
  // Market refused after the wait: the request is back with the reason, and Retry is offered as for any refusal.
  useEffect(() => {
    if (phase.kind !== "working" || !waiting || ask.underWay === true || !viewUnderWay.current) return;
    viewUnderWay.current = false;
    underWayAnswer.current = false;
    setPhase({ kind: "failed", message: ask.progress ?? "That did not work. Try again.", code: null, reached: Math.max(0, steps.length - 1) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind, waiting, ask.underWay, ask.progress]);
  // A request that left the queue with no yes from this card (a no, a lapse, another screen's answer) says only that.
  if (!waiting && phase.kind === "asking") {
    return <p className="chat-market-ended market-muted" data-chat-market-card={ask.id}>{declined || ended ? (ended?.words ?? "You said no. Nothing was sent.") : `${ask.name}: this is no longer waiting for you.`}</p>;
  }
  return (
    <article className="market-approval chat-market-card" data-chat-market-card={ask.id} tabIndex={-1} aria-label={`${ask.agentName} ${OFFER_ASKS[ask.kind](ask.name)}`}>
      <p className="market-approval-ask"><strong>{ask.agentName}</strong> {OFFER_ASKS[ask.kind](ask.name)}</p>
      <ApprovalText prose className="market-request" text={ask.description} />
      <ShortFigures card={card} />
      {ask.roomSetup && <p className="market-muted">{ask.roomSetup.downloadBytes > 0 ? "Downloads the job room once. " : ""}Paid hires run in a sealed job room, away from your files.{ask.roomSetup.switchOn ? " Turns on Take jobs for this computer." : ""}</p>}
      {ask.funding?.approvalText != null && phase.kind === "asking" && <p className="market-warn">{ask.funding.approvalText}</p>}
      {phase.kind === "asking" && usdcMissingNote(ask.quote) !== null && <p className="market-warn">{usdcMissingNote(ask.quote)}</p>}
      {stale && phase.kind === "asking" && <p className="market-muted">These figures are a few minutes old. Saying yes reads them again first.</p>}
      {/* What a yes makes public is said before every yes: while it is asked, and with a Retry while it still waits. Once
          done, the outcome says whether it is listed (0.1.19 rounds 2 and 3). */}
      <Details card={card}>{ask.note !== null && <p className="market-muted">{ask.note}</p>}{(phase.kind === "asking" || (phase.kind === "failed" && waiting)) && <p className="market-muted">Anyone can read its name, description and price.</p>}</Details>
      {phase.kind === "working" && <Steps steps={steps} current={current} since={phase.since} note={ask.progress} />}
      {phase.kind === "working" && ask.underWay === true && Date.now() - (ask.underWaySince ?? phase.since) >= UNDER_WAY_RESTART_MS && (
        <>
          <p className="market-muted">If Market does not finish, restarting it ends the wait. Nothing is sent again.</p>
          <RestartMarket />
        </>
      )}
      {phase.kind === "done" && (
        <p className="chat-market-done" role="status">
          {phase.words}{" "}
          <button type="button" className="market-link" onClick={onOpenMarket}>{ask.kind === "new" || ask.kind === "back" ? "See the service in Market" : "Open Market"}</button>
        </p>
      )}
      {phase.kind === "failed" && (
        <>
          <Steps steps={steps} current={phase.reached} since={Date.now()} failedAt={phase.reached} />
          <p className="market-error" role="alert">{phase.message}</p>
          {phase.code === STILL_SAVING && <RestartMarket />}
        </>
      )}
      {phase.kind !== "done" && (waiting || phase.kind === "working") && (
        <div className="market-actions">
          {phase.kind !== "working" && (
            <button type="button" className="market-button market-button-primary" disabled={!guard.settled || unpriced || ask.preparingRoom === true} onClick={() => void yes()}>
              {unpriced ? "Cost unavailable" : phase.kind === "failed" ? "Retry" : OFFER_YES[ask.kind]}
            </button>
          )}
          {(phase.kind !== "working" || ask.preparingRoom === true) && (
            <button type="button" className="market-button" disabled={!guard.settled} onClick={() => void no()}>
              {ask.preparingRoom ? "Cancel setup" : "No thanks"}
            </button>
          )}
          {phase.kind !== "working" && <CardReadyNote guard={guard} />}
        </div>
      )}
      {phase.kind === "failed" && !waiting && <p className="market-muted">This request ended. Ask the agent again to try once more.</p>}
    </article>
  );
}

/** A hire or a request the chat's agent wants, in the chat. */
export function ChatApprovalCard({ approval, waiting, job, onDecide, onOpenMarket }: {
  readonly approval: ApprovalView;
  readonly waiting: boolean;
  /** The job this card asked for, once the wallet lists it (Paying for). */
  readonly job?: JobView | undefined;
  readonly onDecide: (approve: boolean) => Promise<JobView | void>;
  readonly onOpenMarket: () => void;
}): ReactNode {
  const guard = useCardGuard();
  const ended = finished.get(approval.id);
  const [phase, setPhase] = useState<Phase>(ended ? (ended.ok ? { kind: "done", words: ended.words } : { kind: "failed", message: ended.words, code: null, reached: 0 }) : { kind: "asking" });
  const now = useNow(1000);
  const card = shortApprovalCard(approval, hireMovesNow(approval));
  const paymentNote = servicePaymentNote(approval);
  const fileNote = waiting ? requiredFileSettlementNote(approval) : null;
  const reviewNote = waiting ? briefReviewNote(approval) : null;
  const priceNote = waiting ? unpricedNote(approval) : null;
  const service = approval.service;
  const what = service === null ? `wants to post a ${approval.contestCosts ? "contest" : "request"}` : `wants to hire ${readableText(service.name)}`;
  const priced = approvalButton(approval, phase.kind === "failed" ? "Retry" : "Approve");
  const checks = askedChecks(approval.acceptance);
  const steps = [service === null ? "Posting the request" : `Hiring ${service.name}`];
  const answer = async (approve: boolean): Promise<void> => {
    if ((approve && approval.expiresAt <= Date.now()) || !guard.take()) return;
    if (approve) setPhase({ kind: "working", since: Date.now() });
    try {
      const decided = await onDecide(approve);
      const accepted = decided ? approvalResult(decided) : approve;
      const words = accepted
        ? buyerLaterWords(decided || undefined) ?? "Check Market for the job status."
        : approve ? "This purchase was declined. Nothing was paid." : "You said no. Nothing was paid.";
      finished.set(approval.id, { ok: accepted, words });
      noteChatCardOutcome(approval.id, accepted ? "answered" : "declined", words);
      setPhase(accepted ? { kind: "done", words } : { kind: "failed", message: words, code: null, reached: 0 });
    } catch (failure) {
      setPhase({ kind: "failed", message: failure instanceof Error ? failure.message : "That did not work. Try again.", code: null, reached: 0 });
    } finally {
      guard.answered();
    }
  };
  /** Market opens on the job this card is about, as from a worker's card (`openWorkJob`). */
  const follow = () => { selectMarketJob({ jobId: approval.jobId, role: "buying" }); onOpenMarket(); };
  // What became of the job since the yes (rt16-b bug 4); null while the card's own end still says it.
  const later = waiting ? null : buyerLaterWords(job);
  const inMarket = !waiting && phase.kind === "asking" ? marketAnswer(approval.id) : undefined;
  const inMarketWords = inMarket === undefined ? null : later ?? marketAnswerWords(inMarket, null);
  useEffect(() => {
    if (inMarket !== undefined && inMarketWords !== null) noteChatCardOutcome(approval.id, inMarket ? "answered" : "declined", inMarketWords);
  }, [approval.id, inMarket, inMarketWords]);
  if (!waiting && phase.kind === "asking") {
    return <p className="chat-market-ended market-muted" data-chat-market-card={approval.id}>{service?.name ?? "The request"}: {later ?? inMarketWords ?? "this is no longer waiting for you."}</p>;
  }
  return (
    <article className="market-approval chat-market-card" data-chat-market-card={approval.id} tabIndex={-1} aria-label={`${approval.agentName} ${what}`}>
      <p className="market-approval-ask"><strong>{approval.agentName}</strong> {what}</p>
      <ApprovalText prose className="market-request" text={approval.request} />
      <ShortFigures card={card} />
      {priceNote && <p className="market-muted">{priceNote}</p>}
      {paymentNote && <p className="market-muted">{paymentNote}</p>}
      {fileNote && <p className="market-warn">{fileNote}</p>}
      {reviewNote && <p className="market-warn">{reviewNote}</p>}
      {approval.contestOverBudget && <p className="market-warn">This is more than the agent may still spend today. Your yes allows it once.</p>}
      {waiting && approval.spendLimitExceeded && <p className="market-warn">{POST_LIMIT_WORDS}</p>}
      <Details card={card}>{checks.length > 0 ? <ul className="market-acceptance">{checks.map((line, i) => <li key={i}>{line}</li>)}</ul> : null}</Details>
      {phase.kind === "working" && <Steps steps={steps} current={0} since={phase.since} />}
      {phase.kind === "done" && <p className="chat-market-done" role="status">{later ?? phase.words} <button type="button" className="market-link" onClick={follow}>Follow it in Market</button></p>}
      {phase.kind === "failed" && <p className={waiting ? "market-error" : "market-muted"} role={waiting ? "alert" : undefined}>{phase.message}</p>}
      {waiting && phase.kind !== "done" && phase.kind !== "working" && (
        <div className="market-actions">
          <button type="button" className="market-button market-button-primary market-purchase-decision"
            {...(priced ?? { children: "Cost unavailable" })}
            disabled={!guard.settled || !priced || !approval.terms || approval.expiresAt <= now} onClick={() => void answer(true)} />
          <button type="button" className="market-button" disabled={!guard.settled} onClick={() => void answer(false)}>No thanks</button>
          <CardReadyNote guard={guard} />
        </div>
      )}
      {waiting && approval.expiresAt <= now && <p className="market-muted">This quote expired. Decline it and ask for a new quote.</p>}
      {!approval.terms && <p className="market-muted">This quote came from an older version of AgenC. Decline it and ask for a new quote.</p>}
    </article>
  );
}

export { chatNoticeWords } from "./chatCardWords.js";
