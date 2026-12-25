import type { PublicSelection } from "./PublicMarketEntry.js";
import { followMarketJob, selectMarketJob, whenMarketShown } from "../../market.js";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { useWaitingRows, WaitingForYou, WaitingList } from "./WaitingForYou.js";
import type { JobLink } from "../../../../vendor/agenc-wallet/business.js";
/**
 * Market: what your agents may spend, what they are buying, what they earn.
 *
 * Everything on this screen is written for someone who has never heard of a
 * wallet or a blockchain. Money is shown in dollars. A job's price is "held"
 * until you approve the delivery. The words escrow, lamport, signature and
 * transaction do not appear anywhere.
 *
 * Home, Hire and Jobs keep their own space. Notifications holds every
 * waiting request, with a count on the tab wherever the person is.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { tabListKeys } from "../../chatKeyboard.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { AGENC_LIMIT_LINE, REFRESH_SLOWER_LINE, WAITING_FOR_WALLET, type MarketPlaceUse, type WaitingDecision } from "../../../../shared/market.js";
import { whenWords } from "./plainWords.js";
import { balancesBusy, decideOfferAsk, marketCall, marketMessage, useMarketPanel, type MarketData } from "../../market.js";
import { MarketHire, useServices } from "./MarketHire.js";
import { MarketHome, type MarketProject } from "./MarketHome.js";
import { LockedMoney } from "./LockedMoney.js";
import { MarketIcon } from "./MarketIcon.js";
import { ReviewLimit } from "./JobReview.js";
import { MarketJobs, isOpenJob } from "./MarketJobs.js";
import { MarketTicker } from "./MarketTicker.js";
import { CARD_SETTLE_MS } from "./parts.js";
import { approvalResult, noteMarketAnswer } from "./chatCardRecords.js";
import { type KeptMarketPlace, keepMarketNotice, keepMarketPlace, keptMarketNotice, keptMarketPlace, subscribeMarketNotice } from "./openJobsMemory.js";
import { takeOutcomeWords, type MarketNotice } from "./takeWords.js";
import "../../../market.css";

export { ApprovalCard, OfferAskCard } from "./parts.js";
export type { MarketProject } from "./MarketHome.js";

type Place = KeptMarketPlace["place"];

const placeIcons: Record<Place, ReactNode> = {
  home: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z" />,
  hire: <><circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" /></>,
  jobs: <><rect x="2.5" y="7" width="19" height="13" rx="2.5" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12c5 2 13 2 18 0m-9 0v3" /></>,
  notifications: <path d="M5 10a7 7 0 0 1 14 0c0 3 .6 4.5 2 7H3c1.4-2.5 2-4 2-7m4.5 10a3 3 0 0 0 5 0" />,
};

function PlaceIcon({ place, size = 16 }: { place: Place; size?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {placeIcons[place]}
    </svg>
  );
}

const NO_PLACES: Readonly<Record<string, MarketPlaceUse>> = {};

/** A job in one of these has changed its service's record: paid, turned down and in review, or refunded. */
const RECORD_STATUSES: ReadonlySet<JobView["status"]> = new Set(["paid", "in_review", "refunded"]);

/**
 * What waits for the person in Notifications: a hire to say yes to, a
 * delivery to look at, and a buyer's turn-down of their agent's work that
 * they may still dispute before its time runs out. One open list, one row each
 * (`WaitingForYou.tsx`); the cards that ask open under their rows.
 */
export function NeedsYou({ data, onDecide, onDecideOffer, onLook, open = () => {}, refresh = () => {}, onNotice = () => {}, onHome = () => {} }: {
  readonly data: MarketData;
  readonly onDecide: (approvalId: string, approve: boolean) => Promise<void>;
  /** A change to one of an agent's services that waits for a yes. */
  readonly onDecideOffer: (askId: string, approve: boolean, quoteId?: string) => Promise<void>;
  readonly refresh?: () => void;
  readonly onNotice?: MarketNotice;
  readonly onLook: (job: JobView) => void;
  /** Opens a job a reminder or a restored backup names. */
  readonly open?: (link: JobLink) => void;
  /** Shows Home, where an agent's Earns switch is. */
  readonly onHome?: () => void;
}) {
  return <WaitingForYou data={data} onDecide={onDecide} onDecideOffer={onDecideOffer} onLook={onLook} open={open} refresh={refresh} onNotice={onNotice} onHome={onHome} />;
}

function Ready({ children, selection, data, offline, practice, practiceAvailable, chatAgentId, projects, agentPlaces, onNotice, refresh }: {
  readonly children: ReactNode;
  selection?: PublicSelection;
  readonly data: MarketData;
  /** Pause automatic service lookups while the panel has stale data. */
  readonly offline: boolean;
  readonly practice: boolean;
  /** Whether this build has practice money at all: an installed one has none. */
  readonly practiceAvailable: boolean;
  /** Where each of the person's own coding agents last used Market. */
  readonly agentPlaces: Readonly<Record<string, MarketPlaceUse>>;
  /** The agent every chat uses unless its project has one of its own. */
  readonly chatAgentId: string | null;
  readonly projects: readonly MarketProject[];
  readonly onNotice: MarketNotice;
  readonly refresh: () => void;
}) {
  // rt17-b 2: a chat and back opens Market where it was (Jobs > Working on with its open jobs), not on Home.
  const [place, setPlace] = useState<Place>(selection?.kind === "service" ? "hire" : selection ? "jobs" : keptMarketPlace()?.place ?? "home");
  const [role, setRole] = useState<"buying" | "working">(selection?.kind === "task" ? "working" : selection ? "buying" : keptMarketPlace()?.role ?? "buying");
  useEffect(() => keepMarketPlace({ place, role }), [place, role]);
  const [focusJobId, setFocusJobId] = useState<string | null>(null);
  // What is on offer is read the first time it is wanted, then kept.
  const [wantServices, setWantServices] = useState(false);
  // Read before Hire was opened when the app was idle (warmStart.ts), kept per network, and kept current while Hire is
  // on screen (0.1.23, `useServices`).
  const search = useServices(wantServices, undefined, data.overview.network, place === "hire", { follow: true, offline });
  const selectQuery = search.setQuery;
  useEffect(()=>{if (selection?.kind === "service") selectQuery(selection.id);},[selection,selectQuery]);
  useEffect(() => {
    if (place === "hire") return whenMarketShown(() => setWantServices(true));
  }, [place]);
  // A service's line says what buyers paid it, how they rated it and what was turned down. One of the person's own
  // jobs that ends or is rated changes that record, so the rows on screen are read again where they stand.
  const ownRecords = [...data.buying, ...data.working]
    .filter((job) => RECORD_STATUSES.has(job.status))
    .map((job) => `${job.id}:${job.status}:${job.rating ?? ""}`)
    .join(" ");
  const recordsSeen = useRef(ownRecords);
  const { refreshShown } = search;
  // Only rows on screen are asked (0.1.20 D4): a change seen while Hire is not shown is read when it is.
  const hireShown = place === "hire";
  useEffect(() => {
    if (recordsSeen.current === ownRecords || !hireShown) return;
    return whenMarketShown(() => {
      recordsSeen.current = ownRecords;
      refreshShown();
    });
  }, [ownRecords, refreshShown, hireShown]);

  const decide = useCallback(
    async (approvalId: string, approve: boolean) => {
      const { job } = await marketCall("approvals.decide", { approvalId, approve });
      refresh();
      // The card disappears from Notifications. A stale decision can return
      // a job answered elsewhere, so report only a confirmed decline.
      const approved = approvalResult(job);
      noteMarketAnswer(approvalId, approved);
      if (!approved) onNotice("Not approved. Nothing was spent.", "submitted");
    },
    [refresh, onNotice],
  );
  const decideOffer = useCallback(
    async (askId: string, approve: boolean, quoteId?: string) => {
      try {
        await decideOfferAsk(askId, approve, quoteId);
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  /** When Jobs last came to show a job by itself: after a hire, or from a notice. */
  const jobCameAt = useRef(-Infinity);
  const openLink = useCallback((link: Pick<JobView, "role"> & {jobId:string}) => {
    jobCameAt.current = performance.now();
    setRole(link.role); setFocusJobId(link.jobId); setPlace("jobs");
  }, []);
  const showJob = useCallback((job: JobView) => openLink({ role: job.role, jobId: job.id }), [openLink]);
  /**
   * After a hire the pointer still rests where "Hire" was. Until the page has gone to the new job, "Approve and pay" of
   * another one can stand there. So a press means nothing for a moment, as on a card that has only just appeared.
   */
  const tooSoon = (event: MouseEvent<HTMLElement>): void => {
    if (performance.now() - jobCameAt.current >= CARD_SETTLE_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const clearFocus = useCallback(() => setFocusJobId(null), []);
  const nav = useRef<HTMLDivElement>(null);
  const toTop = useCallback(() => {
    const panel = nav.current?.closest<HTMLElement>(".market-workspace-panel");
    if (panel) panel.scrollTop = 0;
  }, []);
  const visit = useCallback((target: Place) => {
    toTop();
    setPlace(target);
  }, [toTop]);
  // The button that asked can be on a tab that is hidden now: the keyboard goes on from the Notifications tab.
  useEffect(() => followMarketJob(link => {
    if (link !== "notifications") { openLink(link); return; }
    visit(link);
    nav.current?.querySelector<HTMLElement>('[id="market-tab-notifications"]')?.focus({ preventScroll: true });
  }), [openLink, visit]);
  const showHome = useCallback(() => visit("home"), [visit]);
  const { rows, count } = useWaitingRows({ data, refresh, onNotice, onDecide: decide, onDecideOffer: decideOffer,
    onLook: showJob, open: openLink, onHome: showHome });
  const open = data.buying.filter(isOpenJob).length + data.working.filter(isOpenJob).length;
  const places: readonly { readonly id: Place; readonly label: string; readonly count?: number }[] = [
    { id: "home", label: "Home" },
    { id: "hire", label: "Hire" },
    { id: "jobs", label: "Jobs", count: open },
    { id: "notifications", label: "Notifications", count },
  ];
  // Another place begins at its top, not where the last one was left. Jobs goes on to its job from there.
  // A button that leads to another place is hidden with its own: the keyboard goes on from the new place's tab.
  const shownPlace = useRef(place);
  useLayoutEffect(() => {
    if (shownPlace.current !== place) toTop();
    shownPlace.current = place;
    if (document.activeElement?.closest(".market-place[hidden]"))
      nav.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [place, toTop]);

  return (
    <>
      <div ref={nav} className="market-nav" role="tablist" aria-label="Market" onKeyDown={tabListKeys}>
        {places.map((entry) => (
          <button key={entry.id} type="button" role="tab" id={`market-tab-${entry.id}`} aria-selected={place === entry.id}
            tabIndex={place === entry.id ? 0 : -1} aria-controls={`market-place-${entry.id}`} onClick={() => visit(entry.id)}>
            <PlaceIcon place={entry.id} />
            <span className="market-nav-label">{entry.label}</span>
            {entry.count !== undefined && <span className="market-count" aria-live={entry.id === "notifications" ? "polite" : undefined}>
              {entry.count > 0 ? entry.count : null}
            </span>}
          </button>
        ))}
      </div>
      {children}
      {/* Keep drafts, opened jobs and approval cards mounted across tab changes. */}
      <div className="market-place" role="tabpanel" id="market-place-home" aria-labelledby="market-tab-home" hidden={place !== "home"}>
        <MarketHome data={data} practice={practice} practiceAvailable={practiceAvailable} chatAgentId={chatAgentId} projects={projects} places={agentPlaces} fee={search.fee}
          onWantFee={() => setWantServices(true)} onNotice={onNotice} refresh={refresh} />
      </div>
      {/* A press or a key in Hire is the person using it: the list goes on keeping current (`HIRE_FOLLOW_MS`). */}
      <div className="market-place" role="tabpanel" id="market-place-hire" aria-labelledby="market-tab-hire" hidden={place !== "hire"}
        onPointerDown={search.attend} onKeyDown={search.attend}>
        <MarketHire main={data.overview.main} key={data.overview.network + data.overview.main.address} walletScope={data.overview.network + ":" + data.overview.main.address} search={search} agents={data.overview.agents} chatAgentId={chatAgentId} offline={offline} rpcBusy={balancesBusy(data.overview)} usdcEnabled={data.overview.usdcEnabled} postCost={data.overview.postCost ?? null}
          shown={hireShown} refresh={refresh} onHired={showJob} onJobs={() => { setRole("buying"); visit("jobs"); }} />
      </div>
      <div className="market-place" role="tabpanel" id="market-place-jobs" aria-labelledby="market-tab-jobs" hidden={place !== "jobs"}
        onClickCapture={tooSoon}>
        <MarketJobs selectedTask={selection?.kind === "task" ? selection.id : undefined} data={data} role={role} onRole={setRole} focusJobId={focusJobId} onFocused={clearFocus}
          onFindSomeone={() => visit("hire")} onReview={() => visit("notifications")} refresh={refresh} />
      </div>
      <div className="market-place" role="tabpanel" id="market-place-notifications" aria-labelledby="market-tab-notifications"
        hidden={place !== "notifications"} tabIndex={rows.length ? undefined : 0}>
        {rows.length ? <WaitingList rows={rows} /> : (
          <div className="market-inbox-empty">
            <PlaceIcon place="notifications" size={26} />
            <h3>You're all caught up</h3>
            <p>Approvals, deliveries and reminders will appear here.</p>
          </div>
        )}
      </div>
    </>
  );
}

function Notice({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="market-notice" role="status">
      <MarketIcon size={26} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** Market on its way: the app's ticker line where a spinner used to turn. */
function Waiting({ text }: { readonly text: string }) {
  return (
    <div className="market-notice market-notice-waiting">
      <MarketTicker text={text} />
    </div>
  );
}

export function DecisionWaits({ waits, data }: { waits: readonly WaitingDecision[]; data: MarketData | null }) {
  return <div className="market-banner" role="status">
    <div>
      <strong>The Market update is waiting for an answer.</strong>
      {waits.map(({ action, jobId, since }, i) => {
        const job = jobId && (data?.buying.find(job => job.id === jobId) ?? data?.working.find(job => job.id === jobId));
        return <p key={i}>{action}{job ? ` for “${jobTitle(job.title)}”` : ""}.
          {since === null ? " Start time unknown." : ` Waiting since ${whenWords(since)}.`}</p>;
      })}
      <p>Check Jobs or USDC credits on Home before trying again. If the wait continues after paid work ends, restart your computer.</p>
    </div>
  </div>;
}

export function MarketPane({ projects = [] }: { readonly projects?: readonly MarketProject[] } = {}) {
  const { host, data, loadError, refresh, setNetwork, retry } = useMarketPanel();
  /** The money being switched to, while it opens. */
  const [selection, setSelection] = useState<PublicSelection>();
  const [switching, setSwitching] = useState<"mainnet" | "sandbox" | null>(null);
  // Said above everything, and kept while Market restarts underneath it, and while Market is away (0.1.23).
  const notice = useSyncExternalStore(subscribeMarketNotice, keptMarketNotice, keptMarketNotice);
  useEffect(() => {
    if (!notice?.take || data === null) return;
    const said = takeOutcomeWords(notice.take, data);
    if (said !== null) keepMarketNotice(said);
  }, [data, notice]);
  const practice = host.network === "sandbox";
  // Older wallet services have only the read-limit signal from the host.
  const { sendPause: pause, standIn } = (data?.overview ?? {}) as {
    sendPause?: { resetAt: number; message: string };
    /** The connection in Settings is away, and another one steps in: AgenC's for the person's own, Solana's public one for AgenC's. */
    standIn?: { message: string };
  };
  const resetAt = pause?.resetAt;
  const [, wake] = useState(0);
  useEffect(() => {
    if (!resetAt || resetAt <= Date.now()) return;
    const timer = setTimeout(() => wake(n => n + 1), resetAt - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [resetAt]);
  const sendPaused = !practice && pause && pause.resetAt > Date.now();
  // Whoever steps in goes on when the day's calls on AgenC's connection are used up.
  const limitLine = sendPaused ? pause.message : host.agencLimitReached && !standIn ? AGENC_LIMIT_LINE : null;
  const offline = host.status === "ready" && data !== null && (data.overview.offline || loadError !== null);
  const busy = offline && balancesBusy(data.overview);
  const switchTo = (network: "mainnet" | "sandbox"): void => {
    if (network === host.network) return;
    setSwitching(network);
    void setNetwork(network).finally(() => setSwitching(null));
  };

  const messages = (
    <>
      {limitLine && !practice ? (
        <p className="market-subtitle market-subtitle-limit" role="status">
          {limitLine}{offline && sendPaused ? " Balances may be out of date." : ""}
        </p>
      ) : busy ? (
        <p className="market-subtitle">The connection is at its limit for a moment. Amounts may be a little old.</p>
      ) : (
        <p className="market-subtitle">
          {host.refreshesSlower === true && !practice ? `${REFRESH_SLOWER_LINE} ` : ""}
          {data?.overview.offline
            ? "The network cannot be reached."
            : offline
              ? "Showing the last known dollar amounts."
              : standIn && !practice ? standIn.message : "Hire agents, track jobs and manage spending."}
          {data !== null && data.overview.solUsd !== null && !practice && !offline
            ? " Dollar amounts are estimates at today's rate."
            : ""}
        </p>
      )}

      {!practice && host.status === "ready" && !!host.waitingDecisions?.length &&
        <DecisionWaits waits={host.waitingDecisions} data={data} />}
      {!practice && host.status === "ready" && host.message &&
        !(host.waitingDecisions?.length && host.message === WAITING_FOR_WALLET) && <div className="market-banner" role="status">
        <span>Market update. {marketMessage(host.message)}</span>
        {data && !data.jobsStale && data.working.filter(job => !data.staleJobIds?.has(job.id) &&
          (job.status === "working" || job.status === "changes_requested" || job.sending ||
            data.workAsks?.some(q => q.action !== "claim" && q.agentId === job.agentId && q.job.task === job.task)))
          .map(job => <button key={job.id} type="button" className="market-link" onClick={() => selectMarketJob({ role: "working", jobId: job.id })}>
            Open {jobTitle(job.title)}</button>)}
      </div>}
      {notice !== null && (
        <div className="market-banner" role="status">
          <span>{notice.text}</span>
          <button type="button" className="market-close" aria-label="Dismiss" onClick={() => keepMarketNotice(null)}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" />
            </svg>
          </button>
        </div>
      )}
    </>
  );

  return (
    <div className="market-workspace">
      <header className="market-header">
        <div className="market-heading">
          <MarketIcon />
          <h1>Market</h1>
          {practice && <span className="market-chip">practice money</span>}
          {offline && !sendPaused && <span className="market-warn" role="status">{busy ? "Busy" : "Offline"}</span>}
        </div>
        {/* Practice chosen on a build that cannot run it still needs the way back to real money. */}
        {(host.practiceAvailable || practice) && (
          <div className="market-mode" role="group" aria-label="Which money to use">
            <button type="button" aria-pressed={!practice} disabled={switching !== null || host.status === "starting"} onClick={() => switchTo("mainnet")}>
              Real money
            </button>
            <button type="button" aria-pressed={practice} disabled={switching !== null || host.status === "starting"} onClick={() => switchTo("sandbox")}>
              Practice
            </button>
          </div>
        )}
      </header>
      {(host.status !== "ready" || !data) && messages}
      {host.status === "ready" && data !== null ? (
        <ReviewLimit.Provider value={!standIn && (host.agencLimitReached === true || host.refreshesSlower === true)}>
          <Ready selection={selection} key={host.network} data={data} offline={offline} practice={practice} practiceAvailable={host.practiceAvailable} chatAgentId={host.agentId} projects={projects} agentPlaces={host.places ?? NO_PLACES}
            onNotice={keepMarketNotice} refresh={refresh}>
            {messages}
          </Ready>
        </ReviewLimit.Provider>
      ) : host.status === "unavailable" ? (
        <Notice title="Market is not available here">
          <p>{host.message && marketMessage(host.message)}</p>
        </Notice>
      ) : host.status === "error" ? (
        <Notice title="Market could not start">
          <p>{host.message && marketMessage(host.message)}</p>
          {host.locked ? (
            <LockedMoney locked={host.locked} retry={() => void retry()} onNotice={keepMarketNotice} refresh={refresh} />
          ) : (
            <button type="button" className="market-button market-button-primary" onClick={() => void retry()}>
              Try again
            </button>
          )}
        </Notice>
      ) : loadError !== null ? (
        <Notice title="Market did not answer">
          <p>{marketMessage(loadError)}</p>
          <button type="button" className="market-button market-button-primary" onClick={refresh}>
            Try again
          </button>
        </Notice>
      ) : (
        <Waiting text={switching === "sandbox" ? "switching to practice money" : switching === "mainnet" ? "switching to real money" : "opening market"} />
      )}
    </div>
  );
}
