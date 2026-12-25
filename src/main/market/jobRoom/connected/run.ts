import { MAX_DELIVERY_FILE_BYTES, withFiles } from "../../../../vendor/agenc-wallet/delivery-files.js";
import {
  emptyOutbox,
  EXPORT_COMMAND,
  EXPORT_SECS,
  leaveInOutbox,
  readExport,
  leftBehind,
  logLeftBehind,
  OUTBOX_RULE,
  outputRepairs,
} from "../files.js";
import type { JobOptions, JobOutcome } from "../job.js";
import { modelRequestFailure, roomChannelFailure, ROOM_TOO_SMALL } from "../../jobFailure.js";
import {
  closeJobRoom,
  MAX_SESSION_SECS,
  openJobRoom,
  runInRoom,
  type RoomAssets,
  type RoomHost,
} from "../room.js";
import { deadlineSignal, monotonicMs } from "../claimClock.js";
import { readingNote } from "../modelCall.js";
import { insteadOf, ROOM_HOLDS } from "../roomFull.js";
import { LARGE_SLOT, openModelChannel } from "./channel.js";
import { takeClaimReservation } from "./claimSpend.js";
import { isCodexChoice, roomLoginWords } from "../../../../shared/paidAgent.js";
import { createCodexProxy, isPlanModel } from "./codex/responses.js";
import { createProviderProxy, LARGE_REQUEST, SMALL_ROOM_TEXT } from "./provider.js";
import { startingModels } from "../../../../shared/paidModels.js";

import { REPOSITORY_FILE, repositoryNote } from "../repository.js";
import { roomAcpSession } from "../acp/session.js";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { roomPiSession } from "../pi/session.js";
import { roomModelProxy } from "../acp/proxy.js";
import { paidRoomAgents, type AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";

import { roomPermission } from "./permission.js";
export { roomPermission } from "./permission.js";

export async function runRoomAgent(
  options: JobOptions,
  token: string,
  host: RoomHost,
  assets: RoomAssets,
  deadline: number,
): Promise<JobOutcome> {
  const id = options.roomAgent?.id ?? "claude-code";
  const codex = isCodexChoice(id);
  const label = codex ? "Codex" : paidRoomAgents[id];
  const refuse = (reason: string): JobOutcome => ({ ok: false, reason });
  if (options.exchange || options.hooks || options.service || options.reviewInputs?.length)
    return refuse("This job needs room tools that " + label + " cannot use yet.");
  if (options.payCents === null || !Number.isSafeInteger(options.payCents) || options.payCents < 0)
    return refuse("This job needs a known spending limit.");
  if (!options.claimSpend) return refuse("This job needs a wallet spending reservation.");
  const choice = options.roomAgent?.choice;
  if (id === "codex-plan" && !choice) return refuse("This job has no ChatGPT plan model checked for it.");
  // In these rooms a command's /work is a folder of its own. What the input disk brings stays where the room's first program put it.
  // Claude Code shortens its own conversation in time, in both of its images. It reads by the hundred kilobytes, so it hears what
  // the job's money pays for.
  const code = options.repository, reads = id !== "claude-code" ? ROOM_HOLDS : code ? readingNote(id, choice ?? startingModels[id], options.payCents) : "";
  const rule = [options.outboxDir && options.filesPrefix ? OUTBOX_RULE : "", reads].filter(Boolean).join(" ");
  const request = options.request + (code ? repositoryNote(code, "/inbox") + (rule && " " + rule) : rule && "\n\nFrom AgenC, about this job: " + rule);
  // From version 6 on Claude Code's image names no model and no size: it asks for both, and for the job, when it starts.
  const large = id === "claude-code" && assets.version >= 6;
  if (id === "claude-code" && !large && Buffer.byteLength(JSON.stringify(request)) > SMALL_ROOM_TEXT) return refuse(ROOM_TOO_SMALL);
  const stop = new AbortController();
  const model = new AbortController();
  const end = () => {
    stop.abort();
    model.abort();
  };
  const left = () => Math.floor((deadline - monotonicMs()) / 1000);
  if (options.signal?.aborted || left() < 1) return refuse("The job stopped.");
  options.signal?.addEventListener("abort", end, { once: true });
  const cutoff = deadlineSignal(deadline, stop.signal);
  cutoff.addEventListener("abort", end, {once:true});
  if (cutoff.aborted) end();
  let room, closeChannel;
  let recordUsage: ReturnType<typeof takeClaimReservation> | undefined;
  try {
    recordUsage = takeClaimReservation(options.claimSpend, options.payCents, options.roomAgent?.identity ?? id, options.claimResume);
    room = await openJobRoom(host, assets, options.roomDir);
    if (options.outboxDir) await emptyOutbox(options.outboxDir);
    const limits = {
      large, log: options.log,
      requiresFile: !!options.outputAgreement && (!options.outputAgreement.allowTextOnly || options.outputAgreement.requiredFiles.length > 0),
      firstPrompt: request, deadline, recordUsage, meter: recordUsage.meter, current: options.roomAgent?.current, onLoginRefused: options.roomAgent?.onLoginRefused,
      ...(choice && { choice }), ...(isPlanModel(choice?.model.id) && { model: choice.model.id }),
    };
    const acp = id === "claude-code" || codex ? undefined : roomModelProxy(id, token, options.payCents, model.signal, undefined, limits);
    const pi = isPiRoomAgent(id);
    const session = !acp ? undefined : pi
      ? roomPiSession(request, left, acp.takeCommand)
      : roomAcpSession(id as AcpRoomAgent, request, left, acp.takeCommand);
    const protocol = pi ? "pi" : "acp";
    const codexProxy = codex ? createCodexProxy(id, token, options.payCents, model.signal, undefined, limits) : undefined;
    const proxy = codexProxy ?? acp ?? createProviderProxy(token, options.payCents, model.signal, undefined, limits);
    let commands = 0, started = false, broke: string | undefined;
    closeChannel = await openModelChannel(
      room.dir,
      async (v) => {
        if (large && !started && v && typeof v === "object" && "agent" in v && v.agent === "start") {
          started = true;
          const { model: chosen, effort } = options.roomAgent?.choice ?? startingModels["claude-code"];
          return { request, model: chosen.id, ...(effort && { effort }), context: chosen.context, seconds: Math.max(1, left()), requestBytes: LARGE_REQUEST };
        }
        if (session) {
          if (v && typeof v === "object" && Object.hasOwn(v, protocol)) {
            const frame = v as Record<string, unknown>;
            if (frame[protocol] === "start") return session.start();
            if (frame[protocol] === "message") {
              const reply = session.receive(frame.message);
              const toolGrant = acp?.releaseCommand();
              return toolGrant ? { ...reply, toolGrant } : reply;
            }
            throw new Error("Unknown room message.");
          }
          // The answer is here, and the agent asks for something more on its way out, such as a title for the session.
          if (session.answer() !== null) return { status: 403, type: "application/json", body: '{"error":"The job is done."}' };
          if (!session.canInfer()) throw new Error("Model request outside the paid turn.");
        } else if (v && typeof v === "object" && "permission" in v) {
          const vote = roomPermission(v.permission, "input" in v ? v.input : null, left());
          if (vote.behavior !== "allow") return vote;
          commands++;
          const instead = codexProxy ? insteadOf(vote.updatedInput.command, ...codexProxy.beforeCommand()) : null;
          return instead === null ? vote : { ...vote, updatedInput: { ...vote.updatedInput, command: instead } };
        }
        return proxy.request(v);
      },
      model,
      large ? LARGE_SLOT : undefined,
      why => {
        broke = why;
        options.log(`the room lost its connection to AgenC: ${why}`);
      },
    );
    const encoded = Buffer.from(JSON.stringify(request)).toString("base64");
    const result = await runInRoom(
      room,
      pi ? "pi-job" : session ? "acp-job " + (id === "antigravity-business" ? "antigravity" : id) : large ? "agent-start" : "agent-job " + encoded,
      Math.max(1, Math.min(left(), MAX_SESSION_SECS)),
      code ? [{ name: REPOSITORY_FILE, bytes: code.bytes }] : [],
      AbortSignal.any([stop.signal, model.signal]),
      true,
    );
    if (proxy.loginRefused())
      return {
        ok: false,
        reason: id === "dsh" ? roomLoginWords({ code: "sign-in", agent: id }) : codex ? "Sign in to Codex again." : id === "claude-code" ? "Sign in to Claude Code again." : id === "antigravity-business" ? "Sign in to Antigravity again." : "Replace the " + label + " login in Settings > Market.",
        keyMissing: id,
      };
    // What the room ran after that, and what it asked, only ends with it.
    if (broke !== undefined) return refuse(roomChannelFailure(broke));
    if (stop.signal.aborted || result.timedOut) return refuse("The " + label + " job stopped or reached its deadline.");
    if (!proxy.finished()) {
      // The proxy says why, in its own words and the provider's identifiers only (`upstreamReason`).
      const why = (proxy as { problem?: () => string | null }).problem?.() ?? null;
      return refuse(modelRequestFailure(why));
    }
    if (result.failure || result.exitCode !== 0) return refuse("The agent stopped before returning its answer.");
    if (result.truncated) return refuse("The agent's answer exceeded the room output limit.");
    await closeChannel();
    closeChannel = undefined;
    const answer: unknown = session ? session.answer() : JSON.parse(result.output)?.answer;
    if (session) commands = session.commands();
    if (typeof answer !== "string" || (acp && !acp.matchesAnswer(answer)) || !answer.trim() || Buffer.byteLength(answer) > MAX_DELIVERY_FILE_BYTES)
      return refuse("The job ended without a usable answer.");
    const costUsd = proxy.costUsd();
    // The export boots without the model device. Keep the deadline for the export too.
    let files: Awaited<ReturnType<typeof leaveInOutbox>> = [], behind: readonly string[] = [];
    if (options.outboxDir && options.filesPrefix) {
      const out = await runInRoom(
        room,
        EXPORT_COMMAND,
        Math.max(1, Math.min(left(), EXPORT_SECS)),
        [],
        stop.signal,
        acp || codex ? "acp-export" : false,
      );
      const parsed = out.failure || out.truncated || out.exitCode !== 0 ? null : readExport(out.output);
      // Every promised file has to be there. What else the agent left and no delivery carries is named to the buyer instead.
      if (!parsed || (options.outputAgreement && outputRepairs({ files: parsed.files, skipped: [] }, options.outputAgreement).length))
        return refuse("The room could not verify the promised files.");
      behind = parsed.skipped;
      logLeftBehind(behind, options.log);
      files = await leaveInOutbox(options.outboxDir, parsed.files);
    } else if (
      options.outputAgreement &&
      (!options.outputAgreement.allowTextOnly || options.outputAgreement.requiredFiles.length)
    ) {
      return refuse("This job needs file delivery.");
    }
    const delivery = withFiles(answer.trim() + leftBehind(behind), files, options.filesPrefix ?? "");
    if (stop.signal.aborted || Buffer.byteLength(delivery) > MAX_DELIVERY_FILE_BYTES)
      return refuse("The job could not deliver its answer.");
    return { ok: true, answer: delivery, costUsd, files: files.length, commands, pictures: 0 };
  } catch {
    return refuse("The job room could not finish the " + label + " session.");
  } finally {
    end();
    cutoff.removeEventListener("abort", end);
    options.signal?.removeEventListener("abort", end);
    try {
      await closeChannel?.();
    } finally {
      try { if (room) await closeJobRoom(room); }
      finally { recordUsage?.close(); }
    }
  }
}
