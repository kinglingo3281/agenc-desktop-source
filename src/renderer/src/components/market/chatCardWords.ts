/**
 * The words of a Market card drawn inside a chat (product decision, 2026-11-25): what is
 * offered or bought, its price, its delivery time in words and one total
 * first, then at most four plain lines, and everything else behind Details.
 * Every dollar amount is in cents; SOL is named only in Details.
 *
 * Display only: the card still answers with the same quote id and checks.
 */

import type { ApprovalView, EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";
import { formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { hasNamedFiles } from "./MissingDeliveryFiles.js";
import { approvalPayerName, usdcSellerFigures, type MarketOfferAsk } from "../../../../shared/market.js";
import { durationWords, whenWords } from "./plainWords.js";
import { centsAddingUp, evenedTexts } from "./centsAddUp.js";
import { approvalSplit, contestRegistration, type SplitLine } from "./approvalSplit.js";
import { marketDollars } from "../../market.js";
import { exactSol } from "./DollarsFirst.js";

/** At most this many plain lines under the total. */
export const MOST_SHORT_LINES = 4;

export const POST_LIMIT_WORDS = "This job is over the agent's spend limit. Approve this job once or decline it.";

/** A money figure in US cents, from the wallet's cents or its exact dollar string; null when it has none. */
export function centsOf(money: Money | null | undefined): number | null {
  if (money === null || money === undefined) return null;
  if (money.quotedUsd !== undefined) {
    const dollars = Number(money.quotedUsd);
    if (Number.isFinite(dollars)) return dollars * 100;
  }
  return typeof money.usdCents === "number" && Number.isFinite(money.usdCents) ? money.usdCents : null;
}

/** "$3.11", "$0.25", "less than $0.01", "$0.00": never a long decimal. */
export function centsText(cents: number): string {
  return formatUsd(Math.round(cents * 1000) / 1000);
}

/** A money figure in cents, or null. */
export function moneyText(money: Money | null | undefined): string | null {
  if (money?.mint) return exactSol(money);
  const cents = centsOf(money);
  return cents === null ? null : centsText(cents);
}

/** For Details: "$0.67 (0.01 SOL)", dollars in cents with SOL beside them. */
export function detailMoneyText(money: Money): string {
  if (money.mint) return exactSol(money);
  const dollars = moneyText(money);
  const sol = exactSol(money);
  return dollars === null ? sol : `${dollars} (${sol})`;
}

function sum(amounts: readonly (Money | undefined)[]): Money {
  let lamports = 0n;
  let cents: number | null = 0;
  for (const amount of amounts) {
    if (amount === undefined) continue;
    try { lamports += BigInt(amount.lamports); } catch { /* a figure that is not one adds nothing */ }
    const part = centsOf(amount);
    cents = cents === null || part === null ? null : cents + part;
  }
  return { lamports: lamports.toString(), usdCents: cents };
}

function nonZero(money: Money | undefined): money is Money {
  if (money === undefined) return false;
  try { return BigInt(money.lamports) > 0n; } catch { return false; }
}

export interface ShortLine {
  readonly label: string;
  readonly amount: string;
  /** A part of the line above it, set in under it as on Market's card (w11 3). */
  readonly part?: boolean;
}

export interface DetailRow {
  readonly label: string;
  readonly value: string;
}

export interface ShortCard {
  /** "Price per hire", "Price", "Reward". */
  readonly priceLabel: string;
  readonly price: string | null;
  /** "30 minutes", or null when the card names no delivery time. */
  readonly delivery: string | null;
  /** "Moves $3.11 from your main balance", or the one total paid from elsewhere. */
  readonly total: string | null;
  readonly lines: readonly ShortLine[];
  readonly details: readonly DetailRow[];
}

function line(label: string, money: Money | undefined): ShortLine | null {
  if (!nonZero(money)) return null;
  const amount = moneyText(money);
  return amount === null ? null : { label, amount };
}

/** The line set in under the one above it, as Market's card sets the first time's record under the rent. */
function asPart(entry: ShortLine | null): ShortLine | null {
  return entry === null ? null : { ...entry, part: true };
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

/** The detail rows of a funding quote: every figure, in cents with SOL beside it. */
export function quoteDetailRows(quote: EarnFundingQuote): DetailRow[] {
  const seller = quote.sellerFunding;
  const rows: [string, Money | undefined][] = seller ? [
    ["Agent balance now", quote.agentBalance],
    ["Can be taken back now, after the transfer fee", seller.reclaimNow],
    ["Stake already held", seller.alreadyStaked],
    ["Stake held until you retire it", seller.lockedStake],
    ["Claim deposits at risk while working", seller.claimDeposits],
    ["USDC needed for claim deposits", seller.usdcDeposits],
    ["USDC with the agent", seller.usdcAvailable],
    ["USDC moved to the agent for claim deposits", seller.usdcFromMain],
    ["USDC missing in your main balance", seller.usdcShortfall],
    ["Claim and submission rent, returned", seller.refundableClaimRent],
    ["Registration rent, returned on retirement", seller.registrationRent],
    ["Listing rent, not returned", seller.listingRent],
    ["Rent held in the agent's USDC account", seller.usdcAccountRent],
    ["Safety check rent, not returned", seller.moderationRent],
    ["First claim record rent", seller.firstClaimRecordRent],
    ["Setup network fees", seller.setupFees],
    ["Reserved for fees and jobs", seller.feeReserve],
  ] : [
    ["Registration and deposit", quote.registration],
    ["Listing costs", quote.listings],
    ["Safety checks", quote.checks],
    ["Reserve for jobs", quote.workingReserve],
    ["Already with the agent", quote.agentBalance],
  ];
  rows.push(
    ["Network reserve", quote.networkReserve],
    ["Moved to the agent", quote.fromMain],
    ["Transfer fee", quote.transferFee],
    ["Total from your main balance", quote.totalFromMain],
    ["Daily allowance left", quote.dailyRemaining],
  );
  const out: DetailRow[] = rows.filter((row): row is [string, Money] => row[1] !== undefined)
    .map(([label, amount]) => ({ label, value: detailMoneyText(amount) }));
  if (quote.capacity) out.push({ label: "Hires at once", value: `${quote.capacity.proposed} (${quote.capacity.open} open now)` });
  return out;
}

/**
 * A seller's funding in at most four lines, which add up to the total from
 * the main balance when they make it up (`centsAddingUp`). The wallet moves
 * only what the agent does not hold yet, so the money the agent already has
 * is its own line, taken off (real test 5: "Moves $2.39" over $1.00 and
 * $3.28). What can be taken back is not part of that sum: it is in Details.
 */
export function sellerLines(quote: EarnFundingQuote): ShortLine[] {
  const seller = quote.sellerFunding;
  if (!seller) return [];
  const stake = seller.lockedStake;
  const kept = sum([seller.registrationRent, seller.listingRent, seller.moderationRent, seller.firstClaimRecordRent, seller.setupFees, quote.transferFee]);
  const reserved = sum([seller.claimDeposits, seller.refundableClaimRent, seller.feeReserve, quote.networkReserve]);
  const parts: [string, Money | undefined][] = [
    ["Stake held until you retire it", stake],
    ["Kept as rent and fees", kept],
    ["USDC account rent", seller.usdcAccountRent],
    ["Reserved for running jobs", reserved],
  ];
  const shown = parts.filter(([, money]) => nonZero(money));
  const needCents = centsOf(sum(shown.map(([, money]) => money)));
  const totalCents = centsOf(quote.totalFromMain);
  const heldCents = needCents === null || totalCents === null ? 0 : Math.round(needCents - totalCents);
  if (heldCents >= 1 && totalCents !== null) {
    const even = centsAddingUp(totalCents + heldCents, shown.map(([, money]) => centsOf(money) ?? 0));
    const held: ShortLine = { label: "Already with the agent", amount: `−${centsText(heldCents)}` };
    if (even !== null) return [...shown.map(([label], i) => ({ label, amount: centsText(even[i]!) })), held];
    return [...shown.map(([label, money]) => line(label, money)).filter(present), held];
  }
  const even = evenedTexts(quote.totalFromMain, shown.map(([, money]) => money), centsOf, centsText);
  return shown.map(([label, money], i) => (even ? { label, amount: even[i]! } : line(label, money))).filter(present);
}

/** The short card for a change to a service (`MarketOfferAsk`). */
export function shortOfferCard(ask: MarketOfferAsk): ShortCard {
  const quote = ask.quote;
  const priceMoney = quote?.sellerFunding?.price ?? quote?.offerPrice ?? null;
  const price = priceMoney !== null ? moneyText(priceMoney) : ask.priceCents !== null ? centsText(ask.priceCents) : null;
  const deliverySecs = quote?.sellerTerms?.deliverySecs ?? ask.deliverySecs;
  const delivery = typeof deliverySecs === "number" && deliverySecs > 0 ? durationWords(deliverySecs) : null;
  const totalMoney = quote?.totalFromMain;
  const totalCents = totalMoney !== undefined ? centsOf(totalMoney) : ask.funding?.fromMainCents ?? null;
  const tokenSetup = quote && usdcSellerFigures(quote);
  const total = tokenSetup ? `Moves ${tokenSetup.moves} from your main balance` : totalCents === null ? (ask.charged && ask.cost !== null ? `Costs ${centsText(ask.cost)}, not returned` : null)
    : totalCents > 0 ? `Moves ${centsText(totalCents)} from your main balance` : "Moves nothing from your main balance";
  const seller = quote?.sellerFunding;
  const lines: ShortLine[] = tokenSetup ? tokenSetup.lines : seller && quote ? sellerLines(quote) : quote ? [
    line("Fees, not returned", sum([quote.listings, quote.checks, quote.transferFee])),
    line("Kept for taking jobs", sum([quote.registration, quote.workingReserve, quote.networkReserve])),
  ].filter(present) : ask.funding ? [
    ask.funding.feesCents !== null && ask.funding.feesCents > 0 ? { label: "Fees, not returned", amount: centsText(ask.funding.feesCents) } : null,
    ask.funding.keptCents !== null && ask.funding.keptCents > 0 ? { label: "Kept for taking jobs", amount: centsText(ask.funding.keptCents) } : null,
  ].filter(present) : [];
  const details: DetailRow[] = [];
  if (priceMoney !== null) details.push({ label: "Price per hire", value: detailMoneyText(priceMoney) });
  const terms = quote?.sellerTerms;
  if (terms?.category) details.push({ label: "Category", value: terms.category });
  if (terms?.tags?.length) details.push({ label: "Tags", value: terms.tags.join(", ") });
  if (terms?.inputs?.length) details.push({ label: "Buyer sends", value: terms.inputs.join(", ") });
  if (terms?.outputs?.length) details.push({ label: "Seller delivers", value: terms.outputs.join(", ") });
  if (quote?.proceeds?.sellerNet) details.push({ label: "Seller keeps per hire after fees, estimated", value: detailMoneyText(quote.proceeds.sellerNet) });
  if (quote?.proceeds?.marketFee) details.push({ label: "Marketplace fee per hire, estimated", value: detailMoneyText(quote.proceeds.marketFee) });
  if (quote) details.push(...quoteDetailRows(quote));
  return { priceLabel: "Price per hire", price, delivery, total, lines: lines.slice(0, MOST_SHORT_LINES), details };
}

/** Required-file checks apply in the wallet. Timeout payouts also exist on-chain. */
export function requiredFileSettlementNote(approval: Pick<ApprovalView, "acceptance" | "terms">): string | null {
  const named = hasNamedFiles(approval.acceptance);
  if (approval.terms?.admission?.privateInputs) {
    return "Check your private delivery before the review window closes." +
      (named ? " Payment can still go through if required files are missing." : "");
  }
  if (!named) return null;
  if (approval.terms?.contest) {
    return "Review entries before winner selection closes. Contest shares can still be collected if required files are missing.";
  }
  return "Market may pay a network fee to ask for changes. Payment can still go through after the review window if required files are missing.";
}

/** Below this the time to look at a delivery stands on the card itself. The wallet asks for every such order of an agent. */
const BRIEF_REVIEW_SECS = 3_600;

/** Said on the card when there is hardly time to look at the delivery before the provider is paid. */
export function briefReviewNote({ terms }: Pick<ApprovalView, "terms">): string | null {
  return !terms || terms.contest || !(terms.reviewWindowSecs < BRIEF_REVIEW_SECS) ? null
    : `You have ${durationWords(terms.reviewWindowSecs)} to look at the delivery. After that the provider is paid automatically.`;
}

/** Why a hire inside the agent's own limit asks all the same: nobody named a price for it. */
export function unpricedNote({ unpriced, agentName }: Pick<ApprovalView, "unpriced" | "agentName">): string | null {
  return unpriced ? `${agentName}'s limit covers this hire. It asks because it named no price.` : null;
}

/** The short card for a hire or a request waiting for a yes (`ApprovalView`). */
export function shortApprovalCard(given: ApprovalView, movesNow?: Money): ShortCard {
  // The buyer's first cancellation or turn-down record is set aside, and paid only on a cancel or a
  // turn-down (rt6 tester A bug 3: "Moves $1.91" over a $1.73 debit). It is its own line, out of the
  // total and the fees, as Market's own approval card names it.
  const ifNeeded = nonZero(given.cancellationRent) ? given.cancellationRent : undefined;
  const approval = ifNeeded === undefined ? given : withoutIfNeeded(given, ifNeeded);
  const request = approval.service === null;
  const price = moneyText(approval.price);
  const deliverySecs = approval.service?.deliverySecs ?? null;
  // A posted request has no service's delivery time: its card names the deadline the person asked for
  // (QA 0.1.21: "Due in 2 days" was only in the agent's words, never on the card it approved).
  const deadline = request && typeof approval.terms?.deadline === "number" && approval.terms.deadline > 0
    ? `by ${whenWords(approval.terms.deadline * 1000)}` : null;
  const delivery = typeof deliverySecs === "number" && deliverySecs > 0 ? durationWords(deliverySecs) : deadline;
  const totalMoney = movesNow ?? approval.total ?? (approval.price.mint ? approval.deposits : sum([approval.price, approval.deposits]));
  const totalText = marketDollars(totalMoney);
  const fromMain = nonZero(approval.fromMain);
  const from = approvalPayerName(given);
  const payment = approval.price.mint
    ? { label: from ? `From ${from}` : "Total", value: `${price} + ${exactSol(totalMoney)}` }
    : { label: "From your main balance", value: detailMoneyText(approval.fromMain) };
  const total = approval.price.mint ? payment.value + (from ? ` from ${from}` : "") : totalText === null ? null
    : fromMain ? `Moves ${totalText} from your main balance`
    : `${totalText} from ${approval.agentName}'s own money`;
  const returned = approval.refundableDeposit ?? (() => {
    const deposits = centsOf(approval.deposits);
    const fees = centsOf(approval.fees);
    let lamports = 0n;
    try { lamports = BigInt(approval.deposits.lamports) - BigInt(approval.fees.lamports); } catch { /* none */ }
    return { lamports: (lamports > 0n ? lamports : 0n).toString(), usdCents: deposits === null || fees === null ? null : Math.max(0, deposits - fees) };
  })();
  const review = approval.terms?.contest
    ? { label: "Contest shares can be collected from", value: whenWords(approval.terms.contest.releaseAt * 1000) }
    : approval.terms?.reviewWindowSecs === undefined ? undefined
      : { label: "Paid automatically if left unreviewed for", value: durationWords(approval.terms.reviewWindowSecs) };
  const split = approvalSplit(approval);
  if (split !== null) return splitApprovalCard({ ...approval, total: totalMoney }, split, { request, price, delivery, total, payment, ifNeeded, review });
  const lines: ShortLine[] = [
    line("Returns after cleanup", returned),
    line("Fees, not returned", approval.fees),
    approval.marketFee ? line(`Of the ${request ? "reward" : "price"}, up to ${approval.marketFee.bps / 100}% to the marketplace`, approval.marketFee.amount) : null,
    line(IF_NEEDED_LABEL, ifNeeded),
  ].filter(present);
  // The price and the lines under it add up to the total (real test 4 read 0.10 + 1.19 + 0.45 under $1.73).
  // The fee keeps its own rounding, as Market and the wallet history show it; what comes back takes the cent left over.
  const shownLines = [...lines.filter((entry) => entry.label === "Fees, not returned"), ...lines.filter((entry) => entry.label === "Returns after cleanup")];
  const even = !approval.price.mint && shownLines.length > 0 ? evenedTexts(totalMoney,
    [approval.price, ...shownLines.map((entry) => entry.label === "Fees, not returned" ? approval.fees : returned)], centsOf, centsText) : null;
  // Details say the same cents as the lines above them (rt5 A 4: "Fees, not returned $0.44" over "$0.45").
  const shownText = (money: Money, label: string): string => {
    const at = shownLines.findIndex((entry) => entry.label === label);
    return even !== null && at >= 0 ? `${even[at + 1]!} (${exactSol(money)})` : detailMoneyText(money);
  };
  const depositsText = (() => {
    const back = shownLines.findIndex((entry) => entry.label === "Returns after cleanup");
    const fee = shownLines.findIndex((entry) => entry.label === "Fees, not returned");
    if (even === null || back < 0 || fee < 0) return detailMoneyText(approval.deposits);
    const cents = Math.round(Number(even[back + 1]!.replace(/[^0-9.]/g, "")) * 100) + Math.round(Number(even[fee + 1]!.replace(/[^0-9.]/g, "")) * 100);
    return `${centsText(cents)} (${exactSol(approval.deposits)})`;
  })();
  const details: DetailRow[] = [
    { label: request ? "Reward" : "Price", value: detailMoneyText(approval.price) },
    { label: "Deposits and fees", value: depositsText },
    { label: "Of that, not returned", value: shownText(approval.fees, "Fees, not returned") },
    { label: approval.price.mint ? "SOL needed now" : "Together", value: detailMoneyText(totalMoney) },
    payment,
    ...(ifNeeded !== undefined ? [{ label: IF_NEEDED_LABEL, value: detailMoneyText(ifNeeded) }] : []),
    ...(review ? [review] : []),
  ];
  const evened = even === null ? lines : lines.map((entry) => {
    const at = shownLines.indexOf(entry);
    return at < 0 ? entry : { label: entry.label, amount: even[at + 1]! };
  });
  return { priceLabel: request ? "Reward" : "Price", price: even?.[0] ?? price, delivery, total, lines: evened.slice(0, MOST_SHORT_LINES), details };
}

/**
 * The chat card with the lines Market's own approval card shows, each the wallet's figure rounded
 * the same way (`approvalSplit`): the deposit that comes back, the rent kept, the first time's
 * marketplace record under it, then the share of the price and the record paid only if needed.
 */
function splitApprovalCard(approval: ApprovalView, split: readonly SplitLine[], at: {
  request: boolean; price: string | null; delivery: string | null; total: string | null; payment: DetailRow; ifNeeded: Money | undefined; review: DetailRow | undefined;
}): ShortCard {
  const byKey = (key: SplitLine["key"]) => split.find((entry) => entry.key === key);
  // A request pays a reward, a hire a price (w11 5: a request card said "Of the price").
  const share = approval.marketFee ? line(`Of the ${at.request ? "reward" : "price"}, up to ${approval.marketFee.bps / 100}% to the marketplace`, approval.marketFee.amount) : null;
  const network = byKey("network");
  const networkCents = network ? centsOf(network.amount) : null;
  // A first contest also registers its poster, as Market's own card says (QA 0.1.21: "Moves $3.98" over lines
  // that came to $2.50). Those lines are part of the total, so they are never cut to keep the card short.
  const registration = contestRegistration(approval).map((entry) => line(entry.label, entry.amount)).filter(present);
  const chosen: (ShortLine | null)[] = [
    byKey("deposit") ? line(byKey("deposit")!.label, byKey("deposit")!.amount) : null,
    byKey("rent") ? line(byKey("rent")!.label, byKey("rent")!.amount) : null,
    byKey("first") ? asPart(line(byKey("first")!.label, byKey("first")!.amount)) : null,
    ...registration,
    network && networkCents !== null && networkCents >= 1 ? line(network.label, network.amount) : null,
    share,
    line(IF_NEEDED_LABEL, at.ifNeeded),
  ];
  let lines = chosen.filter(present);
  // Lines that make up the total are never cut, however many the registration adds.
  const most = MOST_SHORT_LINES + registration.length;
  // At most four lines: the record paid only if needed stays; the share and small fees go to Details first.
  for (const drop of [share?.label, network?.label]) {
    if (lines.length <= MOST_SHORT_LINES || drop === undefined) break;
    lines = lines.filter((entry) => entry.label !== drop);
  }
  const details: DetailRow[] = [
    { label: at.request ? "Reward" : "Price", value: detailMoneyText(approval.price) },
    ...(approval.marketFee ? [{ label: `Marketplace share, up to ${approval.marketFee.bps / 100}% of the ${at.request ? "reward" : "price"}`, value: detailMoneyText(approval.marketFee.amount) }] : []),
    ...split.map((entry) => ({ label: entry.label, value: detailMoneyText(entry.amount) })),
    ...contestRegistration(approval).map((entry) => ({ label: entry.label, value: detailMoneyText(entry.amount) })),
    ...(approval.total ? [{ label: approval.price.mint ? "SOL needed now" : "Together", value: detailMoneyText(approval.total) }] : []),
    at.payment,
    ...(at.ifNeeded !== undefined ? [{ label: IF_NEEDED_LABEL, value: detailMoneyText(at.ifNeeded) }] : []),
    ...(at.review ? [at.review] : []),
  ];
  return { priceLabel: at.request ? "Reward" : "Price", price: at.price, delivery: at.delivery, total: at.total, lines: lines.slice(0, most), details };
}

/** The line for the buyer's first cancellation or turn-down record: set aside, not moved. */
export const IF_NEEDED_LABEL = "Only if you cancel or turn it down, the first time";

function minus(money: Money, part: Money): Money {
  let lamports = 0n;
  try { lamports = BigInt(money.lamports) - BigInt(part.lamports); } catch { return money; }
  const whole = centsOf(money);
  const piece = centsOf(part);
  const cents = whole === null || piece === null ? null : Math.max(0, whole - piece);
  return { lamports: (lamports > 0n ? lamports : 0n).toString(), usdCents: cents };
}

/**
 * The approval as what really moves: the first cancellation or turn-down
 * record out of the total, what comes from the main balance, the deposits
 * and the fees. What comes back is unchanged, since it never held it.
 */
function withoutIfNeeded(approval: ApprovalView, ifNeeded: Money): ApprovalView {
  const fromMain = !approval.fromMain?.mint && nonZero(approval.fromMain) ? minus(approval.fromMain, ifNeeded) : approval.fromMain;
  return {
    ...approval,
    deposits: minus(approval.deposits, ifNeeded),
    fees: minus(approval.fees, ifNeeded),
    fromMain,
    ...(approval.total !== undefined && { total: minus(approval.total, ifNeeded) }),
  };
}

/** The steps a yes to a service change goes through, as the card says them before they happen. */
export function plannedSteps(ask: MarketOfferAsk): string[] {
  const steps = ["Checking the figures and the service"];
  if (ask.roomSetup) {
    steps.push(ask.roomSetup.downloadBytes > 0 ? "Downloading the job room" : "Checking the job room");
    if (ask.roomSetup.switchOn) steps.push("Turning on Take jobs");
  }
  if (ask.enableEarns) steps.push(`Turning on Earns for ${ask.agentName}`);
  const publish = ask.kind === "new" || ask.kind === "back";
  steps.push(publish ? "Publishing the service" : ask.kind === "pause" ? "Taking it off offer" : ask.kind === "retire" ? "Retiring it" : "Saving the change");
  return steps;
}

/** What the card says once a yes went through. */
export function doneWords(ask: MarketOfferAsk): string {
  switch (ask.kind) {
    case "new":
    case "back":
      return `Live. ${ask.name} is on offer.`;
    case "pause":
      return `${ask.name} is off offer.`;
    case "retire":
      return `${ask.name} is retired.`;
    default:
      return `Saved. ${ask.name} has the new terms.`;
  }
}

/** A step that runs longer than this says so. */
export const SLOW_STEP_MS = 45_000;

/** "4 seconds", "2 minutes": how long a step has run. */
export function elapsedWords(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs} ${secs === 1 ? "second" : "seconds"}`;
  const mins = Math.floor(secs / 60);
  return `${mins} ${mins === 1 ? "minute" : "minutes"}`;
}

/**
 * Which cards belong to which chat. `chats` maps a card id to the chat that
 * asked for it; a service change also names its chat itself.
 */
export function chatOfCard(id: string, chats: Readonly<Record<string, string>>, ask?: MarketOfferAsk): string | undefined {
  return ask?.chatSessionId ?? chats[id];
}

/** The one line the floating notice says for a card whose chat is not on screen. */
export function chatNoticeWords(input: { readonly agentName: string; readonly what: string; readonly chatTitle: string | undefined }): string {
  return `${input.agentName} ${input.what}${input.chatTitle ? ` in ${input.chatTitle}` : ""}.`;
}

