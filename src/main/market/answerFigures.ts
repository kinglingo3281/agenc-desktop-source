/**
 * The figures a Market card shows, said in the tool answer that raised it, so
 * an agent can repeat them (rt7: Claude Code said "I didn't get those amounts
 * back" after market_work setup; rt10: the AgenC agent said "plus ~$0.13
 * network fee" where $1.86 moved and network fees were under $0.01; rt8-b:
 * Claude Code said fees were "about $0.13" against the card's $0.27).
 *
 * Words only, from the wallet's own figures in cents: nothing here decides,
 * sends or checks anything, and no SOL is named.
 */
import { approvalPayerName, receiptAmount, usdcMissingNote, usdcSellerFigures } from "../../shared/market.js";
import type { ApprovalView, EarnFundingQuote, Money } from "../../vendor/agenc-wallet/types.js";
import { formatUsd, exactAmount } from "../../vendor/agenc-wallet/format.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";

export interface FigureLine {
  readonly label: string;
  readonly amount: string;
  /** A part of the line above it, set in under it on the card (not added to what moves). */
  readonly part?: true;
}

export interface CardFigures {
  /** "$3.38". */
  readonly moves: string;
  /** "your main balance", "My assistant's own money": the card's words, as the agent says them to the person. */
  readonly from: string;
  /** Exactly the card's open lines, in its order, with its labels and cents: nothing it keeps behind Details. */
  readonly lines: readonly FigureLine[];
  /** One sentence the agent can repeat as it is. */
  readonly words: string;
}

/** The card's own words for the first time's record (approvalSplit.ts). */
export const FIRST_RECORD_LABEL = "First time only: your marketplace record";

/** Why a first job's rent is more than the next one's. */
export const FIRST_RECORD_WORDS = "The marketplace record is paid on the first job only, so the next job's rent is lower.";

/**
 * Said with every figure set (rt14-b bug 1: Codex left out the first time's
 * record and the 5% share, and named network fees the card keeps behind
 * Details): every open line of the card, as it is, and no other figure.
 */
export const REPEAT_FIGURES =
  "Tell the user every one of these lines, each with its label and amount as they are, and no other figure: never a fee the card does not show, and never estimate a fee of your own.";

/** Market's answers to the person are plain sentences (rt14-c: DeepSeek's answers kept long dashes). */
export const PLAIN_SENTENCES =
  "Write to the user in short plain sentences, without long dashes, as Market's own words are.";

/**
 * What an agent says while a card waits must still be true after the person
 * answers it (rt13-a bug 2, rt14-a bug 2, rt14-b, rt14-c bug 1: a Core chat's
 * call returns before the person answers, and no turn of the agent's runs
 * when they do, so "waits for your answer" and "I'll check once you answer"
 * stood under the card's "Live" and "Job taken").
 */
export const WHILE_A_CARD_WAITS =
  "Say what you asked for and give its figures. Direct the user to Waiting for you in Market. If the card also appears in chat, they can answer it there. Keep your words true after either answer. Never call the card or what it asks for waiting, pending, not live or not posted yet. Never promise to check, list or follow up once they answer. No turn of yours runs when they do. Never say that nothing has been sent, that something is not on offer or not set up yet, or anything else their answer will make false. " + PLAIN_SENTENCES;

/**
 * The person's words, not the tool's (rt13-a bug 4, rt12-a): the tool texts
 * say "the user's main balance" and agents repeated it; answers repeated job
 * ids; an agent's own fee split disagreed with the card's lines.
 */
export const PERSON_WORDS =
  'To the user, say "your main balance". Use names and keep the currency on each card. Job ids are for your own tool calls. Every figure you tell the user is one of the card\'s own lines or totals from a tool result. Never split or add up fees of your own.';


export function centsOf(money: Money | null | undefined): number | null {
  if (money === null || money === undefined) return null;
  if (money.quotedUsd !== undefined) {
    const dollars = Number(money.quotedUsd);
    if (Number.isFinite(dollars)) return dollars * 100;
  }
  return typeof money.usdCents === "number" && Number.isFinite(money.usdCents) ? money.usdCents : null;
}

export function centsText(cents: number): string {
  return formatUsd(Math.round(cents * 1000) / 1000);
}

function lamportsOf(money: Money | undefined): bigint {
  if (money === undefined) return 0n;
  try { return BigInt(money.lamports); } catch { return 0n; }
}

function nonZero(money: Money | undefined): money is Money {
  return lamportsOf(money) > 0n;
}

function sum(amounts: readonly (Money | undefined)[]): Money {
  let lamports = 0n;
  let cents: number | null = 0;
  for (const amount of amounts) {
    if (amount === undefined) continue;
    lamports += lamportsOf(amount);
    const part = centsOf(amount);
    cents = cents === null || part === null ? null : cents + part;
  }
  return { lamports: lamports.toString(), usdCents: cents };
}

function minus(money: Money, part: Money): Money {
  const lamports = lamportsOf(money) - lamportsOf(part);
  const whole = centsOf(money);
  const piece = centsOf(part);
  return { lamports: (lamports > 0n ? lamports : 0n).toString(), usdCents: whole === null || piece === null ? null : Math.max(0, whole - piece) };
}

/** Whole cents that add up to the rounded total, the last line taking what is left; null when they cannot (the cards' own rule). */
export function addingUp(totalCents: number, parts: readonly number[]): number[] | null {
  if (parts.length === 0 || !Number.isFinite(totalCents) || parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  const exact = parts.reduce((a, b) => a + b, 0);
  if (Math.abs(exact - totalCents) >= 0.5) return null;
  if (parts.some((part) => part > 0 && part < 1)) return null;
  const total = Math.round(totalCents);
  const out = parts.slice(0, -1).map((part) => Math.round(part));
  const last = total - out.reduce((a, b) => a + b, 0);
  if (last < 0 || (parts[parts.length - 1]! >= 1 && last < 1)) return null;
  out.push(last);
  return out;
}

export function said(lines: readonly FigureLine[]): string {
  return lines.map((line) => line.part ? `${line.label} ${line.amount}, included in the line above` : `${line.label} ${line.amount}`).join("; ");
}

/** A figure's line as the cards write it: its cents on its own, or none when it is zero or has no cents. */
function lineOf(label: string, money: Money | undefined): FigureLine | null {
  if (!nonZero(money)) return null;
  const cents = centsOf(money);
  return cents === null ? null : { label, amount: centsText(cents) };
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

/** The card's own sentence, from its open lines only. */
function cardWords(total: string, lines: readonly FigureLine[]): string {
  return `Its card says: ${total}${lines.length > 0 ? `. Its lines: ${said(lines)}` : ""}.`;
}

/** The most plain lines a chat card shows under its total (chatCardWords.ts MOST_SHORT_LINES). */
const MOST_SHORT_LINES = 4;

/**
 * A seller's funding lines, as the card's `sellerLines` gives them: the stake,
 * what is kept as rent and fees, what is reserved for running jobs, and what
 * the agent holds already, taken off.
 */
function sellerFundingLines(quote: EarnFundingQuote): FigureLine[] {
  const seller = quote.sellerFunding!;
  const totalCents = centsOf(quote.totalFromMain);
  const parts: [string, Money | undefined][] = [
    ["Stake held until you retire it", seller.lockedStake],
    ["Kept as rent and fees", sum([seller.registrationRent, seller.listingRent, seller.moderationRent, seller.firstClaimRecordRent, seller.setupFees, quote.transferFee])],
    ["USDC account rent", seller.usdcAccountRent],
    ["Reserved for running jobs", sum([seller.claimDeposits, seller.refundableClaimRent, seller.feeReserve, quote.networkReserve])],
  ];
  const shown = parts.filter((part): part is [string, Money] => nonZero(part[1]));
  const cents = shown.map(([, money]) => centsOf(money));
  const plain = (): FigureLine[] => shown.map(([label, money]) => lineOf(label, money)).filter(present);
  const need = cents.some((part) => part === null) ? null : (cents as number[]).reduce((a, b) => a + b, 0);
  const held = need === null || totalCents === null ? 0 : Math.round(need - totalCents);
  if (held >= 1 && totalCents !== null) {
    const even = addingUp(totalCents + held, shown.map(([, money]) => centsOf(money) ?? 0));
    return [...(even ? shown.map(([label], i) => ({ label, amount: centsText(even[i]!) })) : plain()), { label: "Already with the agent", amount: `−${centsText(held)}` }];
  }
  const even = totalCents === null || need === null ? null : addingUp(totalCents, cents as number[]);
  return even ? shown.map(([label], i) => ({ label, amount: centsText(even[i]!) })) : plain();
}

/**
 * A worker or seller setup's figures, the way its card shows them, and only
 * its open lines (rt14-b bug 1): "Moves $3.38 from your main balance" over a
 * seller's stake, what is kept as rent and fees, what is reserved for running
 * jobs and what the agent holds already, taken off (`sellerLines`); a
 * worker's over what moves to the agent and the transfer fee (the chat's
 * setup card).
 */
export function setupFigures(quote: EarnFundingQuote): CardFigures | null {
  const totalCents = centsOf(quote.totalFromMain);
  if (totalCents === null) return null;
  const lines = quote.sellerFunding ? sellerFundingLines(quote)
    : [lineOf("Moved to the agent", quote.fromMain), lineOf("Transfer fee", quote.transferFee)].filter(present);
  const moves = centsText(totalCents);
  const words = totalCents > 0 ? cardWords(`Moves ${moves} from your main balance`, lines) : "Its card says: Moves nothing from your main balance.";
  return { moves, from: "your main balance", lines, words };
}

/**
 * A service offer's figures, the way its card shows them (chatCardWords.ts
 * `shortOfferCard`): the price per hire, then the funding's open lines.
 */
export function offerFigures(quote: EarnFundingQuote): CardFigures | null {
  const tokenSetup = usdcSellerFigures(quote);
  if (tokenSetup) {
    const { moves, accountRent } = tokenSetup, missing = usdcMissingNote(quote);
    const price = quote.sellerFunding?.price ?? quote.offerPrice;
    const lines = [...(price ? [{ label: "Price per hire", amount: price.mint || price.usdCents == null ? receiptAmount(price) : formatUsd(price.usdCents) }] : []),
      ...tokenSetup.lines];
    const words = [`Moves ${moves} from your main balance`, ...lines.map(line => `${line.label} ${line.amount}`),
      ...(accountRent ? [`${accountRent.label} ${accountRent.amount}`] : [])].join(". ") + "." + (missing === null ? "" : " " + missing);
    return { moves, from: "your main balance", lines, words };
  }
  const figures = setupFigures(quote);
  if (figures === null) return null;
  const price = lineOf("Price per hire", quote.sellerFunding?.price ?? quote.offerPrice ?? undefined);
  const funding = quote.sellerFunding ? figures.lines : [
    lineOf("Fees, not returned", sum([quote.listings, quote.checks, quote.transferFee])),
    lineOf("Kept for taking jobs", sum([quote.registration, quote.workingReserve, quote.networkReserve])),
  ].filter(present);
  const lines = [...(price ? [price] : []), ...funding.slice(0, MOST_SHORT_LINES)];
  const total = centsOf(quote.totalFromMain)!;
  const words = cardWords(total > 0 ? `Moves ${figures.moves} from your main balance` : "Moves nothing from your main balance", lines);
  return { ...figures, lines, words };
}

/** The card's name for the buyer's first cancellation or turn-down record (chatCardWords.ts IF_NEEDED_LABEL). */
export const IF_NEEDED_LABEL = "Only if you cancel or turn it down, the first time";

/**
 * A hire's or a request's figures, exactly the open lines of its chat card
 * (chatCardWords.ts `shortApprovalCard`), with the card's labels and cents
 * (rt14-b bug 1): the price or reward, then the deposit that comes back, the
 * rent kept, the first time's record set in under it, network fees only when
 * a cent or more, the marketplace's share of the price, and the record paid
 * only if needed, at most four under the total. Nothing the card keeps behind
 * Details.
 */
/** The poster's contest registration, as Market's own approval card names it (parts.tsx), when the wallet charges it. */
export const CREATOR_RENT_LABEL = "Creator registration rent, kept";
export const CREATOR_STAKE_LABEL = "Creator stake, held until retirement";
export function contestRegistrationLines(approval: Pick<ApprovalView, "contestCosts">): Array<[string, Money]> {
  const costs = approval.contestCosts;
  if (!costs || !nonZero(costs.registrationRent)) return [];
  return [[CREATOR_RENT_LABEL, costs.registrationRent], [CREATOR_STAKE_LABEL, costs.registrationStake]];
}

export function approvalFigures(given: ApprovalView, main?: boolean): CardFigures | null {
  // A pending tool call can return just the approval id before the full quote.
  if (!given.price) return null;
  const ifNeeded = nonZero(given.cancellationRent) ? given.cancellationRent : undefined;
  const approval = ifNeeded === undefined ? given : withoutIfNeeded(given, ifNeeded);
  const request = approval.service === null;
  const priceLabel = request ? "Reward" : "Price";
  const totalMoney = approval.total ?? (approval.price.mint
    ? approval.deposits
    : sum([approval.price, approval.deposits]));
  if (approval.price.mint) {
    const from = approvalPayerName(given, main);
    if (from === null || !totalMoney || totalMoney.mint != null) return null;
    const price = receiptAmount(approval.price);
    const moves = price + " + " + exactAmount(totalMoney);
    const lines = [{label:priceLabel,amount:price},
      {label:"SOL costs and deposits",amount:exactAmount(totalMoney)},
      ...(approval.marketFee ? [{label:"Marketplace share of the price",amount:receiptAmount(approval.marketFee.amount)}] : [])];
    return { moves, from, lines, words: cardWords(`Moves ${moves} from ${from}`, lines) };
  }
  const fromMain = nonZero(approval.fromMain);
  const moving = fromMain ? approval.fromMain : totalMoney;
  const movesCents = centsOf(moving);
  const priceCents = centsOf(approval.price);
  if (movesCents === null || priceCents === null) return null;
  const share = approval.marketFee ? lineOf(`Of the ${request ? "reward" : "price"}, up to ${approval.marketFee.bps / 100}% to the marketplace`, approval.marketFee.amount) : null;
  let price = centsText(priceCents);
  let lines: FigureLine[];
  let mostLines = MOST_SHORT_LINES;
  if (approval.networkFees && approval.retainedRent) {
    const deposit = approval.refundableDeposit ?? minus(approval.deposits, approval.fees);
    const network = approval.networkFees;
    const networkCents = centsOf(network);
    const first = lineOf(FIRST_RECORD_LABEL, approval.firstRecordRent);
    // A first contest also registers its poster: Market's card names that rent and stake, and so does the chat card
    // (QA 0.1.21: "Moves $3.98" over lines that came to $2.50).
    const registration = contestRegistrationLines(approval).map(([label, money]) => lineOf(label, money)).filter(present);
    lines = [
      lineOf("Comes back when the job is over", deposit),
      lineOf("Kept for the marketplace's records", approval.retainedRent),
      first ? { ...first, part: true as const } : null,
      ...registration,
      networkCents !== null && networkCents >= 1 ? lineOf("Network fees", network) : null,
      share,
      lineOf(IF_NEEDED_LABEL, ifNeeded),
    ].filter(present);
    // At most four lines, as the card: the share and small fees go to Details first.
    for (const drop of [share?.label, "Network fees"]) {
      if (lines.length <= MOST_SHORT_LINES || drop === undefined) break;
      lines = lines.filter((entry) => entry.label !== drop);
    }
    mostLines += registration.length;
  } else {
    // An older wallet's quote, as the card shows it: the fee keeps its own rounding, what comes back takes the cent left over.
    const returned = approval.refundableDeposit ?? minus(approval.deposits, approval.fees);
    const back = lineOf("Returns after cleanup", returned);
    const fees = lineOf("Fees, not returned", approval.fees);
    lines = [back, fees, share, lineOf(IF_NEEDED_LABEL, ifNeeded)].filter(present);
    const evened: [FigureLine, Money][] = [...(fees ? [[fees, approval.fees] as [FigureLine, Money]] : []), ...(back ? [[back, returned] as [FigureLine, Money]] : [])];
    const parts = [approval.price, ...evened.map(([, money]) => money)].map((money) => centsOf(money));
    const even = evened.length > 0 && parts.every((part) => part !== null) ? addingUp(movesCents, parts as number[]) : null;
    if (even !== null) {
      price = centsText(even[0]!);
      lines = lines.map((entry) => {
        const at = evened.findIndex(([line]) => line === entry);
        return at < 0 ? entry : { label: entry.label, amount: centsText(even[at + 1]!) };
      });
    }
  }
  const shown: FigureLine[] = [{ label: priceLabel, amount: price }, ...lines.slice(0, mostLines)];
  const moves = centsText(movesCents);
  const from = fromMain ? "your main balance" : `${approval.agentName}'s own money`;
  const words = [
    cardWords(`Moves ${moves} from ${from}`, shown),
    shown.some((line) => line.part) ? FIRST_RECORD_WORDS : "",
    // rt15-b: "set aside" made agents say another amount was held. Nothing is held for it: it is paid only if it happens.
    shown.some((line) => line.label === IF_NEEDED_LABEL) ? `The first cancellation or turn-down line is not part of the ${moves}: it is paid only if a cancellation or turn-down happens later, and nothing is held for it now.` : "",
  ].filter((part) => part.length > 0).join(" ");
  return { moves, from, lines: shown, words };
}

/** The approval as what really moves: the first cancellation or turn-down record out of the total, as the card has it. */
function withoutIfNeeded(approval: ApprovalView, ifNeeded: Money): ApprovalView {
  return {
    ...approval,
    deposits: minus(approval.deposits, ifNeeded),
    fees: minus(approval.fees, ifNeeded),
    fromMain: !approval.fromMain?.mint && nonZero(approval.fromMain) ? minus(approval.fromMain, ifNeeded) : approval.fromMain,
    ...(approval.total !== undefined && { total: minus(approval.total, ifNeeded) }),
  };
}

const STARTS = new Set(["market.hire", "market.post", "market.postContest", "jobs.callOutcome"]);

/** A connection that keeps the approval the last hire or request start gave, if any. */
export function watchingApproval(client: WalletClient): { readonly client: WalletClient; approval(): ApprovalView | null } {
  let seen: ApprovalView | null = null;
  return {
    approval: () => seen,
    client: {
      role: client.role,
      agentId: client.agentId,
      close: () => client.close(),
      call: (async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
        const result = await (client.call as (m: string, p: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)(method, params, options);
        if (STARTS.has(method) && result !== null && typeof result === "object") {
          const approval = (result as { approval?: ApprovalView | null }).approval;
          if (approval !== undefined && approval !== null && typeof approval === "object") seen = approval;
        }
        return result;
      }) as WalletClient["call"],
    },
  };
}

/** A hire's or a request's answer with its card's figures: in its message, and as `card_figures`. A refusal or a no is left as it is. */
export function withApprovalFigures<T extends { ok: boolean; message?: unknown }>(answer: T, approval: ApprovalView | null): T {
  if (approval === null || !answer.ok || typeof answer.message !== "string") return answer;
  const payer = "paid_from" in answer ? answer.paid_from : undefined;
  const figures = approvalFigures(approval, payer === "main_balance" ? true : payer === "agent_own_money" ? false : undefined);
  if (figures === null) return answer;
  return { ...answer, message: `${answer.message} ${figures.words} ${REPEAT_FIGURES}`, card_figures: figures };
}
