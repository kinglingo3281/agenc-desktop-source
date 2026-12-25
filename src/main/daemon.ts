import { PROVIDER_WAIT_LIMIT_MS, providerMadeProgress } from "../shared/providerWait.js";
import { isDesktopMarketAttestation, marketWordsCard } from "./market/marketToolAttestation.js";
import { WORDS_NOT_SHOWN } from "./market/marketWordsOut.js";
import { goalCostProjection } from "./goalCost.js";
import { supportsGoalControls, supportsGoalContinuation, supportsGoalLightMode } from "../shared/goalControls.js";
import { supportsCredentialEnvironment } from "../shared/coreCredentialCompatibility.js";
import { searchPath } from "../shared/commandLaunch.js";
/**
 * DaemonBridge — the desktop app's single owner of the AgenC daemon
 * connection. Wraps `@tetsuo-ai/agenc-sdk` and turns daemon activity into
 * `IpcEvent`s the renderer can render, plus the invoke-style operations the
 * UI calls through the preload bridge.
 *
 * The agenc-core process model is: launcher → daemon (app-server) → clients
 * (TUI, print, gateway, SDK embedders). This bridge is just another client,
 * exactly like the built-in TUI — the daemon owns sessions, providers and
 * tool execution; we own presentation and user decisions only.
 */

import { coreSessionEffort } from "../shared/sessionEffort.js";
import { coreSessionVerbosity, isSessionVerbosity, supportsModelVerbosity, type SessionVerbosity } from "../shared/responseDetail.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { durableSessionId, findRollout, resumeSourceProof } from "./daemon/sessionFiles.js";
export { durableSessionId } from "./daemon/sessionFiles.js";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { app } from "electron";
import { CoreChatPictures } from "./chatPictures.js";
import { CoreTurnHistory } from "./coreTurnHistory.js";
import { EarlierTurns } from "./earlierTurns.js";
import { GeneratedMediaStore, imagineMentions, isImagineTool, isScannableImagineMedia, safeWorkspaceFile } from "./generatedMedia.js";
import type { RoutineOwnerRecord } from "../shared/desktopControl.js";
import { DisplayArtifactReadCoordinator, resolveTranscriptTextArtifacts, type DisplayArtifactBytes, type DisplayArtifactRequest } from "./displayArtifact.js";

import { windowsShellPrerequisite } from "./windowsShell.js";
import { DAEMON_EXIT_WAIT_MS } from "./runtimeShutdown.js";
import { decryptProviderKeys, listProviderKeys } from "./keystore.js";
import { DAEMON_METHOD, DAEMON_CLIENT_CAPABILITY, NON_PUBLIC_DAEMON_METHOD } from "./daemon-methods.js";
import { coreAdvertisesMethod } from "./rollback.js";
import { ShellAskRuleSync, type ShellAskRequest } from "./shellAskRule.js";
import { MessageAliases } from "./messageAliases.js";
import { pluginSettingsCapability } from "./pluginInventory.js";
import { compactionEnvOverrides } from "./compactionEnvOverrides.js";
import { tokenEfficiencyEnvOverrides } from "./tokenEfficiencyEnvOverrides.js";
import { DesktopToolAttachError, DesktopToolBindings, type DesktopToolConfigProvider } from "./desktopToolBinding.js";
import { DesktopToolLoads, desktopToolReloadNote, desktopToolsNamedIn, desktopToolsOfCall } from "./desktopToolLoads.js";
import { writeGitMessage } from "./gitMessage.js";
import { keyedAgentModel } from "./keyedAgentModel.js";
import { goalProviderEnvOverrides, providerEnvOverrides } from "./providerEnvOverrides.js";
import { getProviderAuthState, providerAuthEnvOverrides, setProviderAuthPreference } from "./providerAuth.js";
import type { ProviderAuthPreference, ProviderAuthState, SelectableAuthProvider } from "../shared/providerAuth.js";
import type { GitWorkflowSessionAdapter, GitWorkflowSessionContext } from "../shared/gitWorkflow.js";
import { DESKTOP_RICH_RENDERER_CLIENT } from "../shared/rendererContract.js";
import {
  connect,
  resolveAgencHome,
  resolveDaemonSocketPath,
  type AgencClient,
  type AgencConnectOptions,
  type AgencElicitationRequest,
  type AgencPermissionDecision,
  type AgencPermissionRequest,
  type AgencSession,
  type AudioTranscribeResult,
  type JsonObject,
  type PluginSettingsResult,
  type PluginSettingsSetParams,
  type MessageContent,
  fileWritePreviewFromValue,
  crossProviderDisclosureFromValue,
  type ProjectTrustResult,
  type ProjectTrustStatusResult,
  promptEventFromNotification,
} from "../vendor/agenc-sdk/index.js";

import {
  cancellationResultIsStale,
  prepareReservedTurn,
  TurnAdmissionRegistry,
} from "./turn-coordinator.js";
import { crossProviderReloadFailures, type DaemonReloadSummary } from "./daemonReload.js";
import type {
  OpenAiAuthStatus,
  OpenAiModels,
} from "./openai-model-discovery.js";
import {
  DAEMON_STOPPED_BEFORE_SEND,
  desktopTerminalStatus,
  inspectTurnNotification,
  isRetryablePromptError,
  normalizeApprovalDenialTerminal,
  notificationBelongsToTurn,
  safeTurnFailureMessage,
  toUiTerminalFailure,
  toUiTurnEventFromNotification,
  timelineSideEvent,
  fileDiffOf,
  withoutAttemptId,
} from "./turn-notification.js";
import { recordRawTurnEvent, recordRawTurnMessage, recordTranscriptTurns, recordTurnTraffic } from "./turnRecorder.js";
import { compactSupported, timelineClientCapabilities, timelinePromptFields, timelineSupport, timelineSwitchOn, timelineTranscriptParams } from "./timelineCaps.js";
import {
  daemonStartedTurnInfo,
  daemonStartedTurnOperationId,
  daemonStartedTurnTransition,
  isDaemonStartedTurnOperationId,
  type DaemonStartedTurn,
  daemonStartedTurnFromSnapshot,
} from "./daemon-started-turns.js";
import {
  settledPermissionRequestId,
  subAgentOfPermissionRequest,
} from "./sub-agent-approvals.js";
import {
  normalizeLegacyTranscript,
  normalizeTranscriptV2,
  pendingReviewCallsAfterShutdown,
  replayPlanModeAtSequence,
} from "./transcript-snapshot.js";
import { DAEMON_STOPPED_TURN_NOTICE } from "../shared/types.js";
import { ChatClosedByCore, COMPACTION_RECORD_DAMAGED } from "../shared/chatClosed.js";
import {
  EMPTY_RUNTIME_INVENTORY,
  RUNTIME_LOADING_DETAIL,
  RUNTIME_RECONNECTING_DETAIL,
  runtimeInventoryIsReady,
  runtimeReadinessProblem,
  type RuntimeInventoryReadiness,
  type RuntimeReadiness,
} from "../shared/firstRun.js";
import { redactForLog } from "./logRedaction.js";
import { nativePromptDisplayUserMessage } from "./prompt-attachments.js";
import { resolveToolCallParams } from "./resolve-tool-call.js";
import { readGoalChatContext } from "./goalChatContext.js";
import { goalTerminalMessage, goalProviderWait, readGoalStopDetail, readGoalWorktree, readGoalFrozenProvider } from "./goalRunDetails.js";
import {
  EffectEvidenceGapError,
  EffectReviewJournal,
  supportsExactEffectReview,
} from "./effectReviews.js";
import * as cli from "./daemon/cli.js";
import { agencSpawnEnv, resolveAgencCommand, spawnPathEnv } from "./daemon/cli.js";
import { CliReadCache } from "./daemon/cliReadCache.js";
import { spawnDaemonStart } from "./inheritedDescriptors.js";
import * as plugins from "./daemon/plugins.js";
import { ROUTINE_CONNECTION_CAPABILITIES, RoutineBridge, RoutineRejectedError, parseRoutineNotification, parseRoutineOpenSession, parseRoutineSessionPrepare, type RoutineSessionConnection } from "./daemon/routines.js";
import { ConnectionsBridge } from "./daemon/connections.js";
import { WhisperBridge, type WhisperClient } from "./whisperBridge.js";
import { watchWhisperModelDownload } from "./whisperDownloadProgress.js";
import { assertCorePermission, permissionModeFromCore } from "../shared/sessionPermission.js";
import { lightModeRuntimeOptions, newSessionLightModeOptions } from "./sessionLightMode.js";
import type { OwnerTelegramConfigureParams, TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentIdParams, TelegramAgentConfirmParams, TelegramAgentCancelParams, TelegramAgentStatus } from "../shared/connections.js";
import { routineRunIsActive } from "../shared/routines.js";
import { isRetiredProvider } from "../shared/retiredProviders.js";
import { personNameNote } from "../shared/personName.js";
import type {
  RoutineCreateParams, RoutineIdParams, RoutineRunParams, RoutineUpdateParams, RoutineDeleteParams,
  RoutineRunsParams, RoutineCancelParams,
  RoutineOpenSessionParams, RoutineSessionPrepareEvent,
} from "../shared/routines.js";

import type {
  ActiveTurnInfo,
  ActiveTurnPhase,
  AgentInfo,
  AudioTranscriptionInput,
  AudioTranscriptionResult,
  CancelTurnRequest,
  CancelTurnResult,
  CreateSessionOptions,
  CsvDisposition,
  CsvJobRef,
  CsvReviewDetailInfo,
  CsvReviewSummaryInfo,
  ElicitationResponsePayload,
  IpcEvent,
  PendingElicitation,
  PendingPermission,
  SubAgentIdentity,
  PermissionDecisionPayload,
  PermissionMode,
  PluginInstallScope,
  PluginStatusInfo,
  SavePluginMcpServerRequest,
  PromptAdmission,
  PromptRequest,
  ReasoningEffort,
  EffectReview,
  EffectReviewRecord,
  EffectRecordRefusal,
  ResolveToolCallRequest,
  ResolveToolCallResponse,
  ProviderInfo,
  ProviderStatusEntry,
  SessionInfo,
  SetSessionModelRequest,
  SetSessionModelResult,
  CompactSessionResult,
  SetSessionPermissionRequest,
  StateSnapshot,
  TranscriptSnapshot,
  TurnResultInfo,
  UiTurnEvent,
  GoalRunApprovalSource,
  GoalRunRequest,
  GoalRunStatus,
  GoalRunControl,
  GrokOauthProgress,
  UsageInfo,
  UserInputQuestion,
} from "../shared/types.js";
import {
  goalApprovalCard,
  goalApprovalRequests,
  type GoalApprovalRequest,
} from "./goalApprovals.js";
import { isGoalRunSession, isReviewDelegateSession } from "../shared/goalRunSessions.js";
import { isMarketJobRoom } from "./market/marketRooms.js";
import { PreparedSessionSlot, preparedSessionKey, retiredSessionFile, UNUSED_PREWARM_STOP_REASON } from "./preparedSession.js";
import {
  decideDaemonOwnership,
  readDaemonInstanceId,
  readDaemonRuntime,
} from "./daemon/ownership.js";
import { moveLeftoverCoreRecord } from "./daemon/leftoverRecord.js";

// Consumers (ipc.ts, terminal.ts) import these from the bridge module.
export { resolveAgencCliCwd, spawnPathEnv } from "./daemon/cli.js";

/**
 * The SDK's decision plus the two side-channels `tool.approve` carries:
 * AskUserQuestion's answered input and ExitPlanMode's choice. Without
 * them an approval is accepted and the tool still reports no answer.
 */
type DesktopPermissionDecision = AgencPermissionDecision & {
  readonly approvalKind?: "cross_provider_spawn";
  readonly askUserQuestionInput?: unknown;
  readonly exitPlan?: Extract<PermissionDecisionPayload, { behavior: "allow" }>["exitPlan"];
};

/** What a Core chat's Compact says while a turn runs; Core's own refusal reads the same. */
export const COMPACT_DURING_TURN = "Cannot compact right now: a turn is running. Wait for it to finish, then compact.";

/** Core protocol/index.ts capabilities required on the attached turn client. */
const DESKTOP_APPROVAL_CAPABILITIES = {
  "approvals.pending.list.v1": true,
  "approvals.cross_provider_spawn.v1": true,
} as const;

/** Core already settled the request (Stop, timeout, another client): send nothing. */
const SETTLED_BY_CORE: DesktopPermissionDecision = {
  behavior: "deny",
  reason: "settled by the daemon",
};

const HEALTH_POLL_MS = 8_000;
/** How long a finished read-only Core CLI answer is shared (cliReadCache.ts). */
const CLI_READ_TTL_MS = 5_000;
/** A config write can move config values and what `providers` reports, not plugins, skills or MCP. */
const CONFIG_READS = ["config get ", "providers", "grok-oauth-status"] as const;
/** Timeline: how many turns' snapshot diffs the main process keeps. */
const TURN_DIFFS_KEPT = 64;
const RECONNECT_DELAY_MS = 5_000;
/** How long a busy send waits for the effect review lookup before it resends. */
const REVIEW_LOOKUP_WAIT_MS = 2_000;
/** Polls until `pid` is gone. False when it is still running at the deadline. */
async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      // ESRCH: gone. EPERM: a different user's process has the pid, so ours is gone.
      if ((error as NodeJS.ErrnoException).code === "ESRCH" || (error as NodeJS.ErrnoException).code === "EPERM") return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

type PushFn = (event: IpcEvent) => void;

/**
 * One session setup (attach, then read permission and effort from the live
 * runtime), shared by every caller that asks for the session while it runs.
 */
interface SessionSetup {
  readonly done: Promise<AgencSession>;
  /**
   * The runtime was revived for this setup, by the setup itself or by a
   * caller that had just revived it. Nobody sharing the setup revives it
   * again, and every caller learns that it was revived.
   */
  readonly runtime: { resumed: boolean };
}

/** Settle as `promise` does, or reject with the signal's reason once it aborts. */
/**
 * A permission switch Desktop sent. Its reply (control connection) and Core's
 * settings events (turn connection) can arrive in either order, and the reply
 * carries no cursor, so the events that overlap it are kept for ordering.
 */
interface PermissionSwitch {
  requestedAt: number;
  repliedAt?: number;
  replyMode?: PermissionMode;
  eventDuringRequest: boolean;
  /** The overlapping event with the newest changedAt. */
  newestEvent?: { readonly mode: PermissionMode; readonly changedAt: number };
  /** Another event with that same changedAt reported a different mode. */
  newestTied?: boolean;
  /** An overlapping event had no changedAt, so nothing orders it. */
  undatedEvent: boolean;
}

/** Cumulative plan sign-in calls, where Core's usage names them. */
function planCallsOf(usage: unknown): number | undefined {
  const value = (usage as { readonly planCalls?: unknown } | null)?.planCalls;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function notePermissionEvent(state: PermissionSwitch, mode: PermissionMode, changedAt: number): void {
  if (!Number.isFinite(changedAt)) {
    state.undatedEvent = true;
  } else if (state.newestEvent === undefined || changedAt > state.newestEvent.changedAt) {
    state.newestEvent = { mode, changedAt };
    state.newestTied = false;
  } else if (changedAt === state.newestEvent.changedAt && mode !== state.newestEvent.mode) {
    // Same millisecond: delivery order does not say which came last.
    state.newestTied = true;
  }
}

/**
 * The mode to show when Core's current mode cannot be read after a switch
 * overlapped settings events. Core's changedAt shares this host's clock: the
 * newest event wins when Core made it after the reply, the reply stands when
 * every event predates the request, and anything between them is unknown.
 */
function permissionSwitchFallback(state: PermissionSwitch): PermissionMode | null | undefined {
  if (state.undatedEvent) return null;
  const newest = state.newestEvent;
  if (newest === undefined) return state.replyMode;
  if (state.repliedAt !== undefined && newest.changedAt > state.repliedAt) return state.newestTied === true ? null : newest.mode;
  if (newest.changedAt < state.requestedAt) return state.replyMode;
  return null;
}

function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener("abort", abort); reject(error); },
    );
  });
}

/** A new chat's session made ahead of its first message (DaemonBridge.prepareNewSession). */
interface PreparedNewSession {
  readonly agent: { readonly agentId: string; readonly createdAt: string; readonly objective?: string };
  readonly agentId: string;
  readonly sessionId: string;
  readonly lightMode: boolean;
}

/** The ids a listing may show a session made ahead under: its agent, live session and durable session. */
function preparedIds(prepared: PreparedNewSession): string[] {
  return [prepared.agentId, ...(prepared.sessionId.length > 0
    ? [prepared.sessionId, durableSessionId({ sessionId: prepared.sessionId, agentId: prepared.agentId })] : [])];
}

interface PendingEntry<T, Payload> {
  readonly pendingId: string;
  readonly sessionId: string;
  readonly operationId?: string;
  readonly payload: Payload;
  resolve: (value: T) => void;
}

interface ActiveTurnOperation {
  readonly sessionId: string;
  /** The folder's checkpoint for this turn: setup runs beside it, the send (or its first tool call) waits for it. */
  readonly beforeSend?: Promise<unknown>;
  /** Sent with holdToolsUntilReleased: the checkpoint's end releases the turn's tool calls. */
  holdTools?: boolean;
  readonly expectedLightMode?: boolean;
  readonly reasoningEffort?: ReasoningEffort;
  /** Response detail captured with this prompt; absent leaves Core's value alone. */
  readonly modelVerbosity?: SessionVerbosity;
  readonly operationId: string;
  readonly clientMessageId: string;
  readonly content: MessageContent;
  readonly visibleUserMessage: string;
  /**
   * What the model reads when it differs from what the person typed (the
   * person's name, Git workflow guidance). Computed once per submission, so
   * retries retain identical model input; Core shows the typed text.
   */
  modelContent?: MessageContent;
  /** Exact renderer prompt persisted beside transport-only native blocks. */
  readonly displayUserMessage?: string;
  readonly startedAt: string;
  readonly permissionRequestIds: Set<string>;
  readonly elicitationRequestIds: Set<string>;
  readonly handledPermissionRequestIds: Set<string>;
  readonly handledElicitationRequestIds: Set<string>;
  readonly pushedMedia: Set<string>;
  phase: ActiveTurnPhase;
  turnId?: string;
  daemonMessageId?: string;
  messageObserved: boolean;
  dispatched: boolean;
  cancelRequested: boolean;
  cancelSent: boolean;
  providerPauseAt?: number;
  providerWaitTimer?: ReturnType<typeof setTimeout>;
  imagineUsed: boolean;
  lastImagineScan: number;
  assistantOutput: string;
  terminal?: { readonly code: number; readonly message?: string };
  readonly terminalPromise: Promise<{
    readonly code: number;
    readonly message?: string;
  }>;
  resolveTerminal: (terminal: {
    readonly code: number;
    readonly message?: string;
  }) => void;
}

/** Daemons before protocol 1.2 have no identity guard on session.cancelTurn. */
function expectedTurnIdUnsupported(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /does not accept param ['"]expectedTurnId['"]/i.test(detail);
}

/**
 * The run that admitted a session, from the first line of its rollout
 * (`session_meta.admissionOwner.parentRunId`). Null when the rollout says
 * none; undefined when it cannot be read yet, so the caller asks again.
 */
export async function rolloutParentRunId(metadata: unknown): Promise<string | null | undefined> {
  const record = metadata !== null && typeof metadata === "object" ? metadata as Record<string, unknown> : {};
  const path = typeof record.rolloutPath === "string" ? record.rolloutPath
    : typeof record.canonicalRolloutPath === "string" ? record.canonicalRolloutPath : undefined;
  if (path === undefined) return undefined;
  // The session_meta line is under 1 KB in practice.
  const buffer = Buffer.alloc(16_384);
  let bytesRead: number;
  try {
    const handle = await open(path, "r");
    try {
      ({ bytesRead } = await handle.read(buffer, 0, buffer.length, 0));
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
  const end = buffer.subarray(0, bytesRead).indexOf(0x0a);
  // No complete first line yet: still being written, unless it is too long.
  if (end < 0) return bytesRead === buffer.length ? null : undefined;
  try {
    const first = JSON.parse(buffer.subarray(0, end).toString("utf8")) as { type?: unknown; payload?: { admissionOwner?: { parentRunId?: unknown } } };
    const owner = first.type === "session_meta" ? first.payload?.admissionOwner?.parentRunId : undefined;
    return typeof owner === "string" && owner.length > 0 ? owner : null;
  } catch {
    return null;
  }
}

/**
 * Translate session identity on every daemon call, in one place.
 *
 * A v2 daemon re-keys a session to its durable thread id (`conv-…`) once
 * the original agent ends, so the `session_<uuid>` the renderer created
 * stops resolving. The bridge keeps serving the renderer its original id
 * — transcripts, turn marks and stored metadata are all keyed by it — and
 * swaps in whatever the daemon currently answers to on the way out, then
 * restores the renderer's id on the way back in.
 *
 * Doing this at the client boundary (rather than at each of the ~two dozen
 * call sites) means a call added later cannot silently miss it. Only the
 * identity fields are touched: the top-level `sessionId` param, the
 * subscription key, and a returned top-level `sessionId` that matches the
 * substitution we just made.
 */
/** A session.list row that names the chat's folder. */
function hasListedFolder(row: { readonly cwd?: unknown }): boolean {
  return typeof row.cwd === "string" && row.cwd.length > 0;
}

export function withSessionAliasing(
  client: AgencClient,
  liveId: (sessionId: string) => string,
): AgencClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === "request") {
        return async (method: string, params?: JsonObject) => {
          if (!isJsonObject(params) || typeof params.sessionId !== "string") {
            return await (
              target.request as unknown as (
                method: string,
                params?: JsonObject,
              ) => Promise<JsonObject>
            )(method, params);
          }
          const original = params.sessionId;
          const live = liveId(original);
          const result = await (
            target.request as unknown as (
              method: string,
              params?: JsonObject,
            ) => Promise<JsonObject>
          )(
            method,
            live === original ? params : { ...params, sessionId: live },
          );
          // Hand the renderer back the identity it asked with, so
          // snapshot validators and event routing stay consistent.
          return live !== original &&
            isJsonObject(result) &&
            result.sessionId === live
            ? { ...result, sessionId: original }
            : result;
        };
      }
      if (property === "resumeSession") {
        return async (sessionId: string) =>
          await target.resumeSession(liveId(sessionId));
      }
      if (property === "onSessionNotification") {
        return (sessionId: string, listener: (message: JsonObject) => void) =>
          target.onSessionNotification(liveId(sessionId), listener);
      }
      /*
       * Everything else must run against the CLIENT, never the proxy.
       * AgencClient keeps its transport and state in native #private
       * fields, and those are looked up by brand on the receiver — handing
       * out the proxy makes `daemonIdentity`, `close()` and every other
       * member throw "cannot read private member". That silently broke
       * daemon shutdown on quit and leaked every socket.
       */
      void receiver;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export class DaemonBridge {
  readonly #displayArtifactReads = new DisplayArtifactReadCoordinator();
  readonly #pictures = new CoreChatPictures(join(app.getPath?.("userData") ?? join(resolveAgencHome(process.env), "desktop"), "chat-pictures", "core"));
  readonly #turnHistory = timelineSwitchOn()
    ? new CoreTurnHistory(join(app.getPath("userData"), "core-turn-history")) : undefined;
  /** The chat look: what a compaction took out of a Core chat's transcript, kept for when the chat is opened again. */
  readonly #earlierTurns = timelineSwitchOn()
    ? new EarlierTurns(join(app.getPath("userData"), "core-earlier-turns")) : undefined;
  readonly #generatedMedia = new GeneratedMediaStore(app.getPath?.("userData") ?? join(resolveAgencHome(process.env), "desktop"));
  readonly whisper = new WhisperBridge(async requestTimeoutMs => {
    const env = cli.spawnPathEnv();
    const client = await connect({ env, agencCommand: resolveAgencCommand(env), autostart: false,
      readyTimeoutMs: 10_000, requestTimeoutMs, clientName: "agenc-desktop-local-whisper" });
    return { request: client.request.bind(client) as unknown as WhisperClient["request"], close: () => client.close() };
  }, { packaged: app.isPackaged === true, engineError: cli.packagedWhisperEngineError,
    // The daemon this client reaches is the one listening in AGENC_HOME, and
    // Core keeps its speech models (and the download in flight) under it.
    watchInstall: onBytes => watchWhisperModelDownload(join(resolveAgencHome(process.env), "whisper"), onBytes) });
  #telegramStartedHere = false;
  readonly #telegramAgentsStartedHere = new Set<string>();
  get hasDesktopRemoteConnections(): boolean { return this.#telegramStartedHere || this.#telegramAgentsStartedHere.size > 0; }
  async stopDesktopRemoteConnections(): Promise<void> {
    await Promise.all([
      ...(this.#telegramStartedHere ? [this.telegramStop()] : []),
      ...Array.from(this.#telegramAgentsStartedHere, agentId => this.telegramAgentsStop({ agentId })),
    ]);
  }
  readonly #connections = new ConnectionsBridge(async onDisconnect => {
    this.#requireClient();
    const env = agencSpawnEnv();
    return connect({ env, agencCommand: resolveAgencCommand(env), autostart: false,
      clientName: "agenc-desktop-connections", onDisconnect });
  });
  #sink: PushFn = () => {};
  /**
   * Last serialized payload per listing kind. The health poll refreshes the
   * listing every 8 s whether or not anything changed; an identical listing
   * is not news, so it never reaches the renderer (192 KB per push at 863
   * sessions, one full App render each). Status pushes compare status and
   * detail only: uptime ticks on every poll and would defeat the check.
   */
  readonly #lastPushedByKind = new Map<string, string>();
  #client: AgencClient | null = null;
  #gitWorkflow: GitWorkflowSessionAdapter | undefined;
  #prepareGitWorkspace: ((cwd: string, permissionMode: CreateSessionOptions["permissionMode"]) => Promise<void>) | undefined;
  readonly #gitWorkflowContexts = new Map<string, GitWorkflowSessionContext>();
  readonly #gitWorkflowUnrecorded = new Set<string>();
  #routineObserver: (() => void) | null = null;
  readonly #routines = new RoutineBridge(async onDisconnect => {
    this.#requireClient();
    const env = agencSpawnEnv();
    return connect({ env, agencCommand: resolveAgencCommand(env), autostart: false,
      clientName: "agenc-desktop-routines",
      capabilities: { ...ROUTINE_CONNECTION_CAPABILITIES },
      onDisconnect,
    });
  });
  // Owner cleanup is background work. Its reads must not queue ahead of
  // routine.get/routine.runs used to verify Core's four-second preparation.
  readonly #ownerRoutines = new RoutineBridge(async onDisconnect => {
    this.#requireClient();
    const env = agencSpawnEnv();
    return connect({ env, agencCommand: resolveAgencCommand(env), autostart: false,
      clientName: "agenc-desktop-routine-owners",
      capabilities: { ...ROUTINE_CONNECTION_CAPABILITIES },
      onDisconnect,
    });
  });
  #sessions = new Map<string, AgencSession>();
  readonly #sessionSetups = new Map<string, SessionSetup>();
  /** Runtime revivals per session on this connection, so a caller can tell one happened since it looked. */
  readonly #runtimeRevivals = new Map<string, number>();
  /** The revival in flight per session: one agent.create for one session at a time. */
  readonly #runtimeRevivalsInFlight = new Map<string, Promise<void>>();
  /** Aborted when the daemon connection goes: revival work of that connection stops waiting. */
  #connectionClosed = new AbortController();
  readonly #activeTurns = new TurnAdmissionRegistry<ActiveTurnOperation>();
  /** Turns the daemon started on its own, by session; see daemon-started-turns.ts. */
  readonly #daemonStartedTurns = new Map<string, DaemonStartedTurn>();
  /** The last daemon-started turn that ended, per session; see #adoptLiveTurn. */
  readonly #endedDaemonStartedTurns = new Map<string, string>();
  #pendingPermissions = new Map<
    string,
    PendingEntry<DesktopPermissionDecision, PendingPermission> & { readonly client?: AgencClient }
  >();
  /**
   * Requests already raised, by owner session and occurrence. Cleared with
   * the connection so a still-pending request can be reconciled on reconnect.
   */
  readonly #permissionRequestKeys = new Set<string>();
  readonly #settledPermissionKeys = new Set<string>();
  readonly #permissionResponseErrors = new Map<string, string>();
  readonly #answeringPermissionClients = new Map<string, AgencClient>();
  /** Invalidates replies still completing after a reconnect or explicit close. */
  readonly #permissionSessionEpochs = new Map<string, number>();
  /** Sessions whose cards a lost connection retired; reattached on reconnect. */
  readonly #orphanedApprovalSessions = new Set<string>();
  #pendingElicitations = new Map<
    string,
    PendingEntry<JsonObject | null, PendingElicitation>
  >();
  /** Questions raised for turns this app did not start, by session and request. Cleared with the connection. */
  readonly #unownedElicitationKeys = new Set<string>();
  #status: StateSnapshot["status"] = "disconnected";
  #statusDetail: string | null = null;
  #uptimeMs: number | null = null;
  #sessionsCache: readonly SessionInfo[] = [];
  /**
   * Live registry id (session_<uuid>) → durable thread id (conv-…). The
   * v2 daemon re-keys a session to its thread id the moment its agent
   * ends, and the refreshed listing loses the original pairing — this map
   * never drops it, so cold resume can still find the rollout on disk.
   */
  #threadIdBySessionId = new Map<string, string>();
  /** Agent identities proved by a resume on the current daemon connection. */
  #resumedAgentIds = new Map<string, string>();
  /** A create may have succeeded even though its reply could not be verified yet. */
  #unansweredResumeCreates = new Set<string>();
  #loggedAmbiguousResumeIdentities = new Set<string>();
  #sessionCacheGeneration = -1;
  /**
   * Once a session is re-keyed, the renderer keeps addressing it by the
   * id it was created under; every daemon RPC goes out with the live id
   * and listings are rewritten back so the identity never flickers.
   */
  #liveIdByOriginal = new Map<string, string>();
  /**
   * The sentence with the person's name (Settings > Profile) for a chat made
   * here, kept until Core accepts the chat's first message. Memory only.
   */
  readonly #personNotes = new Map<string, string>();
  #originalByLiveId = new Map<string, string>();
  #agentsCache: readonly AgentInfo[] = [];
  #providers: readonly ProviderInfo[] = [];
  #defaultProvider: string | null = null;
  #defaultModel: string | null = null;
  #csvJobs = new Map<string, CsvJobRef>();
  #healthTimer: NodeJS.Timeout | null = null;
  #reconnectTimer: NodeJS.Timeout | null = null;
  #wantConnected = false;
  #starting = false;
  #runtimeReadiness: RuntimeReadiness = {
    phase: "starting",
    detail: null,
    inventory: EMPTY_RUNTIME_INVENTORY,
  };
  #runtimeReadinessGeneration = 0;
  #runtimeReadinessPublished = false;
  #hydrationInFlight: Promise<boolean> | null = null;
  #hydrationClient: AgencClient | null = null;

  setPush(push: PushFn): void {
    this.#sink = push;
  }

  #push(event: IpcEvent, checkpointDiff?: string): void {
    this.#turnHistory?.observe(event, checkpointDiff);
    recordTurnTraffic(event);
    const key =
      event.kind === "sessions-updated" || event.kind === "agents-updated" || event.kind === "providers-updated"
        ? JSON.stringify(event)
        : event.kind === "daemon-status"
          ? JSON.stringify([event.status, event.detail])
          : null;
    if (key !== null) {
      if (this.#lastPushedByKind.get(event.kind) === key) return;
      this.#lastPushedByKind.set(event.kind, key);
    }
    this.#sink(event);
  }

  draftGitMessage(diff: string): Promise<string> {
    return writeGitMessage(diff, spawnPathEnv(), {
      ...providerEnvOverrides(process.env, decryptProviderKeys(), listProviderKeys()),
      ...providerAuthEnvOverrides(),
    });
  }

  async prepareOutsideWorktree(cwd: string, hint: string, checkPath: (folder: string) => void): Promise<string> {
    const context = await this.#gitWorkflow?.prepareSession(cwd, { hint }, checkPath);
    if (!context?.isolated) throw new Error("The chat worktree could not be created.");
    return context.cwd;
  }

  /** The setup of a new worktree while a chat there has to wait for it (gitPanel.ts), or null. */
  worktreeSetup: (cwd: string) => Promise<void> | null = () => null;

  configureGitWorkflow(
    adapter: GitWorkflowSessionAdapter,
    prepareWorkspace?: (cwd: string, permissionMode: CreateSessionOptions["permissionMode"]) => Promise<void>,
  ): void {
    this.#gitWorkflow = adapter;
    this.#prepareGitWorkspace = prepareWorkspace;
  }

  #gitWorkflowIds(sessionId: string): string[] {
    const row = this.#sessionsCache.find(session => session.sessionId === sessionId || this.#liveId(session.sessionId) === sessionId);
    return [...new Set([
      sessionId, this.#liveId(sessionId), this.#originalByLiveId.get(sessionId),
      this.#threadIdBySessionId.get(sessionId), row?.sessionId,
      // A durable child row may name its parent as agentId. That is not an alias.
      row && (row.sessionId.startsWith("session_") || row.agentId === row.sessionId) ? row.agentId : undefined,
    ].filter((id): id is string => typeof id === "string" && id.length > 0))];
  }

  async #recordGitWorkflow(context: GitWorkflowSessionContext, ids: readonly string[]): Promise<void> {
    const aliases = [...new Set(ids.filter(id => id.length > 0))];
    // Retain recoverable context even when persistence fails after agent.create.
    // Such a session must not send a prompt without first recording its snapshot.
    for (const id of aliases) {
      this.#gitWorkflowContexts.set(id, context);
      this.#gitWorkflowUnrecorded.add(id);
    }
    await this.#gitWorkflow!.recordSession(context, aliases);
    for (const id of aliases) this.#gitWorkflowUnrecorded.delete(id);
  }

  async #restoreGitWorkflow(ids: readonly string[], cwd: string): Promise<GitWorkflowSessionContext | null> {
    if (!this.#gitWorkflow) return null;
    const cached = ids.map(id => this.#gitWorkflowContexts.get(id)).find(context => context !== undefined);
    const context = cached ?? await this.#gitWorkflow.restoreSession(ids, cwd);
    if (!context) return null;
    if (context.cwd !== cwd) throw new Error("Stored Git workflow does not match this session's workspace");
    if (ids.some(id => this.#gitWorkflowUnrecorded.has(id))) await this.#recordGitWorkflow(context, ids);
    for (const id of ids) this.#gitWorkflowContexts.set(id, context);
    return context;
  }

  routineCapabilities(beforeDispatch?: () => void) { return this.#routines.capabilities(beforeDispatch); }
  telegramCapabilities() { return this.#connections.telegramCapabilities(); }
  telegramStatus() { return this.#connections.telegramStatus(); }
  telegramConfigure(input: OwnerTelegramConfigureParams) { return this.#connections.telegramConfigure(input); }
  async telegramStart() { const result = await this.#connections.telegramStart(); this.#telegramStartedHere = result.enabled; return result; }
  async telegramStop() { const result = await this.#connections.telegramStop(); if (!result.enabled) this.#telegramStartedHere = false; return result; }
  async telegramRevoke() { const result = await this.#connections.telegramRevoke(); if (!result.enabled) this.#telegramStartedHere = false; return result; }
  telegramAgentsList() { return this.#connections.telegramAgentsList(); }
  telegramAgentsCreate(input: TelegramAgentCreateParams) { return this.#connections.telegramAgentsCreate(input); }
  #trackTelegramAgent(result: TelegramAgentStatus): TelegramAgentStatus {
    if (!result.enabled && !result.pairing) this.#telegramAgentsStartedHere.delete(result.agentId);
    return result;
  }
  async telegramAgentsUpdate(input: TelegramAgentUpdateParams) { return this.#trackTelegramAgent(await this.#connections.telegramAgentsUpdate(input)); }
  async telegramAgentsStart(input: TelegramAgentIdParams) {
    const capabilities = await this.#connections.telegramCapabilities();
    if (!capabilities.providerSelection) throw new Error("TELEGRAM_UPGRADE_REQUIRED");
    const agent = (await this.#connections.telegramAgentsList()).agents.find(value => value.agentId === input.agentId);
    if (!agent) throw new Error("TELEGRAM_AGENT_NOT_FOUND");
    if (!agent.provider || !agent.model) throw new Error("TELEGRAM_PROVIDER_REQUIRED");
    const envOverrides = {
      ...goalProviderEnvOverrides(agent.provider, process.env, decryptProviderKeys(), listProviderKeys()),
      ...providerAuthEnvOverrides(),
    };
    const result = await this.#connections.telegramAgentsStart(input, envOverrides, agent.provider);
    if (result.enabled) this.#telegramAgentsStartedHere.add(result.agentId);
    return this.#trackTelegramAgent(result);
  }
  async telegramAgentsStop(input: TelegramAgentIdParams) { return this.#trackTelegramAgent(await this.#connections.telegramAgentsStop(input)); }
  async telegramAgentsRemove(input: TelegramAgentIdParams) {
    const result = await this.#connections.telegramAgentsRemove(input);
    this.#telegramAgentsStartedHere.delete(result.agentId);
    return result;
  }
  async telegramAgentsPairBegin(input: TelegramAgentIdParams) {
    const result = await this.#connections.telegramAgentsPairBegin(input);
    this.#telegramAgentsStartedHere.add(result.agentId);
    return result;
  }
  async telegramAgentsPairConfirm(input: TelegramAgentConfirmParams) { return this.#trackTelegramAgent(await this.#connections.telegramAgentsPairConfirm(input)); }
  async telegramAgentsPairCancel(input: TelegramAgentCancelParams) { return this.#trackTelegramAgent(await this.#connections.telegramAgentsPairCancel(input)); }
  routineList(beforeDispatch?: () => void) { return this.#routines.list(beforeDispatch); }
  routineGet(input: RoutineIdParams, beforeDispatch?: () => void) { return this.#routines.get(input, beforeDispatch); }
  routineCreate(input: RoutineCreateParams, beforeDispatch?: () => void) { return this.#routines.create(this.#liveRoutineAuthority(input), beforeDispatch, this.#routineSessionHolder(input)); }
  routineUpdate(input: RoutineUpdateParams, beforeDispatch?: () => void) { return this.#routines.update(this.#liveRoutineAuthority(input), beforeDispatch, this.#routineSessionHolder(input)); }
  /**
   * Core accepts a chat's authority only on the connection the chat is
   * attached to. Every chat is attached on its own turn connection, never on
   * the main one, so that is where the request goes. A chat with no turn
   * connection gets no holder, and the request is refused before it is sent.
   */
  #routineSessionHolder(input: RoutineCreateParams | RoutineUpdateParams): RoutineSessionConnection | undefined {
    const authority = input.permissionAuthority;
    if (authority?.kind !== "session") return undefined;
    const sessionId = this.#turnClients.has(authority.sessionId)
      ? authority.sessionId : this.#originalByLiveId.get(authority.sessionId);
    if (sessionId === undefined) return undefined;
    const holder = this.#turnClients.get(sessionId);
    if (holder === undefined) return undefined;
    return () => {
      if (this.#turnClients.get(sessionId) !== holder) {
        throw new RoutineRejectedError("Core could not confirm this chat's permission mode. Try again.");
      }
      return holder;
    };
  }
  /**
   * A chat is known here by its durable id, and Core by its live session id;
   * Core reads the permission mode of the session the request names, so name
   * the live one. Core also accepts the agent id, so an unmapped id still works.
   */
  #liveRoutineAuthority<T extends RoutineCreateParams | RoutineUpdateParams>(input: T): T {
    const authority = input.permissionAuthority;
    if (authority?.kind !== "session") return input;
    return { ...input, permissionAuthority: { ...authority, sessionId: this.#liveId(authority.sessionId) } };
  }
  routineDelete(input: RoutineDeleteParams, beforeDispatch?: () => void) { return this.#routines.delete(input, beforeDispatch); }
  routineRun(input: RoutineRunParams, beforeDispatch?: () => void) { return this.#routines.run(input, beforeDispatch); }
  routineRuns(input: RoutineRunsParams, beforeDispatch?: () => void) { return this.#routines.runs(input, beforeDispatch); }
  async routineOwnerRuns(input: RoutineRunsParams) {
    const candidates = this.#desktopTools.captureRoutineBindings(input.id);
    try {
      const result = await this.#ownerRoutines.runs(input);
      this.#releaseRoutineBindings(input.id, result.runs, candidates);
      return result;
    } catch (error) {
      if (error instanceof Error && /no longer exists|routine not found/iu.test(error.message)) {
        this.#releaseRoutineBindings(input.id, [], candidates);
      }
      throw error;
    }
  }
  routineCancel(input: RoutineCancelParams, beforeDispatch?: () => void) { return this.#routines.cancel(input, beforeDispatch); }

  readonly #routineViewSessions = new Map<string, SessionInfo>();
  readonly #routineReadOnlySessions = new Set<string>();
  readonly #routineBlockingRequests = new Set<string>();

  /** Explicitly opening a verified routine run never launches or restarts work. */
  async routineOpenSession(input: RoutineOpenSessionParams): Promise<SessionInfo> {
    const { id, runId, sessionId: savedSessionId } = parseRoutineOpenSession(input);
    let records: { routine: import("../shared/routines.js").Routine; runs: readonly import("../shared/routines.js").RoutineRun[] };
    try { records = await this.#routineRecords(id); }
    catch (error) {
      if (!savedSessionId || !(error instanceof Error) || !/no longer exists/u.test(error.message)) throw error;
      return this.#openRoutineHistory(savedSessionId);
    }
    const { routine, runs } = records;
    const run = runs.find(value => value.id === runId);
    if (!run && savedSessionId) return this.#openRoutineHistory(savedSessionId);
    if (!run?.sessionId) throw new Error("This routine run has no session available yet.");
    const sessionId = durableSessionId({ sessionId: run.sessionId, ...(run.agentId ? { agentId: run.agentId } : {}) });
    const active = routineRunIsActive(run.status);
    const info: SessionInfo = {
      sessionId, ...(run.agentId ? { agentId: run.agentId } : {}), cwd: routine.cwd,
      status: active ? "active" : "closed", createdAt: run.startedAt, objective: routine.name,
    };
    this.#routineViewSessions.set(sessionId, info);
    if (active) {
      this.#routineReadOnlySessions.delete(sessionId);
      if (run.sessionId !== sessionId) {
        this.#liveIdByOriginal.set(sessionId, run.sessionId);
        this.#originalByLiveId.set(run.sessionId, sessionId);
      }
      // Attach directly: generic cold resume would create a replacement agent.
      // A mode Core reports while this attaches is newer than the attachment.
      const permissionVersion = this.#permissionReadVersions.get(sessionId) ?? 0;
      try {
        const client = await this.#turnClientFor(sessionId);
        if (!run.agentId) throw new Error("Routine agent is not available yet.");
        const attached = await client.attachAgent(run.agentId);
        if (!attached.session || !attached.attach.sessionIds.includes(run.sessionId)) throw new Error("Routine session attachment changed. Refresh this run.");
        const settings = isJsonObject(attached.attach.runtimeSettings) ? attached.attach.runtimeSettings : {};
        const mode = settings.permissionMode;
        const permissionMode = (this.#permissionReadVersions.get(sessionId) ?? 0) !== permissionVersion ? undefined
          : mode === "default" || mode === "plan" || mode === "acceptEdits" || mode === "bypassPermissions" ? mode : undefined;
        const owningSession = attached.attach.sessions?.find(value => value.sessionId === run.sessionId);
        this.#routineViewSessions.set(sessionId, { ...(this.#routineViewSessions.get(sessionId) ?? info),
          ...(typeof owningSession?.cwd === "string" ? { cwd: owningSession.cwd } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          ...(typeof settings.provider === "string" ? { provider: settings.provider } : {}),
          ...(typeof settings.model === "string" ? { model: settings.model } : {}),
        });
        this.#sessions.set(sessionId, attached.session);
      } catch (error) {
        // A run can finish between history lookup and attachment. Recheck once;
        // completed history is still readable without creating a new agent.
        const latest = (await this.#routines.runs({ id })).runs.find(value => value.id === runId);
        if (!latest || routineRunIsActive(latest.status)) throw new Error("Core could not attach this routine session. Refresh and try again.");
        this.#routineReadOnlySessions.add(sessionId);
        this.#routineViewSessions.set(sessionId, { ...info, status: "closed" });
      }
    } else {
      this.#routineReadOnlySessions.add(sessionId);
      // Persisted transcript lookup uses the durable agent/thread identity.
      this.#liveIdByOriginal.delete(sessionId);
    }
    await this.refresh();
    const saved = { ...this.#sessionsCache.find(value => value.sessionId === sessionId), ...this.#routineViewSessions.get(sessionId)! };
    this.#sessionsCache = [saved, ...this.#sessionsCache.filter(value => value.sessionId !== sessionId)];
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
    return saved;
  }

  async #routineRecords(id: string) {
    const [{ routine }, { runs }] = await Promise.all([this.#routines.get({ id }), this.#routines.runs({ id })]);
    return { routine, runs };
  }

  async #openRoutineHistory(sessionId: string): Promise<SessionInfo> {
    // A deleted routine is no longer an authority source. Prove this precise
    // conversation exists through the read-only transcript endpoint first.
    const value = await this.#requireClient().request(DAEMON_METHOD.sessionTranscriptV2, { sessionId });
    normalizeTranscriptV2(sessionId, value);
    const info: SessionInfo = { ...this.#sessionsCache.find(session => session.sessionId === sessionId), sessionId, status: "closed" };
    this.#routineReadOnlySessions.add(sessionId);
    this.#routineViewSessions.set(sessionId, info);
    this.#sessionsCache = [info, ...this.#sessionsCache.filter(session => session.sessionId !== sessionId)];
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
    return info;
  }

  get snapshot(): StateSnapshot {
    let socketPath = "";
    try {
      socketPath = resolveDaemonSocketPath(process.env);
    } catch {
      // Endpoint validation must not block renderer hydration. Connecting still
      // resolves and validates the endpoint, surfacing any failure as status.
    }
    return {
      status: this.#status,
      negotiatedProtocolVersion: this.#client?.negotiatedProtocolVersion ?? null,
      goalContinuationAvailable: this.#status === "connected" && supportsGoalContinuation(this.#client?.negotiatedProtocolVersion, this.#client?.serverCapabilities),
      responseDetailAvailable: this.#responseDetailAvailable(),
      compactAvailable: this.#compactAvailable(),
      statusDetail: this.#statusDetail,
      agencHome: resolveAgencHome(process.env),
      homeDir: homedir(),
      socketPath,
      appVersion: getVersion(),
      sessions: this.#sessionsCache,
      agents: this.#agentsCache,
      uptimeMs: this.#uptimeMs,
      providers: this.#providers,
      defaultProvider: this.#defaultProvider,
      defaultModel: this.#defaultModel,
      activeTurns: [
        ...this.#activeTurns.values().map((turn) => this.#activeTurnInfo(turn)),
        ...this.#daemonStartedTurnInfos(),
      ],
      pendingPermissions: [...this.#pendingPermissions.values()].map(
        (entry) => entry.payload,
      ),
      pendingElicitations: [...this.#pendingElicitations.values()].map(
        (entry) => entry.payload,
      ),
    };
  }

  readonly #nonterminalGoalRuns = new Set<string>();
  #goalRunInstanceId: string | null = null;
  get hasNonterminalGoalRuns(): boolean { return this.#nonterminalGoalRuns.size > 0; }
  /**
   * Goal-run requests raised as cards, by run and request, with the chat
   * each one shows in. An entry lives while Core lists the request, answered
   * or not, so a status read that crossed the answer cannot raise it again.
   */
  readonly #goalApprovals = new Map<string, { readonly runId: string; readonly requestId: string; readonly sessionId: string }>();
  /**
   * The newest status read applied per run. Polls can overlap, and an older
   * reply landing late must not raise a card a newer one retired. A finished
   * run stays closed here.
   */
  readonly #goalApprovalReads = new Map<string, number>();
  #goalApprovalReadCount = 0;

  get runtimeReadiness(): RuntimeReadiness {
    return this.#runtimeReadiness;
  }

  /** A completion lease is valid only for the exact ready generation. */
  captureRuntimeReadiness(): number | null {
    return this.#runtimeReadiness.phase === "ready"
      ? this.#runtimeReadinessGeneration
      : null;
  }

  runtimeReadinessIsCurrent(generation: number): boolean {
    return (
      this.#runtimeReadiness.phase === "ready" &&
      this.#runtimeReadinessGeneration === generation
    );
  }

  async start(): Promise<void> {
    this.#wantConnected = true;
    await this.#tryConnect();
    // A quit during the start: stop() has already torn down.
    if (!this.#wantConnected) return;
    this.#healthTimer = setInterval(() => {
      void this.#pollHealth();
    }, HEALTH_POLL_MS);
    this.#healthTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.#wantConnected = false;
    // A new chat's session made ahead and never used leaves nothing behind;
    // a Core that does not answer does not hold up the quit.
    await Promise.race([this.#preparedSession.discard(), delay(2_000)]);
    if (this.#healthTimer !== null) clearInterval(this.#healthTimer);
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    // Quit right after launch: the daemon this app is autostarting has no
    // client or ownership yet. Wait for the attempt (the app's quit deadline
    // bounds this), so the shutdown below reaches a daemon it spawned.
    if (this.#connectAttempt !== null) await this.#connectAttempt;
    // Stop only connections this Desktop instance enabled. Externally managed
    // daemons remain owned by their launcher; no hidden persistence is implied.
    await Promise.allSettled([
      ...(this.#telegramStartedHere ? [this.telegramStop()] : []),
      ...Array.from(this.#telegramAgentsStartedHere, agentId => this.telegramAgentsStop({ agentId })),
    ]);
    // No orphaned browser auth flows: a sign-in left running after the app closes
    // would keep a stale browser tab and fight the next attempt for the
    // OAuth loopback port.
    for (const child of this.#authChildren) {
      child.kill("SIGTERM");
    }
    this.#authChildren.clear();
    /*
     * The app closes, its daemon closes: nothing may stay running behind
     * a window that is gone. A daemon the app merely connected to (started
     * externally) is left to its owner.
     */
    if (this.#ownsDaemon && this.#client !== null) {
      const identity = this.#client.daemonIdentity;
      if (identity !== undefined) await this.#stopOwnDaemon(this.#client, identity);
    }
    await this.#disconnect("app shutdown");
    await this.#turnHistory?.drain();
    await this.#earlierTurns?.drain();
    for (const controller of this.#plugins.mcpAuthRuns.values()) controller.abort();
  }

  /**
   * Stop the Core this app started: ask it over RPC, then wait for the
   * process to exit. Core accepts shutdown at once, then closes its sessions
   * and releases its locks; an app opened again meanwhile met that Core still
   * holding them ("Lock file is already being held" on a session's history),
   * so quit lasts until the process itself is gone.
   *
   * When the request fails, POSIX Core still stops cleanly on SIGTERM.
   * Windows has no such signal: process.kill() there ends the process at
   * once, and none of Core's cleanup runs. So on Windows the request is
   * repeated over a fresh connection, and the process is ended only if it
   * is still running once the wait is over.
   */
  async #stopOwnDaemon(
    client: AgencClient,
    identity: { readonly pid: number; readonly instanceId: string },
  ): Promise<void> {
    const request = (target: AgencClient): Promise<boolean> =>
      target.request(DAEMON_METHOD.daemonShutdown, { instanceId: identity.instanceId })
        .then(() => true, () => false);
    const windows = process.platform === "win32";
    let accepted = await request(client);
    if (!accepted && windows) {
      let fresh: AgencClient | undefined;
      try {
        fresh = await connect({ env: agencSpawnEnv(), autostart: false, clientName: "agenc-desktop" });
        // Only the instance this app started; one that replaced it is not ours.
        accepted = fresh.daemonIdentity?.instanceId === identity.instanceId && await request(fresh);
      } catch {
        /* Core may already be gone; the wait below tells. */
      } finally {
        await fresh?.close().catch(() => {});
      }
    }
    if (!accepted && !windows) {
      try {
        process.kill(identity.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
    const exited = await waitForProcessExit(identity.pid, this.daemonExitWaitMs);
    if (!exited && !accepted && windows) {
      console.error(`[daemon-bridge] Core (pid ${identity.pid}) took no shutdown request and still runs after ${this.daemonExitWaitMs} ms; ending it`);
      try {
        process.kill(identity.pid);
      } catch {
        /* already gone */
      }
    }
  }

  #ownsDaemon = false;

  /** How long stop() waits for the app's own Core to exit; tests shorten it. */
  daemonExitWaitMs = DAEMON_EXIT_WAIT_MS;

  /** The daemon instance this app spawned, so a later reconnect to it keeps ownership. */
  #spawnedInstanceId: string | null = null;

  /** While an autostart runs: the agenc home and the instance recorded there before it. */
  #autostart: { readonly agencHome: string; readonly instanceBefore: string | null } | null = null;

  /**
   * The quit deadline passed while this app was still starting its daemon.
   * Stop the daemon that attempt brought up, found by the runtime record Core
   * writes next to daemon.pid: only an instance that appeared since the
   * autostart began, the same rule as ownership.
   */
  terminateStartingDaemon(): void {
    const autostart = this.#autostart;
    if (autostart === null) return;
    const runtime = readDaemonRuntime(autostart.agencHome);
    if (runtime === null || runtime.instanceId === undefined) return;
    if (runtime.instanceId === autostart.instanceBefore) return;
    try {
      process.kill(runtime.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }

  /** Settles when the current connection attempt, including an autostart, finishes. */
  #connectAttempt: Promise<void> | null = null;

  /** True while this app is connecting to or starting its daemon. */
  get startInFlight(): boolean {
    return this.#connectAttempt !== null;
  }

  readonly #authChildren = new Set<ReturnType<typeof spawn>>();

  /** Fields the CLI and auth flows in ./daemon/cli.ts read and write. */
  readonly #cli = cli.createCliBridgeFields(this.#authChildren);

  async reconnect(): Promise<void> {
    await this.#disconnect("reconnecting");
    await this.#tryConnect();
  }

  readonly #connectedListeners = new Set<() => void>();

  /** Run a callback every time the daemon connection comes up. */
  onConnected(listener: () => void): void {
    this.#connectedListeners.add(listener);
  }

  #setStatus(
    status: StateSnapshot["status"],
    detail: string | null,
  ): void {
    console.log(
      `[daemon-bridge] ${status}${detail !== null ? ` — ${detail}` : ""}`,
    );
    const cameUp = status === "connected" && this.#status !== "connected";
    this.#status = status;
    this.#statusDetail = detail;
    if (cameUp) {
      for (const listener of this.#connectedListeners) listener();
    }
    this.#push({
      kind: "daemon-status",
      negotiatedProtocolVersion: this.#client?.negotiatedProtocolVersion ?? null,
      goalContinuationAvailable: this.#status === "connected" && supportsGoalContinuation(this.#client?.negotiatedProtocolVersion, this.#client?.serverCapabilities),
      responseDetailAvailable: this.#responseDetailAvailable(),
      compactAvailable: this.#compactAvailable(),
      status,
      detail,
      uptimeMs: this.#uptimeMs,
    });
  }

  #setRuntimeReadiness(readiness: RuntimeReadiness): void {
    const previous = this.#runtimeReadiness;
    if (
      this.#runtimeReadinessPublished &&
      previous.phase === readiness.phase &&
      previous.detail === readiness.detail &&
      (Object.keys(readiness.inventory) as (keyof RuntimeInventoryReadiness)[])
        .every((key) => previous.inventory[key] === readiness.inventory[key])
    ) {
      return;
    }
    this.#runtimeReadiness = readiness;
    this.#runtimeReadinessPublished = true;
    this.#runtimeReadinessGeneration += 1;
    const inventory = readiness.inventory;
    // Core's reason for a failed start or read lives here, in the app log.
    // Setup shows one plain line and never these words.
    const problem = runtimeReadinessProblem(readiness);
    console.log(
      `[runtime-readiness] ${readiness.phase}` +
        ` health=${Number(inventory.health)}` +
        ` providers=${Number(inventory.providers)}` +
        ` sessions=${Number(inventory.sessions)}` +
        ` plugins=${Number(inventory.plugins)}` +
        ` skills=${Number(inventory.skills)}` +
        (problem === null ? "" : ` problem=${JSON.stringify(redactForLog(problem))}`),
    );
    this.#push({ kind: "runtime-readiness", readiness });
  }

  #markRuntimeInventory(
    patch: Partial<RuntimeInventoryReadiness>,
    detail: string | null = this.#runtimeReadiness.detail,
  ): void {
    this.#setRuntimeReadiness({
      phase: "hydrating",
      detail,
      inventory: { ...this.#runtimeReadiness.inventory, ...patch },
    });
  }

  async #tryConnect(): Promise<void> {
    // After stop(), a reconnect or a scheduled retry that lands late starts
    // nothing; only start() wants the connection again.
    if (!this.#wantConnected || this.#starting || this.#client !== null) return;
    this.#starting = true;
    let settleAttempt!: () => void;
    this.#connectAttempt = new Promise<void>((resolve) => { settleAttempt = resolve; });
    this.#setRuntimeReadiness({
      phase: "starting",
      detail: null,
      inventory: EMPTY_RUNTIME_INVENTORY,
    });
    this.#setStatus("connecting", null);
    try {
      const pendingPreparations: RoutineSessionPrepareEvent[] = [];
      let preparationClient: AgencClient | null = null;
      const spawnEnv = agencSpawnEnv();
      const baseOptions: AgencConnectOptions = {
        env: spawnEnv,
        agencCommand: resolveAgencCommand(spawnEnv),
        // The daemon an autostart leaves running holds none of this
        // process's descriptors (inheritedDescriptors.ts).
        ...(process.platform === "linux" ? { spawn: spawnDaemonStart } : {}),
        clientName: "agenc-desktop",
        // This app reconciles Core's pending approvals through
        // permission.list on attach and reconnect, so Core can count it as
        // able to show a sub-agent request it did not receive live. It speaks
        // the wider routine contract and answers Core's routine session
        // preparation; a chat's own routine requests go on the chat's turn
        // connection, which is the one that holds the chat. The consent key
        // matches Core protocol/index.ts's AGENC_CROSS_PROVIDER_CONSENT_CAPABILITY.
        capabilities: { "routine.updated.v1": true, [DAEMON_CLIENT_CAPABILITY.routineSessionPrepare]: true, ...DESKTOP_APPROVAL_CAPABILITIES, "routine.permissionModes.v2": true },
        onPermissionRequest: (request) => this.#handlePermission(request),
        onElicitationRequest: (request) => this.#handleElicitation(request),
        onNotification: message => {
          const preparation = parseRoutineSessionPrepare(message);
          if (!preparation) return;
          if (preparationClient) void this.#prepareRoutineSession(preparation, preparationClient);
          else pendingPreparations.push(preparation);
        },
        onDisconnect: (error) => {
          void this.#onDisconnect(error ?? null);
        },
      };
      /*
       * Ownership decides teardown: a daemon that was already running
       * belongs to whoever started it, but one THIS app autostarts is the
       * app's own — when the app closes, it must go down with it, agents
       * and all. Probe first, autostart second.
       */
      let client: Awaited<ReturnType<typeof connect>>;
      try {
        client = await connect({ ...baseOptions, autostart: false });
        // A reconnect to the daemon this app spawned keeps it the app's own.
        const instanceId = client.daemonIdentity?.instanceId;
        this.#ownsDaemon = instanceId !== undefined && instanceId === this.#spawnedInstanceId;
      } catch {
        pendingPreparations.length = 0;
        // The probe failed: no daemon, or one still starting, or one another
        // client is bringing up. The autostart either spawns a daemon or finds
        // the existing one; only a spawned instance is this app's to stop, so
        // ownership follows the daemon identity, not the branch taken here.
        const agencHome = resolveAgencHome(spawnEnv);
        if (await moveLeftoverCoreRecord(agencHome, app.getPath?.("userData"))) {
          console.log("[daemon-bridge] moved the record of an earlier Core aside: another program has its process number now");
        }
        const instanceBefore = readDaemonInstanceId(agencHome);
        this.#autostart = { agencHome, instanceBefore };
        try {
          client = await connect({ ...baseOptions, autostart: true });
        } finally {
          this.#autostart = null;
        }
        this.#ownsDaemon = decideDaemonOwnership(
          instanceBefore,
          client.daemonIdentity?.instanceId,
        );
        if (this.#ownsDaemon) this.#spawnedInstanceId = client.daemonIdentity?.instanceId ?? null;
      }
      const aliasedClient = withSessionAliasing(client, (sessionId) =>
        this.#liveId(sessionId),
      );
      this.#client = aliasedClient;
      // The app is quitting: stop() is waiting for this attempt to shut down
      // the daemon it may have spawned. Do not bring the app up on it.
      if (!this.#wantConnected) return;
      preparationClient = aliasedClient;
      for (const preparation of pendingPreparations.splice(0)) void this.#prepareRoutineSession(preparation, aliasedClient);
      this.#routineObserver = aliasedClient.onNotification(message => {
        const event = parseRoutineNotification(message);
        if (event) this.#push({ kind: "routine-updated", ...event });
      });
      const instanceId = aliasedClient.daemonIdentity?.instanceId;
      // Ids retired against another daemon instance are not listed by this one.
      this.#preparedSession.daemonInstance(instanceId);
      if (instanceId !== undefined) {
        if (this.#goalRunInstanceId !== null && this.#goalRunInstanceId !== instanceId) {
          this.#nonterminalGoalRuns.clear();
          // Live session ids belong to the daemon instance that issued them.
          // A new instance knows none of them: drop the old aliases, so no
          // probe, prompt or terminate is routed to a session that is gone.
          this.#liveIdByOriginal.clear();
          this.#originalByLiveId.clear();
        }
        this.#goalRunInstanceId = instanceId;
      }
      const health = await aliasedClient.request(DAEMON_METHOD.healthReady);
      this.#uptimeMs =
        typeof health.uptimeMs === "number" ? health.uptimeMs : null;
      this.#setStatus("connected", null);
      if (this.#preparedToRetire.size > 0) void this.#retireLeftoverPrepared(aliasedClient);
      this.#setRuntimeReadiness({
        phase: "hydrating",
        detail: RUNTIME_LOADING_DETAIL,
        inventory: { ...EMPTY_RUNTIME_INVENTORY, health: true },
      });
      await this.#hydrateRuntime();
      this.#restoreOrphanedApprovals();
    } catch (error) {
      const failedClient = this.#client;
      this.#client = null;
      this.#routineObserver?.();
      this.#routineObserver = null;
      await this.#routines.disconnect();
      await this.#ownerRoutines.disconnect();
      if (failedClient !== null) await failedClient.close().catch(() => {});
      const detail = error instanceof Error ? error.message : String(error);
      this.#setRuntimeReadiness({
        phase: "starting",
        detail,
        inventory: EMPTY_RUNTIME_INVENTORY,
      });
      this.#setStatus(
        "disconnected",
        detail,
      );
      this.#scheduleReconnect();
    } finally {
      this.#starting = false;
      this.#connectAttempt = null;
      settleAttempt();
    }
  }

  /**
   * A lost connection does not settle an approval: Core keeps the session and
   * the request, and an answer sent now would go to a dead socket. Retire the
   * cards without answering and reattach their sessions on reconnect, where
   * permission.list brings every still-pending request back as a card.
   */
  #orphanPendingPermissions(): void {
    const affectedSessions = new Set<string>();
    for (const [pendingId, entry] of this.#pendingPermissions) {
      this.#pendingPermissions.delete(pendingId);
      // A Goal run's card comes back with the run's next status read, not by
      // reattaching the chat it shows in: that chat holds no request.
      if (entry.payload.goalRun === undefined) {
        this.#orphanedApprovalSessions.add(entry.sessionId);
        affectedSessions.add(entry.sessionId);
      }
      entry.resolve(SETTLED_BY_CORE);
      this.#push({ kind: "permission-resolved", pendingId, decision: SETTLED_BY_CORE });
    }
    this.#goalApprovals.clear();
    for (const key of this.#answeringPermissionClients.keys()) {
      const sessionId = key.slice(0, key.indexOf("\u0000"));
      this.#orphanedApprovalSessions.add(sessionId);
      affectedSessions.add(sessionId);
    }
    for (const sessionId of affectedSessions) this.#advancePermissionSessionEpoch(sessionId);
    this.#permissionRequestKeys.clear();
    this.#settledPermissionKeys.clear();
    this.#permissionResponseErrors.clear();
    this.#answeringPermissionClients.clear();
  }

  #advancePermissionSessionEpoch(sessionId: string): void {
    this.#permissionSessionEpochs.set(sessionId, (this.#permissionSessionEpochs.get(sessionId) ?? 0) + 1);
  }

  /** Explicit closure retires the chat's approvals without orphaning them. */
  #retireSessionPermissions(sessionId: string): void {
    this.#advancePermissionSessionEpoch(sessionId);
    this.#orphanedApprovalSessions.delete(sessionId);
    for (const [pendingId, entry] of this.#pendingPermissions) {
      if (entry.sessionId !== sessionId) continue;
      this.#pendingPermissions.delete(pendingId);
      entry.resolve(SETTLED_BY_CORE);
      this.#push({ kind: "permission-resolved", pendingId, decision: SETTLED_BY_CORE });
    }
    const prefix = `${sessionId}\u0000`;
    for (const key of this.#permissionRequestKeys) {
      if (key.startsWith(prefix)) this.#permissionRequestKeys.delete(key);
    }
    for (const key of this.#settledPermissionKeys) {
      if (key.startsWith(prefix)) this.#settledPermissionKeys.delete(key);
    }
    for (const key of this.#permissionResponseErrors.keys()) {
      if (key.startsWith(prefix)) this.#permissionResponseErrors.delete(key);
    }
    for (const key of this.#answeringPermissionClients.keys()) {
      if (key.startsWith(prefix)) this.#answeringPermissionClients.delete(key);
    }
  }

  #retireTurnClientPermissions(sessionId: string, client: AgencClient): boolean {
    let retired = false;
    for (const [pendingId, entry] of this.#pendingPermissions) {
      if (entry.sessionId !== sessionId || entry.client !== client) continue;
      retired = true;
      this.#pendingPermissions.delete(pendingId);
      entry.resolve(SETTLED_BY_CORE);
      this.#push({ kind: "permission-resolved", pendingId, decision: SETTLED_BY_CORE });
    }
    for (const key of this.#permissionRequestKeys) {
      if (key.startsWith(`${sessionId}\u0000`)) this.#permissionRequestKeys.delete(key);
    }
    for (const key of this.#settledPermissionKeys) {
      if (key.startsWith(`${sessionId}\u0000`)) this.#settledPermissionKeys.delete(key);
    }
    for (const [key, answeringClient] of this.#answeringPermissionClients) {
      if (key.startsWith(`${sessionId}\u0000`) && answeringClient === client) {
        retired = true;
        this.#answeringPermissionClients.delete(key);
      }
    }
    return retired;
  }

  #restoreOrphanedApprovals(): void {
    const sessionIds = [...this.#orphanedApprovalSessions];
    this.#orphanedApprovalSessions.clear();
    for (const sessionId of sessionIds) {
      void this.#sessionFor(sessionId).catch(() => {
        // An ended session has nothing left to approve.
      });
    }
  }

  /**
   * Raise a card for every request Core still holds for this session that
   * this app is not already showing: one pending before the app attached, or
   * one whose card a lost connection retired.
   */
  #reconcilePendingPermissions(client: AgencClient, sessionId: string, pending: unknown): void {
    if (!Array.isArray(pending)) return;
    const liveId = this.#liveId(sessionId);
    for (const item of pending) {
      if (!isJsonObject(item) || typeof item.requestId !== "string" || item.requestId.length === 0) continue;
      const requestId = item.requestId;
      const key = `${sessionId}\u0000${requestId}`;
      if (this.#permissionRequestKeys.has(key) || this.#settledPermissionKeys.has(key) || this.#hasPendingPermission(sessionId, requestId)) continue;
      this.#permissionRequestKeys.add(key);
      const source = typeof item.sessionId === "string" && item.sessionId.length > 0 ? item.sessionId : undefined;
      const own = source === undefined || source === item.ownerRunId || source === sessionId || source === liveId;
      const subAgent: SubAgentIdentity | undefined = own ? undefined : {
        sessionId: source,
        ...(typeof item.sourceAgentNickname === "string" && item.sourceAgentNickname.length > 0
          ? { nickname: item.sourceAgentNickname } : {}),
        ...(typeof item.sourceAgentPath === "string" && item.sourceAgentPath.length > 0
          ? { agentPath: item.sourceAgentPath } : {}),
      };
      const fileWritePreview = fileWritePreviewFromValue(item.fileWritePreview);
      const crossProvider = item.kind === "cross_provider_spawn"
        ? crossProviderDisclosureFromValue(item.crossProvider) : undefined;
      const request: AgencPermissionRequest = {
        type: "permission_request",
        sessionId,
        requestId,
        permissions: [],
        ...(item.kind === "cross_provider_spawn" ? { kind: item.kind } : {}),
        ...(crossProvider !== undefined ? { crossProvider } : {}),
        ...(typeof item.turnId === "string" ? { turnId: item.turnId } : {}),
        ...(typeof item.toolName === "string" ? { toolName: item.toolName } : {}),
        ...(item.input !== undefined ? { input: item.input } : {}),
        ...(typeof item.reason === "string" ? { reason: item.reason } : {}),
        ...(typeof item.planContent === "string" ? { planContent: item.planContent } : {}),
        ...(typeof item.planFilePath === "string" ? { planFilePath: item.planFilePath } : {}),
        ...(fileWritePreview !== undefined ? { fileWritePreview } : {}),
      };
      // Unbound: the turn that asked may be gone with the old connection.
      void this.#respondToPermissionRequest(client, null, request, subAgent, true);
    }
  }

  #hasPendingPermission(sessionId: string, requestId: string): boolean {
    for (const entry of this.#pendingPermissions.values()) {
      if (entry.sessionId === sessionId && entry.payload.requestId === requestId) return true;
    }
    return false;
  }

  #scheduleReconnect(): void {
    if (!this.#wantConnected || this.#reconnectTimer !== null) return;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.#tryConnect();
    }, RECONNECT_DELAY_MS);
    this.#reconnectTimer.unref?.();
  }

  async #onDisconnect(error: Error | null): Promise<void> {
    if (this.#client === null) return;
    if (error !== null) console.error("[daemon-bridge] disconnected:", error);
    await this.#teardownClient();
    this.#setRuntimeReadiness({
      phase: "starting",
      detail: RUNTIME_RECONNECTING_DETAIL,
      inventory: EMPTY_RUNTIME_INVENTORY,
    });
    this.#setStatus("disconnected", RUNTIME_RECONNECTING_DETAIL);
    for (const [, entry] of this.#pendingElicitations) {
      entry.resolve(null);
    }
    this.#pendingElicitations.clear();
    this.#scheduleReconnect();
  }

  async #disconnect(reason: string): Promise<void> {
    await this.#teardownClient();
    this.#setRuntimeReadiness({
      phase: "starting",
      detail: safeTurnFailureMessage(reason),
      inventory: EMPTY_RUNTIME_INVENTORY,
    });
    this.#setStatus("disconnected", safeTurnFailureMessage(reason));
  }

  async #teardownClient(): Promise<void> {
    this.#displayArtifactReads.clear();
    this.#orphanPendingPermissions();
    await this.#connections.disconnect();
    const client = this.#client;
    this.#client = null;
    this.#routineObserver?.();
    this.#routineObserver = null;
    await this.#routines.disconnect();
    await this.#ownerRoutines.disconnect();
    for (const sessionId of this.#routineViewSessions.keys()) this.#resolveRoutineBlockers(sessionId);
    this.#routineBlockingRequests.clear();
    this.#unownedElicitationKeys.clear();
    this.#turnClientGeneration += 1;
    // Made on the connection that just closed: the next connection retires it.
    void this.#preparedSession.discard();
    this.#connectionClosed.abort(new Error("Session resume superseded by a daemon reconnect"));
    this.#connectionClosed = new AbortController();
    this.#sessionPermissionModes.clear();
    this.#permissionSwitches.clear();
    this.#sessionEfforts.clear();
    this.#sessionBills.clear();
    this.#sessionVerbosities.clear();
    this.#sessionLightModes.clear();
    this.#permissionReadVersions.clear();
    this.#sessionsCache = this.#sessionsCache.map(({ permissionMode: _mode, reasoningEffort: _effort, modelVerbosity: _verbosity, ...session }) => session);
    this.#desktopTools.reset();
    this.#sessions.clear();
    this.#sessionSetups.clear();
    this.#runtimeRevivals.clear();
    this.#runtimeRevivalsInFlight.clear();
    this.#resumedAgentIds.clear();
    this.#unansweredResumeCreates.clear();
    this.#loggedAmbiguousResumeIdentities.clear();
    this.#sessionCacheGeneration = -1;
    for (const turn of this.#daemonStartedTurns.values()) {
      const info = daemonStartedTurnInfo(turn);
      this.#push({
        kind: "turn-error",
        sessionId: turn.sessionId,
        operationId: info.operationId,
        turnId: turn.turnId,
        code: "DAEMON_DISCONNECTED",
        retryable: true,
        message: safeTurnFailureMessage("Daemon connection closed"),
      });
    }
    this.#daemonStartedTurns.clear();
    this.#endedDaemonStartedTurns.clear();
    for (const turn of this.#activeTurns.clear()) {
      turn.resolveTerminal({ code: 1, message: safeTurnFailureMessage("Daemon connection closed") });
      this.#resolveOperationBlockers(turn, "client disconnected");
      this.#pushTurnError(
        turn,
        "DAEMON_DISCONNECTED",
        true,
        safeTurnFailureMessage("Daemon connection closed"),
      );
    }
    for (const unsubscribe of this.#turnObservers.values()) unsubscribe();
    this.#turnObservers.clear();
    for (const [, turnClient] of this.#turnClients) {
      void turnClient.close().catch(() => {});
    }
    this.#turnClients.clear();
    this.#turnClientPromises.clear();
    if (client !== null) {
      await client.close().catch(() => {});
    }
  }

  #polling = false;

  async #pollHealth(): Promise<void> {
    // Single-flight: a slow round must not stack a new one on top, or the
    // daemon's per-connection in-flight cap (32) fills up and it starts
    // rejecting every request on this connection.
    if (this.#client === null || this.#polling) return;
    this.#polling = true;
    try {
      const ready = await this.#client.request(DAEMON_METHOD.healthReady);
      this.#uptimeMs = typeof ready.uptimeMs === "number" ? ready.uptimeMs : null;
      // Already connected: nothing changed, so nothing goes to the renderer.
      // Uptime alone is not news it shows.
      if (this.#status !== "connected") this.#setStatus("connected", null);
      if (this.#runtimeReadiness.phase === "ready") {
        await this.refresh();
      } else {
        await this.#hydrateRuntime();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/in-flight|queued requests|rate limit/i.test(message)) {
        // Backpressure, not a dead daemon. Tearing down here would cancel
        // the user's streaming turn; just skip this round.
        console.log(`[daemon-bridge] health poll deferred — ${message}`);
      } else {
        await this.#onDisconnect(
          error instanceof Error ? error : new Error(message),
        );
      }
    } finally {
      this.#polling = false;
    }
  }

  #requireClient(): AgencClient {
    if (this.#client === null) {
      throw new Error("AgenC daemon is not connected");
    }
    return this.#client;
  }

  // ── Sessions ────────────────────────────────────────────────────────

  #refreshing = false;

  async #hydrateRuntime(): Promise<boolean> {
    const client = this.#client;
    if (client === null) return false;
    if (this.#runtimeReadiness.phase === "ready") return true;
    if (this.#hydrationInFlight !== null) {
      if (this.#hydrationClient === client) return this.#hydrationInFlight;
      await this.#hydrationInFlight;
      return this.#hydrateRuntime();
    }

    this.#hydrationClient = client;
    const operation = this.#hydrateRuntimeOnce(client).finally(() => {
      if (this.#hydrationInFlight === operation) {
        this.#hydrationInFlight = null;
        this.#hydrationClient = null;
      }
    });
    this.#hydrationInFlight = operation;
    return operation;
  }

  async #hydrateRuntimeOnce(client: AgencClient): Promise<boolean> {
    try {
      await this.#loadProviderConfig();
      await this.providerStatus();
      if (this.#client !== client) throw new Error("Core reconnected during setup");
      this.#markRuntimeInventory({ providers: true });

      if (!(await this.refresh())) {
        throw new Error("Core session inventory is unavailable");
      }
      if (this.#client !== client) throw new Error("Core reconnected during setup");
      this.#markRuntimeInventory({ sessions: true });

      // What is installed, read from this computer: setup and every start
      // fetch no plugin catalog, logo or update (product decision, 2026-11-22).
      const plugins = await this.pluginStatus();
      if (this.#client !== client) throw new Error("Core reconnected during setup");
      const pluginFailure = plugins.errors.find((message) =>
        /Installed plugins unavailable/i.test(message),
      );
      const skillFailure = plugins.errors.find((message) =>
        /Skill inventory requires/i.test(message),
      );
      if (pluginFailure !== undefined) throw new Error(pluginFailure);
      this.#markRuntimeInventory({ plugins: true });
      if (skillFailure !== undefined) throw new Error(skillFailure);
      this.#markRuntimeInventory({ skills: true });

      const inventory = this.#runtimeReadiness.inventory;
      if (!runtimeInventoryIsReady(inventory)) {
        throw new Error("Local runtime inventory hydration is incomplete");
      }
      this.#setRuntimeReadiness({ phase: "ready", detail: null, inventory });
      return true;
    } catch (error) {
      if (this.#client === client) {
        this.#markRuntimeInventory(
          {},
          error instanceof Error ? error.message : String(error),
        );
      }
      return false;
    }
  }

  /**
   * Session/agent listing refresh. Deliberately restricted to priority-lane
   * RPCs (session.list, agent.list): those answer even while a model turn
   * is streaming. Normal-FIFO requests like agent.create wait behind the
   * entire turn, so polling one every tick stacked blocked calls until the
   * daemon's in-flight cap rejected the whole connection.
   */
  async refresh(): Promise<boolean> {
    const client = this.#client;
    if (client === null || this.#refreshing) return false;
    this.#refreshing = true;
    const t0 = Date.now();
    console.error("[daemon-bridge] refresh begin");
    try {
      // The daemon's multi-project thread store pages with a bounded cursor
      // that walks ONE project directory at a time, so a single page only
      // ever surfaces the first project's history (days-old sessions while
      // this week's live in later projects). Drain the cursor; the renderer
      // orders by activity anyway. The page cap is a runaway guard.
      const listAllSessions = async (): Promise<
        Awaited<ReturnType<typeof client.request<typeof DAEMON_METHOD.sessionList>>>["sessions"]
      > => {
        const sessions: Awaited<
          ReturnType<typeof client.request<typeof DAEMON_METHOD.sessionList>>
        >["sessions"][number][] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 30; page += 1) {
          const result = await client.request(DAEMON_METHOD.sessionList, {
            limit: 100,
            ...(cursor !== undefined ? { cursor } : {}),
          });
          sessions.push(...result.sessions);
          if (typeof result.nextCursor !== "string") break;
          cursor = result.nextCursor;
        }
        return sessions;
      };
      const [listedSessions, agentList] = await Promise.all([
        listAllSessions(),
        client.listAgents({}),
      ]);
      // A paid job an earning agent runs is the wallet's work, not a chat of
      // the person's: it stays in Core's store and out of the sidebar.
      const userDataPath = app.getPath?.("userData");
      const listed = typeof userDataPath === "string"
        ? listedSessions.filter(
            (session) => typeof session.cwd !== "string" || !isMarketJobRoom(session.cwd, userDataPath),
          )
        : listedSessions;
      // A Goal run's own sessions are Core's machinery, not chats: they stay
      // in the store, marked, and the sidebar leaves them out.
      const goalRunSessions = await this.#goalRunSessionIds(listed);
      if (this.#client !== client) return false;
      // A new chat's session made ahead is not a chat until its first message. Asked after the wait above, and
      // nothing is awaited from here to the push: Core may name that session, or it may be retired, while the wait
      // reads files, and the rows written here must not bring it back.
      const allSessions = listed.filter(
        (session) => !this.#preparedSession.hides(session.sessionId) && !this.#preparedSession.hides(session.agentId),
      );
      console.error(
        `[daemon-bridge] refresh listed sessions=${allSessions.length} agents=${agentList.agents.length} in ${Date.now() - t0}ms`,
      );
      for (const session of allSessions) {
        // Remember every live-id → thread-id pairing while both are still
        // visible; the daemon drops the live id from the listing the
        // moment the session's agent ends.
        if (
          typeof session.agentId === "string" &&
          session.agentId.length > 0 &&
          session.agentId !== session.sessionId &&
          !session.agentId.startsWith("agent_")
        ) {
          this.#threadIdBySessionId.set(session.sessionId, session.agentId);
        }
      }
      // Rows are keyed by the conversation's durable id, so a restart does
      // not mint a new identity for the same conversation. Closed rows stay:
      // the daemon cold-resumes any session with a rollout, so hiding them
      // both lost the session from the sidebar and made its absence look
      // like a death to the renderer's dead-session watch.
      const liveIds = new Set(
        allSessions
          .filter((session) => session.status !== "closed")
          .map((session) => session.sessionId),
      );
      const byDurableId = new Map<string, (typeof allSessions)[number]>();
      // Core before agenc-core #3609 could split a chat's record across two
      // project databases; the second one's rows list the chat again, newer
      // and with no folder, and a reopen then had no workspace to resume in.
      // With the chat look the kept row keeps a folder another row names.
      const keepListedFolder = process.env.AGENC_DESKTOP_TIMELINE === "1";
      for (const session of allSessions) {
        const durableId = this.#originalByLiveId.get(session.sessionId) ?? durableSessionId(session);
        const existing = byDurableId.get(durableId);
        if (existing === undefined) {
          byDurableId.set(durableId, session);
          continue;
        }
        // Two rows for one conversation: the live registry row carries the
        // real status and model metadata, so it wins; otherwise the most
        // recently active one does.
        const existingLive = liveIds.has(existing.sessionId);
        const candidateLive = liveIds.has(session.sessionId);
        const existingAt = existing.lastActiveAt ?? existing.createdAt ?? "";
        const candidateAt = session.lastActiveAt ?? session.createdAt ?? "";
        const candidateWins = candidateLive !== existingLive ? candidateLive : candidateAt > existingAt;
        const [kept, other] = candidateWins ? [session, existing] : [existing, session];
        byDurableId.set(durableId, keepListedFolder && !hasListedFolder(kept) && hasListedFolder(other)
          ? { ...kept, cwd: other.cwd }
          : kept);
      }
      this.#sessionsCache = [...byDurableId.values()]
        .map((session) => {
          const originalId = this.#originalByLiveId.get(session.sessionId) ?? durableSessionId(session);
          if (originalId !== session.sessionId) {
            // RPCs still travel on the id the daemon answers to.
            this.#liveIdByOriginal.set(originalId, session.sessionId);
            this.#originalByLiveId.set(session.sessionId, originalId);
          }
          // The daemon records each session's model: recovered threads
          // carry it in metadata (model/modelProvider), live ones carry
          // whatever creation attached. Surface it so every session
          // keeps its own model instead of inheriting the global pick.
          const metadata =
            typeof session.metadata === "object" && session.metadata !== null
              ? (session.metadata as Record<string, unknown>)
              : undefined;
          const model =
            typeof metadata?.model === "string" ? metadata.model : undefined;
          const title = typeof session.title === "string" ? session.title : metadata?.title;
          const provider =
            typeof metadata?.modelProvider === "string"
              ? metadata.modelProvider
              : typeof metadata?.provider === "string"
                ? metadata.provider
                : undefined;
          if (typeof metadata?.lightMode === "boolean") {
            this.#sessionLightModes.set(originalId, metadata.lightMode);
          }
          const reasoningEffort = this.#sessionEfforts.get(originalId) ?? coreSessionEffort(session)
            ?? coreSessionEffort(agentList.agents.find(agent => agent.agentId === session.agentId));
          return {
            sessionId: originalId,
            ...(process.env.AGENC_DESKTOP_TIMELINE === "1" && typeof title === "string"
              ? { title: title.slice(0, 2000) } : {}),
            ...(goalRunSessions.has(session.sessionId) ? { goalRunSession: true as const } : {}),
            ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
            ...(this.#sessionVerbosities.has(originalId)
              ? { modelVerbosity: this.#sessionVerbosities.get(originalId) ?? null } : {}),
            ...(typeof metadata?.parentThreadId === "string" && metadata.parentThreadId.length > 0
              ? { parentThreadId: metadata.parentThreadId } : {}),
            ...(this.#sessionPermissionModes.has(originalId)
              ? { permissionMode: this.#sessionPermissionModes.get(originalId)! } : {}),
            agentId: this.#resumedAgentIds.get(originalId) ?? session.agentId,
            cwd: session.cwd,
            status: session.status,
            createdAt: session.createdAt,
            lastActiveAt: session.lastActiveAt,
            ...(model !== undefined ? { model } : {}),
            ...(provider !== undefined ? { provider } : {}),
            ...(typeof metadata?.lightMode === "boolean"
              ? { lightMode: metadata.lightMode }
              : this.#sessionLightModes.has(originalId)
                ? { lightMode: this.#sessionLightModes.get(originalId)! } : {}),
          };
        });
      for (const [sessionId, routineSession] of this.#routineViewSessions) {
        if (!this.#sessionsCache.some(value => value.sessionId === sessionId)) this.#sessionsCache = [...this.#sessionsCache, routineSession];
        else this.#sessionsCache = this.#sessionsCache.map(value => value.sessionId === sessionId ? { ...value, ...routineSession } : value);
      }
      this.#sessionCacheGeneration = this.#turnClientGeneration;
      this.#push({
        kind: "sessions-updated",
        sessions: this.#sessionsCache,
      });
      this.#agentsCache = agentList.agents.filter((agent) => !this.#preparedSession.hides(agent.agentId)).map((agent) => ({
        agentId: agent.agentId,
        objective: agent.objective,
        status: agent.status,
        createdAt: agent.createdAt,
        lastActiveAt: agent.lastActiveAt,
        cwd: agent.cwd,
      }));
      this.#push({ kind: "agents-updated", agents: this.#agentsCache });
      this.#push({
        kind: "providers-updated",
        providers: this.#providers,
        defaultProvider: this.#defaultProvider,
        defaultModel: this.#defaultModel,
      });
      return true;
    } catch (error) {
      // Transient listing failures surface through the health poll — but
      // a PERSISTENT one starves the whole snapshot, so say what broke.
      console.error(
        "[daemon-bridge] listing refresh failed:",
        error instanceof Error ? error.message : String(error),
      );
      return false;
    } finally {
      this.#refreshing = false;
    }
  }

  /** Best-effort read of the daemon's config.toml provider table. */
  async #loadProviderConfig(): Promise<void> {
    try {
      const configPath = join(resolveAgencHome(process.env), "config.toml");
      const text = await readFile(configPath, "utf8");
      const parsed = parseProviderToml(text);
      this.#providers = parsed.providers.filter((provider) => !isRetiredProvider(provider.name));
      this.#defaultProvider = parsed.defaultProvider;
      this.#defaultModel = parsed.defaultModel;
    } catch {
      this.#providers = [];
      this.#defaultProvider = null;
      this.#defaultModel = null;
    }
  }

  async #runAgencCli(
    args: readonly string[],
    options: {
      readonly stdin?: string;
      readonly timeoutMs?: number;
      readonly includeProviderKeys?: boolean;
      readonly fileBackedOutput?: boolean;
      readonly startsDaemon?: boolean;
    } = {},
  ): Promise<string> {
    return cli.runAgencCli(args, options);
  }

  /** Same runner, for main-process features outside the bridge (MCP setup). */
  runCli(args: readonly string[]): Promise<string> {
    return this.#changesCore(() => this.#runAgencCli(args));
  }

  async grokOauthLogin(
    onProgress?: (progress: GrokOauthProgress) => void,
  ): Promise<string> {
    return this.#changesCore(() => cli.grokOauthLogin(this.#cli, onProgress));
  }

  async grokOauthStatus(): Promise<boolean> {
    return this.#cliReads.read("grok-oauth-status", () => cli.grokOauthStatus());
  }

  async grokOauthLogout(): Promise<void> {
    return this.#changesCore(() => cli.grokOauthLogout(this.#cli));
  }

  async kimiModels(): Promise<readonly string[]> {
    return cli.kimiModels(this.#cli);
  }

  async openaiOauthLogin(): Promise<string> {
    return this.#changesCore(() => cli.openaiOauthLogin(this.#cli));
  }

  async openaiAuthStatus(): Promise<OpenAiAuthStatus> {
    return cli.openaiAuthStatus(this.#cli);
  }

  async openaiOauthStatus(): Promise<boolean> {
    return cli.openaiOauthStatus(this.#cli);
  }

  async openaiModels(): Promise<OpenAiModels> {
    return cli.openaiModels(this.#cli);
  }

  async openaiOauthLogout(): Promise<void> {
    return this.#changesCore(() => cli.openaiOauthLogout(this.#cli));
  }

  async githubStatus(): Promise<{
    readonly installed: boolean;
    readonly account?: string;
    readonly detail?: string;
  }> {
    return cli.githubStatus();
  }

  async githubLogin(token: string): Promise<void> {
    return this.#changesCore(() => cli.githubLogin(token));
  }

  /**
   * Full daemon restart via the CLI (picks up newly injected env keys),
   * then reconnect.
   */
  async restartDaemon(): Promise<void> {
    // The app's own Core stays the app's own when the app restarts it: the
    // new instance goes down with the window, as the first one would have.
    // Without this the reconnect met an instance it did not spawn and left
    // Core running after quit. One the app only connected to stays its
    // launcher's.
    const owned = this.#ownsDaemon;
    this.#cliReads.invalidate();
    await this.#disconnect("daemon restarting");
    await this.#runAgencCli(["daemon", "restart"], {
      includeProviderKeys: true,
      startsDaemon: true,
    });
    if (owned) this.#spawnedInstanceId = readDaemonInstanceId(resolveAgencHome(agencSpawnEnv()));
    await this.#tryConnect();
  }

  async configGet(key: string): Promise<string> {
    return this.#cliReads.read(`config get ${key}`, () => cli.configGet(key));
  }

  async configSet(key: string, value: string): Promise<void> {
    return this.#changesCore(() => cli.configSet(key, value), CONFIG_READS);
  }

  async configUnset(key: string): Promise<void> {
    return this.#changesCore(() => cli.configUnset(key), CONFIG_READS);
  }

  async setDefaultModel(provider: string, model: string): Promise<void> {
    // The window saves its default pair on every launch. When config.toml
    // already names exactly that pair, writing it again starts two Core
    // processes and changes nothing. An empty model is left to Core, which
    // resolves the provider's own default.
    if (model.trim().length > 0 && await this.#configDefaultPairIs(provider.trim(), model.trim())) return;
    return this.#changesCore(() => cli.setDefaultModel(provider, model), CONFIG_READS);
  }

  /** Whether the home's config.toml already names this provider and model as its default. */
  async #configDefaultPairIs(provider: string, model: string): Promise<boolean> {
    try {
      const text = await readFile(join(resolveAgencHome(process.env), "config.toml"), "utf8");
      const parsed = parseProviderToml(text);
      return parsed.defaultProvider === provider && parsed.defaultModel === model;
    } catch {
      return false;
    }
  }

  async mcpAdd(
    name: string,
    target: string,
    transport: "http" | "sse" | "stdio",
  ): Promise<void> {
    return this.#changesCore(() => cli.mcpAdd(name, target, transport));
  }

  async mcpRemove(name: string): Promise<void> {
    return this.#changesCore(() => cli.mcpRemove(name));
  }

  async providerStatus(): Promise<readonly ProviderStatusEntry[]> {
    return this.#cliReads.read("providers", () => cli.providerStatus());
  }

  /**
   * Read-only Core CLI answers shared by hydration, the settings prefetch and
   * the window: concurrent asks share one Core process, and an answer is
   * reused for CLI_READ_TTL_MS. See daemon/cliReadCache.ts.
   */
  readonly #cliReads = new CliReadCache({ ttlMs: CLI_READ_TTL_MS });

  /** Keys, sign-ins or other state outside this bridge changed: read Core again. */
  invalidateCliReads(): void {
    this.#cliReads.invalidate();
  }

  /**
   * A change made through Core: kept answers are dropped before and after it,
   * all of them unless the change can only move the ones `prefixes` name.
   */
  async #changesCore<T>(change: () => Promise<T>, prefixes?: readonly string[]): Promise<T> {
    this.#cliReads.invalidate(prefixes);
    try {
      return await change();
    } finally {
      this.#cliReads.invalidate(prefixes);
    }
  }

  providerAuthState(provider: SelectableAuthProvider): Promise<ProviderAuthState> {
    return getProviderAuthState(provider);
  }

  async setProviderAuthMode(provider: SelectableAuthProvider, mode: ProviderAuthPreference): Promise<ProviderAuthState> {
    const state = await this.#changesCore(() => setProviderAuthPreference(provider, mode));
    if (provider === "openai") cli.invalidateOpenAiCredentialFlights(this.#cli);
    // Existing agents retain their immutable env and active turn. Only future
    // create/cold-resume reads the new preference; never setModel or reconnect.
    return state;
  }

  /** With `catalog`, for the Plugins page only: see plugins.PluginStatusOptions. */
  async pluginStatus(options: plugins.PluginStatusOptions = {}): Promise<PluginStatusInfo> {
    // The Plugins page reads the catalog, which refreshes what Core knows:
    // it always asks Core, and later reads ask again after it.
    if (options.catalog === true) return this.#changesCore(() => plugins.pluginStatus(this.#plugins, options));
    return this.#cliReads.read("plugins", () => plugins.pluginStatus(this.#plugins, options));
  }

  #pluginSettingsClient(): AgencClient {
    const client = this.#requireClient();
    if (!pluginSettingsCapability(client.serverCapabilities)) throw new Error("Plugin settings are unavailable in this AgenC Core.");
    return client;
  }

  async pluginSettingsGet(pluginId: string): Promise<PluginSettingsResult> {
    return this.#pluginSettingsClient().request(DAEMON_METHOD.pluginSettingsGet, { pluginId });
  }

  async pluginSettingsSet(pluginId: string, values: PluginSettingsSetParams["values"]): Promise<PluginSettingsResult> {
    return this.#pluginSettingsClient().request(DAEMON_METHOD.pluginSettingsSet, { pluginId, values });
  }

  async pluginSettingsReset(pluginId: string): Promise<PluginSettingsResult> {
    return this.#pluginSettingsClient().request(DAEMON_METHOD.pluginSettingsReset, { pluginId });
  }

  /** Fields the plugin and skill flows in ./daemon/plugins.ts read and write. */
  readonly #plugins = plugins.createPluginBridgeFields(cli.runAgencCli, () => this.#client?.serverCapabilities);

  async skillMarkdown(path: string): Promise<string> {
    return plugins.skillMarkdown(this.#plugins, path);
  }

  skillMarkdownPath(path: string): string {
    return plugins.skillMarkdownPath(this.#plugins, path);
  }

  async skillTrash(path: string): Promise<void> {
    return this.#changesCore(() => plugins.skillTrash(this.#plugins, path));
  }

  async pluginInstall(pluginId: string): Promise<void> {
    return this.#changesCore(() => plugins.pluginInstall(this.#plugins, pluginId));
  }

  async pluginUninstall(
    pluginId: string,
    installScope?: PluginInstallScope,
  ): Promise<void> {
    return this.#changesCore(() => plugins.pluginUninstall(this.#plugins, pluginId, installScope));
  }

  async pluginUpdate(
    pluginId: string,
    installScope?: PluginInstallScope,
  ): Promise<void> {
    return this.#changesCore(() => plugins.pluginUpdate(this.#plugins, pluginId, installScope));
  }

  async pluginSetEnabled(pluginId: string, enabled: boolean): Promise<void> {
    return this.#changesCore(() => plugins.pluginSetEnabled(this.#plugins, pluginId, enabled));
  }

  async pluginMarketplaceRemove(name: string): Promise<void> {
    return this.#changesCore(() => plugins.pluginMarketplaceRemove(this.#plugins, name));
  }

  async pluginMarketplaceUpgrade(name?: string): Promise<void> {
    return this.#changesCore(() => plugins.pluginMarketplaceUpgrade(this.#plugins, name));
  }

  async pluginMcpSetEnabled(name: string, enabled: boolean): Promise<void> {
    return this.#changesCore(() => plugins.pluginMcpSetEnabled(this.#plugins, name, enabled));
  }

  async pluginMcpSave(request: SavePluginMcpServerRequest): Promise<void> {
    return this.#changesCore(() => plugins.pluginMcpSave(this.#plugins, request));
  }

  async pluginMcpAuthenticate(name: string): Promise<void> {
    return this.#changesCore(() => plugins.pluginMcpAuthenticate(this.#plugins, name));
  }

  async pluginMcpCancelAuthentication(name: string): Promise<void> {
    plugins.pluginMcpCancelAuthentication(this.#plugins, name);
  }

  async pluginMcpLogout(name: string): Promise<void> {
    return this.#changesCore(() => plugins.pluginMcpLogout(this.#plugins, name));
  }

  /**
   * Create an interactive session. Mirrors the SDK's `createSession`
   * (agent.create → agent.attach so `message.send` has a live agent) but
   * forwards model/provider/permissionMode, which the SDK helper drops.
   * `deferInitialTurn` keeps the agent idle until the first user message,
   * so creating a session never spends provider tokens.
   */
  /**
   * Revive a session whose agent has ended. The daemon's explicit resume
   * path (agent.create with resumeSessionId) reopens the terminal epoch;
   * it demands the canonical rollout path plus a filesystem-identity
   * proof (dev/ino/size/sha256 of the rollout, dev/ino of the cwd) that
   * it independently revalidates — all computable right here.
   */
  /** The id the daemon currently answers to for a renderer-known session. */
  #liveId(sessionId: string): string {
    return this.#liveIdByOriginal.get(sessionId) ?? sessionId;
  }

  #runtimeRevivalCount(sessionId: string): number {
    return this.#runtimeRevivals.get(sessionId) ?? 0;
  }

  #recordRevival(sessionId: string): void {
    this.#runtimeRevivals.set(sessionId, this.#runtimeRevivalCount(sessionId) + 1);
  }

  /** The session's runtime answers now: a permission read needs it live, and changes nothing. */
  async #runtimeIsLive(client: AgencClient, sessionId: string): Promise<boolean> {
    try {
      await client.request("permission.list", { sessionId });
      return true;
    } catch {
      return false;
    }
  }

  /** A lost create reply supplies no agent identity; only Core's new listing can. */
  async #listedRevivedIdentity(
    client: AgencClient, sessionId: string,
  ): Promise<{ agentId: string; sessionId: string }> {
    const retry = () => new Error(`Session ${sessionId} could not verify its agent after a resume attempt. Retry opening the conversation.`);
    const cwd = this.#sessionsCache.find(row => row.sessionId === sessionId)?.cwd;
    if (cwd === undefined || cwd.length === 0) throw retry();
    // A child session may name its parent as agentId. Its own sessionId is
    // the only acceptable identity; a durable top-level conversation may
    // instead appear under a new live session_ id with its own agentId.
    const ownsConversation = (row: { sessionId: string; agentId?: string; metadata?: unknown }): boolean => {
      if (row.sessionId === sessionId) return true;
      if (sessionId.startsWith("session_") || !row.sessionId.startsWith("session_")) return false;
      const metadata = typeof row.metadata === "object" && row.metadata !== null
        ? row.metadata as Record<string, unknown> : undefined;
      return row.agentId === sessionId && metadata?.parentThreadId === undefined;
    };
    const matches: { agentId: string; sessionId: string }[] = [];
    const liveRows: { agentId: string; sessionId: string }[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let complete = false;
    for (let page = 0; page < 30; page += 1) {
      const listed = await client.request(DAEMON_METHOD.sessionList, {
        limit: 100, ...(cursor !== undefined ? { cursor } : {}),
      });
      for (const row of listed.sessions) {
        if (row.status === "closed" || typeof row.agentId !== "string" || row.agentId.length === 0) continue;
        liveRows.push({ agentId: row.agentId, sessionId: row.sessionId });
        if (row.agentId === "agent_default") continue;
        if (row.cwd === cwd && ownsConversation(row)) {
          matches.push({ agentId: row.agentId, sessionId: row.sessionId });
        }
      }
      if (typeof listed.nextCursor !== "string") { complete = true; break; }
      if (cursors.has(listed.nextCursor)) break;
      cursors.add(listed.nextCursor);
      cursor = listed.nextCursor;
    }
    // More than one live registration is ambiguous. Do not quietly adopt an
    // old agent just because it happened to be present in the old cache.
    const matchingSessionIds = new Set(matches.map(row => row.sessionId));
    const identities = [...new Map(liveRows
      .filter(row => matchingSessionIds.has(row.sessionId))
      .map(row => [`${row.sessionId}\0${row.agentId}`, row])).values()];
    if (identities.length > 1 && !this.#loggedAmbiguousResumeIdentities.has(sessionId)) {
      this.#loggedAmbiguousResumeIdentities.add(sessionId);
      console.error(`[daemon-bridge] ambiguous live agents for session ${sessionId} in ${cwd}`);
    }
    if (!complete || identities.length !== 1) {
      throw retry();
    }
    return identities[0]!;
  }

  async #verifyListedAttachment(
    client: AgencClient, sessionId: string, identity: { agentId: string; sessionId: string },
  ): Promise<void> {
    const retry = () => new Error(`Session ${sessionId} could not verify its agent after a resume attempt. Retry opening the conversation.`);
    let attach: Awaited<ReturnType<AgencClient["attachAgent"]>>["attach"];
    try {
      ({ attach } = await client.attachAgent(identity.agentId));
    } catch (error) {
      // A daemon restart restores the agent's records but not a runtime
      // whose provider key this app holds, and Core says so. That agent
      // needs this app's resume, not another look: the caller resumes it.
      if (isColdResumableSessionError(error)) throw error;
      throw retry();
    }
    if (attach.agentId !== identity.agentId || !attach.sessionIds.includes(identity.sessionId)) throw retry();
  }

  #rememberRevivedIdentity(sessionId: string, liveSessionId: string, agentId: string): void {
    this.#unansweredResumeCreates.delete(sessionId);
    this.#loggedAmbiguousResumeIdentities.delete(sessionId);
    this.#resumedAgentIds.set(sessionId, agentId);
    this.#threadIdBySessionId.set(sessionId, agentId);
    this.#threadIdBySessionId.set(liveSessionId, agentId);
    this.#sessionsCache = this.#sessionsCache.map(row => row.sessionId === sessionId
      ? { ...row, agentId, status: "idle" } : row);
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
    const superseded = this.#liveIdByOriginal.get(sessionId);
    if (superseded !== liveSessionId) this.#invalidateSessionPermission(sessionId);
    if (superseded !== undefined && superseded !== liveSessionId) {
      this.#originalByLiveId.delete(superseded);
    }
    if (liveSessionId !== sessionId) {
      this.#liveIdByOriginal.set(sessionId, liveSessionId);
      this.#originalByLiveId.set(liveSessionId, sessionId);
    } else {
      this.#liveIdByOriginal.delete(sessionId);
    }
    const turnClient = this.#turnClients.get(sessionId);
    if (turnClient !== undefined) this.#observeTurnEvents(sessionId, turnClient);
    // Keep the in-flight setup so concurrent callers share its one resume.
    this.#sessions.delete(sessionId);
  }

  /**
   * Revive a session's runtime for a caller that found it missing after it
   * saw `seenRevivals` revivals. Every cold resume goes through here: a
   * revival already under way is waited for instead of racing it with a
   * second agent.create (its rollout reads leave room for one), and one that
   * finished since the caller looked is enough. Callers prove the runtime
   * live again afterwards. A revival that failed may still have brought the
   * runtime back, so a waiter looks, then checks again before creating its
   * own. Revivals belong to one daemon connection: a reconnect ends every
   * wait on them, looks included.
   */
  async #reviveRuntime(
    client: AgencClient,
    sessionId: string,
    seenRevivals: number,
  ): Promise<void> {
    const generation = this.#turnClientGeneration;
    const connection = this.#connectionClosed.signal;
    const current = (): void => {
      if (generation !== this.#turnClientGeneration || connection.aborted) {
        throw new Error("Session resume superseded by a daemon reconnect");
      }
    };
    let lookBeforeCreating = this.#unansweredResumeCreates.has(sessionId);
    for (;;) {
      current();
      const running = this.#runtimeRevivalsInFlight.get(sessionId);
      if (running !== undefined) {
        lookBeforeCreating = await unlessAborted(running.then(() => false, () => true), connection);
        continue;
      }
      if (this.#runtimeRevivalCount(sessionId) !== seenRevivals) return;
      if (lookBeforeCreating) {
        // The shared revival failed but may have brought the runtime back.
        // Look, then start over: while this caller looked, the connection may
        // have gone, or another caller may have claimed or finished a revival.
        lookBeforeCreating = false;
        const listed = await unlessAborted(
          this.#listedRevivedIdentity(client, sessionId)
            .catch(() => null), connection,
        );
        if (listed !== null && await unlessAborted(this.#runtimeIsLive(client, listed.sessionId), connection)) {
          await unlessAborted(this.#verifyListedAttachment(client, sessionId, listed), connection);
          current();
          this.#rememberRevivedIdentity(sessionId, listed.sessionId, listed.agentId);
          this.#recordRevival(sessionId);
          return;
        }
        continue;
      }
      // Claimed with nothing awaited since the checks above.
      const revival = this.#coldResumeSession(client, sessionId, current);
      // Settled below, or left behind by a reconnect; never unhandled.
      revival.catch(() => undefined);
      this.#runtimeRevivalsInFlight.set(sessionId, revival);
      try {
        await unlessAborted(revival, connection);
        return;
      } finally {
        if (this.#runtimeRevivalsInFlight.get(sessionId) === revival) {
          this.#runtimeRevivalsInFlight.delete(sessionId);
        }
      }
    }
  }

  async #coldResumeSession(
    client: AgencClient,
    sessionId: string,
    assertCurrent?: () => void,
  ): Promise<void> {
    const generation = this.#turnClientGeneration;
    // Cold resume inherits Core's saved options. Reject a known Light session
    // on an older runtime instead of recreating it with a different profile.
    const savedSession = this.#sessionsCache.find(session => session.sessionId === sessionId);
    lightModeRuntimeOptions(savedSession?.lightMode ?? this.#sessionLightModes.get(sessionId), client.serverProtocolVersion);
    const home = resolveAgencHome(process.env);
    const projectsRoot = join(home, "projects");
    // The live registry id (session_<uuid>) and the durable thread id
    // (conv-<id>, exposed as the session's agentId) diverged with the v2
    // daemon; the on-disk sessions/ directory is keyed by the thread id.
    // Older sessions used one shared id, so the requested id stays as a
    // fallback candidate.
    const cachedThreadId = this.#sessionsCache.find(
      (session) => session.sessionId === sessionId,
    )?.agentId;
    const candidates = [
      ...new Set(
        [
          cachedThreadId,
          this.#threadIdBySessionId.get(sessionId),
          this.#liveIdByOriginal.get(sessionId),
          sessionId,
        ].filter(
          (value): value is string =>
            typeof value === "string" &&
            value.length > 0 &&
            !value.startsWith("agent_"),
        ),
      ),
    ];
    const { rolloutPath, resumeId } = await findRollout(projectsRoot, candidates);
    if (rolloutPath === undefined || resumeId === undefined) {
      throw new Error(
        `session ${sessionId} has no canonical rollout to resume from`,
      );
    }
    // The listing may already have re-keyed this session, so accept the
    // workspace under any identity it is known by — including the rollout
    // directory's own id, which is the one the daemon still lists.
    const knownIds = new Set([sessionId, resumeId, ...candidates]);
    const cwd = this.#sessionsCache.find(
      (session) =>
        knownIds.has(session.sessionId) ||
        (typeof session.agentId === "string" && knownIds.has(session.agentId)),
    )?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      throw new Error(`session ${sessionId} has no recorded workspace`);
    }
    const workflowIds = [...new Set([...this.#gitWorkflowIds(sessionId), resumeId])];
    const workflow = await this.#restoreGitWorkflow(workflowIds, cwd);
    const proof = await resumeSourceProof(rolloutPath, cwd);
    const storedKeyNames = listProviderKeys();
    const storedKeys = decryptProviderKeys();
    const envOverrides: Record<string, string> = {
      ...(!supportsCredentialEnvironment(client.negotiatedProtocolVersion) ? { PATH: searchPath(spawnPathEnv()) } : {}),
      ...providerEnvOverrides(process.env, storedKeys, storedKeyNames),
      ...providerAuthEnvOverrides(),
      ...compactionEnvOverrides(process.env),
      ...tokenEfficiencyEnvOverrides(process.env),
      AGENC_AGENT_SDK_CLIENT_APP: DESKTOP_RICH_RENDERER_CLIENT,
    };
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    // A reconnect may land while the canonical rollout is read. Once create
    // is dispatched its resumed conversation is retained, but no late resume
    // may create a runtime afterward.
    const connectionGone = (): boolean => generation !== this.#turnClientGeneration;
    if (connectionGone()) throw new Error("Session resume superseded by a daemon reconnect");
    assertCurrent?.();
    let created: JsonObject;
    try {
      created = await dynamicRequest(DAEMON_METHOD.agentCreate, {
        cwd,
        resumeSessionId: resumeId,
        resumeRolloutPath: rolloutPath,
        resumeSourceProof: proof,
        ...(Object.keys(envOverrides).length > 0 ? { envOverrides } : {}),
        runtimeOptions: {
          simpleMode: false,
          dangerouslyBypassApprovalsAndSandbox: false,
          stdinDataMode: false,
          remoteMode: false,
          pluginStorageRoot: join(home, "plugins"),
          allowUntrustedHooks: false,
        },
      });
    } catch (error) {
      // A lost answer may still have revived the runtime. Its agent identity
      // cannot come from the old cache: ask Core for the new registration.
      if (connectionGone()) throw error;
      // The chat look: Core answered that this chat cannot be opened, ever
      // (its saved compaction summary is damaged, agenc-core #3613). Nothing
      // was revived, so there is nothing to look for, and the chat shows
      // Core's own sentence instead of a retry that cannot work.
      if (process.env.AGENC_DESKTOP_TIMELINE === "1" && daemonRpcErrorCode(error) === COMPACTION_RECORD_DAMAGED) {
        const sentence = error instanceof Error ? error.message.trim() : "";
        console.error(`[daemon-bridge] Core refused to reopen session ${sessionId}: ${COMPACTION_RECORD_DAMAGED}`);
        throw new ChatClosedByCore(sentence.length > 0 && !/[\r\n]/.test(sentence) ? sentence
          : "This chat cannot be opened because the summary saved when it was compacted is damaged.");
      }
      // Core validated the rollout and said no ("agent.create resume ..."),
      // as opposed to a reply that was lost on the way.
      const refusedByCore = error instanceof Error && /^agent\.create resume /.test(error.message);
      this.#unansweredResumeCreates.add(sessionId);
      try {
        const listed = await this.#listedRevivedIdentity(client, sessionId);
        if (connectionGone()) throw new Error("Session resume superseded by a daemon reconnect");
        if (!(await this.#runtimeIsLive(client, listed.sessionId)) || connectionGone()) throw error;
        await this.#verifyListedAttachment(client, sessionId, listed);
        if (connectionGone()) throw new Error("Session resume superseded by a daemon reconnect");
        created = listed;
      } catch (unrevived) {
        // Nothing revived it either: Core refused to reopen the chat (see transcript()).
        if (refusedByCore && !connectionGone()) this.#reopenRefused.add(sessionId);
        throw unrevived;
      }
      console.error(`[daemon-bridge] session ${sessionId} revived without a create reply; adopted ${created.agentId} from a fresh session list`);
    }
    // An answer that outlived its connection changes nothing on the next one.
    if (connectionGone()) throw new Error("Session resume superseded by a daemon reconnect");
    const agentId = typeof created.agentId === "string" ? created.agentId : "";
    if (agentId.length === 0 || agentId === "agent_default") {
      throw new Error(`Session ${sessionId} resumed, but Core did not provide a usable agent identity. Retry opening the conversation.`);
    }
    // The resumed registration is the id the daemon answers to from now
    // on; remember it so sends, transcripts and the event subscription
    // reach the revived session while the renderer keeps its own handle.
    const liveSessionId =
      typeof created.sessionId === "string" && created.sessionId.length > 0
        ? created.sessionId
        : resumeId;
    this.#rememberRevivedIdentity(sessionId, liveSessionId, agentId);
    this.#recordRevival(sessionId);
    if (workflow) {
      if (connectionGone()) throw new Error("Session resume superseded by a daemon reconnect");
      try {
        await this.#recordGitWorkflow(workflow, [
          ...workflowIds, liveSessionId,
          ...(typeof created.agentId === "string" ? [created.agentId] : []),
        ]);
      } catch (error) {
        throw new Error(
          `Session ${sessionId} resumed in ${cwd}, but its Git workflow aliases could not be saved. The session and workspace were preserved; no message was sent. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    console.error(
      `[daemon-bridge] cold-resumed session ${sessionId} as ${resumeId} ` +
        `from ${rolloutPath} → ${JSON.stringify({
          agentId: created.agentId,
          sessionId: created.sessionId,
        })}`,
    );
  }

  async createSession(options: CreateSessionOptions): Promise<SessionInfo> {
    const info = await this.#createSession(options);
    // The name from Settings > Profile goes with this chat's first message.
    const note = personNameNote(options.personName);
    if (note !== null) this.#personNotes.set(info.sessionId, note);
    return info;
  }

  async #createSession(options: CreateSessionOptions): Promise<SessionInfo> {
    assertCorePermission(options.permissionMode, process.platform);
    const client = this.#requireClient();
    const lightOptions = this.#newSessionLightOptions(client, options);
    const continuationId = options.continueGitSessionId;
    if (continuationId !== undefined && (
      typeof continuationId !== "string" || continuationId.length === 0 ||
      continuationId.length > 256 || /[\x00-\x20\x7f]/.test(continuationId)
    )) throw new Error("Invalid Git continuation session ID");
    // Preparation may allocate an isolated worktree. Never fall back to the
    // source checkout if it fails, and preserve that directory on later errors.
    // Automatic recovery must continue in the old working directory, including
    // uncommitted changes, rather than allocate a fresh checkout from today's
    // defaults. Legacy sessions with no saved snapshot stay unconfigured.
    const workflow = continuationId === undefined
      // A worktree asked for when the chat starts (the git panel, behind
      // AGENC_DESKTOP_TIMELINE=1); without the switch the request is ignored.
      ? options.worktree !== undefined && process.env.AGENC_DESKTOP_TIMELINE === "1"
        ? await this.#gitWorkflow?.prepareSession(options.cwd, options.worktree)
        : await this.#gitWorkflow?.prepareSession(options.cwd)
      : await this.#restoreGitWorkflow(this.#gitWorkflowIds(continuationId), options.cwd);
    const cwd = workflow?.cwd ?? options.cwd;
    if (this.#prepareGitWorkspace) {
      // The existing explicit permission choice follows the allocated folder;
      // this callback must not select or elevate a different permission mode.
      try { await this.#prepareGitWorkspace(cwd, options.permissionMode); }
      catch (error) {
        throw new Error(`Could not prepare the selected permissions for ${cwd}. The workspace was preserved; no agent or message was started. ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Keys saved in the app after the daemon started do not exist in its
    // frozen env; hand them to each new agent so a fresh credential works
    // without a daemon restart (#newSessionRequest).
    const request = this.#newSessionRequest(client, options, cwd, lightOptions);
    // Core cannot run anything on Windows without Git Bash, and it only finds
    // out once the agent is already starting, which reaches the reader as a
    // transport error naming a shell they have never heard of.
    const missingShell = windowsShellPrerequisite();
    if (missingShell !== undefined) throw new Error(missingShell);
    // The session made while this message was typed, when it has exactly these settings.
    if (workflow === null || workflow === undefined) {
      const generation = this.#turnClientGeneration;
      const prepared = await this.#preparedSession.take(request.key, generation);
      if (prepared !== null && generation === this.#turnClientGeneration && client === this.#client) {
        return this.#publishNewSession(prepared.agent, prepared.sessionId, cwd, prepared.lightMode);
      }
      if (prepared !== null) {
        this.#preparedSession.hideRetired(preparedIds(prepared));
        this.#dropPreparedRows();
        void this.#retirePrepared(prepared);
      }
    }
    const agent = await client.spawnAgent(request.params).catch((error: unknown) => {
      if (!workflow?.isolated) throw error;
      throw new Error(
        `Could not finish session creation in ${cwd}. The isolated worktree was preserved; no message was sent. ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    let sessionId = agent.sessionId;
    try {
      for (let attempt = 0; attempt < 4 && sessionId === undefined; attempt += 1) {
        const attached = await client.attachAgent(agent.agentId);
        sessionId = attached.attach.sessionIds[0];
        if (sessionId === undefined) await delay(400);
      }
      if (sessionId === undefined) throw new Error(`daemon accepted agent ${agent.agentId} but exposed no session`);
    } catch (error) {
      if (!workflow) throw error;
      let snapshotError = "";
      try { await this.#recordGitWorkflow(workflow, [agent.agentId]); }
      catch (saveError) { snapshotError = ` Git workflow recording also failed: ${saveError instanceof Error ? saveError.message : String(saveError)}.`; }
      throw new Error(`The daemon accepted agent ${agent.agentId} in ${cwd}, but its session could not be attached. The agent and workspace were preserved; no message was sent. ${error instanceof Error ? error.message : String(error)}.${snapshotError}`);
    }
    const info = this.#publishNewSession(agent, sessionId, cwd, request.lightMode);
    const durableId = info.sessionId;
    if (workflow) {
      try {
        await this.#recordGitWorkflow(workflow, [durableId, sessionId, agent.agentId]);
      } catch (error) {
        throw new Error(
          `Session ${durableId} was created in ${cwd}, but its Git workflow could not be saved. The session and workspace were preserved; no message was sent. ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return info;
  }

  #newSessionLightOptions(client: AgencClient, options: CreateSessionOptions): { readonly lightMode?: boolean } {
    return options.origin === "settings-default"
      ? newSessionLightModeOptions(options.lightMode, client.serverProtocolVersion)
      : lightModeRuntimeOptions(options.lightMode, client.serverProtocolVersion);
  }

  /**
   * What agent.create gets for a new interactive session in `cwd`, and its key:
   * a session made ahead is used only by a send that would have made the same
   * one (same folder, model, provider, permission mode, profile, environment
   * and Core protocol).
   */
  #newSessionRequest(client: AgencClient, options: CreateSessionOptions, cwd: string,
    lightOptions: { readonly lightMode?: boolean }) {
    assertCorePermission(options.permissionMode, process.platform);
    const storedKeyNames = listProviderKeys();
    const storedKeys = decryptProviderKeys();
    // Protocol 1.21 preserves the daemon tool PATH with credential-only snapshots.
    // Older daemons need the expanded Desktop PATH in every session snapshot.
    const envOverrides: Record<string, string> = {
      ...(!supportsCredentialEnvironment(client.negotiatedProtocolVersion) ? { PATH: searchPath(spawnPathEnv()) } : {}),
      ...providerEnvOverrides(process.env, storedKeys, storedKeyNames),
      ...providerAuthEnvOverrides(),
      ...compactionEnvOverrides(process.env),
      ...tokenEfficiencyEnvOverrides(process.env),
      AGENC_AGENT_SDK_CLIENT_APP: DESKTOP_RICH_RENDERER_CLIENT,
    };
    const params = {
      objective: "Interactive session",
      cwd,
      deferInitialTurn: true,
      ...(Object.keys(envOverrides).length > 0 ? { envOverrides } : {}),
      ...(options.model !== undefined && options.model.length > 0
        ? { model: options.model }
        : {}),
      ...(options.provider !== undefined && options.provider.length > 0
        ? { provider: options.provider }
        : {}),
      // None named (a Goal's helper chat, a chat made ahead): the provider with a key, as paid jobs do.
      ...keyedAgentModel(options, envOverrides, resolveAgencHome(process.env)),
      ...(options.permissionMode !== undefined
        ? { permissionMode: options.permissionMode }
        : {}),
      // Schema-v2 daemons refuse agent.create without an explicit
      // runtime-authority block. These are the interactive-session
      // defaults the CLI resolves for a plain local run; the storage
      // root mirrors core's own `<agencHome>/plugins` default.
      runtimeOptions: {
        simpleMode: false,
        // v2 separates approvals from the filesystem sandbox. A bypass
        // session means full access in this app's model (it always
        // did); leaving the sandbox on turns every exec_command into a
        // policy error on machines without bubblewrap, because the
        // Landlock fallback cannot express the workspace policy.
        dangerouslyBypassApprovalsAndSandbox:
          options.permissionMode === "bypassPermissions",
        stdinDataMode: false,
        remoteMode: false,
        pluginStorageRoot: join(resolveAgencHome(process.env), "plugins"),
        allowUntrustedHooks: false,
        ...lightOptions,
      },
    };
    return {
      params,
      lightMode: lightOptions.lightMode === true,
      key: preparedSessionKey({ params, protocol: client.serverProtocolVersion ?? null, negotiated: client.negotiatedProtocolVersion ?? null }),
    };
  }

  /** Records a new session's identities and lists it; its id is the durable one. */
  #publishNewSession(agent: { readonly agentId: string; readonly createdAt: string; readonly objective?: string },
    sessionId: string, cwd: string, lightMode: boolean): SessionInfo {
    // Creation is the one moment both identities are known for certain:
    // the daemon stops reporting the pairing once this agent ends, and
    // the durable thread id is what the rollout on disk is filed under.
    if (agent.agentId !== sessionId) {
      this.#threadIdBySessionId.set(sessionId, agent.agentId);
    }
    // Hand the renderer the durable id from the very first prompt, so the
    // title and ordering it stores land under an id that outlives this
    // daemon process, and register the live id RPCs travel on.
    const durableId = durableSessionId({ sessionId, agentId: agent.agentId });
    if (durableId !== sessionId) {
      this.#liveIdByOriginal.set(durableId, sessionId);
      this.#originalByLiveId.set(sessionId, durableId);
    }
    // No upfront attach: the first prompt attaches on the session's own
    // turn connection, so nothing here queues behind a streaming turn.
    const info: SessionInfo = {
      sessionId: durableId,
      lightMode,
      agentId: agent.agentId,
      cwd,
      status: "active",
      createdAt: agent.createdAt,
      objective: agent.objective,
    };
    this.#sessionLightModes.set(durableId, info.lightMode!);
    this.#sessionsCache = [info, ...this.#sessionsCache.filter(session => session.sessionId !== durableId)];
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
    return info;
  }

  /**
   * The next new chat's session, made while its first message is typed. The ids it retired are kept in the app's
   * data, so the next app run on a daemon that outlived this one still leaves them out of the lists.
   */
  readonly #preparedSession = new PreparedSessionSlot<PreparedNewSession>(value => this.#retirePrepared(value),
    typeof app.getPath?.("userData") === "string"
      ? retiredSessionFile(join(app.getPath("userData"), "prepared-sessions.json"), line => console.warn(`[daemon-bridge] ${line}`)) : undefined);
  /** Sessions made ahead that no connection could retire yet. */
  readonly #preparedToRetire = new Set<string>();

  /**
   * Makes the next new chat's Core session ahead of its first message, with
   * the settings that send would use, and attaches the Desktop tools to it, so
   * neither waits after Enter. Only a plain new chat qualifies: no worktree
   * asked for, no saved Git workflow for the project (both name or allocate a
   * folder from the message), and not bypass, whose send also trusts the
   * folder. Anything else keeps making the session at send.
   */
  async prepareNewSession(options: CreateSessionOptions): Promise<void> {
    const client = this.#client;
    if (client === null || this.#status !== "connected") return;
    if (options.origin !== "settings-default" || options.continueGitSessionId !== undefined) return;
    if (options.permissionMode === "bypassPermissions") return;
    if (options.worktree !== undefined && options.worktree.ifConfigured !== true && process.env.AGENC_DESKTOP_TIMELINE === "1") return;
    if (typeof options.cwd !== "string" || options.cwd.length === 0) return;
    if (windowsShellPrerequisite() !== undefined) return;
    if (this.#gitWorkflow !== undefined) {
      const saved = this.#gitWorkflow.hasSavedWorkflow === undefined ? true
        : await this.#gitWorkflow.hasSavedWorkflow(options.cwd).catch(() => true);
      if (saved) return;
    }
    if (client !== this.#client) return;
    const generation = this.#turnClientGeneration;
    const lightOptions = this.#newSessionLightOptions(client, options);
    const request = this.#newSessionRequest(client, options, options.cwd, lightOptions);
    this.#preparedSession.prepare(request.key, generation, async (named) => {
      const agent = await client.spawnAgent(request.params);
      // Hidden from listings from Core's first answer on.
      named([agent.agentId, ...(agent.sessionId !== undefined
        ? [agent.sessionId, durableSessionId({ sessionId: agent.sessionId, agentId: agent.agentId })] : [])]);
      this.#dropPreparedRows();
      let sessionId = agent.sessionId;
      try {
        for (let attempt = 0; attempt < 4 && sessionId === undefined; attempt += 1) {
          const attached = await client.attachAgent(agent.agentId);
          sessionId = attached.attach.sessionIds[0];
          if (sessionId === undefined) await delay(400);
        }
      } catch {
        // Core made it but would not say which session it is: retired like one no send used, never left as a chat.
        const unnamed: PreparedNewSession = { agent, agentId: agent.agentId, sessionId: "", lightMode: request.lightMode };
        this.#preparedSession.hideRetired(preparedIds(unnamed));
        this.#dropPreparedRows();
        // Hidden already: a send that took it goes on with a session of its own while Core answers the stop.
        void this.#retirePrepared(unnamed);
        return null;
      }
      const durableId = sessionId === undefined ? undefined : durableSessionId({ sessionId, agentId: agent.agentId });
      named([agent.agentId, ...(sessionId !== undefined ? [sessionId] : []), ...(durableId !== undefined ? [durableId] : [])]);
      this.#dropPreparedRows();
      const prepared: PreparedNewSession = { agent, agentId: agent.agentId, sessionId: sessionId ?? "", lightMode: request.lightMode };
      if (sessionId === undefined || durableId === undefined) {
        this.#preparedSession.hideRetired(preparedIds(prepared));
        await this.#retirePrepared(prepared);
        return null;
      }
      // The first send finds the tools attached; a failure here leaves it to that send.
      if (client === this.#client && generation === this.#turnClientGeneration) {
        await this.#desktopTools.attach(durableId, sessionId, options.cwd, config =>
          client.request(DAEMON_METHOD.sessionMcpAddServer, { sessionId, config, replace: true })).catch(() => undefined);
      }
      return prepared;
    });
  }

  /**
   * A refresh that ran while a session was being made ahead listed it before Core named it: Core lists a new session
   * before agent.create answers. Once its ids are known, its rows leave the lists the window holds, at once rather
   * than at the next refresh.
   */
  #dropPreparedRows(): void {
    const sessions = this.#sessionsCache.filter(session =>
      !this.#preparedSession.hides(session.sessionId) && !this.#preparedSession.hides(session.agentId));
    if (sessions.length !== this.#sessionsCache.length) {
      this.#sessionsCache = sessions;
      this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
    }
    const agents = this.#agentsCache.filter(agent => !this.#preparedSession.hides(agent.agentId));
    if (agents.length !== this.#agentsCache.length) {
      this.#agentsCache = agents;
      this.#push({ kind: "agents-updated", agents: this.#agentsCache });
    }
  }

  /** Stops a session made ahead that no send used, and archives its untouched thread. */
  async #retirePrepared(prepared: PreparedNewSession): Promise<void> {
    const client = this.#client;
    if (client === null) { this.#preparedToRetire.add(prepared.agentId); return; }
    try {
      await client.stopAgent(prepared.agentId, UNUSED_PREWARM_STOP_REASON);
      this.#preparedToRetire.delete(prepared.agentId);
    } catch (error) {
      if (isAgentGoneError(error)) this.#preparedToRetire.delete(prepared.agentId);
      else this.#preparedToRetire.add(prepared.agentId);
    }
  }

  async #retireLeftoverPrepared(client: AgencClient): Promise<void> {
    for (const agentId of [...this.#preparedToRetire]) {
      if (client !== this.#client) return;
      await client.stopAgent(agentId, UNUSED_PREWARM_STOP_REASON).then(
        () => this.#preparedToRetire.delete(agentId),
        (error: unknown) => { if (isAgentGoneError(error)) this.#preparedToRetire.delete(agentId); });
    }
  }

  async resumeSession(sessionId: string, expectedLightMode?: boolean): Promise<void> {
    if (this.#routineReadOnlySessions.has(sessionId)) return;
    await this.#sessionFor(sessionId, undefined, false, expectedLightMode);
  }

  readonly #sessionEfforts = new Map<string, string>();
  // The live ledger reports the billed estimate. The session snapshot only
  // carries the peak budget. Match all counters before using them together.
  readonly #sessionBills = new Map<string, {
    client: AgencClient; native?: boolean;
    inputTokens: number; outputTokens: number; totalTokens: number; costUsd?: number; billedEstimateUsd?: number;
    cacheHitRate?: number;
  }>();
  readonly #effortReadVersions = new Map<string, number>();
  /** Core's per-session verbosity as last reported; `null` is inherited. */
  readonly #sessionVerbosities = new Map<string, SessionVerbosity>();
  readonly #verbosityReadVersions = new Map<string, number>();
  readonly #sessionPermissionModes = new Map<string, PermissionMode>();
  readonly #sessionLightModes = new Map<string, boolean>();
  readonly #permissionReadVersions = new Map<string, number>();
  /** The switch reply has no settings cursor, so nearby events need a Core read. */
  readonly #permissionSwitches = new Map<string, PermissionSwitch>();
  readonly #permissionOrderingSlackMs = 5_000;
  /** Ask and Edits ask before shell commands: Core's session ask rule, kept with the mode. */
  readonly #shellAsk = new ShellAskRuleSync();

  /**
   * Set the chat's shell ask rule for `mode`, or for the mode this app knows,
   * or Core's own when it knows none. A routine run is left alone: nobody may
   * be there to answer. Waits at most 5 s; a slow answer finishes on its own.
   */
  #syncShellAsk(client: AgencClient | null, sessionId: string, mode?: PermissionMode): Promise<void> {
    if (client === null) return Promise.resolve();
    const original = this.#originalByLiveId.get(sessionId) ?? sessionId;
    if (this.#routineViewSessions.has(original) || this.#routineViewSessions.has(sessionId)) return Promise.resolve();
    const liveId = this.#liveId(original);
    const known = mode ?? this.#sessionPermissionModes.get(original) ?? this.#sessionPermissionModes.get(liveId);
    const request = client.request.bind(client) as unknown as ShellAskRequest;
    const done = this.#shellAsk.sync(this.#client ?? client, request, liveId, known);
    return Promise.race([done, delay(5_000)]);
  }

  #invalidateSessionPermission(sessionId: string): void {
    this.#permissionSwitches.delete(sessionId);
    this.#permissionReadVersions.set(sessionId, (this.#permissionReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionPermissionModes.delete(sessionId);
    this.#sessionEfforts.delete(sessionId);
    this.#sessionBills.delete(sessionId);
    this.#effortReadVersions.set(sessionId, (this.#effortReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionVerbosities.delete(sessionId);
    this.#verbosityReadVersions.set(sessionId, (this.#verbosityReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionsCache = this.#sessionsCache.map(session => {
      if (session.sessionId !== sessionId) return session;
      const { permissionMode: _mode, reasoningEffort: _effort, modelVerbosity: _verbosity, ...unknownSession } = session;
      return unknownSession;
    });
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
  }

  #publishSessionPermission(sessionId: string, mode: PermissionMode): void {
    this.#permissionReadVersions.set(sessionId, (this.#permissionReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionPermissionModes.set(sessionId, mode);
    void this.#syncShellAsk(this.#client, sessionId, mode);
    // A routine run's attachment was only its first known state, and the
    // listing reapplies it on every refresh.
    const routine = this.#routineViewSessions.get(sessionId);
    if (routine !== undefined) this.#routineViewSessions.set(sessionId, { ...routine, permissionMode: mode });
    this.#sessionsCache = this.#sessionsCache.map(session => session.sessionId === sessionId
      ? { ...session, permissionMode: mode } : session);
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
  }

  #publishSessionEffort(sessionId: string, reasoningEffort: string): void {
    this.#effortReadVersions.set(sessionId, (this.#effortReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionEfforts.set(sessionId, reasoningEffort);
    this.#sessionsCache = this.#sessionsCache.map(session => session.sessionId === sessionId
      ? { ...session, reasoningEffort } : session);
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
  }

  /**
   * The level known here may no longer be Core's: a switch to a model without it drops it, and Core then runs that model's
   * own default. So the next message names the chat's level again.
   */
  #forgetSessionEffort(sessionId: string): void {
    this.#effortReadVersions.set(sessionId, (this.#effortReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionEfforts.delete(sessionId);
  }

  #publishSessionVerbosity(sessionId: string, modelVerbosity: SessionVerbosity): void {
    this.#verbosityReadVersions.set(sessionId, (this.#verbosityReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionVerbosities.set(sessionId, modelVerbosity);
    this.#sessionsCache = this.#sessionsCache.map(session => session.sessionId === sessionId
      ? { ...session, modelVerbosity } : session);
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
  }

  /** The chat look offers Compact only where Core advertised `session.compact`. */
  #compactAvailable(): boolean {
    return this.#status === "connected" && compactSupported(this.#client?.serverCapabilities);
  }

  /** Only a Core that advertises the field ever receives it. */
  #responseDetailAvailable(): boolean {
    return this.#status === "connected" && supportsModelVerbosity(this.#client?.serverCapabilities);
  }

  /**
   * The verbosity a turn must apply before its message, or undefined when
   * Core already reports that value. An older Core accepts only "inherit".
   */
  #verbosityChange(turn: ActiveTurnOperation): { readonly value: SessionVerbosity } | undefined {
    const value = turn.modelVerbosity;
    if (value === undefined) return undefined;
    if (!supportsModelVerbosity(this.#client?.serverCapabilities)) {
      if (value === null) return undefined;
      throw new Error("This AgenC Core cannot set response detail. Update AgenC Core, or choose Balanced. Your message was not sent.");
    }
    if (this.#sessionVerbosities.has(turn.sessionId) && this.#sessionVerbosities.get(turn.sessionId) === value) return undefined;
    return { value };
  }

  /** A busy send may let another client change Core's level before our retry. */
  async #readSessionVerbosityBeforeRetry(client: AgencClient, sessionId: string): Promise<SessionVerbosity> {
    const generation = this.#turnClientGeneration;
    const liveId = this.#liveId(sessionId);
    const version = this.#verbosityReadVersions.get(sessionId) ?? 0;
    const agentId = this.#resumedAgentIds.get(sessionId)
      ?? this.#sessionsCache.find(row => row.sessionId === sessionId)?.agentId
      ?? this.#threadIdBySessionId.get(liveId);
    if (agentId === undefined) throw new Error("Core could not verify response detail before retry. Your message was not sent.");
    const { attach } = await client.attachAgent(agentId);
    if (generation !== this.#turnClientGeneration || this.#liveId(sessionId) !== liveId
      || this.#turnClients.get(sessionId) !== client
      || attach.agentId !== agentId || !attach.sessionIds.includes(liveId)) {
      throw new Error("Core could not verify response detail before retry. Your message was not sent.");
    }
    // A settings event received during the read is newer than its reply.
    if (version !== (this.#verbosityReadVersions.get(sessionId) ?? 0)) {
      if (this.#sessionVerbosities.has(sessionId)) return this.#sessionVerbosities.get(sessionId)!;
      throw new Error("Core could not verify response detail before retry. Your message was not sent.");
    }
    const reported = coreSessionVerbosity(attach.runtimeSettings);
    if (reported === undefined) throw new Error("Core could not verify response detail before retry. Your message was not sent.");
    this.#publishSessionVerbosity(sessionId, reported);
    return reported;
  }

  /** agent.attach carries Core's canonical runtime settings, unlike older session.snapshot replies. */
  async #readSessionEffort(client: AgencClient, sessionId: string, agentId: string | undefined): Promise<void> {
    if (agentId === undefined) throw new Error("Session effort authority is unavailable");
    const generation = this.#turnClientGeneration;
    const liveId = this.#liveId(sessionId);
    const version = this.#effortReadVersions.get(sessionId) ?? 0;
    const verbosityVersion = this.#verbosityReadVersions.get(sessionId) ?? 0;
    const current = (): boolean => generation === this.#turnClientGeneration
      && this.#liveId(sessionId) === liveId && this.#turnClients.get(sessionId) === client;
    try {
      const { attach } = await client.attachAgent(agentId);
      if (!current()) throw new Error("Session effort read superseded");
      if (attach.agentId !== agentId || !attach.sessionIds.includes(liveId)) {
        throw new Error("Session effort attachment identity mismatch");
      }
      const effort = coreSessionEffort(attach.runtimeSettings);
      // A valid attachment without the optional field is the older-Core case.
      if (version === (this.#effortReadVersions.get(sessionId) ?? 0)) {
        if (effort !== undefined) this.#publishSessionEffort(sessionId, effort);
        else if ((attach.runtimeSettings as { reasoningEffort?: unknown } | undefined)?.reasoningEffort === null) this.#forgetSessionEffort(sessionId);
      }
      // Core's durable value, null when inherited. It outranks local metadata.
      const verbosity = coreSessionVerbosity(attach.runtimeSettings);
      if (verbosity !== undefined && verbosityVersion === (this.#verbosityReadVersions.get(sessionId) ?? 0)) {
        this.#publishSessionVerbosity(sessionId, verbosity);
      }
    } catch (error) {
      // Only a newer authority event on this same observer can supersede failure.
      if (current() && version !== (this.#effortReadVersions.get(sessionId) ?? 0)) return;
      throw error;
    }
  }

  /** Permission label and effort, read from the session's live runtime on attachment. */
  async #readSessionAuthority(client: AgencClient, sessionId: string, liveId: string): Promise<void> {
    if (this.#resumedAgentIds.get(sessionId) === undefined &&
      this.#sessionCacheGeneration !== this.#turnClientGeneration) {
      // A reconnect retains sidebar rows for continuity, but their agent IDs
      // belong to the previous daemon until a new list proves otherwise.
      const generation = this.#turnClientGeneration;
      const listed = await this.#listedRevivedIdentity(client, sessionId).catch(() => null);
      if (generation !== this.#turnClientGeneration || this.#turnClients.get(sessionId) !== client) {
        throw new Error("Session resume superseded by a daemon reconnect");
      }
      if (listed === null) {
        throw Object.assign(new Error(`AgenC daemon agent not found for ${sessionId}`),
          { data: { code: "AGENT_NOT_FOUND" } });
      }
      await this.#verifyListedAttachment(client, sessionId, listed);
      if (generation !== this.#turnClientGeneration || this.#turnClients.get(sessionId) !== client) {
        throw new Error("Session resume superseded by a daemon reconnect");
      }
      this.#rememberRevivedIdentity(sessionId, listed.sessionId, listed.agentId);
    }
    await this.#readSessionPermission(client, sessionId);
    const agentId = this.#resumedAgentIds.get(sessionId)
      ?? this.#sessionsCache.find(row => row.sessionId === sessionId)?.agentId
      ?? this.#threadIdBySessionId.get(liveId);
    if (agentId === "agent_default") {
      throw Object.assign(new Error(`AgenC daemon agent not found: ${agentId}`),
        { data: { code: "AGENT_NOT_FOUND" } });
    }
    await this.#readSessionEffort(client, sessionId, agentId);
  }

  /** Read once on attachment, on its own turn connection, never in a health poll. */
  /**
   * `fallback` decides when this read fails or is ambiguous, evaluated then:
   * a mode Core itself reported, `null` to show the mode as unknown, or
   * `undefined` to keep what is shown.
   */
  async #readSessionPermission(
    client: AgencClient,
    sessionId: string,
    fallback?: () => PermissionMode | null | undefined,
  ): Promise<void> {
    const generation = this.#turnClientGeneration;
    const liveId = this.#liveId(sessionId);
    const version = (this.#permissionReadVersions.get(sessionId) ?? 0) + 1;
    this.#permissionReadVersions.set(sessionId, version);
    let mode: PermissionMode | undefined;
    try {
      const result = await client.request("permission.list", { sessionId });
      if (generation === this.#turnClientGeneration && this.#liveId(sessionId) === liveId && this.#turnClients.get(sessionId) === client) {
        this.#reconcilePendingPermissions(client, sessionId, (result as { pendingRequests?: unknown }).pendingRequests);
      }
      const modes = result.permissions.filter(entry => entry.subject === "permission-mode" && entry.scope === "session");
      mode = modes.length === 1 ? permissionModeFromCore(modes[0].action) : undefined;
    } catch {
      // Older or unavailable daemons leave the label unknown; no local default
      // or saved preference supplies authority for an existing conversation.
    }
    if (generation !== this.#turnClientGeneration || this.#liveId(sessionId) !== liveId || this.#permissionReadVersions.get(sessionId) !== version) return;
    if (mode !== undefined) this.#publishSessionPermission(sessionId, mode);
    else this.#applyPermissionFallback(sessionId, fallback?.());
  }

  #applyPermissionFallback(sessionId: string, fallback: PermissionMode | null | undefined): void {
    if (fallback === null) this.#forgetSessionPermission(sessionId);
    else if (fallback !== undefined) this.#publishSessionPermission(sessionId, fallback);
  }

  /** Show the mode as unknown rather than guess between two reports. */
  #forgetSessionPermission(sessionId: string): void {
    this.#permissionReadVersions.set(sessionId, (this.#permissionReadVersions.get(sessionId) ?? 0) + 1);
    this.#sessionPermissionModes.delete(sessionId);
    const routine = this.#routineViewSessions.get(sessionId);
    if (routine !== undefined) {
      const { permissionMode: _mode, ...unknownRoutine } = routine;
      this.#routineViewSessions.set(sessionId, unknownRoutine);
    }
    this.#sessionsCache = this.#sessionsCache.map(session => {
      if (session.sessionId !== sessionId) return session;
      const { permissionMode: _mode, ...unknownSession } = session;
      return unknownSession;
    });
    this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
  }

  /** Per session: the run journal the effect review card reads, and how far. */
  readonly #effectReviewJournals = new Map<string, EffectReviewJournal>();
  /** Per session: the run id from the latest transcript snapshot. */
  readonly #transcriptRunIds = new Map<string, string>();

  /**
   * Pending effect reviews with their exact recorded attempt, or null when
   * this Core cannot check an attempt before settling it (protocol below
   * 1.20) or has no canonical journal for the session. The journal is read
   * incrementally: each call reads only what Core recorded since the last.
   */
  async effectReviews(sessionId: string): Promise<EffectReview[] | null> {
    return (await this.#readEffectReviews(sessionId))?.reviews() ?? null;
  }

  /**
   * The effect review read for the chat look: the pending reviews, and how
   * much of the chat's action record Core read. A record an earlier restart
   * split across two project databases is "partial" when Core reads it and
   * says so, and "split" when Core refuses it (RUN_ID_AMBIGUOUS): no read
   * can work then. A Core with agenc-core #3616 says why it refused, and the
   * card words that reason. Any other failure reaches the card, which offers
   * Refresh.
   */
  async effectReviewRecord(sessionId: string): Promise<EffectReviewRecord | null> {
    let journal: EffectReviewJournal | null;
    try {
      journal = await this.#readEffectReviews(sessionId);
    } catch (error) {
      const code = daemonRpcErrorCode(error);
      if (code === "RUN_ID_AMBIGUOUS") {
        const reason = runIdAmbiguousReason(error);
        return { reviews: [], record: "split", ...(reason !== undefined ? { reason } : {}) };
      }
      // Core closed the chat for good (agenc-core #3613): the chat says why where its history would be, and no
      // read of its actions can work, so there is no card and no Refresh.
      if (code === COMPACTION_RECORD_DAMAGED) return null;
      throw error;
    }
    return journal === null ? null : { reviews: journal.reviews(), record: journal.partial ? "partial" : "whole" };
  }

  /** The chat's journal read up to what Core recorded, or null when no card can be shown. */
  async #readEffectReviews(sessionId: string): Promise<EffectReviewJournal | null> {
    // With no daemon nothing is known about a paused action, so there is no
    // card that claims a failed read. The reconnect hydrates the chat again,
    // and the card reads again after every hydration.
    const client = this.#client;
    if (client === null) return null;
    if (!supportsExactEffectReview(client.serverProtocolVersion)) return null;
    // Reads only. transcript() resumes the chat and attaches this app to its
    // live events; in a Goal's chat those events gave the projection a
    // cursor after the goal message was written, and the message sorted last.
    const runId = this.#transcriptRunIds.get(sessionId) ??
      await this.#readTranscriptRunId(client, sessionId);
    if (runId === undefined) return null;
    for (let attempt = 0; ; attempt += 1) {
      let journal = this.#effectReviewJournals.get(sessionId);
      if (journal === undefined || journal.runId !== runId) {
        journal = new EffectReviewJournal(runId);
        this.#effectReviewJournals.set(sessionId, journal);
      }
      try {
        await journal.advance((params) => client.replayRun(params));
        return journal;
      } catch (error) {
        // Start over on the next read: Core may have rewritten or trimmed
        // the journal. A cursor past its end means it was rewritten, so
        // one fresh read from the start is tried at once.
        if (this.#effectReviewJournals.get(sessionId) === journal) {
          this.#effectReviewJournals.delete(sessionId);
        }
        if (attempt === 0 && error instanceof EffectEvidenceGapError && error.gapKind === "cursor_ahead") continue;
        throw error;
      }
    }
  }

  /**
   * The run id Core's transcript names, from a plain read that attaches
   * nothing. A failed read propagates, so the card offers Refresh instead of
   * hiding a review. Core answers for a chat with no live runtime from its
   * stored transcript.
   */
  async #readTranscriptRunId(client: AgencClient, sessionId: string): Promise<string | undefined> {
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    const result = await dynamicRequest(DAEMON_METHOD.sessionTranscriptV2, { sessionId });
    const runId = normalizeTranscriptV2(sessionId, result).runId;
    if (runId !== undefined) this.#transcriptRunIds.set(sessionId, runId);
    return runId;
  }

  /**
   * Resolve an uncertain side effect on the session's attached connection.
   * This is deliberately not `message.send`: Core must clear its durable effect gate
   * before the next prompt is admitted, using exactly the evidence the user
   * supplied, or the user's own attestation when they have no evidence file.
   */
  async resolveToolCall(
    request: ResolveToolCallRequest,
  ): Promise<Extract<ResolveToolCallResponse, { readonly ok: true }>> {
    // Core accepts a review only from a client attached to the session on
    // the same connection, which is this session's turn connection, and
    // addresses the session by the id the daemon currently answers to.
    await this.#sessionFor(request.sessionId);
    const client = await this.#turnClientFor(request.sessionId);
    const result = await client.request(
      DAEMON_METHOD.sessionResolveToolCall,
      resolveToolCallParams({
        ...request,
        sessionId: this.#liveId(request.sessionId),
      }),
    );
    return {
      ok: true,
      sessionId: result.sessionId,
      resolved: result.resolved,
      remaining: result.remaining,
    };
  }

  /**
   * Attach to a session and read its permission and effort from the live
   * runtime, reviving the runtime at most once. A caller that asks while a
   * setup runs shares it and learns whether it revived the runtime.
   * `runtimeResumed`: the caller has just revived the runtime itself, so a
   * runtime that is still missing is an error, not a reason to resume again.
   */
  async #sessionFor(
    sessionId: string,
    suppliedClient?: AgencClient,
    runtimeResumed = false,
    expectedLightMode?: boolean,
  ): Promise<{ readonly session: AgencSession; readonly coldResumed: boolean }> {
    // Older Core cannot report the persisted profile. A renderer hint may
    // prevent an unsupported resume, but is never forwarded as runtime state.
    lightModeRuntimeOptions(expectedLightMode, (suppliedClient ?? this.#client)?.serverProtocolVersion);
    const existing = this.#sessions.get(sessionId);
    if (existing !== undefined) return { session: existing, coldResumed: runtimeResumed };
    const inFlight = this.#sessionSetups.get(sessionId);
    if (inFlight !== undefined) {
      if (runtimeResumed) inFlight.runtime.resumed = true;
      const session = await inFlight.done;
      // Read after it settles: the setup may revive the runtime after joining.
      return { session, coldResumed: inFlight.runtime.resumed };
    }
    const generation = this.#turnClientGeneration;
    const runtime = { resumed: runtimeResumed };
    const done = (async () => {
      const client = suppliedClient ?? (await this.#turnClientFor(sessionId));
      lightModeRuntimeOptions(expectedLightMode, client.serverProtocolVersion);
      const coldResume = async (seenRevivals: number): Promise<AgencSession> => {
        runtime.resumed = true;
        await this.#reviveRuntime(client, sessionId, seenRevivals);
        // The resume registered whatever identity the daemon revived the
        // session under; the client translates to it from here on.
        return client.resumeSession(sessionId);
      };
      let session: AgencSession;
      let revivalsSeen = this.#runtimeRevivalCount(sessionId);
      try {
        session = await client.resumeSession(sessionId);
      } catch (error) {
        // A session whose agent ended (terminated, errored, or from a
        // previous daemon lifetime) is not gone — its rollout is durable.
        // Cold-resume it through agent.create's explicit resume path and
        // re-attach, instead of surfacing "agent not found" at the user.
        // Once the runtime was revived for this setup, a missing one is an
        // error: the caller's one resume is spent.
        if (runtime.resumed || !isColdResumableSessionError(error)) throw error;
        session = await coldResume(revivalsSeen);
      }
      let liveId = this.#liveId(sessionId);
      revivalsSeen = this.#runtimeRevivalCount(sessionId);
      try {
        await this.#readSessionAuthority(client, sessionId, liveId);
        liveId = this.#liveId(sessionId);
      } catch (error) {
        // A restarted daemon restores a session's records, so the attach
        // above succeeds, but not always its runtime: a provider keyed by
        // this app cannot come back until this app resumes it. The effort
        // read is then the first step that needs the runtime (the permission
        // read leaves its label unknown on failure). Resume once, exactly as
        // for a failed attach, instead of failing the transcript and with it
        // every prompt the renderer would send.
        if (runtime.resumed || !isColdResumableSessionError(error)) throw error;
        session = await coldResume(revivalsSeen);
        liveId = this.#liveId(sessionId);
        await this.#readSessionAuthority(client, sessionId, liveId);
        liveId = this.#liveId(sessionId);
      }
      if (generation !== this.#turnClientGeneration || this.#turnClients.get(sessionId) !== client || this.#liveId(sessionId) !== liveId) {
        throw new Error("Session resume superseded during setup");
      }
      this.#sessions.set(sessionId, session);
      return session;
    })();
    const setup: SessionSetup = { done, runtime };
    this.#sessionSetups.set(sessionId, setup);
    try {
      return { session: await done, coldResumed: runtime.resumed };
    } finally {
      if (this.#sessionSetups.get(sessionId) === setup) {
        this.#sessionSetups.delete(sessionId);
      }
    }
  }

  /** Chats whose last reopen from their rollout Core refused (agent.create resume). */
  readonly #reopenRefused = new Set<string>();

  async transcript(sessionId: string, expectedLightMode?: boolean, includeTurnWork = false): Promise<TranscriptSnapshot> {
    const snapshot = await this.#readTranscript(sessionId, expectedLightMode, includeTurnWork);
    // A finished routine run opens as its history (routineOpenSession): Core
    // keeps no agent for it, so its chat reads no usage and takes no message.
    return this.#routineReadOnlySessions.has(sessionId) && snapshot.notContinuable !== true
      ? { ...snapshot, notContinuable: true }
      : snapshot;
  }

  async #readTranscript(sessionId: string, expectedLightMode?: boolean, includeTurnWork = false): Promise<TranscriptSnapshot> {
    const client = this.#requireClient();
    // A hydrating renderer has the tool items from the snapshot but no
    // teammate prompts yet; the next status for each teammate carries its
    // prompt again, and the ones after it travel light as before.
    const promptKeys = this.#agentPromptsSent.get(sessionId);
    if (promptKeys !== undefined) {
      for (const key of [...promptKeys]) {
        if (key.startsWith("prompt:")) promptKeys.delete(key);
      }
    }
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    // Install the session observer before taking the snapshot. Live events
    // that race the RPC are then buffered in the renderer and reconciled by
    // the snapshot watermark instead of falling into a subscribe gap.
    this.#reopenRefused.delete(sessionId);
    try {
      await this.resumeSession(sessionId, expectedLightMode);
    } catch (error) {
      if (!this.#reopenRefused.has(sessionId)) throw error;
      /*
       * A chat that never received a message: a Goal's chat, whose words
       * this app writes itself, or a new chat left empty. Core reopens a
       * chat from the first user message in its rollout, so after a restart
       * it refused this one ("agent.create resume rollout has no bounded
       * canonical user objective") and the chat did not open at all. Its
       * transcript needs no runtime: when it holds no messages, show it,
       * and keep the chat from taking messages it has no session for.
       */
      const empty = await dynamicRequest(DAEMON_METHOD.sessionTranscriptV2, { sessionId })
        .then(result => Array.isArray(result.messages) && result.messages.length === 0
          && result.activeTurn === undefined
          ? { ...normalizeTranscriptV2(sessionId, result), notContinuable: true as const }
          : undefined)
        .catch(() => undefined);
      if (empty === undefined) throw error;
      return empty;
    }
    try {
      // Timeline: schema 3 adds each turn's steps, plan and to-dos, so a
      // reopened chat still folds. Asked for only when Core advertised it.
      const result = await dynamicRequest(DAEMON_METHOD.sessionTranscriptV2,
        timelineTranscriptParams(sessionId, timelineSupport(client.serverCapabilities)));
      const core = normalizeTranscriptV2(sessionId, result);
      // The Desktop tools the chat's turns called count as loaded too: a chat from
      // before this app kept them has only these (desktopToolLoads.ts).
      this.#toolLoads.record(sessionId, (core.timelineTurns ?? []).flatMap(turn =>
        turn.toolCalls.flatMap(call => desktopToolsOfCall(call.toolName, undefined))));
      const restored = includeTurnWork && this.#turnHistory ? await this.#turnHistory.restore(core) : core;
      const normalized = includeTurnWork && this.#earlierTurns ? await this.#earlierTurns.attach(restored) : restored;
      // Rollback only (timeline switch on): with it off the transcript is read exactly as before.
      const initial = this.#rollbackAliases ? this.#messageAliases.apply(sessionId, normalized) : normalized;
      recordTranscriptTurns(sessionId, initial.timelineTurns);
      const snapshot = initial.entries.some(entry => entry.textArtifact !== undefined)
        ? await resolveTranscriptTextArtifacts(initial,
            params => client.request(DAEMON_METHOD.sessionArtifactRead, params))
        : initial;
      const cwd = this.#sessionsCache.find(session => session.sessionId === sessionId)?.cwd;
      const existingMedia = cwd ? await this.#generatedMedia.list(sessionId, cwd) : [];
      let mediaAdded = false;
      if (cwd) {
        for (const entry of snapshot.entries) {
          if (entry.role !== "assistant" || !entry.turnId || existingMedia.some(record => record.turnId === entry.turnId)) continue;
          const mentions = imagineMentions(entry.text);
          if (mentions.length) {
            await this.#generatedMedia.add(sessionId, entry.turnId, cwd, mentions).catch(() => {});
            mediaAdded = true;
          }
        }
      }
      const withGenerated = cwd ? { ...snapshot, generatedMedia: mediaAdded
        ? await this.#generatedMedia.list(sessionId, cwd) : existingMedia } : snapshot;
      const cached = process.env.AGENC_DESKTOP_TIMELINE === "1"
        ? await this.#pictures.list(sessionId, [...new Set(snapshot.entries.flatMap(entry => entry.turnId ? [entry.turnId] : []))]) : [];
      const withMedia = cached.length ? { ...withGenerated, generatedMedia: [...(withGenerated.generatedMedia ?? []), ...cached] } : withGenerated;
      this.#adoptLiveTurn(sessionId, snapshot.activeTurn?.turnId);
      if (snapshot.runId !== undefined) this.#transcriptRunIds.set(sessionId, snapshot.runId);
      if (
        snapshot.runId === undefined ||
        snapshot.asOfSequence === undefined
      ) {
        return withMedia;
      }
      // A daemon that reports plan-mode state inside the snapshot already
      // walked the history once. Replaying the run journal a second time
      // only rediscovers the same boolean, at ~45 s on a 22k-event session.
      if (snapshot.planModeSequence !== undefined) {
        return withMedia;
      }
      try {
        const planMode = await replayPlanModeAtSequence(
          snapshot.runId,
          snapshot.asOfSequence,
          (params) => client.replayRun(params),
        );
        return planMode === undefined
          ? withMedia
          : { ...withMedia, ...planMode };
      } catch {
        // Runtime settings replay is additive. Older daemons and retained
        // journals still return a usable transcript; live events remain the
        // authority when the historical state cannot be proven.
        return withMedia;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Daemons word this differently ("unknown daemon method: …",
      // "Method not found", "not implemented"); any of them means fall
      // back to the 1.0/1.1 transcript instead of surfacing an error.
      if (!/method not found|not implemented|unknown (daemon )?method/i.test(message)) {
        throw error;
      }
    }

    // Protocol 1.0/1.1 compatibility. Role + text is inherently unable to
    // distinguish identical adjacent messages, so these IDs are explicitly
    // scoped to this snapshot instead of pretending to be daemon identities.
    const result = await client.request(DAEMON_METHOD.sessionTranscript, {
      sessionId,
    });
    return normalizeLegacyTranscript(sessionId, result.messages);
  }

  /**
   * Only a session this Desktop attached or opened may read a display artifact.
   * Routine history is opened read-only and never attached, so it counts too;
   * the occurrence check against the session's own transcript is what
   * authorizes each read. Paths never enter this API.
   */
  async readDisplayArtifact(sessionId: string, request: DisplayArtifactRequest): Promise<DisplayArtifactBytes> {
    const liveId = this.#liveId(sessionId);
    const client = this.#requireClient();
    const opened = this.#sessions.has(sessionId) || this.#routineViewSessions.has(sessionId);
    return this.#displayArtifactReads.read(liveId, request, opened,
      () => client.request(DAEMON_METHOD.sessionTranscriptV2, { sessionId: liveId }),
      params => client.request(DAEMON_METHOD.sessionArtifactRead, params));
  }

  async usage(sessionId: string): Promise<UsageInfo | null> {
    const client = this.#requireClient();
    const snapshot = await client.request(DAEMON_METHOD.sessionSnapshot, {
      sessionId,
    });
    const usage = snapshot.tokenUsage;
    const bill = this.#sessionBills.get(sessionId);
    const reasoningEffort = this.#sessionEfforts.get(sessionId) ?? coreSessionEffort(snapshot);
    // The snapshot also carries the cache metrics and the daemon's own
    // context breakdown; both were dropped here, which left the token
    // panel with nothing but an estimate of the conversation.
    const cache = snapshot.cacheStats as
      | { readonly hitRate?: number | null }
      | undefined;
    const breakdown = (
      snapshot as unknown as {
        contextBreakdown?: UsageInfo["contextBreakdown"];
      }
    ).contextBreakdown;
    // Current context can change after the calls. Prefer the ledger's own
    // model identities, falling back to context only for older events.
    const matched = bill && bill.client === this.#turnClients.get(sessionId) &&
      (bill.native ?? (breakdown?.provider === "deepseek")) &&
      bill.inputTokens === usage.inputTokens && bill.outputTokens === usage.outputTokens &&
      bill.totalTokens === usage.totalTokens ? bill : undefined;
    const matchedBill = usage.costKnown === true && matched?.costUsd !== undefined &&
      Math.abs(matched.costUsd - usage.costUsd) < 1e-9 ? matched : undefined;
    const cacheHitRate = cache?.hitRate ?? matched?.cacheHitRate;
    return {
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      costUsd: usage.costUsd,
      ...(matchedBill?.native === true ? { deepSeekNative: true } : {}),
      ...(matchedBill?.billedEstimateUsd !== undefined ? { deepSeekBilledEstimateUsd: matchedBill.billedEstimateUsd } : {}),
      costKnown: usage.costKnown === true,
      ...(usage.costEstimated === true ? { costEstimated: true } : {}),
      ...(planCallsOf(usage) !== undefined ? { planCalls: planCallsOf(usage) } : {}),
      turnCount: snapshot.turnCount,
      ...(breakdown?.provider !== undefined ? { contextProvider: breakdown.provider } : {}),
      ...(breakdown?.model !== undefined ? { contextModel: breakdown.model } : {}),
      ...(cacheHitRate !== undefined ? { cacheHitRate } : {}),
      ...(breakdown !== undefined ? { contextBreakdown: breakdown } : {}),
    };
  }

  /** Admission owners read from review delegates' rollouts, by session id. */
  readonly #reviewDelegateOwners = new Map<string, string | null>();

  /**
   * The listed sessions that belong to a Goal run (see isGoalRunSession). A
   * review delegate is the run's only when Core recorded the run as the one
   * that admitted it. That is in the first line of its rollout, read once
   * per session.
   */
  async #goalRunSessionIds(
    sessions: readonly { readonly sessionId: string; readonly cwd?: string; readonly metadata?: unknown }[],
  ): Promise<ReadonlySet<string>> {
    const owners = this.#reviewDelegateOwners;
    const listed = new Set(sessions.map((session) => session.sessionId));
    for (const sessionId of owners.keys()) if (!listed.has(sessionId)) owners.delete(sessionId);
    const ids = new Set<string>();
    await Promise.all(sessions.map(async (session) => {
      let parentRunId: string | undefined;
      if (isReviewDelegateSession(session.sessionId)) {
        if (!owners.has(session.sessionId)) {
          const owner = await rolloutParentRunId(session.metadata);
          if (owner !== undefined) owners.set(session.sessionId, owner);
        }
        parentRunId = owners.get(session.sessionId) ?? undefined;
      }
      if (isGoalRunSession({ sessionId: session.sessionId, cwd: session.cwd, parentRunId })) ids.add(session.sessionId);
    }));
    return ids;
  }

  /**
   * Speech recognition is a Core concern: the daemon chooses an available
   * transcription provider from its credential scope. The renderer only
   * supplies bytes through Electron and never sees those credentials.
   */
  async transcribeAudio(
    audio: AudioTranscriptionInput,
    preferredProvider: AudioTranscriptionResult["provider"],
  ): Promise<AudioTranscriptionResult> {
    const spawnEnv = agencSpawnEnv();
    const client = await connect({
      autostart: false,
      env: spawnEnv,
      agencCommand: resolveAgencCommand(spawnEnv),
      clientName: "agenc-desktop-audio",
    });
    try {
      const dynamicRequest = client.request.bind(client) as unknown as (
        method: string,
        params: JsonObject,
      ) => Promise<AudioTranscribeResult>;
      const result = await dynamicRequest(NON_PUBLIC_DAEMON_METHOD.audioTranscribe, {
        audio: {
          data: audio.data,
          mimeType: audio.mimeType,
          fileName: audio.fileName,
        },
        preferredProvider,
      });
      const text = result.text.trim();
      if (text.length === 0) {
        throw new Error("The recording did not contain recognizable speech");
      }
      return {
        text,
        model: result.model,
        provider: result.provider,
      };
    } finally {
      await client.close().catch(() => {});
    }
  }

  /*
   * The verified-change workflow. Unlike a session this is not a
   * conversation: the daemon freezes a spec, records the base commit,
   * implements, runs the verification the user pinned, and puts the result
   * to an independent reviewer. The app starts it, follows it and can call
   * it off; everything else lives in the daemon's journal.
   */
  async runStart(request: GoalRunRequest): Promise<{ readonly runId: string }> {
    assertCorePermission(request.permissionMode, process.platform);
    const client = this.#requireClient();
    if (request.continuation !== undefined && !supportsGoalContinuation(client.negotiatedProtocolVersion, client.serverCapabilities)) {
      throw new Error("Continuing a Goal requires an updated AgenC Core.");
    }
    // Older Core schemas reject this field, even when the overrides are empty.
    const supportsEnvOverrides = supportsCredentialEnvironment(client.negotiatedProtocolVersion);
    const result = await client.request(DAEMON_METHOD.runStart, {
      ...(supportsEnvOverrides ? { envOverrides: {
        ...goalProviderEnvOverrides(request.provider, process.env, decryptProviderKeys(), listProviderKeys()),
        ...providerAuthEnvOverrides(),
      } } : {}),
      goal: request.goal,
      ...(request.lightMode !== undefined && supportsGoalLightMode(client.serverCapabilities) ? { lightMode: request.lightMode } : {}),
      ...(request.continuation !== undefined ? { continuation: request.continuation } : {}),
      ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
      ...(request.model !== undefined && request.model.length > 0
        ? { model: request.model }
        : {}),
      ...(request.provider !== undefined && request.provider.length > 0
        ? { provider: request.provider }
        : {}),
      ...(request.reviewerModel !== undefined && request.reviewerModel.length > 0
        ? { reviewerModel: request.reviewerModel }
        : {}),
      ...(request.maxCostUsd !== undefined ? { maxCostUsd: request.maxCostUsd } : {}),
      ...(request.deadlineAt !== undefined ? { deadlineAt: request.deadlineAt } : {}),
      ...(request.permissionMode !== undefined
        ? { permissionMode: request.permissionMode }
        : {}),
      requiredVerification: request.verification.map((entry) => ({
        label: entry.label,
        script: entry.script,
      })),
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!supportsEnvOverrides && /provider requires credentials\. Set [A-Z0-9_]+/.test(message)) {
        throw new Error(`AGENC_GOAL_LEGACY_CREDENTIALS: ${message}`);
      }
      throw error;
    });
    this.#nonterminalGoalRuns.add(result.runId);
    return { runId: result.runId };
  }

  /**
   * `chatSessionId` is the chat the run narrates into. A child of the run
   * that needs approval is shown there as a card: without one nothing
   * answers it and the run waits, at "making the change", until its
   * deadline (the default permission mode asks before commands).
   */
  async runStatus(runId: string, chatSessionId?: string): Promise<GoalRunStatus> {
    const client = this.#requireClient();
    const read = ++this.#goalApprovalReadCount;
    const result = await client.request(DAEMON_METHOD.runStatus, { runId });
    if (result.terminal === true) this.#nonterminalGoalRuns.delete(runId);
    else this.#nonterminalGoalRuns.add(runId);
    const workflow = result.workflow;
    const durable = result.durableRun;
    const runtimeFailure = workflow?.runtimeFailure;
    // run.status omits terminal prose; read the existing result only once terminal.
    const [terminalResult, worktree, evidence] = result.terminal === true || runtimeFailure !== undefined ? await Promise.all([
      result.terminal === true ? client.request(DAEMON_METHOD.runResult, { runId: result.runId }) : null,
      runtimeFailure?.worktree !== undefined
        ? stat(runtimeFailure.worktree.path).then(entry => entry.isDirectory()
          ? { worktreePath: runtimeFailure.worktree!.path, branch: runtimeFailure.worktree!.branch } : null).catch(() => null)
        : readGoalWorktree(result.runId, params => client.replayRun(params),
          path => stat(path).then(entry => entry.isDirectory()).catch(() => false)).catch(() => null),
      client.request(DAEMON_METHOD.runEvidence, { runId: result.runId }).catch(() => null),
    ]) : [null, null, null];
    const finalMessage = terminalResult === null ? null : goalTerminalMessage(terminalResult).finalMessage ?? null;
    const recovery = {
      ...(worktree ?? {}),
      ...(evidence?.bundle?.ledgerPath ? { evidencePath: evidence.bundle.ledgerPath } : {}),
    };
    const pendingApprovals = this.#syncGoalApprovals(client, {
      runId,
      read,
      terminal: result.terminal === true,
      listing: runtimeFailure === undefined ? result.pendingRequests : [],
      ...(chatSessionId !== undefined && chatSessionId.length > 0 ? { chatSessionId } : {}),
      ...(Array.isArray(workflow?.steps)
        ? { runningStage: workflow.steps.find((step) => step.status === "running")?.stage }
        : {}),
    });
    return {
      runId: result.runId,
      /*
       * The resolved status, not the durable record's copy of it: that copy
       * still read "running" while the run had already failed, which left
       * the card claiming work was in flight and polling forever.
       */
      status: result.status,
      terminal: result.terminal === true,
      ...(typeof durable?.objective === "string" ? { goal: durable.objective } : {}),
      ...(typeof durable?.startedAt === "string" ? { startedAt: durable.startedAt } : {}),
      ...(Object.keys(recovery).length > 0 ? { recovery } : {}),
      ...(runtimeFailure === undefined && supportsGoalControls(client.negotiatedProtocolVersion, client.serverCapabilities) ? { controlsAvailable: true } : {}),
      ...(workflow?.control !== undefined ? { control: workflow.control } : {}),
      ...(result.terminal === true && result.status === "completed" && workflow?.completedResult !== undefined ? { completedResult: workflow.completedResult } : {}),
      ...(workflow?.continuationOf !== undefined ? { continuationOf: {
        sourceRunId: workflow.continuationOf.sourceRunId, sourceHeadCommit: workflow.continuationOf.sourceHeadCommit,
        previousCostUsd: workflow.continuationOf.previousCostUsd,
        ...(workflow.continuationOf.previousCostEstimated === true ? { previousCostEstimated: true } : {}),
      } } : {}),
      ...(runtimeFailure !== undefined ? { runtimeFailure: {
        state: runtimeFailure.state, reason: runtimeFailure.reason,
        observedAt: runtimeFailure.observedAt, message: runtimeFailure.message,
      } } : {}),
      ...goalCostProjection(result, terminalResult),
      steps: Array.isArray(workflow?.steps)
        ? workflow.steps.map((step) => ({
            stepId: String(step.stepId ?? ""),
            stage: String(step.stage ?? ""),
            status: String(step.status ?? ""),
            attempts: Number(step.attempts ?? 0),
            ...(typeof step.verdict === "string" ? { verdict: step.verdict } : {}),
          }))
        : [],
      ...(typeof workflow?.stopReason === "string"
        ? { stopReason: workflow.stopReason }
        : {}),
      ...(finalMessage !== null ? { finalMessage } : {}),
      ...(pendingApprovals > 0 ? { pendingApprovals } : {}),
      ...(runtimeFailure === undefined ? goalProviderWait(workflow?.steps) : {}),
    };
  }

  /**
   * Matches the cards to what Core holds for the run: raises one in the
   * run's chat for each new request, and retires every card whose request
   * Core no longer lists (answered, aborted, or the run ended). Returns how
   * many requests the run is waiting on.
   */
  #syncGoalApprovals(client: AgencClient, sync: {
    readonly runId: string;
    readonly read: number;
    readonly terminal: boolean;
    readonly listing: unknown;
    readonly chatSessionId?: string;
    readonly runningStage?: string;
  }): number {
    const { runId } = sync;
    const requests = sync.terminal ? [] : goalApprovalRequests(runId, sync.listing);
    if ((this.#goalApprovalReads.get(runId) ?? 0) > sync.read) return requests.length;
    this.#goalApprovalReads.set(runId, sync.terminal ? Number.POSITIVE_INFINITY : sync.read);
    const listed = new Set(requests.map((request) => `${runId}\u0000${request.requestId}`));
    for (const [key, entry] of this.#goalApprovals) {
      if (entry.runId !== runId || listed.has(key)) continue;
      this.#goalApprovals.delete(key);
      this.#retireSettledPermission(entry.sessionId, entry.requestId);
    }
    const chatSessionId = sync.chatSessionId;
    if (chatSessionId === undefined) return requests.length;
    for (const request of requests) {
      const key = `${runId}\u0000${request.requestId}`;
      if (this.#goalApprovals.has(key)) continue;
      this.#goalApprovals.set(key, { runId, requestId: request.requestId, sessionId: chatSessionId });
      void this.#respondToGoalApproval(client, runId, chatSessionId, request, sync.runningStage);
    }
    return requests.length;
  }

  /**
   * Shows one of the run's requests and sends the answer to the run: the
   * request is held by the workflow's own session, not by the chat, so
   * `tool.approve` names the run. "For this run" is Core's session scope on
   * that session, which every step of the run shares.
   */
  async #respondToGoalApproval(
    client: AgencClient,
    runId: string,
    chatSessionId: string,
    pending: GoalApprovalRequest,
    runningStage: string | undefined,
  ): Promise<void> {
    const key = `${runId}\u0000${pending.requestId}`;
    const card = goalApprovalCard(runId, chatSessionId, pending, runningStage);
    let responseError: string | undefined;
    for (;;) {
      const decision = await this.#handlePermission(
        card.request, null, card.subAgent, false, client, responseError, card.goalRun,
      );
      if (decision === SETTLED_BY_CORE || this.#goalApprovals.get(key)?.sessionId !== chatSessionId) return;
      try {
        if (decision.behavior === "allow") {
          await client.request(DAEMON_METHOD.toolApprove, {
            sessionId: runId,
            requestId: pending.requestId,
            ...(decision.scope !== undefined ? { scope: decision.scope } : {}),
            ...(decision.askUserQuestionInput !== undefined
              ? { askUserQuestionInput: decision.askUserQuestionInput as JsonObject }
              : {}),
            ...(decision.exitPlan !== undefined ? { exitPlan: decision.exitPlan } : {}),
          });
        } else {
          await client.request(DAEMON_METHOD.toolDeny, {
            sessionId: runId,
            requestId: pending.requestId,
            ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
          });
        }
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Core settled it without this answer (another client, a cancel, the
        // run ending): the next status read retires the entry. A lost
        // connection clears the entries, and the read after the reconnect
        // raises the card again.
        if (this.#client !== client || this.#goalApprovals.get(key)?.sessionId !== chatSessionId ||
          /not pending/i.test(message)) return;
        responseError = message;
      }
    }
  }

  /**
   * What a stage's child agent said. Each stage runs as its own child run
   * (`<runId>:plan#1`), and `run.result` carries its final message: that is
   * the only place the agent's own words are kept, and without them a run
   * is a spinner with no content behind it.
   */
  async runStepMessage(childRunId: string): Promise<string | null> {
    const client = this.#requireClient();
    try {
      const result = await client.request(DAEMON_METHOD.runResult, {
        runId: childRunId,
      });
      return goalTerminalMessage(result).finalMessage ?? null;
    } catch {
      // A stage with no child, or one that has not settled yet.
      return null;
    }
  }

  /** A fresh authoritative snapshot for an ordinary follow-up in the Goal's chat. */
  async goalChatContext(runId: string): Promise<string> {
    return readGoalChatContext(runId,
      id => this.#requireClient().request(DAEMON_METHOD.runStatus, { runId: id }),
      id => this.runStepMessage(id));
  }

  /** Core's words for why a stopped Goal's step failed; null when it recorded none. */
  async runStopDetail(runId: string): Promise<string | null> {
    const client = this.#requireClient();
    try {
      return await readGoalStopDetail(runId, (params) => client.replayRun(params));
    } catch {
      // The notice then keeps the stop reason's own words.
      return null;
    }
  }

  async runPause(runId: string, requestId: string): Promise<GoalRunControl> {
    const client = this.#requireClient();
    if (!supportsGoalControls(client.negotiatedProtocolVersion, client.serverCapabilities)) {
      throw new Error("Pause and resume require an updated AgenC Core.");
    }
    return client.request(DAEMON_METHOD.runPause, { runId, requestId });
  }

  async runResume(runId: string, suspensionId: string): Promise<GoalRunControl> {
    const client = this.#requireClient();
    if (!supportsGoalControls(client.negotiatedProtocolVersion, client.serverCapabilities)) {
      throw new Error("Pause and resume require an updated AgenC Core.");
    }
    const provider = await readGoalFrozenProvider(runId, params => client.replayRun(params));
    return client.request(DAEMON_METHOD.runResume, {
      runId, suspensionId,
      envOverrides: {
        ...goalProviderEnvOverrides(provider, process.env, decryptProviderKeys(), listProviderKeys()),
        ...providerAuthEnvOverrides(),
      },
    });
  }

  async runCancel(runId: string): Promise<void> {
    const client = this.#requireClient();
    await client.request(DAEMON_METHOD.runCancel, {
      runId,
      reason: "cancelled in AgenC Desktop",
    });
  }

  /** The running turn of a session, if this app runs one (for asks placed in that turn). */
  activeTurnOf(sessionId: string): ActiveTurnInfo | null {
    const turn = this.#activeTurns.get(sessionId);
    return turn === undefined ? null : this.#activeTurnInfo(turn);
  }

  async terminateSession(sessionId: string): Promise<void> {
    if (this.#turnHistory) await this.#turnHistory.remove(sessionId);
    if (this.#earlierTurns) await this.#earlierTurns.remove(sessionId);
    this.#toolLoads.forget(sessionId);
    const client = this.#requireClient();
    const activeTurn = this.#activeTurns.get(sessionId);
    if (activeTurn !== undefined) {
      this.#pushTurnError(
        activeTurn,
        "SESSION_TERMINATED",
        false,
        "The session was closed while its turn was active",
      );
      this.#finishTurn(activeTurn);
    }
    this.#sessions.delete(sessionId);
    this.#sessionSetups.delete(sessionId);
    await this.#turnClientPromises.get(sessionId)?.catch(() => {});
    this.#retireSessionPermissions(sessionId);
    const turnClient = this.#turnClients.get(sessionId);
    if (turnClient !== undefined) {
      this.#turnObservers.get(sessionId)?.();
      this.#turnObservers.delete(sessionId);
      this.#turnClients.delete(sessionId);
      void turnClient.close().catch(() => {});
    }
    this.#turnClientPromises.delete(sessionId);
    // The cache can predate a daemon restart. Never stop an agent named by
    // that old row when closing the newly registered session.
    const currentAgent = await this.#listedRevivedIdentity(client, sessionId)
      .then(async identity => {
        await this.#verifyListedAttachment(client, sessionId, identity);
        return identity.agentId;
      }, () => undefined).catch(() => undefined);
    await client.request(DAEMON_METHOD.sessionTerminate, {
      sessionId,
      reason: "closed in AgenC Desktop",
    });
    if (currentAgent !== undefined) {
      await client
        .stopAgent(currentAgent, "closed in AgenC Desktop")
        .catch(() => {});
    }
    await this.refresh();
  }

  // ── Prompt turns ────────────────────────────────────────────────────

  /**
   * The SDK stream carries tool CALLS but not tool RESULTS, so the path a
   * generated image was saved to never reaches the chat unless the model
   * echoes it. The Imagine tools always write to <cwd>/.agenc/imagine, so
   * during a turn that used them we watch that directory and push new
   * files as media events.
   */
  async #scanImagineDir(
    turn: ActiveTurnOperation,
    cwd: string,
    sinceMs: number,
    settleMs = 400,
  ): Promise<void> {
    try {
      const dir = join(cwd, ".agenc", "imagine");
      const names = await readdir(dir);
      const fresh: string[] = [];
      for (const name of names) {
        if (!isScannableImagineMedia(name)) continue;
        const path = join(dir, name);
        if (turn.pushedMedia.has(path)) continue;
        const info = await stat(path);
        // Skip zero-byte or still-writing files; the next scan (or the
        // end-of-turn sweep) picks them up once the write settles.
        if (info.size === 0 || Date.now() - info.mtimeMs < settleMs) continue;
        if (info.mtimeMs >= sinceMs - 2_000) {
          const safePath = await safeWorkspaceFile(cwd, path, true);
          if (safePath === null) continue;
          if (turn.pushedMedia.has(safePath)) continue;
          turn.pushedMedia.add(safePath);
          fresh.push(safePath);
        }
      }
      if (fresh.length > 0) {
        this.#pushTurnEvent(turn, { type: "media", paths: fresh });
      }
    } catch {
      // No imagine dir — nothing generated.
    }
  }

  /**
   * Streaming turns get their own daemon connection per session. The
   * daemon serializes a connection's normal lane, so a streaming turn
   * blocks agent.create / session.attach / session.transcript sent on
   * the same socket: with one shared client, creating or opening
   * sessions while another one worked timed out. Control traffic stays
   * on #client; turns ride these.
   */
  readonly #turnClients = new Map<string, AgencClient>();
  #routineOwnerRegistrar: ((owner: RoutineOwnerRecord) => Promise<void>) | null = null;
  setRoutineOwnerRegistrar(registrar: (owner: RoutineOwnerRecord) => Promise<void>): void { this.#routineOwnerRegistrar = registrar; }
  #routineBindingReleaser: ((routineId: string, runId: string, sessionId: string) => void) | null = null;
  setRoutineBindingReleaser(releaser: (routineId: string, runId: string, sessionId: string) => void): void { this.#routineBindingReleaser = releaser; }
  #releaseRoutineBindings(routineId: string, runs: readonly { id: string; status: string }[],
    candidates: ReturnType<DesktopToolBindings["captureRoutineBindings"]>): void {
    for (const binding of this.#desktopTools.releaseRoutineRuns(routineId, runs, candidates)) {
      this.#routineBindingReleaser?.(routineId, binding.runId, binding.sessionId);
    }
  }
  async #prepareRoutineSession(request: RoutineSessionPrepareEvent, client: AgencClient): Promise<void> {
    let status: "attached" | "declined" = "declined";
    let reason: string | undefined;
    let attemptedSessionId: string | undefined;
    if (process.platform === "win32") reason = "Desktop controls are unavailable on Windows.";
    else if (!this.#desktopTools.available || !this.#routineOwnerRegistrar) reason = "Desktop window is not open.";
    else {
      try {
        const { routine, runs } = await this.#routineRecords(request.routineId);
        const run = runs.find(value => value.id === request.runId);
        if (!run || run.routineId !== request.routineId || run.sessionId !== request.sessionId || !run.agentId || !routineRunIsActive(run.status)) throw new Error("Routine run identity changed.");
        const durableId = durableSessionId({ sessionId: request.sessionId, ...(run.agentId ? { agentId: run.agentId } : {}) });
        const owner: RoutineOwnerRecord = { liveSessionId: request.sessionId, durableSessionId: durableId,
          routineId: request.routineId, runId: request.runId,
          session: { sessionId: durableId, ...(run.agentId ? { agentId: run.agentId } : {}), cwd: request.cwd,
            status: "active", objective: routine.name, createdAt: run.startedAt } };
        if (client !== this.#client) throw new Error("Routine connection changed.");
        await this.#routineOwnerRegistrar(owner);
        if (client !== this.#client) throw new Error("Routine connection changed.");
        attemptedSessionId = durableId;
        await this.#desktopTools.attach(durableId, request.sessionId, request.cwd, config =>
          client.request(DAEMON_METHOD.sessionMcpAddServer, { sessionId: request.sessionId, config, replace: true }),
          { routineId: request.routineId, runId: request.runId });
        if (client !== this.#client) throw new Error("Routine connection changed.");
        if (durableId !== request.sessionId) {
          this.#liveIdByOriginal.set(durableId, request.sessionId);
          this.#originalByLiveId.set(request.sessionId, durableId);
        }
        status = "attached";
      } catch (error) {
        if (attemptedSessionId) {
          this.#desktopTools.releaseRoutineRun(request.routineId, request.runId, attemptedSessionId);
          this.#routineBindingReleaser?.(request.routineId, request.runId, attemptedSessionId);
        }
        const cause = error instanceof DesktopToolAttachError ? error.cause : error;
        reason = cause instanceof Error && cause.message === "Desktop window is not open."
          ? "Desktop window is not open." : "Desktop controls could not attach.";
      }
    }
    try {
      if (client !== this.#client) return;
      await client.request(DAEMON_METHOD.routineSessionPrepareRespond, {
        requestId: request.requestId, status, ...(reason ? { reason } : {}),
      });
    } catch { /* A disconnected Core expires the bounded request itself. */ }
  }
  readonly #desktopTools = new DesktopToolBindings();
  /** The Desktop tools each chat has loaded, named again after its tools are attached again (desktopToolLoads.ts). */
  readonly #toolLoads = new DesktopToolLoads(
    typeof app.getPath?.("userData") === "string" ? join(app.getPath("userData"), "desktop-tool-loads.json") : undefined,
    line => console.warn(`[daemon-bridge] ${line}`));
  setDesktopToolConfig(provider: DesktopToolConfigProvider): void { this.#desktopTools.setProvider(provider); }
  resetDesktopToolBindings(): void { this.#desktopTools.reset(true); }
  readonly #turnClientPromises = new Map<string, Promise<AgencClient>>();
  readonly #turnObservers = new Map<string, () => void>();
  #turnClientGeneration = 0;

  async #turnClientFor(sessionId: string): Promise<AgencClient> {
    const existing = this.#turnClients.get(sessionId);
    if (existing !== undefined) return existing;
    const inFlight = this.#turnClientPromises.get(sessionId);
    if (inFlight !== undefined) return inFlight;

    const creation = this.#createTurnClient(
      sessionId,
      this.#turnClientGeneration,
    );
    this.#turnClientPromises.set(sessionId, creation);
    try {
      return await creation;
    } finally {
      if (this.#turnClientPromises.get(sessionId) === creation) {
        this.#turnClientPromises.delete(sessionId);
      }
    }
  }

  async #createTurnClient(
    sessionId: string,
    generation: number,
  ): Promise<AgencClient> {
    const spawnEnv = agencSpawnEnv();
    let connectedClient: AgencClient | undefined;
    const rawClient = await connect({
      autostart: false,
      env: spawnEnv,
      agencCommand: resolveAgencCommand(spawnEnv),
      clientName: "agenc-desktop-turn",
      // The chat is attached here. Core checks this connection before asking
      // a cross-provider consent question, and a model's routine create or
      // update speaks for the chat here, on the contract that carries the
      // authority.
      // With the timeline switch on it also asks for the timeline's opt-in
      // capabilities; Core that lacks them simply does not advertise them.
      capabilities: { ...DESKTOP_APPROVAL_CAPABILITIES, "routine.permissionModes.v2": true, ...timelineClientCapabilities() },
      onDisconnect: () => {
        if (
          generation === this.#turnClientGeneration &&
          connectedClient !== undefined &&
          this.#turnClients.get(sessionId) === connectedClient
        ) {
          this.#turnObservers.get(sessionId)?.();
          this.#turnObservers.delete(sessionId);
          this.#turnClients.delete(sessionId);
          const turn = this.#activeTurns.get(sessionId);
          // Publishing a retired card can let Electron drain the rejected send.
          // Claim the interrupted turn before the first renderer notification.
          const interrupted = turn && !turn.terminal && process.env.AGENC_DESKTOP_TIMELINE === "1" &&
            this.#activeTurns.release(turn);
          const hadPendingApproval = this.#retireTurnClientPermissions(sessionId, connectedClient);
          this.#invalidateSessionPermission(sessionId);
          this.#sessions.delete(sessionId);
          this.#sessionSetups.delete(sessionId);
          this.#push({ kind: "session-observer-invalidated", sessionId });
          if (interrupted) {
            this.#pushTurnError(turn, "DAEMON_DISCONNECTED", true, DAEMON_STOPPED_TURN_NOTICE);
            this.#cleanUpFinishedTurn(turn);
          } else {
            turn?.resolveTerminal({ code: 1, message: "Turn connection closed" });
          }
          if (hadPendingApproval && this.#wantConnected) {
            void Promise.resolve().then(async () => {
              await this.#sessionSetups.get(sessionId)?.done.catch(() => {});
              if (this.#wantConnected && this.#client !== null) await this.#sessionFor(sessionId);
            }).catch(() => {});
          }
        }
      },
    });
    const client = withSessionAliasing(rawClient, (id) => this.#liveId(id));
    connectedClient = client;
    if (generation !== this.#turnClientGeneration) {
      await client.close().catch(() => {});
      throw new Error("Turn connection superseded during setup");
    }
    this.#observeTurnEvents(sessionId, client);
    this.#turnClients.set(sessionId, client);
    return client;
  }

  /**
   * (Re)bind the session's event subscription. Cold resume can move the
   * session to a new daemon-side identity mid-turn, and events then arrive
   * under that identity: an observer still bound to the previous one would
   * leave the turn running with a silent transcript.
   */
  #observeTurnEvents(sessionId: string, client: AgencClient): void {
    const unsubscribe = client.onSessionNotification(sessionId, (message) => {
      this.#observeTurnNotification(sessionId, client, message);
    });
    const previous = this.#turnObservers.get(sessionId);
    previous?.();
    this.#turnObservers.set(sessionId, unsubscribe);
  }

  prompt(
    request: PromptRequest,
    messageContent: MessageContent = request.content,
    beforeSend?: Promise<unknown>,
  ): PromptAdmission {
    if (!isJsonObject(request)) {
      return {
        accepted: false,
        operationId: "",
        clientMessageId: "",
        code: "INVALID_REQUEST",
        message: "Prompt request must be an object",
      };
    }
    if (request.modelVerbosity !== undefined && !isSessionVerbosity(request.modelVerbosity)) {
      return {
        accepted: false,
        operationId: request.operationId,
        clientMessageId: request.clientMessageId,
        code: "INVALID_REQUEST",
        message: "Response detail must be low, medium, high or null",
      };
    }
    try {
      lightModeRuntimeOptions(request.expectedLightMode, this.#client?.serverProtocolVersion);
    } catch (error) {
      return {
        accepted: false,
        operationId: request.operationId,
        clientMessageId: request.clientMessageId,
        code: "INVALID_REQUEST",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const acceptedAt = new Date().toISOString();
    let resolveTerminal: ActiveTurnOperation["resolveTerminal"] = () => {};
    const terminalPromise = new Promise<{
      readonly code: number;
      readonly message?: string;
    }>((resolve) => {
      resolveTerminal = resolve;
    });
    const displayUserMessage = nativePromptDisplayUserMessage(
      messageContent,
      request.content,
    );
    const reservation = this.#activeTurns.admit(request, {
      daemonConnected: this.#client !== null,
      acceptedAt,
      create: (): ActiveTurnOperation => ({
        sessionId: request.sessionId,
        ...(beforeSend !== undefined ? { beforeSend } : {}),
        ...(request.expectedLightMode !== undefined ? { expectedLightMode: request.expectedLightMode } : {}),
        ...(request.reasoningEffort !== undefined ? { reasoningEffort: request.reasoningEffort } : {}),
        ...(request.modelVerbosity !== undefined ? { modelVerbosity: request.modelVerbosity } : {}),
        operationId: request.operationId,
        clientMessageId: request.clientMessageId,
        content: messageContent,
        visibleUserMessage: request.content,
        ...(displayUserMessage !== undefined
          ? { displayUserMessage }
          : {}),
        startedAt: acceptedAt,
        phase: "submitting",
        permissionRequestIds: new Set(),
        elicitationRequestIds: new Set(),
        handledPermissionRequestIds: new Set(),
        handledElicitationRequestIds: new Set(),
        pushedMedia: new Set(),
        messageObserved: false,
        dispatched: false,
        cancelRequested: false,
        cancelSent: false,
        imagineUsed: false,
        lastImagineScan: 0,
        assistantOutput: "",
        terminalPromise,
        resolveTerminal,
      }),
    });
    const turn = reservation.turn;
    if (turn === undefined) return reservation.admission;

    this.#emitTurnState(turn);
    void this.#executePrompt(turn).catch((error: unknown) => {
      // #executePrompt owns its normal error path. This outer guard prevents
      // a future setup regression from becoming an unhandled rejection.
      if (this.#activeTurns.get(turn.sessionId) !== turn) return;
      if (this.#pushCancelledRequestOutcome(turn, error)) {
        this.#finishTurn(turn);
        return;
      }
      this.#pushTurnError(
        turn,
        "PROMPT_FAILED",
        true,
        error instanceof Error ? error.message : String(error),
      );
      this.#finishTurn(turn);
    });
    return reservation.admission;
  }

  async #executePrompt(turn: ActiveTurnOperation): Promise<void> {
    const turnStartMs = Date.now();
    const sessionCwd =
      this.#sessionsCache.find((session) => session.sessionId === turn.sessionId)
        ?.cwd ?? null;
    try {
      // One cold resume per prompt, wherever it happens: while the session is
      // set up (a daemon restart restored it without its runtime), in a
      // setup this prompt joined (a transcript open started it), or when the
      // tools attachment or the send finds the runtime gone.
      let coldResumeAttempted = false;
      const setup = await prepareReservedTurn(turn, {
        connect: () => this.#turnClientFor(turn.sessionId),
        isOwner: () => this.#ownsTurn(turn),
        currentSession: () => this.#sessions.get(turn.sessionId),
        resume: async (client) => {
          const prepared = await this.#sessionFor(turn.sessionId, client, false, turn.expectedLightMode);
          if (prepared.coldResumed) coldResumeAttempted = true;
          return prepared.session;
        },
        saveSession: (session) => this.#sessions.set(turn.sessionId, session),
      });
      if (!setup.ready) {
        if (setup.reason === "cancelled" && this.#ownsTurn(turn)) {
          this.#pushStoppedBeforeDispatch(turn);
        }
        return;
      }

      // Attach on the main control connection before starting the streaming lane.
      // The endpoint is private to this Desktop and this conversation, never global.
      const liveId = this.#liveIdByOriginal.get(turn.sessionId) ?? turn.sessionId;
      const revivalsBeforeTools = this.#runtimeRevivalCount(turn.sessionId);
      try {
        await this.#desktopTools.attach(turn.sessionId, liveId, sessionCwd, config =>
          this.#requireClient().request(DAEMON_METHOD.sessionMcpAddServer, { sessionId: liveId, config, replace: true }));
      } catch (error) {
        // A session recovered from a previous daemon lifetime attaches fine but
        // has no live runtime until it is resumed, so this attachment fails the
        // way a send would. Cold-resume once and attach again instead of failing
        // the prompt before anything was sent.
        const cause = error instanceof DesktopToolAttachError ? error.cause : error;
        if (coldResumeAttempted || !isColdResumableSessionError(cause)) throw error;
        coldResumeAttempted = true;
        await this.#reviveRuntime(setup.client, turn.sessionId, revivalsBeforeTools);
        this.#sessions.delete(turn.sessionId);
        await this.#sessionFor(turn.sessionId, setup.client, true, turn.expectedLightMode);
        if (!this.#ownsTurn(turn)) return;
        if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }
        const resumedLiveId = this.#liveIdByOriginal.get(turn.sessionId) ?? turn.sessionId;
        await this.#desktopTools.attach(turn.sessionId, resumedLiveId, sessionCwd, config =>
          this.#requireClient().request(DAEMON_METHOD.sessionMcpAddServer, { sessionId: resumedLiveId, config, replace: true }));
      }
      if (!this.#ownsTurn(turn)) return;
      if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }

      // Core's legacy agent.create.instructions is an objective alias, not a
      // persistent prompt, and canonical resume rejects it. Use the real
      // message contract for what the model should know beside the person's
      // words: their name (a new chat's first message only) and explicit,
      // user-configured workflow guidance. Neither grants permission or
      // changes the session's runtime policy.
      const personNote = this.#personNotes.get(turn.sessionId);
      let guidance = personNote === undefined ? "" : `${personNote}\n\n`;
      if (process.platform === "win32") {
        guidance += "Windows shell commands each start in a fresh temporary folder without a network grant. " +
          "Use the permitted file tools for project files. Do not rely on shell changes persisting.\n\n";
        guidance += "Use Market tools for public jobs, hires and services. To sell a service, use market_offer create. " +
          "If the job room is offline, keep the draft and tell the person its location and how to resume it.\n\n";
      }
      // The tools were attached again, and Core may have made the chat's runtime
      // again with none of its Desktop tools loaded: naming the ones it had
      // loaded loads them before Core builds the request (desktopToolLoads.ts).
      const toolReload = this.#desktopTools.reloadPending(turn.sessionId);
      const toolReloadNote = toolReload === undefined ? undefined
        : desktopToolReloadNote(this.#toolLoads.loaded(turn.sessionId));
      if (toolReloadNote !== undefined) guidance += `${toolReloadNote}\n\n`;
      if (this.#gitWorkflow && sessionCwd) {
        const workflow = await this.#restoreGitWorkflow(this.#gitWorkflowIds(turn.sessionId), sessionCwd);
        if (workflow) {
          guidance += `User-configured project Git workflow preferences (guidance only, not permission grants):\n${workflow.instructions}\n\nCurrent user request:\n`;
        }
        if (!this.#ownsTurn(turn)) return;
        if (turn.cancelRequested) {
          this.#pushStoppedBeforeDispatch(turn);
          return;
        }
      }
      if (guidance.length > 0) {
        turn.modelContent = typeof turn.content === "string"
          ? `${guidance}${turn.content}`
          : [{ type: "text", text: guidance }, ...turn.content];
      }

      // The turn's checkpoint ran beside the setup above. A Core that can hold a
      // turn's tool calls gets the message at once and the checkpoint's end
      // releases them, so nothing the turn does changes the folder before it;
      // any other Core gets nothing before the checkpoint.
      if (turn.beforeSend !== undefined) {
        if (coreAdvertisesMethod(setup.client.serverCapabilities, "session.releaseTools")) {
          turn.holdTools = true;
          void turn.beforeSend.catch(() => undefined).then(() => this.#releaseTurnTools(turn.sessionId, turn.clientMessageId));
        } else {
          await turn.beforeSend.catch(() => undefined);
          if (!this.#ownsTurn(turn)) return;
          if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }
        }
      }

      turn.dispatched = true;
      // A just-created session rejects its first send while its thread is
      // still initializing: the daemon's ifBusy=reject check counts
      // pending_init as busy, and the welcome composer sends within
      // milliseconds of agent.create. The daemon dedupes submissions by
      // clientMessageId, so re-sending the identical message is safe.
      // Retry that rejection here on the turn path (an admission-layer
      // retry never sees it: the local coordinator admits instantly and
      // the daemon's rejection surfaces as this send failing).
      const sendDeadline = Date.now() + 60_000;
      let sendResult: JsonObject;
      let effortApplied = false;
      let verbosityApplied = false;
      let recheckVerbosityOnRetry = false;
      let lastReviewCheckAt = 0;
      // One review lookup at a time, ending by the send deadline. A busy
      // answer waits for it only briefly; the next check picks it up again.
      let reviewLookup: Promise<readonly string[]> | undefined;
      let busyMessage = "The daemon reports that this session already has an active turn";
      for (;;) {
        let busyRejection = false;
        const revivalsBeforeSend = this.#runtimeRevivalCount(turn.sessionId);
        try {
          if (recheckVerbosityOnRetry) {
            const reported = await this.#readSessionVerbosityBeforeRetry(setup.client, turn.sessionId);
            if (!this.#ownsTurn(turn)) return;
            verbosityApplied = reported === turn.modelVerbosity;
            recheckVerbosityOnRetry = false;
          }
          // Effort and response detail are separate settings. When both
          // change they go in one applyConfig, so Core takes both or neither.
          // The renderer names the effort on every message; Core needs it only
          // when it differs from what Core last reported for the session, as
          // the TUI's /effort applies a change once.
          if (!effortApplied && turn.reasoningEffort !== undefined &&
            this.#sessionEfforts.get(turn.sessionId) === turn.reasoningEffort) {
            this.#push({ kind: "session-effort-applied", sessionId: turn.sessionId, operationId: turn.operationId });
            effortApplied = true;
          }
          const effort = !effortApplied ? turn.reasoningEffort : undefined;
          const verbosity = !verbosityApplied ? this.#verbosityChange(turn) : undefined;
          if (effort !== undefined || verbosity !== undefined) {
            const client = this.#requireClient();
            const request = client.request.bind(client) as unknown as
              (method: string, params: JsonObject) => Promise<JsonObject>;
            const configSessionId = this.#liveIdByOriginal.get(turn.sessionId) ?? turn.sessionId;
            const applied = await request(NON_PUBLIC_DAEMON_METHOD.sessionApplyConfig, {
              sessionId: configSessionId,
              ...(effort !== undefined ? { reasoningEffort: effort } : {}),
              ...(verbosity !== undefined ? { modelVerbosity: verbosity.value } : {}),
            });
            if (applied.applied !== true || applied.sessionId !== configSessionId) {
              throw new Error(effort !== undefined
                ? "Core could not apply the selected reasoning effort"
                : "Core could not apply the selected response detail. Your message was not sent.");
            }
            // Core returns the value it accepted; anything else is not a confirmation.
            if (verbosity !== undefined && applied.modelVerbosity !== verbosity.value) {
              throw new Error("Core could not apply the selected response detail. Your message was not sent.");
            }
            if (!this.#ownsTurn(turn)) return;
            if (effort !== undefined) {
              this.#publishSessionEffort(turn.sessionId, effort);
              this.#push({ kind: "session-effort-applied", sessionId: turn.sessionId, operationId: turn.operationId });
              effortApplied = true;
            }
            if (verbosity !== undefined) {
              this.#publishSessionVerbosity(turn.sessionId, verbosity.value);
              verbosityApplied = true;
            }
            if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }
          }
          sendResult = (await this.#sendMessage(
            setup.client,
            turn,
          )) as JsonObject;
          if (sendResult.disposition !== "busy") break;
          busyRejection = true;
        } catch (error) {
          if (!this.#ownsTurn(turn)) return;
          if (turn.terminal && this.#turnClients.get(turn.sessionId) !== setup.client &&
              process.env.AGENC_DESKTOP_TIMELINE === "1") {
            // Core's end event arrived before the socket closed on its send reply.
            sendResult = { terminal: turn.terminal };
            break;
          }
          // A session whose agent ended (terminated, errored, or from a
          // previous daemon lifetime) is not gone — its rollout is
          // durable. Cold-resume it once and retry the identical send
          // (the daemon dedupes by clientMessageId) instead of dumping
          // "agent not found" on the user.
          if (!coldResumeAttempted && isColdResumableSessionError(error)) {
            coldResumeAttempted = true;
            effortApplied = false;
            verbosityApplied = false;
            // Only the revived runtime's own report may skip the re-apply.
            this.#sessionVerbosities.delete(turn.sessionId);
            this.#forgetSessionEffort(turn.sessionId);
            await this.#reviveRuntime(setup.client, turn.sessionId, revivalsBeforeSend);
            this.#sessions.delete(turn.sessionId);
            await this.#sessionFor(turn.sessionId, setup.client, true, turn.expectedLightMode);
            if (!this.#ownsTurn(turn)) return;
            if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }
            const resumedLiveId = this.#liveIdByOriginal.get(turn.sessionId) ?? turn.sessionId;
            await this.#desktopTools.attach(turn.sessionId, resumedLiveId, sessionCwd, config =>
              this.#requireClient().request(DAEMON_METHOD.sessionMcpAddServer, { sessionId: resumedLiveId, config, replace: true }));
            if (!this.#ownsTurn(turn)) return;
            if (turn.cancelRequested) { this.#pushStoppedBeforeDispatch(turn); return; }
            continue;
          }
          // The effort pre-apply is refused while the daemon runs a turn in
          // this session that this app does not own (a turn continued after a
          // daemon restart, a routine): that is the busy case, not a failure
          // of the prompt. Fall through to the busy handling below.
          if (
            daemonRpcErrorCode(error) !== "TURN_IN_PROGRESS" &&
            !isTurnBusyRejection(error)
          ) {
            throw error;
          }
          busyRejection = true;
          busyMessage = error instanceof Error ? error.message : String(error);
        }
        if (busyRejection && turn.modelVerbosity !== undefined && this.#responseDetailAvailable()) {
          recheckVerbosityOnRetry = true;
        }
        if (!this.#ownsTurn(turn)) return;
        if (busyRejection && !turn.cancelRequested && Date.now() - lastReviewCheckAt >= 5_000) {
          reviewLookup ??= this.#pendingReviewCallsAfterShutdown(setup.client, turn.sessionId, sendDeadline);
          const calls = await settledWithin(reviewLookup,
            Math.min(REVIEW_LOOKUP_WAIT_MS, sendDeadline - Date.now()));
          if (calls !== undefined) reviewLookup = undefined;
          lastReviewCheckAt = Date.now();
          if (!this.#ownsTurn(turn)) return;
          if (calls !== undefined && calls.length > 0) {
            this.#pushTurnError(turn, "RUN_EFFECT_REVIEW_REQUIRED", false,
              `${safeTurnFailureMessage(busyMessage)}. An unknown tool outcome needs review (${calls.join(", ")}). ` +
              "Review the call, then enter /resolve <call-id> <confirmed_committed|confirmed_no_effect|remains_unknown> in the message box.");
            return;
          }
        }
        if (
          busyRejection &&
          (turn.cancelRequested || Date.now() >= sendDeadline)
        ) {
          this.#pushTurnError(
            turn,
            "TURN_IN_PROGRESS",
            true,
            "The daemon reports that this session already has an active turn",
          );
          // Show the turn that refused us: the snapshot names the live turn,
          // and the session view then carries its Stop control.
          void this.#adoptLiveTurnFromDaemon(setup.client, turn.sessionId);
          return;
        }
        await delay(1500);
      }
      // Core has the first message, and the name with it.
      this.#personNotes.delete(turn.sessionId);
      // And the names of the Desktop tools it had loaded, when they were due as the
      // message was made. An attachment made since (a revival during the send, whose
      // retry keeps the same message) leaves them due for the next one.
      this.#desktopTools.reloadDelivered(turn.sessionId, toolReload);
      this.#toolLoads.record(turn.sessionId, desktopToolsNamedIn(turn.modelContent ?? turn.content));
      if (!this.#ownsTurn(turn)) return;
      const dynamicResult = sendResult;
      if (typeof dynamicResult.messageId === "string") {
        turn.daemonMessageId = dynamicResult.messageId;
      }
      if (typeof dynamicResult.turnId === "string") {
        this.#setTurnId(turn, dynamicResult.turnId);
      }

      // Protocol 1.2 returns durable disposition and terminal metadata. Prefer
      // that authoritative response when present; the observer promise remains
      // the compatibility path for servers that finish only by notification.
      const responseTerminal = daemonTerminalFromResult(dynamicResult);
      const terminal =
        dynamicResult.disposition === "duplicate"
          ? await this.#reconcileDuplicateTurn(turn, dynamicResult)
          : responseTerminal !== null
            ? responseTerminal
            : // Protocol 1.0/1.1 acknowledges a send with just
              // {messageId, acceptedAt}: the turn is only finished when the
              // observer says so. Treating the ack as terminal ended turns
              // before the model answered, which fragmented the reply into
              // separate bubbles and dropped permission requests (their
              // identity no longer matched an active turn).
              await turn.terminalPromise;
      if (!this.#ownsTurn(turn)) return;
      if (process.env.AGENC_DESKTOP_TIMELINE === "1") turn.terminal = terminal;
      const terminalCode =
        turn.cancelRequested && terminal.code === 0 ? 130 : terminal.code;
      // A durable RPC terminal may arrive without its live turn_failed
      // notification. Preserve its explicit reason, never mistake buffered
      // assistant output (the finalMessage fallback) for an error message.
      const terminalFailure = toUiTerminalFailure({
        ...terminal,
        code: terminalCode,
      });
      if (terminalFailure !== null) this.#pushTurnEvent(turn, terminalFailure);

      if (turn.imagineUsed && sessionCwd !== null) {
        // Final sweep: let the last write settle, then take everything.
        await delay(500);
        await this.#scanImagineDir(
          turn,
          sessionCwd,
          turnStartMs,
          0,
        );
        if (turn.turnId !== undefined) {
          try {
            await this.#generatedMedia.add(turn.sessionId, turn.turnId, sessionCwd, [...turn.pushedMedia]);
          } catch (error) {
            console.error(`[daemon-bridge] could not save generated media: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }

      const usage = await this.usage(turn.sessionId).catch(() => null);
      this.#push({
        kind: "turn-result",
        sessionId: turn.sessionId,
        operationId: turn.operationId,
        clientMessageId: turn.clientMessageId,
        ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
        result: {
          stopReason:
            terminalCode === 0
              ? "completed"
              : terminalCode === 130
                ? "stopped"
                : "errored",
          exitCode: terminalCode,
          finalMessage: terminal.message ?? turn.assistantOutput.trimEnd(),
          ...(usage !== null ? { usage } : {}),
        } satisfies TurnResultInfo,
      });
    } catch (error) {
      if (!this.#ownsTurn(turn)) return;
      if (this.#pushCancelledRequestOutcome(turn, error)) return;
      const message = error instanceof Error ? error.message : String(error);
      const daemonCode = daemonRpcErrorCode(error);
      this.#pushTurnError(
        turn,
        turn.cancelRequested
          ? "TURN_STOP_FAILED"
          : (daemonCode ?? "PROMPT_FAILED"),
        daemonCode === "TURN_IN_PROGRESS" || isRetryablePromptError(message),
        message,
      );
    } finally {
      this.#finishTurn(turn);
    }
  }

  /** Daemon speaks protocol 1.0/1.1 (no ifBusy, no durable identities). */
  #legacySendMode = false;

  /**
   * The turn's checkpoint exists (or was given up): its tool calls may run. On
   * the control connection, which a streaming turn never blocks. Core keeps a
   * release that comes before the turn, and a lost one ends its hold after 30 s.
   */
  async #releaseTurnTools(sessionId: string, clientMessageId: string): Promise<void> {
    // Core keeps holds by message id, so any id it knows for the chat will do; the
    // live one is read now, after a resume the send loop may have made. A refused
    // release (overload, a reconnect) is tried again before Core's 30 s timeout.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await delay(300);
      const client = this.#client;
      if (client === null) continue;
      const request = client.request.bind(client) as unknown as (method: string, params: JsonObject) => Promise<JsonObject>;
      const liveId = this.#liveIdByOriginal.get(sessionId) ?? sessionId;
      try { await request("session.releaseTools", { sessionId: liveId, clientMessageId }); return; }
      catch { /* tried again below */ }
    }
  }

  async #sendMessage(
    client: AgencClient,
    turn: ActiveTurnOperation,
  ): Promise<JsonObject> {
    const base = {
      sessionId: turn.sessionId,
      content: turn.modelContent ?? turn.content,
      clientMessageId: turn.clientMessageId,
      metadata: {
        agencDesktopOperationId: turn.operationId,
        agencDesktopClientMessageId: turn.clientMessageId,
        ...(turn.modelContent !== undefined
          ? { displayUserMessage: turn.visibleUserMessage }
          : turn.displayUserMessage !== undefined
            ? { displayUserMessage: turn.displayUserMessage }
            : {}),
      },
      // Timeline: live shell output and per-turn changes, only from a Core
      // that advertised them on this connection. Nothing with the switch off.
      ...timelinePromptFields(timelineSupport(client.serverCapabilities)),
      // Sent before the checkpoint ends: Core holds the turn's tool calls until it does.
      ...(turn.holdTools === true ? { holdToolsUntilReleased: true } : {}),
    };
    // Before the turn: a new chat, a chat reopened after a relaunch and a
    // chat whose mode changed all get the rule their mode needs.
    await this.#syncShellAsk(client, turn.sessionId);
    try {
      // Protocol 1.2 rejects cross-client overlap atomically. Never retry a
      // rejected `ifBusy` field as an unguarded legacy send: that would queue
      // this prompt behind a co-driver turn and recreate the invisible-run
      // race this admission contract exists to prevent.
      return await client.request(DAEMON_METHOD.messageSend, {
        ...base,
        ifBusy: "reject",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/does not accept param ['"]ifBusy['"]/i.test(message)) throw error;
      // Protocol 1.0/1.1: no atomic overlap rejection. The app's own turn
      // coordinator already admits one turn per session, so a plain send
      // is safe for the sessions this app drives; only a co-driver on the
      // same session could still overlap, which we cannot detect here.
      if (!this.#legacySendMode) {
        this.#legacySendMode = true;
        console.log(
          "[daemon-bridge] protocol 1.0/1.1 daemon: legacy sends guarded by the local turn coordinator, notifications correlated by session",
        );
      }
      const result = await client.request(DAEMON_METHOD.messageSend, base);
      // No durable user marker arrives on this protocol; the send ack is
      // the observation, otherwise every later event is gated out.
      turn.messageObserved = true;
      return result;
    }
  }

  async #reconcileDuplicateTurn(
    turn: ActiveTurnOperation,
    sendResult: JsonObject,
  ): Promise<{ readonly code: number; readonly message?: string }> {
    // A duplicate may not replay its already-emitted user_message. From this
    // point the daemon has proven the clientMessageId, so correlate subsequent
    // events while the authoritative snapshot closes the earlier gap.
    turn.messageObserved = true;
    const snapshot = await this.transcript(turn.sessionId);
    if (snapshot.schemaVersion !== 2) {
      throw new Error(
        "Daemon acknowledged a duplicate message but cannot provide an identity-safe transcript",
      );
    }
    const duplicateTurnId =
      turn.turnId ??
      snapshot.entries.find(
        (entry) =>
          entry.role === "user" &&
          entry.clientMessageId === turn.clientMessageId,
      )?.turnId;
    if (duplicateTurnId === undefined) {
      throw new Error(
        "Daemon acknowledged a duplicate message without a correlatable turn identity",
      );
    }
    this.#setTurnId(turn, duplicateTurnId);
    if (snapshot.activeTurn !== undefined) {
      throw new Error(
        snapshot.activeTurn.turnId === duplicateTurnId
          ? "The prior submission is still active and has no durable terminal outcome"
          : "Duplicate-message reconciliation found a different active daemon turn",
      );
    }

    const duplicateEntries = snapshot.entries.filter(
      (entry) =>
        entry.turnId === duplicateTurnId ||
        entry.clientMessageId === turn.clientMessageId,
    );
    for (const entry of duplicateEntries) {
      this.#pushTurnEvent(turn, {
        type:
          entry.role === "user"
            ? "user_message_committed"
            : "message_committed",
        text: entry.text,
        messageId: entry.id,
        ...(entry.commitEventId !== undefined
          ? { eventId: entry.commitEventId }
          : entry.eventId !== undefined
            ? { eventId: entry.eventId }
            : {}),
        ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {}),
        ...(snapshot.runId !== undefined ? { runId: snapshot.runId } : {}),
        ...(snapshot.historyEpoch !== undefined
          ? { historyEpoch: snapshot.historyEpoch }
          : {}),
        ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
        ...(entry.clientMessageId !== undefined
          ? { clientMessageId: entry.clientMessageId }
          : {}),
      });
    }

    const terminal = isJsonObject(sendResult.terminal)
      ? sendResult.terminal
      : null;
    if (
      sendResult.duplicateState !== "completed" ||
      terminal === null ||
      (terminal.code !== 0 && terminal.code !== 1 && terminal.code !== 130) ||
      (terminal.message !== undefined && typeof terminal.message !== "string")
    ) {
      throw new Error(
        "The prior submission has no durable terminal outcome; refusing to guess its result",
      );
    }
    const finalMessage = duplicateEntries
      .filter((entry) => entry.role === "assistant")
      .at(-1)?.text;
    return {
      code: terminal.code,
      ...(typeof terminal.message === "string"
        ? { message: terminal.message }
        : finalMessage !== undefined
          ? { message: finalMessage }
          : {}),
    };
  }

  /**
   * Rollback: takes a live Core session's conversation back to before the
   * prompt sent with `clientMessageId` (Core's `session.rewindConversationToMessage`,
   * the TUI's rewind). Only when this Core advertised the method in
   * `daemon.methods`. Core counts prompts, so the prompt's place among the
   * transcript's user messages is what is sent. Sent on the main connection,
   * like setSessionModel; Core refuses it while a turn runs.
   */
  async rewindConversation(sessionId: string, clientMessageId: string): Promise<{ ok: boolean; message?: string }> {
    const client = this.#requireClient();
    if (!coreAdvertisesMethod(client.serverCapabilities, NON_PUBLIC_DAEMON_METHOD.sessionRewindConversation)) {
      return { ok: false, message: "This AgenC Core cannot take a conversation back." };
    }
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    await this.resumeSession(sessionId);
    const userEntries = async () => this.#messageAliases.apply(sessionId,
      normalizeTranscriptV2(sessionId, await dynamicRequest(DAEMON_METHOD.sessionTranscriptV2, { sessionId })))
      .entries.filter(entry => entry.role === "user");
    const before = await userEntries();
    const ordinal = before.findIndex(entry => entry.clientMessageId === clientMessageId);
    if (ordinal < 0) return { ok: false, message: "That message is no longer in this conversation." };
    const result = await dynamicRequest(NON_PUBLIC_DAEMON_METHOD.sessionRewindConversation, { sessionId, messageOrdinal: ordinal });
    if (result.ok !== true) {
      return { ok: false, message: typeof result.message === "string" ? result.message : "Core did not take the conversation back." };
    }
    // Core hands the kept messages back as new entries without their ids: remember which they are.
    const after = await userEntries().catch(() => []);
    const pairs: (readonly [string, string])[] = [];
    for (let index = 0; index < Math.min(ordinal, after.length); index += 1) {
      const kept = before[index]!.clientMessageId;
      if (kept !== undefined && after[index]!.clientMessageId === undefined) pairs.push([after[index]!.id, kept]);
    }
    this.#messageAliases.set(sessionId, pairs);
    return { ok: true };
  }

  /**
   * Compact (the chat look): Core's `session.compact`, the TUI's /compact, for
   * one Core chat, only when this Core advertised it. Refused here while this
   * app runs a turn in the chat, as Core refuses it mid-turn. Sent on the
   * chat's own connection: it runs a model call over the whole conversation,
   * and on the main connection every other chat's request would wait behind
   * it. A prompt sent meanwhile in this chat waits for it, which is right.
   */
  async compactSession(sessionId: string): Promise<CompactSessionResult> {
    const client = this.#requireClient();
    if (!compactSupported(client.serverCapabilities)) {
      return { ok: false, code: "UNSUPPORTED", message: "This AgenC Core cannot compact a chat." };
    }
    if (this.#activeTurns.get(sessionId) !== undefined) {
      return { ok: false, code: "TURN_IN_PROGRESS", message: COMPACT_DURING_TURN };
    }
    try {
      await this.resumeSession(sessionId);
      const turnClient = await this.#turnClientFor(sessionId);
      const request = turnClient.request.bind(turnClient) as unknown as (
        method: string,
        params: JsonObject,
      ) => Promise<JsonObject>;
      // A reopened chat runs under a new live id; Core answers for that one.
      const result = await request(DAEMON_METHOD.sessionCompact, { sessionId: this.#liveId(sessionId) });
      if (result.ok === true) {
        return {
          ok: true,
          ...(typeof result.tokensBefore === "number" ? { tokensBefore: result.tokensBefore } : {}),
          ...(typeof result.tokensAfter === "number" ? { tokensAfter: result.tokensAfter } : {}),
        };
      }
      const code = typeof result.code === "string" && result.code.length > 0 ? result.code : "FAILED";
      const said = typeof result.message === "string" ? result.message : "";
      // The chat's notice says Core's sentence without its attempt ID; the main log keeps the whole text.
      if (said.length > 0) console.error(`[daemon-bridge] compact on ${sessionId} refused (${code}): ${said.slice(0, 2_000)}`);
      return {
        ok: false,
        code,
        message: code === "ACTIVE_TURN" ? COMPACT_DURING_TURN
          : withoutAttemptId(said) || "Core did not compact the chat.",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/method not found|not implemented|unknown (daemon )?method/i.test(message)) {
        return { ok: false, code: "UNSUPPORTED", message: "This AgenC Core cannot compact a chat." };
      }
      console.error(`[daemon-bridge] compact on ${sessionId} failed: ${message.slice(0, 2_000)}`);
      return { ok: false, code: "FAILED", message: safeTurnFailureMessage(message) };
    }
  }

  /** Rollback: where the message ids of Core's rewound transcripts are kept (app data). */
  useMessageAliasFile(file: string): void {
    this.#messageAliases = new MessageAliases(file);
    this.#rollbackAliases = true;
  }
  #messageAliases = new MessageAliases(null);
  #rollbackAliases = false;

  /**
   * Change the model of a LIVE session (the daemon's `session.setModel`, the
   * same seam the TUI's `/model` uses). Deliberately sent on the main
   * connection: `session.setModel` is not a priority-lane method, so on the
   * session's own turn connection it would queue behind the very turn it is
   * meant to interrupt.
   */
  async setSessionModel(
    request: SetSessionModelRequest,
  ): Promise<SetSessionModelResult> {
    const client = this.#requireClient();
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    // A cold transcript restore attaches on a separate connection. Wait for
    // that same single-flight resume before changing its runtime settings.
    // A failed attachment is not a refusal of the requested model.
    const generation = this.#turnClientGeneration;
    await this.resumeSession(request.sessionId, request.expectedLightMode);
    if (generation !== this.#turnClientGeneration || client !== this.#client) {
      throw new Error("Session connection changed before the model could be restored.");
    }
    try {
      const result = await dynamicRequest(NON_PUBLIC_DAEMON_METHOD.sessionSetModel, {
        sessionId: request.sessionId,
        model: request.model,
        ...(request.provider !== undefined
          ? { provider: request.provider }
          : {}),
      });
      const summary =
        typeof result.summary === "string" && result.summary.length > 0
          ? result.summary
          : `Model switched to "${request.model}".`;
      const sameSession = result.sessionId === request.sessionId;
      if (result.applied === true) this.#forgetSessionEffort(request.sessionId);
      return {
        applied: result.applied === true,
        summary,
        ...(sameSession && typeof result.provider === "string" ? { provider: result.provider } : {}),
        ...(sameSession && typeof result.model === "string" ? { model: result.model } : {}),
        ...(sameSession && typeof result.runtimeSettingsEventId === "string" ? { runtimeSettingsEventId: result.runtimeSettingsEventId } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        /method not found|not implemented|unknown (daemon )?method/i.test(
          message,
        )
      ) {
        return {
          applied: false,
          unsupported: true,
          summary:
            "This daemon cannot change the model of a running session. " +
            "Fork the session to start on the new model.",
        };
      }
      // A connection/resume failure is not an authoritative model refusal.
      // Let the restore caller retain its saved choice and retry on next open.
      throw error;
    }
  }

  /**
   * Change the permission mode of a LIVE session. Plan mode is a real
   * PermissionMode in core, so this is the only honest way to enter it:
   * the alternative was rewriting the app's saved default, which quietly
   * changed what every future session would start with.
   */
  async setSessionPermissionMode(
    request: SetSessionPermissionRequest,
  ): Promise<SetSessionModelResult> {
    assertCorePermission(request.mode, process.platform);
    const client = this.#requireClient();
    const generation = this.#turnClientGeneration;
    const liveId = this.#liveId(request.sessionId);
    const dynamicRequest = client.request.bind(client) as unknown as (
      method: string,
      params: JsonObject,
    ) => Promise<JsonObject>;
    const switchState: PermissionSwitch = { requestedAt: Date.now(), eventDuringRequest: false, undatedEvent: false };
    this.#permissionSwitches.set(request.sessionId, switchState);
    try {
      const result = await dynamicRequest(NON_PUBLIC_DAEMON_METHOD.sessionSetPermissionMode, {
        sessionId: request.sessionId,
        mode: request.mode,
        // A live switch to bypass needs explicit operator consent for the
        // session's exact cwd; the user picking bypass from the permission
        // menu IS that consent. Without this field the daemon refuses:
        // "Switching to bypassPermissions requires explicit consent".
        ...(request.mode === "bypassPermissions"
          ? { bypassAuthority: "operator_tool_approval" }
          : {}),
      });
      const applied = result.applied !== false;
      const mode = permissionModeFromCore(result.mode);
      if (mode !== undefined && generation === this.#turnClientGeneration
        && this.#liveId(request.sessionId) === liveId
        && this.#permissionSwitches.get(request.sessionId) === switchState) {
        switchState.repliedAt = Date.now();
        switchState.replyMode = mode;
        if (switchState.eventDuringRequest) {
          // The reply does not identify the settings event it applied. Read
          // Core's current mode after the reply, on the free control lane.
          await this.#readSessionPermission(client, request.sessionId, () => permissionSwitchFallback(switchState));
        } else {
          this.#publishSessionPermission(request.sessionId, mode);
        }
      } else if (this.#permissionSwitches.get(request.sessionId) === switchState) {
        this.#permissionSwitches.delete(request.sessionId);
      }
      // The daemon reports `applied: false` when the live mode already matches,
      // and the fallback used to announce a change either way. A caller acting
      // on that summary believes it switched something it did not.
      const summary =
        typeof result.summary === "string" && result.summary.length > 0
          ? result.summary
          : applied
            ? `Permission mode set to ${request.mode}.`
            : `Permission mode was already ${request.mode}.`;
      return { applied, summary };
    } catch (error) {
      if (this.#permissionSwitches.get(request.sessionId) === switchState) {
        this.#permissionSwitches.delete(request.sessionId);
      }
      const message = error instanceof Error ? error.message : String(error);
      if (
        /method not found|not implemented|unknown (daemon )?method/i.test(
          message,
        )
      ) {
        return {
          applied: false,
          unsupported: true,
          summary:
            "This daemon cannot change the permission mode of a running " +
            "session. Start a new session in that mode instead.",
        };
      }
      return { applied: false, summary: message };
    }
  }

  async cancelTurn(request: CancelTurnRequest): Promise<CancelTurnResult> {
    if (
      !isJsonObject(request) ||
      typeof request.sessionId !== "string" ||
      typeof request.operationId !== "string"
    ) {
      return {
        accepted: false,
        sessionId:
          isJsonObject(request) && typeof request.sessionId === "string"
            ? request.sessionId
            : "",
        operationId:
          isJsonObject(request) && typeof request.operationId === "string"
            ? request.operationId
            : "",
        code: "NO_ACTIVE_TURN",
        message: "Cancel request must identify a session and operation",
      };
    }
    if (isDaemonStartedTurnOperationId(request.operationId)) {
      return this.#cancelDaemonStartedTurn(request);
    }
    const classified = this.#activeTurns.classifyCancel(request);
    const turn = classified.turn;
    if (turn === undefined) return classified.result;

    turn.cancelRequested = true;
    this.#setTurnPhase(turn, "stopping");
    if (!turn.dispatched) return classified.result;
    // Until our user_message and turn_started identities are observed, a
    // session-wide cancel could stop a co-driver's turn. Defer safely.
    if (!turn.messageObserved || turn.turnId === undefined) {
      return classified.result;
    }
    try {
      await this.#requestTurnCancel(turn);
      return classified.result;
    } catch (error) {
      const failure = this.#handleTurnCancelFailure(turn, error);
      return {
        accepted: false,
        sessionId: turn.sessionId,
        operationId: turn.operationId,
        code: failure.unsupported
          ? "CANCEL_UNSUPPORTED"
          : "CANCEL_FAILED",
        message: failure.message,
      };
    }
  }

  #ownsTurn(turn: ActiveTurnOperation): boolean {
    return this.#activeTurns.get(turn.sessionId) === turn;
  }

  #activeTurnInfo(turn: ActiveTurnOperation): ActiveTurnInfo {
    return {
      sessionId: turn.sessionId,
      operationId: turn.operationId,
      clientMessageId: turn.clientMessageId,
      ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
      phase: turn.phase,
      startedAt: turn.startedAt,
      permissionRequestIds: [...turn.permissionRequestIds],
      elicitationRequestIds: [...turn.elicitationRequestIds],
    };
  }

  #emitTurnState(turn: ActiveTurnOperation): void {
    if (!this.#ownsTurn(turn)) return;
    this.#push({ kind: "turn-state", turn: this.#activeTurnInfo(turn) });
  }

  #setTurnPhase(turn: ActiveTurnOperation, phase: ActiveTurnPhase): void {
    if (!this.#ownsTurn(turn)) return;
    if (phase === "awaiting_user" && turn.providerWaitTimer) {
      clearTimeout(turn.providerWaitTimer);
      delete turn.providerWaitTimer;
      delete turn.providerPauseAt;
    }
    turn.phase = phase;
    this.#emitTurnState(turn);
  }

  #setTurnId(turn: ActiveTurnOperation, turnId: string): void {
    if (turnId.length === 0 || !this.#ownsTurn(turn)) return;
    if (turn.turnId !== undefined && turn.turnId !== turnId) return;
    const changed = turn.turnId === undefined;
    turn.turnId = turnId;
    if (changed) this.#emitTurnState(turn);
  }

  #refreshTurnPhase(turn: ActiveTurnOperation): void {
    if (!this.#ownsTurn(turn) || turn.phase === "stopping") return;
    const awaiting =
      turn.permissionRequestIds.size > 0 || turn.elicitationRequestIds.size > 0;
    this.#setTurnPhase(
      turn,
      awaiting
        ? "awaiting_user"
        : turn.turnId === undefined
          ? "submitting"
          : "streaming",
    );
  }

  /**
   * Spawn prompts already delivered to the renderer, by session. A teammate's
   * status arrives many times per turn and Core repeats the full spawn prompt
   * (4 KB on average) on each one; the renderer keeps the prompt from the
   * first status it merges, so later ones travel without it. Trimming starts
   * only once the owning tool call and one prompt-bearing status have both
   * gone out, in that order; when the renderer hydrates, the prompt marks are
   * forgotten so each teammate's next status carries its prompt once more.
   */
  readonly #agentPromptsSent = new Map<string, Set<string>>();

  #withoutRepeatedAgentPrompt(sessionId: string, event: UiTurnEvent): UiTurnEvent {
    if (event.type === "tool_call") {
      this.#agentPromptKeys(sessionId).add(`call:${event.requestId}`);
      return event;
    }
    if (event.type !== "agent_status" || event.prompt === undefined) return event;
    const keys = this.#agentPromptKeys(sessionId);
    if (!keys.has(`call:${event.requestId}`)) return event;
    if (!keys.has(`prompt:${event.requestId}`)) {
      keys.add(`prompt:${event.requestId}`);
      return event;
    }
    const { prompt: _prompt, ...rest } = event;
    return rest;
  }

  #agentPromptKeys(sessionId: string): Set<string> {
    let keys = this.#agentPromptsSent.get(sessionId);
    // Bounded: a very long session forgets and resends a prompt once, which
    // the renderer merges without harm.
    if (keys === undefined || keys.size > 4_000) {
      keys = new Set();
      this.#agentPromptsSent.set(sessionId, keys);
    }
    return keys;
  }

  #pushTurnEvent(turn: ActiveTurnOperation, event: UiTurnEvent): void {
    if (!this.#ownsTurn(turn)) return;
    this.#push({
      kind: "turn-event",
      sessionId: turn.sessionId,
      operationId: turn.operationId,
      clientMessageId: turn.clientMessageId,
      ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
      event: this.#withoutRepeatedAgentPrompt(turn.sessionId, event),
    });
  }

  #pushTurnError(
    turn: ActiveTurnOperation,
    code: string,
    retryable: boolean,
    message: string,
  ): void {
    // Renderer banners vanish with the window; the app log keeps the
    // reason a turn failed diagnosable after the fact.
    const safeMessage = safeTurnFailureMessage(message);
    // Core names a turn once it takes the prompt. Without a turn id the
    // daemon stopped before Core took it: a failed send, not an interruption.
    const publicMessage = safeMessage === DAEMON_STOPPED_TURN_NOTICE && turn.turnId === undefined
      ? DAEMON_STOPPED_BEFORE_SEND
      : safeMessage;
    console.error(
      `[daemon-bridge] turn error ${code} on ${turn.sessionId}: ${publicMessage.slice(0, 300)}`,
    );
    this.#push({
      kind: "turn-error",
      sessionId: turn.sessionId,
      operationId: turn.operationId,
      clientMessageId: turn.clientMessageId,
      ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
      code,
      retryable,
      message: publicMessage,
    });
  }

  #pushCancelledRequestOutcome(turn: ActiveTurnOperation, error: unknown): boolean {
    const cause = error instanceof DesktopToolAttachError ? error.cause : error;
    if (daemonRpcErrorCode(cause) !== "REQUEST_CANCELLED") return false;
    if (turn.cancelRequested) {
      this.#push({
        kind: "turn-result",
        sessionId: turn.sessionId,
        operationId: turn.operationId,
        clientMessageId: turn.clientMessageId,
        ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
        result: {
          stopReason: "stopped",
          exitCode: 130,
          finalMessage: turn.assistantOutput.trimEnd(),
        },
      });
    } else {
      this.#pushTurnError(
        turn,
        "REQUEST_CANCELLED",
        true,
        "The request was cancelled before the agent answered. Send the message again.",
      );
    }
    return true;
  }

  #pushStoppedBeforeDispatch(turn: ActiveTurnOperation): void {
    this.#push({
      kind: "turn-result",
      sessionId: turn.sessionId,
      operationId: turn.operationId,
      clientMessageId: turn.clientMessageId,
      result: {
        stopReason: "stopped",
        exitCode: 130,
        finalMessage: "",
      },
    });
  }

  #finishTurn(turn: ActiveTurnOperation): void {
    if (this.#activeTurns.release(turn)) this.#cleanUpFinishedTurn(turn);
  }

  #cleanUpFinishedTurn(turn: ActiveTurnOperation): void {
    clearTimeout(turn.providerWaitTimer);
    turn.resolveTerminal({ code: 1, message: "Turn ownership released" });
    this.#resolveOperationBlockers(turn, "turn ended");
    if (turn.turnId !== undefined) this.#retireOwnerConsentForTurn(turn.sessionId, turn.turnId);
    void this.refresh();
  }

  #resolveOperationBlockers(turn: ActiveTurnOperation, reason: string): void {
    for (const [pendingId, entry] of this.#pendingPermissions) {
      if (
        entry.sessionId !== turn.sessionId ||
        entry.operationId !== turn.operationId
      ) {
        continue;
      }
      this.#pendingPermissions.delete(pendingId);
      const decision = { behavior: "deny", reason } as const;
      entry.resolve(decision);
      this.#push({ kind: "permission-resolved", pendingId, decision });
    }
    for (const [pendingId, entry] of this.#pendingElicitations) {
      if (
        entry.sessionId !== turn.sessionId ||
        entry.operationId !== turn.operationId
      ) {
        continue;
      }
      this.#pendingElicitations.delete(pendingId);
      entry.resolve(null);
      this.#push({ kind: "elicitation-resolved", pendingId });
    }
    turn.permissionRequestIds.clear();
    turn.elicitationRequestIds.clear();
  }

  async #requestTurnCancel(turn: ActiveTurnOperation): Promise<void> {
    if (turn.cancelSent || turn.turnId === undefined || !this.#ownsTurn(turn)) {
      return;
    }
    const client = this.#turnClients.get(turn.sessionId);
    if (client === undefined) {
      throw new Error("Turn connection closed before cancellation");
    }
    turn.cancelSent = true;
    const base = {
      sessionId: turn.sessionId,
      reason: "cancelled from AgenC Desktop",
    };
    try {
      const result = await client.request(DAEMON_METHOD.sessionCancelTurn, {
        ...base,
        expectedTurnId: turn.turnId,
      });
      this.#cancellationIsStale(turn, result as JsonObject);
    } catch (error) {
      // `expectedTurnId` scopes the cancel to our own turn so a shared
      // session cannot have someone else's work stopped. Daemons before
      // protocol 1.2 reject the param outright, which used to leave Stop
      // doing nothing at all. Retry unscoped, but only while this turn is
      // still the session's active one as far as we are concerned: that is
      // the turn whose stream we are reading, so it is the one that stops.
      if (expectedTurnIdUnsupported(error) && this.#ownsTurn(turn)) {
        try {
          const result = await client.request(
            DAEMON_METHOD.sessionCancelTurn,
            base,
          );
          this.#cancellationIsStale(turn, result as JsonObject);
          return;
        } catch (retryError) {
          turn.cancelSent = false;
          throw retryError;
        }
      }
      turn.cancelSent = false;
      throw error;
    }
  }

  #handleTurnCancelFailure(
    turn: ActiveTurnOperation,
    error: unknown,
  ): { readonly unsupported: boolean; readonly message: string } {
    const detail = error instanceof Error ? error.message : String(error);
    const unsupported = expectedTurnIdUnsupported(error);
    const message = unsupported
      ? "This daemon cannot safely stop an identity-scoped turn. Upgrade AgenC and try again."
      : `The turn could not be stopped safely: ${detail}`;
    if (this.#ownsTurn(turn)) {
      turn.cancelRequested = false;
      turn.cancelSent = false;
      this.#refreshTurnPhase(turn);
      this.#pushTurnEvent(turn, { type: "status", text: message });
    }
    return { unsupported, message };
  }

  #cancellationIsStale(
    turn: ActiveTurnOperation,
    result: JsonObject,
  ): boolean {
    const activeTurnId =
      typeof result.activeTurnId === "string" ? result.activeTurnId : undefined;
    const stale = cancellationResultIsStale(turn.turnId ?? "", result);
    if (!stale) return false;
    this.#pushTurnError(
      turn,
      "TURN_CANCEL_STALE",
      true,
      activeTurnId === undefined
        ? "The turn ended or changed before it could be stopped; resynchronizing"
        : "A newer daemon turn is active; the stale stop request was not applied",
    );
    this.#finishTurn(turn);
    return true;
  }

  /** Timeline: each turn's diff from Core's workspace snapshot, read per file. */
  readonly #turnDiffs = new Map<string, string>();

  /**
   * Timeline: Core's per-turn usage, changes and failure advice. They name
   * their turn, so they go to the renderer with that turn id whoever owns
   * the turn here; the chat's own events are untouched.
   */
  #forwardTimelineSideEvent(sessionId: string, turn: ActiveTurnOperation | undefined, message: JsonObject): void {
    const side = timelineSideEvent(message);
    if (side === null) return;
    if (side.diff !== undefined) {
      const key = `${sessionId}\u0000${side.turnId}`;
      this.#turnDiffs.delete(key);
      this.#turnDiffs.set(key, side.diff);
      // A bounded memory: the latest turns' diffs only.
      while (this.#turnDiffs.size > TURN_DIFFS_KEPT) {
        this.#turnDiffs.delete(this.#turnDiffs.keys().next().value!);
      }
    }
    const owned = turn !== undefined && turn.turnId === side.turnId;
    this.#push({
      kind: "turn-event",
      sessionId,
      ...(owned ? { operationId: turn.operationId, clientMessageId: turn.clientMessageId } : {}),
      turnId: side.turnId,
      event: side.event,
    }, side.diff);
  }

  /** The chat look: keeps (or, with null, forgets) the rows a compaction took out of this chat's transcript. */
  keepEarlierTurns(sessionId: string, record: unknown): Promise<void> {
    return this.#earlierTurns?.keep(sessionId, record) ?? Promise.resolve();
  }

  /**
   * The chat look: a snapshot of this chat with the rows a compaction took out
   * of it, for the epoch they lead into. A chat moved to another agent keeps
   * them above the compaction line.
   */
  withEarlierTurns(snapshot: TranscriptSnapshot): Promise<TranscriptSnapshot> {
    return this.#earlierTurns?.attach(snapshot) ?? Promise.resolve(snapshot);
  }

  /** One file's diff from a turn's workspace snapshot, or null when Core kept none. */
  async turnFileDiff(sessionId: string, turnId: string, path: string, includeTurnWork = false): Promise<string | null> {
    const diff = this.#turnDiffs.get(`${sessionId}\u0000${turnId}`);
    if (diff !== undefined) return fileDiffOf(diff, path);
    return includeTurnWork && this.#turnHistory ? this.#turnHistory.fileDiff(sessionId, turnId, path) : null;
  }

  #observeTurnNotification(
    sessionId: string,
    client: AgencClient,
    message: JsonObject,
  ): void {
    const turn = this.#activeTurns.get(sessionId);
    recordRawTurnMessage(message);
    this.#forwardTimelineSideEvent(sessionId, turn, message);
    const raw = inspectTurnNotification(message);
    const event = promptEventFromNotification(message);
    if (raw.method === "event.session_event" && raw.eventType === "session_usage" &&
        this.#turnClients.get(sessionId) === client) {
      this.#sessionBills.delete(sessionId);
      const { inputTokens, outputTokens, totalTokens, costUsd, billedEstimateUsd, hasUnknownCost,
        hasMissingDispatchTime, models, cachedInputTokens, cacheInputTokens, cacheUnreportedCalls } = raw.payload ?? {};
      if (typeof inputTokens === "number" && typeof outputTokens === "number" && typeof totalTokens === "number" &&
          [inputTokens, outputTokens, totalTokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
        const complete = cacheUnreportedCalls === 0 && cacheInputTokens === inputTokens && inputTokens > 0 &&
          typeof cachedInputTokens === "number" && Number.isSafeInteger(cachedInputTokens) &&
          cachedInputTokens >= 0 && cachedInputTokens <= inputTokens;
        const priced = hasUnknownCost === false && typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd >= 0;
        const billed = priced && hasMissingDispatchTime !== true && typeof billedEstimateUsd === "number" &&
          billedEstimateUsd >= 0 && billedEstimateUsd <= costUsd;
        this.#sessionBills.set(sessionId, {
          client, inputTokens, outputTokens, totalTokens,
          ...(Array.isArray(models) ? { native: models.length > 0 && models.every(row => row?.provider === "deepseek") } : {}),
          ...(priced ? { costUsd } : {}),
          ...(billed ? { billedEstimateUsd } : {}),
          ...(complete ? { cacheHitRate: cachedInputTokens / inputTokens } : {}),
        });
      }
    }
    if (raw.eventType === "run_runtime_settings_changed" && this.#turnClients.get(sessionId) === client) {
      const effort = coreSessionEffort(raw.payload);
      if (effort !== undefined) this.#publishSessionEffort(sessionId, effort);
      else if (raw.payload?.reasoningEffort === null) this.#forgetSessionEffort(sessionId);
      const verbosity = coreSessionVerbosity(raw.payload);
      if (verbosity !== undefined) this.#publishSessionVerbosity(sessionId, verbosity);
      // Core reports the whole overlay whatever the reason, and some changes
      // start in Core: an approved plan leaves plan mode without the chip.
      // Publishing only records Core's mode; nothing is sent back to Core.
      const mode = permissionModeFromCore(raw.payload?.permissionMode);
      if (mode !== undefined) {
        const changedAt = typeof raw.payload?.changedAt === "string" ? Date.parse(raw.payload.changedAt) : Number.NaN;
        const switchState = this.#permissionSwitches.get(sessionId);
        if (switchState === undefined) {
          this.#publishSessionPermission(sessionId, mode);
        } else if (Number.isFinite(changedAt) && changedAt < switchState.requestedAt - this.#permissionOrderingSlackMs) {
          // This event predates the switch by enough to rule out an overlap.
        } else {
          notePermissionEvent(switchState, mode, changedAt);
          if (switchState.repliedAt === undefined) {
            switchState.eventDuringRequest = true;
            this.#publishSessionPermission(sessionId, mode);
          } else if (!Number.isFinite(changedAt) || changedAt <= switchState.repliedAt + this.#permissionOrderingSlackMs) {
            // Delivery after the reply does not prove that Core made this change
            // after the switch. The control connection can read the current mode.
            const fallback = () => permissionSwitchFallback(switchState);
            if (this.#client !== null) void this.#readSessionPermission(this.#client, sessionId, fallback);
            else this.#applyPermissionFallback(sessionId, fallback());
          } else {
            this.#publishSessionPermission(sessionId, mode);
          }
        }
      }
    }
    // A sub-agent's request carries the child's turn id, which no turn here
    // owns: every gate below would drop it and leave the child, and the
    // parent waiting on it, blocked with no card anywhere.
    const subAgent = subAgentOfPermissionRequest(sessionId, event);
    if (subAgent !== null && event?.type === "permission_request") {
      const key = `${sessionId}\u0000${event.requestId}`;
      if (!this.#permissionRequestKeys.has(key) && !this.#settledPermissionKeys.has(key) && !this.#hasPendingPermission(sessionId, event.requestId)) {
        this.#permissionRequestKeys.add(key);
        void this.#respondToPermissionRequest(
          client,
          null,
          { ...event, sessionId },
          subAgent,
        );
      }
      return;
    }
    if (event?.type === "permission_request" && event.kind === "cross_provider_spawn" &&
      this.#turnClients.get(sessionId) === client) {
      const key = `${sessionId}\u0000${event.requestId}`;
      if (!this.#permissionRequestKeys.has(key) && !this.#settledPermissionKeys.has(key) && !this.#hasPendingPermission(sessionId, event.requestId)) {
        this.#permissionRequestKeys.add(key);
        const ownerTurn = turn !== undefined && notificationBelongsToTurn(raw, turn) ? turn : null;
        void this.#respondToPermissionRequest(client, ownerTurn, { ...event, sessionId });
      }
      return;
    }
    const settledRequestId = settledPermissionRequestId(raw);
    if (settledRequestId !== null) {
      // Core emits a request even when a prior chat grant covers the call.
      // Its decision names the reused grant, which the turn's history can show.
      const cachedGrant = timelineSwitchOn() && raw.payload?.source === "cache" && raw.payload.decision === "approved_for_session";
      this.#retireSettledPermission(sessionId, settledRequestId, cachedGrant ? { behavior: "allow", scope: "session" } : SETTLED_BY_CORE);
    }
    if (turn === undefined) {
      // A freshly created, deferred agent can emit idle before its routine
      // prompt starts. Only an explicit terminal event closes its view.
      const initialIdle = event?.type === "status" && event.status === "idle" && event.runStatus !== "completed";
      if (this.#routineViewSessions.has(sessionId) && !initialIdle && desktopTerminalStatus(message) !== null) {
        this.#routineReadOnlySessions.add(sessionId);
        const info = this.#routineViewSessions.get(sessionId)!;
        const closed = { ...info, status: "closed" };
        this.#routineViewSessions.set(sessionId, closed);
        this.#sessionsCache = this.#sessionsCache.map(session => session.sessionId === sessionId ? { ...session, status: "closed" } : session);
        this.#push({ kind: "sessions-updated", sessions: this.#sessionsCache });
        this.#resolveRoutineBlockers(sessionId);
      }
      this.#observeRoutineBlockingEvent(sessionId, client, event);
      this.#trackDaemonStartedTurn(sessionId, raw, message, true);
      this.#showUnownedPermission(sessionId, client, event);
      this.#showUnownedElicitation(sessionId, client, event);
      this.#forwardUnownedTurnEvent(sessionId, raw, event);
      return;
    }

    // Protocol 1.2 correlates by durable identity. A 1.0/1.1 daemon emits
    // none of it, so every event would look unowned: the turn would never
    // reach terminal, permission requests would never be answered and the
    // reply would land as loose fragments. In that mode this app is the
    // only writer the daemon can be driven by, and a session has at most
    // one active turn here, so identity-less events bind to it.
    const legacyOwned =
      this.#legacySendMode &&
      raw.clientMessageId === undefined &&
      raw.userMessageId === undefined;
    if (!legacyOwned && !notificationBelongsToTurn(raw, turn)) {
      this.#trackDaemonStartedTurn(sessionId, raw, message, false);
      this.#showUnownedPermission(sessionId, client, event);
      this.#showUnownedElicitation(sessionId, client, event);
      this.#forwardUnownedTurnEvent(sessionId, raw, event);
      return;
    }

    if (raw.userMessageId !== undefined) {
      if (raw.userMessageId === turn.clientMessageId) {
        turn.messageObserved = true;
        turn.daemonMessageId = raw.userMessageId;
      }
    }

    if (!turn.messageObserved) return;

    if (
      raw.turnId !== undefined &&
      raw.clientMessageId === turn.clientMessageId
    ) {
      this.#setTurnId(turn, raw.turnId);
    }

    if (raw.turnStarted) {
      // Our own turn is running now; whatever the daemon ran before is over.
      this.#daemonStartedTurns.delete(sessionId);
      if (raw.turnId !== undefined) this.#setTurnId(turn, raw.turnId);
      if (turn.phase !== "stopping") this.#setTurnPhase(turn, "streaming");
      if (turn.cancelRequested && turn.turnId !== undefined) {
        void this.#requestTurnCancel(turn).catch((error: unknown) => {
          this.#handleTurnCancelFailure(turn, error);
        });
      }
    }

    if (
      raw.turnId !== undefined &&
      turn.turnId !== undefined &&
      raw.turnId !== turn.turnId
    ) {
      return;
    }

    if (event?.type === "permission_request") {
      // A card reconciled from permission.list may already show it.
      if (
        !turn.handledPermissionRequestIds.has(event.requestId) &&
        !this.#hasPendingPermission(sessionId, event.requestId)
      ) {
        turn.handledPermissionRequestIds.add(event.requestId);
        void this.#respondToPermissionRequest(client, turn, {
          ...event,
          sessionId,
        });
      }
    } else if (event?.type === "elicitation_request") {
      const requestId = String(event.requestId);
      if (!turn.handledElicitationRequestIds.has(requestId)) {
        turn.handledElicitationRequestIds.add(requestId);
        void this.#respondToElicitationRequest(client, turn, {
          ...event,
          sessionId,
        });
      }
    }

    recordRawTurnEvent(raw);
    const uiEvent = toUiTurnEventFromNotification(raw, event, {
      keepPictures: (result, tool) => this.#pictures.keep(sessionId, raw.turnId ?? turn.turnId, result, tool),
    });
    if (uiEvent !== null) {
      if (uiEvent.type === "text" || uiEvent.type === "text_delta") {
        turn.assistantOutput += uiEvent.delta;
      } else if (
        uiEvent.type === "message_committed" &&
        turn.assistantOutput.length === 0
      ) {
        turn.assistantOutput = uiEvent.text;
      }
      if (uiEvent.type === "provider_wait" && !turn.providerWaitTimer && !turn.cancelRequested && turn.phase !== "awaiting_user") {
        turn.providerPauseAt = Date.now() + PROVIDER_WAIT_LIMIT_MS;
        turn.providerWaitTimer = setTimeout(() => {
          if (!this.#ownsTurn(turn) || turn.terminal || turn.cancelRequested) return;
          this.#pushTurnEvent(turn, { type: "provider_wait", wait: { ...uiEvent.wait, capped: true } });
          void this.cancelTurn({ sessionId, operationId: turn.operationId }).then(result => {
            if (result.accepted || !this.#ownsTurn(turn) || turn.terminal) return;
            delete turn.providerWaitTimer;
            delete turn.providerPauseAt;
            this.#pushTurnEvent(turn, { type: "provider_wait", wait: { ...uiEvent.wait, stopFailed: true } });
          });
        }, PROVIDER_WAIT_LIMIT_MS);
      } else if (providerMadeProgress(uiEvent.type) && turn.providerWaitTimer) {
        clearTimeout(turn.providerWaitTimer);
        delete turn.providerWaitTimer;
        delete turn.providerPauseAt;
      }
      this.#pushTurnEvent(turn, uiEvent.type === "provider_wait" && turn.providerPauseAt !== undefined
        ? { ...uiEvent, wait: { ...uiEvent.wait, pauseAt: turn.providerPauseAt } } : uiEvent);
      // A Desktop tool the chat loaded (system.searchTools) or used, for after its runtime is made again.
      if (uiEvent.type === "tool_call") this.#toolLoads.record(turn.sessionId, desktopToolsOfCall(uiEvent.toolName, uiEvent.input));
    }

    if (event?.type === "tool_call") {
      this.#trackCsvJob(sessionId, event.toolName, event.input);
      if (isImagineTool(event.toolName)) turn.imagineUsed = true;
    }
    const sessionCwd =
      this.#sessionsCache.find((session) => session.sessionId === sessionId)
        ?.cwd ?? null;
    if (
      turn.imagineUsed &&
      sessionCwd !== null &&
      Date.now() - turn.lastImagineScan > 1_500
    ) {
      turn.lastImagineScan = Date.now();
      void this.#scanImagineDir(
        turn,
        sessionCwd,
        Date.parse(turn.startedAt),
      );
    }

    const terminal = desktopTerminalStatus(message);
    if (terminal !== null) {
      turn.terminal = terminal;
      turn.resolveTerminal(terminal);
    }
  }

  /**
   * A turn the daemon started without a prompt from this app (a child
   * agent's report waking the parent, a queued message) is shown as a
   * running turn and can be stopped; before this the session read idle
   * while every prompt was refused with TURN_IN_PROGRESS.
   */
  #trackDaemonStartedTurn(
    sessionId: string,
    raw: ReturnType<typeof inspectTurnNotification>,
    message: JsonObject,
    allowStart: boolean,
  ): void {
    const transition = daemonStartedTurnTransition(
      this.#daemonStartedTurns.get(sessionId),
      sessionId,
      raw,
      desktopTerminalStatus(message),
      new Date().toISOString(),
      allowStart,
    );
    if (transition === null) return;
    if (transition.kind === "started") {
      this.#daemonStartedTurns.set(sessionId, transition.turn);
      this.#push({
        kind: "turn-state",
        turn: daemonStartedTurnInfo(transition.turn),
      });
      return;
    }
    this.#daemonStartedTurns.delete(sessionId);
    this.#endedDaemonStartedTurns.set(sessionId, transition.turn.turnId);
    this.#retireOwnerConsentForTurn(sessionId, transition.turn.turnId);
    this.#retireUnownedElicitations(sessionId);
    const info = daemonStartedTurnInfo(transition.turn);
    this.#push({
      kind: "turn-result",
      sessionId,
      operationId: info.operationId,
      clientMessageId: info.clientMessageId,
      turnId: transition.turn.turnId,
      result: transition.result,
    });
    if (raw.eventType === "turn_aborted" &&
      (raw.payload?.reason === "daemon_shutdown" || raw.payload?.reason === "process_killed")) {
      this.#push({
        kind: "turn-error",
        sessionId,
        operationId: info.operationId,
        turnId: transition.turn.turnId,
        ...(raw.eventId !== undefined ? { eventId: raw.eventId } : {}),
        code: "DAEMON_DISCONNECTED",
        retryable: true,
        message: DAEMON_STOPPED_TURN_NOTICE,
      });
    }
    if (transition.result.stopReason === "errored") {
      this.#push({
        kind: "turn-error",
        sessionId,
        operationId: info.operationId,
        turnId: transition.turn.turnId,
        code: "DAEMON_TURN_FAILED",
        retryable: false,
        message:
          transition.result.finalMessage.length > 0
            ? safeTurnFailureMessage(transition.result.finalMessage)
            : "The agent's turn ended with an error",
      });
    }
  }

  /**
   * Register a live turn the daemon reports for a session this app has not
   * prompted (see daemonStartedTurnFromSnapshot). The renderer then shows the
   * session busy with a Stop control instead of idle. A turn that ended
   * between the snapshot and this call ends through Stop, whose stale-cancel
   * answer clears it.
   */
  #adoptLiveTurn(sessionId: string, liveTurnId: string | undefined): void {
    const turn = daemonStartedTurnFromSnapshot(
      sessionId,
      liveTurnId,
      this.#activeTurns.get(sessionId) !== undefined,
      this.#daemonStartedTurns.get(sessionId),
      new Date().toISOString(),
      this.#endedDaemonStartedTurns.get(sessionId),
    );
    if (turn === null) return;
    this.#daemonStartedTurns.set(sessionId, turn);
    this.#push({ kind: "turn-state", turn: daemonStartedTurnInfo(turn) });
  }

  async #adoptLiveTurnFromDaemon(
    client: AgencClient,
    sessionId: string,
  ): Promise<void> {
    try {
      const dynamicRequest = client.request.bind(client) as unknown as (
        method: string,
        params: JsonObject,
      ) => Promise<JsonObject>;
      const result = await dynamicRequest(DAEMON_METHOD.sessionTranscriptV2, {
        sessionId,
      });
      const snapshot = normalizeTranscriptV2(sessionId, result);
      this.#adoptLiveTurn(sessionId, snapshot.activeTurn?.turnId);
    } catch {
      // Best effort: an older daemon without the v2 snapshot, or a session
      // that closed meanwhile, leaves the plain busy error in place.
    }
  }

  async #pendingReviewCallsAfterShutdown(
    client: AgencClient,
    sessionId: string,
    deadline: number,
  ): Promise<readonly string[]> {
    try {
      const result = await client.request(DAEMON_METHOD.sessionTranscriptV2, { sessionId });
      const snapshot = normalizeTranscriptV2(sessionId, result as JsonObject);
      if (snapshot.activeTurn !== undefined) return [];
      return await pendingReviewCallsAfterShutdown(snapshot, params => client.replayRun(params), deadline);
    } catch {
      return [];
    }
  }

  #daemonStartedTurnInfos(): ActiveTurnInfo[] {
    const infos: ActiveTurnInfo[] = [];
    for (const turn of this.#daemonStartedTurns.values()) {
      if (this.#activeTurns.get(turn.sessionId) !== undefined) continue;
      infos.push(daemonStartedTurnInfo(turn));
    }
    return infos;
  }

  async #cancelDaemonStartedTurn(
    request: CancelTurnRequest,
  ): Promise<CancelTurnResult> {
    const { sessionId, operationId } = request;
    const turn = this.#daemonStartedTurns.get(sessionId);
    if (
      turn === undefined ||
      daemonStartedTurnOperationId(turn.turnId) !== operationId
    ) {
      return {
        accepted: false,
        sessionId,
        operationId,
        code: "NO_ACTIVE_TURN",
        message: "The agent's turn has already ended",
      };
    }
    const client = this.#turnClients.get(sessionId) ?? this.#client;
    if (client === undefined || client === null) {
      return {
        accepted: false,
        sessionId,
        operationId,
        code: "CANCEL_FAILED",
        message: "Daemon connection closed before cancellation",
      };
    }
    try {
      await client.request(DAEMON_METHOD.sessionCancelTurn, {
        sessionId,
        reason: "cancelled from AgenC Desktop",
        expectedTurnId: turn.turnId,
      });
      return { accepted: true, sessionId, operationId };
    } catch (error) {
      return {
        accepted: false,
        sessionId,
        operationId,
        code: "CANCEL_FAILED",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  #forwardUnownedTurnEvent(
    sessionId: string,
    raw: ReturnType<typeof inspectTurnNotification>,
    event: ReturnType<typeof promptEventFromNotification>,
  ): void {
    const uiEvent = toUiTurnEventFromNotification(raw, event, {
      keepPictures: (result, tool) => this.#pictures.keep(sessionId, raw.turnId, result, tool),
    });
    if (uiEvent === null) return;
    this.#push({
      kind: "turn-event",
      sessionId,
      ...(raw.clientMessageId !== undefined
        ? { clientMessageId: raw.clientMessageId }
        : {}),
      ...(raw.turnId !== undefined ? { turnId: raw.turnId } : {}),
      event: this.#withoutRepeatedAgentPrompt(sessionId, uiEvent),
    });
  }

  /**
   * A request of a turn this app did not start (one Core continued after a
   * restart, or another client's) holds the chat just the same: it gets one
   * card, unbound like a request pending at attach, and is answered on this
   * chat's connection. Core's decision retires it; a routine view raises its own.
   */
  #showUnownedPermission(sessionId: string, client: AgencClient, event: ReturnType<typeof promptEventFromNotification>): void {
    if (event?.type !== "permission_request" || this.#routineViewSessions.has(sessionId) ||
      this.#turnClients.get(sessionId) !== client) return;
    const key = `${sessionId}\u0000${event.requestId}`;
    if (this.#permissionRequestKeys.has(key) || this.#settledPermissionKeys.has(key) ||
      this.#hasPendingPermission(sessionId, event.requestId)) return;
    this.#permissionRequestKeys.add(key);
    void this.#respondToPermissionRequest(client, null, { ...event, sessionId }, undefined, true);
  }

  /** The same for a question such a turn asks: one card, unbound, retired when that turn ends. */
  #showUnownedElicitation(sessionId: string, client: AgencClient, event: ReturnType<typeof promptEventFromNotification>): void {
    if (event?.type !== "elicitation_request" || this.#routineViewSessions.has(sessionId) ||
      this.#turnClients.get(sessionId) !== client) return;
    const key = `${sessionId}\u0000${String(event.requestId)}`;
    if (this.#unownedElicitationKeys.has(key)) return;
    this.#unownedElicitationKeys.add(key);
    void this.#respondToElicitationRequest(client, null, { ...event, sessionId });
  }

  /** An unbound question waits on the turn that asked it: when that turn ends, its card goes. */
  #retireUnownedElicitations(sessionId: string): void {
    if (this.#routineViewSessions.has(sessionId)) return;
    for (const [pendingId, entry] of this.#pendingElicitations) {
      if (entry.sessionId !== sessionId || entry.operationId !== undefined) continue;
      this.#pendingElicitations.delete(pendingId);
      entry.resolve(null);
      this.#push({ kind: "elicitation-resolved", pendingId });
    }
  }

  #observeRoutineBlockingEvent(sessionId: string, client: AgencClient, event: ReturnType<typeof promptEventFromNotification>): void {
    if (!this.#routineViewSessions.has(sessionId) || this.#routineReadOnlySessions.has(sessionId)) return;
    if (event?.type !== "permission_request" && event?.type !== "elicitation_request") return;
    const key = `${sessionId}:${event.type}:${event.requestId}`;
    if (this.#routineBlockingRequests.has(key)) return;
    this.#routineBlockingRequests.add(key);
    if (event.type === "permission_request") {
      void this.#respondToPermissionRequest(client, undefined, { ...event, sessionId });
    } else {
      void this.#respondToElicitationRequest(client, undefined, { ...event, sessionId });
    }
  }

  #resolveRoutineBlockers(sessionId: string): void {
    for (const [pendingId, entry] of this.#pendingPermissions) {
      if (entry.sessionId !== sessionId || entry.operationId !== undefined) continue;
      const decision = { behavior: "deny" as const, reason: "Routine session is no longer active" };
      entry.resolve(decision);
      this.#pendingPermissions.delete(pendingId);
      this.#push({ kind: "permission-resolved", pendingId, decision });
    }
    for (const [pendingId, entry] of this.#pendingElicitations) {
      if (entry.sessionId !== sessionId || entry.operationId !== undefined) continue;
      entry.resolve(null);
      this.#pendingElicitations.delete(pendingId);
      this.#push({ kind: "elicitation-resolved", pendingId });
    }
  }

  #isMarketAttestation(request: AgencPermissionRequest, subAgent: SubAgentIdentity | undefined): boolean {
    const original = this.#originalByLiveId.get(request.sessionId);
    const permissionMode = this.#sessionPermissionModes.get(request.sessionId) ??
      (original !== undefined ? this.#sessionPermissionModes.get(original) : undefined);
    return isDesktopMarketAttestation(request, {
      attachedServerName: this.#desktopTools.attachedServerName(request.sessionId),
      permissionMode,
      subAgent: subAgent !== undefined,
      routine: this.#routineViewSessions.has(request.sessionId) || (original !== undefined && this.#routineViewSessions.has(original)),
    });
  }

  async #respondToPermissionRequest(
    client: AgencClient,
    turn: ActiveTurnOperation | null | undefined,
    request: AgencPermissionRequest,
    subAgent?: SubAgentIdentity,
    restored = false,
  ): Promise<void> {
    const key = `${request.sessionId}\u0000${request.requestId}`;
    const epoch = this.#permissionSessionEpochs.get(request.sessionId) ?? 0;
    const current = () => (this.#permissionSessionEpochs.get(request.sessionId) ?? 0) === epoch;
    let responseError = this.#permissionResponseErrors.get(key);
    this.#permissionResponseErrors.delete(key);
    // Core's no-file-write question for Desktop's own Market tools: the
    // Market card is the one approval (market/marketToolAttestation.ts).
    let marketAttestation = !restored && responseError === undefined && this.#isMarketAttestation(request, subAgent);
    while (true) {
      const decision: DesktopPermissionDecision = marketAttestation
        ? { behavior: "allow", scope: "once" }
        : await this.#handlePermission(request, turn, subAgent, restored, client, responseError);
      // Asked again after a failed answer, the person sees the request.
      marketAttestation = false;
      if (decision === SETTLED_BY_CORE || !current()) return;
      this.#answeringPermissionClients.set(key, client);
      try {
        if (decision.behavior === "allow") {
          await client.request(DAEMON_METHOD.toolApprove, {
            sessionId: request.sessionId,
            requestId: request.requestId,
            ...(decision.scope !== undefined ? { scope: decision.scope } : {}),
            ...(decision.approvalKind !== undefined ? { approvalKind: decision.approvalKind } : {}),
            // The answers and the plan decision ride the approval itself;
            // the daemon looks for them there when the tool executes.
            ...(decision.askUserQuestionInput !== undefined
              ? { askUserQuestionInput: decision.askUserQuestionInput as JsonObject }
              : {}),
            ...(decision.exitPlan !== undefined
              ? { exitPlan: decision.exitPlan }
              : {}),
          });
        } else {
          await client.request(DAEMON_METHOD.toolDeny, {
            sessionId: request.sessionId,
            requestId: request.requestId,
            ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
          });
        }
        if (!current()) return;
        this.#settledPermissionKeys.add(key);
        this.#permissionResponseErrors.delete(key);
        return;
      } catch (error) {
        if (!current()) return;
        if (this.#settledPermissionKeys.has(key)) return;
        responseError = error instanceof Error ? error.message : String(error);
        if (this.#turnClients.get(request.sessionId) !== client) {
          this.#permissionResponseErrors.set(key, responseError);
          const pending = [...this.#pendingPermissions.values()].find(entry =>
            entry.sessionId === request.sessionId && entry.payload.requestId === request.requestId);
          if (pending !== undefined) {
            this.#pendingPermissions.set(pending.pendingId, { ...pending, payload: { ...pending.payload, responseError } });
            this.#push({ kind: "permission-response-error", pendingId: pending.pendingId, message: responseError });
          }
          return;
        }
        restored = true;
      } finally {
        if (this.#answeringPermissionClients.get(key) === client) this.#answeringPermissionClients.delete(key);
      }
    }
  }

  async #respondToElicitationRequest(
    client: AgencClient,
    turn: ActiveTurnOperation | null | undefined,
    request: AgencElicitationRequest,
  ): Promise<void> {
    const response = await this.#handleElicitation(request, turn);
    if (response === null) return;
    try {
      await client.request(DAEMON_METHOD.elicitationRespond, {
        sessionId: request.sessionId,
        requestId: request.requestId,
        kind: request.kind,
        ...(request.serverName !== undefined
          ? { serverName: request.serverName }
          : {}),
        response,
      });
    } catch {
      // A concurrent controller may already have resolved the request.
    }
  }

  // ── Permissions ─────────────────────────────────────────────────────

  /**
   * `turn` null raises a card no turn owns: a sub-agent's request must
   * outlive its parent's turn, since an async child can still be asking
   * after that turn ends, and Core's own decision event retires it.
   */
  #handlePermission(
    request: AgencPermissionRequest,
    turnOrNull: ActiveTurnOperation | null | undefined = this.#activeTurns.get(request.sessionId),
    subAgent?: SubAgentIdentity,
    restored = false,
    client?: AgencClient,
    responseError?: string,
    goalRun?: GoalRunApprovalSource,
  ): Promise<DesktopPermissionDecision> {
    const turn = turnOrNull ?? undefined;
    const pendingId = randomUUID();
    const permission: PendingPermission = {
      pendingId,
      sessionId: request.sessionId,
      requestId: request.requestId,
      ...(request.kind === "cross_provider_spawn" ? { kind: request.kind } : {}),
      ...(request.crossProvider !== undefined ? { crossProvider: request.crossProvider } : {}),
      ...(request.callId !== undefined ? { callId: request.callId } : {}),
      ...(subAgent !== undefined ? { subAgent } : {}),
      ...(goalRun !== undefined ? { goalRun } : {}),
      ...(restored ? { restored: true } : {}),
      ...(responseError !== undefined ? { responseError } : {}),
      ...(turn !== undefined
        ? {
            operationId: turn.operationId,
            clientMessageId: turn.clientMessageId,
            ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
          }
        : request.turnId !== undefined ? { turnId: request.turnId } : {}),
      toolName: request.toolName,
      permissions: [...request.permissions],
      ...(request.input !== undefined ? { input: request.input } : {}),
      ...(request.reason !== undefined ? { reason: request.reason } : {}),
      // An agent's words to other people: the person says yes to exactly them (market/marketToolAttestation.ts).
      ...marketWordsCard(request, this.#desktopTools.attachedServerName(request.sessionId)),
      ...(request.planContent !== undefined
        ? { planContent: request.planContent }
        : {}),
      ...(request.planFilePath !== undefined
        ? { planFilePath: request.planFilePath }
        : {}),
      ...(request.fileWritePreview !== undefined
        ? { fileWritePreview: request.fileWritePreview }
        : {}),
    };
    return new Promise<DesktopPermissionDecision>((resolve) => {
      this.#pendingPermissions.set(pendingId, {
        pendingId,
        sessionId: request.sessionId,
        ...(turn !== undefined ? { operationId: turn.operationId } : {}),
        payload: permission,
        ...(client !== undefined ? { client } : {}),
        resolve,
      });
      if (turn !== undefined && this.#ownsTurn(turn)) {
        turn.permissionRequestIds.add(pendingId);
        this.#refreshTurnPhase(turn);
      }
      this.#push({ kind: "permission-request", permission });
    });
  }

  /**
   * Core settled a request without this app's answer: a Stop or cancel
   * aborted it, it timed out, or another client answered. Retire its card so
   * a later click does not answer a request that is no longer pending.
   */
  #retireSettledPermission(sessionId: string, requestId: string, reported: PermissionDecisionPayload = SETTLED_BY_CORE): void {
    const key = `${sessionId}\u0000${requestId}`;
    this.#settledPermissionKeys.add(key);
    this.#permissionResponseErrors.delete(key);
    for (const [pendingId, entry] of this.#pendingPermissions) {
      if (entry.sessionId !== sessionId || entry.payload.requestId !== requestId) {
        continue;
      }
      this.#pendingPermissions.delete(pendingId);
      if (entry.operationId !== undefined) {
        const turn = this.#activeTurns.get(entry.sessionId);
        if (turn?.operationId === entry.operationId) {
          turn.permissionRequestIds.delete(pendingId);
          this.#refreshTurnPhase(turn);
        }
      }
      entry.resolve(SETTLED_BY_CORE);
      this.#push({ kind: "permission-resolved", pendingId, decision: reported });
    }
  }

  #retireOwnerConsentForTurn(sessionId: string, turnId: string | undefined): void {
    for (const entry of this.#pendingPermissions.values()) {
      if (entry.sessionId !== sessionId || entry.payload.kind !== "cross_provider_spawn" ||
        entry.payload.subAgent !== undefined ||
        (turnId !== undefined && entry.payload.turnId !== undefined && entry.payload.turnId !== turnId)) continue;
      this.#retireSettledPermission(sessionId, entry.payload.requestId);
    }
  }

  respondPermission(
    pendingId: string,
    decision: PermissionDecisionPayload,
  ): boolean {
    const entry = this.#pendingPermissions.get(pendingId);
    if (entry === undefined) return false;
    // Core's live-approval-broker refuses unmarked consent. Keep the same
    // boundary in Desktop so no generic approval control can transfer data.
    if (entry.payload.kind === "cross_provider_spawn" && decision.behavior === "allow" &&
      (entry.payload.crossProvider === undefined || decision.approvalKind !== "cross_provider_spawn" ||
        (decision.scope !== "once" && decision.scope !== "session"))) return false;
    // What the card did not offer is not passed on, whatever the window sends, and an agent hears why nothing could allow it.
    const answer: PermissionDecisionPayload = entry.payload.cannotAllow === true
      ? { behavior: "deny", reason: WORDS_NOT_SHOWN.reason }
      : entry.payload.onceOnly === true && decision.behavior === "allow" ? { ...decision, scope: "once" } : decision;
    this.#pendingPermissions.delete(pendingId);
    if (entry.operationId !== undefined) {
      const turn = this.#activeTurns.get(entry.sessionId);
      if (turn?.operationId === entry.operationId) {
        turn.permissionRequestIds.delete(pendingId);
        this.#refreshTurnPhase(turn);
      }
    }
    entry.resolve(answer);
    this.#push({ kind: "permission-resolved", pendingId, decision: answer });
    return true;
  }

  // ── Elicitations ────────────────────────────────────────────────────

  /** `turn` null raises a card no turn of this app owns (a turn Core continued after a restart). */
  #handleElicitation(
    request: AgencElicitationRequest,
    turnOrNull: ActiveTurnOperation | null | undefined = this.#activeTurns.get(request.sessionId),
  ): Promise<JsonObject | null> {
    const turn = turnOrNull ?? undefined;
    const pendingId = randomUUID();
    const normalized = normalizeElicitation(pendingId, request);
    if (normalized === null) return Promise.resolve(null);
    const correlated: PendingElicitation = {
      ...normalized,
      ...(turn !== undefined
        ? {
            operationId: turn.operationId,
            clientMessageId: turn.clientMessageId,
            ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}),
          }
        : {}),
    };
    return new Promise<JsonObject | null>((resolve) => {
      this.#pendingElicitations.set(pendingId, {
        pendingId,
        sessionId: request.sessionId,
        ...(turn !== undefined ? { operationId: turn.operationId } : {}),
        payload: correlated,
        resolve,
      });
      if (turn !== undefined && this.#ownsTurn(turn)) {
        turn.elicitationRequestIds.add(pendingId);
        this.#refreshTurnPhase(turn);
      }
      this.#push({ kind: "elicitation-request", elicitation: correlated });
    });
  }

  respondElicitation(
    pendingId: string,
    response: ElicitationResponsePayload,
  ): boolean {
    const entry = this.#pendingElicitations.get(pendingId);
    if (entry === undefined) return false;
    this.#pendingElicitations.delete(pendingId);
    if (entry.operationId !== undefined) {
      const turn = this.#activeTurns.get(entry.sessionId);
      if (turn?.operationId === entry.operationId) {
        turn.elicitationRequestIds.delete(pendingId);
        this.#refreshTurnPhase(turn);
      }
    }
    entry.resolve(toProtocolElicitation(response));
    this.#push({ kind: "elicitation-resolved", pendingId });
    return true;
  }

  // ── Background agents ───────────────────────────────────────────────

  async stopAgent(agentId: string): Promise<void> {
    const client = this.#requireClient();
    await client.stopAgent(agentId, "stopped from AgenC Desktop");
    await this.refresh();
  }

  // ── CSV review queue ────────────────────────────────────────────────

  /**
   * Record any tool call whose input carries a jobId so the review queue
   * can offer it. Tool-agnostic: the CSV orchestrator (and any future
   * job-shaped tool) puts a jobId string on its input.
   */
  #trackCsvJob(sessionId: string, toolName: string, input: unknown): void {
    if (!isJsonObject(input)) return;
    const jobId = input.jobId;
    if (typeof jobId !== "string" || jobId.length === 0) return;
    if (this.#csvJobs.has(jobId)) return;
    const cwd =
      this.#sessionsCache.find((session) => session.sessionId === sessionId)
        ?.cwd ?? null;
    this.#csvJobs.set(jobId, {
      jobId,
      sessionId,
      cwd,
      toolName: toolName.length > 0 ? toolName : "unknown",
      seenAt: new Date().toISOString(),
    });
    this.#push({ kind: "csv-jobs-updated", jobs: [...this.#csvJobs.values()] });
  }

  listCsvJobs(): readonly CsvJobRef[] {
    return [...this.#csvJobs.values()];
  }

  async listCsvReviews(
    jobId: string,
  ): Promise<readonly CsvReviewSummaryInfo[]> {
    const client = this.#requireClient();
    const cwd = this.#csvJobs.get(jobId)?.cwd ?? undefined;
    const result = await client.listCsvJobReviews({
      jobId,
      ...(cwd !== undefined ? { cwd } : {}),
    });
    return result.reviews.map((review) => ({
      itemId: review.itemId,
      rowIndex: review.rowIndex,
      status: review.status,
      ...(review.reviewStatus !== undefined
        ? { reviewStatus: review.reviewStatus }
        : {}),
      attemptCount: review.attemptCount,
      resultAvailability: review.resultAvailability,
      ...(review.lastError !== undefined ? { lastError: review.lastError } : {}),
    }));
  }

  async showCsvReview(jobId: string, itemId: string): Promise<CsvReviewDetailInfo> {
    const client = this.#requireClient();
    const cwd = this.#csvJobs.get(jobId)?.cwd ?? undefined;
    const cwdParams =
      cwd !== undefined ? { cwd } : {};
    const [{ review }, list] = await Promise.all([
      client.showCsvJobReview({ jobId, itemId, ...cwdParams }),
      client.listCsvJobReviews({ jobId, ...cwdParams }),
    ]);
    const summary = list.reviews.find((item) => item.itemId === itemId);
    return {
      itemId: review.itemId,
      rowIndex: review.rowIndex,
      status: review.status,
      reviewStatus: review.reviewStatus,
      attemptCount: review.attemptCount,
      ...(summary?.resultPreviewJson !== undefined
        ? { resultPreviewJson: summary.resultPreviewJson }
        : {}),
      ...(summary?.lastError !== undefined ? { lastError: summary.lastError } : {}),
      ...(review.reviewReason !== undefined
        ? { reviewReason: review.reviewReason }
        : {}),
      evidenceSha256: review.evidence?.sha256 ?? null,
      ...(review.disposition !== undefined
        ? { disposition: review.disposition }
        : {}),
      ...(review.domainAction !== undefined
        ? { domainAction: review.domainAction }
        : {}),
    };
  }

  async resolveCsvReview(
    jobId: string,
    itemId: string,
    disposition: CsvDisposition,
    reason: string,
  ): Promise<void> {
    const client = this.#requireClient();
    const cwd = this.#csvJobs.get(jobId)?.cwd ?? undefined;
    const { review } = await client.showCsvJobReview({
      jobId,
      itemId,
      ...(cwd !== undefined ? { cwd } : {}),
    });
    const sha256 = review.evidence?.sha256;
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(
        "The daemon exposed no verifiable evidence digest for this review. Cannot resolve it.",
      );
    }
    await client.resolveCsvJobReview({
      jobId,
      itemId,
      disposition,
      evidenceRef: `agenc-desktop:${jobId}/${itemId}`,
      evidenceSha256: sha256,
      reviewer: "agenc-desktop",
      reason,
      ...(cwd !== undefined ? { cwd } : {}),
    });
  }

  // ── Daemon config ───────────────────────────────────────────────────

  async reloadDaemon(): Promise<DaemonReloadSummary> {
    const client = this.#requireClient();
    const result = await client.request(DAEMON_METHOD.daemonReload);
    await this.#loadProviderConfig();
    await this.refresh();
    return { crossProviderFailures: crossProviderReloadFailures(result) };
  }

  // ── Project trust ───────────────────────────────────────────────────

  /**
   * Core keys trust by project root, the root a session started in `cwd`
   * would use, so Core answers for the folder. A Core older than protocol
   * 1.16 answers "method not found"; projectTrust.ts falls back for that.
   */
  async projectTrustStatus(cwd: string): Promise<ProjectTrustStatusResult> {
    return this.#requireClient().request(DAEMON_METHOD.projectTrustStatus, { cwd });
  }

  async trustProject(cwd: string): Promise<ProjectTrustResult> {
    return this.#requireClient().request(DAEMON_METHOD.projectTrust, { cwd });
  }
}

function daemonRpcErrorCode(error: unknown): string | undefined {
  if (!isJsonObject(error)) return undefined;
  const data = error.data;
  return isJsonObject(data) && typeof data.code === "string"
    ? data.code
    : undefined;
}

const RUN_ID_AMBIGUOUS_REASONS: ReadonlySet<string> = new Set<EffectRecordRefusal>([
  "project_split", "duplicate_run_id", "admission_owner_unproved", "admission_record_limit",
]);

/**
 * Why Core answered RUN_ID_AMBIGUOUS (`error.data.reason`, agenc-core #3616).
 * The vendored SDK predates the field, so it is read as data. Older Core sends
 * none, and a reason this app does not know counts as none.
 */
export function runIdAmbiguousReason(error: unknown): EffectRecordRefusal | undefined {
  if (!isJsonObject(error) || !isJsonObject(error.data)) return undefined;
  const reason = error.data.reason;
  return typeof reason === "string" && RUN_ID_AMBIGUOUS_REASONS.has(reason)
    ? reason as EffectRecordRefusal
    : undefined;
}

/**
 * A recovered daemon row can still be missing the live runtime that owns
 * prompts and tools. Treat the daemon's structured lifecycle codes as the
 * authority, with a message fallback for older SDK transports that flatten
 * JSON-RPC error data.
 */
/**
 * Core refuses a per-turn settings change ("Reasoning effort can only change
 * between turns") while the session runs a turn. From the prompt path that
 * is the daemon saying busy, the same as a TURN_IN_PROGRESS send rejection.
 */
export function isTurnBusyRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /can only change between turns/i.test(message);
}

/** Core no longer knows the agent: nothing is left to stop. */
function isAgentGoneError(error: unknown): boolean {
  const code = daemonRpcErrorCode(error);
  if (code === "AGENT_NOT_FOUND" || code === "SESSION_NOT_FOUND") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /agent not found/i.test(message);
}

export function isColdResumableSessionError(error: unknown): boolean {
  const code = daemonRpcErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (code === "BACKGROUND_RUNNER_UNAVAILABLE") {
    // A globally missing runner cannot be repaired by recreating one session.
    // Only the daemon's recovered-row case has a valid rollout adoption path.
    return /recovered without a live runtime/i.test(message);
  }
  if (
    code === "AGENT_NOT_FOUND" ||
    code === "SESSION_NOT_FOUND" ||
    code === "SESSION_CLOSED"
  ) {
    return true;
  }
  // Core up to 8ef6fa22 answers agent.attach for a session it restored
  // without a runtime (a daemon restart, a provider keyed by this app) with
  // INVALID_ARGUMENT and this message instead of the recovered code above.
  if (
    (code === undefined || code === "INVALID_ARGUMENT") &&
    /^daemon agent \S+ has no live runtime-settings authority$/.test(message)
  ) {
    return true;
  }
  return /agent not (?:found|running)|no longer running|recovered without a live runtime|session not found or closed|session not found|session is closed/i.test(
    message,
  );
}

function daemonTerminalFromResult(
  result: JsonObject,
): { readonly code: number; readonly message?: string } | null {
  const terminal = result.terminal;
  if (!isJsonObject(terminal) || typeof terminal.code !== "number") {
    return null;
  }
  // A pinned Core reports a denied permission request as a failure.
  return normalizeApprovalDenialTerminal({
    code: terminal.code,
    ...(typeof terminal.message === "string"
      ? { message: terminal.message }
      : {}),
  });
}

/**
 * A JSON-schema `enum` on an MCP form property, as fixed choices instead of
 * free text. `enumNames`, when present, supplies the shown label for the
 * value at the same index; otherwise the raw value is its own label.
 *
 * `undefined` means the property has no `enum` at all (stays free text).
 * An empty array means it does (Core itself accepts `enum: []`; see
 * runtime/src/elicitation/mcp.ts, validateOptionalStringArray): the field
 * is still enum-shaped, just with nothing valid to pick.
 *
 * A malformed entry (not a string) is rejected on its own, not widened into
 * free text for the whole field. Rejecting it is index-preserving: each kept
 * entry keeps its own `enumNames` label by its original index, so a bad
 * entry earlier in the list cannot shift a later one's label onto it.
 */
function mcpEnumChoicesOf(
  definition: JsonObject,
): { value: string; label: string }[] | undefined {
  if (!Array.isArray(definition.enum)) return undefined;
  const rawNames = Array.isArray(definition.enumNames) ? definition.enumNames : [];
  const choices: { value: string; label: string }[] = [];
  for (const [index, raw] of definition.enum.entries()) {
    if (typeof raw !== "string") continue;
    const rawName = rawNames[index];
    choices.push({ value: raw, label: typeof rawName === "string" ? rawName : raw });
  }
  return choices;
}

function normalizeElicitation(
  pendingId: string,
  request: AgencElicitationRequest,
): PendingElicitation | null {
  if (request.kind === "request_user_input") {
    const questions: UserInputQuestion[] = (request.questions ?? []).map((question) => {
        const id = question.id;
        if (typeof id !== "string") return null;
        const rawOptions = Array.isArray(question.options)
          ? question.options
          : [];
        const options = rawOptions
          .filter((option): option is JsonObject => isJsonObject(option))
          .map((option) => ({
            label: typeof option.label === "string" ? option.label : "",
            ...(typeof option.description === "string"
              ? { description: option.description }
              : {}),
          }))
          .filter((option) => option.label.length > 0);
        return {
          id,
          ...(typeof question.header === "string"
            ? { header: question.header }
            : {}),
          question:
            typeof question.question === "string" ? question.question : id,
          ...(question.isSecret === true ? { isSecret: true } : {}),
          ...(question.isOther === true ? { isOther: true } : {}),
          ...(options.length > 0 ? { options } : {}),
        };
      })
      .filter((question): question is NonNullable<typeof question> =>
        question !== null,
      );
    return {
      pendingId,
      sessionId: request.sessionId,
      kind: "request_user_input",
      questions,
    };
  }
  const raw = request.request;
  const mode = raw?.mode;
  if (mode !== "form" && mode !== "url") return null;
  const fields: {
    name: string;
    type: string;
    required: boolean;
    description?: string;
    choices?: { value: string; label: string }[];
  }[] = [];
  if (mode === "form" && raw !== undefined && isJsonObject(raw.requestedSchema)) {
    const properties = raw.requestedSchema.properties;
    const required = Array.isArray(raw.requestedSchema.required)
      ? raw.requestedSchema.required
      : [];
    if (isJsonObject(properties)) {
      for (const [name, definition] of Object.entries(properties)) {
        if (!isJsonObject(definition)) continue;
        const choices = mcpEnumChoicesOf(definition);
        fields.push({
          name,
          type: typeof definition.type === "string" ? definition.type : "string",
          required: required.includes(name),
          ...(typeof definition.description === "string"
            ? { description: definition.description }
            : {}),
          ...(choices !== undefined ? { choices } : {}),
        });
      }
    }
  }
  return {
    pendingId,
    sessionId: request.sessionId,
    kind: "mcp",
    ...(typeof raw?.message === "string" ? { mcpMessage: raw.message } : {}),
    ...(typeof request.serverName === "string"
      ? { serverName: request.serverName }
      : {}),
    mcpMode: mode,
    ...(mode === "url" && typeof raw?.url === "string"
      ? { mcpUrl: raw.url }
      : {}),
    ...(fields.length > 0 ? { mcpFields: fields } : {}),
  };
}

function toProtocolElicitation(
  response: ElicitationResponsePayload,
): JsonObject | null {
  if (response === null) return null;
  if (response.kind === "request_user_input") {
    const answers: Record<string, { answers: string[] }> = Object.create(null);
    for (const [id, value] of Object.entries(response.answers)) {
      answers[id] = { answers: [value] };
    }
    return { answers } as unknown as JsonObject;
  }
  return {
    action: response.action,
    ...(response.content !== undefined ? { content: response.content } : {}),
  } as unknown as JsonObject;
}

function isJsonObject(value: unknown): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The promise's value when it settles within `ms`, otherwise undefined. */
async function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Minimal extractor for the provider table of an agenc config.toml.
 * Machine-generated by `agenc config`, so a shape-tolerant regex scan is
 * enough; any parse surprise degrades to an empty provider list.
 */
function parseProviderToml(text: string): {
  providers: readonly ProviderInfo[];
  defaultProvider: string | null;
  defaultModel: string | null;
} {
  const lines = text.split("\n");
  let defaultProvider: string | null = null;
  let defaultModel: string | null = null;
  const providers: { name: string; defaultModel: string | null }[] = [];
  let currentProvider: string | null = null;
  let inProvidersRoot = false;
  let sawSection = false;

  const simpleKey = /^"?([a-zA-Z0-9_.-]+)"?\s*=\s*"([^"]*)"/;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const section = /^\[+(.*)\]+$/.exec(line);
    if (section !== null) {
      sawSection = true;
      const inner = section[1].replace(/"/g, "");
      inProvidersRoot = inner === "providers";
      const providerMatch = /^providers\.(.+)$/.exec(inner);
      currentProvider = providerMatch !== null ? providerMatch[1] : null;
      if (currentProvider !== null) {
        providers.push({ name: currentProvider, defaultModel: null });
      }
      continue;
    }
    const key = simpleKey.exec(line);
    if (key === null) continue;
    const [, keyName, value] = key;
    if (!sawSection && keyName === "model_provider") defaultProvider = value;
    if (!sawSection && keyName === "model") defaultModel = value;
    if (inProvidersRoot && keyName === "default") defaultProvider = value;
    if (currentProvider !== null && keyName === "default_model") {
      const entry = providers[providers.length - 1];
      if (entry !== undefined && entry.name === currentProvider) {
        entry.defaultModel = value;
      }
    }
  }
  return { providers, defaultProvider, defaultModel };
}

/** Electron resolves this from the packaged app's package.json. */
function getVersion(): string {
  return app.getVersion();
}
