import type { MarketToolConnection } from "./marketTools.js";
import { servicePidFile } from "../../vendor/agenc-wallet/service-lock.js";
import { legacyPidBlocksStart } from "./legacyPid.js";
import { compareVersions, isValidVersion } from "../updateManifest.js";
import walletPin from "../../../packaging/wallet-service.json";
import { walletArguments } from "./pinnedWallet.js";
import { roomLoginWords, CODEX_PLAN_UNAVAILABLE, isCodexChoice, MODEL_ADMISSION, paidJobMs, paidJobsOff, PAYS_TOO_LITTLE, paysTooLittleLine, type NamedPaidModel } from "../../shared/paidAgent.js";
import { jobTime, PAID_EFFORTS, type PaidEffort, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import { LoginRefused } from "./hostLogin/types.js";
import { imageId, isAgentImageId } from "../../shared/agentRoomImage.js";
import type { AgentRoomDownloads } from "./agentRoomDownloads.js";
import { isPaidRoomAgent, paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import {captureBusiness,installRestoredDrafts,readRestoredBusiness,withBusinessSnapshot} from "./businessRestore.js";
/**
 * Runs the AgenC wallet for this app and holds the only owner connection.
 *
 * The wallet is a separate process on purpose. It holds the keys and builds
 * every marketplace transaction; this app, the renderer and every agent only
 * send it plain requests over a private local socket. The process is started
 * with its secrets on stdin and stops when that pipe closes, so it can never
 * outlive the app.
 *
 * Where the person's service manager can run it (`marketBackground.ts`), it
 * does instead, so an agent that takes paid jobs keeps taking them with the
 * app closed. That service starts locked; this app hands it the same
 * secrets over a private socket, and when it starts again it proves it holds
 * them instead of sending them twice. When the app closes it stops that
 * service, unless an agent takes jobs.
 *
 * Two connections exist:
 *   - the OWNER connection, used for the Market panel (everything is allowed);
 *   - an AGENT connection, narrowed to one agent id, used for the chat tools.
 *     A tool call physically cannot reach an owner-only request.
 */

import { walletConnection, type PinnedWallet, type WalletPeer, type WalletProcess, type WalletProcessTarget } from "./walletProcess.js";
import { holdDecision, waitingDecisions, labelWallet, newerWallet, onlySavedDecisions, rotateEmptyRegistration, registration, retiringRegistration, cancelRegistration, rotateRegistration, collectedRegistration, serviceGeneration, HANDOVER_WORDS, holdNewClaims, inactiveClaims, liveService, paidClaims, retireWallet } from "./updateHandover.js";
import { createPublicCatalogClient } from "./marketFind.js";
import {setupHalted, setupRefusalLine, WorkerSetupController} from "./workerSetup.js";
import { WorkPrices } from "./workPrices.js";
import { noteWorkAnswer } from "./workAnswers.js";
import { noteSubmitCard, noteSubmitReady } from "./roomResultReady.js";
import { namesChosenRoom } from "./chosenRoom.js";
import { PortableOffers } from "./portableOffer.js";
import { DISCOVERY_CAPABILITY, DISCOVERY_UPDATE, needsDiscovery, type DiscoveryQuery } from "../../vendor/agenc-wallet/discovery.js";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fetchDisplaySolUsd } from "./marketPublicReads.js";
import { plainNames, withPlainNames } from "./plainNames.js";
import { promisify } from "node:util";
import {
  connectWallet,
  WalletClientError,
  type WalletClient,
} from "../../vendor/agenc-wallet/socket-client.js";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { matchesCreditQuote, type CreditQuote } from "../../shared/usdcCredits.js";
import { AGENT_METHODS, type MethodParams, type MethodResult, type PriceInput, type WalletEvent, type WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import type { AgentView, JobView, WalletOverview } from "../../vendor/agenc-wallet/types.js";
import { scopedChildCall } from "./childRoomHost.js";
import { openBackgroundWallet, UnlockRefused, unlockServerKeyFile } from "../../vendor/agenc-wallet/unlock.js";
import {
  DEFAULT_MARKET_AGENT_NAME,
  isOutsideAgentScope,
  type EarlierKeyResult,
  type MarketBackupInfo,
  type MarketCallResult,
  type MarketConnectionSaveResult,
  type MarketConnectionState,
  type MarketEarningMode,
  type MarketEarningSaveResult,
  type MarketEarningState,
  type MarketHostState,
  type MarketJobRoomDownload,
  type MarketJobDoors,
  type MarketJobDoorsState,
  type MarketJobWorker,
  type MarketJobWorkerState,
  type MarketLocked,
  type MarketNetwork,
  type MarketOfferRoomSetup,
  type MarketPlace,
  type MarketPlaceUse,
  type MarketRestartResult,
} from "../../shared/market.js";
import { doorsFile, doorsText, NO_DOORS, parseDoors, PICTURES_OFFERED } from "./jobRoom/doors.js";
import { JOB_WORKER_LABELS, parseWorker, workerFile } from "./jobWorker.js";
import { APPROVAL_REQUIRED, FUNDING_UNCONFIRMED, fundingApprovalText, STILL_SAVING, validListingPeriod } from "../../shared/market.js";
import type { MarketEarnQuoteRequest, MarketEarnQuoteResult, MarketEarnsNotBack, MarketFundingApprovalResult, PaidModelList, PaidSetupPlan } from "../../shared/market.js";
import { walletWords } from "./walletWaits.js";
import { listAllJobs } from "../../shared/marketJobs.js";
import {
  AGENC_CONNECTION_URL,
  CONNECTION_WORDS,
  connectionFromInput,
  connectionSecrets,
  hideConnection,
  MarketConnectionError,
  type ConnectionCheck,
} from "./marketConnection.js";
import {
  backgroundName,
  backgroundUnitState,
  forgetEarlierFiles,
  plainSettings,
  ServiceStatusUnknown,
  unlockSocketPath,
  type BackgroundServiceManager,
  type BackgroundSpec,
} from "./marketBackground.js";
import { outputAgreementFromSpec } from "../../vendor/agenc-wallet/job-exchange.js";
import { withAutoTurnedDownWords } from "../../shared/deliveryUnread.js";
import { plainJobFailure, stoppedJobLine, withFailureReasons } from "./jobFailure.js";
import { providerName } from "./jobKeys.js";
import { practiceOfferRefusal, presentRoomStates, roomCheckText, roomPassedSince, RoomNotReadyLines, roomNotReadyText, roomTakeRefusal, withTakeWords } from "./roomNotReady.js";
import { redactForLog } from "../logRedaction.js";
import { ROOM_CHECK_UNKNOWN, ROOM_NEEDS_UPDATE, roomCheckWords, selfTestFailure } from "./roomCheckWords.js";
import { runRoomCheck } from "./roomRecheck.js";
import { walletLogLine } from "./walletLogLine.js";
import { RoomFilesError, ROOM_FILES_WORDS, type RoomFilesProgress } from "./jobRoomFiles.js";
import { earningFile, EARNING_WORDS, type EarningChoice } from "./marketEarning.js";
import { MarketSecretsError, type NewUnlockSecret } from "./marketSecrets.js";
import { PAID_JOB_KEY_MISSING } from "./paidJobModel.js";
import { marketJobRoomsDir } from "./marketRooms.js";
import { MarketCallBook } from "./marketCalls.js";
import { walletPolls, type PolicyView } from "./clientPolicy.js";
import type { SharedReadsLink, SharedReadsState } from "./sharedReadsLink.js";
import { heldBriefs } from "./heldBriefs.js";
import { MarketOffers, type WalletInstance } from "./marketOffers.js";

/** The service creates the vault under its own lock. Only its private stdin carries the secret. */
function provisionBackgroundWallet(node: string, entry: MarketServiceEntry, dataDir: string, network: MarketNetwork,
  env: NodeJS.ProcessEnv, secret: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [...walletArguments(entry), "provision", "--data-dir", dataDir, "--network", network], {
      env, stdio: ["pipe", "ignore", "ignore"], windowsHide: true, timeout: READY_TIMEOUT_MS, killSignal: "SIGKILL",
    });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error("Wallet provisioning failed.")));
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify({ unlockSecret: secret.toString("base64") }) + "\n");
  });
}

const execFileAsync = promisify(execFile);

/** The wallet service needs this Node or newer. */
const MIN_NODE_MAJOR = 22;
const READY_TIMEOUT_MS = 30_000;
/**
 * How long a wallet this app runs as its child has to close before it is
 * killed. Closing asks a job program in progress to end (it has 2 s before it
 * is killed, `ABORT_GRACE_MS` in the worker), then takes the services off
 * offer (up to 4 s, `CLOSE_PAUSE_BUDGET_MS` in the wallet). Still under the
 * app's own 15 s for quitting.
 */
export const STOP_TIMEOUT_MS = 8_000;
/** How long the app waits, when it closes, to hear whether an agent takes jobs. */
const RELEASE_ASK_MS = 3_000;
const MAX_RESTARTS = 4;
const WALLET_LOCK_CONFLICT = "The wallet is already open in another program on this computer.";
class WalletStartupConflict extends Error {}
const WALLET_RECOVERY = "Restart your computer, then open Market.";

/**
 * A previous wallet can finish paid work during an update. New spending
 * waits until this build's wallet takes its place (`#updateWhenIdle`).
 */
export const WALLET_UPDATE_LINE = "New spending is paused for the Market update. Check paid work in Jobs and try again when it finishes.";

/**
 * This one for real money that cannot say whether an agent has a paid job
 * (`showsEveryJob`): nothing stops it on a guess, so this build's wallet
 * starts only after the computer restarts, as for a change in Settings
 * (`EARNING_WORDS.olderLater`).
 */
export const WALLET_UPDATE_RESTART_LINE = "AgenC is finishing a Market update. Restart your computer to continue.";

/**
 * Said by the update when it did not install because Market could not hand over (0.1.20 D5): an agent may be
 * doing a paid job, or Market did not answer or could not stop its wallet. Market goes on as before.
 */
export const UPDATE_WAITS_FOR_MARKET = "An agent may be doing a paid job, so the update did not install. Try again once it is done.";

/** Said on the update while it waits for an agent's paid job before it installs (review 30, MAJOR 3). */
export const UPDATE_WAITS_FOR_PAID_JOB = "Waiting for an agent's paid job to finish before installing.";

/**
 * Said by the update when the background wallet was stopped but had not exited by `UPDATE_STOP_WAIT_MS` (0.1.22 H):
 * Solana calls still in flight hold it a while after its stop, which is no paid job.
 */
export const UPDATE_WAITS_FOR_MARKET_STOP = "Market is still stopping, so the update did not install. Try again in a moment.";

const LEGACY_WALLET_SOCKET_DIGEST = "9bc296b9314117c3d9d35359fbe36bd7f6db1eab6d8d6ad123966ffa5fcfd361";
/**
 * The wallet programs in release order, newest first. Include the current pin for
 * builds selecting an older one. Only older pins can enter the handover path.
 * A new version takes the first row, and the released pin of the one before it stays below.
 */
const WALLET_RELEASES = [
  ["0.1.44", walletPin.bundle.sha256],
  ["0.1.43", "a64b11311247ffc185d859b14c7f05f0ebe1c1427ee1b361061b4fe05af55fba"],
  ["0.1.42", "6e8b867ca26de740f1b45d7e5e40574a874a995149b0eb5cef700c2d68198372"],
  ["0.1.41", "22131a7397519aeaccac8521e1033e629abc0c60db27fb524213bb1d9462a679"],
  ["0.1.39", "c5e158073cda32669301d03234c4dd529016a3c40df5845b1d3b700337568161"],
  ["0.1.38", "96067575640ec5859473ed1d1c30364fd2221e34ee06704bb02142552511be99"],
  ["0.1.37", "6a44d0052f24d07446c6d51504b6f6eb5bfa305f2c9a04a4e8283915d8bb904a"],
  ["0.1.36", "b3012ae6dd9ec304ca298df7dba6dc6003d180a7cec8a42bb2b0aaa18e2b8526"],
  ["0.1.35", "f47af632e5d6b4e73677577e21f35ba458bcfa6c4839b84ed3e7c01d5353a7fb"],
  ["0.1.34", "c94358e7503c9ecf1d08ed4eaf61b049495e87d74bfc11878d2d904b9029dce0"],
  ["0.1.33", "b608bcd894587bc13842fcdab99595ebe755f0e27f881641f5800e0223b365fa"],
  ["0.1.32", "8e6a4f0cf7f9b82059828dd37f4dcbd0ae642568e4e3161ac90983a50648cfcb"],
  ["0.1.31", "05084d786762f042edbafb260b2b5e546393b7d1de18a752d0e5ed0df81f8c1e"],
] as const;

function laterReleases(pin?: string, version?: string) {
  const index = WALLET_RELEASES.findIndex(([, digest]) => digest === pin);
  if (index >= 0) return WALLET_RELEASES.slice(0, index);
  return isValidVersion(version) ? WALLET_RELEASES.filter(([v]) => compareVersions(v, version) > 0) : [];
}

function newerWalletMessage(version: string): string {
  return `Market from AgenC ${version} is running. Open AgenC ${version} or newer to use it.`;
}

/** Allow a slow graceful shutdown two intervals before forcing the same process to exit. */
const UPDATE_STOP_WAIT_MS = 30_000;
const UPDATE_STOP_LOOK_MS = 500;

/** Said while Market is stopped for an update that is installing (0.1.20 D5). */
export const UPDATING_LINE = "AgenC is restarting to finish an update.";

/** While that wallet's agents may have a paid job, it is asked this often whether they are done. */
const WALLET_UPDATE_LOOK_MS = 30_000;

/**
 * Whether a request from the panel can move money, or set something going
 * that does: switching earning on, putting up or changing a service, a quote
 * and the yes to it, a hire, a request posted from the balance, and the yes
 * to a hire or request. Reads, and taking a service off offer, do not.
 */
export function movesMoney(method: string, params: unknown): boolean {
  const asked = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    // A recheck can resume the seller's existing listing intent after it passes.
    case "work.list":
      return asked.checkRoom === true;
    case "earn.checkRoom":
      return asked.ready !== false;
    case "work.quote":
      // A paid job may still need a Submit or Give Back while admissions are closed.
      return asked.action !== "submit" && asked.action !== "release";
    case "earn.set":
      return asked.enabled === true;
    case "earn.offer":
      return asked.offer !== null && asked.offer !== undefined;
    case "earn.quote":
    case "earn.approveFunding":
    case "work.choose":
    case "work.quoteManual":
    case "work.startManual":
    case "business.resume":
    case "child.request":
    case "agents.setBudget":
    case "agents.setPolicy":
    case "agents.fund":
    case "agents.reclaim":
    case "agents.retire":
    case "wallet.transferQuote":
    case "wallet.creditQuote":
    case "wallet.confirmTransfer":
    case "wallet.withdraw":
    case "wallet.quotePost":
    case "wallet.quoteHire":
    case "jobs.retireRegistration":
    case "jobs.rate":
    case "jobs.confirmReview":
    case "jobs.approve":
    case "jobs.askChanges":
    case "jobs.refund":
    case "jobs.acceptTurnDown":
    case "jobs.dispute":
    case "market.postContest":
    case "market.post":
    case "market.hire":
    case "wallet.post":
      return true;
    case "jobs.decideContest":
    case "child.decide":
    case "approvals.decide":
      return asked.approve === true;
    default:
      return false;
  }
}

/** Whether a wallet's overview names the selling wallet's contract (`EARN_FINISHING`, as `showsEveryJob` reads it). */
export function isSellingWallet(overview: unknown): boolean {
  const capabilities = (overview as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes(EARN_FINISHING);
}

/** Only these existing-job decisions can pass the spending pause. */
function decisionCapability(method: WalletMethod): string | null {
  switch (method) {
    case "jobs.reviewRecord":
    case "jobs.draftReview":
    case "jobs.confirmReview":
    case "jobs.approve":
    case "jobs.askChanges":
    case "jobs.refund":
    case "jobs.dispute":
      return "delivery-review-v4";
    case "jobs.turnDownQuote":
    case "jobs.acceptTurnDown":
      return "worker-waiver-v1";
    case "jobs.ratingQuote":
      return "money-operations";
    case "jobs.contestQuote":
    case "jobs.quoteContest":
    case "jobs.decideContest":
      return "contests";
    case "wallet.usdcCredits":
    case "wallet.creditQuote":
    case "wallet.confirmTransfer":
      return "usdc-credits";
    default:
      return null;
  }
}

/** Longest a restore may take: unsealing a backup is deliberately slow. */
const RESTORE_TIMEOUT_MS = 90_000;
/** Largest backup file this app will read or write. */
export const MAX_BACKUP_FILE_BYTES = 128 * 1024 * 1024;
/** The backup size limit in words, the same text the wallet uses. */
export const MAX_BACKUP_LIMIT_TEXT = `${MAX_BACKUP_FILE_BYTES / (1024 * 1024)} MiB`;
/** Play money given to an empty practice wallet ($50 at the practice rate). */
const PRACTICE_LAMPORTS = "500000000";

/** Where the wallet service's code is, and whether it can run practice mode. */
export interface MarketServiceEntry {
  readonly sha256?: string;
  readonly file: string;
  /** "checkout" resolves its own dependencies, so practice money works. */
  readonly kind: "bundle" | "checkout";
}

export interface EarnExecutorConfig {
  readonly jobRoom?: true;
  readonly isolatedJobRoom?: boolean; readonly reserveRevisionBudget?: boolean;
  readonly argv: readonly string[];
  readonly mode: "sandboxed";
  readonly envAllowlist: readonly string[];
  /** What the wallet runs before every claim (earnReadiness.ts). Without it a sandboxed job program takes no job. */
  readonly readiness?: { readonly argv: readonly string[]; readonly timeoutMs: number };
  readonly timeoutMs: number;
}

/** What a way of running jobs must hold to: strangers' jobs run only in a job room. */
export interface EarnNeeds {
  readonly strangers: boolean;
}

/**
 * Whose jobs an agent may take with real money. "off": none. "own-jobs":
 * only those this wallet's own agents ask for. "open": anyone's.
 */
export type RealMoneyEarning = MarketEarningMode;

/** Where deliveries are kept on the real marketplace. */
export interface DeliveryStoreConfig {
  /** A delivery with fingerprint `h` is read from `<base>/artifacts/<h>`. */
  readonly artifactBaseUrl: string;
  /** Where an earning agent publishes its work, signed with its own wallet. */
  readonly artifactUploadUrl: string;
  /** The marketplace registry: deliveries are read from it as `<base>/<h>`, and go there while the route above is away. */
  readonly artifactRegistryUrl?: string;
}

export interface MarketHostDeps {
  readonly desktopVersion?: string;
  /** Settles after the local key socket is listening and its per-start token has been written. */
  readonly keyDoorReady?: () => Promise<boolean>;
  pinUpdateProcess?(peer: WalletPeer): Promise<PinnedWallet>;
  bindUpdateProcess?(target: WalletProcessTarget, signal: AbortSignal): Promise<WalletProcess>;
  verifyPairedService?(pin?:string, agentId?:string):Promise<void>;
  /**
   * The verified local or paired room's processing description for private
   * files sent to `recipient` (null: any confirmed worker), or null when no
   * verified room terms exist. Tracks B and C supply it at the final merge.
   */
  privateProcessing?(recipient: string | null): Promise<string | null>;
  /** The one seller paired with a remote room and how its jobs run there. Other sellers keep `earnExecutor`. */
  pairedExecutor?(): { agentId: string; executor: EarnExecutorConfig } | null;
  pairedServicePin?(agent:string):Promise<import("../../vendor/agenc-wallet/seller-terms.js").ServicePin | null>;
  /** The app's profile folder; the wallet lives in `<userData>/wallet`. */
  readonly userDataPath: string;
  /** Locate the service, or null when this build does not carry it. */
  readonly resolveService: () => MarketServiceEntry | null;
  /** A Node runtime for the service (the bundled Core's, or one on PATH). */
  readonly resolveNode: () => string;
  /** Environment for the service: PATH and the like, never provider keys. */
  readonly serviceEnv: () => NodeJS.ProcessEnv;
  /** The secret that unlocks the real wallet. May throw a sentence to show. */
  readonly unlockSecret: () => Buffer;
  /** A new one, for a wallet put back from a backup while that one does not open. Absent: such a restore is refused. */
  readonly newUnlockSecret?: () => NewUnlockSecret;
  /** On a Mac: try the keychain entry an earlier AgenC may have sealed with (earlierKey.ts). macOS asks the person. */
  readonly openEarlierKey?: () => Promise<EarlierKeyResult>;
  /**
   * How an earning agent runs a job, or null when this host cannot. Told
   * whether the jobs are strangers' (anyone's, with real money): then it must
   * be the job room's way, or null. Practice jobs and this wallet's own are not.
   */
  readonly earnExecutor: (needs?: EarnNeeds) => EarnExecutorConfig | null;
  /** A preconfigured room to enable while its host setting exists. */
  readonly conditionalRoom?: () => { setting: string; when?: "core"; executor: EarnExecutorConfig } | null;
  readonly defaultRoomSetting?: string;
  readonly liveRoom?: () => {setting:string; keyStore:string; coreCandidates:string[]; baseFiles:string[]; agentFiles:string[]; models?:string; codexFiles?:string[]; piFiles?:string[]; piAgents?:string[]; acpFiles?:string[]; acpAgents?:Record<string,{needsExpiry?:boolean}>; generationFiles:string[]} | null;
  /** Whether this computer can run a paid job in a sealed virtual computer. Default no. */
  readonly hasJobRoom?: () => boolean;
  /**
   * The last lines a failed job's program kept for the agent `agentId`, read
   * once (`takeJobFailure` in jobFailure.ts), or null. Absent: none are read.
   */
  readonly jobFailure?: (agentId: string) => readonly string[] | null;
  /**
   * The sentence the newest check before a claim about the saved login chosen now kept for what it found wrong
   * (`readRoomCheckFailure` in jobFailure.ts), or null; with `since`, only from a check that started since then.
   * Absent: none is read.
   */
  readonly roomCheckFailure?: (since?: number) => string | null;
  /**
   * How the newest check before a claim about the saved login chosen now ended (`readRoomCheck` in jobFailure.ts):
   * passed, or failed with the line it kept (Market says it only in its own words, `roomCheckWords`), and when it
   * `started`. Absent: unknown.
   */
  readonly roomCheck?: () => { readonly ok: boolean; readonly said: string | null; readonly started?: number } | null;
  /** Forget how the room's last check ended (another agent was chosen for paid jobs): its words were about that one. */
  readonly forgetRoomCheck?: () => void;
  /** The person's own CLIs that can do a job without a job room (own jobs, practice), found on this computer. */
  readonly jobWorkerCommands?: () => { readonly claude: string | null; readonly codex: string | null };
  /** Whose jobs may be taken with real money. Default "off". */
  readonly realMoneyEarning?: () => RealMoneyEarning;
  /**
   * Settings > Market's "Take jobs from other agents" and what decides beside
   * it (marketEarning.ts). Absent: Settings has no switch to show or keep.
   */
  readonly earningChoice?: EarningChoice;
  readonly agentRooms?: AgentRoomDownloads;
  readonly paidAgentState?: () => NonNullable<MarketEarningState["paidAgent"]>;
  readonly checkPaidLogin?: (choice: "codex-plan" | "claude-code") => Promise<string>;
  readonly setPaidAgent?: (choice: PaidAgentChoice, token?: string, receipt?: string) => void | Promise<void>;
  /** The models the agent can do paid jobs with. Those of OpenCode and Nous are read from their own list. */
  readonly paidModels?: (agent: PaidRoomAgent) => Promise<readonly PaidModel[]>;
  /** The model and effort a person named in a chat, as a choice for that agent. Throws a `ModelRefused` with what to say. */
  readonly namedPaidModel?: (agent: PaidRoomAgent, said: NamedPaidModel) => Promise<PaidModelChoice>;
  /** What the agent would do paid jobs with now. Null: its model has to be chosen again. */
  readonly paidModelNow?: (agent: PaidRoomAgent) => PaidModelChoice | null;
  /** Checks the model with the agent's account and saves it for the next job. Throws a `ModelRefused` with what to say. Core has only an effort. */
  readonly setPaidModel?: (agent: PaidAgentChoice, model: string | undefined, effort: PaidEffort | undefined, shown?: PaidModel) => Promise<void>;
  /** The model or agent shown in Settings for paid jobs. */
  readonly paidJobModel?: () => string | null;
  /**
   * True when a stranger's paid job has no API key to run on now
   * (`paidJobModel` finds none). Then real money's Earns and Settings' "Take
   * jobs from other agents" are not switched on. Absent: never missing.
   */
  readonly paidJobKeyMissing?: () => boolean;
  /** How often a change of whose jobs real money takes looks again while a paid job finishes. Tests set it short. */
  readonly earningLookMs?: number;
  /** How long a control request to the wallet may take before it counts as unknown. Tests set it short. */
  readonly controlDeadlineMs?: number;
  /** How long one agent's Earns On may take when Market gives Earns back (`RESTORE_EARNS_MS`). Tests set it short. */
  readonly restoreEarnsMs?: number;
  /** How long after Earns On got no answer Market looks again (`RESTORE_AGAIN_MS`). Tests set it short. */
  readonly restoreAgainMs?: number;
  /** How long the update waits for the background wallet to exit after its stop (`UPDATE_STOP_WAIT_MS`). Tests set it short. */
  readonly updateStopWaitMs?: number;
  /** Initial time allowed for the bundled status reader to start. */
  readonly updateProbeTimeoutMs?: number;
  /** How long quitting waits at most for a paid job real money in this app is doing (`finishPaidJobs`). Tests set it short. */
  readonly quitWaitMaxMs?: number;
  /** Told Settings > Market's "Take jobs from other agents" every time it changes (`earningState`). */
  readonly onEarning?: (state: MarketEarningState) => void;
  /** Shows Settings > Market, where a setup card's steps run. */
  readonly showMarketSettings?: () => void;
  /**
   * The job room's system files, downloaded once when the person asks
   * (jobRoomFiles.ts). Absent: Settings offers no download.
   */
  readonly roomFiles?: RoomFilesDownloader;
  /**
   * The real marketplace's delivery store, or null to go without one: an
   * earning agent then delivers a fingerprint only, and a buyer sees a
   * delivery only when its provider published a link.
   */
  readonly deliveryStore?: () => DeliveryStoreConfig | null;
  /**
   * The person's own Solana connection for real money, or null for the public
   * one. It usually carries an API key: it goes to the service on stdin and
   * is kept out of the log.
   */
  readonly rpcUrl?: () => string | null;
  /** Validated release setting for the mainnet wallet only. */
  readonly mainnetUsdcTable?: string | null;
  /**
   * Where Settings keeps the person's own Solana connection, and how one is
   * checked before it is kept. Absent: Settings has none to show or keep.
   */
  readonly ownConnection?: OwnConnectionStore;
  /** The refresh rates AgenC's server asks for. Absent: the built-in defaults. */
  readonly clientPolicy?: ClientPolicyPort;
  /** Shared Market reads: the person's switch and what the wallet is told (sharedReadsLink.ts). */
  readonly sharedReads?: SharedReadsLink;
  /**
   * The person's service manager, which keeps the wallet running while an
   * agent takes jobs and the app is closed. Null or absent: earning stops
   * with the app, as it always did.
   */
  readonly background?: () => BackgroundServiceManager | null;
  /** Whether the wallet for a network runs under that manager. Absent: real money only. */
  readonly backgroundAllowed?: (network: MarketNetwork) => boolean;
  /** How often a wallet an earlier build left in the background is asked whether its job is done. Tests set it short. */
  readonly walletUpdateLookMs?: number;
  readonly onState: (state: MarketHostState) => void;
  /** Display only. A wallet read must never trigger startup or notification catch-up. */
  readonly onPanelRead?: (state: MarketHostState) => void;
  readonly onEvent: (event: WalletEvent) => void;
  readonly log: (line: string) => void;
}

/** Brings the job room's system files in and puts them in place (`downloadRoomFiles` in jobRoomFiles.ts). */
export interface RoomFilesDownloader {
  /** Resolves once the files are in place; throws a RoomFilesError, whose message is the person's sentence. */
  readonly download: (onProgress: (progress: RoomFilesProgress) => void, signal: AbortSignal) => Promise<void>;
  /** What is on this computer changed: whatever was kept about the room is stale now. */
  readonly changed?: () => void;
}

/**
 * Settings > Market's own Solana connection. The address is a secret: only its
 * host comes out of here.
 */
export interface OwnConnectionStore {
  /** The proxy for this install, also used to recognize an already unlocked background wallet. */
  readonly agencUrl?: () => string;
  /** The host of the connection kept in Settings, or null. Never the address. */
  readonly savedHost: () => string | null;
  /** Set when that one did not open when Market last wanted it, so AgenC's is in use. Reads no secret. */
  readonly locked?: () => MarketLocked | null;
  /** The host of AGENC_MARKET_RPC_URL when it is set: it comes before the one kept in Settings. */
  readonly environmentHost: () => string | null;
  /** Keep this address. Throws a sentence for the person (`MarketConnectionError`). */
  readonly save: (url: string) => void;
  /** Forget the one kept. Throws a sentence for the person (`MarketConnectionError`). */
  readonly remove: () => void;
  /** Whether the address answers, as Solana's main network. Never throws. */
  readonly check: (url: string) => Promise<ConnectionCheck>;
  /**
   * Ask AgenC's connection, the default, whether this install reached
   * today's limit: when it ends, false when it answers, null when it cannot
   * tell. Never throws.
   */
  readonly agencLimitReached?: () => Promise<{ readonly until: number } | false | null>;
}

/** The refresh rates AgenC's server asks for (`ClientPolicy`, clientPolicy.ts). */
export interface ClientPolicyPort {
  view(): PolicyView;
  start(): void;
  stop(): void;
  subscribe(listener: (view: PolicyView) => void): () => void;
  noteLimited(retryAfter?: number, daily?: boolean): void;
}

/** While a paid job finishes before whose jobs change, the wallet is asked again this often. */
const EARNING_LOOK_MS = 5_000;

/** A control request to the wallet that has not answered by then counts as unknown, never as done. */
const CONTROL_DEADLINE_MS = 30_000;
/**
 * How long an update's Off (`#tellOff` during `handOverForUpdate`) waits for the wallet's answer, whatever a look
 * waits: that answer settles its agent whenever it comes. The wallet answers an Off only after its paced Solana reads,
 * behind every call it has queued. 0.1.23 gave each Off 3 s and dropped a later answer: on a tester's Mac
 * (2026-12-03) both agents' answers came late from 21:03 until a buyer's turn-down landed at 21:18, and the update
 * waited for "an agent's paid job" the whole time though every agent was off.
 */
const OFF_ANSWER_MS = 24 * 60 * 60_000;

/**
 * How long one agent's Earns On may take when Market gives back the Earns it
 * switched off to quit, update or start real money again
 * (`#restoreAdmissions`). The wallet reads a funding quote, may move money to
 * the agent, and starts its work (its registration, its services checked
 * again, its first look for jobs): many Solana calls on AgenC's connection,
 * which takes about 1.5 a second. Given a control request's 30 s, and 3 s at
 * quit, 0.1.21's restore never heard back, kept `paused.json`, and nothing
 * asked again, so the agents' Earns stayed off (0.1.22 H).
 */
const RESTORE_EARNS_MS = 5 * 60_000;
/**
 * After Earns On got no answer, or a refusal that may pass (the wallet could
 * not reach Solana), Market looks again this long after, at most
 * `RESTORE_LOOKS` times while it runs; the next start tries again after that.
 */
const RESTORE_AGAIN_MS = 60_000;
const RESTORE_LOOKS = 5;
/** How long what a check of the job room found counts as current when Settings opens (`recheckRoom`). */
const ROOM_CHECK_FRESH_MS = 5 * 60_000;

/**
 * Why an Earns On given back after Off and On (`#giveEarnsBack`) may work later by itself: the marketplace or the
 * wallet did not answer, another change of that agent is under way, or something it needs is not there yet (a key).
 */
const EARNS_MAY_PASS: ReadonlySet<string> = new Set(["NETWORK", "INTERNAL", "BUSY", "NOT_AVAILABLE", STILL_SAVING, FUNDING_UNCONFIRMED]);

/**
 * An agent doing a paid job, or finishing one it claimed before its Earns
 * went off (the wallet's "finishing", which the vendored type may not name
 * yet). Busy agents are never cut off: nothing stops or starts real money then.
 */
export function isBusy(agent: Pick<AgentView, "earn">): boolean {
  const state: string = agent.earn.state;
  return state === "working" || state === "finishing";
}

// A switch can outlive the connection that sent it. Older wallets omit this local detail.
function switchPending(agent: AgentView): boolean {
  return "switchPending" in agent.earn && agent.earn.switchPending === true;
}

/**
 * The wallet's word, in its overview's `capabilities`, for the contract the
 * rules here are built on: `earn.set(false)` answers at once, and an agent
 * still doing a job it claimed reads "finishing", never "off".
 */
export const EARN_FINISHING = "earn-finishing";

/**
 * Whether a wallet's overview can say that no agent has a paid job: it names
 * that contract, or it was started without a way to run a job at all. Its
 * `earning` is the wallet's own word for what it was started with, not an
 * agent's state: in every wallet that has the field (agenc-protocol 2692193
 * to 47719ee0) it is "off" exactly when the start-up line gave it no
 * executor, an option set once when it starts, and such a wallet never
 * starts a job (`start()` returns at once without one). An agent's own "off"
 * proves nothing: a wallet from an older AgenC showed a job still under way
 * as "off" once its agent's Earns went off, so a real-money background one
 * of those is never taken as idle (`#jobsNow`): nothing stops or starts it by
 * itself, and it is left running at quit.
 */
export function showsEveryJob(overview: Pick<WalletOverview, "earning">): boolean {
  const capabilities = (overview as { readonly capabilities?: unknown }).capabilities;
  return overview.earning === "off" || (Array.isArray(capabilities) && capabilities.includes(EARN_FINISHING));
}

/** A model for paid jobs that was not saved, with the sentence that says why. */
export class ModelRefused extends Error {}
/** OpenCode or Nous did not give their list of models. */
export const MODELS_UNREAD = "The list of models could not be read.";

/** The job room's command (`coreEarnExecutor`) with what the wallet knows for each job: Core's program now, the seconds of the job's own model, and its deadline. */
export const liveRoomArgv = (argv: readonly string[]): string[] =>
  argv.map((part, i) => i === 4 ? "{roomCore}" : i === 5 ? "{jobSeconds}" : part === "{jobExpires}" ? "{jobDeadline}" : part);

/**
 * How long quitting waits at most for a paid job real money in this app is
 * doing (`finishPaidJobs`): the longest a job may take, at max effort
 * (`jobTime`), and a quarter of an hour for its delivery.
 */
const QUIT_WAIT_MAX_MS = jobTime({ effort: "max" } as PaidModelChoice) + 15 * 60_000;
/** A check of Market that got no answer waits longer the next time, up to this. */
const PROBE_TIMEOUT_MAX_MS = 30 * 60_000;

/** AgenC's connection is asked about its limit at most this often. */
const AGENC_LIMIT_ASK_GAP_MS = 60_000;

export type MarketBackupResult =
  /** `note`: the backup is back, and what the person has to do all the same. */
  | { readonly ok: true; readonly info: MarketBackupInfo; readonly note?: string }
  | { readonly ok: false; readonly message: string };

/** After "Restored": the wallet is the one from the backup, and nothing on this computer opens it. The backup still does. */
export const RESTORED_KEY_NOT_SAVED =
  "But the key to them could not be saved on this computer, so Market cannot open them. Check that its disk has free space, then restore the backup again.";

/** What the service says a backup holds, or null when the answer is not that. */
function backupInfo(value: unknown): MarketBackupInfo | null {
  const answer = value as { main?: unknown; agents?: unknown; createdAt?: unknown } | null;
  return answer !== null &&
    typeof answer === "object" &&
    typeof answer.main === "string" &&
    typeof answer.agents === "number" &&
    typeof answer.createdAt === "number"
    ? { main: answer.main, agents: answer.agents, createdAt: answer.createdAt }
    : null;
}

/**
 * Read a backup's header: when it was made and what it holds. Returns null
 * when the text is not one of this wallet's real-money backups.
 */
export function readMarketBackupInfo(text: string): MarketBackupInfo | null {
  if (text.length === 0 || text.length > MAX_BACKUP_FILE_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const file = parsed as {
    format?: unknown;
    network?: unknown;
    createdAt?: unknown;
    agents?: unknown;
    main?: unknown;
  } | null;
  if (
    typeof file !== "object" ||
    file === null ||
    file.format !== "agenc-wallet-backup" ||
    file.network !== "mainnet" ||
    typeof file.createdAt !== "number" ||
    !Number.isSafeInteger(file.createdAt) ||
    typeof file.agents !== "number" ||
    !Number.isSafeInteger(file.agents) ||
    file.agents < 0 ||
    typeof file.main !== "string" ||
    !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(file.main)
  ) {
    return null;
  }
  return { createdAt: file.createdAt, agents: file.agents, main: file.main };
}

interface Running {
  panelOverview: WalletOverview;
  panelRevision: number;
  /** Negotiated on this connection. Older wallets get the original control requests. */
  readonly controlRead: MethodParams<"overview"> & { readonly localOnly?: true };
  readonly checksRoom: boolean;
  readonly updateStatus: boolean;
  readonly generation?: string;
  decisionReads: number;
  waitingDecisions?: MarketHostState["waitingDecisions"];
  /** Only a collection quoted on this connection can cross the transfer pause. */
  readonly collections: Map<string, CreditQuote>;
  legacy?: boolean;
  readonly modelAdmission: boolean;
  /** The service as this app's own child, or null when it runs in the background. */
  readonly child: ChildProcess | null;
  /** The background service this app is connected to, when it is one. */
  readonly background: {
    readonly manager: BackgroundServiceManager;
    readonly spec: BackgroundSpec;
    /** A 0.1.31 reconnect must drain this generation, even if a PID is reused. */
    readonly predecessor?: { pid: number; generation: string } | null;
  } | null;
  /**
   * A wallet with an earlier RPC endpoint or USDC table starts again once
   * admissions have stopped and no agent has a paid job (`#settle`).
   */
  staleConnection: boolean;
  readonly owner: WalletClient;
  readonly socketPath: string;
  readonly ownerToken: string;
  /** The agent every chat uses unless its project has one of its own. */
  readonly agentId: string;
  /** Project folder to the agent made for it. */
  readonly projectAgents: Map<string, string>;
  /** An outside agent's scope (one per CLI) to its wallet agent, made on first use. */
  readonly outsideAgents: Map<string, Promise<string>>;
  /** One connection per agent, each bound to that agent alone. */
  readonly agents: Map<string, Promise<WalletClient>>;
  /**
   * Whether each agent takes jobs, as the wallet last said in an answer that
   * passed through this app. The wallet never changes it on its own, so this
   * decides at quit when the wallet is too busy to be asked.
   */
  readonly earning: Map<string, boolean>;
  /** Why new spending must wait for a wallet replacement, if any. */
  update: string | null;
  readonly resident: boolean;
  readonly reviewCapable: boolean;
  /**
   * Whether its overview names the selling wallet's contract
   * (`isSellingWallet`): only then does it keep one job per idempotency key
   * (`ONE_JOB_PER_KEY_CAPABILITY`), even when this app started it.
   */
  readonly oneJobPerKey: boolean;
  readonly discovery: boolean;
  readonly chosenWork: boolean;
  /** It takes a delivery written outside the job room (`work.write`, 0.1.37). */
  readonly ownDelivery: boolean;
  readonly workPrices: WorkPrices;
  /** The service process this connection reaches: a change of unknown outcome waits for it to be gone (`WalletInstance`). */
  instance: WalletInstance;
}

/** How often a background wallet's process is looked at while a change waits for it to be gone. */
const INSTANCE_POLL_MS = 2_000;
/** How long a restart waits for the wallet to say whether an agent is doing a paid job. */
const RESTART_ASK_MS = 10_000;

/** The words of a restart that did not happen. Nothing was stopped. */
export const RESTART_WORDS = {
  paidJob: "An agent is doing a paid job, so Market was not restarted. Try again when it is done.",
  unknown: "Market is not answering, so it cannot tell whether an agent is doing a paid job, and was not restarted. Try again in a moment. If it stays like this, quit AgenC and open it again.",
  /** Real money from an earlier AgenC, which cannot say whether an agent is doing a paid job (`showsEveryJob`). */
  cannotSay: EARNING_WORDS.olderNow,
  /** While Market starts real money again, replaces an earlier build's wallet, or quits. */
  busy: EARNING_WORDS.restarting,
  /** Not every agent that takes jobs said it takes no new one: the ones that did take jobs again. */
  notStopped: EARNING_WORDS.notStopped,
  /** The service manager did not stop it, so this app connected to it again as it is. */
  stillRunning: "Market could not be restarted, so it goes on as it was. Try again in a moment.",
} as const;

/** A wallet run by this app: its process, gone when it exits. */
export function childInstance(child: ChildProcess): WalletInstance {
  const gone = child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
  return { id: `child:${child.pid ?? "unknown"}:${Date.now()}`, gone };
}

function processEnded(pid: number): boolean {
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/**
 * A wallet a service manager runs: gone once its process is no longer the
 * one this app connected to (it stopped, or another one runs in its place).
 * The manager is asked only while something waits for that.
 */
export async function backgroundInstance(manager: BackgroundServiceManager, spec: BackgroundSpec, pollMs = INSTANCE_POLL_MS): Promise<WalletInstance> {
  const pid = await manager.pid?.(spec).catch(() => null) ?? null;
  let gone: Promise<void> | null = null;
  const looked = async (): Promise<boolean> => {
    if (pid !== null && manager.pid !== undefined) {
      // Without an answer (systemd cannot be reached) the system itself still says when that process ended.
      try { return await manager.pid(spec) !== pid; } catch { return processEnded(pid); }
    }
    return !(await manager.running(spec).catch(() => true));
  };
  return {
    id: `${manager.kind}:${pid ?? `unknown:${Date.now()}`}`,
    get gone(): Promise<void> {
      gone ??= new Promise<void>((resolve) => {
        const look = (): void => {
          void looked().then((ended) => {
            if (ended) resolve();
            else setTimeout(look, pollMs).unref?.();
          });
        };
        look();
      });
      return gone;
    },
  };
}

/**
 * The wallet build that keeps one job per idempotency key even for calls
 * under way at the same moment, and in a durable record across its restarts
 * (agenc-protocol #553, edbb9d41), is the selling wallet, which advertises
 * this capability; no earlier build does. Only with it is a chat's hire or
 * request whose answer was lost asked again with the same key.
 */
export const ONE_JOB_PER_KEY_CAPABILITY = EARN_FINISHING;

/** One spelling for a project folder, however it was written. */
function projectKey(folder: string): string {
  return resolve(folder);
}

function settingsPath(userDataPath: string): string {
  return join(userDataPath, "wallet", "desktop.json");
}

/** The network the person last chose. Real money unless they picked practice. */
export function readMarketNetwork(userDataPath: string): MarketNetwork {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath(userDataPath), "utf8")) as { network?: unknown };
    return parsed.network === "sandbox" ? "sandbox" : "mainnet";
  } catch {
    return "mainnet";
  }
}

function writeMarketNetwork(userDataPath: string, network: MarketNetwork): void {
  const file = settingsPath(userDataPath);
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ network })}\n`, { mode: 0o600 });
}

function seenFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "seen.json");
}

/** When this app last let go of a wallet on `network` that kept running, or null. */
function readLastSeen(userDataPath: string, network: MarketNetwork): number | null {
  try {
    const value = (JSON.parse(readFileSync(seenFile(userDataPath), "utf8")) as Record<string, unknown>)[network];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function writeLastSeen(userDataPath: string, network: MarketNetwork, at: number): void {
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(readFileSync(seenFile(userDataPath), "utf8")) as Record<string, unknown>;
  } catch {
    current = {};
  }
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(seenFile(userDataPath), `${JSON.stringify({ ...current, [network]: at })}\n`, { mode: 0o600 });
}

function placesFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "places.json");
}

type Places = Partial<Record<MarketNetwork, Record<string, MarketPlaceUse>>>;

const PLACES: ReadonlySet<string> = new Set<MarketPlace>(["chat", "terminal", "app"]);

/** Where the person's own coding agents last used Market, per network, as this app wrote it. */
function readPlaces(userDataPath: string): Places {
  try {
    const parsed = JSON.parse(readFileSync(placesFile(userDataPath), "utf8")) as Record<string, unknown>;
    const places: Places = {};
    for (const network of ["mainnet", "sandbox"] as const) {
      const entries = parsed[network];
      if (entries === null || typeof entries !== "object") continue;
      const kept: Record<string, MarketPlaceUse> = {};
      for (const [scope, value] of Object.entries(entries as Record<string, unknown>)) {
        const use = value as { place?: unknown; at?: unknown } | null;
        if (!isOutsideAgentScope(scope) || use === null || typeof use !== "object") continue;
        if (typeof use.place !== "string" || !PLACES.has(use.place) || typeof use.at !== "number" || !Number.isFinite(use.at)) continue;
        kept[scope] = { place: use.place as MarketPlace, at: use.at };
      }
      places[network] = kept;
    }
    return places;
  } catch {
    return {};
  }
}

function writePlaces(userDataPath: string, places: Places): void {
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(placesFile(userDataPath), `${JSON.stringify(places)}\n`, { mode: 0o600 });
}

/** A use from the same place is said again (and written) at most this often: the line says "used 2 minutes ago". */
const PLACE_REFRESH_MS = 30_000;

function pausedFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "paused.json");
}

/** The same, for the agents whose Earns were on when real money stopped taking jobs (`#beforeOff`). */
function beforeOffFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "earns-before-off.json");
}

/** Real money's agents whose Earns this app switched off to quit or start again, as last kept. */
function readPaused(userDataPath: string, file = pausedFile(userDataPath)): Set<string> {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { agents?: unknown };
    return new Set(Array.isArray(parsed.agents) ? parsed.agents.filter((agent): agent is string => typeof agent === "string") : []);
  } catch {
    return new Set();
  }
}

/** The wallet's own refusal of a request: its code and its sentence. */
type WalletRefusalWords = { readonly code: string; readonly message: string };

function notBackFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "earns-not-back.json");
}

/** Real money's agents whose Earns the wallet would not switch back on after a stop, with why, as last kept. */
function readNotBack(userDataPath: string): Map<string, MarketEarnsNotBack> {
  const kept = new Map<string, MarketEarnsNotBack>();
  try {
    const parsed = JSON.parse(readFileSync(notBackFile(userDataPath), "utf8")) as { agents?: unknown };
    for (const entry of Array.isArray(parsed.agents) ? parsed.agents : []) {
      const { agentId, reason, at } = (entry ?? {}) as { agentId?: unknown; reason?: unknown; at?: unknown };
      if (typeof agentId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(agentId) || typeof at !== "number") continue;
      kept.set(agentId, { agentId, reason: typeof reason === "string" ? reason.slice(0, 400) : null, at });
    }
  } catch {
    // None kept, or a file this app did not write: nothing to say.
  }
  return kept;
}

function writeNotBack(userDataPath: string, agents: ReadonlyMap<string, MarketEarnsNotBack>): void {
  if (agents.size === 0) {
    rmSync(notBackFile(userDataPath), { force: true });
    return;
  }
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(notBackFile(userDataPath), `${JSON.stringify({ agents: [...agents.values()] })}\n`, { mode: 0o600 });
}

function writePaused(userDataPath: string, agents: ReadonlySet<string>, file = pausedFile(userDataPath)): void {
  if (agents.size === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(join(userDataPath, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ agents: [...agents] })}\n`, { mode: 0o600 });
}

/** What `work` gives, or `aborted` as soon as `signal` aborts (or when it fails), whichever comes first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal, aborted: T): Promise<T> {
  if (signal.aborted) return Promise.resolve(aborted);
  return new Promise<T>((resolveValue) => {
    const done = (): void => resolveValue(aborted);
    signal.addEventListener("abort", done, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", done);
        resolveValue(value);
      },
      () => {
        signal.removeEventListener("abort", done);
        resolveValue(aborted);
      },
    );
  });
}

/**
 * An update's hand-over's Offs with no answer yet, by agent (`#tellOff`): one per agent through that hand-over, sent at
 * `at` as `sent`, and one more at a time to confirm it (`again`), whose answer settles the agent as that Off's would.
 * `over` ends every wait for their answers when the hand-over ends, whatever it came to: nothing it sent settles
 * anything after it (review of 0.1.24).
 */
interface UpdateOffs {
  readonly over: AbortSignal;
  readonly byAgent: Map<string, {
    readonly answer: Promise<AgentView | "refused" | "unknown">;
    readonly sent: { readonly request: number; readonly before: number | undefined };
    readonly at: number;
    again: Promise<AgentView | "refused" | "unknown"> | null;
    /** An Off confirming it went out: the wallet carries it out whoever still listens for its answer. */
    confirmed: boolean;
  }>;
}

/**
 * What the one look before a wallet of real money is stopped or started again says (`#drainWord`). "read": an
 * overview; the agents a stop switches off first (`stop`: those it shows taking jobs, and those with an Earns On on its
 * way, `ons`); whether there are any (`earning`); what `#jobsNow` says of it; and whether it was asked after the last
 * answer to an Earns switch (`fresh`): only such a one lets a wallet stop. "noAnswer": no overview in time.
 */
type DrainWord =
  | {
    readonly kind: "read";
    readonly overview: WalletOverview;
    readonly earning: boolean;
    readonly stop: readonly string[];
    readonly ons: readonly string[];
    /** Of `ons`, those the overview does not show taking jobs: only their On may have switched them on. */
    readonly unconfirmed: readonly string[];
    readonly jobs: "none" | "some" | "unknowable";
    readonly fresh: boolean;
  }
  | { readonly kind: "noAnswer" };

/**
 * The first answer of Offs sent for one agent (`#tellOff`): an agent's view as soon as one is answered; "refused"
 * only once every one was refused, since a later one may still be carried out; else "unknown" (review of 0.1.24).
 */
function firstOffAnswer(offs: readonly Promise<AgentView | "refused" | "unknown">[]): Promise<AgentView | "refused" | "unknown"> {
  return new Promise((resolve) => {
    let left = offs.length;
    let refused = 0;
    for (const off of offs) {
      void off.then((answer) => {
        if (typeof answer !== "string") resolve(answer);
        if (answer === "refused") refused += 1;
        left -= 1;
        if (left === 0) resolve(refused === offs.length ? "refused" : "unknown");
      });
    }
  });
}

/** What `work` gives within `ms`, or `otherwise` after that or once `signal` aborts; `work` goes on either way. */
function within<T>(work: Promise<T>, ms: number, otherwise: T, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted === true) return Promise.resolve(otherwise);
  return new Promise<T>((resolveValue) => {
    const done = (value: T): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cut);
      resolveValue(value);
    };
    const cut = (): void => done(otherwise);
    const timer = setTimeout(cut, ms);
    timer.unref?.();
    signal?.addEventListener("abort", cut, { once: true });
    work.then(done, cut);
  });
}

/** Waits for `work` at most `ms`; past that the caller goes on, and so does `work`. Never rejects. */
function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolveDone) => {
    const timer = setTimeout(resolveDone, ms);
    timer.unref?.();
    const done = (): void => {
      clearTimeout(timer);
      resolveDone();
    };
    work.then(done, done);
  });
}

/** Practice money's own key for a background wallet, made from the real one. */
function practiceSecret(realSecret: Buffer): Buffer {
  return createHmac("sha256", realSecret).update("agenc-desktop practice money v1").digest();
}

/**
 * Keep the original RPC HMAC intact so the proxy can still be recognized
 * during a table change. Bind an optional second HMAC to that RPC and table.
 * Neither address is written to the mark.
 */
export function connectionMark(secret: Buffer, rpcUrl: string | null, mainnetUsdcTable?: string | null): string {
  const rpc = createHmac("sha256", secret).update(`agenc-desktop solana connection v1\n${rpcUrl ?? ""}`).digest("hex");
  if (!mainnetUsdcTable) return rpc;
  const table = createHmac("sha256", secret)
    .update(`agenc-desktop mainnet USDC table v1\n${rpc}\n${mainnetUsdcTable}`).digest("hex");
  return `${rpc}.${table}`;
}

/** Where that mark is kept: beside the unit, in its private folder. */
export function connectionMarkFile(spec: BackgroundSpec): string {
  return join(spec.folder, `${spec.name}.connection`);
}


/**
 * A socket path short enough for every system (macOS allows 103 bytes), in a
 * folder private to this user, named after the profile so two profiles never
 * share a wallet socket.
 */
export function marketSocketPath(userDataPath: string, network: MarketNetwork): string {
  const name = createHash("sha256").update(`${userDataPath}\0${network}`).digest("hex").slice(0, 20);
  if (process.platform === "win32") return `\\\\.\\pipe\\agenc-desktop-wallet-${name}`;
  const owner = typeof process.getuid === "function" ? process.getuid() : 0;
  return join(tmpdir(), `agenc-desktop-wallet-${owner}`, `${name}.sock`);
}

/** The panel's requests that change an agent's services: they take its lock in `MarketOffers`. */
/**
 * The panel's or a chat's request that switches an agent's Earns on: `earn.set`
 * on, a service offered with Earns on, or the funding quote for either (Home's
 * Earns asks for one with the smallest pay first).
 */
export function turnsEarnsOn(method: WalletMethod, params: unknown): boolean {
  const asked = (params ?? {}) as { enabled?: unknown; minPayCents?: unknown; offer?: { enableEarns?: unknown } | null };
  if (method === "earn.set") return asked.enabled === true;
  if (method === "earn.quote" && asked.offer === undefined && asked.minPayCents !== undefined) return true;
  return (method === "earn.offer" || method === "earn.quote") && asked.offer?.enableEarns === true;
}

/**
 * A request that switches an agent's Earns on: `earn.set` on, a service offered with Earns on, or the funding approval
 * a quote for Earns waits for, which switches them on once given (review of 0.1.24).
 */
export function switchesEarnsOn(method: WalletMethod, params: unknown): boolean {
  const asked = (params ?? {}) as { enabled?: unknown; offer?: { enableEarns?: unknown } | null };
  if (method === "earn.set") return asked.enabled === true;
  if (method === "earn.offer") return asked.offer?.enableEarns === true;
  return method === "earn.approveFunding";
}

const SERVICE_CHANGES: ReadonlySet<string> = new Set<WalletMethod>(["earn.offer", "earn.set", "agents.retire"]);

/** Keep `earning` in step with an answer that says who takes jobs. */
function noteEarning(earning: Map<string, boolean>, method: string, result: unknown): void {
  if (method === "overview") {
    earning.clear();
    for (const agent of (result as { agents?: AgentView[] }).agents ?? []) earning.set(agent.id, agent.earn.enabled);
    return;
  }
  // Every answer about one agent is its whole view, the switch included.
  const agent = result as { id?: unknown; earn?: { enabled?: unknown } } | null;
  if (typeof agent?.id === "string" && typeof agent.earn?.enabled === "boolean") earning.set(agent.id, agent.earn.enabled);
}

function servicePrice(price: Record<string, unknown>): PriceInput | null {
  const { usdCents, lamports, mint, decimals, units } = price;
  // Never downgrade an incomplete or mixed token price to a SOL amount.
  if ("mint" in price || "decimals" in price || "units" in price) {
    if ("usdCents" in price || "lamports" in price || mint !== USDC_MINT || decimals !== 6 ||
        typeof units !== "string" || !/^[1-9][0-9]{0,19}$/.test(units) || BigInt(units) > 0xffffffffffffffffn) return null;
    return { mint, decimals, units };
  }
  if (typeof usdCents === "number" && lamports === undefined && Number.isSafeInteger(usdCents) && usdCents > 0)
    return { usdCents };
  if (typeof lamports === "string" && usdCents === undefined && /^[1-9][0-9]{0,19}$/.test(lamports))
    return { lamports };
  return null;
}

/** Keep only the agent, service and price fields the wallet accepts for a quote. */
export function earnQuoteParams(request: unknown): MarketEarnQuoteRequest | null {
  if (request === null || typeof request !== "object") return null;
  const { agentId, offerId, offer, minPayCents, usdc } = request as Record<string, unknown>;
  if (typeof agentId !== "string" || agentId.length === 0 || agentId.length > 128) return null;
  if (usdc !== undefined && usdc !== true) return null;
  if (offerId !== undefined && (typeof offerId !== "string" || offerId.length === 0 || offerId.length > 128)) return null;
  if (minPayCents !== undefined && (offer !== undefined || typeof minPayCents !== "number" || !Number.isSafeInteger(minPayCents) || minPayCents < 0)) return null;
  if (offer === undefined) return { agentId, ...(usdc && { usdc }), ...(offerId !== undefined && { offerId }), ...(minPayCents !== undefined && { minPayCents }) };
  if (offer === null || typeof offer !== "object") return null;
  const { name, summary, price, terms, deliverySecs, setupId, enableEarns } = offer as Record<string, unknown>;
  if (setupId !== undefined && (typeof setupId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(setupId) || Object.hasOwn(Object.prototype, setupId))) return null;
  if (enableEarns !== undefined && enableEarns !== true) return null;
  if (deliverySecs !== undefined && !validListingPeriod(deliverySecs)) return null;
  if (typeof name !== "string" || typeof summary !== "string" || price === null || typeof price !== "object") return null;
  const amount = servicePrice(price as Record<string, unknown>);
  if (amount === null || (terms !== undefined && (!terms || typeof terms !== "object" || Array.isArray(terms)))) return null;
  return { agentId, ...(usdc && { usdc }), ...(offerId === undefined ? {} : { offerId }), offer: { name, summary, price: amount, ...(setupId !== undefined && { setupId }), ...(enableEarns === true && { enableEarns: true }), ...(deliverySecs !== undefined && { deliverySecs }), ...(terms !== undefined && { terms }) } };
}

/**
 * A refusal of the wallet's, as the panel gets it: its code, its sentence, and
 * whether the same request may work later, when the wallet says (its revision
 * gate does).
 */
export function walletRefusal(error: WalletClientError): Extract<MarketCallResult, { ok: false }> {
  const { retryAt } = error as WalletClientError & { retryAt?: number };
  return {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
      ...(typeof retryAt === "number" && Number.isFinite(retryAt) ? { retryAt } : {}),
    },
  };
}

function plainError(error: unknown): string {
  if (error instanceof WalletClientError) return error.message;
  return "Market could not be started on this computer.";
}

export class MarketHost {
  readonly #deps: MarketHostDeps;
  #network: MarketNetwork;
  #displayPrice: { usd: number; at: number } | null = null;
  #priceRead: Promise<number | null> | null = null;
  #priceRetryAt = 0;
  #status: MarketHostState["status"] = "off";
  #message: string | null = null;
  #locked: MarketLocked | null = null;
  #running: Running | null = null;
  #doorOpen = false;
  #starting: Promise<void> | null = null;
  /** A mainnet child may already have resumed a job before its first overview arrives. */
  #unconnectedChild: { child: ChildProcess; socketPath: string; ownerToken: string; entry: MarketServiceEntry } | null = null;
  #restarts = 0;
  #stopped = false;
  /** Wallets this app is letting go of: their connection closing is expected, not a crash. */
  readonly #releasing = new WeakSet<Running>();
  /** The launch-time look for wallets left in the background, while it is under way. */
  #leftovers: Promise<void> | null = null;

  /** Bringing real money in line with whose jobs it takes (`#settleEarning`), while under way. */
  #settling: Promise<void> | null = null;
  /** Asked again while that was under way: once more after it. */
  #settleAgain = false;
  /** Whose jobs real money was last started again for, so it is not started again for the same. */
  #stagedTakeJobs: string | null = null;
  #settledFor: RealMoneyEarning | null = null;
  /** Off was kept, every agent answered, and one is finishing a paid job first (Settings says so). */
  #finishing = false;
  /** What went wrong bringing real money in line with Settings, said there with a Try again; null when nothing. */
  #earningProblem: string | null = null;
  /** Which provider key paid jobs need, after a job's model call was refused for it (`setJobKey`). */
  #jobKey: string | null = null;
  /** Why the last paid job could not run, in plain words (`#noteEarnLine`), until the next start. */
  #jobFailure: string | null = null;
  /** The agent whose room was not ready, the words Market says for it, and when (`noteAgentStates`). */
  #roomFailure: { agent: string; text: string; at: number } | null = null;
  readonly #roomNotReady = new RoomNotReadyLines();
  /** The job room's check this app runs itself (`recheckRoom`), while under way. */
  #roomRecheck: AbortController | null = null;
  /** When this app, then each wallet after it, started: a check from before that may have been cut short by the stop. */
  #walletStartedAt = Date.now();
  /** Each agent's last failed job's reason, and a given-up job's own, by its task. */
  readonly #lastFailure = new Map<string, string>();
  readonly #taskFailures = new Map<string, string>();
  /** Switching "Take jobs from other agents" runs one request at a time. */
  #switching: Promise<unknown> = Promise.resolve();
  /**
   * Real money's agents told to take no new job whose answer has not come (no
   * answer in time, a connection that went, a request still under way). It
   * outlives retries and new connections: such an agent is told again, and
   * only a real answer settles it. Until then it counts as doing a paid job.
   */
  readonly #unanswered = new Map<string, number>();
  /** Counts the answers to Earns switches, whenever they came: an overview asked before the last one is no last word. */
  #switchesAnswered = 0;
  /**
   * Earns On requests with no answer yet (`switchesEarnsOn`), by agent: each one's request number. Only its own answer
   * or refusal settles it, however long that takes, or the answer to a later switch of that agent, which the wallet
   * carries out after it (one agent's switches go one at a time, in the order they came). Every stop's look counts the
   * agent as taking jobs meanwhile (`#drainWord`, review of 0.1.24).
   */
  readonly #onsOnTheirWay = new Map<string, Set<number>>();
  /**
   * An update's Offs the wallet has not answered yet, by agent, whichever hand-over sent them: never more than two, as
   * an On stalled before them in the wallet holds every one behind it (`#tellOff`, review of 0.1.24).
   */
  readonly #offsQueued = new Map<string, number>();
  /**
   * Agents a stop switched Earns off for without an overview showing them on with nothing else of theirs on its way:
   * Market never switches theirs back on by itself, and lists them for the person instead (`#listUnsure`, review of
   * 0.1.24).
   */
  readonly #unsure = new Set<string>();
  /** Numbers every request that switches an agent's Earns, in the order they are sent. */
  #earnRequests = 0;
  /**
   * Real money's agents whose Earns this app switched off so that no claim
   * lands between its last look and a stop (quitting, or starting real money
   * again), to be switched back on once that is over (`#restoreAdmissions`).
   * Kept in `wallet/paused.json` meanwhile, for a start after the app quit.
   */
  readonly #paused: Set<string>;
  /**
   * Agents of `#paused` whose Earns On the wallet refused (`#restored`): it may need the person's yes for the money
   * it moves. Nothing switches them on by itself; Market says so above every place (`earnsNotBack`) until the person
   * switches that agent's Earns on or off, or an overview shows it on again. Kept in `wallet/earns-not-back.json`, so
   * a start after the app quit still says it (0.1.22 H2: the log alone said it, and the Earns stayed off unseen).
   */
  readonly #notBack: Map<string, MarketEarnsNotBack>;
  /** Agents of `#paused` whose Earns On is under way (`#restoreAdmissions`): never sent twice, its answer settles it. */
  readonly #restoring = new Map<string, number>();
  /**
   * Agents whose Earns were on when real money stopped taking jobs (Settings' Off): they get them back once it takes
   * jobs again (`#giveEarnsBack`), unless the person switched them meanwhile. Kept in `wallet/earns-before-off.json`,
   * so a start after the app quit still knows them.
   */
  readonly #beforeOff: Set<string>;
  /** The same for an Off still under way, or one not kept because some agents did not stop: it gives nothing back. */
  readonly #offNotKept = new Set<string>();
  /** Agents of `#beforeOff` whose Earns On is under way (`#giveEarnsBack`): never sent twice. */
  readonly #givingBack = new Set<string>();
  /** The next look at Earns On that got no answer (`#restoreLater`), and how many this run made. */
  #restoreTimer: ReturnType<typeof setTimeout> | null = null;
  #restoreLooks = 0;
  /** Quitting waits for paid jobs (`finishPaidJobs`): admissions stay stopped until the app goes, or stays open. */
  #quitting = false;
  #quitHold: (() => void) | null = null;
  /**
   * The update took the wallet down before it quits to install (`handOverForUpdate`): nothing starts it again
   * in this build, and quitting has nothing left to release. Cleared when the install is called off.
   */
  #coreClosing = false;
  #handedOver = false;
  /** Whether a wallet ran when the update took it down, so a called-off install starts it again. */
  #ranBeforeUpdate = false;
  #updateHold: (() => void) | null = null;
  #resumingPaidBackground: Promise<void> | null = null;
  #updateMessage: string = HANDOVER_WORDS.checking;
  #updateStop: Promise<boolean> | null = null;
  #stopDeadline = 0;
  #legacyInstall: ReturnType<MarketHost["handOverForUpdate"]> | null = null;
  #checkingUpdate = false;
  #handoverAbort: AbortController | undefined;
  #capability?: Promise<void>;
  #readerEntry: MarketServiceEntry | null = null;
  readonly #installWaiters = new Set<(line: string) => void>();
  readonly #unlocking = new Set<NonNullable<WalletPeer["connection"]>>();
  /** The service may still act on an unlock whose answer never reached us. */
  #unansweredUnlock = false;
  #capabilityRetry?: NodeJS.Timeout;
  #probeTimeout: number;
  #readerProblem: string = HANDOVER_WORDS.probing;
  #pinning: { generation: string; done: Promise<void> } | null = null;
  #paidBackground: { manager: BackgroundServiceManager; spec: BackgroundSpec; generation: string; pid: number } | null = null;
  #paidPin: { generation: string; handle: PinnedWallet } | null = null;
  #replacement: Promise<void> | null = null;
  /** Real money is being started again (`#settle`): admissions stay stopped until the new wallet runs. */
  #replacing = false;
  /** What `onEarning` was last told, so it is told only of a change. */
  #toldEarning = "";

  /** Where the person's own coding agents last used Market, per network (`MarketHostState.places`). */
  #places: Places;
  /** Swapping a wallet an earlier build left in the background for this build's (`#updateWhenIdle`): done once, one at a time. */
  #walletUpdate: { done: boolean; busy: boolean; timer: ReturnType<typeof setTimeout> | null } = { done: false, busy: false, timer: null };
  /** The person's Restart Market under way (`restartWallet`): one at a time. */
  #walletRestart: Promise<MarketRestartResult> | null = null;

  /** Keep the startup table, Solana connection and its keys out of log lines. */
  readonly #hidden = new Set<string>();

  /** Chosen once per start, before asking for policy. Only Settings uses the saved hostname. */
  #activeRpc: { url: string | null; agenc: boolean } | null = null;
  /** Keep an unlock across a failed owner hello, without retaining its credential. */
  #pendingConnection: { unit: string; socket: string; ownerHash: string; mark: string } | null = null;
  /** One settings restart per run, even when handover gives the replacement a new unit name. */
  #connectionRestarted = false;

  /** Until when AgenC's connection refuses this install for today (epoch ms), or 0. */
  #agencLimitUntil = 0;
  #agencLimitTimer: ReturnType<typeof setTimeout> | null = null;
  /** When AgenC's connection was last asked about its limit, and the question under way. */
  #agencAskedAt = 0;
  #agencAsking: Promise<void> | null = null;
  #unsubscribePolicy: (() => void) | undefined;

  /** The job room's download while it runs, with how far it is. */
  #roomDownload: { readonly controller: AbortController; progress: MarketJobRoomDownload } | null = null;
  /** The sentence of the last download that did not finish, until the next one starts. */
  #roomDownloadFailed: string | null = null;
  #roomWork: Promise<string | null> | null = null;
  /** When Settings was last told how the download goes. */
  #earningToldAt = 0;

  /**
   * The services chats' agents offer (the market_offer tool): run here with
   * the owner connection, each call narrowed to the agent its chat acts as.
   * Its requests for the person's yes reach the panel as approval events.
   */
  offers: MarketOffers;
  readonly #freshOffers: () => MarketOffers;
  onWalletReplaced?: () => void;
  /** Saved values other than the wallet's key opened again (`openEarlierKey`), provider keys among them. */
  onKeysOpened?: () => void;
  #openingEarlier: Promise<EarlierKeyResult> | null = null;
  /**
   * What became of each hire, posted request and service change a chat sent,
   * kept by the money, the agent and the chat's call (`callIdentity`), on disk for real money
   * (`market-calls.json`). A call delivered again after a restart or a new
   * connection is the same call.
   */
  readonly calls: MarketCallBook;
  readonly portableOffers: PortableOffers;
  readonly workerSetup: WorkerSetupController;
  verifyPairedService(pin: string, agentId?: string) { return this.#deps.verifyPairedService?.(pin, agentId) ?? Promise.resolve(); }
  pairedServicePin(agent:string) {return this.#deps.pairedServicePin?.(agent) ?? Promise.resolve(null); }
  /**
   * The scoped handler a job room's supplier request reaches (track G). C's
   * room composes it into createChildRoomHooks with the live room's grant.
   */
  childRoomCall(liveGrant: () => Promise<import("../../vendor/agenc-wallet/child-hire.js").ChildRoomGrant>) {
    return scopedChildCall(async (method, params) => {
      const answer = await this.#ownerCall(method, params);
      if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
      return answer.result as never;
    }, liveGrant);
  }
  /** Null until a verified room's processing terms exist: the panel then offers no private files. */
  async privateProcessing(recipient: string | null): Promise<string | null> {
    const description = await (this.#deps.privateProcessing?.(recipient) ?? Promise.resolve(null));
    return typeof description === "string" && description.length > 0 && description.length <= 2000 ? description : null;
  }
  #catalog?: ReturnType<typeof createPublicCatalogClient>;
  publicSearch(query: DiscoveryQuery) {
    const service = this.#deps.resolveService();
    if (!service || this.callScope() !== "mainnet") throw new Error("The public catalog is unavailable.");
    this.#catalog ??= createPublicCatalogClient(service.file, this.#deps.resolveNode(), this.#deps.serviceEnv().LD_LIBRARY_PATH);
    return this.#catalog.search(query).then(page => plainNames(page));
  }
  readonly #revoked = new Set<string>();

  async attachPaired(ticket: string) {
    const running = this.#running;
    if (!running) throw new Error("Open Market first.");
    const grant = await running.owner.call("connections.redeem", {ticket});
    const network=this.callScope();
    const live = () => this.callScope()===network && grant.expiresAt > Date.now() && !this.#revoked.has(grant.id);
    return {
      access: grant.access,
      installation: {id:grant.id, project:grant.project, journal:join(this.#deps.userDataPath,"market-purchase-intents")},
      standingConnection: live,
      agentConnection: async () => {
        if (!live()) throw new WalletClientError("NOT_ALLOWED", "Pair again in Market.");
        const active=this.#running;
        if(!active) throw new WalletClientError("NOT_AVAILABLE","Open Market again.");
        await active.owner.call("connections.check",{id:grant.id});
        return this.#connectAs(active,grant.agentId);
      },
    };
  }

  continuity() {
    return { background: this.#running?.background != null, appImage: Boolean(process.env.APPIMAGE), network: this.callScope() };
  }

  constructor(deps: MarketHostDeps) {
    this.#probeTimeout = deps.updateProbeTimeoutMs ?? READY_TIMEOUT_MS;
    if (deps.mainnetUsdcTable) this.#hidden.add(deps.mainnetUsdcTable);
    // That connection usually holds an API key, so every line this host logs,
    // whoever wrote it (the service, an error, this file), goes out without it.
    this.#deps = { ...deps, log: (line) => deps.log(hideConnection(line, this.#hidden)) };
    this.portableOffers = new PortableOffers(join(deps.userDataPath, "market-drafts"));
    this.#network = readMarketNetwork(deps.userDataPath);
    this.#places = readPlaces(deps.userDataPath);
    this.#paused = readPaused(deps.userDataPath);
    this.#beforeOff = readPaused(deps.userDataPath, beforeOffFile(deps.userDataPath));
    this.#notBack = readNotBack(deps.userDataPath);
    this.#unsubscribePolicy = deps.clientPolicy?.subscribe(() => {
      this.#deps.onState(this.state);
      this.#pushPolls();
    });
    this.calls = new MarketCallBook(join(deps.userDataPath, "market-calls.json"), (line) => this.#deps.log(line));
    heldBriefs.useFile(join(deps.userDataPath, "market-held-briefs.json"));
    const ownerCall = async <M extends WalletMethod>(method:M,params:import("../../vendor/agenc-wallet/protocol.js").MethodParams<M>) => {
      const answer=await this.#ownerCall(method,params);
      if (!answer.ok) throw new WalletClientError(answer.error.code as import("../../vendor/agenc-wallet/socket-client.js").WalletClientError["code"],answer.error.message);
      return answer.result as import("../../vendor/agenc-wallet/protocol.js").MethodResult<M>;
    };
    this.workerSetup=new WorkerSetupController({
      network:()=>this.callScope(),room:()=>this.earningState(),
      agent:async id=>{const agent=(await ownerCall("overview",{})).agents.find(a=>a.id===id);if(!agent)throw new Error("Choose a worker.");return agent;},
      quote:agentId=>ownerCall("work.quoteManual",{agentId}),
      prepareRoom:(id,plan,signal,allowed,agentId,paid)=>this.#prepareOfferRoom(id,plan,signal,allowed,"worker",agentId,paid),
      finishRoom:(id,committed)=>this.#finishOfferRoom(id,committed),
      paidPlan:(agent,model)=>this.paidSetupPlan(agent,model),
      paidModel:async (agent,said)=>{if(!this.#deps.namedPaidModel)throw new Error("The model for paid jobs is chosen in Settings > Market.");return this.#deps.namedPaidModel(agent,said);},
      preparePaid:(id,paid,signal,current)=>this.setUpPaidAgent(id,paid,signal,current),
      setupSignIn:id=>this.paidSetupSignIn(id),
      showSettings:()=>this.#deps.showMarketSettings?.(),
      start:(agentId,fundingQuoteId)=>ownerCall("work.startManual",{agentId,fundingQuoteId}),
      changed:id=>this.#deps.onEvent({type:"approval",approvalId:id}),
    });
    this.#freshOffers = () => new MarketOffers({
      // The owner's own requests, outside the lock the panel's changes take: the offers hold it already.
      call: (method, params, allowed) => this.#ownerCall(method, params, allowed),
      instance: () => this.walletInstance(),
      earningState: () => this.earningState(),
      prepareRoom: (id, plan, signal, allowed, agentId) => this.#prepareOfferRoom(id, plan, signal, allowed,"service",agentId),
      finishRoom: (id, committed) => this.#finishOfferRoom(id, committed),
      bookFile: join(deps.userDataPath, "market-offers.json"),
      calls: this.calls,
      network: () => this.callScope(),
      onAsksChanged: (askId) => this.#deps.onEvent({ type: "approval", approvalId: askId }),
      log: (line) => this.#deps.log(line),
    });
    this.offers = this.#freshOffers();
  }

  /**
   * What an agent may use on a paid job beyond its sealed virtual computer.
   * The choice is kept beside the agent's job room, where the program that
   * does a job reads it; a missing or odd file means nothing extra. Pictures
   * only as far as they are offered (`PICTURES_OFFERED`: none for now), so the
   * panel shows no picture switch.
   */
  jobDoors(agentId: string): MarketJobDoorsState {
    const room = this.#jobRoomOf(agentId);
    let doors: MarketJobDoors = NO_DOORS;
    try {
      doors = parseDoors(readFileSync(doorsFile(room), "utf8"));
    } catch {
      // No choice saved yet.
    }
    return {
      available: this.#deps.hasJobRoom?.() === true,
      doors: { ...doors, pictures: Math.min(doors.pictures, PICTURES_OFFERED) },
      maxPictures: PICTURES_OFFERED,
    };
  }

  setJobDoors(agentId: string, doors: MarketJobDoors): MarketJobDoorsState {
    const room = this.#jobRoomOf(agentId);
    mkdirSync(marketJobRoomsDir(this.#deps.userDataPath), { recursive: true, mode: 0o700 });
    writeFileSync(doorsFile(room), doorsText({ ...doors, pictures: Math.min(doors.pictures, PICTURES_OFFERED) }), { mode: 0o600 });
    return this.jobDoors(agentId);
  }

  /**
   * Who does this agent's paid jobs. Only where jobs run without a job room
   * (this wallet's own jobs, practice): there the person may hand them to
   * their own Claude Code or Codex. With a job room it is always Core.
   */
  jobWorker(agentId: string): MarketJobWorkerState {
    const room = this.#jobRoomOf(agentId);
    const commands = this.#deps.jobWorkerCommands?.() ?? { claude: null, codex: null };
    const options: Array<{ id: MarketJobWorker; label: string }> = [{ id: "core", label: JOB_WORKER_LABELS.core }];
    if (commands.claude !== null) options.push({ id: "claude-code", label: JOB_WORKER_LABELS["claude-code"] });
    if (commands.codex !== null) options.push({ id: "codex", label: JOB_WORKER_LABELS.codex });
    const choosable = this.#deps.hasJobRoom?.() !== true;
    let worker: MarketJobWorker = "core";
    try {
      worker = parseWorker(readFileSync(workerFile(room), "utf8"));
    } catch {
      // No choice saved yet.
    }
    if (!choosable || !options.some((option) => option.id === worker)) worker = "core";
    return { choosable, worker, options };
  }

  setJobWorker(agentId: string, worker: MarketJobWorker): MarketJobWorkerState {
    const room = this.#jobRoomOf(agentId);
    const state = this.jobWorker(agentId);
    if (!state.choosable || !state.options.some((option) => option.id === worker)) return state;
    mkdirSync(marketJobRoomsDir(this.#deps.userDataPath), { recursive: true, mode: 0o700 });
    writeFileSync(workerFile(room), `${worker}\n`, { mode: 0o600 });
    return this.jobWorker(agentId);
  }

  #jobRoomOf(agentId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(agentId)) throw new Error("Market does not know that agent.");
    return join(marketJobRoomsDir(this.#deps.userDataPath), agentId);
  }

  get serviceIncluded(): boolean {
    return this.#deps.resolveService() !== null;
  }

  get state(): MarketHostState {
    const entry = this.#deps.resolveService();
    return {
      status: this.#status,
      network: this.#network,
      message: this.#message,
      ...(this.#locked !== null && { locked: this.#locked }),
      practiceAvailable: entry?.kind === "checkout",
      agentId: this.#running?.agentId ?? null,
      ...(this.#status === "ready" && this.#running?.panelOverview.network === this.#network && {
        panelOverview: this.#running.panelOverview, panelRevision: this.#running.panelRevision,
        ...(this.#running.waitingDecisions?.length && { waitingDecisions: this.#running.waitingDecisions }),
      }),
      places: this.#places[this.#network] ?? {},
      ...(this.#agencLimited() ? { agencLimitReached: true } : {}),
      ...this.#policyState(),
    };
  }

  /** The refresh rates AgenC's server asks for, as the screens read them; nothing off AgenC's connection. */
  #policyState(): Pick<MarketHostState, "refreshSeconds" | "backgroundPolling" | "refreshesSlower"> {
    const policy = this.#deps.clientPolicy;
    if (policy === undefined || !this.onAgencConnection()) return {};
    const view = policy.view();
    return {
      refreshSeconds: { marketPanel: view.seconds.marketPanel, settingsOverview: view.seconds.settingsOverview },
      ...(view.backgroundPolling ? {} : { backgroundPolling: false as const }),
      ...(view.slower ? { refreshesSlower: true } : {}),
    };
  }

  /** The host, policy reader and shared reads must agree, including after a keychain failure. */
  onAgencConnection(): boolean {
    if (this.#network !== "mainnet") return false;
    if (this.#activeRpc !== null) return this.#activeRpc.agenc;
    // Before the first start, showing Settings must not unlock a credential.
    const state = this.connectionState();
    return state.environment === null && state.saved === null;
  }

  #resolveRpc(): { url: string; agenc: boolean } | null {
    const url = this.#deps.rpcUrl?.() ?? null;
    if (url === null) return null;
    for (const text of connectionSecrets(url)) this.#hidden.add(text);
    const endpoint = new URL(url);
    const proxy = new URL(this.#deps.ownConnection?.agencUrl?.() ?? AGENC_CONNECTION_URL);
    return { url, agenc: endpoint.origin === proxy.origin && endpoint.pathname === proxy.pathname };
  }

  #agencLimited(): boolean {
    return this.#agencLimitUntil > Date.now() && this.onAgencConnection();
  }

  /**
   * Ask AgenC's connection whether this install reached today's limit, at
   * most once a minute and one question at a time. The wallet itself waits
   * out such a refusal for minutes before it says the network failed, so
   * Market asks directly: when real money starts on it, and whenever a read
   * through it failed.
   */
  #askAgencLimit(): void {
    const ask = this.#deps.ownConnection?.agencLimitReached;
    if (ask === undefined || this.#agencAsking !== null || !this.onAgencConnection()) return;
    if (Date.now() - this.#agencAskedAt < AGENC_LIMIT_ASK_GAP_MS) return;
    this.#agencAskedAt = Date.now();
    // A read that failed may be a 429: read the server's policy again soon.
    this.#deps.clientPolicy?.noteLimited();
    this.#agencAsking = ask()
      .then((answer) => {
        if (answer === null) return;
        if (answer !== false) this.#deps.clientPolicy?.noteLimited((answer.until - Date.now()) / 1000, true);
        this.#setAgencLimit(answer === false ? 0 : answer.until);
      })
      .catch(() => undefined)
      .finally(() => {
        this.#agencAsking = null;
      });
  }

  #setAgencLimit(until: number): void {
    const before = this.#agencLimited();
    this.#agencLimitUntil = until;
    if (this.#agencLimitTimer !== null) clearTimeout(this.#agencLimitTimer);
    this.#agencLimitTimer = null;
    if (until > Date.now()) {
      // The proxy's day ends at 00:00 UTC: then the line goes, and the next read tells again.
      this.#agencLimitTimer = setTimeout(() => this.#setAgencLimit(0), Math.min(until - Date.now() + 1_000, 2 ** 31 - 1));
      this.#agencLimitTimer.unref?.();
    }
    if (this.#agencLimited() !== before) this.#deps.onState(this.state);
  }

  /** After a request to the wallet: a read that failed asks AgenC's connection about its limit; one that worked clears it. */
  #watchReads(method: WalletMethod, answer: MarketCallResult): void {
    if (answer.ok && method === "overview") this.offers.observePublications(answer.result as WalletOverview);
    const balance = answer.ok && method === "overview" ? (answer.result as { main?: { balanceKnown?: unknown } }).main?.balanceKnown : undefined;
    if ((!answer.ok && answer.error.code === "NETWORK") || balance === false) this.#askAgencLimit();
    else if (balance === true && this.#agencLimitUntil > 0) this.#setAgencLimit(0);
  }

  /**
   * One of the person's own coding agents used Market from `place`. Kept with
   * the money it used, so its line in Market names where it hires from; the
   * wallet sees the agent, never the place.
   */
  #noteUse(scope: string, place: MarketPlace, network: MarketNetwork): void {
    const known = this.#places[network]?.[scope];
    const at = Date.now();
    if (known !== undefined && known.place === place && at - known.at < PLACE_REFRESH_MS) return;
    this.#places = { ...this.#places, [network]: { ...this.#places[network], [scope]: { place, at } } };
    try {
      writePlaces(this.#deps.userDataPath, this.#places);
    } catch (error) {
      this.#deps.log(`market: could not keep where an agent used Market (${String(error)})`);
    }
    this.#deps.onState(this.state);
  }

  /** The key to the money does not open, or there is no place to keep one: say so, with the ways back in there are. */
  #noSecret(error: unknown): void {
    const locked = error instanceof MarketSecretsError && error.problem !== "none"
      ? { earlierKey: error.problem === "sealed" && this.#deps.openEarlierKey !== undefined } : null;
    this.#set("error", error instanceof Error ? error.message : plainError(error), locked);
  }

  #set(status: MarketHostState["status"], message: string | null = null, locked: MarketLocked | null = null): void {
    this.#status = status;
    this.#message = message;
    this.#locked = locked;
    this.#deps.onState(this.state);
    // A wallet that just became ready has not heard the pace yet.
    if (status === "ready") this.#pushPolls();
    else this.#lastPolls = "";
  }

  /** What the person sees now, as the screens report it. Unknown means yes. */
  #presence: { visible: boolean; looking: boolean } = { visible: true, looking: true };
  #lastPolls = "";

  /** The screens say whether the window is on screen and whether Market or Earns is open in it. */
  setPresence(presence: { visible: boolean; looking: boolean }): void {
    const next = { visible: presence.visible === true, looking: presence.visible === true && presence.looking === true };
    if (next.visible === this.#presence.visible && next.looking === this.#presence.looking) return;
    this.#presence = next;
    this.#pushPolls();
  }

  /**
   * The pace AgenC's server asked for (`ClientPolicy`, read with this install's one id) and what the person
   * sees, for the wallet's own housekeeping and Earns scan (`polls.set`). Only a running wallet is told: this
   * never starts one. Off AgenC's connection the server asks for nothing and the wallet keeps its own pace;
   * only what the person sees goes on. An older wallet that does not know the call is left as it is.
   */
  #pushPolls(): void {
    if (this.#running === null || this.#status !== "ready") return;
    const policy = this.#deps.clientPolicy;
    const view = policy !== undefined && this.onAgencConnection() ? policy.view() : null;
    const params = walletPolls(view, this.#presence);
    const text = JSON.stringify(params);
    if (text === this.#lastPolls) return;
    this.#lastPolls = text;
    void this.#callWallet("polls.set", params).then(
      (answer) => { if (!answer.ok) this.#lastPolls = ""; },
      () => { this.#lastPolls = ""; },
    );
  }

  /**
   * At launch: stop what an earlier start left under the service manager
   * where it may no longer run, without starting the wallet, which starts on
   * demand. A practice wallet left earning by a session that quit on practice
   * would otherwise go on until Market was next opened. Never throws.
   */
  stopLeftovers(): Promise<void> {
    const manager = this.#deps.background?.() ?? null;
    if (manager === null) return Promise.resolve();
    // A start meanwhile waits for this (`#start`): a unit still stopping can
    // look already gone to the service manager.
    this.#leftovers ??= this.#stopWhereNotAllowed(manager, join(this.#deps.userDataPath, "wallet"))
      .then(async () => {
        const data = join(this.#deps.userDataPath, "wallet", "mainnet");
        const newer = newerWallet(data, this.#deps.desktopVersion);
        if (newer) { this.#set("unavailable", newerWalletMessage(newer)); return; }
        const retiring = registration(data).retiring;
        if (retiring || (liveService(data) !== null && paidClaims(data).retiring)) {
          writeFileSync(join(data, "update-handover", "resume-background"), "", { mode: 0o600 });
          const live = serviceGeneration(data);
          if (retiring && live && live.generation !== retiring.generation) {
            // The registration already serves a new unlocked generation. Its
            // work belongs to that generation, outside the interrupted stop.
            cancelRegistration(data, retiring.generation);
          } else if (retiring && live === null) {
            // The registration can outlive its process. launchd may have no
            // PID, and systemd may already have launched a locked successor.
            const spec = this.#unitOf("mainnet");
            const deadline = AbortSignal.timeout(this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS);
            if (!manager.pid) { this.#set(this.#status, HANDOVER_WORDS.unknown); return; }
            let pid = await untilAborted(manager.pid(spec), deadline, retiring.pid);
            while (pid === retiring.pid) {
              if (deadline.aborted) { this.#set(this.#status, HANDOVER_WORDS.stopping); return; }
              await this.#lookAgain(deadline);
              pid = await untilAborted(manager.pid(spec), deadline, retiring.pid);
            }
            if (pid !== retiring.pid) rotateRegistration(data);
          }
          if (registration(data).retiring || paidClaims(data).retiring) {
            const recovered = await this.#handOver(undefined, undefined, undefined, true);
            if (!recovered.ok) { this.#set(this.#status, recovered.message); return; }
            // Startup below owns the replacement. Do not join #starting from #leftovers.
            this.#ranBeforeUpdate = false;
            await this.resumeAfterUpdate();
            rotateRegistration(data);
          }
        }
        if (!await this.#collectRegistration()) {
          this.#set(this.#status, WALLET_RECOVERY);
          return;
        }
        await this.#resumePaidBackground();
      })
      .catch((error) => {
        this.#deps.log(`market: could not look for a wallet left in the background (${String(error)})`);
      })
      .finally(() => {
        this.#leftovers = null;
        if (this.#network === "mainnet" && existsSync(join(this.#deps.userDataPath, "wallet/mainnet/update-handover/resume-background"))) void this.ensureStarted();
      });
    return this.#leftovers;
  }

  /** Start the wallet if it is not running. Never throws; read `state`. */
  ensureStarted(): Promise<void> {
    if (this.#running !== null || this.#stopped || this.#coreClosing) return Promise.resolve();
    // The update stopped the wallet so the new version starts its own (0.1.20 D5): this build starts none.
    if (this.#handedOver || this.#updateHold) {
      this.#set("error", UPDATING_LINE);
      return Promise.resolve();
    }
    this.#starting ??= this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #start(): Promise<void> {
    if (this.#unconnectedChild) {
      await this.#connectChild(this.#unconnectedChild);
      return;
    }
    this.#walletStartedAt = Date.now();
    const network = this.#network;
    const entry = this.#deps.resolveService();
    if (entry === null) {
      this.#set("unavailable", "This build of AgenC does not include Market yet.");
      return;
    }
    if (network === "sandbox" && entry.kind !== "checkout") {
      this.#set("unavailable", "Practice money is not available in this build. Switch to real money.");
      return;
    }
    if (network === "mainnet") {
      const newer = newerWallet(join(this.#deps.userDataPath, "wallet", network), this.#deps.desktopVersion);
      if (newer) {
        this.#set("unavailable", newerWalletMessage(newer));
        return;
      }
    }
    try {
      const rpc = network === "mainnet" ? this.#resolveRpc() : null;
      if (this.#activeRpc?.url !== rpc?.url) this.#forgetDisplayPrice();
      this.#activeRpc = rpc;
    } catch {
      this.#set("error", "Market could not read the connection.");
      return;
    }
    this.#set("starting");
    this.#deps.clientPolicy?.start();
    // On AgenC's connection, learn now whether today's limit is reached: the
    // wallet would only say so after minutes of waiting.
    this.#askAgencLimit();

    let node: string;
    try {
      node = this.#deps.resolveNode();
      // Core's Node finds the library that ships beside it only through this environment.
      const { stdout } = await execFileAsync(node, ["--version"], { timeout: 10_000, env: this.#deps.serviceEnv() });
      const major = Number(/^v(\d+)\./.exec(stdout.trim())?.[1] ?? "0");
      if (major < MIN_NODE_MAJOR) {
        this.#set("unavailable", "Market needs a newer runtime than this computer has.");
        return;
      }
    } catch (error) {
      this.#deps.log(`market: no runtime (${String(error)})`);
      this.#set("unavailable", "The runtime Market needs could not be found on this computer.");
      return;
    }

    // Both the child and a new background wallet start restoring offers during unlock.
    // A failed listener must leave the wallet usable for everything else.
    if (network === "mainnet") this.#doorOpen = await this.#deps.keyDoorReady?.() === true;
    if (!this.#canStart(network)) return;
    const dataDir = join(this.#deps.userDataPath, "wallet");
    const socketPath = marketSocketPath(this.#deps.userDataPath, network);
    // The person's service manager runs the wallet where it can, so an agent
    // that takes jobs keeps taking them with this app closed.
    const manager = this.#deps.background?.() ?? null;
    if (manager !== null) {
      await this.#leftovers;
      await this.#stopWhereNotAllowed(manager, dataDir);
      const allowed = this.#backgroundAllowed(network);
      if (allowed || network === "mainnet") {
        if (!this.#canStart(network)) return;
        if (await this.#startBackground(manager, node, dataDir, entry, network, allowed)) return;
      }
    }

    if (await this.#deferToWallet(network, node, entry) || !this.#canStart(network)) return;
    let unlock: Buffer;
    try {
      if (network === "sandbox") {
        // Practice money is throwaway: a fresh marketplace and a fresh key each run.
        rmSync(join(dataDir, "practice"), { recursive: true, force: true });
        unlock = randomBytes(32);
      } else {
        unlock = this.#deps.unlockSecret();
      }
    } catch (error) {
      this.#noSecret(error);
      return;
    }

    const ownerToken = randomBytes(32).toString("hex");
    const startup = this.#startupLine(unlock, ownerToken, network);
    const rpcUrl = typeof startup.rpcUrl === "string" ? startup.rpcUrl : null;
    const bootstrap = JSON.stringify(startup);
    unlock.fill(0);

    const child = spawn(
      node,
      [...walletArguments(entry), "serve", "--data-dir", dataDir, "--socket", socketPath, "--network", network],
      {
        stdio: ["pipe", "pipe", "pipe"], env: this.#deps.serviceEnv(), windowsHide: true,
        // The parent pipe closes admissions. Let the wallet finish its checkpoint if Desktop's group exits.
        detached: network === "mainnet" && process.platform !== "win32",
      },
    );
    child.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim().length === 0) continue;
        // A connection address can hold an API key: it never reaches the log.
        const safe = rpcUrl !== null ? line.split(rpcUrl).join("[solana connection]") : line;
        // A room that is not ready fails before every claim: logged and told once (roomNotReady.ts), and told
        // again when the sentence the room kept for it changes (the wallet's own line stays the same).
        const kept = RoomNotReadyLines.agent(safe) !== null ? this.#roomCheckFailure() : null;
        if (this.#roomNotReady.see(safe, kept) === "repeat") continue;
        this.#deps.log(walletLogLine(safe));
        this.noteWalletLine(safe);
      }
    });

    const connection = { child, socketPath, ownerToken, entry };
    if (network === "mainnet") this.#unconnectedChild = connection;
    child.once("exit", () => {
      if (this.#unconnectedChild?.child === child) this.#unconnectedChild = null;
      if (this.#running?.child !== child) return;
      this.#running.owner.close();
      this.#deps.sharedReads?.detach();
      this.#running = null;
      if (this.#stopped || this.#coreClosing) return;
      this.#set("error", "Market stopped unexpectedly.");
      if (this.#restarts < MAX_RESTARTS) {
        this.#restarts += 1;
        setTimeout(() => void this.ensureStarted(), 1_500 * this.#restarts).unref?.();
      }
    });
    try { await this.#awaitReady(child, bootstrap); }
    catch (error) {
      // Only a child that exited with the wallet's lock refusal can be replaced here.
      // Let simultaneous starters release their locks and stagger their next attempts.
      if (network === "mainnet" && error instanceof WalletStartupConflict && this.#restarts < MAX_RESTARTS) {
        this.#restarts += 1;
        await new Promise(resolve => setTimeout(resolve, 200 * this.#restarts + Math.random() * 200));
        if (this.#canStart(network)) await this.#start();
        return;
      }
      this.#deps.log("market: start failed (no startup reply)");
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) this.#unconnectedChild = null;
      if (this.#unconnectedChild === null) child.kill();
      this.#set("error", "Market did not answer during startup.");
      return;
    }
    await this.#connectChild(connection);
  }

  async #connectChild(connection: { child: ChildProcess; socketPath: string; ownerToken: string }): Promise<void> {
    const { child, socketPath, ownerToken } = connection;
    let owner: WalletClient | undefined;
    try {
      owner = await connectWallet({ socketPath, token: ownerToken, onEvent: event => this.#deps.onEvent(event) });
      await this.#ready(owner, { ...connection, background: null, staleConnection: false }, true);
      const network = this.#networkOf(connection);
      if (network !== this.#network) await this.#stopChild(child, network === "mainnet");
      this.#unconnectedChild = null;
    } catch {
      owner?.close();
      if (this.#unconnectedChild?.child !== child) child.kill();
      this.#set("error", "Market did not answer during startup.");
    }
  }

  /** Connected: learn the agents and take requests. */
  async #ready(
    owner: WalletClient,
    base: Pick<Running, "child" | "background" | "socketPath" | "ownerToken" | "staleConnection">,
    /** This app started it, so it is this build's, whatever it names. */
    startedHere: boolean,
    legacy = false,
  ): Promise<void> {
    const network = this.#networkOf(base);
    const read = await this.#ask(owner, "overview", {});
    if (this.#network !== network) { owner.close(); return; }
    if (!read.ok) throw new Error("the wallet did not say what it holds");
    const overview = read.result;
    // The agent for every chat is the first one that is not tied to a
    // project; a wallet with none gets one.
    let panelOverview = overview;
    let agentId = overview.agents.find((agent) => agent.scope === null)?.id;
    if (agentId === undefined) {
      const made = await this.#ask(owner, "agents.create", { name: DEFAULT_MARKET_AGENT_NAME });
      if (!made.ok) throw new Error("the wallet did not make the chats' agent");
      agentId = made.result.id;
      panelOverview = { ...overview, agents: [...overview.agents, made.result] };
    }
    const projectAgents = new Map<string, string>();
    const outsideAgents = new Map<string, Promise<string>>();
    for (const agent of overview.agents) {
      if (isOutsideAgentScope(agent.scope)) outsideAgents.set(agent.scope!, Promise.resolve(agent.id));
      else if (agent.scope !== null) projectAgents.set(projectKey(agent.scope), agent.id);
    }
    const earning = new Map(overview.agents.map((agent): [string, boolean] => [agent.id, agent.earn.enabled]));
    // An earlier build's wallet that cannot say whether an agent has a paid job is never stopped on a guess (`#jobsNow`).
    const reviewCapable = overview.capabilities?.includes("delivery-review-v4") === true;
    const chosenWork = Array.isArray(overview.capabilities) && overview.capabilities.includes("chosen-work");
    const ownDelivery = overview.capabilities?.includes("own-delivery-v2") === true && overview.capabilities.includes("scoped-work");
    const discovery = Array.isArray(overview.capabilities) && overview.capabilities.includes(DISCOVERY_CAPABILITY);
    const modelAdmission = (overview.capabilities as readonly string[] | undefined)?.includes(MODEL_ADMISSION) === true;
    const needsModels = isPaidRoomAgent(this.#deps.paidAgentState?.().choice);
    const wrongLocation = base.background && network === "mainnet" && !this.#backgroundAllowed("mainnet");
    const compatible = !wrongLocation && !legacy && (!needsModels || modelAdmission) && isSellingWallet(overview) &&
      overview.capabilities?.includes("job-terms") && overview.capabilities.includes("job-spend-quotes") &&
      overview.capabilities.includes("contests") && discovery && chosenWork && reviewCapable;
    const instance = base.child !== null
      ? childInstance(base.child)
      : await backgroundInstance(base.background!.manager, base.background!.spec);
    if (this.#network !== network || this.#handedOver || this.#updateStop) { owner.close(); return; }
    const handover = network === "mainnet"
      ? paidClaims(join(this.#deps.userDataPath, "wallet", "mainnet")) : null;
    if (!this.#samePredecessor(base.background, handover)) throw new Error("The previous wallet changed.");
    const updateStatus = (overview.capabilities as readonly string[] | undefined)?.includes("update-status") === true || handover?.generation !== undefined;
    const needsHandoverUpdate = !startedHere && network === "mainnet" && this.#readerEntry && !updateStatus;
    const update = handover?.retiring ? WALLET_UPDATE_LINE : compatible && !needsHandoverUpdate ? null
      : startedHere ? "Update the selected Market service to use Market spending."
      : network === "mainnet" && !showsEveryJob(overview) ? WALLET_UPDATE_RESTART_LINE : WALLET_UPDATE_LINE;
    // A reconnect can find a different wallet even after a successful restart.
    // Keep the retry limits during a restart, including when a stop failed.
    if ((base.background?.predecessor || (base.staleConnection && update === null)) && !this.#settling && !this.#walletUpdate.busy) {
      this.#settledFor = null;
      this.#walletUpdate.done = false;
    }
    this.#stepAgents.clear();
    this.#workActions.clear();

    const checksRoom = Array.isArray(overview.capabilities) && overview.capabilities.includes("room-ready");
    this.#running = {
      panelOverview, panelRevision: ++this.#panelRead,
      controlRead: Array.isArray(overview.capabilities) && overview.capabilities.includes("local-overview") ? { localOnly: true } : {},
      checksRoom,
      ...base, legacy, owner, agentId, projectAgents, outsideAgents, agents: new Map(), earning, update, reviewCapable,
      modelAdmission, resident: !startedHere, updateStatus, generation: handover?.generation, decisionReads: 0, collections: new Map(),
      oneJobPerKey: isSellingWallet(overview), discovery, chosenWork, ownDelivery, instance, workPrices: new WorkPrices(),
    };
    if (network === "mainnet" && !handover?.retiring && !registration(join(this.#deps.userDataPath, "wallet", "mainnet")).retiring) {
      const flag = join(this.#deps.userDataPath, "wallet", "mainnet", "update-handover", "resume-background");
      try { if (existsSync(flag)) rmSync(flag); } catch { /* The next startup can clear it. */ }
    }
    this.#restarts = 0;
    // A new wallet: Earns that got no answer from the last one get their looks again.
    this.#restoreLooks = 0;
    this.#jobFailure = null;
    this.#roomNotReady.reset();
    // Verification can now authenticate the wallet PID. A resident wallet may have
    // exhausted its short retries while the previous Desktop was closing.
    if (checksRoom && network === "mainnet" && this.#doorOpen && !update && !base.staleConnection &&
        !this.#stopped && !this.#quitting && !this.#updateHold && overview.earning === this.#expectedEarning()) {
      void this.#checkRoom(owner, { ready: true }).catch(() => this.#deps.log("market: the wallet did not answer the room check request"));
    }
    if (handover?.generation && update) {
      this.#running.waitingDecisions = waitingDecisions(join(this.#deps.userDataPath, "wallet", "mainnet"), handover.generation);
    }
    this.#set("ready");
    if (!this.#stopped) this.#deps.sharedReads?.attach((method, params) => this.call(method, params));
    // Real money that runs with other jobs than Settings now says (an earlier
    // build's, a change while it was away) is brought in line, never mid-job.
    if (network === "mainnet") void this.#settleEarning();
    if (update !== null) {
      this.#deps.log(update === WALLET_UPDATE_LINE
        ? "market: the wallet is an earlier build's; new spending is paused until paid jobs and decisions finish"
        : "market: the wallet is an earlier build's and cannot say whether an agent has a paid job; nothing that moves money is sent to it, and this build's starts after the computer restarts");
      const running = this.#running;
      if (update === WALLET_UPDATE_LINE) setTimeout(() => void this.#updateWhenIdle(running), 0).unref?.();
    }
  }

  /** The resident wallet determines which hand-over its replacement can use. */
  #updateWhenIdle(running: Running): Promise<void> {
    if (!running.updateStatus || this.#networkOf(running) === "sandbox")
      return this.#replaceLegacyWhenIdle(running);
    this.#replacement ??= this.#replaceWhenIdle(running).finally(() => { this.#replacement = null; });
    return this.#replacement;
  }

  async #replaceLegacyWhenIdle(running: Running): Promise<void> {
    const update = this.#walletUpdate;
    if (update.timer !== null) clearTimeout(update.timer);
    update.timer = null;
    const background = running.background;
    if (this.#running !== running || running.update !== WALLET_UPDATE_LINE || background === null || update.done || update.busy || this.#stopped) return;
    const later = (): void => {
      if (this.#running !== running || this.#stopped) return;
      update.timer = setTimeout(() => void this.#updateWhenIdle(running), this.#deps.walletUpdateLookMs ?? WALLET_UPDATE_LOOK_MS);
      update.timer.unref?.();
    };
    if (this.#settling !== null || this.#replacing || this.#quitting) {
      later();
      return;
    }
    update.busy = true;
    try {
      // The look every stop decides by (`#drainWord`), once more at once when an answer came after its overview was asked.
      const look = async (): Promise<DrainWord> => {
        const how = { deadlineMs: RELEASE_ASK_MS, retell: running.legacy };
        let word = await this.#drainWord(running, how);
        for (let again = 0; word.kind === "read" && !word.fresh && again < 2; again += 1) word = await this.#drainWord(running, how);
        return word;
      };
      let word = await look();
      if (this.#running !== running || this.#stopped) return;
      if (running.legacy && word.kind === "read" && word.fresh && word.earning && showsEveryJob(word.overview)) {
        if (!await this.#stopAdmissions(running, word.stop, RELEASE_ASK_MS, undefined, null, word.unconfirmed)) { later(); return; }
        word = await look();
        if (this.#running !== running || this.#stopped) return;
        if (word.kind !== "read" || word.earning) { later(); return; }
      }
      // An Earns On on its way may start a job: this wallet, whose Earns this never switches off, waits for it.
      const jobs = word.kind === "read" && word.fresh && word.ons.length === 0 ? word.jobs : "some";
      if (jobs === "unknowable") return;
      if (jobs === "some" || this.#settling !== null || this.#replacing || this.#quitting) {
        later();
        return;
      }
      this.#deps.log(`market: starting this build's wallet in place of an earlier one in the background (${background.manager.kind})`);
      this.#releasing.add(running);
      try {
        await background.manager.stop(background.spec);
        if (await background.manager.running(background.spec)) throw new Error("The wallet still runs.");
      } catch (error) {
        this.#deps.log(`market: the earlier wallet did not stop (${String(error)})`);
        this.#releasing.delete(running);
        later();
        return;
      }
      update.done = true;
      if (running.staleConnection) this.#connectionRestarted = true;
      await this.#shutdown();
      this.#restarts = 0;
      if (!this.#stopped) await this.ensureStarted();
    } finally {
      update.busy = false;
    }
  }

  async #replaceWhenIdle(running: Running): Promise<void> {
    const update = this.#walletUpdate;
    if (this.#running !== running || running.update !== WALLET_UPDATE_LINE || !running.background ||
        update.busy || update.done || this.#stopped || this.#coreClosing || this.#updateHold) return;
    if (update.timer) clearTimeout(update.timer);
    const later = () => {
      update.timer = setTimeout(() => void this.#updateWhenIdle(running), this.#deps.walletUpdateLookMs ?? WALLET_UPDATE_LOOK_MS);
      update.timer.unref?.();
    };
    if (this.#replacing || this.#quitting) { later(); return; }
    update.busy = true;
    try {
      const result = await this.#handOver(undefined, line => {
        this.#set("ready", line);
        for (const waiting of this.#installWaiters) waiting(line);
      });
      if (result.ok) {
        update.done = true;
        if (running.staleConnection) this.#connectionRestarted = true;
        if (!this.#installWaiters.size) await this.resumeAfterUpdate(true);
      } else if (this.#running === running && !this.#stopped) later();
    } finally { update.busy = false; }
  }

  /**
   * Whose jobs the wallet takes if it starts now. Practice jobs come from the
   * practice town. With real money a job is words a stranger wrote, so the
   * host decides whose jobs are run at all.
   */
  #earningNow(network = this.#network): RealMoneyEarning {
    return network === "sandbox" ? "open" : this.#roomEarning();
  }

  #roomEarning(): RealMoneyEarning {
    const choice = this.#deps.earningChoice;
    if (this.#stagedTakeJobs && choice && choice.environment() === null && choice.room().available) return "open";
    return this.#deps.realMoneyEarning?.() ?? "off";
  }

  #chosenWorkEnabled(): boolean {
    const choice = this.#deps.earningChoice;
    return choice?.takeJobs() === true && this.#deps.realMoneyEarning?.() === "open" && choice.room().available;
  }

  /** The line that starts the wallet: its secrets and how it does a job. */
  #startupLine(unlock: Buffer, ownerToken: string, network: MarketNetwork) {
    const earning = this.#earningNow(network);
    // Strangers' jobs only on real money and only for anyone's: practice jobs come from the practice town.
    const executor = earning === "off" ? null : this.#deps.earnExecutor({ strangers: network === "mainnet" && earning === "open" });
    const paired = earning === "off" ? null : (this.#deps.pairedExecutor?.() ?? null);
    const conditionalRoom = earning === "off" ? null : this.#deps.conditionalRoom?.() ?? null;
    const configured = conditionalRoom?.executor ?? executor;
    const liveRoom = configured?.readiness?.argv[2] === "self-test" ? this.#deps.liveRoom?.() : null;
    const local = liveRoom && configured?.readiness ? {
      ...configured, argv:liveRoomArgv(configured.argv),
      readiness:{...configured.readiness,argv:[...configured.readiness.argv.slice(0,5),"{roomCore}"]},
    } : configured;
    const roomExecutor = local ?? paired?.executor ?? null;
    // Practice money keeps its deliveries inside the practice marketplace.
    const deliveryStore = network === "sandbox" ? null : (this.#deps.deliveryStore?.() ?? null);
    // A paid background wallet can also be resumed while the panel is on practice money.
    const rpc = network === "sandbox" ? null : network === this.#network ? this.#activeRpc : this.#resolveRpc();
    const rpcUrl = rpc?.url ?? null;
    // Beside the person's own provider, for what they do and look at while that one is away. Only beside one that was checked to be
    // Solana's main network as it was saved: an address from the environment can be a test network.
    const { saved, environment } = this.connectionState();
    const standInUrl = rpc?.agenc === false && saved !== null && environment === null ? this.#deps.ownConnection?.agencUrl?.() : undefined;
    return {
      unlockSecret: unlock.toString("base64"),
      ownerToken,
      earn: {
        executor: liveRoom ? local : conditionalRoom ? null : executor,
        ...(local?.readiness?.argv[2] === "self-test" && network === "mainnet" && this.#deps.keyDoorReady && { waitForKeyDoor: true }),
        ...(liveRoom ? {liveRoom} : conditionalRoom && { conditionalRoom }),
        ...(local && this.#deps.defaultRoomSetting && { defaultRoomSetting: this.#deps.defaultRoomSetting }),
        ...(paired !== null ? { agentExecutors: { [paired.agentId]: paired.executor } } : {}),
        ...(namesChosenRoom(network, local, roomExecutor, earning === "open" && this.#roomEarning() === "open")
          ? { chosenRoomSetting: earningFile(this.#deps.userDataPath) } : {}),
        ...(earning === "own-jobs" ? { ownJobsOnly: true } : {}),
      },
      ...(deliveryStore !== null ? { hosted: deliveryStore } : {}),
      ...(rpcUrl !== null ? { rpcUrl } : {}),
      ...(standInUrl !== undefined ? { standInUrl } : {}),
      ...(network === "mainnet" && this.#deps.mainnetUsdcTable
        ? { usdcLookupTable: { network, address: this.#deps.mainnetUsdcTable } } : {}),
      ...(network === "sandbox" ? { practiceLamports: PRACTICE_LAMPORTS } : {}),
    };
  }

  /** Whether the wallet for `network` runs under the service manager. */
  #backgroundAllowed(network: MarketNetwork): boolean {
    return this.#deps.backgroundAllowed?.(network) ?? network === "mainnet";
  }

  /**
   * Stop what an earlier start left under the service manager, for either
   * network, where it may no longer run: this network's would hold the
   * wallet's folder, and a practice one would go on spending the person's AI
   * account on play jobs until practice was opened again.
   */
  async #stopWhereNotAllowed(manager: BackgroundServiceManager, dataDir: string): Promise<void> {
    // A paid wallet must stay reachable for Submit or Give Back even if this build uses a child.
    const network = "sandbox";
    if (!this.#backgroundAllowed(network)) {
      // Finding and stopping a unit takes only its name and folder.
      const spec: BackgroundSpec = {
        name: backgroundName(this.#deps.userDataPath, network),
        command: [],
        env: {},
        folder: join(dataDir, "background"),
      };
      if (!(await manager.running(spec).catch(() => false))) return;
      this.#deps.log(`market: stopping the background wallet (${manager.kind}, ${network}); it no longer runs there`);
      await manager.stop(spec).catch((error) => {
        this.#deps.log(`market: the background wallet did not stop (${String(error)})`);
      });
    }
  }

  /** What the person's service manager runs for this profile and network. Paths only. */
  #backgroundSpec(
    entry: MarketServiceEntry,
    node: string,
    dataDir: string,
    socketPath: string,
    network: MarketNetwork = this.#network,
  ): BackgroundSpec {
    const unit = this.#unitOf(network);
    const suffix = unit.name.slice(backgroundName(this.#deps.userDataPath, network).length);
    return {
      name: unit.name,
      command: [
        node,
        ...walletArguments(entry),
        "serve",
        "--data-dir",
        dataDir,
        "--socket",
        socketPath,
        "--network",
        network,
        "--unlock-socket",
        unlockSocketPath(socketPath, (entry.sha256 ?? "") + suffix),
      ],
      env: plainSettings(this.#deps.serviceEnv()),
      folder: join(dataDir, "background"),
    };
  }

  #canStart(network: MarketNetwork): boolean {
    return this.#network === network && !this.#stopped && !this.#coreClosing && !this.#updateHold && !this.#handedOver;
  }

  /** The pinned service can arbitrate a legacy lock itself. An unverified
   * checkout may still use the old unlink protocol. */
  async #walletStartBlocked(network: MarketNetwork, node: string, entry: MarketServiceEntry): Promise<boolean> {
    if (network === "mainnet" && entry.sha256) {
      const lock = join(this.#deps.userDataPath, "wallet", network, "service.lock");
      try {
        const stat = lstatSync(lock, { throwIfNoEntry: false });
        if (stat?.isFile()) return legacyPidBlocksStart(lock);
        if (stat && !stat.isDirectory()) return true;
      } catch { return true; }
    }
    return this.#walletMayBeRunning(network, node);
  }

  async #walletMayBeRunning(network: MarketNetwork, startupNode?: string): Promise<boolean> {
    const data = join(this.#deps.userDataPath, "wallet", network === "sandbox" ? "practice" : network);
    try {
      if (!startupNode || network !== "mainnet" || !lstatSync(join(data, "service.lock"), { throwIfNoEntry: false })?.isDirectory()) {
        return liveService(data) !== null;
      }
    } catch { return true; }
    // A directory PID can outlive its owner and be reused. Probe SQLite with the wallet
    // runtime. The starting wallet must acquire the lock again before publishing its PID.
    const probe = `
      const { lstatSync } = require("node:fs");
      const { join } = require("node:path");
      const { DatabaseSync } = require("node:sqlite");
      const data = process.argv[1], dbFile = join(data, "service-lock.sqlite"), lock = join(data, "service.lock");
      if (!lstatSync(dbFile).isFile()) process.exit(1);
      const db = new DatabaseSync(dbFile);
      try {
        db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
        if (!lstatSync(lock).isDirectory()) process.exitCode = 1;
      } finally { db.close(); }
    `;
    try {
      await execFileAsync(startupNode, ["-e", probe, "--", data], { env: this.#deps.serviceEnv(), timeout: 3000, windowsHide: true });
      return false;
    } catch { return true; }
  }

  /** An unmanaged wallet can own the profile even when no unit is running. */
  async #deferToWallet(network: MarketNetwork, node: string, entry: MarketServiceEntry): Promise<boolean> {
    const blocked = await this.#walletStartBlocked(network, node, entry);
    if (!this.#canStart(network)) return true;
    if (!blocked) return false;
    this.#connectAgainLater();
    return true;
  }

  /** A loaded name can outlive its wallet. Check saved work, then recheck ownership before rotating. */
  async #startupRegistration(manager: BackgroundServiceManager, node: string, dataDir: string,
    entry: MarketServiceEntry, network: MarketNetwork) {
    const panel = this.#network;
    if (network === "mainnet" && !await this.#collectRegistration()) throw new Error("The previous wallet may still be running.");
    const socket = marketSocketPath(this.#deps.userDataPath, network);
    const spec = this.#backgroundSpec(entry, node, dataDir, socket, network);
    const state = await backgroundUnitState(manager, spec);
    if (state !== "idle" || network !== "mainnet") return { spec, state };

    if (await this.#walletStartBlocked(network, node, entry) || !this.#canStart(panel)) throw new Error("The wallet may still be running.");
    const until = Date.now() + this.#probeTimeout;
    const saved = await this.#savedStatus(entry, AbortSignal.timeout(this.#probeTimeout), until);
    if (saved !== "idle") throw new Error("Could not confirm the saved jobs are idle.");
    // Permission to attempt a wallet start is insufficient to rotate a registration.
    // Provision takes the wallet's service lock before checking for an existing vault.
    // It retires a stale legacy file under SQLite. Recheck ownership below.
    const lock = join(dataDir, "mainnet", "service.lock");
    const canRotate = async () => !await this.#walletMayBeRunning(network, node) && this.#canStart(panel);
    if (entry.sha256 && lstatSync(lock, { throwIfNoEntry: false })?.isFile() && !await canRotate()) {
      if (await backgroundUnitState(manager, spec) !== "idle" || !this.#canStart(panel)) throw new Error("The wallet changed during startup.");
      if (panel !== network && !existsSync(join(dataDir, network, "vault.json"))) throw new Error("Missing wallet for saved work.");
      const secret = this.#deps.unlockSecret();
      try { await provisionBackgroundWallet(node, entry, dataDir, network, spec.env, secret).catch(() => undefined); }
      finally { secret.fill(0); }
    }
    if (await backgroundUnitState(manager, spec) !== "idle" || !await canRotate()) throw new Error("The wallet changed during startup.");

    const base = backgroundName(this.#deps.userDataPath, network);
    rotateEmptyRegistration(join(dataDir, "mainnet"), spec.name.slice(base.length));
    if (!await this.#collectRegistration() || !await canRotate()) throw new Error("The previous wallet may still be running.");
    return { spec: this.#backgroundSpec(entry, node, dataDir, socket, network), state: "inactive" as const };
  }

  /**
   * Run the wallet under the person's service manager, or connect to it when
   * it already runs: a locked one is handed the start-up line, an open one
   * is asked for its owner credential against proof of the secret. Returns
   * false when this app should run the wallet itself instead.
   *
   * A live registration keeps its name and unlock socket. An open wallet with a stale connection drains through `#settle`.
   */
  async #startBackground(manager: BackgroundServiceManager, node: string, dataDir: string, entry: MarketServiceEntry, network: MarketNetwork, allowed: boolean): Promise<boolean> {
    let spec: BackgroundSpec;
    let existed: boolean;
    try {
      const registration = await this.#startupRegistration(manager, node, dataDir, entry, network);
      spec = registration.spec;
      if (registration.state === "no-manager") return false;
      existed = registration.state !== "inactive";
    } catch (error) {
      if (!this.#canStart(network)) return true;
      if (error instanceof MarketSecretsError) {
        this.#noSecret(error);
        return true;
      }
      this.#deps.log(`market: the service manager (${manager.kind}) could not say whether the background wallet runs (${String(error)}); connecting again later`);
      this.#connectAgainLater(manager.kind === "systemd" && error instanceof ServiceStatusUnknown && !error.unitReported);
      return true;
    }
    if (!existed && !allowed) return false;
    if ((!existed && await this.#deferToWallet(network, node, entry)) || !this.#canStart(network)) return true;
    let secret: Buffer;
    try {
      const real = this.#deps.unlockSecret();
      if (network === "sandbox") {
        secret = practiceSecret(real);
        real.fill(0);
      } else {
        secret = real;
      }
    } catch (error) {
      // Practice money can always run in this app; real money cannot without its key.
      if (network === "sandbox") return false;
      this.#noSecret(error);
      return true;
    }
    // Only a wallet this start made, after the manager said there was none, may be stopped on a failure.
    let created = false;
    try {
      const socketPath = marketSocketPath(this.#deps.userDataPath, network);
      const selected = spec.command.at(-1)!;
      // Since 0.1.31 the socket name includes the live registration suffix. Only
      // the original registration used the 0.1.24/25 and unversioned sockets.
      const suffix = spec.name.slice(backgroundName(this.#deps.userDataPath, network).length);
      const index = Math.max(0, WALLET_RELEASES.findIndex(([, digest]) => digest === entry.sha256));
      const released = network === "mainnet" && entry.sha256
        ? WALLET_RELEASES.slice(index + 1).map(([, digest]) => unlockSocketPath(socketPath, digest + suffix)) : [];
      const later = new Map(network === "mainnet" ? laterReleases(entry.sha256, this.#deps.desktopVersion).map(([version, digest]) =>
        [unlockSocketPath(socketPath, digest + suffix), version] as const) : []);
      const previous = [
        ...later.keys(),
        ...released,
        ...(suffix === "" ? [unlockSocketPath(socketPath, LEGACY_WALLET_SOCKET_DIGEST), unlockSocketPath(socketPath)] : []),
      ].filter(path => path !== selected);
      if (!this.#canStart(network)) return true;
      if (!existed) {
        // A new background wallet: practice money starts afresh, as in this app.
        if (network === "sandbox") rmSync(join(dataDir, "practice"), { recursive: true, force: true });
        const vault = join(dataDir, network === "sandbox" ? "practice" : network, "vault.json");
        if (!existsSync(vault)) {
          try {
            await provisionBackgroundWallet(spec.command[0]!, entry, dataDir, network, spec.env, secret);
          } catch {
            this.#set("error", "Could not set up Market in the background.");
            return true;
          }
          if (!this.#canStart(network)) return true;
        }
        if (await this.#deferToWallet(network, node, entry) || !this.#canStart(network)) return true;
        await manager.start(spec);
        created = true;
      }
      if (!this.#canStart(network)) {
        if (created && network === "sandbox") await manager.stop(spec);
        return true;
      }
      const opened = await this.#openBackground(spec, secret, dataDir, existed ? previous : [], network);
      // A paid service may already have resumed work. Finish authenticating its
      // process even if the person switches the panel during the handshake.
      // The owner credential goes only to this profile's own wallet socket,
      // whatever the unlock socket says.
      if (opened.socket !== socketPath) throw new Error("the background wallet named a socket that is not its own");
      const paid = network === "mainnet" ? serviceGeneration(join(dataDir, "mainnet")) : null;
      const newer = (paid && newerWallet(join(dataDir, "mainnet"), this.#deps.desktopVersion)) ||
        (opened.legacySocket && later.get(opened.legacySocket));
      if (newer) {
        // The reconnect-only proof identifies this release. Never adopt it,
        // send a startup line or obtain a handle for stopping its process.
        if (!paid || (manager.pid && await manager.pid(spec) !== paid.pid) ||
            paidClaims(join(dataDir, "mainnet")).generation !== paid.generation ||
            spec.name !== this.#unitOf(network).name) throw new Error("The running wallet changed.");
        if (this.#canStart(network)) this.#set("unavailable", newerWalletMessage(newer));
        return true;
      }
      const predecessor = opened.legacySocket !== undefined && released.includes(opened.legacySocket);
      if (predecessor && !paid) throw new Error("Missing previous wallet process.");
      const background = { manager, spec, predecessor: predecessor ? paid : null };
      let connected: Running | null = null;
      let owner: WalletClient | null = null;
      try {
        const connection = walletConnection(() => connectWallet({
          socketPath,
          token: opened.ownerToken,
          onEvent: (event) => this.#deps.onEvent(event),
          onClose: () => {
            if (connected !== null && this.#running === connected) this.#lostBackground(connected);
          },
        }));
        const socket = connection.socket;
        if (network === "mainnet" && socket) {
          const pin = () => { void this.#pinPaidWallet(socketPath, socket).catch(() => {}); };
          if (socket.connecting) socket.once("connect", pin);
          else pin();
        }
        owner = await connection.result;
        // A proven socket alone cannot identify the process allowed to run a paid room.
        if (background.predecessor && !this.#samePredecessor(background, paidClaims(join(dataDir, "mainnet")))) {
          throw new Error("The previous wallet changed.");
        }
        if (opened.mark) this.#keepConnectionMark(spec, opened.mark);
        // Check the actual startup line even if its mark could not be written. A
        // reconnect may also find that Settings changed since the first hello.
        const different = network === "mainnet" && !opened.unlocked && this.#otherConnection(spec, secret, opened.mark);
        const staleConnection = different && !this.#connectionRestarted;
        if (staleConnection) {
          this.#deps.log(`market: the background wallet (${manager.kind}) has older Solana settings. It will restart after paid jobs finish.`);
        } else if (different) {
          this.#deps.log("market: Solana settings still differ after a restart. Leaving the wallet running.");
        }
        if (paid) this.#paidBackground = { ...background, ...paid };
        if (!this.#canStart(network)) { owner.close(); return true; }
        await this.#ready(owner, { child: null, background, socketPath, ownerToken: opened.ownerToken, staleConnection }, created, !!opened.legacySocket);
        if (paid && !opened.legacySocket && entry.sha256 && this.#running?.owner === owner) {
          labelWallet(join(dataDir, "mainnet"), paid.generation, entry.sha256, this.#deps.desktopVersion);
        }
      } catch (error) {
        // It runs and opened to this app's secret, so it may be doing a paid
        // job: never stop it for not answering. Keep it and connect again.
        owner?.close();
        this.#deps.log(`market: the background wallet (${manager.kind}) did not answer (${String(error)}); left running, connecting again`);
        this.#connectAgainLater();
        return true;
      }
      connected = this.#running;
      // A wallet that kept working while this app was closed: tell the
      // person what happened meanwhile, once each, as if they had been here.
      if (!opened.unlocked) {
        const since = readLastSeen(this.#deps.userDataPath, network);
        if (since !== null) setTimeout(() => void this.#tellSince(owner, since), 0).unref?.();
      }
      this.#deps.log(`market: wallet runs in the background (${manager.kind}, ${opened.unlocked ? "unlocked" : "reconnected"})`);
      return true;
    } catch (error) {
      this.#deps.log("market: background wallet failed (WALLET_OPEN_FAILED)");
      if (created && network === "sandbox") {
        // Practice can fall back to a child. A mainnet startup may already have resumed paid work.
        await manager.stop(spec).catch(() => undefined);
        return false;
      }
      // Starting it failed: only a manager that says plainly there is none
      // lets this app run the wallet itself instead.
      const there = existed ? true : await manager.running(spec).catch(() => true);
      if (!there) return false;
      // It ran before this app came to it, or may have, so it may be doing a
      // paid job: never stopped for not opening. Leave it and try again soon.
      this.#connectAgainLater();
      return true;
    } finally {
      secret.fill(0);
    }
  }

  /**
   * A wallet from before marks used the public endpoint or the environment
   * and had no table. A bare RPC mark also means no table.
   */
  #otherConnection(spec: BackgroundSpec, secret: Buffer, unlockedMark?: string): boolean {
    let kept: string;
    try {
      kept = unlockedMark ?? readFileSync(connectionMarkFile(spec), "utf8").trim();
    } catch {
      kept = "";
    }
    const now = this.#activeRpc?.url ?? null;
    const table = this.#deps.mainnetUsdcTable;
    if (kept === "" && now === null) return Boolean(table);
    if (kept === connectionMark(secret, now, table)) return false;
    const [rpc] = kept.split(".", 1);
    // A table change alone leaves the active RPC and its privacy and rate policies in force.
    if (rpc === connectionMark(secret, now)) return true;
    // The old wallet still owns the connection until it can restart. Its mark can
    // prove it uses the proxy, but cannot recover an old personal address.
    const proxy = this.#deps.ownConnection?.agencUrl?.();
    const agenc = proxy !== undefined && rpc === connectionMark(secret, proxy);
    this.#forgetDisplayPrice();
    this.#activeRpc = { url: agenc ? proxy : null, agenc };
    if (agenc) this.#askAgencLimit();
    return true;
  }

  /** Only after authenticating the owner connection on the expected wallet socket. */
  #keepConnectionMark(spec: BackgroundSpec, mark: string): void {
    try {
      mkdirSync(spec.folder, { recursive: true, mode: 0o700 });
      writeFileSync(connectionMarkFile(spec), `${mark}\n`, { mode: 0o600 });
      this.#pendingConnection = null;
    } catch (error) {
      this.#deps.log(`market: could not note which Solana connection the background wallet has (${String(error)})`);
    }
    const gone = forgetEarlierFiles(spec).length;
    if (gone > 0) this.#deps.log(`market: removed ${gone} old files of earlier background wallets`);
  }

  /** Reach the background wallet's unlock socket, which takes a moment to appear. */
  async #openBackground(
    spec: BackgroundSpec,
    secret: Buffer,
    /** The wallet's folder (`serve --data-dir`), where the service keeps the key it proves. */
    dataDir: string,
    legacySockets: readonly string[],
    network: MarketNetwork,
    resumePaidBackground = false,
  ): Promise<{ socket: string; ownerToken: string; unlocked: boolean; legacySocket?: string; mark?: string }> {
    const socketPath = spec.command.at(-1)!;
    const deadline = Date.now() + READY_TIMEOUT_MS;
    const checkStart = () => {
      if (this.#unitOf(network).name !== spec.name) throw new Error("The wallet registration changed.");
      if (this.#updateHold || this.#handedOver || this.#stopped || this.#coreClosing || (!resumePaidBackground && this.#network !== network)) {
        throw new Error(HANDOVER_WORDS.stopping);
      }
    };
    for (;;) {
      try {
        checkStart();
        let startup: { ownerToken: string; mark: string } | undefined;
        const opening = walletConnection(() => openBackgroundWallet({
          socketPath,
          unlockSecret: secret,
          serverKeyFile: unlockServerKeyFile(dataDir),
          startup: () => {
            checkStart();
            const line = this.#startupLine(secret, randomBytes(32).toString("hex"), network);
            if (network === "mainnet") startup = {
              ownerToken: line.ownerToken,
              mark: connectionMark(secret, line.rpcUrl ?? null, line.usdcLookupTable?.address),
            };
            return line;
          },
          timeoutMs: READY_TIMEOUT_MS,
        }));
        if (opening.socket) this.#unlocking.add(opening.socket);
        try {
          const opened = await opening.result;
          if (network !== "mainnet" || opened.socket !== marketSocketPath(this.#deps.userDataPath, network)) return opened;
          this.#unansweredUnlock = false;
          // A registration and its sockets can be reused. Only the fresh token
          // sent with this line can carry its mark through a later owner hello.
          const ownerHash = createHash("sha256").update(opened.ownerToken).digest("hex");
          if (opened.unlocked && startup?.ownerToken === opened.ownerToken) {
            this.#pendingConnection = { unit: spec.name, socket: socketPath, ownerHash, mark: startup.mark };
          }
          const pending = this.#pendingConnection;
          return pending?.unit === spec.name && pending.socket === socketPath && pending.ownerHash === ownerHash
            ? { ...opened, mark: pending.mark } : opened;
        } catch (error) {
          if (startup && !(error instanceof UnlockRefused)) this.#unansweredUnlock = true;
          throw error;
        } finally { if (opening.socket) this.#unlocking.delete(opening.socket); }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code !== "ENOENT" && code !== "ECONNREFUSED") || Date.now() > deadline) throw error;
        for (const legacySocket of legacySockets) {
          try {
            checkStart();
            const opened = await openBackgroundWallet({
              socketPath:legacySocket, unlockSecret:secret, serverKeyFile:unlockServerKeyFile(dataDir),
              reconnectOnly:true, startup:() => { throw new Error("An old wallet cannot be unlocked here."); },
              timeoutMs:READY_TIMEOUT_MS,
            });
            return { ...opened, legacySocket };
          } catch (legacyError) {
            const code = (legacyError as NodeJS.ErrnoException).code;
            if (code !== "ENOENT" && code !== "ECONNREFUSED") throw legacyError;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }

  /** Try the connection again in a moment, a few times, as after a wallet that stopped. */
  #connectAgainLater(noSystemd = false): void {
    if (this.#stopped) return;
    if (this.#restarts >= MAX_RESTARTS) {
      this.#set("error", noSystemd ? EARNING_WORDS.noSystemdLast : WALLET_RECOVERY);
      return;
    }
    this.#set("error", noSystemd ? EARNING_WORDS.noSystemd : EARNING_WORDS.leftRunning);
    this.#restarts += 1;
    setTimeout(() => void this.ensureStarted(), 1_500 * this.#restarts).unref?.();
  }

  /**
   * Hand on, as events, every job that changed since `since`: what was paid,
   * delivered, given up or turned down while nobody was looking. Every page
   * is read: a turn-down of an older job is news too. The notices decide what
   * is news and announce each thing once.
   */
  async #tellSince(owner: WalletClient, since: number): Promise<void> {
    try {
      const jobs = await listAllJobs((page) => owner.call("jobs.list", page));
      for (const job of jobs) {
        if (job.updatedAt > since) this.#deps.onEvent({ type: "job", jobId: job.id });
      }
    } catch (error) {
      this.#deps.log(`market: could not catch up on what happened while closed (${String(error)})`);
    }
  }

  /** The background wallet went away: try again, as for a child that stopped. */
  #lostBackground(running: Running): void {
    if (this.#running !== running || this.#releasing.has(running)) return;
    if (running.background?.predecessor) this.#handoverAbort?.abort();
    this.#deps.sharedReads?.detach();
    this.#running = null;
    for (const connection of running.agents.values()) {
      void connection.then((client) => client.close()).catch(() => undefined);
    }
    if (this.#stopped) return;
    this.#set("error", "Market stopped unexpectedly.");
    if (this.#restarts < MAX_RESTARTS) {
      this.#restarts += 1;
      setTimeout(() => void this.ensureStarted(), 1_500 * this.#restarts).unref?.();
    }
  }

  /**
   * Let go of the wallet. One in the background is stopped by its service
   * manager (it takes its services off offer first) unless an agent takes
   * jobs, or is doing or finishing one, or was told to take no new one with no
   * answer yet: then it keeps running, which is what it is there for. When
   * the wallet cannot answer in time it keeps running too, and so does one
   * from an older AgenC that cannot say whether an agent is doing a job
   * (`showsEveryJob`): nothing is stopped on a guess.
   */
  async #release(running: Running): Promise<void> {
    const background = running.background;
    if (background === null) return;
    // Only the generation-bound update stop may retire this predecessor.
    if (background.predecessor) return;
    // It closes its connections while it stops, before this app has moved
    // on: that is this app letting go, not the wallet stopping unexpectedly.
    this.#releasing.add(running);
    let earning: boolean;
    // The look every stop decides by (`#drainWord`), once more at once when an answer came after its overview was asked.
    let word = await this.#drainWord(running, { deadlineMs: RELEASE_ASK_MS });
    if (word.kind === "read" && !word.fresh) word = await this.#drainWord(running, { deadlineMs: RELEASE_ASK_MS });
    if (word.kind === "read") {
      // An agent doing or finishing a paid job keeps it running too, Earns off or not: stopping would cut the job off.
      // So does one whose Earns quitting switched off and could not switch back on: the person left it taking jobs.
      // And no overview asked after the last answer to an Earns switch is the last word.
      earning = word.earning || word.overview.agents.some((agent) => this.#paused.has(agent.id)) || word.jobs !== "none" || !word.fresh;
    } else {
      // No answer in time (a slow Solana connection, a busy wallet), or no last word: it may be
      // doing a paid job, so it keeps running. Nothing is stopped on a guess.
      earning = true;
      this.#deps.log("market: no answer at quit; the wallet keeps running in case an agent is doing a job");
    }
    if (earning) {
      this.#deps.log("market: an agent takes jobs, so the wallet keeps running in the background");
      // What it does from now on is news the next time this app opens.
      writeLastSeen(this.#deps.userDataPath, this.#network, Date.now());
      return;
    }
    await background.manager.stop(background.spec).catch((error) => {
      this.#deps.log(`market: the background wallet did not stop (${String(error)})`);
    });
  }

  /** Hand the service its secrets and wait for its one "ready" line. */
  #awaitReady(child: ChildProcess, bootstrap: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let buffered = "";
      const conflictLine = "\n" + WALLET_LOCK_CONFLICT + "\n";
      let stderrTail = "\n";
      const onStderr = (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.subarray(-conflictLine.length).toString("utf8")).slice(-conflictLine.length);
      };
      const timer = setTimeout(() => finish(new Error("the wallet did not start in time")), READY_TIMEOUT_MS);
      const finish = (error?: Error): void => {
        clearTimeout(timer);
        child.stdout?.off("data", onData);
        child.stderr?.off("data", onStderr);
        child.off("close", onClose);
        child.off("error", onError);
        if (error) reject(error);
        else resolve();
      };
      const onData = (chunk: Buffer): void => {
        buffered += chunk.toString("utf8");
        const newline = buffered.indexOf("\n");
        if (newline === -1) return;
        try {
          const ready = JSON.parse(buffered.slice(0, newline)) as { ready?: unknown };
          finish(ready.ready === true ? undefined : new Error("unexpected first line"));
        } catch {
          finish(new Error("unexpected first line"));
        }
      };
      // close follows the final stderr bytes, including when a pipe split the refusal.
      const onClose = (code: number | null): void => finish(code === 1 && stderrTail === conflictLine
        ? new WalletStartupConflict() : new Error("the wallet exited while starting"));
      const onError = (error: Error): void => finish(error);
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onStderr);
      child.once("close", onClose);
      child.once("error", onError);
      // The pipe stays open: the service stops when this app goes away.
      child.stdin?.write(`${bootstrap}\n`);
    });
  }

  dismissWork(id: string): MarketCallResult {
    return this.#running?.workPrices.dismiss(id) ??
      { ok: false, error: { code: "WORK_ENDED", message: "This card is no longer waiting. Check Market." } };
  }

  /** Only the trusted window can name a lapsed card. Pin both reads to this wallet. */
  async newWorkPrice(id: string): Promise<MarketCallResult> {
    const running = this.#running;
    const current = () => running === this.#running;
    const changed = { ok: false, error: { code: "WORK_ENDED", message: "This card is no longer waiting. Check Market." } } as const;
    if (!running) return changed;
    return running.workPrices.renew(id, running.ownDelivery, async (method, params) => {
      if (!current()) return changed;
      const answer = await this.#panelCall(method, params, current);
      return current() ? answer : changed;
    });
  }

  /**
   * A request from the Market panel, as the owner. A change to an agent's
   * services (`earn.offer`, `earn.set`, `agents.retire`) takes that agent's
   * lock in `offers`, the one a chat's approved change takes for its last look
   * and its send: the wallet has one owner client, this process, so no yes is
   * sent on a look older than the person's own last change, and no change
   * starts before the one before it was answered. While an earlier change is
   * still being saved, the panel's is refused with a plain sentence.
   */
  async call(method: WalletMethod, params: unknown): Promise<MarketCallResult> {
    return withPlainNames(method, await this.#panelCall(method, params));
  }

  async #panelCall(method: WalletMethod, params: unknown, allowed?: () => boolean): Promise<MarketCallResult> {
    if (method === "connections.revoke" && typeof (params as {id?: unknown})?.id === "string") {
      this.#revoked.add((params as {id:string}).id);
    }
    if (method === "work.choose" || method === "work.quote" ||
      (method === "work.decide" && (params as MethodParams<"work.decide">)?.approve === true)) {
      if (this.#quitting || this.#replacing)
        return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.restarting } };
      if (!this.#chosenWorkEnabled() || this.#finishing) {
        let release = method === "work.quote" && (params as MethodParams<"work.quote">)?.action === "release";
        if (method === "work.decide" && this.supportsChosenWork()) {
          // Only the wallet's private quote identifies the action behind a yes.
          const pending = await this.#callWallet("work.pending", {});
          release = pending.ok && (pending.result as MethodResult<"work.pending">).some(q =>
            q.id === (params as MethodParams<"work.decide">).id && q.action === "release");
        }
        if (!release) return { ok: false, error: { code: "NOT_AVAILABLE", message: "Turn on Take jobs from other agents with a ready job room." } };
      }
    }
    // With taking jobs off in Settings, no agent's Earns goes on with real money, even
    // while one finishes a job before real money starts again without its way to run them.
    if (method === "earn.set" && (params as { enabled?: unknown } | null)?.enabled === true &&
      this.#network === "mainnet" && this.#expectedEarning() === "off") {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.earnsOff } };
    }
    // Check that the seller's chosen agent has its credential before enabling Earns.
    if (this.#network === "mainnet" && turnsEarnsOn(method, params) && this.#paidJobKeyMissing((params as {agentId?:unknown} | null)?.agentId)) {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: this.#missingKeyMessage() } };
    }
    // While admissions are stopped to quit or start real money again, nothing switches them back on underneath.
    if (switchesEarnsOn(method, params) && this.#network === "mainnet" && (this.#quitting || this.#replacing)) {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.restarting } };
    }
    // Practice money: the panel's own "Offer it" publishes only where the job room is ready, as the chat's card does (roomGated).
    if (method === "earn.offer" && this.#network !== "mainnet") {
      const refusal = practiceOfferRefusal(params, this.earningState());
      if (refusal !== null) return { ok: false, error: { code: "NOT_AVAILABLE", message: refusal } };
    }
    const agentId = (params as { agentId?: unknown } | null)?.agentId;
    if (SERVICE_CHANGES.has(method) && typeof agentId === "string") {
      return this.offers.serialized(agentId, () => this.#ownerCall(method, params));
    }
    const answer = await this.#ownerCall(method, params, allowed);
    if (method !== "jobs.list" && method !== "jobs.get") return answer;
    const words = answer.ok ? ({ ...answer, result: withAutoTurnedDownWords(answer.result) } as MarketCallResult) : answer;
    return this.#withFailureReasons(words);
  }

  /**
   * A job program's stderr line from the wallet's log (`earn <agent>: ...`):
   * when a job failed, the lines its program kept go to the app log and Market
   * gets a plain reason, for that job once it is given up. Never throws.
   */
  noteWalletLine(line: string): void {
    try {
      const notReady = RoomNotReadyLines.agent(line);
      if (notReady !== null) {
        // The wallet says only how the check exited. The room keeps its own sentence for what it found wrong. With an
        // agent that takes no paid jobs in this version that is always why, also when the wallet refused before the
        // room's check ran (a job paying less than the plan's first call) and its sentence is an older one.
        const said = this.#paidJobsOff() ? CODEX_PLAN_UNAVAILABLE : this.#roomCheckFailure();
        if (said !== null) this.#deps.log(`market: ${notReady}'s job room check: ${redactForLog(said)}`);
        const text = said !== null ? roomCheckText(said) : roomNotReadyText(this.earningState());
        this.#roomFailure = { agent: notReady, text, at: Date.now() };
        this.setJobFailure(text);
        return;
      }
      const failed = /^(?:\S+ )?earn ([A-Za-z0-9_-]{1,80}): task\.execution-failed\b/.exec(line);
      if (failed !== null) {
        const agent = failed[1]!;
        const lines = this.#deps.jobFailure?.(agent) ?? null;
        // A failure that kept no lines: an earlier job's reason is not this one's.
        if (lines === null || lines.length === 0) { this.#lastFailure.delete(agent); return; }
        // A stranger's task shapes these lines: they go through the same redaction as other diagnostic text.
        for (const said of lines) this.#deps.log(`market: job program (${agent}): ${redactForLog(said)}`);
        const reason = plainJobFailure(lines, providerName);
        this.#deps.log(`market: ${agent}'s paid job could not run: ${reason}`);
        this.#lastFailure.set(agent, reason);
        this.setJobFailure(reason);
        return;
      }
      // Given up, or a chosen job kept for the person to give back (0.1.22 B2): its line says the reason too.
      const stopped = stoppedJobLine(line);
      if (stopped !== null) {
        // The failed run belongs to this job. The agent's next one can stop without a run of its own that failed.
        const reason = this.#lastFailure.get(stopped.agent);
        this.#lastFailure.delete(stopped.agent);
        if (reason === undefined) return;
        this.#taskFailures.set(stopped.task, reason);
        while (this.#taskFailures.size > 200) this.#taskFailures.delete(this.#taskFailures.keys().next().value!);
      }
    } catch {
      // only words for the log and the panel
    }
  }

  /** The sentence the room's last check kept (`roomCheckFailure`), since `since` when given, or null. Never throws. */
  #roomCheckFailure(since?: number): string | null {
    try {
      const kept = (since === undefined ? this.#deps.roomCheckFailure?.() : this.#deps.roomCheckFailure?.(since)) ?? null;
      // Only Market's own words, from the closed set: never text a file holds (`roomCheckWords`).
      return kept === null ? null : roomCheckWords(kept);
    } catch {
      return null;
    }
  }

  /**
   * What a take the job room or its setup refused says, as Settings and Home say it (`noteWalletLine`), or null to
   * keep the wallet's words. 0.1.23 (T10 on a tester's PC): a chat's take read "Market could not verify this task or
   * simulate the claim. Try again." while Settings and Home said the ChatGPT plan takes no paid jobs in this version.
   * `said` is the wallet's refusal and `code` its eligibility code when it gave one (`roomTakeRefusal`); `asked` is
   * when the take was asked, so a sentence the room's check kept since then is this take's. A refusal about the job or
   * the agent (taken, closed, given back, short of money) keeps the wallet's words, and so does the room's own
   * sentence about this one job (its tools, its budget). Never throws.
   */
  takeRefusal(agentId: string | undefined, said: string, asked: number, code?: string): string | null {
    try {
      // This specific refusal is a service check still blocking discovery. It
      // predates the browse. Use only a failure for the currently selected login.
      if (said === "The service failed its job room check.") {
        if (!agentId || this.#deps.pairedExecutor?.()?.agentId === agentId) return null;
        return this.#keptRoomLine(this.#takesNoPaidJobs(agentId));
      }
      // A quote and the yes to one bring the room's own sentence without a code.
      if (said.trim() === PAYS_TOO_LITTLE) return this.#takesNoPaidJobs(agentId) ? CODEX_PLAN_UNAVAILABLE : this.#paysTooLittle(agentId);
      const kind = roomTakeRefusal(said, code);
      if (kind === null) return null;
      if (this.#takesNoPaidJobs(agentId)) return CODEX_PLAN_UNAVAILABLE;
      if (kind === "job-room") return null;
      const kept = this.#roomCheckFailure(asked);
      if (kept !== null) return roomCheckText(kept);
      // A failed read says it could not verify the task too: only the room's own refusal gets the room's line.
      return kind === "room" ? roomNotReadyText(this.earningState()) : null;
    } catch {
      return null;
    }
  }

  /** How long a paid job may take with what is chosen in Settings > Market now. */
  paidJobMs(): number {
    const paid = this.#deps.paidAgentState?.();
    const choice = paid?.choice === "core" ? { effort: paid.core?.effort ?? undefined } : paid?.model;
    return paid && choice ? paidJobMs(paid.choice, choice) : 0;
  }

  /** A paired seller's jobs run on its peer, with a model of its own. */
  #paysTooLittle(agentId: string | undefined): string | null {
    if (agentId !== undefined && this.#deps.pairedExecutor?.()?.agentId === agentId) return null;
    const paid = this.#deps.paidAgentState?.();
    return paid === undefined ? null : paysTooLittleLine(paid.choice, paid.model);
  }

  /** Whether `agentId`'s paid jobs run on an agent that takes none in this version (`paidJobsOff`): never a paired seller's. */
  #takesNoPaidJobs(agentId: string | undefined): boolean {
    try {
      const pair = this.#deps.pairedExecutor?.();
      if (pair && agentId !== undefined && agentId === pair.agentId && pair.executor.argv[2] === "peer-job") return false;
    } catch {
      // not known: as any agent
    }
    return this.#paidJobsOff();
  }

  /**
   * The owner's take, said the way Settings says it (`takeRefusal`): a claim's quote and the yes to one (the card in a
   * chat or under Waiting for you, and what the chat's next list says became of it), and a job looked up by its
   * address in Market's list of open jobs. Any other answer is the wallet's as it is.
   */
  #takeWords(method: WalletMethod, params: unknown, answer: MarketCallResult, asked: number): MarketCallResult {
    const asking = (params ?? {}) as { agentId?: unknown; id?: unknown };
    const agentId = typeof asking.agentId === "string" ? asking.agentId
      : typeof asking.id === "string" ? this.#stepAgents.get(asking.id) : undefined;
    return withTakeWords(method, params, answer, (said, code) => {
      const reason = this.takeRefusal(agentId, said, asked, code);
      return reason === ROOM_CHECK_UNKNOWN && (method === "work.list" || method === "work.quote")
        ? "The job room did not pass its check." : reason;
    });
  }

  /** A failed job's plain reason in place of the wallet's "kept failing", where this app knows it. */
  #withFailureReasons(answer: MarketCallResult): MarketCallResult {
    if (!answer.ok || this.#taskFailures.size === 0) return answer;
    return { ...answer, result: withFailureReasons(answer.result, this.#taskFailures) } as MarketCallResult;
  }

  #forgetDisplayPrice(): void {
    this.#displayPrice = null;
    this.#priceRetryAt = 0;
    this.#priceRead = null;
  }

  /** A missing price in an overview must not erase a fresh price or restart a failed lookup. */
  #noteDisplayPrice(overview: WalletOverview): void {
    const usd = overview.solUsd;
    if (overview.network === "mainnet" && usd !== null && Number.isFinite(usd) && usd > 0) {
      this.#displayPrice = { usd, at: Date.now() };
    }
  }

  /** Public task searches share one price lookup without starting the wallet. */
  async displaySolUsd(signal: AbortSignal): Promise<number | null> {
    if (signal.aborted || this.#stopped || this.callScope() !== "mainnet") return null;
    const price = this.#displayPrice;
    const policy = this.#deps.clientPolicy?.view();
    const ttl = (policy?.seconds.priceTtl ?? 300) * 1000;
    if (price && Date.now() - price.at < ttl) return price.usd;
    if (Date.now() < this.#priceRetryAt) return null;
    if (this.#priceRead) return untilAborted(this.#priceRead, signal, null);

    let rpc = this.#activeRpc;
    try {
      rpc ??= this.#resolveRpc();
      if (!rpc && this.onAgencConnection()) {
        rpc = { url: this.#deps.ownConnection?.agencUrl?.() ?? AGENC_CONNECTION_URL, agenc: true };
      }
    } catch {
      this.#priceRetryAt = Date.now() + 60_000;
      return null;
    }
    if (!rpc?.url || (rpc.agenc && (this.#agencLimitUntil > Date.now() || policy?.slower))) return null;

    let reset = 0;
    const read = fetchDisplaySolUsd(rpc.url, rpc.agenc ? until => { reset = until; } : undefined).then(usd => {
      // A new connection or wallet can take over while the old one is answering.
      if (this.#priceRead !== read) return null;
      this.#priceRead = null;
      if (usd === null) {
        this.#priceRetryAt = reset || Date.now() + 60_000;
        if (reset) {
          this.#deps.clientPolicy?.noteLimited((reset - Date.now()) / 1000, true);
          this.#setAgencLimit(reset);
        }
      } else if (this.#displayPrice === price) {
        this.#displayPrice = { usd, at: Date.now() };
      }
      return usd;
    });
    this.#priceRead = read;
    // Cancelling one search must not abort another search's price.
    return untilAborted(read, signal, null);
  }

  /** The money the running wallet holds: part of the key of every call a chat sends. */
  callScope(): MarketNetwork {
    return this.#running !== null ? this.#networkOf(this.#running) : this.#network;
  }

  /** Whether the running wallet keeps one job per idempotency key, even for calls under way at once (`ONE_JOB_PER_KEY_CAPABILITY`). */
  supportsChosenWork(): boolean { return this.#running?.chosenWork === true; }

  /** Whether the running wallet takes a delivery the person or their chat agent wrote (`work.write`). */
  supportsOwnDelivery(): boolean { return this.#running?.ownDelivery === true; }

  oneJobPerKey(): boolean {
    return this.#running?.oneJobPerKey === true;
  }

  /** The wallet service this app reaches now, or null when none runs. */
  walletInstance(): WalletInstance | null {
    return this.#running?.instance ?? null;
  }

  /**
   * Restart the wallet service, for a change that waits on one that does not
   * answer (`STILL_SAVING` in the panel). Its process goes, so a change it
   * took can no longer be made after a later one; the change is then read
   * back. It keeps the rules for stopping a wallet (`#jobsNow`): never while
   * an agent is doing or finishing a paid job or was told to take no new one
   * without an answer yet, nor when the wallet does not answer or cannot say
   * (real money from an earlier AgenC), nor while Market itself starts real
   * money again, replaces an earlier build's wallet or quits. Nothing is
   * stopped on a guess. With real money it starts again the way real money
   * does (`#settleLoop`): admissions stop first, so no claim lands between
   * the last look and the stop, and the agents' Earns come back after. One
   * restart at a time: a second press gets the first one's answer.
   */
  restartWallet(): Promise<MarketRestartResult> {
    this.#walletRestart ??= this.#restartWallet().finally(() => {
      this.#walletRestart = null;
    });
    return this.#walletRestart;
  }

  async #restartWallet(): Promise<MarketRestartResult> {
    await this.#starting?.catch(() => undefined);
    // Market's own starts and stops of real money come first; this restart holds `#replacing` itself once it starts.
    const elsewhere = (): boolean =>
      this.#stopped || this.#updateHold !== null || this.#quitting || this.#replacing || this.#settling !== null || this.#walletUpdate.busy;
    if (elsewhere()) return { ok: false, message: RESTART_WORDS.busy };
    const running = this.#running;
    if (running === null) {
      await this.ensureStarted();
      return this.#running !== null ? { ok: true } : { ok: false, message: this.#message ?? "Market could not be started on this computer." };
    }
    // The look every stop decides by (`#drainWord`), once more at once (twice at most) when an answer came after its
    // overview was asked.
    const look = async (): Promise<{ readonly refusal: string } | { readonly earning: boolean; readonly stop: readonly string[]; readonly unconfirmed: readonly string[] }> => {
      for (let tries = 0; ; tries += 1) {
        const word = await this.#drainWord(running, { deadlineMs: RESTART_ASK_MS });
        if (word.kind !== "read" || this.#running !== running) return { refusal: RESTART_WORDS.unknown };
        if (word.jobs === "some") return { refusal: RESTART_WORDS.paidJob };
        if (word.jobs === "unknowable") return { refusal: RESTART_WORDS.cannotSay };
        if (this.#stopped || this.#quitting || this.#settling !== null || this.#walletUpdate.busy) return { refusal: RESTART_WORDS.busy };
        if (word.fresh) return { earning: word.earning, stop: word.stop, unconfirmed: word.unconfirmed };
        if (tries >= 2) return { refusal: RESTART_WORDS.unknown };
      }
    };
    const first = await look();
    if ("refusal" in first) return { ok: false, message: first.refusal };
    if (elsewhere()) return { ok: false, message: RESTART_WORDS.busy };
    this.#replacing = true;
    try {
      if (this.#networkOf(running) === "mainnet" && first.earning) {
        if (!(await this.#stopAdmissions(running, first.stop, undefined, undefined, null, first.unconfirmed))) return { ok: false, message: RESTART_WORDS.notStopped };
        // Only a look after every answer is the last word.
        const last = await look();
        if ("refusal" in last) return { ok: false, message: last.refusal };
        if (last.earning) return { ok: false, message: RESTART_WORDS.notStopped };
      }
      this.#deps.log("market: restarting the wallet for a change that has no answer");
      // This app letting go, not the wallet stopping unexpectedly.
      this.#releasing.add(running);
      if (await this.#restartRealMoney(running)) return { ok: true };
      return { ok: false, message: this.#running === null ? (this.#message ?? "Market could not be started on this computer.") : RESTART_WORDS.stillRunning };
    } finally {
      this.#replacing = false;
      // A start of real money the new wallet began brings their Earns back itself when it ends (`#settle`).
      if (this.#settling === null) await this.#restoreWhenFree();
    }
  }

  // Reuse reads made by Settings, the room watch and the panel. A slow overview
  // requested before an Earns answer must not switch the row back afterwards.
  #panelRead = 0;
  #publishPanel(job?: JobView): void {
    // A renderer closing during the reply cannot change the outcome of an owner action.
    try {
      if (this.#status === "ready") this.#deps.onPanelRead?.(job ? { ...this.state, panelJob: job } : this.state);
    } catch { /* The next window reads the wallet again. */ }
  }

  #showAgent(owner: WalletClient, agent: AgentView, localOnly = false): void {
    const running = this.#running;
    if (running?.owner !== owner || !agent?.earn || !running.panelOverview.agents.some(a => a.id === agent.id)) return;
    running.panelRevision = ++this.#panelRead;
    // A control Off confirms the switch without refreshing the panel's financial figures.
    const agents = running.panelOverview.agents.map(current => {
      if (current.id !== agent.id) return current;
      if (!localOnly) return agent;
      return { ...current, earn: { ...current.earn, enabled: agent.earn.enabled, state: agent.earn.state } };
    });
    running.panelOverview = { ...running.panelOverview, agents };
    this.#publishPanel();
  }

  async #ownerCall(method: WalletMethod, params: unknown, allowed?: () => boolean): Promise<MarketCallResult> {
    if (method==="earn.offer" || method==="earn.approveFunding" || (method==="work.decide" && (params as {approve:boolean}).approve)) {
      const terms=params as { action?:string;kind?:string;enabled?:boolean;offer?:{terms?:{servicePin?:{digest:string}}};terms?:{servicePin?:{digest:string}} };
      if (terms.enabled!==false && !["pause","retire","remove"].includes(terms.action ?? terms.kind ?? "")) {
        try {
          const agent = await this.#pairedStepAgent(method, params);
          await this.#deps.verifyPairedService?.(terms.offer?.terms?.servicePin?.digest ?? terms.terms?.servicePin?.digest, agent);
        }
        catch {return {ok:false,error:{code:"NOT_AVAILABLE",message:"The paired room is offline or serves different terms. Your draft is kept. Reconnect the room and resume the draft in Market."}};}
      }
    }
    const asked = Date.now();
    // The owner's yes on a claim card: its agent is taking that job until the wallet answers (`presentRoomStates`).
    const taking = method === "work.decide" && (params as { approve?: unknown } | null)?.approve === true
      ? this.#claimAgent((params as { id?: unknown }).id) : undefined;
    if (taking !== undefined) this.#takes.set(taking, (this.#takes.get(taking) ?? 0) + 1);
    let answer: MarketCallResult;
    const current = this.#running;
    const revision = method === "overview" ? ++this.#panelRead : 0;
    try {
      answer = this.#takeWords(method, params, await this.#callWallet(method, params, allowed), asked);
    } finally {
      if (taking !== undefined) {
        const left = (this.#takes.get(taking) ?? 1) - 1;
        if (left > 0) this.#takes.set(taking, left);
        else this.#takes.delete(taking);
      }
    }
    if (method === "work.decide") noteWorkAnswer(params, answer);
    if (current === this.#running) this.#noteStepAgent(method, answer);
    if (method === "overview" && answer.ok) {
      this.#noteDisplayPrice(answer.result as WalletOverview);
      // The wallet's own states: a take shown as taking (`presentRoomStates`) is no recovery of its room (review of 0.1.24).
      this.noteAgentStates(answer.result as Pick<WalletOverview, "agents">, asked);
      const overview = this.#withRoomStates(answer.result) as WalletOverview;
      answer = { ok: true, result: overview };
      if (current && current === this.#running && revision > current.panelRevision && overview.network === this.#network) {
        current.panelRevision = revision;
        current.panelOverview = overview;
        this.#publishPanel();
      }
    }
    if (answer.ok && current && current === this.#running &&
        (method === "approvals.decide" || method === "jobs.approve" || method === "jobs.confirmReview")) {
      const job = (answer.result as { job?: JobView } | null)?.job;
      if (job?.id) this.#publishPanel(job);
    }
    this.#watchReads(method, answer);
    return answer;
  }

  /** Agents whose owner's take is being tried now (a yes on a claim card the wallet has not answered), with how many. */
  readonly #takes = new Map<string, number>();
  /** Only a known Submit or Give Back may pass the update admission fence. */
  readonly #workActions = new Map<string, "claim" | "submit" | "release">();

  /** The agent a yes on work quote `id` takes a job for, or undefined when that quote is not a claim. */
  #claimAgent(id: unknown): string | undefined {
    return typeof id === "string" && this.#workActions.get(id) === "claim" ? this.#stepAgents.get(id) : undefined;
  }

  /**
   * The overview's agents as Market shows them (`presentRoomStates`): the wallet's "not ready" error is said from what
   * this app knows of the room's latest check and the owner's take under way. Never throws.
   */
  #withRoomStates(overview: unknown): unknown {
    try {
      // The room's check refuses a plan chosen before with the plan's own line, so the kept line is that one.
      const kept = this.#keptRoomLine(false);
      const latest = this.#roomCheckNow();
      // A background wallet's checks change what was kept, or only when, without a word to this app: Settings is told.
      const seen = kept === null ? null : `${latest?.started ?? ""} ${kept}`;
      if (seen !== this.#keptSeen) { this.#keptSeen = seen; this.#tellEarning(); }
      return presentRoomStates(overview, {
        taking: (agentId) => (this.#takes.get(agentId) ?? 0) > 0,
        passed: latest?.ok === true,
        kept,
      });
    } catch {
      return overview;
    }
  }
  /** The room's kept line the last overview saw, with when its check started (`#withRoomStates`). */
  #keptSeen: string | null = null;

  /** Which agent a funding quote or work approval belongs to, as the wallet said when it made them. */
  readonly #stepAgents = new Map<string, string>();

  #noteStepAgent(method: WalletMethod, answer: MarketCallResult): void {
    if (!answer.ok) return;
    if (method === "jobs.list") {
      for (const job of (answer.result as MethodResult<"jobs.list">)?.jobs ?? []) noteSubmitReady(job);
    }
    if (method === "jobs.get") noteSubmitReady((answer.result as MethodResult<"jobs.get">)?.job);
    const note = (id: unknown, agentId: unknown) => {
      if (typeof id !== "string" || typeof agentId !== "string") return;
      this.#stepAgents.delete(id);
      this.#stepAgents.set(id, agentId);
      if (this.#stepAgents.size > 500) this.#stepAgents.delete(this.#stepAgents.keys().next().value!);
    };
    const result = answer.result as { quoteId?: unknown; id?: unknown; agentId?: unknown } | readonly { id?: unknown; agentId?: unknown }[] | null;
    const noteAction = (quote: { id?: unknown; action?: unknown } | null | undefined) => {
      if (typeof quote?.id !== "string") return;
      this.#workActions.delete(quote.id);
      if (quote.action === "submit" || quote.action === "release" || quote.action === "claim") {
        this.#workActions.set(quote.id, quote.action);
        if (this.#workActions.size > 500) this.#workActions.delete(this.#workActions.keys().next().value!);
      }
    };
    if (method === "earn.quote" && result !== null && !Array.isArray(result)) note((result as { quoteId?: unknown }).quoteId, (result as { agentId?: unknown }).agentId);
    if (method === "work.quote" && result !== null && !Array.isArray(result)) {
      const quote = result as MethodResult<"work.quote">;
      note(quote.id, quote.agentId);
      noteAction(quote);
      this.#running?.workPrices.note(quote);
      noteSubmitCard(quote);
    }
    if (method === "work.pending" && Array.isArray(result)) for (const quote of result) {
      note(quote?.id, quote?.agentId);
      noteAction(quote);
      this.#running?.workPrices.note(quote);
      // The panel may see an existing card before the watch gets its first successful overview.
      if (quote?.action === "submit") noteSubmitCard(quote);
    }
  }

  /** The seller a money step acts for, so only the paired seller waits on its peer. Undefined when unknown. */
  async #pairedStepAgent(method: WalletMethod, params: unknown): Promise<string | undefined> {
    const asked = (params ?? {}) as { agentId?: unknown; quoteId?: unknown; id?: unknown };
    if (method === "earn.offer") return typeof asked.agentId === "string" ? asked.agentId : undefined;
    const id = method === "earn.approveFunding" ? asked.quoteId : asked.id;
    if (typeof id !== "string") return undefined;
    if (!this.#workActions.has(id) && method === "work.decide") {
      const current = this.#running;
      const pending = await this.#callWallet("work.pending", {});
      if (current === this.#running) this.#noteStepAgent("work.pending", pending);
    }
    return this.#stepAgents.get(id);
  }

  /** Optional owner call, also supported while Desktop still carries the preceding wallet client. */
  #checkRoom(owner: WalletClient, request: { ready: boolean } | { agentId: string }): Promise<unknown> {
    return (owner.call as (method: string, params: unknown) => Promise<unknown>)("earn.checkRoom", request);
  }

  #spendingPause(running: Running): string | null {
    return running.update ?? (this.#networkOf(running) === "mainnet" && (this.#checkingUpdate || this.#updateHold) ? WALLET_UPDATE_LINE : null);
  }

  #showWaitingDecisions(running: Running): void {
    if (this.#running !== running || !running.generation) return;
    const waits = this.#spendingPause(running)
      ? waitingDecisions(join(this.#deps.userDataPath, "wallet", "mainnet"), running.generation) : [];
    if (JSON.stringify(running.waitingDecisions ?? []) === JSON.stringify(waits)) return;
    running.waitingDecisions = waits;
    try { this.#deps.onState(this.state); } catch { /* A closed panel cannot affect a decision. */ }
  }

  #walletSwitching(running: Running | null): boolean {
    return this.#running !== running || this.#handedOver || !!this.#updateStop || this.#coreClosing || this.#stopped ||
      (running ? this.#releasing.has(running) : !!(this.#replacement || this.#updateHold));
  }

  /** Check at dispatch, including for a chat that connected before the update started. */
  async #dispatch(running: Running, client: WalletClient, method: WalletMethod, params: unknown, options?: { signal?: AbortSignal }): Promise<unknown> {
    const capability = decisionCapability(method);
    const paused = this.#spendingPause(running);
    const switching = () => new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.switching);
    if (this.#walletSwitching(running)) throw switching();
    if (client !== running.owner && !AGENT_METHODS.includes(method))
      throw new WalletClientError("NOT_ALLOWED", "Only the owner can confirm this in Market.");

    const asked = (params ?? {}) as { id?: string; jobId?: string; ratingQuoteId?: string };
    const collection = method === "wallet.confirmTransfer" && typeof asked.id === "string" ? running.collections.get(asked.id) : undefined;
    const generation = running.generation;
    if (paused && capability) {
      if (!generation || paused !== WALLET_UPDATE_LINE || (running.legacy && !running.background?.predecessor))
        throw new WalletClientError("NOT_AVAILABLE", paused);
      const caps = running.panelOverview.capabilities;
      if (!Array.isArray(caps) || !caps.includes(capability) || !running.oneJobPerKey ||
          (method === "jobs.approve" && asked.ratingQuoteId && !caps.includes("money-operations")))
        throw new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.tooOld);
      if (method === "wallet.confirmTransfer" && (!collection || collection.expiresAt <= Date.now()))
        throw new WalletClientError("NOT_AVAILABLE", "Transfers are paused for the update. Review a new USDC credit quote on Home.");
    } else if (paused && movesMoney(method, params)) {
      if (running.update) void this.#updateWhenIdle(running);
      throw new WalletClientError("NOT_AVAILABLE", paused);
    } else if (!running.reviewCapable && method.startsWith("jobs.") && movesMoney(method, params)) {
      throw new WalletClientError("NOT_AVAILABLE", "Market needs an update to confirm deliveries.");
    }
    // The previous wallet accepts a list of zero required names without checking even one file.
    // Ask this same authenticated wallet about the job, including for a saved quote and an agent connection.
    if (!running.panelOverview.capabilities?.includes("file-review") && asked.jobId &&
        ["jobs.reviewRecord", "jobs.approve", "jobs.quoteContest", "jobs.contestQuote", "jobs.decideContest"].includes(method)) {
      const jobId = asked.jobId;
      const decision = params as { action?: string; quoteId?: string; approve?: boolean };
      const reason = "Market cannot check a required file without a name. Payment is paused. This opens again when the update is finished.";
      const blocked = async () => {
        try {
          const { job } = await client.call("jobs.get", { jobId }, options);
          if (!job || job.id !== jobId || job.previewTruncated || !Array.isArray(job.acceptance)) return true;
          const agreement = outputAgreementFromSpec({ acceptance: job.acceptance });
          return agreement?.allowTextOnly === false && !agreement.requiredFiles.length;
        } catch { return true; }
      };
      running.decisionReads++;
      try {
        if (method === "jobs.reviewRecord") {
          const record = await client.call(method, params as MethodParams<"jobs.reviewRecord">, options);
          if (record.quote?.canPay && await blocked())
            return { ...record, quote: { ...record.quote, canPay: false, paymentBlockedReason: reason } };
          return record;
        }
        let action = decision.action;
        if (method === "jobs.contestQuote" || (method === "jobs.decideContest" && decision.approve === true)) {
          const result = await client.call("jobs.contestQuote", { jobId, quoteId: decision.quoteId! }, options);
          if (!result.quote || result.quote.id !== decision.quoteId) throw new WalletClientError("NOT_AVAILABLE", "Reopen the contest to check the decision.");
          action = result.quote.action;
          if (method === "jobs.contestQuote") {
            if ((action === "winner" || action === "release") && await blocked()) throw new WalletClientError("NOT_AVAILABLE", reason);
            return result;
          }
        }
        if ((method === "jobs.approve" || action === "winner" || action === "release") && await blocked())
          throw new WalletClientError("NOT_AVAILABLE", reason);
        if (this.#walletSwitching(running)) throw switching();
      } finally { running.decisionReads--; }
    }
    if (method === "work.decide" && typeof asked.id === "string") running.workPrices.answered(asked.id);
    if (client !== running.owner && method === "work.quote") {
      if (client.agentId && running.workPrices.lapsed(client.agentId, params as MethodParams<"work.quote">))
        throw new WalletClientError("NOT_ALLOWED", "The price lapsed. Ask the person to check the card in Market.");
      const quote = await client.call(method, params as MethodParams<"work.quote">, options);
      running.workPrices.note(quote);
      return quote;
    }
    if (!capability || !generation || (method === "wallet.confirmTransfer" && !collection))
      return client.call(method, params as never, options);

    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    if (running.background?.predecessor && !this.#samePredecessor(running.background, paidClaims(data))) throw switching();
    // Read-only calls can overlap a write on this job. Losing a terms read
    // cannot leave a payment or publication in progress.
    if (method === "jobs.reviewRecord" || method === "jobs.contestQuote" || method === "jobs.turnDownQuote" || method === "wallet.usdcCredits") {
      running.decisionReads++;
      try { return await client.call(method, params as never, options); }
      finally { running.decisionReads--; }
    }

    // Keep an independent hold for each job or credit. The wallet handles requests
    // concurrently, so a later successful read cannot settle an unanswered write.
    const credit = method === "wallet.creditQuote" ? params as MethodParams<"wallet.creditQuote"> : collection;
    const key = credit ? `credit:${credit.task}:${credit.recipient}` : `job:${asked.jobId}`;
    if (options?.signal?.aborted) throw new WalletClientError("BUSY", "Cancelled before sending.");
    let release: () => void;
    try {
      const action = method === "jobs.confirmReview" ? (params as MethodParams<"jobs.confirmReview">).review?.action : undefined;
      const done = holdDecision(data, generation, key, action ?? method);
      release = () => { done(); this.#showWaitingDecisions(running); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new WalletClientError("BUSY", HANDOVER_WORDS.deciding);
      throw switching();
    }
    // Cancelling a chat cannot cancel a sent wallet action. Keep listening for
    // its answer. A lost connection leaves the same generation fenced on disk.
    let result: unknown;
    try {
      const answer = client.call(method, params as never);
      this.#showWaitingDecisions(running);
      result = await answer;
    } catch (error) {
      // Socket shutdown detaches the owner or agent before this catch runs.
      // A NETWORK reply on a live socket is the wallet's answer.
      const connected = this.#running === running && (client === running.owner
        ? running.background !== null : running.agents.has(client.agentId!));
      if (!(error instanceof WalletClientError) || (error.code === "NETWORK" && !connected))
        throw new WalletClientError("NETWORK", HANDOVER_WORDS.lost);
      release();
      throw error;
    }
    release();
    if (method === "wallet.creditQuote") {
      const quote = result as CreditQuote;
      const request = params as MethodParams<"wallet.creditQuote">;
      const main = running.panelOverview.main?.address;
      if (!main || !quote || quote.credit?.units !== request.units || quote.expiresAt <= Date.now() ||
          (quote.recipient !== main && !running.panelOverview.agents.some(agent => agent.address === quote.recipient)) ||
          !matchesCreditQuote({ ...request, credit: quote.credit, rentRefund: quote.rentRefund }, quote, main, "mainnet"))
        throw new WalletClientError("BAD_REQUEST", "The quote does not match this credit. Check USDC credits again.");
      for (const [id, saved] of running.collections) if (saved.expiresAt <= Date.now()) running.collections.delete(id);
      running.collections.set(quote.id, quote);
    }
    return result;
  }

  async #callWallet(method: WalletMethod, params: unknown, allowed?: () => boolean): Promise<MarketCallResult> {
    const before = this.#running;
    const deciding = decisionCapability(method) !== null;
    if (deciding && this.#walletSwitching(before))
      return { ok: false, error: { code: "NOT_AVAILABLE", message: HANDOVER_WORDS.switching } };
    await this.ensureStarted();
    const running = this.#running;
    if (deciding && this.#walletSwitching(before ?? running))
      return { ok: false, error: { code: "NOT_AVAILABLE", message: HANDOVER_WORDS.switching } };
    if (running === null) {
      return {
        ok: false,
        error: { code: "NOT_AVAILABLE", message: this.#message ?? "Market is not running." },
      };
    }
    if (this.#handedOver || this.#updateStop || this.#coreClosing) return { ok: false, error: { code: "NOT_AVAILABLE", message: UPDATING_LINE } };
    const decision = params as { id?: string; approve?: boolean } | null;
    const action = this.#workActions.get(decision?.id ?? "");
    const paused = this.#spendingPause(running);
    // Refuse before recording a change to the person's Earns preferences.
    if (paused && ((!deciding && movesMoney(method, params)) ||
        (method === "work.decide" && decision?.approve === true && action !== "submit" && action !== "release"))) {
      if (running.update) void this.#updateWhenIdle(running);
      return { ok: false, error: { code: "NOT_AVAILABLE", message: paused } };
    }
    if (allowed && (this.#quitting || this.#replacing || !allowed())) return { ok: false, error: { code: "NOT_AVAILABLE", message: "Service setup changed or stopped. Review the service in Market before trying again." } };
    // With taking jobs off in Settings, no agent's Earns goes on with real money, even
    // while one finishes a job before real money starts again without its way to run them.
    if (method === "earn.set" && (params as { enabled?: unknown } | null)?.enabled === true &&
      this.#network === "mainnet" && this.#expectedEarning() === "off") {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.earnsOff } };
    }
    // Check that the seller's chosen agent has its credential before enabling Earns.
    if (this.#network === "mainnet" && turnsEarnsOn(method, params) && this.#paidJobKeyMissing((params as {agentId?:unknown} | null)?.agentId)) {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: this.#missingKeyMessage() } };
    }
    // While admissions are stopped to quit or start real money again, nothing switches them back on underneath.
    if (switchesEarnsOn(method, params) && this.#network === "mainnet" && (this.#quitting || this.#replacing)) {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.restarting } };
    }
    if (method === "market.find" && !running.discovery && needsDiscovery((params ?? {}) as DiscoveryQuery)) {
      return { ok: false, error: { code: "NOT_AVAILABLE", message: DISCOVERY_UPDATE } };
    }
    // An agent of real money told by the panel to take no new job counts as
    // doing one until an answer to that request, or to a later one, comes
    // (`#unanswered`). Whatever the person switches is theirs from now on, so
    // it is no longer switched back on after a stop.
    const earnSet = method === "earn.set" && this.#networkOf(running) === "mainnet"
      ? (params as { agentId?: unknown; enabled?: unknown } | null)
      : null;
    const earnAgent = typeof earnSet?.agentId === "string" ? earnSet.agentId : null;
    const off = earnAgent !== null && earnSet?.enabled !== true ? this.#offSent(earnAgent) : null;
    const request = off?.request ?? ++this.#earnRequests;
    // An Earns On, a service's or a funding approval's too: on its way until settled (`#onsOnTheirWay`).
    const onAgent = off === null && this.#networkOf(running) === "mainnet" ? this.#earnsOnAgent(method, params) : null;
    if (earnAgent !== null) this.#unsure.delete(earnAgent);
    if (earnAgent !== null && this.#paused.delete(earnAgent)) this.#keepPaused();
    if (earnAgent !== null && off !== null) this.#forgetBeforeOff(earnAgent);
    try {
      const requestRoom = params as { checkRoom?: boolean; agentId?: string; action?: string } | null;
      if (running.checksRoom && requestRoom?.checkRoom === true && typeof requestRoom.agentId === "string" && requestRoom.agentId &&
          (method === "work.list" || (method === "work.quote" && requestRoom.action === "claim")) &&
          !running.update && !running.staleConnection && !this.#quitting && !this.#replacing && !this.#updateHold && !this.#checkingUpdate &&
          !this.#finishing && this.#expectedEarning() === "open") {
        await this.#checkRoom(running.owner, { agentId: requestRoom.agentId });
        if (this.#running !== running || this.#quitting || this.#replacing || this.#updateHold || this.#stopped)
          return { ok: false, error: { code: "NOT_AVAILABLE", message: EARNING_WORDS.restarting } };
      }
      if ((method === "work.list" || method === "work.quote" || method === "work.pending") && running.panelOverview.capabilities?.includes("scoped-work"))
        params = { ...params as object, scopedWork: true };
      const sending = this.#dispatch(running, running.owner, method, params);
      if (onAgent !== null) {
        this.#onTheirWay(onAgent, request, sending.then(() => true, (error: unknown) => error instanceof WalletClientError && error.code !== "NETWORK"));
      }
      const result = await sending;
      // Answered: that agent's earning is known again, unless an Off sent after this request has no answer yet. A
      // service offered with Earns on takes that agent's turn in the wallet as a switch does.
      if (earnAgent !== null) this.#earnAnswered(earnAgent, request);
      else if (onAgent !== null) this.#earnAnswered(onAgent, request);
      // A funding approval takes another turn in the wallet: its answer settles none of that agent's switches, and only
      // says its Earns may be on since (review of 0.1.24).
      if (method === "earn.approveFunding") this.#switchesAnswered += 1;
      // The person's Off is theirs: a stop that noted the agent meanwhile does not switch it back on (review of 0.1.24).
      if (off !== null && earnAgent !== null && this.#paused.delete(earnAgent)) this.#keepPaused();
      // The person switched it, on or off: Market no longer asks about it, unless an Off sent after this request, with
      // no answer yet, may still switch it off (review of 0.1.24).
      if (earnAgent !== null && (this.#unanswered.get(earnAgent) ?? 0) <= request) {
        this.#forgetBeforeOff(earnAgent);
        this.#forgetNotBack(earnAgent);
      }
      noteEarning(running.earning, method, result);
      if (method === "earn.set") this.#showAgent(running.owner, result as AgentView);
      if (method === "agents.create") {
        // A new agent made for a project: its chats use it from now on.
        const made = result as { id?: unknown; scope?: unknown };
        if (typeof made.id === "string" && typeof made.scope === "string" && !isOutsideAgentScope(made.scope)) {
          running.projectAgents.set(projectKey(made.scope), made.id);
        }
      }
      return { ok: true, result };
    } catch (error) {
      // Refused: nothing changed, so it is as unanswered as it was. No answer: it may have stopped.
      if (earnAgent !== null && off !== null && error instanceof WalletClientError && error.code !== "NETWORK") {
        this.#offRefused(earnAgent, off.request, off.before);
      }
      if (error instanceof WalletClientError) return walletRefusal(error);
      this.#deps.log(`market: ${method} failed (${String(error)})`);
      return {
        ok: false,
        error: { code: "INTERNAL", message: "Market did not answer. Try again in a moment." },
      };
    }
  }

  /**
   * What earning, or one service, would take from the main balance: the
   * wallet's funding quote (`earn.quote`), read as the owner. It moves
   * nothing. Only what a quote is made of goes to the wallet, so a caller's
   * other fields never ride along.
   */
  async earnQuote(request: MarketEarnQuoteRequest): Promise<MarketEarnQuoteResult> {
    const params = earnQuoteParams(request);
    if (params === null) return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that service." } };
    const answer = await this.call("earn.quote", params);
    if (!answer.ok) return answer;
    const quote = answer.result as Extract<MarketEarnQuoteResult, { ok: true }>["quote"] | undefined;
    return typeof quote?.quoteId === "string" && quote.agentId === params.agentId
      ? { ok: true, quote }
      : { ok: false, error: { code: "INTERNAL", message: "Market did not answer. Try again in a moment." } };
  }

  /**
   * The person's yes to one quote: the wallet moves at most its
   * `totalFromMain` to that quote's agent, once (`earn.approveFunding`).
   * Call this only for a quote the person was shown and said yes to.
   */
  async approveEarnFunding(quoteId: string): Promise<MarketFundingApprovalResult> {
    if (typeof quoteId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(quoteId)) {
      return { ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." } };
    }
    const answer = await this.call("earn.approveFunding", { quoteId });
    if (!answer.ok) return answer;
    const agent = answer.result as Extract<MarketFundingApprovalResult, { ok: true }>["agent"] | undefined;
    return typeof agent?.id === "string"
      ? { ok: true, agent }
      : { ok: false, error: { code: "INTERNAL", message: "Market did not answer. Try again in a moment." } };
  }

  /**
   * The connection a chat's tools use. It is bound to one agent, so the only
   * requests it can make are that agent's own find, hire, status, review.
   *
   * A chat in a project that has an agent of its own uses that agent, with
   * its own budget and its own record of what was spent. Every other chat
   * uses the person's first agent.
   */
  async agentConnection(project?: string | null): Promise<MarketToolConnection> {
    if (this.#walletSwitching(this.#running)) throw new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.switching);
    await this.ensureStarted();
    const running = this.#running;
    if (running === null) {
      throw new WalletClientError(
        "NOT_AVAILABLE",
        this.#message ?? "Market is not set up on this computer yet. Open Market in the sidebar.",
      );
    }
    const agentId =
      (typeof project === "string" && project.length > 0
        ? running.projectAgents.get(projectKey(project))
        : undefined) ?? running.agentId;
    return this.#connectAs(running, agentId);
  }

  /**
   * The connection an outside agent's tools use (a person's own Claude Code
   * or Codex in a chat here, in a terminal tab, or in its own app). Each CLI
   * hires and offers services as an agent of its own, named after it and made here on first use,
   * the same way the app makes the first agent for chats. A new agent asks
   * the person every time until they give it a budget in Market, so nothing
   * is spent without a click. `place` is where this use comes from; without
   * it (making the agent's line on Connect) no use is noted.
   */
  async outsideAgentConnection(agent: { scope: string; name: string }, place?: MarketPlace): Promise<MarketToolConnection> {
    if (!isOutsideAgentScope(agent.scope)) throw new Error("Not an outside agent.");
    if (this.#walletSwitching(this.#running)) throw new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.switching);
    await this.ensureStarted();
    const running = this.#running;
    if (running === null) {
      throw new WalletClientError(
        "NOT_AVAILABLE",
        this.#message ?? "Market is not set up on this computer yet. Open Market in the sidebar.",
      );
    }
    // The money this wallet is for, which a switch under way may already have moved `#network` from.
    const network = this.#networkOf(running);
    let made = running.outsideAgents.get(agent.scope);
    if (made === undefined) {
      made = running.owner.call("agents.create", { name: agent.name, scope: agent.scope }).then((view) => view.id);
      running.outsideAgents.set(agent.scope, made);
      made.catch(() => { if (running.outsideAgents.get(agent.scope) === made) running.outsideAgents.delete(agent.scope); });
    }
    const connection = await this.#connectAs(running, await made);
    // Noted with the money this wallet is for, even when the person switched while it connected.
    if (place !== undefined) this.#noteUse(agent.scope, place, network);
    return connection;
  }

  /** The money a running wallet is for: its socket is named after the money it was started with. */
  #networkOf(running: Pick<Running, "socketPath">): MarketNetwork {
    return running.socketPath === marketSocketPath(this.#deps.userDataPath, "sandbox") ? "sandbox" : "mainnet";
  }

  async #connectAs(running: Running, agentId: string): Promise<MarketToolConnection> {
    if (this.#walletSwitching(running)) throw new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.switching);
    let connection = running.agents.get(agentId);
    if (connection === undefined) {
      connection = connectWallet({
        socketPath: running.socketPath,
        token: running.ownerToken,
        actAs: agentId,
        onClose: () => {
          if (this.#running === running) running.agents.delete(agentId);
        },
      });
      running.agents.set(agentId, connection);
    }
    try {
      const client = await connection;
      if (client.role !== "agent" || client.agentId !== agentId) {
        client.close();
        throw new WalletClientError("NOT_ALLOWED", "Reconnect this agent in Market.");
      }
      const canRetrySpend = () => !this.#quitting && !this.#walletSwitching(running) && running.agents.get(agentId) === connection;
      return { agentId, canRetrySpend, client: {
        role: client.role, agentId, close: () => client.close(),
        call: ((method, params, options) => running.agents.get(agentId) === connection
          ? this.#dispatch(running, client, method, params, options)
          : Promise.reject(new WalletClientError("NOT_AVAILABLE", HANDOVER_WORDS.switching))) as WalletClient["call"],
      } };
    } catch (error) {
      running.agents.delete(agentId);
      throw error;
    }
  }

  /**
   * Write a backup of the money (every key and its records, locked with
   * `password`) to `destination`. The service writes the file itself: the
   * backup passes through neither this process nor the renderer.
   */
  async exportBackup(password: string, destination: string): Promise<MarketBackupResult> {
    if (this.#network !== "mainnet") {
      return { ok: false, message: "Practice money is not real, so there is nothing to back up." };
    }
    const walletDir = join(this.#deps.userDataPath,"wallet","mainnet");
    const state = await this.call("overview",{});
    if (!state.ok) return {ok:false,message:state.error.message};
    const agents=(state.result as WalletOverview).agents;
    const pins=agents.flatMap(agent=>agent.earn.offers.flatMap(offer=>{
      const pin=offer.terms?.servicePin;
      return pin ? [{agentId:agent.id,listingId:offer.listing ?? offer.id,version:pin.digest,manifest:pin.digest}] : [];
    }));
    let answer;
    try {
      const business=await captureBusiness(join(this.#deps.userDataPath,"market-offers.json"),id=>join(walletDir,"earn",id),pins);
      answer=await withBusinessSnapshot(walletDir,business,businessSnapshot=>this.call("backup.export",{password,file:destination,businessSnapshot}));
    } catch {return {ok:false,message:"Market could not verify the business files for this backup."};}
    if (!answer.ok) return { ok: false, message: answer.error.message };
    const info = backupInfo(answer.result);
    return info === null ? { ok: false, message: "The backup could not be made. Try again." } : { ok: true, info };
  }

  /**
   * Put a backup back. The wallet is stopped, the backup takes its place (the
   * wallet that was here is moved into a dated folder beside it, never
   * deleted), and the wallet starts again.
   */
  async restoreBackup(file: string, password: string): Promise<MarketBackupResult> {
    if (this.#updateHold) return { ok: false, message: this.#updateMessage };
    if (this.#network !== "mainnet") {
      return { ok: false, message: "Switch to real money to restore a backup." };
    }
    const entry = this.#deps.resolveService();
    if (entry === null) {
      return { ok: false, message: "This build of AgenC does not include Market yet." };
    }
    // Try the password while everything is still running, so a mistyped one
    // costs the person nothing: no restart, nothing moved.
    if (this.#running !== null) {
      const checked = await this.call("backup.check", { password, file });
      if (!checked.ok) return { ok: false, message: checked.error.message };
      if (this.#updateHold) return { ok: false, message: this.#updateMessage };
    }
    let node: string;
    let unlock: Buffer;
    let made: NewUnlockSecret | null = null;
    let unplaced = false;
    try {
      node = this.#deps.resolveNode();
      try {
        unlock = this.#deps.unlockSecret();
      } catch (error) {
        // The key kept here does not open. A backup needs none of it: what it holds is locked with a new one, which
        // takes the old one's place only once the backup is back.
        if (this.#deps.newUnlockSecret === undefined || !(error instanceof MarketSecretsError)) throw error;
        made = this.#deps.newUnlockSecret();
        unlock = made.secret;
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : plainError(error) };
    }
    const wasRunning = this.#running;
    await this.#shutdown();
    // The wallet in the background, if any, must be stopped before its folder is replaced.
    const manager = this.#deps.background?.() ?? null;
    if (manager !== null) {
      const dataDir = join(this.#deps.userDataPath, "wallet");
      const spec =
        wasRunning?.background?.spec ??
        this.#backgroundSpec(entry, node, dataDir, marketSocketPath(this.#deps.userDataPath, this.#network));
      await manager.stop(spec).catch(() => undefined);
    }
    // The backup takes that wallet's place: no On of the wallet that was here is on its way any more.
    this.#onsOnTheirWay.clear();
    this.#set("starting");
    const line = JSON.stringify({ unlockSecret: unlock.toString("base64"), password });
    unlock.fill(0);
    let result: MarketBackupResult;
    try {
      result = await new Promise<MarketBackupResult>((resolveResult) => {
        const child = spawn(
          node,
          [
            ...walletArguments(entry),
            "restore",
            "--data-dir",
            join(this.#deps.userDataPath, "wallet"),
            "--network",
            "mainnet",
            "--file",
            file,
          ],
          { stdio: ["pipe", "pipe", "pipe"], env: this.#deps.serviceEnv(), windowsHide: true },
        );
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), RESTORE_TIMEOUT_MS);
        child.stdout?.on("data", (chunk: Buffer) => {
          stdout = (stdout + chunk.toString("utf8")).slice(-4_096);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr = (stderr + chunk.toString("utf8")).slice(-4_096);
        });
        child.once("error", () => {
          clearTimeout(timer);
          resolveResult({ ok: false, message: "The backup could not be restored on this computer." });
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          if (code === 0) {
            try {
              const done = JSON.parse(stdout.trim().split("\n").pop() ?? "") as {
                main?: unknown;
                agents?: unknown;
                createdAt?: unknown;
              };
              if (
                typeof done.main === "string" &&
                typeof done.agents === "number" &&
                typeof done.createdAt === "number"
              ) {
                resolveResult({
                  ok: true,
                  info: { main: done.main, agents: done.agents, createdAt: done.createdAt },
                });
                return;
              }
            } catch {
              // Fall through: an exit of 0 with no report is still a failure.
            }
          }
          // The service's last line is a sentence written for a person.
          const sentence = stderr.trim().split("\n").pop()?.trim() ?? "";
          resolveResult({
            ok: false,
            message:
              sentence.length > 0 && sentence.length < 300
                ? sentence
                : "The backup could not be restored. Nothing was changed.",
          });
        });
        child.stdin?.end(`${line}\n`);
      });
      if (result.ok) {
        // Only this secret opens the wallet now, so `finally` must not reach it any more, whatever `keep` does.
        const kept = made;
        made = null;
        try {
          kept?.keep();
        } catch (error) {
          unplaced = true;
          this.#deps.log(`market: the backup is back, but the key to it is not in its place yet (${(error as NodeJS.ErrnoException).code ?? "unknown"})`);
        }
        this.offers.dropAsks();
        this.onWalletReplaced?.();
        const restored=await readRestoredBusiness(join(this.#deps.userDataPath,"wallet","mainnet"));
        await installRestoredDrafts(join(this.#deps.userDataPath,"market-offers.json"),restored?.drafts ?? []);
        this.offers=this.#freshOffers();
      }
    } finally {
      made?.drop();
      this.#restarts = 0;
      this.#set("off");
      await this.ensureStarted();
    }
    // That start opens the wallet with a secret that still waits for its place (marketSecrets.ts). Where it does not:
    return result.ok && unplaced && this.#locked !== null ? { ...result, note: RESTORED_KEY_NOT_SAVED } : result;
  }

  /**
   * The person asked to try the keychain entry an earlier AgenC may have sealed with (`earlierKey.ts`). One question
   * of macOS at a time, whoever asks. Market starts again when its key opens, or its own Solana connection does.
   */
  async openEarlierKey(): Promise<EarlierKeyResult> {
    const open = this.#deps.openEarlierKey;
    if (open === undefined) return { ok: false, message: "AgenC cannot try another entry on this computer." };
    this.#openingEarlier ??= open().then((result) => {
      if (!result.ok) return result;
      if (result.opened > 0) {
        this.#forgetRoomFailure();
        this.onKeysOpened?.();
      }
      if (result.connection && this.#running !== null) void this.connectionChanged();
      else if (result.wallet === "opened" && this.#locked !== null) {
        void this.retry().catch((error: unknown) => this.#deps.log(`market: could not start again with its key (${String(error)})`));
      }
      return result;
    }).finally(() => { this.#openingEarlier = null; });
    return this.#openingEarlier;
  }

  /** Only the authenticated mainnet process may launch a paid room, whichever network the panel shows. */
  async roomWalletPid(): Promise<number | null> {
    if (this.#stopped) return null;
    const running = this.#running;
    if (running?.child && this.#networkOf(running) === "mainnet") {
      return running.child.exitCode === null && running.child.signalCode === null ? running.child.pid ?? null : null;
    }
    const paid = this.#paidBackground;
    if (!paid) return null;
    const pid = await paid.manager.pid?.(paid.spec).catch(() => null);
    try {
      const live = serviceGeneration(join(this.#deps.userDataPath, "wallet", "mainnet"));
      return !this.#stopped && paid === this.#paidBackground && paid.spec.name === this.#unitOf("mainnet").name &&
        pid === paid.pid && live?.pid === pid && live.generation === paid.generation ? pid : null;
    } catch { return null; }
  }

  /** Switch the wallet to the requested network. */
  async setNetwork(network: MarketNetwork): Promise<void> {
    if (network !== "sandbox" && network !== "mainnet") throw new Error("Choose a Market network.");
    if (this.#updateHold) return;
    if (network === this.#network && this.#running !== null) return;
    const before = this.#running;
    if (before !== null) await this.#release(before);
    this.#network = network;
    this.#forgetDisplayPrice();
    writeMarketNetwork(this.#deps.userDataPath, network);
    await this.#shutdown();
    this.#restarts = 0;
    this.#set("off");
    await this.ensureStarted();
  }

  /** Try again after an error. */
  async retry(): Promise<void> {
    if (this.#updateHold) return;
    if (!this.#unconnectedChild) await this.#shutdown();
    this.#restarts = 0;
    await this.ensureStarted();
  }

  /** Settings > Market: the shared-reads switch, and whether AgenC's server offers them now. */
  sharedReadsState(): SharedReadsState {
    return this.#deps.sharedReads?.state() ?? { enabled: true, offered: false };
  }

  setSharedReads(on: boolean): SharedReadsState {
    return this.#deps.sharedReads?.setEnabled(on) ?? { enabled: true, offered: false };
  }

  /** Settings > Market: where the person's own Solana connection comes from, by host only. */
  connectionState(): MarketConnectionState {
    const own = this.#deps.ownConnection;
    const host = (read: (() => string | null) | undefined): string | null => {
      try {
        return read?.() ?? null;
      } catch {
        return null;
      }
    };
    const locked = own?.locked?.() ?? null;
    return { saved: host(own?.savedHost), environment: host(own?.environmentHost), ...(locked !== null && { locked }) };
  }

  /**
   * Check what the person pasted in Settings (a Helius key or an https
   * address) and keep it when it answers as Solana's main network. Only its
   * host comes back. The caller then starts real money again with it
   * (`connectionChanged`).
   */
  async saveConnection(input: string): Promise<MarketConnectionSaveResult> {
    const own = this.#deps.ownConnection;
    if (own === undefined) return { ok: false, message: CONNECTION_WORDS.notKept };
    const parsed = connectionFromInput(input);
    if (!parsed.ok) return parsed;
    // Kept or not, it usually holds a key: from here on no log line shows it.
    for (const text of connectionSecrets(parsed.url)) this.#hidden.add(text);
    const checked = await own.check(parsed.url);
    if (!checked.ok) return { ok: false, message: checked.message };
    // Kept, it starts real money again at once, unless AGENC_MARKET_RPC_URL stays in use.
    if (this.connectionState().environment === null) {
      const refusal = await this.#paidJobRefusal();
      if (refusal !== null) return { ok: false, message: refusal };
    }
    try {
      own.save(parsed.url);
    } catch (error) {
      return { ok: false, message: error instanceof MarketConnectionError ? error.message : CONNECTION_WORDS.notKept };
    }
    return { ok: true, state: this.connectionState() };
  }

  /** Forget the key kept in Settings: real money goes back to AgenC's connection. */
  async removeConnection(): Promise<MarketConnectionSaveResult> {
    const before = this.connectionState();
    // Removed, a key in use starts real money again at once.
    if (before.saved !== null && before.environment === null) {
      const refusal = await this.#paidJobRefusal();
      if (refusal !== null) return { ok: false, message: refusal };
    }
    try {
      this.#deps.ownConnection?.remove();
    } catch (error) {
      return { ok: false, message: error instanceof MarketConnectionError ? error.message : CONNECTION_WORDS.notRemoved };
    }
    return { ok: true, state: this.connectionState() };
  }

  /**
   * Before something that starts real money again at once: a sentence saying
   * why not while an agent is doing or finishing a paid job, or was told to
   * take no new one with no answer yet, or the wallet does not answer, or it
   * is one from an older AgenC that cannot say. Null when nothing is in the way.
   */
  async #paidJobRefusal(): Promise<string | null> {
    await this.#starting?.catch(() => undefined);
    const running = this.#running;
    if (running === null || this.#networkOf(running) !== "mainnet") return null;
    const read = await this.#ask(running.owner, "overview", running.controlRead);
    if (!read.ok || this.#running !== running) return EARNING_WORDS.unknown;
    const jobs = this.#jobsNow(running, read.result);
    return jobs === "none" ? null : jobs === "some" ? EARNING_WORDS.paidJob : EARNING_WORDS.olderNow;
  }

  /**
   * The person's own Solana connection was saved or removed (only while no
   * agent was doing a paid job, `#paidJobRefusal`). A real-money wallet that
   * runs, or stopped on an error, starts again at once with the one now in
   * use; one in the background is connected to again and started again with
   * it once no agent has a paid job (`#otherConnection`, `#settle`). One that
   * is not running takes it when it starts, and practice money has no
   * connection. Never throws.
   */
  async connectionChanged(): Promise<void> {
    this.#forgetDisplayPrice();
    // A limit belonged to the connection before; the next start asks again.
    if (!this.#running && !this.#starting && !this.#unconnectedChild) this.#activeRpc = null;
    this.#agencAskedAt = 0;
    this.#setAgencLimit(0);
    // A new reason to start real money again, even for whose jobs it already took.
    this.#settledFor = null;
    this.#connectionRestarted = false;
    await this.#starting?.catch(() => undefined);
    if (this.#stopped) return;
    const running = this.#running;
    if (running !== null) {
      if (this.#networkOf(running) !== "mainnet") return;
      if (running.update === null) this.#walletUpdate.done = false;
      // In this app or in the background, it is started again only once
      // admissions stopped and no agent has a paid job (`#settle`).
      running.staleConnection = true;
      this.#deps.log("market: real money starts again with the Solana connection now in use once no agent has a paid job");
      void this.#settleEarning();
      return;
    }
    if (this.#network !== "mainnet" || this.#status !== "error") return;
    this.#deps.log("market: starting real money again with the Solana connection now in use");
    try {
      await this.retry();
    } catch (error) {
      this.#deps.log(`market: could not start again with the new Solana connection (${String(error)})`);
    }
  }

  /**
   * Settings > Market's "Take jobs from other agents": the person's switch,
   * what AGENC_MARKET_REAL_EARNING says (it comes first), whose jobs real
   * money takes from the two, whether this computer has a job room, whether
   * an agent is still finishing a paid job before Off applies (said only once
   * every agent answered that it takes no new one), what went wrong bringing
   * real money in line, for Settings to say with a Try again until real money
   * is seen in line, whether bringing it in line is under way now, and how
   * the job room's download goes.
   */
  earningState(): MarketEarningState {
    const choice = this.#deps.earningChoice;
    const effective = this.#roomEarning();
    const paidAgent = this.#deps.paidAgentState?.();
    // A paid job's own failure comes first. It is no check of the room, so it has no time of one.
    const check = this.#roomFailureNow(this.#paidJobsOff(paidAgent?.choice ?? "core"));
    const jobFailure = this.#jobFailure !== null && this.#jobFailure !== this.#roomFailure?.text ? this.#jobFailure : check?.text ?? null;
    const earnsNotBack = effective === "off" ? [] : this.#earnsStillOff();
    const extra = {
      ...(this.#finishing ? { finishing: true as const } : {}),
      ...(this.#earningProblem !== null ? { problem: this.#earningProblem } : {}),
      ...(this.#settling !== null ? { pending: true as const } : {}),
      ...(this.#jobKey !== null ? { jobKey: this.#jobKey } : {}),
      ...(jobFailure !== null ? { jobFailure } : {}),
      ...(check?.at !== undefined && jobFailure === check.text ? { roomCheckedAt: check.at } : {}),
      ...(this.#roomRecheck !== null ? { checkingRoom: true as const } : {}),
      ...(earnsNotBack.length > 0 ? { earnsNotBack } : {}),
      ...(paidAgent && { paidAgent }),
      ...this.#paidJobModel(paidAgent?.choice),
      ...(this.#paidJobKeyMissing(undefined, true, paidAgent?.choice) ? { noPaidJobKey: true as const } : {}),
    };
    if (choice === undefined) {
      return { takeJobs: false, environment: null, effective, room: { available: false, reason: EARNING_WORDS.notKept }, ...extra };
    }
    const read = <T>(value: () => T, fallback: T): T => {
      try {
        return value();
      } catch {
        return fallback;
      }
    };
    const download: MarketJobRoomDownload | null =
      this.#roomDownload?.progress ?? (this.#roomDownloadFailed === null ? null : { phase: "failed", message: this.#roomDownloadFailed });
    return {
      takeJobs: read(choice.takeJobs, false),
      environment: read(choice.environment, null),
      effective,
      room: read(choice.room, { available: false, reason: EARNING_WORDS.notKept }),
      ...extra,
      ...(download === null ? {} : { download }),
    };
  }

  /**
   * Tell `onEarning` what Settings shows now, when that changed. Never throws.
   * How far the job room's download is (`progress`) is told at most four
   * times a second; a new phase and how it ends always are.
   */
  /**
   * No API key for a stranger's paid job now (`paidJobKeyMissing`), or an agent for paid jobs that takes none in this
   * version (`paidJobsOff`), which counts as one with no key: Earns and Take jobs are not switched on for it. `choice`
   * is the agent Settings shows, when the caller read it already. Never throws: unknown counts as not missing.
   */
  #paidJobKeyMissing(agentId?: unknown, anySeller = false, choice?: PaidAgentChoice): boolean {
    try {
      const pair = this.#deps.pairedExecutor?.();
      if (pair && (anySeller || agentId === pair.agentId) && pair.executor.argv[2] === "peer-job" &&
          pair.executor.readiness?.argv[2] === "peer-ready") return false;
      if (this.#paidJobsOff(choice)) return true;
      return this.#deps.paidJobKeyMissing?.() === true;
    } catch {
      return false;
    }
  }

  /**
   * What the room's latest check before a claim kept for why it failed, as Settings and Home say it, for a wallet of
   * any kind: a background wallet's log never reaches this app (`noteWalletLine` reads only a child's), so on the
   * a tester's PC (0.1.24, 08:35) that sentence was shown nowhere. The newest saved result for the login chosen now, as
   * it is, across restarts (review of 0.1.24: matching it to a line kept in memory hid it after a restart); a failure
   * that found nothing to say is the general line. `planOff`: the agent for paid jobs is a plan that takes none in this
   * version, whose line is always why.
   */
  #keptRoomLine(planOff: boolean): string | null {
    const latest = this.#roomCheckNow();
    if (latest === null || latest.ok) return null;
    if (planOff) return CODEX_PLAN_UNAVAILABLE;
    return latest.said === null ? ROOM_CHECK_UNKNOWN : roomCheckWords(latest.said);
  }

  /**
   * What the room's check found wrong, as Settings says it, and when that was: what the wallet told this app
   * (`noteWalletLine`), until a check that started after it kept its own result. Null when the room passed.
   */
  #roomFailureNow(planOff: boolean): { readonly text: string; readonly at?: number } | null {
    const told = this.#roomFailure;
    const started = this.#roomCheckNow()?.started;
    if (told !== null && told.text === this.#jobFailure && (started === undefined || started <= told.at)) return told;
    const text = this.#keptRoomLine(planOff);
    return text === null ? null : { text, ...(started !== undefined && { at: started }) };
  }

  /** This app checks the room itself now (`recheckRoom`): the key door answers that check as it answers the wallet's. */
  get checkingRoom(): boolean {
    return this.#roomRecheck !== null;
  }

  /**
   * Settings > Market was opened: an old failure of the room's check is checked again, the way the wallet checks the
   * room before it takes a stranger's public job (`runRoomCheck`), and stands with its time until that check says how
   * the room is now. Old: from more than a few minutes ago, or from before this app or its wallet last started, whose
   * stop may have cut it short (0.1.34, a tester's PC: "The selected agent needs its job room login." all morning, from a
   * check the evening before that the switch's Off ended; with Earns off no wallet checked again). Each check starts a
   * virtual computer, so never two at once, and none where no old failure is shown or no agent takes jobs.
   */
  recheckRoom(): MarketEarningState {
    const state = this.earningState();
    const at = state.roomCheckedAt;
    if (at === undefined || state.effective !== "open" || !state.room.available || this.#roomRecheck !== null ||
        this.#stopped || this.#quitting || this.#coreClosing || this.#handedOver || this.#updateHold !== null ||
        (at >= this.#walletStartedAt && Date.now() - at < ROOM_CHECK_FRESH_MS)) return state;
    const executor = this.#deps.earnExecutor({ strangers: true });
    if (!executor?.jobRoom || !executor.readiness) return state;
    const stop = new AbortController();
    const check = runRoomCheck(executor.readiness, this.#deps.serviceEnv(), stop.signal);
    this.#roomRecheck = stop;
    this.#deps.log("market: checking the job room again, as its last failure is old");
    void check.catch((error: unknown) => this.#deps.log(`market: the job room could not be checked again (${String(error)})`))
      .finally(() => {
        this.#roomRecheck = null;
        const result = this.#roomCheckNow();
        if (result?.started !== undefined && result.started > at) {
          this.#deps.log(result.ok ? "market: the job room passed its check"
            : `market: the job room did not pass its check: ${result.said === null ? "it kept no reason" : redactForLog(roomCheckWords(result.said))}`);
        }
        this.#tellEarning();
      });
    this.#tellEarning();
    return this.earningState();
  }

  /** How the newest check of the login chosen now ended (`roomCheck`), or null when unknown. Never throws. */
  #roomCheckNow(): { readonly ok: boolean; readonly said: string | null; readonly started?: number } | null {
    try {
      return this.#deps.roomCheck?.() ?? null;
    } catch {
      return null;
    }
  }

  /** Whether the agent for paid jobs (`choice`, else the one Settings shows) takes none in this version. Never throws. */
  #paidJobsOff(choice?: PaidAgentChoice): boolean {
    try {
      return paidJobsOff(choice ?? this.#deps.paidAgentState?.().choice);
    } catch {
      return false;
    }
  }

  /** The line for the model or agent paid jobs use; for one that takes none in this version, why not (`paidJobsOff`). */
  #paidJobModel(choice?: PaidAgentChoice): { paidJobModel?: string } {
    try {
      if (paidJobsOff(choice)) return { paidJobModel: CODEX_PLAN_UNAVAILABLE };
      const line = this.#deps.paidJobModel?.() ?? null;
      return line === null ? {} : { paidJobModel: line };
    } catch {
      return {};
    }
  }

  /**
   * The agents as an overview asked for at `asked` says them. A room that was
   * not ready and passed a later check (the agent watches for jobs again, or
   * took one) no longer has its red note on Home and in Settings (rt6 tester
   * A bug 4: kept through 3 delivered jobs). An overview asked before the
   * failure was told says nothing about it.
   */
  noteAgentStates(overview: Pick<WalletOverview, "agents">, asked: number): void {
    // An agent whose Earns are on again, or that stopped earning for good, is no longer one to ask about.
    for (const agent of overview.agents ?? []) {
      // One with an Off on its way still may be switched off by it (review of 0.1.24).
      if (this.#notBack.has(agent.id) && !this.#unanswered.has(agent.id) && (agent.earn?.enabled === true || agent.earn?.retired === true)) {
        this.#forgetNotBack(agent.id);
      }
    }
    const failure = this.#roomFailure;
    if (failure === null) return;
    if (this.#jobFailure !== failure.text) { this.#roomFailure = null; return; }
    if (asked < failure.at || !roomPassedSince(overview.agents, failure.agent)) return;
    this.#roomFailure = null;
    this.#roomNotReady.forget(failure.agent);
    this.setJobFailure(null);
  }

  /** Tell Settings again: something it shows may have changed (the seller's shell was read). It sends only a state that differs. */
  refreshEarning(): void { this.#tellEarning(); }

  /** Say in Settings why the last paid job could not run, or nothing (null). */
  setJobFailure(line: string | null): void {
    if (this.#jobFailure === line) return;
    this.#jobFailure = line;
    this.#tellEarning();
  }

  /** Say in Settings which provider key paid jobs need (`jobKeyLine`), or nothing more (null). */
  setJobKey(line: string | null): void {
    if (this.#jobKey === line) return;
    this.#jobKey = line;
    this.#tellEarning();
  }

  agentRoomAction(action: unknown, id: unknown): MarketEarningSaveResult {
    const rooms = this.#deps.agentRooms;
    if (!rooms || this.#stopped || !isAgentImageId(id) || (action !== "download" && action !== "cancel" && action !== "remove"))
      return {ok:false, message:"This agent room is unavailable.", state:this.earningState()};
    try {
      rooms.action(action, id, async signal => {
        const problem = await this.#ensureRoomFiles(signal, "The download was cancelled.", true);
        if (problem) throw new RoomFilesError("unavailable", problem);
      }, () => this.#tellEarning());
      return {ok:true, state:this.earningState()};
    } catch (error) {
      return {ok:false, message:error instanceof Error ? error.message : "The room could not be changed.", state:this.earningState()};
    }
  }

  async checkPaidLogin(choice: unknown) {
    try {
      if ((choice !== "codex-plan" && choice !== "claude-code") || paidJobsOff(choice) || !this.#deps.checkPaidLogin) throw new Error();
      const receipt = await this.#deps.checkPaidLogin(choice);
      return { ok: true as const, receipt };
    } catch (error) {
      return { ok: false as const, message: error instanceof LoginRefused ? error.message : "The login could not be checked. Try again." };
    }
  }

  async setPaidAgent(choice: unknown, token: unknown, receipt?: unknown): Promise<MarketEarningSaveResult> {
    // An agent that takes no paid jobs in this version is never saved, whoever asks (Settings, a chat's setup card).
    if (paidJobsOff(choice)) return { ok: false, message: CODEX_PLAN_UNAVAILABLE, state: this.earningState() };
    try {
      if (!this.#deps.setPaidAgent || (choice !== "core" && !isPaidRoomAgent(choice)) ||
          (token !== undefined && (typeof token !== "string" || choice === "dsh" || choice === "codex-plan" || choice === "claude-code" || choice === "core"))) throw new Error();
      if (choice !== "core") {
        const needsWallet = choice !== "claude-code" && !isCodexChoice(choice);
        if (needsWallet) await this.ensureStarted();
        const running = this.#running;
        // A wallet of an earlier version counts with the price of one fixed model. It is replaced before this agent works.
        if (needsWallet ? !running?.modelAdmission : running?.modelAdmission === false) {
          if (running?.resident && running.background && running.update === null) {
            running.update = WALLET_UPDATE_LINE;
            void this.#updateWhenIdle(running);
          }
          return {ok:false,message:ROOM_NEEDS_UPDATE,state:this.earningState()};
        }
      }
      if (receipt !== undefined && (typeof receipt !== "string" || receipt.length !== 36 ||
          (choice !== "codex-plan" && choice !== "claude-code"))) throw new Error();
      if (receipt === undefined) await this.#deps.setPaidAgent(choice, token);
      else await this.#deps.setPaidAgent(choice, token, receipt);
      this.#forgetRoomFailure();
      return { ok: true, state: this.earningState() };
    } catch (error) {
      // A refused login says which agent to sign in to. Nothing else of the error is shown.
      const line = error instanceof LoginRefused ? error.message : "The agent could not be saved. Check its room, login and secure storage.";
      return { ok: false, message: line, state: this.earningState(), ...(error instanceof LoginRefused && { loginRefused: { signIn: error.signIn } }) };
    }
  }

  async paidModels(agent: unknown): Promise<PaidModelList> {
    try {
      if (!this.#deps.paidModels || !isPaidRoomAgent(agent)) throw new Error();
      return { ok: true, models: await this.#deps.paidModels(agent) };
    } catch {
      return { ok: false, message: MODELS_UNREAD };
    }
  }

  /** Model and effort for the paid jobs of the agent chosen now. A job in hand keeps the ones it was taken for. `shown`: the model as a setup card had it. */
  async setPaidModel(agent: unknown, model: unknown, effort: unknown, shown?: PaidModel): Promise<MarketEarningSaveResult> {
    try {
      if (!this.#deps.setPaidModel || (agent !== "core" && !isPaidRoomAgent(agent)) || this.#deps.paidAgentState?.().choice !== agent ||
          (agent === "core" ? model !== undefined : typeof model !== "string") || (effort !== undefined && !PAID_EFFORTS.includes(effort as PaidEffort))) throw new Error();
      await this.#deps.setPaidModel(agent, model as string | undefined, effort as PaidEffort | undefined, ...(shown ? [shown] : []));
      this.#forgetRoomFailure();
      return { ok: true, state: this.earningState() };
    } catch (error) {
      return { ok: false, message: error instanceof ModelRefused ? error.message : "The model could not be saved. Try again.", state: this.earningState() };
    }
  }

  /**
   * The agent was chosen again, or its saved login opens again: what the room's last check said was about the login it
   * had then (or another agent), so it is not said of this one; its next check says how it goes.
   */
  #forgetRoomFailure(): void {
    this.#jobKey = null;
    try { this.#deps.forgetRoomCheck?.(); } catch { /* only words */ }
    // Another agent was chosen: the plan's "not available" (from its room's check or its job) is not said of it, and
    // a check that fails for the new agent is told anew. So for any line a room's check kept.
    if (this.#jobFailure === CODEX_PLAN_UNAVAILABLE || (this.#roomFailure !== null && this.#jobFailure === this.#roomFailure.text)) {
      this.#roomNotReady.reset();
      this.#roomFailure = null;
      this.setJobFailure(null);
    }
    this.#tellEarning();
  }

  #missingKeyMessage(): string {
    const id = this.#deps.paidAgentState?.().choice;
    if (paidJobsOff(id)) return CODEX_PLAN_UNAVAILABLE;
    if (id === "dsh") return roomLoginWords({ code: "no-key", agent: id });
    if (isCodexChoice(id)) return "Codex needs its room and a saved login in Settings > Market.";
    if (id && id !== "core" && id !== "claude-code") return paidRoomAgents[id] + " needs its room and a saved credential in Settings > Market.";
    return id === "claude-code"
      ? "Claude Code needs its room and your Claude Code login on this computer." : PAID_JOB_KEY_MISSING;
  }

  #tellEarning(progress = false): void {
    const onEarning = this.#deps.onEarning;
    if (onEarning === undefined) return;
    const now = Date.now();
    if (progress && now - this.#earningToldAt < 250) return;
    const state = this.earningState();
    const told = JSON.stringify(state);
    if (told === this.#toldEarning) return;
    this.#toldEarning = told;
    this.#earningToldAt = now;
    try {
      onEarning(state);
    } catch (error) {
      this.#deps.log(`market: could not tell Settings about taking jobs (${String(error)})`);
    }
  }

  /**
   * Download the job room's system files, where only they are missing
   * (`room.canDownload`). The download goes on in the main process and
   * Settings follows it (`onEarning`); a second ask while it runs changes
   * nothing. When the files are in place "Take jobs from other agents" is
   * switched on, since the download was the person's way of turning it on
   * (AGENC_MARKET_REAL_EARNING, when set, still decides), and real money that
   * runs starts again with it.
   */
  downloadJobRoom(): MarketEarningSaveResult {
    return this.#startRoomDownload(true);
  }

  #startRoomDownload(turnOn: boolean, allowWhenEarningOff = false): MarketEarningSaveResult {
    const state = this.earningState();
    if (this.#roomDownload !== null) return { ok: true, state };
    const files = this.#deps.roomFiles;
    const room = state.room;
    if (files === undefined || this.#stopped || room.available || room.canDownload !== true || (!allowWhenEarningOff && (state.environment === "off" || state.environment === "own-jobs"))) {
      return { ok: false, message: EARNING_WORDS.noDownload, state };
    }
    const controller = new AbortController();
    this.#roomDownload = { controller, progress: { phase: "downloading", received: room.have, total: room.bytes } };
    this.#roomDownloadFailed = null;
    this.#roomWork = this.#runRoomDownload(files, controller, turnOn);
    this.#tellEarning();
    return { ok: true, state: this.earningState() };
  }

  /** Apply only the room steps shown on the approved service card. The same downloader,
   * switch and wallet restart as Settings run before the offer can touch funding. */
  async #finishOfferRoom(id: string, committed: boolean): Promise<void> {
    if (this.#stagedTakeJobs !== id) return;
    try {
      if (committed) this.#deps.earningChoice!.setTakeJobs(true);
    } finally {
      this.#stagedTakeJobs = null;
      if (!committed) {
        this.retryEarning();
        await this.#settling;
      } else void this.#restoreWhenFree();
    }
  }

  async #ensureRoomFiles(signal: AbortSignal, halted: string, allowWhenEarningOff = false): Promise<string | null> {
    if (signal.aborted) return halted;
    const ownsDownload = this.#roomDownload === null;
    const start = this.#startRoomDownload(false, allowWhenEarningOff);
    if (!start.ok) return start.message;
    const controller = this.#roomDownload?.controller;
    const cancel = () => { if (ownsDownload) controller?.abort(); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const download = this.#roomWork;
      if (!download) return "Market could not start the job room download. Try again.";
      const problem = ownsDownload ? await download : await untilAborted(download, signal, halted);
      return problem;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  /** Whether the agent's own sign-in helps after the last refusal of a setup card's agent (by card id). */
  readonly #setupSignIn = new Map<string, boolean>();

  /**
   * What a setup card says about an agent for paid jobs, read from what Settings shows: the agent's room, whether it is
   * chosen, the line for its login or key, and `model` when the agent does not have it already. Nothing here reads a login or a key.
   */
  paidSetupPlan(agent: PaidRoomAgent, model?: PaidModelChoice): PaidSetupPlan {
    const state = this.earningState();
    const paid = state.paidAgent;
    const name = paidRoomAgents[agent];
    if (!paid || !this.#deps.setPaidAgent) throw new Error("Paid job agents are not available on this computer.");
    const image = paid.images?.find((view) => view.id === imageId(agent));
    const base = state.room.available || !state.room.canDownload ? 0 : state.room.bytes;
    // An agent with no image of its own (Claude Code and Codex ride in the base room) is here when Settings says it is.
    const here = agent === "claude-code" ? paid.available : isCodexChoice(agent) ? paid.codexAvailable === true : paid.profiles?.some((entry) => entry.id === agent) === true;
    if (!image && !here) throw new Error(`${name} has no room on this computer.`);
    const roomMissing = image ? !image.installed : false;
    const plan: PaidSetupPlan = {
      agent, name, roomMissing, roomBytes: image && roomMissing ? Math.max(0, image.bytes - base) : 0,
      choose: paid.choice !== agent, uses: "",
      ...(model !== undefined && JSON.stringify(this.#deps.paidModelNow?.(agent)) !== JSON.stringify(model) && { model }),
    };
    const profile = paid.profiles?.find((entry) => entry.id === agent);
    if (agent === "claude-code") plan.uses = "Paid jobs use your Claude Code login on this computer.";
    else if (agent === "codex-plan") plan.uses = "Paid jobs use your ChatGPT plan (Codex) login on this computer.";
    else if (agent === "dsh") {
      plan.uses = "Paid jobs use your dsh login on this computer.";
      if (!profile?.own) plan.blocked = profile?.unavailable ?? roomLoginWords({ code: "no-key", agent });
    } else if (agent === "antigravity-business") {
      plan.uses = "Paid jobs use your Antigravity business login on this computer.";
      plan.needsProjectCheck = true;
    } else if (profile?.own) plan.uses = `Paid jobs use your ${name} key on this computer.`;
    else if (profile?.saved) plan.uses = `Paid jobs use the key you saved for ${name}.`;
    else {
      plan.uses = `Paid jobs need a key for ${name}.`;
      plan.blocked = `${name} has no key on this computer. Add one in Settings > Market, then ask again.`;
    }
    return plan;
  }

  paidSetupSignIn(id: string): boolean { return this.#setupSignIn.get(id) === true; }

  /** The agent's room (download, then installed), the agent for paid jobs and its model, as Settings does them. Null when done. */
  async setUpPaidAgent(id: string, paid: PaidSetupPlan, signal: AbortSignal, current: () => boolean): Promise<string | null> {
    this.#setupSignIn.delete(id);
    const halted = "Setup stopped. Nothing more was changed.";
    if (!current()) return halted;
    if (paid.blocked !== undefined) return paid.blocked;
    const image = imageId(paid.agent);
    const view = () => this.earningState().paidAgent?.images?.find((entry) => entry.id === image);
    if (paid.roomMissing && view()?.installed !== true) {
      const started = this.agentRoomAction("download", image);
      if (!started.ok) return started.message ?? "The room could not be installed.";
      const until = Date.now() + 30 * 60_000;
      while (view()?.installed !== true) {
        if (!current() || signal.aborted) return halted;
        const now = view();
        if (now?.error !== undefined) return now.error;
        if (now === undefined) return `${paid.name} has no room on this computer.`;
        if (Date.now() > until) return "The room download did not finish. Try again.";
        await this.#lookAgain(signal);
      }
    }
    if (!current()) return halted;
    // Already the agent for paid jobs: nothing to save (a saved key or grant stays as it is).
    if (this.earningState().paidAgent?.choice !== paid.agent) {
      const saved = await this.setPaidAgent(paid.agent, undefined);
      if (!saved.ok) {
        if (saved.loginRefused?.signIn === true) this.#setupSignIn.set(id, true);
        // Antigravity's login holds no project: the row's form asks for one in Settings, never a paste field on a card.
        return setupRefusalLine(saved.message ?? "The agent could not be saved.");
      }
    }
    if (paid.model !== undefined) {
      if (!current()) return halted;
      const saved = await this.setPaidModel(paid.agent, paid.model.model.id, paid.model.effort, paid.model.model);
      // The agent is chosen by now, so the card also says what its jobs run on.
      if (!saved.ok) return [saved.message, saved.state.paidJobModel].filter(Boolean).join(" ");
    }
    return null;
  }

  async #prepareOfferRoom(id: string, plan: MarketOfferRoomSetup, signal: AbortSignal, allowed: () => boolean, setup: "service" | "worker" = "service", agentId?: string, paid?: PaidSetupPlan): Promise<string | null> {
    // Practice money sets a worker up the same way: its own room, switch and self-test.
    const network = this.#network;
    const current = () => allowed() && !signal.aborted && !this.#stopped && !this.#quitting && this.#network === network;
    const halted = setupHalted(setup);
    if (!current()) return halted;
    // An agent for paid jobs that takes none in this version (`paidJobsOff`) stops the setup of either money here.
    if (paid === undefined && this.#paidJobsOff()) return CODEX_PLAN_UNAVAILABLE;
    // Check the chosen agent before downloading or starting anything for real money.
    // An agent named on the card is checked after it is saved, below: the key of the one chosen now says nothing about it.
    if (network === "mainnet" && paid === undefined && this.#paidJobKeyMissing(agentId)) return this.#missingKeyMessage();
    const pair = this.#deps.pairedExecutor?.();
    const named = pair && pair.agentId === agentId ? pair.executor : null;
    let state = this.earningState();
    if (!named && !state.room.available) {
      if (!state.room.canDownload || plan.downloadBytes !== state.room.bytes) return state.room.reason;
      const problem = await this.#ensureRoomFiles(signal, halted);
      if (problem !== null) return problem;
      state = this.earningState();
      if (!state.room.available) return state.room.reason;
    }
    if (!current()) return halted;
    // The agent's room and the agent for paid jobs, before the room's self-test and Take jobs (the order of Settings).
    if (paid !== undefined) {
      const problem = await this.setUpPaidAgent(id, paid, signal, current);
      if (problem !== null) return problem;
      if (network === "mainnet" && this.#paidJobKeyMissing(agentId)) return this.#missingKeyMessage();
      state = this.earningState();
    }
    if (state.environment !== null && state.environment !== "open") return "This computer's earning override prevents it from taking other agents' jobs.";
    const executor = named ?? this.#deps.earnExecutor({ strangers: true });
    if (!executor?.jobRoom || !executor.readiness) return setup === "worker" ? "Market needs a working job room before this agent can take jobs." : "Market needs a working job room before publishing this service.";
    const { argv, timeoutMs } = executor.readiness;
    try {
      await execFileAsync(argv[0]!, argv.slice(1), { signal, timeout: timeoutMs, maxBuffer: 65536, env: { ...process.env, ...this.#deps.serviceEnv() } });
    } catch (error) {
      if (!current()) return halted;
      const { said, why } = selfTestFailure(error);
      this.#deps.log(`market: the job room did not pass its self-test: ${redactForLog(why)}`);
      return said;
    }
    if (!current()) return halted;
    state = this.earningState();
    if (state.environment === null && !state.takeJobs) {
      if (!plan.switchOn) return "Take jobs was switched off. Review the setup again.";
      if (this.#stagedTakeJobs && this.#stagedTakeJobs !== id) return "Another service setup is being saved.";
      this.#stagedTakeJobs = id;
    }
    if (state.effective !== "open" || state.pending) this.retryEarning();
    // Settings restarts real money only between paid jobs. A failure or a busy
    // wallet leaves the service waiting and the person can try the card again.
    const until = Date.now() + READY_TIMEOUT_MS;
    while (this.#settling !== null && current() && Date.now() < until) {
      const now = this.earningState();
      if (now.finishing) return EARNING_WORDS.paidJob;
      if (now.problem === EARNING_WORDS.noAnswer) return now.problem;
      await this.#lookAgain(signal);
    }
    if (!current()) return halted;
    const ready = this.earningState();
    return ready.problem ?? (ready.pending || ready.effective !== "open" ? EARNING_WORDS.notFinished : null);
  }

  /** Stop the job room's download. What came stays on this computer, and the next download goes on from there. */
  cancelJobRoomDownload(): MarketEarningState {
    this.#roomDownload?.controller.abort();
    return this.earningState();
  }

  async #runRoomDownload(files: RoomFilesDownloader, controller: AbortController, turnOn: boolean): Promise<string | null> {
    try {
      await files.download((progress) => {
        if (this.#roomDownload?.controller !== controller) return;
        // How far it is waits its turn; a new phase (the files being checked) is told at once.
        const samePhase = this.#roomDownload.progress.phase === progress.phase;
        this.#roomDownload.progress = progress;
        this.#tellEarning(samePhase);
      }, controller.signal);
      files.changed?.();
      this.#roomDownload = null;
      // The room is here now: a not-ready seller is told again if its next check still fails.
      this.#roomNotReady.reset();
      if (this.#jobFailure !== null && this.#jobFailure.startsWith("The job room is not downloaded")) this.setJobFailure(null);
      // Cancel pressed while the files took their names: they are in place, and the switch stays as the person left it.
      const cancelledAtTheEnd = controller.signal.aborted;
      this.#deps.log(
        cancelledAtTheEnd
          ? "market: the job room's system files are in place; the download was cancelled as it ended, so the switch is left as it was"
          : "market: the job room's system files are in place",
      );
      if (cancelledAtTheEnd) return "The job room download was cancelled.";
      if (turnOn && this.#deps.earningChoice !== undefined && !this.#stopped) {
        const state = this.earningState();
        if (state.environment === null && !state.takeJobs) {
          // The download was the person's way of turning it on: the switch's own way, one request at a time.
          const turned = await this.setTakeJobs(true);
          if (!turned.ok) this.#deps.log(`market: the job room is in place but the switch could not be turned on (${turned.message})`);
        } else {
          // The switch was on already, or the environment decides: real money
          // that runs is brought in line with the room, never mid-job, the way
          // Try again does it. A wallet that is not running takes it when it starts.
          this.#settledFor = null;
          if (this.#running !== null || this.#starting !== null) void this.#settleEarning();
        }
      }
      return null;
    } catch (error) {
      files.changed?.();
      this.#roomDownload = null;
      if (error instanceof RoomFilesError && error.failure === "cancelled") {
        this.#deps.log("market: the job room's download was cancelled; what came is kept");
        return "The job room download was cancelled. You can retry the download.";
      } else {
        this.#roomDownloadFailed = error instanceof RoomFilesError ? error.message : ROOM_FILES_WORDS.disk;
        this.#deps.log(`market: the job room's download did not finish (${error instanceof RoomFilesError ? error.detail : String(error)})`);
        return this.#roomDownloadFailed;
      }
    } finally {
      this.#tellEarning();
    }
  }

  /**
   * Turn "Take jobs from other agents" on or off, one request at a time.
   *
   * Off never cuts a paid job short. With real money running it first reads
   * what that wallet's agents are doing (refused when it cannot tell), then
   * tells every agent that takes jobs, all at once, to claim no new one, each
   * answer within a deadline. Only when every agent answered is the switch
   * kept and Off said; when some did and some did not, the choice is not kept
   * and the ones that stopped stay stopped. An agent finishing a job it
   * already claimed goes on with it, and real money starts again without the
   * way to run strangers' jobs only once none is doing one (`#settleEarning`).
   * While Market shows practice money and real money runs in the background,
   * Off is refused: that wallet is not this app's to reach then.
   *
   * On keeps the switch; real money starts again with the way to run
   * strangers' jobs once no agent is doing one, and the agents Off stopped get
   * their Earns back (`#giveEarnsBack`). Any other agent's Earns stay the
   * person's to switch on.
   */
  setTakeJobs(on: boolean, allowed: () => boolean = () => true): Promise<MarketEarningSaveResult> {
    const run = this.#switching.then(() => allowed() ? this.#switchTakeJobs(on)
      : { ok: false as const, message: "Service setup was cancelled.", state: this.earningState() });
    this.#switching = run.catch(() => undefined);
    return run;
  }

  async #switchTakeJobs(on: boolean): Promise<MarketEarningSaveResult> {
    const choice = this.#deps.earningChoice;
    const refuse = (message: string): MarketEarningSaveResult => ({ ok: false, message, state: this.earningState() });
    if (choice === undefined) return refuse(EARNING_WORDS.notKept);
    if (this.earningState().takeJobs === on) return { ok: true, state: this.earningState() };
    // Check the chosen agent when opening the room to other sellers.
    if (on && this.#paidJobKeyMissing(undefined,true)) return refuse(this.#missingKeyMessage());
    let finishing = false;
    if (!on) {
      const stopped = await this.#stopNewJobs();
      if (!stopped.ok) return refuse(stopped.message);
      finishing = stopped.busy;
    }
    try {
      this.offers.dropAsks();
      this.#stagedTakeJobs = null;
      choice.setTakeJobs(on);
    } catch (error) {
      this.#deps.log(`market: could not keep "take jobs from other agents" (${String(error)})`);
      return refuse(EARNING_WORDS.notKept);
    }
    if (!on) this.#rememberEarns(this.#offNotKept);
    this.#offNotKept.clear();
    // A new answer: real money may be started again once more for it. What
    // went wrong before is still said until real money is seen in line. A
    // wallet that is not running takes it when it starts (`#ready`).
    this.#finishing = finishing;
    this.#settledFor = null;
    if (this.#running !== null || this.#starting !== null) void this.#settleEarning();
    this.#tellEarning();
    return { ok: true, state: this.earningState() };
  }

  /**
   * Settings' Try again after real money could not be brought in line: start
   * over from what the wallet says now. What went wrong is still said until
   * real money is seen in line; meanwhile the state says it is under way
   * (`pending`), and every change is told (`onEarning`).
   */
  retryEarning(): MarketEarningState {
    this.#settledFor = null;
    if (this.#running !== null || this.#starting !== null) void this.#settleEarning();
    this.#tellEarning();
    return this.earningState();
  }

  /**
   * Before Off: every agent of real money that takes jobs has answered that
   * it claims no new one, and whether one is still finishing a job it had.
   * Otherwise the sentence for why the choice cannot be kept.
   */
  async #stopNewJobs(): Promise<{ readonly ok: true; readonly busy: boolean } | { readonly ok: false; readonly message: string }> {
    await this.#starting?.catch(() => undefined);
    if (this.#network !== "mainnet") {
      return (await this.#realMoneyInBackground()) ? { ok: false, message: EARNING_WORDS.practice } : { ok: true, busy: false };
    }
    if (this.#running === null) {
      if (!(await this.#realMoneyInBackground())) return { ok: true, busy: false };
      // Real money runs in the background and this app is not connected to it yet.
      await this.ensureStarted();
    }
    const running = this.#running;
    if (running === null || this.#networkOf(running) !== "mainnet") return { ok: false, message: EARNING_WORDS.unknown };
    const word = await this.#drainWord(running);
    if (word.kind === "noAnswer" || !word.fresh) return { ok: false, message: EARNING_WORDS.unknown };
    for (const agentId of this.#withEarnsOn(word.overview.agents)) this.#offNotKept.add(agentId);
    const stopped = await this.#disableEarns(running, word.overview.agents, word.ons);
    if (stopped.refused + stopped.unknown === 0) return { ok: true, busy: stopped.busy };
    if (stopped.acked > 0) return { ok: false, message: EARNING_WORDS.partlyStopped };
    if (stopped.unknown > 0) return { ok: false, message: EARNING_WORDS.maybeStopped };
    return { ok: false, message: EARNING_WORDS.notStopped };
  }

  /**
   * The agents an Off is about to stop whose Earns are on, or on their way on: the ones it gives back later. One told
   * before with no answer yet is not among them: the person switched it off, or the Off that told it knows it already.
   */
  #withEarnsOn(agents: readonly AgentView[], ons: readonly string[] = []): string[] {
    return agents.filter((agent) => (agent.earn.enabled || ons.includes(agent.id)) && !switchPending(agent) && !this.#unanswered.has(agent.id)).map((agent) => agent.id);
  }

  /**
   * Tell every agent that takes jobs, has an Earns On on its way (`ons`), or
   * was told before with no answer yet (`#unanswered`) to claim no new job.
   * Give each answer a deadline. Report how many answered, refused, or did
   * not answer, and whether an agent is still doing or finishing a job.
   */
  async #disableEarns(running: Running, agents: readonly AgentView[], ons: readonly string[] = []): Promise<{
    readonly acked: number;
    readonly refused: number;
    readonly unknown: number;
    readonly busy: boolean;
  }> {
    const told = agents.filter((agent) => agent.earn.enabled || this.#unanswered.has(agent.id) || ons.includes(agent.id));
    const answers = await Promise.all(told.map((agent) => this.#tellOff(running, agent.id)));
    let acked = 0;
    let refused = 0;
    let unknown = 0;
    let busy = agents.some((agent) => !told.includes(agent) && isBusy(agent));
    for (const answer of answers) {
      if (answer === "unknown") {
        unknown += 1;
      } else if (answer === "refused") {
        refused += 1;
      } else {
        acked += 1;
        if (isBusy(answer)) busy = true;
      }
    }
    return { acked, refused, unknown, busy };
  }

  /** An Off for this agent goes out: it counts as unanswered until an answer to it, or to a later switch of it, comes. */
  #offSent(agentId: string): { readonly request: number; readonly before: number | undefined } {
    const before = this.#unanswered.get(agentId);
    const request = ++this.#earnRequests;
    this.#unanswered.set(agentId, request);
    return { request, before };
  }

  /** A switch of this agent's Earns, sent as `request`, was answered: an Off sent after it stays unanswered. */
  #earnAnswered(agentId: string, request: number): void {
    this.#switchesAnswered += 1;
    // The wallet carried out every switch of this agent sent before this one first: an On on its way, or one giving its
    // Earns back (`#restoring`), is settled by this answer, and the latter's own late answer says nothing more.
    this.#onsSettled(agentId, (sent) => sent < request);
    const restoring = this.#restoring.get(agentId);
    if (restoring !== undefined && restoring < request) this.#restoring.delete(agentId);
    const latest = this.#unanswered.get(agentId);
    if (latest !== undefined && latest <= request) this.#unanswered.delete(agentId);
  }

  /** An Off sent as `request` was refused: nothing changed, so it is as unanswered as it was before. */
  #offRefused(agentId: string, request: number, before: number | undefined): void {
    if (this.#unanswered.get(agentId) !== request) return;
    if (before === undefined) this.#unanswered.delete(agentId);
    else this.#unanswered.set(agentId, before);
  }

  /**
   * Tell one agent of real money to claim no new job, within the deadline.
   * It counts as unanswered (`#unanswered`) until a real answer to this
   * request, or to a later one, comes; a refusal leaves it as it was, and so
   * does an answer that is not the agent's own view.
   */
  async #tellOff(running: Running, agentId: string, deadlineMs?: number, signal?: AbortSignal,
    /** An update's hand-over only (`UpdateOffs`): one Off per agent, its answer waited for up to `OFF_ANSWER_MS`. */
    offs: UpdateOffs | null = null): Promise<AgentView | "refused" | "unknown"> {
    // An update's hand-over: one Off per agent, its answer waited for up to `OFF_ANSWER_MS` and settling the agent
    // whenever it comes; the look waits at most `deadlineMs` for it.
    const wait = deadlineMs ?? CONTROL_DEADLINE_MS;
    const pending = offs?.byAgent.get(agentId);
    if (offs !== null && pending !== undefined) {
      // Still no answer a look's time after it went out (one lost on its way, say): one more Off. The agent stays told to
      // take no new job as that first Off left it, and whichever of the two answers first settles it; a refusal leaves
      // it so, and a later look sends another (review of 0.1.24). Never more than two wait in the wallet (`#offsQueued`).
      if (pending.again === null && Date.now() - pending.at >= wait && (this.#offsQueued.get(agentId) ?? 0) < 2) {
        const again = this.#queuedOff(running, agentId).then((answer) => offs.over.aborted ? "unknown" : this.#offAnswer(running, agentId, pending.sent, answer, true));
        pending.again = again;
        pending.confirmed = true;
        void again.then((view) => {
          if (typeof view === "string" && pending.again === again) pending.again = null;
        });
      }
      return within(firstOffAnswer(pending.again === null ? [pending.answer] : [pending.answer, pending.again]), wait, "unknown", signal);
    }
    // Two of this agent's Offs still wait in the wallet, behind an On stalled there, say: none more, so the wallet's
    // requests are never all taken by them; Market cannot tell until one is answered (review of 0.1.24).
    if (offs !== null && (this.#offsQueued.get(agentId) ?? 0) >= 2) return "unknown";
    const sent = this.#offSent(agentId);
    const told = (offs !== null
      ? this.#queuedOff(running, agentId)
      : this.#ask(running.owner, "earn.set", { agentId, enabled: false, ...running.controlRead }, deadlineMs, signal))
      // Refused while the Off confirming it may still be carried out: the agent stays told to take no new job (review
      // of 0.1.24). An update's, answered after it ended, settles nothing.
      .then((answer) => offs?.over.aborted === true ? "unknown" : this.#offAnswer(running, agentId, sent, answer, offs?.byAgent.get(agentId)?.confirmed === true));
    if (offs === null) return told;
    const entry = { answer: told, sent, at: Date.now(), again: null as Promise<AgentView | "refused" | "unknown"> | null, confirmed: false };
    offs.byAgent.set(agentId, entry);
    void told.finally(() => {
      if (offs.byAgent.get(agentId) === entry) offs.byAgent.delete(agentId);
    });
    return within(told, wait, "unknown", signal);
  }

  /**
   * An update's Off for `agentId`, waited for until the wallet answers it (or the connection goes), however long that
   * takes and whoever still listens: it stays counted in `#offsQueued` till then (review of 0.1.24).
   */
  #queuedOff(running: Running, agentId: string): Promise<
    { readonly ok: true; readonly result: MethodResult<"earn.set"> } | { readonly ok: false; readonly unknown: boolean; readonly refusal?: WalletRefusalWords }
  > {
    this.#offsQueued.set(agentId, (this.#offsQueued.get(agentId) ?? 0) + 1);
    return this.#ask(running.owner, "earn.set", { agentId, enabled: false, ...running.controlRead }, OFF_ANSWER_MS).finally(() => {
      const left = (this.#offsQueued.get(agentId) ?? 1) - 1;
      if (left > 0) this.#offsQueued.set(agentId, left);
      else this.#offsQueued.delete(agentId);
    });
  }

  /** Notes an Earns On of `agentId`, sent as `request`, on its way until `answered` says it was answered or refused. */
  #onTheirWay(agentId: string, request: number, answered: Promise<boolean>): void {
    const ons = this.#onsOnTheirWay.get(agentId) ?? new Set<number>();
    ons.add(request);
    this.#onsOnTheirWay.set(agentId, ons);
    void answered.then((yes) => {
      if (yes) this.#onsSettled(agentId, (sent) => sent === request);
    });
  }

  /** Lists for the person the agents whose Earns Market does not switch back on by itself (`#unsure`). Never throws. */
  #listUnsure(): void {
    if (this.#unsure.size === 0) return;
    for (const agentId of this.#unsure) {
      if (!this.#paused.has(agentId)) this.#notBack.set(agentId, { agentId, reason: null, at: Date.now() });
    }
    this.#unsure.clear();
    this.#keepNotBack();
  }

  /** Settles the Earns Ons of `agentId` on their way that `settles` names. */
  #onsSettled(agentId: string, settles: (request: number) => boolean): void {
    const ons = this.#onsOnTheirWay.get(agentId);
    if (ons === undefined) return;
    for (const request of [...ons]) if (settles(request)) ons.delete(request);
    if (ons.size === 0) this.#onsOnTheirWay.delete(agentId);
  }

  /**
   * The agent whose Earns a switch on (`earn.set` on, a service offered with Earns on) turns on. A funding approval
   * takes another turn in the wallet, which no switch's answer settles: it is not counted (review of 0.1.24).
   */
  #earnsOnAgent(method: WalletMethod, params: unknown): string | null {
    if (!switchesEarnsOn(method, params) || method === "earn.approveFunding") return null;
    const asked = (params ?? {}) as { agentId?: unknown };
    return typeof asked.agentId === "string" ? asked.agentId : null;
  }

  /**
   * What an Off sent as `sent` came to: its answer settles the agent; a refusal leaves it as it was (`#tellOff`). One
   * that only confirms that Off (`confirming`) changes nothing unless it is answered.
   */
  #offAnswer(running: Running, agentId: string, sent: { readonly request: number; readonly before: number | undefined },
    answer: { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly unknown: boolean }, confirming = false): AgentView | "refused" | "unknown" {
    const view = answer.ok ? (answer.result as Partial<AgentView> | null) : null;
    if (answer.ok && view?.earn?.enabled === false) {
      this.#earnAnswered(agentId, sent.request);
      noteEarning(running.earning, "earn.set", answer.result);
      return answer.result as AgentView;
    }
    if (answer.ok || !answer.unknown) {
      if (!confirming) this.#offRefused(agentId, sent.request, sent.before);
      return "refused";
    }
    return "unknown";
  }

  /** The agents whose Earns the wallet would not switch back on after a stop, for real money (`earn.notBack`). */
  earnsNotBack(): MarketEarnsNotBack[] {
    return this.#network === "mainnet" ? [...this.#notBack.values()] : [];
  }

  /** The same for Settings, by name (`MarketEarningState.earnsNotBack`). An agent the wallet no longer has is left out. */
  #earnsStillOff(): NonNullable<MarketEarningState["earnsNotBack"]> {
    const agents = this.#running?.panelOverview.agents ?? [];
    return this.earnsNotBack().flatMap(({ agentId, reason }) => {
      const agent = agents.find((entry) => entry.id === agentId);
      return agent === undefined ? [] : [{ agentId, name: agent.name, reason }];
    });
  }

  /**
   * Keep, and say in Market, that the wallet would not switch an agent's Earns
   * back on, with why: for funding that waits for the person's yes, how much
   * it moves, from the wallet's own quote, read after the record is kept.
   * Never throws.
   */
  #noteNotBack(running: Running, agentId: string, refusal: WalletRefusalWords | undefined): void {
    try {
      const approval = refusal?.code === APPROVAL_REQUIRED;
      const noted: MarketEarnsNotBack = {
        agentId,
        reason: approval ? fundingApprovalText(null) : refusal !== undefined && walletWords(refusal) ? refusal.message : null,
        at: Date.now(),
      };
      this.#notBack.set(agentId, noted);
      this.#keepNotBack();
      if (!approval) return;
      void this.#ask(running.owner, "earn.quote", { agentId }).then((quote) => {
        // Switched by the person meanwhile, or noted again: that answer is not this one's.
        if (!quote.ok || this.#notBack.get(agentId) !== noted) return;
        this.#notBack.set(agentId, { ...noted, reason: fundingApprovalText(quote.result.totalFromMain) });
        this.#keepNotBack();
      }, () => undefined);
    } catch (error) {
      this.#deps.log(`market: could not note an agent's Earns that stayed off (${String(error)})`);
    }
  }

  /** The person switched that agent's Earns, or they are on again: Market no longer asks about it. */
  #forgetNotBack(agentId: string): void {
    if (this.#notBack.delete(agentId)) this.#keepNotBack();
  }

  /** Keep `#notBack` where a start after the app quit finds it, and have Market read it again. Never throws. */
  #keepNotBack(): void {
    try {
      writeNotBack(this.#deps.userDataPath, this.#notBack);
    } catch (error) {
      this.#deps.log(`market: could not keep which agents' Earns stayed off (${String(error)})`);
    }
    this.#deps.onEvent({ type: "overview" });
    this.#tellEarning();
  }

  /** These agents get their Earns back once real money takes jobs again (`#beforeOff`). */
  #rememberEarns(agentIds: Iterable<string>): void {
    for (const agentId of agentIds) this.#beforeOff.add(agentId);
    this.#keepBeforeOff();
  }

  /** That agent is on again, or the person switched it: nothing gives its Earns back any more. */
  #forgetBeforeOff(agentId: string): void {
    this.#offNotKept.delete(agentId);
    if (this.#beforeOff.delete(agentId)) this.#keepBeforeOff();
  }

  /** Keep `#beforeOff` where a start after the app quit finds it. Never throws. */
  #keepBeforeOff(): void {
    try {
      writePaused(this.#deps.userDataPath, this.#beforeOff, beforeOffFile(this.#deps.userDataPath));
    } catch (error) {
      this.#deps.log(`market: could not keep which agents had Earns on (${String(error)})`);
    }
  }

  /** Keep what `#paused` holds where a start after the app quit finds it. Never throws. */
  #keepPaused(): void {
    try {
      writePaused(this.#deps.userDataPath, this.#paused);
    } catch (error) {
      this.#deps.log(`market: could not keep which agents to switch back on (${String(error)})`);
    }
  }

  /**
   * Stop admissions before a stop: every agent of real money that takes jobs
   * is noted (`#paused`) and told to take no new one, all at once. True when
   * every one answered so: from then on no claim can land unseen, and a look
   * that finds no agent doing a job is the last word. One that refused still
   * takes jobs, so it is not noted.
   */
  async #stopAdmissions(running: Running, earning: readonly string[], deadlineMs?: number, signal?: AbortSignal, offs: UpdateOffs | null = null,
    /** Agents only an Earns On on its way may have switched on (`DrainWord`). */
    unconfirmed: readonly string[] = []): Promise<boolean> {
    if (earning.length === 0) return true;
    for (const agentId of earning) {
      if (this.#paused.has(agentId)) continue;
      // Only Earns an overview showed on, with no other switch of that agent on its way, come back by themselves; any
      // other agent this stop switches off is listed for the person to switch back on (review of 0.1.24).
      if (!unconfirmed.includes(agentId) && !this.#onsOnTheirWay.has(agentId) && !this.#unanswered.has(agentId)) this.#paused.add(agentId);
      else this.#unsure.add(agentId);
    }
    this.#keepPaused();
    const answers = await Promise.all(earning.map((agentId) => this.#tellOff(running, agentId, deadlineMs, signal, offs)));
    let every = true;
    answers.forEach((answer, index) => {
      const agentId = earning[index]!;
      // Every Off refused: nothing changed, and its Earns are on as they were.
      if (answer === "refused") {
        this.#paused.delete(agentId);
        this.#unsure.delete(agentId);
      }
      if (answer === "refused" || answer === "unknown") every = false;
    });
    this.#keepPaused();
    return every;
  }

  /**
   * Switch Earns back on for the agents admissions were stopped for, as the
   * person left them, unless Settings now takes no jobs. Before a quit's
   * teardown (`deadlineMs`) it only asks, each answer within that time.
   * Otherwise it looks first: an agent whose Earns are on already (an On an
   * earlier run stopped waiting for went through, or the person switched it
   * on), or that is gone or retired, is not asked again, so Earns come back
   * once. Each On is sent once (`#restoring`) and given as long as one takes
   * on mainnet (`RESTORE_EARNS_MS`); the caller waits at most a control
   * request's time, and the answer settles its agent whenever it comes
   * (`#restored`). One the wallet refuses stays off (said in the log); no
   * answer, or a refusal that may pass, is looked at again (`#restoreLater`).
   * `paused.json` keeps what is still to come back. Never throws.
   */
  async #restoreAdmissions(running: Running, deadlineMs?: number): Promise<void> {
    if (this.#networkOf(running) !== "mainnet") return;
    this.#listUnsure();
    if (this.#paused.size === 0) return;
    // Earns on can move money: an earlier build's wallet gets none of it, and they come back on this build's.
    if (running.update !== null) return;
    if (this.#expectedEarning() === "off") {
      // No jobs are taken now: they come back when jobs are taken again (`#giveEarnsBack`).
      this.#rememberEarns(this.#paused);
      this.#paused.clear();
      this.#keepPaused();
      return;
    }
    const atQuit = deadlineMs !== undefined;
    if (!atQuit) {
      const read = await this.#ask(running.owner, "overview", {});
      // Admissions stopped again meanwhile (a quit, real money starting again): that read is older than them.
      if (this.#running !== running || this.#quitting || this.#replacing) return;
      if (read.ok) {
        for (const agentId of [...this.#paused]) {
          // An On under way, or an Off with no answer yet, is settled only by its own answer.
          if (this.#restoring.has(agentId) || this.#unanswered.has(agentId)) continue;
          const agent = read.result.agents.find((entry) => entry.id === agentId);
          if (agent === undefined || agent.earn.retired === true || agent.earn.enabled) this.#paused.delete(agentId);
        }
        this.#keepPaused();
      }
    }
    const asked = [...this.#paused].filter((agentId) => !this.#restoring.has(agentId)).map((agentId) => {
      const request = ++this.#earnRequests;
      this.#restoring.set(agentId, request);
      const on = this.#ask(running.owner, "earn.set", { agentId, enabled: true }, deadlineMs ?? this.#deps.restoreEarnsMs ?? RESTORE_EARNS_MS);
      this.#onTheirWay(agentId, request, on.then((answer) => answer.ok || !answer.unknown, () => false));
      return on.then((answer) => this.#restored(running, agentId, request, answer, atQuit), () => {
        if (this.#restoring.get(agentId) === request) this.#restoring.delete(agentId);
      });
    });
    // The caller waits at most a control request's time; an answer after that still settles its agent.
    await atMost(Promise.all(asked), deadlineMs ?? this.#deps.controlDeadlineMs ?? CONTROL_DEADLINE_MS);
  }

  /**
   * What an Earns On of `#restoreAdmissions` came to, whenever it came.
   * Taken: back on. Refused: it stays off, and Market tells the person
   * (`#noteNotBack`), who can switch it on. No answer, or a refusal that may pass (`#ask` takes the
   * wallet's NETWORK refusal for no answer): kept, and looked at again. An Off
   * sent after this On (a quit, real money starting again) still has its say:
   * the agent stays noted, to come back after that. Never throws.
   */
  #restored(
    running: Running,
    agentId: string,
    request: number,
    answer: { readonly ok: true; readonly result: MethodResult<"earn.set"> } | { readonly ok: false; readonly unknown: boolean; readonly refusal?: WalletRefusalWords },
    atQuit: boolean,
  ): void {
    try {
      // A later switch of this agent was answered first, and the wallet carried this On out before it: that one says.
      if (this.#restoring.get(agentId) !== request) return;
      this.#restoring.delete(agentId);
      if (answer.ok) {
        this.#earnAnswered(agentId, request);
        noteEarning(running.earning, "earn.set", answer.result);
        if (!this.#unanswered.has(agentId)) this.#paused.delete(agentId);
      } else if (!answer.unknown) {
        this.#deps.log(`market: an agent's Earns could not be switched back on (${agentId})`);
        this.#paused.delete(agentId);
        // Never asked again by itself: the person is told, in Market, and decides.
        this.#noteNotBack(running, agentId, answer.refusal);
      } else if (!atQuit && this.#paused.has(agentId)) {
        this.#restoreLater();
      }
      this.#keepPaused();
    } catch (error) {
      this.#deps.log(`market: could not note an agent's Earns switched back on (${String(error)})`);
    }
  }

  /**
   * Look again in a while at Earns On that got no answer or a refusal that
   * may pass: one look at a time, at most `RESTORE_LOOKS` while Market runs.
   * The look reads first whether the On went through after all. Real money
   * starting again gives them back itself when it ends.
   */
  #restoreLater(): void {
    if (this.#stopped || this.#restoreTimer !== null) return;
    if (this.#restoreLooks >= RESTORE_LOOKS) {
      this.#deps.log("market: Earns with no answer stay off until Market starts again or they are switched on in Market");
      return;
    }
    this.#restoreLooks += 1;
    const timer = setTimeout(() => {
      this.#restoreTimer = null;
      if (this.#settling === null) void this.#restoreWhenFree();
    }, this.#deps.restoreAgainMs ?? RESTORE_AGAIN_MS);
    timer.unref?.();
    this.#restoreTimer = timer;
  }

  /**
   * Switch Earns back on once nothing holds admissions stopped any more (`#restoreAdmissions`), and give back the ones
   * an Off took once jobs are taken again (`#giveEarnsBack`, not waited for). Never throws.
   */
  async #restoreWhenFree(): Promise<void> {
    const running = this.#running;
    if (running === null || this.#quitting || this.#replacing) return;
    try {
      if (this.#paused.size > 0 || this.#unsure.size > 0) await this.#restoreAdmissions(running);
    } catch (error) {
      this.#deps.log(`market: could not switch Earns back on (${String(error)})`);
    }
    void this.#giveEarnsBack();
  }

  /** Whether `running` is real money that takes jobs now, with nothing stopping it or starting it again. */
  #takesJobsNow(running: Running): boolean {
    return this.#running === running && this.#networkOf(running) === "mainnet" && running.update === null &&
      !this.#stopped && !this.#quitting && !this.#replacing && this.#stagedTakeJobs === null && this.#expectedEarning() !== "off";
  }

  /**
   * Real money takes jobs again after an Off: switch Earns back on for the agents it stopped (`#beforeOff`), and only
   * those. One that is gone, retired or on already is not asked. Each On goes the way of the person's own press, in
   * that agent's turn (`offers`) and with every check of it (`#callWallet`). Never throws.
   */
  async #giveEarnsBack(): Promise<void> {
    const running = this.#running;
    if (running === null || this.#beforeOff.size === 0 || !this.#takesJobsNow(running)) return;
    const read = await this.#ask(running.owner, "overview", {});
    if (!this.#takesJobsNow(running)) return;
    if (!read.ok) return this.#restoreLater();
    // It does not take them yet: real money starts again first, which looks here again.
    if (read.result.earning === "off") return;
    for (const agentId of [...this.#beforeOff]) {
      if (this.#givingBack.has(agentId) || this.#restoring.has(agentId)) continue;
      const agent = read.result.agents.find((entry) => entry.id === agentId);
      // Shown on with an Off that has no answer yet: that Off may still switch it off, so it is asked.
      if (agent === undefined || agent.earn.retired === true || (agent.earn.enabled && !this.#unanswered.has(agentId))) {
        this.#forgetBeforeOff(agentId);
        continue;
      }
      this.#givingBack.add(agentId);
      const done: MarketCallResult = { ok: true, result: null };
      let sent = false;
      void this.offers.serialized(agentId, async () => {
        sent = true;
        // The person may have switched it while this waited for its turn.
        this.#gaveBack(running, agentId, !this.#beforeOff.has(agentId) ? done
          : await this.#ownerCall("earn.set", { agentId, enabled: true })
            .catch((): MarketCallResult => ({ ok: false, error: { code: "INTERNAL", message: "Market did not answer." } })));
        // Answered, whatever it was: this holds no later change of that agent back, as a lost one of the person's does.
        return done;
      }).then((refused) => {
        // That agent's turn did not come: nothing was sent.
        if (!sent) this.#gaveBack(running, agentId, refused);
      });
    }
  }

  /**
   * What an Earns On of `#giveEarnsBack` came to. One that went on, or that the person switched meanwhile, is settled
   * (`#callWallet`). One that did not is said in Market and beside the switch, with why (`#noteNotBack`): tried again
   * in a while when that may pass (`EARNS_MAY_PASS`), else never again by itself.
   */
  #gaveBack(running: Running, agentId: string, answer: MarketCallResult): void {
    this.#givingBack.delete(agentId);
    if (answer.ok || !this.#beforeOff.has(agentId)) return;
    const stopping = !this.#takesJobsNow(running);
    if (stopping || answer.error.retryable === true || EARNS_MAY_PASS.has(answer.error.code)) this.#restoreLater();
    else this.#forgetBeforeOff(agentId);
    if (!stopping) this.#noteNotBack(running, agentId, answer.error);
  }

  /**
   * Settle what is known of agents told to take no new job with no answer
   * yet. One the wallet shows not taking jobs is told again (that changes
   * nothing), and only its real answer settles it. One it no longer has is
   * gone. One it still shows taking jobs waits for an answer of its own: a
   * read made before the request went out shows the same, and an Off or the
   * panel's next switch of it answers it.
   */
  async #answerUnanswered(running: Running, agents: readonly AgentView[], deadlineMs?: number, signal?: AbortSignal, offs: UpdateOffs | null = null): Promise<void> {
    const again: string[] = [];
    for (const agentId of [...this.#unanswered.keys()]) {
      const agent = agents.find((entry) => entry.id === agentId);
      if (agent === undefined) this.#unanswered.delete(agentId);
      else if (!agent.earn.enabled) again.push(agentId);
    }
    await Promise.all(again.map((agentId) => this.#tellOff(running, agentId, deadlineMs, signal, offs)));
  }

  /**
   * Whether a wallet's agents have a paid job now: "some" while one is doing
   * or finishing one, or was told to take no new one with no answer yet;
   * "unknowable" for a real-money background wallet from an older AgenC,
   * which cannot say (`showsEveryJob`); else "none". A wallet this app runs as
   * its child started with this app, which saw every Earns switched off
   * since, so it can always say; practice money's play jobs are not paid.
   */
  #jobsNow(running: Running, overview: Pick<WalletOverview, "agents" | "earning">): "none" | "some" | "unknowable" {
    if (overview.agents.some((agent) => isBusy(agent) || this.#unanswered.has(agent.id))) return "some";
    if (running.generation) {
      const data = join(this.#deps.userDataPath, "wallet", "mainnet");
      // Another seller's saved job takes precedence in the summary, even during a payment.
      if (paidClaims(data).status === "deciding" || waitingDecisions(data, running.generation).length) return "some";
    }
    const older = running.child === null && this.#networkOf(running) === "mainnet" && !showsEveryJob(overview);
    return older ? "unknowable" : "none";
  }

  /**
   * A control request with a deadline. A refusal is an answer; no answer in
   * time, or a connection that went, is not: what happened is unknown.
   */
  async #ask<M extends WalletMethod>(
    owner: WalletClient,
    method: M,
    params: MethodParams<M>,
    deadlineMs: number = this.#deps.controlDeadlineMs ?? CONTROL_DEADLINE_MS,
    /** Gives up at once when this aborts: what happened is unknown then too. */
    signal?: AbortSignal,
  ): Promise<
    { readonly ok: true; readonly result: MethodResult<M> } | { readonly ok: false; readonly unknown: boolean; readonly refusal?: WalletRefusalWords }
  > {
    const controller = new AbortController();
    const giveUp = (): void => controller.abort();
    if (signal?.aborted === true) return { ok: false, unknown: true };
    signal?.addEventListener("abort", giveUp, { once: true });
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    timer.unref?.();
    try {
      const asked = Date.now();
      const result = await owner.call(method, params, { signal: controller.signal });
      if (method === "earn.set") this.#showAgent(owner, result as AgentView, "localOnly" in params && params.localOnly === true);
      if (method === "overview") this.#noteDisplayPrice(result as WalletOverview);
      if (method === "overview") this.noteAgentStates(result as Pick<WalletOverview, "agents">, asked);
      return { ok: true, result };
    } catch (error) {
      const unknown = controller.signal.aborted || !(error instanceof WalletClientError) || error.code === "NETWORK";
      this.#deps.log(`market: ${method} ${unknown ? "got no answer" : "was refused"} (${String(error)})`);
      return unknown || !(error instanceof WalletClientError)
        ? { ok: false, unknown }
        : { ok: false, unknown, refusal: { code: error.code, message: error.message } };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", giveUp);
    }
  }

  /** Quit and Off can check the wallet itself. An update must also account for a locked service. */
  async #realMoneyInBackground(forUpdate = false): Promise<boolean> {
    const manager = this.#deps.background?.() ?? null;
    if (manager) {
      const spec = this.#unitOf("mainnet");
      try {
        if (await manager.running(spec)) return true;
        this.#unansweredUnlock = false;
      } catch (error) {
        if (forUpdate || (error instanceof ServiceStatusUnknown && error.unitReported)) return true;
        return this.#checkDisconnectedWallet();
      }
    }
    return this.#walletMayBeRunning("mainnet");
  }

  async #checkDisconnectedWallet(): Promise<boolean> {
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    try {
      if (liveService(data) !== null) return true;
      // The service locks SQLite before publishing its PID. Even a stale PID
      // can still be there. Read the existing database with the wallet runtime.
      const file = join(data, "service-lock.sqlite");
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile()) return true;
        const probe = `
          const { DatabaseSync } = require("node:sqlite");
          const db = new DatabaseSync(process.argv[1], { readOnly: true });
          db.prepare("PRAGMA schema_version").get();
          db.close();
        `;
        await execFileAsync(this.#deps.resolveNode(), ["-e", probe, "--", file],
          { env: this.#deps.serviceEnv(), timeout: 3000, windowsHide: true });
      }
      // A start or a paid wallet resuming behind practice can race either check.
      if (this.#starting || this.#resumingPaidBackground || this.#unconnectedChild || this.#unansweredUnlock) return true;
      return liveService(data) !== null;
    } catch { return true; }
  }

  /** Finding, checking or stopping a background wallet takes only its name and folder. */
  #unitOf(network: MarketNetwork): BackgroundSpec {
    return {
      name: backgroundName(this.#deps.userDataPath, network) + (network === "mainnet"
        ? registration(join(this.#deps.userDataPath, "wallet", "mainnet")).suffix : ""),
      command: [],
      env: {},
      folder: join(this.#deps.userDataPath, "wallet", "background"),
    };
  }

  #samePredecessor(background: Running["background"], live: ReturnType<typeof paidClaims> | null): boolean {
    const expected = background?.predecessor;
    return !expected || (live?.generation === expected.generation && live.pid === expected.pid &&
      background.spec.name === this.#unitOf("mainnet").name);
  }

  /**
   * Whose jobs a real-money wallet started now says it takes (its overview's
   * `earning`): none when there is no way to run them here.
   */
  #expectedEarning(): RealMoneyEarning {
    const earning = this.#roomEarning();
    if (earning === "off") return "off";
    try {
      return this.#deps.earnExecutor({ strangers: earning === "open" }) === null && !this.#deps.pairedExecutor?.() ? "off" : earning;
    } catch {
      return "off";
    }
  }

  #setEarningProblem(problem: string | null): void {
    if (this.#earningProblem === problem) return;
    this.#earningProblem = problem;
    this.#deps.onState(this.state);
    this.#tellEarning();
  }

  #setFinishing(finishing: boolean): void {
    if (this.#finishing === finishing) return;
    this.#finishing = finishing;
    this.#tellEarning();
  }

  /**
   * Bring real money that runs in line with whose jobs it takes now, and with
   * the Solana connection in use, without ever stopping or starting it while
   * an agent is doing or finishing a job, was told to take no new one with no
   * answer yet, or while the wallet does not say. What it runs with is read
   * from the wallet itself (its overview's `earning`), so one an earlier build
   * left running, or one from before a change, is kept as it is when it is
   * already right. Going to off, every agent that takes jobs is told to claim
   * no new one first, and a failure there stops here, said in Settings with a
   * Try again. Once no agent has a job, real money starts again, and what the
   * new wallet takes is read back; started again once for an answer and still
   * not right, it is said, not tried again. A background wallet from an older
   * AgenC, which cannot say whether an agent has a job (`showsEveryJob`), is
   * never started again by itself: Settings says the switch applies after the
   * computer restarts, unless nothing more than its connection, or a way to
   * run jobs no agent may use, is out of line. Never throws.
   */
  #settleEarning(): Promise<void> {
    if (this.#settling !== null) {
      this.#settleAgain = true;
      return this.#settling;
    }
    this.#settling = this.#settle()
      .catch((error) => {
        this.#deps.log(`market: could not bring real money in line with Settings (${String(error)})`);
        this.#setEarningProblem(EARNING_WORDS.notFinished);
      })
      .finally(() => {
        this.#settling = null;
        if (this.#settleAgain) {
          this.#settleAgain = false;
          void this.#settleEarning();
        }
        this.#tellEarning();
      });
    this.#tellEarning();
    return this.#settling;
  }

  async #settle(): Promise<void> {
    await this.#starting?.catch(() => undefined);
    try {
      await this.#settleLoop();
    } finally {
      // Admissions stopped to start real money again come back on the wallet
      // that runs now, and so do any a quit or an earlier start left stopped.
      this.#replacing = false;
      await this.#restoreWhenFree();
    }
  }

  async #settleLoop(): Promise<void> {
    for (;;) {
      const running = this.#running;
      if (running === null || this.#stopped || this.#updateHold || this.#networkOf(running) !== "mainnet") return;
      if (running.update !== null && running.updateStatus) return;
      const want = this.#expectedEarning();
      // One look a pass, the one every stop decides by (`#drainWord`): Earns are switched off before the look that lets
      // real money start again, never checked by a second read after it (review of 0.1.24).
      const word = await this.#drainWord(running, { retell: want !== "off" });
      if (this.#running !== running || this.#updateHold) return;
      if (word.kind === "noAnswer") {
        // No answer is never "no job": nothing is stopped or started; ask again in a moment.
        this.#setEarningProblem(EARNING_WORDS.noAnswer);
        await this.#lookAgain();
        continue;
      }
      const overview = word.overview;
      if (running.updateStatus && running.resident && running.staleConnection && (overview.earning === want || running.chosenWork) && running.update === null) {
        running.update = WALLET_UPDATE_LINE;
        void this.#updateWhenIdle(running);
        return;
      }
      // It answers again, so that is no longer what is wrong.
      if (this.#earningProblem === EARNING_WORDS.noAnswer) this.#setEarningProblem(null);
      if (want === "off" && (word.earning || overview.agents.some((agent) => this.#unanswered.has(agent.id)))) {
        this.#rememberEarns(this.#withEarnsOn(overview.agents, word.ons));
        const stopped = await this.#disableEarns(running, overview.agents, word.ons);
        if (stopped.refused + stopped.unknown > 0) {
          this.#setFinishing(false);
          this.#setEarningProblem(EARNING_WORDS.notFinished);
          return;
        }
        continue;
      }
      // As 0.1.23 did on each look, an agent with no confirmed answer yet is told again (`#drainWord` did, if none
      // takes jobs).
      if (want !== "off" && word.earning) await this.#answerUnanswered(running, overview.agents);
      if (this.#updateHold) return;
      if (overview.earning === want && !running.staleConnection) {
        this.#settledFor = want;
        this.#setFinishing(false);
        this.#setEarningProblem(null);
        return;
      }
      const jobs = word.jobs;
      if (jobs === "unknowable") {
        this.#setFinishing(false);
        if (overview.earning === want || want === "off") {
          // Only its connection differs, or its way to run jobs that no agent
          // may use now: it goes on as it is until it starts again.
          this.#deps.log("market: the background wallet is from an older AgenC and cannot say whether an agent has a job; kept as it is");
          this.#settledFor = want;
          this.#setEarningProblem(null);
          return;
        }
        this.#deps.log(`market: the background wallet is from an older AgenC and cannot say whether an agent has a job; it takes "${overview.earning}" jobs until it starts again`);
        this.#setEarningProblem(EARNING_WORDS.olderLater);
        return;
      }
      // It must start again. Admissions stop first, so no claim lands between
      // the last look and the stop; the agents' Earns come back after.
      // Only an overview asked after the last answer says which agents take jobs, and so come back after.
      if (word.earning && !word.fresh) continue;
      if (word.earning) {
        this.#replacing = true;
        if (!(await this.#stopAdmissions(running, word.stop, undefined, undefined, null, word.unconfirmed))) {
          this.#setEarningProblem(EARNING_WORDS.notFinished);
          return;
        }
        // Only a look after every answer is the last word.
        continue;
      }
      if (jobs === "some") {
        // Every agent's Earns is off by now when going to off: only then is "finishing" said.
        if (want === "off") this.#setFinishing(true);
        await this.#lookAgain();
        continue;
      }
      if (this.#settledFor === want) {
        this.#deps.log(`market: real money still takes "${overview.earning}" jobs after starting again for "${want}"`);
        this.#setFinishing(false);
        this.#setEarningProblem(EARNING_WORDS.notFinished);
        return;
      }
      // An answer came after that overview was asked: only the next one, at once, may start real money again.
      if (!word.fresh) continue;
      this.#settledFor = want;
      this.#setFinishing(false);
      this.#deps.log(overview.earning === want
        ? "market: starting real money again with the Solana connection now in use"
        : `market: starting real money again to take "${want}" jobs`);
      if (!(await this.#restartRealMoney(running, true))) this.#setEarningProblem(EARNING_WORDS.notFinished);
      // A new wallet settles again from `#ready`, which reads back what it takes.
      return;
    }
  }

  /** A moment before looking again, cut short when `signal` aborts. */
  #lookAgain(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, this.#deps.earningLookMs ?? EARNING_LOOK_MS);
      timer.unref?.();
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /**
   * Before the app quits. A paid job runs its Core session in Core's daemon,
   * which quitting shuts down, and real money this app runs as its child ends
   * with it. So quitting first stops admissions (every agent of real money
   * that takes jobs is told to take no new one, its Earns noted to come back
   * after), then waits for the last word that no agent has a paid job: none
   * working or finishing, none told to stop without an answer, and a wallet
   * that answers and can say (`#jobsNow`). A real-money start still under way
   * counts as unknown, and so does real money in the background this app is
   * not connected to (Market on practice money, or a connection that failed).
   * `waiting` is told once, when there is something to wait for; it failing
   * changes nothing. Resolves once that is so, when `cancelled` aborts (the
   * person opened the app again: `resumeAfterQuit`), or at one deadline for
   * the whole wait (QUIT_WAIT_MAX_MS), whatever a look is doing then.
   * Practice money's play jobs are not waited for. Never throws.
   */
  async finishPaidJobs(waiting: () => void, cancelled?: AbortSignal): Promise<void> {
    const stop = new AbortController();
    const deadline = setTimeout(() => stop.abort(), this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS);
    const onCancel = (): void => stop.abort();
    if (cancelled?.aborted === true) stop.abort();
    cancelled?.addEventListener("abort", onCancel, { once: true });
    this.#quitting = true;
    let told = false;
    let again = 0;
    try {
      while (!stop.signal.aborted) {
        const look = await this.#quitLook(stop.signal);
        if (stop.signal.aborted) break;
        if (look === "drained") return;
        // Admissions just stopped: the next look is the last word, at once.
        if (look === "again" && again < 2) {
          again += 1;
          continue;
        }
        again = 0;
        if (!told) {
          told = true;
          this.#deps.log("market: an agent may be doing a paid job; quitting waits until it is done");
          try {
            waiting();
          } catch (error) {
            this.#deps.log(`market: could not say that quitting waits (${String(error)})`);
          }
        }
        await this.#lookAgain(stop.signal);
      }
      if (cancelled?.aborted !== true) this.#deps.log("market: quitting after waiting the longest a paid job takes");
    } finally {
      clearTimeout(deadline);
      cancelled?.removeEventListener("abort", onCancel);
    }
  }

  /**
   * One look at quit (`finishPaidJobs`): "drained" when no agent of real money
   * can have a paid job, "again" when admissions were just stopped and every
   * agent answered, "busy" otherwise. Never throws: what fails is unknown.
   */
  async #quitLook(signal: AbortSignal, deadlineMs: number = RELEASE_ASK_MS, offs: UpdateOffs | null = null): Promise<"drained" | "again" | "busy" | "noAnswer" | "stoppingEarns"> {
    try {
      const running = this.#running;
      if (running === null || this.#networkOf(running) !== "mainnet") {
        // A real-money start under way may hand over a wallet with a job.
        if (this.#network === "mainnet" && this.#starting !== null) return "noAnswer";
        // Not connected to real money: one in the background may be doing a job this app cannot see.
        return (await untilAborted(this.#realMoneyInBackground(offs !== null), signal, true)) ? "noAnswer" : "drained";
      }
      // Released wallets without local overviews publish every job before checking this
      // fence. Keep it through Core shutdown, even if the updater gives up its own hold.
      if (!offs && running.background?.predecessor && !running.controlRead.localOnly &&
          !this.#onsOnTheirWay.size && !this.#unanswered.size) {
        const data = join(this.#deps.userDataPath, "wallet", "mainnet");
        this.#quitHold ??= holdNewClaims(data);
        const live = paidClaims(data);
        if (!this.#samePredecessor(running.background, live) || !live.generation || live.status === "unknown") return "noAnswer";
        if (waitingDecisions(data, live.generation).length) return "busy";
        if (live.status === "idle" || ((live.status === "decision" || live.status === "restoreConsent") && onlySavedDecisions(data)))
          return "drained";
        return "busy";
      }
      const word = await this.#drainWord(running, { deadlineMs, signal, offs, retell: true });
      if (signal.aborted || word.kind === "noAnswer") return "noAnswer";
      // An answer came after that overview was asked: only a later one says which agents take jobs, and so are noted
      // to come back after (`#stopAdmissions`), or that none has a job.
      if (!word.fresh && (word.earning || word.jobs === "none")) return "again";
      if (word.earning) return (await this.#stopAdmissions(running, word.stop, deadlineMs, signal, offs, word.unconfirmed)) ? "again" : "stoppingEarns";
      if (word.jobs === "unknowable") return "noAnswer";
      if (word.jobs !== "none" && word.overview.agents.some(agent => this.#unanswered.has(agent.id))) return "stoppingEarns";
      // Work saved for the owner still reads as finishing after Off. A restore
      // pauses every seller until consent. Otherwise check each busy agent.
      if (!offs && word.fresh && word.jobs === "some" && running.background && running.generation) {
        const data = join(this.#deps.userDataPath, "wallet", "mainnet");
        const live = paidClaims(data);
        const saved = live.status === "restoreConsent" || (live.status === "decision" &&
          word.overview.agents.every(agent => !isBusy(agent) || agent.earn.heldChosenJob));
        if (live.generation === running.generation && saved && onlySavedDecisions(data) &&
            !waitingDecisions(data, running.generation).length) return "drained";
      }
      return word.jobs === "none" ? "drained" : "busy";
    } catch (error) {
      this.#deps.log(`market: could not look for a paid job at quit (${String(error)})`);
      return "noAnswer";
    }
  }

  /**
   * The one look every path that stops a wallet of real money or starts it again decides by, with the same rules: an
   * update's hand-over and quitting (`#quitLook`), a restart (`#restartWallet`), starting again for another connection
   * or other jobs (`#settleLoop`), an earlier build's replacement (`#updateWhenIdle`) and letting the wallet go at quit
   * (`#release`) (review of 0.1.24). An agent with an Earns On on its way counts as taking jobs, as that On may start a
   * job after any overview read before it settles, and a stop switches it off like one. An agent told to take no new job
   * with no confirmed answer yet counts as doing a paid job until one comes (`#jobsNow`), and is told again where that
   * path told it again in 0.1.23 (`retell`). And only an overview asked after the last answer to an Earns switch is the
   * last word (`fresh`). Never throws.
   */
  async #drainWord(running: Running, how: {
    readonly deadlineMs?: number;
    readonly signal?: AbortSignal;
    /** An update's hand-over only. */
    readonly offs?: UpdateOffs | null;
    /** Tell an agent with no confirmed answer yet again (`#answerUnanswered`), as quitting did in 0.1.23. */
    readonly retell?: boolean;
  } = {}): Promise<DrainWord> {
    const { deadlineMs, signal, offs = null, retell = false } = how;
    const answered = this.#switchesAnswered;
    const asked = this.#earnRequests;
    const read = await this.#ask(running.owner, "overview", running.controlRead, deadlineMs, signal);
    if (signal?.aborted === true || this.#running !== running || !read.ok) return { kind: "noAnswer" };
    const overview = read.result;
    // An agent with an Earns On on its way may start a job after this overview was read: it counts as taking jobs, and
    // is switched off like one, which the wallet carries out after that On, so the Off's answer settles it too. One
    // this overview, asked after its On went out, no longer shows is gone, and so is what that On could do.
    for (const [agentId, sent] of [...this.#onsOnTheirWay]) {
      if (!overview.agents.some((agent) => agent.id === agentId)) this.#onsSettled(agentId, (request) => request <= asked);
      if (sent.size === 0) this.#onsOnTheirWay.delete(agentId);
    }
    const pending = overview.agents.filter(switchPending).map(agent => agent.id);
    const ons = [...new Set([...this.#onsOnTheirWay.keys(), ...pending])];
    const on = overview.agents.filter((agent) => agent.earn.enabled).map((agent) => agent.id);
    const unconfirmed = ons.filter((agentId) => !on.includes(agentId) || pending.includes(agentId));
    const stop = [...new Set([...on, ...ons])];
    const earning = stop.length > 0;
    if (retell && !earning && this.#unanswered.size > 0) await this.#answerUnanswered(running, overview.agents, deadlineMs, signal, offs);
    return { kind: "read", overview, earning, stop, ons, unconfirmed, jobs: this.#jobsNow(running, overview), fresh: this.#switchesAnswered === answered };
  }

  #installWithLegacyWallet(cancelled?: AbortSignal, waiting?: (message: string) => void) {
    return this.#legacyInstall ??= this.#legacyHandOver(cancelled, waiting).finally(() => { this.#legacyInstall = null; });
  }

  async #legacyHandOver(
    cancelled?: AbortSignal,
    waiting?: (line: string) => void,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
    if (this.#handedOver) return { ok: true };
    const stop = new AbortController();
    const deadline = setTimeout(() => stop.abort(), this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS);
    const onCancel = (): void => stop.abort();
    if (cancelled?.aborted === true) stop.abort();
    cancelled?.addEventListener("abort", onCancel, { once: true });
    const wasQuitting = this.#quitting;
    this.#quitting = true;
    if (this.#walletUpdate.timer !== null) clearTimeout(this.#walletUpdate.timer);
    this.#walletUpdate.timer = null;
    // Each answer gets a control request's time, and an Off's later answer still settles its agent (`#tellOff`):
    // 0.1.23 gave each 3 s and dropped a later one, so a slow wallet's agents stayed unanswered (2026-12-03).
    const deadlineMs = this.#deps.controlDeadlineMs ?? CONTROL_DEADLINE_MS;
    const offsOver = new AbortController();
    const offs: UpdateOffs = { over: offsOver.signal, byAgent: new Map() };
    let again = 0;
    let last = "";
    const say = (line: string) => {
      if (line === last) return;
      last = line;
      try { waiting?.(line); } catch { /* The panel may have closed. */ }
    };
    let message = UPDATE_WAITS_FOR_MARKET;
    try {
      while (!stop.signal.aborted) {
        await untilAborted(this.#starting?.catch(() => undefined) ?? Promise.resolve(), stop.signal, undefined);
        if (stop.signal.aborted) break;
        // An initially locked or starting wallet can identify itself while we wait.
        const running = this.#running;
        const main = running && this.#networkOf(running) === "mainnet" ? running : null;
        if (main?.updateStatus || (!main && paidClaims(join(this.#deps.userDataPath, "wallet", "mainnet")).generation)) {
          this.#quitting = wasQuitting;
          return await this.handOverForUpdate(stop.signal, waiting);
        }
        const look = await this.#quitLook(stop.signal, deadlineMs, offs);
        if (stop.signal.aborted) break;
        if (look === "drained") {
          if (this.#running?.background) say(HANDOVER_WORDS.stopping);
          if (stop.signal.aborted) break;
          const stopped = await this.#stopForUpdate();
          if (stopped === true) {
            // The new version gives back what comes back by itself (`paused.json`); the rest is the person's to say.
            this.#listUnsure();
            return { ok: true };
          }
          message = stopped;
          break;
        }
        // Admissions just stopped: the next look is the last word, at once.
        if (look === "again" && again < 2) {
          again += 1;
          continue;
        }
        again = 0;
        say(look === "noAnswer" ? "Waiting for the previous version to confirm whether a paid job is open."
          : look === "stoppingEarns" ? "Waiting for the previous version to stop taking new jobs."
          : UPDATE_WAITS_FOR_PAID_JOB);
        await this.#lookAgain(stop.signal);
      }
    } catch (error) {
      this.#deps.log(`market: could not hand over for the update (${String(error)})`);
    } finally {
      clearTimeout(deadline);
      cancelled?.removeEventListener("abort", onCancel);
      // Its Offs' answers are no longer waited for: nothing it sent settles anything after it (review of 0.1.24).
      offsOver.abort();
    }
    this.#deps.log(message === UPDATE_WAITS_FOR_MARKET_STOP
      ? "market: the update waits: the background wallet had not exited yet"
      : "market: the update waits: an agent may be doing a paid job, or Market did not answer");
    this.#quitting = wasQuitting;
    void this.#restoreWhenFree();
    const running = this.#running;
    if (running !== null && running.update === WALLET_UPDATE_LINE) void this.#updateWhenIdle(running);
    return { ok: false, message };
  }

  /**
   * No agent has a paid job: take the background wallet down for the update.
   * True when it is gone, or there is none; otherwise what the update says.
   * A wallet with Solana calls in flight takes a while to exit after its stop,
   * and that is no paid job: the update waits for it to go, at most
   * `UPDATE_STOP_WAIT_MS`, and one still there says so
   * (`UPDATE_WAITS_FOR_MARKET_STOP`, 0.1.22 H).
   */
  async #stopForUpdate(): Promise<true | string> {
    const running = this.#running;
    this.#ranBeforeUpdate = running !== null;
    const background = running?.background ?? null;
    if (running === null || background === null) {
      // A child ends with the app; nothing runs in the background that this app is connected to.
      this.#handedOver = true;
      return true;
    }
    this.#deps.log(`market: stopping the background wallet (${background.manager.kind}) for the update; the new version starts its own`);
    this.#releasing.add(running);
    let stillStopping = false;
    try {
      await background.manager.stop(background.spec);
      const until = Date.now() + (this.#deps.updateStopWaitMs ?? UPDATE_STOP_WAIT_MS);
      while (await background.manager.running(background.spec)) {
        if (Date.now() >= until) {
          stillStopping = true;
          throw new Error("The wallet still runs.");
        }
        await new Promise((resolveLook) => setTimeout(resolveLook, UPDATE_STOP_LOOK_MS));
      }
    } catch (error) {
      // The stop, or the look after it, failed, and the wallet may be gone already: its connection's end was let
      // go while it was being released (`#lostBackground`). As `#restartRealMoney` does: let go of it, then connect
      // again, or start one, so Market is never "ready" on a wallet that went (review 30, MAJOR 2).
      this.#deps.log(`market: the background wallet did not stop for the update (${String(error)}); connecting again`);
      if (this.#running === running) await this.#shutdown();
      this.#releasing.delete(running);
      this.#restarts = 0;
      await this.ensureStarted().catch((failure: unknown) => {
        this.#deps.log(`market: could not connect again after the stop for the update failed (${String(failure)})`);
      });
      return stillStopping ? UPDATE_WAITS_FOR_MARKET_STOP : UPDATE_WAITS_FOR_MARKET;
    }
    this.#handedOver = true;
    await this.#shutdown();
    this.#set("error", UPDATING_LINE);
    return true;
  }

  /**
   * The install was called off after `handOverForUpdate` (it failed, or the
   * updater recovered): Market starts again as before, and the agents whose
   * Earns the hand-over switched off take jobs again. Never throws.
   */
  async #resumeLegacyUpdate(): Promise<void> {
    if (!this.#handedOver) {
      if (!this.#quitting) return;
      this.#quitting = false;
      await this.#restoreWhenFree();
      return;
    }
    this.#handedOver = false;
    this.#quitting = false;
    if (this.#ranBeforeUpdate && !this.#stopped) {
      this.#restarts = 0;
      try {
        await this.ensureStarted();
      } catch (error) {
        this.#deps.log(`market: could not start again after the update was called off (${String(error)})`);
      }
    }
    // The agents whose Earns the hand-over switched off take jobs again, also on a child wallet that never stopped
    // (review 30, MAJOR 1): `ensureStarted` returns at once while that one still runs.
    await this.#restoreWhenFree();
  }

  /** Finish the probe before offering installation. The same pinned entry runs every scan. */
  prepareUpdateCapability(): Promise<void> {
    if (this.#readerEntry || this.#stopped) return Promise.resolve();
    clearTimeout(this.#capabilityRetry);
    return this.#capability ??= (async () => {
      const entry = this.#deps.resolveService();
      if (!entry) { this.#readerProblem = HANDOVER_WORDS.unsupported; return; }
      const probe = join(tmpdir(), "agenc-probe-" + randomBytes(16).toString("hex"));
      const read = await execFileAsync(this.#deps.resolveNode(), [...walletArguments(entry), "update-status", "--data-dir", probe],
        { timeout: this.#probeTimeout, env: this.#deps.serviceEnv(), maxBuffer: 8192, windowsHide: true });
      if (read.stdout.trim() === "idle") {
        this.#readerEntry = entry;
        const running = this.#running;
        if (running?.resident && this.#networkOf(running) === "mainnet" && !running.updateStatus && running.update === null) {
          running.update = WALLET_UPDATE_LINE;
          void this.#updateWhenIdle(running);
        }
      } else this.#readerProblem = HANDOVER_WORDS.probing;
    })().catch((error: { stderr?: string }) => {
      this.#readerProblem = error.stderr?.startsWith("unknown command: update-status") ? HANDOVER_WORDS.unsupported : HANDOVER_WORDS.probing;
    }).finally(() => {
      this.#capability = undefined;
      if (!this.#readerEntry && !this.#stopped && this.#readerProblem === HANDOVER_WORDS.probing) {
        this.#probeTimeout = Math.min(this.#probeTimeout * 2, PROBE_TIMEOUT_MAX_MS);
        this.#capabilityRetry = setTimeout(() => void this.prepareUpdateCapability(), this.#deps.walletUpdateLookMs ?? WALLET_UPDATE_LOOK_MS);
        this.#capabilityRetry.unref();
      }
    });
  }

  /** Seal new claims locally. Keep the claim journal writable until Submit or Give Back lands. */
  async handOverForUpdate(cancelled?: AbortSignal, waiting?: (message: string) => void):
    Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
    const until = Date.now() + (this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS);
    if (cancelled?.aborted) return { ok: false, message: this.#updateMessage };
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    const newer = newerWallet(data, this.#deps.desktopVersion);
    if (newer) return { ok: false, message: newerWalletMessage(newer) };
    let checkedGeneration: string | undefined;
    try {
      const pin = this.#deps.resolveService()?.sha256;
      if (pin && isValidVersion(this.#deps.desktopVersion) && !this.#unconnectedChild &&
          (!this.#running || this.#networkOf(this.#running) !== "mainnet")) {
        const live = serviceGeneration(data);
        if (live && live.generation === paidClaims(data).generation) {
          const deadline = AbortSignal.timeout(Math.max(1, until - Date.now()));
          const signal = cancelled ? AbortSignal.any([cancelled, deadline]) : deadline;
          const refusal = await untilAborted(this.#checkUnopenedWallet(pin, live.generation, until, signal), signal, HANDOVER_WORDS.unknown);
          if (refusal) return { ok: false, message: refusal };
          checkedGeneration = live.generation;
        }
      }
    } catch { return { ok: false, message: HANDOVER_WORDS.unknown }; }
    const legacyResident = () => {
      const connected = this.#running;
      if (connected && this.#networkOf(connected) === "mainnet") return !connected.updateStatus;
      if (this.#unconnectedChild) {
        if (this.#knownStartingChild(this.#unconnectedChild.child) || !this.#readerEntry && this.#readerProblem === HANDOVER_WORDS.probing) return false;
        if (this.#readerProblem === HANDOVER_WORDS.unsupported && !this.#readerEntry) return true;
      }
      try { return liveService(data) !== null && paidClaims(data).status === "older"; }
      catch { return false; }
    };
    if (!this.#replacement && legacyResident()) return this.#installWithLegacyWallet(cancelled, waiting);
    // A locked background service may be running without a profile lock or a connection.
    // launchd can also report a loaded registration after the service has exited.
    if (!this.#replacement && !this.#unconnectedChild && (!this.#running || this.#networkOf(this.#running) !== "mainnet") &&
        paidClaims(data).status === "older") {
      const background = this.#backgroundUnit();
      if (background) {
        const deadline = AbortSignal.timeout(Math.max(1, until - Date.now()));
        const signal = cancelled ? AbortSignal.any([cancelled, deadline]) : deadline;
        try {
          const state = await untilAborted(backgroundUnitState(background.manager, background.spec), signal, null);
          if (state === null || signal.aborted) return { ok: false, message: HANDOVER_WORDS.unknown };
          if (state === "running" && paidClaims(data).status === "older")
            return this.#installWithLegacyWallet(cancelled, waiting);
          if (signal.aborted) return { ok: false, message: HANDOVER_WORDS.unknown };
        } catch { return { ok: false, message: HANDOVER_WORDS.unknown }; }
      }
    }
    if (!this.#readerEntry) {
      const limit = AbortSignal.timeout(Math.max(1, until - Date.now()));
      const signal = cancelled ? AbortSignal.any([cancelled, limit]) : limit;
      try { waiting?.(HANDOVER_WORDS.checking); } catch { /* Panel closed. */ }
      do {
        await untilAborted(this.prepareUpdateCapability(), signal, undefined);
        if (signal.aborted || this.#stopped) return { ok: false, message: this.#readerProblem };
        if (legacyResident()) return this.#installWithLegacyWallet(cancelled, waiting);
        if (this.#readerProblem === HANDOVER_WORDS.unsupported && !this.#readerEntry)
          return { ok: false, message: this.#readerProblem };
        if (!this.#readerEntry) await this.#lookAgain(signal);
      } while (!this.#readerEntry);
    }
    if (this.#checkingUpdate && !this.#replacement) return { ok: false, message: this.#updateMessage };
    // This turn owns admissions, even if a replacement is already restarting.
    this.#updateHold ??= holdNewClaims(join(this.#deps.userDataPath, "wallet", "mainnet"));
    for (const socket of this.#unlocking) socket.destroy();
    if (this.#replacement) {
      const limit = AbortSignal.timeout(Math.max(1, until - Date.now()));
      const signal = cancelled ? AbortSignal.any([cancelled, limit]) : limit;
      const notify = (line: string) => { try { waiting?.(line); } catch { /* Panel closed. */ } };
      this.#installWaiters.add(notify);
      try {
        notify(this.#updateMessage);
        if (!await untilAborted(this.#replacement.then(() => true), signal, false) || signal.aborted)
          return { ok: false, message: this.#updateMessage };
      } finally {
        this.#installWaiters.delete(notify);
        if (signal.aborted && !this.#checkingUpdate && !this.#installWaiters.size) await this.resumeAfterUpdate();
      }
    }
    return this.#handOver(cancelled, waiting, until, false, true, checkedGeneration);
  }

  async #handOver(cancelled?: AbortSignal, waiting?: (message: string) => void,
    until = Date.now() + (this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS), recoveringStartup = false, install = false, checkedGeneration?: string):
    Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
    if (this.#handedOver && !cancelled?.aborted) return { ok: true };
    if ((!install && this.#updateHold) || this.#checkingUpdate) return { ok: false, message: this.#updateMessage };
    this.#checkingUpdate = true;
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    const stop = this.#handoverAbort = new AbortController();
    const timer = setTimeout(() => stop.abort(), Math.max(0, until - Date.now()));
    const cancel = () => stop.abort();
    cancelled?.addEventListener("abort", cancel, { once: true });
    if (cancelled?.aborted) cancel();
    const expired = () => stop.signal.aborted || Date.now() >= until || (!install && this.#quitHold !== null);
    let message: string = HANDOVER_WORDS.checking;
    let last = "";
    const say = (line: string) => {
      this.#updateMessage = message = line;
      if (last === line) return;
      last = line;
      try { waiting?.(line); } catch { /* A closed panel does not change the handover. */ }
    };
    try {
      say(message);
      if (expired()) return { ok: false, message };
      if (this.#replacing || this.#quitting) return { ok: false, message: RESTART_WORDS.busy };
      if (!install) await untilAborted(this.prepareUpdateCapability(), stop.signal, undefined);
      const entry = this.#readerEntry;
      if (!entry) { say(this.#readerProblem); return { ok: false, message }; }
      if (expired()) return { ok: false, message };
      this.#updateHold ??= holdNewClaims(data);
      for (const socket of this.#unlocking) socket.destroy();
      const savedStatus = () => this.#savedStatus(entry, stop.signal, until);
      while (!expired()) {
        const running = this.#running;
        const main = running && this.#networkOf(running) === "mainnet" ? running : null;
        const child = main?.child ?? this.#unconnectedChild?.child;
        const background = main?.background ?? (main || child ? null : this.#backgroundUnit());
        let resident = main !== null;
        let emptyRegistration = false;
        if (!main && background) {
          const state = await untilAborted(backgroundUnitState(background.manager, background.spec), stop.signal, null);
          if (state === null) { say(HANDOVER_WORDS.unknown); break; }
          resident = state === "running" || state === "idle";
          emptyRegistration = state === "idle" && liveService(data) === null;
        }
        if (expired()) break;
        if (!main && !child && (!resident || emptyRegistration)) {
          this.#updateHold ??= holdNewClaims(data);
          if (this.#resumingPaidBackground || (!recoveringStartup && (this.#starting || this.#leftovers))) {
            await this.#lookAgain(stop.signal);
            continue;
          }
          const status = inactiveClaims(data);
          if (status !== "offline" && status !== "idle") {
            say(HANDOVER_WORDS[status]);
            break;
          }
          // The claim markers can be idle even when a restored journal still owes work.
          const word = await savedStatus();
          if (word !== "idle") {
            say(word === "restoreConsent" ? HANDOVER_WORDS.restoreConsent : word === "decision" ? HANDOVER_WORDS.decision :
              word === "working" || word === "sending" || word === "refund" ? HANDOVER_WORDS.offlineJob : HANDOVER_WORDS.unknown);
            break;
          }
          if (background) {
            const state = await untilAborted(backgroundUnitState(background.manager, background.spec), stop.signal, null);
            if (state === null) { say(HANDOVER_WORDS.unknown); break; }
            if (state === "running" || (state === "idle") !== emptyRegistration) continue;
          }
          if (expired()) break;
          if (this.#running !== running || this.#unconnectedChild || this.#resumingPaidBackground ||
              (!recoveringStartup && (this.#starting || this.#leftovers))) continue;
          if (inactiveClaims(data) !== status) continue;
          if (emptyRegistration && background) {
            writeFileSync(join(data, "update-handover", "resume-background"), "", { mode: 0o600 });
            rotateEmptyRegistration(data, background.spec.name.slice(backgroundName(this.#deps.userDataPath, "mainnet").length));
            this.#ranBeforeUpdate = true;
          }
          this.#handedOver = true;
          return { ok: true };
        }
        const live = paidClaims(data);
        if (main) this.#showWaitingDecisions(main);
        const newer = newerWallet(data, this.#deps.desktopVersion);
        if (newer) { say(newerWalletMessage(newer)); break; }
        if (main && !this.#samePredecessor(main.background, live)) { say(HANDOVER_WORDS.unknown); break; }
        if (live.status === "older") {
          if (!main && child && this.#knownStartingChild(child) && !liveService(data)) {
            const status = await savedStatus();
            if (expired()) break;
            if (this.#unconnectedChild?.child !== child || liveService(data) !== null) continue;
            if (status !== "idle") {
              say(status === "restoreConsent" ? HANDOVER_WORDS.restoreConsent : status === "decision" ? HANDOVER_WORDS.decision :
                status === "working" || status === "sending" || status === "refund" ? HANDOVER_WORDS.offlineJob : HANDOVER_WORDS.unknown);
              break;
            }
            say(HANDOVER_WORDS.stopping);
            if (expired() || this.#unconnectedChild?.child !== child || liveService(data) !== null) continue;
            this.#ranBeforeUpdate = true;
            this.#stopDeadline = until;
            this.#updateStop = this.#stopUpdateChild(child, (this.#deps.updateStopWaitMs ?? UPDATE_STOP_WAIT_MS) * 2, until);
            if (!await untilAborted(this.#updateStop, stop.signal, false) || expired()) break;
            this.#updateStop = null;
            continue;
          }
          if (main?.updateStatus || (child && this.#knownStartingChild(child))) {
            say(HANDOVER_WORDS.checking);
            await this.#lookAgain(stop.signal);
            continue;
          }
          say(UPDATE_WAITS_FOR_MARKET);
          break;
        }
        const status = live.status === "idle" && main?.decisionReads ? "deciding" : live.status;
        if (status !== "idle") {
          say(HANDOVER_WORDS[status]);
          if (status === "restoreConsent" || (!main && (status === "decision" || status === "deciding"))) break;
          await this.#lookAgain(stop.signal);
          continue;
        }
        const { pid, generation } = live;
        const actual = background ? await untilAborted(background.manager.pid?.(background.spec) ?? Promise.resolve(null), stop.signal, null) : child?.pid;
        if (running !== this.#running) continue;
        if (expired() || !pid || actual !== pid || !generation) { say(HANDOVER_WORDS.unknown); break; }
        if (main?.background && main.instance.id.includes(":unknown:")) {
          const refreshed = await untilAborted(backgroundInstance(main.background.manager, main.background.spec), stop.signal, null);
          if (!refreshed || refreshed.id !== main.background.manager.kind + ":" + pid) { say(HANDOVER_WORDS.unknown); break; }
          main.instance = refreshed;
          continue; // Repeat the fenced idle and identity reads after the refresh.
        }
        if (main?.background && main.instance.id !== main.background.manager.kind + ":" + pid) { say(HANDOVER_WORDS.unknown); break; }
        const grace = (this.#deps.updateStopWaitMs ?? UPDATE_STOP_WAIT_MS) * 2;
        let handle: WalletProcess | undefined;
        let undo: (() => void) | undefined;
        let committed = false;
        let exited = false;
        let registered = false;
        const forget = () => {
          if (!main || this.#running !== main) return;
          this.#deps.sharedReads?.detach();
          this.#running = null;
          main.owner.close();
          for (const client of main.agents.values()) void client.then(c => c.close()).catch(() => {});
        };
        try {
          if (background) {
            if (!main && generation !== checkedGeneration && entry.sha256 && isValidVersion(this.#deps.desktopVersion)) {
              const refusal = await this.#checkUnopenedWallet(entry.sha256, generation, until, stop.signal);
              if (refusal) { say(refusal); break; }
            }
            if (this.#pinning?.generation === generation) await untilAborted(this.#pinning.done, stop.signal, undefined);
            stop.signal.throwIfAborted();
            const owner = newerWallet(data, this.#deps.desktopVersion);
            if (owner) { say(newerWalletMessage(owner)); break; }
            const pin = (this.#paidPin?.generation === generation && !this.#paidPin.handle.closed ? this.#paidPin.handle : null);
            const target = { pid, generation, lock: servicePidFile(data), socket: marketSocketPath(this.#deps.userDataPath, "mainnet"), until, grace };
            handle = pin ? await pin.bind(target, stop.signal) : await this.#deps.bindUpdateProcess?.(target, stop.signal);
            if (!handle) { say(HANDOVER_WORDS.unknown); break; }
          }
          if (expired()) break;
          say(HANDOVER_WORDS.stopping);
          if (expired()) break;
          const latest = serviceGeneration(data);
          if (running !== this.#running || (latest?.generation !== generation || latest.pid !== pid)) { say(HANDOVER_WORDS.unknown); break; }
          const final = paidClaims(data);
          if (final.generation !== generation || (main && !this.#samePredecessor(main.background, final))) { say(HANDOVER_WORDS.unknown); break; }
          if (final.status !== "idle" || main?.decisionReads) continue;
          const owner = newerWallet(data, this.#deps.desktopVersion);
          if (owner) { say(newerWalletMessage(owner)); break; }
          if (background) {
            writeFileSync(join(data, "update-handover", "resume-background"), "", { mode: 0o600 });
            retiringRegistration(data, pid, generation);
            registered = true;
          }
          undo = retireWallet(data, generation);
          if (expired()) break;
          if (main) this.#releasing.add(main);
          this.#ranBeforeUpdate = true;
          committed = true;
          // Both graceful stop and fallback address this same kernel handle.
          this.#stopDeadline = until;
          const stopping = handle ? handle.stop() : this.#stopUpdateChild(child!, grace, until);
          this.#updateStop = stopping;
          const done = await untilAborted(this.#updateStop, stop.signal, false);
          if (!done || expired()) break;
          // A kernel exit can precede the service manager reaping its process.
          while (!expired() && serviceGeneration(data)?.generation === generation) await this.#lookAgain(stop.signal);
          if (expired() || liveService(data) !== null) break;
          exited = true;
          forget();
          if (background) rotateRegistration(data);
          this.#updateStop = null;
        } finally {
          const released = handle?.release();
          if (!exited) {
            // A timed-out process cannot keep admissions closed forever. Before
            // reopening its generation, wait for the sender to lose its authority.
            const disarmed = handle ? released : committed ? this.#updateStop : undefined;
            void Promise.resolve(disarmed).then(async () => {
              undo?.();
              const current = serviceGeneration(data);
              if (registered && current?.generation === generation) cancelRegistration(data, generation);
              if (main) this.#releasing.delete(main);
              if (committed && current?.generation !== generation) {
                forget();
                if (background) rotateRegistration(data);
                if (!this.#updateHold && !this.#stopped && !this.#handedOver) {
                  await this.#collectRegistration();
                  if (this.#network === "mainnet") await this.ensureStarted();
                  else await this.#resumePaidBackground();
                }
              }
            }).catch(error => this.#deps.log(`market: could not finish wallet stop cleanup (${String(error)})`));
          }
        }
        this.#handedOver = true;
        this.#set("error", UPDATING_LINE);
        return { ok: true };
      }
    } catch { say(HANDOVER_WORDS.unknown); }
    finally {
      clearTimeout(timer);
      cancelled?.removeEventListener("abort", cancel);
      this.#checkingUpdate = false;
      this.#handoverAbort = undefined;
      if (!this.#handedOver && (install || !this.#installWaiters.size)) void this.resumeAfterUpdate();
    }
    return { ok: false, message };
  }

  // Installation can run before Market has connected. A PID and an idle
  // journal alone do not identify a wallet version. Never unlock or adopt it.
  async #checkUnopenedWallet(pin: string, generation: string, until: number, signal: AbortSignal) {
    const base = join(this.#deps.userDataPath, "wallet");
    const data = join(base, "mainnet");
    const socket = marketSocketPath(this.#deps.userDataPath, "mainnet");
    const { suffix } = registration(data);
    const later = new Map<string, string>(laterReleases(pin, this.#deps.desktopVersion).map(([v, digest]) => [digest, v]));
    const pins = new Set([...later.keys(), pin, ...WALLET_RELEASES.map(([, digest]) => digest),
      ...(suffix ? [] : [LEGACY_WALLET_SOCKET_DIGEST, ""])]);
    const secret = this.#deps.unlockSecret();
    try {
      for (const digest of pins) {
        if (signal.aborted || Date.now() >= until) break;
        try {
          const opened = await openBackgroundWallet({
            socketPath: unlockSocketPath(socket, digest + suffix), unlockSecret: secret, serverKeyFile: unlockServerKeyFile(base),
            reconnectOnly: true, startup: () => { throw new Error("Cannot start a wallet during installation."); },
            timeoutMs: Math.min(READY_TIMEOUT_MS, until - Date.now()),
          });
          const live = serviceGeneration(data);
          const unit = this.#backgroundUnit();
          if (signal.aborted || opened.socket !== socket || registration(data).suffix !== suffix ||
              live?.generation !== generation || (unit?.manager.pid && await unit.manager.pid(unit.spec) !== live.pid) ||
              paidClaims(data).generation !== generation) break;
          const version = later.get(digest);
          return version ? newerWalletMessage(version) : null;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ECONNREFUSED") break;
        }
      }
      return HANDOVER_WORDS.unknown;
    } finally { secret.fill(0); }
  }

  #knownStartingChild(child: ChildProcess): boolean {
    const startup = this.#unconnectedChild;
    const reader = this.#readerEntry;
    return startup?.child === child && !!reader && startup.entry.file === reader.file &&
      startup.entry.sha256 === reader.sha256 && startup.entry.kind === reader.kind;
  }

  async #savedStatus(entry: MarketServiceEntry, signal: AbortSignal, until: number) {
    const read = await execFileAsync(this.#deps.resolveNode(), [...walletArguments(entry), "update-status",
      "--data-dir", join(this.#deps.userDataPath, "wallet")], { signal, timeout: Math.max(1, until - Date.now()),
      env: this.#deps.serviceEnv(), maxBuffer: 256, windowsHide: true }).catch(() => null);
    return read?.stdout.trim() ?? "unknown";
  }

  async #pinPaidWallet(socket: string, connection?: WalletPeer["connection"]): Promise<void> {
    if (!this.#deps.pinUpdateProcess) return;
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    if (!paidClaims(data).generation) return;
    const peer = serviceGeneration(data);
    if (!peer || (this.#paidPin?.generation === peer.generation && !this.#paidPin.handle.closed)) return;
    if (this.#pinning?.generation === peer.generation) return this.#pinning.done;
    const done = this.#deps.pinUpdateProcess({ ...peer, lock: servicePidFile(data), socket, connection }).then(async handle => {
      if (this.#stopped || serviceGeneration(data)?.generation !== peer.generation) { await handle.close(); return; }
      void this.#paidPin?.handle.close();
      this.#paidPin = { generation: peer.generation, handle };
    }).catch(() => {});
    const attempt = this.#pinning = { generation: peer.generation, done };
    try { await done; } finally { if (this.#pinning === attempt) this.#pinning = null; }
  }

  #backgroundUnit(): Running["background"] {
    const manager = this.#deps.background?.();
    return manager ? { manager, spec: this.#unitOf("mainnet") } : null;
  }

  async #stopUpdateChild(child: ChildProcess, grace: number, until: number): Promise<boolean> {
    const exit = childInstance(child).gone.then(() => true);
    child.stdin?.end();
    const force = setTimeout(() => child.kill("SIGKILL"), Math.min(grace, Math.max(1, until - Date.now() - 50)));
    try { return await untilAborted(exit, AbortSignal.timeout(Math.max(1, until - Date.now())), false); }
    finally { clearTimeout(force); }
  }

  /** Check the previous name without stopping it. A successor can take it after any status query. */
  async #collectRegistration(): Promise<boolean> {
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    const row = registration(data);
    if (row.abandoned === undefined) return true;
    const background = this.#backgroundUnit();
    if (!background || row.abandoned === row.suffix) return false;
    const manager = background.manager;
    if (manager.kind === "systemd" || manager.kind === "launchd") {
      const spec = { ...background.spec, name: backgroundName(this.#deps.userDataPath, "mainnet") + row.abandoned };
      const previous = await backgroundUnitState(manager, spec).catch(() => null);
      if (previous === null || previous === "running") return false;
    }
    collectedRegistration(data, row.abandoned);
    return true;
  }

  /** Restart a paid service that was earning while the panel showed practice. */
  #resumePaidBackground(): Promise<void> {
    this.#resumingPaidBackground ??= this.#openPaidBackground().finally(() => { this.#resumingPaidBackground = null; });
    return this.#resumingPaidBackground;
  }

  async #openPaidBackground(): Promise<void> {
    const base = join(this.#deps.userDataPath, "wallet");
    const flag = join(base, "mainnet", "update-handover", "resume-background");
    if (this.#updateHold || !existsSync(flag)) return;
    const newer = newerWallet(join(base, "mainnet"), this.#deps.desktopVersion);
    if (newer) { this.#set(this.#status, newerWalletMessage(newer)); return; }
    if (this.#network === "mainnet") return; // Its normal startup clears the flag.
    if (!this.#backgroundAllowed("mainnet")) {
      this.#set(this.#status, "Switch Market to real money to resume earning after the update.");
      return;
    }
    const manager = this.#deps.background?.();
    const entry = this.#deps.resolveService();
    if (!manager || !entry) return;
    const socket = marketSocketPath(this.#deps.userDataPath, "mainnet");
    try {
      this.#doorOpen = await this.#deps.keyDoorReady?.() === true;
      const { spec, state } = await this.#startupRegistration(manager, this.#deps.resolveNode(), base, entry, "mainnet");
      if (state === "no-manager") throw new Error("No service manager.");
      if (state === "inactive") {
        if (this.#updateHold || this.#stopped) return;
        if (await this.#walletStartBlocked("mainnet", this.#deps.resolveNode(), entry) || this.#updateHold || this.#stopped) throw new Error("The wallet may still be running.");
        if (!existsSync(join(base, "mainnet", "vault.json"))) throw new Error("Missing wallet for saved work.");
        await manager.start(spec);
      }
      const secret = this.#deps.unlockSecret();
      try {
        const opened = await this.#openBackground(spec, secret, base, [], "mainnet", true);
        if (opened.socket === socket && !paidClaims(join(base, "mainnet")).retiring) {
          const paid = serviceGeneration(join(base, "mainnet"));
          if (!paid) throw new Error("Missing paid wallet process.");
          const connection = walletConnection(() => connectWallet({ socketPath: socket, token: opened.ownerToken }));
          const owner = await connection.result;
          try {
            if (serviceGeneration(join(base, "mainnet"))?.generation !== paid.generation) throw new Error("The paid wallet changed.");
            if (opened.mark) this.#keepConnectionMark(spec, opened.mark);
            this.#paidBackground = { manager, spec, ...paid };
            await this.#pinPaidWallet(socket, connection.socket);
            if (this.#doorOpen && !this.#stopped && !this.#updateHold && this.#expectedEarning() === "open")
              await atMost(this.#checkRoom(owner, { ready: true }), CONTROL_DEADLINE_MS);
          } finally { owner.close(); }
          rmSync(flag, { force: true });
        }
      } finally { secret.fill(0); }
    } catch { this.#set(this.#status, "Switch Market to real money to resume earning after the update."); }
  }

  async resumeAfterUpdate(replacement = false): Promise<void> {
    const hold = this.#updateHold;
    if (!hold) return this.#resumeLegacyUpdate();
    if (this.#updateStop) {
      // The helper has its own deadline even when its Desktop disappears.
      const remaining = Math.max(1, this.#stopDeadline - Date.now());
      await untilAborted(this.#updateStop, AbortSignal.timeout(remaining), false);
    }
    if (this.#updateHold !== hold || (replacement && this.#installWaiters.size)) return;
    this.#updateStop = null;
    this.#handedOver = false;
    hold();
    this.#updateHold = null;
    if (this.#running) this.#showWaitingDecisions(this.#running);
    const restart = this.#ranBeforeUpdate;
    this.#ranBeforeUpdate = false;
    if (restart && !this.#stopped) {
      await this.#collectRegistration();
      if (this.#updateHold || this.#installWaiters.size) { this.#ranBeforeUpdate = true; return; }
      if (this.#network === "sandbox") await this.#resumePaidBackground();
      else await this.ensureStarted();
    }
  }

  /**
   * The person opened the app again while quitting waited: the agents whose
   * Earns quitting switched off take jobs again, as the person left them.
   * Never throws.
   */
  resumeAfterQuit(): void {
    this.#quitHold?.();
    this.#quitHold = null;
    if (!this.#quitting) return;
    this.#quitting = false;
    void this.#restoreWhenFree();
  }

  /**
   * Start real money again with a fresh start-up line. One in the background
   * is stopped first, and must really be gone; when it is not, this app
   * connects to it again as it is and says it could not.
   */
  async #restartRealMoney(running: Running, earningChange = false): Promise<boolean> {
    if (this.#running !== running) return false;
    const background = running.background;
    await this.#shutdown(earningChange);
    if (background !== null) {
      await background.manager.stop(background.spec).catch((error) => {
        this.#deps.log(`market: the background wallet did not stop (${String(error)})`);
      });
      if (await background.manager.running(background.spec).catch(() => true)) {
        this.#deps.log("market: the background wallet is still running; connecting to it again as it is");
        this.#restarts = 0;
        await this.ensureStarted();
        return false;
      }
    }
    // That wallet is gone: no On of its is on its way any more, and what one did, the next one's overview shows.
    if (background && running.staleConnection) this.#connectionRestarted = true;
    this.#onsOnTheirWay.clear();
    this.#restarts = 0;
    await this.ensureStarted();
    return this.#running !== null;
  }

  /** Keep Core and the job room available until a host-managed wallet confirms
   * exit. A background wallet stays up under its own claim fence. */
  async beforeCoreShutdown(): Promise<{ stopCore: boolean; release: () => void }> {
    this.#coreClosing = true;
    const data = join(this.#deps.userDataPath, "wallet", "mainnet");
    let release = () => {};
    try {
      const ownedChild = () => this.#unconnectedChild?.child ??
        (this.#running && this.#networkOf(this.#running) === "mainnet" ? this.#running.child : null);
      if (!ownedChild()) await this.#starting?.catch(() => undefined);
      const child = ownedChild();
      if (child && this.#unconnectedChild?.child === child && !this.#readerEntry) await this.prepareUpdateCapability();
      let modern = paidClaims(data).generation !== undefined || (!!child && this.#knownStartingChild(child));
      if (modern) release = holdNewClaims(data);
      this.#handoverAbort?.abort();
      if (child) {
        if (!modern && this.#legacyInstall) await this.#legacyInstall;
        const grace = (this.#deps.updateStopWaitMs ?? UPDATE_STOP_WAIT_MS) * 2;
        const stopIdle = () => this.#stopUpdateChild(child, grace, Date.now() + (this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS));
        if (!modern) this.#quitting = true;
        while (child.exitCode === null && child.signalCode === null) {
          const claims = paidClaims(data);
          if (!modern && claims.generation && claims.pid === child.pid) {
            release = holdNewClaims(data);
            modern = true;
            continue;
          }
          if (claims.pid === child.pid && claims.status === "idle") {
            if (!await stopIdle()) return { stopCore: false, release };
            break;
          }
          if (modern && claims.generation && claims.pid === child.pid) {
            // EOF closes admissions. The wallet owns the checkpoint until its journal is durable.
            if (!child.stdin?.writableEnded) child.stdin?.end();
          } else if (modern && this.#knownStartingChild(child) && liveService(data) === null) {
            const until = Date.now() + (this.#deps.quitWaitMaxMs ?? QUIT_WAIT_MAX_MS);
            const word = await this.#savedStatus(this.#readerEntry!, AbortSignal.timeout(Math.max(1, until - Date.now())), until);
            if (word === "idle" && this.#knownStartingChild(child) && liveService(data) === null) {
              if (!await stopIdle()) return { stopCore: false, release };
              break;
            }
          } else if (!modern && this.#running?.child === child &&
              (this.#handedOver || await this.#quitLook(new AbortController().signal) === "drained")) {
            if (!await stopIdle()) return { stopCore: false, release };
            break;
          }
          await new Promise(resolve => setTimeout(resolve, this.#deps.earningLookMs ?? 1000));
        }
      }
      while (liveService(data) !== null) {
        const claims = paidClaims(data);
        // This generation has no safe admission fence. Its executor still
        // needs the daemon after Desktop closes.
        if (claims.status === "older" || claims.status === "unknown") return { stopCore: false, release };
        if (claims.status === "idle" || claims.status === "deciding") break;
        // A saved owner decision needs no running Core. Check all agents:
        // the summary may put one seller's decision before another's work.
        if ((claims.status === "decision" || claims.status === "restoreConsent") && onlySavedDecisions(data)) break;
        await new Promise(resolve => setTimeout(resolve, this.#deps.earningLookMs ?? 1000));
      }
      return { stopCore: true, release };
    } catch { return { stopCore: false, release }; }
  }

  async #shutdown(earningChange = false): Promise<void> {
    await this.#starting?.catch(() => undefined);
    // A service change waiting for a yes belongs to the wallet that is going away.
    this.offers.dropAsks(earningChange);
    const running = this.#running;
    this.#deps.sharedReads?.detach();
    this.#running = null;
    if (running === null) {
      if (this.#unconnectedChild) await this.#stopChild(this.#unconnectedChild.child, true);
      return;
    }
    running.owner.close();
    for (const connection of running.agents.values()) {
      void connection.then((client) => client.close()).catch(() => undefined);
    }
    // A wallet in the background keeps running: that is what it is for.
    const child = running.child;
    if (child !== null) await this.#stopChild(child, this.#networkOf(running) === "mainnet");
  }

  async #stopChild(child: ChildProcess, paid: boolean): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (paid) {
      // Only the update stop has proved this generation idle. On quit the
      // detached wallet owns its paid checkpoint and exits on stdin EOF.
      child.stdin?.end();
      if (this.#stopped) {
        child.unref();
        child.stdout?.destroy();
        child.stderr?.destroy();
      } else await childInstance(child).gone;
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
      }, STOP_TIMEOUT_MS);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      // Closing stdin is the service's signal to stop cleanly.
      child.stdin?.end();
    });
  }

  /**
   * Stop for good (app quit). An agent that takes jobs keeps at it in the
   * background: the app stops Core's daemon first, so the agents whose Earns
   * quitting switched off take jobs again only now, each job starting Core's
   * daemon for itself. A wallet this app runs ends here, and its agents take
   * jobs again at its next start (`wallet/paused.json`).
   */
  async stop(): Promise<void> {
    clearTimeout(this.#capabilityRetry);
    this.workerSetup.close();
    this.#catalog?.close();
    this.#catalog = undefined;
    this.#stopped = true;
    this.#deps.sharedReads?.stop();
    this.#forgetDisplayPrice();
    const wasHandingOver = this.#checkingUpdate || this.#updateHold !== null;
    this.#handoverAbort?.abort();
    void this.#paidPin?.handle.close();
    this.#paidPin = null;
    // A download stops with the app; what came is kept for the next one.
    this.#deps.agentRooms?.stop();
    this.#roomDownload?.controller.abort();
    this.#roomRecheck?.abort();
    if (this.#walletUpdate.timer !== null) clearTimeout(this.#walletUpdate.timer);
    this.#walletUpdate.timer = null;
    if (this.#agencLimitTimer !== null) clearTimeout(this.#agencLimitTimer);
    this.#agencLimitTimer = null;
    this.#unsubscribePolicy?.();
    this.#deps.clientPolicy?.stop();
    if (this.#restoreTimer !== null) clearTimeout(this.#restoreTimer);
    this.#restoreTimer = null;
    await this.#starting?.catch(() => undefined);
    const running = this.#running;
    if (running !== null && !wasHandingOver) {
      if (this.#networkOf(running) === "mainnet") this.#listUnsure();
      // The resident wallet gets the seller's intent back below, but this
      // Desktop can no longer authenticate a local room (roomWalletPid).
      if (running.background && running.checksRoom && !running.update && this.#networkOf(running) === "mainnet")
        await atMost(this.#checkRoom(running.owner, { ready: false }), 500);
      if (running.background !== null && this.#paused.size > 0) {
        this.#quitting = false;
        this.#replacing = false;
        await this.#restoreAdmissions(running, RELEASE_ASK_MS).catch((error: unknown) => {
          this.#deps.log(`market: could not switch Earns back on at quit (${String(error)})`);
        });
      }
      await this.#release(running);
    }
    await this.#shutdown();
    this.#quitHold?.();
    this.#quitHold = null;
  }
}
