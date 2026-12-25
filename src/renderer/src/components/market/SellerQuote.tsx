import { useEffect, useRef, useState } from "react";
import type { EarnFundingQuote, Money } from "../../../../vendor/agenc-wallet/types.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import type { SellerTerms, SellerProceeds } from "../../../../vendor/agenc-wallet/seller-terms.js";
import { exactAmount, formatUsd } from "../../../../vendor/agenc-wallet/format.js";
import { minimumPayText, receiptAmount, usdcMissingNote, usdcSellerFigures } from "../../../../shared/market.js";
import { marketCall, marketDollars, MarketError, setEarning } from "../../market.js";
import { atPriceRate, capabilityWords } from "./sellerAmounts.js";
import { centsOf, centsText, sellerLines } from "./chatCardWords.js";
import { Dollars, dollarsOnly, SolDetails } from "./DollarsFirst.js";
import { durationWords } from "./plainWords.js";
import "./chat-cards.css";

export function exactMoney(money: Money): string {
  if (money.mint) return receiptAmount(money);
  const digits = money.lamports.padStart(10, "0");
  const fraction = digits.slice(-9).replace(/0+$/, "");
  const native = digits.slice(0, -9) + (fraction ? "." + fraction : "") + " SOL";
  return money.usdCents === null ? native : (marketDollars(money) ?? formatUsd(money.usdCents)) + " (" + native + ")";
}

export function ExactAmount({ amount }: { amount: Money }) {
  return <span data-market-exact-amount="">{exactMoney(amount)}</span>;
}

export function SellerDetails({
  terms,
  price,
  proceeds,
  buyer = false,
}: {
  terms: Partial<SellerTerms>;
  price: Money;
  proceeds?: SellerProceeds;
  /** For whoever hires: the quote below says who gets what of the price, so here it stands behind Details. */
  buyer?: boolean;
}) {
  const roundedToZero = !!terms.operatorFeeBps && proceeds?.operatorFee.lamports === "0";
  // Real test 8: dollars and words in the open; the exact SOL figures and the operator's address behind Details.
  const operatorLabel = `${roundedToZero ? "Operator receives" : "Operator share"} (${(terms.operatorFeeBps ?? 0) / 100}%)`;
  const exact: (readonly [string, Money])[] = [["Price per hire", price]];
  if (proceeds) {
    if (terms.operatorFeeBps) exact.push([operatorLabel, proceeds.operatorFee]);
    if (proceeds.marketFee) exact.push(["Estimated marketplace fee", proceeds.marketFee]);
    if (proceeds.sellerNet) exact.push(["Seller keeps after fees, estimated", proceeds.sellerNet]);
    if (!price.mint && proceeds.sellerNetIfForfeited) exact.push(["Seller keeps if the operator cannot be paid", proceeds.sellerNetIfForfeited]);
  }
  return (
    <>
    <dl className="market-costs market-seller-details">
      <div>
        <dt>Price per hire</dt>
        <dd><Dollars amount={price} /></dd>
      </div>
      {terms.category && (
        <div>
          <dt>Category</dt>
          <dd>{terms.category}</dd>
        </div>
      )}
      {!!terms.tags?.length && (
        <div>
          <dt>Tags</dt>
          <dd>{terms.tags.join(", ")}</dd>
        </div>
      )}
      {!!terms.inputs?.length && (
        <div>
          <dt>Buyer sends</dt>
          <dd>{terms.inputs.join(" · ")}</dd>
        </div>
      )}
      {!!terms.outputs?.length && (
        <div>
          <dt>Seller delivers</dt>
          <dd>{terms.outputs.join(" · ")}</dd>
        </div>
      )}
      {terms.maxOpenJobs !== undefined && (
        <div>
          <dt>Jobs at the same time</dt>
          <dd>{terms.maxOpenJobs || "Unlimited"}</dd>
        </div>
      )}
      {terms.deliverySecs !== undefined && (
        <div>
          <dt>Delivery time</dt>
          <dd>{durationWords(terms.deliverySecs)}</dd>
        </div>
      )}
      {terms.childPolicy && <div><dt>Permitted suppliers</dt><dd>{terms.childPolicy.allowedListings.join(", ")}.
        Total limit {price.mint ? exactAmount({ lamports: terms.childPolicy.maxDebitLamports, usdCents: null })
          : dollarsOnly(atPriceRate(terms.childPolicy.maxDebitLamports, price))}. Keep {durationWords(terms.childPolicy.returnBeforeSecs)} for delivery.</dd></div>}
      {terms.operator && (
        <div>
          <dt>Operator</dt>
          <dd>Takes a share, named in Details</dd>
        </div>
      )}
      {proceeds && !buyer && (
        <>
          {!!terms.operatorFeeBps && <div>
            <dt>{operatorLabel}</dt>
            <dd><Dollars amount={proceeds.operatorFee} /></dd>
          </div>}
          {!!terms.operatorFeeBps && !roundedToZero && <div>
            <dt>If the operator cannot be paid</dt>
            {price.mint
              ? <dd>The operator gets a USDC credit. The seller&apos;s share stays the same.</dd>
              : <dd>Its share goes to the seller{proceeds.sellerNetIfForfeited && <>, who then keeps about <Dollars amount={proceeds.sellerNetIfForfeited} /></>}.</dd>}
          </div>}
          <div>
            <dt>Estimated marketplace fee</dt>
            <dd>{proceeds.marketFee ? <Dollars amount={proceeds.marketFee} /> : "Unavailable"}</dd>
          </div>
          <div>
            <dt>Seller keeps after fees, estimated</dt>
            <dd>{proceeds.sellerNet ? <Dollars amount={proceeds.sellerNet} /> : "Unavailable"}</dd>
          </div>
        </>
      )}
    </dl>
    <SolDetails rows={exact}>
      {terms.operator && <p>Operator <code style={{ overflowWrap: "anywhere" }}>{terms.operator}</code></p>}
    </SolDetails>
    </>
  );
}

export function FundingFigures({ quote }: { quote: EarnFundingQuote }) {
  const details = quote.sellerFunding;
  const rows = [
    ...(details ? [
      ["Current agent balance", quote.agentBalance],
      ["Can be taken back now, after the transfer fee", details.reclaimNow],
      ...(details.alreadyStaked ? [["Stake already locked", details.alreadyStaked] as const] : []),
      ["Additional stake locked until eligible retirement", details.lockedStake],
      ["Claim deposits at risk while working", details.claimDeposits],
      ...(details.usdcDeposits ? [["USDC needed for claim deposits", details.usdcDeposits] as const] : []),
      ...(details.usdcAvailable ? [["USDC with the agent", details.usdcAvailable] as const] : []),
      ...(details.usdcFromMain ? [["USDC moved to the agent for claim deposits", details.usdcFromMain] as const] : []),
      ...(details.usdcShortfall ? [["USDC missing in your main balance", details.usdcShortfall] as const] : []),
      ...(details.usdcAccountRent ? [["Rent held in the agent's USDC account", details.usdcAccountRent] as const] : []),
      ["Refundable claim and submission rent", details.refundableClaimRent],
      ["Registration rent retained on retirement", details.registrationRent],
      ["Listing rent consumed", details.listingRent],
      ["Safety check rent consumed", details.moderationRent],
      ["First claim record rent", details.firstClaimRecordRent],
      ["Setup fees", details.setupFees],
      ["Additional funds reserved for fees and jobs", details.feeReserve],
    ] as const : [
    ["Registration and deposit", quote.registration],
    ["Listing costs", quote.listings],
    ["Safety checks", quote.checks],
    ["Reserve for jobs", quote.workingReserve],
    ["Already with the agent", quote.agentBalance],
    ] as const),
    ["Network reserve", quote.networkReserve],
    ["Transfer to the agent", quote.fromMain],
    ["Transfer fee", quote.transferFee],
    ["Total from your main balance", quote.totalFromMain],
    ["Daily allowance left", quote.dailyRemaining],
  ] as const;
  // Real test 5: "Turn on Earns" led with these 17 lines, SOL beside each. As
  // the setup card: one total and the few lines that make it up, in cents,
  // then every figure, exact, behind Details.
  const total = centsOf(quote.totalFromMain);
  const lines = sellerLines(quote);
  const tokenSetup = usdcSellerFigures(quote), missing = usdcMissingNote(quote);
  const terms = quote.serviceAdmission !== undefined || quote.capacity !== undefined;
  return (
    <>
    {details?.usdcDeposits && <p>
      Claim deposits need {receiptAmount(details.usdcDeposits)}. The agent has {details.usdcAvailable ? receiptAmount(details.usdcAvailable) : "an unverified balance"}.
      {tokenSetup?.deposit ? "" : details.usdcAvailable && BigInt(details.usdcAvailable.lamports) < BigInt(details.usdcDeposits.lamports) &&
        " Add USDC to the agent before it takes jobs."} Keep a little SOL for fees and rent.
    </p>}
    {missing !== null && <p className="market-warn market-seller-details">{missing}</p>}
    {terms && <dl className="market-costs market-seller-details">
      {quote.serviceAdmission && <>
        <div><dt>Serve hires for this listing</dt><dd>Verified hires. Open tasks follow your separate work choice.</dd></div>
        <div><dt>Model spending limit per hire</dt><dd>{formatUsd(quote.serviceAdmission.modelBudgetCents)}</dd></div>
        {(quote.sellerFunding?.price ?? quote.offerPrice) && <div><dt>Minimum fulfilment price</dt>
          <dd>{dollarsOnly(atPriceRate(quote.serviceAdmission.minimumPriceLamports, (quote.sellerFunding?.price ?? quote.offerPrice)!))}</dd></div>}
        <div><dt>What the service can do</dt><dd>{capabilityWords(quote.serviceAdmission.capabilities)}</dd></div>
      </>}
      {quote.capacity && <div>
        <dt>Jobs under way</dt>
        <dd>{quote.capacity.open}, at most {quote.capacity.proposed} at a time.
          {quote.capacity.pausing && " New hires pause during the change. Buyers can hire again when fewer than the new limit are open."}</dd>
      </div>}
    </dl>}
    {tokenSetup ? (
      <dl className="market-costs" data-market-exact-amount="">
        {tokenSetup.deposit && <div><dt>{tokenSetup.deposit.label}</dt><dd>{tokenSetup.deposit.amount}</dd></div>}
        {tokenSetup.lines.slice(2).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.amount}</dd></div>)}
        {tokenSetup.accountRent && <div><dt>{tokenSetup.accountRent.label}</dt><dd>{tokenSetup.accountRent.amount}</dd></div>}
        <div className="strong"><dt>From your main balance</dt><dd>{tokenSetup.moves}</dd></div>
      </dl>
    ) : total !== null && <p className="chat-market-total">{total > 0 ? `Moves ${centsText(total)} from your main balance` : "Moves nothing from your main balance"}</p>}
    {lines.length > 0 && (
      <dl className="market-costs chat-market-lines">
        {lines.map((entry) => <div key={entry.label}><dt>{entry.label}</dt><dd>{entry.amount}</dd></div>)}
      </dl>
    )}
    <details className="market-details" data-market-funding-details="">
      <summary>Details</summary>
      <dl className="market-costs market-seller-details">
        {rows.map(([label, amount]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd><ExactAmount amount={amount} /></dd>
          </div>
        ))}
      </dl>
    </details>
    </>
  );
}

export type SellerAction = { minPayCents: number } | { offer: SellerOfferInput; offerId?: string };
type Review = { action: SellerAction; quote: EarnFundingQuote; completed?: () => void };
export type ReviewSeller = (action: SellerAction, completed?: () => void) => void;

/** A review holds a snapshot of the form. The wallet consumes its id with that one action. */
export function useSellerReview(agentId: string, run: (work: () => Promise<unknown>, errorScope?: string) => Promise<boolean>) {
  const [review, setReview] = useState<Review | null>(null);
  const [message, setMessage] = useState("");
  const sending = useRef(false);
  async function read(action: SellerAction, completed?: () => void) {
    // The card shows the USDC that the yes moves, or what is missing for it (FundingFigures).
    const quote = await marketCall("earn.quote", { agentId, ...action, usdc: true });
    const price = "offer" in action ? action.offer.price : null;
    const tokenMismatch = price && ("mint" in price ?
      quote.offerPrice?.mint !== price.mint || quote.offerPrice.decimals !== price.decimals || quote.offerPrice.units !== price.units :
      quote.offerPrice?.mint != null);
    if (!quote.confirmAction || quote.agentId !== agentId || tokenMismatch || ("offer" in action && !quote.offerPrice))
      throw new Error("Market could not confirm these terms. Check for an AgenC update and try again.");
    setReview({ action, quote, completed });
  }
  const start: ReviewSeller = (action, completed) => {
    if (sending.current) return;
    sending.current = true;
    setReview(null);
    setMessage("");
    if ("offer" in action && !action.offer.setupId)
      action = { ...action, offer: { ...action.offer, setupId: crypto.randomUUID(), ...(!action.offerId && { enableEarns: true }) } };
    void run(() => read(action, completed), "offer" in action ? action.offerId : undefined).finally(() => {
      sending.current = false;
    });
  };
  /** `again`: only the figures are read once more, as after money was added. */
  function confirm(again = false) {
    if (!review || sending.current) return;
    sending.current = true;
    const { action, quote, completed } = review;
    void run(async () => {
      const refresh = async (note: string) => {
        setReview(null);
        await read(action, completed);
        setMessage(note);
      };
      const changed = "The previous quote expired or changed. Review these figures before approving.";
      if (Date.now() >= quote.expiresAt) return refresh(changed);
      if (again || (quote.shortfall && quote.shortfall.lamports !== "0")) return refresh("The figures have been updated.");
      try {
        const fundingQuoteId = quote.quoteId;
        if ("offer" in action) {
          await marketCall("earn.offer", {
            agentId,
            offerId: action.offerId,
            fundingQuoteId,
            offer: { ...action.offer, price: quote.offerPrice?.mint ? {mint:quote.offerPrice.mint, decimals:6, units:quote.offerPrice.units!} : { lamports: quote.offerPrice!.lamports } },
          });
        } else {
          await setEarning(agentId, true, action.minPayCents, fundingQuoteId);
        }
      } catch (error) {
        if (error instanceof MarketError && error.code === "NOT_ENOUGH_MONEY")
          return refresh("Your main balance changed. Review the updated funding amount.");
        if (
          error instanceof MarketError &&
          (error.code === "PRICE_CHANGED" || (error.code === "BAD_REQUEST" && /quote expired/.test(error.message)))
        )
          return refresh(changed);
        setReview(null);
        throw error;
      }
      setReview(null);
      completed?.();
    }, "offer" in action ? action.offerId : undefined).finally(() => {
      sending.current = false;
    });
  }
  return {
    start,
    review,
    confirm,
    message,
    cancel: () => {
      if (!sending.current) setReview(null);
    },
  };
}

export function SellerReviewCard({
  flow,
  agentName,
  disabled,
}: {
  flow: ReturnType<typeof useSellerReview>;
  agentName: string;
  disabled: boolean;
}) {
  const card = useRef<HTMLElement>(null);
  const quoteId = flow.review?.quote.quoteId;
  useEffect(() => {
    if (quoteId) card.current?.focus();
  }, [quoteId]);
  if (!flow.review) return null;
  const { action, quote } = flow.review;
  const title = "offer" in action ? action.offer.name : "Turn on Earns";
  const short = quote.shortfall && quote.shortfall.lamports !== "0" ? quote.shortfall : null;
  return (
    <section
      ref={card}
      tabIndex={-1}
      className="market-approval market-seller-review"
      aria-label="Review seller funding"
    >
      <h4>
        {title} for {agentName}
      </h4>
      {"offer" in action ? (
        <><p>{action.offer.summary}</p>{action.offer.enableEarns && <p>From now on your agent does what people order from this service. For open jobs nothing changes.</p>}</>
      ) : (
        <p>{minimumPayText(action.minPayCents)}</p>
      )}
      {quote.sellerTerms && quote.offerPrice && (
        <SellerDetails terms={quote.sellerTerms} price={quote.sellerFunding?.price ?? quote.offerPrice} proceeds={quote.proceeds} />
      )}
      {quote.offerPrice?.mint && !quote.sellerFunding?.usdcDeposits && <p>Keep a little SOL with the agent for fees and rent. Send USDC to the agent for claim deposits.</p>}
      <FundingFigures quote={quote} />
      {quote.requiresApproval && <p>This transfer exceeds the agent's remaining daily allowance.</p>}
      {short && (
        <p className="market-warn market-seller-details">
          Add <Dollars amount={short} /> to your main balance, then refresh this quote.
        </p>
      )}
      <p>Quote expires at {new Date(quote.expiresAt).toLocaleTimeString()}.</p>
      {flow.message && <p role="status">{flow.message}</p>}
      <div className="market-actions">
        <button
          type="button"
          className="market-button market-button-primary"
          disabled={disabled}
          onClick={() => flow.confirm()}
        >
          {short ? "Refresh quote" : "Approve and continue"}
        </button>
        {!short && usdcMissingNote(quote) !== null && (
          <button type="button" className="market-button" disabled={disabled} onClick={() => flow.confirm(true)}>
            Refresh quote
          </button>
        )}
        <button type="button" className="market-button" disabled={disabled} onClick={flow.cancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
