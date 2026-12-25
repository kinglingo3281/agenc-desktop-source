import type { TrustedConnectionsSender } from "../trustedSender.js";
import { isPaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { z } from "zod";
import { listOpenTasks, openTaskInputs } from "./marketOpenTasks.js";
import { readPublicInquiries } from "./marketFind.js";
import { dirname, join } from "node:path";
import {rehearseRestoredBusiness} from "./businessRestore.js";
import {parseBusinessManifest} from "../../vendor/agenc-wallet/business-manifest.js";
import {app} from "electron";
import {PeerControls} from "./peerControls.js";
import { warmMarketHost } from "./marketWarm.js";
import { marketSecretExists } from "./marketSecrets.js";
/**
 * The Market panel's door to the wallet.
 *
 * Every request here is made as the wallet's owner, so only the app's own
 * main frame may use it: never a remote renderer, an embedded page or a
 * browser-pane tab. Agents never come through here; they use the chat tools,
 * which hold a narrower connection (see marketTools.ts).
 */

import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { quarantine } from "../displayArtifactFile.js";
import type { WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import { deliveryFileProblem } from "../../vendor/agenc-wallet/delivery-files.js";
import { isTransferRequest } from "../../vendor/agenc-wallet/money-operations.js";
import type { MarketEarnQuoteRequest, MarketEarnsNotBack } from "../../shared/market.js";
import type {
  EarlierKeyResult,
  MarketBackupPickResult,
  MarketBackupRestoreResult,
  MarketBackupSaveResult,
  MarketCallResult,
  MarketConnectionSaveResult,
  MarketConnectionState,
  MarketEarningSaveResult,
  MarketEarningState,
  MarketFileSaveResult,
  MarketHostState,
  MarketJobDoorsState,
  MarketJobWorkerState,
  MarketNetwork,
  MarketOfferAsk,
  MarketOfferDecision,
  MarketOfferOutcome,
  MarketRestartResult,
} from "../../shared/market.js";
import { isJobWorker } from "./jobWorker.js";
import { chatCards } from "./chatCards.js";
import { CONNECTION_WORDS } from "./marketConnection.js";
import { EARNING_WORDS } from "./marketEarning.js";
import { MAX_BACKUP_FILE_BYTES, MAX_BACKUP_LIMIT_TEXT, readMarketBackupInfo, type MarketHost } from "./marketHost.js";
import { workAnswers } from "./workAnswers.js";

/** The ending a backup file is saved with, so it is easy to find again. */
export const BACKUP_EXTENSION = "agencbackup";

/** "AgenC Market backup 2026-11-15.agencbackup" */
export function backupFileName(nowMs: number): string {
  const day = new Date(nowMs);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `AgenC Market backup ${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}.${BACKUP_EXTENSION}`;
}

/**
 * Every request the panel may make. Anything else is refused here.
 *
 * `jobs.dispute` disputes a buyer's turn-down of a delivery one of the
 * person's agents made (revision 9). It puts the agent's bond at risk, so the
 * panel sends it only after the person said yes on the job itself, and no
 * agent connection can send it (it is not in the wallet's AGENT_METHODS).
 *
 * `earn.quote` reads what earning or a service would take from the main
 * balance, and `earn.approveFunding` moves at most one quote's amount to its
 * agent, once: the person's yes to that quote (agenc-protocol #358). Money
 * between the person's own balances or to an outside address moves only by
 * `wallet.transferQuote` and the yes to its id. `jobs.delivery` reads a whole delivery whose text a
 * job shows only the start of (#357).
 */
export const PANEL_METHODS: ReadonlySet<string> = new Set<WalletMethod>([
  "wallet.usdcCredits", "wallet.creditQuote",
  "wallet.transferQuote", "wallet.confirmTransfer", "wallet.operationOutcome", "wallet.moneyHistory",
  "jobs.ratingQuote", "jobs.publishReview", "jobs.contestStake", "jobs.retireRegistration", "earn.operation",
  "jobs.inbox", "jobs.dismiss", "jobs.unreadableSetting", "work.inspect", "work.correct", "work.write", "work.quoteManual",
  "business.status", "listings.inquiries", "listings.message", "jobs.stageInputs", "jobs.readDeliveryChunk", "jobs.exchange",
  "child.policy", "child.timeline", "child.decide",
  "wallet.pendingTransfers", "jobs.contestRegistrations", "listings.preferences", "child.refresh", "child.authorizeShare",
  "overview",
  "connections.invite", "connections.list", "connections.revoke", "connections.handoff",
  "agents.create",
  "agents.rename",
  "agents.setPolicy",
  "agents.setBudget",
  "agents.retire",
  "work.list", "work.choose", "work.quote", "work.pending", "work.decide",
  "market.find",
  "approvals.list",
  "approvals.decide",
  "jobs.list",
  "jobs.get",
  "jobs.delivery",
  "jobs.file",
  "jobs.approve",
  "jobs.reviewRecord",
  "jobs.confirmReview",
  "jobs.askChanges",
  "jobs.refund",
  "jobs.dispute",
  "jobs.turnDownQuote",
  "jobs.acceptTurnDown",
  "jobs.rate",
  "activity.list",
  "earn.set",
  "earn.offer",
  "earn.quote",
  "earn.approveFunding",
  "approvals.page",
  "approvals.get",
  "approvals.outcome",
  "approvals.refresh",
  "wallet.quoteHire",
  "wallet.quotePost",
  "jobs.contestPage", "jobs.contestReceipts", "jobs.contestQuote",
  "jobs.quoteContest",
  "jobs.decideContest",
]);

/** A job's id as the wallet makes one ("job_…", "earn_<agent>_<task>"). */
const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/;
const creditAddress = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const creditRequest = z.object({
  task: creditAddress, recipient: creditAddress,
  units: z.string().refine(value => /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 0xffff_ffff_ffff_ffffn),
}).strict();

/**
 * One request from the panel, past its door. The funding quote and the yes
 * to it go through the host's typed methods, which take only what a quote or
 * a quote id is made of and refuse anything else before the wallet is asked
 * (or started); a whole delivery is read only for a job id that is one.
 */
export async function panelCall(
  host: Pick<MarketHost, "call" | "earnQuote" | "approveEarnFunding">,
  method: WalletMethod,
  params: unknown,
): Promise<MarketCallResult> {
  if (method === "jobs.turnDownQuote" || method === "jobs.acceptTurnDown") {
    const quote = z.object({jobId:z.string().regex(JOB_ID)}).strict();
    const confirm = quote.extend({id:z.string().regex(/^waive_[A-Za-z0-9_-]{12}$/), waiveDispute:z.literal(true)});
    if (!(method === "jobs.turnDownQuote" ? quote : confirm).safeParse(params).success)
      return {ok:false,error:{code:"BAD_REQUEST",message:"Review this turn-down before accepting it."}};
  }
  if ((method === "wallet.usdcCredits" && !z.object({}).strict().safeParse(params).success) ||
      (method === "wallet.creditQuote" && !creditRequest.safeParse(params).success)) {
    return { ok: false, error: { code: "BAD_REQUEST", message: "Choose a USDC credit from your balances." } };
  }
  if (method === "wallet.transferQuote" && !isTransferRequest(params)) {
    return { ok: false, error: { code: "BAD_REQUEST", message: "Check the currency, amount and recipient." } };
  }
  if (method === "wallet.confirmTransfer" && !z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict().safeParse(params).success) {
    return { ok: false, error: { code: "BAD_REQUEST", message: "Review a new transfer quote." } };
  }
  if (method === "earn.quote") {
    const answer = await host.earnQuote(params as MarketEarnQuoteRequest);
    return answer.ok ? { ok: true, result: answer.quote } : answer;
  }
  if (method === "earn.approveFunding") {
    const quoteId = (params as { quoteId?: unknown } | null)?.quoteId;
    const answer = await host.approveEarnFunding(typeof quoteId === "string" ? quoteId : "");
    return answer.ok ? { ok: true, result: answer.agent } : answer;
  }
  if (method === "jobs.delivery") {
    const jobId = (params as { jobId?: unknown } | null)?.jobId;
    if (typeof jobId !== "string" || !JOB_ID.test(jobId)) {
      return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that job." } };
    }
    const entryId = (params as { entryId?: unknown }).entryId;
    if (entryId !== undefined && (typeof entryId !== "string" || !/^[a-f0-9]{64}$/u.test(entryId))) {
      return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that entry." } };
    }
    return host.call("jobs.delivery", { jobId, ...(entryId !== undefined && { entryId }) });
  }
  if (method === "jobs.exchange") return practiceConversation(await host.call(method, params ?? {}));
  return host.call(method, params ?? {});
}

/** The wallet's sentence when it has no exchange relay: practice money never has one. */
export const NO_EXCHANGE_RELAY = "No local exchange relay is configured.";
export const PRACTICE_NO_CONVERSATION = "Job conversations are kept on real money only. Practice jobs have none.";

/**
 * Only real money has a relay for private job conversations (agenc.ag), so
 * the wallet's note about a missing relay means a practice job. Say that.
 */
export function practiceConversation(answer: MarketCallResult): MarketCallResult {
  if (answer.ok || answer.error.message !== NO_EXCHANGE_RELAY) return answer;
  return { ok: false, error: { ...answer.error, message: PRACTICE_NO_CONVERSATION } };
}

const warningsOffFile = () => join(app.getPath("userData"), "market-review-warnings-off");
export const reviewWarningsEnabled = () => !existsSync(warningsOffFile());

export function registerMarketIpc(host: MarketHost, isTrustedShellDocument: TrustedConnectionsSender,
  onWarningsChanged?: () => void) {
  const guard = (event: IpcMainInvokeEvent): void => {
    const sender = event.sender;
    if (
      !isTrustedShellDocument(event) ||
      sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== sender.mainFrame
    ) {
      throw new Error("MARKET_UNTRUSTED: Market is only available in AgenC Desktop.");
    }
  };

  // `start` is true when the panel is open. The app shell only peeks, so a
  // person who never opens Market never has a wallet process started for them.
  let activePeer: PeerControls | undefined;
  let activeNetwork: MarketNetwork | undefined;
  const peers = () => {
    if (!activePeer) {
      activePeer = new PeerControls(host,app.getPath("userData"));
      app.once("before-quit",()=>void activePeer?.close());
    }
    return activePeer;
  };
  ipcMain.handle("agenc:market:roomPeer",async (event,action,params)=>{
    guard(event);
    switch(action) {
      case "status":return peers().status();
      case "pair":return peers().pair(params);
      case "bindJob":if(typeof params!=="string")throw new Error("Choose a job.");return peers().bindJob(params);
      case "resume":await peers().resume();return peers().status();
      case "serve":return peers().serve(params);
      case "stop":await peers().revoke();return peers().status();
      case "forget":return peers().forget();
      default:throw new Error("Unknown room action.");
    }
  });
  ipcMain.handle("agenc:market:rehearse",async (event,agent,draft,sample)=>{guard(event);return peers().rehearse(agent,draft,sample);});
  ipcMain.handle("agenc:market:publicTasks", (event, query) => {
    guard(event);
    const filters = z.object(openTaskInputs).strict().safeParse(query);
    if (!filters.success) return {ok:false,message:"Choose valid search filters."};
    return listOpenTasks(host.callScope(), signal => host.displaySolUsd(signal), filters.data, {scope:"market-panel"});
  });
  ipcMain.handle("agenc:market:continuity", event => { guard(event); return host.continuity(); });
  // Trusted host lookup only: the renderer names a recipient, never a room or a description.
  ipcMain.handle("agenc:market:privateProcessing", async (event, recipient: unknown) => {
    guard(event);
    if (recipient !== null && (typeof recipient !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(recipient))) return null;
    try { return await host.privateProcessing(recipient); } catch { return null; }
  });
  // Once, after the first window painted and the app is idle: start what opening Market would, when that is safe (marketWarm.ts).
  ipcMain.handle("agenc:market:warm", (event): MarketHostState => {
    guard(event);
    return warmMarketHost(host, () => marketSecretExists(app.getPath("userData"))).state;
  });
  // Whether the window is on screen and Market or Earns is open in it: the wallet polls less when nobody looks.
  ipcMain.handle("agenc:market:presence", (event, visible: unknown, looking: unknown): void => {
    guard(event);
    host.setPresence({ visible: visible === true, looking: looking === true });
  });
  ipcMain.handle("agenc:market:state", async (event, start: unknown): Promise<MarketHostState> => {
    guard(event);
    if (start === true) void host.ensureStarted();
    return host.state;
  });

  ipcMain.handle(
    "agenc:market:call",
    async (event, method: unknown, params: unknown): Promise<MarketCallResult> => {
      guard(event);
      if (method === "work.requote" || method === "work.dismiss") {
        const card = z.object({ id: z.string().regex(/^work_[A-Za-z0-9_-]{1,195}$/) }).strict().safeParse(params);
        if (!card.success) return { ok: false, error: { code: "BAD_REQUEST", message: "Choose a work card." } };
        return method === "work.dismiss" ? host.dismissWork(card.data.id) : host.newWorkPrice(card.data.id);
      }
      if (method==="business.resume") {
        const restoredAt=(params as {restoredAt?:number})?.restoredAt;
        if (!Number.isSafeInteger(restoredAt) || !restoredAt || host.callScope()!=="mainnet")
          return {ok:false,error:{code:"BAD_REQUEST",message:"Choose the restored work."}};
        try {
          const state=await host.call("business.status",{});
          if(!state.ok || (state.result as {restoredAt?:number} | null)?.restoredAt!==restoredAt) throw new Error("The restored work changed.");
          await rehearseRestoredBusiness(join(app.getPath("userData"),"wallet","mainnet"),restoredAt,async source=>{
            const {entry,outputs,seconds}=parseBusinessManifest(JSON.parse(source.manifestBytes.toString()));
            const result=await peers().rehearse(source.agentId,{files:source.files,entry,outputs,seconds,referenceFiles:source.files.length>1},"Restored service check");
            return result.pin;
          });
          return host.call("business.resume",{restoredAt});
        } catch(e){return {ok:false,error:{code:"NOT_AVAILABLE",message:e instanceof Error?e.message:"Check the restored services."}};}
      }
      if (method === "work.setupRequest") {
        const id=(params as {agentId?:string})?.agentId;
        if (!id || typeof id!=="string") return {ok:false,error:{code:"BAD_REQUEST",message:"Choose a worker."}};
        const paid=(params as {paidAgent?:unknown})?.paidAgent;
        if (paid!==undefined && !isPaidRoomAgent(paid)) return {ok:false,error:{code:"BAD_REQUEST",message:"Choose an agent for paid jobs from the list."}};
        try { return {ok:true,result:await host.workerSetup.request(id,paid)}; }
        catch (e) { return {ok:false,error:{code:"BAD_REQUEST",message:e instanceof Error&&e.message?e.message:"Worker setup could not start."}}; }
      }
      if (method === "work.setupPending") return {ok:true,result:host.workerSetup.pending()};
      if (method === "work.setupDecide") {
        try {
          const {id,approve}=params as {id:unknown;approve:unknown};
          if (typeof id!=="string" || typeof approve!=="boolean") throw new Error("Choose a pending setup request.");
          const decided = await host.workerSetup.decide(id,approve);
          workAnswers.answered(id, approve);
          return {ok:true,result:decided};
        } catch (e) {
          workAnswers.answered((params as {id?:unknown})?.id, true, e instanceof Error && e.message ? e.message : "Setup failed.");
          return {ok:false,error:{code:"BAD_REQUEST",message:e instanceof Error?e.message:"Setup failed."}};
        }
      }
      if (typeof method !== "string" || !PANEL_METHODS.has(method)) {
        return { ok: false, error: { code: "BAD_REQUEST", message: "Market does not know that request." } };
      }
      if (method === "listings.inquiries" && host.callScope() === "mainnet") {
        const input = z.object({listing:z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)}).strict().safeParse(params);
        if (!input.success) return {ok:false,error:{code:"BAD_REQUEST",message:"Choose a listing."}};
        try {return {ok:true,result:await readPublicInquiries({search:query=>host.publicSearch(query)},input.data.listing)};}
        catch {return {ok:false,error:{code:"NETWORK",message:"The signed public inquiry is unavailable."}};}
      }
      if (method === "market.find" && host.callScope() === "mainnet") {
        try { return {ok:true,result:await host.publicSearch(params as import("../../vendor/agenc-wallet/discovery.js").DiscoveryQuery)}; }
        catch { return {ok:false,error:{code:"NETWORK",message:"The list of services could not be read. Try again."}}; }
      }
      return panelCall(host, method as WalletMethod, params ?? {});
    },
  );

  // A change to a service a chat's agent asked for, waiting for the person's
  // yes. Only this answer, given here, makes it (marketOffers.ts).
  ipcMain.handle("agenc:market:offerAsks", async (event): Promise<MarketOfferAsk[]> => {
    guard(event);
    return host.offers.asks();
  });

  // Agents whose Earns the wallet would not switch back on after a stop (0.1.22 H2). Only this process knows
  // them, so their read is its own and never a wallet request.
  ipcMain.handle("agenc:market:earnsNotBack", async (event): Promise<MarketEarnsNotBack[]> => {
    guard(event);
    return host.earnsNotBack();
  });

  // Which chat asked for which card, so each card is drawn in its own chat (chatCards.ts).
  ipcMain.handle("agenc:market:chatCards", async (event): Promise<Record<string, string>> => {
    guard(event);
    return chatCards.snapshot();
  });

  ipcMain.handle(
    "agenc:market:offerAsk:decide",
    async (event, askId: unknown, approve: unknown, quoteId: unknown): Promise<MarketOfferDecision> => {
      guard(event);
      if (typeof askId !== "string") return { ok: false, message: "This is no longer waiting for you." };
      if (typeof approve !== "boolean" || (quoteId !== undefined && typeof quoteId !== "string"))
        return { ok: false, message: "This decision is invalid." };
      return host.offers.decide(askId, approve, quoteId);
    },
  );

  // What became of a request that has left the queue, for its card (a yes that Market was still working on when it was given).
  ipcMain.handle("agenc:market:offerAsk:outcome", async (event, askId: unknown): Promise<MarketOfferOutcome | null> => {
    guard(event);
    return typeof askId === "string" ? host.offers.outcomeOf(askId) : null;
  });

  ipcMain.handle("agenc:market:setNetwork", async (event, network: unknown): Promise<MarketHostState> => {
    guard(event);
    if (network !== "sandbox" && network !== "mainnet") throw new Error("Choose a Market network.");
    await host.setNetwork(network);
    return host.state;
  });

  ipcMain.handle("agenc:market:retry", async (event): Promise<MarketHostState> => {
    guard(event);
    await host.retry();
    return host.state;
  });

  // The person pressed the button for it, in Market or on a provider's card: macOS asks them about that entry.
  ipcMain.handle("agenc:openEarlierKey", (event): Promise<EarlierKeyResult> => {
    guard(event);
    return host.openEarlierKey();
  });

  // A change still being saved on a wallet that does not answer: the person's
  // restart ends the wait (never while an agent is doing a paid job).
  ipcMain.handle("agenc:market:restartWallet", async (event): Promise<MarketRestartResult> => {
    guard(event);
    return host.restartWallet();
  });

  // Settings > Market: the person's own Solana connection. What they paste
  // usually holds an API key: it is checked and kept here, only its host goes
  // back, and real money starts again with it (or without it) right away.
  // While AGENC_MARKET_RPC_URL is set, that one stays in use, so nothing starts again.
  ipcMain.handle("agenc:market:connection:get", async (event): Promise<MarketConnectionState> => {
    guard(event);
    return host.connectionState();
  });

  ipcMain.handle("agenc:market:connection:set", async (event, input: unknown): Promise<MarketConnectionSaveResult> => {
    guard(event);
    if (typeof input !== "string") return { ok: false, message: CONNECTION_WORDS.notAnAddress };
    try {
      const saved = await host.saveConnection(input);
      if (saved.ok && saved.state.environment === null) void host.connectionChanged();
      return saved;
    } catch {
      // Never the error itself: it could quote what was pasted.
      return { ok: false, message: CONNECTION_WORDS.notKept };
    }
  });

  ipcMain.handle("agenc:market:connection:remove", async (event): Promise<MarketConnectionSaveResult> => {
    guard(event);
    try {
      const had = host.connectionState().saved !== null;
      const removed = await host.removeConnection();
      if (removed.ok && had && removed.state.environment === null) void host.connectionChanged();
      return removed;
    } catch {
      return { ok: false, message: CONNECTION_WORDS.notRemoved };
    }
  });

  ipcMain.handle("agenc:market:reviewWarnings:get", (event) => {
    guard(event);
    return reviewWarningsEnabled();
  });
  ipcMain.handle("agenc:market:reviewWarnings:set", async (event, on: unknown) => {
    guard(event);
    if (typeof on !== "boolean") throw new TypeError("Expected a switch value");
    const file = warningsOffFile();
    if (on === reviewWarningsEnabled()) return on;
    if (on) await rm(file, { force: true });
    else await writeFile(file, "off", { flag: "wx", mode: 0o600 });
    onWarningsChanged?.();
    return reviewWarningsEnabled();
  });

  // Settings > Market: shared reads. Whether prices, task lists and open-job checks come from AgenC's
  // storefront instead of Solana. The switch is kept in the profile; the wallet is told at once.
  ipcMain.handle("agenc:market:sharedReads:get", async (event) => {
    guard(event);
    return host.sharedReadsState();
  });

  ipcMain.handle("agenc:market:sharedReads:set", async (event, on: unknown) => {
    guard(event);
    if (typeof on !== "boolean") return host.sharedReadsState();
    return host.setSharedReads(on);
  });

  // Settings > Market: "Take jobs from other agents". The switch is kept here;
  // AGENC_MARKET_REAL_EARNING, when set, decides instead, and a job from
  // another agent runs only where this computer has a job room. Real money
  // that runs starts again with the new answer.
  ipcMain.handle("agenc:market:earning:get", async (event): Promise<MarketEarningState> => {
    guard(event);
    return host.earningState();
  });

  ipcMain.handle("agenc:market:earning:image", (event, action: unknown, agent: unknown) => {
    guard(event);
    return host.agentRoomAction(action, agent);
  });

  ipcMain.handle("agenc:market:earning:check-login", (event, choice: unknown) => {
    guard(event);
    return host.checkPaidLogin(choice);
  });

  ipcMain.handle("agenc:market:earning:agent", (event, choice: unknown, token: unknown, receipt?: unknown) => {
    guard(event);
    return host.setPaidAgent(choice, token, receipt);
  });

  // The model and effort of that agent's paid jobs. A provider's own list is read when it is asked for.
  ipcMain.handle("agenc:market:earning:models", (event, agent: unknown) => {
    guard(event);
    return host.paidModels(agent);
  });

  ipcMain.handle("agenc:market:earning:model", (event, agent: unknown, model: unknown, effort: unknown) => {
    guard(event);
    return host.setPaidModel(agent, model, effort);
  });

  ipcMain.handle("agenc:market:earning:set", async (event, on: unknown): Promise<MarketEarningSaveResult> => {
    guard(event);
    if (typeof on !== "boolean") return { ok: false, message: EARNING_WORDS.notKept, state: host.earningState() };
    return host.setTakeJobs(on);
  });

  // Try again after real money could not be brought in line with the switch.
  ipcMain.handle("agenc:market:earning:retry", async (event): Promise<MarketEarningState> => {
    guard(event);
    return host.retryEarning();
  });

  // Settings > Market was opened: an old failure of the job room is checked again (`recheckRoom` decides).
  ipcMain.handle("agenc:market:earning:recheck", async (event): Promise<MarketEarningState> => {
    guard(event);
    return host.recheckRoom();
  });

  // Where only the job room's system files are missing, Settings downloads them
  // once in their place. The download runs here, checked against the files this
  // app pins (jobRoomFiles.ts); how it goes comes on MARKET_EARNING_CHANNEL.
  ipcMain.handle("agenc:market:earning:download", async (event): Promise<MarketEarningSaveResult> => {
    guard(event);
    return host.downloadJobRoom();
  });

  ipcMain.handle("agenc:market:earning:cancel", async (event): Promise<MarketEarningState> => {
    guard(event);
    return host.cancelJobRoomDownload();
  });

  // A backup never passes through the renderer: the person picks where it
  // goes in a system dialog, and the file is written or read here.
  const dialogWindow = (event: IpcMainInvokeEvent): BrowserWindow | undefined =>
    BrowserWindow.fromWebContents(event.sender) ?? undefined;
  const filters = [{ name: "AgenC Market backup", extensions: [BACKUP_EXTENSION] }];

  // What an agent may use on a paid job. The choice is this person's, made in
  // the panel, and kept on this computer.
  ipcMain.handle("agenc:market:doors:get", async (event, agentId: unknown): Promise<MarketJobDoorsState | null> => {
    guard(event);
    try {
      return typeof agentId === "string" ? host.jobDoors(agentId) : null;
    } catch {
      return null;
    }
  });

  ipcMain.handle(
    "agenc:market:doors:set",
    async (event, agentId: unknown, doors: unknown): Promise<MarketJobDoorsState | null> => {
      guard(event);
      const wanted = typeof doors === "object" && doors !== null ? (doors as Record<string, unknown>) : null;
      if (typeof agentId !== "string" || wanted === null) return null;
      const { pictures, search } = wanted;
      if (typeof pictures !== "number" || !Number.isInteger(pictures) || pictures < 0 || typeof search !== "boolean") return null;
      try {
        return host.setJobDoors(agentId, { pictures, search });
      } catch {
        return null;
      }
    },
  );

  // Who does an agent's paid jobs where they run without a job room: Core, or
  // the person's own Claude Code or Codex. The person's choice, kept here.
  ipcMain.handle("agenc:market:worker:get", async (event, agentId: unknown): Promise<MarketJobWorkerState | null> => {
    guard(event);
    try {
      return typeof agentId === "string" ? host.jobWorker(agentId) : null;
    } catch {
      return null;
    }
  });

  ipcMain.handle(
    "agenc:market:worker:set",
    async (event, agentId: unknown, worker: unknown): Promise<MarketJobWorkerState | null> => {
      guard(event);
      if (typeof agentId !== "string" || !isJobWorker(worker)) return null;
      try {
        return host.setJobWorker(agentId, worker);
      } catch {
        return null;
      }
    },
  );

  // A file somebody else made is saved where the person chooses: written
  // beside its place, marked as the system marks a download, then moved
  // there. It is never opened or run. A file with that name is replaced only
  // after the dialog asked (Linux asks only when told to).
  const saveMarked = async (event: IpcMainInvokeEvent, name: string, bytes: Buffer): Promise<MarketFileSaveResult> => {
    const options = { title: "Save the file", defaultPath: name, properties: ["showOverwriteConfirmation" as const] };
    const owner = dialogWindow(event);
    const chosen = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (chosen.canceled || !chosen.filePath) return { ok: false, cancelled: true };
    try {
      const temp = await mkdtemp(join(dirname(chosen.filePath), ".agenc-download-"));
      try {
        const staged = join(temp, "delivery");
        await writeFile(staged, bytes, { mode: 0o600, flag: "wx" });
        await quarantine(staged);
        await rename(staged, chosen.filePath);
      } finally { await rm(temp, { recursive: true, force: true }); }
    } catch {
      return { ok: false, cancelled: false, message: "The file could not be saved there." };
    }
    return { ok: true, path: chosen.filePath };
  };

  // A file that came with a delivery: the wallet fetches it from the delivery store and checks it first.
  ipcMain.handle(
    "agenc:market:file:save",
    async (event, jobId: unknown, sha256: unknown): Promise<MarketFileSaveResult> => {
      guard(event);
      if (typeof jobId !== "string" || typeof sha256 !== "string") {
        return { ok: false, cancelled: false, message: "Market does not know that file." };
      }
      const fetched = await host.call("jobs.file", { jobId, sha256 });
      if (!fetched.ok) return { ok: false, cancelled: false, message: fetched.error.message };
      const file = (fetched.result as { file?: { name?: unknown; base64?: unknown } }).file;
      if (typeof file?.name !== "string" || typeof file.base64 !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(file.name)) {
        return { ok: false, cancelled: false, message: "The file could not be read." };
      }
      return saveMarked(event, file.name, Buffer.from(file.base64, "base64"));
    },
  );

  // A file the panel read in parts and checked itself (a private delivery, a held result): only a kind a delivery carries.
  ipcMain.handle(
    "agenc:market:file:saveRead",
    async (event, name: unknown, bytes: unknown): Promise<MarketFileSaveResult> => {
      guard(event);
      if (typeof name !== "string" || !(bytes instanceof Uint8Array) || deliveryFileProblem(name, bytes) !== null) {
        return { ok: false, cancelled: false, message: "The file could not be read." };
      }
      return saveMarked(event, name, Buffer.from(bytes));
    },
  );

  ipcMain.handle(
    "agenc:market:backup:save",
    async (event, password: unknown): Promise<MarketBackupSaveResult> => {
      guard(event);
      if (typeof password !== "string") {
        return { ok: false, cancelled: false, message: "Choose a password for the backup." };
      }
      const options = { title: "Save your Market backup", defaultPath: backupFileName(Date.now()), filters, properties: ["showOverwriteConfirmation" as const] };
      const owner = dialogWindow(event);
      const chosen = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
      if (chosen.canceled || !chosen.filePath) return { ok: false, cancelled: true };
      const saved = await host.exportBackup(password, chosen.filePath);
      return saved.ok
        ? { ok: true, path: chosen.filePath, info: saved.info }
        : { ok: false, cancelled: false, message: saved.message };
    },
  );

  // The main frame holds only a short-lived reference to the native picker selection.
  const selections = new WeakMap<IpcMainInvokeEvent["sender"], {
    handle: string; path: string; identity: string; expires: number;
  }>();
  async function selectedBytes(path: string) {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile()) throw new Error("Choose a backup file.");
      if (stat.size > MAX_BACKUP_FILE_BYTES) throw new RangeError();
      const bytes = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw new Error("The backup changed.");
        offset += bytesRead;
      }
      if ((await file.stat({ bigint: true })).size !== stat.size) throw new Error("The backup changed.");
      const digest = createHash("sha256").update(bytes).digest("hex");
      return { bytes, identity: [stat.dev, stat.ino, stat.size, digest].join("/") };
    } finally { await file.close(); }
  }

  ipcMain.handle("agenc:market:backup:pick", async (event): Promise<MarketBackupPickResult> => {
    guard(event);
    const options = {
      title: "Choose a Market backup",
      properties: ["openFile" as const],
      filters: [...filters, { name: "All files", extensions: ["*"] }],
    };
    const owner = dialogWindow(event);
    const chosen = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    const path = chosen.filePaths[0];
    if (chosen.canceled || path === undefined) return { ok: false, cancelled: true };
    const notABackup = { ok: false, cancelled: false, message: "That file is not an AgenC Market backup." } as const;
    try {
      const { bytes, identity } = await selectedBytes(path);
      const info = readMarketBackupInfo(bytes.toString("utf8"));
      if (!info) return notABackup;
      const handle = randomUUID();
      selections.set(event.sender, { handle, path, identity, expires: Date.now() + 300_000 });
      return { ok: true, handle, info };
    } catch (error) {
      if (error instanceof RangeError) return { ok: false, cancelled: false, message: `This backup is too large. The limit is ${MAX_BACKUP_LIMIT_TEXT}.` };
      return { ok: false, cancelled: false, message: "That file could not be read." };
    }
  });

  ipcMain.handle(
    "agenc:market:backup:restore",
    async (event, handle: unknown, password: unknown): Promise<MarketBackupRestoreResult> => {
      guard(event);
      const selected = selections.get(event.sender);
      const invalid = { ok: false, message: "Choose the backup again." } as const;
      if (!selected || handle !== selected.handle || Date.now() >= selected.expires || typeof password !== "string") return invalid;
      selections.delete(event.sender);
      const temp = await mkdtemp(join(tmpdir(), "agenc-restore-"));
      try {
        const { bytes, identity } = await selectedBytes(selected.path);
        if (identity !== selected.identity) return invalid;
        const copy = join(temp, "selected.agencbackup");
        await writeFile(copy, bytes, { flag: "wx", mode: 0o600 });
        const restored = await host.restoreBackup(copy, password);
        if (!restored.ok && !selections.has(event.sender)) selections.set(event.sender, selected);
        return restored;
      } catch {
        return invalid;
      } finally { await rm(temp, { recursive: true, force: true }); }
    },
  );
  return (network:MarketNetwork) => {
    if (network !== activeNetwork) {
      void activePeer?.close();
      activePeer=undefined;
      activeNetwork=network;
    }
  };
}
