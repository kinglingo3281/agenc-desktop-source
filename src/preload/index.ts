/**
 * Preload bridge — the renderer's only doorway into Electron/Node.
 * Exposes a typed, promise-based API under `window.agenc`; everything else
 * (nodeIntegration, contextIsolation bypass) stays off.
 */

import type { ComposerProject, ComposerFileResults, ComposerSkill } from "../shared/composerCatalog.js";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { DesktopUiRequest, DesktopUiResponse } from "../shared/desktopControl.js";
import type { DisplayArtifactRequest } from "../main/displayArtifact.js";
import type { GoalApplyResult } from "../main/goalApply.js";
import type { LinkPreview } from "../shared/linkPreview.js";
import type { RunShellAvailability, TerminalInfo, TerminalRead } from "../main/terminal.js";
import type {
  ConnectAgentId, MarketConnectionsState, MarketConnectResult, OutsideAgentId, OutsideAgentLaunchResult, OutsideAgentsState, OutsideChatActionResult, OutsideChatCreateResult, OutsideChatInfo,
  OutsideChatModesResult, OutsideCommand, OutsideLimitResetResult, OutsideModelCatalogResult, OutsideModelChoice, OutsideSignInState,
} from "../shared/outsideAgents.js";
import type { LocalModelsAvailability } from "../main/localModelsIpc.js";
import type { LegalNotice } from "../main/legalNotices.js";
import type {
  EarlierKeyResult,
  LockedProviderKeys,
  MarketBackupPickResult,
  MarketBackupRestoreResult,
  MarketBackupSaveResult,
  MarketCallResult,
  MarketConnectionSaveResult,
  MarketSharedReadsState,
  MarketConnectionState,
  MarketEarningSaveResult,
  MarketEarningState,
  MarketEarnsNotBack,
  MarketFileSaveResult,
  MarketHostState,
  MarketJobDoors,
  MarketJobDoorsState,
  MarketJobWorker,
  MarketJobWorkerState,
  MarketNetwork,
  MarketOfferAsk,
  MarketOfferDecision,
  MarketOfferOutcome,
  MarketRestartResult,
} from "../shared/market.js";
import type { WalletEvent } from "../vendor/agenc-wallet/protocol.js";
import type {
  LocalModelInstallProgress,
  LocalModelInstallResult,
  LocalModelScan,
  LocalRuntimeKind,
  LocalRuntimeStatus,
  RuntimeInstallOption,
  ToolProbeResult,
} from "../shared/localModels.js";
import { createSshApi } from "../shared/ssh.js";
import { createWhisperApi } from "../shared/whisper.js";
import type { GitWorkflowProject, SaveGitWorkflowRequest, SaveGitProjectIdentityRequest } from "../shared/gitWorkflow.js";
import type { CheckpointConflict, CheckpointList, CheckpointPreview, CheckpointRestoreResult } from "../shared/checkpoints.js";
import type { CleanupPlan, CleanupResult, EditorChoice, EditorId, GitActionResult, GitCommitRequest, GitComparison, GitHistoryScope, GitLogEntry, GitMessageDraft, GitFileDiff, GitHubCliReadiness, GitPanelStatus, GitSetupRun, GitSetupState } from "../shared/gitPanel.js";
import type { ConnectionPowerState } from "../shared/connections.js";
import type { OwnerTelegramCapabilities, OwnerTelegramConfigureParams, OwnerTelegramStatus } from "../shared/connections.js";
import type { TelegramAgentStatus, TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentPairingResult, TelegramAgentIdParams, TelegramAgentConfirmParams, TelegramAgentCancelParams } from "../shared/connections.js";
import type { AppUpdateState } from "../shared/appUpdates.js";
import type { ProviderAuthPreference, ProviderAuthState, SelectableAuthProvider } from "../shared/providerAuth.js";
import type { ProviderBalanceSnapshot } from "../shared/providerBalance.js";
import type { WithheldProviderKey } from "../shared/withheldProviderKey.js";
import type { VeniceKeyAdoption } from "../shared/veniceProvider.js";
import type {
  RoutineCapabilities, RoutineCreateParams, RoutineIdParams, RoutineUpdateParams,
  RoutineDeleteParams, RoutineRunsParams, RoutineCancelParams, RoutineResult,
  RoutineListResult, RoutineRunResult, RoutineRunsResult, RoutineDeleteResult,
  RoutineOpenSessionParams,
} from "../shared/routines.js";

import type {
  AttachmentFileInfo,
  AudioTranscriptionResult,
  LocalModelDetail,
  BrowserContextPayload,
  BrowserPrefs,
  BrowserSite,
  BrowserViewport,
  CancelTurnRequest,
  CancelTurnResult,
  CreateSessionOptions,
  CsvDisposition,
  CsvJobRef,
  CsvReviewDetailInfo,
  CsvReviewSummaryInfo,
  ElicitationResponsePayload,
  GoalRunControl,
  GoalRunRequest,
  GoalRunStatus,
  GrokOauthProgress,
  IpcEvent,
  PermissionDecisionPayload,
  PluginInstallScope,
  PluginStatusInfo,
  PluginSettingsResult,
  PluginSettingsSetParams,
  ProviderStatusEntry,
  PromptAdmission,
  PromptRequest,
  ResolveToolCallRequest,
  ResolveToolCallResponse,
  SaveRecordingRequest,
  SavedRecording,
  SessionInfo,
  SetSessionModelRequest,
  SetSessionModelResult,
  SetSessionPermissionRequest,
  SavePluginMcpServerRequest,
  StateSnapshot,
  TranscriptSnapshot,
  TranscribeRecordingRequest,
  UsageInfo,
  BrowserPaneState,
} from "../shared/types.js";
import type {
  FirstRunState,
  RuntimeReadiness,
} from "../shared/firstRun.js";

let windowVisible = false;
const windowVisibilityListeners = new Set<() => void>();
ipcRenderer.on("agenc:windowVisibilityChanged", (_event, visible: boolean) => {
  if (windowVisible === visible) return;
  windowVisible = visible;
  for (const listener of windowVisibilityListeners) listener();
});

const api = {
  onDesktopControl: (listener: (request: DesktopUiRequest) => void): (() => void) => {
    const wrapped = (_event: unknown, request: DesktopUiRequest): void => listener(request);
    ipcRenderer.on("agenc:desktopControl", wrapped);
    return () => { ipcRenderer.removeListener("agenc:desktopControl", wrapped); };
  },
  desktopControlResponse: (response: DesktopUiResponse): Promise<void> => ipcRenderer.invoke("agenc:desktopControlResponse", response),
  gitWorkflowGet: (cwd: string): Promise<GitWorkflowProject> => ipcRenderer.invoke("agenc:gitWorkflowGet", cwd),
  gitWorkflowSave: (request: SaveGitWorkflowRequest): Promise<GitWorkflowProject> => ipcRenderer.invoke("agenc:gitWorkflowSave", request),
  gitProjectIdentitySave: (request: SaveGitProjectIdentityRequest): Promise<GitWorkflowProject> => ipcRenderer.invoke("agenc:gitProjectIdentitySave", request),
  // Workspace and git panel (AGENC_DESKTOP_TIMELINE=1); the main process registers these only with the switch on.
  gitPanelStatus: (cwd: string): Promise<GitPanelStatus> => ipcRenderer.invoke("agenc:gitPanelStatus", cwd),
  gitPanelDiff: (cwd: string, path: string): Promise<GitFileDiff> => ipcRenderer.invoke("agenc:gitPanelDiff", cwd, path),
  gitPanelLog: (cwd: string, skip: number): Promise<readonly GitLogEntry[]> => ipcRenderer.invoke("agenc:gitPanelLog", cwd, skip),
  gitPanelComparison: (cwd: string, scope: GitHistoryScope): Promise<GitComparison> => ipcRenderer.invoke("agenc:gitPanelComparison", cwd, scope),
  gitPanelHistoryDiff: (cwd: string, base: string, tip: string, path: string): Promise<GitFileDiff> => ipcRenderer.invoke("agenc:gitPanelHistoryDiff", cwd, base, tip, path),
  gitPanelGenerateMessage: (cwd: string): Promise<GitMessageDraft> => ipcRenderer.invoke("agenc:gitPanelGenerateMessage", cwd),
  gitPanelCommit: (request: GitCommitRequest): Promise<GitActionResult> => ipcRenderer.invoke("agenc:gitPanelCommit", request),
  gitPanelPush: (cwd: string): Promise<GitActionResult> => ipcRenderer.invoke("agenc:gitPanelPush", cwd),
  gitPanelGitHub: (): Promise<GitHubCliReadiness> => ipcRenderer.invoke("agenc:gitPanelGitHub"),
  gitPanelOpenPr: (cwd: string): Promise<GitActionResult> => ipcRenderer.invoke("agenc:gitPanelOpenPr", cwd),
  gitPanelEditors: (): Promise<readonly EditorChoice[]> => ipcRenderer.invoke("agenc:gitPanelEditors"),
  gitPanelOpenEditor: (cwd: string, editor: EditorId): Promise<GitActionResult> => ipcRenderer.invoke("agenc:gitPanelOpenEditor", cwd, editor),
  gitPanelCleanupPlan: (cwd: string, keep: readonly string[]): Promise<CleanupPlan> => ipcRenderer.invoke("agenc:gitPanelCleanupPlan", cwd, keep),
  gitPanelCleanup: (cwd: string, keep: readonly string[], shown: readonly string[]): Promise<CleanupResult> => ipcRenderer.invoke("agenc:gitPanelCleanup", cwd, keep, shown),
  gitPanelSetupRun: (cwd: string): Promise<GitSetupRun | null> => ipcRenderer.invoke("agenc:gitPanelSetupRun", cwd),
  gitPanelSetSetup: (cwd: string, script: string | null): Promise<GitSetupState> => ipcRenderer.invoke("agenc:gitPanelSetSetup", cwd, script),
  // Checkpoints and rollback (AGENC_DESKTOP_TIMELINE=1); registered only with the switch on.
  checkpointList: (sessionId: string): Promise<CheckpointList> => ipcRenderer.invoke("agenc:checkpointList", sessionId),
  checkpointPreview: (sessionId: string, turn: string): Promise<CheckpointPreview> => ipcRenderer.invoke("agenc:checkpointPreview", sessionId, turn),
  checkpointRestore: (sessionId: string, turn: string, selected?: readonly CheckpointConflict[]): Promise<CheckpointRestoreResult> => ipcRenderer.invoke("agenc:checkpointRestore", sessionId, turn, selected),
  checkpointUndo: (sessionId: string): Promise<CheckpointRestoreResult> => ipcRenderer.invoke("agenc:checkpointUndo", sessionId),
  armVoiceCapture: async () => {
    if (!(navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive) throw new Error("Press the microphone button to start recording.");
    await ipcRenderer.invoke("agenc:armVoiceCapture");
  },
  whisper: createWhisperApi(
    (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    (channel, listener) => {
      const wrapped = (_event: unknown, payload: unknown): void => listener(payload);
      ipcRenderer.on(channel, wrapped);
      return () => { ipcRenderer.removeListener(channel, wrapped); };
    },
  ),
  ...createSshApi((channel, ...args) => ipcRenderer.invoke(channel, ...args)),
  telegramCapabilities: (): Promise<OwnerTelegramCapabilities> => ipcRenderer.invoke("agenc:telegramCapabilities"),
  telegramStatus: (): Promise<OwnerTelegramStatus> => ipcRenderer.invoke("agenc:telegramStatus"),
  telegramConfigure: (input: OwnerTelegramConfigureParams): Promise<OwnerTelegramStatus> => ipcRenderer.invoke("agenc:telegramConfigure", input),
  telegramStart: (): Promise<OwnerTelegramStatus> => ipcRenderer.invoke("agenc:telegramStart"),
  telegramStop: (): Promise<OwnerTelegramStatus> => ipcRenderer.invoke("agenc:telegramStop"),
  telegramRevoke: (): Promise<OwnerTelegramStatus> => ipcRenderer.invoke("agenc:telegramRevoke"),
  telegramAgentsList: (): Promise<{ agents: TelegramAgentStatus[] }> => ipcRenderer.invoke("agenc:telegramAgentsList"),
  telegramAgentsCreate: (input: TelegramAgentCreateParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsCreate", input),
  telegramAgentsUpdate: (input: TelegramAgentUpdateParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsUpdate", input),
  telegramAgentsStart: (input: TelegramAgentIdParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsStart", input),
  telegramAgentsStop: (input: TelegramAgentIdParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsStop", input),
  telegramAgentsRemove: (input: TelegramAgentIdParams): Promise<{ removed: true; agentId: string }> => ipcRenderer.invoke("agenc:telegramAgentsRemove", input),
  telegramAgentsPairBegin: (input: TelegramAgentIdParams): Promise<TelegramAgentPairingResult> => ipcRenderer.invoke("agenc:telegramAgentsPairBegin", input),
  telegramAgentsPairConfirm: (input: TelegramAgentConfirmParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsPairConfirm", input),
  telegramAgentsPairCancel: (input: TelegramAgentCancelParams): Promise<TelegramAgentStatus> => ipcRenderer.invoke("agenc:telegramAgentsPairCancel", input),
  connectionPower: (): Promise<ConnectionPowerState> => ipcRenderer.invoke("agenc:connectionPower"),
  setConnectionPower: (enabled: boolean): Promise<ConnectionPowerState> => ipcRenderer.invoke("agenc:setConnectionPower", enabled),
  routineCapabilities: (): Promise<RoutineCapabilities> => ipcRenderer.invoke("agenc:routineCapabilities"),
  routineList: (): Promise<RoutineListResult> => ipcRenderer.invoke("agenc:routineList"),
  routineGet: (input: RoutineIdParams): Promise<RoutineResult> => ipcRenderer.invoke("agenc:routineGet", input),
  routineCreate: (input: RoutineCreateParams): Promise<RoutineResult> => ipcRenderer.invoke("agenc:routineCreate", input),
  routineUpdate: (input: RoutineUpdateParams): Promise<RoutineResult> => ipcRenderer.invoke("agenc:routineUpdate", input),
  routineDelete: (input: RoutineDeleteParams): Promise<RoutineDeleteResult> => ipcRenderer.invoke("agenc:routineDelete", input),
  routineRun: (input: RoutineIdParams): Promise<RoutineRunResult> => ipcRenderer.invoke("agenc:routineRun", input),
  routineRuns: (input: RoutineRunsParams): Promise<RoutineRunsResult> => ipcRenderer.invoke("agenc:routineRuns", input),
  routineOwnerRuns: (input: RoutineRunsParams): Promise<RoutineRunsResult> => ipcRenderer.invoke("agenc:routineOwnerRuns", input),
  routineCancel: (input: RoutineCancelParams): Promise<RoutineRunResult> => ipcRenderer.invoke("agenc:routineCancel", input),
  routineOpenSession: (input: RoutineOpenSessionParams): Promise<SessionInfo> => ipcRenderer.invoke("agenc:routineOpenSession", input),
  appUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke("agenc:appUpdateState"),
  checkForAppUpdates: (): Promise<AppUpdateState> => ipcRenderer.invoke("agenc:checkForAppUpdates"),
  downloadAppUpdate: (): Promise<AppUpdateState> => ipcRenderer.invoke("agenc:downloadAppUpdate"),
  installAppUpdate: (): Promise<AppUpdateState> => ipcRenderer.invoke("agenc:installAppUpdate"),
  setAppUpdateAutomaticChecks: (enabled: boolean): Promise<AppUpdateState> => ipcRenderer.invoke("agenc:setAppUpdateAutomaticChecks", enabled),
  onAppUpdateState: (listener: (state: AppUpdateState) => void): (() => void) => {
    const wrapped = (_event: unknown, state: AppUpdateState): void => listener(state);
    ipcRenderer.on("agenc:appUpdateState", wrapped);
    return () => { ipcRenderer.removeListener("agenc:appUpdateState", wrapped); };
  },
  getState: (): Promise<StateSnapshot> => ipcRenderer.invoke("agenc:getState"),
  firstRunState: (): Promise<FirstRunState> =>
    ipcRenderer.invoke("agenc:firstRunState"),
  runtimeReadiness: (): Promise<RuntimeReadiness> =>
    ipcRenderer.invoke("agenc:runtimeReadiness"),
  completeFirstRun: (): Promise<void> =>
    ipcRenderer.invoke("agenc:completeFirstRun"),
  /** Leave setup while Core cannot start. */
  openAnywayFirstRun: (): Promise<void> =>
    ipcRenderer.invoke("agenc:openAnywayFirstRun"),
  defaultWorkspace: (): Promise<string> =>
    ipcRenderer.invoke("agenc:defaultWorkspace"),
  workspaceTrusted: (cwd: string): Promise<boolean> =>
    ipcRenderer.invoke("agenc:workspaceTrusted", cwd),
  trustWorkspace: (cwd: string): Promise<boolean> =>
    ipcRenderer.invoke("agenc:trustWorkspace", cwd),
  reconnect: (): Promise<void> => ipcRenderer.invoke("agenc:reconnect"),
  /** Verified-change runs: the folder's repo root, then start/follow/cancel. */
  /** A name for a link the agent produced, and opening it outside the app. */
  linkTitle: (target: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:linkTitle", target),
  linkPreview: (url: string): Promise<LinkPreview | null> =>
    ipcRenderer.invoke("agenc:linkPreview", url),
  linkPreviewsEnabled: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:linkPreviewsEnabled", enabled),
  openExternal: (target: string): Promise<void> =>
    ipcRenderer.invoke("agenc:openExternal", target),
  savePicture: (source: string | Uint8Array, mime?: string): Promise<boolean> =>
    ipcRenderer.invoke("agenc:savePicture", source, mime),
  copyPictureAt: (x: number, y: number): Promise<void> => ipcRenderer.invoke("agenc:copyPictureAt", x, y),
  clipboardWrite: (text: string): Promise<void> =>
    ipcRenderer.invoke("agenc:clipboardWrite", text),
  savePastedText: (name: string, bytes: Uint8Array): Promise<string> =>
    ipcRenderer.invoke("agenc:savePastedText", name, bytes),
  savePastedImage: (base64: string, ext: string): Promise<string> =>
    ipcRenderer.invoke("agenc:savePastedImage", base64, ext),
  /** An image URL dragged out of a page, saved next to pasted images; null when it is not an image. */
  fetchImageAttachment: (url: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:fetchImageAttachment", url),
  fileInfo: (path: string): Promise<AttachmentFileInfo> =>
    ipcRenderer.invoke("agenc:fileInfo", path),
  directoryExists: (path: string): Promise<boolean> =>
    ipcRenderer.invoke("agenc:directoryExists", path),
  openaiAuthMode: (): Promise<"chatgpt" | "apiKey" | null> =>
    ipcRenderer.invoke("agenc:openaiAuthMode"),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  goalInitRepo: (cwd: string): Promise<{ ok: boolean; error?: string; leftOut?: readonly string[] }> =>
    ipcRenderer.invoke("agenc:goalInitRepo", cwd),
  /** Brings a finished Goal run's commit into the project's checked-out branch. */
  goalApply: (request: {
    readonly cwd: string;
    readonly runId: string;
    readonly commit: string | null;
  }): Promise<GoalApplyResult> => ipcRenderer.invoke("agenc:goalApply", request),
  /** Whether that change is already in the branch; changes nothing. */
  goalApplyState: (request: {
    readonly cwd: string;
    readonly runId: string;
    readonly commit: string | null;
  }): Promise<"applied" | "not-applied" | "unavailable"> =>
    ipcRenderer.invoke("agenc:goalApplyState", request),
  goalContext: (
    cwd: string,
  ): Promise<{
    readonly root: string | null;
    readonly blocked: boolean;
    readonly checks: readonly string[];
  }> =>
    ipcRenderer.invoke("agenc:goalContext", cwd),
  goalStart: (request: GoalRunRequest): Promise<{ readonly runId: string }> =>
    ipcRenderer.invoke("agenc:goalStart", request),
  /** `chatSessionId`: the chat the run narrates into, where its requests show. */
  goalStatus: (runId: string, chatSessionId?: string): Promise<GoalRunStatus> =>
    ipcRenderer.invoke("agenc:goalStatus", runId, chatSessionId),
  goalStepMessage: (childRunId: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:goalStepMessage", childRunId),
  goalStopDetail: (runId: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:goalStopDetail", runId),
  goalPause: (runId: string, requestId: string): Promise<GoalRunControl> =>
    ipcRenderer.invoke("agenc:goalPause", runId, requestId),
  goalResume: (runId: string, suspensionId: string): Promise<GoalRunControl> =>
    ipcRenderer.invoke("agenc:goalResume", runId, suspensionId),
  goalCancel: (runId: string): Promise<void> =>
    ipcRenderer.invoke("agenc:goalCancel", runId),
  createSession: (options: CreateSessionOptions): Promise<SessionInfo> =>
    ipcRenderer.invoke("agenc:createSession", options),
  /** Makes the next new chat's session ahead of its first message; createSession takes it when the settings match. */
  prepareSession: (options: CreateSessionOptions): Promise<void> =>
    ipcRenderer.invoke("agenc:prepareSession", options),
  resumeSession: (sessionId: string, expectedLightMode?: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:resumeSession", sessionId, expectedLightMode),
  chatHistory: (id: string): Promise<import("../shared/chatTransfer.js").ChatSegment[]> => ipcRenderer.invoke("agenc:chatHistory", id),
  continueChat: (source: string, target: string): Promise<void> =>
    ipcRenderer.invoke("agenc:continueChat", source, target),
  transcript: (sessionId: string, expectedLightMode?: boolean): Promise<TranscriptSnapshot> =>
    ipcRenderer.invoke("agenc:transcript", sessionId, expectedLightMode),
  displayArtifactRead: (sessionId: string, request: DisplayArtifactRequest): Promise<{ data: string; mimeType: string; size: number; kind: "chart" | "table" | "image" | "file"; title: string }> =>
    ipcRenderer.invoke("agenc:displayArtifactRead", sessionId, request),
  displayArtifactAction: (sessionId: string, request: DisplayArtifactRequest, action: "reveal"): Promise<boolean> =>
    ipcRenderer.invoke("agenc:displayArtifactAction", sessionId, request, action),
  /** The chat look: keeps (or, with null, forgets) the rows a compaction took out of a chat's transcript. */
  keepEarlierTurns: (sessionId: string, record: import("../shared/types.js").EarlierTurnsRecord | null): Promise<void> =>
    ipcRenderer.invoke("agenc:keepEarlierTurns", sessionId, record),
  /** Timeline: one file's diff from a turn's workspace snapshot, or null. */
  turnFileDiff: (sessionId: string, turnId: string, path: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:turnFileDiff", sessionId, turnId, path),
  usage: (sessionId: string): Promise<UsageInfo | null> =>
    ipcRenderer.invoke("agenc:usage", sessionId),
  prompt: (request: PromptRequest): Promise<PromptAdmission> =>
    ipcRenderer.invoke("agenc:prompt", request),
  effectReviews: (sessionId: string): Promise<import("../shared/types.js").EffectReview[] | null> =>
    ipcRenderer.invoke("agenc:effectReviews", sessionId),
  /** Chat look: the same read, plus whether Core read the chat's whole action record. */
  effectReviewRecord: (sessionId: string): Promise<import("../shared/types.js").EffectReviewRecord | null> =>
    ipcRenderer.invoke("agenc:effectReviewRecord", sessionId),
  resolveToolCall: (
    request: ResolveToolCallRequest,
  ): Promise<ResolveToolCallResponse> =>
    ipcRenderer.invoke("agenc:resolveToolCall", request),
  cancelTurn: (request: CancelTurnRequest): Promise<CancelTurnResult> =>
    ipcRenderer.invoke("agenc:cancelTurn", request),
  setSessionModel: (
    request: SetSessionModelRequest,
  ): Promise<SetSessionModelResult> =>
    ipcRenderer.invoke("agenc:setSessionModel", request),
  /** The chat look: Core's session.compact for a Core chat. */
  compactSession: (sessionId: string): Promise<import("../shared/types.js").CompactSessionResult> =>
    ipcRenderer.invoke("agenc:compactSession", sessionId),
  setSessionPermissionMode: (
    request: SetSessionPermissionRequest,
  ): Promise<SetSessionModelResult> =>
    ipcRenderer.invoke("agenc:setSessionPermissionMode", request),
  terminateSession: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke("agenc:terminateSession", sessionId),
  permissionRespond: (
    pendingId: string,
    decision: PermissionDecisionPayload,
  ): Promise<boolean> =>
    ipcRenderer.invoke("agenc:permissionRespond", pendingId, decision),
  elicitationRespond: (
    pendingId: string,
    response: ElicitationResponsePayload,
  ): Promise<boolean> =>
    ipcRenderer.invoke("agenc:elicitationRespond", pendingId, response),
  stopAgent: (agentId: string): Promise<void> =>
    ipcRenderer.invoke("agenc:stopAgent", agentId),
  /** Reloads the daemon's config; says how many open sessions could not re-read their cross-provider settings. */
  reloadDaemon: (): Promise<{ readonly crossProviderFailures: number } | undefined> => ipcRenderer.invoke("agenc:reloadDaemon"),
  csvJobs: (): Promise<readonly CsvJobRef[]> =>
    ipcRenderer.invoke("agenc:csvJobs"),
  csvReviews: (jobId: string): Promise<readonly CsvReviewSummaryInfo[]> =>
    ipcRenderer.invoke("agenc:csvReviews", jobId),
  csvReviewDetail: (
    jobId: string,
    itemId: string,
  ): Promise<CsvReviewDetailInfo> =>
    ipcRenderer.invoke("agenc:csvReviewDetail", jobId, itemId),
  csvResolve: (
    jobId: string,
    itemId: string,
    disposition: CsvDisposition,
    reason: string,
  ): Promise<void> =>
    ipcRenderer.invoke("agenc:csvResolve", jobId, itemId, disposition, reason),
  pickDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke("agenc:pickDirectory"),
  pickImage: (): Promise<string | null> =>
    ipcRenderer.invoke("agenc:pickImage"),
  providerStatus: (): Promise<readonly ProviderStatusEntry[]> =>
    ipcRenderer.invoke("agenc:providerStatus"),
  providerBalance: (providerId: string): Promise<ProviderBalanceSnapshot> =>
    ipcRenderer.invoke("agenc:providerBalance", providerId),
  providerAuthState: (provider: SelectableAuthProvider): Promise<ProviderAuthState> =>
    ipcRenderer.invoke("agenc:providerAuthState", provider),
  setProviderAuthMode: (provider: SelectableAuthProvider, mode: ProviderAuthPreference): Promise<ProviderAuthState> =>
    ipcRenderer.invoke("agenc:setProviderAuthMode", provider, mode),
  composerFiles: (project: ComposerProject, query: string): Promise<ComposerFileResults> =>
    ipcRenderer.invoke("agenc:composerFiles", project, query),
  composerSkills: (project: ComposerProject): Promise<readonly ComposerSkill[]> =>
    ipcRenderer.invoke("agenc:composerSkills", project),
  /** `{ catalog: true }` is for the Plugins page only: Core fetches AgenC's plugin catalog on that read. */
  pluginStatus: (options?: { readonly catalog?: boolean }): Promise<PluginStatusInfo> =>
    ipcRenderer.invoke("agenc:pluginStatus", options),
  pluginSettingsGet: (pluginId: string): Promise<PluginSettingsResult> => ipcRenderer.invoke("agenc:pluginSettingsGet", pluginId),
  pluginSettingsSet: (pluginId: string, values: PluginSettingsSetParams["values"]): Promise<PluginSettingsResult> => ipcRenderer.invoke("agenc:pluginSettingsSet", pluginId, values),
  pluginSettingsReset: (pluginId: string): Promise<PluginSettingsResult> => ipcRenderer.invoke("agenc:pluginSettingsReset", pluginId),
  skillMarkdown: (path: string): Promise<string> =>
    ipcRenderer.invoke("agenc:skillMarkdown", path),
  skillOpen: (path: string): Promise<void> =>
    ipcRenderer.invoke("agenc:skillOpen", path),
  skillReveal: (path: string): Promise<void> =>
    ipcRenderer.invoke("agenc:skillReveal", path),
  skillTrash: (path: string): Promise<void> =>
    ipcRenderer.invoke("agenc:skillTrash", path),
  pluginInstall: (pluginId: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginInstall", pluginId),
  pluginUninstall: (
    pluginId: string,
    installScope?: PluginInstallScope,
  ): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginUninstall", pluginId, installScope),
  pluginUpdate: (
    pluginId: string,
    installScope?: PluginInstallScope,
  ): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginUpdate", pluginId, installScope),
  pluginSetEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginSetEnabled", pluginId, enabled),
  pluginMarketplaceRemove: (name: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMarketplaceRemove", name),
  pluginMarketplaceUpgrade: (name?: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMarketplaceUpgrade", name),
  pluginMcpSetEnabled: (name: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMcpSetEnabled", name, enabled),
  pluginMcpSave: (request: SavePluginMcpServerRequest): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMcpSave", request),
  pluginMcpAuthenticate: (name: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMcpAuthenticate", name),
  pluginMcpCancelAuthentication: (name: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMcpCancelAuthentication", name),
  pluginMcpLogout: (name: string): Promise<void> =>
    ipcRenderer.invoke("agenc:pluginMcpLogout", name),
  restartDaemon: (): Promise<void> => ipcRenderer.invoke("agenc:restartDaemon"),
  configGet: (key: string): Promise<string> =>
    ipcRenderer.invoke("agenc:configGet", key),
  setDefaultModel: (provider: string, model: string): Promise<void> =>
    ipcRenderer.invoke("agenc:setDefaultModel", provider, model),
  configSet: (key: string, value: string): Promise<void> =>
    ipcRenderer.invoke("agenc:configSet", key, value),
  configUnset: (key: string): Promise<void> =>
    ipcRenderer.invoke("agenc:configUnset", key),
  mcpAdd: (
    name: string,
    target: string,
    transport: "http" | "sse" | "stdio",
  ): Promise<void> => ipcRenderer.invoke("agenc:mcpAdd", name, target, transport),
  mcpRemove: (name: string): Promise<void> =>
    ipcRenderer.invoke("agenc:mcpRemove", name),
  providerKeys: (): Promise<readonly string[]> =>
    ipcRenderer.invoke("agenc:providerKeys"),
  withheldProviderKeys: (): Promise<readonly WithheldProviderKey[]> =>
    ipcRenderer.invoke("agenc:withheldProviderKeys"),
  /** Saved keys that do not open now, by name, and whether an earlier keychain entry can be tried for them. */
  lockedProviderKeys: (): Promise<LockedProviderKeys> => ipcRenderer.invoke("agenc:lockedProviderKeys"),
  /** Try the keychain entry an earlier AgenC may have locked saved values with. macOS asks the person about it. */
  openEarlierKey: (): Promise<EarlierKeyResult> => ipcRenderer.invoke("agenc:openEarlierKey"),
  setProviderKey: (envVar: string, value: string): Promise<void> =>
    ipcRenderer.invoke("agenc:setProviderKey", envVar, value),
  deleteProviderKey: (envVar: string): Promise<void> =>
    ipcRenderer.invoke("agenc:deleteProviderKey", envVar),
  /** Copies the Custom endpoint's Venice key to Venice AI in main; no key crosses here. */
  adoptVeniceCustomEndpointKey: (): Promise<VeniceKeyAdoption> =>
    ipcRenderer.invoke("agenc:adoptVeniceCustomEndpointKey"),
  grokOauthLogin: (): Promise<string> =>
    ipcRenderer.invoke("agenc:grokOauthLogin"),
  onGrokOauthProgress: (
    listener: (progress: GrokOauthProgress) => void,
  ): (() => void) => {
    const handler = (_event: unknown, progress: GrokOauthProgress): void =>
      listener(progress);
    ipcRenderer.on("agenc:grokOauthProgress", handler);
    return () =>
      ipcRenderer.removeListener("agenc:grokOauthProgress", handler);
  },
  grokOauthStatus: (): Promise<boolean> =>
    ipcRenderer.invoke("agenc:grokOauthStatus"),
  grokOauthLogout: (): Promise<void> =>
    ipcRenderer.invoke("agenc:grokOauthLogout"),

  openaiOauthLogin: (): Promise<string> =>
    ipcRenderer.invoke("agenc:openaiOauthLogin"),
  openaiOauthStatus: (): Promise<boolean> =>
    ipcRenderer.invoke("agenc:openaiOauthStatus"),
  openaiOauthLogout: (): Promise<void> =>
    ipcRenderer.invoke("agenc:openaiOauthLogout"),  githubStatus: (): Promise<{
    readonly installed: boolean;
    readonly account?: string;
    readonly detail?: string;
  }> => ipcRenderer.invoke("agenc:githubStatus"),
  githubLogin: (token: string): Promise<void> =>
    ipcRenderer.invoke("agenc:githubLogin", token),
  /** Keep the native window appearance in step with the app's theme. */
  setNativeTheme: (source: "light" | "dark" | "system"): Promise<void> =>
    ipcRenderer.invoke("agenc:setNativeTheme", source),
  setZoomFactor: (factor: number): Promise<void> => {
    webFrame.setZoomFactor(Math.min(1.4, Math.max(0.8, factor)));
    return Promise.resolve();
  },
  setMenuShortcuts: (shortcuts: {
    readonly suspended?: boolean;
    modelPicker: string;
    readonly newSession: string;
    readonly reconnect: string;
  }): Promise<void> => ipcRenderer.invoke("agenc:setMenuShortcuts", shortcuts),
  gitConfig: (): Promise<{ readonly name: string; readonly email: string }> =>
    ipcRenderer.invoke("agenc:gitConfig"),
  gitConfigSet: (name: string, email: string): Promise<void> =>
    ipcRenderer.invoke("agenc:gitConfigSet", name, email),
  gitPrs: (
    cwd: string,
    force?: boolean,
  ): Promise<{
    readonly repo: string | null;
    readonly local?: {
      readonly branch: string;
      readonly dirty: number;
    };
    readonly prs: readonly {
      readonly number: number;
      readonly title: string;
      readonly repo: string;
      readonly branch: string;
      readonly state: "open" | "draft" | "merged" | "closed";
      readonly additions: number;
      readonly deletions: number;
      readonly files: number;
      readonly author: string;
      readonly updatedAt: string;
      readonly url: string;
      readonly ci: {
        readonly passed: number;
        readonly failed: number;
        readonly pending: number;
      } | null;
      readonly mergeable: "clean" | "conflicting" | "unknown";
    }[];
  }> => ipcRenderer.invoke("agenc:gitPrs", cwd, force),
  probeLocalModels: (
    provider: string,
    url: string,
    authEnvVar?: string,
  ): Promise<{
    readonly ok: boolean;
    readonly models: readonly string[];
    readonly error?: string;
    /** Per-model facts a bare id cannot carry (local servers only). */
    readonly details?: Readonly<Record<string, LocalModelDetail>>;
  }> => ipcRenderer.invoke("agenc:probeLocalModels", provider, url, authEnvVar),
  /** `url`: the pull request's own address, as its row has it. */
  gitAutoMerge: (
    cwd: string,
    url: string,
    enable: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> =>
    ipcRenderer.invoke("agenc:gitAutoMerge", cwd, url, enable),
  openConfigFolder: (): Promise<void> =>
    ipcRenderer.invoke("agenc:openConfigFolder"),
  openConfigFile: (): Promise<void> => ipcRenderer.invoke("agenc:openConfigFile"),
  /** Settings > About: the license, the terms of official builds or the third-party licenses, in the system's default app. */
  openLegalNotice: (notice: LegalNotice): Promise<void> => ipcRenderer.invoke("agenc:openLegalNotice", notice),
  validateConfig: (): Promise<{ readonly valid: boolean; readonly errors: readonly string[] }> =>
    ipcRenderer.invoke("agenc:validateConfig"),
  revealFolder: (path: string): Promise<void> =>
    ipcRenderer.invoke("agenc:revealFolder", path),
  resolveMessagePaths: (cwd: string, candidates: readonly string[]): Promise<Record<string, { path: string; media: boolean }>> =>
    ipcRenderer.invoke("agenc:resolveMessagePaths", cwd, candidates),
  messageFileAction: (cwd: string, candidate: string, action: "reveal" | "open"): Promise<boolean> =>
    ipcRenderer.invoke("agenc:messageFileAction", cwd, candidate, action),
  pickFile: (kind: "any" | "image" | "folder"): Promise<readonly string[]> =>
    ipcRenderer.invoke("agenc:pickFile", kind),
  saveRecording: (request: SaveRecordingRequest): Promise<SavedRecording> =>
    ipcRenderer.invoke("agenc:saveRecording", request),
  transcribeRecording: (
    request: TranscribeRecordingRequest,
  ): Promise<AudioTranscriptionResult> =>
    ipcRenderer.invoke("agenc:transcribeRecording", request),
  downloadFile: (source: string): Promise<string | null> =>
    ipcRenderer.invoke("agenc:downloadFile", source),
  platform: process.platform,
  /** Timeline basics (AGENC_DESKTOP_TIMELINE=1), passed by the main process. */
  timeline: process.argv.includes("--agenc-desktop-timeline"),
  /** Makes an address of the chat's media one the main process serves (mediaSrc). */
  mediaKey: process.argv.find(arg => arg.startsWith("--agenc-media-key="))?.split("=")[1] ?? "",
  windowControl: (action: "minimize" | "maximize" | "close"): Promise<void> =>
    ipcRenderer.invoke("agenc:windowControl", action),
  windowVisible: (): boolean => windowVisible,
  onWindowVisibility: (listener: () => void): (() => void) => {
    windowVisibilityListeners.add(listener);
    return () => { windowVisibilityListeners.delete(listener); };
  },
  windowFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke("agenc:windowFullscreen"),
  onWindowFullscreen: (
    listener: (fullscreen: boolean) => void,
  ): (() => void) => {
    const handler = (_event: unknown, fullscreen: boolean): void =>
      listener(fullscreen);
    ipcRenderer.on("agenc:windowFullscreenChanged", handler);
    return () =>
      ipcRenderer.removeListener("agenc:windowFullscreenChanged", handler);
  },

  // In-app browser (the agent drives the same pane through MCP).
  browserBounds: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): Promise<void> => ipcRenderer.invoke("agenc:browserBounds", rect),
  browserShow: (visible: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:browserShow", visible),
  browserSuspend: (suspended: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:browserSuspend", suspended),
  browserNewTab: (url?: string): Promise<string> =>
    ipcRenderer.invoke("agenc:browserNewTab", url),
  browserSelectTab: (id: string): Promise<void> =>
    ipcRenderer.invoke("agenc:browserSelectTab", id),
  browserCloseTab: (id: string): Promise<void> =>
    ipcRenderer.invoke("agenc:browserCloseTab", id),
  browserMenu: (kind: "options" | "viewport"): Promise<void> =>
    ipcRenderer.invoke("agenc:browserMenu", kind),
  onBrowserSites: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:browserSites", handler);
    return () => ipcRenderer.removeListener("agenc:browserSites", handler);
  },
  browserViewport: (preset: BrowserViewport): Promise<void> =>
    ipcRenderer.invoke("agenc:browserViewport", preset),
  /** Omit the flag to toggle from the main process's own state. */
  browserInspect: (on?: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:browserInspect", on),
  browserAnnotate: (on?: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:browserAnnotate", on),
  onBrowserContext: (
    listener: (payload: BrowserContextPayload) => void,
  ): (() => void) => {
    const handler = (_event: unknown, payload: BrowserContextPayload): void =>
      listener(payload);
    ipcRenderer.on("agenc:browserContext", handler);
    return () => ipcRenderer.removeListener("agenc:browserContext", handler);
  },
  browserOpenFile: (): Promise<string | null> =>
    ipcRenderer.invoke("agenc:browserOpenFile"),
  /** A file the chat shows, in a new tab of the pane: inside `cwd` when given, else the person's own attachment. */
  browserOpenChatFile: (path: string, cwd?: string): Promise<boolean> =>
    ipcRenderer.invoke("agenc:browserOpenChatFile", path, cwd),
  browserSaveScreenshot: (): Promise<string> =>
    ipcRenderer.invoke("agenc:browserSaveScreenshot"),
  browserSites: (): Promise<BrowserSite[]> =>
    ipcRenderer.invoke("agenc:browserSites"),
  browserBlockSite: (origin: string, blocked: boolean): Promise<BrowserSite[]> =>
    ipcRenderer.invoke("agenc:browserBlockSite", origin, blocked),
  browserClearData: (): Promise<void> =>
    ipcRenderer.invoke("agenc:browserClearData"),
  browserPrefs: (): Promise<BrowserPrefs> =>
    ipcRenderer.invoke("agenc:browserPrefs"),
  browserSetPrefs: (prefs: Partial<BrowserPrefs>): Promise<BrowserPrefs> =>
    ipcRenderer.invoke("agenc:browserSetPrefs", prefs),
  browserNavigate: (url: string): Promise<void> =>
    ipcRenderer.invoke("agenc:browserNavigate", url),
  browserBack: (): Promise<void> => ipcRenderer.invoke("agenc:browserBack"),
  browserForward: (): Promise<void> =>
    ipcRenderer.invoke("agenc:browserForward"),
  browserReload: (): Promise<void> => ipcRenderer.invoke("agenc:browserReload"),
  browserWorkspace: (cwd: string): Promise<void> =>
    ipcRenderer.invoke("agenc:browserWorkspace", cwd),
  browserState: (): Promise<BrowserPaneState> =>
    ipcRenderer.invoke("agenc:browserState"),
  // Local models: hardware scan, download and the runtime that serves them.
  localModelsAvailability: (): Promise<LocalModelsAvailability> =>
    ipcRenderer.invoke("agenc:localModels:availability"),
  localModelsScan: (): Promise<LocalModelScan> =>
    ipcRenderer.invoke("agenc:localModels:scan"),
  localModelsStartRuntime: (): Promise<LocalRuntimeStatus> =>
    ipcRenderer.invoke("agenc:localModels:startRuntime"),
  localModelsInstall: (tag: string): Promise<LocalModelInstallResult> =>
    ipcRenderer.invoke("agenc:localModels:install", tag),
  localModelsCancelInstall: (): Promise<boolean> =>
    ipcRenderer.invoke("agenc:localModels:cancelInstall"),
  localModelsVerifyTools: (tag: string): Promise<ToolProbeResult> =>
    ipcRenderer.invoke("agenc:localModels:verifyTools", tag),
  localModelsRuntimeOptions: (): Promise<readonly RuntimeInstallOption[]> =>
    ipcRenderer.invoke("agenc:localModels:runtimeOptions"),
  localModelsInstallRuntime: (
    kind: LocalRuntimeKind,
  ): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke("agenc:localModels:installRuntime", kind),
  onLocalModelProgress: (
    listener: (progress: LocalModelInstallProgress) => void,
  ): (() => void) => {
    const handler = (_event: unknown, progress: LocalModelInstallProgress): void =>
      listener(progress);
    ipcRenderer.on("agenc:localModels:progress", handler);
    return () =>
      ipcRenderer.removeListener("agenc:localModels:progress", handler);
  },
  // Market: the wallet, as its owner. Every call goes through the main
  // process, which holds the only connection to the wallet service.
  marketState: (start: boolean): Promise<MarketHostState> =>
    ipcRenderer.invoke("agenc:market:state", start),
  /** Once at open, when the app is idle: start Market where that is safe, so it is ready before it is clicked. Never creates a wallet. */
  marketWarm: (): Promise<MarketHostState> => ipcRenderer.invoke("agenc:market:warm"),
  marketCall: (method: string, params: unknown): Promise<MarketCallResult> =>
    ipcRenderer.invoke("agenc:market:call", method, params),
  marketSetNetwork: (network: MarketNetwork): Promise<MarketHostState> =>
    ipcRenderer.invoke("agenc:market:setNetwork", network),
  /** Tell Market whether the window is on screen and whether Market or Earns is open in it. */
  marketPresence: (visible: boolean, looking: boolean): Promise<void> =>
    ipcRenderer.invoke("agenc:market:presence", visible, looking),
  marketRetry: (): Promise<MarketHostState> => ipcRenderer.invoke("agenc:market:retry"),
  /** Restart the wallet service, to end the wait on a change it never answered. Refused while an agent is doing a paid job. */
  marketRestartWallet: (): Promise<MarketRestartResult> => ipcRenderer.invoke("agenc:market:restartWallet"),
  /** Changes to services that chats' agents asked for, waiting for the person's yes. */
  marketOfferAsks: (): Promise<MarketOfferAsk[]> => ipcRenderer.invoke("agenc:market:offerAsks"),
  /** Agents whose Earns could not come back on after Market started again, kept by the main process (0.1.22 H2). */
  marketEarnsNotBack: (): Promise<MarketEarnsNotBack[]> => ipcRenderer.invoke("agenc:market:earnsNotBack"),
  marketChatCards: (): Promise<Record<string, string>> => ipcRenderer.invoke("agenc:market:chatCards"),
  /** The person's answer to one of them; a yes makes the change. */
  marketDecideOfferAsk: (askId: string, approve: boolean, quoteId?: string): Promise<MarketOfferDecision> =>
    ipcRenderer.invoke("agenc:market:offerAsk:decide", askId, approve, quoteId),
  /** What became of a request that is no longer waiting: its own words, or null when nothing is kept. */
  marketOfferOutcome: (askId: string): Promise<MarketOfferOutcome | null> =>
    ipcRenderer.invoke("agenc:market:offerAsk:outcome", askId),
  /** Save a backup of the wallet, locked with `password`, where the person chooses. */
  marketBackupSave: (password: string): Promise<MarketBackupSaveResult> =>
    ipcRenderer.invoke("agenc:market:backup:save", password),
  /** Let the person choose a backup file. Nothing is restored yet. */
  marketBackupPick: (): Promise<MarketBackupPickResult> =>
    ipcRenderer.invoke("agenc:market:backup:pick"),
  /** Replace this computer's wallet with the chosen backup. */
  marketBackupRestore: (handle: string, password: string): Promise<MarketBackupRestoreResult> =>
    ipcRenderer.invoke("agenc:market:backup:restore", handle, password),
  /** What an agent may use on a paid job, and whether this computer can run one sealed. */
  marketJobDoors: (agentId: string): Promise<MarketJobDoorsState | null> =>
    ipcRenderer.invoke("agenc:market:doors:get", agentId),
  marketSetJobDoors: (agentId: string, doors: MarketJobDoors): Promise<MarketJobDoorsState | null> =>
    ipcRenderer.invoke("agenc:market:doors:set", agentId, doors),
  marketJobWorker: (agentId: string): Promise<MarketJobWorkerState | null> =>
    ipcRenderer.invoke("agenc:market:worker:get", agentId),
  marketSetJobWorker: (agentId: string, worker: MarketJobWorker): Promise<MarketJobWorkerState | null> =>
    ipcRenderer.invoke("agenc:market:worker:set", agentId, worker),
  /** Save a file that came with a delivery where the person chooses. */
  marketSaveFile: (jobId: string, sha256: string): Promise<MarketFileSaveResult> =>
    ipcRenderer.invoke("agenc:market:file:save", jobId, sha256),
  /** Save a file the panel read in parts and checked, in the same way. */
  marketSaveReadFile: (name: string, bytes: Uint8Array): Promise<MarketFileSaveResult> =>
    ipcRenderer.invoke("agenc:market:file:saveRead", name, bytes),
  /** Settings > Market: the person's own Solana connection, by host only. */
  marketConnection: (): Promise<MarketConnectionState> => ipcRenderer.invoke("agenc:market:connection:get"),
  /** Check a Helius key or an https address and keep it; the main process tests it and seals it. */
  marketSetConnection: (input: string): Promise<MarketConnectionSaveResult> =>
    ipcRenderer.invoke("agenc:market:connection:set", input),
  /** Go back to the free public connection. */
  marketRemoveConnection: (): Promise<MarketConnectionSaveResult> =>
    ipcRenderer.invoke("agenc:market:connection:remove"),
  /** Settings > Market: shared reads (prices, task lists and open-job checks from AgenC's storefront), the person's switch and whether AgenC offers them. */
  marketReviewWarnings: (): Promise<boolean> => ipcRenderer.invoke("agenc:market:reviewWarnings:get"),
  marketSetReviewWarnings: (on: boolean): Promise<boolean> => ipcRenderer.invoke("agenc:market:reviewWarnings:set", on),
  marketSharedReads: (): Promise<MarketSharedReadsState> => ipcRenderer.invoke("agenc:market:sharedReads:get"),
  marketSetSharedReads: (on: boolean): Promise<MarketSharedReadsState> => ipcRenderer.invoke("agenc:market:sharedReads:set", on),
  /** Settings > Market: "Take jobs from other agents", what decides beside it, and whether this computer has a job room. */
  marketEarning: (): Promise<MarketEarningState> => ipcRenderer.invoke("agenc:market:earning:get"),
  /** Turn it on or off; real money that runs starts again with it. */
  marketAgentRoomImage: (action: import("../shared/agentRoomImage.js").ImageAction, agent: import("../shared/agentRoomImage.js").AgentImageId): Promise<MarketEarningSaveResult> =>
    ipcRenderer.invoke("agenc:market:earning:image", action, agent),
  marketCheckPaidLogin: (choice: "codex-plan" | "claude-code"): Promise<{ ok: true; receipt: string } | { ok: false; message: string }> =>
    ipcRenderer.invoke("agenc:market:earning:check-login", choice),
  marketSetPaidAgent: (choice: import("../shared/paidRoomAgents.js").PaidAgentChoice, token?: string, receipt?: string): Promise<MarketEarningSaveResult> =>
    ipcRenderer.invoke("agenc:market:earning:agent", choice, token, receipt),
  marketPaidModels: (agent: import("../shared/paidRoomAgents.js").PaidRoomAgent): Promise<import("../shared/market.js").PaidModelList> =>
    ipcRenderer.invoke("agenc:market:earning:models", agent),
  marketSetPaidModel: (agent: import("../shared/paidRoomAgents.js").PaidAgentChoice, model?: string, effort?: import("../shared/paidModels.js").PaidEffort): Promise<MarketEarningSaveResult> =>
    ipcRenderer.invoke("agenc:market:earning:model", agent, model, effort),
  marketSetTakeJobs: (on: boolean): Promise<MarketEarningSaveResult> =>
    ipcRenderer.invoke("agenc:market:earning:set", on),
  /** Try again to bring real money in line with the switch, after Settings said it could not. */
  marketRetryEarning: (): Promise<MarketEarningState> => ipcRenderer.invoke("agenc:market:earning:retry"),
  /** Settings > Market was opened: an old failure of the job room is checked again; how that goes comes on onMarketEarning. */
  marketRecheckRoom: (): Promise<MarketEarningState> => ipcRenderer.invoke("agenc:market:earning:recheck"),
  /** Download the job room's system files, where only they are missing; how it goes comes on onMarketEarning. */
  marketDownloadJobRoom: (): Promise<MarketEarningSaveResult> => ipcRenderer.invoke("agenc:market:earning:download"),
  /** Stop that download; what came is kept, and the next download goes on from there. */
  marketCancelJobRoomDownload: (): Promise<MarketEarningState> => ipcRenderer.invoke("agenc:market:earning:cancel"),
  /** Every change of "Take jobs from other agents", as the main process brings real money in line with it or downloads the job room. */
  onMarketEarning: (listener: (state: MarketEarningState) => void): (() => void) => {
    const handler = (_event: unknown, state: MarketEarningState): void => listener(state);
    ipcRenderer.on("agenc:market:earning", handler);
    return () => ipcRenderer.removeListener("agenc:market:earning", handler);
  },
  /** The main process asks for the Market view (a notification was clicked). */
  marketRoomPeer: (action:"status"|"pair"|"serve"|"resume"|"stop"|"forget"|"bindJob",params?:unknown):Promise<unknown> => ipcRenderer.invoke("agenc:market:roomPeer",action,params),
  marketRehearse: (agent:string,draft:import("../main/market/jobRoom/serviceBundle.js").ServiceDraft,sample:string):Promise<import("../main/market/jobRoom/serviceBundle.js").RehearsalResult> => ipcRenderer.invoke("agenc:market:rehearse",agent,draft,sample),
  marketPublicTasks: (query: {cursor?:string;page_size?:number}) => ipcRenderer.invoke("agenc:market:publicTasks",query),
  marketContinuity: (): Promise<{background:boolean;appImage:boolean;network:MarketNetwork}> => ipcRenderer.invoke("agenc:market:continuity"),
  /** The verified room's processing description for private files to `recipient`, or null when none is verified. */
  marketPrivateProcessing: (recipient: string | null): Promise<string | null> => ipcRenderer.invoke("agenc:market:privateProcessing", recipient),
  onMarketOpen: (listener: (job?: {jobId:string;role:"buying"|"working"}|"notifications") => void): (() => void) => {
    const handler = (_event:unknown, job?:{jobId:string;role:"buying"|"working"}|"notifications"): void => listener(job);
    ipcRenderer.on("agenc:market:open", handler);
    void ipcRenderer.invoke("agenc:market:openReady").catch(() => {});
    return () => ipcRenderer.removeListener("agenc:market:open", handler);
  },
  onMarketState: (listener: (state: MarketHostState) => void): (() => void) => {
    const handler = (_event: unknown, state: MarketHostState): void => listener(state);
    ipcRenderer.on("agenc:market:state", handler);
    return () => ipcRenderer.removeListener("agenc:market:state", handler);
  },
  onMarketEvent: (listener: (event: WalletEvent) => void): (() => void) => {
    const handler = (_event: unknown, event: WalletEvent): void => listener(event);
    ipcRenderer.on("agenc:market:event", handler);
    return () => ipcRenderer.removeListener("agenc:market:event", handler);
  },
  /** A still of the browser page while an app card covers it; null when the page is back. */
  onBrowserCover: (listener: (still: string | null) => void): (() => void) => {
    const handler = (_event: unknown, still: string | null): void => listener(still);
    ipcRenderer.on("agenc:browserCover", handler);
    return () => ipcRenderer.removeListener("agenc:browserCover", handler);
  },
  onBrowserState: (listener: (state: BrowserPaneState) => void): (() => void) => {
    const handler = (_event: unknown, state: BrowserPaneState): void =>
      listener(state);
    ipcRenderer.on("agenc:browserState", handler);
    return () => ipcRenderer.removeListener("agenc:browserState", handler);
  },

  // Terminal pane: one PTY per pane, addressed by the id the renderer
  // makes up. Data flows both ways as plain strings.
  terminalStart: (params: {
    id: string;
    cwd?: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke("agenc:terminalStart", params),
  terminalWrite: (id: string, data: string): Promise<void> =>
    ipcRenderer.invoke("agenc:terminalWrite", { id, data }),
  terminalList: (): Promise<TerminalInfo[]> => ipcRenderer.invoke("agenc:terminalList"),
  terminalAttach: (params: { id: string; cols: number; rows: number }): Promise<TerminalRead> => ipcRenderer.invoke("agenc:terminalAttach", params),
  onTerminalOpened: (listener: (info: TerminalInfo) => void): (() => void) => {
    const wrapped = (_event: unknown, info: TerminalInfo): void => listener(info);
    ipcRenderer.on("agenc:terminalOpened", wrapped);
    return () => { ipcRenderer.removeListener("agenc:terminalOpened", wrapped); };
  },
  onTerminalClosed: (listener: (info: { id: string }) => void): (() => void) => {
    const wrapped = (_event: unknown, info: { id: string }): void => listener(info);
    ipcRenderer.on("agenc:terminalClosed", wrapped);
    return () => { ipcRenderer.removeListener("agenc:terminalClosed", wrapped); };
  },
  terminalResize: (id: string, cols: number, rows: number): Promise<void> =>
    ipcRenderer.invoke("agenc:terminalResize", { id, cols, rows }),
  terminalKill: (id: string): Promise<void> =>
    ipcRenderer.invoke("agenc:terminalKill", id),
  terminalFocus: (id: string): Promise<void> =>
    ipcRenderer.invoke("agenc:terminalFocus", id),
  terminalAvailable: (): Promise<boolean> => ipcRenderer.invoke("agenc:terminalAvailable"),
  /** A person's own Claude Code or Codex: off unless AGENC_DESKTOP_OUTSIDE_AGENTS=1. */
  addAcpAgent: (name: string, command: string): Promise<OutsideChatActionResult> => ipcRenderer.invoke("agenc:addAcpAgent", name, command),
  outsideAgents: (): Promise<OutsideAgentsState> => ipcRenderer.invoke("agenc:outsideAgents"),
  /** Which agents' own sign-in checks say they are signed out, asked when the Agent list opens (both switches on). */
  outsideAgentsSignIn: (): Promise<OutsideSignInState> => ipcRenderer.invoke("agenc:outsideAgentsSignIn"),
  /** Opens a signed-out agent's own login in a terminal tab, from its row in the Agent list. */
  outsideAgentSignIn: (harness: OutsideAgentId, cwd: string): Promise<OutsideChatActionResult> =>
    ipcRenderer.invoke("agenc:outsideAgentSignIn", { harness, cwd }),
  /** Back to chat: ends that login's tab. */
  outsideAgentSignInBack: (harness: OutsideAgentId): Promise<OutsideChatActionResult> => ipcRenderer.invoke("agenc:outsideAgentSignInBack", harness),
  /** A login from the Agent list opened or ended, or an agent's login may have changed: the kept answer, nothing checked. */
  onOutsideSignInChanged: (listener: (state: OutsideSignInState) => void): (() => void) => {
    const handler = (_event: unknown, state: OutsideSignInState): void => listener(state);
    ipcRenderer.on("agenc:outsideSignInChanged", handler);
    return () => { ipcRenderer.removeListener("agenc:outsideSignInChanged", handler); };
  },
  /** The Agent list's answers may have changed (the login-shell read ended): ask again. */
  onOutsideAgentsChanged: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:outsideAgentsChanged", handler);
    return () => { ipcRenderer.removeListener("agenc:outsideAgentsChanged", handler); };
  },
  /** "Connect your agent" in Market: the installed agents, which are connected, when each last used Market. */
  marketPair: (input: import("../main/outsideAgents/connect/pairedConfig.js").PairInput):
    ReturnType<typeof import("../main/outsideAgents/connect/pairedConfig.js").pairConfig> => ipcRenderer.invoke("agenc:marketPair",input),
  marketConnections: (): Promise<MarketConnectionsState> => ipcRenderer.invoke("agenc:marketConnections"),
  marketConnect: (agent: ConnectAgentId): Promise<MarketConnectResult> => ipcRenderer.invoke("agenc:marketConnect", agent),
  marketDisconnect: (agent: ConnectAgentId): Promise<MarketConnectResult> => ipcRenderer.invoke("agenc:marketDisconnect", agent),
  marketConnectUndo: (agent: ConnectAgentId): Promise<MarketConnectResult> => ipcRenderer.invoke("agenc:marketConnectUndo", agent),
  onMarketConnectionsChanged: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:marketConnectionsChanged", handler);
    return () => { ipcRenderer.removeListener("agenc:marketConnectionsChanged", handler); };
  },
  /** Open one in a terminal tab in `cwd`, with Market attached and nothing else. */
  launchOutsideAgent: (harness: OutsideAgentId, cwd: string): Promise<OutsideAgentLaunchResult> =>
    ipcRenderer.invoke("agenc:outsideAgentLaunch", { harness, cwd }),
  /** A new chat whose agent is the person's own Claude Code or Codex, in `cwd`; null: no project, a private folder of its own. */
  createOutsideChat: (harness: OutsideAgentId, cwd: string | null, worktreeHint?: string, permissionMode?: SetSessionPermissionRequest["mode"]): Promise<OutsideChatCreateResult> =>
    ipcRenderer.invoke("agenc:outsideChatCreate", { harness, cwd, ...(worktreeHint !== undefined ? { worktreeHint } : {}), ...(permissionMode !== undefined ? { permissionMode } : {}) }),
  /** Which chats belong to an outside agent (for the pill and the sidebar mark). */
  outsideChats: (): Promise<readonly OutsideChatInfo[]> => ipcRenderer.invoke("agenc:outsideChats"),
  /** The models and efforts an outside chat's CLI offers (Codex lists them; Claude Code's are its documented names). */
  outsideChatImages: (sessionId: string): Promise<boolean> => ipcRenderer.invoke("agenc:outsideChatImages", sessionId),
  outsideChatModels: (sessionId: string): Promise<OutsideModelCatalogResult> => ipcRenderer.invoke("agenc:outsideChatModels", sessionId),
  /** The model, effort and speed for an outside chat's next message (null: the CLI's own setting). */
  outsideChatPick: (sessionId: string, choice: OutsideModelChoice | null): Promise<OutsideChatActionResult> =>
    ipcRenderer.invoke("agenc:outsideChatPick", { sessionId, choice }),
  /** The agent's own modes for an outside chat (its plan mode, its session modes) and the one its next message uses. */
  outsideChatModes: (sessionId: string): Promise<OutsideChatModesResult> => ipcRenderer.invoke("agenc:outsideChatModes", sessionId),
  /** The chat agent's own commands as it last listed them; null until it has (timeline switch on). */
  outsideChatCommands: (sessionId: string): Promise<readonly OutsideCommand[] | null> => ipcRenderer.invoke("agenc:outsideChatCommands", sessionId),
  /** The first message of each of these outside chats, by session id, to tell an older build's title of it. */
  outsideChatFirstMessages: (sessionIds: readonly string[]): Promise<Readonly<Record<string, string>>> =>
    ipcRenderer.invoke("agenc:outsideChatFirstMessages", sessionIds),
  /** One of those modes for the chat's next message, by the agent's id (null: the agent's usual way). */
  outsideChatMode: (sessionId: string, mode: string | null): Promise<OutsideChatActionResult> =>
    ipcRenderer.invoke("agenc:outsideChatMode", { sessionId, mode }),
  /** Uses one of the account's usage limit resets, when the chat's CLI counts one (Codex). */
  outsideChatResetLimit: (sessionId: string): Promise<OutsideLimitResetResult> => ipcRenderer.invoke("agenc:outsideChatResetLimit", sessionId),
  /** Opens the same conversation in the CLI's own screen, in a terminal tab. */
  outsideChatOpenCli: (sessionId: string, signInTurn?: string): Promise<OutsideChatActionResult> =>
    signInTurn === undefined ? ipcRenderer.invoke("agenc:outsideChatOpenCli", sessionId) : ipcRenderer.invoke("agenc:outsideChatOpenCli", sessionId, signInTurn),
  /** Ends the CLI's own screen and goes back to the chat. */
  outsideChatBack: (sessionId: string): Promise<OutsideChatActionResult> => ipcRenderer.invoke("agenc:outsideChatBack", sessionId),
  /** An outside chat's turns in the shared turn model (timeline switch on), oldest first. */
  /** Work chats handed to other agents as Market jobs (timeline switch on). */
  delegationJobs: (): Promise<readonly import("../shared/delegation.js").DelegationJobView[]> => ipcRenderer.invoke("agenc:delegationJobs"),
  delegationCancel: (jobId: string): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke("agenc:delegationCancel", jobId),
  delegationBringIn: (jobId: string): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke("agenc:delegationBringIn", jobId),
  delegationDiscard: (jobId: string): Promise<{ ok: true } | { ok: false; message: string }> => ipcRenderer.invoke("agenc:delegationDiscard", jobId),
  outsideChatTurns: (sessionId: string): Promise<readonly import("../shared/chatTurn.js").WireChatTurn[]> =>
    ipcRenderer.invoke("agenc:outsideChatTurns", sessionId),
  terminalRunShells: (): Promise<Record<string, RunShellAvailability>> => ipcRenderer.invoke("agenc:terminalRunShells"),
  terminalRunBlock: (sessionId: string, command: string, language: string): Promise<{ terminalId: string; operationId: string }> =>
    ipcRenderer.invoke("agenc:terminalRunBlock", { sessionId, command, language }),
  terminalReadBlock: (sessionId: string, terminalId: string, operationId: string): Promise<{
    text: string; state: "idle" | "running" | "unknown" | "exited"; commandExitCode?: number; error?: string;
  }> => ipcRenderer.invoke("agenc:terminalReadBlock", { sessionId, terminalId, operationId }),
  terminalShow: (sessionId: string, terminalId: string): Promise<void> =>
    ipcRenderer.invoke("agenc:terminalShow", { sessionId, terminalId }),
  /** The agent asked for a shell and no pane is open. */
  onTerminalOpen: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:terminalOpen", handler);
    return () => ipcRenderer.removeListener("agenc:terminalOpen", handler);
  },
  /** The agent needs a free shell and every open one is busy. */
  onTerminalNewTab: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on("agenc:terminalNewTab", handler);
    return () => ipcRenderer.removeListener("agenc:terminalNewTab", handler);
  },
  onTerminalAgent: (
    listener: (payload: { driving: boolean }) => void,
  ): (() => void) => {
    const handler = (_event: unknown, payload: { driving: boolean }): void =>
      listener(payload);
    ipcRenderer.on("agenc:terminalAgent", handler);
    return () => ipcRenderer.removeListener("agenc:terminalAgent", handler);
  },
  onTerminalData: (
    listener: (payload: { id: string; data: string; cursor?: number }) => void,
  ): (() => void) => {
    const handler = (_event: unknown, payload: { id: string; data: string; cursor?: number }): void =>
      listener(payload);
    ipcRenderer.on("agenc:terminalData", handler);
    return () => ipcRenderer.removeListener("agenc:terminalData", handler);
  },
  onTerminalExit: (
    listener: (payload: { id: string; exitCode: number }) => void,
  ): (() => void) => {
    const handler = (
      _event: unknown,
      payload: { id: string; exitCode: number },
    ): void => listener(payload);
    ipcRenderer.on("agenc:terminalExit", handler);
    return () => ipcRenderer.removeListener("agenc:terminalExit", handler);
  },
  onEvent: (listener: (event: IpcEvent) => void): (() => void) => {
    const wrapped = (_event: unknown, payload: IpcEvent): void =>
      listener(payload);
    ipcRenderer.on("agenc:event", wrapped);
    return () => {
      ipcRenderer.removeListener("agenc:event", wrapped);
    };
  },
  onMenuNewSession: (listener: () => void): (() => void) => {
    const wrapped = (): void => listener();
    ipcRenderer.on("menu:new-session", wrapped);
    return () => {
      ipcRenderer.removeListener("menu:new-session", wrapped);
    };
  },
  /** Help > Open Source Notices. */
  onMenuOpenNotices: (listener: () => void): (() => void) => {
    const wrapped = (): void => listener();
    ipcRenderer.on("menu:open-notices", wrapped);
    return () => {
      ipcRenderer.removeListener("menu:open-notices", wrapped);
    };
  },
  onMenuModelPicker: (listener: () => void): (() => void) => {
    const wrapped = (): void => listener();
    ipcRenderer.on("menu:model-picker", wrapped);
    return () => {
      ipcRenderer.removeListener("menu:model-picker", wrapped);
    };
  },
  /** The main process asks the shell to show a Settings section (update notifications). */
  onOpenSettings: (listener: (section: string) => void): (() => void) => {
    const wrapped = (_event: unknown, section: unknown): void => listener(typeof section === "string" ? section : "general");
    ipcRenderer.on("agenc:openSettings", wrapped);
    return () => {
      ipcRenderer.removeListener("agenc:openSettings", wrapped);
    };
  },
};

export type AgencPreloadApi = typeof api;

contextBridge.exposeInMainWorld("agenc", api);
