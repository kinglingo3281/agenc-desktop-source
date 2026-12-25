/**
 * The orders of the bot: given to the wallet once, followed, read, settled.
 *
 * The wallet service is the only judge of money. It sends what the owner's limits cover and keeps a quote for the rest.
 * What it is about to be asked for is written down first, so after a stop, a sleep or a lost answer the same key finds
 * the same purchase. A step whose outcome is not known is looked up, and only ever asked again under its own key.
 */
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { deliveryFileType, type DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { formatWait, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { deliveryChunkAck } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { SeenService } from "../../../../vendor/agenc-wallet/protocol.js";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { DELIVERY_UNREAD_WORDS, type ApprovalView, type ContestEntry, type JobResult, type JobStatus, type JobView, type ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { nothingSent } from "../background/asks.js";
import { BotFailure, NoAnswer, sleptIn, TOOL_MS, type Amount, type Ask, type AskEnd, type AskKind, type BotContext, type OrderEvent, type OwnerRun, type Pace, type ToolAnswer, type ToolCall } from "../contract.js";
import { shortId } from "../ids.js";
import { amountOf, shortSol, networkCost, sol, sum, sumWords, words as amountText } from "../money.js";
import { privateFolder } from "../paths.js";
import { AS_IT_STANDS, paidBy, receiptOf, rowsOf } from "../receipt.js";
import { inRun, offerRoutine } from "../routine.js";
import { noHolds } from "../store/asks.js";
import { writeWhole } from "../store/lines.js";
import { asked, howToAnswer, inChat, moneyComesIn, others, OTHERS_WORDS, plain, quoted, RUN_ONLY_THERE, TO_DECIDE, waitFor, when } from "../words.js";
import { runDelivery } from "../work/rooms.js";
import { contestStep, deliveriesOf, leftToDo, waits } from "./contest.js";
import { digestOf, ENDED, isContest, OrderBook, OUT, operationOf, tryKey, wishDigest, type Choice, type Order, type OrderState, type Step, type Try } from "./orders.js";
import { ours } from "./said.js";
import { allows, checkHire, checkPost, hireWords, type Checked, type HireInput, type HireWish, type PostInput, type PostWish, type Wish } from "./wish.js";

export type OrderInput = ({ action: "post" } & PostInput | { action: "hire"; service?: string | undefined } & HireInput)
  & { operation_id?: string | undefined; reason?: string | undefined };

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** An answer leaves in time for the connector, whatever the marketplace does. The step itself goes on. */
const ANSWER_MS = TOOL_MS - 8_000;
/** A quote with less time than this is made again before it is shown. */
const QUOTE_LEFT = 3 * MINUTE;
/** A transaction that did not land within minutes never will. */
const CANNOT_LAND = 3 * MINUTE;
/** How long the wallet gets to send a delivery without its files back by itself before the owner is asked. */
const SENDS_BACK = 5 * MINUTE;
/** After a no to a payment the owner hears once more that it is paid by itself, this long before. */
const STILL_PAID = 3 * HOUR;
/** What the wallet service says while a refund waits for its fee. It has no field for it. */
const REFUND_WAITS = /^Add (\d[\d.]* SOL) to .+ for the refund fee/;
const NOT_YET_BACK = "The money cannot come back yet.";
/** Money that comes back by itself is there within a minute or two of the look that says so. After this long the person hears that it is not. */
const LATE_MS = 10 * MINUTE;
/** A hire keeps its deposits an hour for a rating. A total that is not known after a day is not waited for any more. */
const COUNTS_FOR = 24 * HOUR;
/** The transaction that brought money back is looked for this long. When somebody else sent it, the network does not always name it. */
const NAMED_WITHIN = 10 * MINUTE;
const FROM_BEFORE = "This is the order from before. Nothing was sent again. To order the same a second time, send a new operation_id.";
const UNPRICED = "No highest price was given, and market_find did not show this service here. So it needs a yes.";
const STILL_LOOKING = "AgenC still looks on the marketplace for orders its records do not have. Ask again in a few minutes.";
/** One part of a long delivery: as much as a chat can take in at once. */
const PART = 12_000;
const SIGNS = new Intl.Segmenter("en", { granularity: "grapheme" });
/** A text in parts that long, by the count that `others` cuts by: an emoji takes two or more. So nothing is missing between two parts. */
function inParts(text: string): string[] {
  const parts: string[] = [], signs = SIGNS.segment(text);
  for (let at = 0; at < text.length; at += parts.at(-1)!.length) {
    // Never inside a sign. Only one that is longer than a whole part is cut.
    const end = signs.containing(at + PART)?.index ?? text.length;
    parts.push(text.slice(at, end > at ? end : at + PART));
  }
  return parts.length ? parts : [""];
}
/** How long the bot waits for an order in its turn, in calls of this length, and how often each of them looks at the marketplace. */
const WAIT_MS = 5 * MINUTE, WAIT_CALL_MS = 40_000, WAIT_LOOK_MS = 10_000;

const FROM_JOB: Readonly<Record<JobStatus, OrderState>> = {
  needs_approval: "asked", declined: "declined", starting: "sending", waiting: "placed", working: "taken", delivered: "delivered",
  changes_requested: "changes", in_review: "turned_down", paid: "paid", refunded: "refunded", problem: "disputed", failed: "failed",
};
/** The order is not on the marketplace, so a step that was to bring it there sent nothing. */
const UNSENT: ReadonlySet<OrderState> = new Set<OrderState>(["asked", "declined", "expired", "failed"]);
/** The wallet refused before it signed anything. After any other error the step may still land. */
const SURE: ReadonlySet<string> = new Set(["NOT_ALLOWED", "BAD_REQUEST", "NOT_FOUND", "NOT_ENOUGH_MONEY", "NOT_AVAILABLE", "PRICE_CHANGED", "APPROVAL_REQUIRED"]);
/** Where a delivery to a contest stands. */
const ENTRY_STATE: Readonly<Record<ContestEntry["status"], string>> = { submitted: "can be chosen", rejected: "turned down", winner: "has the prize", released: "got a share", closed: "over" };
const SAID: ReadonlySet<OrderState> = new Set<OrderState>(["placed", "taken", "delivered", "paid", "changes", "turned_down", "disputed", "refunded", "cancelled", "failed"]);
/** Asks that only make sense while a delivery waits for its buyer. */
export const REVIEW_ASKS = ["pay", "changes", "turn_down"] as const satisfies readonly AskKind[];
export type ReviewKind = (typeof REVIEW_ASKS)[number];
export const ASKED: Readonly<Record<ReviewKind, string>> = { pay: "the request to pay for it", changes: "the request to ask for changes", turn_down: "the request to turn it down" };

type Purchase = { job: JobView; approval: ApprovalView | null; receipt?: Record<string, unknown> | null };
type StepState = "begun" | "done" | "unknown" | "failed";

/** The wallet has given no figures yet, so nobody knows whether it needs a yes. */
const unread = (order: Order): boolean => order.state === "sending" && order.why === undefined && !order.tries.at(-1)?.job;
const sha256 = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
const code = (error: unknown): string | null => error instanceof WalletClientError ? error.code : null;
const pause = (ms: number): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, ms).unref(); });
/** "Dec 23, 14:05 UTC, in 23 hours". A time that is over stands alone. */
export const whenIn = (ms: number, now: number): string => ms > now ? `${when(ms)}, ${formatWait(ms, now)}` : when(ms);

/** The wallet's refusal in the words of this module. Its own sentence stays where it says more than we could. */
export function failure(error: unknown): BotFailure {
  if (error instanceof BotFailure) return error;
  const said = error instanceof Error ? ours(error.message) : "";
  switch (code(error)) {
    // It also refuses for what it keeps for a service on offer. Nobody here can count that, so its own words say it.
    case "NOT_ENOUGH_MONEY": return new BotFailure("low_money", /service on offer|more SOL/.test(said) ? said : `The bot's wallet does not have enough for this. ${moneyComesIn()}`, "later");
    case "PRICE_CHANGED": return new BotFailure("changed", "The price or the terms changed. Nothing was sent.", "now");
    case "BAD_REQUEST": return new BotFailure("bad_input", said || "AgenC does not take this order as it is.", "now");
    case "NOT_FOUND": return new BotFailure("gone", "This is not there any more.");
    // A look at the delivery that did not get through on a busy network can be made again. The owner's request stays for that.
    case "NOT_AVAILABLE": return (error as WalletClientError).retryable ? new NoAnswer(said || "This is not on offer now.") : new BotFailure("gone", said || "This is not on offer now.", "later");
    case "NETWORK": case "BUSY": return new NoAnswer("The marketplace is busy. Try again in a minute.");
    default: return new BotFailure("failed", said || "AgenC got no answer.", "later");
  }
}

/** The service as this order wants it, in the words of the wallet service. */
const seenAs = ({ price, specHash, deliverSecs }: HireWish): SeenService =>
  ({ price: price.units, ...(price.asset === "USDC" && { mint: USDC_MINT }), specHash, deliverySecs: deliverSecs });
/** Why a service is not the one market_find showed in the same conversation, or null. */
function changedSince(seen: SeenService | undefined, wish: HireWish): string | null {
  if (!seen) return null;
  const now = seenAs(wish);
  const what = seen.price !== now.price || seen.mint !== now.mint ? `costs ${amountText(wish.price)} now, not what market_find showed`
    : (seen.specHash !== undefined && seen.specHash !== now.specHash) || (seen.deliverySecs !== undefined && seen.deliverySecs !== now.deliverySecs)
      ? "changed its description or its time to deliver since market_find showed it" : null;
  return what && `This service ${what}. Nothing was ordered. Look at it again with market_find and tell the person.`;
}

const refused = (failed: BotFailure, data?: Record<string, unknown>): ToolAnswer =>
  ({ ok: false, error: failed.error, message: failed.message, again: failed.again, ...((data ?? failed.data) && { data: { ...failed.data, ...data } }) });

/**
 * Digest of what the owner decides on. Times and rates are left out, so the same thing looks the same tomorrow. In the chat what
 * the network takes is compared as a sum (background/chat.ts), and a service that was off offer in the meantime is still the same
 * one, although its listing has another version. What it says stands in the wish, and the wallet service orders no other.
 */
export const orderPrint = (order: Order, { price, service, terms, marketFee, fees, refundableDeposit }: ApprovalView): string => {
  const units = price.units ?? price.lamports, share = marketFee?.bps ?? null;
  return inChat() ? digestOf(order.digest, units, share, terms?.hire?.operatorFeeBps ?? null)
    : digestOf(order.digest, units, service?.listingVersion ?? null, share, fees.lamports, refundableDeposit?.lamports ?? null);
};
/** `again` makes it another request than one with the same words that got a no before. */
export const reviewPrint = (order: Order, kind: ReviewKind, reason: string, again = 0): string => digestOf(kind, order.id, order.payBy ?? null, reason, again);
/** What the network wants every account to keep. It cannot be read here, so this is the most it can be today. On mainnet it is 329,600 now. */
const STAYS = 890_880n;
/** Beside its costs an order needs that and the 200,000 lamports the wallet service keeps aside for its fees. A decision needs only what stays. */
export const FOR_AN_ORDER = 200_000n + STAYS, FOR_A_DECISION = STAYS;
/** A person types it on a phone, and the network's costs move a little. A USDC stays exact. */
export const moreSol = (missing: bigint): Amount => ({ asset: "SOL", units: ((missing + 999_999n) / 1_000_000n * 1_000_000n).toString() });
export const needsMore = (amount: Amount): string => `We estimate the bot needs ${amountText(amount)} more.`;
/** The most that leaves the bot's wallet. The wallet's total is in SOL and holds the price when that is in SOL too. */
export function costsOf(approval: ApprovalView): Amount[] {
  const price = amountOf(approval.price), total = sol(approval.total?.lamports ?? approval.deposits.lamports);
  return price.asset === "SOL" ? [total] : [price, total];
}
/** The wallet asked for changes by itself. Why, and what became of the money. */
function sentBack(notice: string): string {
  const missing = /^Asked for changes: (.+) (?:is|are) missing\.$/.exec(notice)?.[1];
  const what = missing ? `The delivery had no file ${plain(missing, 200)}.` : /has none/.test(notice) ? "The delivery had no file."
    : /not what/.test(notice) ? "What was uploaded for this delivery is not what was recorded." : "There was nothing to read in this delivery.";
  return `${what} AgenC sent it back. Nothing was paid.`;
}
/** What the owner can do with a delivery that is there. */
const toDecide = ({ final }: Order): string => `Read it, then pay${final ? " or turn it down" : ", ask for changes or turn it down"}.`;
/** After changes it is another version of the same order. */
const named = ({ wish, again }: Order): string => again ? `The new version of ${quoted(wish.title)}` : quoted(wish.title);
/** The one question that follows when a seller gave an order back. Nobody else can take that one. */
const getBack = ({ id }: Order): string => `Ask the person: Shall I get them back? After a yes call market_buy with action cancel and order ${id} at once, without another question.`;
/** The public page of a posted job. A hire has none. */
export const pageOf = (order: Order): string | null => order.task && order.wish.kind === "post" ? `https://agenc.ag/tasks/${order.task}` : null;
/** Where an order is on the marketplace, for whoever has to find it there. */
export function placeOf(order: Order): { task?: string; link?: string; worker?: string } {
  const link = pageOf(order);
  return { ...(order.task && { task: order.task }), ...(link && { link }), ...(order.worker && { worker: order.worker }) };
}
/** Enough of an address to tell two workers apart. */
export const brief = (address: string): string => `${address.slice(0, 4)}…${address.slice(-4)}`;
/** One delivery is one subject: a new one after changes is a new question to the owner. */
const reviewSubject = (order: Order): string => `${order.id}@${order.payBy ?? 0}`;

export class Desk {
  ctx: BotContext;
  readonly book: OrderBook;
  /** When the wallet's list is looked at next. */
  #next = 0;
  /** The ask whose yes or no is being carried out: its own end is told by its handler. */
  #deciding: string | null = null;
  /** Counts looks at the wallet. An order remembers the last one that told something about it. */
  #looks = 0;
  readonly #seen = new Map<string, number>();
  /** Orders the marketplace had no time for, or whose end it does not name yet, and when they are tried again. */
  readonly #later = new Map<string, { at: number; ms: number }>();
  #stopListening: () => void = () => {};
  /** The wallet named a purchase this book does not know. */
  #stranger = false;
  /** Contests as they were when they were read whole last, and which of their two ends was over then. The wallet's list has none of their deliveries. */
  readonly #read = new Map<string, string>();
  /** Orders whose answer is being written: what becomes of them now stands in that answer. */
  readonly #answering = new Set<string>();
  /** Orders the bot waits for in its turn: since when, and its last call. */
  readonly #waited = new Map<string, { since: number; at: number }>();

  constructor(ctx: BotContext) {
    this.ctx = ctx;
    this.book = new OrderBook(join(dirname(ctx.paths.asks), "orders.json"));
  }

  /** Steps of one order never overlap, wherever they come from: a tool, the owner's yes, the clock. */
  turn<T>(id: string, work: (order: Order) => Promise<T>): Promise<T> {
    return this.ctx.alone(`order:${this.order(id).id}`, () => work(this.order(id)));
  }

  /** A copy to work on. What is saved is saved whole. */
  order(id: string): Order {
    const order = this.book.get(id);
    if (!order) throw new BotFailure("gone", "There is no order with that name. Use action list to see them.");
    return structuredClone(order);
  }

  // ------------------------------------------------------------ steps

  /**
   * A step that signs, written down before and after. Its name stays with the order until its end is written too, because
   * an update of AgenC waits for the end of every step. The order is saved before a beginning and after an end, so a stop
   * in between leaves a step the order knows, never one that nobody ends.
   */
  #step(what: Step["what"], order: Order): (state: StepState) => void {
    const step: Step = { id: `buy:${order.id}:${++order.sends}:${what}`, what, at: this.ctx.now(), payBy: order.payBy };
    return state => this.#mark(order, step, state);
  }

  #mark(order: Order, step: Step, state: StepState): void {
    const { ctx, book } = this;
    const open = state === "begun" || state === "unknown";
    if (open) { order.op = step; book.save(order); }
    ctx.events.add(`step:${step.id}:${state}`, { type: "step", op: step.id, what: step.what, state, ref: order.id });
    if (!open && order.op?.id === step.id) { delete order.op; book.save(order); }
  }

  /** A stop or a lost answer left a step open. What the wallet says about the order since then is its end. */
  async #endStep(order: Order): Promise<Order> {
    const { op } = order;
    if (!op || order.state === "sending") return order;
    // The wallet's list can be older than the step. The job itself is read from the marketplace.
    if (op.what === "cancel" && order.state === "placed") order = this.see(order, await this.job(order));
    const went = await this.#went(order, op);
    if (went === null) return order;
    if (op.what === "cancel" && !went) delete order.cancelled;
    this.#mark(order, op, went ? "done" : "failed");
    return order;
  }

  /** Whether an open step went through. Null as long as it still can. */
  async #went(order: Order, { what, at, payBy }: Step): Promise<boolean | null> {
    if (what === "hire" || what === "post") return !UNSENT.has(order.state);
    if (what === "cancel") return order.state === "cancelled" || order.state === "refunded" || (order.state === "placed" && this.ctx.now() - at < CANNOT_LAND ? null : false);
    if (order.choosing) return null;
    if (order.state !== "delivered" || order.payBy !== payBy) return true;
    const seen = await this.reviewed(order, what).catch(error => code(error) === "NOT_FOUND" ? null : "open" as const);
    return seen === "open" ? null : seen !== null;
  }

  /** One signed step at a time for one order. */
  async #free(order: Order): Promise<Order> {
    order = await this.#endStep(order);
    if (order.op) throw new BotFailure("busy", "The last step of this order is not confirmed yet. Try again in a minute.", "later");
    return order;
  }

  /** Steps in the event store that no order knows, because its book was lost: they get their end as well. */
  #orphans(): void {
    const { ctx, book } = this;
    const last = new Map(ctx.events.last("step", 5_000).reverse().filter(event => event.op.startsWith("buy:")).map(event => [event.op, event]));
    for (const { op: id, what, state, at, ref } of last.values()) {
      if (state === "done" || state === "failed") continue;
      const order = book.get(ref ?? "");
      if (order?.op?.id === id) continue;
      if (order && !order.op) this.book.save({ ...structuredClone(order), op: { id, what: what as Step["what"], at, payBy: order.payBy } });
      else ctx.events.add(`step:${id}:failed`, { type: "step", op: id, what, state: "failed", ...(ref !== undefined && { ref }) });
    }
  }

  // ------------------------------------------------------------ asking

  async place(input: OrderInput, call: ToolCall): Promise<ToolAnswer> {
    const { ctx, book } = this;
    const from = `${call.session}/${call.call}`;
    // The same call delivered again. It is answered from the order it made, whatever became of that.
    const repeated = book.all().find(order => order.calls.includes(from));
    // Without a network it is answered from what is written down here. It must never look as if it was not there.
    const known = (id: string) => this.look(id).catch(error => {
      ctx.log(`order ${id}: ${error instanceof Error ? error.message : "look failed"}`);
      return this.order(id);
    });
    if (repeated) return this.#answer(await known(repeated.id), []);
    const named = input.operation_id?.toLowerCase();
    const words = input.action === "hire" ? hireWords(input) : undefined;
    // While its provider works on it, the service can be off the marketplace or have another price. It is still the same order.
    const hired = (): Order | undefined => {
      if (input.action !== "hire") return undefined;
      const order = named ? book.get(shortId("order", named)) : book.hired(words!);
      return order && order.words === words && allows(input, order.wish.price) ? order : undefined;
    };
    const fromBefore = async (order: Order): Promise<ToolAnswer> => this.#answer(await known(order.id), [FROM_BEFORE]);
    const before = hired();
    if (before) return fromBefore(before);
    let checked: Checked<Wish> | undefined, failed: unknown;
    try { checked = input.action === "post" ? checkPost(input) : checkHire(input, await this.#service(input.service)); }
    catch (error) { failed = error; }
    const looking = checked?.ok ? await this.#looking() : null;
    // From here to the new entry in the book nothing may wait. The same wish twice at once has to find the first one,
    // also when that one took the last place of its service meanwhile.
    const meanwhile = hired();
    if (meanwhile) return fromBefore(meanwhile);
    if (!checked) throw failed;
    if (!checked.ok) return { ok: false, error: "bad_input", message: checked.problems.join(" "), again: "now",
      data: { problems: checked.problems, ...(checked.missing && { missing: others({ fields: checked.missing }) }) } };
    // Every step of it after the question is taken with the passphrase, so AgenC has to keep that itself.
    if (checked.wish.kind === "post" && checked.wish.entries && !ctx.chat) throw new BotFailure("failed", "A contest needs a wallet that is decided about in the chat.", "never");
    const digest = wishDigest(checked.wish);
    const last = book.found(checked.wish) ?? book.same(digest);
    const again = named ? book.get(shortId("order", named)) : last && !ENDED.has(last.state) ? last : undefined;
    if (again) {
      if (named && again.digest !== digest) throw new BotFailure("bad_input", "This operation_id belongs to another order. Nothing was sent. Leave operation_id out, or write a new one.", "now");
      return fromBefore(again);
    }
    if (!named && last?.state === "declined" && ctx.now() - last.since < noHolds())
      throw new BotFailure("declined", inChat() ? "The answer to this was no, a moment ago. Order it again only when the person wants it after all."
        : `The answer to this was no. It can be asked again after ${whenIn(last.since + noHolds(), ctx.now())}, or with other terms.`, "later", { order: last.id });
    const changed = checked.wish.kind === "hire" ? changedSince(call.seen, checked.wish) : null;
    if (changed) throw new BotFailure("changed", changed, "now");
    // The records can be older than the marketplace. What is ordered now could be under way already, so it waits for that look.
    if (looking) throw new BotFailure("busy", `${STILL_LOOKING} Nothing was ordered, so that nothing is ordered twice.`, "later");
    const operation = named ?? operationOf(ctx.agentId, digest, String(book.times(digest)));
    const order: Order = { id: shortId("order", operation), operation, ...(named && { named: true as const }), digest, ...(words !== undefined && { words }), by: call.session, calls: [from], createdAt: ctx.now(), wish: checked.wish,
      reason: plain(input.reason, 300), tries: [], sends: 0, step: 0, state: "sending", since: ctx.now(),
      ...(input.action === "hire" && !call.seen && input.max_usdc === undefined && input.max_sol === undefined && { unpriced: true as const }) };
    book.save(order);
    this.#answering.add(order.id);
    const sent = this.turn(order.id, open => this.#send(open, false));
    const done = await Promise.race([sent.catch(failure), pause(ANSWER_MS).then(() => null)]);
    this.#answering.delete(order.id);
    if (done instanceof BotFailure) return refused(done, { order: order.id, state: this.order(order.id).state });
    const made = done ?? this.order(order.id);
    // A quote waits for money too. Better to hear that now than when the owner has said yes.
    const lacks = made.state === "asked" ? await this.lacks(made.tries.at(-1)?.costs ?? [], FOR_AN_ORDER) : null;
    const answer = this.#answer(made, [...(lacks ? [`${lacks} ${moneyComesIn()}`] : []), ...(made.unpriced ? [UNPRICED] : []), ...checked.notes]);
    return answer.ok && OUT.has(made.state) && !inRun(ctx, call.session) ? { ...answer, text: `${answer.text} ${waitFor(made.id)}` } : answer;
  }

  async #service(id: string | undefined): Promise<ServiceView> {
    if (!id || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) throw new BotFailure("bad_input", "Give the id of a service from market_find.", "now");
    // The search shows the bot's own services too, as everybody sees them.
    const mine = (await this.ctx.reader.call("overview", { localOnly: true }).catch(() => null))?.agents.some(agent => agent.earn.offers.some(offer => offer.listing === id));
    if (mine) throw new BotFailure("bad_input", "This is a service of this bot itself. It cannot order from itself. Tell the person. If they want another one, market_find shows them.", "now");
    for (let left = 8; ; left -= 1) {
      const page = await this.ctx.wallet.call("market.find", { query: id, limit: 5 }).catch(error => { throw failure(error); });
      const service = page.services.find(row => row.listing === id);
      if (!service) throw new BotFailure("gone", "This service is not on offer. Tell the person. If they want another one, market_find shows them.");
      if (service.details !== "loading" || left <= 1) return service;
      await pause(1_000);
    }
  }

  /** What the wallet knows under the key of a try. Null: it answered that it never got it. */
  async #find(order: Order): Promise<Purchase | null> {
    const last = order.tries.at(-1);
    if (!last?.key) return null;
    try {
      return await this.ctx.wallet.call("jobs.callOutcome", { agentId: this.ctx.agentId, kind: order.wish.kind === "hire" ? "hire" : "request", key: last.key });
    } catch (error) {
      if (code(error) === "NOT_FOUND") return null;
      throw error;
    }
  }

  #ask(wish: Wish, last: Try, onlyQuote: boolean): Promise<Purchase> {
    const { wallet, agentId } = this.ctx;
    const shared = {
      agentId, request: wish.brief, reviewWindowSecs: wish.reviewSecs, acceptance: wish.checks, idempotencyKey: last.key,
      outputs: { requiredFiles: wish.files, allowTextOnly: wish.files.length === 0 }, ...(onlyQuote && { askOwner: true as const }),
    };
    if (wish.kind === "post") {
      const post = { ...shared, deadline: last.deadline, reward: wish.price.asset === "USDC" ? { mint: USDC_MINT, decimals: 6, units: wish.price.units } : { lamports: wish.price.units } };
      return wish.entries ? wallet.call("market.postContest", { ...post, contestEntries: wish.entries }) : wallet.call("market.post", post);
    }
    return wallet.call("market.hire", { ...shared, listing: wish.service, expectedPriceLamports: wish.price.units, expectedSpecHash: wish.specHash, seen: seenAs(wish),
      ...(wish.price.asset === "USDC" && { expectedMint: USDC_MINT }) });
  }

  /**
   * Give an order to the wallet. Inside the owner's limits it is sent, else the wallet keeps a quote and an ask opens.
   * `onlyQuote`: the owner is looking at it. Nothing is sent, also when new limits would cover it now.
   */
  async #send(order: Order, onlyQuote: boolean): Promise<Order> {
    const { ctx, book } = this;
    let last = order.tries.at(-1);
    if (!last || last.over) {
      delete order.task;
      last = { key: tryKey(order.operation, order.tries.length + 1), deadline: Math.floor(ctx.now() / 1_000) + order.wish.deliverSecs, at: ctx.now() };
      order.tries.push(last);
    }
    // It is only given to the wallet anew when the wallet never got it, or keeps no quote for it any more.
    if (order.op) this.#mark(order, order.op, "failed");
    delete order.why;
    if (!onlyQuote) order.state = "sending";
    book.save(order);
    const step = onlyQuote ? () => {} : this.#step(order.wish.kind, order);
    step("begun");
    let got: Purchase;
    try {
      got = await this.#ask(order.wish, last, onlyQuote || order.unpriced === true);
    } catch (error) {
      let found: Purchase | null;
      try { found = await this.#find(order); }
      catch {
        // Neither the answer nor the lookup came through. The key stays, and the next look finds what became of it.
        step("unknown");
        order.why = "It is not known yet what became of it.";
        book.save(order);
        throw new BotFailure("unknown_outcome", "It is not known yet whether this was sent. AgenC looks it up. Do not order it again.", "later");
      }
      if (!found) {
        step("failed");
        return this.#notSent(order, last, error, onlyQuote);
      }
      got = found;
    }
    // The wallet makes one job by a key. One that came back from its backup still has those from before, which the notes here do
    // not know. A job of that kind that is over is not this order, so the order goes on under its next key.
    const from = FROM_JOB[got.job.status];
    if (!got.approval && got.job.createdAt < last.at && ENDED.has(from) && (!order.named || UNSENT.has(from))) {
      step("failed");
      last.over = "failed";
      return this.#send(order, onlyQuote);
    }
    // On its way is not there yet. What becomes of it is the end of the step.
    step(got.job.status === "starting" ? "unknown" : "done");
    last.job = got.job.id;
    if (!got.approval) return this.see(order, got.job);
    this.#waits(order, last, got.approval, onlyQuote);
    return order;
  }

  #waits(order: Order, last: Try, approval: ApprovalView, quiet: boolean): void {
    last.approval = approval.id;
    last.costs = costsOf(approval);
    order.feeBps = approval.marketFee?.bps;
    order.state = "asked";
    this.#later.delete(order.id);
    this.book.save(order);
    if (!quiet) this.#openAsk(order, orderPrint(order, approval));
  }

  /** The wallet refused, and nothing was sent. What can still work stays an order. */
  #notSent(order: Order, last: Try, error: unknown, onlyQuote: boolean): Order | Promise<Order> {
    const { ctx, book } = this;
    const failed = failure(error);
    // The time to deliver ran out before the wallet could be asked, for example over a long sleep: count it anew.
    if (failed.error === "bad_input" && last.deadline * 1_000 <= ctx.now() + order.wish.deliverSecs * 500) {
      last.over = "expired";
      return this.#send(order, onlyQuote);
    }
    if (failed.error === "low_money") {
      last.over = "failed";
      order.state = "asked";
      book.save(order);
      if (onlyQuote) throw failed;
      this.#openAsk(order);
      throw new BotFailure("low_money", `${failed.message} The order is kept and waits for a yes.`, "later");
    }
    if (failed.error === "busy" || code(error) === null || code(error) === "INTERNAL") {
      this.#putOff(order);
      order.why = "The marketplace is busy.";
      book.save(order);
      throw new BotFailure("busy", onlyQuote ? failed.message : "The marketplace is busy. The order is kept and goes out as soon as it answers. Do not order it again.", "later");
    }
    last.over = "failed";
    order.why = failed.message;
    this.#move(order, "failed");
    throw failed;
  }

  /** Every try after this one waits longer, five minutes at most. */
  #putOff({ id }: Order): void {
    const ms = Math.min((this.#later.get(id)?.ms ?? 5_000) * 2, 5 * MINUTE);
    this.#later.set(id, { at: this.ctx.now() + ms, ms });
  }

  /** An order that cannot wait for the owner is taken back: it would wait where nobody sees it. */
  #openAsk(order: Order, fingerprint?: string): void {
    const { wish } = order;
    try {
      this.ctx.asks.open({ kind: wish.kind, subject: order.id, title: `${wish.kind === "hire" ? "Hire" : "Post"} ${quoted(wish.title, 50)}`,
        reason: order.reason, by: order.by, data: { order: order.id }, ...(fingerprint && { fingerprint }) });
    } catch (error) {
      order.why = failure(error).message;
      this.#move(order, "failed");
      throw error;
    }
  }

  // ------------------------------------------------------------ what the wallet says

  /** The wallet's word about the job becomes the state of the order. Every change is written and said once. */
  see(order: Order, job: JobView): Order {
    const { book } = this;
    this.#seen.set(order.id, ++this.#looks);
    this.#later.delete(order.id);
    const last = order.tries.at(-1)!;
    // An order the wallet found on the marketplace can come without its text at first.
    if (last.key === "" && job.title && job.title !== order.wish.title) {
      order.wish = { ...order.wish, title: job.title, brief: job.request };
      order.digest = wishDigest(order.wish);
    }
    last.job = job.id;
    if (job.status === "declined") {
      // Its quote ran out, or was withdrawn for a newer one. The order itself waits on as long as its ask does.
      last.over ??= "expired";
      book.save(order);
      return order;
    }
    let state: OrderState = job.status === "in_review" && job.turnDown?.disputed ? "disputed"
      : job.status === "refunded" && order.cancelled ? "cancelled" : FROM_JOB[job.status];
    // Its first sign can come before the end of the review time is known. It is told once, with that time.
    const contest = isContest(order), before = order.deliveries?.length ?? 0;
    if (state === "delivered" && !contest && job.autoApproveAt == null && order.state !== "delivered") state = "taken";
    // Only a request for changes brings a delivered job back to work. When its answer got lost, this is all the wallet says of it.
    if (state === "taken" && !contest && (order.state === "delivered" || order.state === "changes")) state = "changes";
    if (contest) {
      const came = (job.contestEntries ?? []).filter(({ id }) => !order.deliveries?.includes(id)).sort((a, b) => a.submittedAt - b.submittedAt || (a.id < b.id ? -1 : 1));
      order.deliveries = [...order.deliveries ?? [], ...came.map(({ id }) => id)];
      order.there = job.contestEntries?.filter(waits).length ?? 0;
    }
    if (job.marketplaceDeadline) order.due = job.marketplaceDeadline * 1_000;
    if (job.task) order.task = job.task;
    if (job.parties?.workerWallet) order.worker = job.parties.workerWallet;
    else if (state === "placed") delete order.worker;
    const back = state === "placed" && (job.givenBack ?? 0) > (order.givenBack ?? 0);
    if (back) order.givenBack = job.givenBack!;
    order.feeBps = job.terms?.hire?.marketplaceFeeBps ?? order.feeBps;
    order.ruleBy = job.reviewEndsAt ?? undefined;
    const unasked = state === "paid" && order.state !== "paid" && !contest ? this.#unasked(order) : undefined;
    const payBy = job.status !== "delivered" ? undefined : contest ? job.terms?.contest && job.terms.contest.releaseAt * 1_000 : job.autoApproveAt ?? (order.state === "delivered" ? order.payBy : undefined);
    // A second delivery after changes: the same state with another end of its review time.
    const another = state === "delivered" && order.state === "delivered" && payBy !== undefined && payBy !== order.payBy;
    if (payBy !== order.payBy) {
      if (order.payBy) this.#closeReview(order, this.#over(state), another || state === "changes");
      order.payBy = payBy;
      for (const name of ["reminded", "readFor", "readTo", "refused", "short", "final"] as const) delete order[name];
    }
    if (state === "delivered" && !contest && !job.canAskChanges) order.final = true;
    const moved = state !== order.state || another;
    if (moved) delete order.why;
    if (unasked) order.why = unasked;
    if (moved && !ENDED.has(state)) { delete order.ends; delete order.late; }
    if (job.timeOver) order.over = true;
    else delete order.over;
    if (state === "changes") order.again = true;
    if (job.error && (ENDED.has(state) || state === "sending")) order.why = ours(job.error);
    if (state === "changes" && job.requiredFileNotice) order.why = sentBack(job.requiredFileNotice);
    const short = REFUND_WAITS.exec(job.statusText ?? "")?.[1];
    if (short && !ENDED.has(state)) {
      order.why = `${NOT_YET_BACK} The bot's wallet needs ${short} more for the network.`;
      this.#news(order, `refund-waits:${order.id}`, `${quoted(order.wish.title)}: ${order.why} ${moneyComesIn()} Then the money comes back by itself.`);
      order.late = true;
      delete order.ends;
    } else if (order.why?.startsWith(NOT_YET_BACK)) delete order.why;
    if (state === "turned_down" && job.deliveryRead?.turnedDown) order.why = "Nothing could be read in this delivery, so AgenC turned it down.";
    if (moved && state === "delivered") {
      const files = this.#lacking(order, job);
      // The wallet sends it back by itself. After two rounds of changes nobody can any more.
      if (files) order.short = { at: this.ctx.now(), files, ...(!job.canAskChanges && { last: true as const }) };
    }
    if (moved) this.#move(order, state);
    // Each delivery to a contest is told, the first one with the state.
    if (!moved && order.state === "delivered" && order.deliveries && order.deliveries.length > before) this.#news(order, `deliveries:${order.id}:${order.deliveries.length}`, this.say(order));
    const shares = moved && state === "paid" ? job.contestEntries?.filter(({ status }) => status === "released").length : 0;
    if (shares) this.#news(order, `shares:${order.id}`,
      `Nobody chose a delivery for ${quoted(order.wish.title)} in time, so ${amountText(order.wish.price)} went ${shares === 1 ? "to the one" : `in equal shares to the ${shares}`} who delivered.`);
    if (back) this.#news(order, `given-back:${order.id}:${order.givenBack}`, `${this.#tell(order)}${order.wish.kind === "hire" ? ` ${getBack(order)}` : ""}`);
    if (!order.ends && !order.late) {
      const over = this.#ranOut(order);
      if (over) { this.#news(order, order.ends = `over:${order.id}:${order.step}`, over); order.endsAt = this.ctx.now(); }
    } else if (this.#isLate(order)) {
      order.late = true;
      delete order.ends;
      this.#news(order, `late:${order.id}:${order.step}`, this.#ranOut(order)!);
    }
    book.save(order);
    return order;
  }

  /** What somebody else did to an order, or the time. Only the newest waits for the chat: what nobody heard before that is over. Whoever calls this saves the order. */
  #news(order: Order, id: string, text: string): void {
    if (order.news !== undefined && order.news !== id) this.ctx.notices.drop(order.news);
    order.news = id;
    this.ctx.notices.add({ id, kind: "attention", text });
  }

  /**
   * A time that is over ends an order by itself, a minute or a day later: the money comes back, or the delivery is paid. Null while it
   * runs, and as long as the wallet service did not read what others did until then.
   */
  #ranOut({ state, over, late, wish, why }: Order): string | null {
    const title = quoted(wish.title), price = amountText(wish.price);
    const back = late ? `Your ${price} are not back yet. The marketplace still holds them. AgenC tries again by itself, and that takes a little SOL in the bot's wallet.` : `Your ${price} come back by themselves.`;
    if (!over || why?.startsWith(NOT_YET_BACK)) return null;
    switch (state) {
      case "placed": return `${wish.kind === "hire" ? `The seller did not do ${title}` : `Nobody took ${title}`} in time. ${back}`;
      case "taken": case "changes": return `${title} was not delivered in time. ${back}`;
      case "delivered": return `The time to decide about ${title} is over, so ${price} are paid by themselves.`;
      case "turned_down": return `Nobody disputed that ${title} was turned down. ${back}`;
      case "disputed": return `The marketplace's reviewers did not decide about ${title} in time. ${back}`;
      default: return null;
    }
  }
  /** Said to come back by itself, and it did not. A payment by itself is no money of this person any more. */
  #isLate(order: Order): boolean {
    return order.ends !== undefined && order.state !== "delivered" && this.ctx.now() - order.endsAt! >= LATE_MS && this.#ranOut(order) !== null;
  }
  /** The newest of an order, for the answer that says it itself. Nobody gets the answer of a call that was given up, or in which the computer slept. There it stays for the next one. */
  #along({ news }: Order, call: ToolCall): string | null {
    return news === undefined || call.signal.aborted || sleptIn(call, this.ctx.now()) ? null : this.ctx.notices.drop(news);
  }
  /** Whether the person heard already how it ends. If not, nobody tells that any more: the end itself is told. */
  #heard({ ends }: Order): boolean { return ends !== undefined && this.ctx.notices.drop(ends) === null; }

  /** Behind the usual words of a payment that nobody said yes to. Null: the person heard of it when the time was over. */
  whyPaid(job: string): string | null | undefined {
    const order = this.book.all().find(({ tries }) => tries.some(last => last.job === job));
    if (!order || isContest(order)) return undefined;
    return this.#heard(order) ? null : order.state === "paid" ? order.why : this.#unasked(order);
  }
  /** Why an order is paid without a yes of this person, as it stands before the payment. */
  #unasked({ id, state, sends, op, payBy }: Order): string | undefined {
    if (state === "turned_down" || state === "disputed") return "The marketplace's reviewers decided for the worker.";
    const said = op?.what === "pay" || Array.from({ length: sends }, (_, n) => `step:buy:${id}:${n + 1}:pay:done`).some(key => this.ctx.events.has(key));
    // Paid while there was still time: the yes came from another computer with this wallet.
    return said || (payBy && this.ctx.now() < payBy) ? undefined : "Nobody decided about the delivery in time.";
  }

  /**
   * The files a delivery should have and has not. One plain text for one text file is left to the owner, because that text
   * can be the file.
   */
  #lacking({ wish }: Order, job: JobView): string | null {
    if (!job.result?.verified) return null;
    const there = new Set(job.result.files.map(file => file.name.toLowerCase()));
    const missing = wish.files.filter(name => !there.has(name.toLowerCase()));
    if (missing.length === 0 || (there.size === 0 && wish.files.length === 1 && deliveryFileType(wish.files[0]!)?.startsWith("text/"))) return null;
    return missing.join(", ");
  }

  /** First the event and the notice under a key of their own, then the book: a stop in between says nothing twice and loses nothing. */
  #move(order: Order, state: OrderState): void {
    const { ctx, book } = this;
    const { wish } = order;
    const step = order.step + 1;
    const key = `order:${order.id}:${step}:${state}`;
    order.state = state;
    order.since = ctx.now();
    if (SAID.has(state)) {
      ctx.events.add(key, { type: "order", order: order.id, kind: wish.kind, state: state as OrderEvent["state"], amount: wish.price,
        ...(ENDED.has(state) && order.why && { reason: order.why }) });
      // An order without a key of ours was found, not placed. Its first word says so and what to do, whatever its state is.
      if (order.step === 0 && order.tries.at(-1)?.key === "") this.#news(order, `found:${order.id}`, this.#found(order));
      else if (state === "disputed" || (state === "delivered" ? !order.short || order.short.last : (state === "changes" || state === "turned_down") && order.why))
        this.#news(order, key, this.#came(order));
      // The chat heard that it is on its way. An owner whose yes it was hears it as the end of that request.
      if (state === "failed" && !this.#answering.has(order.id) && this.#deciding === null && !["approved", "unknown"].includes(ctx.asks.find(wish.kind, order.id)?.state ?? ""))
        this.#news(order, key, `${this.#tell(order)} Order it again if it is still wanted.`);
      // The background part says a payment once it is final. What came back is said here.
      if (state === "paid" || state === "refunded" || state === "cancelled") order.receipt = "open";
    }
    order.step = step;
    book.save(order);
    if (state !== "asked") this.#closeAsk(order.wish.kind, order.id, "It does not wait any more.");
    if (state === "delivered" && !isContest(order) && (!order.short || order.short.last)) this.#reviewWaits(order.id);
  }

  /** The wallet could not send it back after all: now it is up to the owner like every delivery. */
  #tooShort(order: Order): void {
    if (order.state !== "delivered" || !order.short || order.short.last || this.ctx.now() - order.short.at < SENDS_BACK) return;
    this.#news(order, `short:${order.id}:${order.payBy}`,
      `${quoted(order.wish.title)} was delivered without ${order.short.files}. AgenC could not send it back by itself yet. Turn it down, or ask for changes. ${this.payLine(order)}`);
    order.short.last = true;
    this.book.save(order);
    this.#reviewWaits(order.id);
  }

  /** The review time runs whether or not anybody asks, and at its end the delivery is paid. So its ask opens by itself. */
  #reviewWaits(id: string): void {
    const { ctx } = this;
    void ctx.limits().then(({ state, limits }) => {
      const order = this.order(id);
      // The bot can have asked for something else meanwhile. That is the last wish, and this one would only take its place.
      if (this.#waitsFor(order) || order.state !== "delivered") return;
      // Nobody pays for what is not there. The only question left is whether it goes back.
      if (order.short) this.openReview(order, "turn_down", `The delivery has no file ${order.short.files}.`);
      else if (!(state === "on" && limits?.buy?.payAlone)) this.openReview(order, "pay", "");
    }).catch(error => ctx.log(`order ${id}: ${error instanceof Error ? error.message : "pay ask"}`));
  }

  #over(state: OrderState): string {
    return { paid: "It is paid.", changes: "Changes were asked for.", turned_down: "The delivery was turned down." }[state as string] ?? "This delivery does not wait any more.";
  }

  /** `back`: it went back to the worker, so a wish for changes whose answer was lost went through. After the next decision nothing else says so. */
  #closeReview(order: Order, outcome: string, back: boolean): void {
    const wish = back ? this.ctx.asks.find("changes", reviewSubject(order)) : null;
    if (wish?.state === "unknown") this.ctx.asks.close(wish.id, { state: "done", outcome: `Changes to ${quoted(order.wish.title)} were asked for.` });
    for (const kind of REVIEW_ASKS) this.#closeAsk(kind, reviewSubject(order), outcome);
  }

  #closeAsk(kind: AskKind, subject: string, outcome: string): void {
    const ask = this.ctx.asks.find(kind, subject);
    // One whose answer is still unknown is looked up, and then says itself how it ended.
    if (ask && ask.id !== this.#deciding && ask.state === "open") this.ctx.asks.close(ask.id, { state: "gone", outcome });
  }

  /** What waits for the owner about the delivery under review. */
  #waitsFor(order: Order): Ask | undefined {
    const subject = reviewSubject(order);
    return this.ctx.asks.list().filter(ask => ask.subject === subject && (ask.state === "open" || ask.state === "approved" || ask.state === "unknown")).at(-1);
  }

  /**
   * An ask about the delivery under review. One delivery is one question and the last wish counts: it takes the place of
   * the one that waits. The same words from the bot are not asked again within a day after a no. A payment is, because a
   * no does not stop it: it is paid by itself at the end. And so is what the owner asks for.
   */
  openReview(order: Order, kind: ReviewKind, reason: string, again = kind === "pay" ? order.refused?.times ?? 0 : 0): Ask {
    if (order.state !== "delivered" || !order.payBy) throw new BotFailure("gone", this.say(order));
    const what = { pay: `Pay ${amountText(order.wish.price)} for`, changes: "Ask for changes to", turn_down: "Turn down" }[kind];
    const after = this.#waitsFor(order)?.kind;
    return this.ctx.asks.open({ kind, subject: reviewSubject(order), title: `${what} ${quoted(order.wish.title, 34)}`, reason: kind === "pay" ? reason : "", by: order.by,
      data: { order: order.id, ...(kind !== "pay" && { reason }), ...(again > 0 && { again }), ...(after && { after }) }, until: order.payBy,
      fingerprint: reviewPrint(order, kind, kind === "pay" ? "" : reason, again), replaces: true });
  }

  // ------------------------------------------------------------ following

  /** After a start of the background part or of the wallet service. Sends nothing: open steps are looked up by the next tick. */
  async start(): Promise<void> {
    this.#stopListening();
    this.#stopListening = this.ctx.onWallet(event => {
      if (event.type !== "job") return;
      this.#next = 0;
      // The wallet can find an order on the marketplace that nobody here gave to it, for example after a restore.
      if (!event.jobId.startsWith("earn_") && !this.book.all().some(order => order.tries.some(last => last.job === event.jobId))) this.#stranger = true;
    });
    this.#next = 0;
    this.#onePerDelivery();
    this.#orphans();
    this.#stranger = true;
    await this.follow(true);
  }

  /** A version before this one could leave two questions about one delivery. The newer one is the last wish. */
  #onePerDelivery(): void {
    const { asks } = this.ctx;
    const newest = new Map<string, Ask>();
    for (const ask of asks.list("open")) {
      if (!REVIEW_ASKS.some(kind => kind === ask.kind)) continue;
      const older = newest.get(ask.subject);
      if (older) asks.close(older.id, { state: "replaced", outcome: `Another request took its place: ${ask.title}. Nothing was sent.` });
      newest.set(ask.subject, ask);
    }
  }

  wake(): void { this.#next = 0; }

  pace(): Pace {
    const open = this.book.open();
    return open.some(order => this.#moving(order)) ? "quick" : open.length > 0 ? "slow" : "idle";
  }

  #moving(order: Order): boolean {
    return order.state === "sending" || order.receipt === "open" || order.op !== undefined || (order.short !== undefined && !order.short.last) || this.ctx.now() - order.since < 2 * MINUTE;
  }

  /**
   * Orders the wallet has and this file does not: the file was lost, the wallet came from a backup and found them on the
   * marketplace, or they were given to it in AgenC Desktop. From now on they are followed like the others.
   */
  async #adopt(jobs: readonly JobView[]): Promise<void> {
    const { ctx, book } = this;
    const orders = book.all();
    // One of ours whose answer was lost is found by its key, and must not become a second order here.
    if (orders.some(order => order.state === "sending" && !order.tries.at(-1)?.job)) return;
    this.#stranger = false;
    const known = new Set(orders.flatMap(order => order.tries.map(last => last.job)));
    for (const job of jobs) {
      const state = FROM_JOB[job.status];
      if (known.has(job.id) || (job.terms?.contest && !ctx.chat) || ENDED.has(state) || state === "asked" || state === "sending") continue;
      const terms = { price: amountOf(job.price), deliverSecs: 0, reviewSecs: job.terms?.reviewWindowSecs ?? 86_400, checks: job.acceptance, files: [] };
      const title = job.title || (job.task ? `job ${brief(job.task)}` : "an order");
      const wish: Wish = job.kind === "hire" ? { kind: "hire", title, brief: job.request, service: job.listing ?? "", specHash: "", ...terms }
        : { kind: "post", title, brief: job.request, ...terms, ...(job.terms?.contest && { entries: job.terms.contest.maxEntries, reviewSecs: job.terms.contest.releaseAt - job.terms.deadline }) };
      const order: Order = { id: shortId("order", job.id), operation: job.id, digest: wishDigest(wish), by: "", calls: [], reason: "", createdAt: job.createdAt, wish,
        tries: [{ key: "", deadline: 0, at: job.createdAt, job: job.id }], sends: 0, step: 0, state: "sending", since: ctx.now() };
      // Two looks can find it at the same moment. The second one must not write over what became of it since the first.
      await ctx.alone(`order:${order.id}`, async () => { if (!book.get(order.id)) this.see(order, isContest(order) ? await this.job(order) : job); });
    }
  }

  /** Said once about an order nobody here remembers: what it is, what is held, and what to do now. */
  #found(order: Order): string {
    const due = order.due ? ` It is due ${whenIn(order.due, this.ctx.now())}.` : "";
    const now = ({ placed: "Nobody took it yet. Wait for somebody, or cancel it and the money comes back.", taken: `Somebody works on it.${due} Nothing to do now.`,
      delivered: `It was delivered. ${toDecide(order)} ${this.payLine(order)}`, changes: `Changes were asked for.${due} Nothing to do now.`,
      turned_down: "It was turned down. The money comes back if the worker does not dispute it.", disputed: "The worker disputes that it was turned down. The marketplace's reviewers decide." } as Partial<Record<OrderState, string>>)[order.state];
    return `Found an order of this wallet on the marketplace: ${quoted(order.wish.title)}, ${amountText(order.wish.price)} held. ${isContest(order) ? this.#tell(order) : now ?? this.#tell(order)}`;
  }

  /** One order, looked at now. */
  async look(id: string): Promise<Order> { return (await this.lookAt(id)).order; }
  /** `job`: what the wallet service said of it in this very look. Left out where nothing was asked, and where a step of its own ends with it: that step is not in it. */
  lookAt(id: string): Promise<{ order: Order; job?: JobView }> {
    return this.turn(id, async order => {
      let job: JobView | undefined;
      if (order.state === "sending") order = await this.#recover(order);
      else if (!ENDED.has(order.state) && order.tries.at(-1)?.job) order = this.see(order, job = await this.#jobNow(order));
      if (order.op) job = undefined;
      order = await this.#endStep(order);
      if (order.state === "asked") await this.#waiting(order);
      if (order.receipt === "open") await this.#close(order);
      return { order: this.order(id), ...(job && { job }) };
    });
  }

  /** Those that somebody has in work first. The marketplace may be asked about three orders for one answer, not about twenty. */
  async news(): Promise<boolean> {
    // To a contest others can still deliver while the first ones wait there. A turn-down can be disputed, and the time to decide can be over.
    // How it ends when a time is over was told, and the rest comes by itself, as long as it does.
    const theirs = (order: Order) => {
      const { state, there, payBy, ends } = order;
      return !(ends && !this.ctx.notices.unsaid(ends) && !this.#isLate(order)) &&
        (OUT.has(state) || state === "turned_down" || state === "disputed" || (state === "delivered" && (!!there || this.ctx.now() > payBy!)));
    };
    const out = this.book.open().filter(theirs).sort((a, b) => Number(a.state === "placed") - Number(b.state === "placed"));
    const unread = (await Promise.all(out.slice(0, 3).map(order => this.look(order.id).then(() => false, error => { this.ctx.log(`order ${order.id}: ${error instanceof Error ? error.message : "look failed"}`); return true; })))).includes(true);
    if (unread) throw new NoAnswer("What became of an order is not read yet.");
    return out.length > 0;
  }

  /**
   * The same for a look. When the time of an order is over the wallet service brings the money back by itself, and a look at that order
   * would wait for the whole of it. Its list says before that how it stands.
   */
  #jobNow(order: Order): Promise<JobView> {
    const { wallet, agentId, onWallet } = this.ctx, id = order.tries.at(-1)!.job!;
    let stop = (): void => {};
    const over = new Promise<JobView>(resolve => {
      const known = () => void wallet.call("jobs.list", { agentId, role: "buying", limit: 200 }).then(({ jobs }) => {
        const row = jobs.find(job => job.id === id);
        if (row?.timeOver && row.status !== "delivered") resolve(row);
      }).catch(() => { /* the look itself answers */ });
      stop = onWallet(event => { if (event.type === "job" && event.jobId === id) known(); });
      known();
    });
    return Promise.race([this.job(order), over]).finally(stop);
  }

  job(order: Order): Promise<JobView> {
    return this.ctx.wallet.call("jobs.get", { jobId: order.tries.at(-1)!.job! }).then(({ job }) => job, error => { throw failure(error); });
  }

  /** An order that was on its way: found again by its key, or, when the wallet never got it, given to it under the same key. */
  async #recover(order: Order): Promise<Order> {
    const last = order.tries.at(-1);
    if (last?.job && !last.key) return this.see(order, await this.job(order));
    const found = last && await this.#find(order).catch(error => { throw failure(error); });
    if (!last || !found) return this.#send(order, false);
    last.job = found.job.id;
    if (!found.approval) return this.see(order, found.job);
    this.#waits(order, last, found.approval, false);
    return order;
  }

  /** Reads the wallet's own list, which costs no network. The wallet itself looks at the chain at its own pace. */
  async follow(now = false): Promise<void> {
    const { ctx, book } = this;
    const open = book.open();
    if (!this.#stranger && (open.length === 0 || (!now && ctx.now() < this.#next))) return;
    this.#next = ctx.now() + (open.some(order => this.#moving(order)) ? 10_000 : MINUTE);
    const asked = ++this.#looks;
    const { jobs } = await ctx.wallet.call("jobs.list", { agentId: ctx.agentId, role: "buying", limit: 200 });
    if (this.#stranger) await this.#adopt(jobs);
    const rows = new Map(jobs.map(job => [job.id, job]));
    for (const { id } of open) {
      if (ctx.signal.aborted) return;
      try {
        await this.turn(id, async order => {
          // A chat can have looked at this order since the list was read. Then the list is the older of the two.
          const row = rows.get(order.tries.at(-1)?.job ?? ""), job = (this.#seen.get(order.id) ?? 0) > asked ? undefined : row;
          if (order.state === "sending") {
            if (now || ctx.now() >= (this.#later.get(order.id)?.at ?? 0)) order = await this.#recover(order);
          } else if (isContest(order)) order = await this.#tend(order, row);
          else if (job && !ENDED.has(order.state)) order = this.see(order, job);
          order = await this.#endStep(order);
          if (order.state === "asked") await this.#waiting(order);
          if (order.receipt === "open") await this.#close(order);
          else if (order.counting !== undefined) this.#count(order, await this.#history(order));
          this.#tooShort(order);
          this.#remind(this.order(id));
        });
      } catch (error) { ctx.log(`order ${id}: ${error instanceof Error ? error.message : "look failed"}`); }
    }
  }

  /** A contest that changed: what came is read, and what needs nobody's word is done (contest.ts). A look of the chat at it does only the first. */
  async #tend(order: Order, row: JobView | undefined): Promise<Order> {
    const { ctx } = this;
    // That a time is over changes nothing in the wallet's records.
    const markOf = ({ updatedAt }: JobView) => `${updatedAt} ${[order.due, order.payBy].filter(ms => ms && ms + MINUTE < ctx.now()).length}`;
    if (!row || order.state === "asked" || this.#read.get(order.id) === markOf(row) || ctx.now() < (this.#later.get(order.id)?.at ?? 0)) return order;
    let job = await this.job(order);
    const note = () => { if (!ENDED.has(order.state)) order = this.see(order, job); };
    note();
    try {
      for (let next; ctx.chat && !order.choosing && (next = leftToDo(job, ctx.now())); note()) ({ job } = await contestStep(this, order, next.action, next.entry, ctx.chat.run));
    } catch (error) {
      this.#putOff(order);
      if (code(error) === "NOT_ENOUGH_MONEY") {
        this.#news(order, `contest-waits:${order.id}`,
          `${quoted(order.wish.title)} cannot come to its end yet: the bot's wallet has too little SOL for the network. 0.005 SOL is enough. ${moneyComesIn()} Then it goes on by itself.`);
        this.book.save(order);
      }
      throw error;
    }
    this.#read.set(order.id, markOf(job));
    return order;
  }

  /** An order waits as long as its ask does. One that ended without a decision, or got lost, is opened again. */
  async #waiting(order: Order): Promise<void> {
    const ask = this.ctx.asks.find(order.wish.kind, order.id);
    if (ask?.state === "expired") {
      // The owner did not answer in time: nothing was sent, and the order ends.
      await this.withdraw(order);
      this.#move(order, "expired");
    } else if (!ask || ask.state === "failed" || ask.state === "gone") this.#openAsk(order);
  }

  /** Twice before a delivery is paid by itself. After a sleep over both, only the later one is said. */
  #remind(order: Order): void {
    const { ctx, book } = this;
    if (order.state !== "delivered" || !order.payBy || (order.short && !order.short.last)) return;
    const left = order.payBy - ctx.now(), whole = order.wish.reviewSecs * 1_000;
    if (order.refused) return this.#stillPaid(order, left);
    // To a contest nobody else can come once the time to deliver is over. That is said before the other two.
    const mark = left <= 0 ? 0 : left <= Math.min(whole / 12, 30 * MINUTE) ? 2 : left <= Math.min(whole / 4, STILL_PAID) ? 1 : isContest(order) && left <= whole ? 0.5 : 0;
    if (mark <= (order.reminded ?? 0)) return;
    this.#news(order, `remind:${order.id}:${order.payBy}:${mark}`, isContest(order) ? `The person has not chosen yet: ${this.say(order)}`
      : inChat() && order.readFor !== order.payBy ? this.#came(order) : `${quoted(order.wish.title)} still waits for a decision. ${this.#pending(order)}${this.payLine(order)}`);
    order.reminded = mark;
    book.save(order);
  }

  /** The owner said no to paying and to nothing else. That does not keep the marketplace from paying, so it is said once more. */
  #stillPaid(order: Order, left: number): void {
    if (!order.refused || order.refused.told || left <= 0 || left > STILL_PAID) return;
    const title = quoted(order.wish.title), still = `It is still paid by itself on ${whenIn(order.payBy!, this.ctx.now())}.`;
    this.#news(order, `refused:${order.id}:${order.payBy}`, `You said no to paying ${title}. ${still} ${this.#pending(order).trim() || `Tell me: turn it down${order.final ? "" : ", or ask for changes"}.`}`);
    order.refused.told = true;
    this.book.save(order);
  }

  /** What the owner only has to say yes to. */
  #pending(order: Order): string {
    const kind = this.#waitsFor(order)?.kind;
    return kind === "changes" ? "Asking for changes waits for your yes. " : kind === "turn_down" ? "Turning it down waits for your yes. " : "";
  }

  /**
   * The end of a settled order, once the chain can no longer take it back: what the whole order cost, and, for money
   * that came back, one notice. A payment is told by the background part.
   */
  async #close(order: Order): Promise<void> {
    const { ctx, book } = this;
    if (ctx.now() < (this.#later.get(order.id)?.at ?? 0)) return;
    const own = await this.#history(order);
    if (order.state !== "paid") {
      const signatures = ((await this.#find(order))?.receipt?.signatures ?? {}) as Record<string, string | undefined>;
      const signature = signatures.cancel ?? signatures.settle ?? own.find(row => row.kind === "refund" || row.usdcMovements?.some(leg => leg.kind === "refund"))?.signature;
      // Each look asks the network for every transaction of the task, so it is not repeated for ever.
      if (!signature && ctx.now() - order.since < NAMED_WITHIN) return this.#putOff(order);
      const legs = own.filter(row => row.signature === signature).flatMap(row => row.usdcMovements ?? []).filter(leg => leg.recipient === ctx.bot);
      // Whoever took the job and did not deliver loses the deposit to the buyer.
      const award = sum(legs.filter(leg => leg.kind === "deposit award").map(leg => amountOf(leg.amount)));
      const held = legs.some(leg => leg.kind === "refund" && leg.deferred), { title } = order.wish, amount = amountText(order.wish.price), heard = this.#heard(order);
      // It is called final only when it is. The wallet service sent it, or read it on the marketplace.
      const final = !held && !heard && !!signature && (await ctx.finality(signature)).state === "finalized";
      const text = [
        // The question about it stands in the status (owner/owed.ts).
        held ? `Money back: ${amount} for ${quoted(title)} belongs to the bot's wallet again, but it could not be paid in. It waits at the marketplace, and one yes brings it in.`
          : `Money back: ${amount} for ${quoted(title)} is in the bot's wallet again.${final ? " It is final." : ""}`,
        award.length > 0 ? `The bot's wallet also got ${sumWords(award)}, the deposit of the worker who did not deliver.` : "",
        // Whoever heard before that it comes back by itself gets its receipt now, and the reason not once more.
        heard ? "" : order.why].filter(Boolean).join(" ");
      this.#news(order, `back:${signature ?? order.id}`, held || !signature ? text
        : [text, receiptOf({ way: "Back", title, amount, signature, at: own.find(row => row.signature === signature)?.at ?? null, final, rows: own, bot: ctx.bot }), AS_IT_STANDS].join("\n"));
    }
    this.#later.delete(order.id);
    order.receipt = "done";
    order.counting = ctx.now();
    book.save(order);
    this.#count(order, own);
  }

  /** Every transaction of the order that moved the bot's money. */
  async #history(order: Order) {
    const { rows } = await this.ctx.reader.call("wallet.moneyHistory", { jobId: order.tries.at(-1)!.job!, limit: 50 });
    return rows.filter(row => row.account === this.ctx.bot && !row.failed);
  }

  /** What the network kept for the whole order. Before its deposits are back every figure would be too high, so there is none. */
  #count(order: Order, rows: readonly { kind: string; delta: string }[]): void {
    const back = rows.some(row => row.kind === "rent");
    if (!back && this.ctx.now() - order.counting! < COUNTS_FOR) return;
    // A price in SOL that came back unnamed is missing in the rows, and would look like a cost.
    const whole = order.state === "paid" || order.wish.price.asset === "USDC" || rows.some(row => row.kind === "refund");
    const cost = back && whole ? networkCost(rows, order.state === "paid" ? order.wish.price : undefined) : null;
    if (cost) order.cost = cost.units;
    delete order.counting;
    this.book.save(order);
  }

  // ------------------------------------------------------------ the delivery

  /**
   * The whole delivery, only when its bytes are the ones recorded on the chain. The wallet checks that and says so.
   * For a delivery that is one text, the check is made once more here on exactly what is handed on.
   */
  async delivery(order: Order, job: JobView, entryId?: string): Promise<JobResult> {
    if (job.deliveryUnread) throw new BotFailure("failed", DELIVERY_UNREAD_WORDS[job.deliveryUnread], job.deliveryUnread === "unreachable" ? "later" : "never");
    const { result } = await this.ctx.wallet.call("jobs.delivery", { jobId: job.id, ...(entryId && { entryId }) }).catch(error => { throw failure(error); });
    if (!result.verified || !result.hash || result.textTruncated || (result.text !== null && result.files.length === 0 && sha256(result.text) !== result.hash))
      throw new BotFailure("failed", DELIVERY_UNREAD_WORDS.mismatch);
    return result;
  }

  /** Files of a stranger lie in a folder of their own, are never opened from here and run only in the closed room (work/rooms.ts). What was unpacked there before can hold links: none is followed. */
  async #files(order: Order, job: JobView, files: readonly DeliveryFile[], folder = order.id): Promise<Record<string, unknown>[]> {
    const saved: Record<string, unknown>[] = [];
    // Also when only a text came: that can be a program too, and the room opens for what was delivered.
    try { this.#folder(folder); } catch (error) { this.ctx.log(`order ${order.id}: folder: ${(error as Error).message}`); }
    for (const { name, type, bytes, sha256: hash } of files) {
      let path: string | null = null;
      if (deliveryFileType(name) !== null) try {
        const { file } = await this.ctx.reader.call("jobs.file", { jobId: job.id, sha256: hash });
        const body = Buffer.from(file.base64, "base64");
        if (sha256(body) === hash) path = this.#keep(folder, name, body);
      } catch (error) { this.ctx.log(`order ${order.id}: file: ${error instanceof Error ? error.message : "not read"}`); }
      saved.push({ name: plain(name, 64), type, bytes, path });
    }
    return saved;
  }

  #folder(name: string): string {
    const place = join(this.ctx.paths.home, "orders", name);
    privateFolder(dirname(place));
    return privateFolder(place);
  }
  #keep(folder: string, name: string, body: string | Uint8Array): string {
    const path = join(this.#folder(folder), name);
    writeWhole(path, body);
    return path;
  }

  // ------------------------------------------------------------ settling, from the chat

  async pay(id: string, reason: string): Promise<ToolAnswer> {
    const order = await this.look(id);
    if (order.state !== "delivered" || order.short) return this.#answer(order, []);
    const { state, limits } = await this.ctx.limits();
    if (state === "on" && limits?.buy?.payAlone) {
      const paid = await this.turn(order.id, async open => {
        if (open.state !== "delivered") return open;
        if (open.readFor !== open.payBy) throw new BotFailure("bad_input", "Read the delivery first and check it against what was asked. Use action read.", "now", { order: open.id });
        return this.#payAlone(open);
      });
      if (paid) return this.#answer(paid, []);
    }
    return this.#review(id, "pay", plain(reason, 300));
  }

  /** The owner let the bot pay deliveries of its own orders. Null: the wallet wants the owner's yes after all. */
  async #payAlone(order: Order): Promise<Order | null> {
    const { ctx } = this;
    const jobId = order.tries.at(-1)!.job!;
    order = await this.#free(order);
    const { quote } = await ctx.wallet.call("jobs.reviewRecord", { jobId, termsOnly: true }).catch(error => { throw failure(error); });
    if (!quote?.canPay) return null;
    await this.#receive(jobId).catch(error => { throw failure(error); });
    const step = this.#step("pay", order);
    step("begun");
    let job: JobView;
    try { ({ job } = await ctx.wallet.call("jobs.approve", { jobId, quoteId: quote.id })); }
    catch (error) {
      const known = await this.reviewed(order, "pay").catch(() => "open" as const);
      if (known === "open") {
        step("unknown");
        throw new BotFailure("unknown_outcome", "It is not known yet whether this was paid. AgenC looks it up. Do not repeat it.", "later");
      }
      if (known === null) {
        step("failed");
        if (["NOT_ALLOWED", "APPROVAL_REQUIRED", "NEEDS_APPROVAL"].includes(code(error) ?? "")) return null;
        throw failure(error);
      }
      job = known;
    }
    step("done");
    return this.paid(this.see(order, job), job);
  }

  /**
   * A payment that a yes or the limits just made: its receipt goes out with this very answer, or with the next one when nobody gets
   * this. The background part, which waits until the network calls it final, finds it told then.
   */
  async paid(order: Order, job: JobView): Promise<Order> {
    const { ctx } = this, signature = order.state === "paid" ? paidBy(job) : null, { title } = order.wish, amount = amountText(order.wish.price);
    if (signature === null) return order;
    const rows = await rowsOf(ctx, job), at = rows.find(row => row.signature === signature)?.at ?? null;
    ctx.notices.add({ id: `spent:${signature}`, kind: "spent",
      text: [`Payment sent: ${amount} for ${quoted(title)}.`, receiptOf({ way: "Paid", title, amount, signature, at, final: false, rows, bot: ctx.bot }), AS_IT_STANDS].join("\n") });
    return order;
  }

  /** The wallet pays on the bot's word only for a delivery whose every byte the bot received. */
  async #receive(jobId: string): Promise<void> {
    const { wallet } = this.ctx;
    const { result } = await wallet.call("jobs.delivery", { jobId });
    for (const part of ["text", ...result.files.map(file => file.name)]) {
      for (let offset = 0; ;) {
        const chunk = await wallet.call("jobs.readDeliveryChunk", { jobId, part, offset });
        if (chunk.challenge) await wallet.call("jobs.acknowledgeDeliveryChunk", { jobId, ack: await deliveryChunkAck(chunk) });
        const end = chunk.offset + Buffer.from(chunk.base64, "base64").length;
        if (end >= chunk.totalBytes || end === offset) break;
        offset = end;
      }
    }
  }

  async propose(id: string, kind: "changes" | "turn_down", reason: string): Promise<ToolAnswer> {
    const note = plain(reason, 2_001);
    if (note.length < 10 || note.length > 2_000) throw new BotFailure("bad_input", "Write the reason in one or a few sentences. The worker and everybody else can read it.", "now");
    const order = await this.look(id);
    if (order.state !== "delivered") return this.#answer(order, []);
    await this.#possible(order, kind);
    return this.#review(id, kind, note);
  }

  async #possible(order: Order, kind: ReviewKind): Promise<void> {
    if (kind === "changes" && !(await this.job(order)).canAskChanges)
      throw new BotFailure("failed", "Changes were asked for twice already. This delivery can only be paid or turned down.", "never", { order: order.id });
  }

  /** The owner said no to paying a delivery. It stays delivered, and at the end of its review time it is paid all the same. */
  refuse(order: Order): AskEnd {
    if (order.state !== "delivered") return { state: "gone", outcome: this.say(order) };
    order.refused = { times: (order.refused?.times ?? 0) + 1 };
    this.book.save(order);
    this.#remind(order);
    return { state: "declined", outcome: `Nothing is paid now. ${this.payLine(order)} ${inChat()
      ? `When they said what they want instead, call market_buy now, with their words as reason: action turn_down to refuse it${order.final ? "" : ", changes to have it done better"}. If not, ask them.` : `Tell your bot: turn it down${order.final ? "" : ", or ask for changes"}.`}`, ref: order.id };
  }

  /** The owner wants something else than what was asked: the same request the bot can open, in the owner's own words. It still needs the yes. */
  async otherwise(id: string, choice: string, words: string): Promise<Ask> {
    const kind = REVIEW_ASKS.find(name => name === choice);
    if (!kind) throw new BotFailure("bad_input", "Choose to pay, to turn it down or to ask for changes.", "now");
    const reason = kind === "pay" ? "" : plain(words, 2_001);
    if (kind !== "pay" && (reason === "" || reason.length > 2_000)) throw new BotFailure("bad_input", "Write one line for the seller, in up to 2,000 characters.", "now");
    const order = await this.look(id);
    await this.#possible(order, kind);
    return this.openReview(this.order(id), kind, reason, this.ctx.now());
  }

  /** Whoever asks waited for something before. So the order is taken as it is now, and nothing waits from here on. */
  #review(id: string, kind: ReviewKind, reason: string): ToolAnswer {
    const order = this.order(id);
    const before = this.#waitsFor(order);
    const ask = this.openReview(order, kind, reason);
    const instead = before && before.id !== ask.id ? ` It takes the place of ${ASKED[before.kind as ReviewKind]}.` : "";
    const what = { pay: "Paying", changes: "Asking for changes to", turn_down: "Turning down" }[kind];
    return asked(ask, `${what} ${quoted(order.wish.title)} needs a yes.${instead} ${this.payLine(order)}`, this.data(order));
  }

  /**
   * As long as the bot is in its turn it waits for its order, as a seller waits for work. The answer comes as soon as somebody did
   * something, and is the look at it. After some minutes it is over, so that nobody pays for a bot that waits for hours.
   */
  async wait(id: string, call: ToolCall): Promise<ToolAnswer> {
    const { ctx } = this, end = Math.min(performance.now() + WAIT_CALL_MS, (call.until ?? Infinity) - 5_000), before = this.#waited.get(id);
    const since = before && ctx.now() - before.at < 2 * MINUTE ? before.since : ctx.now();
    for (;;) {
      const { state, news } = await this.look(id).catch(() => this.order(id)), left = end - performance.now();
      if (!OUT.has(state) || (news && ctx.notices.unsaid(news))) {
        this.#waited.delete(id);
        return this.read(id, undefined, call);
      }
      if (left <= 0 || call.signal.aborted || inRun(ctx, call.session)) break;
      await pause(Math.min(left, WAIT_LOOK_MS));
    }
    const order = this.order(id), data = this.data(order);
    if (ctx.now() - since < WAIT_MS && !inRun(ctx, call.session)) {
      this.#waited.set(id, { since, at: ctx.now() });
      return { ok: true, text: `Nothing new yet. Call market_buy with action wait and order ${id} once more now.`, data };
    }
    this.#waited.delete(id);
    return { ok: true, text: `${this.say(order)} Do not wait any longer. Tell the person how it stands, and end your turn.${offerRoutine(ctx, call.session)}`, data };
  }

  /** Back out of an order nobody works on yet. */
  async cancel(id: string, call: ToolCall): Promise<ToolAnswer> {
    await this.look(id);
    const answer = this.#answer(await this.turn(id, async order => {
      if (order.state === "asked") {
        await this.withdraw(order);
        order.why = "It was called off before anything was sent.";
        this.#move(order, "cancelled");
        delete order.receipt;
        this.book.save(order);
        return order;
      }
      if (ENDED.has(order.state)) throw new BotFailure("gone", `${this.say(order)} There is nothing to cancel any more.`);
      if (order.state !== "placed") throw new BotFailure("taken", `This cannot be cancelled now. ${this.say(order)}`);
      order = await this.#free(order);
      order = this.see(order, await this.#refund(order));
      // The money is back with this very step, so its answer says it.
      if (order.receipt === "open") await this.#close(order).catch(error => this.ctx.log(`order ${id}: ${(error as Error)?.message}`));
      return order;
    }), []);
    const back = this.#along(this.order(id), call);
    return answer.ok && back ? { ...answer, text: `${answer.text} ${back}` } : answer;
  }

  async #refund(order: Order): Promise<JobView> {
    const jobId = order.tries.at(-1)!.job!;
    // Written first: whoever sees the refund, now or after a restart, knows that it was a cancel.
    order.cancelled = true;
    const step = this.#step("cancel", order);
    step("begun");
    try {
      const { job } = isContest(order) ? await contestStep(this, order, "cancel", "", this.ctx.chat!.run) : await this.ctx.wallet.call("jobs.refund", { jobId });
      step("done");
      return job;
    } catch (error) {
      const job = await this.job(order).catch(() => null);
      if (job?.status === "refunded") { step("done"); return job; }
      if (!job || (job.status === "waiting" && !SURE.has(code(error) ?? ""))) {
        step("unknown");
        throw new BotFailure("unknown_outcome", "It is not known yet whether this was cancelled. AgenC looks it up. Do not repeat it.", "later");
      }
      delete order.cancelled;
      step("failed");
      this.see(order, job);
      throw job.status === "working" ? new BotFailure("taken", `Somebody took it a moment ago. ${this.say(order)}`) : failure(error);
    }
  }

  /** Take a waiting quote out of the wallet. Nothing was sent for it. */
  async withdraw(order: Order): Promise<void> {
    const last = order.tries.at(-1);
    if (!last || last.over) return;
    const found = await this.#find(order);
    if (found?.approval) await this.ctx.wallet.call("jobs.refund", { jobId: found.job.id });
    else if (found && !["needs_approval", "declined", "failed"].includes(found.job.status)) {
      this.see(order, found.job);
      throw new BotFailure("changed", `This was sent already. ${this.say(order)}`);
    }
    last.over = "withdrawn";
    this.book.save(order);
  }

  // ------------------------------------------------------------ the owner's decision on an order

  /**
   * What the bot's wallet lacks for something, in words. Null when nothing seems to be missing, or when that could not be
   * read. `more` is what the wallet service wants to see there beside the costs. `refused`: it said no just now.
   */
  async lacks(costs: readonly Amount[], more: bigint, refused = false): Promise<string | null> {
    if (costs.length === 0) return null;
    const read = async (fresh: boolean): Promise<Amount[] | null> => {
      const view = await this.ctx.reader.call("overview", fresh ? { fresh } : {}).catch(() => null);
      if (!view || view.offline || view.rpcBusy) return null;
      const agent = view.agents.find(entry => entry.id === this.ctx.agentId);
      if (!agent?.balanceKnown) return null;
      // The service reports an unread token balance as null. It reports an empty account as zero.
      if (!agent.usdcBalance && costs.some(cost => cost.asset === "USDC")) return null;
      const has = { SOL: BigInt(agent.balance.lamports), USDC: BigInt(agent.usdcBalance?.units ?? agent.usdcBalance?.lamports ?? "0") };
      return costs.flatMap(({ asset, units }) => {
        const missing = BigInt(units) + (asset === "SOL" ? more : 0n) - has[asset];
        return missing <= 0n ? [] : [asset === "SOL" ? moreSol(missing) : { asset, units: missing.toString() }];
      });
    };
    let missing = await read(false);
    // The kept balance can be from before a top up. It is read anew only when something seems to be missing, or must be.
    if (refused || missing === null || missing.length > 0) missing = await read(true);
    if (!missing || missing.length === 0) return null;
    // The reserve is an upper bound. The wallet can already have enough on a lower-rent network.
    const extra = missing.find(({ asset }) => asset === "SOL");
    const exact = missing.filter(({ asset }) => asset !== "SOL");
    const short = exact.length ? `The bot's wallet lacks ${sumWords(exact)} for this.` : "";
    if (!extra) return short;
    const reserve = more === FOR_AN_ORDER ? " The network may require keeping up to 0.001 SOL." : "";
    return `${short ? short + " " : ""}${needsMore(extra)}${reserve}`;
  }

  /** The wallet's quote for an order that waits, made anew when the last one is about to run out. */
  async quote(order: Order): Promise<ApprovalView | { gone: string }> {
    const { ctx } = this;
    if (order.state !== "asked") return { gone: this.say(order) };
    const last = order.tries.at(-1);
    const found = last && !last.over ? await this.#find(order).catch(error => { throw failure(error); }) : null;
    if (found && !["needs_approval", "declined", "failed"].includes(found.job.status)) return { gone: this.say(this.see(order, found.job)) };
    if (found?.approval && !last!.stale && found.approval.expiresAt > ctx.now() + QUOTE_LEFT) return found.approval;
    if (found?.approval) await this.withdraw(order);
    else if (last) last.over ??= "expired";
    order = await this.#send(order, true);
    const fresh = await this.#find(order).catch(error => { throw failure(error); });
    return fresh?.approval ?? { gone: this.say(order) };
  }

  /** Carry out the owner's yes to one quote. `decide` is the only way to it, and the wallet checks passphrase and quote. */
  async approve(order: Order, askId: string, quoteId: string, costs: readonly Amount[], decide: () => Promise<{ job: JobView }>): Promise<AskEnd> {
    const { ctx } = this;
    const last = order.tries.at(-1);
    if (order.state !== "asked" || !last || last.over || last.approval !== quoteId) throw new BotFailure("changed", "This is not the current quote any more. Nothing was sent.", "now");
    // The wallet said since that the order still waits, so a yes before this one never arrived.
    if (order.op) this.#mark(order, order.op, "failed");
    const step = this.#step(order.wish.kind, order);
    this.#deciding = askId;
    try {
      order.state = "sending";
      step("begun");
      let job: JobView;
      try { ({ job } = await decide()); }
      catch (error) {
        const outcome = await ctx.reader.call("approvals.outcome", { approvalId: quoteId }).catch(() => null);
        if (!outcome) {
          step("unknown");
          return { state: "unknown", outcome: "It is not known yet whether this was sent. AgenC looks it up, it is not sent again.", ref: order.id };
        }
        if (outcome.status !== "approved") {
          step("failed");
          const failed = failure(error);
          // Another order that went out since then can have paid a deposit that this quote still counts, and a service that was
          // off offer comes back as another version. The next look makes a new one.
          if (failed.error === "changed" || failed.error === "gone") last.stale = true;
          throw await this.#waitsOn(order, costs, failed);
        }
        job = outcome.job;
      }
      // Other money left between the yes and the send: the wallet kept the quote and signed nothing.
      if (job.status === "needs_approval") {
        step("failed");
        throw await this.#waitsOn(order, costs, new BotFailure("low_money", "The bot's wallet does not have enough for this now.", "later"));
      }
      step(job.status === "starting" ? "unknown" : "done");
      return this.#ended(this.see(order, job));
    } finally { this.#deciding = null; }
  }

  /** The yes sent nothing, and the order waits for the owner as before. */
  async #waitsOn(order: Order, costs: readonly Amount[], failed: BotFailure): Promise<BotFailure> {
    order.state = "asked";
    this.book.save(order);
    const lacks = failed.error === "low_money" ? await this.lacks(costs, FOR_AN_ORDER, true) ?? failed.message : null;
    return lacks ? new BotFailure("low_money", `${lacks} Nothing was sent. Check the balance before adding funds.`, "later") : failed;
  }

  #ended(order: Order): AskEnd {
    return { state: order.state === "failed" ? "failed" : order.state === "sending" ? "unknown" : "done", ...this.#said(order), ref: order.id };
  }

  /** What became of an order whose yes got no answer. */
  async settled(id: string): Promise<AskEnd | null> {
    const order = await this.turn(id, async open => {
      if (open.state === "sending") {
        const found = await this.#find(open).catch(() => undefined);
        if (found === undefined) return null;
        if (found && !found.approval && found.job.status !== "declined") open = this.see(open, found.job);
        else {
          open.state = "asked";
          this.book.save(open);
        }
      }
      return this.#endStep(open);
    });
    if (!order || order.state === "sending") return null;
    if (order.state !== "asked") return this.#ended(order);
    // The yes never arrived. The next look opens the order again.
    return { state: "failed", outcome: "The yes did not arrive. Nothing was sent. It waits for a yes again.", ref: order.id };
  }

  async decline(order: Order, askId: string): Promise<AskEnd> {
    this.#deciding = askId;
    try {
      await this.withdraw(order);
      this.#move(order, "declined");
      return { state: "declined", outcome: "Nothing was sent." };
    } finally { this.#deciding = null; }
  }

  // ------------------------------------------------------------ the owner's decision on a delivery

  /** Carry out one decision on a delivery. A lost answer is looked up in the wallet's own record of it. */
  async decide(order: Order, askId: string, kind: ReviewKind, decide: () => Promise<{ job: JobView }>): Promise<AskEnd> {
    order = await this.#free(order);
    const step = this.#step(kind, order);
    this.#deciding = askId;
    try {
      step("begun");
      let job: JobView;
      try { ({ job } = await decide()); }
      catch (error) {
        const known = await this.reviewed(order, kind).catch(() => "open" as const);
        if (known === "open") {
          step("unknown");
          return { state: "unknown", outcome: "It is not known yet whether this was sent. AgenC looks it up, it is not sent again.", ref: order.id };
        }
        if (known === null) {
          step("failed");
          throw failure(error);
        }
        job = known;
      }
      step("done");
      order = await this.paid(this.see(order, job), job);
      return { state: "done", ...this.#said(order), ref: order.id };
    } finally { this.#deciding = null; }
  }

  /**
   * Carries out a yes about a contest, one step after the other. Each is taken by what the job says now, so after a stop the rest
   * of them goes on here with the same yes. A delivery that nobody spoke of stops it before the first step. One that comes
   * after that is too late: somebody has the prize already, by the word of the person.
   */
  async choose(order: Order, choice: NonNullable<Order["choosing"]>, run: OwnerRun): Promise<AskEnd> {
    if (!order.choosing) {
      order = await this.#free(order);
      order.choosing = choice;
      this.#step(choice.winner ? "pay" : "turn_down", order)("begun");
    }
    const { winner, out } = choice, going = order.choosing, op = order.op!;
    try {
      let job = await this.job(order);
      for (;;) {
        const there = job.contestEntries?.filter(waits) ?? [], more = winner ? there.find(({ id }) => id !== winner && !out.includes(id)) : undefined;
        const other = there.find(({ id }) => out.includes(id)) ?? more, won = there.find(({ id }) => id === winner);
        if (job.status !== "delivered" || !(other ?? won)) break;
        if (more && !going.begun) throw new BotFailure("changed", "Another delivery came in this moment. Nothing was sent.", "now");
        const done = await contestStep(this, order, other ? "reject" : "winner", (other ?? won)!.id, (method, params) => {
          going.begun = true;
          this.book.save(order);
          return run(method, params);
        }, BigInt(going.most));
        going.most = (BigInt(going.most) - done.cost).toString();
        job = done.job;
        this.see(order, job);
      }
      delete order.choosing;
      this.#mark(order, op, "done");
      const end = this.#chose(order, job, choice);
      await this.paid(order, job);
      return end;
    } catch (error) {
      if (going.begun && !nothingSent(error)) {
        this.#mark(order, op, "unknown");
        throw error;
      }
      delete order.choosing;
      this.#mark(order, op, "failed");
      const failed = failure(error);
      // A part of it is done, so nobody may hear that nothing was sent.
      if (going.begun && failed.error === "failed") return { state: "failed", outcome: `${failed.message} ${this.say(order)}`, ref: order.id };
      throw failed;
    }
  }

  /** What became of a yes about a contest whose answer got lost. When its first step went out the rest is done now. Else it is as if it never came: this can be hours later. */
  async chosen(order: Order, choice: Choice): Promise<AskEnd | null> {
    const { chat } = this.ctx, { choosing } = order;
    if (!choosing?.begun || !chat) {
      delete order.choosing;
      if (order.op) this.#mark(order, order.op, "failed");
      return this.#chose(order, await this.job(order), choice);
    }
    return this.choose(order, choosing, chat.run).catch((error: unknown) => {
      this.ctx.log(`order ${order.id}: the rest of a choice: ${(error as Error)?.message}`);
      return order.choosing ? null : { state: "failed" as const, outcome: `${failure(error).message} ${this.say(order)}`, ref: order.id };
    });
  }

  #chose(order: Order, job: JobView, { winner, out }: Choice): AskEnd {
    const state = (id: string) => job.contestEntries?.find(row => row.id === id)?.status, numbers = out.map(id => order.deliveries!.indexOf(id) + 1), ref = order.id;
    this.see(order, job);
    if (winner ? job.status !== "paid" || state(winner) === "released" : out.some(id => state(id) === "submitted")) return { state: "failed", outcome: `It did not go through. ${this.say(order)}`, ref };
    return { state: "done", outcome: winner ? this.say(order) : `Delivery ${numbers.join(" and ")} of ${quoted(order.wish.title)} ${numbers.length === 1 ? "was" : "were"} turned down. ${this.say(order)}`, ref };
  }

  /** The job once a decision went through, "open" while its transaction can still land, null when nothing was sent. */
  async reviewed(order: Order, kind: ReviewKind): Promise<JobView | "open" | null> {
    const jobId = order.tries.at(-1)!.job!;
    const { job } = await this.ctx.reader.call("jobs.get", { jobId });
    const wanted: Record<ReviewKind, JobStatus[]> = { pay: ["paid"], changes: ["changes_requested"], turn_down: ["in_review", "refunded"] };
    if (wanted[kind].includes(job.status)) return job;
    const { publication } = await this.ctx.reader.call("jobs.reviewRecord", { jobId, termsOnly: true });
    if (publication?.confirmed && publication.action === { pay: "approve", changes: "change", turn_down: "reject" }[kind]) return job;
    return publication && !publication.notSent && publication.signature ? "open" : null;
  }

  // ------------------------------------------------------------ words

  payLine(order: Order): string {
    if (order.payBy && isContest(order)) return order.payBy > this.ctx.now() ? `Without a choice everybody who delivered gets an equal share on ${whenIn(order.payBy, this.ctx.now())}.` : "The time to choose is over, so everybody who delivered gets an equal share now.";
    return order.payBy ? `Without a decision ${amountText(order.wish.price)} is paid by itself on ${whenIn(order.payBy, this.ctx.now())}.` : "";
  }

  /** A delivery for whoever did not read it yet. In the chat the look at it brings the question what to do with it. */
  #came(order: Order): string {
    return !inChat() || order.state !== "delivered" || isContest(order) || order.short ? this.say(order)
      : `${named(order)} was delivered. Read it before you answer, and tell the person what came: market_buy with action read and order ${order.id}. ${this.payLine(order)}`;
  }
  /** Where an order stands, in one or two sentences. A posted job ends with its public page, which others need to find it. */
  say(order: Order): string {
    const page = order.state === "placed" ? pageOf(order) : null;
    return `${this.#tell(order)}${page ? ` Everybody can see it at ${page}` : ""}`;
  }

  /**
   * The same for the owner right after a yes. The bot does nothing while nobody writes to it, and this computer sleeps. So
   * the screen says what to write to it (`next`).
   */
  #said(order: Order): Pick<AskEnd, "outcome" | "next"> {
    const title = quoted(order.wish.title), price = amountText(order.wish.price), page = pageOf(order);
    const next = "Ask your bot now and then what became of it.";
    switch (order.state) {
      case "placed": return { next, outcome: order.wish.kind === "hire" ? `${title} is ordered for ${price}.`
        : `${title} is ${isContest(order) ? "open as a contest for" : "posted and pays"} ${price}.${page ? ` Everybody can see it at ${page}` : ""}` };
      case "taken": return { next, outcome: `Somebody works on ${title}.` };
      case "changes": return { next: "Ask your bot now and then whether it is there.", outcome: this.#tell(order) };
      default: return { outcome: this.say(order) };
    }
  }

  #tell(order: Order): string {
    const now = this.ctx.now();
    const title = quoted(order.wish.title), price = amountText(order.wish.price);
    const due = order.due ? whenIn(order.due, now) : null, rule = order.ruleBy ? whenIn(order.ruleBy, now) : null;
    const why = order.why ? ` ${order.why}` : "";
    const over = this.#ranOut(order);
    if (over) return over;
    if (isContest(order)) {
      const { entries: most } = order.wish as PostWish, { deliveries = [], there = 0 } = order, more = order.due && order.due > now ? most! - there : 0;
      if (order.state === "placed") return `${title} is open for everybody as a contest for ${price}. ${deliveries.length ? "Every delivery was turned down." : "Nobody delivered yet."} ${more ? `Up to ${more} can deliver until ${due}. If nobody does, the money comes back.` : "The time to deliver is over, so the money comes back."}`;
      if (order.state === "delivered") return `${title} has ${there === 1 ? "1 delivery" : `${there} deliveries`}${more ? "" : ", and no more can come"}. ${order.payBy! > now ? `The one the person chooses gets ${price}, the others get nothing.${more ? ` Up to ${more} more can come until ${due}.` : ""} ` : ""}${this.payLine(order)}`;
    }
    switch (order.state) {
      case "asked": return `${title} for ${price} waits for a yes.${why}`;
      case "sending": return unread(order) ? `${title} for ${price} is not ordered yet: the marketplace takes long to give the figures. Do not order it again. Call market_buy with action read and order ${order.id} now, it says whether this needs a yes.`
        : `${title} for ${price} is on its way. Do not order it again.${why}`;
      case "placed": if (order.givenBack) return order.wish.kind === "hire" ? `The seller gave ${title} back. Your ${price} are still held.`
        : `Whoever took ${title} gave it back. It is open for everybody again, and your ${price} are still held.${why || (due ? ` If nobody delivers until ${due}, they come back.` : "")}`;
        return order.wish.kind === "hire" ? `${title} is ordered for ${price}. The provider has not started yet.`
        : `${title} is open for everybody and pays ${price}. Nobody took it yet.${why || (due ? ` If nobody delivers until ${due}, the money comes back.` : "")}`;
      case "taken": return `Somebody works on ${title}. ${price} is held.${why || (due ? ` It is due ${due}.` : "")}`;
      case "delivered": return order.short?.last ? `${title} was delivered without ${order.short.files}. Turn it down, or it is paid all the same. ${this.payLine(order)}`
        : order.short ? `${title} was delivered without ${order.short.files}. AgenC sends it back by itself. Nothing is paid.`
        : `${named(order)} was delivered. ${toDecide(order)} ${this.payLine(order)}`;
      case "changes": return `${order.why ? `${title} came back.${why}` : `Changes to ${title} were asked for.`} ${price} stays held.${due ? ` The new delivery is due ${due}.` : ""}`;
      case "turned_down": return `${title} was turned down.${why} ${rule ? `The worker can dispute that until ${rule}. If not, ${price} comes back then.` : `${price} comes back if the worker does not dispute it.`}`;
      case "disputed": return `The worker disputes that ${title} was turned down. ${rule ? `The marketplace's reviewers decide until ${rule}. ` : ""}Without a decision ${price} comes back.`;
      case "paid": return `${title} is paid with ${price}.${order.cost === undefined ? "" : shortSol(` In total it cost ${sumWords([order.wish.price, sol(order.cost)])}${order.wish.price.asset === "SOL" ? `, ${amountText(sol(order.cost))} of that` : ", the SOL"} for the network.`)}`;
      case "refunded": return `${price} for ${title} came back.${why}`;
      case "cancelled": return `${title} was cancelled.${why}`;
      case "declined": return `The answer to ${title} was no. Nothing was sent.`;
      case "expired": return `Nobody decided about ${title} in time. Nothing was sent.`;
      case "failed": return `${title} was not placed.${why}`;
    }
  }

  /** The same in a few words, for a list. */
  standing(order: Order): string {
    const until = order.payBy ? ` until ${when(order.payBy)}` : "";
    if (this.#ranOut(order)) return order.state === "delivered" ? "the time to decide is over, it is paid by itself" : order.late ? "its time is over, the money is not back yet" : "its time is over, the money comes back by itself";
    if (order.state === "placed" && order.givenBack) return order.wish.kind === "hire" ? "given back by the seller, the money is held until the order is cancelled" : "given back, open for everybody again";
    switch (order.state) {
      case "asked": return "waits for a yes";
      case "sending": return unread(order) ? "not ordered yet, its figures are being read" : "on its way";
      case "placed": return order.wish.kind === "hire" ? "ordered, not started yet" : "open, nobody took it yet";
      case "taken": return "in work";
      case "delivered": return isContest(order) ? `a contest, ${order.there === 1 ? "1 delivery" : `${order.there} deliveries`} to choose from${until}` : order.short && !order.short.last ? "delivered without its files, goes back"
        : ["approved", "unknown"].includes(this.#waitsFor(order)?.state ?? "") ? "delivered, the decision about it is on its way"
        : order.refused ? `not paid after a no, another decision is missing${until}, then it is paid by itself` : TO_DECIDE + until;
      case "changes": return "changes asked for";
      case "turned_down": return "turned down";
      case "disputed": return "turned down, the worker disputes it";
      default: return order.state;
    }
  }

  data(order: Order): Record<string, unknown> {
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      order: order.id, kind: order.wish.kind, state: order.state, price: amountText(order.wish.price), ...placeOf(order),
      ...(order.due && !ENDED.has(order.state) && { deliver_by: iso(order.due) }),
      ...(order.payBy && { [isContest(order) ? "choose_until" : "paid_by_itself_at"]: iso(order.payBy) }),
      ...(order.final && order.state === "delivered" && { no_more_changes: true }),
      ...(order.ruleBy && { decided_by: iso(order.ruleBy) }),
      ...(order.cost !== undefined && { network_cost: amountText(sol(order.cost)) }), ...(order.rated && { stars: order.rated }),
    };
  }

  #answer(order: Order, notes: string[]): ToolAnswer {
    const data = { ...this.data(order), ...(notes.length > 0 && { notes }) };
    const ask = order.state === "asked" ? this.ctx.asks.find(order.wish.kind, order.id) : null;
    if (ask) return asked(ask, `${quoted(order.wish.title)} for ${amountText(order.wish.price)} needs a yes.${order.why ? ` ${order.why}` : ""}`, data);
    if (order.state === "failed") return refused(new BotFailure("failed", this.say(order)), data);
    if (order.state === "declined") return refused(new BotFailure("declined", this.say(order)), data);
    return { ok: true, text: this.say(order), data };
  }

  /** The deliveries of a contest by their numbers, all of them short or one of them with its files. */
  async #entries(order: Order, job: JobView, part?: number): Promise<ToolAnswer> {
    const all = deliveriesOf(order, job), shown = part === undefined ? all : all.filter(({ number }) => number === part), most = Math.floor(PART / Math.max(1, shown.length));
    if (part !== undefined && !shown.length) throw new BotFailure("bad_input", `${quoted(order.wish.title)} has no delivery ${part}. Read it without part.`, "now");
    const deliveries = await Promise.all(shown.map(async entry => {
      const its = { delivery: entry.number, state: ENTRY_STATE[entry.status], worker: entry.recipient };
      if (!waits(entry) && part === undefined) return { ...its, ...others({ text: entry.text ?? "" }, { text: 500 }) };
      try {
        const { text, files } = await this.delivery(order, job, entry.id), whole = plain(text, 300_000), folder = `${order.id}-${entry.number}`, saved = await this.#files(order, job, files, folder);
        const words = others({ text: whole }, { text: most }), file = words.cut ? this.#keep(folder, "whole-text.txt", whole) : null;
        return { ...its, ...(saved.length && { run_code: runDelivery(this.ctx.paths.home, folder), files: saved }), ...(file && { whole_text: file }), ...words };
      } catch (error) { return { ...its, unreadable: failure(error).message }; }
    }));
    return { ok: true, text: `${this.say(order)}${order.there && order.payBy! > this.ctx.now() ? " Show the person each of them with its number. When they name one, call market_buy with action pay and part, its number. Never choose for them." : ""}${deliveries.some(row => "whole_text" in row) ? " A text that is cut here is whole in its file." : ""}${deliveries.some(row => "files" in row) ? ` ${RUN_ONLY_THERE}` : ""}`,
      data: { ...this.data(order), ...(deliveries.length && { deliveries }) } };
  }

  /** Whoever reads an order hears its news here, and not once more beside it. */
  async read(id: string, piece: number | undefined, call: ToolCall): Promise<ToolAnswer> {
    const answer = await this.#whole(id, piece), order = this.order(id), unheard = answer.ok ? this.#along(order, call) : null;
    return answer.ok && unheard !== null && order.state !== "delivered" ? { ...answer, text: unheard } : answer;
  }

  async #whole(id: string, piece?: number): Promise<ToolAnswer> {
    const { order, job: now } = await this.lookAt(id), part = piece ?? 1;
    if (!order.tries.at(-1)?.job || order.state === "asked") return this.#answer(order, []);
    const job = now ?? await this.job(order);
    if (isContest(order)) return this.#entries(order, job, piece);
    const data: Record<string, unknown> = this.data(order);
    if (!["delivered", "turned_down", "disputed", "paid"].includes(order.state)) return { ok: true, text: this.say(order), data };
    try {
      const result = await this.delivery(order, job);
      const whole = inParts(plain(result.text, 300_000)), parts = whole.length, shown = Math.min(Math.max(1, Math.trunc(part)), parts);
      const words = others({ text: whole[shown - 1]! }, { text: PART });
      data.delivery = { ...words, part: shown, parts };
      const files = await this.#files(order, job, result.files);
      const rule = files.length > 0 ? ` ${RUN_ONLY_THERE}` : "";
      if (files.length > 0) Object.assign(data, { files, run_code: runDelivery(this.ctx.paths.home, order.id) });
      if (order.payBy) await this.turn(order.id, async open => {
        if (open.payBy !== order.payBy || shown !== (open.readTo ?? 0) + 1 || words.cut) return;
        open.readTo = shown;
        // Read is what was fetched from the first part to the last. The last one alone is not.
        if (shown === parts) open.readFor = open.payBy;
        this.book.save(open);
      });
      const seen: ToolAnswer = { ok: true, text: `${this.say(order)}${parts > 1 ? ` This is part ${shown} of ${parts}.${inChat() && shown < parts ? ` Read on before you tell the person of it: the same call with part ${shown + 1}. The question what it costs comes with the last part.` : ""}` : ""}${rule}`, data };
      const ask = shown === parts ? await this.#asksToPay(order).catch(() => null) : null;
      // Another delivery came, or somebody decided, while this one was read. Whoever asks is shown what is there now.
      if (this.order(order.id).payBy !== order.payBy) return this.#whole(order.id, part);
      return ask ? { ...asked(ask, `${named(order)} was delivered. ${this.payLine(order)}${rule}`, data), unasked: seen } : seen;
    } catch (error) {
      const failed = failure(error);
      return { ok: true, text: `${this.say(order)} ${failed.message}`, data: { ...data, unreadable: failed.message } };
    }
  }

  /**
   * In the chat a whole delivery comes together with its price, so that the person decides once: one question, and their
   * answer to it is the decision. Null where nothing is to be paid, where they asked for something else already, or where
   * the delivery that was `read` is not the one that would be paid.
   */
  async #asksToPay(read: Order): Promise<Ask | null> {
    if (!inChat()) return null;
    const { state, limits } = await this.ctx.limits();
    if (state === "on" && limits?.buy?.payAlone) return null;
    const order = this.order(read.id), waits = this.#waitsFor(order);
    if (order.state !== "delivered" || order.over || order.short || !order.payBy || order.payBy !== read.payBy || (waits && (waits.kind !== "pay" || waits.state !== "open"))) return null;
    return this.openReview(order, "pay", "");
  }

  async #looking(): Promise<boolean> {
    return (await this.ctx.reader.call("overview", { localOnly: true }).catch(() => null))?.restoredOrders?.state === "looking";
  }

  async list(call: ToolCall): Promise<ToolAnswer> {
    await this.follow(true).catch(error => this.ctx.log(`orders: ${error instanceof Error ? error.message : "look failed"}`));
    const all = this.book.all();
    const open = all.filter(order => !ENDED.has(order.state));
    const shown = [...open, ...all.filter(order => ENDED.has(order.state)).slice(0, 5)].slice(0, 25);
    // After a restore the wallet looks on the marketplace for orders the backup did not know. Until then nobody knows that there are none.
    const looking = await this.#looking();
    // What nobody heard yet of one of them is its line here, and does not stand beside it once more.
    const line = (order: Order) => this.#along(order, call) ?? (open.length === 1 ? this.say(order) : this.#tell(order));
    const text = looking && open.length === 0 ? STILL_LOOKING : all.length === 0 ? "There are no orders yet." : open.length === 0 ? "No order is open."
      : [`${open.length === 1 ? "1 order is" : `${open.length} orders are`} open.`, ...open.slice(0, 3).map(line),
          open.length > 3 ? "The others are in data." : "", looking ? STILL_LOOKING : "", open.some(order => order.state === "asked") ? howToAnswer() : ""].filter(Boolean).join(" ");
    return { ok: true, text, data: { about: OTHERS_WORDS, orders: shown.map(order => ({ ...this.data(order), title: plain(order.wish.title, 120) })) } };
  }
}
