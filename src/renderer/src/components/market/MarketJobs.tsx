import { shownWords } from "../../../../shared/strangersWords.js";
import { AcceptTurnDown } from "./AcceptTurnDown.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { creditAmount } from "../../../../shared/usdcCredits.js";
import { exactAmount, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { useHeldPrice } from "./heldReward.js";
import { JobMargin } from "./JobMargin.js";
import { JobReceipt } from "./MoneyHistory.js";
import { MarketBoundary } from "./MarketBoundary.js";
import { workingEmptyWords } from "./workingEmpty.js";
import { jobStartedAt } from "./jobWords.js";
import { BuyerEvidence, CollectedDelivery, ExchangeThread, hasPrivateDelivery } from "./JobExchangePanels.js";
import { SellerStars, sellerRowStars } from "./SellerStars.js";
import { BundledRating, PaidJobControls, ratingCall, shownRating, SupplierTimeline } from "./ConnectedJobPanels.js";
import { shortReviewWarning, TermsSummary, whenWords } from "./JobTerms.js";
import { InquiryTermsRows } from "./InquiryTerms.js";
import { MarketWorkerJobs } from "./MarketWorkerJobs.js";
/**
 * Market, Jobs: what the person's agents are paying for and what they are
 * working on. A delivery opens by itself, because it is the one thing here
 * that waits for the person.
 */

import { ReviewHistory, ReviewTerms, ReviewUpdate, readReviewFiles, reviewAmount, useReviewRecord } from "./JobReview.js";
import type { ReviewAction, ReviewDraft, ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";
import { tabListKeys } from "../../chatKeyboard.js";
import { ChatDialog } from "../ModalOverlay.js";
import { timelineEnabled } from "../../timeline.js";
import { ContestEntries } from "./ContestEntries.js";
import { walletNamesOf, type WalletNames } from "./contestWords.js";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { editBook } from "./marketDraftStore.js";
import { isPictureType, type DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { pictureProblem } from "../../../../shared/pictureSize.js";
import type { AgentView, JobResult, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { missingFromDelivery, MissingDeliveryFiles, type CheckedDeliveryFiles } from "./MissingDeliveryFiles.js";
import { decidedUnread, DeliveryReadWarning, DeliveryUnread, unreadWaitLines } from "./DeliveryUnread.js";
import { decisionReady } from "./decisionReady.js";
import { PublicNoteConsent } from "./PublicNoteConsent.js";
import { workingJobText } from "./roomResultWords.js";
import { Dollars, dollarsOnly } from "./DollarsFirst.js";
import { ExactAmount } from "./SellerQuote.js";
import { besideTryAgain, MarketError, marketCall, marketDollars, readWholeDelivery, shownDelivery, verifyReplacement, timeAgo, useNow, useWholeJob, whenMarketShown, type MarketData, type WholeJobState } from "../../market.js";
import { MarketTicker } from "./MarketTicker.js";
import { amountKey, useCurrentQuote, useQuoteChanges } from "./quoteChanges.js";
import { reviewPayers, reviewShortfall, reviewTotal, useFundingScope, type ReviewPayer } from "./reviewMoney.js";
import { sellerTurnDownView } from "./sellerTurnDown.js";
import { decisionOffered, decisionTermsWords, unsentDecision } from "./unsentDecision.js";
import { ReviewNeedsMoney } from "./ReviewNeedsMoney.js";
import { ActionError, CardReadyNote, Stars, add, openWebAddress, paymentLabel, useAction, useCardGuard } from "./parts.js";
import { askedChecks } from "./askedChecks.js";
import { DeliveryAddresses, DeliveryText } from "./DeliveryText.js";
import { approveAndPayLabel, limitWords } from "./plainWords.js";
import { approveBlocked, CHECKING_FILES, TERMS_UNREAD } from "./approveBlocked.js";
import { isKeptDelivery, isWebAddress, OWN_ADDRESS, shownAddress } from "./webAddress.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import {
  disputeWarning,
  firstRecordSentence,
  jobStatusText,
  moneyShortText,
  suspendedNote,
  turnDownFacts,
  turnDownLabel,
  turnDownStage,
  turnDownStep,
  turnDownWarning,
  type TurnDownStage,
} from "./turnDown.js";

type Tone = "wait" | "go" | "act" | "done" | "bad";

function fileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * One file that came with a delivery. A picture is shown here; any file can
 * be saved. The bytes come from the delivery store by way of the app, which
 * hands them over only when they are the file the delivery listed.
 */
function DeliveryFileRow({ jobId, file }: { readonly jobId: string; readonly file: DeliveryFile }) {
  const picture = isPictureType(file.type);
  const [shown, setShown] = useState<{ status: "loading" } | { status: "ready"; src: string } | { status: "failed"; why: string }>(
    { status: "loading" },
  );
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!picture) return;
    let current = true;
    const cancel = whenMarketShown(() => void marketCall("jobs.file", { jobId, sha256: file.sha256 }).then(
      (answer) => {
        if (!current) return;
        const problem = pictureProblem(Uint8Array.from(atob(answer.file.base64), (char) => char.charCodeAt(0)));
        setShown(problem === null
          ? { status: "ready", src: `data:${file.type};base64,${answer.file.base64}` } : { status: "failed", why: problem });
      },
      (error: unknown) => {
        if (current) setShown({ status: "failed", why: error instanceof Error ? error.message : "The picture could not be loaded." });
      },
    ));
    return () => {
      current = false;
      cancel();
    };
  }, [jobId, file.sha256, file.type, picture]);

  const save = (): void => {
    setSaving(true);
    void window.agenc.marketSaveFile(jobId, file.sha256).then((result) => {
      setSaving(false);
      if (result.ok) setSaved(`Saved to ${result.path}`);
      else if (!result.cancelled) setSaved(result.message);
    });
  };

  return (
    <li className="market-file">
      {picture && shown.status === "ready" && <img className="market-file-picture" src={shown.src} alt={file.name} />}
      {picture && shown.status === "loading" && <p className="market-muted market-line-loading">Loading the picture</p>}
      {picture && shown.status === "failed" && <p className="market-warn">{shown.why}</p>}
      <div className="market-file-line">
        <span className="market-file-name">{file.name}</span>
        <span className="market-muted">{fileSize(file.bytes)}</span>
        <button type="button" className="market-button" disabled={saving} onClick={save}>Save</button>
      </div>
      {saved !== null && <small className="market-muted">{saved}</small>}
    </li>
  );
}

function DeliveryFiles({ jobId, files }: { readonly jobId: string; readonly files: readonly DeliveryFile[] }) {
  return (
    <ul className="market-files" aria-label="Files that came with the delivery">
      {files.map((file) => <DeliveryFileRow key={file.sha256} jobId={jobId} file={file} />)}
    </ul>
  );
}

export { isWebAddress };

/**
 * A job's delivery, for the buyer and for the provider's own agent alike
 * (agenc-protocol #357 keeps the seller's copy). It is the provider's work, so
 * it is shown as plain text, never as markup. The link the provider gave with
 * it, beside the text too, written out in full and clickable only when it is
 * a web address; and its files. A long delivery shows its start, and the
 * rest when the person asks (`jobs.delivery`).
 */
export function JobDelivery({ job, result, whole, onWhole, review }: {
  readonly job: JobView;
  readonly result: JobResult;
  readonly review?: (ReviewQuote & CheckedDeliveryFiles) | null | undefined;
  /** Reading the rest: idle, under way, or why it could not be read. */
  readonly whole: "idle" | "reading" | { readonly failed: string };
  readonly onWhole: () => void;
}) {
  const buying = job.role === "buying";
  const link = result.uri;
  const files = result.files ?? [];
  const checked = review?.deliveryHash === result.hash ? review : undefined;
  const replacement = checked?.textAsFile === true;
  const literal = replacement || (!files.length && missingFromDelivery(job.acceptance, files).length === 1);
  const short = replacement && checked.actions?.includes("change") && shortReviewWarning(checked.reviewWindowSeconds);
  return (
    <>
      <h4>{buying ? "Delivery" : "What your agent delivered"}</h4>
      {buying && job.status === "delivered" && <MissingDeliveryFiles acceptance={job.acceptance}
        files={result.verified && !job.previewTruncated ? result.files : undefined}
        checked={checked} />}
      {short && <p className="market-warn" role="status">{short}</p>}
      {result.text !== null && <DeliveryText text={result.text} literal={literal} also={link !== null && !isWebAddress(link) ? [link] : []} />}
      {((result.text !== null && result.textTruncated) || (replacement && (whole !== "idle" || result.text === null))) && (
        <p className="market-delivery-link">
          {result.textTruncated && <span className="market-muted">This is the start of the delivery.</span>}
          {whole === "reading" ? <MarketTicker text="reading the rest" /> : (
            <button type="button" className="market-button" onClick={onWhole}>Show all of it</button>
          )}
        </p>
      )}
      {typeof whole === "object" && <p className="market-warn">{whole.failed}</p>}
      {link !== null && result.text === null && isWebAddress(link) && (
        <p className="market-delivery-file">
          <span>
            The delivery is a picture or a file, so it opens in your browser.
            <span className="market-delivery-address" title={link}>{shownAddress(link)}</span>
            {!isKeptDelivery(link, result.hash) && ` ${OWN_ADDRESS}`}
          </span>
          <button type="button" className="market-button" onClick={() => openWebAddress(link)}>
            Open the delivery
          </button>
        </p>
      )}
      {link !== null && isWebAddress(link) && result.text !== null && (
        <p className="market-delivery-link">
          <span className="market-muted">{isKeptDelivery(link, result.hash) ? "The marketplace keeps a copy:" : "It also came with a link:"}</span>
          <span className="market-delivery-address" title={link}>{shownAddress(link)}</span>
          <button type="button" className="market-link" onClick={() => openWebAddress(link)}>Open the link</button>
        </p>
      )}
      {/* rt13-a 3: an address this app does not open (agenc://) goes behind Details. */}
      {link !== null && !isWebAddress(link) && (
        result.text === null && <>
          <p className="market-muted">It came with an address this app does not open.</p>
          <DeliveryAddresses addresses={[link]} />
        </>
      )}
      {result.text === null && link === null && files.length === 0 && (
        <p className="market-muted">
          {buying
            ? "The provider delivered, but did not publish the result where this app can fetch it. Ask them for it before you approve."
            : "Your agent delivered, but the delivery could not be read here."}
        </p>
      )}
      {result.text !== null && !result.verified && (
        <p className="market-warn">This could not be checked against what the provider recorded.</p>
      )}
      {files.length > 0 && <DeliveryFiles jobId={job.id} files={files} />}
    </>
  );
}

/**
 * A job the list shortened, while it is read whole or after that failed. Its
 * buttons that judge the work wait until it is whole.
 */
export function WholeJobNote({ state, onRetry }: { readonly state: WholeJobState; readonly onRetry: () => void }) {
  if (state === "whole") return null;
  if (state === "reading") {
    return <p className="market-muted"><MarketTicker text="reading all of this job" /></p>;
  }
  return (
    <p className="market-delivery-link">
      <span className="market-warn">Only part of this job could be shown. {besideTryAgain(state.failed)}</span>
      <button type="button" className="market-button" onClick={onRetry}>Try again</button>
    </p>
  );
}

function CopyChecks({ text }: { readonly text: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await window.agenc.clipboardWrite(text);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  };
  return (
    <div className="market-copy-checks">
      <button type="button" className="market-button" onClick={() => void copy()}>Copy checks</button>
      {feedback !== null && (
        <span role="status" aria-live="polite" aria-atomic="true" className={feedback === "failed" ? "market-warn" : "market-muted"}>
          {feedback === "copied" ? "Copied" : "Copy failed"}
        </span>
      )}
    </div>
  );
}

/** The checks the delivery has to pass, as the buyer wrote them: plain lines, never instructions. */
export function JobAcceptance({ job }: { readonly job: JobView }) {
  const checks = askedChecks(job.acceptance);
  const copyText = checks.join("\n");
  const terms = job.terms && <><TermsSummary terms={job.terms} acceptance={job.acceptance} marketplaceDeadline={job.marketplaceDeadline} reviewClosesAt={job.autoApproveAt} /><InquiryTermsRows terms={job.terms} /></>;
  if (checks.length === 0) return terms ?? null;
  return (
    <>
      {terms}
      <h4>{job.role === "buying" ? "Checks you asked for" : "Checks the buyer asked for"}</h4>
      <div className="market-acceptance-row">
        <ul className="market-acceptance">
          {checks.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
        <CopyChecks key={JSON.stringify([job.id, copyText])} text={copyText} />
      </div>
    </>
  );
}

/** Amber for what waits for the person, green for money that moved, red only for what went wrong. */
const STATUS_TONE: Record<JobView["status"], Tone> = {
  needs_approval: "act",
  declined: "wait",
  starting: "wait",
  waiting: "wait",
  working: "go",
  changes_requested: "go",
  delivered: "act",
  in_review: "wait",
  paid: "done",
  refunded: "wait",
  problem: "bad",
  failed: "bad",
};

const STATUS_LABEL: Record<JobView["status"], string> = {
  needs_approval: "needs your ok",
  declined: "not approved",
  starting: "starting",
  waiting: "waiting",
  working: "working",
  changes_requested: "changes asked",
  delivered: "delivered",
  in_review: "in review",
  paid: "paid",
  refunded: "cancelled",
  problem: "problem",
  failed: "did not start",
};

/**
 * The word on a job's line. A job the person's agent took and could not
 * finish did start: it is not done. A turn-down reads as where it stands. A
 * refund after a delivery was a turn-down that gave the price back, and on
 * the provider's side a job that went back to the buyer was not paid.
 */
export function statusLabel(job: JobView, now: number = Date.now()): string {
  if (job.role === "working" && job.status === "failed") return "not done";
  const stage = turnDownStage(job, now);
  if (stage !== null) return turnDownLabel(stage);
  if (job.status === "refunded") {
    if (job.role === "working") return "not paid";
    if (job.result != null) return "refunded";
  }
  return STATUS_LABEL[job.status];
}

/** A turned-down delivery the person may still dispute waits for them, like a delivery to look at. */
export function statusTone(job: JobView, now: number = Date.now()): Tone {
  return job.role === "working" && turnDownStage(job, now) === "dispute_open" ? "act" : STATUS_TONE[job.status];
}

/** What waits for the person on this job: a delivery to look at, or a turn-down of their agent's work they may dispute. */
function needsPerson(job: JobView, now: number): boolean {
  return job.status === "delivered" || (job.role === "working" && turnDownStage(job, now) === "dispute_open");
}

/** A job that is still going somewhere. */
export function isOpenJob(job: JobView): boolean {
  return !["paid", "refunded", "declined", "failed"].includes(job.status);
}

/** A request the person or one of their agents posted for anyone to take. */
function isRequest(job: JobView): boolean {
  return job.role === "buying" && job.kind === "request";
}

/**
 * How far along a job is, as steps a person can count. Null for a job that
 * ended some other way, where steps would only mislead.
 */
function progress(job: JobView, now: number): { readonly steps: readonly string[]; readonly reached: number } | null {
  if (!publicationKnown(job)) return null;
  const turnedDown: TurnDownStage | null = turnDownStage(job, now);
  if (isRequest(job)) {
    // Posted, then someone takes it: the step that is lit is the one waited for.
    const steps = ["Posted", "Taken", "Delivered", "Paid"];
    switch (job.status) {
      case "starting":
        return { steps: ["Posting", ...steps.slice(1)], reached: 0 };
      case "waiting":
        return { steps, reached: 1 };
      case "working":
      case "changes_requested":
        return { steps, reached: 2 };
      case "delivered":
        return { steps, reached: 3 };
      case "in_review":
        return { steps: [...steps.slice(0, 3), turnDownStep(turnedDown ?? "legacy")], reached: 3 };
      case "paid":
        return { steps, reached: 4 };
      default:
        return null;
    }
  }
  const steps = job.role === "buying" ? ["Hired", "Working", "Delivered", "Paid"] : ["Taken", "Working", "Delivered", "Paid"];
  switch (job.status) {
    case "starting":
      return { steps: ["Starting", ...steps.slice(1)], reached: 0 };
    case "waiting":
    case "working":
    case "changes_requested":
      return { steps, reached: 1 };
    case "delivered":
      return { steps, reached: 3 };
    case "in_review":
      return { steps: [...steps.slice(0, 3), turnDownStep(turnedDown ?? "legacy")], reached: 3 };
    case "paid":
      return { steps, reached: 4 };
    default:
      return null;
  }
}

function Steps({ job, now }: { readonly job: JobView; readonly now: number }) {
  const state = progress(job, now);
  if (state === null) return null;
  return (
    <ol className="market-steps" aria-label="How far along this job is">
      {state.steps.map((label, index) => {
        const mark = index < state.reached ? "done" : index === state.reached ? "now" : "todo";
        return (
          <li key={label} className={`market-step market-step-${mark}`} aria-current={mark === "now" ? "step" : undefined}>
            <span className="market-step-dot" aria-hidden="true" />
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Cancel, or turn a delivery down: one request to the wallet. A failure for
 * want of money says what was missing in dollars.
 */
export async function sendRefund(job: JobView, agentName: string | null): Promise<void> {
  try {
    await marketCall("jobs.refund", { jobId: job.id });
  } catch (error) {
    throw moneyShortText(error, job, job.status === "delivered" ? "turn-down" : "cancel", agentName);
  }
}

/** What a cancel gives back and to whom, then what it costs for good. The wallet's own words stand behind Details, to the last unit. */
function CancelFigures({ job, refund, agentName, words }: {
  readonly job: JobView;
  readonly refund: NonNullable<JobView["refund"]>;
  readonly agentName: string | null;
  readonly words: string;
}) {
  const to = refund.to === "main" ? "your main balance" : agentName ? `${agentName}'s own money` : "the agent's own money";
  return <>
    <dl className="market-costs">
      <div className="strong"><dt>Comes back to {to}</dt><dd className="market-cost-amount"><Dollars amount={refund.back} /></dd></div>
      {refund.deposits && <div><dt>Comes back when the job is closed, at most</dt><dd className="market-cost-amount"><Dollars amount={refund.deposits} /></dd></div>}
      <div><dt>Does not come back: network fees</dt><dd className="market-cost-amount">{limitWords(dollarsOnly(refund.fees))}</dd></div>
      {refund.record && <div><dt>Does not come back: your marketplace record, once</dt><dd className="market-cost-amount"><Dollars amount={refund.record} /></dd></div>}
    </dl>
    {job.price.mint === USDC_MINT && <p className="dialog-sub">If the USDC cannot be sent there, it waits for you on Home.</p>}
    <details className="market-details"><summary>Details</summary><p>{words}</p></details>
  </>;
}

/** Only funded jobs need this question. Declining a draft and reviewing a delivery have their own actions. */
function CancelJob({ job, refundQuote, agentName, disabled, onConfirm }: {
  readonly job: JobView;
  readonly refundQuote: string;
  readonly agentName: string | null;
  readonly disabled: boolean;
  readonly onConfirm: () => Promise<boolean>;
}) {
  const [phase, setPhase] = useState<"idle" | "asking" | "sent">("idle");
  // Consume the confirmation synchronously, including two presses before React commits.
  const armed = useRef(false);
  const ask = () => { armed.current = true; setPhase("asking"); };
  const keep = () => { armed.current = false; setPhase("idle"); };
  const confirm = () => {
    if (disabled || !armed.current) return;
    armed.current = false;
    setPhase("sent");
    void onConfirm().then(ok => { if (!ok) setPhase("idle"); });
  };
  const what = isRequest(job) ? "reward" : "price";
  const record = firstRecordSentence(job, "cancel");
  return <>
    <button type="button" className="market-button" disabled={disabled || phase === "sent"} aria-haspopup="dialog" onClick={ask}>
      Cancel and get the {what} back
    </button>
    {phase === "asking" && !disabled && <ChatDialog className="overlay" label="Cancel this job?" onClose={keep}>
      <div className="dialog" onClick={event => event.stopPropagation()}>
        <h2>Cancel this job?</h2>
        <p className="dialog-sub" style={{ overflowWrap: "anywhere" }}>{jobTitle(job.title)}</p>
        {job.refund ? <CancelFigures job={job} refund={job.refund} agentName={agentName} words={refundQuote} /> : <>
          {/* A wallet of an earlier version has only the words. */}
          <p className="dialog-sub">The job closes. {refundQuote}</p>
          {job.price.mint === USDC_MINT && <p className="dialog-sub">The USDC returns to the original balance or becomes a credit. Collect any credits on Home.</p>}
          {record && <p className="dialog-sub">{record}</p>}
        </>}
        <div className="dialog-actions">
          {/* showModal() gives the focus to what has this attribute, else to the first thing in the dialog (Details). React's autoFocus sets none. */}
          <button type="button" className="btn-secondary" autoFocus ref={(node) => { node?.setAttribute("autofocus", ""); }} onClick={keep}>Keep job</button>
          <button type="button" className="btn-danger" onClick={confirm}>Cancel job</button>
        </div>
      </div>
    </ChatDialog>}
  </>;
}

/** Dispute a buyer's turn-down of the agent's work, after the person said yes on the job. */
export async function sendDispute(job: JobView, agentName: string | null): Promise<void> {
  try {
    await marketCall("jobs.dispute", { jobId: job.id });
  } catch (error) {
    throw moneyShortText(error, job, "dispute", agentName);
  }
}

/**
 * A turned-down job's clock and bond, under the sentence the wallet gives.
 * The job's address and the delivery's fingerprint, which a dispute is about,
 * wait behind Details.
 */
export function TurnDownFacts({ job, now }: { readonly job: JobView; readonly now: number }) {
  const stage = turnDownStage(job, now);
  if (stage === null) return null;
  const facts = turnDownFacts(job, now);
  const fingerprint = job.result?.hash ?? null;
  // The steps above already end with where the turn-down stands.
  return (
    <>
      {facts.length > 0 && (
        <dl className="market-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(job.task !== null || fingerprint !== null) && (
        <details className="market-details">
          <summary>Details</summary>
          <dl className="market-facts">
            {job.task !== null && <div><dt>Job</dt><dd><code>{job.task}</code></dd></div>}
            {fingerprint !== null && <div><dt>Delivery fingerprint</dt><dd><code>{fingerprint}</code></dd></div>}
          </dl>
        </details>
      )}
    </>
  );
}

/** What the person reads on the job before saying yes to a turn-down. */
export function TurnDownWarning({ job }: { readonly job: JobView }) {
  return (
    <div className="market-warn-box" role="group" aria-label="Turn this delivery down">
      <strong>Turn this delivery down?</strong>
      <span>{turnDownWarning(job).join(" ")}</span>
    </div>
  );
}

/**
 * The provider's side of a revision 9 turn-down: dispute it, or let the price
 * go back to the buyer. A dispute puts the agent's bond at risk, so the first
 * button only asks, here on the job, and only "Yes, dispute it" sends
 * anything. Nothing disputes by itself. A provider that is busy with another
 * job or not taking jobs may dispute; the wallet says when it may
 * (`job.canDispute`). One the marketplace suspended may not, and where the
 * button would be the job says so. `canAsk` false: the terms read last no
 * longer offer a dispute. Terms that could not be read take nothing away: the
 * question opens and reads them (0.1.22 K: the button stayed disabled while
 * they could not be read, so a dispute that was not sent could not go again).
 */
export function DisputeOffer({ job, agentName, now, confirming, busy, canAsk = true, canConfirm = true, onAsk, onConfirm, onCancel }: {
  readonly job: JobView;
  readonly agentName: string | null;
  readonly now: number;
  readonly confirming: boolean;
  readonly canAsk?: boolean;
  readonly canConfirm?: boolean;
  readonly busy: boolean;
  readonly onAsk: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  if (job.canDispute !== true) {
    const why = suspendedNote(job, now);
    return why === null ? null : <p className="market-muted">{why}</p>;
  }
  if (!confirming) {
    return (
      <div className="market-actions">
        <button type="button" className="market-button" disabled={busy || !canAsk} onClick={onAsk}>
          Dispute this turn-down
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="market-warn-box" role="group" aria-label="Dispute this turn-down">
        <strong>Dispute this turn-down?</strong>
        <span>{disputeWarning(job, agentName).join(" ")}</span>
      </div>
      <div className="market-actions">
        <button type="button" className="market-button market-button-danger" disabled={busy || !canConfirm} onClick={onConfirm}>
          Yes, dispute it
        </button>
        <button type="button" className="market-button" disabled={busy} onClick={onCancel}>
          Never mind
        </button>
        {busy && <MarketTicker text="disputing" />}
      </div>
    </>
  );
}

export function reviewRowWarning(job: Pick<JobView, "role" | "status" | "autoApproveAt">, now: number): boolean {
  return job.role === "buying" && job.status === "delivered" && job.autoApproveAt != null
    && job.autoApproveAt > now && job.autoApproveAt - now < 12 * 3_600_000;
}

export function ReviewTimeLeft({ job, now }: {
  job: Pick<JobView, "role" | "status" | "autoApproveAt">;
  now: number;
}) {
  if (job.role !== "buying" || job.status !== "delivered" || job.autoApproveAt == null) return null;
  const left = job.autoApproveAt - now;
  if (left <= 0) return <span className="market-muted">Review time ended</span>;
  const minutes = Math.ceil(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const time = hours ? hours + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "") : minutes + "m";
  return <span className={reviewRowWarning(job, now) ? "market-warn" : "market-muted"}>Review time left: {time}</span>;
}

/**
 * What differs between an opened job's row in the list and the same job read whole (`jobs.get`), or null when they
 * agree. A list read while the window rested can be older than the whole read (0.1.30: a delivered job's row still said
 * "changes asked", so its card showed when the review closes but no Accept).
 */
export function staleRowKey(row: JobView, whole: JobView, state: WholeJobState): string | null {
  if (state !== "whole" || whole === row || whole.id !== row.id) return null;
  if (whole.status === row.status && whole.canApprove === row.canApprove) return null;
  return `${row.id} ${row.status}>${whole.status} ${String(row.canApprove)}>${String(whole.canApprove)}`;
}

/** Only the opened job can certify the unclaimed refund. A list can predate a claim or a pending send. */
export function cancellationQuote(row: JobView, whole: JobView & { refundQuote?: string }, state: WholeJobState): string | null {
  if (state !== "whole" || row.id !== whole.id || !whole.task || row.task !== whole.task ||
      whole.role !== "buying" || whole.terms?.contest || !whole.canRefund || row.status !== whole.status ||
      (whole.status !== "starting" && whole.status !== "waiting")) return null;
  const quote = whole.refundQuote;
  return typeof quote === "string" && quote.trim() ? quote : null;
}

function publicationKnown(job: JobView): boolean {
  const verified = (job as JobView & { publicationVerified?: boolean }).publicationVerified;
  return job.status === "waiting" ? verified === true : verified !== false;
}

/** A new price for the same delivery can have a new quote ID. A new round can repeat the same text. */
function changeKey(job: JobView, terms: ReviewQuote) {
  return JSON.stringify([job.id, job.task, terms.deliveryHash, terms.claim, terms.claimGeneration,
    terms.submissionCount, terms.reviewEndsAt]);
}

/** Bind an open or pending read to the first known round. A gap cannot erase that
 * binding. Advance the key before rendering a different delivery, even on A -> B -> A. */
function useDeliveryKey(job: JobView, quote: ReviewQuote | null | undefined) {
  const row = JSON.stringify([job.id, job.task, job.result?.hash, job.result?.verified, job.autoApproveAt, job.reviewEndsAt]);
  const round = quote ? changeKey(job, quote) : null;
  const [known, setKnown] = useState({ row, round, version: 0 });
  if (row !== known.row || (round !== null && round !== known.round)) {
    const changed = row !== known.row || known.round !== null || quote?.deliveryHash !== job.result?.hash;
    setKnown({ row, round, version: known.version + (changed ? 1 : 0) });
  }
  return row + "#" + known.version;
}

/**
 * Whether an open job was on the screen yet, or the person asked for it. Until then it reads nothing. A job that waits
 * for the person opens by itself, and forty of them once asked the connection for everything at the same moment: the
 * one on the screen could not be read, and its Cancel never came (2026-12-24).
 */
function useOnScreen(row: { readonly current: Element | null }, open: boolean): readonly [boolean, () => void] {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver !== "function");
  useEffect(() => {
    if (seen || !open || !row.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(found => {
      clearTimeout(timer);
      // Not for the jobs that only pass by while the list scrolls.
      if (found.at(-1)?.isIntersecting) timer = setTimeout(() => setSeen(true), 150);
    }, { rootMargin: "300px 0px", scrollMargin: "300px 0px" } as IntersectionObserverInit);
    observer.observe(row.current);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [seen, open, row]);
  return [seen, useCallback(() => setSeen(true), [])];
}

function JobRow({ scope, job, stale, features, agentName, focused, onFocused, onReview, refresh, recheckJobs, walletNames, payers = [], workAsks, movedAt }: {
  readonly scope?: string;
  readonly stale?: boolean;
  features: readonly string[];
  /** The worker cards waiting for the person: a held job's Submit card says its result is ready. */
  readonly workAsks?: readonly WorkerQuote[];
  /** The person's own wallets by address, to name them in a contest (rt12-a 3). */
  readonly walletNames?: WalletNames;
  readonly job: JobView;
  readonly agentName: string | null;
  /** Another screen asked for this job to be shown. */
  readonly focused: boolean;
  readonly onFocused: () => void;
  /** Shows the card in Notifications that asks for the person's yes. */
  readonly onReview?: () => void;
  readonly refresh: () => void;
  readonly recheckJobs?: MarketData["recheckJobs"];
  /** The main balance and each agent's own money, so a short payer is named before the press. */
  readonly payers?: readonly ReviewPayer[];
  /** When the list last moved. */
  readonly movedAt: { readonly current: number };
}) {
  const now = useNow();
  const waitsForPerson = needsPerson(job, now);
  const [open, setOpen] = useState(waitsForPerson || focused);
  // The one copy of the stars paid with an approval: the rating quote the person reviewed, and the
  // review quote of the card it was reviewed on. The rating control draws from it and the approval
  // sends it, so a card that shows no rating pays for none.
  const [stars, setStars] = useState<{ readonly reviewQuoteId: string; readonly quote: import("../../../../vendor/agenc-wallet/money-operations.js").RatingQuote } | null>(null);
  // A delivery, and a turn-down of the agent's work it may still dispute, are
  // what need the person: open them for them.
  const waited = useRef(waitsForPerson);
  useEffect(() => {
    if (waitsForPerson && !waited.current) setOpen(true);
    waited.current = waitsForPerson;
  }, [waitsForPerson]);
  const row = useRef<HTMLLIElement | null>(null);
  const [onScreen, show] = useOnScreen(row, open);
  useEffect(() => {
    if (!focused) return;
    setOpen(true);
    show();
    row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    // The button that asked is on a tab that is hidden now. Go on from the job, by keyboard too.
    row.current?.querySelector("button")?.focus({ preventScroll: true });
    onFocused();
  }, [focused, onFocused, show]);
  const [asking, setAsking] = useState(false);
  const [turningDown, setTurningDown] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [references, setReferences] = useState<ReviewDraft["attachments"]>([]);
  /** For a job with private files: the person knows that anybody can read the note and files of this decision. */
  const [publicNote, setPublicNote] = useState(false);
  const { record, changed, retry, showGaps, paused, reading: termsReading, validUntil } = useReviewRecord(job, open && onScreen);
  const hasDisputeReceipt = record?.publication?.action === "dispute" && (record.publication.confirmed || !!record.publication.signature);
  const paymentBlocked = job.canApprove && (changed || (record?.termsAvailable && !record.quote) || record?.quote?.canPay === false);
  const checkingFiles = job.canApprove && record?.quote?.canPay === null;
  // The seller's row reads a turn-down as soon as it shows the buyer's reason (rt16-b bug 2).
  const seen = sellerTurnDownView(job, record, now);
  // 0.1.22 K: a decision the wallet knows was not sent. The job says so, and where the job still allows it,
  // its button opens it again with the same note and files.
  const unsent = unsentDecision(record);
  const offered = (decision: ReviewAction): boolean => decisionOffered(record, decision);
  const tryAgain = unsent !== null && (
    unsent.action === "dispute" ? seen.canDispute === true && offered("dispute")
    : unsent.action === "change" ? job.canAskChanges && offered("change")
    : unsent.action === "reject" ? job.canRefund && job.status === "delivered" && offered("reject")
    : job.canApprove);
  const action = useAction(refresh);
  const panelId = useId();
  // Opened, a row a list shortened is read whole: the request, the checks, the link and every file.
  const read = useWholeJob(job, open && onScreen);
  const whole = read.job;
  // Different stale list snapshots can disagree with the same delivery. Only a
  // verified agreement or another delivery gives this row a new correction.
  const reread = useRef<string | null>(null);
  useEffect(() => {
    if (!open || read.state !== "whole" || whole.id !== job.id) return;
    if (staleRowKey(job, whole, read.state) === null) {
      reread.current = null;
      return;
    }
    const delivery = JSON.stringify([whole.task, whole.result?.hash, whole.autoApproveAt]);
    if (reread.current === delivery) return;
    reread.current = delivery;
    recheckJobs?.(job.role);
  }, [open, job, whole, read.state, recheckJobs]);
  // Approving or turning down judges the work: only with all of it on screen.
  const complete = read.state === "whole";
  // A whole job can still hold only the first 20,000 characters. Even the same hash can return in a new round.
  const quote: (ReviewQuote & CheckedDeliveryFiles) | null | undefined = record?.quote;
  const hash = whole.result?.hash;
  const replacement = quote?.textAsFile === true && quote.deliveryHash === hash;
  const privateDelivery = hasPrivateDelivery(whole, features);
  const deliveryKey = useDeliveryKey(whole, changed ?? quote);
  const [delivery, setDelivery] = useState<{ key: string; result?: JobResult; failed?: string } | null>(null);
  // Before the quote arrives, readWholeDelivery also checks the bytes of plain text.
  // A caption with files or empty text cannot stand in for a verified replacement.
  const incompatible = replacement && delivery?.result && (!delivery.result.text?.trim() || delivery.result.files?.length);
  const current = delivery?.key === deliveryKey && !incompatible ? delivery : null;
  const shown = current?.result ?? whole.result;
  const loadText = useCallback((read: Promise<JobResult>) => {
    const pending = { key: deliveryKey };
    setDelivery(pending);
    void read.then(
      result => setDelivery(last => last === pending ? { key: deliveryKey, result } : last),
      (error: unknown) => setDelivery(last => last === pending ? { key: deliveryKey,
        failed: error instanceof Error ? error.message : "The delivery could not be read. Try again." } : last),
    );
  }, [deliveryKey]);
  useEffect(() => {
    if (open && complete && replacement && !current && whole.result && !whole.result.textTruncated)
      loadText(verifyReplacement(whole.result, hash));
  }, [open, complete, replacement, current, whole.result, hash, loadText]);
  const missingFile = !replacement && missingFromDelivery(whole.acceptance, shown?.files ?? []).length > 0;
  const needsPrivate = privateDelivery && whole.status === "delivered" && !current?.result;
  const cut = !!shown?.textTruncated || needsPrivate;
  const blocked = approveBlocked(complete, record, shown?.verified ? shown.hash : null, !!current?.result, missingFile, cut);
  const holdText = (cut || !shown?.verified || quote?.textAsFile === true || missingFile) && blocked !== null;
  const buying = job.role === "buying";
  const request = isRequest(job);
  const plain = !asking && !turningDown && !disputing;
  // rt15-a 2: a held job's row read $0.00 while its room worked; the reward is the job's own.
  const price = marketDollars(useHeldPrice(job, workAsks));
  const ratingCost = marketDollars(job.ratingCost);
  // A cancel, the person's or the automatic one, may still come: say what the first one costs.
  const refundQuote = cancellationQuote(job, whole, read.state);
  // Nobody took the job. The button stands there while the figures are read, also when the wallet could not read them now:
  // it looks again by itself, and the row brings what it found.
  const cancelUnread = refundQuote === null && buying && !job.terms?.contest && !!job.task &&
    (job.status === "starting" || job.status === "waiting") &&
    (complete ? whole.refundUnread === true : job.canRefund || job.refundUnread === true);
  const recordNote =
    buying && (job.status === "waiting" || job.status === "working" || job.status === "changes_requested")
      ? firstRecordSentence(job, "either")
      : null;
  /** Whether the open decision already has its words that were not sent (or a draft's). */
  const filled = useRef(false);
  const edited = useRef(false);
  const lastKept = useRef<string | undefined>(undefined);
  const [noteError, setNoteError] = useState("");
  // Before the wallet supplies the claim and round, keep edits only for
  // this exact row. Move them to the confirmed delivery on the first read.
  const deliveryRow = JSON.stringify([job.id, job.task, job.result?.hash, job.autoApproveAt, job.reviewEndsAt]);
  const [pendingKey, setPendingKey] = useState<string>();
  const decision = asking ? "change" : turningDown ? "reject" : disputing && !hasDisputeReceipt ? "dispute" : null;
  const terms = decision && record?.termsAvailable && quote?.actions.includes(decision) ? quote : null;
  // Keep the draft with its original submission until the person edits it
  // on a new one. Merely seeing a fresh quote must never replace their text.
  const [boundKey, setBoundKey] = useState<string>();
  const noteKey = asking && scope ? boundKey ?? (pendingKey === deliveryRow ? pendingKey : null) : null;
  const keepNote = async (text: string) => {
    if (!scope || !noteKey) return true;
    const target = text && boundKey && terms ? changeKey(job, terms) : noteKey;
    if (target !== noteKey) {
      setBoundKey(target);
      setPendingKey(undefined);
    }
    const revision = crypto.randomUUID();
    try {
      await editBook(scope, book => {
        const changes = book.changes ??= {};
        // An unsuccessful edit leaves this window's previous revision on disk.
        // Never clear a more recent edit from a different window.
        const ours = (key: string) => changes[key]?.revision === lastKept.current;
        if (text && (changes[target] ? !ours(target) : target === noteKey && lastKept.current !== undefined &&
            !(pendingKey && ours(pendingKey)))) throw new Error("The note changed.");
        if (boundKey && pendingKey && ours(pendingKey)) delete changes[pendingKey];
        if (target !== noteKey && ours(noteKey)) delete changes[noteKey];
        if (text) changes[target] = { jobId: job.id, text, at: Date.now(), revision };
        else if (ours(noteKey)) delete changes[noteKey];
      });
      lastKept.current = text ? revision : undefined;
      setNoteError("");
      return true;
    } catch {
      setNoteError(text ? "Market could not keep this note. Copy it before closing." : "Market could not clear this note. Try again.");
      return false;
    }
  };
  useEffect(() => {
    if (!scope || !noteKey) return;
    // Move the committed edit once. Replaying a window's text on a late
    // terms reply could overwrite a later edit or undo another window's Cancel.
    if (filled.current && !edited.current) return;
    let active = true;
    let conflict = false;
    void editBook(scope, book => {
      const changes = book.changes;
      if (boundKey && pendingKey && changes?.[pendingKey]) {
        if (changes[noteKey]) { conflict = true; return; }
        changes[noteKey] = changes[pendingKey];
        delete changes[pendingKey];
      }
    }).then(book => {
      if (active && conflict && edited.current) setNoteError("Another window saved a different note. Copy this one before closing.");
      const saved = book.changes?.[noteKey];
      if (!active || filled.current || edited.current || saved?.jobId !== job.id) return;
      filled.current = !!boundKey;
      lastKept.current = saved.revision;
      setNote(saved.text);
    }, () => { if (active) setNoteError("Market could not read this note."); });
    return () => { active = false; };
  }, [scope, noteKey]);
  useEffect(() => {
    if (!asking) return;
    if (job.status !== "delivered" || (!boundKey && pendingKey !== deliveryRow)) {
      setAsking(false);
      setNote("");
    } else if (!boundKey && terms) setBoundKey(changeKey(job, terms));
  }, [asking, job, terms, boundKey, pendingKey, deliveryRow]);
  const begin = (decision: ReviewAction, draft?: Pick<ReviewDraft, "note" | "attachments">): void => {
    action.clear();
    setPendingKey(deliveryRow);
    setAsking(decision === "change");
    setTurningDown(decision === "reject");
    setDisputing(decision === "dispute");
    const quote = record?.termsAvailable && record.quote?.actions.includes(decision) ? record.quote : null;
    setBoundKey(decision === "change" && quote ? changeKey(job, quote) : undefined);
    // Opened before its terms could be read, the decision reads them now and takes them when they come (0.1.22 K).
    if (quote === null && record !== undefined) retry();
    // A decision the wallet knows was not sent opens with the note and files it had, to send again as they were.
    const words = draft ?? (unsent?.action === decision ? unsent.review : undefined);
    filled.current = words !== undefined;
    edited.current = false;
    lastKept.current = undefined;
    setNoteError("");
    setNote(words?.note ?? "");
    setReferences(words?.attachments ?? []);
    setFiles([]);
    setPublicNote(false);
  };
  // Opened before the record came, a decision takes its words that were not sent when the record brings them,
  // once, and only while the person has written nothing of their own.
  useEffect(() => {
    if (decision === null || filled.current || unsent?.action !== decision || !unsent.review) return;
    filled.current = true;
    if (note.trim() === "" && references.length === 0) {
      setNote(unsent.review.note);
      setReferences(unsent.review.attachments);
    }
  }, [decision, unsent, note, references]);
  // Files chosen for a note live in the file field. When it leaves the screen (the job is closed, or the
  // decision is put away) the field comes back empty, so the chosen files go with it.
  const fileField = open && decision !== null;
  useEffect(() => { if (!fileField) setFiles([]); }, [fileField]);
  // The marketplace takes stars only for a price in SOL, as `canRate` says once the job is paid.
  const ratingOffered = open && features.includes("money-operations") && job.canApprove && whole.result !== null && job.kind === "hire" && !job.price.mint && !job.terms?.contest && plain && record?.quote?.canPay === true;
  const reviewQuoteId = record?.quote?.id;
  // Stars reviewed on another card (an earlier delivery's quote, or before the job was closed) are dropped.
  useEffect(() => { if (!ratingOffered) setStars(null); }, [ratingOffered, reviewQuoteId]);
  useEffect(() => { setStars(null); }, [job.id, reviewQuoteId]);
  const rating = shownRating(stars, ratingOffered, job.id, reviewQuoteId, now);
  // The stars the person picked stay picked while the same delivery is re-read and its review quote
  // renewed (rt8-a 4: the pick went back to "No rating" 2 s later). Closing the job, opening a decision,
  // or a new delivery puts them away.
  const pickFor = `${job.id}/${job.result?.hash ?? ""}`;
  const pickKept = open && plain && job.canApprove;
  const [pick, setPick] = useState<{ readonly key: string; readonly score: number } | null>(null);
  useEffect(() => { if (!pickKept) setPick(null); }, [pickKept]);
  const picked = pick !== null && pick.key === pickFor ? pick.score : 0;
  const decisionQuote = plain ? record?.quote : terms;
  // Money the payer does not have is said before the press, with the way to add it (rt12-a bug 1).
  const short = decision !== null && decision !== "change" && terms ? reviewShortfall(decision, terms, payers) : null;
  // 0.1.23: a delivery nothing can be read for (never published, or not what was recorded) is turned down or sent
  // back without reading it, never paid (`decidedUnread`, `decisionReady`).
  const unread = decidedUnread(whole);
  const asksPublicNote = record?.notesNeedConsent === true;
  const ready = decisionReady({ decision, short, terms, currentQuoteId: record?.quote?.id, note, complete,
    shownHash: whole.result?.hash ?? null, unread, noteAgreed: publicNote || !asksPublicNote });
  // The estimate for a revised deadline moves with the clock. It is not the
  // review deadline. Likewise, a dollar conversion is not a new fee.
  const facts = open && decisionQuote && record?.termsAvailable ? {
    costs: JSON.stringify([job.price, decisionQuote.fee, decisionQuote.maximumPriorityFee, decisionQuote.rejectionTotal,
      decisionQuote.rejectionRent, decisionQuote.disputeTotal, decisionQuote.disputeRent, decisionQuote.bond].map(amountKey)),
    payer: JSON.stringify([job.agentId, decisionQuote.payer ?? whole.approvalInMarket ?? job.approvalInMarket]),
    recipient: JSON.stringify([job.provider, decisionQuote.treasury]),
    deadline: JSON.stringify([decisionQuote.reviewEndsAt, decisionQuote.reviewWindowSeconds, job.autoApproveAt,
      job.reviewEndsAt, job.turnDown?.disputeEndsAt, job.marketplaceDeadline]),
    delivery: JSON.stringify([job.task, hash, decisionQuote.deliveryHash, decisionQuote.claim,
      decisionQuote.claimGeneration, decisionQuote.submissionCount, decisionQuote.submissionBound, replacement, whole.result?.text, whole.result?.files]),
  } : null;
  const changes = useQuoteChanges(open ? decision ?? (job.canApprove ? "pay" : null) : null, facts);
  // A refusal belongs to the balance at the press. Older quotes omit the
  // payer, so use the job owner for recovery only, never to authorize a send.
  const fromMain = buying && (whole.approvalInMarket ?? job.approvalInMarket ?? !job.agentId);
  const payer = payers.find(p => quote?.payer ? p.address === quote.payer : p.agentId === (fromMain ? null : job.agentId || null));
  const debit = decisionQuote && (decision ? reviewTotal(decision, decisionQuote)
    : rating ? add(decisionQuote.fee, rating.maximumDebit) : decisionQuote.fee);
  const feePayer = payer ? (payer.agentId === null ? "your main balance" : `${payer.name}'s own money`)
    : quote?.payer || (fromMain ? "your main balance" : agentName ? `${agentName}'s own money` : "the agent's balance");
  const payLabel = approveAndPayLabel(price ?? exactAmount(job.price), rating);
  const payButton = plain && debit && quote?.canPay
    // With stars chosen the sum holds their cost too, so it is not called a fee.
    ? paymentLabel(`${payLabel} · ${rating ? "with the fee" : "fee"} ${limitWords(reviewAmount(debit))} from ${feePayer}`,
        `${exactAmount(job.price)} held, up to ${exactAmount(debit)} now`)
    : { children: payLabel };
  const funds = useFundingScope(action, payer, debit ?? undefined, disputing ? terms?.bond : undefined, true);
  // Hashing the rendered text or reading attachments can outlive the card.
  const held = stale || staleRowKey(job, whole, read.state) !== null;
  const review = open && !held && quote && facts && (plain ? !blocked : ready)
    ? JSON.stringify([deliveryKey, quote.id, facts, quote.dailyLimitCents, rating, decision,
        current?.result?.text, current?.result?.files]) : null;
  const currentReview = useCurrentQuote(review);
  const checkReview = () => {
    if (!currentReview() || Date.now() >= validUntil) throw new Error("The delivery or costs changed. Review them again.");
  };
  // Several deliveries wait open below each other. When one is paid the next one moves up, and the pointer still rests there.
  const guard = useCardGuard(movedAt);
  /**
   * The delivery that the last press pays: until the job says it is paid, the payment failed, or the wallet offers it again
   * with new costs. That it cannot be paid for in between ("Payment is unavailable.") is no news.
   */
  const [paid, setPaid] = useState<{ readonly hash: string; readonly quote: string | undefined } | null>(null);
  const paying = paid !== null && paid.hash === job.result?.hash && job.canApprove && (action.busy || quote?.canPay !== true || quote.id === paid.quote);
  useEffect(() => {
    if (!paying || action.busy) return;
    // It went through, and the list has the paid job in a moment. If it has not, the card says again what it knows.
    const late = setTimeout(() => setPaid(null), 20_000);
    return () => clearTimeout(late);
  }, [paying, action.busy]);
  const pay = (): void => {
    if (!guard.take()) return;
    setPaid(job.result?.hash ? { hash: job.result.hash, quote: quote?.id } : null);
    void action.run(approve, funds).then(ok => { if (!ok) setPaid(null); });
  };
  const approve = async (): Promise<unknown> => {
    // The button always answers: what keeps it from paying is said on the card (a tester's test of 0.1.16).
    const why = blocked;
    if (why !== null) {
      if (why.reread) retry();
      throw new Error(why.text);
    }
    const quoteId = record!.quote!.id;
    const params = { jobId: job.id, quoteId, ...await shownDelivery(job.id, quote!, shown!) };
    checkReview();
    // A refusal can arrive before the list changes. Refresh only the terms,
    // leaving a new payment to a fresh press.
    const refused = (error: unknown): never => {
      if (!termsReading && error instanceof MarketError && ["NOT_ALLOWED", "PRICE_CHANGED", "NOT_ENOUGH_MONEY"].includes(error.code)) retry();
      throw error;
    };
    if (rating === null) return marketCall("jobs.approve", params).catch(refused);
    // The card shows these stars and their cost. If that quote ran out this instant, pay nothing and say so.
    if (shownRating(stars, ratingOffered, job.id, quoteId, Date.now())?.id !== rating.id) {
      setStars(null);
      throw new Error("The rating quote expired. Review the rating cost again, or choose No rating.");
    }
    return ratingCall("jobs.approve", { ...params, rating: rating.score, ratingQuoteId: rating.id }).catch(refused);
  };
  // A private delivery is read with its own buttons on the job, never from the delivery store.
  // A delivery still read first (not fetched yet, or not reachable just now): looked for again at once.
  const waitsForDelivery = buying && (asking || turningDown) && whole.status === "delivered" && whole.result === null && !unread && !privateDelivery;
  const lookAgain = (): void => { void action.run(() => marketCall("jobs.get", { jobId: job.id })); };
  const confirm = (): void => {
    if (!decision || !terms || !ready) return;
    void action.run(async () => {
      try {
        const evidence = await readReviewFiles(files);
        checkReview();
        await marketCall("jobs.confirmReview", { jobId: job.id, review: {
          action: decision, quoteId: terms.id, note: note.trim(), attachments: references, files: evidence,
          ...(asksPublicNote && { publicNote: true as const }),
        } });
        if (decision === "change" && !await keepNote("")) setNoteError("Sent. Market could not clear the saved note.");
      } catch (error) {
        retry();
        if (decision !== "change") throw moneyShortText(error, job, decision === "reject" ? "turn-down" : "dispute", agentName);
        throw error;
      }
    }, funds).then(ok => {
      if (ok) { setTurningDown(false); setDisputing(false); setAsking(false); retry(); }
    });
  };
  const refund = () => action.run(() => sendRefund(job, agentName));
  const status = seen.status === "delivered" && !seen.requiredFileNotice && quote?.fileChangeAt !== undefined && quote.deliveryHash === hash
    ? `Without an answer, Market asks for changes from ${whenWords(quote.fileChangeAt)}.` : jobStatusText(seen);

  return (
    <li className={`market-job${open ? " open" : ""}`} ref={row}>
      <button type="button" className={reviewRowWarning(seen, now) ? "market-job-row market-warn" : "market-job-row"} aria-expanded={open} aria-controls={panelId} onClick={() => { setOpen(!open); show(); }}>
        <span className={`market-status market-status-${statusTone(seen, now)}`}>{statusLabel(seen, now)}</span>
        <span className="market-job-main">
          <strong>{jobTitle(job.title)}</strong>
          <span className="market-muted">{workingJobText(seen, workAsks, status, now)}</span>
          <ReviewTimeLeft job={seen} now={now} />
          {sellerRowStars(job) !== null && <span className="market-muted market-row-stars">{sellerRowStars(job)}</span>}
        </span>
        <span className="market-job-price">{price}
          {buying && job.price.mint === USDC_MINT && (whole.approvalInMarket !== undefined || !job.agentId) &&
            <span className="market-muted"> from {fromMain ? "your main balance" : agentName ? `${agentName}'s own money` : "the agent's balance"}</span>}
        </span>
        <svg className="market-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      {open && (
        <fieldset className="market-job-panel" id={panelId} disabled={held}>
          {features.includes("child-hires") && <SupplierTimeline job={job}/>}
          {"modelUsage" in whole && whole.modelUsage != null && <JobMargin
            usage={whole.modelUsage as import("react").ComponentProps<typeof JobMargin>["usage"]}
            credit={(whole as JobView & {settledSellerCredit?: JobView["price"] | null}).settledSellerCredit ?? null}/>}
          <Steps job={seen} now={now} />
          <WholeJobNote state={read.state} onRetry={read.retry} />
          <p className="market-muted market-job-when">
            {!buying ? "Taken" : !publicationKnown(whole) || ["starting", "needs_approval", "failed", "declined", "refunded", "problem"].includes(whole.status)
              ? "Created" : request ? "Posted" : "Hired"} {timeAgo(jobStartedAt(whole), now)}
            {agentName !== null ? ` by ${agentName}` : ""}
          </p>
          {whole.request && (
            <>
              <h4>{buying ? "You asked for" : "The request"}</h4>
              <blockquote className="market-request">{shownWords(whole.request)}</blockquote>
            </>
          )}
          <JobPartiesView job={whole}/>
          {features.includes("private-job-inputs") && whole.task && <>
            <ExchangeThread job={whole} features={features} refresh={refresh}/>
            {whole.role === "buying" && whole.status === "delivered" && <BuyerEvidence key={deliveryKey} job={whole} literal={replacement || missingFile} refresh={refresh}/>}
            {whole.role === "buying" && privateDelivery && (whole.status === "delivered" || whole.status === "paid") &&
              <CollectedDelivery key={"collect-" + deliveryKey} job={whole} refresh={refresh}
                onRead={result => setDelivery({ key: deliveryKey, result })}/>}
          </>}
          <JobAcceptance job={whole} />
          {whole.terms?.contest && (complete || whole.contestQuote || whole.contestEntries?.length) ? <ContestEntries key={whole.id} job={whole} payers={payers} fileReview={features.includes("file-review")} refresh={refresh} names={walletNames} /> : null}
          {!buying && job.status === "delivered" && !whole.terms?.contest && (
            <p className="market-muted">Your agent delivered this job. It is paid when the buyer approves it.</p>
          )}
          {shown && (!buying || !privateDelivery) && (buying || shown.text !== null || shown.uri !== null || (shown.files ?? []).length > 0) && (
            <JobDelivery job={whole}
              review={record?.quote}
              result={shown}
              whole={current?.failed ? { failed: current.failed } : current && !current.result ? "reading" : "idle"}
              onWhole={() => loadText(readWholeDelivery(job.id, hash, replacement))} />
          )}
          {/* 0.1.23: a delivery that is there but cannot be read says why where it would be, never only its fingerprint. */}
          {buying && whole.status === "delivered" && whole.result === null && !whole.terms?.contest &&
            <DeliveryUnread job={whole} privateDelivery={privateDelivery} onTryAgain={lookAgain} busy={action.busy} />}
          {buying && ("finalMissingFile" in whole && whole.finalMissingFile === true
            ? <p className="market-warn">{whole.deliveryRead?.autoTurnDown
              ? "Keep the app open. If the file is still missing, Market can turn this down in the last 3 hours. It cannot do so while closed."
              : "Decide before review ends. This delivery can be paid if you do nothing."}</p>
            : <DeliveryReadWarning job={whole} />)}
          <TurnDownFacts job={job} now={now} />
          {features.includes("worker-waiver-v1") && plain && !hasDisputeReceipt && !paused && !stale &&
            !record?.draft && seen.role === "working" && seen.canDispute && seen.turnDown?.disputable &&
            !seen.turnDown.disputed && <AcceptTurnDown key={scope + job.id + seen.turnDown.disputeEndsAt}
              job={seen} now={now} busy={action.busy} run={action.run} />}
          {recordNote !== null && <p className="market-muted">{recordNote}</p>}
          {record && <ReviewHistory jobId={job.id} record={record} retry={retry} showGaps={showGaps} again={tryAgain} />}
          {record === null && showGaps && <p role="status">Review details are unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
          {job.canApprove && plain && !record?.quote && (termsReading || record === undefined) &&
            <p className="market-muted"><MarketTicker text="reading the costs" /></p>}
          {job.canApprove && plain && !changed && record?.termsAvailable === false && !paused && !termsReading && <p className="market-muted" role="status">{TERMS_UNREAD}</p>}
          {checkingFiles && plain && <p className="market-muted" role="status">
            {CHECKING_FILES} {paused && !termsReading && <button type="button" className="market-link" disabled={action.busy} onClick={retry}>Check the delivery again</button>}
          </p>}
          {job.canApprove && plain && holdText && quote?.canPay && <p className="market-warn" role="status">
            {needsPrivate ? "Collect the private delivery and read it before paying." : blocked.text}
          </p>}
          {paymentBlocked && plain && !paying && <p className="market-muted" role="status">
            {changed ? "The delivery or costs changed." : quote?.paymentBlockedReason ?? "Payment is unavailable."} <button type="button" className="market-link" disabled={action.busy} onClick={retry}>Check the delivery again</button>
          </p>}
          {plain && record?.draft && <button type="button" className="market-button" disabled={!complete}
            onClick={() => begin(record.draft!.action, record.draft!)}>Review chat draft</button>}
          {changes && decisionQuote && <ReviewUpdate changes={changes} action={decision} quote={decisionQuote} job={job} payers={payers} />}
          {decision && <>
            <label className="market-field">
              <span>{asking ? "What should change?" : turningDown ? "Why are you turning this down?" : "What evidence supports your dispute?"}</span>
              <textarea autoFocus value={note} disabled={action.busy} maxLength={2000} rows={3} onChange={event => {
                edited.current = filled.current = true;
                setNote(event.target.value);
                if (asking) void keepNote(event.target.value);
              }} />
            </label>
            <label className="market-field"><span>Attach public evidence or input files</span>
              <input type="file" multiple accept=".txt,.md,.json,.csv,.png,.jpg,.jpeg,.gif,.webp,.pdf,.zip"
                onChange={event => setFiles(Array.from(event.target.files ?? []))} />
            </label>
            <small>Anyone with the address can read these notes and files. Up to eight files, 256 KB total.</small>
            {privateDelivery && <p className="market-warn">This job is private. This note and its files are not, so leave private details out.</p>}
            {asksPublicNote && <PublicNoteConsent agreed={publicNote} disabled={action.busy} onChange={setPublicNote} />}
            {disputing && <small>Market publishes the note and new files once the dispute is confirmed.</small>}
            {references.map(file => <p className="market-delivery-address" key={file.uri}>{file.uri} · {file.hash}</p>)}
            {terms && <ReviewTerms action={decision} quote={terms} job={job} payers={payers} />}
            {terms === null && (termsReading
              // The wallet may take up to 40 s for them on AgenC's connection (0.1.22 K): said on the ticker line.
              ? <p className="market-muted"><MarketTicker text="reading the costs" /></p>
              : !(paused && !record?.termsAvailable) && <p className="market-muted" role="status">{decisionTermsWords(record, decision)}</p>)}
            {short !== null && <ReviewNeedsMoney short={short} refresh={() => { refresh(); retry(); }} />}
            {waitsForDelivery && <p className="market-muted" role="status">
              {unreadWaitLines(whole, now).join(" ")} <button type="button" className="market-link" disabled={action.busy} onClick={lookAgain}>Try again</button>
            </p>}
          </>}
          {noteError && <small role="alert">{noteError}</small>}
          {turningDown && <TurnDownWarning job={terms?.rejectionRent
            ? { ...job, firstRecordCost: terms.rejectionRent.lamports === "0" ? null : terms.rejectionRent } : job} />}
          {!buying && !hasDisputeReceipt && (
            <DisputeOffer key={review} job={terms && seen.turnDown ? { ...seen, turnDown: { ...seen.turnDown, bond: terms.bond } } : seen}
              agentName={payer?.name ?? agentName} now={now} confirming={disputing} busy={action.busy}
              canAsk={offered("dispute")} onAsk={() => begin("dispute")} canConfirm={ready}
              onConfirm={confirm}
              onCancel={() => { setDisputing(false); action.clear(); }} />
          )}
          <ActionError error={action.error} detail={action.detail} />
          {job.canApprove && plain && record?.quote?.canPay && <p>Put aside already: {reviewAmount(job.price)}. Network fee: {reviewAmount(record.quote.fee)}.</p>}
          {buying && decisionQuote && (decision === "change" || decision === "reject" || (plain && record?.quote?.canPay)) && <p>
            {decisionQuote.submissionBound ? `You decide about delivery ${decisionQuote.submissionCount} only.` : `You are reviewing delivery ${decisionQuote.submissionCount}.`}
          </p>}
          <div className="market-actions">
            {ratingOffered && record?.quote &&
              <BundledRating key={record.quote.id} jobId={job.id} value={rating} disabled={action.busy}
                picked={picked} onPick={(score) => setPick({ key: pickFor, score })}
                onChange={(quote) => { const reviewed = record.quote!.id; setStars(quote && { reviewQuoteId: reviewed, quote }); }} />}
            {/* Nothing is paid for a delivery the person cannot read here (`DeliveryUnread` says why). */}
            {job.canApprove && plain && shown !== null && (paying || (!paymentBlocked && (!record?.termsAvailable || record.quote?.canPay === true || checkingFiles))) && (
              <button key={review} type="button" className="market-button market-button-primary" disabled={paying || action.busy || !complete || record === undefined || checkingFiles || holdText}
                onClick={pay} {...(paying || action.busy ? { children: "Paying…" } : payButton)} />
            )}
            {guard.held && <CardReadyNote guard={guard} />}
            {job.canAskChanges && plain && offered("change") && (
              <button type="button" className="market-button" disabled={action.busy} onClick={() => begin("change")}>
                Ask for changes
              </button>
            )}
            {asking && (
              <>
                <button key={review} type="button" className="market-button market-button-primary" disabled={action.busy || !ready} onClick={confirm}>
                  {action.busy ? "Sending…" : "Send"}
                </button>
                <button type="button" className="market-button" disabled={action.busy} onClick={() => void action.run(async () => {
                  if (await keepNote("")) { setAsking(false); setNote(""); }
                })}>
                  Never mind
                </button>
              </>
            )}
            {job.canRefund && plain && job.status === "delivered" && offered("reject") && (
              <button type="button" className="market-button" disabled={action.busy || !complete}
                onClick={() => begin("reject")}>Turn it down</button>
            )}
            {onReview && plain && job.status === "needs_approval" && (
              <button type="button" className="market-button market-button-primary" onClick={onReview}>Review</button>
            )}
            {job.canRefund && plain && job.status === "needs_approval" && (
              <button type="button" className="market-button" disabled={action.busy}
                onClick={() => void refund()}>{request ? "Do not post" : "Do not hire"}</button>
            )}
            {refundQuote !== null && plain && (
              // The dialog lives outside the disabled fieldset. Drop it if the job changes or is held for a fresh read.
              <CancelJob key={JSON.stringify([held, job.task, job.status, job.price.mint, job.price.units ?? job.price.lamports, job.firstRecordCost?.lamports, refundQuote])}
                job={whole} refundQuote={refundQuote} agentName={agentName} disabled={held || action.busy} onConfirm={refund} />
            )}
            {cancelUnread && plain && <>
              <button type="button" className="market-button" disabled>Cancel and get the {request ? "reward" : "price"} back</button>
              {read.state === "reading" ? <span className="market-muted"><MarketTicker text="reading what comes back" /></span>
                : complete ? <span className="market-muted">What comes back could not be read yet. Market tries again by itself.</span>
                : <span className="market-warn">What comes back could not be read. <button type="button" className="market-link" onClick={read.retry}>Try again</button></span>}
            </>}
            {turningDown && (
              <>
                <button key={review} type="button" className="market-button market-button-danger" disabled={action.busy || !ready} onClick={confirm}>
                  {action.busy ? "Turning it down…" : "Yes, turn it down"}
                </button>
                <button type="button" className="market-button" disabled={action.busy} onClick={() => { setTurningDown(false); action.clear(); }}>
                  Never mind
                </button>
              </>
            )}
            {whole.receiptUrl !== null && (
              <button type="button" className="market-link" onClick={() => openWebAddress(whole.receiptUrl!)}>
                View the receipt
              </button>
            )}
            {held && !paying && job.status !== "paid" && <MarketTicker text="checking this job again" />}
          </div>
          <JobReceipt job={whole} own={!buying ? agentName ?? "your agent" : fromMain ? "your main balance" : agentName ? `${agentName}'s own money` : "the agent's own money"}>
            {whole.operatorPayment && <PayoutReceipt payment={whole.operatorPayment} />}
          </JobReceipt>
          <SellerStars job={whole} />
          {features.includes("money-operations") ? <PaidJobControls job={whole} refresh={refresh}/> : job.role !== "working" && (job.canRate || job.rating !== null) && (
            <div className="market-rate">
              <span>{job.rating !== null ? "Your rating" : "Rate this provider"}</span>
              <Stars value={job.rating} disabled={action.busy}
                {...(job.canRate ? { onPick: (score: number) => void action.run(() => marketCall("jobs.rate", { jobId: job.id, score })) } : {})} />
              {job.canRate && ratingCost !== null && (
                <span className="market-muted">Leaving a rating costs about {ratingCost}.</span>
              )}
            </div>
          )}
        </fieldset>
      )}
    </li>
  );
}

export function PayoutReceipt({ payment }: {
  payment: NonNullable<JobView["operatorPayment"]> & { credited?: Money; sellerCredited?: Money };
}) {
  const amount = (m: Money) => m.mint ? creditAmount(m) : <ExactAmount amount={m} />;
  return <dl className="market-costs" aria-label="Payout receipt">
    <div><dt>Operator</dt><dd>{payment.address}</dd></div>
    <div><dt>{payment.credited ? "Credited to operator" : "Paid to operator"}</dt><dd>{amount(payment.credited ?? payment.paid)}</dd></div>
    {!payment.paid.mint && <div><dt>Operator fee paid to seller</dt><dd>{amount(payment.forfeited)}</dd></div>}
    <div><dt>{payment.sellerCredited ? "Credited to seller" : "Total paid to seller"}</dt><dd>{amount(payment.sellerCredited ?? payment.sellerNet)}</dd></div>
  </dl>;
}

export function JobPartiesView({job}: {job: JobView & {parties?: import("../../../../vendor/agenc-wallet/business.js").JobParties}}) {
  const parties = job.parties;
  if (!parties) return null;
  // Addresses wait behind Details (real test 4); when it was claimed stays in the open.
  return <>
    {parties.claimedAt != null && <dl className="market-costs"><div><dt>Taken</dt><dd>{whenWords(parties.claimedAt)}</dd></div></dl>}
    <details className="market-details" data-market-job-parties="">
    <summary>Details</summary>
    <dl className="market-costs" style={{overflowWrap:"anywhere"}}>
    <div><dt>Buyer's address</dt><dd>{parties.creatorWallet}{parties.creatorProfile === "https://explorer.solana.com/address/" + parties.creatorWallet && <p><a href={parties.creatorProfile} target="_blank" rel="noreferrer">Buyer account</a></p>}</dd></div>
    {parties.workerRegistration && <div><dt>Worker registration</dt><dd>{parties.workerRegistration}
      {parties.workerProfile === "https://agenc.ag/agents/" + parties.workerRegistration &&
        <p><a href={parties.workerProfile} target="_blank" rel="noreferrer">Worker profile</a></p>}</dd></div>}
    {parties.workerWallet && <div><dt>Worker's address</dt><dd>{parties.workerWallet}</dd></div>}
  </dl>
  </details>
  </>;
}

export function MarketJobs({ selectedTask, data, role, onRole, focusJobId, onFocused, onFindSomeone, onReview, refresh }: {
  readonly data: MarketData;
  readonly role: "buying" | "working";
  readonly onRole: (role: "buying" | "working") => void;
  /** A job another screen wants shown, opened and scrolled to. */
  readonly selectedTask?: string;
  readonly focusJobId: string | null;
  readonly onFocused: () => void;
  readonly onFindSomeone: () => void;
  readonly onReview?: () => void;
  readonly refresh: () => void;
}) {
  const look = timelineEnabled();
  const jobs = role === "buying" ? data.buying : data.working;
  const scope = data.overview.main?.address ? data.overview.network + ":" + data.overview.main.address : undefined;
  const ended = JSON.stringify(data.jobsStale ? [] : data.buying.filter(job =>
    !data.staleJobIds?.has(job.id) && !isOpenJob(job)).map(job => job.id));
  useEffect(() => {
    if (!scope || ended === "[]") return;
    const finished = new Set<string>(JSON.parse(ended));
    void editBook(scope, book => {
      for (const [key, note] of Object.entries(book.changes ?? {}))
        if (finished.has(note.jobId)) delete book.changes![key];
    }).catch(() => { /* Storage is unavailable. Try again on the next visit. */ });
  }, [scope, ended]);
  // A job that came, went or changed moves the ones below it.
  const states = jobs.map(job => `${job.id} ${job.status}`).join(), shown = useRef(states), movedAt = useRef(-Infinity);
  useLayoutEffect(() => {
    if (shown.current && shown.current !== states) movedAt.current = performance.now();
    shown.current = states;
  }, [states]);
  const names = new Map(data.overview.agents.map((agent: AgentView) => [agent.id, agent.name]));
  const walletNames = walletNamesOf(data.overview);
  const payers = reviewPayers(data.overview);
  const list = jobs.length === 0 && data.jobsStale ? (
    <p className="market-muted" role="status">Waiting for the job list.</p>
  ) : jobs.length === 0 ? (
    <div className="market-empty">
      <p>
        {role === "buying"
          ? "Nothing yet. Hire someone, or ask your agent in a chat: find someone to write a haiku about my garden."
          : workingEmptyWords(data.overview.agents)}
      </p>
      {role === "buying" && (
        <button type="button" className="market-button market-button-primary" onClick={onFindSomeone}>
          See what is on offer
        </button>
      )}
    </div>
  ) : (
    <ul className="market-jobs">
      {jobs.map((job) => (
        <MarketBoundary key={JSON.stringify([scope, job.id])} what="This job" of={job} row>
        <JobRow scope={scope} features={data.overview.capabilities ?? []} job={job}
          stale={data.jobsStale || data.staleJobIds?.has(job.id)} agentName={names.get(job.agentId) ?? null} walletNames={walletNames}
          focused={job.id === focusJobId} onFocused={onFocused} onReview={onReview} refresh={refresh} recheckJobs={data.recheckJobs} payers={payers} workAsks={data.workAsks} movedAt={movedAt} />
        </MarketBoundary>
      ))}
    </ul>
  );
  return (
    <section className="market-section market-section-first" aria-labelledby="market-jobs-title">
      <div className="market-section-head">
        <h3 id="market-jobs-title">{role === "buying" ? "Jobs your agents are paying for" : "Jobs your agents are doing"}</h3>
        <div className="market-tabs" role="tablist" aria-label="Which jobs" onKeyDown={look ? tabListKeys : undefined}>
          <button type="button" role="tab" {...(look ? { id: "jobs-buying", "aria-controls": "jobs-list", tabIndex: role === "buying" ? 0 : -1 } : {})} aria-selected={role === "buying"} onClick={() => onRole("buying")}>
            Paying for{data.buying.length > 0 ? ` (${data.buying.length})` : ""}
          </button>
          <button type="button" role="tab" {...(look ? { id: "jobs-working", "aria-controls": "jobs-list", tabIndex: role === "working" ? 0 : -1 } : {})} aria-selected={role === "working"} onClick={() => onRole("working")}>
            Working on{data.working.length > 0 ? ` (${data.working.length})` : ""}
          </button>
        </div>
      </div>
      {role === "working" && <MarketWorkerJobs initialTask={selectedTask} supported={data.overview.capabilities?.includes("chosen-work") === true} ownDelivery={(data.overview.capabilities as readonly string[] | undefined)?.includes("own-delivery-v2") === true} agents={data.overview.agents} working={data.working} buying={data.buying} refresh={refresh} />}
      {look ? <div id="jobs-list" role="tabpanel" aria-labelledby={`jobs-${role}`}>{list}</div> : list}
    </section>
  );
}
