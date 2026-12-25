/**
 * The services a chat's agent offers on the marketplace, as its chat tool
 * (market_offer) sees them: list, create, change, pause, resume and retire.
 *
 * The wallet keeps services for its owner only (`earn.offer`, `overview`): no
 * agent connection may make or read one. So this runs in the main process with
 * the owner connection, the way the Market panel does, and every action is
 * narrowed to the one agent the chat acts as. The host names that agent; the
 * tool's arguments never do.
 *
 * Every change waits for the person's yes in the Market panel. A service is
 * public, so managing one is the person's choice. And what a change costs is
 * more than its fee: putting a service on offer, checking new words or a new
 * price, and putting one back also let the wallet move money from the main
 * balance into the agent's own (the deposits and reserves it needs to take the
 * hires). So each of those asks with the wallet's own funding quote
 * (`earn.quote`): what moves from the main balance, the fees, what is kept for
 * taking jobs and the agent's daily allowance left, shown on the card. The yes
 * is said to those figures: when they ask more than the agent may take on its
 * own today (`requiresApproval`), the yes first approves that one quote
 * (`earn.approveFunding`), then sends the change, at the quote's price fixed
 * in its original currency. A quote holds five minutes; a yes after that reads it again and asks
 * again, and nothing is ever sent on a stale quote.
 *
 * The wallet has one owner client, this process, so the order of changes is
 * kept here. Every change to an agent's services, the panel's own included
 * (`serialized`, which the host puts around the panel's requests), runs under
 * one lock per agent, and holds it until Market answered it or its connection
 * closed. Right before a yes is sent it looks again under that lock: the call
 * was not stopped, the chat's connection stands, the request (and its draft)
 * still exists, and the service is as it was when the agent asked (its
 * revision). So no look is older than the last change, and no change starts
 * before the one before it ended. Market not answering the last look in time
 * ends the attempt with nothing sent. A change whose outcome is not known (no
 * answer in time, or a lost one) is "unknown" for the tool and the card, which
 * are let go, while the lock waits on: for Market's answer, or else until the
 * wallet service that took the change is gone (`WalletInstance`: its process
 * exited, or another one answers in its place), since until then it may still
 * make the change. Then the service is read back and the lock goes. Meanwhile
 * the panel's own changes and other yeses are refused at once with a plain
 * sentence, "still being saved", which the panel offers to end by restarting
 * the wallet. That holds across a restart of this app too: an unknown change
 * whose service still runs keeps the agent's changes refused.
 *
 * What became of each call is kept by a stable key (the money, the agent and
 * the chat's call, `callIdentity` in `marketTools.ts`; `marketCalls.ts`),
 * with what it asks (`offerAsk`), written to disk before anything is sent. A
 * call that cannot be written down is not sent. A call delivered again, even
 * after a restart, is answered from its record: its settled answer, its
 * request as it stands, or, for a change Market did not report, what Market
 * shows now. While its record is kept (30 days once settled) a change is not
 * sent twice, and a later state of the service
 * is never taken as proof that an earlier change did nothing. A call that
 * reuses another's id to ask for something else is refused.
 *
 * A cold start keeps a private draft and asks to prepare the room, enable Earns
 * and publish. If the room cannot run here, resume can ask for the draft later. The wallet has no way to retire one service for
 * good, so `retire` takes it off offer and keeps a mark here that stops the
 * agent putting it back; the person can still offer it again in Market.
 */

import { recoverSellerPayment, type SellerPaymentReceipt } from "./sellerOperation.js";
import { exactPrice, sellerArgs, SellerInputError, storedUsdc, toolTerms, usdcPrice, type SellerArgs } from "./sellerToolTerms.js";
import type { SellerTerms, SellerProceeds } from "../../vendor/agenc-wallet/seller-terms.js";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PriceInput as Price, TokenInput, WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import { exactAmount, formatMoney, formatUsd, parseUsdc, USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import type { AgentView, EarnFundingQuote, Money, OfferView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import {
  completeOfferFunding,
  validListingPeriod,
  fundingApprovalText,
  type MarketEarningState,
  type MarketOfferRoomSetup,
  STILL_SAVING,
  FUNDING_UNCONFIRMED,
  type MarketCallResult,
  type MarketNetwork,
  type MarketOfferAsk,
  type MarketOfferDecision,
  type MarketOfferOutcome,
  type MarketOfferFunding,
} from "../../shared/market.js";
import { chatOfCallId } from "./chatCards.js";
import { offerFigures, PERSON_WORDS, REPEAT_FIGURES, WHILE_A_CARD_WAITS } from "./answerFigures.js";
import { askFingerprint, BOOK_UNREADABLE, callKey, MarketCallBook, reserveRefusal, type CallRecord, type Reserved } from "./marketCalls.js";
import { offerGoLive, roomGated, type OfferGoLive } from "./offerAvailability.js";
import { FUNDING_QUOTE_MS, walletWords } from "./walletWaits.js";

export const OFFER_ACTIONS = ["list", "create", "change", "pause", "resume", "retire"] as const;
export type OfferAction = (typeof OFFER_ACTIONS)[number];

/** The tool's arguments, as the model gives them. */
export interface OfferToolArgs extends SellerArgs {
  readonly action?: unknown;
  readonly service?: unknown;
  readonly name?: unknown;
  readonly description?: unknown;
  readonly price_usd?: unknown;
  readonly delivery_seconds?: unknown;
}

/** One service as the tool reports it. Everything in it is the agent's own public words. */
export interface OfferLine {
  readonly terms?: SellerTerms;
  readonly currency?: "USDC" | "SOL";
  readonly price_mint?: string;
  readonly price_units?: string;
  readonly price_decimals?: number;
  readonly price_usdc?: string;
  readonly price_lamports?: string;
  readonly proceeds?: SellerProceeds;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: string;
  readonly status: "draft" | "on_offer" | "getting_ready" | "being_checked" | "waiting_for_earns" | "leaving_offer" | "off_offer" | "retired" | "problem";
  readonly status_text: string;
  readonly delivery_seconds?: number | null;
}

/**
 * What became of a call. "done": Market made the change. "pending": it took
 * the change, and the marketplace has yet to confirm it. "waiting": it waits
 * for the user's yes. "draft": kept here, not in Market. "refused" and
 * "declined": nothing was sent, or the user said no. "unknown": the request
 * went out and Market did not say what became of it.
 */
export type OfferOutcome = "listed" | "done" | "pending" | "waiting" | "draft" | "refused" | "declined" | "unknown";

export interface OfferToolResult {
  readonly ok: boolean;
  readonly outcome: OfferOutcome;
  readonly message: string;
  readonly service?: OfferLine;
  readonly services?: readonly OfferLine[];
  /** Changes this agent asked for that wait for the user's yes. */
  readonly waiting_for_the_user?: readonly string[];
  /** Whether a service can go on offer from this computer now. */
  readonly can_go_on_offer?: boolean;
  /** Whether the agent takes jobs (Earns in Market): a service is on offer only while it does. */
  readonly takes_jobs?: boolean;
  /** What putting one more service on offer costs once, the wallet's figure. */
  readonly cost_to_offer?: string | null;
  /** What new words for a service on offer cost each time. */
  readonly cost_of_new_words?: string | null;
}

export interface OfferRunOptions {
  readonly signal?: AbortSignal;
  /** The chat's call (`callIdentity`), so a call delivered twice is one operation. */
  readonly idempotencyKey?: string;
  /** False once the chat's connection to Market is gone: nothing more is sent for it. */
  readonly stillAllowed?: () => boolean;
  /** The Desktop chat that asked (an outside agent's chat names no chat in its call id): its card is drawn there. */
  readonly chat?: string;
}

/** What the tool needs: run one action as one agent. */
export interface MarketOffersApi {
  run(agentId: string, args: OfferToolArgs, options?: OfferRunOptions): Promise<OfferToolResult>;
}

/** The longest name the panel takes, and what the marketplace keeps. */
export const OFFER_NAME_MAX = 32;
/** The longest description the wallet keeps for a service. */
export const OFFER_DESCRIPTION_MAX = 280;
/** Services one agent may have, drafts included (the wallet keeps to this many on offer). */
export const MAX_OFFERS = 10;
/** Calls of one agent that may be unsettled at once: waiting, under way, or of unknown outcome. */
export const MAX_OPEN_CALLS = 20;
/** What a change's answer starts with once the person said yes to its card while the call waited. */
export const APPROVED_ON_CARD = "The user approved it on its card.";
/** How long a tool call waits for the person's yes before it says it is waiting. */
const ASK_WAIT_MS = 4 * 60_000;
/** How long a request waits for the person before it lapses, as a hire's does. */
const ASK_TTL_MS = 30 * 60_000;
/** The longest a read waits under the lock; past it nothing is sent. A funding quote waits longer (`FUNDING_QUOTE_MS`). */
const READ_MS = 20_000;
/** How long a sent change is waited for before the tool and the card hear "unknown"; the lock waits on. */
const SEND_MS = 90_000;
/** How long the panel's own change, or a yes, waits for the lock before it says a change is still being saved. */
const LOCK_WAIT_MS = 20_000;
/**
 * A change that went out and still does not show this long after, with no
 * way to tell which service took it, is kept as one whose outcome is not
 * known, settled, so it no longer counts as under way. Never as one that did
 * nothing.
 */
const UNKNOWN_SETTLE_MS = 5 * 60_000;

/**
 * Refusals that may come after the request went out: the connection closed
 * or the call was stopped while Market worked on it (the socket client's
 * NETWORK and BUSY), or the host lost the answer (INTERNAL). What became of
 * the change is then unknown. Every other refusal is Market's own, given
 * before it changed anything.
 */
const MAYBE_SENT = new Set(["NETWORK", "BUSY", "INTERNAL"]);

/** A service kept here while it cannot go on offer. */
interface OfferDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly priceCents: number | null;
  readonly lamports?: string;
  readonly token?: TokenInput;
  readonly terms?: SellerTerms;
  readonly createdAt: number;
}

interface OfferBook {
  /** Drafts per agent. */
  drafts: Record<string, OfferDraft[]>;
  /** Services the agent retired, per agent, by the wallet's offer id. */
  retired: Record<string, string[]>;
}

function draftPrice(args: OfferToolArgs, current?: OfferDraft) {
  const token = usdcPrice(args);
  const lamports = exactPrice(args);
  const priceCents = centsArg(args.price_usd);
  if (!token && !lamports && priceCents === undefined) {
    if (!current) throw new InputError("Give price_usdc, price_usd or price_lamports to create a service.");
    return { token: current.token, lamports: current.lamports, priceCents: current.priceCents };
  }
  return { token, lamports, priceCents: priceCents ?? null };
}

/** What `earn.offer` takes. */
interface EarnOfferParams {
  readonly fundingQuoteId?: string;
  readonly agentId: string;
  readonly offerId?: string;
  readonly offer: import("../../vendor/agenc-wallet/protocol.js").SellerOfferInput | null;
}

/** The change a request makes, as Market will show it once made. */
type Intent = (
  | { readonly kind: "create"; readonly name: string; readonly summary: string; readonly price: Price; readonly draftId: string | null }
  | { readonly kind: "change" | "resume"; readonly offerId: string; readonly name: string; readonly summary: string; readonly price: Price; readonly deliverySecs?: number }
  | { readonly kind: "pause" | "retire"; readonly offerId: string }) & { readonly terms?: SellerTerms; readonly setupId?: string; readonly enableEarns?: true; readonly roomStage?: "approved" | "ready"; readonly payment?: { quoteId: string; seller: string; amount: string; expiresAt?: number; usdCents?: number | null } };

/**
 * A yes that found its figures out of date has them read again once the agent's lock is let go (`#reread`): a quote is
 * many Solana reads and may take minutes on mainnet, while the person's own changes wait at most `LOCK_WAIT_MS` for
 * the lock. "ended": the quote ran out; "changed": Market refused its figures; "money": Market said the balance is
 * short, in its own words. `reading` is a read already under way, and `said` is said after the answer
 * (`takeJobsSaid`).
 */
type Reread = { readonly why: "ended" | "changed" | "money"; readonly reading?: Promise<EarnFundingQuote | string>; readonly said?: string };

type OfferCheck = { readonly result: OfferToolResult; readonly keep: boolean; readonly saving?: true; readonly underWay?: true; readonly reread?: Reread };

type AskOutcome = { readonly decided: true; readonly result: OfferToolResult } | { readonly decided: false; readonly result?: OfferToolResult };

interface PendingAsk {
  readonly agentAddress: string;
  /** What the panel shows; read again with new figures when its quote is read again. */
  view: MarketOfferAsk;
  intent: Intent;
  roomController?: AbortController;
  /** The wallet's funding quote the card shows, for a change that may move money; null for a pause or retire. */
  quote: EarnFundingQuote | null;
  /** The yes approved its quote's funding: money may have moved, whatever becomes of the change. */
  setupStarted: boolean;
  settlingRoom?: boolean;
  /** The service as it was when the agent asked; a yes to anything else is not sent. */
  revision: string;
  /** The chat's connection to Market still stands. */
  readonly bound: () => boolean;
  /** The call that asked: once it is stopped, its request is not sent. */
  readonly signal: AbortSignal | undefined;
  /** The record of the call that asked, when a chat and Core's call id name it. */
  readonly record: CallRecord | null;
  /**
   * "sending" from the moment the yes is being checked and sent. From then on
   * only that path ends the request: its lapse, a dropped wallet or a stale
   * change can no longer say "nothing was sent".
   */
  state: "waiting" | "sending";
  /** Settles when the yes being sent was sent or refused; null while nothing is being sent. */
  sending: Promise<void> | null;
  /** What the yes being sent answers: sent, refused with the request kept, or under way. Another yes meanwhile hears the same. */
  answer: Promise<MarketOfferDecision> | null;
  /** Something wanted to end it while it was being sent. */
  endWanted: boolean;
  readonly done: Promise<AskOutcome>;
  readonly settle: (outcome: AskOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** The wallet service process a change went to. */
export interface WalletInstance {
  /** Names it: its process, and when this app reached it. */
  readonly id: string;
  /** Settles once it can change nothing more: its process exited, or another one answers in its place. */
  readonly gone: Promise<void>;
}

export interface MarketOffersDeps {
  /** Ask the wallet as its owner. Never the panel's own path: that one takes this lock itself. */
  readonly call: (method: WalletMethod, params: unknown, allowed?: () => boolean) => Promise<MarketCallResult>;
  /** The wallet service running now, or null when none does (or this host cannot tell). */
  readonly instance?: () => WalletInstance | null;
  readonly earningState?: () => MarketEarningState;
  readonly finishRoom?: (id: string, committed: boolean) => Promise<void>;
  readonly prepareRoom?: (id: string, plan: MarketOfferRoomSetup, signal: AbortSignal, allowed: () => boolean, agentId?: string) => Promise<string | null>;
  /** Where drafts and retired marks of real money are kept, or null to keep them in memory. */
  readonly bookFile: string | null;
  /** What became of each call, kept by money, agent and the chat's call. */
  readonly calls: MarketCallBook;
  /** The money the running wallet holds: part of every call's key. */
  readonly network: () => MarketNetwork;
  /** A request for the person's yes was added or ended: the panel reads them again. */
  readonly onAsksChanged: (askId: string) => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly askWaitMs?: number;
  readonly askTtlMs?: number;
  readonly readMs?: number;
  /** How long a funding quote may take (`FUNDING_QUOTE_MS`). */
  readonly quoteMs?: number;
  readonly sendMs?: number;
  readonly lockWaitMs?: number;
}

/** Spaces and line breaks run together, as the wallet keeps a service's words. */
function words(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function dollars(amount: Money | null): string | null {
  if (amount?.mint) return formatMoney(amount);
  return amount?.usdCents == null ? null : formatUsd(amount.usdCents);
}

class InputError extends Error {}

function textArg(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new InputError(`${field} must be text.`);
  const tidy = words(value);
  if (tidy.length === 0) return undefined;
  if (tidy.length > max) throw new InputError(`${field} is too long: at most ${max} characters.`);
  return tidy;
}

function centsArg(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 100_000) {
    throw new InputError("price_usd must be a dollar amount above zero.");
  }
  const cents = Math.round(value * 100);
  if (cents < 1) throw new InputError("price_usd must be at least $0.01.");
  return cents;
}

/** Nothing was sent: Market changed nothing. */
function refuse(message: string): OfferToolResult {
  return { ok: false, outcome: "refused", message };
}

function alreadyAsked(what: string): OfferToolResult {
  return refuse(`${what} was already requested. Do not ask again. If approval is needed, tell the person the card is under Waiting for you in Market. If they ask later, market_offer with action list says the outcome.`);
}

const PUBLIC = "Anyone can read its name, description and price.";
/** A service the marketplace does not list: nobody can see or hire it yet. */
const NOT_LISTED = "It is not on offer, so nobody can see or hire it yet.";
const STOPPED = "Stopped before anything was sent. Nothing changed.";
const CLOSED = "The agent's connection to Market was closed, so nothing was sent.";
const STALE = "This service changed since the agent asked, so nothing was sent.";
const LAPSED = "The request ended before the user answered. Nothing was sent.";
const NO_ANSWER = "Market did not answer in time, so nothing was sent. Try again.";
const UNKNOWN = "Market did not say whether this went through. Call market_offer with action list to see before you ask again.";
/** Another change to the agent's services is still being saved: nothing more is sent until Market answered it. */
const SAVING = "A previous change to this agent's services is still being saved, so nothing was sent. Try again in a moment, or restart Market.";
/** The same hold, when it is a service funding whose answer was lost: only the wallet's receipt ends it, a restart does not. */
const FUNDING_HELD = "This agent's last service funding is still being saved: Market has not confirmed it yet. Its services stay as they are, and nothing is paid twice. Check that Market is online, wait a minute and try again.";
const REUSED = "Another change in this chat already used this call's id, so nothing was sent. Make it in Market, or in a new chat.";
const ANSWER_GONE = "This call was answered before, and its answer is no longer kept, so nothing was sent again. Call market_offer with action list to see the service as it is.";
const NO_QUOTE = "Market could not say what this would move from the user's balance, so nothing was asked. Try again in a moment.";
const QUOTE_RENEWED = "These figures were more than five minutes old, so nothing was sent. They were read again: look at them and say yes again.";
const QUOTE_UNREAD = "These figures could not be read again, so nothing was sent. Try again in a moment.";
const FIGURES_CHANGED = "The figures changed since they were read, so nothing was sent. They were read again: look at them and say yes again.";
/** How long before a quote ends a yes reads it again instead: the wallet checks the same clock. */
const QUOTE_MARGIN_MS = 10_000;
/** A change that went out long ago and does not show: what became of it is not known, and it is not sent again. */
const NOT_SHOWN = "Market shows no sign of this change, and the service may have been changed since, so what became of it is not known. Call market_offer with action list to see the service as it is.";
/** The panel's own change, Market not answering it in time: kept in order, and refused for others until it does. */
/** What a card says while a yes it sent is still being worked on by Market (a listing's check takes minutes). */
export const STILL_PUBLISHING = "Still publishing. This card updates when it is done.";
export const STILL_SAVING_CARD = "Still saving the change. This card updates when it is done.";
const SLOW = "Market has not answered this change yet. Nothing else changes this agent's services until it does. If this lasts, restart Market.";
/** After a funding quote ends, how long a wallet that took it before then has to write its receipt. */
const PAYMENT_SETTLE_MS = 60_000;
const PAYMENT_LAPSED = "Market holds no record of this service funding, and its quote has ended, so nothing was sent. Ask again to get new figures.";
const LEAVING = "The marketplace has not confirmed it yet, so it may still be hired for a little while. Market keeps trying; call market_offer with action list to check.";

/**
 * A service setup that a restart of Desktop ended after the yes, before its
 * funding went out: what was done, from the stage the call book kept. Nothing
 * was paid either way, and Take jobs was not turned on.
 */
export function setupEndedWords(stage: "approved" | "ready" | undefined): string {
  const after = " Call market_offer with action list to see the service, then ask again to set it up.";
  if (stage === "approved") return "Desktop closed while it was setting up the job room, so the service was not published. Nothing was paid, and Take jobs was not turned on." + after;
  if (stage === "ready") return "Desktop closed after the job room was ready and before the service was published. Nothing was paid, and Take jobs was not turned on." + after;
  return "Desktop closed after the setup started and before the service was published. Nothing was paid." + after;
}

/**
 * An amount Market moved, in an agent's answer: dollars in cents only, since agents repeat it to the person
 * as it is (rt5 item 5: "(0.05780428 SOL)"); SOL alone only when no dollar figure was kept. The card shows SOL.
 */
export function movedWords(lamports: string, usdCents?: number | null): string {
  const digits = lamports.padStart(10, "0");
  const sol = (digits.slice(0, -9) + "." + digits.slice(-9)).replace(/\.?0+$/, "") || "0";
  return typeof usdCents === "number" ? formatUsd(usdCents) : `${sol} SOL`;
}

function unknownResult(message = UNKNOWN): OfferToolResult {
  return { ok: false, outcome: "unknown", message };
}

/** A service setup that did not end live says what state Take jobs is in: on when it may have gone through, else not turned on. */
function takeJobsSaid<T extends { readonly result: OfferToolResult; readonly reread?: Reread }>(checked: T, committed: boolean, switchOn: boolean): T {
  if (checked.result.ok) return checked;
  const said = committed ? " Take jobs is on." : switchOn ? " Take jobs was not turned on." : "";
  if (said === "") return checked;
  // Figures read again after the lock get a new answer, which says it too.
  return { ...checked, result: { ...checked.result, message: checked.result.message + said },
    ...(checked.reread !== undefined && { reread: { ...checked.reread, said: (checked.reread.said ?? "") + said } }) };
}

/**
 * What a call of market_offer asks, as the change it makes: the words tidied
 * as Market keeps them and each price in its own units. The same call written two ways
 * asks the same; anything else is another call.
 */
export function offerAsk(args: OfferToolArgs): string {
  // As `textArg` and `centsArg` read them: words tidied, nothing left is no value; dollars in cents.
  const tidy = (value: unknown): unknown => (typeof value === "string" ? words(value) || null : value ?? null);
  const cents = (value: unknown): unknown => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : value ?? null);
  const action = args.action ?? null;
  const fields = sellerArgs(args);
  if (typeof args.price_usdc === "string") fields.price_usdc = parseUsdc(args.price_usdc) ?? args.price_usdc;
  switch (action) {
    case "create":
      return askFingerprint({ tool: "market_offer", action, name: tidy(args.name), description: tidy(args.description), price: cents(args.price_usd), delivery_seconds: args.delivery_seconds, ...fields });
    case "change":
    case "resume":
      return askFingerprint({ tool: "market_offer", action, service: tidy(args.service), description: tidy(args.description), price: cents(args.price_usd), delivery_seconds: args.delivery_seconds, ...fields });
    case "pause":
    case "retire":
      return askFingerprint({ tool: "market_offer", action, service: tidy(args.service) });
    default:
      return askFingerprint({ tool: "market_offer", action });
  }
}

/** What `#withLock` gives when the lock did not come in time. */
const BUSY = Symbol("busy");

/** A call its record could not keep. Nothing was sent now; with the record unreadable, whether it went before is not known. */
function notKept(reserved: Exclude<Reserved, "kept">): OfferToolResult {
  return reserved === "unreadable" ? unknownResult(BOOK_UNREADABLE) : refuse(reserveRefusal(reserved));
}

/**
 * Whether a service change's kept call is over with nothing sent and no money
 * moved: the person said no, it lapsed, it was refused before anything went
 * out, it only kept a private draft, or its room setup ended before the
 * change was sent. The same change may then be asked again as a new call,
 * with a new card. Never true for a call that waits, is under way, went to
 * the wallet (even when the wallet refused it), names a payment, or whose
 * answer is no longer kept: those are answered from their record.
 */
export function offerCallEndedUnsent(record: CallRecord | undefined): boolean {
  if (record === undefined || record.tool !== "market_offer" || record.state !== "final" || record.compacted === true) return false;
  const outcome = (record.result as Partial<OfferToolResult> | undefined)?.outcome;
  if (outcome !== "declined" && outcome !== "refused" && outcome !== "draft") return false;
  const intent = record.intent as Partial<Pick<Intent, "payment" | "roomStage">> | undefined;
  if (intent?.payment !== undefined || record.instance !== undefined) return false;
  // `sentAt` is written when the room setup starts (with its stage) and when the change goes to the wallet (without one).
  return record.sentAt === undefined || intent?.roomStage !== undefined;
}

/** What the wallet's quote asks for one change that may move money: the service as the change leaves it. */
function offerParams(agentId: string, intent: Intent): EarnOfferParams {
  if (intent.kind === "create") return { agentId, offer: { name: intent.name, summary: intent.summary, price: intent.price, ...(intent.setupId && { setupId: intent.setupId }), ...(intent.enableEarns && { enableEarns: true }), ...(intent.terms && { terms: intent.terms }) } };
  if (intent.kind === "change" || intent.kind === "resume") {
    return { agentId, offerId: intent.offerId, offer: { name: intent.name, summary: intent.summary, price: intent.price, ...(intent.setupId && { setupId: intent.setupId }), ...(intent.enableEarns && { enableEarns: true }), ...(intent.terms && { terms: intent.terms }),
      ...(intent.deliverySecs !== undefined && { deliverySecs: intent.deliverySecs }) } };
  }
  return { agentId, offerId: intent.offerId, offer: null };
}

function isMoney(value: unknown): value is Money {
  const money = value as Partial<Money> | null;
  return money !== null && typeof money === "object" && typeof money.lamports === "string" &&
    (money.usdCents === null || typeof money.usdCents === "number");
}

/** A quote as the wallet gives one for this agent, or null when it is not one. */
function validQuote(value: unknown, agentId: string): EarnFundingQuote | null {
  const quote = value as Partial<EarnFundingQuote> | null;
  if (quote === null || typeof quote !== "object" || typeof quote.quoteId !== "string" || quote.quoteId.length === 0 ||
    quote.confirmAction !== true || !isMoney(quote.offerPrice) || quote.agentId !== agentId || typeof quote.expiresAt !== "number" || typeof quote.requiresApproval !== "boolean") return null;
  for (const name of ["registration", "listings", "checks", "workingReserve", "networkReserve", "agentBalance", "requiredBalance",
    "fromMain", "transferFee", "totalFromMain", "dailyRemaining"] as const) {
    if (!isMoney(quote[name]) || quote[name].mint != null) return null;
  }
  if (quote.shortfall && (!isMoney(quote.shortfall) || quote.shortfall.mint != null)) return null;
  const detail = quote.sellerFunding;
  if (quote.offerPrice.mint != null || detail?.usdcDeposits || detail?.usdcAvailable || detail?.usdcAccountRent) {
    if (!tokenAmount(detail?.usdcDeposits) || detail.usdcDeposits.units === "0" ||
      !tokenAmount(detail.usdcAvailable)) return null;
    for (const amount of [detail.usdcAccountRent, detail.setupFees, detail.registrationRent, detail.listingRent, detail.moderationRent])
      if (!isMoney(amount) || amount.mint != null || !/^[0-9]+$/.test(amount.lamports)) return null;
  }
  for (const amount of [detail?.usdcFromMain, detail?.usdcShortfall])
    if (amount !== undefined && (!tokenAmount(amount) || amount.units === "0" || !detail?.usdcDeposits)) return null;
  return quote as EarnFundingQuote;
}

/** The quote in dollars, as the card shows it: what moves never rounded down, what is left never rounded up. */
function fundingOf(quote: EarnFundingQuote): MarketOfferFunding {
  const cents = (parts: readonly Money[], round: (value: number) => number): number | null => {
    let total = 0;
    for (const part of parts) {
      if (typeof part.usdCents !== "number" || !Number.isFinite(part.usdCents)) return null;
      total += part.usdCents;
    }
    return round(total);
  };
  return {
    fromMainCents: cents([quote.totalFromMain], Math.ceil),
    feesCents: cents([quote.listings, quote.checks, quote.transferFee], Math.ceil),
    keptCents: cents([quote.registration, quote.workingReserve, quote.networkReserve], Math.ceil),
    dailyLeftCents: cents([quote.dailyRemaining], Math.floor),
    needsApproval: quote.requiresApproval,
    approvalText: quote.requiresApproval ? fundingApprovalText(quote.totalFromMain) : null,
    expiresAt: quote.expiresAt,
  };
}

/** Compare both the amounts in SOL and the figures the person saw. IDs
 * and validity times belong to the wallet process that issued the quote. */
function sameFunding(before: EarnFundingQuote, after: EarnFundingQuote): boolean {
  const amounts = ["registration", "listings", "checks", "workingReserve", "networkReserve",
    "agentBalance", "requiredBalance", "fromMain", "transferFee", "totalFromMain", "dailyRemaining", "offerPrice"] as const;
  return JSON.stringify(before.sellerFunding) === JSON.stringify(after.sellerFunding) &&
    JSON.stringify(before.serviceAdmission) === JSON.stringify(after.serviceAdmission) &&
    JSON.stringify(before.sellerTerms) === JSON.stringify(after.sellerTerms) &&
    JSON.stringify(before.proceeds) === JSON.stringify(after.proceeds) &&
    JSON.stringify(before.shortfall) === JSON.stringify(after.shortfall) &&
    amounts.every(key => before[key]?.lamports === after[key]?.lamports && before[key]?.mint === after[key]?.mint) &&
    JSON.stringify({ ...fundingOf(before), expiresAt: 0 }) === JSON.stringify({ ...fundingOf(after), expiresAt: 0 });
}

/** What the figures say, for the agent's own words to the user. */
function exactFundingWords(quote: EarnFundingQuote): string {
  const detail = quote.sellerFunding!;
  const exact = (amount: Money) => {
    if (amount.mint) return formatMoney(amount);
    const digits = amount.lamports.padStart(10, "0");
    const sol = (digits.slice(0, -9) + "." + digits.slice(-9)).replace(/\.?0+$/, "");
    // In cents only, as the card says it ("$5.78", never "$5.780428": real test 4), and no SOL beside it,
    // which agents repeated to the person (rt5 item 5). SOL alone only when Market gave no dollar figure.
    const quoted = amount.quotedUsd ? Number(amount.quotedUsd) * 100 : Number.NaN;
    if (Number.isFinite(quoted)) return formatUsd(Math.round(quoted * 1000) / 1000);
    return amount.usdCents === null ? (sol || "0") + " SOL" : formatUsd(amount.usdCents);
  };
  return " Agent balance " + exact(quote.agentBalance) + ". Can be taken back now " + exact(detail.reclaimNow) +
    (detail.alreadyStaked ? ". Stake already locked " + exact(detail.alreadyStaked) : "") +
    ". Additional stake " + exact(detail.lockedStake) + ". Claim deposits " + exact(detail.claimDeposits) +
    ". Registration rent " + exact(detail.registrationRent) + ". First claim record rent " + exact(detail.firstClaimRecordRent) +
    ". Listing rent " + exact(detail.listingRent) + ". Safety check rent " + exact(detail.moderationRent) +
    ". Setup fees " + exact(detail.setupFees) +
    // The card's three other lines, so the chat can explain the whole total.
    ". Refundable claim and submission rent " + exact(detail.refundableClaimRent) +
    ". Additional funds reserved for fees and jobs " + exact(detail.feeReserve) +
    ". Network reserve " + exact(quote.networkReserve) + ". Transfer fee " + exact(quote.transferFee) +
    ". Agent receives " + exact(quote.fromMain) + (detail.usdcFromMain ? " and " + exact(detail.usdcFromMain) : "") + ". Total from the main balance " + exact(quote.totalFromMain) + ".";
}

function fundingWords(funding: MarketOfferFunding, agentName: string): string {
  const parts: string[] = [];
  if (funding.fromMainCents !== null) parts.push(` Its card says: Moves ${formatUsd(funding.fromMainCents)} from your main balance into ${agentName}'s own money.`);
  if (funding.feesCents !== null) parts.push(` Fees that do not come back: ${formatUsd(funding.feesCents)}.`);
  if (funding.keptCents !== null) parts.push(` Kept for taking jobs, in ${agentName}'s own money: ${formatUsd(funding.keptCents)}.`);
  if (funding.needsApproval) parts.push(` That is more than ${agentName} may take on its own today, so the user's yes approves it.`);
  return parts.join("");
}

function tokenAmount(value?: Money | null): value is Money & TokenInput {
  return value?.mint === USDC_MINT && value.decimals === 6 && value.units === value.lamports &&
    /^(0|[1-9][0-9]{0,19})$/.test(value.lamports) && BigInt(value.lamports) <= 0xffffffffffffffffn;
}

function tokenOf(money: Money): TokenInput {
  if (!tokenAmount(money) || money.units === "0") throw new SellerInputError("Check this service's currency and price in Market.");
  return { mint: money.mint, decimals: money.decimals, units: money.units };
}

/** Keep the exact currency and units approved on the card. */
function pricedBy(intent: Intent, quote: EarnFundingQuote | null): Intent {
  const fixed = quote?.offerPrice ?? null;
  if (fixed === null) return intent;
  const price: Price = fixed.mint != null ? tokenOf(fixed) : { lamports: fixed.lamports };
  if (intent.kind === "create" || intent.kind === "change" || intent.kind === "resume")
    return { ...intent, price, ...(quote?.sellerTerms && { terms: quote.sellerTerms }) };
  return intent;
}

function samePrice(offer: OfferView, price: Price): boolean {
  if ("mint" in price) return tokenAmount(offer.price) && price.mint === offer.price.mint &&
    price.units === offer.price.units && price.decimals === offer.price.decimals;
  if (offer.price.mint != null) return false;
  return "usdCents" in price ? offer.price.usdCents === price.usdCents : offer.price.lamports === price.lamports;
}

/** The service as a request was made against: what the agent asked about and the person sees. */
function revisionOf(offer: OfferView | undefined, retired: boolean): string {
  return offer === undefined ? "none" : JSON.stringify([offer.wanted, offer.summary, offer.price.mint, offer.price.lamports,
    ...(offer.price.mint ? [offer.price.units, offer.price.decimals] : []), retired, offer.terms, offer.deliverySecs]);
}

/** Whether Market shows the change a request made. */
function visible(intent: Intent, agent: AgentView): boolean {
  const offers = agent.earn.offers;
  if (intent.kind === "create") return offers.some((offer) => offer.name === intent.name && offer.wanted &&
    offer.summary === intent.summary && samePrice(offer, intent.price) &&
    (!intent.terms || JSON.stringify(offer.terms) === JSON.stringify(intent.terms)));
  const offer = offers.find((entry) => entry.id === intent.offerId);
  if (offer === undefined) return false;
  if (intent.kind === "change" || intent.kind === "resume") {
    return offer.wanted && offer.summary === intent.summary && samePrice(offer, intent.price) &&
      (intent.deliverySecs === undefined || offer.deliverySecs === intent.deliverySecs) &&
      (!intent.terms || JSON.stringify(offer.terms) === JSON.stringify(intent.terms));
  }
  return !offer.wanted;
}

function tokenLine(token: TokenInput) {
  const price = exactAmount({ ...token, lamports: token.units, usdCents: null });
  return { price, currency: "USDC" as const, price_mint: token.mint, price_units: token.units,
    price_decimals: token.decimals, price_usdc: price.split(" ")[0] };
}

function offerLine(offer: OfferView, retired: boolean): OfferLine {
  // Asked off offer, and the marketplace has yet to confirm it.
  const leaving = !offer.wanted && offer.status !== "paused";
  const status: OfferLine["status"] = retired
    ? "retired"
    : leaving
      ? "leaving_offer"
      : offer.status === "live"
        ? "on_offer"
        : offer.status === "paused"
          ? offer.wanted ? "waiting_for_earns" : "off_offer"
          : offer.status;
  const text = retired
    ? leaving
      ? "Retired. It is being taken off offer, and the marketplace has not confirmed that yet."
      : "Retired. Only the user can offer it again, in Market."
    : leaving
      ? "Being taken off offer. The marketplace has not confirmed it yet, so it may still be hired for a little while."
      : offer.statusText;
  return { id: offer.id, name: offer.name, description: offer.summary, ...(offer.price.mint != null
      ? tokenLine(tokenOf(offer.price))
      : { currency: "SOL" as const, price: formatMoney(offer.price), price_lamports: offer.price.lamports }),
    delivery_seconds: offer.deliverySecs, terms: offer.terms, proceeds: offer.proceeds, status, status_text: text };
}

function draftLine(draft: OfferDraft, go: OfferGoLive): OfferLine {
  return {
    id: draft.id,
    name: draft.name,
    description: draft.description,
    ...(draft.token ? tokenLine(draft.token) : { currency: "SOL" as const, price_lamports: draft.lamports,
      price: draft.priceCents !== null ? formatUsd(draft.priceCents) : movedWords(draft.lamports ?? "0") }),
    terms: draft.terms,
    status: "draft",
    status_text: go.canGoLive || go.setup
      ? "A draft. Use resume to ask the user to put it on offer."
      : `A draft. ${go.note ?? "It cannot go on offer from this computer yet."}`,
  };
}

function emptyBook(): OfferBook {
  return { drafts: {}, retired: {} };
}

function readBook(file: string): OfferBook {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<OfferBook> | null;
    const book = emptyBook();
    for (const [agentId, list] of Object.entries(parsed?.drafts ?? {})) {
      if (!Array.isArray(list)) continue;
      book.drafts[agentId] = list.filter((draft): draft is OfferDraft =>
        typeof draft?.id === "string" && typeof draft.name === "string" && typeof draft.description === "string" &&
        (draft.token !== undefined ? storedUsdc(draft.token) && draft.priceCents === null && draft.lamports === undefined :
         typeof draft.priceCents === "number" && Number.isInteger(draft.priceCents) && draft.priceCents > 0 ||
         draft.priceCents === null && typeof draft.lamports === "string" && /^[1-9][0-9]{0,18}$/.test(draft.lamports)) && typeof draft.createdAt === "number");
    }
    for (const [agentId, list] of Object.entries(parsed?.retired ?? {})) {
      if (Array.isArray(list)) book.retired[agentId] = list.filter((id): id is string => typeof id === "string");
    }
    return book;
  } catch {
    return emptyBook();
  }
}

/** What each kind of request asks for, in the tool's words. */
const ASKED: Record<MarketOfferAsk["kind"], string> = {
  new: "put it on offer",
  words: "save its new words",
  terms: "change its service terms",
  price: "save its new price",
  delivery: "set its delivery period",
  back: "put it back on offer",
  pause: "take it off offer",
  retire: "retire it",
};

interface RunContext {
  /** The Desktop chat that asked, when its call id names none. */
  readonly chat?: string;
  readonly agent: AgentView;
  readonly network: MarketNetwork;
  readonly go: OfferGoLive;
  readonly drafts: readonly OfferDraft[];
  readonly retired: ReadonlySet<string>;
  readonly signal: AbortSignal | undefined;
  /** This call still runs and its chat's connection to Market stands. */
  readonly stillAllowed: () => boolean;
  /** The chat's connection to Market stands (a request outlives the call that made it). */
  readonly bound: () => boolean;
  /** The call's record, when a chat and Core's call id name it. */
  readonly record: CallRecord | null;
}

/** A value, or "late" when `ms` passed first. The work goes on. */
function within<T>(work: Promise<T>, ms: number): Promise<T | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), ms);
      timer.unref?.();
    }),
  ]);
}

export class MarketOffers implements MarketOffersApi {
  readonly #deps: MarketOffersDeps;
  /** Real money's book, read from its file on first use. Practice money's lives in memory: its wallet is new every run. */
  #mainnet: OfferBook | null = null;
  readonly #practice: OfferBook = emptyBook();
  readonly #asks = new Map<string, PendingAsk>();
  /** Calls under way, by key, with what they ask: a call delivered again while it runs waits for the same answer. */
  readonly #running = new Map<string, { readonly ask: string; readonly work: Promise<OfferToolResult> }>();
  /** What runs, or waits to run, on each agent's services. */
  readonly #locks = new Map<string, Promise<void>>();
  /** Changes of unknown outcome, per agent: each still holds that agent's lock, waiting for Market or for its service to go. */
  readonly #holding = new Map<string, number>();
  /** Calls whose change is on its way to Market, by key: nothing settles them but Market's answer. */
  readonly #inFlight = new Set<string>();
  /** Holds being looked at again for the panel, per agent: one read of the wallet at a time. */
  readonly #recovering = new Map<string, Promise<void>>();
  readonly #outcomes = new Map<string, { agentId: string; network: MarketNetwork; title: string; body: string; ok: boolean; pendingOffer?: string }>();

  notice(id: string) { return this.#outcomes.get(id); }

  /**
   * What became of a request that is no longer in the queue, for its card: its own words, or null when nothing is kept.
   * A service no marketplace lists yet says what paid jobs wait for, when this app knows: the card said "Live" while a
   * login too short for a job at max effort kept the service back for up to two hours (0.1.43, the owner's PC).
   */
  outcomeOf(id: string): MarketOfferOutcome | null {
    const kept = this.#outcomes.get(id);
    if (kept === undefined) return null;
    if (kept.pendingOffer === undefined) return { ok: kept.ok, words: kept.body };
    const why = kept.body.startsWith(NOT_LISTED) ? this.#deps.earningState?.().jobFailure : undefined;
    return { ok: kept.ok, words: why === undefined ? kept.body : `${NOT_LISTED} ${why}`, pending: true };
  }

  awaitingPublication(): boolean {
    return [...this.#outcomes.values()].some(entry => entry.network === this.#deps.network() && entry.pendingOffer);
  }

  /** Moderation can finish after the wallet accepts the listing. Update the
   * same request once the wallet reports it live or explains why it stopped. */
  observePublications(wallet: WalletOverview): void {
    for (const [id, entry] of this.#outcomes) {
      if (!entry.pendingOffer || entry.network !== wallet.network) continue;
      const offer = wallet.agents.find(agent => agent.id === entry.agentId)?.earn.offers.find(offer => offer.id === entry.pendingOffer);
      if (!offer || offer.status === "getting_ready" || offer.status === "being_checked") continue;
      entry.body = offer.status === "problem" ? `${offer.statusText} Use resume with the service ID to retry.` : offer.statusText;
      delete entry.pendingOffer;
      this.#deps.onAsksChanged(id);
    }
  }

  #progress(ask: PendingAsk, progress: string): void {
    ask.view = { ...ask.view, progress, preparingRoom: ask.roomController !== undefined };
    this.#deps.onAsksChanged(ask.view.id);
  }

  constructor(deps: MarketOffersDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  #book(network: MarketNetwork): OfferBook {
    if (network === "sandbox") return this.#practice;
    this.#mainnet ??= this.#deps.bookFile === null ? emptyBook() : readBook(this.#deps.bookFile);
    return this.#mainnet;
  }

  #save(network: MarketNetwork): void {
    const file = this.#deps.bookFile;
    if (network === "sandbox" || file === null || this.#mainnet === null) return;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(this.#mainnet, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, file);
    } catch (error) {
      this.#deps.log?.(`market: services could not be saved (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** Keep a call's record before what it says happens: anything but "kept" means nothing may be sent or asked for it. */
  #reserve(record: CallRecord | null, patch: Partial<Pick<CallRecord, "state" | "intent" | "sentAt">>): Reserved {
    return record === null ? "kept" : this.#deps.calls.reserve(record, patch);
  }

  /** Keep what became of a call. */
  #keep(record: CallRecord | null, patch: Partial<Pick<CallRecord, "state" | "intent" | "result" | "sentAt">>): void {
    if (record !== null) this.#deps.calls.put(record, patch);
  }

  /**
   * Keep what a call came to. Only a settled outcome is kept as its answer:
   * one still waiting, under way to the marketplace (a pause not yet
   * confirmed) or of unknown outcome is read again when the call is. A
   * record already settled is never put back to unknown.
   */
  #settle(record: CallRecord | null, result: OfferToolResult): OfferToolResult {
    if (record === null) return result;
    if (result.outcome === "unknown") {
      if (record.state !== "final" && record.state !== "sent") this.#keep(record, { state: "unknown" });
    } else if (result.outcome === "waiting") this.#keep(record, { state: "asked" });
    else if (result.outcome === "pending") this.#keep(record, { state: "sent" });
    else this.#keep(record, { state: "final", result });
    return result;
  }

  /**
   * Wait for this agent's lock, at most `waitMs` when given. The function
   * that comes back lets it go; null: it did not come in time, and its turn
   * passes on to whoever is next.
   */
  #lock(agentId: string, waitMs: number | undefined): Promise<(() => void) | null> {
    const before = this.#locks.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const queued = before.then(() => mine);
    this.#locks.set(agentId, queued);
    const letGo = (): void => {
      release();
      if (this.#locks.get(agentId) === queued) this.#locks.delete(agentId);
    };
    if (waitMs === undefined) return before.then(() => letGo);
    return within(before, waitMs).then((got) => {
      if (got !== "late") return letGo;
      void before.then(letGo);
      return null;
    });
  }

  /**
   * Run `work` once nothing else runs on this agent's services, and before
   * anything after it. The lock is held until `work` ends. `work` may give its
   * caller an answer earlier with `answer` and go on holding the lock: a change
   * Market did not answer in time is "unknown" for the tool while the lock
   * waits for Market. BUSY: the lock did not come within `waitMs`, and `work`
   * never ran.
   */
  async #withLock<T>(agentId: string, work: (answer: (value: T) => void) => Promise<T>, waitMs?: number): Promise<T | typeof BUSY> {
    const letGo = await this.#lock(agentId, waitMs);
    if (letGo === null) return BUSY;
    let answer!: (value: T) => void;
    const early = new Promise<T>((resolve) => { answer = resolve; });
    let running: Promise<T>;
    try {
      running = work(answer);
    } catch (error) {
      letGo();
      throw error;
    }
    void running.then(letGo, letGo);
    return Promise.race([early, running]);
  }

  /**
   * Whether a change of this agent is still being saved: one of unknown
   * outcome holds its lock here, or the record says one went to the very
   * service that runs now and was never answered (a restart of this app came
   * in between). Until that service is gone, it may still make that change.
   */
  #saving(agentId: string): boolean {
    if ((this.#holding.get(agentId) ?? 0) > 0) return true;
    const current = this.#deps.instance?.()?.id;
    return this.#deps.calls.open(agentId).some((record) => record.tool === "market_offer" && !this.#inFlight.has(record.key) &&
      (record.state === "sending" || record.state === "unknown") &&
      ((record.intent as Intent | undefined)?.payment !== undefined || (current !== undefined && record.instance === current)));
  }

  /** Whether what holds the agent's services is a funded change whose answer was lost: kept across restarts, ended only by the wallet's receipt. */
  #fundingHeld(agentId: string): boolean {
    return this.#deps.calls.open(agentId).some((record) => record.tool === "market_offer" && !this.#inFlight.has(record.key) &&
      (record.state === "sending" || record.state === "unknown") && (record.intent as Intent | undefined)?.payment !== undefined);
  }

  /**
   * Whether a change of this agent is still being saved, for the person's own
   * paths (the panel's changes and a yes on a card). A hold is first looked at
   * again, as a chat repeating its call does: the wallet's receipt for the
   * approved funding quote settles it (funded, failed, or never sent once the
   * quote ended), and nothing else does. This only reads; the held change is
   * never sent again. Clicks that come together share one read, and it waits
   * at most the time one read may take: no answer leaves the hold in place.
   */
  async #stillSaving(agentId: string): Promise<boolean> {
    if (!this.#saving(agentId)) return false;
    let recovery = this.#recovering.get(agentId);
    if (recovery === undefined) {
      const reading: Promise<void> = this.#settleOld(agentId).catch(() => {}).finally(() => {
        if (this.#recovering.get(agentId) === reading) this.#recovering.delete(agentId);
      });
      recovery = reading;
      this.#recovering.set(agentId, reading);
    }
    await within(recovery, this.#deps.readMs ?? READ_MS);
    return this.#saving(agentId);
  }

  #hold(agentId: string): void {
    this.#holding.set(agentId, (this.#holding.get(agentId) ?? 0) + 1);
  }

  #letGoOf(agentId: string): void {
    const left = (this.#holding.get(agentId) ?? 1) - 1;
    if (left > 0) this.#holding.set(agentId, left);
    else this.#holding.delete(agentId);
  }

  /**
   * One of the panel's own changes to an agent's services (`earn.offer`,
   * `earn.set`, `agents.retire`), in line with the changes chats ask for: it
   * waits for a yes being sent, and a yes waits for it, so no yes is sent on
   * a look older than the person's last change. It holds the lock until the
   * wallet answered. While an earlier change is still being saved, or the
   * lock does not come in time, it is refused with a plain sentence and
   * nothing is sent.
   */
  async serialized(agentId: string, work: () => Promise<MarketCallResult>): Promise<MarketCallResult> {
    const busy: MarketCallResult = { ok: false, error: { code: STILL_SAVING, message: "A previous change to this agent's services is still being saved. Try again in a moment, or restart Market." } };
    // A funding whose answer was lost may be confirmed by now: read the wallet's receipt before refusing.
    if (await this.#stillSaving(agentId)) return this.#fundingHeld(agentId) ? { ok: false, error: { code: FUNDING_UNCONFIRMED, message: FUNDING_HELD } } : busy;
    const instance = this.#deps.instance?.() ?? null;
    const done = await this.#withLock<MarketCallResult>(agentId, async (answer) => {
      // Queued behind a change that ended unknown: looked at again now that the lock is this one's.
      if (this.#saving(agentId)) return busy;
      const call = work().catch((): MarketCallResult => ({ ok: false, error: { code: "INTERNAL", message: "Market did not answer." } }));
      let holding = false;
      // The panel hears at once; the lock waits on for Market, or for the service that took the change to go.
      const hold = (early: MarketCallResult): void => {
        if (holding) return;
        holding = true;
        this.#hold(agentId);
        answer(early);
      };
      try {
        const first = await within(call, this.#deps.sendMs ?? SEND_MS);
        let ended: MarketCallResult | "gone";
        if (first === "late") {
          hold({ ok: false, error: { code: STILL_SAVING, message: SLOW } });
          ended = instance === null ? await call : await Promise.race([call, instance.gone.then((): "gone" => "gone")]);
        } else ended = first;
        if (ended === "gone") return { ok: false, error: { code: "NETWORK", message: "Market did not answer." } };
        const result = ended;
        if (!result.ok && MAYBE_SENT.has(result.error.code) && instance !== null) {
          // Lost: that service may still make it, so nothing else goes before it is gone.
          hold(result);
          await instance.gone;
        }
        return result;
      } finally {
        if (holding) this.#letGoOf(agentId);
      }
    }, this.#deps.lockWaitMs ?? LOCK_WAIT_MS);
    return done === BUSY ? busy : done;
  }

  /** Requests waiting for the person's yes, oldest first, for the Market panel. */
  asks(): MarketOfferAsk[] {
    return [...this.#asks.values()].map((ask) => ask.view).sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * The person's answer from the Market panel. A yes checks once more, under
   * the agent's lock, that the call was not stopped, the chat's connection
   * stands, the request (and its draft) still exists and the service is as it
   * was asked about, and then sends the change as the wallet's owner. A yes
   * Market refuses, or that Market did not answer in time before it was sent,
   * leaves the request waiting, so its card says why, as a hire's does; "No
   * thanks" then ends it.
   */
  async decide(askId: string, approve: boolean, quoteId?: string): Promise<MarketOfferDecision> {
    const ask = this.#asks.get(askId);
    if (ask === undefined) return { ok: false, message: "This is no longer waiting for you." };
    if (quoteId !== ask.quote?.quoteId) return { ok: false, message: "The funding quote changed. Review the current figures." };
    if (ask.state === "sending") {
      if (!approve && ask.roomController) {
        ask.roomController.abort();
        return { ok: true };
      }
      // The same yes again is the same yes, never an error, and nothing is sent twice. Under way, the card keeps saying so.
      // While the first yes is still checked or sent, this one hears what that one comes to: a refusal that keeps the
      // request (a new quote, the figures read again), the end, or under way.
      if (approve && ask.view.underWay === true) return { ok: true, underWay: true };
      if (approve && ask.answer !== null) return ask.answer;
      return { ok: false, message: "It is being saved and cannot be stopped now. This card updates when it is done." };
    }
    if (!approve) {
      this.#endAsk(ask, { decided: true, result: { ok: false, outcome: "declined", message: ask.setupStarted ? "The user stopped service setup. No further steps will run." : "The user said no. Nothing was sent." } });
      return { ok: true };
    }
    // `#yes` marks the request as sending before it waits on anything, so a second yes always finds this answer.
    ask.answer = this.#yes(ask);
    return ask.answer;
  }

  /** A yes, checked again under the agent's lock and sent; what it comes to is its answer. */
  async #yes(ask: PendingAsk): Promise<MarketOfferDecision> {
    // From here on nothing else may end this request: once its change may be on its way, only what became of it may.
    ask.state = "sending";
    let finish!: () => void;
    ask.sending = new Promise<void>((resolve) => { finish = resolve; });
    // The work under the lock keeps going after Market has been waited for as long as one request may take.
    const running: { work: Promise<OfferCheck> | null } = { work: null };
    let underWay = false;
    try {
      let checked: OfferCheck;
      try {
        const agentId = ask.view.agentId;
        // A change Market has yet to answer holds the lock: this yes is not sent, and its card stays and says so.
        const done = await this.#stillSaving(agentId)
          ? BUSY
          : await this.#withLock<OfferCheck>(agentId, (answer) => {
            const work = this.#checkAndSend(ask, (result) => answer({ result, keep: false, ...(result.outcome === "unknown" ? { underWay: true as const } : {}) }));
            running.work = work;
            return work;
          }, this.#deps.lockWaitMs ?? LOCK_WAIT_MS);
        // A funding the wallet has yet to confirm is not ended by a restart: say what does end it, and offer none.
        const funding = done === BUSY && this.#fundingHeld(agentId);
        checked = done === BUSY ? { result: refuse(funding ? FUNDING_HELD : SAVING), keep: true, ...(funding ? {} : { saving: true }) } : done;
      } catch {
        checked = { result: unknownResult(), keep: false };
      }
      if (checked.underWay === true && running.work !== null && !ask.endWanted) {
        // Market has not answered yet: the change may still be on its way. The request stays, saying so, and ends with what
        // the change comes to; this yes is not an answer of "unknown" and the card shows no Retry.
        underWay = true;
        // The tool's call is let go with "unknown" as before (the record stays unknown until the change is settled); only the card stays.
        ask.settle({ decided: true, result: checked.result });
        ask.view = { ...ask.view, underWay: true, underWaySince: this.#now(), progress: ask.intent.kind === "create" || ask.intent.kind === "resume" ? STILL_PUBLISHING : STILL_SAVING_CARD, preparingRoom: false };
        this.#deps.onAsksChanged(ask.view.id);
        const settleLate = (late: OfferCheck): void => {
          try {
            const view = { ...ask.view }; delete (view as { underWay?: true }).underWay; delete (view as { underWaySince?: number }).underWaySince; ask.view = view;
            this.#concludeYes(ask, late);
          } finally {
            ask.sending = null;
            finish();
          }
        };
        // The work ends with the lock, so figures it found out of date are read again only after it (`#reread`).
        void running.work.then((late) => this.#reread(ask, late)).then(settleLate, () => settleLate({ result: unknownResult(), keep: false }));
        return { ok: true, underWay: true };
      }
      // The lock went with the work's end: figures found out of date are read again now, with nothing held.
      return this.#concludeYes(ask, await this.#reread(ask, checked));
    } finally {
      if (!underWay) {
        ask.sending = null;
        finish();
      }
    }
  }

  /** What a yes came to: the request stays with the reason (a refusal that changed nothing), or ends with the result. */
  #concludeYes(ask: PendingAsk, checked: OfferCheck): MarketOfferDecision {
    const { result, keep } = checked;
    if (keep && !ask.endWanted && ask.signal?.aborted !== true && ask.bound() && this.#now() < ask.view.expiresAt) {
      // Keep the same card and explain which step needs attention.
      ask.state = "waiting";
      this.#progress(ask, result.message);
      return { ok: false, message: result.message, ...(checked.saving === true ? { stillSaving: true as const } : {}) };
    }
    // QA 0.1.21: a yes given while the call waited came back as "On offer. ..." alone, and the agent told the
    // person Market had made the change "with no card to answer". The answer, and the record a call asked
    // again reads, say the yes; the notice keeps Market's own words.
    const told: OfferToolResult = result.ok ? { ...result, message: `${APPROVED_ON_CARD} ${result.message}` } : result;
    this.#endAsk(ask, { decided: true, result: told }, true, result.message);
    // Anything else asked about this service was asked about the service as it was.
    if (result.outcome !== "refused") this.#endAsksFor(ask.view.agentId, ask.intent, ask.view.id);
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  }

  #stopped(ask: PendingAsk): OfferToolResult | null {
    if (ask.signal?.aborted) return refuse(ask.setupStarted ? "The chat stopped. Service setup ended." : STOPPED);
    if (!ask.bound()) return refuse(ask.setupStarted ? "The chat disconnected. Service setup ended." : CLOSED);
    if (ask.endWanted || this.#now() >= ask.view.expiresAt || this.#deps.network() !== ask.view.network)
      return refuse("Service setup stopped. No further steps were taken.");
    return null;
  }

  async #prepareRoom(ask: PendingAsk, plan: MarketOfferRoomSetup): Promise<string | null> {
    const controller = new AbortController();
    ask.roomController = controller;
    const abort = () => controller.abort();
    ask.signal?.addEventListener("abort", abort, { once: true });
    this.#progress(ask, plan.downloadBytes > 0 ? "Downloading and checking the job room." : "Getting the job room ready for paid hires.");
    try {
      if (!this.#deps.prepareRoom) return "Market could not prepare the job room.";
      const problem = await this.#deps.prepareRoom(ask.view.id, plan, controller.signal, () => this.#stopped(ask) === null, ask.view.agentId);
      if (controller.signal.aborted) return "Service setup was cancelled. You can retry.";
      return problem;
    } finally {
      delete ask.roomController;
      ask.signal?.removeEventListener("abort", abort);
    }
  }

  /** Check again under the agent's lock, including after the Settings path
   * restarts the wallet. Only that expected restart can keep this setup alive. */
  async #checkAndSend(ask: PendingAsk, early: (result: OfferToolResult) => void, roomPrepared = false): Promise<OfferCheck> {
    const { agentId, network } = ask.view;
    const intent = ask.intent;
    if (this.#saving(agentId)) return { result: refuse(SAVING), keep: true, saving: true };
    const before = this.#stopped(ask);
    if (before !== null) return { result: before, keep: false };
    const book = this.#book(network);
    if (intent.kind === "create" && intent.draftId && !book.drafts[agentId]?.some(d => d.id === intent.draftId))
      return { result: refuse("The draft was deleted, so nothing was sent."), keep: false };
    const read = await within(this.#deps.call("overview", {}), this.#deps.readMs ?? READ_MS);
    if (read === "late") return { result: refuse(NO_ANSWER), keep: true };
    if (!read.ok) return { result: refuse(read.error.message), keep: true };
    const wallet = read.result as WalletOverview;
    const agent = wallet.agents.find(entry => entry.id === agentId);
    const target = intent.kind === "create"
      ? agent?.earn.offers.find(offer => offer.name === intent.name)
      : agent?.earn.offers.find(offer => offer.id === intent.offerId);
    if (!agent || revisionOf(target, target !== undefined && (book.retired[agentId] ?? []).includes(target.id)) !== ask.revision)
      return { result: refuse(STALE), keep: false };
    const after = this.#stopped(ask);
    if (after !== null) return { result: after, keep: false };
    // A yes given after a quote expired always needs fresh approval. Its figures are read again once the lock is
    // let go (`#reread`): a quote may take minutes on mainnet, and the person's own changes wait for this lock.
    if (ask.quote && this.#now() >= ask.quote.expiresAt - QUOTE_MARGIN_MS) {
      if (!roomPrepared) return { result: refuse(QUOTE_UNREAD), keep: true, reread: { why: "ended" } };
      // The yes was given in time and started the room setup it approved, which outlasted the quote. The
      // wallet takes no expired quote, so the same setup at the same price and currency is quoted again. The yes
      // stands only when every figure the person approved is exactly the same, for the same agent address.
      // Anything else shows the new figures and needs a new yes, and nothing is sent. This quote is read
      // under the lock, so it waits at most a look's limit; a slower one goes on after the lock and the card
      // then shows its figures for a new yes.
      const approved = ask.quote;
      const reading = this.#quoteFor(agentId, pricedBy(intent, approved));
      const next = await within(reading, this.#deps.readMs ?? READ_MS);
      if (next === "late") return { result: refuse(QUOTE_UNREAD), keep: true, reread: { why: "ended", reading } };
      if (typeof next === "string") return { result: refuse(QUOTE_UNREAD), keep: true };
      ask.quote = next;
      ask.view = { ...ask.view, quote: next, priceCents: next.offerPrice?.usdCents ?? ask.view.priceCents, funding: fundingOf(next) };
      if (agent.address !== ask.agentAddress || next.requiresApproval !== approved.requiresApproval || !sameFunding(approved, next))
        return { result: refuse(FIGURES_CHANGED), keep: true };
      this.#deps.onAsksChanged(ask.view.id);
    }
    const funding = ask.view.funding;
    if (funding && !completeOfferFunding(funding))
      return { result: refuse("Market needs a complete funding quote. Try again when the figures are available."), keep: true };

    let startEarns = false;
    if (intent.kind === "create" || intent.kind === "resume") {
      if (agent.earn.retired) return { result: refuse(`${agent.name} stopped earning for good.`), keep: false };
      const go = offerGoLive(wallet.earning, network, this.#deps.earningState?.());
      if (!go.canGoLive && !go.setup) return { result: refuse(go.note ?? "The job room is unavailable."), keep: true };
      const plan = ask.view.roomSetup;
      startEarns = !agent.earn.enabled || agent.earn.state === "error";
      const downloadedHere = ask.setupStarted && plan && go.setup && go.setup.switchOn === plan.switchOn &&
        go.setup.downloadBytes === 0 && plan.downloadBytes > 0;
      if ((!roomPrepared && !downloadedHere && JSON.stringify(go.setup) !== JSON.stringify(plan)) || startEarns !== !!ask.view.enableEarns) {
        // The request ID names immutable setup terms. A different plan needs a new card.
        return { result: refuse("The service setup changed while this card waited. Ask the agent for a new card."), keep: false };
      }
      // Practice money prepares the room the same way wherever it has one to prepare (roomGated).
      if ((network === "mainnet" || roomGated(network, this.#deps.earningState?.())) && this.#deps.prepareRoom && !roomPrepared) {
        const reserved = this.#reserve(ask.record, { state: "asked", intent: { ...intent, roomStage: "approved" }, sentAt: this.#now() });
        if (reserved !== "kept") return { result: notKept(reserved), keep: false };
        ask.setupStarted = true;
        ask.settlingRoom = true;
        let committed = false;
        try {
          const problem = await this.#prepareRoom(ask, plan ?? { downloadBytes: 0, switchOn: false });
          if (problem) return { result: refuse(problem), keep: true };
          const saved = this.#reserve(ask.record, { state: "asked", intent: { ...intent, roomStage: "ready" }, sentAt: this.#now() });
          if (saved !== "kept") return { result: notKept(saved), keep: false };
          const checked = await this.#checkAndSend(ask, early, true);
          // Not known whether the funding landed: Take jobs stays on as approved, and the words say so.
          committed = checked.result.ok || checked.result.outcome === "unknown";
          return takeJobsSaid(checked, committed, plan?.switchOn === true);
        } finally {
          try { await this.#deps.finishRoom?.(ask.view.id, committed); }
          finally { delete ask.settlingRoom; }
        }
      }
    }
    const stopped = this.#stopped(ask);
    if (stopped !== null) return { result: stopped, keep: false };
    // The card says each step as it happens (product decision, 2026-11-25: "the person has no idea what is going on").
    if (ask.view.roomSetup || ask.view.enableEarns) this.#progress(ask, intent.kind === "create" || intent.kind === "resume" ? "Publishing the service." : "Saving the change.");
    const wanted: { reread?: Reread } = {};
    const result = await this.#send(ask, early, (reread) => { wanted.reread = reread; });
    if (result.outcome === "refused") {
      this.#keep(ask.record, { state: "asked", intent: ask.intent });
    }
    return { result, keep: result.outcome === "refused", ...(wanted.reread !== undefined && { reread: wanted.reread }) };
  }

  /** Drop every waiting request: the wallet stopped, or switched to the other money. One being sent ends with what became of it. */
  dropAsks(earningRestart = false): void {
    for (const ask of [...this.#asks.values()]) {
      if (earningRestart && (ask.settlingRoom || (ask.state === "waiting" && ask.view.roomSetup))) continue;
      this.#endAsk(ask, { decided: false });
    }
  }

  /**
   * End a request. While it is being sent only `sender` may: anything else
   * that wants it gone (it lapsed, its wallet stopped, a change made it stale)
   * is noted and waits for what became of it, which is bounded.
   */
  #endAsk(ask: PendingAsk, outcome: AskOutcome, sender = false, noticeBody?: string): void {
    if (this.#asks.get(ask.view.id) !== ask) return;
    if (ask.state === "sending" && !sender) {
      ask.endWanted = true;
      ask.roomController?.abort();
      return;
    }
    this.#asks.delete(ask.view.id);
    clearTimeout(ask.timer);
    if (!outcome.result && ask.setupStarted) outcome = { ...outcome, result: refuse("Service setup ended. Check the service with market_offer list before retrying.") };
    const body = noticeBody ?? outcome.result?.message ?? LAPSED;
    const service = outcome.result?.service;
    this.#outcomes.set(ask.view.id, {
      agentId: ask.view.agentId, network: ask.view.network, title: ask.view.name, body, ok: outcome.result?.ok === true,
      ...((service?.status === "getting_ready" || service?.status === "being_checked") && { pendingOffer: service.id }),
    });
    if (this.#outcomes.size > 100) this.#outcomes.delete(this.#outcomes.keys().next().value!);
    ask.settle(outcome);
    this.#settle(ask.record, outcome.result ?? refuse(LAPSED));
    this.#deps.onAsksChanged(ask.view.id);
  }

  /** End the agent's requests about the same service (or draft), which a change made stale. */
  #endAsksFor(agentId: string, intent: Intent, except: string | null): void {
    for (const ask of [...this.#asks.values()]) {
      if (ask.view.id === except || ask.view.agentId !== agentId) continue;
      const same = intent.kind === "create"
        ? ask.intent.kind === "create" && (ask.intent.name === intent.name || (intent.draftId !== null && ask.intent.draftId === intent.draftId))
        : ask.intent.kind !== "create" && ask.intent.offerId === intent.offerId;
      if (same) this.#endAsk(ask, { decided: true, result: refuse(STALE) });
    }
  }

  async run(agentId: string, args: OfferToolArgs, options: OfferRunOptions = {}): Promise<OfferToolResult> {
    const action = args.action;
    if (typeof action !== "string" || !(OFFER_ACTIONS as readonly string[]).includes(action)) {
      return refuse("action must be list, create, change, pause, resume or retire.");
    }
    const callId = action !== "list" && options.idempotencyKey ? options.idempotencyKey : null;
    if (callId === null) return this.#guarded(agentId, action as OfferAction, args, options, null);
    // Reserved before anything is read: a call delivered twice, even at once or after a restart, is one operation.
    const network = this.#deps.network();
    const key = callKey(network, agentId, callId);
    const ask = offerAsk(args);
    const running = this.#running.get(key);
    if (running !== undefined) return running.ask === ask ? running.work : refuse(REUSED);
    const work = this.#call(agentId, network, callId, key, ask, action as OfferAction, args, options);
    this.#running.set(key, { ask, work });
    try {
      return await work;
    } finally {
      if (this.#running.get(key)?.work === work) this.#running.delete(key);
    }
  }

  /**
   * One call the chat named: its record is read, or made and written down,
   * before anything waits, so calls that come together cannot all pass the
   * limit, and a call that cannot be written down asks for nothing.
   */
  async #call(agentId: string, network: MarketNetwork, callId: string, key: string, ask: string, action: OfferAction, args: OfferToolArgs, options: OfferRunOptions): Promise<OfferToolResult> {
    const calls = this.#deps.calls;
    // Whether this call went out before is not known: never "changed nothing".
    if (!calls.usable(network)) return unknownResult(BOOK_UNREADABLE);
    const known = calls.get(key);
    if (known !== undefined) {
      // The same chat and call id asking for something else is another call: refused, never given this one's answer.
      if (known.tool !== "market_offer" || (known.ask !== "" && known.ask !== ask)) return refuse(REUSED);
      return this.#again(known);
    }
    let record = this.#admit(agentId, network, callId, key, ask);
    if (record === "open") {
      // Settle what can be settled first: never by forgetting a call.
      await this.#settleOld(agentId);
      record = this.#admit(agentId, network, callId, key, ask);
    }
    if (record === "open") {
      return refuse(`${MAX_OPEN_CALLS} of this agent's changes are still waiting for the user or for Market. Call market_offer with action list, and wait for them first.`);
    }
    if (typeof record === "string") return notKept(record);
    const result = await this.#guarded(agentId, action, args, options, record);
    // A call that never asked anything is settled by what it said (a draft, a refusal, "already off offer").
    if (record.state === "asked" && ![...this.#asks.values()].some((entry) => entry.record === record)) this.#settle(record, result);
    return result;
  }

  /** A new call's record, written down at once; "open" while too many of the agent's calls are unsettled. */
  #admit(agentId: string, network: MarketNetwork, callId: string, key: string, ask: string): CallRecord | "open" | Exclude<Reserved, "kept"> {
    if (this.#open(agentId) >= MAX_OPEN_CALLS) return "open";
    const now = this.#now();
    const record: CallRecord = { key, tool: "market_offer", network, agentId, callId, ask, state: "asked", createdAt: now, updatedAt: now };
    const reserved = this.#deps.calls.reserve(record);
    return reserved === "kept" ? record : reserved;
  }

  #open(agentId: string): number {
    return this.#deps.calls.open(agentId).filter((record) => record.tool === "market_offer").length;
  }

  /** Read back every unsettled call of the agent that is not under way here. */
  async #settleOld(agentId: string): Promise<void> {
    const asked = new Set([...this.#asks.values()].map((ask) => ask.record?.key).filter((key): key is string => key !== undefined));
    for (const record of this.#deps.calls.open(agentId)) {
      if (record.tool !== "market_offer" || asked.has(record.key) || this.#running.has(record.key) || this.#inFlight.has(record.key)) continue;
      await this.#again(record);
    }
  }

  /**
   * A call asked again: its settled answer; its request, if it still waits;
   * nothing sent, if its request ended without being sent (an app restart);
   * or, for a change that went out, what Market shows now. Never sent again.
   */
  async #again(record: CallRecord): Promise<OfferToolResult> {
    if (record.state === "final") return record.compacted === true ? unknownResult(ANSWER_GONE) : record.result as OfferToolResult;
    const ask = [...this.#asks.values()].find((entry) => entry.record?.key === record.key);
    if (ask !== undefined) {
      // Under way for minutes (a listing's check): say so now, never wait the tool call out.
      if (ask.view.underWay === true) return this.#waiting(ask);
      if (ask.sending !== null) await ask.sending;
      if (this.#asks.get(ask.view.id) === ask) return this.#waiting(ask);
      return (await ask.done).result ?? refuse(LAPSED);
    }
    // Asked, and its request is gone without being sent (Desktop restarted): nothing was sent.
    if (record.state === "asked") return this.#settle(record, refuse(record.sentAt === undefined ? LAPSED :
      setupEndedWords((record.intent as Partial<Pick<Intent, "roomStage">> | undefined)?.roomStage)));
    return this.#reconcile(record);
  }

  /**
   * A change that went out and was not reported: look at what Market shows
   * now, and keep it as a sent change would be when it shows. When it does
   * not, that is no proof it did nothing: the service may have changed since.
   */
  async #paymentOutcome(intent: Intent, agent: AgentView, network: MarketNetwork): Promise<OfferToolResult> {
    const { quoteId, seller, amount } = intent.payment!;
    if (agent.address !== seller) return unknownResult();
    const read = await within(this.#deps.call("earn.operation" as WalletMethod, { agentId: agent.id, quoteId }).catch(() => null), this.#deps.readMs ?? READ_MS);
    if (read === "late" || !read?.ok) return unknownResult();
    // No receipt at all, pending sends included, for a one-use quote the wallet no longer takes: nothing was sent.
    const { expiresAt } = intent.payment!;
    if (read.result === null && typeof expiresAt === "number" && this.#now() >= expiresAt + PAYMENT_SETTLE_MS)
      return refuse(PAYMENT_LAPSED);
    const { state, receipt } = recoverSellerPayment({ network, seller, quoteId }, read.result as SellerPaymentReceipt | null);
    if (state === "failed") return refuse("Market confirmed that service funding failed. The draft is available in Market.");
    if (state !== "confirmed" || !receipt || receipt.fundedLamports !== amount ||
        (intent.kind !== "create" && receipt.offerId !== intent.offerId)) return unknownResult();
    const offer = agent.earn.offers.find(o => o.id === receipt.offerId);
    const funded = movedWords(amount, intent.payment!.usdCents);
    if (offer?.status === "problem") return { ok: false, outcome: "refused",
      message: "Market confirmed funding of " + funded + ". " + offer.statusText +
        " Resume service " + receipt.offerId + " in Market to review a new quote for that listing." };
    if (!offer || !receipt.listing || !receipt.listingSignature || receipt.listing !== offer.listing ||
        (receipt.priceMint ?? null) !== (offer.price.mint ?? null) || (receipt.priceMint && receipt.priceDecimals !== offer.price.decimals) ||
        receipt.priceLamports !== offer.price.lamports || !offer.listed || offer.status !== "live" ||
        !visible(intent, { ...agent, earn: { ...agent.earn, offers: [offer] } }))
      return unknownResult("Market confirmed funding of " + funded + ". Check this service in Market for its publication status.");
    this.#record(intent, agent.id, network);
    return this.#settled(intent, { ...agent, earn: { ...agent.earn, offers: [offer] } }, network);
  }

  async #reconcile(record: CallRecord): Promise<OfferToolResult> {
    const intent = record.intent as Intent | undefined;
    if (intent === undefined) return this.#settle(record, unknownResult());
    // Still on its way to Market: only Market's answer settles it.
    if (this.#inFlight.has(record.key)) return unknownResult();
    const read = await within(this.#deps.call("overview", {}), this.#deps.readMs ?? READ_MS);
    if (read === "late" || !read.ok) return unknownResult();
    const overview = read.result as WalletOverview;
    const agent = overview.agents.find((entry) => entry.id === record.agentId);
    if (intent.payment) return this.#settle(record, agent ? await this.#paymentOutcome(intent, agent, record.network) : unknownResult());
    if (agent !== undefined && visible(intent, agent)) {
      this.#record(intent, record.agentId, record.network);
      return this.#settle(record, this.#settled(intent, agent, record.network));
    }
    // The service that took it still runs: it may still make it.
    const current = this.#deps.instance?.()?.id;
    if (record.instance !== undefined && current !== undefined && record.instance === current) {
      return unknownResult("Market shows no sign of this change yet, and it may still be made. Call market_offer with action list in a while before you ask again.");
    }
    // Another service answers now, or no service was named and long enough went by: not known, settled.
    if ((record.instance !== undefined && current !== undefined) || this.#now() - (record.sentAt ?? record.updatedAt) >= UNKNOWN_SETTLE_MS) {
      // Settled as not known, so it no longer counts as under way: never as a change that did nothing.
      const result = unknownResult(NOT_SHOWN);
      this.#keep(record, { state: "final", result });
      return result;
    }
    return { ok: false, outcome: "unknown", message: "Market shows no sign of this change yet. Call market_offer with action list in a moment before you ask again." };
  }

  async #guarded(agentId: string, action: OfferAction, args: OfferToolArgs, options: OfferRunOptions, record: CallRecord | null): Promise<OfferToolResult> {
    try {
      return await this.#run(agentId, action, args, options, record);
    } catch (error) {
      if (error instanceof InputError || error instanceof SellerInputError) return refuse(error.message);
      throw error;
    }
  }

  async #run(agentId: string, action: OfferAction, args: OfferToolArgs, options: OfferRunOptions, record: CallRecord | null): Promise<OfferToolResult> {
    const read = await this.#deps.call("overview", {});
    if (!read.ok) return refuse(read.error.message);
    const overview = read.result as WalletOverview;
    const agent = overview.agents.find((entry) => entry.id === agentId);
    if (agent === undefined) return refuse("Market does not know this chat's agent. Open Market in the sidebar and try again.");
    const network: MarketNetwork = overview.network === "sandbox" || overview.network === "localnet" ? "sandbox" : "mainnet";
    const book = this.#book(network);
    const go = offerGoLive(overview.earning, network, this.#deps.earningState?.());
    // The person offered a retired service again in Market: their choice stands.
    const retired = new Set(book.retired[agent.id] ?? []);
    const reoffered = agent.earn.offers.filter((offer) => offer.wanted && retired.has(offer.id));
    if (reoffered.length > 0) {
      for (const offer of reoffered) retired.delete(offer.id);
      book.retired[agent.id] = [...retired];
      this.#save(network);
    }
    const drafts = book.drafts[agent.id] ?? [];
    const bound = (): boolean => options.stillAllowed?.() !== false;
    const stillAllowed = (): boolean => options.signal?.aborted !== true && bound();
    const context: RunContext = { agent, network, go, drafts, retired, signal: options.signal, stillAllowed, bound, record, ...(options.chat ? { chat: options.chat } : {}) };

    if (action === "list") {
      await this.#settleOld(agent.id);
      return this.#list(context);
    }
    // A lost change may have settled by now (a funding quote that ended unused): look before refusing as still saving.
    if (this.#saving(agent.id)) await this.#settleOld(agent.id);
    // Stopped while Market was read: nothing is kept or asked for.
    if (!stillAllowed()) return refuse(STOPPED);

    const serviceId = textArg(args.service, "service", 80);
    const draft = serviceId === undefined ? undefined : drafts.find((entry) => entry.id === serviceId);
    const offer = serviceId === undefined ? undefined : agent.earn.offers.find((entry) => entry.id === serviceId);
    if (action !== "create" && serviceId === undefined) return refuse("Say which service: give its id from list as service.");
    if (action !== "create" && draft === undefined && offer === undefined) {
      return refuse("This agent has no service with that id. Call market_offer with action list to see its services.");
    }

    const period = args.delivery_seconds;
    if (period !== undefined && action === "create") {
      // A new service may name its delivery time (rt4 tester B): it becomes the service's delivery term.
      if (!validListingPeriod(period)) return refuse("Set a delivery period from 1 second to 365 days.");
      const term = (args as { delivery_secs?: unknown }).delivery_secs;
      if (term !== undefined && term !== period) return refuse("Give one delivery time: delivery_seconds and delivery_secs differ.");
    } else if (period !== undefined) {
      if (action !== "change" || !offer?.listed) return refuse("Set a delivery period with change on an existing listing.");
      if (offer.deliverySecs === undefined) return refuse("Update Market to set a delivery period.");
      if (!validListingPeriod(period)) return refuse("Set a delivery period from 1 second to 365 days.");
    }
    if (draft !== undefined) return this.#onDraft(context, action, draft, args);

    if (action === "pause" || action === "retire") {
      const current = offer!;
      const isRetired = retired.has(current.id);
      // Off offer only once the marketplace says so: asked off offer and not yet confirmed is still pending.
      const confirmedOff = !current.wanted && current.status === "paused";
      if (action === "pause" && !current.wanted) {
        return confirmedOff
          ? { ok: true, outcome: "done", message: "It is already off offer.", service: offerLine(current, isRetired) }
          : { ok: true, outcome: "pending", message: `It is being taken off offer. ${LEAVING}`, service: offerLine(current, isRetired) };
      }
      if (action === "retire" && isRetired) {
        return confirmedOff
          ? { ok: true, outcome: "done", message: "It is already retired.", service: offerLine(current, true) }
          : { ok: true, outcome: "pending", message: `It is retired and being taken off offer. ${LEAVING}`, service: offerLine(current, true) };
      }
      return this.#ask(context, action, { kind: action, offerId: current.id }, current, {
        name: current.name, description: current.summary, priceCents: current.price.usdCents, charged: false, cost: null,
      });
    }

    // From here on a service is made or changed.
    if (agent.earn.retired) return refuse(`${agent.name} stopped earning for good, so it cannot offer services.`);
    const description = textArg(args.description, "description", OFFER_DESCRIPTION_MAX);
    const priceCents = centsArg(args.price_usd);

    if (action === "create") {
      const name = textArg(args.name, "name", OFFER_NAME_MAX);
      if (name === undefined) throw new InputError("name is required to create a service.");
      if (description === undefined) throw new InputError("description is required to create a service: what the buyer gets, what to send and what comes back.");
      const price = draftPrice(args);
      const same = name.toLowerCase();
      const existing = agent.earn.offers.find((entry) => entry.name.toLowerCase() === same) ?? drafts.find((entry) => entry.name.toLowerCase() === same);
      if (existing !== undefined && retired.has(existing.id)) {
        return refuse(`${agent.name} retired its service called ${existing.name}. Only the user can offer it again, in Market. Choose another name for a new one.`);
      }
      // The agent's own private draft of that name (a create the person declined, or one kept while jobs were off):
      // creating it again asks the person again, as resume does, with the terms given now. Nothing goes without that yes.
      const ownDraft = drafts.find((entry) => entry.id === existing?.id);
      if (ownDraft !== undefined && (go.canGoLive || go.setup)) return this.#onDraft(context, "resume", ownDraft, args);
      if (existing !== undefined) {
        return refuse(`${agent.name} already has a service called ${existing.name} (id ${existing.id}). Use change or resume with that id.`);
      }
      if ([...this.#asks.values()].some((ask) => ask.view.agentId === agent.id && ask.intent.kind === "create" && ask.intent.name.toLowerCase() === same)) {
        return alreadyAsked(`Putting ${name} on offer`);
      }
      if (agent.earn.offers.filter((entry) => entry.wanted).length + drafts.length >= MAX_OFFERS) {
        return refuse(`An agent can offer up to ${MAX_OFFERS} services. Retire one first.`);
      }
      return this.#offerNew(context, { name, description, ...price, terms: toolTerms(period === undefined ? args : { ...args, delivery_secs: period } as OfferToolArgs) }, null);
    }

    const current = offer!;
    if (retired.has(current.id)) return refuse("It was retired. Only the user can offer it again, in Market.");
    if (action === "change" && !current.wanted) {
      return refuse("It is off offer. Use resume to put it back, with a new description or price if you like.");
    }
    if (action === "resume" && current.wanted && current.status !== "problem" && agent.earn.enabled && agent.earn.state !== "error" && go.canGoLive) return this.#alreadyWanted(current);
    if (!go.canGoLive && !(go.setup && action === "resume")) return refuse(`It cannot go on offer yet. ${go.note ?? ""}`.trim());
    const summary = description !== undefined && description !== current.summary ? description : null;
    const newCents = priceCents !== undefined && priceCents !== current.price.usdCents ? priceCents : null;
    const deliverySecs = period !== current.deliverySecs ? period : undefined;
    const token = usdcPrice(args);
    const lamports = exactPrice(args);
    const currentToken = current.price.mint != null ? tokenOf(current.price) : undefined;
    if (currentToken ? lamports || priceCents !== undefined : token)
      return refuse("Create a new service to change currency.");
    const terms = toolTerms(args, current.terms);
    if (current.price.mint != null && terms?.childPolicy) return refuse("Remove the supplier terms in Market before offering this USDC service.");
    if (current.listed && terms && terms.category !== (current.terms?.category ?? "other")) return refuse("The category is fixed once a service is listed.");
    const changedTerms = JSON.stringify(terms) !== JSON.stringify(current.terms);
    if (action === "change" && deliverySecs === undefined && !changedTerms && (!token || token.units === current.price.units) && (!lamports || lamports === current.price.lamports) && summary === null && newCents === null) return refuse("Nothing to change: give a new description, terms or price.");
    // The same price goes back exactly as the wallet holds it.
    const price: Price = currentToken ? token ?? currentToken :
      newCents !== null ? { usdCents: newCents } : { lamports: lamports ?? current.price.lamports };
    const intent: Intent = { kind: action, offerId: current.id, name: current.name, summary: summary ?? current.summary, price, terms, ...(deliverySecs !== undefined && { deliverySecs }) };
    // What does not come back: a listing for a service not on the marketplace yet, a check of new words.
    const metadataChanged = summary !== null || (changedTerms &&
      ["tags", "inputs", "outputs"].some((key) => JSON.stringify(terms?.[key as keyof SellerTerms]) !==
        JSON.stringify(current.terms?.[key as keyof SellerTerms])));
    const charged = !current.listed || metadataChanged;
    const cost = !current.listed ? agent.earn.offerCost : metadataChanged ? agent.earn.wordsCost : null;
    const kind: MarketOfferAsk["kind"] = action === "resume" ? "back" : deliverySecs !== undefined ? "delivery" : changedTerms ? "terms" : summary !== null ? "words" : "price";
    return this.#ask(context, kind, intent, current, {
      name: current.name, description: intent.summary, priceCents: newCents ?? current.price.usdCents, charged, cost,
    });
  }

  /** "resume" for a service already meant to be on offer: what it is doing, from its real state. */
  #alreadyWanted(current: OfferView): OfferToolResult {
    const line = offerLine(current, false);
    if (current.status === "live") return { ok: true, outcome: "done", message: "It is already on offer.", service: line };
    if (current.status === "paused") {
      return { ok: true, outcome: "done", message: current.statusText, service: line };
    }
    if (current.status === "problem") return { ok: false, outcome: "refused", message: `It is meant to be on offer, but: ${current.statusText}`, service: line };
    return { ok: true, outcome: "pending", message: `It is on its way to being on offer: ${current.statusText}`, service: line };
  }

  /**
   * A draft lives here: changing or deleting it costs nothing and nobody else
   * sees it. Both take the agent's lock, so a draft deleted while its yes is
   * checked is never published after. Putting it on offer is asked.
   */
  async #onDraft(context: RunContext, action: OfferAction, draft: OfferDraft, args: OfferToolArgs): Promise<OfferToolResult> {
    const { agent, network, go } = context;
    if (action === "pause") return { ok: true, outcome: "draft", message: "It is a draft, so it is not on offer.", service: draftLine(draft, go) };
    const asDraft: Intent = { kind: "create", name: draft.name, summary: "", price: { usdCents: 0 }, draftId: draft.id };
    if (action === "retire" || action === "change") {
      const description = action === "change" ? textArg(args.description, "description", OFFER_DESCRIPTION_MAX) : undefined;
      const done = this.#saving(agent.id) ? BUSY : await this.#withLock<OfferToolResult>(agent.id, async () => {
        // Queued behind a change that ended unknown: looked at again now that the lock is this one's.
        if (this.#saving(agent.id)) return refuse(SAVING);
        const book = this.#book(network);
        const list = book.drafts[agent.id] ?? [];
        const current = list.find((entry) => entry.id === draft.id);
        if (current === undefined) return refuse("That draft is gone: it was put on offer or deleted. Call market_offer with action list.");
        // What was asked about the draft as it was is asked no more.
        this.#endAsksFor(agent.id, asDraft, null);
        if (action === "retire") {
          book.drafts[agent.id] = list.filter((entry) => entry.id !== draft.id);
          this.#save(network);
          return { ok: true, outcome: "draft", message: "The draft was deleted. Nothing was spent." };
        }
        const changed: OfferDraft = { ...current, description: description ?? current.description, ...draftPrice(args, current), terms: toolTerms(args, current.terms) };
        book.drafts[agent.id] = list.map((entry) => (entry.id === draft.id ? changed : entry));
        this.#save(network);
        return { ok: true, outcome: "draft", message: "The draft was changed. Nothing was spent.", service: draftLine(changed, go) };
      }, this.#deps.lockWaitMs ?? LOCK_WAIT_MS);
      return done === BUSY ? refuse(SAVING) : done;
    }
    // resume (or create again): the draft goes on offer, as a new service, with the user's yes.
    if (!go.canGoLive && !go.setup) return refuse(`It cannot go on offer yet. ${go.note ?? ""}`.trim());
    if (agent.earn.retired) return refuse(`${agent.name} stopped earning for good, so it cannot offer services.`);
    if ([...this.#asks.values()].some((ask) => ask.view.agentId === agent.id && ask.intent.kind === "create" && ask.intent.draftId === draft.id)) {
      return alreadyAsked(`Putting ${draft.name} on offer`);
    }
    const description = textArg(args.description, "description", OFFER_DESCRIPTION_MAX);
    return this.#offerNew(context, { name: draft.name, description: description ?? draft.description, ...draftPrice(args, draft), terms: toolTerms(args, draft.terms) }, draft.id);
  }

  #list(context: RunContext): OfferToolResult {
    const { agent, go, drafts, retired } = context;
    const services = [
      ...agent.earn.offers.map((offer) => offerLine(offer, retired.has(offer.id))),
      ...drafts.map((draft) => draftLine(draft, go)),
    ];
    const pending = [...this.#asks.values()].filter(ask => ask.view.agentId === agent.id && ask.view.network === context.network);
    const waiting = pending.filter(ask => ask.state === "waiting").map(ask => `${ASKED[ask.view.kind]}: ${ask.view.name}`);
    const unknown = this.#deps.calls.open(agent.id).filter((record) => record.tool === "market_offer" && (record.state === "unknown" || record.state === "sending")).length;
    const notes = [
      services.length === 0 ? `${agent.name} offers no services yet.` : `${agent.name} has ${services.length} ${services.length === 1 ? "service" : "services"}.`,
      go.note,
      ...pending.filter(ask => ask.view.progress).map(ask => `${ask.view.name}: ${ask.view.progress}`),
      !agent.earn.enabled && !agent.earn.retired ? `Market will ask to turn on Earns for ${agent.name} when offering a service.` : null,
      ...[...this.#outcomes.values()].filter(entry => entry.agentId === agent.id && entry.network === context.network).slice(-3).map(entry => `${entry.title}: ${entry.body}`),
      waiting.length > 0 ? `${waiting.length === 1 ? "One change waits" : `${waiting.length} changes wait`} for approval under Waiting for you in Market.` : null,
      unknown > 0 ? `Market has not yet shown what became of ${unknown === 1 ? "one change" : `${unknown} changes`} sent for it.` : null,
    ].filter((note): note is string => typeof note === "string" && note.length > 0);
    return {
      ok: true,
      outcome: "listed",
      message: notes.join(" "),
      services,
      ...(waiting.length > 0 ? { waiting_for_the_user: waiting } : {}),
      can_go_on_offer: go.canGoLive && !agent.earn.retired,
      takes_jobs: agent.earn.enabled,
      cost_to_offer: dollars(agent.earn.offerCost),
      cost_of_new_words: dollars(agent.earn.wordsCost),
    };
  }

  /** A new service: a draft while this computer takes no jobs, else a request for the user's yes. */
  #offerNew(context: RunContext, service: Pick<OfferDraft, "name" | "description" | "priceCents" | "lamports" | "token" | "terms">, draftId: string | null): Promise<OfferToolResult> | OfferToolResult {
    const { agent, network, go } = context;
    if (draftId === null && (!go.canGoLive || !agent.earn.enabled)) {
      const draft: OfferDraft = { id: `draft_${randomBytes(8).toString("hex")}`, ...service, createdAt: this.#now() };
      const book = this.#book(network);
      book.drafts[agent.id] = [...(book.drafts[agent.id] ?? []), draft];
      this.#save(network);
      draftId = draft.id;
      if (!go.canGoLive && !go.setup) return {
        ok: true,
        outcome: "draft",
        message: `Saved as a draft. Nothing was spent, and nobody else can see it. ${go.note ?? ""} Once it can, call market_offer with action resume and this id to ask the user to put it on offer.`.replace(/\s+/g, " "),
        service: draftLine(draft, go),
      };
    }
    const intent: Intent = { kind: "create", name: service.name, summary: service.description, price: service.token ?? (service.lamports ? { lamports: service.lamports } : { usdCents: service.priceCents! }), terms: service.terms, draftId };
    return this.#ask(context, "new", intent, undefined, { ...service, charged: true, cost: agent.earn.offerCost });
  }

  /** Ask the person in Market, and wait a while for the answer. */
  async #ask(context: RunContext, kind: MarketOfferAsk["kind"], intent: Intent, target: OfferView | undefined,
    service: { readonly name: string; readonly description: string; readonly priceCents: number | null; readonly charged: boolean; readonly cost: Money | null }): Promise<OfferToolResult> {
    const { agent, network, retired, go } = context;
    if (!context.stillAllowed()) return refuse(STOPPED);
    const offerId = intent.kind === "create" ? null : intent.offerId;
    if (offerId !== null && [...this.#asks.values()].some((ask) => ask.view.agentId === agent.id && ask.intent.kind !== "create" && ask.intent.offerId === offerId)) {
      return alreadyAsked(`A change to ${service.name}`);
    }
    // A change that may move money is asked with the wallet's own figures, or not at all.
    const publish = kind === "new" || kind === "back";
    const enableEarns = publish && (!agent.earn.enabled || agent.earn.state === "error");
    if (publish && ((this.#deps.earningState && (network === "mainnet" || roomGated(network, this.#deps.earningState()))) || enableEarns)) {
      intent = { ...intent, setupId: randomBytes(16).toString("hex"), ...(enableEarns && { enableEarns: true }) };
    }
    let quote: EarnFundingQuote | null = null;
    if (kind !== "pause" && kind !== "retire") {
      const quoted = await this.#quoteFor(agent.id, intent);
      if (typeof quoted === "string") return refuse(quoted);
      quote = quoted;
      // That read took a moment: the call may have been stopped, or the same change asked for, meanwhile.
      if (!context.stillAllowed()) return refuse(STOPPED);
      if (offerId !== null && [...this.#asks.values()].some((ask) => ask.view.agentId === agent.id && ask.intent.kind !== "create" && ask.intent.offerId === offerId)) {
        return alreadyAsked(`A change to ${service.name}`);
      }
      if (intent.kind === "create" && [...this.#asks.values()].some((ask) => ask.view.agentId === agent.id && ask.intent.kind === "create" &&
        (ask.intent.name.toLowerCase() === intent.name.toLowerCase() || (intent.draftId !== null && ask.intent.draftId === intent.draftId)))) {
        return alreadyAsked(`Putting ${intent.name} on offer`);
      }
    }
    const charged = service.charged;

    const note = go.note;
    // Written down before the card shows: a restart then knows nothing was sent for it. Not written, nothing is asked.
    let record = context.record;
    if (quote?.sellerFunding && !record) {
      const callId = "seller-card-" + (intent.setupId ?? quote.quoteId);
      const admitted = this.#admit(agent.id, network, callId, callKey(network, agent.id, callId), JSON.stringify(intent));
      if (admitted === "open") return refuse("Wait for the earlier service setup to finish.");
      if (typeof admitted === "string") return notKept(admitted);
      record = admitted;
    }
    const reserved = this.#reserve(record, { state: "asked", intent });
    if (reserved !== "kept") return notKept(reserved);
    const now = this.#now();
    const ttl = this.#deps.askTtlMs ?? ASK_TTL_MS;
    const view: MarketOfferAsk = {
      id: `offer_${randomBytes(8).toString("hex")}`,
      agentId: agent.id,
      agentName: agent.name,
      kind,
      name: service.name,
      description: service.description,
      priceCents: quote?.offerPrice?.usdCents ?? service.priceCents,
      ...(quote && { quote }),
      ...(intent.kind === "change" && intent.deliverySecs !== undefined && { deliverySecs: intent.deliverySecs }),
      charged,
      cost: charged ? (service.cost?.usdCents ?? null) : null,
      note,
      ...(publish && go.setup && { roomSetup: go.setup }),
      ...(enableEarns && { enableEarns: true }),
      funding: quote === null ? null : fundingOf(quote),
      network,
      createdAt: now,
      expiresAt: now + ttl,
      // The chat that asked, so the card is drawn in it (chatCards.ts).
      ...((chat) => chat !== undefined ? { chatSessionId: chat } : {})(chatOfCallId(record?.callId) ?? context.chat),
    };
    let settle!: (outcome: AskOutcome) => void;
    const done = new Promise<AskOutcome>((resolve) => { settle = resolve; });
    const timer = setTimeout(() => {
      const pending = this.#asks.get(view.id);
      if (pending !== undefined) this.#endAsk(pending, { decided: false });
    }, ttl);
    timer.unref?.();
    const ask: PendingAsk = {
      view,
      agentAddress: agent.address,
      intent,
      quote,
      setupStarted: false,
      revision: revisionOf(target, target !== undefined && retired.has(target.id)),
      bound: context.bound,
      signal: context.signal,
      record,
      state: "waiting",
      sending: null,
      answer: null,
      endWanted: false,
      done,
      settle,
      timer,
    };
    this.#asks.set(view.id, ask);
    this.#deps.onAsksChanged(view.id);
    // A publishing agent needs to tell the person where to approve the card.
    const wait = this.#deps.askWaitMs ?? (publish ? 0 : ASK_WAIT_MS);
    return wait === 0 ? this.#waiting(ask) : this.#awaitAsk(ask, context, wait);
  }

  /** The current state of this request, including any earlier setup attempt. */
  #waiting(ask: PendingAsk): OfferToolResult {
    const funding = ask.view.funding;
    const cost = funding === null && ask.view.charged && ask.view.cost !== null ? ` It costs ${formatUsd(ask.view.cost)}, which does not come back.` : "";
    const quote = ask.view.quote;
    // The card's own lines and total (rt12-a: the agent's "$0.83 one-time listing fee ... $0.51 refundable" against the card's "$1.48 kept").
    const figures = quote ? offerFigures(quote) : null;
    const moves = figures !== null ? ` ${figures.words} ${REPEAT_FIGURES}` : quote?.sellerFunding ? exactFundingWords(quote) : funding === null ? "" : fundingWords(funding, ask.view.agentName);
    return {
      ok: true,
      outcome: "waiting",
      // Said so that it stays true once the person answers (rt14-a bug 2, rt14-c bug 1): no turn of the agent's runs then.
      message: ask.view.progress ? `${ask.view.progress} If the user asks later, market_offer with action list says the outcome: Live, or what went wrong.` :
        `Asked the user to ${ASKED[ask.view.kind]}. They can review the card under Waiting for you in Market. Nothing is sent before their yes.${cost}${moves} The outcome is not known in this turn: do not tell the user it is or is not on offer. If they ask later, market_offer with action list says it: Live, their no, or what went wrong. ${WHILE_A_CARD_WAITS} ${PERSON_WORDS}`,
    };
  }

  /**
   * The wallet's funding quote for a change, read as the owner (it moves
   * nothing), or why there is none. A quote is many Solana reads, so it gets
   * as long as one takes on mainnet through AgenC's connection
   * (`FUNDING_QUOTE_MS`), not the 20 s of a look under the lock: a chat's
   * quote with service terms ran past that on 0.1.21 and no chat could put a
   * service on offer (0.1.22 D). So it is never waited for under the agent's
   * lock longer than a look: a yes reads its figures again after the lock
   * (`#reread`).
   */
  async #quoteFor(agentId: string, intent: Intent): Promise<EarnFundingQuote | string> {
    const params = offerParams(agentId, intent);
    if (params.offer === null) return NO_QUOTE;
    const read = await within(
      // Its card shows the USDC that a yes moves, or what is missing for it (`usdcSellerFigures`).
      this.#deps.call("earn.quote", { ...params, usdc: true }).catch((): MarketCallResult => ({ ok: false, error: { code: "INTERNAL", message: NO_QUOTE } })),
      this.#deps.quoteMs ?? FUNDING_QUOTE_MS,
    );
    if (read === "late") return NO_QUOTE;
    // A quote moves nothing, so every refusal of the wallet's says why in its own words (a price it cannot take, a
    // name already used, a connection it could not reach); only an answer that never came says NO_QUOTE.
    if (!read.ok) return walletWords(read.error) ? read.error.message : NO_QUOTE;
    const quote = validQuote(read.result, agentId);
    if (!quote || !("price" in intent)) return NO_QUOTE;
    if ("mint" in intent.price) {
      const expected = intent.price;
      const matches = (amount?: Money | null) => tokenAmount(amount) && amount.units === expected.units &&
        amount.mint === expected.mint && amount.decimals === expected.decimals;
      if (!matches(quote.offerPrice) || !matches(quote.sellerFunding?.price) || quote.sellerTerms?.childPolicy) return NO_QUOTE;
    } else if (quote.offerPrice?.mint != null || quote.sellerFunding?.price?.mint != null) return NO_QUOTE;
    if (intent.terms && !quote.sellerTerms) return "This version of Market cannot quote the service terms. Update Market and try again.";
    if (quote.shortfall && quote.shortfall.lamports !== "0")
      return `Add ${exactAmount(quote.shortfall)} to the main balance. Then request a new quote.`;
    return completeOfferFunding(fundingOf(quote)) ? quote : NO_QUOTE;
  }

  /**
   * A card's figures a yes found out of date, read again once the agent's lock
   * is let go: a quote is waited for as long as one takes on mainnet
   * (`FUNDING_QUOTE_MS`), and nothing waits for it under the lock, where the
   * person's own changes (Earns off, a pause, Stop for good) wait at most
   * `LOCK_WAIT_MS` (0.1.22 review: a requote held the lock for minutes and
   * those were refused as "still being saved"). Nothing is sent on the new
   * figures without a new yes; the answer says why nothing was sent.
   */
  async #reread(ask: PendingAsk, checked: OfferCheck): Promise<OfferCheck> {
    const { reread, ...rest } = checked;
    if (reread === undefined) return checked;
    const quoted = await (reread.reading ?? this.#quoteFor(ask.view.agentId, ask.intent)).catch(() => NO_QUOTE);
    const read = typeof quoted !== "string";
    if (read) {
      ask.quote = quoted;
      ask.view = { ...ask.view, quote: quoted, priceCents: quoted.offerPrice?.usdCents ?? ask.view.priceCents, funding: fundingOf(quoted) };
    }
    // The decision publishes the new quote and its reason together.
    const message = reread.why === "money" ? checked.result.message
      : (!read ? QUOTE_UNREAD : reread.why === "ended" ? QUOTE_RENEWED : FIGURES_CHANGED) + (reread.said ?? "");
    return { ...rest, result: refuse(message) };
  }

  async #awaitAsk(ask: PendingAsk, context: RunContext, wait: number): Promise<OfferToolResult> {
    const signal = context.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const outcome = await Promise.race<AskOutcome | "stopped" | "time">([
      ask.done,
      new Promise<"stopped" | "time">((resolve) => {
        timer = setTimeout(() => resolve("time"), wait);
        onAbort = () => resolve("stopped");
        if (signal?.aborted) resolve("stopped");
        else signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    if (outcome === "stopped" || outcome === "time") {
      // A yes being sent is answered by what became of it, never by "nothing was sent"; that wait is bounded.
      if (ask.sending !== null && ask.view.underWay !== true) await ask.sending;
      if (this.#asks.get(ask.view.id) !== ask) return (await ask.done).result ?? refuse(LAPSED);
      // Still waiting (Market refused the yes or did not answer, and the card says why).
      if (outcome === "time") return this.#waiting(ask);
      // The call was stopped: its request goes too.
      this.#endAsk(ask, { decided: true, result: refuse(STOPPED) });
      return refuse(STOPPED);
    }
    return outcome.result ?? refuse(LAPSED);
  }

  /**
   * Send one change to the wallet as its owner and say what became of it.
   * It is written down first, and not sent when that fails. Market's own
   * refusal changed nothing. A lost answer may have changed something: Market
   * is read again before the lock goes, and the change stays unknown while it
   * does not show. No answer in time: `early` hears "unknown", so the tool and
   * the card are let go, while this goes on holding the agent's lock until
   * Market answers or its connection closes; what it comes to then settles
   * the record, and nothing is sent again. Figures Market refused are read
   * again after the lock (`reread`), not under it.
   */
  async #send(ask: PendingAsk, early: (result: OfferToolResult) => void, reread: (wanted: Reread) => void): Promise<OfferToolResult> {
    const { agentId, network } = ask.view;
    const { quote, record } = ask;
    const terms = pricedBy(ask.intent, quote);
    const intent: Intent = quote?.sellerFunding ? { ...terms, payment: {
      quoteId: quote.quoteId, seller: ask.agentAddress, amount: quote.fromMain.lamports, expiresAt: quote.expiresAt, usdCents: quote.fromMain.usdCents,
    } } : terms;
    let params = offerParams(agentId, intent);
    if (params.offer) {
      if (!quote) return refuse(NO_QUOTE);
      params = { ...params, fundingQuoteId: quote.quoteId };
    }
    const instance = this.#deps.instance?.() ?? null;
    // Written down before anything goes, with the service it goes to. Not written, nothing goes.
    const reserved = this.#reserve(record, { state: "sending", intent, sentAt: this.#now(), ...(instance !== null ? { instance: instance.id } : {}) });
    if (reserved !== "kept") return notKept(reserved);
    if (ask.view.roomSetup || ask.view.enableEarns) ask.setupStarted = true;
    if (record !== null) this.#inFlight.add(record.key);
    let holding = false;
    /** The tool and the card hear "unknown" now; the lock waits on. */
    const hold = (message: string = UNKNOWN): void => {
      if (holding) return;
      holding = true;
      this.#hold(agentId);
      this.#keep(record, { state: "unknown" });
      early(unknownResult(message));
    };
    /** One request under the lock: Market's answer, or past SEND_MS that, or the service that took it going away. */
    const request = async (method: WalletMethod, body: unknown, unknown: string = UNKNOWN): Promise<MarketCallResult | "gone"> => {
      // The owner connection may have awaited startup. Check again there,
      // immediately before the wallet write, including between setup steps.
      const allowed = () => {
        if (this.#stopped(ask) || (this.#deps.instance?.()?.id ?? null) !== (instance?.id ?? null)) return false;
        if ((intent.kind !== "create" && intent.kind !== "resume") || !this.#deps.earningState) return true;
        const state = this.#deps.earningState();
        if (network !== "mainnet" && !roomGated(network, state)) return true;
        return state.room.available && state.effective === "open";
      };
      const call = this.#deps.call(method, body, allowed).catch((): MarketCallResult => ({ ok: false, error: { code: "INTERNAL", message: "Market did not answer." } }));
      const answer = await within(call, this.#deps.sendMs ?? SEND_MS);
      if (answer !== "late") return answer;
      hold(unknown);
      return instance === null ? call : Promise.race([call, instance.gone.then((): "gone" => "gone")]);
    };
    /** The agent as Market shows it now, or undefined when that could not be read. */
    const readBack = async (): Promise<AgentView | undefined> => {
      const read = await within(this.#deps.call("overview", {}).catch(() => null), this.#deps.readMs ?? READ_MS);
      return read !== "late" && read?.ok === true ? (read.result as WalletOverview).agents.find((entry) => entry.id === agentId) : undefined;
    };
    try {
      const answer = await request("earn.offer", params);
      let result: OfferToolResult;
      if (answer !== "gone" && answer.ok) {
        const agent = answer.result as AgentView;
        if (intent.kind !== "create" || !agent.earn.offers.some(o => o.name === intent.name && o.status === "problem"))
          this.#record(intent, agentId, network);
        result = this.#settled(intent, agent, network);
        if (!holding && result.service?.status === "problem" && (intent.kind === "create" || intent.kind === "resume")) {
          const offer = agent.earn.offers.find(entry => entry.id === result.service!.id)!;
          // The wallet kept this exact listing. Retry its ID, never create another.
          ask.intent = { ...intent, kind: "resume", offerId: offer.id };
          ask.revision = revisionOf(offer, false);
          ask.view = { ...ask.view, kind: "back" };
          ask.setupStarted = true;
          ask.settlingRoom = true;
          const confirmed = intent.payment ? await this.#paymentOutcome(intent, agent, network) : null;
          result = confirmed?.outcome === "refused" ? confirmed : refuse(quote ? offer.statusText + " Quoted transfer to this agent: " + movedWords(quote.fromMain.lamports, quote.fromMain.usdCents) + ". Check its funding in Market before retrying." : offer.statusText);
        }
      } else if (answer !== "gone" && !MAYBE_SENT.has(answer.error.code)) {
        // Market's own refusal changed nothing.
        if (ask && quote && (answer.error.code === "PRICE_CHANGED" || answer.error.code === "BAD_REQUEST" || answer.error.code === "NOT_ENOUGH_MONEY")) {
          this.#keep(record, { state: "asked" });
          // The card's figures are read again once the lock is let go (`#reread`); the request stays, so does its record.
          const money = answer.error.code === "NOT_ENOUGH_MONEY";
          reread({ why: money ? "money" : "changed" });
          return refuse(money ? answer.error.message : QUOTE_UNREAD);
        } else result = refuse(answer.error.message);
      } else {
        // Lost, or its service went with no answer: what Market shows now.
        let found = await readBack();
        if (intent.payment) {
          const outcome = found ? await this.#paymentOutcome(intent, found, network) : unknownResult();
          return holding ? this.#settle(record, outcome) : outcome;
        }
        if ((found === undefined || !visible(intent, found)) && answer !== "gone" && instance !== null) {
          // The service that took it may still make it: nothing else goes before it is gone, then it is read again.
          hold();
          await instance.gone;
          found = await readBack();
        }
        if (found !== undefined && visible(intent, found)) {
          this.#record(intent, agentId, network);
          result = this.#settled(intent, found, network);
        } else {
          result = unknownResult(instance !== null ? NOT_SHOWN : UNKNOWN);
        }
      }
      // The tool already heard "unknown": what it came to settles the record here.
      return holding ? this.#settle(record, result) : result;
    } finally {
      if (record !== null) this.#inFlight.delete(record.key);
      if (holding) this.#letGoOf(agentId);
    }
  }

  /** What Desktop keeps once Market took a change: a retire's mark, and no draft for a service now on offer. */
  #record(intent: Intent, agentId: string, network: MarketNetwork): void {
    if (intent.kind === "retire") {
      const book = this.#book(network);
      const marks = book.retired[agentId] ?? [];
      if (!marks.includes(intent.offerId)) {
        book.retired[agentId] = [...marks, intent.offerId];
        this.#save(network);
      }
    }
    if (intent.kind === "create" && intent.draftId !== null) this.#dropDraft(network, agentId, intent.draftId);
  }

  /** What a change that Market took came to, from the agent as Market shows it now. */
  #settled(intent: Intent, agent: AgentView, network: MarketNetwork): OfferToolResult {
    const offer = intent.kind === "create"
      ? agent.earn.offers.find((entry) => entry.name === intent.name)
      : agent.earn.offers.find((entry) => entry.id === intent.offerId);
    const retired = offer !== undefined && (this.#book(network).retired[agent.id] ?? []).includes(offer.id);
    const line = offer === undefined ? undefined : offerLine(offer, retired);
    if (intent.kind === "pause" || intent.kind === "retire") {
      // Off offer only once the marketplace says so; until then someone could still hire it.
      const confirmed = offer !== undefined && !offer.wanted && offer.status === "paused";
      const message = confirmed
        ? intent.kind === "retire"
          ? "Retired. It is off offer, nobody can hire it, and you cannot put it back. The user can still offer it again in Market."
          : "Taken off offer. Nobody can hire it until it is resumed."
        : `${intent.kind === "retire" ? "Retired, and being taken off offer" : "Being taken off offer"}. ${LEAVING}`;
      return { ok: true, outcome: confirmed ? "done" : "pending", message, ...(line === undefined ? {} : { service: line }) };
    }
    if (intent.kind === "change" && intent.deliverySecs !== undefined && offer?.deliverySecs !== intent.deliverySecs) {
      return { ok: true, outcome: "pending", message: "The listing has not confirmed the new delivery period yet.", service: line };
    }
    // Readable by anyone only once the marketplace lists it; a service never listed is said to be off offer, with the wallet's reason.
    const message = offer === undefined ? `Done. ${PUBLIC}` : offer.listed ? `${line!.status_text} ${PUBLIC}` : `${NOT_LISTED} ${line!.status_text}`;
    return { ok: true, outcome: "done", message, ...(line === undefined ? {} : { service: line }) };
  }

  #dropDraft(network: MarketNetwork, agentId: string, draftId: string): void {
    const book = this.#book(network);
    const list = book.drafts[agentId] ?? [];
    if (!list.some((entry) => entry.id === draftId)) return;
    book.drafts[agentId] = list.filter((entry) => entry.id !== draftId);
    this.#save(network);
  }
}
