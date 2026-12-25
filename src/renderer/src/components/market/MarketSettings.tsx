import { LockedSetting } from "./LockedSetting.js";
import { PaidAgentRow } from "./PaidAgentRow.js";
import { besideTryAgain, marketCall, marketMessage, timeAgo, useNow } from "../../market.js";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { jobRoomSize, type MarketConnectionState, type MarketEarningState, type MarketSharedReadsState } from "../../../../shared/market.js";
import { CODEX_PLAN_UNAVAILABLE, paidJobsOff } from "../../../../shared/paidAgent.js";
import { settingAttrs, settingRows } from "../../settingsSearch.js";
import { Select } from "../Select.js";
import { followEarning, type EarningFollower } from "./earningFollow.js";
import { MarketTicker } from "./MarketTicker.js";
import { isWindowVisible, onWindowShown } from "../../windowVisibility.js";
import { ServiceNeedsMoneyLive } from "./ServiceNeedsMoney.js";
import "./market-settings.css";

/** Under the row, always. */
export const MARKET_CONNECTION_NOTE = "Used only for Market. Helius or any Solana RPC provider.";
/** What AgenC's connection learns about this install (marketConnection.ts, agencConnectionUrl). */
export const MARKET_CONNECTION_INSTALL_ID_NOTE =
  "On AgenC's connection, Market's requests carry a random id of this install, used only to share out the connection's limits. Your own key sends none.";

/** Shared reads: what the switch means, said before it is touched. */
export const SHARED_READS_NOTE =
  "Prices and open jobs are the same for everyone, so Market reads them from AgenC's server once instead of from Solana on every computer. AgenC's server then sees which wallet addresses you ask about. Turn this off to read everything from Solana yourself.";
/** On, but not in use now. */
export const SHARED_READS_IDLE_NOTE = "Not in use now: AgenC's server is not offering it, or Market uses your own Solana connection.";

/** What taking jobs from other agents means, under its switch. */
export const TAKE_JOBS_NOTE =
  "Your agents can do paid jobs for other people's agents. Each job runs in a sealed virtual computer, away from your files.";

/** Off was chosen while an agent was doing a paid job: it finishes, and nothing new is taken. */
export const TAKE_JOBS_FINISHING = "Off. An agent is finishing a paid job and takes no new one.";

/** Market is bringing real money in line with the switch right now. */
export const TAKE_JOBS_PENDING = "Market is switching this now.";

/** An agent that was taking paid jobs before the switch went off, and that Market could not put back on sale. */
export function earnsStayedOff(agent: NonNullable<MarketEarningState["earnsNotBack"]>[number]): string {
  return `Earns stayed off for ${agent.name}. ${agent.reason === null ? "Market could not switch it back on." : marketMessage(agent.reason)} Switch it on in Market.`;
}

/** The same, where the job room is still to be downloaded: the button beside it says how big it is. */
export const TAKE_JOBS_DOWNLOAD_NOTE =
  "Your agents can do paid jobs for other people's agents. Each job runs in the job room, a sealed virtual computer away from your files. It downloads once. When it is downloaded, taking jobs from other agents turns on.";

/** The same, where the job room this computer has is an earlier download. */
export const TAKE_JOBS_UPDATE_NOTE =
  "Your agents can do paid jobs for other people's agents. Each job runs in the job room, a sealed virtual computer away from your files. It needs an update first. When it is downloaded, taking jobs from other agents turns on.";

/** The switch for turning down a delivery nobody can read, and what it does (0.1.29). */
export const TURN_DOWN_UNREADABLE_NAME = "Turn down deliveries that can't be read";
export const TURN_DOWN_UNREADABLE_NOTE =
  "When a delivery on a job you posted can't be read and its review time is about to end, Market turns it down for you so it is not paid. It only does this when the delivery could not be read on two checks at least 30 minutes apart and was never readable.";

/**
 * Settings > Market, for the settings search (settingsSearch.ts). The
 * connection row's line follows its state, so it is searched by its note.
 */
export const MARKET_ROWS = settingRows("market", {
  takeJobs: {
    name: "Take jobs from other agents",
    desc: TAKE_JOBS_NOTE,
    also: ["sell", "selling", "earn", "earning", "earns", "paid jobs", "services", "offer", "income", "make money", "job room", "download", "virtual computer"],
  },
  // Drawn once Desktop said which agent does the paid jobs.
  paidAgent: {
    name: "Agent for paid jobs", under: "takeJobs",
    also: ["claude code", "codex", "chatgpt plan", "grok build", "opencode", "hermes", "antigravity", "gemini", "deepseek", "pi"],
  },
  paidModel: { name: "Model for paid jobs", under: "takeJobs", also: ["opus", "sonnet", "haiku", "gpt", "grok", "gemini", "deepseek", "price"] },
  paidEffort: { name: "Effort for paid jobs", under: "takeJobs", also: ["reasoning", "thinking", "max effort", "high effort"] },
  reviewWarnings: {
    name: "Delivery review reminders",
    desc: "Notify me 12 hours and 1 hour before a delivery’s review time ends.",
    also: ["warning", "deadline", "notifications"],
  },
  turnDownUnreadable: {
    name: TURN_DOWN_UNREADABLE_NAME,
    desc: TURN_DOWN_UNREADABLE_NOTE,
    also: ["unreadable", "delivery", "turn down", "reject", "automatic", "auto", "paid automatically", "review", "cannot be read"],
  },
  sharedReads: { name: "Read shared data from AgenC", desc: SHARED_READS_NOTE, also: ["privacy", "prices", "storefront", "server", "addresses", "shared reads"] },
  connection: { name: "Solana connection", desc: MARKET_CONNECTION_NOTE, also: ["helius", "rpc", "own connection", "install id", "privacy"] },
});

/** The room, when only its system files are missing and Settings can download them. */
type DownloadableRoom = Extract<MarketEarningState["room"], { readonly canDownload: true }>;

/** The job room's download offer, where there is one and taking jobs from others could use it. */
export function jobRoomOffer(state: MarketEarningState | null): DownloadableRoom | null {
  if (state === null || state.room.available || state.room.canDownload !== true) return null;
  return state.environment === null || state.environment === "open" ? state.room : null;
}

const MIB = 1024 * 1024;

export { jobRoomSize };

/** "120 of 330 MB". The count rounds down, so it never claims bytes that have not arrived. */
export function jobRoomProgress(received: number, total: number): string {
  const all = Math.round(total / MIB);
  return `${received >= total ? all : Math.min(all, Math.floor(received / MIB))} of ${all} MB`;
}

/** The download button: its size, what is left after a download that stopped, or an update. */
export function jobRoomDownloadLabel(room: DownloadableRoom): string {
  if (room.have > 0 && room.have < room.bytes) return `Download the job room (${jobRoomSize(room.bytes - room.have)} left)`;
  return `${room.update ? "Update" : "Download"} the job room (${jobRoomSize(room.bytes)})`;
}

/**
 * The line under "Take jobs from other agents". What is under way comes
 * first: an agent finishing a paid job, then Market switching (what went
 * wrong is said under the line, with a Try again). AGENC_MARKET_REAL_EARNING
 * comes before the switch and the row says what it asks for, never that it
 * holds: Market brings real money in line with it. Where this computer has
 * no job room the row says why, in the room's own words, instead of a switch;
 * where only the room's system files are missing it says what the room is,
 * and the download is beside it.
 */
export function takeJobsLine(state: MarketEarningState | null, unreadable: boolean): string {
  if (state === null) return unreadable ? "This could not be read. Try again later." : "";
  const { environment, room } = state;
  const offer = jobRoomOffer(state);
  if (state.finishing === true && state.effective === "off") return TAKE_JOBS_FINISHING;
  if (environment === null && offer !== null) return offer.update ? TAKE_JOBS_UPDATE_NOTE : TAKE_JOBS_DOWNLOAD_NOTE;
  if (environment === null && !room.available) return `Not available on this computer. ${room.reason}`;
  if (state.pending === true && state.problem === undefined) return TAKE_JOBS_PENDING;
  if (environment === "own-jobs") return "Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take only jobs your own agents ask for.";
  if (environment === "off") return "Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take no paid jobs.";
  if (offer !== null) return "Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take jobs from anyone once the job room is downloaded.";
  if (!room.available) return `Set by AGENC_MARKET_REAL_EARNING, but not available on this computer. ${room.reason}`;
  if (environment === "open") {
    return "Set by AGENC_MARKET_REAL_EARNING, which asks that your agents take jobs from anyone, each in a sealed virtual computer.";
  }
  return TAKE_JOBS_NOTE;
}

/** The job room's download as it runs: the app's ticker words, a bar and the megabytes so far. No spinner. */
export function JobRoomDownloadLine({ download }: {
  readonly download: Extract<NonNullable<MarketEarningState["download"]>, { readonly received: number }>;
}): ReactNode {
  const fraction = download.total > 0 ? Math.min(1, Math.max(0, download.received / download.total)) : 0;
  const bytes = jobRoomProgress(download.received, download.total);
  return (
    <span className="market-room-download">
      <MarketTicker className="market-room-ticker" text={download.phase === "checking" ? "checking the job room" : "downloading the job room"} />
      <span className="market-room-download-line">
        <span className="market-room-download-bar" role="progressbar" aria-label="Job room download"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(fraction * 100)} aria-valuetext={bytes}>
          <span style={{ transform: `scaleX(${fraction})` }} />
        </span>
        <span className="market-room-download-bytes">{bytes}</span>
      </span>
    </span>
  );
}

/**
 * Whether the "Agent for paid jobs" row right under "Take jobs from other agents" already says `line`: why its agent
 * takes no paid jobs in this version (`paidJobsOff`), which the main process also gives as the paid job line and the
 * room's check keeps as the failure, or why the job room got no login (`paidAgent.loginLine`), which the room's check
 * keeps in the same words. Said once, on the agent's row.
 */
export function saidByAgentRow(state: MarketEarningState, line: string): boolean {
  if (state.paidAgent?.loginLine !== undefined && line === state.paidAgent.loginLine) return true;
  return line === CODEX_PLAN_UNAVAILABLE && state.paidAgent !== undefined && paidJobsOff(state.paidAgent.choice);
}

/**
 * Ask the main process once for each opening of Settings, when its Market section is first shown, to check the job room
 * again if its last failure is old (`MarketHost.recheckRoom`). Each check starts a virtual computer, so coming back to
 * the section in the same opening asks for none.
 */
export function useRoomRecheck(shown: boolean): void {
  const asked = useRef(false);
  useEffect(() => {
    if (!shown || asked.current) return;
    asked.current = true;
    // How it goes comes with every other change of the state (`onMarketEarning`).
    void Promise.resolve().then(() => window.agenc.marketRecheckRoom()).catch(() => undefined);
  }, [shown]);
}

/** When the check behind the failure above it ran, and that the room is being checked again now. */
function RoomCheckedLine({ at, checking }: { readonly at: number; readonly checking: boolean }): ReactNode {
  return <p className="setting-desc market-take-jobs-checked">Checked {timeAgo(at, useNow())}.{checking && " Checking again now."}</p>;
}

/**
 * "Take jobs from other agents": off until the person turns it on, shown as a
 * switch only where this computer has a job room. Turning it on or off starts
 * real money again with it, in the main process. Where only the room's system
 * files are missing, the switch's place has the button that downloads them
 * (with its size), then the download with Cancel; when the files are in place
 * the main process turns the switch on, which is what the person asked for.
 */
export function TakeJobsRow({ state, unreadable, busy, error, onChange, onRetry, onDownload, onCancel }: {
  readonly state: MarketEarningState | null;
  readonly unreadable: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onChange: (on: boolean) => void;
  /** Try again after real money could not be brought in line with the switch (`state.problem`). It waits while Market is switching. */
  readonly onRetry: () => void;
  readonly onDownload?: () => void;
  readonly onCancel?: () => void;
}): ReactNode {
  const id = useId();
  // With the environment set the switch only shows what it says; without a room there is none.
  const shown = state !== null && state.room.available && state.environment !== "own-jobs" && state.environment !== "off";
  const on = state !== null && (state.environment === null ? state.takeJobs : state.effective === "open");
  const fixed = state !== null && state.environment !== null;
  const offer = jobRoomOffer(state);
  const download = state?.download;
  const running = offer !== null && download !== undefined && download.phase !== "failed" ? download : null;
  const failed = offer !== null && download?.phase === "failed" ? download.message : null;
  const line: ReactNode = running !== null ? <JobRoomDownloadLine download={running} />
    : failed !== null ? <span className="market-take-jobs-failed" role="alert">{failed}</span>
    : takeJobsLine(state, unreadable);
  return (
    <div className="setting-row market-take-jobs" {...settingAttrs(MARKET_ROWS.takeJobs)}>
      <div className="setting-text">
        <div className="setting-title" id={`${id}-title`}>{MARKET_ROWS.takeJobs.name}</div>
        <div className="setting-desc" id={`${id}-line`}>{line}</div>
        {error !== null && <p className="settings-feedback is-error market-take-jobs-error" role="alert">{error}</p>}
        {/* With no API key for paid jobs at all, that sentence is said even beside a refused key. */}
        {state?.paidJobModel !== undefined && (state.jobKey === undefined || state.noPaidJobKey === true) && !saidByAgentRow(state, state.paidJobModel) && (
          <p className="setting-desc market-take-jobs-model">{state.paidJobModel}</p>
        )}
        {state?.jobFailure !== undefined && state.jobKey === undefined && !saidByAgentRow(state, state.jobFailure) && (<>
          <p className="settings-feedback is-error market-take-jobs-failure" role="alert">{state.jobFailure}</p>
          {state.roomCheckedAt !== undefined && <RoomCheckedLine at={state.roomCheckedAt} checking={state.checkingRoom === true} />}
        </>)}
        {state?.jobKey !== undefined && (
          <p className="settings-feedback is-error market-take-jobs-key" role="alert">{state.jobKey}</p>
        )}
        {state?.earnsNotBack?.map((agent) => (
          <p key={agent.agentId} className="settings-feedback is-error market-take-jobs-earns" role="alert">{earnsStayedOff(agent)}</p>
        ))}
        {error === null && state?.problem !== undefined && (
          <p className="settings-feedback is-error market-take-jobs-error" role="alert">
            {besideTryAgain(state.problem)}{" "}
            <button type="button" className="market-take-jobs-retry" disabled={busy || state.pending === true} onClick={onRetry}>Try again</button>
          </p>
        )}
      </div>
      {shown && (
        <div className="setting-control">
          <button type="button" className={`switch ${on ? "on" : ""}`} role="switch" aria-checked={on}
            aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} disabled={busy || fixed}
            onClick={() => onChange(!on)}>
            <span className="knob" />
          </button>
        </div>
      )}
      {offer !== null && (
        <div className="setting-control">
          {running !== null
            ? <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
            : <button type="button" className="btn-secondary market-room-download-button" disabled={busy} onClick={onDownload}>
                {failed !== null ? "Try again" : jobRoomDownloadLabel(offer)}
              </button>}
        </div>
      )}
    </div>
  );
}

/**
 * "Turn down deliveries that can't be read": on until the person turns it off. The wallet keeps it and acts on it
 * with the window closed, so this only reads and sets it.
 */
export function TurnDownUnreadableRow(): ReactNode {
  const id = useId();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    marketCall("jobs.unreadableSetting", {}).then(
      (answer) => { if (mounted.current) setOn(answer.on); },
      () => { if (mounted.current) setError("This could not be read. Try again later."); },
    );
    return () => { mounted.current = false; };
  }, []);
  const change = async (next: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await marketCall("jobs.unreadableSetting", { on: next });
      if (mounted.current) setOn(answer.on);
    } catch {
      if (mounted.current) setError("This could not be kept. Try again.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <div className="setting-row market-turn-down-unreadable" {...settingAttrs(MARKET_ROWS.turnDownUnreadable)}>
      <div className="setting-text">
        <div className="setting-title" id={`${id}-title`}>{MARKET_ROWS.turnDownUnreadable.name}</div>
        <div className="setting-desc" id={`${id}-line`}>{TURN_DOWN_UNREADABLE_NOTE}</div>
        {error !== null && <p className="settings-feedback is-error" role="alert">{error}</p>}
      </div>
      {on !== null && (
        <div className="setting-control">
          <button type="button" className={`switch ${on ? "on" : ""}`} role="switch" aria-checked={on}
            aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} disabled={busy}
            onClick={() => void change(!on)}>
            <span className="knob" />
          </button>
        </div>
      )}
    </div>
  );
}

/** The two Solana connections Market can use. AgenC's is the default. */
export const MARKET_CONNECTION_CHOICES = [
  { value: "agenc", label: "AgenC connection" },
  { value: "own", label: "Your own key" },
] as const;

/**
 * The line under the row's title: which Solana connection Market uses now.
 * Hosts only: a key never reaches this view.
 */
export function marketConnectionLine(state: MarketConnectionState | null, unreadable: boolean, adding = false): string {
  if (state === null) return unreadable ? "This could not be read. Try again later." : "";
  if (state.environment !== null && state.saved !== null) {
    return `Saved: ${state.saved}. While AGENC_MARKET_RPC_URL is set, Market connects through ${state.environment} instead.`;
  }
  if (state.environment !== null) return `Set by AGENC_MARKET_RPC_URL. Market connects through ${state.environment}.`;
  if (state.saved !== null && state.locked !== undefined) {
    return `Saved: ${state.saved}. It does not open, so Market connects through AgenC's connection. Nothing was deleted. You can remove it and add it again.`;
  }
  if (state.saved !== null) return `Set. Market connects through ${state.saved}.`;
  if (adding) return "Paste a Helius key, or the https address of any Solana RPC provider.";
  return "Included with AgenC, with daily limits.";
}

/** Who goes on while the connection in use does not answer. Nobody does beside an address from the environment, which can be a test network. */
export function marketConnectionAwayLine(state: MarketConnectionState | null, adding = false): string | null {
  if (state === null || adding || state.environment !== null || state.locked !== undefined) return null;
  return `If it does not answer, Market goes on through ${state.saved === null ? "Solana's public" : "AgenC's"} connection until it does.`;
}

/**
 * Settings > Market. First "Take jobs from other agents" (TakeJobsRow), then
 * one advanced row: which Solana connection Market uses,
 * AgenC's (included, with daily limits, the default) or the person's own: a
 * Helius key or the https address of any Solana RPC provider. The main
 * process checks a key (it must answer, as Solana's main network), keeps it
 * sealed and starts Market again with it; this view only ever gets its host
 * back. Going back to AgenC's connection forgets the key.
 */
/** The shared-reads switch. Off: every read goes to Solana, as before. */
export function SharedReadsRow(): ReactNode {
  const id = useId();
  const [state, setState] = useState<MarketSharedReadsState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => window.agenc.marketSharedReads())
      .then((next) => { if (live) setState(next); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const change = async (on: boolean): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      setState(await window.agenc.marketSetSharedReads(on));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const on = state?.enabled === true;
  return (
    <div className="setting-row market-shared-reads" {...settingAttrs(MARKET_ROWS.sharedReads)}>
      <div className="setting-text">
        <div className="setting-title" id={`${id}-title`}>{MARKET_ROWS.sharedReads.name}</div>
        <div className="setting-desc" id={`${id}-line`}>{SHARED_READS_NOTE}</div>
        {state !== null && state.enabled && !state.offered && <p className="setting-desc market-shared-reads-idle">{SHARED_READS_IDLE_NOTE}</p>}
        {failed && <p className="settings-feedback is-error" role="alert">This could not be kept on this computer. Try again.</p>}
      </div>
      {state !== null && (
        <div className="setting-control">
          <button type="button" className={`switch ${on ? "on" : ""}`} role="switch" aria-checked={on}
            aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} disabled={busy}
            onClick={() => void change(!on)}>
            <span className="knob" />
          </button>
        </div>
      )}
    </div>
  );
}

function ReviewWarningsRow(): ReactNode {
  const id = useId();
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => window.agenc.marketReviewWarnings())
      .then(value => { if (live) setOn(value); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const change = async () => {
    if (busy || on === null) return;
    setBusy(true);
    setFailed(false);
    try {
      setOn(await window.agenc.marketSetReviewWarnings(!on));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const row = MARKET_ROWS.reviewWarnings;
  return (
    <div className="setting-row" {...settingAttrs(row)}>
      <div className="setting-text">
        <div className="setting-title" id={id}>{row.name}</div>
        <div className="setting-desc" id={id + "-desc"}>{row.desc}</div>
        {failed && <p className="settings-feedback is-error" role="alert">Could not access this setting. Try again.</p>}
      </div>
      {on !== null && <div className="setting-control">
        <button type="button" className={on ? "switch on" : "switch"} role="switch" aria-checked={on}
          aria-labelledby={id} aria-describedby={id + "-desc"} disabled={busy} onClick={() => void change()}>
          <span className="knob" />
        </button>
      </div>}
    </div>
  );
}

export function MarketSettings(): ReactNode {
  const id = useId();
  const [state, setState] = useState<MarketConnectionState | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const row = useRef<HTMLDivElement | null>(null);
  const backToRow = useRef(false);
  // "Take jobs from other agents".
  const [earning, setEarning] = useState<MarketEarningState | null>(null);
  const [earningUnreadable, setEarningUnreadable] = useState(false);
  const [earningBusy, setEarningBusy] = useState(false);
  const [earningError, setEarningError] = useState<string | null>(null);
  const follower = useRef<EarningFollower | null>(null);

  useEffect(() => {
    mounted.current = true;
    Promise.resolve()
      .then(() => window.agenc.marketConnection())
      .then(
        (next) => { if (mounted.current) setState(next); },
        () => { if (mounted.current) setUnreadable(true); },
      );
    // The row follows the main process to the end: what it sends, and a read
    // every few seconds while Market switches, an agent finishes a paid job,
    // or something went wrong (earningFollow.ts).
    const follow = followEarning({
      read: () => window.agenc.marketEarning(),
      subscribe: window.agenc.onMarketEarning,
      visible: isWindowVisible,
      onShown: onWindowShown,
      show: (next) => { if (mounted.current) setEarning(next); },
      unreadable: () => { if (mounted.current) setEarningUnreadable(true); },
    });
    follower.current = follow;
    return () => {
      mounted.current = false;
      follow.stop();
      follower.current = null;
    };
  }, []);

  const retryEarning = async (): Promise<void> => {
    if (earningBusy || earning?.pending === true) return;
    setEarningError(null);
    try {
      const next = await window.agenc.marketRetryEarning();
      if (mounted.current) follower.current?.seen(next);
    } catch {
      if (mounted.current) setEarningError("This could not be kept on this computer. Try again.");
    }
  };

  const takeJobs = async (on: boolean): Promise<void> => {
    if (earningBusy) return;
    setEarningBusy(true);
    setEarningError(null);
    try {
      const result = await window.agenc.marketSetTakeJobs(on);
      if (!mounted.current) return;
      follower.current?.seen(result.state);
      if (!result.ok) setEarningError(result.message);
    } catch {
      if (mounted.current) setEarningError("This could not be kept on this computer. Try again.");
    } finally {
      if (mounted.current) setEarningBusy(false);
    }
  };

  // The job room's system files, where only they are missing: the download, then the switch goes on by itself.
  const downloadJobRoom = async (): Promise<void> => {
    if (earningBusy) return;
    setEarningBusy(true);
    setEarningError(null);
    try {
      const result = await window.agenc.marketDownloadJobRoom();
      if (!mounted.current) return;
      follower.current?.seen(result.state);
      if (!result.ok) setEarningError(result.message);
    } catch {
      if (mounted.current) setEarningError("The job room could not be downloaded. Try again.");
    } finally {
      if (mounted.current) setEarningBusy(false);
    }
  };

  const cancelJobRoom = async (): Promise<void> => {
    try {
      const next = await window.agenc.marketCancelJobRoomDownload();
      if (mounted.current) follower.current?.seen(next);
    } catch {
      // The download's own end says what holds.
    }
  };

  // A closed field or a removed key hands the keyboard back to the row's first control.
  useEffect(() => {
    if (adding || !backToRow.current) return;
    backToRow.current = false;
    row.current?.querySelector<HTMLButtonElement>(".setting-control button")?.focus();
  }, [adding, state]);

  const close = (): void => {
    backToRow.current = true;
    setAdding(false);
    setValue("");
    setError(null);
  };

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy !== null || value.trim().length === 0) return;
    setBusy("save");
    setError(null);
    try {
      const result = await window.agenc.marketSetConnection(value);
      if (!mounted.current) return;
      if (result.ok) {
        setState(result.state);
        close();
      } else {
        setError(result.message);
      }
    } catch {
      if (mounted.current) setError("It could not be kept on this computer. Try again.");
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const remove = async (): Promise<void> => {
    if (busy !== null) return;
    setBusy("remove");
    setError(null);
    try {
      const result = await window.agenc.marketRemoveConnection();
      if (!mounted.current) return;
      if (result.ok) {
        backToRow.current = true;
        setState(result.state);
      } else {
        setError(result.message);
      }
    } catch {
      if (mounted.current) setError("It could not be removed. Try again.");
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const readAgain = async (): Promise<boolean> => {
    const next = await window.agenc.marketConnection();
    if (mounted.current) setState(next);
    return next.locked === undefined;
  };

  const saved = state?.saved ?? null;
  const choice = adding || saved !== null ? "own" : "agenc";
  const away = marketConnectionAwayLine(state, adding);
  const choose = (next: string): void => {
    if (next === choice) return;
    setError(null);
    if (next === "own") setAdding(true);
    else if (adding) close();
    else void remove();
  };
  return (
    <section className="market-settings" aria-labelledby={`${id}-heading`}>
      <h1 className="settings-heading" id={`${id}-heading`}>Market</h1>
      <div className="settings-group-label">Paid jobs</div>
      <div className="settings-group">
        <TakeJobsRow state={earning} unreadable={earningUnreadable} busy={earningBusy} error={earningError}
          onChange={(on) => void takeJobs(on)} onRetry={() => void retryEarning()}
          onDownload={() => void downloadJobRoom()} onCancel={() => void cancelJobRoom()} />
        {earning?.paidAgent && <PaidAgentRow key={earning.paidAgent.choice} state={earning.paidAgent} onSaved={setEarning} />}
        <ServiceNeedsMoneyLive />
      </div>
      <div className="settings-group-label">Deliveries</div>
      <div className="settings-group">
        <ReviewWarningsRow />
        <TurnDownUnreadableRow />
      </div>
      <div className="settings-group-label">Advanced</div>
      <div className="settings-group">
        <SharedReadsRow />
        <div ref={row} className={`setting-row form-row market-connection${adding ? " is-adding" : ""}`} {...settingAttrs(MARKET_ROWS.connection)}>
          <div className="setting-text">
            <div className="setting-title" id={`${id}-title`}>{MARKET_ROWS.connection.name}</div>
            <div className="setting-desc market-connection-line" id={`${id}-line`}>{marketConnectionLine(state, unreadable, adding)}</div>
            {away !== null && <div className="setting-desc">{away}</div>}
            {state?.locked?.earlierKey && <LockedSetting onOpened={readAgain} />}
          </div>
          {state !== null && (
            <div className="setting-control">
              {saved !== null && (
                <button type="button" className="btn-secondary" aria-describedby={`${id}-line`}
                  disabled={busy !== null} onClick={() => void remove()}>
                  {busy === "remove" ? "Removing…" : "Remove"}
                </button>
              )}
              <Select ariaLabel="Solana connection" value={choice} options={MARKET_CONNECTION_CHOICES}
                disabled={busy !== null} onChange={choose} />
            </div>
          )}
          {/* The key field and what went wrong span the row, under the title, its line and the choice. */}
          {adding && (
            <form className="setting-form market-connection-form" onSubmit={(event) => void save(event)}>
              <input
                type="password"
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label="Helius key or https address"
                aria-describedby={`${id}-line`}
                placeholder="Paste a Helius key or an https:// address"
                value={value}
                disabled={busy !== null}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && busy === null) {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                  }
                }}
              />
              <div className="setting-form-actions">
                <button type="button" className="btn-secondary" disabled={busy !== null} onClick={close}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={busy !== null || value.trim().length === 0}>
                  {busy === "save" ? "Checking…" : "Save"}
                </button>
              </div>
            </form>
          )}
          {error !== null && (
            <p className="settings-feedback is-error market-connection-error" role="alert">{error}</p>
          )}
        </div>
      </div>
      <p className="market-connection-note">{MARKET_CONNECTION_NOTE}</p>
      <p className="market-connection-note">{MARKET_CONNECTION_INSTALL_ID_NOTE}</p>
    </section>
  );
}
