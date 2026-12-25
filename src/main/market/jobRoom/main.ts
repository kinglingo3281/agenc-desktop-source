import { fitsClaimTokenLimit } from "./acp/profiles.js";
/**
 * The job room program. Built into one file (scripts/build-job-room.mjs) and
 * run by plain Node, outside the app:
 *
 *   job <room-dir> <agenc-command> <seconds> <assets-dir> <outbox> <files> <pay> [claim-expiry] [request-source] <request>
 *       Do one paid job. Prints the delivery and exits 0, or prints why not
 *       on standard error and exits 1. The request is one argument and stays
 *       data all the way into Core. <outbox> is where files for the delivery
 *       are left for the wallet, <files> is what a file's sha-256 is added to
 *       to make its address, and <pay> is the least the job pays in US cents;
 *       each may be empty (the wallet fills them in, see its `earn.executor`).
 *
 *   self-test <assets-dir> <scratch-dir>
 *       Prove the room holds on this computer. Prints a JSON report; exits 0
 *       only when every check passed.
 *
 *   exec <assets-dir> <scratch-dir> <seconds> <command>
 *       Run one command in a fresh room and print what it printed. For
 *       looking at the room by hand.
 */

import { accessSync, constants, existsSync, statSync } from "node:fs";
import { openCoreClaim } from "./coreClaim.js";
import { walletLife } from "./walletLife.js";
import { managedSettingsProblem } from "./managedSettings.js";
import { claimCutoff, deadlineSignal, monotonicMs } from "./claimClock.js";
import { bindPaidClaim, paidAgentChoice, paidLoginCurrent, paidRoomScope, markPaidAgentRefused, ROOM_AGENT_ONLY, selectionEpochValid } from "../paidAgent.js";
import { claimChoice, claimCoreEffort, heldChoice, heldCoreEffort } from "./connected/claimSpend.js";
import { coreJobModel } from "../coreJobEffort.js";
import { AROUND_JOB_MS, checkedChoice, LONGEST_JOB_MS, paidCoreEffort, paidModelChoice } from "../paidModelChoice.js";
import { CHOOSE_MODEL_AGAIN, MODEL_ADMISSION, CODEX_PLAN_UNAVAILABLE, isCodexChoice, paidJobMs, paidJobsOff, readRoomLoginRecord, roomLoginRecord, roomLoginWords, type RoomLoginReason } from "../../../shared/paidAgent.js";
import { modelWords } from "../../../shared/paidModels.js";
import { isPiRoomAgent } from "../../../shared/piRoomAgents.js";
import { loadPaidImage } from "./acp/images.js";
import { isPaidRoomAgent, type PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { peerCommand } from "../peerExecutor.js";
import { readRoomReviewInputs } from "./reviewInputs.js";
import { fetchRepository, orderedRepository, repositoryUnread } from "./repository.js";
import { loadServiceBundle, rehearseService } from "./serviceBundle.js";
import { validServicePin } from "../../../vendor/agenc-wallet/seller-terms.js";
import { rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JOB_STOPPED, jobStopSignal, KEY_REFUSED_EXIT, noDeliveryExit, ORDER_INPUT_EXIT, paidJobKeyProblem, runJob } from "./job.js";
import { clearJobFailure, keepJobFailure, keepRoomCheckResult, NO_CHECKED_MODEL, noDeliveryLine } from "../jobFailure.js";
import { ROOM_CHECK_UNKNOWN, roomCheckWords } from "../roomCheckWords.js";
import { checkRoomProvider, KeyDoorUnavailable, leasePaidLogin, noRoomLoginLine, readJobKeys, reportKeyFailure } from "./jobKeysClient.js";
import { checkLease, CODEX_LOGIN_CHANGED, ROOM_CHANGED } from "./checkLease.js";
import { connectRoomHost, RoomSupplier } from "./childRoomClient.js";
import { recordsFolder } from "./coreRecord.js";
import { readProcessing } from "./processing.js";
import { connectRoomExchange } from "../../../vendor/agenc-wallet/room-exchange.js";
import { earlierAnswers, roomExchange } from "./jobExchange.js";
import { checkOutputAgreement } from "../../../vendor/agenc-wallet/job-exchange.js";
import { builtPins } from "./pins.js";
import { roomSelfTest } from "./probe.js";
import { closeRoom, loadRoomAssets, openRoom, randomName, readyRoomHost, roomArch, RoomImageError, RoomUnavailable, runInRoom } from "./room.js";
import { VFKIT_FILE } from "./vz.js";

const BAD_USAGE = 70;
/** Desktop's words for a wallet of an earlier version (`ROOM_NEEDS_UPDATE` in roomCheckWords.ts). */
const ROOM_NEEDS_UPDATE = "This agent's room needs a Market update. Market updates itself when paid jobs are idle.";
/** A check before a claim stopped by the wallet, the claim's clock or a change made meanwhile: nothing for the seller to fix. */
const CUT_SHORT: ReadonlySet<string> = new Set(["The wallet stopped.", "The claim deadline passed.", ROOM_CHANGED, CODEX_LOGIN_CHANGED]);


/** Desktop gave the room no login for the chosen agent, for a reason of the closed set: said in words made here, kept as its code. */
class RoomLoginUnavailable extends RoomUnavailable {
  constructor(readonly login: RoomLoginReason) { super(roomLoginWords(login)); }
}

/** On a Mac, vfkit ships beside this program: vendor/ in development, the app's resources in a build. */
const places = { vfkit: join(dirname(fileURLToPath(import.meta.url)), VFKIT_FILE) };

/** Write and wait until it is really written: the process exits right after. */
function print(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((resolve) => {
    stream.write(text, () => resolve());
  });
}

function wholeSeconds(text: string | undefined, most: number): number | null {
  if (text === undefined || !/^[0-9]{1,6}$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= most ? value : null;
}

async function main(argv: readonly string[]): Promise<number> {
  const [mode, ...rest] = argv;
  if (mode === "peer-ready" || mode === "peer-job") return peerCommand(mode,rest);
  if (mode === "job") {
    const [roomDir, agencCommand, secondsText, assetsDir, outboxText, filesText, payText] = rest;
    const request = rest.at(-1);
    // Legacy callers provide no provenance. Only the wallet can mark a request as its own.
    const meta = rest.slice(7, -1);
    let monotonicDeadline: number | undefined;
    if (meta.length && meta[0] !== "own" && meta[0] !== "external") {
      const expiry = meta.shift()!;
      if (!["external", "own"].includes(meta[0] ?? "")) return BAD_USAGE;
      try { monotonicDeadline = claimCutoff(expiry); } catch { return BAD_USAGE; }
    }
    if (meta.length > 2) return BAD_USAGE;
    const requestSource = meta[0] === "own" ? "own" : "external";
    const seconds = wholeSeconds(secondsText, 24 * 3600);
    // A wallet that does not know one of these leaves its name in place.
    const given = (value: string | undefined): string => (value === undefined || value.startsWith("{") ? "" : value);
    const outboxDir = given(outboxText);
    const filesPrefix = given(filesText);
    const pay = given(payText);
    if (
      roomDir === undefined || !isAbsolute(roomDir) ||
      agencCommand === undefined || (!isAbsolute(agencCommand) && agencCommand !== ROOM_AGENT_ONLY) ||
      assetsDir === undefined || !isAbsolute(assetsDir) ||
      seconds === null || typeof request !== "string" || request.length === 0 || (rest.length < 8 || rest.length > 11) ||
      (outboxDir !== "" && !isAbsolute(outboxDir)) ||
      (filesPrefix !== "" && !/^(https|agenc):\/\/[^\s]{1,300}$/.test(filesPrefix)) ||
      (pay !== "" && !/^[0-9]{1,9}$/.test(pay))
    ) {
      return BAD_USAGE;
    }
    // Asked to stop (its wallet closed), the job ends its turn and its agent
    // before the program exits, instead of being cut off mid-turn.
    // A separate argv slot set by the wallet. The final prompt is always opaque.
    const scope = meta[1] === undefined ? null : JSON.parse(meta[1]);
    if (scope && (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(scope.task) ||
        (scope.receipt !== null && (typeof scope.receipt !== "string" || !isAbsolute(scope.receipt))) ||
        (scope.pin !== null && (!validServicePin(scope.pin) || typeof scope.bundleDir !== "string" || !isAbsolute(scope.bundleDir)))))
      return BAD_USAGE;
    // The ChatGPT plan takes no paid jobs in this version (`paidJobsOff`): its job is not run and its login is not
    // asked for. Exit 78 gives the claim back, with the words Settings says (`plainJobFailure`).
    if (paidJobsOff(paidAgentChoice(dirname(roomDir)))) {
      await print(process.stderr, noDeliveryLine(CODEX_PLAN_UNAVAILABLE) + "\n");
      return KEY_REFUSED_EXIT;
    }
    const stop = jobStopSignal();
    const life = process.env.AGENC_JOB_WALLET_PID ? walletLife(process.env.AGENC_JOB_WALLET_PID) : undefined;
    const parent = life ? AbortSignal.any([stop, life.signal]) : stop;
    const signal = monotonicDeadline === undefined ? parent : deadlineSignal(Math.min(monotonicDeadline, monotonicMs() + seconds * 1000), parent);
    // A verified claim (the wallet's scope) may reach Market's bound room host
    // for one seller-approved supplier. No Market, no supplier tool.
    const link = scope?.task && !scope.pin && !scope.exchange && process.platform !== "win32" ? await connectRoomHost(roomDir, scope.task) : null;
    const supplier = link ? new RoomSupplier(link, recordsFolder(roomDir)) : undefined;
    // A private hire: the wallet's per-run exchange for this claim and room (its scope's `exchange`).
    const privateLink = scope?.exchange ? await connectRoomExchange(scope.exchange) : null;
    const earlier = privateLink ? earlierAnswers(await privateLink.status()) : "";
    // The key door names the chosen agent and gives its credential to this host process.
    const own = requestSource === "own";
    const keys = process.platform !== "win32" ? await readJobKeys(roomDir, undefined, own, Math.max(0, Math.min(LONGEST_JOB_MS, seconds * 1000, (monotonicDeadline ?? Infinity) - monotonicMs()))) : null;
    // A saved agent choice also applies when the door is down. Exit 78 releases the claim.
    const selected = keys?.roomAgent;
    const choice = paidAgentChoice(dirname(roomDir));
    const expectsAgent = choice !== "core";
    const identity = selected && selected.id !== "claude-code" && !isCodexChoice(selected.id) ? (isPiRoomAgent(selected.id) ? "pi:" : "acp:") + selected.id + ":" + selected.version : selected?.id ?? "core";
    if ((selected || (scope?.executor && scope.executor !== "core")) && !life) throw new Error("This connected job needs its wallet connection.");
    // Desktop's own words for a login it could not give this job, which Market says as they are (`isRoomLoginLine`,
    // `plainJobFailure`): the words of an unknown reason name no agent. The room's own sentence read in Market only as
    // "The program that does the work stopped with an error." (review of 0.1.25).
    const noLogin = roomLoginWords({ code: "unknown", agent: isPaidRoomAgent(choice) ? choice : "claude-code" });
    // A claim made for a connected agent while the door gave no login (no answer within its wait, or no agent named):
    // the job cannot run on that agent, so exit 78 gives the claim back. Compared as an executor, the missing login read
    // as Core's and the job exited 1 as another executor's, which left the claim stuck (review of 0.1.25).
    if (!selected && scope?.executor && scope.executor !== "core") {
      link?.close();
      privateLink?.close();
      await print(process.stderr, noDeliveryLine(noRoomLoginLine(selected, choice, noLogin)) + "\n");
      return KEY_REFUSED_EXIT;
    }
    if ((selected && selected.id !== "claude-code" && !isCodexChoice(selected.id) && !scope?.executor) || (scope?.executor && scope.executor !== identity))
      throw new Error("This claim belongs to another executor.");
    const keyProblem = selected || expectsAgent
      ? selected?.token && selected.version && selected.id === choice ? null
        : noRoomLoginLine(selected, choice, noLogin)
      : agencCommand === ROOM_AGENT_ONLY ? "AgenC Core is unavailable for this job." : paidJobKeyProblem(keys, requestSource);
    // The model and effort the check before this claim proved for this login, and no other. Later rounds keep the model.
    const agreed = scope?.outputs ? checkOutputAgreement(scope.outputs) : undefined;
    const claimSpend = selected && scope?.receipt ? { task: scope.task, receipt: scope.receipt, round: scope.claimRound } : undefined;
    const checked = selected?.version && selected.token ? checkedChoice(dirname(roomDir), selected.version, selected.id, selected.token) : null;
    const jobChoice = selected?.token && claimSpend ? claimChoice(claimSpend, selected.id, checked,
      { cents: Number(pay), bytes: Buffer.byteLength(JSON.stringify(request)), calls: agreed && (!agreed.allowTextOnly || agreed.requiredFiles.length > 0) ? 2 : 1 }) : checked;
    if (jobChoice && claimSpend && basename(claimSpend.round) !== "0") process.stderr.write(`job-room: this round runs on ${modelWords(jobChoice)}\n`);
    // A job that AgenC does itself keeps the effort it was taken for. Without a claim it is the one chosen now.
    const coreEffort = selected || expectsAgent ? undefined
      : scope?.claimRound && scope.executor === "core" ? claimCoreEffort({ round: scope.claimRound }) : paidCoreEffort(dirname(roomDir));
    const modelProblem = selected && jobChoice === null ? NO_CHECKED_MODEL : coreEffort === null ? CHOOSE_MODEL_AGAIN : null;
    if (keyProblem !== null || modelProblem !== null) {
      link?.close();
      privateLink?.close();
      await print(process.stderr, noDeliveryLine((keyProblem ?? modelProblem)!) + "\n");
      return KEY_REFUSED_EXIT;
    }
    // The code that the buyer's order names. A closed room cannot fetch it, and nobody can do the job without it: exit 66 gives
    // the claim back. In a round of changes that is too late, so the program waits longer for it there. A private job's input
    // disk and a rehearsed service's carry files of their own.
    const ordered = scope?.pin || scope?.exchange ? null : orderedRepository(request);
    const left = scope?.claimRound && basename(scope.claimRound) !== "0" ? Math.min(seconds * 1000, (monotonicDeadline ?? Infinity) - monotonicMs()) : 0;
    const repository = ordered && await fetchRepository(ordered, signal, left);
    if (ordered && !repository) {
      link?.close();
      privateLink?.close();
      await print(process.stderr, noDeliveryLine(signal.aborted ? JOB_STOPPED : repositoryUnread(ordered)) + "\n");
      return signal.aborted ? 1 : ORDER_INPUT_EXIT;
    }
    if (repository) process.stderr.write(`job-room: fetched ${repository.owner}/${repository.name}, ${repository.bytes.length} bytes\n`);
    if (keys === null) process.stderr.write("job-room: Desktop's key door did not answer; your own job runs with Core's own sign-ins\n");
    if (selected && monotonicDeadline === undefined) throw new Error("This job needs its claim deadline.");
    if (selected?.token) bindPaidClaim(dirname(roomDir),selected.token,scope?.claimRound,selected.id);
    const lease = selected?.version ? await leasePaidLogin(dirname(roomDir), selected.version) : null;
    const coreClaim = !selected && scope?.claimRound && scope.receipt && scope.executor === "core"
      ? openCoreClaim({task:scope.task,receipt:scope.receipt,round:scope.claimRound},Number(pay),scope.resume === true) : undefined;
    const payCents = coreClaim?.payCents ?? (pay === "" ? null : Number(pay));
    const outcome = await runJob({
      monotonicDeadline: selected?.expires && monotonicDeadline !== undefined
        ? Math.min(monotonicDeadline, monotonicMs() + Math.max(0, selected.expires - Date.now())) : monotonicDeadline,
      claimResume: scope?.resume === true, ...(coreClaim && {coreClaim}),
      ...(claimSpend && { claimSpend }),
      ...(supplier && !privateLink && { supplier }),
      ...(privateLink && { exchange: roomExchange(privateLink), ...(earlier && { earlierAnswers: earlier }) }),
      processing: await readProcessing(roomDir),
      // The verified spec's output agreement, when the wallet passes one.
      ...(agreed && { outputAgreement: agreed }),
      signal: lease ? AbortSignal.any([signal, lease.signal]) : signal,
      // A listing hire's reserved cents arrive as `pay`: `spentTooMuch` holds the job to them.
      roomDir,
      agencCommand,
      assetsDir,
      vfkit: places.vfkit,
      seconds,
      request, requestSource, ...(repository && { repository }),
      ...(scope?.pin && { service: { dir: scope.bundleDir, pin: scope.pin, request: scope.request } }),
      ...(process.env.AGENC_JOB_REVIEW_INPUTS === "1" ? { reviewInputs: await readRoomReviewInputs(process.cwd()) } : {}),
      // Files are delivered only when there is both a place to leave them and an address for them.
      outboxDir: outboxDir !== "" && filesPrefix !== "" ? outboxDir : null,
      filesPrefix: outboxDir !== "" && filesPrefix !== "" ? filesPrefix : null,
      payCents,
      env: process.env,
      ...(selected?.token && selected.version ? { roomAgent: { id: selected.id, identity, token: selected.token, ...(jobChoice && { choice: jobChoice }),
        current: () => life!.current() && lease?.current() === true && paidLoginCurrent(dirname(roomDir), selected.version!, undefined, selected.token!),
        onLoginRefused: () => markPaidAgentRefused(dirname(roomDir), selected.version!, selected.token!, scope?.claimRound, selected.id) } } : keys !== null && { sessionEnv: keys.env, model: keys.model && coreJobModel(keys.model, coreEffort ?? undefined, payCents) }),
      onKeyFailure: (provider) => reportKeyFailure(roomDir, provider),
      log: (line) => process.stderr.write(`job-room: ${line}\n`),
    }).then(outcome => {
      if (coreClaim && scope.pin && outcome.ok) coreClaim.serviceCost(outcome.costUsd ?? null);
      return outcome;
    }).finally(() => { coreClaim?.close(); lease?.close(); life?.close(); });
    link?.close();
    privateLink?.close();
    if (!outcome.ok) {
      await print(process.stderr, noDeliveryLine(outcome.reason) + "\n");
      return noDeliveryExit(outcome);
    }
    if (!selected && !coreClaim && scope?.receipt) await writeFile(scope.receipt, JSON.stringify({ costUsd: outcome.costUsd ?? null }), { mode: 0o600, flag: "wx", flush: true });
    await print(process.stdout, outcome.protected || outcome.answer.endsWith("\n") ? outcome.answer : outcome.answer + "\n");
    return 0;
  }

  if (mode === "rehearse") {
    const [stateDir, roomsDir, assetsDir] = rest;
    if (rest.length !== 3 || !stateDir || !isAbsolute(stateDir) || !roomsDir || !isAbsolute(roomsDir) ||
        !assetsDir || !isAbsolute(assetsDir)) return BAD_USAGE;
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 6 * 1024 * 1024) throw new Error("The rehearsal input is too large.");
      chunks.push(Buffer.from(chunk));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(data.files) || typeof data.sample !== "string") return BAD_USAGE;
    const files = data.files.map((file: { name: string; base64: string }) => ({ name: file.name, bytes: Buffer.from(file.base64, "base64") }));
    const result = await rehearseService({ stateDir, roomsDir, assetsDir, vfkit: places.vfkit }, { ...data, files }, data.sample, jobStopSignal());
    await print(process.stdout, JSON.stringify(result));
    return 0;
  }
  if (mode === "verify-service") {
    const [assetsDir, dir, encoded] = rest;
    if (rest.length !== 3 || !assetsDir || !isAbsolute(assetsDir) || !dir || !isAbsolute(dir)) return BAD_USAGE;
    const pin = JSON.parse(encoded!);
    if (!validServicePin(pin)) return BAD_USAGE;
    const host = await readyRoomHost(places);
    const arch = roomArch(host);
    await loadServiceBundle(dir, pin, await loadRoomAssets(assetsDir, arch, builtPins()[arch]));
    return 0;
  }
  if (mode === "self-test") {
    let source: "own" | "external" | undefined;
    let requiresCore = false, privateJob = false;
    let deadline: number | undefined;
    /** The folder of a claim in hand, when the check is for its next round. Its own model counts, not the one chosen since. */
    let claim: string | undefined;
    if (rest.at(-3) === "admit") {
      const [, who, kind] = rest.splice(-3);
      if ((who !== "own" && who !== "external") || !["service", "private", "public"].includes(kind ?? "")) return BAD_USAGE;
      if (rest.at(-1)?.startsWith("boot:")) {
        try { deadline = claimCutoff(rest.pop()!); } catch { return BAD_USAGE; }
      }
      if (rest.at(-1)?.startsWith("claim:")) claim = rest.pop()!.slice("claim:".length);
      source = who;
      requiresCore = kind !== "public";
      privateJob = kind === "private";
    }
    const knowsModels = rest.at(-1) === MODEL_ADMISSION;
    // The word of an earlier wallet, which knows the prices of one fixed model for each agent.
    if (knowsModels || rest.at(-1) === "room-acp-admission-v2") rest.pop();
    const [assetsDir, scratchDir, fallback] = rest;
    if (assetsDir === undefined || scratchDir === undefined || !isAbsolute(scratchDir) ||
        (rest.length !== 2 && !(rest.length === 3 && (fallback === ROOM_AGENT_ONLY || isAbsolute(fallback ?? ""))))) return BAD_USAGE;
    let life: ReturnType<typeof walletLife> | undefined;
    let readinessLease: Awaited<ReturnType<typeof leasePaidLogin>> | undefined;
    // The wallet logs only this check's exit code: how it ended is kept for Desktop, as this check's own result, named
    // by when it started and the saved login it is about (`keepRoomCheckResult`): the newest check's result wins, for
    // Settings, Home, Open jobs, the wallet's line and a take alike. No line is shared between checks: overlapping
    // checks once wrote and cleared one in turn, so a take could say another check's reason (review of 0.1.24).
    const attempt = source ? { started: Date.now(), scope: paidRoomScope(scratchDir) } : undefined;
    // A check stopped, cancelled, past its claim's deadline or left by its wallet keeps no result: it says nothing about
    // the room, and a failure it kept would replace a valid result (review of 0.1.24). An unreadable clock ends it too,
    // and so does a wallet gone before its liveness could be set up (`walletLife` refuses a wallet that is no parent).
    const walletAsked = !!process.env.AGENC_JOB_WALLET_PID;
    let checkSignal: AbortSignal | undefined;
    const cutShort = () => {
      try { return checkSignal?.aborted === true || (walletAsked && (life === undefined || !life.current())) || (deadline !== undefined && monotonicMs() >= deadline); }
      catch { return true; }
    };
    try {
      if (process.env.AGENC_JOB_WALLET_PID) life = walletLife(process.env.AGENC_JOB_WALLET_PID);
      const choice = paidAgentChoice(scratchDir);
      // The ChatGPT plan takes no paid jobs in this version (`paidJobsOff`): refused before the room starts or its
      // login is read, so the wallet claims nothing and no money moves. A check before a claim keeps these words for
      // Desktop (`keepRoomCheckResult` below), which says them in Settings and Home.
      if (paidJobsOff(choice)) throw new RoomUnavailable(CODEX_PLAN_UNAVAILABLE);
      // What decides about a claim before anything is started: the wallet has to know the chosen model's price.
      if (choice !== "core" && source && !knowsModels) throw new RoomUnavailable(ROOM_NEEDS_UPDATE);
      const held = claim === undefined || choice === "core" ? undefined : heldChoice(claim, choice);
      const modelNow = () => choice === "core" ? undefined : held === undefined ? paidModelChoice(scratchDir, choice) : held;
      const effortNow = () => choice !== "core" ? undefined : claim === undefined ? paidCoreEffort(scratchDir) : heldCoreEffort(claim);
      if (modelNow() === null || effortNow() === null) throw new RoomUnavailable(CHOOSE_MODEL_AGAIN);
      const host = await readyRoomHost(places);
      const arch = roomArch(host);
      const connected = choice !== "core";
      if (!connected && fallback === ROOM_AGENT_ONLY)
        throw new RoomUnavailable("Install AgenC Core or choose a connected agent in Settings > Market.");
      let selectedId: PaidRoomAgent | undefined;
      let version: string | undefined;
      const stop = jobStopSignal();
      const parent = life ? AbortSignal.any([stop, life.signal]) : stop;
      const signal = deadline === undefined ? parent : deadlineSignal(deadline, parent);
      checkSignal = signal;
      const checkTime = () => {
        signal.throwIfAborted();
        if (life && !life.current()) throw new RoomUnavailable("The wallet stopped.");
        if (deadline !== undefined && monotonicMs() >= deadline) throw new RoomUnavailable("The claim deadline passed.");
      };
      let leastCents: number | undefined;
      const checkAdmission = async (authenticate = false) => {
        checkTime();
        const problem = managedSettingsProblem();
        if (problem) throw new RoomUnavailable(problem);
        // A selection whose epoch is not one Desktop wrote holds no login: its job's lease could never match.
        if (connected && !selectionEpochValid(scratchDir)) throw new RoomLoginUnavailable({ code: "unknown", agent: choice as PaidRoomAgent });
        // Which model and effort: Desktop checks the same ones with the account (`verifyRoomProvider`).
        const model = modelNow(), effort = effortNow();
        if (model === null || effort === null) throw new RoomUnavailable(CHOOSE_MODEL_AGAIN);
        if (choice !== paidAgentChoice(scratchDir)) throw new RoomUnavailable("The selected job room changed.");
        if (!connected && fallback && fallback !== ROOM_AGENT_ONLY) {
          accessSync(fallback, constants.X_OK);
          if (!statSync(fallback).isFile()) throw new RoomUnavailable("Install AgenC Core before taking jobs.");
        }
        if (connected && requiresCore) throw new RoomUnavailable("This job needs Core's service or private file tools.");
        if (connected || source === "external") {
          const lifetime = source ? Math.max(0, Math.min(AROUND_JOB_MS + (model ? paidJobMs(choice as PaidRoomAgent, model) : 13 * 60_000), (deadline ?? Infinity) - monotonicMs())) : 0;
          const keys = await readJobKeys(join(scratchDir, "readiness"), undefined, source === "own", lifetime, true, signal);
          checkTime();
          if (connected) {
            // Desktop's own words for why there is no login now (Claude Code renews only in its last minutes, a refused
            // login), kept for Settings, Home and Open jobs; the general line only when Desktop gave none.
            if (!keys?.roomAgent?.ready || !keys.roomAgent.version || keys.roomAgent.id !== choice) {
              const reason = keys?.roomAgent?.id === choice ? keys.roomAgent.reason : undefined;
              throw reason ? new RoomLoginUnavailable(reason) : new RoomUnavailable("The selected agent needs its job room login.");
            }
            if (selectedId && (selectedId !== keys.roomAgent.id || version !== keys.roomAgent.version))
              throw new RoomUnavailable("The selected job room changed.");
            if (authenticate && source && (choice === "claude-code" || isCodexChoice(choice))) {
              if (!life?.current()) throw new RoomUnavailable("The wallet stopped.");
              const problem = await checkRoomProvider(scratchDir, keys.roomAgent.version, signal, held ?? undefined);
              checkTime();
              if (problem) {
                const login = readRoomLoginRecord(problem);
                if (login) throw new RoomLoginUnavailable(login);
                throw new RoomUnavailable(problem);
              }
            } else if (source && keys.roomAgent.id !== "claude-code" && !isCodexChoice(keys.roomAgent.id)) {
              if (!fitsClaimTokenLimit(keys.roomAgent.id)) throw new RoomUnavailable("This model exceeds the claim token limit.");
              if (!version) {
                readinessLease = await checkLease(scratchDir, keys.roomAgent.version, ROOM_CHANGED);
                const problem = await checkRoomProvider(scratchDir, keys.roomAgent.version, signal, held ?? undefined);
                if (!readinessLease.current()) throw new RoomUnavailable(ROOM_CHANGED);
                if (problem) throw new RoomUnavailable(problem);
              }
              if (!readinessLease?.current()) throw new RoomUnavailable("The selected job room changed.");
            }
            selectedId = keys.roomAgent.id;
            version = keys.roomAgent.version;
          } else {
            const problem = paidJobKeyProblem(keys, "external");
            if (problem) throw new RoomUnavailable(problem);
            // A private job runs on the model that its buyer approved, so the chosen effort is not for it.
            leastCents = keys?.model && !privateJob ? coreJobModel(keys.model, effort).leastCents : undefined;
          }
        }
      };
      await checkAdmission();
      const assets = connected ? await loadPaidImage(assetsDir, arch, choice as PaidRoomAgent)
        : await loadRoomAssets(assetsDir, arch, builtPins()[arch]);
      const report = await roomSelfTest(host, assets, scratchDir, undefined, signal, connected);
      if (report.ok) await checkAdmission(true);
      // A pass, or a room that failed its own test: a failure with no sentence for people, kept all the same.
      if (attempt && !cutShort()) keepRoomCheckResult(scratchDir, attempt, { ok: report.ok });
      // What a job has to pay stands in the models' file, for the wallet to read (`paidModelChoice.ts`). Which model AgenC
      // itself uses is known only here, with the seller's keys.
      await print(process.stdout, `${JSON.stringify({ ...report, ...(report.ok ? leastCents !== undefined && { minimumModelCents: leastCents } : attempt && { said: ROOM_CHECK_UNKNOWN }) })}\n`);
      return report.ok ? 0 : report.invalidImage ? KEY_REFUSED_EXIT : 1;
    } catch (error) {
      const reason = error instanceof RoomUnavailable ? error.reason : error instanceof KeyDoorUnavailable ? error.message : String(error);
      // Only the room's own sentences for people are kept, and not one that says this check was cut short: anything
      // else stays in the report.
      // A login reason is kept as its code (`roomLoginRecord`): Market says it in its own words. A check cut short
      // keeps nothing, whatever it threw (an aborted step throws its signal's reason): it says nothing about the room.
      const cut = cutShort() || (error instanceof RoomUnavailable && CUT_SHORT.has(error.reason));
      const said = (error instanceof RoomUnavailable || error instanceof KeyDoorUnavailable) && !cut
        ? (error instanceof RoomLoginUnavailable ? roomLoginRecord(error.login) : reason) : undefined;
      if (attempt && !cut) keepRoomCheckResult(scratchDir, attempt, { ok: false, ...(said !== undefined && { said }) });
      // `failure` is for the wallet's log. `said` is what the wallet shows on a service that is not on offer or an order that waits:
      // only Market's own words, as Settings says them, and for a wait until when. Settings' own check says neither.
      const until = error instanceof RoomLoginUnavailable ? error.login.at : undefined;
      await print(process.stdout, `${JSON.stringify({ ok: false, checks: [], failure: reason, ms: 0, ...(attempt && !cut && { said: said === undefined ? ROOM_CHECK_UNKNOWN : roomCheckWords(said), ...(until !== undefined && { until }) }) })}\n`);
      if (!cut && error instanceof KeyDoorUnavailable) return error.exitCode;
      return error instanceof RoomImageError ? KEY_REFUSED_EXIT : 1;
    } finally {
      life?.close();
      readinessLease?.close();
    }
  }

  if (mode === "exec") {
    const [assetsDir, scratchDir, secondsText, command] = rest;
    const seconds = wholeSeconds(secondsText, 900);
    if (assetsDir === undefined || scratchDir === undefined || !isAbsolute(scratchDir) || seconds === null || command === undefined) {
      return BAD_USAGE;
    }
    const host = await readyRoomHost(places);
    const room = await openRoom(host, await loadRoomAssets(assetsDir, roomArch(host), builtPins()[roomArch(host)]), join(scratchDir, randomName("exec")));
    try {
      const result = await runInRoom(room, command, seconds);
      await print(process.stdout, result.output);
      await print(process.stderr, `job-room: ${JSON.stringify({ ...result, output: undefined })}\n`);
      return result.failure === null && result.exitCode === 0 ? 0 : 1;
    } finally {
      await closeRoom(room);
      await rm(room.dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return BAD_USAGE;
}

// A job's own lines on standard error, kept beside its room when it fails
// (`jobFailure.ts`): the worker keeps none of them.
const argv = process.argv.slice(2);
const failureRoom = argv[0] === "job" && typeof argv[1] === "string" && isAbsolute(argv[1]) ? argv[1] : null;
let said = "";
if (failureRoom !== null) {
  clearJobFailure(failureRoom);
  const write = process.stderr.write.bind(process.stderr) as (chunk: unknown, ...rest: unknown[]) => boolean;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    said = (said + (typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"))).slice(-16_384);
    return write(chunk, ...rest);
  }) as typeof process.stderr.write;
}
const end = (code: number): never => {
  if (failureRoom !== null && code !== 0) keepJobFailure(failureRoom, said.length > 0 ? said : `job-room: exited with code ${code}`);
  return process.exit(code);
};
main(argv).then(
  (code) => end(code),
  (error: unknown) => {
    process.stderr.write(`job-room: ${error instanceof Error ? error.message : String(error)}\n`);
    end(1);
  },
);
