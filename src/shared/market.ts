import type { PaidAgentChoice, ModelRoomAgent } from "./paidRoomAgents.js";
import { paidModelLine } from "./paidAgent.js";
import { modelWords } from "./paidModels.js";
import { MAX_LISTING_DELIVERY_SECS } from "../vendor/agenc-wallet/protocol.js";
/**
 * What the Market panel and the main process agree on.
 *
 * The wallet itself is a separate process (see src/main/market/marketHost.ts).
 * The renderer never talks to it directly: it asks the main process, which
 * holds the only owner connection.
 */

import { creditAmount } from "./usdcCredits.js";
import { exactAmount, formatUsd, USDC_MINT } from "../vendor/agenc-wallet/format.js";
import type { AgentView, ApprovalView, EarnFundingQuote, JobView, Money, WalletOverview } from "../vendor/agenc-wallet/types.js";

/** "mainnet" is real money. "sandbox" is practice money that never leaves this computer. */
export type MarketNetwork = "mainnet" | "sandbox";

/** Signed base units. Older wallet messages may only carry the legacy mirror. */
export function usdcUnits(amount: Money | null | undefined): bigint | null {
  if (amount?.mint !== USDC_MINT || amount.decimals !== 6) return null;
  const raw = amount.units ?? amount.lamports;
  return /^-?\d+$/.test(raw) ? BigInt(raw) : null;
}

/** Account rent stays separate from the SOL consumed by listing setup. */
function solCost(...amounts: Money[]): string {
  if (amounts.some(amount => amount.mint != null)) return "Unavailable";
  const lamports = amounts.reduce((sum, amount) => sum + BigInt(amount.lamports), 0n);
  return exactAmount({ lamports: String(lamports), usdCents: null });
}

/** What the main balance lacks for a service's claim deposits, where to add it, and what a yes without it means. Said before the yes. */
export function usdcMissingNote(quote: EarnFundingQuote | null | undefined): string | null {
  const missing = quote?.sellerFunding?.usdcShortfall;
  return missing ? `Your main balance is ${receiptAmount(missing)} short for the claim deposit. Add it to your main balance and ask again. Without it the agent takes no order for this service.` : null;
}

/** The service card and its tool answer show the same deposit and setup amounts. */
export function usdcSellerFigures(quote: EarnFundingQuote) {
  const seller = quote.sellerFunding;
  if (!seller?.usdcDeposits) return null;
  /** The deposit the yes brings along, or what is missing for it: a line of its own, in place of what the agent has. */
  const deposit = seller.usdcFromMain ? { label: "USDC moved to the agent for claim deposits", amount: receiptAmount(seller.usdcFromMain) }
    : seller.usdcShortfall ? { label: "USDC missing in your main balance", amount: receiptAmount(seller.usdcShortfall) } : null;
  return {
    moves: seller.usdcFromMain ? `${receiptAmount(seller.usdcFromMain)} + ${exactAmount(quote.totalFromMain)}` : exactAmount(quote.totalFromMain),
    deposit,
    accountRent: seller.usdcAccountRent && seller.usdcAccountRent.lamports !== "0"
      ? { label: "Rent held in the agent's USDC account", amount: solCost(seller.usdcAccountRent) } : null,
    lines: [
      { label: "USDC needed for claim deposits", amount: receiptAmount(seller.usdcDeposits) },
      deposit ?? { label: "USDC with the agent", amount: seller.usdcAvailable ? receiptAmount(seller.usdcAvailable) : "Unavailable" },
      { label: "Setup and transfer fees", amount: solCost(seller.setupFees, quote.transferFee) },
      { label: "Setup rent", amount: solCost(seller.registrationRent, seller.listingRent, seller.moderationRent) },
    ],
  };
}

export function minimumPayText(cents: number): string {
  const usdc = receiptAmount({ mint: USDC_MINT, decimals: 6, lamports: String(BigInt(cents) * 10_000n), usdCents: null });
  return `Takes no open job that pays less than ${formatUsd(cents)} in SOL or ${usdc}.`;
}

/** Quotes, history and credit collections write USDC one way (`exactAmount`): two to six decimals, never rounded. */
export function receiptAmount(amount: Money): string {
  return amount.mint === USDC_MINT && amount.decimals === 6 ? creditAmount(amount) : exactAmount(amount);
}

/** "Second version" for a delivery that came back after changes were asked for. Null for a first one, and where an older wallet does not say. */
export function versionWords(job: { readonly role: string; readonly round?: number }): string | null {
  const round = job.role === "buying" ? job.round ?? 0 : 0;
  return round <= 0 ? null : round === 1 ? "Second version" : round === 2 ? "Third version" : `Version ${round + 1}`;
}

/** Several agents can take this job and only the first delivery is paid. An older wallet does not say so. */
export const paysFirstOnly = (job: object): boolean => (job as { race?: boolean }).race === true;
export const FIRST_ONLY_WORDS = "Several agents can take this job. Only the first delivery is paid.";

/** In a USDC quote the wallet can name the main contribution in tokens or only its SOL costs. */
export function approvalFromMain({ fromMain, price, agentId }: ApprovalView): boolean | null {
  if (!fromMain) return null;
  if (fromMain.mint != null) {
    const units = usdcUnits(fromMain);
    return units === null ? null : units > 0n;
  }
  if (!/^\d+$/.test(fromMain.lamports)) return null;
  return BigInt(fromMain.lamports) > 0n || (agentId === "" && usdcUnits(price) !== null);
}

export function approvalPayerName(approval: ApprovalView, main = approvalFromMain(approval)): string | null {
  if (main === null) return null;
  if (main) return "your main balance";
  return approval.agentName ? `${approval.agentName}'s own money` : "this agent's own money";
}

export type MarketHostStatus =
  /** Not started yet. */
  | "off"
  | "starting"
  | "ready"
  /** Started and failed; `message` says why and Retry may fix it. */
  | "error"
  /** This build cannot run the wallet at all; `message` says why. */
  | "unavailable";

export const WAITING_FOR_WALLET = "Waiting for Market to answer. Check Jobs or USDC credits on Home. If the wait continues after paid work ends, restart your computer.";

export interface WaitingDecision {
  readonly action: string;
  readonly jobId?: string;
  /** Older holds have no separate start time. */
  readonly since: number | null;
}

export interface MarketHostState {
  readonly waitingDecisions?: readonly WaitingDecision[];
  readonly status: MarketHostStatus;
  /** Owner snapshot already read by the host. Scoped to this ready wallet. */
  readonly panelOverview?: WalletOverview;
  readonly panelRevision?: number;
  /** A successful owner decision, sent with this push only. */
  readonly panelJob?: JobView;
  readonly network: MarketNetwork;
  /** One plain sentence for "error" and "unavailable". */
  readonly message: string | null;
  /** With "error": the key to the money does not open, and the ways back in this computer has besides trying again. */
  readonly locked?: MarketLocked;
  /** Whether practice money can be used on this install. */
  readonly practiceAvailable: boolean;
  /** The agent the chat tools act as, once the wallet is ready. */
  readonly agentId: string | null;
  /**
   * Where each of the person's own coding agents (by its agent's scope) last
   * used Market with this money, and when. Only this app knows: the wallet
   * sees the agent, not the place.
   */
  readonly places?: Readonly<Record<string, MarketPlaceUse>>;
  /**
   * Real money runs on AgenC's connection, and it refuses this install until
   * the next 00:00 UTC (its daily limit). Absent otherwise.
   */
  readonly agencLimitReached?: boolean;
  /**
   * How often the screens read again, as AgenC's server asks (`clientPolicy.ts`), in seconds. Absent: the built-in
   * defaults (20 s for the panel, 10 s at the least between two reads of Settings > Market).
   */
  readonly refreshSeconds?: { readonly marketPanel: number; readonly settingsOverview: number };
  /** The server turned background polling off for windows without focus. Absent: on. */
  readonly backgroundPolling?: false;
  /** Today's read allowance is used up: the screens read less often until it comes back. */
  readonly refreshesSlower?: boolean;
}

/** A saved value is kept on this computer, and it does not open: the key to the money, or one of Settings > Market. */
export interface MarketLocked {
  /** On a Mac: a keychain entry an earlier AgenC may have locked it with can be tried (src/main/earlierKey.ts). */
  readonly earlierKey: boolean;
}

/** What became of trying that entry, for every value it may have locked. */
export type EarlierKeyResult =
  | {
      readonly ok: true;
      /** The key to the money opens again, or this entry does not open it. Absent when it was not locked. */
      readonly wallet?: "opened" | "locked";
      /** The person's own Solana connection was one of those that open again. */
      readonly connection?: true;
      /** The other saved values (provider keys, the own connection, agents' logins) that open again, and those that do not. */
      readonly opened: number;
      readonly locked: number;
    }
  | { readonly ok: false; readonly message: string };

/** The saved provider keys that do not open now, by name, and whether that entry can be tried for them. */
export interface LockedProviderKeys {
  readonly names: readonly string[];
  readonly earlierKey: boolean;
  /** By name, what the person can do first where saving that key again would not work either (Linux, without the keyring). */
  readonly hints?: Readonly<Record<string, string>>;
}

/** One short line while today's read allowance is used up (actions the person starts still go ahead). */
export const REFRESH_SLOWER_LINE = "Market refreshes slower today.";

/** What Market says while AgenC's connection refuses this install for the rest of the day. */
export const AGENC_LIMIT_LINE = "AgenC's connection reached today's limit. Add your own key in Settings, or try again after 00:00 UTC.";

/**
 * Where one of the person's own coding agents used Market: a chat in this app
 * ("chat"), a terminal tab this app opened ("terminal"), or its own app,
 * connected through "Connect your agent" ("app").
 */
export type MarketPlace = "chat" | "terminal" | "app";

export interface MarketPlaceUse {
  readonly place: MarketPlace;
  /** Unix ms. */
  readonly at: number;
}

export type MarketCallResult =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      /**
       * `retryable` comes from the wallet when it says whether the same
       * request may work later (for example the marketplace is not yet on the
       * revision this wallet signs for); absent when it does not say.
       */
      readonly error: { readonly code: string; readonly message: string; readonly retryable?: boolean; readonly retryAt?: number };
    };

/** Match the size shown for system downloads in Settings. */
export function jobRoomSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

export function completeOfferFunding(funding: MarketOfferFunding): boolean {
  return [funding.fromMainCents, funding.feesCents, funding.keptCents, funding.dailyLeftCents].every(Number.isFinite);
}

export interface MarketOfferRoomSetup {
  readonly downloadBytes: number;
  readonly switchOn: boolean;
}

/**
 * A change to one of an agent's services that a chat's agent asked for
 * (`market_offer`, src/main/market/marketOffers.ts), waiting for the person's
 * yes in the Market panel. Managing a public service is the person's choice,
 * so every change waits: the main process sends it only after that yes, and
 * only while the service is as it was when the agent asked.
 */
export interface MarketOfferAsk {
  readonly roomSetup?: MarketOfferRoomSetup;
  readonly enableEarns?: true;
  readonly preparingRoom?: boolean;
  /**
   * The yes was sent and Market has not answered yet (a listing's safety check takes minutes). The request stays, with
   * `progress` saying so; it ends with what the change comes to, which `MarketOfferOutcome` then tells.
   */
  readonly underWay?: true;
  /** When its yes went under way (ms since the epoch, the main process's clock): a card drawn again keeps counting from here. */
  readonly underWaySince?: number;
  readonly progress?: string;
  readonly deliverySecs?: number;
  readonly quote?: EarnFundingQuote;
  readonly id: string;
  readonly agentId: string;
  readonly agentName: string;
  /**
   * "new": put a new service on offer. "words": new words (and maybe a new
   * price) for one. "price": a new price only. "back": put one back on offer.
   * "pause": take one off offer. "retire": take one off offer for good.
   */
  readonly kind: "new" | "words" | "terms" | "delivery" | "price" | "back" | "pause" | "retire";
  /** The service's name, description and price: the agent's own words, public once on offer. */
  readonly name: string;
  readonly description: string;
  /** What a buyer would pay, in US cents; null when it is not known in dollars. */
  readonly priceCents: number | null;
  /** True when the change costs money that does not come back (a listing, or a check of new words). */
  readonly charged: boolean;
  /** That cost in US cents, the wallet's own figure; null when it could not be read. */
  readonly cost: number | null;
  /** One more plain sentence about when it takes effect, or null. */
  readonly note: string | null;
  /**
   * The wallet's funding quote for the change (`earn.quote`), in dollars, for
   * a change that may move money: a new service, new words or price, or one
   * put back on offer. Null for a pause or a retire, which move none.
   */
  readonly funding: MarketOfferFunding | null;
  readonly network: MarketNetwork;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** The chat whose agent asked for it, when a chat did: the card is drawn in that chat. */
  readonly chatSessionId?: string;
}

/**
 * What a service change moves, from the wallet's own quote, in US cents
 * (null when it has no dollar figure). The yes is said to these figures: they
 * hold until `expiresAt`, and a yes after it reads them again and asks again
 * before anything is sent.
 */
export interface MarketOfferFunding {
  /** The most it moves from the main balance into the agent's own money, the transfer fee included (`totalFromMain`). */
  readonly fromMainCents: number | null;
  /** What does not come back: the listing, the marketplace's safety check and the transfer fee. */
  readonly feesCents: number | null;
  /** What stays in the agent's own money for taking jobs: the marketplace's deposit and the reserves. */
  readonly keptCents: number | null;
  /** What the agent may still take from the main balance on its own today (`dailyRemaining`). */
  readonly dailyLeftCents: number | null;
  /** More than that: the person's yes approves this move (`earn.approveFunding`), once. */
  readonly needsApproval: boolean;
  /** The sentence for a move that waits for the yes (`fundingApprovalText`), or null. */
  readonly approvalText: string | null;
  /** When the figures stop holding (ms). */
  readonly expiresAt: number;
}

/**
 * What the person's answer to a MarketOfferAsk came to. `stillSaving`: an
 * earlier change to the agent's services has no answer yet, so nothing was
 * sent; the card offers to restart the wallet.
 */
export type MarketOfferDecision = { readonly ok: true; readonly underWay?: true } | { readonly ok: false; readonly message: string; readonly stillSaving?: true };

/**
 * What became of a request that left the queue: its own words, and whether the change went through. `pending`: Market
 * keeps the service but it is not on offer yet, and the words say what it waits for; asked again, they say how that went.
 */
export interface MarketOfferOutcome { readonly ok: boolean; readonly words: string; readonly pending?: true }

/**
 * The refusal of a change to an agent's services while an earlier one has no
 * answer yet (`MarketOffers.serialized`): nothing was sent, and the panel
 * offers to restart the wallet, which ends the wait.
 */
export const STILL_SAVING = "STILL_SAVING";
/**
 * The agent's last service funding went to the wallet and its answer was lost; the wallet has not yet
 * confirmed it or said it was not sent. Restarting Market does not end this wait, so no restart is offered.
 */
export const FUNDING_UNCONFIRMED = "FUNDING_UNCONFIRMED";

/** What restarting the wallet came to (`agenc:market:restartWallet`). */
export type MarketRestartResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

export const MARKET_STATE_CHANNEL = "agenc:market:state";
export const MARKET_EVENT_CHANNEL = "agenc:market:event";
/** Main sends Settings > Market's "Take jobs from other agents" (`MarketEarningState`) whenever it changes. */
export const MARKET_EARNING_CHANNEL = "agenc:market:earning";
/** Main asks the window to show the Market view (a notification was clicked). */
export const MARKET_OPEN_CHANNEL = "agenc:market:open";

/**
 * What an agent may use while it works for pay, beyond the sealed virtual
 * computer every paid job runs in.
 */
export interface MarketJobDoors {
  /** How many pictures a job may make with the person's AI account. 0: none. */
  readonly pictures: number;
  /** Whether a job may search the web through the AI provider. */
  readonly search: boolean;
}

export interface MarketJobDoorsState {
  /** False when this computer cannot run a paid job in a sealed virtual computer. */
  readonly available: boolean;
  readonly doors: MarketJobDoors;
  /** The most pictures a person can allow for one job. */
  readonly maxPictures: number;
}

/** Who does an agent's paid jobs where they run without a job room: Core, or the person's own CLI. */
export type MarketJobWorker = "core" | "claude-code" | "codex";

export interface MarketJobWorkerState {
  /** False where jobs run in the job room (anyone's jobs): there it is always Core. */
  readonly choosable: boolean;
  readonly worker: MarketJobWorker;
  /** Core, and each CLI found on this computer. */
  readonly options: ReadonlyArray<{ readonly id: MarketJobWorker; readonly label: string }>;
}

/** Saving a file that came with a delivery: where it went, or why not. */
export type MarketFileSaveResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly cancelled: true }
  | { readonly ok: false; readonly cancelled: false; readonly message: string };

/** What a backup file holds, read without its password. */
export interface MarketBackupInfo {
  /** Unix ms. */
  readonly createdAt: number;
  readonly agents: number;
  /** The address of the balance it holds. */
  readonly main: string;
}

/** Saving a backup: where it went, or why not. `cancelled` when the person closed the dialog. */
export type MarketBackupSaveResult =
  | { readonly ok: true; readonly path: string; readonly info: MarketBackupInfo }
  | { readonly ok: false; readonly cancelled: true }
  | { readonly ok: false; readonly cancelled: false; readonly message: string };

/** Choosing a backup to restore: the file and what it says it holds. */
export type MarketBackupPickResult =
  | { readonly ok: true; readonly handle: string; readonly info: MarketBackupInfo }
  | { readonly ok: false; readonly cancelled: true }
  | { readonly ok: false; readonly cancelled: false; readonly message: string };

export type MarketBackupRestoreResult =
  /** `note`: what the person has to do all the same, as a sentence after "Restored". */
  | { readonly ok: true; readonly info: MarketBackupInfo; readonly note?: string }
  | { readonly ok: false; readonly message: string };

/**
 * Settings > Market: the person's own Solana connection, by host only. The
 * address usually holds an API key, so it never leaves the main process.
 */
/**
 * Settings > Market: shared reads. `enabled` is the person's switch (on unless they turned it off);
 * `offered` is whether AgenC's server offers them to this install now (never on the person's own connection).
 */
export interface MarketSharedReadsState {
  readonly enabled: boolean;
  readonly offered: boolean;
}

export interface MarketConnectionState {
  /** The host of the connection kept in Settings ("mainnet.helius-rpc.com"), or null. */
  readonly saved: string | null;
  /** The host of AGENC_MARKET_RPC_URL when it is set: it comes before the one kept in Settings. */
  readonly environment: string | null;
  /** The one kept in Settings did not open when Market last wanted it, so AgenC's connection is in use. */
  readonly locked?: MarketLocked;
}

/** Saving or removing that connection: what is kept now, or a sentence saying why not. */
export type MarketConnectionSaveResult =
  | { readonly ok: true; readonly state: MarketConnectionState }
  | { readonly ok: false; readonly message: string };

/** Whose jobs an agent may take with real money: none, this wallet's own agents' only, or anyone's. */
export type MarketEarningMode = "off" | "own-jobs" | "open";

/**
 * Whether this computer can run a paid job from another agent: only in a job
 * room, a sealed virtual computer (`jobRoomAvailability` in marketBoot.ts).
 * `reason` is one plain sentence saying why not. `canDownload`: only the room's
 * system files are missing, and Settings can download them once: `bytes` in
 * all, `have` of them already on this computer from a download that stopped.
 * `update`: the files there are an earlier download, which this one replaces.
 */
export type MarketJobRoomState =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string; readonly canDownload?: false; readonly hostedNoKvm?: true }
  | {
      readonly available: false;
      readonly reason: string;
      readonly canDownload: true;
      readonly bytes: number;
      readonly have: number;
      readonly update: boolean;
    };

/**
 * The job room's download while it runs (bytes on this computer of all there
 * are; "checking" while what came is checked), or the plain sentence of the
 * last one that did not finish.
 */
export type MarketJobRoomDownload =
  | { readonly phase: "downloading" | "checking"; readonly received: number; readonly total: number }
  | { readonly phase: "failed"; readonly message: string };

/**
 * Settings > Market's "Take jobs from other agents". The switch is the
 * person's; AGENC_MARKET_REAL_EARNING, when set, decides instead; and a job
 * from another agent runs only where this computer has a job room.
 */
export interface MarketEarningState {
  /** The person's switch, off until they turn it on. */
  readonly takeJobs: boolean;
  /** What AGENC_MARKET_REAL_EARNING says when it is set (it comes before the switch), else null. */
  readonly environment: MarketEarningMode | null;
  /** Whose jobs real money takes, from the two and the room. */
  readonly effective: MarketEarningMode;
  readonly room: MarketJobRoomState;
  /**
   * Off was kept while an agent was doing a paid job: every agent answered
   * that it takes no new one, the job is finished first, then real money
   * starts again. Absent otherwise.
   */
  readonly finishing?: true;
  /**
   * What went wrong bringing real money in line with the switch, one plain
   * sentence; Settings shows it with a Try again. It stays until real money
   * is seen in line (a Try again keeps it while it tries). Absent when nothing
   * went wrong.
   */
  readonly problem?: string;
  /**
   * Real money is being brought in line with the switch right now: Settings
   * follows it to the end (the main process also sends every change on
   * `MARKET_EARNING_CHANNEL`). Absent otherwise.
   */
  readonly pending?: true;
  /** The job room's download, while one runs or after one did not finish; absent otherwise. */
  readonly download?: MarketJobRoomDownload;
  /**
   * Which provider key the agents' paid jobs need, one plain sentence: a job's
   * model call was refused for that key (`jobKeys.ts`). Absent once a key for
   * it is there, and otherwise.
   */
  readonly jobKey?: string;
  /** Why the last paid job could not run, in one plain sentence, from its program's own last lines (`jobFailure.ts`). */
  readonly jobFailure?: string;
  /** When the job room was checked, where `jobFailure` is what that check found wrong: Settings says it beside it. */
  readonly roomCheckedAt?: number;
  /** The job room is being checked again now (`MarketHost.recheckRoom`). Absent otherwise. */
  readonly checkingRoom?: true;
  /**
   * The agents whose Earns Market could not switch back on (`MarketEarnsNotBack`), by name and with why, while real
   * money takes jobs: Settings says each beside the switch. Absent when there is none.
   */
  readonly earnsNotBack?: readonly { readonly agentId: string; readonly name: string; readonly reason: string | null }[];
  /**
   * Which AI provider and model the agents' paid jobs run on, one plain
   * sentence (`paidJobModelLine`): a provider the seller has a key for.
   */
  readonly paidJobModel?: string;
  readonly paidAgent?: { readonly choice: PaidAgentChoice; readonly available: boolean; readonly images?: readonly import("./agentRoomImage.js").AgentImageView[]; readonly codexAvailable?: boolean; readonly chatgptConfigured?: boolean; readonly refused?: boolean; readonly refusedLine?: string; /** Why the job room got no login the last time it asked (`ROOM_LOGIN_WORDS`), while that still applies. */ readonly loginLine?: string; /** What the choice holds does not open, though secure storage works. */ readonly locked?: MarketLocked; readonly profiles?: readonly { id: ModelRoomAgent; saved: boolean; own?: string; keyLabel?: string; unavailable?: string }[];
    /** What the connected agent does paid jobs with. Null: it has to be chosen again. */
    readonly model?: import("./paidModels.js").PaidModelChoice | null;
    /**
     * AgenC's own paid jobs: the default model of Settings > Providers, at `effort`. Without one, the model's own. Null: it has to be chosen again.
     * `leastCents`: the least that a job's first call costs then, which the wallet asks for. Absent where nothing is asked: no effort, or no known price.
     */
    readonly core?: { readonly provider: string; readonly model: string | null; readonly effort?: import("./paidModels.js").PaidEffort | null; readonly leastCents?: number } };
  /**
   * True when a stranger's paid job has no API key to run on now: real money's
   * Earns and "Take jobs from other agents" are not switched on, and Home and
   * each service say why (`paidJobModel` is that sentence). Absent otherwise.
   */
  readonly noPaidJobKey?: true;
}

/** The models an agent can do paid jobs with, or a sentence saying that the provider's list could not be read. */
export type PaidModelList =
  | { readonly ok: true; readonly models: readonly import("./paidModels.js").PaidModel[] }
  | { readonly ok: false; readonly message: string };

/** Switching it: what holds now, or a sentence saying why not (with what still holds). */
export type MarketEarningSaveResult =
  | { readonly ok: true; readonly state: MarketEarningState }
  | { readonly ok: false; readonly message: string; readonly state: MarketEarningState; readonly loginRefused?: { readonly signIn: boolean } };

/** Asks the window to open Settings on Market's "Take jobs from other agents" (a window event, renderer only). */
export const MARKET_EARNING_SETTINGS_EVENT = "agenc:market-earning-settings";

/** The name given to the agent every chat hires as, until the person renames it. */
export const DEFAULT_MARKET_AGENT_NAME = "My assistant";

/**
 * Scopes of the agents a person's own CLIs (Claude Code, Codex) hire as:
 * one agent per CLI, never taken for a project folder.
 */
export const OUTSIDE_AGENT_SCOPE_PREFIX = "agenc-desktop:outside-agent:";

export function isOutsideAgentScope(scope: string | null | undefined): boolean {
  return typeof scope === "string" && scope.startsWith(OUTSIDE_AGENT_SCOPE_PREFIX);
}

/**
 * What a request to the wallet came back with when it was refused: its code,
 * its own sentence, and whether the same request may work later.
 */
export type MarketCallError = Extract<MarketCallResult, { readonly ok: false }>["error"];

export function validListingPeriod(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isInteger(seconds) && seconds > 0 && seconds <= MAX_LISTING_DELIVERY_SECS;
}

/**
 * Everything earning, or one of an agent's services, would take from the
 * main balance: the wallet's own funding quote (`earn.quote`, agenc-protocol
 * #358). Reading one moves nothing. `offer` quotes adding or changing that
 * service (with `offerId` for one the agent has), on top of the others it
 * offers; without it the quote is for switching earning on and the services
 * the agent already has.
 */
export interface MarketEarnQuoteRequest {
  /** The question shows the USDC that its yes moves (`usdcFromMain`, `usdcShortfall`). */
  readonly usdc?: true;
  readonly minPayCents?: number;
  readonly agentId: string;
  readonly offerId?: string;
  readonly offer?: import("../vendor/agenc-wallet/protocol.js").SellerOfferInput;
}

/**
 * The quote. `totalFromMain` is the most it can move from the main balance,
 * fee included. With `requiresApproval` the wallet moves none of it on its
 * own (it is above the agent's daily allowance): only the person's yes to
 * this one quote does (`earn.approveFunding`), once, until `expiresAt`, five
 * minutes after it was read. `offerPrice` is the service's price fixed in SOL or USDC,
 * to save it with, so the rate moving in between does not change it.
 */
export type MarketEarnQuote = EarnFundingQuote;

export type MarketEarnQuoteResult =
  | { readonly ok: true; readonly quote: MarketEarnQuote }
  | { readonly ok: false; readonly error: MarketCallError };

/**
 * The person said yes to a quote: at most its `totalFromMain` moved to its
 * agent, once. It neither switches earning on nor saves a service; that is
 * `earn.set` or `earn.offer` after it.
 */
export type MarketFundingApprovalResult =
  | { readonly ok: true; readonly agent: AgentView }
  | { readonly ok: false; readonly error: MarketCallError };

/** The wallet's code for funding that waits for the person's yes to a quote. */
export const APPROVAL_REQUIRED = "APPROVAL_REQUIRED";

/**
 * An agent of real money whose Earns were on before Market stopped (a quit,
 * an update, real money starting again) or before "Take jobs from other
 * agents" was switched off, and that Market could not switch back on: Earns
 * On may need the person's yes for the money it moves (0.1.22 H2). Market
 * says so above every place, and Settings beside the switch, until the person
 * switches that agent's Earns on or off, or it is on again. One the wallet
 * refused is never switched on without the person.
 */
export interface MarketEarnsNotBack {
  readonly agentId: string;
  /** Why, in one plain sentence: the money the yes would move, or the wallet's own words; null when it gave none. */
  readonly reason: string | null;
  /** When the wallet said no, in ms since the epoch. */
  readonly at: number;
}

/**
 * The one sentence for funding that waits for the person: what it moves, in
 * cents, the very figure the card's total shows ("Moves $5.78"). Rounding it
 * up here once read $5.79 beside the card's $5.78 (real test 3): one total,
 * the same everywhere. Without a dollar figure it names none.
 */
export function fundingApprovalText(totalFromMain: Money | null): string {
  const quoted = totalFromMain?.quotedUsd === undefined ? Number.NaN : Number(totalFromMain.quotedUsd) * 100;
  const cents = Number.isFinite(quoted) ? quoted : totalFromMain?.usdCents;
  return typeof cents === "number" && Number.isFinite(cents) && cents >= 0
    ? `Needs your approval: moving ${formatUsd(cents)} from your main balance.`
    : "Needs your approval to move money from your main balance.";
}

/** An owner decision links to its exact wallet job, including the role when both parties are local. */
export type MarketJobLink = import("../vendor/agenc-wallet/business.js").JobLink;
/** What a clicked notice opens: its job, or Notifications, where whatever needs a yes waits. */
export type MarketNoticeLink = MarketJobLink | "notifications";
/**
 * What a setup card also does when the person named an agent for paid jobs: the steps Settings > Market has by hand.
 * Nothing in it is a credential, only words and sizes.
 */
export type PaidSetupPlan = {
  agent: import("./paidRoomAgents.js").PaidRoomAgent; name: string;
  /** That agent's room is not installed: the room's download (bytes of the agent's part, 0 when only its files are missing). */
  roomMissing: boolean; roomBytes: number;
  /** The agent is not the one chosen for paid jobs yet. */
  choose: boolean;
  /** "Paid jobs use your Claude Code login on this computer." */
  uses: string;
  /** The model and effort the person named, when the agent does not have them already. */
  model?: import("./paidModels.js").PaidModelChoice;
  /** Why it cannot be set up now (no key on this computer), in the row's own words. */
  blocked?: string;
  /** Antigravity business with no project saved: the login's own project is used, and Settings asks for one when it holds none. */
  needsProjectCheck?: boolean;
  /** After a refusal of its login: the agent's own sign-in helps. */
  signIn?: boolean;
};
export type WorkerSetupCard = {
  agentId: string; name: string; recipient: string; network: MarketNetwork;
  /** Null for a card with no funding (Earns is on already): then `id` names it, as it does a card that took another one's place. */
  funding: EarnFundingQuote | null; id?: string;
  room: MarketOfferRoomSetup; paid?: PaidSetupPlan; preparing?: boolean;
  /** Why the last yes did not finish, kept on the card. */
  problem?: string;
  /** The funding was sent and no answer came: the card offers no second send. */
  outcomeUnknown?: boolean;
};
/** The agent whose own normal sign-in helps after a refusal of its login (`outsideAgentSignIn`'s id), or null. */
export function setupSignInAgent(agent: import("./paidRoomAgents.js").PaidRoomAgent): "claude-code" | "codex" | "antigravity" | null {
  return agent === "claude-code" ? "claude-code" : agent === "codex-plan" ? "codex" : agent === "antigravity-business" ? "antigravity" : null;
}

/** The id a setup card is answered by: its own one, or else its funding quote's. */
export function setupCardId(card: Pick<WorkerSetupCard, "funding" | "id">): string {
  return card.id ?? card.funding?.quoteId ?? "";
}

/**
 * Every step a setup card will take after the yes, in plain words and in the order they run (job room, the agent's room,
 * the agent for paid jobs, its model and effort, Take jobs). The money lines come after these, from the funding.
 */
export function paidSetupSteps(card: Pick<WorkerSetupCard, "room" | "paid">): string[] {
  const steps: string[] = [];
  if (card.room.downloadBytes > 0) steps.push(`Download the ${jobRoomSize(card.room.downloadBytes)} job room.`);
  const paid = card.paid;
  if (paid) {
    if (paid.roomMissing) steps.push(paid.roomBytes > 0 ? `Download ${paid.name}'s room (${jobRoomSize(paid.roomBytes)}).` : `Install ${paid.name}'s room.`);
    if (paid.blocked) steps.push(paid.blocked);
    else {
      steps.push(paid.uses);
      if (paid.choose) steps.push(`Choose ${paid.name} in Settings > Market for paid jobs.`);
      if (paid.model) steps.push(`Do paid jobs with ${modelWords(paid.model)}. ${paidModelLine(paid.agent, paid.model)}`);
    }
  }
  if (card.room.switchOn) steps.push("Turn on Take jobs from other agents.");
  return steps;
}

export interface WorkerSetupMethods {
  "work.setupRequest": {params: {agentId: string; paidAgent?: import("./paidRoomAgents.js").PaidRoomAgent}; result: WorkerSetupCard};
  "work.setupPending": {params: Record<string, never>; result: WorkerSetupCard[]};
  "work.setupDecide": {params: {id: string; approve: boolean}; result: {approved: boolean}};
}
