/**
 * IPC surface between the Electron main process and the renderer:
 * invoke-style handlers for UI actions plus one push channel
 * (`agenc:event`) that fans daemon activity out to every open window.
 */

import { ChatTransfers, coreContextWindow, handoverContext } from "./chatTransfer.js";
import { delegationHost, setCheckpointObserver, tapEvent } from "./delegation/eventTap.js";
import { registerPictureViewerIpc } from "./pictureViewerIpc.js";
import { MAX_OUTSIDE_TEXT_BYTES, isOutsideTextFile } from "../shared/outsideAttachments.js";
import { outsideInput, type OutsideInput } from "./outsideAgents/chat/attachments.js";
import { markPrivateChatFolders, outsideWorktreesFolder, privateChatFolders, privateChatsRoot } from "./outsideAgents/privateChats.js";
import { searchComposerFiles } from "./composerFiles.js";
import { composerProjectCwd, loadComposerSkills } from "./composerCatalog.js";
import type { ComposerProject } from "../shared/composerCatalog.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { devNull } from "node:os";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { httpsLink } from "../shared/httpsLink.js";
import { promisify } from "node:util";
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  shell,
} from "electron";

import { ABLITERATION_API_KEY_ENV_VARS, ABLITERATION_PROVIDER_ID } from "../shared/abliterationProvider.js";
import { KIMI_PROVIDER_ID } from "../shared/kimiProvider.js";
import { CUSTOM_ENDPOINT_BASE_URL_SETTING, VENICE_PROVIDER_ID } from "../shared/veniceProvider.js";
import { downloadImageAttachment, manualRedirectFetch } from "./image-download.js";
import { decodeEntities, linkPreview } from "./linkPreview.js";
import { isProviderAuthPreference, isSelectableAuthProvider } from "../shared/providerAuth.js";
import { parseProviderBalanceId, SAVED_KEY_CLOSED } from "../shared/providerBalance.js";
import {
  META_PROVIDER_ID,
  parseMetaChatModelListing,
} from "../shared/metaProvider.js";
import {
  QWEN_PROVIDER_ID,
  QWEN_TOKEN_PLAN_PROVIDER_ID,
  parseQwenChatModelListing,
} from "../shared/qwenProvider.js";
import {
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  parseZaiChatModelListing,
} from "../shared/zaiProvider.js";
import { resolveAgencHome } from "../vendor/agenc-sdk/index.js";
import { chatFileToShow, isTextToShow, messageFileAction, readTextToShow, resolveMessagePaths, verifiedFileAction } from "./generatedMedia.js";
import { openDialog } from "./openDialog.js";
import { localPage, markdownFile, showPlace } from "./openTargets.js";
import { DisplayArtifactFiles } from "./displayArtifactFile.js";
import {
  MAX_RECORDING_BYTES,
  audioMimeTypeForPath,
  ensurePrivateRecordingDirectory,
  fileIdentity,
  normalizeRecordingMimeType,
  pathIsInside,
  readApprovedAudioFile,
  recordingExtensionForMime,
  writePrivateRecording,
  type ApprovedFileIdentity,
} from "./audio-recording.js";
import {
  discoverOpenAiModels,
  isChatModelId,
  openAiAuthModeFromCore,
} from "./openai-model-discovery.js";
import { discoverOllamaCloudModels } from "./ollama-cloud-discovery.js";
import { openAiListedModel } from "../shared/listedModels.js";
import { ABLITERATION_MODEL_LISTING, discoverKeyedModels, VENICE_MODEL_LISTING } from "./keyed-model-discovery.js";
import { adoptVeniceCustomEndpointKey } from "./veniceKeyAdoption.js";
import { discoverOpenRouterModels, openRouterZeroDataRetentionSetting } from "./openrouter-model-discovery.js";
import { resolveProviderModelDiscoveryTarget } from "./provider-model-discovery-policy.js";
import {
  MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
  nativeImageMessageContent,
  nativeImagePromptText,
  parsePromptImageAttachments,
  readApprovedImageDataUrl,
} from "./prompt-attachments.js";
import {
  NATIVE_IMAGE_PICKER_EXTENSIONS,
} from "../shared/promptAttachments.js";
import type { BrowserPane } from "./browserPane.js";
import { DaemonBridge, spawnPathEnv } from "./daemon.js";
import type { DisplayArtifactRequest } from "./displayArtifact.js";
import { configValidate, safeKimiModelsError, runAgencCli } from "./daemon/cli.js";
import {
  parseRendererRoutineCreate, parseRoutineId, parseRendererRoutineUpdate, parseRoutineDelete,
  parseRoutineRun, parseRoutineRuns, parseRoutineCancel,
  parseRoutineOpenSession,
} from "./daemon/routines.js";
import { openSettingsPath } from "./configActions.js";
import { safeConfigError } from "./configDiagnostics.js";
import { isMissingGitConfigValue, parseGitIdentity } from "./gitConfig.js";
import { validGoalContextRunId, withGoalChatContext } from "./goalChatContext.js";
import { applyGoalRun, goalRunApplyState } from "./goalApply.js";
import { guardedGitCallerEnvironment } from "./gitConfigGuard.js";
import { gitIn, settingsIn } from "./goalGit.js";
import { initializeGoalRepository } from "./goalInitRepo.js";
import {
  decryptProviderKeys,
  deleteProviderKey,
  getProviderKey,
  listProviderKeys,
  lockedKeyHints,
  lockedProviderKeys,
  setProviderKey,
} from "./keystore.js";
import { earlierKeyOffered } from "./earlierKey.js";
import type { LockedProviderKeys } from "../shared/market.js";
import { createProviderBalanceService } from "./providerBalance.js";
import { readProjectTrust, recordProjectTrust } from "./projectTrust.js";
import { configuredElsewhere, configuredPlace } from "./configuredEndpoints.js";
import { publicEndpointHold, withheldProviderKeys, withoutAiKeys } from "./providerEnvOverrides.js";
import {
  parseBoolean,
  parseMarketplaceName,
  parseMcpName,
  parseOptionalMarketplaceName,
  parseOptionalPluginScope,
  parsePluginId,
  parsePluginStatusOptions,
  parseSavePluginMcpServerRequest,
  parseMcpOperationName,
} from "./pluginRequests.js";
import {
  parseResolveToolCallRequest,
  isStaleEffectReviewError,
  publicResolveToolCallError,
} from "./resolve-tool-call.js";
import type {
  AttachmentFileInfo,
  AudioTranscriptionResult,
  ListedModel,
  LocalModelDetail,
  CancelTurnRequest,
  CreateSessionOptions,
  EffectReviewRecord,
  GoalRunRequest,
  GrokOauthProgress,
  ElicitationResponsePayload,
  IpcEvent,
  PermissionDecisionPayload,
  BrowserViewport,
  PromptRequest,
  PluginSettingsSetParams,
  ResolveToolCallResponse,
  SaveRecordingRequest,
  SavedRecording,
  SetSessionModelRequest,
  SetSessionPermissionRequest,
  TranscribeRecordingRequest,
  CancelTurnResult,
  PromptAdmission,
  SessionInfo,
  TranscriptSnapshot,
  UsageInfo,
} from "../shared/types.js";

export async function discoverKimiModelsFromCore(
  bridge: Pick<DaemonBridge, "kimiModels">,
): Promise<{
  readonly ok: boolean;
  readonly models: string[];
  readonly error?: string;
}> {
  try {
    return { ok: true, models: [...(await bridge.kimiModels())] };
  } catch (error) {
    return {
      ok: false,
      models: [],
      error: safeKimiModelsError(error),
    };
  }
}

import type { UpdateWorkGate } from "./updateWorkGate.js";
import { registerConnectionsIpc } from "./connectionsIpc.js";
import { registerWhisperIpc } from "./whisperIpc.js";
import { createGitWorkflowService } from "./gitWorkflow.js";
import { registerGitWorkflowIpc } from "./gitWorkflowIpc.js";
import { createGitPanelService, type GitPanelService } from "./gitPanel.js";
import { gitPanelEnabled, registerGitPanelIpc } from "./gitPanelIpc.js";
import { createCheckpointService } from "./checkpoints.js";
import { createRollbackService, type RollbackService } from "./rollback.js";
import { MessageWait } from "./messageWait.js";
import type { WorktreeSetupQuestion } from "./worktreeSetup.js";
import { registerRollbackIpc, rollbackConversation } from "./rollbackIpc.js";
import { mediaFiles } from "./mediaFiles.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";

// One set of display attachment copies for the app run, removed at exit.
const displayArtifactFiles = new DisplayArtifactFiles(() => app.getPath("temp"));
process.once("exit", () => displayArtifactFiles.dispose());

/**
 * Chats whose agent is the person's own Claude Code or Codex (only when
 * AGENC_DESKTOP_OUTSIDE_AGENTS=1). A request naming one of their ids is
 * answered by this host and never reaches the daemon; every other request is
 * handled exactly as before.
 */
export interface OutsideSessionRoute {
  owns(sessionId: unknown): boolean;
  ownsPending(pendingId: unknown): boolean;
  setPermissionMode?(request: SetSessionPermissionRequest): { applied: boolean; summary: string };
  sessions(): SessionInfo[];
  prompt(request: PromptRequest, input?: OutsideInput, context?: string): Promise<PromptAdmission>;
  cancel(request: CancelTurnRequest): Promise<CancelTurnResult>;
  transcript(sessionId: string): TranscriptSnapshot;
  turns?(id: string): readonly import("../shared/chatTurn.js").WireChatTurn[];
  usage(sessionId: string): UsageInfo | null;
  respondPermission(pendingId: string, decision: PermissionDecisionPayload): boolean;
  terminate(sessionId: string): Promise<void>;
  onSessionsChanged(listener: () => void): void;
  /** Rollback (timeline switch). */
  busy?(sessionId: string): boolean;
  cwdOf?(sessionId: string): string | null;
  rewind?(sessionId: string, clientMessageId: string): Promise<{ ok: boolean; conversation: "rewound" | "seeded"; message?: string }>;
  undoRewind?(sessionId: string): Promise<{ ok: boolean; message?: string }>;
  canUndo?(sessionId: string): boolean;
  dropUndo?(sessionId: string): void;
  /** Agent switch: the window of the model the chat's next turn runs on, as its CLI reported it. */
  contextWindow?(sessionId: string): number | null;
}

export function registerIpc(
  bridge: DaemonBridge,
  browserPane: BrowserPane,
  updateWorkGate?: UpdateWorkGate,
  isTrustedConnectionsSender?: TrustedConnectionsSender,
  outside: OutsideSessionRoute | null = null,
  openTerminalFolders?: () => readonly string[],
  askWorktreeSetup?: (question: WorktreeSetupQuestion, signal: AbortSignal) => Promise<boolean | null>,
): void {
  // Checkpoints and rollback, behind AGENC_DESKTOP_TIMELINE=1 (null with the switch off).
  let rollback: RollbackService | null = null;
  const conversation = rollbackConversation(bridge, outside);
  /** The setup of a chat's new worktree while its first message has to wait for it (null with the switch off). */
  let worktreeSetup: GitPanelService["setupEnded"] | null = null;
  // Remote-management handlers require an explicit native-window authority.
  if (isTrustedConnectionsSender) registerConnectionsIpc(bridge, isTrustedConnectionsSender);
  if (isTrustedConnectionsSender) registerWhisperIpc(bridge.whisper, isTrustedConnectionsSender);
  if (isTrustedConnectionsSender) {
    // The workspace and git panel, behind AGENC_DESKTOP_TIMELINE=1. With the
    // switch off nothing is created or registered and the workflow is as before.
    let gitPanel: GitPanelService | null = null;
    // Outside agents cannot enter the app profile. Keep their checkouts beside it.
    const outsideWorktreesDirectory = gitPanelEnabled() ? outsideWorktreesFolder(app.getPath("appData")) : undefined;
    const gitWorkflow = createGitWorkflowService(join(app.getPath("userData"), "git-workflow"),
      gitPanelEnabled() ? { outsideWorktreesDirectory, onWorktreeCreated: created => gitPanel?.worktreeCreated(created) } : {});
    if (gitPanelEnabled()) {
      gitPanel = createGitPanelService({
        worktreesDirectory: join(app.getPath("userData"), "git-workflow", "worktrees"),
        storageDirectory: join(app.getPath("userData"), "git-panel"),
        outsideWorktreesDirectory,
        env: withoutAiKeys(spawnPathEnv()),
        ...(openTerminalFolders ? { openTerminalFolders } : {}),
        ...(askWorktreeSetup ? { askSetup: askWorktreeSetup } : {}),
        githubStatus: () => bridge.githubStatus(),
        writeMessage: diff => bridge.draftGitMessage(diff),
        baseRef: cwd => gitWorkflow.baseRef(cwd),
        prMode: async cwd => (await gitWorkflow.getProject(cwd)).preferences.prMode,
      });
      registerGitPanelIpc(gitPanel, isTrustedConnectionsSender);
      worktreeSetup = gitPanel.setupEnded;
      bridge.worktreeSetup = worktreeSetup;
    }
    if (gitPanelEnabled()) {
      rollback = createRollbackService({
        checkpoints: createCheckpointService({ storageDirectory: join(app.getPath("userData"), "checkpoints"), env: withoutAiKeys(spawnPathEnv()) }),
        conversation,
        log: line => console.warn(line),
      });
      bridge.useMessageAliasFile(join(app.getPath("userData"), "checkpoints", "core-message-ids.json"));
      setCheckpointObserver(rollback.observe);
      registerRollbackIpc(rollback, isTrustedConnectionsSender);
    }
    bridge.configureGitWorkflow(gitWorkflow, async (cwd, permissionMode) => {
      // The explicitly selected bypass mode follows the prepared workspace.
      // Other modes never gain trust just because a worktree was created.
      if (permissionMode === "bypassPermissions") await trustWorkspace(cwd);
    });
    registerGitWorkflowIpc(gitWorkflow, isTrustedConnectionsSender);
  }
  const runWork = <T>(operation: () => Promise<T>): Promise<T> =>
    updateWorkGate ? updateWorkGate.run(operation) : operation();
  const providerBalances = createProviderBalanceService({
    readKey: getProviderKey,
    // Balance checks send only the saved key, so judge that one.
    endpointOverride: (keyName, provider, url) => {
      const place = publicEndpointHold(keyName, process.env, [...listProviderKeys(), keyName]) ? "elsewhere" : configuredPlace(provider, url);
      return place === "public" ? undefined : place === "unknown" ? "config_unreadable" : "custom_endpoint";
    },
  });
  ipcMain.handle("agenc:routineCapabilities", () => bridge.routineCapabilities());
  ipcMain.handle("agenc:routineList", () => bridge.routineList());
  ipcMain.handle("agenc:routineGet", (_event, input: unknown) => bridge.routineGet(parseRoutineId(input)));
  // The Routines screen is the operator's own: the user picks a routine's mode
  // there as they pick one for a session. Main vouches for that, the renderer
  // cannot name an authority itself.
  ipcMain.handle("agenc:routineCreate", (_event, input: unknown) => {
    const request = parseRendererRoutineCreate(input);
    return runWork(() => bridge.routineCreate({ ...request, permissionAuthority: { kind: "operator" } }));
  });
  ipcMain.handle("agenc:routineUpdate", (_event, input: unknown) => {
    const request = parseRendererRoutineUpdate(input);
    return runWork(() => bridge.routineUpdate({ ...request, permissionAuthority: { kind: "operator" } }));
  });
  ipcMain.handle("agenc:routineDelete", (_event, input: unknown) => {
    const request = parseRoutineDelete(input);
    return runWork(() => bridge.routineDelete(request));
  });
  ipcMain.handle("agenc:routineRun", (_event, input: unknown) => {
    const request = parseRoutineRun(input);
    return runWork(() => bridge.routineRun(request));
  });
  ipcMain.handle("agenc:routineRuns", (_event, input: unknown) => bridge.routineRuns(parseRoutineRuns(input)));
  ipcMain.handle("agenc:routineOwnerRuns", (_event, input: unknown) => bridge.routineOwnerRuns(parseRoutineRuns(input)));
  ipcMain.handle("agenc:routineCancel", (_event, input: unknown) => bridge.routineCancel(parseRoutineCancel(input)));
  ipcMain.handle("agenc:routineOpenSession", (_event, input: unknown) => bridge.routineOpenSession(parseRoutineOpenSession(input)));
  /** Canonical paths the renderer explicitly validated as attachments. */
  const approvedAttachmentPaths = new Map<string, ApprovedFileIdentity>();
  const approveAttachment = (
    path: string,
    identity: ApprovedFileIdentity,
  ): void => {
    approvedAttachmentPaths.set(path, identity);
    mediaFiles.addFile(path);
    while (approvedAttachmentPaths.size > 128) {
      const oldest = approvedAttachmentPaths.keys().next().value as
        | string
        | undefined;
      if (oldest === undefined) break;
      approvedAttachmentPaths.delete(oldest);
    }
  };
  // ── In-app browser: the renderer owns the frame, the native view fills
  // it. Bounds arrive in CSS pixels and are scaled by the window zoom.
  ipcMain.handle(
    "agenc:browserBounds",
    (event, rect: { x: number; y: number; width: number; height: number }) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const zoom = window?.webContents.getZoomFactor() ?? 1;
      browserPane.setBounds({
        x: Math.round(rect.x * zoom),
        y: Math.round(rect.y * zoom),
        width: Math.round(rect.width * zoom),
        height: Math.round(rect.height * zoom),
      });
    },
  );
  ipcMain.handle("agenc:browserShow", (_event, visible: boolean) => {
    browserPane.setVisible(visible);
  });
  // The address bar: what the user typed, local files included. With the chat look a YAML or CSV file
  // shows as text, as one opened from the chat does.
  const textView = (): boolean => process.env.AGENC_DESKTOP_TIMELINE === "1";
  ipcMain.handle("agenc:browserNavigate", (_event, url: string) =>
    browserPane.navigate(url, false, undefined, "any", textView()).then(() => undefined),
  );
  ipcMain.handle("agenc:browserBack", () => browserPane.goBack());
  ipcMain.handle("agenc:browserForward", () => browserPane.goForward());
  ipcMain.handle("agenc:browserReload", () => browserPane.reload());
  ipcMain.handle("agenc:browserSuspend", (_event, suspended: boolean) => {
    browserPane.setSuspended(suspended);
  });

  // ── Browser panel menu ───────────────────────────────────────────────
  ipcMain.handle("agenc:browserOpenFile", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await openDialog(window, { properties: ["openFile"] });
    const file = result.filePaths[0];
    if (result.canceled || file === undefined) return null;
    await browserPane.navigate(file, false, undefined, "any", textView());
    return file;
  });

  // A file the chat shows (an answer's file link, a file the person attached) opens in a new tab of
  // the pane, the way Open file does, after the main process checked it: never another app. A text file
  // Chromium would save instead of showing (YAML, CSV) is read here and shown as text.
  ipcMain.handle("agenc:browserOpenChatFile", async (_event, path: unknown, cwd?: unknown) => {
    const file = await chatFileToShow(path, cwd);
    if (file === null) return false;
    browserPane.setVisible(true);
    if (isTextToShow(file)) return browserPane.showTextFile(file);
    browserPane.newTab(file, "any");
    return true;
  });

  ipcMain.handle("agenc:browserSaveScreenshot", async () => {
    const target = await browserPane.saveScreenshot();
    shell.showItemInFolder(target);
    return target;
  });

  // Cards in the transcript and the git rail: the agent chose the address, so of local files only
  // pages open, and only when the user clicks the card.
  ipcMain.handle("agenc:browserNewTab", (_event, url?: string) =>
    browserPane.newTab(url, "html"),
  );
  ipcMain.handle("agenc:browserSelectTab", (_event, id: string) => {
    browserPane.selectTab(id);
  });
  ipcMain.handle("agenc:browserCloseTab", (_event, id: string) => {
    browserPane.closeTab(id);
  });

  ipcMain.handle("agenc:browserViewport", (_event, preset: BrowserViewport) => {
    browserPane.setViewport(preset);
  });

  /**
   * The panel's menus have to be native: the page is a WebContentsView
   * layered over the renderer, so any dropdown the renderer draws opens
   * underneath it and the user sees a sliver.
   */
  ipcMain.handle(
    "agenc:browserMenu",
    (event, kind: "options" | "viewport") => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window === null) return;
      const template: Electron.MenuItemConstructorOptions[] =
        kind === "viewport"
          ? [
              { label: "Responsive", type: "radio", checked: browserPane.viewport === "responsive", click: () => browserPane.setViewport("responsive") },
              { label: "Mobile   375 x 812", type: "radio", checked: browserPane.viewport === "mobile", click: () => browserPane.setViewport("mobile") },
              { label: "Tablet   768 x 1024", type: "radio", checked: browserPane.viewport === "tablet", click: () => browserPane.setViewport("tablet") },
            ]
          : [
              {
                label: "Open file…",
                click: () => {
                  void openDialog(window, { properties: ["openFile"] }).then((result) => {
                    const file = result.filePaths[0];
                    if (!result.canceled && file !== undefined) {
                      void browserPane.navigate(file, false, undefined, "any", textView()).catch(() => {});
                    }
                  });
                },
              },
              {
                label: "Save screenshot",
                click: () => {
                  void browserPane.saveScreenshot().then((target) => {
                    shell.showItemInFolder(target);
                  });
                },
              },
              {
                label: "Manage sites…",
                click: () => event.sender.send("agenc:browserSites"),
              },
              { type: "separator" },
              {
                label: "Open chat links here",
                type: "checkbox",
                checked: browserPane.openLinksInPanel,
                click: () =>
                  browserPane.setOpenLinksInPanel(!browserPane.openLinksInPanel),
              },
              {
                label: "Keep cookies between runs",
                type: "checkbox",
                checked: browserPane.persistSession,
                click: () =>
                  browserPane.setPersistSession(!browserPane.persistSession),
              },
              { type: "separator" },
              {
                label: "Clear browsing data",
                click: () => void browserPane.clearBrowsingData(),
              },
            ];
      Menu.buildFromTemplate(template).popup({ window });
    },
  );
  ipcMain.handle("agenc:browserInspect", (_event, on?: boolean) => {
    if (on === undefined) browserPane.toggleInspecting();
    else browserPane.setInspecting(on);
  });
  ipcMain.handle("agenc:browserAnnotate", (_event, on?: boolean) => {
    if (on === undefined) browserPane.toggleAnnotating();
    else browserPane.setAnnotating(on);
  });

  ipcMain.handle("agenc:browserSites", () => browserPane.sites());

  ipcMain.handle(
    "agenc:browserBlockSite",
    (_event, origin: string, blocked: boolean) => {
      browserPane.setSiteBlocked(origin, blocked);
      return browserPane.sites();
    },
  );

  ipcMain.handle("agenc:browserClearData", async () => {
    await browserPane.clearBrowsingData();
  });

  ipcMain.handle("agenc:browserPrefs", () => ({
    persistSession: browserPane.persistSession,
    openLinksInPanel: browserPane.openLinksInPanel,
  }));

  ipcMain.handle(
    "agenc:browserSetPrefs",
    (
      _event,
      prefs: {
        readonly persistSession?: boolean;
        readonly openLinksInPanel?: boolean;
      },
    ) => {
      if (prefs.persistSession !== undefined) {
        browserPane.setPersistSession(prefs.persistSession);
      }
      if (prefs.openLinksInPanel !== undefined) {
        browserPane.setOpenLinksInPanel(prefs.openLinksInPanel);
      }
      return {
        persistSession: browserPane.persistSession,
        openLinksInPanel: browserPane.openLinksInPanel,
      };
    },
  );
  ipcMain.handle("agenc:browserState", () => browserPane.state);
  ipcMain.handle("agenc:browserWorkspace", (_event, cwd: string) => {
    browserPane.setDownloadDir(cwd);
  });


  function send(raw: IpcEvent): void {
    // A delegated child's ask is shown on its parent chat (timeline switch on; unchanged otherwise).
    const event = tapEvent(raw);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send("agenc:event", event);
      }
    }
  }
  // A chat that works in the private folder Desktop made for a chat with no project says so (privateChats.ts): an
  // outside agent's, and AgenC's after the chat moved to it.
  const holdsPrivateChat = privateChatFolders(privateChatsRoot(app.getPath("userData")));
  const listed = (sessions: readonly SessionInfo[]): SessionInfo[] => {
    mediaFiles.addChats(sessions);
    return markPrivateChatFolders(sessions, holdsPrivateChat);
  };
  const openMedia = (sessionId: unknown): void => {
    const sessions = [...bridge.snapshot?.sessions ?? [], ...outside?.sessions() ?? []];
    mediaFiles.addChats(sessions);
    mediaFiles.openChat(sessions.find(session => session.sessionId === sessionId)?.cwd);
  };
  // The daemon's session list never holds the outside chats: they are added to every listing.
  function broadcast(event: IpcEvent): void {
    if (event.kind === "turn-event") mediaFiles.addTurnEvent(event.event);
    if (event.kind === "transcript-updated") mediaFiles.addTranscript(event.snapshot);
    send(event.kind === "sessions-updated"
      ? { ...event, sessions: listed([...event.sessions, ...outside?.sessions() ?? []]) }
      : event);
  }
  bridge.setPush(broadcast);
  outside?.onSessionsChanged(() => send({ kind: "sessions-updated", sessions: listed([...bridge.snapshot.sessions, ...outside.sessions()]) }));

  /**
   * Where a session starts when the user has not picked a folder. Never
   * the home directory: the daemon's sandbox helper lives under it, and
   * it refuses to run with the helper inside the writable workspace.
   */
  ipcMain.handle("agenc:defaultWorkspace", async () => {
    const target = join(app.getPath("home"), "agenc");
    await mkdir(target, { recursive: true });
    return target;
  });

  /*
   * Project trust. Core keys it by project root, the root a session started
   * in the folder would use, so Core answers both the check and the write
   * (projectTrust.ts). The picked folder is only what the user pointed at.
   */
  ipcMain.handle("agenc:workspaceTrusted", async (_event, cwd: string) =>
    (await readProjectTrust(bridge, cwd)).trusted);

  async function trustWorkspace(cwd: string): Promise<boolean> {
    const record = await recordProjectTrust(bridge, cwd);
    // Trusting a folder inside a repository trusts the whole repository.
    // Say so the first time it happens, naming the project.
    if (!record.alreadyTrusted && record.projectRoot !== record.cwd) {
      broadcast({ kind: "project-trusted", cwd: record.cwd, projectRoot: record.projectRoot });
    }
    return record.trusted;
  }
  ipcMain.handle("agenc:trustWorkspace", (_event, cwd: string) => trustWorkspace(cwd));

  /*
   * Verified-change runs. The daemon records a base commit, so it needs a
   * git repository; checking here means the panel can say so before the
   * user fills anything in, instead of failing at launch.
   */
  /*
   * A link the agent produced. The card wants a name for it: a local page
   * has one in its own <title>, and a remote one is left as its address
   * rather than fetched, since nothing should reach out to a site before
   * the user has asked for it.
   */
  ipcMain.handle("agenc:linkTitle", async (_event, target: string) => {
    const page = await localPage(target);
    const html = page === null ? null : await readTextToShow(page);
    const match = /<title[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(html ?? "");
    // As a browser shows it: "Tide &amp; Grind" is "Tide & Grind". Plain text; the card never reads it as markup.
    const title = decodeEntities(match?.[1] ?? "").replace(/\s+/g, " ").trim();
    return title.length > 0 ? title : null;
  });
  ipcMain.handle("agenc:linkPreview", (_event, url: unknown) => linkPreview(url));
  ipcMain.handle("agenc:linkPreviewsEnabled", (_event, enabled: unknown) => {
    if (typeof enabled === "boolean") linkPreview.setEnabled(enabled);
  });

  // An https address opens in the person's browser, and so does a page on this computer (a link card). Nothing else opens.
  ipcMain.handle("agenc:openExternal", async (_event, target: string) => {
    const link = httpsLink(target);
    if (link) {
      await shell.openExternal(link);
      return;
    }
    const page = await localPage(target);
    if (page !== null) await shell.openPath(page);
  });

  ipcMain.handle("agenc:goalContext", async (_event, cwd: string) => {
    const start = resolve(cwd);
    let root: string | null = null;
    let path = start;
    for (;;) {
      /*
       * A worktree's .git is a file, a normal clone's is a directory with a
       * HEAD in it. The name alone is not enough: an empty .git directory
       * is not a repository, git ignores it, and trusting it here let a run
       * start against a workspace that did not exist.
       */
      try {
        const entry = await stat(join(path, ".git"));
        if (entry.isFile()) {
          root = path;
          break;
        }
        await stat(join(path, ".git", "HEAD"));
        root = path;
        break;
      } catch {
        const parent = resolve(path, "..");
        if (parent === path) break;
        path = parent;
      }
    }
    /*
     * The daemon's sandbox helper has to live outside the workspace it is
     * sandboxing, and the helper lives inside the AgenC home. A repository
     * that contains that home therefore cannot host a run at all, which the
     * daemon reports only after accepting the request.
     */
    const agencHome = resolve(resolveAgencHome(process.env));
    const blocked =
      root !== null &&
      (agencHome === root || agencHome.startsWith(`${root}/`));
    /*
     * The daemon refuses to start a run without a way to prove the change,
     * so work it out from the project instead of stopping to ask. Best
     * candidate first: the app runs that one and only asks when a project
     * offers nothing to run.
     */
    const marker = async (file: string): Promise<boolean> => {
      try {
        await stat(join(start, file));
        return true;
      } catch {
        return false;
      }
    };
    const checks: string[] = [];
    if (await marker("package.json")) {
      // "npm test" fails outright when the script is missing, so read the
      // scripts rather than guessing at them.
      try {
        const raw = await readFile(join(start, "package.json"), "utf8");
        const scripts = (JSON.parse(raw) as { scripts?: Record<string, unknown> })
          .scripts;
        for (const name of ["test", "build", "check", "lint", "typecheck"]) {
          if (scripts !== undefined && typeof scripts[name] === "string") {
            checks.push(name === "test" ? "npm test" : `npm run ${name}`);
          }
        }
      } catch {
        // Unreadable package.json: fall through to the other markers.
      }
    }
    if (await marker("Makefile")) checks.push("make");
    if (await marker("Cargo.toml")) checks.push("cargo test");
    if (await marker("go.mod")) checks.push("go test ./...");
    if ((await marker("pyproject.toml")) || (await marker("pytest.ini"))) {
      checks.push("pytest");
    }
    return { root, blocked, checks: checks.slice(0, 4) };
  });

  ipcMain.handle("agenc:goalStart", (_event, request: GoalRunRequest) =>
    runWork(() => bridge.runStart(request)),
  );

  ipcMain.handle("agenc:goalStatus", (_event, runId: string, chatSessionId?: string) =>
    bridge.runStatus(runId, typeof chatSessionId === "string" ? chatSessionId : undefined),
  );

  ipcMain.handle("agenc:goalStepMessage", (_event, childRunId: string) =>
    bridge.runStepMessage(childRunId),
  );

  ipcMain.handle("agenc:goalStopDetail", (_event, runId: unknown) => {
    if (typeof runId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:#-]{0,255}$/.test(runId)) return null;
    return bridge.runStopDetail(runId);
  });

  ipcMain.handle("agenc:goalPause", (_event, runId: string, requestId: string) =>
    bridge.runPause(runId, requestId),
  );
  ipcMain.handle("agenc:goalResume", (_event, runId: string, suspensionId: string) =>
    bridge.runResume(runId, suspensionId),
  );

  ipcMain.handle("agenc:goalCancel", (_event, runId: string) =>
    bridge.runCancel(runId),
  );

  ipcMain.handle("agenc:getState", () => {
    const snapshot = bridge.snapshot;
    return { ...snapshot, sessions: listed([...snapshot.sessions, ...outside?.sessions() ?? []]) };
  });

  ipcMain.handle("agenc:reconnect", () => runWork(() => bridge.reconnect()));

  ipcMain.handle("agenc:createSession", (_event, options: CreateSessionOptions) =>
    runWork(() => bridge.createSession(options)),
  );
  // The next new chat's session, made while its first message is typed. Best effort: the send makes one otherwise.
  ipcMain.handle("agenc:prepareSession", (_event, options: CreateSessionOptions) =>
    typeof options === "object" && options !== null ? bridge.prepareNewSession(options).catch(() => undefined) : undefined,
  );

  ipcMain.handle("agenc:resumeSession", (_event, sessionId: string, expectedLightMode?: boolean) =>
    // An outside chat starts its agent on its first message: nothing to resume.
    outside?.owns(sessionId) ? undefined : runWork(() => bridge.resumeSession(sessionId, expectedLightMode)),
  );

  const transfers = process.env.AGENC_DESKTOP_TIMELINE === "1" && outside && isTrustedConnectionsSender
    ? new ChatTransfers(join(app.getPath("userData"), "chat-transfers")) : null;
  if (transfers) {
    // The person's messages in the earlier parts of a chat name files too.
    const withMedia = async (segments: ReturnType<ChatTransfers["read"]>): Promise<Awaited<ReturnType<ChatTransfers["read"]>>> => {
      const read = await segments;
      for (const { snapshot } of read) mediaFiles.addTranscript(snapshot);
      return read;
    };
    ipcMain.handle("agenc:chatHistory", (event, id: string) => {
      if (!isTrustedConnectionsSender?.(event)) throw new Error("Unavailable here.");
      return withMedia(transfers.read(id));
    });
    ipcMain.handle("agenc:continueChat", async (event, source: string, target: string) => {
      if (!isTrustedConnectionsSender?.(event) || source === target) throw new Error("Unavailable here.");
      // A compacted Core chat keeps the rows the chat showed above its compaction line.
      const snapshot = outside?.owns(source) ? outside.transcript(source) : await bridge.withEarlierTurns(await bridge.transcript(source));
      return transfers.copy(target, { snapshot, ...(outside?.owns(source) && outside.turns ? { outsideTurns: outside.turns(source) } : {}) });
    });
  }

  ipcMain.handle("agenc:transcript", async (event, sessionId: string, expectedLightMode?: boolean) => {
    const trusted = isTrustedConnectionsSender?.(event);
    openMedia(sessionId);
    const snapshot = outside?.owns(sessionId) ? outside.transcript(sessionId) : await bridge.transcript(sessionId, expectedLightMode, trusted);
    mediaFiles.addTranscript(snapshot);
    return snapshot;
  });
  ipcMain.handle("agenc:displayArtifactRead", (_event, sessionId: string, request: DisplayArtifactRequest) =>
    bridge.readDisplayArtifact(sessionId, request),
  );
  // A display file is only revealed, never opened: its bytes come from a tool.
  ipcMain.handle("agenc:displayArtifactAction", async (_event, sessionId: string, request: DisplayArtifactRequest, action: "reveal") => {
    if (action !== "reveal") return false;
    const artifact = await bridge.readDisplayArtifact(sessionId, request);
    const path = await displayArtifactFiles.save({ ...artifact, id: request.id });
    return verifiedFileAction(path, action, false, shell);
  });

  // The chat look: what a compaction took out of a Core chat's transcript, kept for when it is opened again.
  ipcMain.handle("agenc:keepEarlierTurns", (event, sessionId: unknown, record: unknown) =>
    typeof sessionId === "string" && sessionId.length > 0 && sessionId.length <= 512 && isTrustedConnectionsSender?.(event)
      ? bridge.keepEarlierTurns(sessionId, record)
      : undefined,
  );
  // Timeline: the diff never travels until the person opens a changed file.
  ipcMain.handle("agenc:turnFileDiff", (event, sessionId: unknown, turnId: unknown, path: unknown) =>
    typeof sessionId === "string" && typeof turnId === "string" && typeof path === "string" &&
      sessionId.length <= 512 && turnId.length <= 512 && path.length <= 1024
      ? bridge.turnFileDiff(sessionId, turnId, path, isTrustedConnectionsSender?.(event))
      : null,
  );
  ipcMain.handle("agenc:usage", (_event, sessionId: string) =>
    outside?.owns(sessionId) ? outside.usage(sessionId) : bridge.usage(sessionId),
  );

  const promptOutside = async (route: OutsideSessionRoute, request: PromptRequest, context?: string) => {
    const attached = request.imageAttachments?.length || request.textAttachments?.length;
    if (attached && process.env.AGENC_DESKTOP_TIMELINE === "1") {
      return route.prompt(request, await outsideInput(request, approvedAttachmentPaths), context);
    }
    return route.prompt(request, undefined, context);
  };
  const messages = new MessageWait();
  ipcMain.handle("agenc:prompt", async (_event, request: PromptRequest) => {
    openMedia(request?.sessionId);
    mediaFiles.addMessage(request?.content);
    // A worktree's setup starts files of the project: no agent works on them until it has ended.
    const setup = worktreeSetup?.(conversation.cwd(request?.sessionId) ?? "") ?? null;
    if (setup !== null) {
      const unsent = await messages.until(setup, request);
      if (unsent !== null) return unsent;
    }
    // After an agent switch: the earlier messages, fitted to the window of the new engine's model.
    const context = transfers && request?.includePreviousChat ? await handoverContext(transfers, request.sessionId,
      async () => outside?.owns(request.sessionId) ? outside.contextWindow?.(request.sessionId) ?? null
        : coreContextWindow(() => bridge.usage(request.sessionId))) : undefined;
    // Rollback: the folder is recorded before the turn can change it.
    if (rollback !== null && typeof request === "object" && request !== null) {
      return rollback.submit(request.sessionId, request.clientMessageId, (recorded) => sendPrompt(request, context, recorded));
    }
    return sendPrompt(request, context);
  });
  // `recorded`: the turn's checkpoint. A Core turn sets up beside it and sends after it;
  // an outside agent's turn starts after it.
  const sendPrompt = (request: PromptRequest, context?: string, recorded?: Promise<void>) => outside?.owns(request?.sessionId)
    ? (recorded ?? Promise.resolve()).then(() => promptOutside(outside, request, context)) : runWork(async () => {
    const paths = parsePromptImageAttachments(
      typeof request === "object" && request !== null
        ? (request as { readonly imageAttachments?: unknown }).imageAttachments
        : undefined,
    );
    const goalRunId = typeof request === "object" && request !== null ? request.goalRunId : undefined;
    if (goalRunId !== undefined && !validGoalContextRunId(goalRunId)) throw new Error("Invalid Goal context identity.");
    const goalContext = goalRunId === undefined ? undefined : await bridge.goalChatContext(goalRunId);
    const earlier = [context, goalContext].filter(Boolean).join("\n\n") || undefined;
    if (paths.length === 0) {
      if (earlier === undefined) return bridge.prompt(request, request.content, recorded);
      return bridge.prompt(request, withGoalChatContext(request.content, earlier), recorded);
    }
    const modelText = nativeImagePromptText(request.content, paths);
    let remainingPayloadBytes =
      MAX_NATIVE_IMAGE_PAYLOAD_BYTES - Buffer.byteLength(modelText) - Buffer.byteLength(earlier ?? "");
    if (remainingPayloadBytes <= 0) {
      throw new Error("Image attachments exceed the message payload limit");
    }
    const images: { path: string; dataUrl: string }[] = [];
    const activeProvider = bridge.snapshot.sessions.find(
      (session) => session.sessionId === request.sessionId,
    )?.provider;
    // Sequential reads make the aggregate limit effective before allocating
    // or base64-encoding every selected image.
    for (const path of paths) {
      const identity = approvedAttachmentPaths.get(path);
      if (identity === undefined) {
        throw new Error("Image attachment was not approved for sending");
      }
      const dataUrl = await readApprovedImageDataUrl(
        path,
        identity,
        remainingPayloadBytes,
        activeProvider,
      );
      remainingPayloadBytes -= Buffer.byteLength(dataUrl);
      images.push({ path, dataUrl });
    }
    return bridge.prompt(
      request,
      withGoalChatContext(nativeImageMessageContent(request.content, images), earlier),
      recorded,
    );
  });

  ipcMain.handle("agenc:effectReviews", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(sessionId)) throw new Error("Invalid session id.");
    if (outside?.owns(sessionId)) return [];
    return bridge.effectReviews(sessionId);
  });

  // The same read with the chat look on, which also says whether Core read
  // the chat's whole action record (EffectReviewRecord).
  ipcMain.handle("agenc:effectReviewRecord", async (_event, sessionId: unknown): Promise<EffectReviewRecord | null> => {
    if (typeof sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(sessionId)) throw new Error("Invalid session id.");
    if (outside?.owns(sessionId)) return { reviews: [], record: "whole" };
    return bridge.effectReviewRecord(sessionId);
  });

  ipcMain.handle(
    "agenc:resolveToolCall",
    async (_event, input: unknown): Promise<ResolveToolCallResponse> => {
      const parsed = parseResolveToolCallRequest(input);
      if (!parsed.ok) {
        return {
          ok: false,
          code: "INVALID_REQUEST",
          message: parsed.message,
        };
      }
      try {
        return await bridge.resolveToolCall(parsed.value);
      } catch (error) {
        if (isStaleEffectReviewError(error)) {
          return {
            ok: false,
            code: "STALE_REVIEW",
            message:
              "That action changed or was already reviewed, so nothing was recorded. The review now shows what Core has.",
          };
        }
        return {
          ok: false,
          code:
            bridge.snapshot.status === "connected"
              ? "RESOLUTION_FAILED"
              : "DAEMON_OFFLINE",
          message: publicResolveToolCallError(error),
        };
      }
    },
  );

  ipcMain.handle("agenc:cancelTurn", (_event, request: CancelTurnRequest) =>
    messages.stop(request) ?? (outside?.owns(request?.sessionId) ? outside.cancel(request) : bridge.cancelTurn(request)),
  );

  // The model and the permission mode of an outside chat are the person's own CLI settings.
  const outsideSettings = { applied: false, summary: "This chat uses your own agent's settings." };
  ipcMain.handle(
    "agenc:setSessionModel",
    (_event, request: SetSessionModelRequest) =>
      outside?.owns(request?.sessionId) ? outsideSettings : bridge.setSessionModel(request),
  );

  // Compact is a Core chat's action; an outside agent's /compact is its own command.
  ipcMain.handle("agenc:compactSession", (_event, sessionId: unknown) =>
    typeof sessionId !== "string" || sessionId.length === 0 || outside?.owns(sessionId)
      ? { ok: false, code: "UNSUPPORTED", message: "Only an AgenC chat can be compacted here." }
      : bridge.compactSession(sessionId));

  ipcMain.handle(
    "agenc:setSessionPermissionMode",
    (event, request: SetSessionPermissionRequest) =>
      outside?.owns(request?.sessionId)
        ? (isTrustedConnectionsSender?.(event) && outside.setPermissionMode?.(request)) || outsideSettings
        : bridge.setSessionPermissionMode(request),
  );

  ipcMain.handle("agenc:terminateSession", (_event, sessionId: string) =>
    outside?.owns(sessionId) ? outside.terminate(sessionId) : bridge.terminateSession(sessionId),
  );

  ipcMain.handle(
    "agenc:permissionRespond",
    (_event, pendingId: string, decision: PermissionDecisionPayload) =>
      delegationHost()?.ownsPending(pendingId) ? delegationHost()!.respondPermission(pendingId, decision)
        : outside?.ownsPending(pendingId) ? outside.respondPermission(pendingId, decision) : bridge.respondPermission(pendingId, decision),
  );

  ipcMain.handle(
    "agenc:elicitationRespond",
    (_event, pendingId: string, response: ElicitationResponsePayload) =>
      bridge.respondElicitation(pendingId, response),
  );

  ipcMain.handle("agenc:stopAgent", (_event, agentId: string) =>
    bridge.stopAgent(agentId),
  );

  ipcMain.handle("agenc:providerStatus", () => bridge.providerStatus());

  ipcMain.handle("agenc:providerBalance", (_event, provider: unknown) =>
    providerBalances.refresh(parseProviderBalanceId(provider)),
  );
  ipcMain.handle("agenc:providerAuthState", (_event, provider: unknown) => {
    if (!isSelectableAuthProvider(provider)) throw new Error("Unsupported authentication provider.");
    return bridge.providerAuthState(provider);
  });
  ipcMain.handle("agenc:setProviderAuthMode", (_event, provider: unknown, mode: unknown) => {
    if (!isSelectableAuthProvider(provider) || !isProviderAuthPreference(mode)) {
      throw new Error("Invalid authentication selection.");
    }
    return bridge.setProviderAuthMode(provider, mode);
  });

  const composerCwd = (event: Electron.IpcMainInvokeEvent, request: ComposerProject): string => {
    if (process.env.AGENC_DESKTOP_TIMELINE !== "1" || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Composer discovery is unavailable.");
    }
    return composerProjectCwd(request, bridge.snapshot.sessions);
  };
  ipcMain.handle("agenc:composerFiles", (event, request: ComposerProject, query: unknown) => {
    const cwd = composerCwd(event, request);
    if (typeof query !== "string") throw new Error("Invalid file search.");
    return searchComposerFiles(cwd, query);
  });
  ipcMain.handle("agenc:composerSkills", async (event, request: ComposerProject) => {
    const cwd = composerCwd(event, request);
    return loadComposerSkills(cwd, projectCwd => runAgencCli(["skills", "list", "--json"], {
      cwd: projectCwd, timeoutMs: 10_000, fileBackedOutput: true,
    }));
  });
  // The catalog is read only for the Plugins page, which asks with
  // { catalog: true }: everything else reads what is on this computer.
  ipcMain.handle("agenc:pluginStatus", (_event, options: unknown) =>
    bridge.pluginStatus({ catalog: parsePluginStatusOptions(options).catalog === true }));
  ipcMain.handle("agenc:pluginSettingsGet", (_event, pluginId: unknown) => bridge.pluginSettingsGet(parsePluginId(pluginId)));
  ipcMain.handle("agenc:pluginSettingsSet", (_event, pluginId: unknown, values: unknown) => {
    if (values === null || typeof values !== "object" || Array.isArray(values)) throw new Error("Invalid plugin settings.");
    return bridge.pluginSettingsSet(parsePluginId(pluginId), values as PluginSettingsSetParams["values"]);
  });
  ipcMain.handle("agenc:pluginSettingsReset", (_event, pluginId: unknown) => bridge.pluginSettingsReset(parsePluginId(pluginId)));

  ipcMain.handle("agenc:skillMarkdown", (_event, path: unknown) =>
    typeof path === "string" ? bridge.skillMarkdown(path) : Promise.reject(new Error("invalid path")),
  );
  ipcMain.handle("agenc:skillOpen", async (_event, path: unknown) => {
    if (typeof path !== "string") throw new Error("invalid path");
    const file = await markdownFile(bridge.skillMarkdownPath(path));
    if (file === null) throw new Error("This skill's file cannot be opened.");
    return shell.openPath(file);
  });
  ipcMain.handle("agenc:skillReveal", (_event, path: unknown) => {
    if (typeof path !== "string") throw new Error("invalid path");
    shell.showItemInFolder(bridge.skillMarkdownPath(path));
  });
  ipcMain.handle("agenc:skillTrash", (_event, path: unknown) =>
    typeof path === "string" ? bridge.skillTrash(path) : Promise.reject(new Error("invalid path")),
  );

  ipcMain.handle("agenc:pluginInstall", (_event, pluginId: unknown) =>
    bridge.pluginInstall(parsePluginId(pluginId)),
  );

  ipcMain.handle(
    "agenc:pluginUninstall",
    (_event, pluginId: unknown, installScope: unknown) =>
      bridge.pluginUninstall(
        parsePluginId(pluginId),
        parseOptionalPluginScope(installScope),
      ),
  );

  ipcMain.handle(
    "agenc:pluginUpdate",
    (_event, pluginId: unknown, installScope: unknown) =>
      bridge.pluginUpdate(
        parsePluginId(pluginId),
        parseOptionalPluginScope(installScope),
      ),
  );

  ipcMain.handle(
    "agenc:pluginSetEnabled",
    (_event, pluginId: unknown, enabled: unknown) =>
      bridge.pluginSetEnabled(
        parsePluginId(pluginId),
        parseBoolean(enabled, "plugin enabled state"),
      ),
  );

  ipcMain.handle(
    "agenc:pluginMarketplaceRemove",
    (_event, name: unknown) =>
      bridge.pluginMarketplaceRemove(parseMarketplaceName(name)),
  );

  ipcMain.handle(
    "agenc:pluginMarketplaceUpgrade",
    (_event, name: unknown) =>
      bridge.pluginMarketplaceUpgrade(parseOptionalMarketplaceName(name)),
  );

  ipcMain.handle(
    "agenc:pluginMcpSetEnabled",
    (_event, name: unknown, enabled: unknown) =>
      bridge.pluginMcpSetEnabled(
        parseMcpOperationName(name),
        parseBoolean(enabled, "MCP enabled state"),
      ),
  );

  ipcMain.handle(
    "agenc:pluginMcpSave",
    (_event, request: unknown) =>
      bridge.pluginMcpSave(parseSavePluginMcpServerRequest(request)),
  );

  ipcMain.handle("agenc:pluginMcpAuthenticate", (_event, name: unknown) =>
    bridge.pluginMcpAuthenticate(parseMcpOperationName(name)),
  );
  ipcMain.handle("agenc:pluginMcpCancelAuthentication", (_event, name: unknown) =>
    bridge.pluginMcpCancelAuthentication(parseMcpOperationName(name)),
  );
  ipcMain.handle("agenc:pluginMcpLogout", (_event, name: unknown) =>
    bridge.pluginMcpLogout(parseMcpOperationName(name)),
  );

  ipcMain.handle("agenc:restartDaemon", () => bridge.restartDaemon());

  ipcMain.handle("agenc:configGet", (_event, key: string) =>
    bridge.configGet(key),
  );

  ipcMain.handle("agenc:configSet", (_event, key: string, value: string) =>
    bridge.configSet(key, value),
  );

  ipcMain.handle("agenc:configUnset", (_event, key: string) =>
    bridge.configUnset(key),
  );

  ipcMain.handle(
    "agenc:setDefaultModel",
    async (_event, provider: string, model: string) => {
      try { await bridge.setDefaultModel(provider, model); }
      catch (error) { throw new Error(`Could not save defaults: ${safeConfigError(error)}`); }
    },
  );

  ipcMain.handle("agenc:reloadDaemon", () => runWork(async () => {
    try { return await bridge.reloadDaemon(); }
    catch (error) { throw new Error(safeConfigError(error, "reload")); }
  }));
  ipcMain.handle("agenc:validateConfig", () => runWork(() => configValidate()));

  ipcMain.handle(
    "agenc:mcpAdd",
    (_event, name: string, target: string, transport: "http" | "sse" | "stdio") =>
      bridge.mcpAdd(name, target, transport),
  );

  ipcMain.handle("agenc:mcpRemove", (_event, name: unknown) =>
    bridge.mcpRemove(parseMcpName(name)),
  );

  ipcMain.handle("agenc:providerKeys", () => listProviderKeys());

  // Saved keys that sessions do not get, each with the launch variable that
  // holds it back. Names only, like the list above.
  ipcMain.handle("agenc:withheldProviderKeys", () =>
    withheldProviderKeys(process.env, listProviderKeys()),
  );

  // Saved keys that do not open now, and whether an earlier keychain entry can be tried for them. Names only.
  ipcMain.handle("agenc:lockedProviderKeys", (): LockedProviderKeys => {
    const names = lockedProviderKeys();
    return { names, earlierKey: names.length > 0 && earlierKeyOffered(), hints: lockedKeyHints(names) };
  });

  // A key changes what Core reports for its provider: the next read asks Core.
  ipcMain.handle(
    "agenc:setProviderKey",
    (_event, envVar: string, value: string) => {
      try {
        return setProviderKey(envVar, value);
      } finally {
        bridge.invalidateCliReads();
      }
    },
  );

  ipcMain.handle("agenc:deleteProviderKey", (_event, envVar: string) => {
    try {
      return deleteProviderKey(envVar);
    } finally {
      bridge.invalidateCliReads();
    }
  });

  // The old Venice preset's key, copied to Venice AI's own slot on the
  // person's click. Takes no argument: main decides every name and reads the
  // key itself, and only a fixed sentence goes back.
  ipcMain.handle("agenc:adoptVeniceCustomEndpointKey", () =>
    adoptVeniceCustomEndpointKey({
      environment: process.env,
      savedKeyNames: listProviderKeys,
      readKey: getProviderKey,
      writeKey: setProviderKey,
      customBaseUrl: () => bridge.configGet(CUSTOM_ENDPOINT_BASE_URL_SETTING),
    }),
  );

  ipcMain.handle("agenc:grokOauthLogin", (event) =>
    bridge.grokOauthLogin((progress: GrokOauthProgress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("agenc:grokOauthProgress", progress);
      }
    }),
  );

  ipcMain.handle("agenc:grokOauthStatus", () => bridge.grokOauthStatus());

  ipcMain.handle("agenc:grokOauthLogout", () => bridge.grokOauthLogout());
  ipcMain.handle("agenc:openaiOauthLogin", () => bridge.openaiOauthLogin());
  ipcMain.handle("agenc:openaiOauthStatus", () => bridge.openaiOauthStatus());
  ipcMain.handle("agenc:openaiOauthLogout", () => bridge.openaiOauthLogout());

  ipcMain.handle("agenc:githubStatus", () => bridge.githubStatus());

  ipcMain.handle("agenc:githubLogin", (_event, token: string) =>
    bridge.githubLogin(token),
  );

  const run = promisify(execFile);

  /*
   * A goal run needs a repository for its base commit, and demanding a
   * manual `git init` from the user for a folder they just pointed the
   * run at is busywork with one right answer: goalInitRepo.ts makes one
   * whose first commit holds the project, leaving secrets, dependencies and
   * build output out, and refuses a folder too large to be one project.
   */
  ipcMain.handle("agenc:goalInitRepo", async (_event, cwd: string) => {
    try {
      return await initializeGoalRepository(resolve(cwd), run);
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  /*
   * The chat's Apply button for a finished Goal: brings the run's commit into
   * the branch the project folder has checked out, when that cannot lose or
   * tangle the user's own work (see goalApply.ts). The project's own hooks run
   * on that merge as they do in a terminal, in a project the person trusts.
   */
  ipcMain.handle(
    "agenc:goalApply",
    async (_event, request: { readonly cwd?: unknown; readonly runId?: unknown; readonly commit?: unknown }) => {
      const dir = resolve(typeof request?.cwd === "string" ? request.cwd : "");
      const hooks = await readProjectTrust(bridge, dir).then(state => state.trusted, () => false);
      // The Apply itself refuses a project whose settings it cannot read.
      const { remote, without } = await settingsIn(gitIn(dir, run, process.env, { offline: true })).catch(() => ({ remote: "unread", without: [] }));
      return applyGoalRun(
        {
          cwd: dir,
          runId: typeof request?.runId === "string" ? request.runId : "",
          commit: typeof request?.commit === "string" ? request.commit : null,
        },
        gitIn(dir, run, process.env, { hooks, offline: remote !== null, without }),
      );
    },
  );

  ipcMain.handle(
    "agenc:goalApplyState",
    async (_event, request: { readonly cwd?: unknown; readonly runId?: unknown; readonly commit?: unknown }) => {
      const dir = resolve(typeof request?.cwd === "string" ? request.cwd : "");
      return goalRunApplyState(
        {
          runId: typeof request?.runId === "string" ? request.runId : "",
          commit: typeof request?.commit === "string" ? request.commit : null,
        },
        gitIn(dir, run, process.env, { offline: true }),
      );
    },
  );

  ipcMain.handle("agenc:gitConfig", async () => {
    const get = async (key: string): Promise<string> => {
      try {
        const { stdout } = await run("git", ["config", "--global", "--get", key]);
        return stdout.trim();
      } catch (error) {
        if (isMissingGitConfigValue(error)) return "";
        throw error;
      }
    };
    return { name: await get("user.name"), email: await get("user.email") };
  });

  ipcMain.handle(
    "agenc:gitConfigSet",
    async (_event, name: string, email: string) => {
      const identity = parseGitIdentity(name, email);
      await run("git", ["config", "--global", "--", "user.name", identity.name]);
      await run("git", ["config", "--global", "--", "user.email", identity.email]);
    },
  );

  /*
   * Pull requests of the repository a session works in, for the git rail
   * over the composer. Everything comes from the `gh` CLI the user already
   * authenticated in Settings — the app holds no token of its own. Cached
   * per repo root: every open session polls, GitHub rate-limits.
   */
  interface GitPrRow {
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
    /**
     * GitHub's merge verdict for the PR. "unknown" is its honest answer while
     * it recomputes the merge, so it is kept distinct from "clean" rather
     * than folded into it.
     */
    readonly mergeable: "clean" | "conflicting" | "unknown";
  }
  interface GitLocal {
    readonly branch: string;
    readonly dirty: number;
  }
  const prCache = new Map<
    string,
    {
      at: number;
      data: { repo: string | null; prs: GitPrRow[]; local?: GitLocal };
    }
  >();
  const ghEnv = (): NodeJS.ProcessEnv => ({
    // gh runs git in the project itself, with the same guard.
    ...guardedGitCallerEnvironment(withoutAiKeys(spawnPathEnv()), devNull),
    // Plain output regardless of the user's gh config; no editor prompts.
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
  });
  /** git for the rows, which are read every minute: guarded, and with no transport. */
  const readGit = (cwd: string) => gitIn(cwd, (file, args, options) =>
    run(file, [...args], { ...options, timeout: 8_000, maxBuffer: 4 * 1024 * 1024 }), process.env, { offline: true });
  ipcMain.handle(
    "agenc:gitPrs",
    async (
      _event,
      cwd: string,
      force?: boolean,
    ): Promise<{ repo: string | null; prs: GitPrRow[]; local?: GitLocal }> => {
      const none = { repo: null, prs: [] as GitPrRow[] };
      let root: string;
      try {
        const { stdout } = await readGit(cwd)(["rev-parse", "--show-toplevel"]);
        root = stdout.trim();
        if (root.length === 0) return none;
      } catch {
        // The session's folder itself is not a repo — but "clone it in my
        // folder" leaves the repo one level down. Adopt the most recently
        // touched direct child that is one.
        try {
          const entries = await readdir(cwd, { withFileTypes: true });
          let best: { path: string; mtime: number } | null = null;
          for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
            const candidate = join(cwd, entry.name);
            try {
              const info = await stat(join(candidate, ".git"));
              if (best === null || info.mtimeMs > best.mtime) {
                best = { path: candidate, mtime: info.mtimeMs };
              }
            } catch {
              /* not a repo */
            }
          }
          if (best === null) return none;
          root = best.path;
        } catch {
          return none;
        }
      }
      const cached = prCache.get(root);
      if (cached !== undefined && force !== true && Date.now() - cached.at < 45_000) {
        return cached.data;
      }
      // The repo's local life, PRs or not: a freshly made repo has no
      // remote and no pull requests, and still deserves a row. Counting the
      // changes would run a program the project's own settings name, so
      // there is no such row then (the git panel says why). gh reads only
      // remotes and branches there.
      let local: GitLocal | undefined;
      try {
        const git = readGit(root);
        const [{ program, without }, branchOut] = await Promise.all([
          settingsIn(git),
          git(["branch", "--show-current"]),
        ]);
        const branch = branchOut.stdout.trim();
        if (program === null && branch.length > 0) {
          const statusOut = await git([...without, "status", "--porcelain", "--ignore-submodules=dirty"]);
          const dirty = statusOut.stdout
            .split("\n")
            .filter((line) => line.trim().length > 0).length;
          local = { branch, dirty };
        }
      } catch {
        /* detached head or odd repo: PRs may still resolve below */
      }
      try {
        const gh = (args: readonly string[]): Promise<{ stdout: string }> =>
          run("gh", [...args], {
            cwd: root,
            env: ghEnv(),
            timeout: 25_000,
            maxBuffer: 8 * 1024 * 1024,
          });
        const [repoOut, listOut] = await Promise.all([
          gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]),
          gh([
            "pr",
            "list",
            "--state",
            "all",
            "--limit",
            "30",
            "--json",
            "number,title,headRefName,state,isDraft,additions,deletions," +
              "changedFiles,author,updatedAt,url,statusCheckRollup,mergeable",
          ]),
        ]);
        const repo = repoOut.stdout.trim();
        const raw = JSON.parse(listOut.stdout) as readonly {
          readonly number: number;
          readonly title: string;
          readonly headRefName: string;
          readonly state: string;
          readonly isDraft: boolean;
          readonly additions: number;
          readonly deletions: number;
          readonly changedFiles: number;
          readonly author?: { readonly login?: string };
          readonly updatedAt: string;
          readonly url: string;
          readonly statusCheckRollup?: readonly {
            readonly conclusion?: string;
            readonly status?: string;
            readonly state?: string;
          }[];
          readonly mergeable?: string;
        }[];
        const prs = raw.map((pr): GitPrRow => {
          // A rollup entry is a check run (status/conclusion) or a commit
          // status (state); read whichever field the entry carries.
          let passed = 0;
          let failed = 0;
          let pending = 0;
          for (const check of pr.statusCheckRollup ?? []) {
            const verdict = (check.conclusion ?? check.state ?? "").toUpperCase();
            if (verdict === "" || verdict === "PENDING" || verdict === "EXPECTED") {
              pending += 1;
            } else if (
              verdict === "SUCCESS" ||
              verdict === "SKIPPED" ||
              verdict === "NEUTRAL"
            ) {
              passed += 1;
            } else {
              failed += 1;
            }
          }
          const total = passed + failed + pending;
          return {
            number: pr.number,
            title: pr.title,
            repo,
            branch: pr.headRefName,
            state:
              pr.state === "MERGED"
                ? "merged"
                : pr.state === "CLOSED"
                  ? "closed"
                  : pr.isDraft
                    ? "draft"
                    : "open",
            additions: pr.additions,
            deletions: pr.deletions,
            files: pr.changedFiles,
            author: pr.author?.login ?? "",
            updatedAt: pr.updatedAt,
            url: pr.url,
            ci: total === 0 ? null : { passed, failed, pending },
            mergeable:
              (pr.mergeable ?? "").toUpperCase() === "CONFLICTING"
                ? "conflicting"
                : (pr.mergeable ?? "").toUpperCase() === "MERGEABLE"
                  ? "clean"
                  : "unknown",
          };
        });
        const data = {
          repo,
          prs,
          ...(local !== undefined ? { local } : {}),
        };
        prCache.set(root, { at: Date.now(), data });
        return data;
      } catch {
        // gh missing, signed out, or no remote: PRs stay away, but the
        // repo's local branch still shows.
        const data =
          cached?.data ??
          ({
            repo: null,
            prs: [] as GitPrRow[],
            ...(local !== undefined ? { local } : {}),
          } as { repo: string | null; prs: GitPrRow[]; local?: GitLocal });
        if (cached === undefined) prCache.set(root, { at: Date.now(), data });
        return data;
      }
    },
  );

  /*
   * Probe a local model server. Ollama speaks its own /api/tags; anything
   * else that matters (LM Studio, llama.cpp, vLLM, a LiteLLM proxy) is
   * OpenAI-compatible and lists models at /v1/models. Plain HTTP from the
   * main process: the renderer must not need CORS luck for localhost.
   *
   * Raw listings mix in embeddings, transcribers, image and moderation
   * models — picking one of those kills a chat agent the moment it
   * starts (gemini's aqa did exactly that). Only conversational models
   * make it through.
   */
  ipcMain.handle(
    "agenc:probeLocalModels",
    async (
      _event,
      provider: string,
      url: string,
      authEnvVar?: string,
    ): Promise<{
      ok: boolean;
      models: string[];
      error?: string;
      details?: Record<string, LocalModelDetail>;
    }> => {
      let target;
      try {
        target = resolveProviderModelDiscoveryTarget(
          provider,
          url,
          authEnvVar,
        );
      } catch (error) {
        return {
          ok: false,
          models: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
      // Moonshot hangs from Electron's network process on some macOS hosts,
      // while the packaged Core runtime reaches the same account reliably.
      // Delegate before loading a key here: Core owns the authenticated fetch,
      // and a valid empty account listing remains an authoritative success.
      if (target.provider === KIMI_PROVIDER_ID) {
        return discoverKimiModelsFromCore(bridge);
      }
      // The launch environment can point a provider at another server, and
      // then its key belongs to that server; sessions may also not get the
      // key at all. This listing only knows the public endpoint, so no key is
      // read or sent for it. Core's own OpenAI listing pairs the key with its
      // endpoint; only the older BYOK path is refused below.
      const hold = target.authEnvVar === null
        ? undefined
        : publicEndpointHold(target.authEnvVar, process.env, listProviderKeys());
      // Core's config.toml can do the same.
      const inConfig = target.authEnvVar === null ? undefined : configuredElsewhere(target.provider, target.baseUrl);
      const pointedElsewhere = hold === undefined
        ? inConfig === undefined ? undefined : `Models are not listed while ${inConfig}.`
        : hold.withheld !== undefined && hold.withheld.reason !== "saved"
          ? `Models are not listed because ${hold.withheld.key} is not used.`
          : `Models are not listed while ${hold.variable} points this provider to another server.`;
      if (pointedElsewhere !== undefined && target.provider !== "openai") {
        return { ok: false, models: [], error: pointedElsewhere };
      }
      const base = target.baseUrl;
      // Cloud listings need the key: stored encrypted in the app or in
      // the process env. The allowlist above, not the renderer, chooses
      // both the destination and the only secret name that may be read.
      let apiKey: string | null = null;
      const readApiKey = (): string | null => {
        if (target.authEnvVar === null) return null;
        try {
          // A saved but unreadable key must not silently select a different
          // account from the launch environment. Read only this provider's key.
          return getProviderKey(target.authEnvVar) ??
            process.env[target.authEnvVar] ?? null;
        } catch {
          throw new Error(SAVED_KEY_CLOSED);
        }
      };
      try {
        // OpenAI's Core-owned OAuth selection must not depend on an unused
        // Desktop BYOK credential being readable. Load it only if BYOK wins.
        if (target.provider !== "openai") apiKey = readApiKey();
      } catch {
        return {
          ok: false,
          models: [],
          error: SAVED_KEY_CLOSED,
        };
      }
      if (target.provider === "ollama-cloud") return discoverOllamaCloudModels(apiKey);
      // Core refuses every Venice or abliteration.ai model its own list of the
      // key's models leaves out, so these lists are read by Core's rule, with
      // the key only on the provider's fixed host.
      if (target.provider === VENICE_PROVIDER_ID) return discoverKeyedModels(VENICE_MODEL_LISTING, apiKey);
      // Core also takes abliteration.ai's key by its longer name from the environment.
      if (target.provider === ABLITERATION_PROVIDER_ID) {
        return discoverKeyedModels(ABLITERATION_MODEL_LISTING, apiKey ?? process.env[ABLITERATION_API_KEY_ENV_VARS[1]] ?? null);
      }
      // OpenRouter's listing says what each model takes, so the pickers tag
      // every row and keep the ones a chat cannot use from being picked.
      if (target.provider === "openrouter") {
        // Core's setting is read while the listing downloads.
        return discoverOpenRouterModels({
          apiKey,
          zeroDataRetention: openRouterZeroDataRetentionSetting((key) => bridge.configGet(key)),
        });
      }
      const timeoutMs = 6_000;
      const fetchJson = async (
        path: string,
        headers?: Record<string, string>,
      ): Promise<unknown> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const auth =
            headers ??
            (apiKey !== null ? { Authorization: `Bearer ${apiKey}` } : undefined);
          const response = await fetch(`${base}${path}`, {
            signal: controller.signal,
            ...(auth !== undefined ? { headers: auth } : {}),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return (await response.json()) as unknown;
        } finally {
          clearTimeout(timer);
        }
      };
      try {
        // Core owns OpenAI OAuth storage and model discovery. Desktop only
        // uses its BYOK path when Core explicitly reports no stored sign-in.
        if (provider === "openai") {
          return await discoverOpenAiModels({
            core: bridge,
            get apiKey() {
              apiKey = readApiKey();
              return apiKey;
            },
            listByokModels: async () => {
              if (pointedElsewhere !== undefined) throw new Error(pointedElsewhere);
              const data = (await fetchJson(
                /\/v1$/.test(base) ? "/models" : "/v1/models",
              )) as { data?: { id?: string }[] };
              return (data.data ?? [])
                .map((model) => model.id ?? "")
                .filter((id) => id.length > 0 && isChatModelId(id));
            },
          });
        }
        if (provider === META_PROVIDER_ID) {
          return {
            ok: true,
            models: [...parseMetaChatModelListing(await fetchJson("/models"))],
          };
        }
        if (
          provider === QWEN_PROVIDER_ID ||
          provider === QWEN_TOKEN_PLAN_PROVIDER_ID
        ) {
          return {
            ok: true,
            models: [
              ...parseQwenChatModelListing(
                await fetchJson("/models"),
                provider,
              ),
            ],
          };
        }
        if (
          provider === ZAI_PROVIDER_ID ||
          provider === ZAI_CODING_PLAN_PROVIDER_ID
        ) {
          return {
            ok: true,
            models: [
              ...parseZaiChatModelListing(await fetchJson("/models"), provider),
            ],
          };
        }
        // Providers whose listing speaks something other than the
        // OpenAI-shaped `GET <base>/models` with a bearer key.
        if (provider === "anthropic") {
          const data = (await fetchJson("/models?limit=1000", {
            "x-api-key": apiKey ?? "",
            "anthropic-version": "2023-06-01",
          })) as { data?: { id?: string }[] };
          return {
            ok: true,
            models: (data.data ?? [])
              .map((model) => model.id ?? "")
              .filter((id) => id.length > 0),
          };
        }
        if (provider === "gemini") {
          // Google lists under ?key= with names prefixed "models/". Only
          // generateContent models can hold a chat — aqa, embeddings and
          // the media models kill an agent the moment it starts.
          const data = (await fetchJson(
            `/models?pageSize=1000&key=${encodeURIComponent(apiKey ?? "")}`,
            {},
          )) as {
            models?: {
              name?: string;
              supportedGenerationMethods?: string[];
            }[];
          };
          return {
            ok: true,
            models: (data.models ?? [])
              .filter((model) =>
                (model.supportedGenerationMethods ?? []).includes(
                  "generateContent",
                ),
              )
              .map((model) => (model.name ?? "").replace(/^models\//, ""))
              .filter((name) => name.length > 0 && isChatModelId(name)),
          };
        }
        if (provider === "ollama") {
          const data = (await fetchJson("/api/tags")) as {
            models?: { name?: string }[];
          };
          return {
            ok: true,
            models: (data.models ?? [])
              .map((model) => model.name ?? "")
              .filter((name) => name.length > 0 && isChatModelId(name)),
          };
        }
        // LM Studio's native listing carries what the OpenAI-shaped one
        // cannot: quantization, whether the weights are resident, the
        // real context length, and whether the model takes images.
        //
        // It also lists a loaded model twice — once under its publisher key
        // and once under the running instance's identifier, which is the
        // same key with the publisher stripped. That second row is not a
        // model: it disappears the moment the model is unloaded, so anyone
        // who picked it is left pointing at an id the server no longer
        // knows. Fold it into the model it belongs to.
        if (provider === "lmstudio") {
          try {
            const nativeUrl = new URL("/api/v0/models", base).toString();
            const nativeResponse = await fetch(nativeUrl, {
              signal: AbortSignal.timeout(8000),
            });
            if (!nativeResponse.ok) throw new Error(`HTTP ${nativeResponse.status}`);
            const native = (await nativeResponse.json()) as {
              data?: {
                id?: string;
                type?: string;
                arch?: string;
                quantization?: string;
                state?: string;
                max_context_length?: number;
                loaded_context_length?: number;
                publisher?: string;
              }[];
            };
            const listed = (native.data ?? []).filter(
              (model) =>
                (model.id ?? "").length > 0 &&
                model.type !== "embeddings" &&
                isChatModelId(model.id ?? ""),
            );
            const byId = new Map(listed.map((model) => [model.id ?? "", model]));
            const rows = listed.filter((model) => {
              const id = model.id ?? "";
              if (id.includes("/")) return true;
              // A bare id is an instance identifier when the model it names
              // is also listed under its publisher.
              return !byId.has(`${model.publisher ?? ""}/${id}`);
            });
            // Whatever the folded-away instance row knew about being
            // resident belongs to the model it was an instance of.
            for (const model of listed) {
              const id = model.id ?? "";
              if (id.includes("/")) continue;
              const canonical = byId.get(`${model.publisher ?? ""}/${id}`);
              if (canonical === undefined) continue;
              if (model.state !== undefined) canonical.state = model.state;
              if (typeof model.loaded_context_length === "number") {
                canonical.loaded_context_length = model.loaded_context_length;
              }
            }
            if (rows.length > 0) {
              return {
                ok: true,
                models: rows.map((model) => model.id ?? ""),
                details: Object.fromEntries(
                  rows.map((model) => [
                    model.id ?? "",
                    {
                      ...(model.quantization !== undefined
                        ? { quantization: model.quantization }
                        : {}),
                      ...(model.state !== undefined ? { state: model.state } : {}),
                      // While it is loaded, the context it was loaded with
                      // is the one that binds — not what the weights allow.
                      ...(typeof model.loaded_context_length === "number"
                        ? { contextWindow: model.loaded_context_length }
                        : typeof model.max_context_length === "number"
                          ? { contextWindow: model.max_context_length }
                          : {}),
                      ...(model.publisher !== undefined
                        ? { publisher: model.publisher }
                        : {}),
                      vision: model.type === "vlm",
                    },
                  ]),
                ),
              };
            }
          } catch {
            // fall through to the OpenAI-shaped listing
          }
        }
        // Core's lmstudio/openai-compatible base URLs already end in /v1.
        const data = (await fetchJson(
          /\/v1$/.test(base) ? "/models" : "/v1/models",
        )) as { data?: unknown[] };
        // An AgenC chat sends its tools on every turn. What runs on the person's own server is their choice.
        const listed = (data.data ?? []).map(openAiListedModel).filter((entry): entry is ListedModel =>
          entry !== null && isChatModelId(entry.model) && (target.authEnvVar === null || entry.detail.tools !== false));
        const said = listed.filter((entry) => Object.keys(entry.detail).length > 0);
        return {
          ok: true,
          models: listed.map((entry) => entry.model),
          ...(said.length > 0 ? { details: Object.fromEntries(said.map((entry) => [entry.model, entry.detail])) } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          models: [],
          error:
            error instanceof Error && error.name === "AbortError"
              ? `The server did not answer within ${timeoutMs / 1_000} seconds.`
              : error instanceof Error
                ? error.message
                : String(error),
        };
      }
    },
  );

  /**
   * Flip GitHub's native auto-merge for one PR (merges when checks pass). The
   * row's own address names it: with a number alone gh would take the
   * repository the project's remote names at this moment.
   */
  ipcMain.handle(
    "agenc:gitAutoMerge",
    async (
      _event,
      cwd: string,
      url: string,
      enable: boolean,
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        if (typeof url !== "string" || !/^https:\/\/[^\s?#]+\/pull\/\d+$/.test(url)) return { ok: false, error: "This is not a pull request's address." };
        const args = enable
          ? ["pr", "merge", url, "--auto", "--squash"]
          : ["pr", "merge", url, "--disable-auto"];
        await run("gh", args, { cwd, env: ghEnv(), timeout: 25_000 });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  );

  /**
   * macOS draws the window's under-window vibrancy in the *system*
   * appearance, not the app's. With the in-app backdrop switched off on
   * mac, picking Light while the system was dark left light panels over a
   * dark blur: everything muddy grey. Pinning themeSource makes the native
   * layer follow the app's own choice.
   */
  ipcMain.handle(
    "agenc:setNativeTheme",
    (_event, source: "light" | "dark" | "system") => {
      nativeTheme.themeSource =
        source === "light" || source === "dark" ? source : "system";
    },
  );

  ipcMain.handle("agenc:openConfigFolder", () =>
    openSettingsPath(resolveAgencHome(process.env), (path) => shell.openPath(path)),
  );
  ipcMain.handle("agenc:openConfigFile", () =>
    openSettingsPath(join(resolveAgencHome(process.env), "config.toml"), (path) => shell.openPath(path)),
  );

  // BrowserWindow is the authoritative fullscreen source. Viewport-size
  // heuristics cannot distinguish native fullscreen from a maximized window
  // and would move titlebar controls into the macOS traffic lights.
  ipcMain.handle("agenc:windowFullscreen", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win?.isFullScreen() ?? false;
  });

  // Frameless-window controls (Linux draws its own titlebar buttons).
  ipcMain.handle(
    "agenc:windowControl",
    (event, action: "minimize" | "maximize" | "close") => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (win === null) return;
      if (action === "minimize") win.minimize();
      else if (action === "close") win.close();
      else if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    },
  );

  // Show a session's working directory, or a file attached to a message, in the OS file manager. Nothing is started.
  ipcMain.handle("agenc:revealFolder", (_event, path: unknown) => showPlace(path, shell));

  ipcMain.handle("agenc:resolveMessagePaths", (_event, cwd: string, candidates: readonly string[]) =>
    resolveMessagePaths(cwd, candidates));
  ipcMain.handle("agenc:messageFileAction", async (_event, cwd: string, candidate: string, action: "reveal" | "open") => {
    if (typeof cwd !== "string" || typeof candidate !== "string") return false;
    return messageFileAction(cwd, candidate, action, shell);
  });

  // Attachment pickers: the composer inserts the chosen PATH into the
  // prompt so the agent can read the file from disk.
  // Save a copy of a chat media file wherever the user picks (defaults to
  // ~/Downloads). Returns the saved path, or null when cancelled.
  ipcMain.handle("agenc:downloadFile", async (_event, source: string) => {
    const file = await mediaFiles.find(source, 0);
    if (file === null) return null;
    const result = await dialog.showSaveDialog({
      title: "Save file",
      defaultPath: join(app.getPath("downloads"), basename(source)),
    });
    if (result.canceled || result.filePath === undefined) return null;
    await copyFile(file, result.filePath);
    return result.filePath;
  });

  ipcMain.handle("agenc:pickFile", async (_event, kind: "any" | "image" | "folder"): Promise<readonly string[]> => {
    const result = await openDialog(null, {
      // Only macOS has one window for both; elsewhere asking for both shows folders alone, so folders have their own entry.
      properties: kind === "folder" ? ["openDirectory", "multiSelections"]
        : kind === "any" && process.platform === "darwin" ? ["openFile", "openDirectory", "multiSelections"]
        : ["openFile", "multiSelections"],
      title: kind === "image" ? "Attach images" : kind === "folder" ? "Attach folders"
        : process.platform === "darwin" ? "Attach files and folders" : "Attach files",
      ...(kind === "image"
        ? {
            filters: [
              {
                name: "Images",
                extensions: [...NATIVE_IMAGE_PICKER_EXTENSIONS],
              },
            ],
          }
        : {}),
    });
    return result.canceled ? [] : result.filePaths;
  });

  registerPictureViewerIpc();

  // Forward the native promise so Copy reports success only once the write completes.
  ipcMain.handle("agenc:clipboardWrite", (_event, text: string) => clipboard.writeText(text));

  ipcMain.handle("agenc:savePastedText", async (event, name: string, bytes: Uint8Array) => {
    if (process.env.AGENC_DESKTOP_TIMELINE !== "1" || process.env.AGENC_DESKTOP_OUTSIDE_AGENTS !== "1"
      || event.senderFrame !== event.sender.mainFrame || typeof name !== "string"
      || !name || name.length > 200 || /[\\/\x00-\x1f]/.test(name) || !isOutsideTextFile(name)
      || !(bytes instanceof Uint8Array) || bytes.byteLength > MAX_OUTSIDE_TEXT_BYTES || bytes.includes(0)) {
      throw new Error("Choose a UTF-8 text file of 256 KB or smaller.");
    }
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const directory = join(app.getPath("userData"), "attachments", randomUUID());
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, name);
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    return path;
  });

  // Pasted images (screenshots from the clipboard) land on disk so they
  // can ride the same attachment path as picked files.
  ipcMain.handle(
    "agenc:savePastedImage",
    async (_event, base64: string, ext: string): Promise<string> => {
      const safeExt = /^[a-z0-9]{2,5}$/i.test(ext) ? ext.toLowerCase() : "png";
      const dir = join(app.getPath("userData"), "attachments");
      await mkdir(dir, { recursive: true });
      const stamp = process.env.AGENC_DESKTOP_TIMELINE === "1" ? randomUUID() : Date.now();
      const path = join(dir, `pasted-${stamp}.${safeExt}`);
      await writeFile(path, Buffer.from(base64, "base64"));
      return path;
    },
  );

  // An image dragged out of a web page arrives as a URL, never a file. The
  // renderer cannot fetch it (default-src 'self'), so it is saved here next
  // to pasted images, with the native image size ceiling and only when the
  // bytes are an image. net.fetch would follow a redirect to file://, so the
  // request goes through net.request and every redirect is checked first.
  ipcMain.handle(
    "agenc:fetchImageAttachment",
    async (_event, url: string): Promise<string | null> => {
      if (typeof url !== "string" || url.length === 0) {
        return null;
      }
      return downloadImageAttachment(url, {
        dir: join(app.getPath("userData"), "attachments"),
        fetchImpl: manualRedirectFetch((options) => net.request(options)),
      });
    },
  );

  // Attachment validation: the chip is only honest for a real, sane file.
  ipcMain.handle(
    "agenc:fileInfo",
    async (_event, path: string): Promise<AttachmentFileInfo> => {
      try {
        const approvedPath = await realpath(path);
        const info = await stat(approvedPath);
        // A folder goes to the agent as its path (isFolderPath); there are no bytes of it to approve for a later read.
        if (info.isDirectory()) return { exists: true, size: 0, approvedPath: approvedPath.endsWith(sep) ? approvedPath : approvedPath + sep };
        if (!info.isFile()) return { exists: false, size: 0 };
        approveAttachment(approvedPath, fileIdentity(info));
        let mimeType: string | undefined;
        try {
          mimeType = audioMimeTypeForPath(approvedPath);
        } catch {
          // Non-audio attachments still use this validation path.
        }
        return {
          exists: true,
          size: Number(info.size),
          approvedPath,
          ...(mimeType !== undefined ? { mimeType } : {}),
        };
      } catch {
        return { exists: false, size: 0 };
      }
    },
  );

  // A project folder can be renamed or deleted between sessions. Asking
  // before starting turns the daemon's raw "cwd is not an existing
  // directory" RPC error into something the user can act on.
  // Which Core-owned OpenAI credential is in play: subscriptions and
  // platform keys expose different model sets.
  ipcMain.handle("agenc:openaiAuthMode", () =>
    openAiAuthModeFromCore(bridge),
  );

  ipcMain.handle(
    "agenc:directoryExists",
    async (_event, path: string): Promise<boolean> => {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    },
  );

  // Voice notes stay under Electron's profile. The renderer declares the
  // MediaRecorder container; only the small allowlist below reaches disk,
  // with an extension that agrees with the MIME type.
  ipcMain.handle(
    "agenc:saveRecording",
    async (_event, request: SaveRecordingRequest): Promise<SavedRecording> => {
      if (
        typeof request !== "object" ||
        request === null ||
        typeof request.base64 !== "string" ||
        typeof request.mimeType !== "string"
      ) {
        throw new Error("Invalid recording payload");
      }
      if (
        request.base64.length === 0 ||
        request.base64.length % 4 !== 0 ||
        request.base64.length > Math.ceil((MAX_RECORDING_BYTES * 4) / 3) + 4 ||
        !/^[a-z0-9+/]*={0,2}$/i.test(request.base64)
      ) {
        throw new Error("Invalid or oversized recording payload");
      }
      const bytes = Buffer.from(request.base64, "base64");
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_RECORDING_BYTES) {
        throw new Error("Recording must be 10MB or smaller");
      }
      const mimeType = normalizeRecordingMimeType(request.mimeType);
      const extension = recordingExtensionForMime(mimeType);
      const dir = join(app.getPath("userData"), "recordings");
      await ensurePrivateRecordingDirectory(dir);
      const path = join(
        dir,
        `voice-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`,
      );
      await writePrivateRecording(path, bytes);
      return { path, mimeType };
    },
  );

  // Core owns credentials and provider selection. Main owns the only local
  // file read, after resolving symlinks and enforcing the daemon frame cap.
  ipcMain.handle(
    "agenc:transcribeRecording",
    async (
      _event,
      request: TranscribeRecordingRequest,
    ): Promise<AudioTranscriptionResult> => {
      if (
        typeof request !== "object" ||
        request === null ||
        typeof request.path !== "string" ||
        request.path.length === 0 ||
        (request.preferredProvider !== "openai" &&
          request.preferredProvider !== "gemini" &&
          request.preferredProvider !== "local")
      ) {
        throw new Error("Invalid transcription request");
      }
      const recordingsDir = join(app.getPath("userData"), "recordings");
      await ensurePrivateRecordingDirectory(recordingsDir);
      const [canonicalDir, canonicalPath] = await Promise.all([
        realpath(recordingsDir),
        realpath(request.path),
      ]);
      const privateRecording = pathIsInside(canonicalDir, canonicalPath);
      const approvedIdentity = approvedAttachmentPaths.get(canonicalPath);
      if (!privateRecording && approvedIdentity === undefined) {
        throw new Error("Audio path was not approved as an attachment");
      }
      const bytes = await readApprovedAudioFile(
        canonicalPath,
        privateRecording ? undefined : approvedIdentity,
      );
      return bridge.transcribeAudio(
        {
          data: Buffer.from(bytes).toString("base64"),
          mimeType: audioMimeTypeForPath(canonicalPath),
          fileName: basename(canonicalPath),
        },
        request.preferredProvider,
      );
    },
  );

  ipcMain.handle("agenc:csvJobs", () => bridge.listCsvJobs());

  ipcMain.handle("agenc:csvReviews", (_event, jobId: string) =>
    bridge.listCsvReviews(jobId),
  );

  ipcMain.handle(
    "agenc:csvReviewDetail",
    (_event, jobId: string, itemId: string) =>
      bridge.showCsvReview(jobId, itemId),
  );

  ipcMain.handle(
    "agenc:csvResolve",
    (
      _event,
      jobId: string,
      itemId: string,
      disposition: "confirmed_committed" | "confirmed_no_effect" | "remains_unknown",
      reason: string,
    ) => bridge.resolveCsvReview(jobId, itemId, disposition, reason),
  );

  ipcMain.handle("agenc:pickDirectory", async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const result = await openDialog(owner, {
      properties: ["openDirectory", "createDirectory"],
      title: "Choose a working directory for the new session",
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  // Profile avatar picker: returns the chosen image as a data URL (the
  // renderer persists it in localStorage; CSP allows img-src data:).
  const AVATAR_MIME: Record<string, string> = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
  };
  const AVATAR_MAX_BYTES = 3 * 1024 * 1024;

  ipcMain.handle("agenc:pickImage", async () => {
    const result = await openDialog(null, {
      properties: ["openFile"],
      title: "Choose a profile picture",
      filters: [
        { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
      ],
    });
    const path = result.canceled ? undefined : result.filePaths[0];
    if (path === undefined) return null;
    const mime = AVATAR_MIME[extname(path).toLowerCase()];
    if (mime === undefined) {
      throw new Error("Unsupported image type. Use PNG, JPEG, WebP or GIF.");
    }
    const info = await stat(path);
    if (info.size > AVATAR_MAX_BYTES) {
      throw new Error("Image is larger than 3 MB. Pick a smaller one.");
    }
    const data = await readFile(path);
    return `data:${mime};base64,${data.toString("base64")}`;
  });
}
