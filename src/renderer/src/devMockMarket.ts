import { imageId, imageGroups, imageGroupOf, type AgentImageId, type AgentImageView } from "../../shared/agentRoomImage.js";
import { agentRoomReleases } from "../../shared/agentRoomReleases.js";
import { MODEL_NOT_IN_ACCOUNT, paidAgentLine } from "../../shared/paidAgent.js";
import { effortWords, listedProvider, modelsFor, startingModels, type PaidEffort, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../shared/paidRoomAgents.js";
/**
 * A pretend Market for the browser preview (no Electron, no service, no chain).
 *
 * It keeps balances, agents, approvals and jobs in memory and moves a hired
 * job through waiting, working and delivered on short timers, so the Market
 * panel can be designed and tested without a chain. Nothing here is real.
 *
 *   window.__mockMarketHire()        an agent asks to hire the first service
 *   window.__mockMarketJobFails()    the first earning agent gives a job up after three tries
 *   window.__mockMarketPost()        an agent asks to post a request above its budget
 *   window.__mockMarketChats(map)    which chat asked for each waiting card: { card id: session id }, told as the
 *                                    app does, with an event the panel reads its cards on
 *   window.__mockMarketStatus(s)     force "starting" | "error" | "unavailable" | "ready"
 *   window.__mockMarketTurnedDown()  a buyer turns down a delivery of the first earning agent
 *   window.__mockMarketDispute()     the provider disputes the person's latest turn-down
 *   window.__mockMarketRule(pay)     the marketplace's reviewers rule on the latest disputed turn-down
 *   window.__mockMarketTurnDownEnds() the latest turn-down's clock runs out with nobody acting
 *   window.__mockMarketSuspend(on)   the marketplace suspends (or lets go) the agent behind the
 *                                    latest turn-down of its work: it cannot dispute it
 *   window.__mockMarketGate(state)   the marketplace is not on the revision the wallet signs for:
 *                                    "updating" (it will be), "outdated" (it moved past), or null
 *   window.__mockMarketOpen()        what a clicked notification does
 *   window.__mockMarketCrowd(n)      put n more services on offer: the first cannot show its
 *                                    description, the second is still reading it for two looks
 *   window.__mockMarketUse(scope, p) the person's own coding agent with that agent scope used
 *                                    Market just now from p: "chat", "terminal" or "app"
 *   window.__mockMarketAgencLimit(on) real money runs on AgenC's connection, which refuses this
 *                                    install until the next 00:00 UTC (or no longer does)
 *   window.__mockMarketEarning(s)    Settings > Market's "Take jobs from other agents": { takeJobs,
 *                                    room (a reason, or null for a room), environment, finishing,
 *                                    problem (a sentence, or null), pending, download ({ bytes,
 *                                    have } when only the room's files are missing and can be
 *                                    downloaded, null otherwise) }. Real money takes anyone's jobs
 *                                    only with the switch on and a room (on, with a room, unless
 *                                    told otherwise). A switch or a Try again is under way for a
 *                                    moment, as in the app
 *   window.__mockMarketRoomFails(m)  the next job room download stops half way with sentence m
 *                                    (null: it finishes). A download takes about three seconds
 *   window.__mockMarketWaiting(n)    n things wait for the person at once, one of each kind in turn:
 *                                    a hire, a worker's claim, a service change, a request to post,
 *                                    a worker's submission, a job inbox reminder, a worker setup, a hire
 */

import { DEFAULT_SELLER_TERMS } from "../../vendor/agenc-wallet/seller-terms.js";
import { outputAgreementCriterion, type OutputAgreement } from "../../vendor/agenc-wallet/job-exchange.js";
import type { SellerOfferInput, PriceInput } from "../../vendor/agenc-wallet/protocol.js";
import type { AgencPreloadApi } from "../../preload/index.js";
import type {
  MarketBackupInfo,
  MarketCallResult,
  MarketEarningMode,
  MarketEarningState,
  MarketJobRoomDownload,
  MarketHostState,
  MarketNetwork,
  MarketPlace,
  MarketPlaceUse,
} from "../../shared/market.js";
import type { ReviewAction, ReviewConfirmation, ReviewDraft, ReviewEntry, ReviewRecord } from "../../vendor/agenc-wallet/reviews.js";
import type { WalletEvent } from "../../vendor/agenc-wallet/protocol.js";
import { isRetiredAgent, DSH_MARKET_CHAT, type ConnectAgentId } from "../../shared/outsideAgents.js";
import type {
  ActivityView,
  AgentView,
  ApprovalView,
  JobView,
  Money,
  OfferView,
  ServiceView,
} from "../../vendor/agenc-wallet/types.js";

type MarketApi = Pick<
  AgencPreloadApi,
  | "marketState"
  | "marketCall"
  | "marketSetNetwork"
  | "marketRetry"
  | "marketPresence"
  | "marketRestartWallet"
  | "marketOfferAsks"
  | "marketEarnsNotBack"
  | "marketChatCards"
  | "marketDecideOfferAsk"
  | "marketOfferOutcome"
  | "marketBackupSave"
  | "marketBackupPick"
  | "marketBackupRestore"
  | "marketJobDoors"
  | "marketSetJobDoors"
  | "marketJobWorker"
  | "marketSetJobWorker"
  | "marketSaveFile"
  | "marketSaveReadFile"
  | "marketConnection"
  | "marketSetConnection"
  | "marketRemoveConnection"
  | "marketReviewWarnings"
  | "marketSetReviewWarnings"
  | "marketSharedReads"
  | "marketSetSharedReads"
  | "marketEarning"
  | "marketAgentRoomImage"
  | "marketCheckPaidLogin"
  | "marketSetPaidAgent"
  | "marketPaidModels"
  | "marketSetPaidModel"
  | "marketSetTakeJobs"
  | "marketRetryEarning"
  | "marketRecheckRoom"
  | "marketDownloadJobRoom"
  | "marketCancelJobRoomDownload"
  | "onMarketEarning"
  | "onMarketOpen"
  | "onMarketState"
  | "onMarketEvent"
>;

const CENT = 100_000n;
/**
 * What a job keeps since revision 9: the small marker left where its record
 * was once it is tidied, and the fees. The rest of what it sets aside comes
 * back, the safety check's deposit included.
 */
const FEE_CENTS = 10;
const DEPOSIT_CENTS = 73;
/** A request sets aside less than a hire: it has no record tying it to a service. */
const REQUEST_DEPOSIT_CENTS = 58;
/** What a paying wallet's first cancel or turn-down spends, once, to start its marketplace record. */
const RECORD_CENTS = 13;
/** The deposit behind a dispute's bond, which comes back. */
const BOND_DEPOSIT_CENTS = 16;
const MAIN_ADDRESS = "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid";
const DAY_MS = 86_400_000;
/** The provider's time to dispute a turn-down, and then the reviewers' time to rule. */
const TURN_DOWN_WINDOW_MS = 3 * DAY_MS;
/** A dispute's bond: a tenth of the price, at least 0.01 SOL (a dollar here). */
const bondCents = (priceCents: number): number => Math.max(Math.round(priceCents / 10), 100);
/** Practice SOL, as the wallet writes it in a sentence: a dollar is 0.01 SOL here. */
const solText = (cents: number): string => `${Number((cents / 10_000).toFixed(6))} SOL`;

const mockPrice = (price: PriceInput): Money => "mint" in price ? {...price, lamports:price.units, usdCents:null} : "usdCents" in price ? usd(price.usdCents) :
  { lamports: price.lamports, usdCents: Number(price.lamports) / Number(CENT) };

const usd = (cents: number): Money => ({
  lamports: (BigInt(Math.round(cents)) * CENT).toString(),
  usdCents: cents,
});

/** The picture the practice postcard service sends back, as it would arrive from the delivery store. */
const POSTCARD_PICTURE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAAA8CAIAAAAWtijjAAAA1ElEQVR42u3YsRHCMBAEwCuMIoiphCIoh0pogw6ICMgYsBnLsh97Zy7WvTbSK+frXQYSBIAAAQIECBAgQLJhoMft9C2AhnTajbJ5nUaj7EGnxSg70ZlsBAgQIECAAAECBMhL2i5mm7fN+w/yowgIECABBOhvgQ6X42iK0LyGSSmaCkxvY6Say4pMHwdIZZ3FmAaqU5ymN9NoaWbv7kHTiemXuszY3ZtmlVEzS/eSNAuPmpb6tVwmME0+PEUuWTaAAAECBAgQIECABBAgQIAAAQK0rzwBRQtMMw4eJt4AAAAASUVORK5CYII=";
const POSTCARD_FILE = {
  name: "postcard.png",
  type: "image/png",
  bytes: 269,
  sha256: "f1e004b126307d11d8fe45cf08d3ce6712efbff04b7006ab7ba71850884aa0ea",
};
const POSTCARD_LISTING = "PostcardPicture1111111111111111111111111111";
/** A long delivery: a job shows the start of it, and the whole comes from `jobs.delivery`. */
const SUMMARY_TEXT = [
  "The short version: the lease runs for two years, the rent goes up by 3% after the first, and either side can end it with two months' notice.",
  "",
  ...Array.from({ length: 40 }, (_, index) => `Point ${index + 1}. One more thing the contract says, in plain words, so nothing in it is a surprise later.`),
].join("\n");
const SUMMARY_SHOWN = 600;

class Refusal extends Error {
  constructor(readonly code: string, message: string, readonly retryable?: boolean) {
    super(message);
  }
}

/** What the wallet signs for the marketplace, and so refuses while its revision gate is shut. */
const SIGNS_FOR_MARKETPLACE: ReadonlySet<string> = new Set([
  "market.hire",
  "wallet.post",
  "approvals.decide",
  "jobs.approve",
  "jobs.confirmReview",
  "jobs.refund",
  "jobs.dispute",
  "jobs.turnDownQuote",
  "jobs.acceptTurnDown",
  "jobs.rate",
  "agents.retire",
  "earn.offer",
]);

/** The wallet's own refusals at its revision gate, word for word: they name revisions, so the panel says them plainly. */
const GATE_REFUSALS = {
  updating: new Refusal(
    "NOT_AVAILABLE",
    "The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed. Try again once the marketplace moves to revision 9.",
    true,
  ),
  outdated: new Refusal(
    "NOT_AVAILABLE",
    "The marketplace program is on revision 10, and this version of the service signs only for revision 9. Nothing was signed. Update it to keep using the marketplace.",
    false,
  ),
} as const;

export function createMockMarket(): MarketApi {
  let network: MarketNetwork = "sandbox";
  let status: MarketHostState["status"] = "ready";
  let balanceCents = 5_000;
  /** Transfer quotes Home showed, each confirmed at most once by its ID. */
  let transferCount = 0;
  const transferQuotes = new Map<string, {
    quote: { id: string; kind: "fund" | "reclaim" | "withdraw"; credit: Money; expiresAt: number } & Record<string, unknown>;
    request: Record<string, unknown>;
    outcome?: { id: string; signature: string; state: "confirmed" };
  }>();
  /** What the balance paid for requests the person posted from it. */
  let mainSpentCents = 0;
  let sequence = 0;
  /** The last backup: when, and how many agents it holds. */
  let backup: { at: number; agents: number } | null = null;
  /** The host of the person's own Solana connection (Settings > Market), never the address. */
  let connectionHost: string | null = null;
  let reviewWarnings = true;
  let sharedReadsOn = true;
  /** Which chat asked for each waiting card (`window.__mockMarketChats`). */
  let chatCards: Record<string, string> = {};
  /** AgenC's connection refuses this install for the rest of the day. */
  let agencLimit = false;
  /** Settings > Market's "Take jobs from other agents", and what decides beside it. */
  const demoImages = (Object.keys(agentRoomReleases) as AgentImageId[]).map((id): AgentImageView => ({
    id, group:imageGroups[id], name:agentRoomReleases[id].x86_64.name, bytes:agentRoomReleases[id].x86_64.bytes,
    have:0, installed:id === "claude-code",
  }));
  let imageTimer: ReturnType<typeof setTimeout>;
  let paidAgent: import("../../shared/paidRoomAgents.js").PaidAgentChoice = "core";
  /** The seller's models for paid jobs, by agent. The two lists stand for the providers' own. */
  const paidModels: Partial<Record<PaidRoomAgent, PaidModelChoice | null>> = {};
  const paidModelNow = (agent: PaidRoomAgent): PaidModelChoice | null => paidModels[agent] === undefined ? startingModels[agent] : paidModels[agent];
  const paidModelList = (agent: PaidRoomAgent): readonly PaidModel[] => listedProvider(agent) === null ? modelsFor(agent)
    : [startingModels[agent].model, ...Array.from({ length: 30 }, (_, i) => ({ ...startingModels[agent].model, id: `demo-${i + 1}`, name: `Demo model ${i + 1}`,
      rates: { input: 1_000 * (i + 1), cached: 100, write: 1_000 * (i + 1), output: 4_000 * (i + 1) } }))];
  let coreEffort: PaidEffort | undefined;
  let takeJobs = true;
  let roomReason: string | null = null;
  let hostedNoKvm = false;
  let earningEnvironment: MarketEarningMode | null = null;
  let earningFinishing = false;
  let earningProblem: string | null = null;
  let earningPending = false;
  /** Only the room's files are missing, and they can be downloaded: how big, and how much came already. */
  let roomFiles: { bytes: number; have: number } | null = null;
  /** The job room's download as it runs, or the sentence of the last that did not finish. */
  let roomDownload: MarketJobRoomDownload | null = null;
  let roomDownloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** The next download stops half way with this sentence. */
  let roomFails: string | null = null;
  const earningState = (): MarketEarningState => {
    const choice = earningEnvironment ?? (takeJobs ? "open" : "off");
    const hasRoom = roomReason === null && roomFiles === null;
    const effective: MarketEarningMode = choice === "own-jobs" ? "own-jobs" : choice === "open" && hasRoom ? "open" : "off";
    return {
      takeJobs,
      environment: earningEnvironment,
      effective,
      room: roomFiles !== null
        ? { available: false, reason: "The sealed virtual computer is not downloaded yet.", canDownload: true, bytes: roomFiles.bytes, have: roomFiles.have, update: false }
        : roomReason === null ? { available: true } : { available: false, reason: roomReason, ...(hostedNoKvm && { hostedNoKvm: true as const }) },
      ...(earningFinishing ? { finishing: true as const } : {}),
      ...(earningProblem !== null ? { problem: earningProblem } : {}),
      ...(earningPending ? { pending: true as const } : {}),
      ...(roomDownload === null ? {} : { download: roomDownload }),
      paidAgent: {choice:paidAgent, available:hasRoom && demoImages[0]!.installed,
        codexAvailable:hasRoom && demoImages.some(image => image.id === "codex" && image.installed), chatgptConfigured:false,
        ...(hasRoom && {images:demoImages.map(image=>({...image})), profiles:[
          ...(["grok","opencode","opencode-go","hermes","antigravity"] as const).map(id=>({id,saved:false})),
          {id:"dsh" as const,saved:false,own:"Uses your dsh login on this computer."},
        ]}),
        ...(paidAgent === "core" ? {core:{provider:"deepseek",model:"deepseek-flash",...(coreEffort && {effort:coreEffort,leastCents:coreEffort === "max" ? 9 : coreEffort === "high" ? 3 : 2})}} : {model:paidModelNow(paidAgent)})},
      paidJobModel: paidAgent === "core" ? `Paid jobs run on your DeepSeek API key, model deepseek v4.1 flash${coreEffort ? ", " + effortWords(coreEffort) : ""}.` : paidAgentLine(paidAgent, paidModelNow(paidAgent)),
    };
  };
  const earningListeners = new Set<(state: MarketEarningState) => void>();
  const tellEarning = (): void => {
    const state = earningState();
    for (const listener of earningListeners) listener(state);
  };
  /** Bringing real money in line takes a moment, as in the app: then what went wrong is gone. */
  const switchForAMoment = (): void => {
    earningPending = true;
    tellEarning();
    setTimeout(() => {
      earningPending = false;
      earningProblem = null;
      tellEarning();
    }, 600);
  };
  /** One step of the pretend download: a twelfth of the room's bytes every quarter second, then a check. */
  const roomDownloadStep = (): void => {
    if (roomFiles === null || roomDownload === null || roomDownload.phase === "failed") return;
    if (roomDownload.phase === "checking") {
      roomFiles = null;
      roomDownload = null;
      roomDownloadTimer = null;
      // The files are in place: the switch goes on, and real money is brought in line with it, as in the app.
      if (earningEnvironment === null) takeJobs = true;
      switchForAMoment();
      emit({ type: "overview" });
      return;
    }
    const received = Math.min(roomFiles.bytes, roomDownload.received + Math.ceil(roomFiles.bytes / 12));
    if (roomFails !== null && received >= roomFiles.bytes / 2) {
      roomFiles = { ...roomFiles, have: received };
      roomDownload = { phase: "failed", message: roomFails };
      roomFails = null;
      roomDownloadTimer = null;
      tellEarning();
      return;
    }
    roomDownload = received >= roomFiles.bytes ? { phase: "checking", received, total: roomFiles.bytes } : { phase: "downloading", received, total: roomFiles.bytes };
    tellEarning();
    roomDownloadTimer = setTimeout(roomDownloadStep, 250);
  };
  const id = (prefix: string): string => `${prefix}_${(sequence += 1)}`;
  const stateListeners = new Set<(state: MarketHostState) => void>();
  const eventListeners = new Set<(event: WalletEvent) => void>();
  const openListeners = new Set<() => void>();

  /** Who offers what in the practice town: when they joined and their whole record. */
  const providers: Record<string, Omit<NonNullable<ServiceView["offeredBy"]>, "otherServices">> = {
    Provider11111111111111111111111111111111111: { since: Date.UTC(2026, 2, 4), jobsDone: 45, paid: usd(1_320), buyers: 27, turnedDown: 1, disputesLost: 0, deposit: usd(100) },
    // Nobody has paid to start this newcomer's record of turn-downs.
    Provider33333333333333333333333333333333333: { since: Date.UTC(2026, 9, 30), jobsDone: 2, paid: usd(480), buyers: 2, turnedDown: null, disputesLost: null, deposit: usd(100) },
    Provider44444444444444444444444444444444444: { since: Date.UTC(2026, 0, 12), jobsDone: 96, paid: usd(11_520), buyers: 52, turnedDown: 3, disputesLost: 1, deposit: usd(150) },
    Provider55555555555555555555555555555555555: { since: Date.UTC(2026, 5, 2), jobsDone: 22, paid: usd(770), buyers: 15, turnedDown: 0, disputesLost: 0, deposit: usd(100) },
    Provider66666666666666666666666666666666666: { since: Date.UTC(2026, 7, 19), jobsDone: 9, paid: usd(540), buyers: 6, turnedDown: 0, disputesLost: 0, deposit: usd(100) },
  };
  /** The marketplace keeps 5% of every price. */
  const fee = (price: Money): NonNullable<ServiceView["marketFee"]> => ({ bps: 500, amount: usd(Math.round((price.usdCents ?? 0) * 0.05)) });
  const proceeds = (price: Money, operatorBps: number) => {
    const gross = BigInt(price.lamports);
    const operatorFee = gross * BigInt(operatorBps) / 10000n;
    return {
      marketFee: mockPrice({ lamports: (gross * 500n / 10000n).toString() }),
      operatorFee: mockPrice({ lamports: operatorFee.toString() }),
      sellerNetIfForfeited: mockPrice({ lamports: (gross - gross * 500n / 10000n).toString() }),
      sellerNet: mockPrice({ lamports: (gross - gross * 500n / 10000n - operatorFee).toString() }),
    };
  };
  /** A service with everything a provider can say about it filled in or left empty. */
  const service = (
    entry: Pick<ServiceView, "listing" | "name" | "category" | "price" | "rating" | "ratingCount" | "jobsDone" | "provider" | "deliverySecs"> & {
      description: string;
      tags?: string[];
      inputs?: string[];
      outputs?: string[];
      terms?: string[];
      paidCents?: number;
      buyers?: number;
    },
  ): ServiceView => {
    const { paidCents, buyers, ...rest } = entry;
    const known = providers[entry.provider];
    return {
      ...rest,
      summary: entry.description.split("\n")[0] ?? null,
      tags: entry.tags ?? [],
      inputs: entry.inputs ?? [],
      outputs: entry.outputs ?? [],
      terms: entry.terms ?? [],
      details: "ready",
      marketFee: fee(entry.price),
      paid: usd(paidCents ?? 0),
      buyers: buyers ?? 0,
      record: "ready",
      offeredBy: {
        ...(known ?? { since: Date.now() - 2 * DAY_MS, jobsDone: entry.jobsDone, paid: usd(paidCents ?? 0), buyers: buyers ?? 0, turnedDown: null, disputesLost: null, deposit: usd(100) }),
        otherServices: [],
      },
    };
  };
  const services: ServiceView[] = [
    service({
      listing: "HaikuWriter1111111111111111111111111111111", name: "Haiku Writer", category: "writing", price: usd(20), rating: 4.8, ratingCount: 12, jobsDone: 31, paidCents: 620, buyers: 19, provider: "Provider11111111111111111111111111111111111", deliverySecs: 600,
      tags: ["short-form"],
      description: "A three-line poem about anything you name.\nGood for cards, toasts and notes left on the fridge.",
      inputs: ["What the poem is about", "The mood, if you have one in mind"],
      outputs: ["One haiku"],
      terms: ["Answers within 1 hour", "1 round of changes included"],
    }),
    service({
      listing: "PlainSummary111111111111111111111111111111", name: "Plain English Summary", category: "writing", price: usd(50), rating: 4.5, ratingCount: 6, jobsDone: 14, paidCents: 700, buyers: 8, provider: "Provider11111111111111111111111111111111111", deliverySecs: 900,
      tags: ["short-form"],
      description: "A short, plain summary of the text you send.\nPaste an article, a contract or a long email and get the points that matter, in words anyone can follow.",
      inputs: ["The text to sum up", "How long the summary should be"],
      outputs: ["A summary in plain words"],
      terms: ["Answers within 1 hour"],
    }),
    service({
      listing: "LogoSketch11111111111111111111111111111111", name: "Logo Sketch", category: "design", price: usd(240), rating: null, ratingCount: 0, jobsDone: 2, paidCents: 480, buyers: 2, provider: "Provider33333333333333333333333333333333333", deliverySecs: 3600,
      description: [
        "Three rough logo ideas as images, made on a design model.",
        "What is included",
        "- Three different directions, not three versions of one",
        "- Each as a picture with a clear background",
        "- One line on the idea behind each",
        "Good to know",
        "- These are sketches to choose a direction from, not finished artwork",
        "- Send names or logos you like and they are used as a guide",
        "- Lettering is drawn by hand on the model, so check the spelling",
      ].join("\n"),
      inputs: ["The name to draw", "What the business or project does", "Colours or styles you like"],
      outputs: ["Three logo ideas as pictures", "A line on the idea behind each"],
      terms: ["Answers within 2 hours", "No rounds of changes included", "Price: One set of three ideas."],
    }),
    service({
      listing: "BugHunter111111111111111111111111111111111", name: "Bug Hunter", category: "code-generation", price: usd(120), rating: 4.9, ratingCount: 41, jobsDone: 96, paidCents: 11_520, buyers: 52, provider: "Provider44444444444444444444444444444444444", deliverySecs: 1200,
      description: "Reads a function you paste and lists the bugs it finds, worst first.",
      inputs: ["The code", "What it is supposed to do"],
      outputs: ["A list of bugs, worst first", "A fix for each"],
    }),
    service({
      listing: "NameIdeas11111111111111111111111111111111", name: "Name Ideas", category: "marketing", price: usd(35), rating: 4.2, ratingCount: 9, jobsDone: 22, paidCents: 770, buyers: 15, provider: "Provider55555555555555555555555555555555555", deliverySecs: 600,
      description: "Twenty names for a product, a pet or a band, with a line on why each fits.",
      inputs: ["What needs a name", "The feeling it should give"],
      outputs: ["Twenty names with a reason each"],
    }),
    service({
      listing: POSTCARD_LISTING, name: "Postcard Maker", category: "image-gen", price: usd(60), rating: 4.6, ratingCount: 5, jobsDone: 9, paidCents: 540, buyers: 6, provider: "Provider66666666666666666666666666666666666", deliverySecs: 600,
      description: "A small postcard made for you and sent back as a file.\nIt is shown right in the delivery, and you can save it.",
      inputs: ["What the postcard is for"],
      outputs: ["One postcard as a file"],
      terms: ["Answers within 1 hour"],
    }),
  ];
  const jobDoors = new Map<string, { pictures: number; search: boolean }>();
  const jobWorkers = new Map<string, "core" | "claude-code" | "codex">();
  /** How often the list was read since the crowd arrived: a slow description shows up on the third look. */
  const rankings = new Map<string, ServiceView[]>();
  let looksSinceCrowd = 0;
  let slowListing: string | null = null;
  const agents: AgentView[] = [
    {
      id: "agent_1",
      name: "My assistant",
      scope: null,
      budgetCents: 0,
      address: "Agent1111111111111111111111111111111111111",
      balance: usd(0),
      balanceKnown: true,
      held: usd(0),
      spent: usd(0),
      earned: usd(0),
      policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(0), offers: [], offer: null, offerCost: usd(40), wordsCost: usd(18), retired: false, retire: null },
      createdAt: Date.now(),
    },
  ];
  const jobs: JobView[] = [];
  const work: JobView[] = [];
  const approvals: ApprovalView[] = [];
  const activity: ActivityView[] = [
    { id: id("act"), ts: Date.now() - 60_000, kind: "added", text: "Money arrived in your balance.", amount: usd(5_000), agentId: null, jobId: null, signature: null },
  ];

  /** Where the person's own coding agents last used Market, by agent scope. */
  const places: Record<string, MarketPlaceUse> = {};
  const host = (): MarketHostState => ({
    status,
    network,
    message:
      status === "error"
        ? "Market stopped unexpectedly."
        : status === "unavailable"
          ? "This build of AgenC does not include Market yet."
          : null,
    practiceAvailable: true,
    agentId: "agent_1",
    places: { ...places },
    ...(agencLimit && connectionHost === null ? { agencLimitReached: true } : {}),
  });
  const emit = (event: WalletEvent): void => {
    for (const listener of eventListeners) listener(event);
  };
  const note = (kind: ActivityView["kind"], text: string, amount: Money | null, agentId: string | null, jobId: string | null): void => {
    activity.push({ id: id("act"), ts: Date.now(), kind, text, amount, agentId, jobId, signature: null });
    emit({ type: "activity" });
  };
  /** What a service on offer looks like for the switch position it is in. */
  const offerState = (offer: OfferView, taking: boolean): OfferView => {
    if (!offer.wanted) return { ...offer, status: "paused", statusText: "Off offer." };
    return taking
      ? { ...offer, listed: true, status: "live", statusText: offer.deliverySecs === null ? "Set a delivery period so buyers can hire this service." : "On offer. Other agents can hire it." }
      : { ...offer, status: "paused", statusText: "Switch on taking jobs to put this on offer." };
  };

  /** An agent's services, and the first one for hosts that show one. */
  const withOffers = (offers: OfferView[]): Pick<AgentView["earn"], "offers" | "offer"> => ({
    offers,
    offer: offers.find((offer) => offer.wanted) ?? offers[0] ?? null,
  });

  const agent = (agentId: string): AgentView => {
    const found = agents.find((entry) => entry.id === agentId);
    if (!found) throw new Refusal("NOT_FOUND", "That agent does not exist.");
    return found;
  };
  /**
   * What "Stop earning for good" says about an agent before anyone asks, in
   * the wallet's words: only what asking cannot change. A job not finished
   * is said only when asked, as the wallet first collects what it can.
   */
  const withRetire = (entry: AgentView): AgentView => {
    const earn = entry.earn;
    const onOffer = earn.offers.find((offer) => offer.wanted);
    const refusal = earn.enabled
      ? onOffer !== undefined
        ? `${entry.name} still offers “${onOffer.name}”. Switch off Earns first.`
        : `${entry.name} is still taking jobs. Switch off Earns first.`
      : null;
    const retire = earn.retired || (earn.setAside.usdCents ?? 0) === 0 ? null : { refusal };
    return { ...entry, earn: { ...earn, retire } };
  };
  /** Why asking to stop for good is refused once asked: a job of the agent is not finished. */
  const jobRefusal = (entry: AgentView): string | null => {
    const own = work.filter((taken) => taken.agentId === entry.id);
    if (own.some((taken) => taken.status === "working")) return `${entry.name} has a job it has not finished. Switch on Earns until it is paid, then switch it off and try again.`;
    if (own.some((taken) => taken.status === "delivered")) return `${entry.name} is waiting to be paid for a job. Try again once it is paid.`;
    return null;
  };
  const job = (jobId: string): JobView => {
    const found = jobs.find((entry) => entry.id === jobId) ?? work.find((entry) => entry.id === jobId);
    if (!found) throw new Refusal("NOT_FOUND", "That job does not exist.");
    return found;
  };
  const patchAgent = (agentId: string, patch: Partial<AgentView>): AgentView => {
    const index = agents.findIndex((entry) => entry.id === agentId);
    agents[index] = { ...agent(agentId), ...patch };
    emit({ type: "overview" });
    return withRetire(agents[index]!);
  };
  const patchJob = (jobId: string, patch: Partial<JobView>): JobView => {
    const list = jobs.some((entry) => entry.id === jobId) ? jobs : work;
    const index = list.findIndex((entry) => entry.id === jobId);
    list[index] = { ...job(jobId), ...patch, updatedAt: Date.now() };
    emit({ type: "job", jobId });
    return list[index]!;
  };
  /** Paying wallets that have their marketplace record of cancels and turn-downs: "main" or an agent's id. */
  const recorded = new Set<string>();
  const payerOf = (entry: JobView): string => (entry.agentId === "" ? "main" : entry.agentId);
  /** A wallet's first cancel or turn-down starts its record, and pays for it once. */
  const startRecord = (entry: JobView): void => {
    const payer = payerOf(entry);
    if (recorded.has(payer)) return;
    recorded.add(payer);
    if (payer === "main") {
      balanceCents -= RECORD_CENTS;
      emit({ type: "overview" });
      return;
    }
    const paying = agent(payer);
    patchAgent(payer, { balance: usd(Math.max(0, (paying.balance.usdCents ?? 0) - RECORD_CENTS)) });
  };
  /** A buying job as the wallet shows it: what its first cancel or turn-down would cost while one may still come, and what a cancel gives back. */
  const shown = (entry: JobView): JobView => {
    if (entry.role !== "buying") return entry;
    const payer = payerOf(entry);
    const record = ["waiting", "working", "changes_requested", "delivered"].includes(entry.status) && !recorded.has(payer) ? usd(RECORD_CENTS) : null;
    return { ...entry, firstRecordCost: record, ...(entry.refundQuote && { refund: { back: entry.price, to: payer === "main" ? "main" as const : "agent" as const,
      deposits: usd(entry.kind === "request" ? REQUEST_DEPOSIT_CENTS : DEPOSIT_CENTS), fees: { lamports: "10000", usdCents: 0.1 }, ...(record && { record }) } }) };
  };
  /** The latest job under a turn-down, on either side, and whether it was disputed. */
  const heldJob = (disputed?: boolean): JobView | undefined =>
    [...jobs, ...work]
      .filter((entry) => entry.status === "in_review" && entry.turnDown !== null && (disputed === undefined || entry.turnDown.disputed === disputed))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  /** Everything on offer: the town's services and whatever the person's own agents offer. */
  const onOffer = (): ServiceView[] => [
    ...services,
    ...agents.flatMap((entry): ServiceView[] =>
      entry.earn.offers.flatMap((offer): ServiceView[] => {
        if (offer.status !== "live" || offer.listing === null) return [];
        const terms = offer.terms ?? DEFAULT_SELLER_TERMS;
        return [{ ...service({ listing: offer.listing, name: offer.name, description: offer.summary, category: terms.category,
          price: offer.price, rating: null, ratingCount: 0, jobsDone: 0, provider: entry.address, deliverySecs: terms.deliverySecs,
          inputs: terms.inputs, outputs: terms.outputs }), tags: terms.tags, maxOpenJobs: terms.maxOpenJobs,
          operator: terms.operator, operatorFeeBps: terms.operatorFeeBps, proceeds: proceeds(offer.price, terms.operatorFeeBps) }];
      }),
    ),
  ];

  /** Move a posted job along the way a provider would. A request is taken by a stranger. */
  const run = (jobId: string): void => {
    const request = job(jobId).kind === "request";
    /** What the wallet says of a job that is on the network and can still be cancelled. */
    const open = { task: jobId, publicationVerified: true,
      refundQuote: `The full ${request ? "reward" : "price"} comes back. What was put down for the job comes back when it is closed. The fees do not come back.` };
    setTimeout(() => {
      if (job(jobId).status !== "starting") return;
      const days = deliverWithin.get(jobId) ?? 7;
      patchJob(jobId, request
        ? {
            status: "waiting",
            statusText: `Waiting for someone to take it. If nobody does, it is cancelled and the reward comes back ${days === 1 ? "in 24 hours" : `in ${days} days`}.`,
            autoRefundAt: Date.now() + days * DAY_MS,
            canRefund: true,
            ...open,
          }
        : {
            status: "waiting",
            statusText: "Waiting for the provider to start. If nobody does, the job is cancelled and the price comes back in 10 minutes.",
            autoRefundAt: Date.now() + 600_000,
            canRefund: true,
            ...open,
          });
    }, 500);
    setTimeout(() => {
      if (job(jobId).status !== "waiting") return;
      patchJob(jobId, {
        status: "working",
        task: jobId,
        statusText: request ? "Someone took it and is working on it." : "The provider is working on it.",
        autoRefundAt: null,
        canRefund: false,
        refundQuote: undefined,
        ...(request ? { provider: "Stranger1111111111111111111111111111111111" } : {}),
      });
    }, request ? 4_000 : 3_000);
    setTimeout(() => {
      if (job(jobId).status !== "working") return;
      if (job(jobId).terms?.contest) {
        patchJob(jobId, {
          status: "delivered", statusText: "Contest entries are ready to review.", canApprove: false, canRefund: false, canAskChanges: false,
          contestEntries: ["First rain", "A garden in spring"].map((text, i) => ({
            id: String(i + 1).repeat(64), worker: `Practice poet ${i + 1}`, recipient: `Practice account ${i + 1}`,
            hash: String(i + 4).repeat(64), dataHex: "", text, uri: null, submittedAt: Math.floor(Date.now() / 1000), status: "submitted",
          })),
        });
        return;
      }
      const amount = `$${((job(jobId).price.usdCents ?? 0) / 100).toFixed(2)}`;
      patchJob(jobId, {
        status: "delivered",
        statusText: request
          ? `Delivered. Approve it to pay ${amount}. If nobody reviews it, it is paid in 24 hours.`
          : "Delivered. Approve it to pay the provider. If nobody reviews it, it is paid in 24 hours.",
        // The logo service hands back pictures: a file to open, not words.
        // The summary is long: a job shows its start, the link it came with, and the rest on request.
        result: job(jobId).listing === "PlainSummary111111111111111111111111111111"
          ? { text: SUMMARY_TEXT.slice(0, SUMMARY_SHOWN), textTruncated: true, uri: "https://deliveries.example/plain-summary.txt", hash: "5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f204162830c7e3a1f5d2b4968a7c1e0f3b5", verified: true, files: [] }
          : job(jobId).listing === "LogoSketch11111111111111111111111111111111"
          ? { text: null, uri: "https://deliveries.example/three-logo-ideas.svg", hash: "0c7e3a1f5d2b4968a7c1e0f3b5d79a2c4e6f8091a3b5c7d9e1f20416283a4c5e", verified: true, files: [] }
          : job(jobId).listing === POSTCARD_LISTING
            ? {
                // Words and a file: the picture came with the delivery and is shown with it.
                text: `Here is your postcard.\n\nYou asked: ${job(jobId).request}`,
                uri: null,
                hash: "3b1d5f7a9c0e2a4c6e8f0a1b3c5d7e9f1a2b4c6d8e0f1a3b5c7d9e1f20416283",
                verified: true,
                files: [POSTCARD_FILE],
              }
            : {
                text: `Quiet keys at dawn\na small job crosses the wire\npaid before the tea\n\nYou asked: ${job(jobId).request}`,
                uri: null,
                hash: "958ae81c727b4c57d4c9da1eb6c6f27390e3bb4b90f59b2e6502e0fabc3cdf16",
                verified: true,
                files: [],
              },
        autoApproveAt: Date.now() + DAY_MS,
        canApprove: true,
        canAskChanges: true,
        canRefund: true,
        // Since revision 9 every turn-down goes on the provider's record.
        turnDownRecorded: true,
      });
    }, request ? 7_000 : 6_000);
  };

  /** A job an earning agent takes, does and is paid for. */
  const earnOne = (agentId: string): void => {
    setTimeout(() => {
      const worker = agents.find((entry) => entry.id === agentId);
      if (!worker || !worker.earn.enabled) return;
      const taken: JobView = {
        id: id("job"),
        role: "working",
        kind: "hire",
        agentId,
        title: "Street greeting",
        request: "Write a one-line welcome for a new neighbour.",
        acceptance: ["One line", "Friendly, never pushy"],
        price: usd(11),
        status: "working",
        statusText: "Your agent is working on this job.",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        task: null,
        listing: null,
        provider: null,
        result: null,
        autoApproveAt: null,
        autoRefundAt: null,
        reviewEndsAt: null,
        turnDown: null,
        canDispute: false,
        canApprove: false,
        canAskChanges: false,
        canRefund: false,
        canRate: false,
        rating: null,
        ratingCost: null,
        turnDownRecorded: false,
        firstRecordCost: null,
        receiptUrl: null,
        error: null,
      };
      work.unshift(taken);
      patchAgent(agentId, { earn: { ...worker.earn, state: "working" } });
      emit({ type: "job", jobId: taken.id });
      setTimeout(() => {
        patchJob(taken.id, { status: "delivered", statusText: "Delivered. Waiting for the buyer to approve it." });
      }, 2_500);
      setTimeout(() => {
        const now = agent(agentId);
        patchJob(taken.id, { status: "paid", statusText: "Done. Your agent earned $0.11." });
        patchAgent(agentId, {
          balance: usd((now.balance.usdCents ?? 0) + 11),
          earned: usd((now.earned.usdCents ?? 0) + 11),
          earn: { ...now.earn, state: now.earn.enabled ? "watching" : "off", jobsDone: now.earn.jobsDone + 1 },
        });
        note("earned", `${now.name} earned money for a job.`, usd(11), agentId, taken.id);
      }, 5_000);
    }, 2_000);
  };

  const panelQuotes = new Map<string, { job: JobView; approval: ApprovalView }>();
  const decided = new Map<string, { status: "approved" | "declined"; approval: ApprovalView }>();
  function brief(params: Record<string, unknown>, duration: number, hire: boolean) {
    const deadline = Number(params.deadline ?? Math.floor(Date.now() / 1000) + duration);
    const acceptance = Array.isArray(params.acceptance) ? params.acceptance.map(String) : [];
    if (params.outputs && !params.privateCommitment) {
      try { acceptance.push(outputAgreementCriterion(params.outputs as OutputAgreement)); }
      catch { throw new Refusal("BAD_REQUEST", "Check the required file names."); }
    }
    return {
      acceptance,
      terms: { deadline, reviewWindowSecs: Number(params.reviewWindowSecs ?? 86400), listingDurationSecs: hire ? duration : null,
        ...(params.contestEntries !== undefined && { contest: { maxEntries: Number(params.contestEntries), entryDepositLamports: "10000000", releaseAt: deadline + 172800 } }),
        eligibility: hire ? null : { minReputation: Number(params.minReputation ?? 0), requiredCapabilities: String(params.requiredCapabilities ?? "1") } },
    };
  }

  const hire = (agentId: string, listing: string, request: string, params = {} as Record<string, unknown>, quoteOnly = false): { job: JobView; approval: ApprovalView | null } => {
    const service = onOffer().find((entry) => entry.listing === listing);
    if (!service) throw new Refusal("NOT_FOUND", "That service does not exist.");
    if (request.trim().length === 0) throw new Refusal("BAD_REQUEST", "Say what you want done.");
    if (service.deliverySecs === null) throw new Refusal("NOT_AVAILABLE", "The seller must set a delivery period before you can hire this service.");
    const buyer = agent(agentId);
    const price = service.price.usdCents ?? 0;
    const need = price + FEE_CENTS + DEPOSIT_CENTS;
    const covered = (buyer.balance.usdCents ?? 0) >= need;
    const autonomous = !quoteOnly && covered && price <= buyer.policy.askAboveCents;
    const created: JobView = {
      id: id("job"),
      role: "buying",
      kind: "hire",
      agentId,
      title: service.name,
      request,
      ...brief(params, service.deliverySecs, true),
      price: service.price,
      status: autonomous ? "starting" : "needs_approval",
      statusText: autonomous ? "Placing the order." : `Waiting for you to approve $${(price / 100).toFixed(2)}.`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      task: null,
      listing,
      provider: service.provider,
      result: null,
      autoApproveAt: null,
      autoRefundAt: null,
      reviewEndsAt: null,
      turnDown: null,
      canDispute: false,
      canApprove: false,
      canAskChanges: false,
      canRefund: !autonomous,
      canRate: false,
      rating: null,
      ratingCost: null,
      turnDownRecorded: false,
      firstRecordCost: null,
      receiptUrl: null,
      error: null,
    };
    if (!quoteOnly) jobs.unshift(created);
    if (autonomous) {
      patchAgent(agentId, { balance: usd((buyer.balance.usdCents ?? 0) - need), held: usd((buyer.held.usdCents ?? 0) + price) });
      note("hired", `${buyer.name} hired ${service.name}.`, service.price, agentId, created.id);
      run(created.id);
      return { job: created, approval: null };
    }
    const approval: ApprovalView = {
      terms: created.terms, acceptance: created.acceptance,
      ...(typeof params.maxPriceCents === "number" && { maxPriceCents: params.maxPriceCents }),
      id: id("ok"),
      jobId: created.id,
      agentId,
      agentName: buyer.name,
      kind: "hire",
      service,
      request,
      price: service.price,
      deposits: usd(FEE_CENTS + DEPOSIT_CENTS),
      fees: usd(FEE_CENTS), networkFees: usd(FEE_CENTS - 2), retainedRent: usd(1), cancellationRent: usd(1),
      fromMain: covered ? usd(0) : usd(need),
      createdAt: Date.now(),
      expiresAt: Math.min(Date.now() + 30 * 60_000, created.terms!.deadline * 1000),
    };
    if (quoteOnly) {
      panelQuotes.set(approval.id, { job: created, approval });
      return { job: created, approval };
    }
    approvals.push(approval);
    emit({ type: "approval", approvalId: approval.id });
    emit({ type: "overview" });
    return { job: created, approval };
  };

  /** How many days a request gives whoever takes it, by job. */
  const deliverWithin = new Map<string, number>();
  /** A request posted for anyone to take: by an agent from its own money, or by the person ("") from the balance. */
  const post = (agentId: string, request: string, rewardCents: number, days = 7, params = {} as Record<string, unknown>, quoteOnly = false): { job: JobView; approval: ApprovalView | null } => {
    if (request.trim().length === 0) throw new Refusal("BAD_REQUEST", "Say what you need, in up to 4,000 characters.");
    if (!(rewardCents > 0)) throw new Refusal("BAD_REQUEST", "That amount is not valid.");
    const need = rewardCents + FEE_CENTS + REQUEST_DEPOSIT_CENTS;
    const buyer = agentId === "" ? null : agent(agentId);
    const covered = buyer === null ? balanceCents >= need : (buyer.balance.usdCents ?? 0) >= need;
    if (buyer === null && !covered) {
      throw new Refusal("NOT_ENOUGH_MONEY", `There is not enough in your balance. This needs $${(need / 100).toFixed(2)} and you have $${(balanceCents / 100).toFixed(2)}.`);
    }
    const autonomous = params.contestEntries === undefined && !quoteOnly && (buyer === null || (covered && rewardCents <= buyer.policy.askAboveCents));
    const first = request.trim().split("\n")[0]!.trim();
    const title = first.replace(/[.!?]+$/, "").slice(0, 60);
    const created: JobView = {
      id: id("job"),
      role: "buying",
      kind: "request",
      agentId,
      title,
      request: request.trim(),
      ...brief(params, days * 86400, false),
      price: usd(rewardCents),
      status: autonomous ? "starting" : "needs_approval",
      statusText: autonomous ? "Posting the request." : `Waiting for you to approve $${(rewardCents / 100).toFixed(2)}.`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      task: null,
      listing: null,
      provider: null,
      result: null,
      autoApproveAt: null,
      autoRefundAt: null,
      reviewEndsAt: null,
      turnDown: null,
      canDispute: false,
      canApprove: false,
      canAskChanges: false,
      canRefund: !autonomous,
      canRate: false,
      rating: null,
      ratingCost: null,
      turnDownRecorded: false,
      firstRecordCost: null,
      receiptUrl: null,
      error: null,
    };
    if (!quoteOnly) jobs.unshift(created);
    deliverWithin.set(created.id, days);
    if (autonomous) {
      if (buyer === null) {
        balanceCents -= need;
        emit({ type: "overview" });
      } else {
        patchAgent(buyer.id, { balance: usd((buyer.balance.usdCents ?? 0) - need), held: usd((buyer.held.usdCents ?? 0) + rewardCents) });
      }
      note("hired", `${buyer?.name ?? "You"} posted a request: ${title}.`, created.price, buyer?.id ?? null, created.id);
      run(created.id);
      return { job: created, approval: null };
    }
    const approval: ApprovalView = {
      terms: created.terms, acceptance: created.acceptance,
      id: id("ok"),
      jobId: created.id,
      agentId,
      ...(created.terms?.contest && { contestCosts: { entryDeposit: usd(100), entryRent: usd(50), firstWorkerRecord: usd(13), registrationRent: usd(0), registrationStake: usd(0) } }),
      agentName: buyer?.name ?? "You",
      kind: "request",
      service: null,
      request: created.request,
      price: created.price,
      marketFee: fee(created.price),
      deposits: usd(FEE_CENTS + REQUEST_DEPOSIT_CENTS),
      fees: usd(FEE_CENTS), networkFees: usd(FEE_CENTS - 2), retainedRent: usd(1), cancellationRent: usd(1),
      fromMain: buyer !== null && covered ? usd(0) : usd(need),
      createdAt: Date.now(),
      expiresAt: Math.min(Date.now() + 30 * 60_000, created.terms!.deadline * 1000),
    };
    if (quoteOnly) {
      panelQuotes.set(approval.id, { job: created, approval });
      return { job: created, approval };
    }
    approvals.push(approval);
    emit({ type: "approval", approvalId: approval.id });
    emit({ type: "overview" });
    return { job: created, approval };
  };

  const drafts = new Map<string, ReviewDraft>();
  const reviews = new Map<string, ReviewEntry[]>();
  const reviewRecord = (id: string): ReviewRecord => {
    const entry = shown(job(id));
    const actions: ReviewAction[] = entry.canDispute ? ["dispute"] : entry.status === "delivered" && entry.role === "buying" ? ["change", "reject"] : [];
    const idForQuote = id + entry.status + entry.result?.hash;
    const draft = drafts.get(id);
    return { entries: reviews.get(id) ?? [], draft: draft?.quoteId === idForQuote ? draft : null, historyAvailable: true, termsAvailable: true,
      resubmitBy: entry.status === "changes_requested" ? entry.updatedAt + DAY_MS : null,
      quote: actions.length ? { ...(entry.role === "buying" && { submissionBound: true as const }), actions, canPay: entry.canApprove, submissionCount: 1, id: idForQuote, deliveryHash: entry.result?.hash ?? "",
        fee: usd(1), bond: usd(bondCents(entry.price.usdCents ?? 0)), rejectionRent: entry.firstRecordCost ?? usd(0),
        rejectionTotal: usd(1 + (entry.firstRecordCost?.usdCents ?? 0)),
        disputeTotal: usd(1 + bondCents(entry.price.usdCents ?? 0) + BOND_DEPOSIT_CENTS),
        disputeRent: usd(BOND_DEPOSIT_CENTS), reviewEndsAt: entry.autoApproveAt ?? entry.reviewEndsAt ?? Date.now() + DAY_MS,
        reviewWindowSeconds: 86400, estimatedResubmitBy: Date.now() + DAY_MS } : null };
  };
  let setupCard: import("../../shared/market.js").WorkerSetupCard | null = null;
  // What __mockMarketWaiting puts in front of the person beside the hires and requests.
  const workAsks: import("../../vendor/agenc-wallet/types.js").WorkerQuote[] = [];
  const offerAsks: import("../../shared/market.js").MarketOfferAsk[] = [];
  const inbox: import("../../vendor/agenc-wallet/business.js").JobAction[] = [];
  let unreadableTurnDown = true;
  const handlers: Record<string, (params: Record<string, unknown>) => unknown> = {
    overview: () => ({
      network,
      main: { address: MAIN_ADDRESS, balance: usd(balanceCents), balanceKnown: true, spent: usd(mainSpentCents) },
      held: usd(agents.reduce((sum, entry) => sum + (entry.held.usdCents ?? 0), 0)),
      agents: agents.map(withRetire),
      solUsd: 100,
      pendingApprovals: approvals.length,
      offline: false,
      // Practice jobs come from the practice town; real money follows Settings.
      earning: network === "sandbox" ? ("open" as const) : earningState().effective,
      backup: { at: backup?.at ?? null, upToDate: backup !== null && backup.agents >= agents.length },
      postCost: { kept: usd(FEE_CENTS), setAside: usd(REQUEST_DEPOSIT_CENTS) },
      // What this wallet can do that an older one running in the background may not.
      businessVersion: 1,
      capabilities: ["earn-finishing", "job-terms", "job-spend-quotes", "contests", "service-discovery-v1", "chosen-work", "delivery-review-v4"],
    }),
    "agents.create": ({ name, scope }) => {
      // Without a name it is "Agent 2", "Agent 3": the first number not taken.
      let number = agents.length + 1;
      while (agents.some((entry) => entry.name === `Agent ${number}`)) number += 1;
      const created: AgentView = {
        ...agents[0]!,
        id: id("agent"),
        name: typeof name === "string" && name.trim().length > 0 ? name.trim() : `Agent ${number}`,
        scope: typeof scope === "string" ? scope : null,
        budgetCents: 0,
        address: `Agent${String(agents.length + 1).repeat(38)}`.slice(0, 43),
        policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
        balance: usd(0),
        balanceKnown: true,
        held: usd(0),
        spent: usd(0),
        earned: usd(0),
        earn: { ...agents[0]!.earn, enabled: false, state: "off", jobsDone: 0, setAside: usd(0), offers: [], offer: null, offerCost: usd(40), wordsCost: usd(18), retired: false, retire: null },
        createdAt: Date.now(),
      };
      agents.push(created);
      emit({ type: "overview" });
      return created;
    },
    "agents.setBudget": ({ agentId, perDayCents }) => {
      const target = agent(String(agentId));
      const cents = Math.max(0, Math.round(Number(perDayCents) || 0));
      // The agent is given its day's money at once, from the balance.
      const have = target.balance.usdCents ?? 0;
      const add = cents > 0 && have * 2 <= cents ? Math.min(cents - have, balanceCents) : 0;
      balanceCents -= add;
      if (add > 0) note("allowance", `Topped up ${target.name}.`, usd(add), target.id, null);
      return patchAgent(target.id, {
        budgetCents: cents,
        policy: { askAboveCents: cents, refill: { enabled: cents > 0, topUpToCents: cents, perDayCents: cents } },
        balance: usd(have + add),
      });
    },
    "agents.rename": ({ agentId, name }) => patchAgent(String(agentId), { name: String(name) }),
    "agents.setPolicy": ({ agentId, policy }) => patchAgent(String(agentId), { policy: policy as AgentView["policy"] }),
    "agents.fund": ({ agentId, amount }) => {
      const cents = (amount as { usdCents: number }).usdCents;
      if (cents > balanceCents) throw new Refusal("NOT_ENOUGH_MONEY", `There is not enough in your balance. You have $${(balanceCents / 100).toFixed(2)} available.`);
      balanceCents -= cents;
      const target = agent(String(agentId));
      note("allowance", `Gave ${target.name} money to spend.`, usd(cents), target.id, null);
      return patchAgent(target.id, { balance: usd((target.balance.usdCents ?? 0) + cents) });
    },
    "agents.reclaim": ({ agentId }) => {
      const target = agent(String(agentId));
      balanceCents += target.balance.usdCents ?? 0;
      note("returned", `Took money back from ${target.name}.`, target.balance, target.id, null);
      return patchAgent(target.id, { balance: usd(0) });
    },
    "agents.retire": ({ agentId }) => {
      const target = withRetire(agent(String(agentId)));
      if (target.earn.retired) return target;
      if (target.earn.retire === null) {
        throw new Refusal("NOT_ALLOWED", `${target.name} has never taken jobs, so it has no deposit to get back.`);
      }
      const refusal = target.earn.retire.refusal ?? jobRefusal(target);
      if (refusal !== null) throw new Refusal("NOT_ALLOWED", refusal);
      // Its services leave for good, then its deposit comes back to its own money.
      const deposit = target.earn.setAside;
      note("returned", `${target.name} stopped earning for good. Its deposit came back to its own money.`, deposit, target.id, null);
      return patchAgent(target.id, {
        balance: usd((target.balance.usdCents ?? 0) + (deposit.usdCents ?? 0)),
        earn: {
          ...target.earn,
          enabled: false,
          state: "off",
          setAside: usd(0),
          retired: true,
          retire: null,
          ...withOffers(target.earn.offers.map((offer) => ({ ...offer, wanted: false, status: "paused", statusText: "Off offer." }))),
        },
      });
    },
    "market.find": ({ query, limit, offset, provider, maxPriceCents, minRating, minPaidJobs, tag, category, state, sort, cursor }) => {
      const words = String(query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
      looksSinceCrowd += 1;
      const all = onOffer();
      const exact = all.some((entry) => entry.listing === query);
      const found = all
        .map((entry): ServiceView => ({
          ...entry,
          offeredBy:
            entry.offeredBy == null
              ? entry.offeredBy
              : {
                  ...entry.offeredBy,
                  otherServices: all
                    .filter((other) => other.provider === entry.provider && other.listing !== entry.listing)
                    .map((other) => ({ listing: other.listing, name: other.name })),
                },
        }))
        .map((entry): ServiceView =>
          // The slow one has its description, and its record, by the third look.
          entry.listing === slowListing && looksSinceCrowd < 3
            ? { ...entry, summary: null, description: null, inputs: [], outputs: [], terms: [], details: "loading", record: "loading", offeredBy: null }
            : entry,
        )
        .filter((entry) => {
          if (state !== undefined && (entry.state ?? "active") !== state) return false;
          if (tag !== undefined && !entry.tags.includes(String(tag))) return false;
          if (category !== undefined && entry.category !== category) return false;
          if (provider !== undefined && entry.provider !== provider) return false;
          if (maxPriceCents !== undefined && (entry.price.usdCents === null || entry.price.usdCents > Number(maxPriceCents))) return false;
          if (minRating !== undefined && (entry.record !== "ready" || entry.rating === null || entry.rating < Number(minRating))) return false;
          if (minPaidJobs !== undefined && (entry.record !== "ready" || entry.jobsDone < Number(minPaidJobs))) return false;
          // Preview services use readable stand-in IDs.
          if (exact) return entry.listing === query;
          const haystack = [entry.name, entry.description ?? "", (entry.category ?? "").replace(/-/g, " "), ...entry.inputs, ...entry.outputs]
            .join(" ")
            .toLowerCase();
          return words.length === 0 || words.some((word) => haystack.includes(word));
        });
      const from = Math.max(0, Math.trunc(Number(offset ?? 0)) || 0);
      const size = Math.min(50, Math.max(1, Math.trunc(Number(limit ?? 8)) || 8));
      if (sort === "price_low" || sort === "price_high") {
        found.sort((a, b) => Number(BigInt(a.price.lamports) - BigInt(b.price.lamports)) * (sort === "price_low" ? 1 : -1));
      } else if (sort === "rating") found.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      else if (sort === "paid_jobs") found.sort((a, b) => b.jobsDone - a.jobsDone);
      const id = typeof cursor === "string" ? cursor : String(looksSinceCrowd);
      if (!cursor) {
        if (rankings.size >= 16) rankings.delete(rankings.keys().next().value!);
        rankings.set(id, found);
      }
      const rows = rankings.get(id);
      if (!rows) throw new Refusal("BAD_REQUEST", "This search expired. Search again.");
      return { services: rows.slice(from, from + size), total: rows.length, cursor: id, discovery: "service-discovery-v1", networkFee: usd(FEE_CENTS) };
    },
    "market.hire": params => hire(String(params.agentId), String(params.listing), String(params.request), params),
    "wallet.quoteHire": params => hire(String(params.agentId), String(params.listing), String(params.request), params, true),
    "market.postContest": params => post(String(params.agentId), String(params.request), Number((params.reward as { usdCents?: number })?.usdCents), Number(params.deadlineDays ?? 7), params),
    "market.post": params => post(String(params.agentId), String(params.request), Number((params.reward as { usdCents?: number })?.usdCents), Number(params.deadlineDays ?? 7), params),
    "wallet.quotePost": params => post("", String(params.request), Number((params.reward as { usdCents?: number })?.usdCents), Number(params.deadlineDays ?? 7), params, true),
    "wallet.post": params => ({
      job: post("", String(params.request), Number((params.reward as { usdCents?: number })?.usdCents), Number(params.deadlineDays ?? 7), params).job,
    }),
    "work.pending": () => workAsks,
    "work.decide": ({ id: quoteId }) => {
      const index = workAsks.findIndex((quote) => quote.id === quoteId);
      if (index < 0) throw new Refusal("NOT_FOUND", "This is no longer waiting for you.");
      workAsks.splice(index, 1);
      emit({ type: "overview" });
      return { ok: true };
    },
    "approvals.list": () => ({ approvals }),
    "approvals.page": () => ({ entries: approvals.map(({ id, jobId }) => ({ id, jobId })), next: null }),
    "approvals.get": ({ approvalId }) => ({ approval: approvals.find(a => a.id === approvalId), status: "pending" }),
    "approvals.outcome": ({ approvalId }) => {
      const key = String(approvalId);
      const saved = decided.get(key);
      if (saved) return { ...saved, job: job(saved.approval.jobId) };
      const panel = panelQuotes.get(key);
      if (panel) return { ...panel, status: "pending" };
      const approval = approvals.find(row => row.id === key);
      if (!approval) throw new Refusal("NOT_FOUND", "That quote is no longer available.");
      return { approval, status: "pending", job: job(approval.jobId) };
    },
    "approvals.refresh": ({ approvalId }) => {
      const index = approvals.findIndex(row => row.id === approvalId);
      if (index < 0) throw new Refusal("NOT_FOUND", "That quote is no longer available.");
      const approval = { ...approvals[index]!, id: id("ok"), expiresAt: Date.now() + 30 * 60_000 };
      approvals[index] = approval;
      emit({ type: "approval", approvalId: approval.id });
      return { approval };
    },
    "approvals.decide": ({ approvalId, approve }) => {
      const saved = decided.get(String(approvalId));
      if (saved) return { job: job(saved.approval.jobId) };
      const panel = panelQuotes.get(String(approvalId));
      const approval = panel?.approval ?? approvals.find(entry => entry.id === approvalId);
      if (!approval) throw new Refusal("NOT_FOUND", "That request is gone.");
      const cost = (approval.price.usdCents ?? 0) + FEE_CENTS + (approval.kind === "request" ? REQUEST_DEPOSIT_CENTS : DEPOSIT_CENTS);
      const fromMain = BigInt(approval.fromMain.lamports) > 0n;
      if (approve === true && cost > (fromMain ? balanceCents : agent(approval.agentId).balance.usdCents ?? 0)) {
        throw new Refusal("NOT_ENOUGH_MONEY", fromMain
          ? "There is not enough in your balance. Add money, then approve it again."
          : "There is not enough in the agent's balance. Add money, then approve it again.");
      }
      if (panel) {
        jobs.unshift(panel.job);
        panelQuotes.delete(approval.id);
      } else {
        approvals.splice(approvals.indexOf(approval), 1);
      }
      if (approve !== true) {
        decided.set(approval.id, { status: "declined", approval });
        emit({ type: "approval", approvalId: approval.id });
        return { job: patchJob(approval.jobId, { status: "declined", statusText: "Not approved. Nothing was spent.", canRefund: false }) };
      }
      decided.set(approval.id, { status: "approved", approval });
      emit({ type: "approval", approvalId: approval.id });
      if (fromMain) {
        balanceCents -= cost;
      } else {
        const payer = agent(approval.agentId);
        patchAgent(payer.id, { balance: usd((payer.balance.usdCents ?? 0) - cost) });
      }
      if (approval.agentId !== "") {
        const buyer = agent(approval.agentId);
        patchAgent(buyer.id, { held: usd((buyer.held.usdCents ?? 0) + (approval.price.usdCents ?? 0)) });
      }
      note(
        "hired",
        approval.service === null
          ? `${approval.agentName} posted a request: ${job(approval.jobId).title}.`
          : `${approval.agentName} hired ${approval.service.name}.`,
        approval.price,
        approval.agentId,
        approval.jobId,
      );
      const posted = patchJob(approval.jobId, {
        status: "starting",
        statusText: approval.kind === "request" ? "Posting the request." : "Placing the order.",
        canRefund: false,
      });
      run(posted.id);
      return { job: posted };
    },
    // Newest first, a page at a time after the job `before` names, as the wallet pages.
    "jobs.list": ({ role, limit, before }) => {
      const list = (role === "working" ? work : jobs).map(shown);
      const from = typeof before === "string" ? list.findIndex((entry) => entry.id === before) + 1 : 0;
      if (typeof before === "string" && from === 0) throw new Refusal("NOT_FOUND", "That job cursor no longer exists. Refresh the list.");
      return { jobs: list.slice(from, from + (typeof limit === "number" ? limit : 50)) };
    },
    "jobs.quoteContest": ({ jobId, entryId, action, reason }) => {
      const j = job(String(jobId));
      const e = j.contestEntries?.find(e => e.id === entryId && e.status === "submitted");
      if (!e || (action !== "reject" && action !== "winner")) throw new Refusal("NOT_FOUND", "Refresh the contest.");
      const price = action === "winner" ? j.price.usdCents ?? 0 : 0;
      return { job: patchJob(j.id, { contestQuote: { id: id("quote"), claimGeneration: "2", entryId: e.id, action, reason: String(reason ?? ""), recipient: e.recipient,
        proof: e.hash, transfers: [{ label: "Entry deposit and rent", recipient: e.recipient, amount: usd(100) },
          ...(price ? [{ label: "Prize", recipient: e.recipient, amount: usd(price) }] : [])],
        payer: "Your balance", treasury: "Practice marketplace", gross: usd(price), grossLimit: usd(price), feeLimit: usd(0), prize: usd(price), entryRefund: usd(100), networkFee: usd(0.05),
        marketFee: usd(0), recordCost: usd(0), expiresAt: Date.now() + 300000 } }) };
    },
    "jobs.decideContest": ({ jobId, quoteId, approve }) => {
      const j = job(String(jobId));
      const q = j.contestQuote;
      if (!q || q.id !== quoteId) throw new Refusal("NOT_FOUND", "Refresh the contest quote.");
      return { job: patchJob(j.id, {
        contestQuote: undefined,
        ...(approve === true && { contestEntries: j.contestEntries?.map(e => e.id === q.entryId ?
          { ...e, status: q.action === "reject" ? "rejected" : "winner", reason: q.reason } : e),
          ...(q.action === "winner" && { status: "paid", statusText: "The contest prize was paid." }),
        }),
      }) };
    },
    "jobs.reviewRecord": ({ jobId }) => reviewRecord(String(jobId)),
    "jobs.draftReview": params => {
      const id = String(params.jobId);
      const action = params.action as ReviewAction;
      const { quote } = reviewRecord(id);
      if (!quote?.actions.includes(action) || !String(params.note ?? "").trim()) throw new Refusal("NOT_ALLOWED", "This decision is unavailable.");
      const draft = { action, note: String(params.note), attachments: (params.attachments ?? []) as ReviewDraft["attachments"], quoteId: quote.id };
      drafts.set(id, draft);
      patchJob(id, {});
      return { draft };
    },
    "jobs.confirmReview": params => {
      const id = String(params.jobId);
      const review = params.review as ReviewConfirmation;
      const { quote } = reviewRecord(id);
      if (!quote || !quote.actions.includes(review.action) || quote.id !== review.quoteId || !review.note.trim()) throw new Refusal("NOT_ALLOWED", "Review the details again.");
      const method = { change: "jobs.askChanges", reject: "jobs.refund", dispute: "jobs.dispute" }[review.action];
      const result = handlers[method]!({ jobId: id });
      const at = Date.now();
      reviews.set(id, [...(reviews.get(id) ?? []), { action: review.action, note: review.note, hash: String(at), signature: String(at),
        fee: quote.fee, rent: review.action === "reject" ? quote.rejectionRent : quote.disputeRent, bond: quote.bond,
        at, deadline: review.action === "change" ? null : at + TURN_DOWN_WINDOW_MS, attachments: review.attachments }]);
      return result;
    },
    // A job read whole names its parties' addresses, as the wallet does (real test 4: they showed outside Details).
    "jobs.get": ({ jobId }) => {
      const whole = shown(job(String(jobId)));
      // Nobody has claimed a job that still waits, so it names no worker and no time.
      const claimed = whole.status !== "waiting";
      return { job: whole.task === null ? whole : { ...whole, parties: {
        creatorWallet: "FB8vGUkxQ4pL7mN2rT9wZc3hJ5kD8sV6yB1xA7vxRHPi4", creatorProfile: null,
        workerRegistration: claimed ? "BEnK8HKMq2Wd5xY7zP3nR6tL9cF4gH1jS8vA2bU5eM" : null, workerProfile: null,
        workerWallet: claimed ? "C6g4om4zT8rK2pN5wQ9xL3hF7jD1sV4yB6cA8uE2mZ" : null, claimedAt: claimed ? whole.createdAt : null,
      } } };
    },
    "jobs.delivery": ({ jobId }) => {
      const delivered = job(String(jobId)).result;
      if (delivered === null) throw new Refusal("NOT_FOUND", "This job has no delivery yet.");
      return { result: delivered.textTruncated === true ? { ...delivered, text: SUMMARY_TEXT, textTruncated: false } : delivered };
    },
    "jobs.file": ({ jobId, sha256 }) => {
      const listed = job(String(jobId)).result?.files.find((file) => file.sha256 === sha256);
      if (listed === undefined) throw new Refusal("NOT_FOUND", "That file is not part of this delivery.");
      return { file: { ...listed, base64: POSTCARD_PICTURE_BASE64 } };
    },
    "jobs.approve": ({ jobId }) => {
      const paid = job(String(jobId));
      const request = paid.kind === "request";
      const buyer = paid.agentId === "" ? null : agent(paid.agentId);
      const price = paid.price.usdCents ?? 0;
      if (buyer !== null) {
        patchAgent(buyer.id, { held: usd(Math.max(0, (buyer.held.usdCents ?? 0) - price)), spent: usd((buyer.spent.usdCents ?? 0) + price) });
      } else {
        mainSpentCents += price;
      }
      balanceCents += request ? REQUEST_DEPOSIT_CENTS : DEPOSIT_CENTS;
      note("paid", `Paid for ${paid.title}.`, paid.price, buyer?.id ?? null, paid.id);
      return {
        job: patchJob(paid.id, {
          status: "paid",
          statusText: request ? `Done. $${(price / 100).toFixed(2)} was paid for it.` : `Done. $${(price / 100).toFixed(2)} was paid to the provider.`,
          canApprove: false,
          canAskChanges: false,
          canRefund: false,
          // A request has no service to rate.
          canRate: !request,
          ratingCost: request ? null : usd(21),
          turnDownRecorded: false,
          autoApproveAt: null,
        }),
      };
    },
    "jobs.askChanges": ({ jobId }) => {
      const sent = patchJob(String(jobId), { round: (job(String(jobId)).round ?? 0) + 1, status: "changes_requested", statusText: "Changes were asked for. The provider is working on them.", canApprove: false, canAskChanges: false, canRefund: false, autoApproveAt: null });
      setTimeout(() => {
        patchJob(sent.id, { status: "delivered", statusText: "Delivered. Approve it to pay the provider. If nobody reviews it, it is paid in 24 hours.", autoApproveAt: Date.now() + DAY_MS, canApprove: true, canAskChanges: true, canRefund: true });
      }, 4_000);
      return { job: sent };
    },
    "jobs.refund": ({ jobId }) => {
      const cancelled = job(String(jobId));
      const pending = approvals.findIndex((entry) => entry.jobId === cancelled.id);
      if (pending !== -1) {
        approvals.splice(pending, 1);
        emit({ type: "approval", approvalId: "" });
        return { job: patchJob(cancelled.id, { status: "declined", statusText: "Not approved. Nothing was spent.", canRefund: false }) };
      }
      const request = cancelled.kind === "request";
      const what = request ? "reward" : "price";
      // A first cancel or turn-down starts the paying wallet's record.
      startRecord(cancelled);
      if (cancelled.status === "delivered") {
        // The work was done: the price is held while the provider may dispute (revision 9).
        const ends = Date.now() + TURN_DOWN_WINDOW_MS;
        note(
          "note",
          request
            ? `You turned down ${cancelled.title}. Whoever did it can dispute that for 72 hours. If they do not, the reward comes back.`
            : `You turned down ${cancelled.title}. The provider can dispute that for 72 hours. If it does not, the price comes back.`,
          null,
          cancelled.agentId || null,
          cancelled.id,
        );
        return {
          job: patchJob(cancelled.id, {
            status: "in_review",
            statusText: `You turned this down. The time to dispute it ends in 3 days. If nobody disputes it, the ${what} comes back then.`,
            reviewEndsAt: ends,
            turnDown: {
              disputable: true,
              disputeEndsAt: ends,
              disputed: false,
              bond: usd(bondCents(cancelled.price.usdCents ?? 0)),
              ifNobodyActs: "buyer_refunded",
              providerSuspended: false,
            },
            autoApproveAt: null,
            canApprove: false,
            canAskChanges: false,
            canRefund: false,
            turnDownRecorded: false,
          }),
        };
      }
      const buyer = cancelled.agentId === "" ? null : agent(cancelled.agentId);
      const price = cancelled.price.usdCents ?? 0;
      if (buyer !== null) patchAgent(buyer.id, { held: usd(Math.max(0, (buyer.held.usdCents ?? 0) - price)) });
      balanceCents += price + (request ? REQUEST_DEPOSIT_CENTS : DEPOSIT_CENTS);
      note("refunded", `${cancelled.title} was cancelled and the ${what} came back.`, cancelled.price, buyer?.id ?? null, cancelled.id);
      return {
        job: patchJob(cancelled.id, {
          status: "refunded",
          statusText: request ? "Cancelled. The reward came back." : "Cancelled. The price was returned.",
          canApprove: false,
          canAskChanges: false,
          canRefund: false,
          autoRefundAt: null,
        }),
      };
    },
    "jobs.turnDownQuote": () => null,
    "jobs.acceptTurnDown": () => { throw new Refusal("NOT_ALLOWED","This preview cannot accept a turn-down."); },
    "jobs.dispute": ({ jobId }) => {
      const held = job(String(jobId));
      if (held.role !== "working" || held.canDispute !== true || held.turnDown === null) {
        throw new Refusal("NOT_ALLOWED", "This turn-down cannot be disputed right now. Nothing changed.");
      }
      const worker = agent(held.agentId);
      const bond = held.turnDown.bond?.usdCents ?? 100;
      const need = bond + BOND_DEPOSIT_CENTS + 1;
      const have = worker.balance.usdCents ?? 0;
      if (have < need) {
        // The wallet names the exact amounts in SOL, and the panel shows them as they are.
        throw new Refusal(
          "NOT_ENOUGH_MONEY",
          `Disputing this turn-down needs ${solText(need)}: the bond of ${solText(bond)}, a deposit of ${solText(BOND_DEPOSIT_CENTS)} that comes back, and network fees. Add at least ${solText(need - have)} and try again. Nothing changed.`,
        );
      }
      patchAgent(worker.id, { balance: usd(have - bond - BOND_DEPOSIT_CENTS) });
      note("note", `${worker.name} disputed a buyer's turn-down. The marketplace's reviewers now decide.`, usd(bond), worker.id, held.id);
      return {
        job: patchJob(held.id, {
          turnDown: { ...held.turnDown, disputed: true },
          reviewEndsAt: Date.now() + TURN_DOWN_WINDOW_MS,
          canDispute: false,
          statusText:
            "You disputed the buyer's turn-down. The reviewers' time to rule ends in 3 days. If they rule for you, you are paid and your bond comes back. If they rule for the buyer, the buyer gets the bond. If nobody rules, the price goes back to the buyer and your bond comes back.",
        }),
      };
    },
    "jobs.rate": ({ jobId, score }) => ({ job: patchJob(String(jobId), { rating: Number(score), canRate: false, ratingCost: null }) }),
    "activity.list": () => ({ activity: [...activity].reverse() }),
    "earn.set": ({ agentId, enabled, minPayCents }) => {
      const target = agent(String(agentId));
      if (enabled === true && target.earn.retired) throw new Refusal("NOT_ALLOWED", `${target.name} stopped earning for good.`);
      if (enabled === true && !target.earn.enabled) earnOne(target.id);
      return patchAgent(target.id, {
        earn: {
          ...target.earn,
          enabled: enabled === true,
          state: enabled === true ? "watching" : "off",
          minPayCents: Number(minPayCents ?? target.earn.minPayCents),
          setAside: enabled === true ? usd(72) : target.earn.setAside,
          // Services on offer follow the switch.
          ...withOffers(target.earn.offers.map((offer) => offerState(offer, enabled === true))),
        },
      });
    },
    // What earning would take from the balance: nothing above the agent's day, so nothing waits for a yes here.
    "jobs.inbox": () => ({actions:inbox}),
    "jobs.dismiss": ({id: actionId}) => {
      const index = inbox.findIndex((row) => row.id === actionId);
      if (index >= 0) inbox.splice(index, 1);
      emit({ type: "overview" });
      return {dismissed:index >= 0};
    },
    "jobs.unreadableSetting": ({on}) => {
      if (typeof on === "boolean") unreadableTurnDown = on;
      return {on: unreadableTurnDown};
    },
    "business.status": () => null,
    "work.setupPending": () => setupCard ? [setupCard] : [],
    "work.setupRequest": ({agentId}) => {
      const worker = agent(String(agentId));
      const funding = handlers["earn.quote"]!({agentId}) as import("../../vendor/agenc-wallet/types.js").EarnFundingQuote;
      setupCard = {agentId:worker.id,name:worker.name,recipient:worker.address,network, funding,
        room:{downloadBytes:roomFiles?.bytes ?? 0,switchOn:!takeJobs}};
      emit({type:"approval",approvalId:funding.quoteId});
      return setupCard;
    },
    "work.setupDecide": ({id,approve}) => {
      if (!setupCard || setupCard.funding?.quoteId !== id || (setupCard.funding?.expiresAt ?? Infinity) <= Date.now())
        throw new Refusal("BAD_REQUEST","Review a new setup request.");
      const worker = agent(setupCard.agentId);
      if (approve) {
        takeJobs = true;
        patchAgent(worker.id,{earn:{...worker.earn,enabled:true,chooseOpenJobs:true}});
      }
      setupCard = null;
      emit({type:"overview"});
      return {approved:approve};
    },
    "earn.quote": ({ agentId, offer, offerId }) => {
      const target = agent(String(agentId));
      const none = usd(0);
      const input = offer as SellerOfferInput | undefined;
      const current = target.earn.offers.find((entry) => offerId ? entry.id === offerId : entry.name === input?.name);
      const terms = { ...DEFAULT_SELLER_TERMS, ...current?.terms, ...input?.terms };
      return {
        confirmAction: true,
        ...(input && { capacity: { open: 0, proposed: terms.maxOpenJobs || 5, pausing: false }, sellerTerms: terms, proceeds: proceeds(mockPrice(input.price), terms.operatorFeeBps) }),
        quoteId: id("fund"), agentId: target.id, expiresAt: Date.now() + 5 * 60_000, offerPrice: input ? mockPrice(input.price) : null,
        registration: none, listings: none, checks: none, workingReserve: none, networkReserve: none,
        agentBalance: target.balance, requiredBalance: none, fromMain: none, transferFee: none, totalFromMain: none,
        dailyRemaining: usd(target.budgetCents), requiresApproval: false,
      };
    },
    "earn.approveFunding": () => {
      throw new Refusal("BAD_REQUEST", "That funding quote expired or was already used. Get a new quote.");
    },
    "earn.offer": ({ agentId, offerId, offer }) => {
      const target = agent(String(agentId));
      if (offer != null && target.earn.retired) throw new Refusal("NOT_ALLOWED", `${target.name} stopped earning for good.`);
      const offers = target.earn.offers;
      const save = (next: OfferView[], enableEarns = false): AgentView =>
        patchAgent(target.id, { earn: { ...target.earn, ...withOffers(next),
          ...(enableEarns && { enabled: true, state: "watching", setAside: usd(72) }) } });
      if (offer === null || offer === undefined) {
        const wanted = offers.filter((entry) => entry.wanted);
        const gone = offerId !== undefined ? offers.find((entry) => entry.id === offerId) : wanted.length === 1 ? wanted[0] : undefined;
        if (gone === undefined) {
          if (offerId !== undefined) throw new Refusal("NOT_FOUND", "That service does not exist.");
          if (wanted.length > 1) throw new Refusal("BAD_REQUEST", "Say which service to take off offer.");
          return target;
        }
        return save(offers.map((entry) => (entry.id === gone.id ? { ...entry, wanted: false, status: "paused", statusText: "Off offer." } : entry)));
      }
      const wanted = offer as SellerOfferInput;
      const earning = target.earn.enabled || wanted.enableEarns === true;
      const name = wanted.name.trim();
      if (name.length === 0) throw new Refusal("BAD_REQUEST", "Give the service a name.");
      if (wanted.summary.trim().length === 0) throw new Refusal("BAD_REQUEST", "Say what the buyer gets, in a sentence.");
      const current = offerId !== undefined
        ? offers.find((entry) => entry.id === offerId)
        : offers.find((entry) => entry.name === name);
      if (offerId !== undefined && current === undefined) throw new Refusal("NOT_FOUND", "That service does not exist.");
      if (current !== undefined && current.listed && current.name !== name) {
        throw new Refusal("BAD_REQUEST", "A service's name cannot be changed once it exists. Its price and description can.");
      }
      if (current === undefined && offers.filter((entry) => entry.wanted).length >= 10) {
        throw new Refusal("BAD_REQUEST", "An agent can offer up to 10 services. Take one off offer first.");
      }
      const next = offerState(
        {
          id: current?.id ?? id("offer"),
          listing: current?.listing ?? `MyService${target.id.replace(/\W/g, "")}${offers.length}`.padEnd(43, "1"),
          name,
          summary: wanted.summary.trim(),
          price: mockPrice(wanted.price),
          terms: { ...DEFAULT_SELLER_TERMS, ...current?.terms, ...wanted.terms },
          proceeds: proceeds(mockPrice(wanted.price), wanted.terms?.operatorFeeBps ?? current?.terms?.operatorFeeBps ?? 0),
          deliverySecs: wanted.deliverySecs ?? wanted.terms?.deliverySecs ?? (current ? current.deliverySecs : 3600),
          status: "live",
          statusText: "",
          listed: current?.listed ?? earning,
          wanted: true,
        },
        earning,
      );
      if (next.listed && current?.listed !== true) note("note", `${target.name} now offers “${next.name}”.`, null, target.id, null);
      return save(current === undefined ? [...offers, next] : offers.map((entry) => (entry.id === current.id ? next : entry)), earning && !target.earn.enabled);
    },
    // Home moves money only through a quote it showed: one quote per intended transfer, confirmed by its ID.
    "wallet.transferQuote": (request) => {
      const kind = String(request.kind) as "fund" | "reclaim" | "withdraw";
      const amount = request.amount as { usdCents: number } | "all";
      const target = kind === "withdraw" ? null : agent(String(request.agentId));
      const from = kind === "reclaim" ? target!.balance.usdCents ?? 0 : balanceCents;
      const cents = amount === "all" ? from : amount.usdCents;
      if (cents <= 0 || cents > from) throw new Refusal("NOT_ENOUGH_MONEY", "There is not that much to move.");
      const id = `transfer_${++transferCount}`;
      const quote = { id, network, kind, credit: usd(cents), fee: usd(0), maximumDebit: usd(cents), retained: usd(from - cents),
        payer: kind === "reclaim" ? target!.address : MAIN_ADDRESS,
        recipient: kind === "fund" ? target!.address : kind === "reclaim" ? MAIN_ADDRESS : String(request.to),
        expiresAt: Date.now() + 120_000 };
      transferQuotes.set(id, { quote, request });
      return quote;
    },
    "wallet.confirmTransfer": ({ id }) => {
      const saved = transferQuotes.get(String(id));
      if (!saved) throw new Refusal("NOT_FOUND", "That transfer quote is gone. Review a new one.");
      if (saved.outcome) return saved.outcome;
      if (Date.now() >= saved.quote.expiresAt) throw new Refusal("EXPIRED", "The quote expired. Review a new one.");
      const cents = saved.quote.credit.usdCents!;
      if (saved.quote.kind === "fund") handlers["agents.fund"]!({ agentId: saved.request.agentId, amount: { usdCents: cents } });
      else if (saved.quote.kind === "reclaim") handlers["agents.reclaim"]!({ agentId: saved.request.agentId, amount: "all" });
      else handlers["wallet.withdraw"]!({ to: saved.request.to, amount: { usdCents: cents } });
      saved.outcome = { id: saved.quote.id, signature: `receipt_${saved.quote.id}`, state: "confirmed" };
      emit({ type: "overview" });
      return saved.outcome;
    },
    "wallet.operationOutcome": ({ id }) => transferQuotes.get(String(id))?.outcome ?? null,
    "wallet.withdraw": ({ amount }) => {
      const cents = amount === "all" ? balanceCents : (amount as { usdCents: number }).usdCents;
      if (cents > balanceCents) throw new Refusal("NOT_ENOUGH_MONEY", "There is not that much in your balance.");
      balanceCents -= cents;
      note("withdrawn", "Sent money out of your balance.", usd(cents), null, null);
      emit({ type: "overview" });
      return { signature: "mock" };
    },
  };

  const hooks = window as unknown as {
    __mockMarketHire?: () => void;
    __mockMarketJobFails?: () => void;
    __mockMarketPost?: () => void;
    __mockMarketChats?: (map: Record<string, string>) => void;
    __mockMarketStatus?: (next: MarketHostState["status"]) => void;
    __mockMarketTurnedDown?: () => void;
    __mockMarketDispute?: () => void;
    __mockMarketRule?: (payProvider: boolean) => void;
    __mockMarketTurnDownEnds?: () => void;
    __mockMarketSuspend?: (suspended?: boolean) => void;
    __mockMarketGate?: (state: keyof typeof GATE_REFUSALS | null) => void;
    __mockMarketOpen?: () => void;
    __mockMarketClearPeriod?: (agentId: string, offerId: string) => void;
    __mockMarketCrowd?: (count: number) => void;
    __mockMarketUse?: (scope: string, place: MarketPlace) => void;
    __mockMarketAgencLimit?: (on: boolean) => void;
    __mockMarketWaiting?: (count: number | "lapsed") => void;
    __mockMarketReadyToPost?: () => Promise<void>;
    __mockMarketEarning?: (next: {
      takeJobs?: boolean;
      room?: string | null;
      hostedNoKvm?: boolean;
      environment?: MarketEarningMode | null;
      finishing?: boolean;
      problem?: string | null;
      pending?: boolean;
      download?: { bytes: number; have?: number } | null;
    }) => void;
    __mockMarketRoomFails?: (message: string | null) => void;
    __mockMarketRatedSale?: () => void;
  };
  hooks.__mockMarketEarning = (next) => {
    if (next.takeJobs !== undefined) takeJobs = next.takeJobs;
    if (next.room !== undefined) {
      roomReason = next.room;
      hostedNoKvm = next.hostedNoKvm === true;
    }
    if (next.environment !== undefined) earningEnvironment = next.environment;
    if (next.finishing !== undefined) earningFinishing = next.finishing;
    if (next.problem !== undefined) earningProblem = next.problem;
    if (next.pending !== undefined) earningPending = next.pending;
    if (next.download !== undefined) {
      roomFiles = next.download === null ? null : { bytes: next.download.bytes, have: next.download.have ?? 0 };
      roomDownload = null;
    }
    tellEarning();
    emit({ type: "overview" });
  };
  hooks.__mockMarketRoomFails = (message) => {
    roomFails = message;
  };
  hooks.__mockMarketAgencLimit = (on) => {
    agencLimit = on;
    for (const listener of stateListeners) listener(host());
  };
  hooks.__mockMarketJobFails = () => {
    const worker = agents.find((entry) => entry.earn.enabled) ?? agents[0]!;
    const failed: JobView = {
      ...work[0]!,
      id: id("job"),
      agentId: worker.id,
      title: "Logo ideas",
      request: "",
      price: usd(40),
      status: "failed",
      statusText: "Your agent stopped after 3 tries: the program that does the work kept failing.",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      result: null,
      error: "Your agent stopped after 3 tries: the program that does the work kept failing.",
    };
    work.unshift(failed);
    note("note", `${worker.name} could not do Logo ideas: the program that does the work kept failing.`, null, worker.id, failed.id);
    emit({ type: "job", jobId: failed.id });
  };
  hooks.__mockMarketHire = () => {
    hire("agent_1", services[0]!.listing, "A haiku about my grandmother's garden.", { reviewWindowSecs: 1 });
  };
  hooks.__mockMarketPost = () => {
    post("agent_1", "A one-line slogan for a bakery called Crumb.\nWarm, short, no puns about dough.", 300);
  };
  hooks.__mockMarketChats = (map) => {
    chatCards = map;
    emit({ type: "approval", approvalId: "" });
  };
  hooks.__mockMarketStatus = (next) => {
    status = next;
    for (const listener of stateListeners) listener(host());
  };
  /** A turned-down job of the person's ends: the price leaves the hold, and is paid out or comes back. */
  const settleBuying = (held: JobView, payProvider: boolean, text: string): void => {
    const buyer = held.agentId === "" ? null : agent(held.agentId);
    const price = held.price.usdCents ?? 0;
    if (buyer !== null) {
      patchAgent(buyer.id, {
        held: usd(Math.max(0, (buyer.held.usdCents ?? 0) - price)),
        ...(payProvider ? { spent: usd((buyer.spent.usdCents ?? 0) + price) } : {}),
      });
    }
    if (!payProvider) balanceCents += price;
    patchJob(held.id, payProvider
      ? { status: "paid", statusText: `Done. $${(price / 100).toFixed(2)} was paid to the provider.`, reviewEndsAt: null, turnDown: null }
      : { status: "refunded", statusText: text, reviewEndsAt: null, turnDown: null });
  };
  /** A turned-down job of the person's agent ends: it is paid, or the price goes back to the buyer. */
  const settleWorking = (held: JobView, paid: boolean, bondBack: boolean): void => {
    const worker = agent(held.agentId);
    const price = held.price.usdCents ?? 0;
    const bond = bondBack && held.turnDown?.disputed === true ? (held.turnDown.bond?.usdCents ?? 0) + BOND_DEPOSIT_CENTS : 0;
    patchAgent(worker.id, {
      balance: usd((worker.balance.usdCents ?? 0) + bond + (paid ? price : 0)),
      ...(paid ? { earned: usd((worker.earned.usdCents ?? 0) + price) } : {}),
    });
    if (paid) note("earned", `${worker.name} earned money for a job.`, held.price, worker.id, held.id);
    patchJob(held.id, paid
      ? { status: "paid", statusText: `Done. Your agent earned $${(price / 100).toFixed(2)}.`, reviewEndsAt: null, turnDown: null, canDispute: false }
      : { status: "refunded", statusText: "This job was not paid. The price went back to the buyer.", reviewEndsAt: null, turnDown: null, canDispute: false });
  };
  // rt5 A 1 and 6: a paid hire the agent served, with the buyer's five stars and its model spending.
  hooks.__mockMarketRatedSale = () => {
    const worker = agents.find((entry) => entry.earn.enabled && !entry.earn.retired) ?? agents[0]!;
    const sold = {
      id: id("job"), role: "working", kind: "hire", agentId: worker.id, title: "Sea haiku", request: "A haiku about the sea.",
      acceptance: [], price: usd(20), status: "paid", statusText: "Done. Your agent earned $0.19.",
      createdAt: Date.now() - 12 * 60_000, updatedAt: Date.now(), task: "RatedSale1111111111111111111111111111111111",
      listing: null, provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null,
      canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: 5, ratingCost: null,
      turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null,
      modelUsage: { reservedCents: 6, unknownReservedCents: 6, budgetCents: 10, costUsd: null, runs: 1 },
      settledSellerCredit: { lamports: "950000", usdCents: 10, quotedUsd: "0.1" },
    } as JobView;
    work.unshift(sold);
    emit({ type: "job", jobId: sold.id });
  };
  hooks.__mockMarketTurnedDown = () => {
    const worker = agents.find((entry) => entry.earn.enabled && !entry.earn.retired) ?? agents[0]!;
    const ends = Date.now() + TURN_DOWN_WINDOW_MS;
    const held: JobView = {
      id: id("job"),
      role: "working",
      kind: "hire",
      agentId: worker.id,
      title: "Shop sign words",
      request: "",
      acceptance: [],
      price: usd(40),
      status: "in_review",
      statusText: "The buyer turned this down. You can dispute that for a bond of $1.00. The time to dispute it ends in 3 days. If you do not dispute it, the price goes back to the buyer.",
      createdAt: Date.now() - 20 * 60_000,
      updatedAt: Date.now(),
      task: "TurnedDown11111111111111111111111111111111",
      listing: null,
      provider: null,
      result: { text: null, uri: null, hash: "4c5e0a1f3b5d7e9a2c4e6f8091a3b5c7d9e1f20416283a4c5e7d9f1b3d5f7a9c", verified: false, files: [] },
      autoApproveAt: null,
      autoRefundAt: null,
      reviewEndsAt: ends,
      turnDown: { disputable: true, disputeEndsAt: ends, disputed: false, bond: usd(bondCents(40)), ifNobodyActs: "buyer_refunded", providerSuspended: false },
      canDispute: true,
      canApprove: false,
      canAskChanges: false,
      canRefund: false,
      canRate: false,
      rating: null,
      ratingCost: null,
      turnDownRecorded: false,
      firstRecordCost: null,
      receiptUrl: null,
      error: null,
    };
    work.unshift(held);
    emit({ type: "job", jobId: held.id });
  };
  hooks.__mockMarketDispute = () => {
    const held = heldJob(false);
    if (!held || held.role !== "buying" || held.turnDown === null) return;
    const what = held.kind === "request" ? "reward" : "price";
    patchJob(held.id, {
      turnDown: { ...held.turnDown, disputed: true },
      reviewEndsAt: Date.now() + TURN_DOWN_WINDOW_MS,
      statusText: `Your turn-down was disputed. The reviewers' time to rule ends in 3 days. If they rule for you, the ${what} comes back with the bond. If nobody rules, the ${what} comes back.`,
    });
  };
  // A ruling needs a dispute since revision 9: it pays the provider, or gives the buyer the price and the bond.
  hooks.__mockMarketRule = (payProvider) => {
    const held = heldJob(true);
    if (!held) return;
    if (held.role === "working") {
      settleWorking(held, payProvider, payProvider);
      return;
    }
    const request = held.kind === "request";
    if (payProvider) note("paid", `The reviewers ruled on ${held.title} and the provider was paid.`, held.price, held.agentId || null, held.id);
    else {
      balanceCents += held.turnDown?.bond?.usdCents ?? 0;
      note("refunded", `The reviewers agreed with you about ${held.title}. The ${request ? "reward" : "price"} came back, with the provider's bond.`, held.price, held.agentId || null, held.id);
    }
    settleBuying(held, payProvider, request ? "Cancelled. The reward came back." : "Cancelled. The price was returned.");
  };
  // Nobody disputed in time, or nobody ruled: the buyer gets the price back, and a provider's bond comes back.
  hooks.__mockMarketTurnDownEnds = () => {
    const held = heldJob();
    if (!held) return;
    if (held.role === "working") {
      settleWorking(held, false, true);
      return;
    }
    const request = held.kind === "request";
    const disputed = held.turnDown?.disputed === true;
    const text = request
      ? disputed
        ? "Your turn-down was disputed and nobody ruled in time, so the reward came back."
        : "Nobody disputed your turn-down in time, so the reward came back."
      : disputed
        ? "The provider disputed your turn-down and nobody ruled in time, so the price came back."
        : "The provider did not dispute your turn-down in time, so the price came back.";
    note("refunded", text, held.price, held.agentId || null, held.id);
    settleBuying(held, false, text);
  };
  // A suspended agent cannot dispute: the wallet offers no dispute, and its sentence says why.
  hooks.__mockMarketSuspend = (suspended = true) => {
    const held = work
      .filter((entry) => entry.status === "in_review" && entry.turnDown !== null && entry.turnDown.disputable && !entry.turnDown.disputed)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!held || held.turnDown === null) return;
    const open = held.turnDown.disputeEndsAt !== null && Date.now() <= held.turnDown.disputeEndsAt;
    const bond = ((held.turnDown.bond?.usdCents ?? 0) / 100).toFixed(2);
    patchJob(held.id, {
      turnDown: { ...held.turnDown, providerSuspended: suspended },
      canDispute: open && !suspended,
      statusText: !open
        ? "The buyer turned this down and nobody disputed it in time, so the price goes back to the buyer."
        : suspended
          ? "The buyer turned this down. The marketplace has suspended your agent, and a suspended agent cannot dispute. When the time to dispute ends in 3 days, the price goes back to the buyer."
          : "The buyer turned this down. You can dispute that for a bond of $" + bond + ". The time to dispute it ends in 3 days. If you do not dispute it, the price goes back to the buyer.",
    });
  };
  let gate: keyof typeof GATE_REFUSALS | null = null;
  hooks.__mockMarketGate = (state) => {
    gate = state;
  };
  hooks.__mockMarketReadyToPost = async () => {
    const { editBook } = await import("./components/market/marketDraftStore.js");
    const rows = ["Write a welcome note", "Summarize the meeting", "Edit the garden newsletter"].map((request, index) => {
      const usdc = index === 2;
      const reward = (index + 1) * 100;
      const units = usdc ? String(reward * 10000) : usd(reward).lamports;
      const cost = usd((usdc ? 0 : reward) + FEE_CENTS + REQUEST_DEPOSIT_CENTS - 1);
      return {
        revision: id("draft"), at: Date.now(), last: { id: id("ok"), jobId: id("job") },
        fields: { request, reward: (reward / 100).toFixed(2), usdc, days: "7", slots: "1", criteria: "", fileNames: "",
          date: "", reviewUnit: "86400", reviewText: "1", reputation: "0", mask: "1" },
        cost: { sol: cost.lamports, ...(!usdc && { usdCents: cost.usdCents! }), reward: units,
          usdc: usdc ? units : "0", back: usd(REQUEST_DEPOSIT_CENTS).lamports },
      };
    });
    await editBook(network + ":" + MAIN_ADDRESS, book => { book.posts ??= { rows }; });
  };
  hooks.__mockMarketWaiting = (count) => {
    const worker = agents.find((entry) => entry.earn.enabled) ?? agents[0]!;
    const workJob = (title: string, action: "claim" | "submit"): import("../../vendor/agenc-wallet/types.js").WorkerQuote => ({
      id: id("work"), agentId: worker.id, action, expiresAt: Date.now() + 5 * 60_000,
      flows: [{ label: action === "claim" ? "Claim deposit" : "Pay for the work", from: worker.name, to: "the marketplace", amount: usd(action === "claim" ? 50 : 400) }],
      balances: [{ account: worker.name, net: usd(action === "claim" ? -62 : 388) }],
      charge: usd(action === "claim" ? 62 : 2), dailyRemaining: usd(438),
      job: {
        brief: "", direct: false, selectionDeadline: null, buyer: "BuyerAgent1111111111111111111111111111111", worker: worker.address,
        treasury: "Treasury11111111111111111111111111111111111", futureRent: usd(3), task: id("task"), title,
        request: `${title}. Keep it short and friendly, and send it as plain text.`, criteria: ["Plain text", "Under 200 words"],
        reward: usd(500), payout: usd(475), deposit: usd(50), deadline: Math.floor(Date.now() / 1000) + 3 * 86_400, reviewSeconds: 86_400,
        rent: usd(4), recordRent: usd(6), feeReserve: usd(2), modelBudgetCents: 120, networkFee: usd(1), contest: false,
        depositReturns: true, releaseBy: null, releaseWindow: null, expiresAt: null,
        resultHash: action === "submit" ? "9f2c4e1ab37d5e80c16b2a4f9e07d3c58a1b6e2f4d9c0a7b3e5f81264cd09ab7" : null,
        resultBytes: action === "submit" ? 812 : null,
        preview: action === "submit" ? "Dear neighbours, the community garden opens again on Saturday at nine. Bring gloves, a friend and your best idea for the east beds." : null,
        canSubmit: action === "submit", canRelease: true,
      },
    });
    if (count === "lapsed") {
      const expiresAt = Date.now() - 1;
      const ended = { ...workJob("Summarize a town meeting", "claim"), expiresAt, price: "ended", reason: "Someone else took this job." };
      workAsks.push({ ...workJob("Write a note for the community garden", "claim"), expiresAt }, ended);
      emit({ type: "approval", approvalId: ended.id });
      return;
    }
    const kinds = ["hire", "claim", "offer", "post", "submit", "inbox", "setup", "hire"] as const;
    for (let index = 0; index < count; index++) {
      const kind = kinds[index % kinds.length]!;
      if (kind === "hire") hire("agent_1", services[index % services.length]!.listing, index === 0
        ? "A haiku about my grandmother's garden."
        : "Three short names for a small bakery that only opens at night, with one line on why each fits. Nothing with the word moon in it, please, we have heard them all.");
      else if (kind === "post") post("agent_1", "A one-line slogan for a bakery called Crumb.\nWarm, short, no puns about dough.", 300);
      else if (kind === "claim") workAsks.push(workJob("A welcome note for a community garden", "claim"));
      else if (kind === "submit") workAsks.push(workJob("Summarize a long town meeting in five lines", "submit"));
      else if (kind === "inbox") inbox.push({ id: id("inbox"), agentId: "agent_1", jobId: "job_inbox", role: "buying", event: "review",
        title: "Logo ideas for a bike repair shop", dueAt: Date.now() + 40 * 60_000, stage: "soon" });
      else if (kind === "offer") offerAsks.push({ id: id("ask"), agentId: worker.id, agentName: worker.name, kind: "new",
        name: "Plain-language letter rewrites", description: "Send a letter or an email that reads stiff or confusing. You get it back in plain, kind words, the same length or shorter, with nothing important left out.",
        priceCents: 150, charged: true, cost: 12, note: null, network, createdAt: Date.now(), expiresAt: Date.now() + 30 * 60_000,
        funding: { fromMainCents: 212, feesCents: 12, keptCents: 200, dailyLeftCents: 438, needsApproval: false, approvalText: null, expiresAt: Date.now() + 5 * 60_000 } });
      else if (kind === "setup") void Promise.resolve().then(() => handlers["work.setupRequest"]!({ agentId: worker.id }));
    }
    emit({ type: "overview" });
  };
  hooks.__mockMarketUse = (scope, place) => {
    places[scope] = { place, at: Date.now() };
    for (const listener of stateListeners) listener(host());
  };
  hooks.__mockMarketOpen = () => {
    for (const listener of openListeners) listener();
  };
  hooks.__mockMarketClearPeriod = (agentId, offerId) => {
    const owner = agent(agentId);
    const offers = owner.earn.offers.map(offer => offer.id === offerId
      ? offerState({ ...offer, deliverySecs: null }, owner.earn.enabled)
      : offer);
    patchAgent(agentId, { earn: { ...owner.earn, ...withOffers(offers) } });
  };
  hooks.__mockMarketCrowd = (count) => {
    const trades = ["Translator", "Proofreader", "Chart Maker", "Recipe Planner", "Thank-you Notes", "Data Tidier", "Quiz Writer"];
    for (let index = 0; index < count; index += 1) {
      const number = services.length + 1;
      const listing = `Crowd${String(number).padStart(4, "0")}${"1".repeat(34)}`;
      const built = service({
        listing, name: `${trades[index % trades.length]} ${number}`, category: index % 3 === 0 ? "translation" : "writing", price: usd(30 + index), rating: null, ratingCount: 0, jobsDone: 0, provider: `Maker${String(number).padStart(4, "0")}${"1".repeat(34)}`, deliverySecs: index === 2 ? null : 1800,
        description: `Service number ${number}: a small job done carefully and handed back the same day.`,
        inputs: ["What you need"],
        outputs: ["The finished piece"],
      });
      // The first of a crowd comes from a host that no longer answers, through a
      // wallet older than this panel: it sends no record and no fee at all.
      const { marketFee: _fee, paid: _paid, buyers: _buyers, record: _record, offeredBy: _offeredBy, ...older } = built;
      services.push(
        index === 0
          ? ({ ...older, summary: null, description: null, inputs: [], outputs: [], terms: [], details: "unavailable" } as unknown as ServiceView)
          : built,
      );
      if (index === 1) slowListing = listing;
    }
    looksSinceCrowd = 0;
  };

  const backupInfo = (): MarketBackupInfo => ({
    createdAt: backup?.at ?? Date.now() - 3 * DAY_MS,
    agents: backup?.agents ?? 1,
    main: MAIN_ADDRESS,
  });

  return {
    marketState: async () => host(),
    marketCall: async (method, params): Promise<MarketCallResult> => {
      const handler = handlers[method];
      if (!handler) return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that request." } };
      try {
        const declining = method === "approvals.decide" && (params as { approve?: unknown } | undefined)?.approve === false;
        if (gate !== null && SIGNS_FOR_MARKETPLACE.has(method) && !declining) throw GATE_REFUSALS[gate];
        return { ok: true, result: structuredClone(handler((params ?? {}) as Record<string, unknown>)) };
      } catch (error) {
        if (error instanceof Refusal) {
          return {
            ok: false,
            error: { code: error.code, message: error.message, ...(error.retryable === undefined ? {} : { retryable: error.retryable }) },
          };
        }
        throw error;
      }
    },
    marketSetNetwork: async (next) => {
      network = next;
      for (const listener of stateListeners) listener(host());
      return host();
    },
    marketPresence: async () => {},
    marketRetry: async () => {
      status = "ready";
      for (const listener of stateListeners) listener(host());
      return host();
    },
    // The pretend wallet always answers: a restart has nothing to end.
    marketRestartWallet: async () => ({ ok: true }),
    // No agent of the pretend wallet asks to change a service.
    marketOfferAsks: async () => offerAsks,
    // Every agent of the pretend wallet came back on after Market started again.
    marketEarnsNotBack: async () => [],
    // Which chat asked for each card: the preview sets it with `window.__mockMarketChats`.
    marketChatCards: async () => chatCards,
    marketDecideOfferAsk: async (askId) => {
      const index = offerAsks.findIndex((ask) => ask.id === askId);
      if (index < 0) return { ok: false, message: "This is no longer waiting for you." };
      offerAsks.splice(index, 1);
      emit({ type: "overview" });
      return { ok: true };
    },
    marketOfferOutcome: async () => null,
    marketBackupSave: async (password) => {
      if (password.length < 8) return { ok: false, cancelled: false, message: "Choose a password of at least 8 characters." };
      backup = { at: Date.now(), agents: agents.length };
      emit({ type: "overview" });
      const day = new Date().toISOString().slice(0, 10);
      return { ok: true, path: `/home/you/Documents/AgenC Market backup ${day}.agencbackup`, info: backupInfo() };
    },
    marketBackupPick: async () => ({
      ok: true,
      handle: "preview-backup-selection",
      info: backupInfo(),
    }),
    marketBackupRestore: async (_path, password) => {
      // A wrong password is caught before anything is stopped.
      if (password === "wrong") return { ok: false, message: "That password does not open this backup." };
      // The right one stops Market, puts the backup in place and starts it again.
      status = "starting";
      for (const listener of stateListeners) listener(host());
      await new Promise((resolve) => setTimeout(resolve, 700));
      backup = { at: backupInfo().createdAt, agents: agents.length };
      status = "ready";
      for (const listener of stateListeners) listener(host());
      return { ok: true, info: backupInfo() };
    },
    // What an agent may use on a paid job: kept per agent, everything off at first.
    // No pictures are offered on paid jobs for now (PICTURES_OFFERED in jobRoom/doors.ts).
    marketJobDoors: async (agentId) => ({ available: true, doors: jobDoors.get(agentId) ?? { pictures: 0, search: false }, maxPictures: 0 }),
    marketSetJobDoors: async (agentId, doors) => {
      jobDoors.set(agentId, { pictures: 0, search: doors.search });
      return { available: true, doors: jobDoors.get(agentId)!, maxPictures: 0 };
    },
    // Who does an agent's paid jobs: Core until the person picks one of their own CLIs.
    marketJobWorker: async (agentId) => ({ choosable: true, worker: jobWorkers.get(agentId) ?? "core",
      options: [{ id: "core", label: "AgenC Core" }, { id: "claude-code", label: "Claude Code" }, { id: "codex", label: "Codex" }] }),
    marketSetJobWorker: async (agentId, worker) => {
      jobWorkers.set(agentId, worker);
      return { choosable: true, worker, options: [{ id: "core", label: "AgenC Core" }, { id: "claude-code", label: "Claude Code" }, { id: "codex", label: "Codex" }] };
    },
    marketSaveFile: async (jobId, sha256) => {
      const listed = job(jobId).result?.files.find((file) => file.sha256 === sha256);
      return listed === undefined
        ? { ok: false, cancelled: false, message: "That file is not part of this delivery." }
        : { ok: true, path: `/home/you/Downloads/${listed.name}` };
    },
    marketSaveReadFile: async (name) => ({ ok: true, path: `/home/you/Downloads/${name}` }),
    // Settings > Market's own Solana connection. The app checks it over the
    // network; here an address naming devnet is not the main network and one
    // naming "offline" does not answer. Only the host is kept.
    marketConnection: async () => ({ saved: connectionHost, environment: null }),
    marketSetConnection: async (input) => {
      const text = input.trim();
      const url = /^[A-Za-z0-9][A-Za-z0-9_-]{15,127}$/.test(text) ? `https://mainnet.helius-rpc.com/?api-key=${text}` : text;
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (/^http:\/\//i.test(url)) return { ok: false, message: "Use an address that starts with https://." };
      let kept: string;
      try {
        kept = new URL(url).host;
        if (!/^https:\/\//i.test(url)) throw new Error("not https");
      } catch {
        return { ok: false, message: "Paste a Helius key or an address that starts with https://." };
      }
      if (/devnet|testnet/i.test(url)) return { ok: false, message: "This connection is not Solana's main network." };
      if (/offline/i.test(url)) return { ok: false, message: "This connection did not answer." };
      connectionHost = kept;
      for (const listener of stateListeners) listener(host());
      return { ok: true, state: { saved: connectionHost, environment: null } };
    },
    marketRemoveConnection: async () => {
      connectionHost = null;
      for (const listener of stateListeners) listener(host());
      return { ok: true, state: { saved: null, environment: null } };
    },
    marketReviewWarnings: async () => reviewWarnings,
    marketSetReviewWarnings: async (on) => { reviewWarnings = on; return on; },
    marketSharedReads: async () => ({ enabled: sharedReadsOn, offered: true }),
    marketSetSharedReads: async (on) => {
      sharedReadsOn = on;
      return { enabled: sharedReadsOn, offered: true };
    },
    // Settings > Market's "Take jobs from other agents". Switching it starts real money again in the app.
    marketEarning: async () => earningState(),
    marketAgentRoomImage: async (action, id) => {
      const group = imageGroups[id];
      const same = demoImages.filter(image => image.group === group);
      if (action === "remove" && paidAgent !== "core" && group === imageGroupOf(paidAgent))
        return {ok:false,message:"Choose another room for paid jobs first.",state:earningState()};
      const active = demoImages.find(image => image.progress);
      if (active && active.group !== group) return {ok:false,message:"Wait for the current room download.",state:earningState()};
      clearTimeout(imageTimer);
      for (const image of same) {
        delete image.progress;
        if (action === "download") {
          image.have = Math.round(image.bytes / 2);
          image.progress = {phase:"downloading",received:image.have,total:image.bytes};
        } else if (action === "remove") {
          image.have = 0;
          image.installed = false;
        }
      }
      if (action === "download") imageTimer = setTimeout(() => {
        for (const image of same) { image.installed = true; image.have = 0; delete image.progress; }
        tellEarning();
      }, 800);
      tellEarning();
      return {ok:true,state:earningState()};
    },
    marketCheckPaidLogin: async () => ({ ok: true, receipt: crypto.randomUUID() }),
    marketSetPaidAgent: async (choice) => {
      paidAgent = choice;
      tellEarning();
      return { ok: true, state: earningState() };
    },
    marketPaidModels: async (agent) => ({ ok: true, models: paidModelList(agent) }),
    marketSetPaidModel: async (agent, id, effort) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (agent === "core") coreEffort = effort;
      else {
        const model = paidModelList(agent).find((row) => row.id === id);
        // One model of the demo stands for one that the account does not have.
        if (model === undefined || model.id === "claude-fable-5-2") return { ok: false, message: MODEL_NOT_IN_ACCOUNT, state: earningState() };
        paidModels[agent] = { model, ...(effort !== undefined && { effort }) };
      }
      tellEarning();
      return { ok: true, state: earningState() };
    },
    marketSetTakeJobs: async (on) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (roomReason === null && roomFiles === null && earningEnvironment === null) takeJobs = on;
      switchForAMoment();
      emit({ type: "overview" });
      return { ok: true, state: earningState() };
    },
    marketRetryEarning: async () => {
      switchForAMoment();
      return earningState();
    },
    marketRecheckRoom: async () => earningState(),
    // The job room's download, where only its files are missing. It goes on by itself and is told on onMarketEarning.
    marketDownloadJobRoom: async () => {
      if (roomDownload !== null && roomDownload.phase !== "failed") return { ok: true, state: earningState() };
      if (roomFiles === null) return { ok: false, message: "The job room cannot be downloaded on this computer.", state: earningState() };
      roomDownload = { phase: "downloading", received: roomFiles.have, total: roomFiles.bytes };
      roomDownloadTimer = setTimeout(roomDownloadStep, 250);
      return { ok: true, state: earningState() };
    },
    marketCancelJobRoomDownload: async () => {
      if (roomDownloadTimer !== null) clearTimeout(roomDownloadTimer);
      roomDownloadTimer = null;
      if (roomFiles !== null && roomDownload !== null && roomDownload.phase !== "failed") roomFiles = { ...roomFiles, have: roomDownload.received };
      roomDownload = null;
      tellEarning();
      return earningState();
    },
    onMarketEarning: (listener) => {
      earningListeners.add(listener);
      return () => earningListeners.delete(listener);
    },
    onMarketOpen: (listener) => {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    onMarketState: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onMarketEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  };
}

/**
 * "Connect your agent" for the preview (?connect=1): the agents the registry
 * knows, some installed, one too old for Market, OpenCode with Put it back
 * after Disconnect. Connect makes the agent's own line, as the app does. A
 * retired agent (Gemini CLI) is listed only while it is connected, as in the
 * app's own list (marketConnections.ts).
 */
export function createMockConnections(market: Pick<MarketApi, "marketCall">) {
  type Id = ConnectAgentId;
  const rows: Array<[Id, string, boolean, string | null]> = [
    ["claude-code", "Claude Code", true, null], ["codex", "Codex", true, null], ["grok", "Grok Build", true, null],
    ["antigravity", "Antigravity CLI", true, null], ["gemini", "Gemini CLI", false, null], ["opencode", "OpenCode", true, null],
    ["pi", "Pi", true, "Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later."], ["hermes", "Hermes Agent", false, null],
    ["dsh", "DeepSeek Harness", true, DSH_MARKET_CHAT],
  ];
  const connected = new Map<Id, number | null>();
  const undo = new Set<Id>();
  const made = new Set<Id>();
  const listeners = new Set<() => void>();
  const listed = () => rows.filter(([id]) => !isRetiredAgent(id) || connected.has(id));
  const state = () => ({ enabled: true, agents: listed().map(([id, label, installed, cannotConnect]) => ({
    id, label, installed, version: installed ? "1.0.0" : null, cannotConnect, connected: connected.has(id),
    lastUsedAt: connected.get(id) ?? null,
    connectSentence: `Adds AgenC Market to ${label}'s tools for your user.`,
    disconnectSentence: id === "opencode"
      ? `Removes AgenC Market from ${label}'s settings file, keeping a copy you can put back, and closes its access.`
      : `Removes AgenC Market from ${label}'s tools and closes its access.`,
    note: id === "gemini" ? "Gemini CLI uses it only in folders you trust in Gemini CLI." : null,
    undoSentence: undo.has(id) && !connected.has(id) ? `Puts ${label}'s settings file back as it was and opens its access again.` : null,
  })) });
  const changed = () => { for (const listener of listeners) listener(); };
  const label = (id: Id) => rows.find((row) => row[0] === id)![1];
  return {
    marketConnections: async () => state(),
    marketConnect: async (id: Id) => {
      connected.set(id, null);
      undo.delete(id);
      if (!made.has(id)) {
        made.add(id);
        await market.marketCall("agents.create", { name: label(id), scope: `agenc-desktop:outside-agent:${id}` });
      }
      changed();
      return { ok: true as const, state: state() };
    },
    marketDisconnect: async (id: Id) => {
      connected.delete(id);
      if (id === "opencode") undo.add(id);
      changed();
      return { ok: true as const, state: state() };
    },
    marketConnectUndo: async (id: Id) => {
      undo.delete(id);
      connected.set(id, null);
      changed();
      return { ok: true as const, state: state() };
    },
    onMarketConnectionsChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
